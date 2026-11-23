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

如果只用原生 PyTorch 写一个 `for` 循环跑 `model.generate()`，在单条请求上似乎能出字，但一旦放进真实生产环境，吞吐往往不到硬件理论峰值的 **5%–10%**。原因很现实：

- **请求长度极度异构**：同一秒进来的请求，有的 Prompt 只有 200 token，有的是 128K 的代码仓库上下文；有的输出 30 个字就结束，有的思考链要吐 16K token；
- **两阶段负载互相打架**：重计算的 Prefill 和重带宽的 Decode 挤在同一张卡上，稍有调度不当就会让线上用户的打字机手感出现秒级卡顿；
- **显存像操作系统物理内存一样稀缺且动态变化**：无法提前知道一条对话最终要生成多长，静态预分配会直接浪费掉 60% 以上 HBM；
- **Python 调度与通信气泡吃掉极速模型的红利**：当新一代 Flash 模型（如 `Qwen3.8-Next` 6B 激活、`MiniMax-M2.5` 10B 激活）单步 Decode 耗时压到 5–10 毫秒级时，哪怕 1 毫秒的 Python 调度或跨卡同步气泡就是 10%–20% 的吞吐损失！

因此，以 **vLLM V1**、**SGLang** 以及面向昇腾生态的 **vllm-ascend** 为代表的现代推理引擎，本质上都演化成了一套面向 GPU/NPU 的**微型操作系统**：有自己的进程解耦、微秒级调度器、虚拟分页显存管理器、多级缓存、分布式通信编排以及静态图执行器。

## 2. 本卷 10 篇的阅读路线与边界

本卷共 10 篇——除本篇导读外，其余 9 篇主干沿着“先见骨架（V1 → V2）、再拆机制、最后交棒算子层”的主线依次展开：

1. **[请求的一生与框架骨架（vLLM V1）](/learn/inference/framework-lifecycle)**：先看清 vLLM V1 的三层进程拓扑（`API Server → EngineCore → Worker/ModelRunner`）、零气泡异步调度循环，以及 `vllm-ascend` 插件接入点；
2. **[Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构](/learn/inference/model-runner-v2)**：保留 V1 基线直接对照，拆解 V2（MRV2）如何通过 `RequestState` 固定槽位解耦、`StagedWriteTensor` 增量写入、GPU 原生输入准备与 `vllm_ascend/worker/v2/` 彻底消灭执行核瓶颈；
3. **[批处理与调度](/learn/inference/batching-scheduling)**：拆解从 Static Batching → Continuous Batching → Chunked Prefill → PD 分离的四代演进，看调度器如何平衡 TTFT 与 ITL；
4. **[显存与 KV 管理](/learn/inference/kv-memory-management)**：拆解 PagedAttention 分页映射、Automatic Prefix Caching 哈希树共享（Copy-on-Write）、GDN/SSM 混合状态快照，以及 HBM → DRAM → SSD 多级 KV 卸载；
5. **[分布式并行编排](/learn/inference/parallel-communication)**：从第五卷切分理论进入工程落地——TP/DP/PP/EP 混合拓扑、MoE 路由热点均衡（EPLB）与双批次通算掩盖（TBO）；
6. **[长上下文推理服务](/learn/inference/long-context-serving)**：直面 128K–1M 服务难题——Context Parallel（PCP/DCP）、稀疏索引调度与超长序列的显存/时延治理；
7. **[系统视角量化优化](/learn/inference/quantization-memory)**：从工程选型视角看 W8A8 / FP8 / W4A16 / FP4 / KV 量化如何联动精度、显存与吞吐，以及加载期权重重排策略；
8. **[投机解码系统机制](/learn/inference/speculative-decoding)**：拆解 Draft / MTP / Eagle 如何把单步 Decode 变成小批验证，以及如何与连续批调度、KV 回滚无缝协作；
9. **[编译、图执行与算子边界](/learn/inference/compilation-execution)**：作为本卷压轴，在理解全部动态 Shape 与分布式边界后，彻底讲清 `torch.compile`、Piecewise CUDA Graph / ACL Graph 如何消除 Host 派发开销，并把接口契约干净交棒给第七卷《推理核心算子与硬件后端》。

> **卷间边界约定**：本卷聚焦**系统层的架构、算法、状态管理与调度编排**；至于每一个核心计算步骤落到 GPU CUDA / 昇腾 CANN 上到底由哪组真实内核执行（例如 FIA、FlashMLA、Grouped GEMM、MC2 通算融合），留到下一卷《推理核心算子与硬件后端》逐族深挖。

接下来进入第 2 篇[请求的一生与框架骨架：EngineCore、调度与插件扩展](/learn/inference/framework-lifecycle)，先把整个引擎的“骨骼”立起来。

## 参考与修订

- [vLLM Blog: vLLM V1 — A Major Upgrade to vLLM's Core Architecture](https://blog.vllm.ai/2025/01/27/v1-engine-release.html)
- [vLLM Official Documentation](https://docs.vllm.ai/en/latest/)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：建立第五卷理论瓶颈到第六卷九大系统优化机制的全景映射与阅读路线，配双主题系统加速地图 SVG（`sys-overview-map`） |
| 2026-11-23 | v0.2 | 新增 Model Runner V2（MRV2）章节至本卷导读路线，形成 V1 与 V2 直接对照 |
