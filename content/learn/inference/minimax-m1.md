---
title: "MiniMax-M1-80k：为什么 L6 的状态不随历史变长，L7 的 KV 却一直增长？"
type: guide
domain: inference
status: active
one_liner: "沿一组八层追踪 Lightning 的衰减矩阵与 Softmax 保留的逐位置 K/V。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/config.json
  - https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/modeling_minimax_m1.py
version: "v0.1"
---

# MiniMax-M1-80k：为什么 L6 的状态不随历史变长，L7 的 KV 却一直增长？

一段前缀从 8K 增到 64K，L6 仍只需要每头一张矩阵。紧接着的 L7 要保留八倍的 K/V。两个层收到相同数量的 token，差异来自它们保留历史的方式。

## 八层里，哪一层还能逐位置回看？

从零编号，每组前七层用 Lightning Attention，最后一层用 Softmax。选 L6 的 State，再切换到 L7 的 KV Cache。看绿色支路是否保留了时间维。

<div id="mm-sheet"></div>

80 层共 70 个线性层、10 个全注意力层。模型卡给出的 1M 是原生上下文口径，型号中的 80K 是思考预算。配置里的位置上限也不能直接当作训练长度。

## 写入一次，旧信息去了哪里？ {#m1-state}

只看一个头。已有状态时，参考实现先衰减，再把当前的键和值做外积写入，最后用当前查询读出。用行向量表示，`Sₜ = ρ Sₜ₋₁ + kₜᵀ vₜ`，`oₜ = qₜ Sₜ`。每步都写回同一张 128 × 128 矩阵。

<div id="mm-probe"></div>

示例把 N 当作追加前的长度，层图显示这段前缀的最后一步。这里只保留一个标量，固定 k = q = 1、ρ = 0.5。实际衰减由头和层决定。许多历史可以累积成相同状态，无法单凭 S 取回某个位置原来的 V。并行处理一段输入时，官方实现另算块内贡献和块前状态。

## 为什么恢复前缀还要两类缓存？

单序列单层的 64 张矩阵共有 1,048,576 个元素。若按 FP32 存储，合计 4 MiB。L7 只保存 8 组 KV，但每组都保留位置。按 BF16 算，每个位置新增 `2 × 8 × 128 × 2 = 4096 B`，8K 时为 32 MiB。这里分别假定精度，未计并行复制和对齐。

续算同一前缀，要找回该边界的矩阵和对应的逐位置 KV。如果为多个前缀保留快照，矩阵也会有多份。固定的是单份状态的尺寸。

## 参考资料

[模型卡](https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/README.md) · [层型配置](https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/config.json) · [Lightning 递推与门控](https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/modeling_minimax_m1.py#L261-L334) · [残差来源](https://huggingface.co/MiniMaxAI/MiniMax-M1-80k/blob/8d1494b1a260e22040d5b9b2eb332eb44500b34d/modeling_minimax_m1.py#L1022-L1058) · [家族对照](/learn/inference/minimax-family)
