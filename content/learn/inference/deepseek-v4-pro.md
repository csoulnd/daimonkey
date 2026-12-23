---
title: "DeepSeek-V4-Pro：t126 为什么能进入两个压缩条目？"
type: guide
domain: inference
status: active
one_liner: "跟踪同一位置在局部窗口、重叠压缩和非重叠压缩中的写入与读取。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/b5968e9190ef611bbf34a7229255be88a0e937c1/config.json
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/b5968e9190ef611bbf34a7229255be88a0e937c1/inference/model.py
  - https://arxiv.org/abs/2606.19348
version: "v0.1"
---

# DeepSeek-V4-Pro：t126 为什么能进入两个压缩条目？

第 128 个 token 到达时，t126 还在滑窗里，也已进入压缩行 C31。再走四步，它还会进入 C32。要解释这三条路径，先分清**每隔多久写一行**和**这一行用到了哪些位置**。

## 为什么第一层就能读到窗口外的信息？

主干共 61 层。按零基编号，L0、L1 使用重压缩注意力 HCA，L2 起交替运行压缩稀疏注意力 CSA 与 HCA，最后的 L60 是 CSA。所有层都保留最近 128 个位置。切换 L0 和 L2，留意哪条路径需要额外计算索引。

```learn-diagram
fam-ds-v4-pro
```

## 步长是 4，为什么 C31 覆盖 8 个位置？

在 L2，压缩器把一组投影分量留给本组，另一组留给下一行。每凑满 4 个位置，就把前一组和当前组的相应分量按通道加权汇聚。首行没有前一组，只用 t0–3。**同一个位置在相邻两行中的贡献可以不同**。

把 N 从 127 调到 128，再调到 132。N 含当前 token，编号从 0 起。N = 127 时 C31 还差 t127。N = 128 时 C31 汇合 t120–127。N = 132 时 C32 汇合 t124–131。t126 两次参与压缩，既没有复制成两个原始 token，也没有离开窗口。

切到 L3。HCA 每 128 个位置完成一行，各组不重叠。N = 132 时只有 H0 覆盖 t0–127，后四个位置还没形成新行。当前查询会读取全部已完成的 HCA 行。

## 环形槽 0 被覆盖后，t0 还在哪里？

选择 N = 129、t0。t128 占用了原来的窗口槽 0，但在 L3 仍能读到 H0。回到 L2，t0 的信息进入了 C0 和 C1。CSA 用独立的压缩索引键给候选打分，最多取 1024 个行号，再读取对应的主缓存。读出的是聚合表示，不能还原其中每一个原位置。

同样取 N = 132，L2 有 128 个窗口行和 33 个压缩行，L3 则有 128 + 1 行。若每行 512 个分量都按 BF16 紧凑存放，两层有效主数据各为 **161 KiB、129 KiB**。这只估算逻辑载荷，未计索引键、压缩缓冲、对齐与预分配，也无法直接推出实际访存或时延。

## 参考资料

[DeepSeek-V4 技术报告](https://arxiv.org/abs/2606.19348) · [Pro 层配置](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/b5968e9190ef611bbf34a7229255be88a0e937c1/config.json) · [压缩与索引](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/b5968e9190ef611bbf34a7229255be88a0e937c1/inference/model.py#L280-L434) · [主注意力](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/b5968e9190ef611bbf34a7229255be88a0e937c1/inference/model.py#L435-L550) · [两款规格对照](/learn/inference/deepseek-v4)

图按官方参考实现的单步 Decode 展开。主干计数不包含额外的 MTP 层，mHC 在每个子层前混合四路残差、计算后写回。前三层按 token ID 查路由表，之后由隐藏状态决定路由。
