---
title: "MiniMax-M2.5：48 个查询头为什么只存 8 组 KV？"
type: guide
domain: inference
status: active
one_liner: "从 Q5 到 Q6 观察分组边界，再算 8192 个位置的 KV 容量与跨页增量。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/config.json
  - https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/modeling_minimax_m2.py
version: "v0.1"
---

# MiniMax-M2.5：48 个查询头为什么只存 8 组 KV？

Q0 和 Q5 看到相同的键和值，输出仍可能不同。它们拿着各自的查询向量，分别计算注意力权重。到 Q6，连读取的 K/V 也换了一组。

## 62 层都用全注意力，节省发生在哪里？

每层都把 3072 维输入投影为 48 个查询头、8 个键头和 8 个值头，每头 128 维。沿图中的 Query 和 KV Cache 两条线看，两者在注意力中汇合，只有 K/V 需要跨步保留。

<div id="mm-sheet"></div>

全注意力允许末位查询访问整个可见前缀。分组查询（GQA）缩小了 KV 的头数，时间维仍按位置增长。按主干线性层和嵌入粗估约 229B 参数，每步按 256 个专家中选 8 个估算约 10B 激活，未单列辅助预测模块。

## Q5 切到 Q6，要再分配一页吗？ {#m25-heads}

按连续头编号，查询头 h 读取第 `⌊h / 6⌋` 组 KV。试着跨过头的分界，再把输入从 8192 改为 8193。只有第二次操作改变了缓存容量。

<div id="mm-probe"></div>

按单请求、单逻辑设备、无前缀命中、BF16 KV 算，每层每位置 `2 × 8 × 128 × 2 = 4096 B`，62 层合计 248 KiB。8192 个已写位置共 1984 MiB。假设每页 16 位且按需分配，第 8193 位会让每层新开一页，合计多预留 3968 KiB，只有 248 KiB 已写入。这里不计页表、并行副本或预分配。

## 权重已经是 FP8，为什么还按 BF16 算 KV？

这个检查点给出 FP8 权重块 128 × 128 和动态激活量化。缓存精度要另查运行配置。即使六个头共享一组 KV，是否能复用一次物理读取也取决于内核。估算显存容量不能据此预测吞吐。

## 参考资料

[模型配置](https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/config.json) · [投影、QK 归一化与残差](https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/modeling_minimax_m2.py#L236-L357) · [KV 容量](/learn/inference/kv-cache-basics) · [家族对照](/learn/inference/minimax-family)
