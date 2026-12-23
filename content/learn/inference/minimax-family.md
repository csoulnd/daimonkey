---
title: "MiniMax 系列：历史存在哪里，这一步读多少？"
type: guide
domain: inference
status: active
one_liner: "对照固定状态、分组查询与按块选读，分清四个主干的缓存和计算范围。"
prereq: [qwen-family]
related: []
sources:
  - https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/config.json
  - https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/config.json
  - https://huggingface.co/MiniMaxAI/MiniMax-M3/blob/8f11016727d9e05be3ca12d45ce8ad88ccb2bafe/config.json
  - https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/config.json
version: "v0.4"
---

# MiniMax 系列：历史存在哪里，这一步读多少？ {#minimax-系列m25-m27-到-m3}

一条请求多出一个 token，先问缓存要不要再加一行，再问新查询会读多少行。MiniMax 的几种架构给出了不同组合。

## 三代模型怎样保留历史？ {#1-三代架构钟摆与规格对照}

| 检查点 | 文本主干 | 末位查询 |
|---|---|---|
| [M1-80k](/learn/inference/minimax-m1) | 70 Lightning + 10 Softmax | 更新定长矩阵或读完整前缀 |
| [M2.5](/learn/inference/minimax-m25) | 62 Full GQA | 6 个查询头共用一组 KV |
| [M3](/learn/inference/minimax-m3) | 3 Full + 57 MSA | L3 起每组至多选 16 块 |
| [M3.1-Flash](/learn/inference/minimax-m31-flash) | 60 MSA | L0 就有选块预算 |

## 哪一维被压缩了？ {#2-标志性结构拆解}

### M1 的时间维 {#21-minimax-01-m1用-lightning-attention-率先打破-1m-上下文墙}

Lightning 把过去的贡献累积到矩阵里。这里选用 M1-80k 的配置，MiniMax-Text-01 是另一检查点。[切换 L6 与 L7](/learn/inference/minimax-m1#m1-state)。

### M2.5 的头维 {#22-minimax-m25-m27为什么曾反潮流回到极简-full-gqa}

[查看 Q5 与 Q6 的归属](/learn/inference/minimax-m25#m25-heads)。[M2.7 配置](https://huggingface.co/MiniMaxAI/MiniMax-M2.7/blob/0a6536713b0b03f3be97494e5cf8d22f668a3164/config.json) 也列出 62 层、48 个 Q 头与 8 个 KV 头，但位置上限为 204,800，M2.5 为 196,608。两者的模型权重和服务表现不能互推。

### M3 的查询范围 {#23-minimax-m3用-msa-稀疏注意力兼得-1m-上下文与原生多模态}

<a id="m3-blocks" href="/learn/inference/minimax-m3#m3-blocks">给 M3 的历史块提分，观察谁被替换</a>。选块只改变这次访问的范围。换成 [M3.1-Flash 的 L2](/learn/inference/minimax-m31-flash#m31-prefix)，前馈仍是稠密层，但注意力已开始筛选。

## 长度翻倍，什么也会翻倍？ {#3-推理显存与瓶颈账本}

同一请求的逐位置 K/V 逻辑容量随长度增长。定长递推矩阵不随长度增长，另存多个前缀快照仍要多份空间。MSA 的选块上限也不能用作缓存容量上限。

## 部署时如何验证？ {#4-推理部署与算子适配清单}

恢复前缀后先对照连续执行的结果。测长上下文时分开记录索引开销、主注意力读量与端到端时延，注明并发、缓存精度和后端。多模态请求还要计入视觉编码与进入文本主干的位置数。

## 参考资料

[M1](https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/README.md) · [M2.5](https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/config.json) · [M3](https://huggingface.co/MiniMaxAI/MiniMax-M3/blob/8f11016727d9e05be3ca12d45ce8ad88ccb2bafe/README.md) · [M3.1-Flash](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/blob/ce7f4df87d2e05262f5775f373dac4772f134041/README.md)
