---
title: "模型家族总览：五大厂商谱系与架构对照"
type: guide
domain: inference
status: active
one_liner: "按厂商全景梳理 GLM、DeepSeek、Qwen、混元与 MiniMax 2026 代表型号与架构风格。"
prereq: [long-context-structure]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
  - https://calvinxky.github.io/InfraTech/3d_models
version: "v0.2"
---

# 模型家族总览：五大厂商谱系与架构对照

上一卷《模型结构》已经把 Tokenizer、Engram 条件记忆、RoPE、MLA、MoE 与稀疏索引器拆成了通用积木。进入第四卷《模型家族概览》，我们不再重复讲抽象模块，而是直接**按厂商**认识 2026 年最具代表性的五大主力家族：**智谱 GLM、DeepSeek、阿里 Qwen、腾讯混元（HY4）与 MiniMax**。

每一家厂商因为业务场景、算力底座与训练体系不同，都形成了鲜明的产品双轨（**旗舰 Flagship** vs **高速 Flash**）与独特的架构路线。先看一张按厂商排布的全景参数与架构对照图：

```learn-diagram
fam-overview-vendors
```

下面按五大厂商逐一导读各自的产品谱系与推理侧核心看点，点进对应专章即可看到完整的架构拓扑图、显存账本与算子适配清单。

## 1. 智谱 GLM：旗舰稳健演进，Flash 混合重设计

智谱在 GLM-5（744B / 40B）确立 MLA + DSA 稀疏旗舰基座后，于 2026 年在 GLM-5.3 一代走出清晰的“**旗舰深挖复用、Flash 彻底重设计**”双轨路线：

- **GLM-5.3（~753B / ~40B 激活 · 1M）**：延续旗舰大 MoE 规模，核心升级是在 DSA 稀疏注意力上引入跨层 **`IndexShare`**（多个稀疏层直接共享同一套索引选词结果），把长程编码、安全审计与复杂 Agent 的 1M 推理算力压下来；
- **GLM-5.3-Flash / FlashX（320B / 18B 激活 · 1M / 128K 输出）**：并非旗舰直接剪枝，而是重设计的原生多模态高速底座——采用 **`Linear + Sparse` 混合注意力** + **`IndexPool`** 压缩索引缓存 + **`mHC`** 多流残差，官方披露相对 GLM-5.3 注意力算力降约 **3.01×**、KV Cache 体积降约 **4.44×**。

深入架构拓扑与部署账本：[GLM 系列：从 GLM-5 到 GLM-5.3 与 5.3-Flash](/learn/inference/glm-family)。

## 2. DeepSeek：极致系统协同，把 Agent 长输入成本打穿

DeepSeek 一贯擅长“算法结构 + 底层算子 + 显存带宽”全栈协同。2026 年的 **V4** 与 **V4.1-Flash** 在两个维度上刷新了推理工程极限：

- **DeepSeek-V4-Pro（~1.6T / ~49B）与 V4-Flash（~284B / ~13B）**：主干采用 **`CSA + HCA` 混合稀疏注意力** + 细粒度 MoE + **`mHC`** 流形约束超连接残差，覆盖从多机 1.6T 旗舰到单机 8 卡 284B 通用主力的全档位；
- **DeepSeek-V4.1-Flash（~552B 主干 + ~196B Engram · 1M）**：专为 Agent 重输入场景设计的革命性结构——用 20+20 层 **`CED` 非对称激活**（Prefill 仅 **8B**，Decode **16B**）砍低超长 Prompt 的 TTFT；用 **`CSA2` 三态稀疏层**（Full / Reindex / Reuse）+ **`MLA + FP4 KV (E2M1)`** 把单 token 全局 KV 压至惊人的 **~890 字节**；再把 **196B Engram** 静态记忆表卸载到主机 DRAM 异步预取。

深入 CED 纵贯拓扑与 PD 分离适配：[DeepSeek 系列：V4、V4-Flash 与 V4.1-Flash](/learn/inference/deepseek-family)。

## 3. 阿里 Qwen：混合线性先行，向 6B 极致稀疏冲刺

阿里 Qwen 家族的特点是**高频迭代、多尺寸覆盖与极高的部署性价比**。从 Qwen3.5 率先把 GDN（Gated DeltaNet）线性注意力推向大规模生产，到 Qwen4 预览架构 **Qwen3.8-Flash-Next**，阿里把“低激活 + 高吞吐”推到了新高度：

- **Qwen3.5 承上启下**：确立了 `3×GDN 线性 + 1×Full Attention` 的混合层骨架，在大幅降低 KV 增长的同时保留精准全局回忆；
- **Qwen3.8-Flash-Next（125B 主干 + 51B N-gram · 仅 ~6B 激活 · 256K）**：把周期全局层升级为轻量微块索引稀疏 **`QSA`**，用 **`4 路 Gated Residual (GR)`** 多流残差托住极高稀疏度下的表征容量，并拆分出 **51B 可卸载 N-gram 静态表**——仅凭 **~6B** 的单步计算激活，就撬动百亿级多模态知识容量。

深入混合层堆叠与 4 路 GR 单块结构：[Qwen 系列：从 Qwen3.5 到 Qwen3.8-Flash-Next](/learn/inference/qwen-family)。

## 4. 腾讯混元（HY4）：分层 Engram 与原生投机草稿一体化

腾讯混元 HY4 系列同样采取 Flagship + Flash 双轨，并在 **Engram 分层排布** 与 **原生投机解码模块** 上形成了很强的工程辨识度：

- **HY4-Preview（770B / 49B 激活 · 78 层 · 1M）**：256 选 8 + 1 共享专家，配 **`Gated DSA + IndexCache`** 跨层复用、4 流残差与原生 **`MTP`** 多步预测头；
- **HY4-Flash（~220B 含 64B Engram / ~12B 激活 · 42 层 · 1M）**：结构极其紧凑（1 层 Dense + 41 层 MoE），采用 **`MLA 稀疏 + SWA` 交替**吃下 1M 上下文，把 **64B Engram** 均匀间隔 10 层插在 **L1 / L11 / L21 / L31**（天然留出充足 PCIe 异步预取窗口），叠加 **4 路 `iHC`** 恒等超连接残差，并原生附带 **`DFly2`** 专用投机草稿器。

深入 42 层全景堆叠与 Engram 注入结构：[混元系列：HY4-Preview 与 HY4-Flash](/learn/inference/hunyuan-family)。

## 5. MiniMax：务实的架构钟摆——线性 ➔ 极简 GQA ➔ MSA 稀疏

MiniMax 是五大家族中演进路径最具工程启发性的样本，清晰经历了“探路 → 回调稳产 → 稀疏突破”三代：

- **MiniMax-01 / M1（456B / 45.9B · 1M）**：率先在大规模 MoE 中落地 `Lightning Linear Attention` 混合架构，验证了百万上下文线性推理；
- **MiniMax-M2.5 / M2.7（229B / 10B · 200K）**：果断回归**全层标准 `Full GQA` + `FP8` 块量化**与极轻 **10B 激活**，零定制算子直接吃满 FlashAttention 与 CUDA Graph，在 200K 内的 Agent 编码与高并发吞吐上极其稳健；
- **MiniMax-M3 / M3.1-Flash（428B / 22B · 1M）**：引入 ~600M 原生视觉编码器迈向图文视频统一输入，并用自研 **`MSA` 稀疏注意力**（1M 长度较 M2 提速 9–15×）与 `128 选 4` MoE 同时拿下超长窗口与高精度。

深入三代架构演进对照：[MiniMax 系列：M2.5 / M2.7 到 M3 架构演进](/learn/inference/minimax-family)。

## 6. 五大家族核心规格速查表

| 厂商 | 代表型号 | 总参 / 外置记忆 | 单 Token 激活 | 上下文 | 标志性结构标签 |
|---|---|---|---|---|---|
| **智谱 GLM** | GLM-5.3 / **5.3-Flash** | 753B / **320B** | 40B / **18B** | 1M | 旗舰 DSA+IndexShare；Flash 为 **Linear+Sparse + IndexPool + mHC** |
| **DeepSeek** | V4-Pro / V4-Flash / **V4.1-Flash** | 1.6T / 284B / **552B+196B** | 49B / 13B / **8B(P)·16B(D)** | 1M | V4 用 CSA+HCA+mHC；V4.1-Flash 为 **CED + CSA2 + FP4 KV + Engram** |
| **阿里 Qwen** | **Qwen3.8-Flash-Next** | **125B + 51B N-gram** | **仅 ~6B** | 256K | **GDN 线性 + QSA 稀疏** + **4 路 GR 残差** + 主机可卸载 N-gram |
| **腾讯混元** | HY4-Preview / **HY4-Flash** | 770B / **~220B(含 64B)** | 49B / **~12B** | 1M | 旗舰 Gated DSA+MTP；Flash 为 **MLA+SWA + 分层 Engram + 4 路 iHC + DFly2** |
| **MiniMax** | M2.5/2.7 / **M3** | 229B / **428B** | 10B / **~22–23B** | 200K / 1M | M2.5 极简 **Full GQA+FP8**；M3 为 **原生多模态 + MSA 稀疏** |

选型速记：若追求**开箱即用零定制算子**，先看 MiniMax M2.5 路线；若面向 **1M 超长上下文 + 重输入 Agent**，重点对照 GLM-5.3-Flash、DeepSeek-V4.1-Flash 与 HY4-Flash 的稀疏索引、FP4 KV 与 Engram 预取设计；若追求**极低单步激活与低卡高并发**，重点看 Qwen3.8-Flash-Next（6B）与 HY4-Flash（12B）。

## 参考与延伸工具

- [CalvinXKY/InfraTech：主流模型卡片与架构图索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
- [InfraTech 在线 3D 模型架构对比工具](https://calvinxky.github.io/InfraTech/3d_models)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：覆盖五大模型家族 2026 新代架构对照与收敛主线 |
| 2026-11-23 | v0.2 | 按厂商维度重构全篇导读（智谱 GLM / DeepSeek / 阿里 Qwen / 腾讯混元 / MiniMax），将 4 格交互卡片升级为按厂商分组的参数构成与架构全景双主题 SVG 图（`fam-overview-vendors`） |
