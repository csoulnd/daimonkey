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

一台标称 640 GB 的节点，扣完权重和预留还剩 436 GB。若每条请求占 10 GiB，能放下 43 条吗？先统一成字节。**1 GB = 10⁹ B，1 GiB = 2³⁰ B**，43 条需要约 462 GB。下文 K、M 表示 token 数时分别按 1024、1048576 算。

## 权重能装下，为什么请求一来还会 OOM？ {#1-推理显存总账四大组成部分}

选定一个 rank，检查每个执行阶段同时驻留的内存是否满足

```math
M_{\text{weights}} + M_{\text{state}} + M_{\text{act}} + M_{\text{reserve}} \leq \text{HBM}_{\text{total}}
```

- **权重**按本卡实际驻留的分片和副本计。MoE 每步只选几个专家，未选中的专家也可能驻留。量化后还要算比例尺、零点和填充，卸载到主机的表另列。
- **状态**包括 KV、递归矩阵等。分页池可能已整池预分配，此时新增请求消耗空闲块，不再把池内的有效字节加一次。
- **激活与工作区**看同一时刻的存活量。Prefill 的大中间张量和 Decode 的峰值不能直接相加。
- **运行时**包括设备上下文、通信缓冲和图内存等。用后端实测可用量时，先确认已扣哪些项。

## 上下文翻倍，哪些状态会跟着翻倍？ {#2-动态状态显存state从传统-kv-cache-到-2026-现代变体}

同一个混合模型可包含多种层。先逐层算逻辑载荷，再看后端如何分片、复制和分配页。

### 2.1 标准 MHA / GQA KV Cache（随序列长度 `S` 线性膨胀）

每层每个 token 需要存 `K` 和 `V` 两个张量，形状为 `[n_kv, d_h]`，共 `L` 层、每元素占 `b_kv` 字节：

```math
\text{Bytes}_{\text{per\_tok}}(\text{GQA}) = 2 \cdot L \cdot n_{\text{kv}} \cdot d_h \cdot b_{\text{kv}}
```

其中系数 `2` 代表 K 与 V 两份，`L` 为层数，`n_kv` 为 KV 头数，`d_h` 为单头维度，`b_kv` 为单元素字节数。

### 2.2 MLA 压缩潜向量（DeepSeek / HY4 路线）

采用紧凑 MLA 存储时，主缓存每个位置保存联合潜向量与解耦的 RoPE Key。若两者元素字节数相同，且所有层规格相同，

```math
\text{Bytes}_{\text{per\_tok}}(\text{MLA}) = L \cdot (d_c + d_r) \cdot b_{\text{kv}}
```

其中 `L` 为层数，`d_c` 为压缩潜向量 `c_KV` 维度，`d_r` 为解耦位置向量 `k_R` 维度，`b_kv` 为单元素字节数。

这里没有计入独立索引、量化元数据或其他窗口。Top-k 限制一次读取的位置数，不能据此把保留历史的容量也截到 k。

### 2.3 线性注意力定长状态（GDN / Linear Attention 路线）

Gated DeltaNet 与 KDA 的更新规则有别。若解码时只保留每头一份最新的递归矩阵，矩阵部分为

```math
\text{Bytes}_{\text{per\_req\_layer}}(\text{Linear}) = n_h \cdot d_k \cdot d_v \cdot b_{\text{state}} \qquad (\text{与序列长度 } S \text{ 无关，} O(1))
```

其中 `n_h` 为线性注意力头数，`d_k`、`d_v` 为每头状态矩阵维度，`b_state` 为状态元素字节数。

例如 32 头、每头 128 × 128、FP16，每层每请求为 1 MiB。换成 FP32 就是 2 MiB。短卷积历史、用于恢复前缀的状态快照另计。

### 2.4 滑窗注意力（SWA）与稀疏索引缓存

SWA 限制本次查询能看见的范围。只有当后端允许旧页回收，且其他层或请求不再引用时，窗口外的物理页才能释放。稀疏层还可能维护索引键或分块摘要，尺寸随具体实现而变。

下表比较单条请求的逻辑载荷。前两行头维均为 128。V4.1 行仅按模型卡公布的全局缓存平均值估算，不含滑窗，也不表示每步都恰好新增 890 B。

| 配置 | 每位置 | 128K | 1M |
|---|---:|---:|---:|
| MHA · 80 层 64 KV 头 BF16 | 2560 KiB | 320 GiB | 2560 GiB |
| GQA · 80 层 8 KV 头 BF16 | 320 KiB | 40 GiB | 320 GiB |
| MLA · 61 层 × 576 BF16 | 68.625 KiB | 8.578 GiB | 68.625 GiB |
| V4.1-Flash 全局缓存 | 约 890 B | 约 0.109 GiB | 约 0.869 GiB |
| 上述单层递归矩阵 | 定长 | 1 MiB | 1 MiB |

## 为什么长 Prompt 可能在第一步就耗尽显存？ {#3-容易被忽视的-oom-杀手prefill-激活峰值}

假设一条请求、64 个 Query 头、BF16 分数。若完整写出 [64, S, S]，8192 个位置要 **8 GiB**，32768 个位置要 **128 GiB**。分块在线 Softmax 可以避免物化整张分数矩阵。

另一处峰值来自 LM Head。若输出所有位置的 FP32 logits，8192 × 152064 × 4 B = **4.640625 GiB**。只需下一词时可先取末行再投影。若还请求 prompt logprobs，要核对实际计算行数与分块方式。

## 436 GB 的状态池能装几条 32K 请求？ {#4-交互账本真实模型最大并发数反推}

先看理想平衡的多卡节点。假设没有前缀共享、页尾浪费或额外副本，所有请求等长。将激活和运行时合并预留，所有量统一成 B 后向下取整。

```math
\begin{aligned}
\text{HBM}_{\text{kv\_pool}} &= \text{HBM}_{\text{total}} \cdot (1 - \text{reserve\_ratio}) - M_{\text{weights\_hbm}} \\[4pt]
B_{\max} &= \left\lfloor \frac{\text{HBM}_{\text{kv\_pool}}}{M_{\text{state\_per\_req}}(S)} \right\rfloor
\end{aligned}
```

默认 8 × 80 GB，70B 参数按 BF16 驻留 140 GB。教学预留 10% 即 64 GB，余下 436 GB。80 层 GQA 每位置 320 KiB，32K 占 10 GiB，故 **⌊436000000000 ÷ 10737418240⌋ = 40 路**。

切到 M2.5，保持权重不动，只换 KV 精度。其他预设也只算图中列出的状态，主机表与驻留量为假设。若各 rank 共同服务每条请求，要分别算能容纳几条，取最小值。比如 KV 头被复制时，继续增加 TP 不一定降低每卡的缓存量。

```learn-diagram
theory-memory-lab
```

### 为什么预留容量会比实际写入多一个位置？ {#request-case}

单设备保存 62 层、每层 8 个 KV 头、头维 128 的 BF16 缓存。每个位置的 K 和 V 共占 `2 × 62 × 8 × 128 × 2 B = 248 KiB`。输入 8192 个 token，逐个生成 128 个，最后一个未送回模型，实际写入 8192 + 127 个位置。

停止时 8319 个位置占 `8319 × 248 ÷ 1024 ≈ 2014.76 MiB`。若为输入和全部输出预留 8320 个位置，每条正好 2015 MiB。假设扣完权重、工作区和元数据后有 8 GiB 纯 KV 池，不共享时可容纳 `⌊8192 ÷ 2015⌋ = 4` 条这样的满长请求。

实际服务还要检查[分页和前缀复用](/learn/inference/kv-memory-management)，以及[多卡切分](/learn/inference/sharding-theory)后的副本。P/D 分离时两端分别做容量账，交接流量另算。

## 参考资料
- [M2.5 配置](https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/36f171c15db66576b4b40a4011eb77fe9ac770c2/config.json) · [Qwen3.8-Flash-Next 配置](https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/812d96e10a0dd82b69d749e68693698cf6c36daa/config.json) · [V4.1-Flash 全局缓存](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/README.md#L45-L51)

- [Kwon et al., PagedAttention / vLLM](https://arxiv.org/abs/2309.06180)
- [DeepSeek-AI, DeepSeek-V2: Multi-head Latent Attention](https://arxiv.org/abs/2405.04434)
