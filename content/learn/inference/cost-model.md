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

```text
FLOPs_linear = 2 · T · K · N = 2 · T · P
```

把这个结论累加到全模型所有线性层（Attention 的 `W_Q, W_K, W_V, W_O`、FFN/SwiGLU 的 `W_gate, W_up, W_down` 及输出头 `LM Head`），立即得到大模型推理最核心的一条经验精确公式：

- **单 token 线性计算量** ≈ **`2 · N_active`** FLOPs（对 Dense 模型，`N_active = N_total`；对 MoE 模型，**只按单 token 激活参数 `N_active` 计算**，未命中的专家和外置 N-gram/Engram 静态查表均不产生矩阵 FLOPs！）。

### 1.2 Attention 机制：随上下文长度 `S` 增长的二次/线性项

对单层标准 Attention（`n_q` 个查询头，每头维度 `d_h`，`D = n_q · d_h`）：

- **Prefill（长度 `S`）**：`Q · Kᵀ` 与 `P · V` 各自耗时约 `2 · S² · D`（考虑因果掩码下三角约省一半计算，单层有效算力约 `2 · S² · D`，整网 `L` 层合计约 **`2 · L · D · S²`**；若含完整非掩码上界则为 `4 · L · D · S²`）；
- **Decode 单步（历史长度 `S`）**：1 个新查询 `q_t` 对 `S` 个历史 `K, V` 各做点积与加权和，单层 `4 · D · S` FLOPs，整网 `L` 层合计 **`4 · L · D · S`** FLOPs / token。

把两块合起来，**Prefill 处理 1 条长度 `S` 的请求总 FLOPs** 约为：

```text
FLOPs_prefill(S) ≈ 2 · N_active · S + 2 · L · D · S²
```

短 Prompt（如 `S = 1K`）时第一项线性层占绝对主导；超长 Prompt（如 `S = 128K–1M`）时第二项 `S²` 反超成为算力黑洞——这就是稀疏注意力（DSA / CSA2 / QSA / MSA）必须把 `S` 裁剪到 `Top-K` 的直接数学原因。

## 2. Roofline 模型：算术强度（OI）与硬件拐点（Ridge Point）

芯片执行一个算子时，实际耗时同时受限于两道物理天花板——**算力时间 `T_math = FLOPs / Peak_FLOPS`** 和 **搬运时间 `T_mem = Bytes / HBM_BW`**。理想重叠下，算子耗时的理论下界为：

```text
T_ideal = max( T_math, T_mem ) = max( FLOPs / Peak_FLOPS,  Bytes / HBM_BW )
```

定义算子的**算术强度（Operational Intensity / Arithmetic Intensity）**：

```text
OI = FLOPs / Bytes   （单位：FLOPs / Byte）
```

定义硬件的**算存比拐点（Ridge Point）**：

```text
Ridge = Peak_FLOPS / HBM_BW   （单位：FLOPs / Byte）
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

```text
OI_linear(B) ≈ (2 · B · D²) / (b_w · D²) = 2 · B / b_w
```

用 Python 实测 `D = 4096` 的精确算术强度（含激活读写）：

| Batch `B` | BF16 (`b_w=2`) | FP8 (`b_w=1`) | W4A16 (`b_w=0.5`) | 对比 H100 BF16 拐点（295） |
|---:|---:|---:|---:|---|
| `1` | 1.0 | 2.0 | 4.0 | 全部深陷访存泥潭 |
| `32` | 31.5 | 63.0 | 120.5 | 仍全面受限于 HBM 带宽 |
| `128` | 120.5 | 240.9 | **409.6** | **W4A16 率先跨过 BF16 拐点！** |
| `512` | **409.6** | **819.2** | 1024.0 | BF16 / FP8 均进入算力饱和区 |

这解释了为什么 **W4A16 仅量化权重、计算仍用 FP16/BF16，却能在中小 Batch 下把 Decode 速度翻倍甚至翻四倍**：因为权重搬运字节缩成 `1/4`，线性层拐点 Batch `B* ≈ Ridge · b_w / 2` 也缩小为 `1/4`！

### 定律 2：Attention Decode 算术强度 = `2 · g / b_kv`，彻底不吃 Batch 红利！

在 Decode 阶段，批次里不同请求的历史上下文各不相同，**KV Cache 无法跨请求共享**！对一组 GQA（`g = n_q / n_kv` 个 Query 头共享 1 个 KV 头，KV 精度 `b_kv` 字节/元素）：

```text
FLOPs_attn_group = 4 · g · S · d_h
Bytes_kv_group   = 2 · S · d_h · b_kv
OI_attn_decode   = (4 · g · S · d_h) / (2 · S · d_h · b_kv) = 2 · g / b_kv
```

注意看分子分母里的 **`B` 和 `S` 全被消掉了**！

- 标准 **MHA（BF16, `g=1, b_kv=2`）**：`OI = 1.0 FLOPs/Byte`——无论 Batch 开到多大，永远卡死在最左端的带宽地板上；
- **GQA-8（BF16, `g=8, b_kv=2`）**：`OI = 8.0 FLOPs/Byte`；升级 **FP8 KV（`b_kv=1`）** 翻倍至 `16.0 FLOPs/Byte`；
- **MLA 矩阵吸收态（等效 `g ≈ 64–128`）**：把所有 Query 头压到共享潜向量 `c_KV` 上，一举把 Attention Decode 算术强度推升到 **`64–128 FLOPs/Byte`**——这正是 MLA 在长上下文 Decode 吞吐上碾压传统 GQA 的深层 Roofline 原理！

### 定律 3：单请求 Decode 的物理速度天花板怎么秒算？

当 `B = 1` 且处于短上下文（权重大于 KV）时，单步解码的理论绝对下界就是“把所有激活权重读一遍的时间”：

```text
T_decode_min ≈ (N_active · b_w) / HBM_BW
```

以 **32B Dense 模型**跑在单张 **H100（3.35 TB/s）** 为例（Python 精确验算）：

- **BF16（64 GB）**：`64 / 3350 ≈ 19.10 ms/tok`（物理极限 **~52 tok/s**，任何软件优化都不可能突破）；
- **FP8（32 GB）**：`32 / 3350 ≈ 9.55 ms/tok`（物理极限 **~105 tok/s**）；
- **W4A16（16 GB）**：`16 / 3350 ≈ 4.78 ms/tok`（物理极限 **~209 tok/s**）。

而在同等硬件上，像 `Qwen3.8-Flash-Next`（仅 **6B 激活**）或 `MiniMax-M2.5`（仅 **10B 激活**）这种超稀疏 MoE，单步读权重体量只有 32B Dense 的几分之一，这正是它们轻松跑出 100–200+ tok/s 的硬物理底气。

下一篇[显存占用分析：权重、KV Cache、激活峰值与容量边界](/learn/inference/kv-cache-basics)将从“时间/算力账”转向“空间/显存账”，把权重、各类现代 KV/线性状态、激活峰值和集群最大并发算得明明白白。

## 参考与修订

文中硬件拐点、线性层算术强度、32B Decode 时延下界及 Attention `2g/b_kv` 算术强度均已在 Python 3.12 实测验算通过。

- [Austin et al., How to Scale Your Model: Roofline & Inference](https://jax-ml.github.io/scaling-book/inference/)
- [Williams et al., Roofline: An Insightful Visual Performance Model for Multicore Architectures](https://dl.acm.org/doi/10.1145/1498765.1498785)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：推导线性层/Attention FLOPs、算术强度、H100/910B Roofline 拐点、Batch 拐点公式与 Attention `2g/b_kv` 定律，配交互实验室 `theory-roofline-lab` |
