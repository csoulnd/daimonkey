---
title: "本章导读：系统加速地图与 vLLM V1 / V2 全景"
type: guide
domain: inference
status: active
one_liner: "将第五卷理论瓶颈映射为 V1/V2 框架骨架、调度、显存、并行、量化与图编译。"
prereq: [sharding-theory]
related: []
sources:
  - https://blog.vllm.ai/2025/01/27/v1-engine-release.html
  - https://docs.vllm.ai/en/latest/
version: "v0.2"
---

# 本章导读：系统加速地图与 vLLM V1 / V2 全景

在第五卷《推理理论分析》中，我们用纯粹的数学与硬件物理量算清了四笔硬账：Prefill 算力密集与 Decode 访存密集的天然撕裂、Roofline 拐点下小 Batch 与长上下文的带宽泥潭、KV Cache 与激活峰值的显存墙，以及多卡切分带来的通信账。

进入第六卷《推理系统与优化》，核心问题从「**理论上限在哪**」切换到「**推理引擎如何在真实多并发线上流量下，通过调度、内存治理、并行编排、量化、投机与图编译，尽可能逼近那道理论上限**」。

先看一张本卷的全景加速地图——每一项系统机制都精准对应第五卷的一道物理瓶颈：

```learn-diagram
sys-overview-map
```

## 1. 为什么现代推理引擎必须是一套“微型操作系统”？

单条请求能生成文本，为什么多用户同时接入后还会排队？要分开看每轮谁能入批、哪些 KV 已占用显存，以及主机什么时候能提交下一轮。

- **请求长度极度异构**：同一秒进来的请求，有的 Prompt 只有 200 token，有的是 128K 的代码仓库上下文；有的输出 30 个字就结束，有的思考链要吐 16K token；
- **两阶段负载互相打架**：重计算的 Prefill 和重带宽的 Decode 挤在同一张卡上，稍有调度不当就会让线上用户的打字机手感出现秒级卡顿；
- **KV 随请求增长**：按最大长度预留会闲置空间，按页分配可以减少预留浪费，但仍有尾页和管理开销。
- **准备与计算有依赖**：假设一次设备计算用 6 ms，准备工作用 1.2 ms。若完全串行，间隔为 7.2 ms。只有独立工作能被隐藏，详见[异步调度算例](/learn/inference/framework-lifecycle#2-零气泡异步调度循环如何把-cpu-耗时藏在-gpu-计算后面)。

因此，以 **vLLM V1**、**SGLang** 以及面向昇腾生态的 **vllm-ascend** 为代表的现代推理引擎，本质上都演化成了一套面向 GPU/NPU 的**微型操作系统**：有自己的进程解耦、微秒级调度器、虚拟分页显存管理器、多级缓存、分布式通信编排以及静态图执行器。

## 2. 本卷 11 篇的阅读路线与边界 {#2-本卷-10-篇的阅读路线与边界}

<span id="engine-scope">本卷共 11 篇</span>——除本篇导读外，其余 10 篇沿着“V1 引擎与 V2 Runner、再拆机制、最后检验服务就绪”的主线依次展开：

1. **[请求的一生与框架骨架（vLLM V1）](/learn/inference/framework-lifecycle)** 对照前端、引擎与设备进程，找出异步提交后仍要等待的结果。
2. **[Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构](/learn/inference/model-runner-v2)** V2 指 Worker 内的执行器代际。RequestState 保留跨步状态，设备按本轮映射取数。CPU 仍需调度、准备部分元数据和处理输出。
3. **[批处理与调度](/learn/inference/batching-scheduling)**：拆解从 Static Batching → Continuous Batching → Chunked Prefill → PD 分离的四代演进，看调度器如何平衡 TTFT 与 ITL；
4. **[显存与 KV 管理](/learn/inference/kv-memory-management)**：拆解 PagedAttention 分页映射、Automatic Prefix Caching 哈希树共享（Copy-on-Write）、GDN/SSM 混合状态快照，以及 HBM → DRAM → SSD 多级 KV 卸载；
5. **[分布式并行编排](/learn/inference/parallel-communication)**：从第五卷切分理论进入工程落地——TP/DP/PP/EP 混合拓扑、MoE 路由热点均衡（EPLB）与双批次通算掩盖（TBO）；
6. **[长上下文推理服务](/learn/inference/long-context-serving)**：直面 128K–1M 服务难题——Context Parallel（PCP/DCP）、稀疏索引调度与超长序列的显存/时延治理；
7. **[系统视角量化优化](/learn/inference/quantization-memory)**：从工程选型视角看 W8A8 / FP8 / W4A16 / FP4 / KV 量化如何联动精度、显存与吞吐，以及加载期权重重排策略；
8. **[投机解码系统机制](/learn/inference/speculative-decoding)**：拆解 Draft / MTP / Eagle 如何把单步 Decode 变成小批验证，以及如何与连续批调度、KV 回滚无缝协作；
9. **[编译、图执行与算子边界](/learn/inference/compilation-execution)**：区分 `torch.compile` 和运行时图回放。图可以减少重复派发。没有命中图、需要更新参数或执行图外算子时，主机仍有工作。
10. **[生产服务与探针](/learn/inference/serving-readiness)** 判断何时接入、摘流、恢复或排空。

> **卷间边界约定**：本卷聚焦**系统层的架构、算法、状态管理与调度编排**；至于每一个核心计算步骤落到 GPU CUDA / 昇腾 CANN 上到底由哪组真实内核执行（例如 FIA、FlashMLA、Grouped GEMM、MC2 通算融合），留到下一卷《推理核心算子与硬件后端》逐族深挖。

接下来进入第 2 篇[请求的一生与框架骨架：EngineCore、调度与插件扩展](/learn/inference/framework-lifecycle)，先把整个引擎的“骨骼”立起来。

## 参考资料
- [vLLM Blog: vLLM V1 — A Major Upgrade to vLLM's Core Architecture](https://blog.vllm.ai/2025/01/27/v1-engine-release.html)
- [vLLM Official Documentation](https://docs.vllm.ai/en/latest/)
