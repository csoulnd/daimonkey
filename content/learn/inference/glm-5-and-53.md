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

生成一个 token 时，模型要决定**看哪些位置**，还要决定**给选中的位置分配多少注意力权重**。GLM-5 在每层单独做这两件事。GLM-5.3 让一部分层沿用前面选好的位置，但仍用本层的数据计算权重。

## 1. 核心规格对照

| 型号 | 定位 | 总参 / 激活 | 上下文 | 核心架构变化 |
|---|---|---|---|---|
| **GLM-5** | 初代 5 系旗舰基座 | ~744B / ~40B | 200K | 前 3 层 Dense + 75 层 MoE（256 选 8 + 共享专家）、MLA(DSA)、MTP |
| **GLM-5.3** | 复杂编码与 Agent 旗舰 | ~753B / ~40B | **1M** | 沿用 750B 级 MoE 主干 + **DSA + IndexShare** 跨块复用索引器 |

## 2. GLM-5：一行向量怎样穿过 78 层？ {#2-glm-5确立-mladsa-细粒度-moe-骨架}

从零编号，L0–L2 使用稠密前馈层，L3–L77 使用 MoE。两段都有注意力。在 GLM-5，跨过 L2 到 L3 这条边界，前馈从 Dense 换成 MoE，索引仍由各层独立计算。

```learn-diagram
fam-glm-5
```

## 3. GLM-5.3：为什么少跑索引器，仍要读本层 KV？ {#3-glm-53用-indexshare-砍掉-1m-索引重复算力}

在下图展开 L3，沿虚线找到索引来源，再点 KV Cache 看被读取的数据属于哪一层。假设 L2 选中的位置里有第 120 号，L3–L5 会拿到同一个编号。但 L3 取出的是自己在位置 120 写下的数据。它的查询也变了，所以这个位置在 L3 得到的注意力权重可以和 L2 不同。到 L6，索引器重新评分，入选的位置仍可能与 L2 重合。

```learn-diagram
fam-glm-53
```

## 4. 显存账本与部署要点

- **权重**。按约 7500 亿参数、每个参数 1 B 粗估，权重约 750 GB。实际还要计入高精度参数、缩放因子和工作区。专家跨卡部署时，路由分布和通信重叠也影响耗时。
- **算力**。跳过的是索引打分与 Top-k。索引器只占一部分耗时，不能把 57 ÷ 78 当成整网加速比例。
- **访存**。若可见位置不超过 2048，候选预算可以覆盖全部位置。长上下文时，能否少搬数据还取决于后端是否按索引稀疏读取、缓存布局和访存合并。用稠密掩码实现同样的选择，读量未必下降。

下一篇看 [GLM-5.3-Flash](/learn/inference/glm-53-flash) 怎样把多个索引键归成一组。这里复用的是跨层位置编号，那里改变的是候选粒度。

## 参考资料
结构与尺寸按两份公开配置核对。注意力按解码时的逻辑依赖展开，具体融合方式和物理缓存布局因实现而异。

- [GLM-5 配置](https://huggingface.co/zai-org/GLM-5/blob/main/config.json) · [GLM-5.3 配置与逐层 indexer_types](https://huggingface.co/zai-org/GLM-5.3/blob/main/config.json)
- [Transformers 的 GlmMoeDsaAttention 实现](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm_moe_dsa/modeling_glm_moe_dsa.py)
- [Z.ai Technical Blog](https://z.ai/blog)
- [CalvinXKY/InfraTech：GLM-5 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5)
