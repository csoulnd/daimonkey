---
title: "请求的一生与框架骨架：EngineCore、调度与插件扩展"
type: guide
domain: inference
status: active
one_liner: "按多进程部署区分 V1 引擎、Runner 选型、异步重叠与昇腾插件。"
prereq: [system-intro]
related: []
sources:
  - https://blog.vllm.ai/2025/01/27/v1-engine-release.html
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 请求的一生与框架骨架：EngineCore、调度与插件扩展

在深入批处理调度、Paged KV、并行编排和图编译之前，必须先看清现代推理框架的**全局骨架**：一条 HTTP 请求打进服务器后，究竟穿过哪几个进程、哪些数据结构被持久化复用、CPU 和 GPU/NPU 是如何并行跑起来的，以及像 `vllm-ascend` 这样的异构硬件后端是怎样无缝挂载上去的？

本篇以当前业界最具代表性的 **vLLM V1 架构** 及其昇腾插件 **vllm-ascend** 为蓝本，先画出完整骨架图：

```learn-diagram
sys-vllm-arch
```

## 1. 为什么 vLLM V1 要拆成三层解耦进程？

早期单进程（或浅耦合）推理框架有一个致命通病：**Python GIL 与事件循环争抢**。当大并发流量涌入时，JSON 解析、长文本 Tokenize、多模态图片解码、流式 SSE 拼装和 Detokenize 全都挤在主进程里，直接把本该全速喂给 GPU/NPU 的调度循环卡出大片空洞。

这里取单 API、DP1、TP2 的 mp 部署。API 与 EngineCore 通过 ZMQ IPC 收发请求和结果，EngineCore 内的 Executor 用 RPC 向两个 Worker 派发工作。图中是三层职责，合计四个主要进程。单进程执行器的 Worker 可以和引擎同进程。

### 1.1 第一层：API Server 前端进程（CPU 密集区）

- 负责 OpenAI 兼容 HTTP 路由、鉴权、参数校验、流式 SSE 响应推送；
- **输入与输出**：普通文本请求在前端整理提示词、分词和采样参数，由 OutputProcessor 增量解码。多模态请求还可能携带额外数据。
- 增加 API Server 进程可以分摊分词负担。先检查 CPU 排队和进程间传输，再决定是否扩容。

### 1.2 第二层：EngineCore 调度核心进程（状态中枢）

`EngineCore` 协调请求进度和可用缓存。提交执行可以异步，依赖本轮结果时仍需等待。

- **Unified Scheduler（统一调度器）**：不再像旧版那样生硬区分 Prefill 阶段和 Decode 阶段，而是统一按每步 **Token 预算（`max_num_batched_tokens`）** 决定本轮哪些正在跑的请求继续推进、哪些等待队列里的请求可以切块插队；
- **KV Cache Manager（物理页管理器）**：维护全局物理 Block 池、Prefix Caching 哈希树和各类注意力/线性状态页表；
- **精简通信协议（增量 `SchedulerOutput`）**：相比把整个批次的完整信息每步序列化发给 Worker，V1 调度器每步只发送**增量变化（Diff）**——哪些新请求进来了、哪些旧请求结束了、本步各推进多少个 token。

### 1.3 第三层：Worker / ModelRunner 执行进程（每张卡 1 个进程）

每个 GPU 或 NPU 独占一个 `Worker` 进程（多卡 TP/EP/PP 时通过分布式进程组协同），内部由 **`ModelRunner`** 驱动真实计算：

- **跨步状态**：旧 Runner 的 Persistent InputBatch 通过更新批次行复用数据。V2 将 RequestState 和本步 InputBatch 分开，按 idx_mapping 取得历史。两者都可服务于 V1 EngineCore。
- **`ForwardContext` 与 `AttentionMetadata`**：在真正进入 `model(...)` 前，统一组装好本步的上下文对象（每个请求的序列长度、物理块表 `block_tables`、`slot_mapping`、以及多卡通信/多流重叠标志），供底层每一层直接读取；
- **模型前向与采样**：按[实际图分派](/learn/inference/ascend-graph#graph-objects)执行整图、分段或直接前向。输出可含 token ID、有效数量和按需返回的 logprobs。

### 首字的 200 ms 花在哪？ {#execution-case}

以一条请求为例。假定同一时钟下，客户端在 0 ms 发出，20 ms 入队，80 ms 首次获调度，180 ms 采样完成，200 ms 收到首个 token。

这 200 ms 中，首轮排队占 `80 − 20 = 60 ms`。中间 100 ms 还可能包含多轮等待。用同一请求 ID 对齐每轮获批 token 数、Worker 执行区间和首个返回事件。

## 2. 异步调度能隐藏多少 CPU 耗时？ {#2-零气泡异步调度循环如何把-cpu-耗时藏在-gpu-计算后面}

假设某款 Flash 模型单步 Decode 在 GPU 上只需要 **6 ms**，而 CPU 侧执行一次 Scheduler 规划 + 元数据准备 + D2H 取回上一步 Token ID 需要 **1.2 ms**。

- **串行**时一轮 7.2 ms，设备等待占 `1.2 ÷ 7.2 ≈ 16.7%`。
- **异步**时，能提前准备的下一步工作可以与当前计算重叠。理想稳态间隔为 `max(6, 1.2) = 6 ms`。若必须等采样结果才能继续，依赖链上仍有空隙。

## 3. 昇腾插件如何选择 Worker 和 Runner？ {#3-硬件插件化扩展机制vllm-ascend-如何零侵入接入昇腾-npu}

<div id="runner-factory"><strong>看到 vllm/v1 目录，怎么知道正在用哪一代 Runner？</strong></div>

先确认当前进程实际构造了哪个 Worker，再看它的 _make_model_runner。固定下面两份源码，比较普通文本 decoder 的返回对象。

| 工厂入口 | 普通文本模型 | 纯多模态编码器 |
|---|---|---|
| core · gpu_worker.Worker | gpu.model_runner.GPUModelRunner（V2） | MMEncoderModelRunner |
| VA · NPUWorker | worker.v2.model_runner.NPUModelRunner | MMEncoderModelRunner，使用设备适配上下文 |

这两处工厂都先判断 is_mm_encoder_only。普通路径直接构造表中对象，不能把其他版本的 V1/V2 开关套到这里。VA 的 NPUModelRunner 继承上游 GPUModelRunner，在 NPU 上执行。硬件配置或显式指定其他 Worker 时，应重新核对该类的工厂。

从 [NPUPlatform 到 Worker](/learn/inference/ascend-startup#boot-map) 是平台与插件选择。进入 Runner 后，Attention、量化和自定义算子还会按模型、设备和配置分别分派。部分适配通过进程内补丁生效，仅凭插件已安装不能判定本轮用了哪个算子。

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu_worker.py#L679-L687">core · Worker 工厂</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L766-L779">VA · NPUWorker 工厂</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L179-L214">VA · Runner 继承及初始化</a></li></ul></details>

下一篇[Model Runner V2](/learn/inference/model-runner-v2#mrv2-lab)对照一个混批，看看批次顺序改变时，哪些状态可以直接复用。

## 参考资料
- [vLLM V1 Architecture Deep Dive](https://blog.vllm.ai/2025/01/27/v1-engine-release.html)
- [vllm-project/vllm-ascend Plugin Architecture](https://github.com/vllm-project/vllm-ascend)
