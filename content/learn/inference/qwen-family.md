---
title: "Qwen 系列：同样三层 GDN，第四层怎样读历史？"
type: guide
domain: inference
status: active
one_liner: "对照 Qwen3.5-397B-A17B 的全注意力与 Qwen3.8-Flash-Next 的微块检索。"
prereq: [hunyuan-hy4-flash]
related: []
sources:
  - https://huggingface.co/Qwen/Qwen3.5-397B-A17B/blob/8472618112abcbd45acbcdc58436aff4233c23f7/config.json
  - https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/812d96e10a0dd82b69d749e68693698cf6c36daa/config.json
version: "v0.4"
---

# Qwen 系列：同样三层 GDN，第四层怎样读历史？ {#qwen-系列qwen38-flash-nextqwen4-预览}

两款文本主干都按三层 Gated DeltaNet（GDN）加一层注意力的节奏重复。差异在第四层最明显。对同一段 8192 个位置的可见前缀，前者允许查询访问全部位置，后者先选微块。

## 1. 架构脉络与核心规格

| 检查点 | 文本主干 | 参数口径 | 每 token 激活 |
|---|---|---|---|
| [Qwen3.5-397B-A17B](/learn/inference/qwen35-397b-a17b) | 45 GDN + 15 Full GQA | 397B | 17B |
| [Qwen3.8-Flash-Next](/learn/inference/qwen38-flash-next) | 36 GDN + 12 QSA | 125B，另有 51B 查表与 4B MTP | 约 6B |

两者原生上下文均为 262,144 个 token。下文只对照这两个检查点。

## 2. 标志性结构拆解

### Qwen3.5：漏掉一份状态会怎样？ {#21-演进基线-qwen353gdn-1full-线性混合栈}

保存了全注意力层的 K/V，仍无法据此恢复上层的递推矩阵。

<a id="q35-state" href="/learn/inference/qwen35-397b-a17b#q35-state">进入 L2 / L3 实验，比较完整恢复和漏恢复</a>

### Qwen3.8-Flash-Next：选中一块会读什么？ {#22-qwen38-flash-nextqwen4-预览gdn-qsa4-路-gr-与-51b-外置-n-gram}

QSA 用四个位置作为一个选择单位。8192 个位置组成 2048 块，当前查询最多选择其中 512 块，再访问这些块对应的逐位置 K/V。

<a id="q38-block" href="/learn/inference/qwen38-flash-next#q38-block">进入微块实验，切换可见长度与块号</a>

## 3. 推理显存与瓶颈账本

两款的注意力层都保留每个位置的主 K/V。稀疏选择可以限制单次查询的逻辑范围，实际读取多少还与内核有关。GDN 另存卷积历史和递推矩阵，保留多个前缀快照会增加占用。

## 4. 推理部署与算子适配清单

验证前缀恢复时，先比较同一边界下连续执行和恢复执行的输出。评估 QSA 时，再区分索引打分、主注意力读写和查表传输。仅凭激活参数量推不出所需卡数或单 token 时延。

## 参考资料

[3.5 模型卡](https://huggingface.co/Qwen/Qwen3.5-397B-A17B/blob/8472618112abcbd45acbcdc58436aff4233c23f7/README.md) · [3.8 预览模型卡](https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/812d96e10a0dd82b69d749e68693698cf6c36daa/README.md) · [后续家族对照：MiniMax](/learn/inference/minimax-family)
