---
title: "mHC：四路残差，为什么只算一次 Attention？"
type: guide
domain: inference
status: active
one_liner: "从残差连接到 mHC，手算四路聚合、双随机混合与写回，读懂 Single-Pass 的系数交接。"
prereq: [ffn-norm]
related: []
sources:
  - https://arxiv.org/abs/2512.24880
  - https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py
version: "v1.0"
---

# mHC：四路残差，为什么只算一次 Attention？

普通残差连接把子层输出加回输入，得到 `x + F(x)`。如果每个 token 同时保留四条表示，子层应该读哪一条？Hyper-Connections（HC）把这个选择拆成三件事：读出一条输入，混合原有的流，把一次计算结果分配回各流。

## 哪个维度从 4 变成了 1？

对一个位置，把 n 条 d 维向量叠成 X，形状为 `[n,d]`。下面约定每行是一条流，省略 Norm。F 代表一个 Attention 或 FFN 子层。Attention 仍要跨位置读取历史，这里只追踪它在当前位置的输出。

```math
Y=H_{\mathrm{res}}X+H_{\mathrm{post}}\,F(H_{\mathrm{pre}}X)
```

- **读出**　`H_pre [1,n]` 对 n 行加权求和，得到一条 d 维输入。F 只处理这条合成表示。
- **保留**　`H_res [n,n]` 混合旧的 n 条流，每一行决定一条新流从各旧流读取多少。
- **注入**　`H_post [n,1]` 把同一份 d 维更新按不同系数写回，与保留项相加，Y 仍为 `[n,d]`。

DeepSeek-V4.1-Flash 的 n=4、d=5120。T 个位置从 `[T,4,5120]` 聚合为 `[T,5120]`，位置数不变。流数与注意力头数、TP 和 DP 独立。多流增加残差存储、系数投影与归并开销，Attention 和 MoE 无需各算四遍。

## 连续混合四次，哪一路会被放大？

先只看残差旁路。假如每一行的权重和都是 1.5，两个流共有的分量经过四步就会变成原来的 5.0625 倍。试着把下面的步数调到 4，再换一种矩阵。上半段计算一次完整写回，下半段只重复旁路。

```learn-diagram
mhc-lab
```

[原论文 §4.2，式 8–9](https://arxiv.org/html/2512.24880v2#S4.SS2) 对三组系数施加不同约束。读出用 sigmoid，注入用 2 × sigmoid，两者的和都不要求为 1。**只有残差混合矩阵**通过 Sinkhorn–Knopp 交替归一化行和列，论文使用 20 轮，有限步下近似双随机。

理想双随机矩阵非负，行和为 1 让每条新流成为旧流的凸组合，列和为 1 让各流总和保持不变。相反方向的分量可能相消，范数仍会缩小。加上 F 的注入项后，整个子层也没有能量守恒保证。

## Single-Pass 的读出系数是谁算的？

在 [DeepSeek 官方实现](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py#L914-L991) 中，`hc_mixes` 对每个 token 的四路状态展平投影，一次产生 4 + 4 + 16 = 24 个动态系数。关键在于 **pre 留给下一子层，post 和 comb 用于本次写回**。

| 子层 | hc_pre 读取 | hc_post 写回 | 传给下一步 |
|---|---|---|---|
| Attention | 上层 FFN 的 pre | 本次 attn_post、attn_comb | attn_pre 给本层 FFN |
| FFN | 本层 attn_pre | 本次 ffn_post、ffn_comb | ffn_pre 给下一层 |

首层从 `[1,0,0,0]` 开始。挂载 Engram 的层在进入 Block 前先更新四路。每次聚合后再做子层输入归一化，最后一次 FFN 留下的 pre 用于末端聚合，再经 Norm 和 LM Head 得到 logits。

[参考内核](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/kernel.py#L693-L725) 的 pre 在 sigmoid 后加 ε，comb 先按行 softmax 加 ε，再交替归一化。上面的手算固定系数，便于独立检查矩阵方向。可在 [V4.1 的 L19 → L20 张量流](/learn/inference/deepseek-v41-flash#v41-flow) 查看四路如何生成一份共享历史。
