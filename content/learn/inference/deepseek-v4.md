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

| 型号 | 检索预算 | 总参数 | 单 Token 激活 | 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **DeepSeek-V4-Pro** | CSA 至多选 1024 行 | **~1.6T** | ~49B | 1M | L0–1 为 HCA，L2 起 **CSA / HCA** 交替 + MoE + **mHC** |
| **DeepSeek-V4-Flash** | CSA 至多选 512 行 | **~284B** | ~13B | 1M | L0–1 仅滑窗，L2 起 **CSA / HCA** 交替 + MoE + **mHC** |

## 2. Pro 的前两层能读多远？ {#2-deepseek-v4-pro16t-49b超大规模多机旗舰}

在 129 个可见位置中，窗口只保留 t1–128。Pro 的 L0 已完成一行覆盖 t0–127 的 HCA 表示，仍有通往 t0 的路径。Flash 的 L0 在这个位置只能直接读取窗口。

### t126 为什么能进入两个压缩条目？

切到 L2，两款模型都按 4 个位置的步长生成重叠条目。t126 属于相邻两行的输入范围，两行的完成时刻相差 4 步。

<a id="v4pro-cache" href="/learn/inference/deepseek-v4-pro#v4pro-cache">进入 Pro 实验，跟踪 C31 和 C32 的形成</a>

## 3. Flash 何时第一次必须舍弃候选？ {#3-deepseek-v4-flash284b-13b单机-8-卡高并发甜点}

从头连续解码到 N = 2052，两款模型的 CSA 层各有 513 个完整压缩条目。Pro 可以全读，Flash 这次最多读 512 个。没读的那行仍在缓存，下一个查询可以重新选择。

<a id="v4flash-cache" href="/learn/inference/deepseek-v4-flash#v4flash-cache">进入 Flash 实验，改变一行的示例排名</a>

## 参考资料
- [DeepSeek-V4 技术报告](https://arxiv.org/abs/2606.19348) · [Pro 配置](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/main/config.json) · [Flash 配置](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/main/config.json)
- 参考实现中的 Compressor、Indexer 与 Attention：[Pro](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro/blob/main/inference/model.py#L254-L493) · [Flash](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash/blob/main/inference/model.py#L254-L493)。图按逻辑依赖绘制，不代表硬件执行时间线。

- [CalvinXKY/InfraTech：DeepSeek-V4 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4)
- [Hugging Face：DeepSeek-V4-Pro 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro)
- [Hugging Face：DeepSeek-V4-Flash 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash)
