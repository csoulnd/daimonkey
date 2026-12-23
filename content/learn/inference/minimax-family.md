---
title: "MiniMax 系列：M2.5 / M2.7 到 M3"
type: guide
domain: inference
status: active
one_liner: "复盘 MiniMax 架构钟摆：M1 线性混合、M2.5 极简 GQA 到 M3 稀疏。"
prereq: [qwen-family]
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

**多写一个 token，主注意力为什么反而少读 127 个位置？** 看 MiniMax-M3 文本主干的一个 query。前 3 层做全注意力，L3–59 才走 MSA（零基）。

- **MSA** 把可见位置按 128 个一块分组。每组查询头选至多 16 块，当前块必选且占一个名额。2048 个位置刚好装满，追加一个位置就得让出一整个历史块。
- **MoE** 在前馈层从 128 个路由专家选 4 个。这和注意力选块是两次独立选择，跨卡流量还取决于专家放置和通信合并。
- **多模态** 输入进入语言主干后，按序列位置观察选块。下图只对应 MiniMax-M3，不外推到 M3.1-Flash。

```learn-diagram
fam-mm-m3
```
<details><summary>核对 M3 的层型、打分公式和强制选块</summary><a href="https://huggingface.co/MiniMaxAI/MiniMax-M3/blob/main/config.json#L102-L234">模型配置</a> · <a href="https://arxiv.org/html/2606.13392v1#S3.SS1">技术报告 §3.1，式 6–8</a> · <a href="https://github.com/MiniMax-AI/MSA/blob/main/tests/smoke/test_sparse_topk_forced.py#L23-L56">官方强制选块测试</a></details>

## 3. 推理显存与瓶颈账本

- **M2.5 / M2.7（229B / 10B，FP8）**：权重约 ~230 GB，单机 4–8 卡极易部署；因为走标准 GQA，长上下文（150K+）时需重点核算 KV Cache 占比（可叠加 FP8 KV 量化）；
- **M3（428B / 22–23B）**：按每参数 1 字节粗算，权重约 428 GB。当前 query 没选中的历史仍可能被后续 query 选中。判断能否部署 1M 上下文还需核算全量缓存、索引、工作区和并发。

## 4. 推理部署与算子适配清单

1. **M2.5 / M2.7 是最省心的基准标杆**：标准 GQA + FP8 块量化 MoE 在主流 GPU / NPU 引擎上开箱即用，重点调优 **FP8 Grouped GEMM**、**Prefix Cache** 与 **CUDA/ACL Graph 分桶**；
2. **M3 重点核对 MSA 稀疏内核与视觉流**：部署 M3 时需确保推理后端启用原生 MSA 稀疏内核（避免回退稠密路径导致 1M 性能暴跌），并合理隔离视觉编码器与语言主干的批处理调度；
3. **选型启示**：若业务上下文稳定在 128K–200K 以内且极看重算子成熟度与极低单步延迟，M2.5/2.7 这类极简小激活 GQA 路线依然极具竞争力；若强依赖 1M 上下文与原生多模态，则切入 M3 / GLM-5.3-Flash / DeepSeek-V4.1-Flash / HY4-Flash 等新一代稀疏混合底座。

回看 M2.5 的 GQA，48 个查询头只对应 8 个 KV 头。输入翻倍，哪些数据也会翻倍？下一卷从[一条请求的执行过程](/learn/inference/request-lifecycle)开始，先找出 KV 在哪一步写入、在哪一步被反复读取。

## 参考资料
数据核对日期：2026-11-23（整理自 MiniMax 官方发布、MiniMax-01 技术报告与 CalvinXKY/InfraTech 模型档案）。

- [CalvinXKY/InfraTech：MiniMax-M2.5 架构图与模型卡片](https://github.com/CalvinXKY/InfraTech/tree/main/models/minimax_m_2_5)
- [MiniMax-01 Technical Report（Lightning Attention 混合 MoE）](https://arxiv.org/abs/2501.08313)
