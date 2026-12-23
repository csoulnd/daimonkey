---
title: "GLM-5.3：为什么 78 层只需独立选 21 次位置？"
type: guide
domain: inference
status: active
one_liner: "沿 L2 到 L6 追踪 IndexShare，分清复用的位置编号、本层 KV 与注意力权重。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/zai-org/GLM-5.3/blob/main/config.json
  - https://z.ai/blog
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5.3：为什么 78 层只需独立选 21 次位置？

在 1M 上下文中，即使主注意力最终只取 2048 个位置，索引器仍要从很长的历史中找出这些位置。如果相邻层需要相近的证据，可以让它们共用一次检索结果。GLM-5.3 继承 [GLM-5.2 的 IndexShare](https://huggingface.co/zai-org/GLM-5.2#introduction)（[5.3 基座说明](https://huggingface.co/zai-org/GLM-5.3#glm-53)），保留每层自己的注意力计算，但让相邻几层用同一张候选位置表。约 744B 总参数，每个 token 激活约 40B。

## 为什么 L3 已经换成 MoE，仍能用 L2 的位置？

前馈类型和索引来源是两条独立的分界线。L0–2 使用 Dense FFN，之后使用 MoE。索引方面，L0、L1 独立选择，从 L2 起每四层一组，第一层选位置，后三层沿用。于是 2 + 19 = 21 层选位置，19 × 3 = 57 层复用。

```learn-diagram
fam-glm-53
```

## 复用的是编号，哪一步还得重新算？

展开图中的 KV 实验。假设 L2 选中位置 **0 和 2**，两个位置的权重都固定为 ½。L2 读到的 V 分量是 2 和 6，输出为 **4**。L3 沿用这两个编号，却从本层读到 8 和 12，输出为 **10**。

给 L3 的位置 0 加 4，输出就从 10 变成 12。改位置 1 则没有影响，因为它没有入选。这里固定权重是为了单独观察 V。真实计算中，L3 还要用自己的 Q 和 K 重新算权重。到 L6，连候选位置也会重新选择。

## 为什么少跑 57 次索引器，主 KV 不能直接除以四？ {#显存账本与部署要点}

[GLM-5](/learn/inference/glm-5#glm-lab) 每层独立检索。换成 IndexShare，同一查询只有 **21/78** 的层独立打分和选位置，但 78 层都要为新位置写入自己的主 KV。按 BF16 紧凑存储，每层每位置需要 `(512 + 64) × 2 = 1152 B`，全栈共 **89,856 B**。这里仅计潜向量和旋转键，未计索引、对齐、复制和运行时开销。

还有一笔账是每次读多少。可见位置不超过 2048 时，候选预算足以覆盖全部位置。长序列中，稀疏内核可以按编号只取选中行，先读全部数据再加掩码的实现却未必节省流量。因此检索次数的降幅不能直接换算成整网加速比。

下一篇看 [GLM-5.3-Flash](/learn/inference/glm-53-flash) 怎样把多个索引键归成一组。这里复用的是跨层位置编号，那里改变的是候选粒度。

## 参考资料

- [Z.ai 官方型号表与总参、激活参数](https://github.com/zai-org/GLM-5#introduction)
结构与尺寸按两份公开配置核对。注意力按解码时的逻辑依赖展开，具体融合方式和物理缓存布局因实现而异。

- [GLM-5 配置](https://huggingface.co/zai-org/GLM-5/blob/main/config.json) · [GLM-5.3 配置与逐层 indexer_types](https://huggingface.co/zai-org/GLM-5.3/blob/main/config.json)
- [Transformers 的 GlmMoeDsaAttention 实现](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm_moe_dsa/modeling_glm_moe_dsa.py)
- [Z.ai Technical Blog](https://z.ai/blog)
- [CalvinXKY/InfraTech：GLM-5 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5)
