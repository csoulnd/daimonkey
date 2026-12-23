---
title: "GLM-5：每一层怎样选位置，再算注意力？"
type: guide
domain: inference
status: active
one_liner: "从 78 层主干展开 MLA、DSA 与 MoE，分清查询宽度、候选数量和专家路由。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/zai-org/GLM-5/blob/main/config.json
  - https://z.ai/blog
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5：每一层怎样选位置，再算注意力？

生成下一个 token 时，GLM-5 要回答两个问题。哪些历史位置值得看？读到它们以后，各自贡献多少？Indexer 负责筛位置，主注意力负责重新算权重。每层都重新选择。MLA 决定一个位置怎样压缩保存，DSA 决定这次查询从哪些位置取信息。

## 跨过 L2 到 L3，什么变了？

GLM-5 约有 744B 参数，每个 token 激活约 40B，支持 200K 上下文。按零基编号，前三层用 Dense FFN，后 75 层用 MoE。切换 L2 和 L3，先看上半段的 Indexer，再看残差相加后的前馈分支。

两层都用索引器筛历史位置。L3 多了一次选择，Router 从 256 个路由专家中选 8 个，另有 1 个共享专家始终参与。前一次选择影响注意力读什么，后一次选择影响哪些前馈网络参与计算。

```learn-diagram
fam-glm-5
```

## 同样写着 2048，为什么一个固定、一个会变？

从 6144 维隐藏状态得到 2048 维查询中间表示。它通往 64 个主注意力头，也为 32 个索引头提供输入。后者每头 128 维，合成位置分数，最多选 2048 个可见位置。上限与特征宽度恰好相等，两者没有乘除关系。

例如索引选中位置 2 和 6。假设某主头在这两处的缩放后分数是 0 和 ln 3，Softmax 后权重就是 ¼ 和 ¾。若 V 的某个分量分别为 8 和 12，输出为 11。只知道位置编号，算不出这个结果。这里把候选缩到两个以便手算。

## 只看部分历史，为什么还要保存其余 KV？

本次没选中的位置，下一次仍可能入选。MLA 缩小每个位置保存的状态，DSA 限制一次查询参与主注意力的位置。按 BF16 紧凑存储计，每层每位置的潜向量与位置键占 `(512 + 64) × 2 = 1152 B`，8192 个位置共 9 MiB。2048 个候选对应其中 2.25 MiB 的逻辑数据。页尾、临时展开和实际访存另计。

索引器还要用历史索引键给候选打分。即使主注意力只读取选中的行，筛选本身仍有访存开销。上面的 9 MiB 只计一层主缓存，不含这份索引状态，也不含额外的 MTP 预测分支。

[GLM-5.3](/learn/inference/glm-53#glm-lab) 改变了选位置的频率。也可查看[两代差异](/learn/inference/glm-5-and-53)。

## 参考资料

- [Z.ai 官方型号表与总参、激活参数](https://github.com/zai-org/GLM-5#introduction)

- [GLM-5 配置](https://huggingface.co/zai-org/GLM-5/blob/main/config.json) · [官方模型说明](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
- Transformers 参考实现的[逐层类型生成](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm_moe_dsa/configuration_glm_moe_dsa.py#L123-L147)与[索引和主注意力边界](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm_moe_dsa/modeling_glm_moe_dsa.py#L449-L502)。该配置没有额外指定复用模式，按默认规则每层独立选位置。
