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

```text
HBM_total = M_weights(静态权重) + M_state(动态 KV / 线性状态) + M_act(前向激活与工作区峰值) + M_reserve(框架 / 碎片 / CUDA Graph 预留)
```

先把后两项的常见工程预留摸清，再重点拆前两项的主力大头：

- **`M_reserve`（通常预留总 HBM 的 8%–15%）**：包含驱动上下文、通信库（NCCL/HCCL）缓冲区、CUDA/ACL Graph 捕获显存以及内存池碎片；
- **`M_weights`（静态权重，占稳态大头）**：等于 **驻留 HBM 的总参数量 × 权重字节数**。务必牢记一条铁律——对 MoE 模型，**算力按激活参数算，但显存必须按总参数算**！同时，具备外置静态记忆表的模型（如 `Qwen3.8-Flash-Next` 的 51B N-gram、`DeepSeek-V4.1-Flash` 的 196B Engram）可将静态表卸载到主机 DRAM，从 HBM 权重账中直接扣减。

## 2. 动态状态显存（State）：从传统 KV Cache 到 2026 现代变体

推理过程中随请求动态分配的状态空间，按注意力架构分为四套完全不同的公式：

### 2.1 标准 MHA / GQA KV Cache（随序列长度 `S` 线性膨胀）

每层每个 token 需要存 `K` 和 `V` 两个张量，形状为 `[n_kv, d_h]`，共 `L` 层、每元素占 `b_kv` 字节：

```text
Bytes_per_tok(GQA) = 2 · L · n_kv · d_h · b_kv
```

### 2.2 MLA 压缩潜向量（DeepSeek / HY4 路线）

MLA 不再缓存完整 `K/V`，而是每层只缓存压缩后的联合潜向量 `c_KV`（维度 `d_c`）与解耦位置向量 `k_R`（维度 `d_r`），单 token 字节数骤降：

```text
Bytes_per_tok(MLA) = L · (d_c + d_r) · b_kv
```

如果在 MLA 之上再叠加 **FP4（E2M1）量化** 与 **CSA2 跨层索引/KV 复用**（如 `DeepSeek-V4.1-Flash`），全模型单 token 全局 KV 更能压到惊人的 **~890 字节**！

### 2.3 线性注意力定长状态（GDN / Linear Attention 路线）

对 `Qwen3.8-Flash-Next`、`GLM-5.3-Flash` 中的线性注意力层（如 Gated DeltaNet），历史上下文被折叠进一个**固定大小的递归状态矩阵** `[n_h, d_k, d_v]`：

```text
Bytes_per_req_layer(Linear) = n_h · d_k · d_v · b_state   （与序列长度 S 无关，O(1)！）
```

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

```text
HBM_kv_pool = HBM_total · (1 - reserve_ratio) - M_weights_hbm
B_max       = floor( HBM_kv_pool / M_state_per_req(S) )
```

切换下方交互账本中的真实模型、上下文长度 `S` 与节点 HBM 容量，直观感受不同架构在并发承载力上的数量级鸿沟：

```learn-diagram
theory-memory-lab
```

看一眼账本就能瞬间理解第四卷各家疯狂卷架构的商业动力：同样在 8×80GB（640 GB）节点上跑 128K 上下文，传统 70B GQA-8（BF16）只能撑起约 **10 路**并发；而 `DeepSeek-V4.1-Flash` 即使并发 **64 路 128K 请求**，全网 FP4 KV 合计也仅占 **~6.95 GB**，彻底把“显存并发墙”抹平！

当单张卡连 `M_weights` 都装不下，或者单卡带宽无法满足低时延 SLA 时，就必须把模型与请求切分到多张卡上——下一篇[多卡切分与资源分析：TP、PP、DP、EP 的显存、算力与通信账](/learn/inference/sharding-theory)将用同样的定量方法拆解多卡切分理论。

## 参考与修订

文中各类 KV 字节数、128K/1M 状态容量、Prefill 8.00 GB / 4.64 GB 峰值及 64×128K=6.95 GB 并发账本均已在 Python 3.12 实测验算通过。

- [Kwon et al., PagedAttention / vLLM](https://arxiv.org/abs/2309.06180)
- [DeepSeek-AI, DeepSeek-V2: Multi-head Latent Attention](https://arxiv.org/abs/2405.04434)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：建立推理显存四大构成总账、MHA/GQA/MLA/FP4/GDN 统一状态公式、Prefill 激活尖峰分析与并发反推公式，配交互账本 `theory-memory-lab` |
