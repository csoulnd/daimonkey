---
title: "MiniMax-M3.1-Flash：第一层就选块，为什么还说前三层是稠密的？"
type: guide
domain: inference
status: active
one_liner: "分开读注意力与前馈两组开关，核对全层 MSA 的逻辑访问范围和独立草稿头。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/config.json
  - https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/dspark/config.json
version: "v0.1"
---

# MiniMax-M3.1-Flash：第一层就选块，为什么还说前三层是稠密的？

在 L2，当前查询已经按块筛选历史，接下来的前馈仍会运行一整套稠密权重。到 L3，变的是前馈的专家路由，注意力依然按块读取。

## 同一层的两个开关各管什么？

按零基层号对齐配置。60 项 `sparse_attention_freq` 全部开启，`moe_layer_freq` 的前三项为 0。看图中上下两轨，在 L2、L3 之间切换。

<div id="mm-sheet"></div>

前三层 Dense 的中间宽度是 12,288。后面 57 层每次选择 4 个路由专家，另有 1 个共享专家，各自中间宽度为 3072。路由只决定前馈计算，不能改变该层的选块预算。

## 去掉三层全注意力，长前缀少访问多少位置？ {#m31-prefix}

固定同一个末位查询头，假设前缀恰好由完整的 128 位块组成，每组取满可选的至多 16 块。切换前缀长度，比较两个检查点前三层的逻辑查询范围。

<div id="mm-probe"></div>

在 8192 位，M3 的前三层合计有 24,576 个查询与位置配对。M3.1-Flash 合计至多 6144 个。缩短至 2048 位，16 块足以覆盖全部位置，选块上限不再带来差距。即使这时仍要为索引打分，主 KV 也按位置保存。配对数差额不能换算成端到端提速。

## DSpark 的五层要加到 60 层里吗？

发布包另有一份 `dspark/config.json`，其中草稿模型标为 5 层。采用投机解码时，草稿提出候选，目标模型验证，实际接受长度取决于候选与验证策略。普通主干前向仍按 60 层计算。模型卡还列出量化感知训练，具体缓存精度和草稿执行路径应以服务端配置为准。

## 参考资料

[官方变更说明](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/README.md) · [主干配置](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/config.json) · [草稿配置](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/dspark/config.json) · [M3 的选块实验](/learn/inference/minimax-m3#m3-blocks) · [家族对照](/learn/inference/minimax-family)
