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

在 Decode 中把 16 条请求合成一批，线性层可以共用一次权重读取，16 份独立历史却仍要分别访问。要判断哪一步先碰到上限，先分清两种交叉点。一个比较两类运算的 FLOPs，另一个比较同一算子的计算与搬运时间。

## 1. 推理计算量（FLOPs）怎么算？

以下将一次乘加计为 2 FLOP。先估线性矩阵乘，再估 QK 与 AV，不含归一化、Softmax 和采样。

### 1.1 线性投影层与 FFN / MoE：每激活参数 ≈ 2 FLOPs / token

对于任意一个线性矩阵乘 `[T, K] × [K, N]`（权重参数量 `P = K · N`），它的浮点运算量恰好是：

```math
\text{FLOPs}_{\text{linear}} = 2 \cdot T \cdot K \cdot N = 2 \cdot T \cdot P
```

其中 `T` 为 token 数，`K`、`N` 为线性层输入与输出特征维度，`P = K · N` 为该线性层的权重参数量（1 次乘加 MAC 计 2 FLOPs）。

将各矩阵实际处理的行数乘以相应参数量再求和。如果每个 token 都经过相同规模的投影，可简写为

- **每 token 约 2 × N_active FLOP**。这里仅计参与矩阵乘的权重。MoE 按选中专家和共享分支算，查表不按整张表算乘法。若 LM Head 只投影最后一行，应单独加这一行的开销。

### 1.2 Attention 机制：随上下文长度 `S` 增长的二次/线性项

对单层标准 Attention（`n_q` 个查询头，每头维度 `d_h`，`D = n_q · d_h`）：

- **无前缀的因果 Prefill** 有 S(S+1)/2 个有效位置对。每对 QK 和 AV 各需 2D FLOP，合计每层 2DS(S+1)。完整方阵则是 4DS²，块内被遮蔽的部分仍可能执行。
- **单步 Decode** 若已有 S 个历史位置，读取历史对应每层 4DS FLOP。计入当前输入自己的 K、V 后为 4D(S+1)。

把两块合起来，**Prefill 处理 1 条长度 `S` 的请求总 FLOPs** 约为：

```math
\text{FLOPs}_{\text{prefill}}(S) \approx 2 N_{\text{active}} S + 2 L D S(S+1)
```

L 是层数，D 为查询头数乘头维，下面的标准 MHA 示例恰好等于隐藏宽度。两项相等时 S + 1 = N_active / (LD)。

例如 D = 4096。单层四个方形投影有 4D² 个参数，只与它们比，交叉点为 S = 16383。若再计入中间宽度 4D 的双矩阵 FFN，每层共 12D²，交叉点移到 **49151**。这只比较逻辑工作量。局部窗口、分组投影或不同路由都会改写结果。

## 2. Roofline 模型：算术强度（OI）与硬件拐点（Ridge Point）

固定同一设备、同一 kernel 和精度。记计算峰值为 C FLOP/s，HBM 带宽上限为 β B/s。即使计算和访存能完全重叠，执行时间也不能低于两项中较大的一项。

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

以稠密峰值作参考。TFLOP/s 与 TB/s 都按十进制计，两项相除直接得到 FLOP/B。第三档仅是教学设定。

| 参考硬件与精度 | 峰值算力（TFLOPS） | HBM 带宽（TB/s） | 硬件拐点 `Ridge`（FLOPs/Byte） | 物理含义 |
|---|---|---|---|---|
| H100 SXM · BF16 | 989 | 3.35 | 295.2 | 稠密矩阵乘 |
| H100 SXM · FP8 | 1979 | 3.35 | 590.7 | 需对应 FP8 计算路径 |
| 假设设备 · FP16 | 320 | 1.60 | 200 | 便于手算 |

当 OI < C/β，带宽给出的下界更大。反之，计算下界更大。等号处两者相同。换成微基准测得的持续吞吐和带宽，得到的是特定形态的经验参考。实际 kernel 还可能受小矩阵并行度、访存模式或启动开销限制。

## 3. Batch 变大，为什么两颗点只有一颗移动？ {#3-交互实验室线性层-vs-attention-在-roofline-上的不同宿命}

先固定硬件和精度，只调 Batch。橙点对应方阵 GEMM，绿点只统计历史 KV 的复用。再单独切换 KV 位宽。曲线用同一参考屋顶比较位置，选择低位存储不会自动启用对应低精度计算。

```learn-diagram
theory-roofline-lab
```

### 权重只读一遍，激活还要读写多少？ {#定律-1线性层算术强度-2-b-b_w靠-batch-与量化可以救活}

令 B 为本次矩阵乘的输入行数，D 为方阵边长。每个权重读取一次，输入和输出各一次，每个激活元素 2 B。暂不计 scale、工作区和额外搬运。

```math
\mathrm{OI}=\frac{2BD^2}{b_wD^2+4BD}=\frac{2BD}{b_wD+4B}
```

只有权重流量占主导时，才近似为 2B/b_w。对拐点 R 解不等式，首次达到它的整数行数为 ⌈RwD/(2D−4R)⌉，其中 w = b_w。若 R ≥ D/2，有限 B 无法达到。

取 D = 4096。下表仅换权重存储，输入输出始终 16 位。

| B | BF16 | 8 位 | 4 位 |
|---:|---:|---:|---:|
| 1 | 1.0 | 2.0 | 4.0 |
| 32 | 31.5 | 62.1 | 120.5 |
| 128 | 120.5 | 227.6 | 409.6 |
| 512 | 409.6 | 682.7 | 1024.0 |

例如 R = 200，三种权重首次达到拐点分别需要 222、111、56 行。换成 BF16 参考档，16 位权重需 345 行，图中相邻可选档是 256 与 512。

### 每组 Query 共读一份 KV，为什么 B 会约掉？ {#定律-2attention-decode-算术强度-2-g-b_kv彻底不吃-batch-红利}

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
- 若 64 个查询头共享 8 个 KV 头，则 g = 8。BF16 KV 对应 8 FLOP/B，改成每元素 1 B 后为 16 FLOP/B。这里未计比例尺。
- **MLA** 吸收权重后改变了缓存布局与乘法维度，需要按潜向量和位置分支另算。

### 每步读完 64 GB 权重，光搬运要多久？ {#定律-3单请求-decode-的物理速度天花板怎么秒算}

当 `B=1`、上下文短，且每步都从显存读一次全部激活权重时，可以只看权重传输的时间下界。

```math
T_{\text{decode\_min}} \approx \frac{N_{\text{active}} \cdot b_w}{\text{HBM\_BW}}
```

其中 `N_active` 为单步激活参数量，`b_w` 为权重单参数字节数，`HBM_BW` 为显存有效带宽。

假设 32B Dense 每步读完裸权重，按单卡 3.35 TB/s 估算。

- BF16 读 64 GB，至少约 19.10 ms。
- 8 位读 32 GB，至少约 9.55 ms。
- 4 位读 16 GB，至少约 4.78 ms。

多卡时先按每个 rank 真实分片与副本重算，再看 collective 与计算重叠后的关键路径。不能把单卡结果直接除以卡数，也不能用一个 GEMM 的位置预测整场吞吐。

### 带宽 2 TB/s，为什么读历史 KV 至少要约 1 ms？ {#request-case}

取一次单设备全注意力 Decode。按 M2.5 的 62 层、48 个查询头、8 个 KV 头和 128 维头计算。假设 8192 个历史位置的 BF16 K、V 各从显存读一次，乘加计 2 FLOP。暂不计当前位置、权重、Softmax 和写回。

- 读 K、V 共 `2 × 62 × 8 × 128 × 8192 × 2 = 2,080,374,784 B`，即 1984 MiB。
- QK 和 AV 共 `4 × 62 × 48 × 128 × 8192 = 12,482,248,704 FLOP`，每字节 6 FLOP。

假设峰值 200 TFLOP/s、带宽 2 TB/s（十进制），拐点为 100 FLOP/B。两项下界取大，`max(0.0624, 1.0402) ≈ 1.04 ms`。这里只估算历史注意力，完整 TPOT 还要算其他操作和调度。

## 参考资料
- [NVIDIA H100 规格](https://www.nvidia.com/en-us/data-center/h100/) · 对标注结构化稀疏的峰值，表中按一半估算稠密值。

- [Austin et al., How to Scale Your Model: Roofline & Inference](https://jax-ml.github.io/scaling-book/inference/)
- [Williams et al., Roofline: An Insightful Visual Performance Model for Multicore Architectures](https://dl.acm.org/doi/10.1145/1498765.1498785)
