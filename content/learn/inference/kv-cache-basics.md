---
title: "显存占用分析：权重、KV Cache、激活峰值与容量边界"
type: guide
domain: inference
status: active
one_liner: "建立权重、KV/线性状态、激活峰值与外置记忆的显存总账，反推集群最大并发。"
prereq: [cost-model]
related: []
sources:
  - https://arxiv.org/abs/2309.06180
  - https://arxiv.org/abs/2405.04434
version: "v0.1"
---

# 显存占用分析：权重、KV Cache、激活峰值与容量边界

上一篇算清了“时间上限（算力与带宽）”，这一篇来算**“空间上限（显存容量）”**。在线上推理集群里，绝大多数 OOM（显存溢出）和并发上不去，本质上都是显存总账没算清——尤其是进入 2026 年，大模型早已不只是“Dense 权重 + 传统 MHA/GQA KV Cache”，而是同时包含 **MoE 总参、MLA 潜向量、FP4/FP8 KV、GDN 线性定长状态、以及可卸载到主机 DRAM 的 N-gram/Engram 大表**。

## 1. 推理显存总账：四大组成部分

一张卡（或一个多卡节点）的可用 HBM 空间，严格被四块占用瓜分：

```math
\text{HBM}_{\text{total}} = M_{\text{weights}} + M_{\text{state}} + M_{\text{act}} + M_{\text{reserve}}
```

其中四项依次为：静态权重 `M_weights`、动态 KV/线性状态 `M_state`、前向激活与工作区峰值 `M_act`、以及框架/碎片/Graph 预留 `M_reserve`。

先把后两项的常见工程预留摸清，再重点拆前两项的主力大头：

- **`M_reserve`（通常预留总 HBM 的 8%–15%）**：包含驱动上下文、通信库（NCCL/HCCL）缓冲区、CUDA/ACL Graph 捕获显存以及内存池碎片；
- **`M_weights`（静态权重，占稳态大头）**：等于 **驻留 HBM 的总参数量 × 权重字节数**。务必牢记一条铁律——对 MoE 模型，**算力按激活参数算，但显存必须按总参数算**！同时，具备外置静态记忆表的模型（如 `Qwen3.8-Flash-Next` 的 51B N-gram、`DeepSeek-V4.1-Flash` 的 196B Engram）可将静态表卸载到主机 DRAM，从 HBM 权重账中直接扣减。

## 2. 动态状态显存（State）：从传统 KV Cache 到 2026 现代变体

推理过程中随请求动态分配的状态空间，按注意力架构分为四套完全不同的公式：

### 2.1 标准 MHA / GQA KV Cache（随序列长度 `S` 线性膨胀）

每层每个 token 需要存 `K` 和 `V` 两个张量，形状为 `[n_kv, d_h]`，共 `L` 层、每元素占 `b_kv` 字节：

```math
\text{Bytes}_{\text{per\_tok}}(\text{GQA}) = 2 \cdot L \cdot n_{\text{kv}} \cdot d_h \cdot b_{\text{kv}}
```

其中系数 `2` 代表 K 与 V 两份，`L` 为层数，`n_kv` 为 KV 头数，`d_h` 为单头维度，`b_kv` 为单元素字节数。

### 2.2 MLA 压缩潜向量（DeepSeek / HY4 路线）

MLA 不再缓存完整 `K/V`，而是每层只缓存压缩后的联合潜向量 `c_KV`（维度 `d_c`）与解耦位置向量 `k_R`（维度 `d_r`），单 token 字节数骤降：

```math
\text{Bytes}_{\text{per\_tok}}(\text{MLA}) = L \cdot (d_c + d_r) \cdot b_{\text{kv}}
```

其中 `L` 为层数，`d_c` 为压缩潜向量 `c_KV` 维度，`d_r` 为解耦位置向量 `k_R` 维度，`b_kv` 为单元素字节数。

如果在 MLA 之上再叠加 **FP4（E2M1）量化** 与 **CSA2 跨层索引/KV 复用**（如 `DeepSeek-V4.1-Flash`），全模型单 token 全局 KV 更能压到惊人的 **~890 字节**！

### 2.3 线性注意力定长状态（GDN / Linear Attention 路线）

对 `Qwen3.8-Flash-Next`、`GLM-5.3-Flash` 中的线性注意力层（如 Gated DeltaNet），历史上下文被折叠进一个**固定大小的递归状态矩阵** `[n_h, d_k, d_v]`：

```math
\text{Bytes}_{\text{per\_req\_layer}}(\text{Linear}) = n_h \cdot d_k \cdot d_v \cdot b_{\text{state}} \qquad (\text{与序列长度 } S \text{ 无关，} O(1))
```

其中 `n_h` 为线性注意力头数，`d_k`、`d_v` 为每头状态矩阵维度，`b_state` 为状态元素字节数。

例如 `n_h=32, d_k=128, d_v=128`（FP16），每层每请求恒定只占 **1.0 MB**——无论对话写到 4K 还是 256K，这部分状态一字节都不涨！

### 2.4 滑窗注意力（SWA）与稀疏索引缓存

- **SWA（如 HY4-Flash 交替层）**：每层最多只保留最近 `W` 个 token 的 KV（如 `W=4096`），超过窗口后容量封顶为 `O(W)`；
- **稀疏索引缓存（Indexer Cache）**：像 DSA / QSA 需要为每个 token 额外存一份极低维压缩键向量供 Indexer 检索，属于小比例附加项（GLM-5.3-Flash 通过 `IndexPool` 对其进一步池化压缩）。

把以上几代方案放进同一张定量对比表（Python 精确验算）：

| 架构与代表配置 | 单 Token 动态状态字节 | 128K 单请求显存 | 1M 单请求显存 | 增长阶 |
|---|---:|---:|---:|---|
| **70B MHA（BF16, L=80, n_kv=64）** | **2,560 KB** | **320.0 GB**（单卡直接爆！） | 2,500 GB | `O(S)` |
| **70B GQA-8（BF16, L=80, n_kv=8）** | **320 KB** | **40.0 GB** | 312.5 GB | `O(S)` |
| **MLA-61（BF16, d_c+d_r=576）** | **68.6 KB** | **8.58 GB** | 67.0 GB | `O(S)` 极低斜率 |
| **V4.1-Flash（MLA + CSA2 + FP4 KV）** | **~890 B** | **~0.11 GB** | **~0.83 GB** | 极低 `O(S)` |
| **GDN 线性层（32×128×128 FP16）** | —（定长状态） | **1.0 MB / 层** | **1.0 MB / 层** | **`O(1)` 恒定** |

## 3. 容易被忽视的 OOM 杀手：Prefill 激活峰值

很多工程师算完权重和 KV 以为稳了，结果一喂长 Prompt 立刻 OOM，罪魁祸首往往是 Prefill 阶段的**两个瞬时激活尖峰**（串联张量基础篇）：

1. **未分块 Attention 分数矩阵 `[B, H, S, S]`**：若朴素实现把整张注意力矩阵写进 HBM，单请求 `H=64, S=8192`（FP16）**单层**就需要 `64 × 8192² × 2 = 8.00 GB`！若 `S=32K` 瞬间飙到 **128 GB**——这正是第六卷 FlashAttention 必须片上分块、绝不把 `S×S` 落回 HBM 的硬性原因；
2. **超大词表 LM Head 输出 `[T, V]`**：若 Prefill 忘了只切片取末位 token，对 `T=8192`、`V=152,064` 直接做 FP32 logits 投影，单这一步临时显存就飙掉 **4.64 GB**！

## 4. 交互账本：真实模型最大并发数反推

有了总账，给定集群总 HBM 容量 `HBM_total`，反推**理论最大并发请求数 `B_max`** 只需一步除法：

```math
\begin{aligned}
\text{HBM}_{\text{kv\_pool}} &= \text{HBM}_{\text{total}} \cdot (1 - \text{reserve\_ratio}) - M_{\text{weights\_hbm}} \\[4pt]
B_{\max} &= \left\lfloor \frac{\text{HBM}_{\text{kv\_pool}}}{M_{\text{state\_per\_req}}(S)} \right\rfloor
\end{aligned}
```

其中 `reserve_ratio` 为框架与激活预留比例，`M_weights_hbm` 为驻留 HBM 的权重占用，`M_state_per_req(S)` 为单条长度 `S` 请求的 KV/状态占用，`B_max` 为理论最大并发请求数。

切换下方交互账本中的真实模型、上下文长度 `S` 与节点 HBM 容量，直观感受不同架构在并发承载力上的数量级鸿沟：

```learn-diagram
theory-memory-lab
```

### 为什么预留容量会比实际写入多一个位置？ {#request-case}

单设备保存 62 层、每层 8 个 KV 头、头维 128 的 BF16 缓存。每个位置的 K 和 V 共占 `2 × 62 × 8 × 128 × 2 B = 248 KiB`。输入 8192 个 token，逐个生成 128 个，最后一个未送回模型，实际写入 8192 + 127 个位置。

停止时 8319 个位置占 `8319 × 248 ÷ 1024 ≈ 2014.76 MiB`。若为输入和全部输出预留 8320 个位置，每条正好 2015 MiB。假设扣完权重、工作区和元数据后有 8 GiB 纯 KV 池，不共享时可容纳 `⌊8192 ÷ 2015⌋ = 4` 条这样的满长请求。

当单张卡连 `M_weights` 都装不下，或者单卡带宽无法满足低时延 SLA 时，就必须把模型与请求切分到多张卡上——下一篇[多卡切分与资源分析：TP、PP、DP、EP 的显存、算力与通信账](/learn/inference/sharding-theory)将用同样的定量方法拆解多卡切分理论。

## 参考资料
文中各类 KV 字节数、128K/1M 状态容量、Prefill 8.00 GB / 4.64 GB 峰值及 64×128K=6.95 GB 并发账本均已在 Python 3.12 实测验算通过。

- [Kwon et al., PagedAttention / vLLM](https://arxiv.org/abs/2309.06180)
- [DeepSeek-AI, DeepSeek-V2: Multi-head Latent Attention](https://arxiv.org/abs/2405.04434)
