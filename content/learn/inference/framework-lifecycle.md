---
title: "请求的一生与框架骨架：EngineCore、调度与插件扩展"
type: guide
domain: inference
status: active
one_liner: "解剖 vLLM V1 三进程解耦架构、零气泡异步循环与 vllm-ascend 硬件插件挂载点。"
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

vLLM V1 彻底将系统切分成**三个职责单一的进程层级**，通过高速 **ZMQ IPC** 异步通信：

### 1.1 第一层：API Server 前端进程（CPU 密集区）

- 负责 OpenAI 兼容 HTTP 路由、鉴权、参数校验、流式 SSE 响应推送；
- **最关键的卸载**：把 **Tokenize、多模态图像/视频预处理（InputProcessor）与流式 Detokenize（OutputProcessor）** 全部留在前端进程，只把紧凑的整数 `prompt_token_ids` 和采样参数发给后端；
- 可以按 CPU 核数横向多开 API Server 进程，彻底消除“CPU 分词拖慢 GPU”的经典瓶颈。

### 1.2 第二层：EngineCore 调度核心进程（状态中枢）

`EngineCore` 是整个引擎的“大脑”，内部运行着极简、紧凑、零外部 IO 阻塞的主循环，核心由两个状态机组成：

- **Unified Scheduler（统一调度器）**：不再像旧版那样生硬区分 Prefill 阶段和 Decode 阶段，而是统一按每步 **Token 预算（`max_num_batched_tokens`）** 决定本轮哪些正在跑的请求继续推进、哪些等待队列里的请求可以切块插队；
- **KV Cache Manager（物理页管理器）**：维护全局物理 Block 池、Prefix Caching 哈希树和各类注意力/线性状态页表；
- **精简通信协议（增量 `SchedulerOutput`）**：相比把整个批次的完整信息每步序列化发给 Worker，V1 调度器每步只发送**增量变化（Diff）**——哪些新请求进来了、哪些旧请求结束了、本步各推进多少个 token。

### 1.3 第三层：Worker / ModelRunner 执行进程（每张卡 1 个进程）

每个 GPU 或 NPU 独占一个 `Worker` 进程（多卡 TP/EP/PP 时通过分布式进程组协同），内部由 **`ModelRunner`** 驱动真实计算：

- **Persistent `InputBatch` 缓存**：Worker 自己在本地常驻一份“当前正在运行的批次状态”（包括输入张量槽位、采样参数张量、BlockTable 张量）。收到 `EngineCore` 发来的轻量增量 Diff 后，只需原地修补变动的那几行，把每步重拼 Python 列表和拷贝元数据的时间压到极致；
- **`ForwardContext` 与 `AttentionMetadata`**：在真正进入 `model(...)` 前，统一组装好本步的上下文对象（每个请求的序列长度、物理块表 `block_tables`、`slot_mapping`、以及多卡通信/多流重叠标志），供底层每一层直接读取；
- **模型前向 + 设备端采样**：通过分段捕获的 CUDA Graph / ACL Graph 执行模型前向计算，紧接着在设备端完成采样或投机验证，最后只把极轻的 `sampled_token_ids` 回传给 `EngineCore`。

## 2. 零气泡异步调度循环：如何把 CPU 耗时“藏”在 GPU 计算后面？

假设某款 Flash 模型单步 Decode 在 GPU 上只需要 **6 ms**，而 CPU 侧执行一次 Scheduler 规划 + 元数据准备 + D2H 取回上一步 Token ID 需要 **1.2 ms**。

- **同步串行执行**：`CPU 准备 (1.2ms) → GPU 计算 (6.0ms) → 同步等结果 → CPU 准备 (1.2ms)`，单步实耗 `7.2 ms`，**17% 的硬件算力白白蒸发**！
- **异步流水重叠（Async Scheduling）**：利用硬件命令队列（CUDA Stream / Ascend Stream）的异步提交特性——**当 GPU/NPU 正在忙着算第 `t` 步前向时，CPU 已经开始提前准备第 `t+1` 步的调度与元数据，并把下一批内核提前排进设备执行队列**！只要 `T_cpu < T_gpu`，整个 CPU 调度与 Python 框架开销就会被完美隐藏在设备计算耗时之下，GPU 时间轴上几乎看不到气泡。

## 3. 硬件插件化扩展机制：`vllm-ascend` 如何零侵入接入昇腾 NPU？

真实生产中往往要同时支撑 NVIDIA CUDA 与国产昇腾 NPU 等多种算力底座。如果直接魔改框架主干代码，每次上游升级都会陷入合并地狱。

vLLM 设计了一套清晰的 **Plugin / Platform 分层接口**，`vllm-ascend` 正是通过以下四个标准挂载点实现“零侵入接管”：

1. **Platform 插件注册（`NPUPlatform`）**：通过 Python `entry_points` 自动被 vLLM 发现，接管设备探测、显存查询、默认 Attention 后端选择与编译器配置；
2. **Worker 与 ModelRunner 替换（`NPUWorker` / `NPUModelRunner`）**：接管设备内存初始化、ACL Graph 分段捕获/重放、以及昇腾特有的 **`AscendForwardContext`**（显式管理 MoE 通信模式、多流 Overlap 状态与动态元数据）；
3. **Attention 与 Quantization 后端注册**：把标准 Attention 接口路由到昇腾 CANN 的 `npu_fused_infer_attention_score`（FIA）、`mla_v1`、`sfa_v1`（稀疏注意力），把量化线性层路由到支持分形 NZ 布局的 `W8A8_DYNAMIC` / `W4A8` 路径；
4. **`CustomOp` 算子级覆写**：vLLM 模型代码里所有关键算子（RMSNorm、RoPE、SwiGLU、FusedMoE、Sampler）都经过 `CustomOp` 抽象层分发，`vllm-ascend` 只需注册 NPU 实现即可自动路由至 `torch_npu`（CANN `aclnn`）或自有 `csrc/` AscendC 核，**一套模型定义代码同时跑通 CUDA 与昇腾！**

看清了 V1 “三层进程 + Persistent InputBatch + 插件扩展”的全局骨架之后，下一篇[Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构](/learn/inference/model-runner-v2)将直接与本篇对照，看 2026 年主流默认执行的 V2 如何彻底解耦状态与输入、将簿记推上 GPU。

## 参考与修订

- [vLLM V1 Architecture Deep Dive](https://blog.vllm.ai/2025/01/27/v1-engine-release.html)
- [vllm-project/vllm-ascend Plugin Architecture](https://github.com/vllm-project/vllm-ascend)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：解剖 vLLM V1 三进程解耦骨架、Persistent InputBatch、零气泡异步调度循环及 vllm-ascend 四大插件挂载点，配双主题架构图 `sys-vllm-arch` |
