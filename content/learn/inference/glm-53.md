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

GLM-5.3 的 1M 上下文让重复检索历史成为一项开销。它继承 [GLM-5.2 的 IndexShare](https://huggingface.co/zai-org/GLM-5.2#introduction)（[5.3 基座说明](https://huggingface.co/zai-org/GLM-5.3#glm-53)），保留每层自己的注意力计算，但让相邻几层用同一张候选位置表。约 744B 总参数，每个 token 激活约 40B。

## 为什么 L3 已经换成 MoE，仍能用 L2 的位置？

前馈类型和索引来源是两条独立的分界线。L0–2 使用 Dense FFN，之后使用 MoE。索引方面，L0、L1 独立选择，从 L2 起每四层一组，第一层选位置，后三层沿用。于是 2 + 19 = 21 层选位置，19 × 3 = 57 层复用。

```learn-diagram
fam-glm-53
```

## 复用的是编号，哪一步还得重新算？

假设 L2 选中的位置里有第 120 号，L3–L5 会拿到同一个编号。但 L3 取出的是自己在位置 120 写下的数据。它的查询也变了，所以这个位置在 L3 得到的注意力权重可以和 L2 不同。到 L6，索引器重新评分，入选的位置仍可能与 L2 重合。

在图下方展开 KV 实验，分别修改入选和未入选的 V。实验固定权重，只隔离观察值向量的作用。真实两层的查询、键和值都可能不同。对照 [GLM-5 的每层检索](/learn/inference/glm-5#glm-lab)。

## 显存账本与部署要点

- **权重**。按约 7440 亿参数、每个参数 1 B 粗估，权重约 744 GB。实际还要计入高精度参数、缩放因子和工作区。专家跨卡部署时，路由分布和通信重叠也影响耗时。
- **算力**。跳过的是索引打分与 Top-k。索引器只占一部分耗时，不能把 57 ÷ 78 当成整网加速比例。
- **访存**。若可见位置不超过 2048，候选预算可以覆盖全部位置。长上下文时，能否少搬数据还取决于后端是否按索引稀疏读取、缓存布局和访存合并。用稠密掩码实现同样的选择，读量未必下降。

下一篇看 [GLM-5.3-Flash](/learn/inference/glm-53-flash) 怎样把多个索引键归成一组。这里复用的是跨层位置编号，那里改变的是候选粒度。

## 参考资料

- [Z.ai 官方型号表与总参、激活参数](https://github.com/zai-org/GLM-5#introduction)
结构与尺寸按两份公开配置核对。注意力按解码时的逻辑依赖展开，具体融合方式和物理缓存布局因实现而异。

- [GLM-5 配置](https://huggingface.co/zai-org/GLM-5/blob/main/config.json) · [GLM-5.3 配置与逐层 indexer_types](https://huggingface.co/zai-org/GLM-5.3/blob/main/config.json)
- [Transformers 的 GlmMoeDsaAttention 实现](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm_moe_dsa/modeling_glm_moe_dsa.py)
- [Z.ai Technical Blog](https://z.ai/blog)
- [CalvinXKY/InfraTech：GLM-5 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5)
