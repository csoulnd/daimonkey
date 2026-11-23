---
title: "混元系列：HY4 与 HY4-Flash"
type: guide
domain: inference
status: active
one_liner: "拆解混元 HY4-Preview 与 HY4-Flash：MLA+SWA、4 路 iHC 与 Engram。"
prereq: [qwen-family]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
version: "v0.4"
---

# 混元系列：HY4 与 HY4-Flash

腾讯混元 4（**HY4**）系列是 2026 年中国前沿模型中把“**多流残差 + 混合稀疏注意力 + 分层 Engram + 原生投机草稿器**”集成得最完整的代表之一。它明确按双轨布局：770B 旗舰 **HY4-Preview** 拉高通用推理天花板，而 ~220B 主力 **HY4-Flash** 则面向极致每 token 经济性与 1M 长上下文高并发服务。

## 1. 双轨定位与规格对照

| 型号 | 定位 | 总参数（含外置记忆） | 单 Token 激活 | 层数 / 词表 / 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **HY4-Preview** | 超大旗舰预览 | **~770B** | **~49B** | 78 层 · 1M | **Gated DSA + IndexCache** · 4 流残差 · 256 专家 Top-8 + 1 共享 · **MTP** |
| **HY4-Flash** | 极致性价比多模态主力 | **~220B–224B（含 64B Engram）** | **~11.3B–12B** | 42 层（1 Dense + 41 MoE）· D=3072 · V=120,832 · **1M** | **MLA 稀疏 + SWA 交替** · **4 路 iHC** · 第 1/11/21/31 层 **64B Engram** · **DFly2 草稿器** |

## 2. 标志性结构拆解

### 2.1 HY4-Preview：Gated DSA + IndexCache 与 256 细粒度专家

旗舰版 HY4-Preview（78 层、770B 总参 / 49B 激活）在 DSA 稀疏注意力上加入门控机制（**Gated DSA**）与 **IndexCache** 复用索引结果，配合 4 条并行残差流、256 路由专家 Top-8 + 1 共享专家以及原生 **MTP（Multi-Token Prediction）** 层，兼顾 1M 长程推理精度与原生自投机加速：

```learn-diagram
fam-hy4-preview
```

### 2.2 HY4-Flash：把四大推理加速原语塞进 42 层紧凑主干

**HY4-Flash** 是非常值得推理工程师精读的样板架构：

1. **MLA 稀疏层 + 滑动窗口 SWA 交替混合**：不同于纯 Linear Attention 混合，HY4-Flash 采用 **MLA（本身极省 KV）+ 稀疏索引** 与 **固定滑动窗口 SWA** 交替排布——既避免了线性状态带来的复杂 Prefix Checkpoint 问题，又把 1M 长度下的 KV 显存与注意力算力压得很低；
2. **4 路 iHC（Identity Hyper-Connections）多流残差**：在仅 `D = 3072` 的紧凑隐藏维上，用 4 路恒等超连接保持多通道信息带宽；
3. **分层挂载 64B Engram（第 1、11、21、31 层）**：把 2-gram / 3-gram 的 64B 静态条件记忆均匀挂载在全网 4 个均匀间隔的浅中深层上，持续为推理主干补给静态知识而几乎不增加激活算力；
4. **内置 ViT + DFly2 专用投机解码草稿器**：原生集成视觉编码器，并随模型配套轻量草稿模块 **DFly2**，推理期直接配合拒绝采样进一步倍增 Decode 吐字速度。

```learn-diagram
fam-hy4-flash
```

## 3. 推理显存与瓶颈账本

- **HY4-Flash 的拆账**：总计 ~220B–224B 参数里，扣除 **~64B 可卸载至主机 DRAM 预取的 Engram 表**，核心需常驻 HBM 的主干 + 视觉权重仅约 **~156B–160B**（FP8 下约 ~160 GB，4 卡 80G 甚至双卡大显存方案就能轻松跑满 1M 窗口！）；
- **Decode 效率极高**：单步激活仅 ~11.3B–12B，且 `D = 3072` 叠加 MLA + SWA 交替让单步 KV 读取量极小，配合 **DFly2 投机草稿器**，可把低并发 Decode 从严重 Memory-bound 拉向更高算术强度。

## 4. 推理部署与算子适配清单

1. **混合注意力块表管理**：HY4-Flash 的 SWA 层只保留固定滑动窗口长度的环形 KV 槽，MLA 稀疏层存低秩潜向量并配合索引器，部署时需确保 PagedAttention 分配器对两类层按不同槽宽和窗口上限独立建池，不要按最大口径浪费显存；
2. **分层 Engram 异步预取调度**：因为 Engram 均匀挂在第 `1 / 11 / 21 / 31` 层，正好天然留出 **每 10 层的充足计算窗口** 来提前从主机 DRAM 异步预取下一张 Engram 子表！
3. **启用 MTP / DFly2 原生投机**：推理引擎开启自带草稿模块后，需监控草稿接受长度与拒绝采样开销，在低并发下收益最大。

下一篇也是本卷压轴篇——[MiniMax 系列：M2.5 / M2.7 到 M3](/learn/inference/minimax-family)将复盘 MiniMax 极具特色的架构钟摆演进。

## 参考与修订

数据核对日期：2026-11-23（整理自混元 HY4-Preview / HY4-Flash 公开模型配置与架构披露）。

- [CalvinXKY/InfraTech：主流大模型架构索引与 3D 对比](https://github.com/CalvinXKY/InfraTech/tree/main/models)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：覆盖 HY4-Preview（770B/49B，Gated DSA+IndexCache+MTP）与 HY4-Flash（220B 含 64B 分层 Engram/12B 激活，MLA+SWA+4 路 iHC+DFly2），配交互图 `fam-hunyuan-flash` |
| 2026-11-23 | v0.2 | 将 4 格交互文字卡替换为 `HY4-Flash` 42 层分层 Engram 与 MLA+SWA 拓扑双主题 SVG 图（`fam-hunyuan-arch`） |
| 2026-11-23 | v0.3 | 升级为 InfraTech 风格可交互计算流架构浏览器（支持切换 HY4-Preview / HY4-Flash 并逐节点追踪 MLA+SWA、4 路 iHC、分层 Engram 与 DFly2 前向流） |
| 2026-11-23 | v0.4 | 取消顶栏跨型号切换，拆分为 `fam-hy4-preview` 与 `fam-hy4-flash` 两张独立单型号交互计算流图并下沉至各对应小节 |
