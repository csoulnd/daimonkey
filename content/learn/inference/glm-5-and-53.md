---
title: "GLM-5 与 GLM-5.3：MLA(DSA) 与 IndexShare"
type: guide
domain: inference
status: active
one_liner: "拆解 GLM-5 旗舰基座与 GLM-5.3 的 1M 上下文 IndexShare 索引复用。"
prereq: [model-families-intro]
related: []
sources:
  - https://z.ai/blog
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5 与 GLM-5.3：MLA(DSA) 与 IndexShare

**GLM-5**（744B / 40B）与 **GLM-5.3**（753B / 40B）是智谱 GLM-5 世代的旗舰基座双子星：前者完成了从 GQA 到 **MLA + DeepSeek Sparse Attention（DSA）+ 细粒度 MoE** 的代际跨越，后者则用 **IndexShare** 跨层复用索引器把旗舰主干推进到 **1M 超长上下文**。

## 1. 核心规格对照

| 型号 | 定位 | 总参 / 激活 | 上下文 | 核心架构变化 |
|---|---|---|---|---|
| **GLM-5** | 初代 5 系旗舰基座 | ~744B / ~40B | 200K | 前 3 层 Dense + 75 层 MoE（256 选 8 + 共享专家）、MLA(DSA)、MTP |
| **GLM-5.3** | 复杂编码与 Agent 旗舰 | ~753B / ~40B | **1M** | 沿用 750B 级 MoE 主干 + **DSA + IndexShare** 跨块复用索引器 |

## 2. GLM-5：确立 MLA(DSA) + 细粒度 MoE 骨架

GLM-5（78 层）前 3 层保持 Dense FFN 稳住早期特征分布，后 75 层全面切换为 **MLA + DSA 稀疏注意力 + 256 路由专家 Top-8 + 共享专家 + MTP**：

```learn-diagram
fam-glm-5
```

## 3. GLM-5.3：用 `IndexShare` 砍掉 1M 索引重复算力

当上下文拉到 **1M** 时，即便轻量级 Lightning Indexer 每层各自重算一遍，累计开销依然可观。**GLM-5.3** 引入 **IndexShare**——让相邻稀疏注意力块共享并复用同一个 Indexer 的 Top-K 选块结果，大幅省去重复检索 FLOPs：

```learn-diagram
fam-glm-53
```

## 4. 显存账本与部署要点

- **权重与并行**：FP8 权重约 750 GB，通常以多机大 EP（或 16 卡节点）部署，配合 EPLB 热点专家均衡与 TBO 双微批掩盖 All-to-All 通信；
- **1M 瓶颈转移**：开启 IndexShare 后，长上下文瓶颈主要集中在稀疏 MLA 的非连续 KV 页读取与 EP 通信重叠。

下一篇[GLM-5.3-Flash：Linear+Sparse、IndexPool 与 mHC](/learn/inference/glm-53-flash)将拆解智谱如何重新设计 320B/18B 高吞吐多模态底座。

## 参考资料
数据核对日期：2026-12-08。

- [Z.ai Technical Blog](https://z.ai/blog)
- [CalvinXKY/InfraTech：GLM-5 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5)
