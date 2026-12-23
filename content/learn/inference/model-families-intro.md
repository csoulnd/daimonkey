---
title: "模型家族总览：五大厂商谱系与架构速查"
type: guide
domain: inference
status: active
one_liner: "一页总览 GLM、DeepSeek、混元、Qwen 与 MiniMax 代表型号及分篇导航。"
prereq: [long-context-structure]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
  - https://calvinxky.github.io/InfraTech/3d_models
version: "v0.3"
---

# 模型家族总览：五大厂商谱系与架构速查

进入第四卷，我们将第三卷拆解的通用积木放回真实工业模型中对照。为控制每篇阅读长度、把每个代表架构讲透，本卷采用**「总览速查 + 按具体代表型号拆分精读」**的结构：先在本篇建立五大厂商的全局坐标，再点进对应型号专章看交互拓扑图与推理账本。

```learn-diagram
fam-overview-vendors
```

## 1. 重点三大家族分篇导航（GLM / DeepSeek / 混元）

### 智谱 GLM：从 MLA(DSA) 到混合底座与 Loop 深度循环

- **[GLM-5 与 GLM-5.3](/learn/inference/glm-5-and-53)**（744B–753B / 40B）：确立前 3 层 Dense + MLA(DSA) 旗舰骨架，5.3 引入 **IndexShare** 跨层复用稀疏索引打通 1M 上下文；
- **[GLM-5.3-Flash](/learn/inference/glm-53-flash)**（320B / 18B）：重设计的高吞吐多模态底座，靠 **Linear + Sparse 混合栈**、**IndexPool** 与 **mHC** 把算力压低 ~3×、KV 压低 ~4.4×；
- **[GLM-5.4](/learn/inference/glm-54)**（~750B / 40B · 106 有效层）：首创 **26 Prelude + 28×2 Loop + 24 Coda** 权重共享循环架构，配合 **Damp Gates** 逐 Token 门控、跨循环 Hybrid KV 与索引复用，以 750B 显存撬动 2T–3T 级推理深度。

### DeepSeek：非对称编解码、极低比特 KV 与外置记忆

- **[DeepSeek-V4 与 V4-Flash](/learn/inference/deepseek-v4)**（1.6T / 49B 与 284B / 13B）：浅层 SWA + 后层 **CSA / HCA** 交替混合稀疏，配合 **mHC** 多流残差覆盖多机旗舰与单机 8 卡甜点区间；
- **[DeepSeek-V4.1-Flash](/learn/inference/deepseek-v41-flash)**（552B 主干 + 196B Engram · Prefill 8B / Decode 16B）：面向重输入 Agent 的 **CED 非对称双塔**、Encoder 末层投影共享 **FP4 (E2M1) KV**（~890 B/tok）、**CSA2** 分层索引、**SWA Bounded Replay** 与 **DSpark** 投机解码。

### 腾讯混元（HY4）：LatentMoE、分层 Engram 与原生草稿一体化

- **[混元 HY4-Preview](/learn/inference/hunyuan-hy4-preview)**（770B / 49B · 78 层）：**Gated DSA + IndexCache**、4 流残差、256 选 8 + 1 共享专家与原生 **MTP**；
- **[混元 HY4-Flash](/learn/inference/hunyuan-hy4-flash)**（[约 220B 含 Engram / 12B 激活](https://huggingface.co/tencent/Hy4-flash/blob/1e3e4005da28b6ef7f53c1298b09c8e00bfc659e/README.md) · 42 层）。主干约 155.5B（不含 Engram、视觉编码器和 DFly2），Engram 约 63.5B。前两层稀疏，随后每三层滑窗配一层稀疏。另有低维潜空间 **LatentMoE（512 选 16 + 1 共享）**、4 路 **iHC**、L1/11/21/31 分层 Engram 异步预取与复用主干 KV 的 5 层 **DFly2** 草稿器。

## 2. 其他主流家族对照（Qwen / MiniMax）

- **[Qwen 系列：Qwen3.5 到 Qwen3.8-Flash-Next](/learn/inference/qwen-family)**：GDN 线性 + QSA 微块稀疏、4 路 GR 残差与 51B 外置 N-gram，做到仅 **~6B** 激活；
- **[MiniMax 系列：M2.5 / M2.7 到 M3](/learn/inference/minimax-family)**：经历 Lightning 线性 → 极简 Full GQA + FP8（10B 激活）→ 原生多模态 + 自研 MSA 稀疏（1M）的务实钟摆演进。

## 3. 核心规格一页速查表

| 型号 | 厂商 | 总参 / 外置记忆 | 单 Token 激活 | 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **[GLM-5.4](/learn/inference/glm-54)** | 智谱 | ~750B（78 物理层） | ~40B（106 有效层） | 1M | **26–28×2–24 Loop** · Damp Gates · 跨循环 Hybrid KV |
| **[GLM-5.3-Flash](/learn/inference/glm-53-flash)** | 智谱 | 320B | 18B | 1M | **Linear+Sparse** · IndexPool · mHC |
| **[DeepSeek-V4.1-Flash](/learn/inference/deepseek-v41-flash)** | DeepSeek | 552B + 196B Engram | **8B(P) / 16B(D)** | 1M | **CED 双塔** · 投影共享 FP4 KV · CSA2 · DSpark |
| **[DeepSeek-V4-Pro / Flash](/learn/inference/deepseek-v4)** | DeepSeek | 1.6T / 284B | 49B / 13B | 1M | SWA + **CSA / HCA** 交替 · mHC |
| **[混元 HY4-Flash](/learn/inference/hunyuan-hy4-flash)** | 腾讯 | 约 220B（含 Engram） | ~12B | 1M | **1:3 MLA+SWA** · **LatentMoE** · 4 路 iHC · DFly2 |
| **[混元 HY4-Preview](/learn/inference/hunyuan-hy4-preview)** | 腾讯 | 770B | 49B | 1M | **Gated DSA + IndexCache** · 4 流残差 · MTP |
| **[Qwen3.8-Flash-Next](/learn/inference/qwen-family)** | 阿里 | 125B + 51B N-gram | ~6B | 256K | **GDN + QSA** · 4 路 GR · 可卸载 N-gram |
| **[MiniMax-M3](/learn/inference/minimax-family)** | MiniMax | 428B | ~22B | 1M | 原生多模态 · 自研 **MSA** 稀疏 |

## 参考与延伸工具

- [CalvinXKY/InfraTech：主流模型卡片与架构图索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
- [InfraTech 在线 3D 模型架构对比工具](https://calvinxky.github.io/InfraTech/3d_models)
