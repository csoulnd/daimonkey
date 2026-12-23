---
title: "GLM-5 与 GLM-5.3：MLA(DSA) 与 IndexShare"
type: guide
domain: inference
status: active
one_liner: "对照两代的检索频率、缓存归属与部署成本，进入各自独立的结构图。"
prereq: [model-families-intro]
related: []
sources:
  - https://z.ai/blog
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5 与 GLM-5.3：MLA(DSA) 与 IndexShare

生成一个 token 时，模型要决定**看哪些位置**，还要决定**给选中的位置分配多少注意力权重**。GLM-5 在每层单独做这两件事。GLM-5.3 让一部分层沿用前面选好的位置，但仍用本层的数据计算权重。

## 1. 核心规格对照

| 型号 | 总参 / 每 token 激活 | 上下文 | 独立选位置的层数 |
|---|---|---|---|
| **GLM-5** | 约 744B / 40B | 200K | 78 层 |
| **GLM-5.3** | 约 744B / 40B | 1M | 21 层，其余 57 层复用位置 |

## 2. GLM-5：一行向量怎样穿过 78 层？ {#2-glm-5确立-mladsa-细粒度-moe-骨架}

从零编号，L0–L2 使用稠密前馈层，L3–L77 使用 MoE。两段都有注意力。在 GLM-5，跨过 L2 到 L3 这条边界，前馈从 Dense 换成 MoE，索引仍由各层独立计算。

[进入 GLM-5 主图，检查每层的 Indexer 与候选预算](/learn/inference/glm-5#glm-lab)

## 3. GLM-5.3：为什么少跑索引器，仍要读本层 KV？ {#3-glm-53用-indexshare-砍掉-1m-索引重复算力}

从 L2 到 L5，GLM-5 各层独立选位置，GLM-5.3 只由 L2 选择。两者都要执行四次主注意力。到 L6，两个模型都会重新选择。

<span id="g-list"></span><a id="glm-lab" href="/learn/inference/glm-53#glm-lab">进入 GLM-5.3 主图，追踪位置来源并改变 V</a>

## 4. 两代的主 KV 容量差在哪里？ {#4-显存账本与部署要点}

固定序列长度，按相同紧凑 BF16 主缓存口径，每个位置每层都要保存 512 维潜向量和 64 维位置键。跨层复用能减少索引计算，却不能把主缓存容量直接除以四。实际收益还取决于序列长度、索引开销以及后端读取方式。

## 参考资料

- [Z.ai 官方型号表与总参、激活参数](https://github.com/zai-org/GLM-5#introduction)
结构与尺寸按两份公开配置核对。注意力按解码时的逻辑依赖展开，具体融合方式和物理缓存布局因实现而异。

- [GLM-5 配置](https://huggingface.co/zai-org/GLM-5/blob/main/config.json) · [GLM-5.3 配置与逐层 indexer_types](https://huggingface.co/zai-org/GLM-5.3/blob/main/config.json)
- [Transformers 的 GlmMoeDsaAttention 实现](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm_moe_dsa/modeling_glm_moe_dsa.py)
- [Z.ai Technical Blog](https://z.ai/blog)
- [CalvinXKY/InfraTech：GLM-5 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5)
