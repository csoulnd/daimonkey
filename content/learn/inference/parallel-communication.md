---
title: "分布式并行编排：TP/DP/PP/EP、EPLB 与通算掩盖"
type: guide
domain: inference
status: active
one_liner: "拆解大 MoE 生产级 DP+EP 混合并行、EPLB 热点负载均衡与 TBO 双微批通算掩盖。"
prereq: [kv-memory-management]
related: []
sources:
  - https://github.com/deepseek-ai/DeepEP
  - https://github.com/deepseek-ai/EPLB
  - https://docs.vllm.ai/en/latest/serving/data_parallel_deployment/
version: "v0.1"
---

# 分布式并行编排：TP/DP/PP/EP、EPLB 与通算掩盖

第五卷最后一篇我们已经从理论上算清了 DP、TP、PP、EP 各自切什么、省什么显存以及新增哪类通信原语。但当工程团队真正把 **DeepSeek-V4（1.6T）/ GLM-5.3（753B）/ HY4（770B）** 这类超大 MoE 模型搬上多机集群时，直接套教材里的纯 TP 或纯 EP 依然会跑得很慢——因为线上还有三个必须靠系统编排才能化解的硬骨头：

1. **Attention 与 MoE 的并行需求互相打架**；
2. **MoE 路由热点不均导致“一卡过载、全网干等”**；
3. **All-to-All / AllReduce 同步通信挡在主干路径上吃掉大量时间**。

先看现代超大 MoE 分布式推理的“三板斧”全景图：

```learn-diagram
sys-parallel-tbo
```

## 1. 超大 MoE 的黄金拓扑：Attention 走 DP + MoE 走大 EP

为什么生产级 DeepSeek / GLM / Qwen 大规模 MoE 部署，越来越普遍采用 **「Attention 侧 Data Parallel（DP）+ MoE 侧大 Expert Parallel（EP）」**（常简称 `DP Attention + Large EP`），而不是全网无脑开 `TP=8`？

### 1.1 为什么 Attention 不再盲目开大 TP？

- GQA 按头切分时，TP 大于 KV 头数可能引入复制。例如 8 个 KV 头分给 16 个 rank，每个 rank 保留一个完整头，集群共 16 份头数据，是逻辑总量的 2 倍。MLA 要按潜向量的实际布局另算。
- **Attention DP** 把不同请求分给不同副本。若副本内部不再切分 Attention，每条请求可由本地 KV 服务。切换到专家并行仍可能需要重排与通信。

### TP 切分之后，哪些 KV 留在本卡？ {#execution-case}

以 M2.5 为例，62 层、头维 128、BF16。单个位置占 2 × 62 × 8 × 128 × 2 B = 248 KiB。先看 TP=4、PP=1，KV 头均分且不复制。

| 输入刚处理完 | 全模型逻辑量 | 每个 rank |
|---|---:|---:|
| 查询头 / KV 头 | 48 / 8 | 12 / 2 |
| 每个位置的 KV（62 层） | 248 KiB | 62 KiB |
| 8192 个位置 | 1984 MiB | 496 MiB |

按头切分后，每组仍有 6 个查询头。若输出投影按行切分，得到完整输出还要归约部分和。每卡 KV 减为四分之一，不代表生成延迟也减为四分之一。

### 1.2 进入 MoE 层时切换为大 EP（宽专家并行）

每个 DP 组保管自己请求的历史 KV。进入 MoE，门控为当前 token 选专家，分发激活（dispatch），再把专家结果加权合并回原组（combine）。多个组的 token 可能凑成更大的专家批次，也可能一起挤向同一张卡。[回到八卡图，选 D 看两次命中](#dep-lab)。

在 [vLLM v0.30.0 的 EP 配置](https://docs.vllm.ai/en/v0.30.0/serving/expert_parallel_deployment/)中，固定 PP = PCP = 1，开启 EP 时专家并行规模为 TP × DP。关闭 EP 时，专家层默认在 TP × DP 范围内做张量并行。图里画的是逻辑路由，实际通信取决于后端和序列并行配置，未必对应两次 All-to-All。

[各 DP 组要对齐前向](https://docs.vllm.ai/en/v0.30.0/serving/data_parallel_deployment/)，空闲组也可能执行占位前向。比较方案时要一起测组内归约、跨组分发和最忙专家的等待时间。

> **工程权衡**：若业务优先极致低延迟（如单用户极速体验，Batch 很小），机内 Attention 侧仍可采用小 `TP`（如 `TP=2/4`）聚合带宽；若业务优先高并发吞吐与长上下文 KV 容量，则优先 **Attention DP + 宽 EP**（甚至配合 PD 分离，P 节点与 D 节点采用完全不同的 DP/TP/EP 配比）。

## 2. 破解路由长尾：EPLB（Expert Parallelism Load Balancer）

在大规模 MoE 推理中，理论账本往往假设“所有专家均匀分摊 token”，但真实世界里**路由存在强烈的领域倾斜**（例如代码请求集中命中少数编程专家，中文问答集中命中少数语言专家）：

- 只要某张卡上的热门专家 `E7` 分到了 3 倍于均值的 token，由于 `All-to-All Combine` 是一道严格同步栅栏，**其余几十张算完的卡只能原地空等 `E7` 所在卡**，整体吞吐直接被最慢的那张卡拖垮！

**EPLB（专家并行负载均衡）** 用一套非常优雅的系统机制化解了这一难题：

1. **物理专家 > 逻辑专家（冗余槽位）**：比如模型原本有 256 个逻辑专家，系统在多卡上多分配 32 个冗余物理专家槽位（共 288 个物理槽位）；
2. **在线热度统计 + 热点复制**：运行期后台统计每个逻辑专家的真实命中频次，给最热门的专家分配 **2 个甚至多个物理副本**，分散部署到不同 GPU/NPU 上，并在路由时把发往该热门专家的 token 均匀分摊给各个副本；
3. **低开销周期重排**：每隔一段时间（如数分钟），系统根据最新负载画像做一次分级贪心重打包，通过异步权重迁移平滑更新物理映射，在不中断线上服务的前提下把跨卡尾延迟压平。

## 3. 把通信藏进计算背后：TBO（Two-Batch Overlap）与多流掩盖

即便用上高速 NVLink / HCCS 或 400Gbps IB/RoCE RDMA，大 EP 下的 `All-to-All` 通信依然可能吃掉单步 25%–40% 的时间。解决之道不是死等通信变快，而是**让通信流与计算流双轨并发**：

### 3.1 TBO（Two-Batch Overlap，双微批重叠）

在 vLLM 与 DeepSeek 推理引擎中，系统把当前到达的大批次在通道维度一分为二，拆成 **微批 A** 和 **微批 B**，交错推进：

- 当 **微批 A** 发起 `All-to-All Dispatch` 占用通信引擎（RDMA / NVLink）时，GPU 计算单元丝毫不停，立刻切去算 **微批 B 的 Attention**；
- 当 **微批 A** 开始算重计算的 `MoE Grouped GEMM` 时，通信引擎同步传输 **微批 B 的 `Dispatch`**；
- 当 **微批 A** 发起 `Combine` 时，计算单元正好在算 **微批 B 的 `MoE`**！

只要单微批的通信耗时 `T_comm ≤ T_compute`，整段跨卡通信就会被完美隐藏在计算时间轴下面！

### 3.2 Shared Expert 与通信多流重叠

在 DeepSeek / GLM / HY4 等包含 **Shared Expert（共享专家）** 的架构里，由于每个 token 必然要经过共享专家（完全不依赖路由分发！），框架（如 `vllm-ascend` 的 `moe_mlp.py`）还会把 **共享专家的计算** 放到独立计算流上，专门用来掩盖 **路由专家的 `Dispatch` / `Combine` 通信**——一举两得！

> **注意生效前提**：TBO 需要当前批次有足够多的 token 可拆成两半；在低并发（小 Batch）Decode 下，强行切半反而会降低 GEMM 算术强度，此时主要依靠底层硬件的**低延迟定制通信核**（如 DeepEP Low-Latency / Ascend MC2，第七卷详解）。

接下来进入[长上下文推理服务：Context Parallel 与稀疏索引调度](/learn/inference/long-context-serving)，看多卡协同如何进一步攻克 128K–1M 超长序列的服务难题。

## 参考资料
- [DeepSeek-AI: DeepEP — Efficient Expert-Parallel Communication Library](https://github.com/deepseek-ai/DeepEP)
- [DeepSeek-AI: EPLB — Expert Parallelism Load Balancer](https://github.com/deepseek-ai/EPLB)
- [vLLM Data Parallel & Expert Parallel Deployment Guide](https://docs.vllm.ai/en/latest/serving/data_parallel_deployment/)
