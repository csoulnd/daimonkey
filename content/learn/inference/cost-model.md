---
title: "算力分析与 Roofline 模型：FLOPs、访存量与时延下界"
type: guide
domain: inference
status: active
one_liner: "推导推理 FLOPs、访存字节与 Roofline 拐点，算清 Batch 与精度对时延下界的影响。"
prereq: [request-lifecycle]
related: []
sources:
  - https://jax-ml.github.io/scaling-book/inference/
  - https://arxiv.org/abs/2402.16363
version: "v0.1"
---

# 算力分析与 Roofline 模型：FLOPs、访存量与时延下界

上一篇我们定性看清了为什么 Prefill 卡算力、Decode 卡带宽。本篇进入硬核定量分析：**给一个真实模型和一块真实的 GPU/NPU，它的理论最快首字延迟（TTFT）和单步解码延迟（TPOT）极限到底是多少？Batch 要开到多大才能吃满芯片算力？为什么长上下文 Attention 怎么调大 Batch 都救不回来？**

## 1. 推理计算量（FLOPs）怎么算？

现代 Transformer 推理的浮点计算量（1 次乘加 MAC 计作 **2 FLOPs**）由两大块组成：

### 1.1 线性投影层与 FFN / MoE：每激活参数 ≈ 2 FLOPs / token

对于任意一个线性矩阵乘 `[T, K] × [K, N]`（权重参数量 `P = K · N`），它的浮点运算量恰好是：

```math
\text{FLOPs}_{\text{linear}} = 2 \cdot T \cdot K \cdot N = 2 \cdot T \cdot P
```

其中 `T` 为 token 数，`K`、`N` 为线性层输入与输出特征维度，`P = K · N` 为该线性层的权重参数量（1 次乘加 MAC 计 2 FLOPs）。

把这个结论累加到全模型所有线性层（Attention 的 `W_Q, W_K, W_V, W_O`、FFN/SwiGLU 的 `W_gate, W_up, W_down` 及输出头 `LM Head`），立即得到大模型推理最核心的一条经验精确公式：

- **单 token 线性计算量** ≈ **`2 · N_active`** FLOPs（对 Dense 模型，`N_active = N_total`；对 MoE 模型，**只按单 token 激活参数 `N_active` 计算**，未命中的专家和外置 N-gram/Engram 静态查表均不产生矩阵 FLOPs！）。

### 1.2 Attention 机制：随上下文长度 `S` 增长的二次/线性项

对单层标准 Attention（`n_q` 个查询头，每头维度 `d_h`，`D = n_q · d_h`）：

- **Prefill（长度 `S`）**：`Q · Kᵀ` 与 `P · V` 各自耗时约 `2 · S² · D`（考虑因果掩码下三角约省一半计算，单层有效算力约 `2 · S² · D`，整网 `L` 层合计约 **`2 · L · D · S²`**；若含完整非掩码上界则为 `4 · L · D · S²`）；
- **Decode 单步（历史长度 `S`）**：1 个新查询 `q_t` 对 `S` 个历史 `K, V` 各做点积与加权和，单层 `4 · D · S` FLOPs，整网 `L` 层合计 **`4 · L · D · S`** FLOPs / token。

把两块合起来，**Prefill 处理 1 条长度 `S` 的请求总 FLOPs** 约为：

```math
\text{FLOPs}_{\text{prefill}}(S) \approx 2 \cdot N_{\text{active}} \cdot S + 2 \cdot L \cdot D \cdot S^2
```

其中 `S` 为输入序列长度，`N_active` 为单 token 激活参数量，`L` 为 Transformer 层数，`D` 为隐藏特征维度。

短 Prompt（如 `S = 1K`）时第一项线性层占绝对主导；超长 Prompt（如 `S = 128K–1M`）时第二项 `S²` 反超成为算力黑洞——这就是稀疏注意力（DSA / CSA2 / QSA / MSA）必须把 `S` 裁剪到 `Top-K` 的直接数学原因。

## 2. Roofline 模型：算术强度（OI）与硬件拐点（Ridge Point）

芯片执行一个算子时，实际耗时同时受限于两道物理天花板——**算力时间 `T_math = FLOPs / Peak_FLOPS`** 和 **搬运时间 `T_mem = Bytes / HBM_BW`**。理想重叠下，算子耗时的理论下界为：

```math
T_{\text{ideal}} = \max\bigl(T_{\text{math}},\; T_{\text{mem}}\bigr)
= \max\!\left(\frac{\text{FLOPs}}{\text{Peak\_FLOPS}},\; \frac{\text{Bytes}}{\text{HBM\_BW}}\right)
```

定义算子的**算术强度（Operational Intensity / Arithmetic Intensity）**：

```math
\text{OI} = \frac{\text{FLOPs}}{\text{Bytes}} \qquad (\text{单位：FLOPs/Byte})
```

定义硬件的**算存比拐点（Ridge Point）**：

```math
\text{Ridge} = \frac{\text{Peak\_FLOPS}}{\text{HBM\_BW}} \qquad (\text{单位：FLOPs/Byte})
```

代入两款典型硬件参考规格算一笔账（以典型稠密峰值算力与 HBM 带宽口径为例）：

| 参考硬件与精度 | 峰值算力（TFLOPS） | HBM 带宽（TB/s） | 硬件拐点 `Ridge`（FLOPs/Byte） | 物理含义 |
|---|---|---|---|---|
| **H100 SXM（BF16）** | ~989 | 3.35 | **~295.2** | 每搬 1 字节必须算够 295 次才吃满算力 |
| **H100 SXM（FP8）** | ~1979 | 3.35 | **~590.7** | 算力翻倍但带宽未变，拐点同步翻倍！ |
| **昇腾 910B（FP16 参考档）** | ~320 | 1.60 | **~200.0** | 每搬 1 字节需算够 200 次才吃满 Cube |

判断法则极其简单：

- **`OI < Ridge`**：落在斜坡左侧，属于 **Memory-bound（访存受限）**，提速只能靠**减少搬运字节（量化 / KV 压缩 / 稀疏）**或**换更高带宽硬件**；
- **`OI ≥ Ridge`**：落在水平平台，属于 **Compute-bound（算力受限）**，提速只能靠**减少 FLOPs** 或**更高算力精度（FP8 / FP4 Tensor Core）**。

## 3. 交互实验室：线性层 vs Attention 在 Roofline 上的不同宿命

拖动下方 Batch Size（`B`）、切换硬件、权重位宽与 GQA/MLA 分组，亲自观察**橙点（线性层 Decode）**与**绿点（Attention Decode）**的截然不同轨迹：

```learn-diagram
theory-roofline-lab
```

从实验室里你能直接推导并印证三条极其关键的推理定律：

### 定律 1：线性层算术强度 ≈ `2 · B / b_w`，靠 Batch 与量化可以“救活”

对权重 `[D, D]`（每参数占 `b_w` 字节：BF16=2、FP8=1、INT4=0.5），输入 `[B, D]`（当 `B ≪ D` 时激活访存远小于权重）：

```math
\text{OI}_{\text{linear}}(B) \approx \frac{2 \cdot B \cdot D^2}{b_w \cdot D^2} = \frac{2B}{b_w}
```

其中 `B` 为当前并发批大小（token 数），`D` 为隐藏维度，`b_w` 为单个权重参数的字节数（BF16=2、FP8=1、INT4=0.5）。

用 Python 实测 `D = 4096` 的精确算术强度（含激活读写）：

| Batch `B` | BF16 (`b_w=2`) | FP8 (`b_w=1`) | W4A16 (`b_w=0.5`) | 对比 H100 BF16 拐点（295） |
|---:|---:|---:|---:|---|
| `1` | 1.0 | 2.0 | 4.0 | 全部深陷访存泥潭 |
| `32` | 31.5 | 63.0 | 120.5 | 仍全面受限于 HBM 带宽 |
| `128` | 120.5 | 240.9 | **409.6** | **W4A16 率先跨过 BF16 拐点！** |
| `512` | **409.6** | **819.2** | 1024.0 | BF16 / FP8 均进入算力饱和区 |

这解释了为什么 **W4A16 仅量化权重、计算仍用 FP16/BF16，却能在中小 Batch 下把 Decode 速度翻倍甚至翻四倍**：因为权重搬运字节缩成 `1/4`，线性层拐点 Batch `B* ≈ Ridge · b_w / 2` 也缩小为 `1/4`！

### 定律 2：全注意力 Decode 的算术强度与分组 {#定律-2attention-decode-算术强度-2-g-b_kv彻底不吃-batch-红利}

假设各请求独立读取历史 KV，每组查询头只从显存读取一次对应的 K 和 V，只统计 QK 与 AV。即使请求共享前缀存储，能否合并读取仍取决于内核。对一组 GQA，有

```math
\begin{aligned}
\text{FLOPs}_{\text{attn\_group}} &= 4 \cdot g \cdot S \cdot d_h \\[4pt]
\text{Bytes}_{\text{kv\_group}} &= 2 \cdot S \cdot d_h \cdot b_{\text{kv}} \\[6pt]
\text{OI}_{\text{attn\_decode}} &= \frac{4 \cdot g \cdot S \cdot d_h}{2 \cdot S \cdot d_h \cdot b_{\text{kv}}} = \frac{2g}{b_{\text{kv}}}
\end{aligned}
```

其中 `g = n_q / n_kv` 为每组共享同一 KV 头的 Query 头数，`S` 为历史上下文长度，`d_h` 为单头维度，`b_kv` 为 KV Cache 单元素字节数。

批量扩大时，计算量和历史读取量同比增加。此时 `B` 和 `S` 在比值中约掉，并不意味着并发对硬件利用率没有影响。

- 标准 **MHA**（BF16，`g=1`）的算术强度为 1 FLOP/B。
- **GQA-8（BF16, `g=8, b_kv=2`）**：`OI = 8.0 FLOPs/Byte`；升级 **FP8 KV（`b_kv=1`）** 翻倍至 `16.0 FLOPs/Byte`；
- **MLA** 吸收权重后改变了缓存布局与乘法维度，需要按潜向量和位置分支另算。

### 定律 3：单请求 Decode 的物理速度天花板怎么秒算？

当 `B=1`、上下文短，且每步都从显存读一次全部激活权重时，可以只看权重传输的时间下界。

```math
T_{\text{decode\_min}} \approx \frac{N_{\text{active}} \cdot b_w}{\text{HBM\_BW}}
```

其中 `N_active` 为单步激活参数量，`b_w` 为权重单参数字节数，`HBM_BW` 为显存有效带宽。

以 **32B Dense 模型**跑在单张 **H100（3.35 TB/s）** 为例（Python 精确验算）：

- **BF16（64 GB）**：`64 / 3350 ≈ 19.10 ms/tok`，在上述假设下约 52 tok/s。
- **FP8（32 GB）**：`32 / 3350 ≈ 9.55 ms/tok`（物理极限 **~105 tok/s**）；
- **W4A16（16 GB）**：`16 / 3350 ≈ 4.78 ms/tok`（物理极限 **~209 tok/s**）。

而在同等硬件上，像 `Qwen3.8-Flash-Next`（仅 **6B 激活**）或 `MiniMax-M2.5`（仅 **10B 激活**）这种超稀疏 MoE，单步读权重体量只有 32B Dense 的几分之一，这正是它们轻松跑出 100–200+ tok/s 的硬物理底气。

### 带宽 2 TB/s，为什么读历史 KV 至少要约 1 ms？ {#request-case}

取一次单设备全注意力 Decode。按 M2.5 的 62 层、48 个查询头、8 个 KV 头和 128 维头计算。假设 8192 个历史位置的 BF16 K、V 各从显存读一次，乘加计 2 FLOP。暂不计当前位置、权重、Softmax 和写回。

- 读 K、V 共 `2 × 62 × 8 × 128 × 8192 × 2 = 2,080,374,784 B`，即 1984 MiB。
- QK 和 AV 共 `4 × 62 × 48 × 128 × 8192 = 12,482,248,704 FLOP`，每字节 6 FLOP。

假设峰值 200 TFLOP/s、带宽 2 TB/s（十进制），拐点为 100 FLOP/B。两项下界取大，`max(0.0624, 1.0402) ≈ 1.04 ms`。这里只估算历史注意力，完整 TPOT 还要算其他操作和调度。

## 参考资料
文中硬件拐点、线性层算术强度、32B Decode 时延下界及 Attention `2g/b_kv` 算术强度均已在 Python 3.12 实测验算通过。

- [Austin et al., How to Scale Your Model: Roofline & Inference](https://jax-ml.github.io/scaling-book/inference/)
- [Williams et al., Roofline: An Insightful Visual Performance Model for Multicore Architectures](https://dl.acm.org/doi/10.1145/1498765.1498785)
