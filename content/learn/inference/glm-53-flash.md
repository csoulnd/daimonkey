---
title: "GLM-5.3-Flash：Linear+Sparse、IndexPool 与 mHC"
type: guide
domain: inference
status: active
one_liner: "拆解 320B/18B 混合多模态底座：Linear+Sparse、IndexPool 与 mHC。"
prereq: [glm-5-and-53]
related: []
sources:
  - https://z.ai/blog
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5.3-Flash：Linear+Sparse、IndexPool 与 mHC

**GLM-5.3-Flash / FlashX** 并非把 GLM-5.3 简单剪枝缩小，而是面向推理经济性重新设计的 **320B 总参 / 18B 激活** 原生多模态底座（1M 输入 / 128K 长输出）。

## 1. 三件套架构突破

1. **Hybrid Attention（Linear + Sparse 混合栈）**：多数层用线性注意力的定长递归状态吸收局部与中程依赖，仅在周期全局层走稀疏注意力，将注意力算力较 GLM-5.3 压低 **~3.01×**；
2. **IndexPool（加权池化压缩索引缓存）**：针对 1M 长度下 Indexer Key 缓存本身膨胀的问题，通过加权池化压缩索引向量，配合混合栈将整模 KV Cache 体积较 GLM-5.3 压低 **~4.44×**；
3. **mHC（Manifold-Constrained Hyper-Connections）**：用受流形约束的多流超连接替代传统单路残差，在仅 18B 激活下守住长程推理与多模态收敛稳定性。

```learn-diagram
fam-glm-53-flash
```

## 2. 显存账本与部署清单

- **单机 8 卡甜点**：FP8 权重约 ~320 GB，单机 8×80G/96G 可轻松驻留并留出充裕 KV 池，18B 轻激活配合 FlashX 档位可冲刺 **200+ tok/s**；
- **KV / State 双管理器**：推理引擎必须同时维护线性层的定长递归 State 与稀疏层的 Paged KV + IndexPool 缓存（Prefix Cache 复用时线性层需做 State Snapshot Checkpoint）；
- **多模态与 128K 长输出调度**：防范视觉编码器与 Prefill 抢占调度气泡，并合理设置长输出 KV 抢占水位。

下一篇[GLM-5.4：Loop Transformer、Damp Gates 与混合 KV](/learn/inference/glm-54)将深入智谱最新的 26–28×2–24 循环深度旗舰。

## 参考资料
数据核对日期：2026-12-08。

- [Z.ai Technical Blog](https://z.ai/blog)
- [智谱开放平台：GLM-5 系列文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
