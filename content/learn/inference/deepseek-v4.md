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

如果说 DeepSeek-V3 / V3.2 凭借 MLA + 细粒度 MoE + DSA 奠定了 2025 年的高效推理基线，那么 2026 年的 **DeepSeek-V4-Pro** 与 **DeepSeek-V4-Flash** 则通过 **浅层 SWA + 深层 CSA / HCA 交替混合稀疏** 与 **mHC（Manifold-Constrained Hyper-Connections）** 多流残差约束，把标准 MoE 主干平稳推上了 **1.6T 参数与 1M 上下文**。

## 1. 双轨规格对照

| 型号 | 定位 | 总参数 | 单 Token 激活 | 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **DeepSeek-V4-Pro** | 超大规模高难推理旗舰 | **~1.6T** | ~49B | 1M | 浅层 SWA + **CSA / HCA** 交替 + MoE + **mHC** |
| **DeepSeek-V4-Flash** | 单机 8 卡高并发主力 | **~284B** | ~13B | 1M | 浅层 SWA + **CSA / HCA** 交替 + MoE + **mHC** |

## 2. DeepSeek-V4-Pro（1.6T / 49B）：超大规模多机旗舰

V4-Pro 将 **CSA（Compressed Sparse Attention）** 与 **HCA（Heavily Compressed Attention）** 交替排布，配合 mHC 流形约束多流残差稳住 1.6T 级梯度与激活尺度；部署上依赖多机大 EP + PD 分离与 DeepEP 通信计算重叠：

```learn-diagram
fam-ds-v4-pro
```

## 3. DeepSeek-V4-Flash（284B / 13B）：单机 8 卡高并发甜点

V4-Flash 沿用完全同源的 SWA + CSA / HCA 与 mHC 骨架，把 FP8 权重压至约 **284 GB**、单步激活压至 **13B**，单机 8 卡即可轻松驻留并为 1M 上下文和高并发 Batch 留出充裕 HBM：

```learn-diagram
fam-ds-v4-flash
```

下一篇[DeepSeek-V4.1-Flash：CED 非对称双塔、FP4 KV 与 Engram](/learn/inference/deepseek-v41-flash)将精读 DeepSeek 面向重输入 Agent 的革命性非对称主力架构。

## 参考资料
数据核对日期：2026-12-08。

- [CalvinXKY/InfraTech：DeepSeek-V4 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4)
- [Hugging Face：DeepSeek-V4-Pro 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro)
- [Hugging Face：DeepSeek-V4-Flash 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash)
