---
title: "MiniMax 系列：M2.5 / M2.7 到 M3"
type: guide
domain: inference
status: active
one_liner: "复盘 MiniMax 架构钟摆：M1 线性混合、M2.5 极简 GQA 到 M3 稀疏。"
prereq: [hunyuan-family]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/minimax_m_2_5
  - https://arxiv.org/abs/2501.08313
version: "v0.4"
---

# MiniMax 系列：M2.5 / M2.7 到 M3

在 2025–2026 年的所有中国大模型厂商里，**MiniMax** 走出了一条极具工程启发意义的“架构钟摆”路线：

- **第一代（MiniMax-01 / M1）**：大胆押注 **Lightning Attention（线性注意力）+ Softmax 混合 MoE**，最早将上下文推到 **1M**；
- **第二代（MiniMax-M2.5 / M2.7）**：为了 Agent 与 Coding 的极速落地和零算子摩擦，果断回归 **极简 Full GQA + FP8 块量化 MoE（229B / 仅 10B 激活）**；
- **第三代（MiniMax-M3 / M3.1-Flash）**：再次向 **1M 上下文 + 原生多模态** 进军，推出自研 **MSA（MiniMax Sparse Attention）** 稀疏注意力（428B / 22–23B 激活）。

## 1. 三代架构钟摆与规格对照

| 型号 | 总参数 / 激活参数 | 上下文 | 注意力与核心特征 | 工程取舍逻辑 |
|---|---|---|---|---|
| **MiniMax-01 / M1** | ~456B / ~45.9B | 1M | **Lightning Attention（线性）+ Softmax 混合 MoE** | 率先用线性注意力打破 1M 上下文墙，但 45.9B 激活与线性召回折中仍有优化空间 |
| **MiniMax-M2.5 / M2.7** | **~229B / ~10B** | 192K–200K | **极简 Full GQA + FP8 块量化 MoE** | 放弃实验性线性层，用极小 **10B 激活** + 成熟 Full GQA 算子生态把 Agent/Coding 速度与稳定性做到极致 |
| **MiniMax-M3 / M3.1-Flash** | **428B / ~22–23B**（+600M ViT） | **1M** | **MSA（MiniMax Sparse Attention）** + 128 专家 Top-4 + 原生多模态 | 解决 M2 在 200K 以上的 `O(L²)` 墙，1M 极限长度较 M2 全注意力提速 **9×–15×** |

## 2. 标志性结构拆解

### 2.1 MiniMax-01 / M1：用 Lightning Attention 率先打破 1M 上下文墙

**MiniMax-01 / M1（456B 总参 / 45.9B 激活，80 层）** 采用了 `7×Lightning Attention（线性）+ 1×Softmax Attention` 的经典 7:1 混排结构，最早把开源/商用大模型上下文拉到了 **1M**；但也暴露了两个现实短板——45.9B 激活参数对单步 Decode 依然偏重，且线性递归状态的精确检索与 Prefix Caching 适配复杂度高：

```learn-diagram
fam-mm-m1
```

### 2.2 MiniMax-M2.5 / M2.7：为什么曾“反潮流”回到极简 Full GQA？

M2.5 / M2.7（229B 总参 / 仅 ~10B 激活）给了 AI Infra 工程师一个极其宝贵的启示：**不是所有线上业务都必须上最复杂的魔改注意力**。

- 在 200K 以内的 Agent / Coding 主流区间里，**标准 GQA + FP8 块量化**可以 100% 吃满 vLLM / SGLang 最成熟的 FlashAttention-3 / FlashInfer 与 CUDA Graph 生态，几乎零适配坑；
- 仅 **~10B 激活参数** 让单步 Decode 读取权重极少，轻松跑出百 token/s 级响应速度，特别适合多轮高频调工具的 Agent 循环。

```learn-diagram
fam-mm-m25
```

### 2.3 MiniMax-M3：用 `MSA` 稀疏注意力兼得 1M 上下文与原生多模态

当上下文需求进一步跨过 200K 迈向 **1M** 且引入图文视频交错（Computer-Use Agent）时，M2 的 Full GQA 撞上了不可回避的 `O(L²)` 算力墙。**MiniMax-M3** 给出的解法是：

- **MSA（MiniMax Sparse Attention）**：自研稀疏注意力机制，替代纯稠密注意力扫描，把 1M 长度的 Prefill 与 Decode 耗时压低 **9×–15×**，且保留了比纯线性注意力更稳的长程精确召回；
- **428B / 128 专家 Top-4（~22–23B 激活）**：采用偏中粗粒度的 Top-4 路由，相比动辄 Top-8/16 的超细粒度路由，减少了一定的 Grouped GEMM 碎片与跨卡 Dispatch 扇出；
- **原生多模态 + M3.1-Flash 路由档**：内置约 600M 视觉编码器直接处理图文视频交错序列，同时提供面向高并发低成本路由的 **M3.1-Flash** 变体。

```learn-diagram
fam-mm-m3
```

## 3. 推理显存与瓶颈账本

- **M2.5 / M2.7（229B / 10B，FP8）**：权重约 ~230 GB，单机 4–8 卡极易部署；因为走标准 GQA，长上下文（150K+）时需重点核算 KV Cache 占比（可叠加 FP8 KV 量化）；
- **M3（428B / 22–23B）**：FP8 权重约 ~430 GB，单机 8 卡 80G/96G 可从容驻留并留出充足 KV 池；借助 MSA 稀疏访问，1M 上下文不再被二次方 Prefill 算力锁死。

## 4. 推理部署与算子适配清单

1. **M2.5 / M2.7 是最省心的基准标杆**：标准 GQA + FP8 块量化 MoE 在主流 GPU / NPU 引擎上开箱即用，重点调优 **FP8 Grouped GEMM**、**Prefix Cache** 与 **CUDA/ACL Graph 分桶**；
2. **M3 重点核对 MSA 稀疏内核与视觉流**：部署 M3 时需确保推理后端启用原生 MSA 稀疏内核（避免回退稠密路径导致 1M 性能暴跌），并合理隔离视觉编码器与语言主干的批处理调度；
3. **选型启示**：若业务上下文稳定在 128K–200K 以内且极看重算子成熟度与极低单步延迟，M2.5/2.7 这类极简小激活 GQA 路线依然极具竞争力；若强依赖 1M 上下文与原生多模态，则切入 M3 / GLM-5.3-Flash / DeepSeek-V4.1-Flash / HY4-Flash 等新一代稀疏混合底座。

至此，「模型家族概览」全卷六篇收官。下一卷[推理理论分析：推理各阶段的运算特点与资源需求](/learn/inference/request-lifecycle)将正式从静态模型结构迈入动态推理定量分析，依次算清阶段资源特征、Roofline 算力与带宽、显存状态总账及多卡切分理论。

## 参考与修订

数据核对日期：2026-11-23（整理自 MiniMax 官方发布、MiniMax-01 技术报告与 CalvinXKY/InfraTech 模型档案）。

- [CalvinXKY/InfraTech：MiniMax-M2.5 架构图与模型卡片](https://github.com/CalvinXKY/InfraTech/tree/main/models/minimax_m_2_5)
- [MiniMax-01 Technical Report（Lightning Attention 混合 MoE）](https://arxiv.org/abs/2501.08313)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：复盘 MiniMax-01/M1（Lightning Linear）→ M2.5/2.7（229B/10B 极简 Full GQA+FP8）→ M3/M3.1-Flash（428B/22B MSA 稀疏多模态）三代演进与部署清单，配交互图 `fam-minimax-evo` |
| 2026-11-23 | v0.2 | 将 4 格交互文字卡替换为 MiniMax 三代架构钟摆并排拓扑双主题 SVG 图（`fam-minimax-arch`） |
| 2026-11-23 | v0.3 | 升级为 InfraTech 风格可交互计算流架构浏览器（支持切换 M1 / M2.5-2.7 / M3 三代并逐节点追踪前向计算流程） |
| 2026-11-23 | v0.4 | 取消顶栏跨型号切换，拆分为 `fam-mm-m1`、`fam-mm-m25`、`fam-mm-m3` 三张独立单型号交互计算流图并下沉至各对应小节 |
