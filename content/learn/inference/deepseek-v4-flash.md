---
title: "DeepSeek-V4-Flash：窗口只有 128 个位置，为什么还能读 512 行？"
type: guide
domain: inference
status: active
one_liner: "从前两层的滑窗进入 CSA，区分已保存的压缩行、入选行和原始位置。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/60d8d70770c6776ff598c94bb586a859a38244f1/config.json
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/60d8d70770c6776ff598c94bb586a859a38244f1/inference/model.py
  - https://arxiv.org/abs/2606.19348
version: "v0.1"
---

# DeepSeek-V4-Flash：窗口只有 128 个位置，为什么还能读 512 行？

同一个查询可以读到 128 行近期细节，外加最多 512 行压缩历史。这两个数字分别限制不同的缓存。把长度推到 2052，恰好能观察到第一条**已保存但本次未读**的压缩行。

## L1 到 L2，历史第一次多了哪条路径？

文本主干共 43 层，零基 L0、L1 只有滑窗。L2 起偶数层使用压缩稀疏注意力 CSA，奇数层使用重压缩注意力 HCA。L42 是最后一层 CSA。三类层都读最近 128 个位置。切换 L1、L2、L3，看压缩器与索引器分别在哪一层出现。

```learn-diagram
fam-ds-v4-flash
```

## 513 行都写进去了，为什么只读 512 行？

在 L2 选择 N = 2052。N 含当前 token。CSA 每 4 个位置完成一行，所以已有 **2052 ÷ 4 = 513 行**。相邻行使用重叠的输入范围，例如 C31 汇合 t120–127，C32 汇合 t124–131。每行是加权压缩后的向量，读取一行不会展开成八个原位置。

主压缩器保存内容，Indexer 另存用于检索的压缩键。查询根据索引分数最多选 512 行。选 t126，把 C31 的示例排名移到末位。C31 仍在，C32 仍可能带来 t126 的信息。改变排名只是在演示选择边界，真实分数由查询和模型权重决定。

## 多存一行会多读一行吗？

在同样的 N 下，L1 只读窗口的 128 行。L2 读 **128 + 512 = 640 行**。L3 每 128 个位置生成一行不重叠的摘要，全部读取，合计 **128 + 16 = 144 行**。窗口和压缩历史可能覆盖相同位置，行数不能当作不同 token 的数量。

L2 已有 641 行有效主数据。假设每行 512 个 BF16 分量，紧凑载荷为 641 KiB，本次选读对应 640 KiB。索引打分还要访问自己的键，压缩器也保留未完成的状态。分页、预分配、量化与内核访问方式都会影响实际占用和流量。

[Pro 的 CSA](/learn/inference/deepseek-v4-pro) 在相同窗口下可以选到 1024 行。这个上限来自检查点的 `index_topk`，不能由窗口宽度推导。

## 参考资料

[DeepSeek-V4 技术报告](https://arxiv.org/abs/2606.19348) · [Flash 层配置](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/60d8d70770c6776ff598c94bb586a859a38244f1/config.json) · [压缩与索引](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/60d8d70770c6776ff598c94bb586a859a38244f1/inference/model.py#L280-L434) · [主注意力](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/60d8d70770c6776ff598c94bb586a859a38244f1/inference/model.py#L435-L550) · [两款规格对照](/learn/inference/deepseek-v4)

图按官方参考实现的单步 Decode 展开。主干计数不包含额外的 MTP 层，mHC 在每个子层前混合四路残差、计算后写回。前三层按 token ID 查路由表，之后由隐藏状态决定路由。
