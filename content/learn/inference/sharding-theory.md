---
title: "多卡切分与资源分析：TP、PP、DP、EP 的显存、算力与通信账"
type: guide
domain: inference
status: active
one_liner: "从显存、带宽、时延与通信量四维，理论对比 DP、TP、PP、EP 多卡切分策略。"
prereq: [kv-cache-basics]
related: []
sources:
  - https://arxiv.org/abs/1909.08053
  - https://jax-ml.github.io/scaling-book/inference/
version: "v0.1"
---

# 多卡切分与资源分析：TP、PP、DP、EP 的显存、算力与通信账

前两篇我们站在单卡（或逻辑单池）算清了时间账与空间账。但在真实部署里，只要出现以下两种情况之一，就必须引入**多卡切分（Sharding / Parallelism）**：

1. **装不下（显存容量瓶颈）**：例如 `GLM-5.3`（753B）、`DeepSeek-V4-Pro`（1.6T），单卡 80GB/141GB HBM 根本放不下静态权重；
2. **跑不快（算力或 HBM 带宽瓶颈）**：即使模型单卡勉强能放下（如 32B/70B），单卡的 3.35 TB/s 带宽或 TFLOPS 无法满足业务要求的严格 TTFT / TPOT 时延红线。

多卡切分本质上是一笔**资源置换交易**：你用**切分某个维度**换取了单卡显存下降、带宽聚合或吞吐扩张，但必然要付出对应的**集合通信（Collective Communication）或流水线气泡代价**。本篇只做理论层面的资源与通信账分析（具体的通信计算重叠算子、DeepEP 与 NCCL/HCCL 工程调优留到第七卷《并行与通信》）。

先看四种核心切分策略的全景对照图：

```learn-diagram
theory-sharding-svg
```

## 1. 四种核心切分策略：切什么、省什么、花什么？

### 1.1 DP（Data Parallelism，数据并行）：切请求，零推理通信

- **切分方式**：每张卡（或每个实例）保存一份**完整模型权重**，把到来的并发请求 `Batch` 拆开分给不同副本独立处理；
- **资源收益**：不减少单卡权重显存，也不能降低单个请求的 TTFT / TPOT；但系统总 KV 池容量和**系统总吞吐近乎线性扩展 `N` 倍**；
- **通信代价与互联要求**：推理前向过程**零卡间通信**（仅有前端网关分发请求），对卡间互联带宽零要求，普通跨机以太网即可水平扩容。

### 1.2 TP（Tensor Parallelism，张量并行）：切层内矩阵与注意力头，专攻低时延

- **切分方式**：按 Megatron 经典的**列切 + 行切**把同一层内的权重矩阵拆到 `N` 张卡上——Attention 按头数拆 `W_Q/W_K/W_V`（列切）与 `W_O`（行切），FFN 先列切 `W_gate/W_up` 再行切 `W_down`；
- **资源收益**：
  - 单卡权重显存与 KV Cache 均**严格降为 `1/N`**；
  - 更关键的是，`N` 张卡**并行从各自 HBM 读取 `1/N` 权重**，等效聚合了接近 **`N` 倍的 HBM 带宽与 `N` 倍的峰值算力**——因此 **TP 是唯一能直接大幅压低单请求 TTFT 与 Decode TPOT 的切分策略！**
- **通信代价（高频、强同步）**：每经过 1 层 Transformer，Attention 的 `W_O` 之后和 FFN 的 `W_down` 之后各产生 **1 次 `AllReduce`**（每层 2 次，整网 `L` 层共 `2L` 次），且直接挡在主干前向路径上！
- **单卡 Ring AllReduce 理论流量公式**（批次 token 数 `T`，隐藏维 `D`，激活精度 `b` 字节）：

```text
Bytes_per_AR_per_rank = 2 · ((N - 1) / N) · T · D · b
```

代入一组真实数字感受它的威力（Python 精确验算，`TP=8, L=80, D=8192, BF16`）：

- **Decode 小并发（`T = 1`）**：单次 AllReduce 张量仅 **16 KB**，带宽几乎用不满，160 次同步全卡在**微秒级通信启动延迟（Latency-bound）**上（哪怕每次 10 μs 也要白白花掉 1.6 ms）；
- **Prefill（`T = 4096`）**：单次张量达 **64 MB**，80 层 160 次 AllReduce 累计每卡流量高达 **17.50 GB**！走机内 **450 GB/s NVLink** 仅约 **38.9 ms**；一旦跨 PCIe（50 GB/s）就会暴涨到 **350 ms** 彻底拖垮性能！
- **铁律**：**TP 几乎必须严格限制在具备高带宽机内互联（NVLink / HCCS）的单节点内**（常见 `TP = 2 / 4 / 8`），且 `TP` 不能超过 GQA 的 `n_kv` 头数（否则 KV 会被迫重复存储）。

### 1.3 PP（Pipeline Parallelism，流水线并行）：按层切分，专攻跨机装超大模型

- **切分方式**：把 `L` 层 Transformer 切成 `N` 段（Stage），每张卡/每个节点只负责连续的 `L/N` 层；
- **资源收益**：单卡权重和 KV 均分 `1/N`，轻松把跨节点才能装下的超大模型放进集群；
- **代价与局限**：
  - 单个请求必须**依次串行**流过 Stage 0 → Stage 1 → … → Stage N-1，因此 **PP 无法降低单请求的 TTFT 或 TPOT**（反而因跨段转发略微增加延迟）；
  - 若请求太少，其余 Stage 会处于空闲等待，形成**流水线气泡（Bubble）**，必须靠持续流入的 Micro-batch 填满流水才能换取高吞吐；
- **通信代价与互联要求**：相邻 Stage 之间只需做**点对点（P2P）激活传递**，每次仅传 1 份 `[T, D]` 激活张量，总通信量比 TP 少一个数量级——非常契合跨节点相对低带宽的网络。

### 1.4 EP（Expert Parallelism，专家并行）：MoE 专属，按专家切分

- **切分方式**：面向 `GLM-5.3 / DeepSeek-V4 / Qwen3.8-Next / HY4 / MiniMax-M3` 这类大规模 MoE，把 `E` 个路由专家均匀分布到 `N` 张卡上（每卡只存 `E/N` 个专家）；
- **资源收益**：
  - 完美均分最吃显存的庞大专家总参（降为 `1/N`）；
  - 相比对细粒度小专家强行做 TP（会把本来就很窄的单个专家矩阵切得太碎、矩阵核吃不饱），**EP 保留了每个专家完整的矩阵维度**，计算效率高得多；
- **通信代价与瓶颈**：每层 MoE 前后各需 1 次 **`All-to-All`**（`Dispatch` 把 token 发往命中专家所在卡，`Combine` 把结果收回原卡），通信量与路由 `Top-k` 成正比；同时高度敏感于**路由热点不均**——只要某张卡上的热门专家收到了远超平均数的 token，全网所有卡都得等它算完才能 `Combine`！
- **互联要求**：中高到极高（机内 NVLink / HCCS 或高带宽跨机 IB / RoCE RDMA）。

> 补充：**CP（Context Parallelism，上下文并行）** 是面向 128K–1M 超长 Prompt 的补充切分维度——把单条超长序列沿长度 `S` 切到多卡共同做 Prefill，避免单卡激活爆炸和超长 TTFT（跨卡传递 K/V 块，具体 Ring / Ulysses 实现留到第七卷《长上下文推理》）。

## 2. 一张表总结：切分策略 ➔ 硬件资源账本

| 切分策略 | 切分维度 | 单卡权重 | 单卡 KV | 单请求时延（TTFT/TPOT） | 系统总吞吐 | 集合通信原语 | 匹配的硬件互联层 |
|---|---|---|---|---|---|---|---|
| **DP** | 请求 Batch | `1×`（不省） | 总池 `N×` | 不变 | **近线性 `N×`** | 无（仅路由） | 跨机普通网络 |
| **TP** | 层内矩阵 / 头 | **`1/N`** | **`1/N`**（`N≤n_kv`） | **显著下降**（聚带宽/算力） | 提升 | 每层 **2×AllReduce** | **机内 NVLink / HCCS** |
| **PP** | 模型层数 `L` | **`1/N`** | **`1/N`** | 略增（串行+转发） | 需 Micro-batch 填满 | 段间 **P2P Send/Recv** | 跨机以太网 / IB |
| **EP** | MoE 专家数 `E` | 专家 **`1/N`** | 不切（常配 DP/TP） | 视通信与热点而定 | **大幅提升**（MoE） | 每层 **2×All-to-All** | **NVLink/HCCS 或高带宽 RDMA** |

## 3. 生产级混合切分的直觉选型法则

把本卷四篇的理论串起来，面对任意一台或多台集群，选切分方案只需要按顺序问三个问题：

1. **先算显存账（第三篇）**：单卡能装下权重 + 目标并发 KV 吗？装不下就必须切权重（Dense 优先机内 `TP`，跨机补 `PP`；MoE 优先 `EP`）；
2. **再算时延红线（第二篇）**：装得下但单卡 Decode TPOT / Prefill TTFT 超标吗？超标就在机内高带宽域开 **`TP`** 聚合 HBM 带宽与算力；
3. **最后扩总吞吐**：满足单请求时延红线后，剩下的卡全开 **`DP`**（对超大 MoE 常在 Attention 侧走 `DP` 省 KV 同步、在 MoE 侧走大 `EP` 摊平专家显存），实现吞吐线性扩展。

到这里，第五卷《推理理论分析》全部收官——我们用纯粹的物理与数学模型算清了**阶段资源、Roofline 算力带宽、显存状态与多卡切分**四笔硬账。下一卷[推理系统与优化：系统加速地图与 vLLM V1 全景](/learn/inference/system-intro)将正式进入真实推理引擎，看调度器、PagedAttention、EPLB/TBO、量化、投机解码与 Piecewise 图执行如何把这些理论上限榨成真实线上吞吐！

## 参考与修订

文中 TP=8（L=80, D=8192, BF16）Decode 16 KB 与 Prefill 17.50 GB 通信流量及 NVLink/PCIe 耗时测算均已在 Python 3.12 实测验算通过。

- [Shoeybi et al., Megatron-LM: Training Multi-Billion Parameter Language Models Using Model Parallelism](https://arxiv.org/abs/1909.08053)
- [Austin et al., How to Scale Your Model: Parallelism & Inference](https://jax-ml.github.io/scaling-book/inference/)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：从显存、带宽、时延与通信量四维理论拆解 DP/TP/PP/EP（及 CP）切分策略与互联硬件匹配，配双主题对照图 `theory-sharding-svg` |
