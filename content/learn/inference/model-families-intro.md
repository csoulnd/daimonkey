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

- [GLM-5](/learn/inference/glm-5) 每层都选历史位置。[GLM-5.3](/learn/inference/glm-53) 在 78 层中只让 21 层独立选择。两款均约 744B，每个 token 激活约 40B。[对照两代的缓存归属](/learn/inference/glm-5-and-53)。
- [GLM-5.3-Flash](/learn/inference/glm-53-flash)（320B / 18B）在 11 层稀疏注意力中按组检索，在其余 34 层用 KDA 更新递推状态。
- [GLM-5.4](/learn/inference/glm-54) 在约 750B 规模的主干中将中间 28 层执行两轮，第二轮同时利用首轮稀疏 KV 和本轮窗口 KV。

### DeepSeek：非对称编解码、极低比特 KV 与外置记忆

- [DeepSeek-V4-Pro](/learn/inference/deepseek-v4-pro) 的前两层已能读取重压缩历史，[V4-Flash](/learn/inference/deepseek-v4-flash) 的前两层只读局部窗口。两者从 L2 起交替使用 CSA 和 HCA。[对照窗口与选读上限](/learn/inference/deepseek-v4)。
- **[DeepSeek-V4.1-Flash](/learn/inference/deepseek-v41-flash)**（552B 主干 + 196B Engram · Prefill 8B / Decode 16B）：面向重输入 Agent 的 **CED 非对称双塔**、Encoder 末层投影共享 **FP4 (E2M1) KV**（~890 B/tok）、**CSA2** 分层索引、**SWA Bounded Replay** 与 **DSpark** 投机解码。

### 腾讯混元（HY4）：LatentMoE、分层 Engram 与原生草稿一体化

- **[混元 HY4-Preview](/learn/inference/hunyuan-hy4-preview)**（770B / 49B · 78 层）：**Gated DSA + IndexCache**、4 流残差、256 选 8 + 1 共享专家与原生 **MTP**；
- **[混元 HY4-Flash](/learn/inference/hunyuan-hy4-flash)**（[约 220B 含 Engram / 约 12B 激活](https://huggingface.co/tencent/Hy4-flash/blob/1e3e4005da28b6ef7f53c1298b09c8e00bfc659e/README.md) · 42 层）。主干约 155.5B（不含 Engram、视觉编码器和 DFly2），Engram 约 63.5B。[模型卡分项](https://huggingface.co/tencent/Hy4-flash/blob/1e3e4005da28b6ef7f53c1298b09c8e00bfc659e/README_CN.md#L70-L74)列出文本激活 11.3B、视觉 0.43B。前两层稀疏，随后每三层滑窗配一层稀疏。另有低维潜空间 **LatentMoE（512 选 16 + 1 共享）**、4 路 **iHC**、L1/11/21/31 分层 Engram 异步预取与复用主干 KV 的 5 层 **DFly2** 草稿器。

## 2. 其他主流家族对照（Qwen / MiniMax）

- [Qwen3.5-397B-A17B](/learn/inference/qwen35-397b-a17b) 在每三层 GDN 后接一层全注意力。[Qwen3.8-Flash-Next](/learn/inference/qwen38-flash-next) 把这一层换成按微块选位置的 QSA。[对照两种历史读法](/learn/inference/qwen-family)。
- [MiniMax 家族对照](/learn/inference/minimax-family) · [M1-80k](/learn/inference/minimax-m1) 在不同层保存递推矩阵和逐位 KV。[M2.5](/learn/inference/minimax-m25) 让六个查询头共享一组 KV。[M3](/learn/inference/minimax-m3) 从 L3 开始选块，[M3.1-Flash](/learn/inference/minimax-m31-flash) 从 L0 就选块。

## 3. 部分代表型号规格 {#3-核心规格一页速查表}

| 型号 | 厂商 | 总参 / 外置记忆 | 单 Token 激活 | 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **[GLM-5.4](/learn/inference/glm-54)** | 智谱 | 约 750B | 官方架构说明未列 | 1M | **中间 28 层 × 2 轮** · Damp Gates · 跨循环 Hybrid KV |
| **[GLM-5.3-Flash](/learn/inference/glm-53-flash)** | 智谱 | 320B | 18B | 1M | **Linear+Sparse** · IndexPool · mHC |
| **[DeepSeek-V4.1-Flash](/learn/inference/deepseek-v41-flash)** | DeepSeek | 552B + 196B Engram | **8B(P) / 16B(D)** | 1M | **CED 双塔** · 投影共享 FP4 KV · CSA2 · DSpark |
| **[DeepSeek-V4-Pro / Flash](/learn/inference/deepseek-v4)** | DeepSeek | 1.6T / 284B | 49B / 13B | 1M | 前两层 HCA / 仅滑窗，L2 起 **CSA 与 HCA** 交替 · mHC |
| **[混元 HY4-Flash](/learn/inference/hunyuan-hy4-flash)** | 腾讯 | 约 220B（含 Engram） | 约 12B | 1M | **12 层稀疏 + 30 层滑窗** · **LatentMoE** · 4 路 iHC · DFly2 |
| **[混元 HY4-Preview](/learn/inference/hunyuan-hy4-preview)** | 腾讯 | 770B | 49B | 1M | **Gated DSA + IndexCache** · 4 流残差 · MTP |
| **[Qwen3.5-397B-A17B](/learn/inference/qwen35-397b-a17b)** | 阿里 | 397B | 17B | 262,144 | GDN + Full GQA · 60 层 |
| **[Qwen3.8-Flash-Next](/learn/inference/qwen38-flash-next)** | 阿里 | 主干 125B，另有 51B N-gram 与 4B MTP | 约 6B | 262,144 | GDN + QSA · 四路 GR · 48 层 |
| **[MiniMax-M3](/learn/inference/minimax-m3)** | MiniMax | 约 428B | 约 23B | 1M | 3 层全注意力 + 57 层 MSA |
| **[MiniMax-M3.1-Flash](/learn/inference/minimax-m31-flash)** | MiniMax | 约 428B | 约 23B | 1M | 60 层 MSA · 另附 DSpark |

## 参考与延伸工具

- [CalvinXKY/InfraTech：主流模型卡片与架构图索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
- [InfraTech 在线 3D 模型架构对比工具](https://calvinxky.github.io/InfraTech/3d_models)
