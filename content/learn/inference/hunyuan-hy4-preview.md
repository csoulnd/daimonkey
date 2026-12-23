---
title: "混元 HY4-Preview：Gated DSA、IndexCache 与 MTP"
type: guide
domain: inference
status: active
one_liner: "拆解腾讯混元 770B 旗舰 HY4-Preview：Gated DSA、IndexCache 与 MTP。"
prereq: [deepseek-v41-flash]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
version: "v0.1"
---

# 混元 HY4-Preview：Gated DSA、IndexCache 与 MTP

腾讯混元 4（**HY4**）采用清晰的旗舰 + 轻量主力双轨布局。本篇先拆解拉高通用推理天花板的 **770B 旗舰 HY4-Preview**（78 层、49B 激活、1M 上下文），下一篇精读极致性价比主力 **HY4-Flash**。

## 1. 核心架构拆解

- **Gated DSA + IndexCache**：在 DSA 稀疏注意力上引入显式门控抑制长程噪声，并通过 **IndexCache** 跨层复用稀疏索引，避免 78 层深网在 1M 窗口下反复全量打分；
- **4 路并行超连接残差（iHC）**：以恒等约束多流残差稳住 78 层超深主干的信息通量与训练稳定性；
- **256 选 8 + 1 共享专家 MoE + 原生 MTP**：770B 总参 / 49B 激活，原生联合训练 **MTP（Multi-Token Prediction）** 预测头，在低并发下靠一次读权重并行验证多步 Token 拉升吐字速度。

```learn-diagram
fam-hy4-preview
```

## 2. 显存账本与部署要点

- **多机大 EP + 通信重叠**：770B FP8 权重约 ~770 GB，需多卡 EP 均分专家池，利用共享专家独立计算流与 EPLB 负载均衡掩盖 All-to-All 拖尾；
- **开启原生 MTP 投机**：在中小并发下收益显著，需监控草稿接受长度与验证开销平衡。

下一篇[混元 HY4-Flash：MLA+SWA、LatentMoE 与分层 Engram](/learn/inference/hunyuan-hy4-flash)将拆解如何把 1:3 混合注意力、潜空间 MoE、64B 分层 Engram 与 DFly2 塞进 42 层紧凑主干。

## 参考资料
数据核对日期：2026-12-08。

- [CalvinXKY/InfraTech：主流大模型架构索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
