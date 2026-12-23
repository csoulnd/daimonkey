---
title: "DeepSeek-V4 与 V4-Flash：CSA+HCA 混合稀疏与 mHC"
type: guide
domain: inference
status: active
one_liner: "拆解 DeepSeek-V4-Pro (1.6T) 与 V4-Flash (284B)：CSA+HCA 与 mHC。"
prereq: [glm-54]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash
version: "v0.1"
---

# DeepSeek-V4 与 V4-Flash：CSA+HCA 混合稀疏与 mHC

**滑窗只能直接读最近 128 个位置，刚被覆盖的 token 还能影响输出吗？** DeepSeek-V4-Pro 与 V4-Flash 都在局部窗口之外使用压缩历史，并通过 mHC（Manifold-Constrained Hyper-Connections）组织多流残差。原位置离开滑窗后，仍可能通过压缩表示参与注意力。

## 1. 双轨规格对照

| 型号 | 定位 | 总参数 | 单 Token 激活 | 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **DeepSeek-V4-Pro** | 超大规模高难推理旗舰 | **~1.6T** | ~49B | 1M | L0–1 为 HCA，L2 起 **CSA / HCA** 交替 + MoE + **mHC** |
| **DeepSeek-V4-Flash** | 较小规模变体 | **~284B** | ~13B | 1M | L0–1 仅滑窗，L2 起 **CSA / HCA** 交替 + MoE + **mHC** |

## 2. DeepSeek-V4-Pro（1.6T / 49B）：超大规模多机旗舰

主干采用零基层号，不计 MTP。Pro 的 61 层中，L0–L1 使用 HCA。L2 起偶数层为 CSA、奇数层为 HCA，二者都保留本层的 128 位滑窗。

### t126 为什么能进入两个压缩条目？

对照 L2 与 L3，把可见长度 N 从 127 推到 128，再推到 132。N 包含当前 token，图中只追踪单步 Decode。

- **CSA（Compressed Sparse Attention）** 每 4 位产出一行。C31 汇合 t120–127，C32 汇合 t124–131。重叠位置走不同投影分量，按学习到的分数逐通道加权汇聚。首组没有前一组，只用 t0–3。
- **HCA（Heavily Compressed Attention）** 每 128 位产出一行，H0 覆盖 t0–127。各组不重叠，当前查询读取全部已完成的压缩行。
- **共同的滑窗** 仍保留最近位置的细节。切到 N=129、选择 t0，查看槽 0 被 t128 覆盖后，t0 还在哪些压缩行里。

```learn-diagram
fam-ds-v4-pro
```

## 3. DeepSeek-V4-Flash（284B / 13B）：窗口相同，候选上限有何不同？ {#3-deepseek-v4-flash284b-13b单机-8-卡高并发甜点}

Flash 主干 43 层，L0–L1 只有滑窗，L2 起与 Pro 一样交替。选 L2、N=2052，此时两款模型都完成 513 行。Flash 最多选 512 行，Pro 最多选 1024 行，本次可读全部 513 行。

CSA 的 Indexer 独立压缩索引键、给已完成的行打分，输出行号。主 KV 压缩器另存对应的表示。切换示例排名，观察未入选的行仍留在缓存中。读一行压缩 KV 不会把它展开成原 token 列表。

```learn-diagram
fam-ds-v4-flash
```

单机可承载的并发还取决于量化格式、权重分片、缓存和工作区预算。下一篇[DeepSeek-V4.1-Flash](/learn/inference/deepseek-v41-flash)再看非对称结构下的缓存来源。

## 参考资料
- [DeepSeek-V4 技术报告](https://arxiv.org/abs/2606.19348) · [Pro 配置](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/main/config.json) · [Flash 配置](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/main/config.json)
- 参考实现中的 Compressor、Indexer 与 Attention：[Pro](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/main/inference/model.py#L254-L493) · [Flash](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/main/inference/model.py#L254-L493)。图按逻辑依赖绘制，不代表硬件执行时间线。

- [CalvinXKY/InfraTech：DeepSeek-V4 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4)
- [Hugging Face：DeepSeek-V4-Pro 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro)
- [Hugging Face：DeepSeek-V4-Flash 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash)
