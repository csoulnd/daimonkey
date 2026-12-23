---
title: "数值格式与量化基础：FP16 / BF16 / FP8 / MXFP4 与量化推演"
type: guide
domain: inference
status: active
one_liner: "从符号/指数/尾数位出发，学会计算动态范围、步长与精度损失，打通量化反量化机制与 WxAxCx 链路推演。"
prereq: [probability]
related: []
sources:
  - https://docs.pytorch.org/docs/2.14/tensor_attributes.html
  - https://arxiv.org/abs/2209.05433
  - https://arxiv.org/abs/2211.10438
  - https://arxiv.org/abs/2306.00978
  - https://www.opencompute.org/documents/ocp-microscaling-formats-mx-v1-0-spec-final-pdf
version: "v0.4"
---

# 数值格式与量化基础：FP16 / BF16 / FP8 / MXFP4 与量化推演

同一个 0.8，存成 INT4 后可能变成 0，也可能恢复到约 0.857。要解释这段误差，先看编码允许哪些数，再看哪些元素共用一把刻度尺。

## 1. 同为 16 位，为什么 BF16 范围更大，FP16 刻度更密？ {#1-常见数值精度格式位结构范围步长与精度损失}

### 1.1 符号位、指数位与数值位（尾数位）

在二进制浮点数（IEEE 754 及 AI 低比特扩展格式）中，一个数的所有比特被切分为三段：

- **符号位（Sign, `S`，恒为 1 bit）**：`0` 表示正数，`1` 表示负数；
- **指数位（Exponent, `E` bit）**：决定**动态范围**——即这个格式最大能表示多大、最小能表示多小的数量级；
- **数值位 / 尾数位（Mantissa / Fraction, `M` bit）**：决定**数值精度（分辨率）**——即在同一个 `2` 的幂区间 `[2ᵉ, 2ᵉ⁺¹)` 内，能划分出多少个细密刻度。

对于普通正规浮点数（Normal Number），其真实数值由三段共同决定：

```math
v = (-1)^{S} \times 2^{\,E_{\text{raw}} - \text{bias}} \times \left(1 + \sum_{k=1}^{M} b_k \cdot 2^{-k}\right)
```

其中 `S ∈ {0, 1}` 为符号位，`E_raw` 为 `E` 位无符号整数指数，`bias = 2^(E−1) − 1` 为指数偏置（用来同时表示正负指数），`bₖ ∈ {0, 1}` 为第 `k` 位尾数比特（括号前的 `1` 是省下来的隐含最高位）。

点击下方交互图切换不同格式，直观对比各格式的位分配：

```learn-diagram
num-bit-layout
```

推理工程中最常见的数值格式对照如下：

| 格式 | 位宽 / 字节 | 位分配（S / E / M） | 偏置 `bias` | 最大有限值 | 核心特点 |
|---|---|---|---|---|---|
| **FP32** | 32 bit / 4 B | `1 + 8 + 23` | `127` | `≈ 3.40 × 10³⁸` | 范围极大、精度极高，通用高精度基准 |
| **FP16** | 16 bit / 2 B | `1 + 5 + 10` | `15` | `65504` | 尾数比 BF16 细，但指数仅 5 位，范围更窄 |
| **BF16** | 16 bit / 2 B | `1 + 8 + 7` | `127` | `≈ 3.39 × 10³⁸` | 正规指数范围与 FP32 一致，小数位较少 |
| **FP8 E4M3FN** | 8 bit / 1 B | 1 + 4 + 3 | 7 | 448 | 无无穷编码，保留 NaN |
| **FP8 E5M2** | 8 bit / 1 B | `1 + 5 + 2` | `15` | `57344` | 与 FP16 同指数位、动态范围更大，尾数更粗 |
| **INT8** | 8 bit / 1 B | 8 bit 定点整数 | 无 | `[-128, 127]` | 无指数位、全局步长均匀，须配合外置 `scale` |
| **有符号 INT4** | 4 bit | 二进制补码 | 无 | −8 至 7 | 同组反量化间距固定 |
| **MXFP4** | 平均 4.25 bit | E2M1 与共享 E8M0 | 元素 1 | 元素幅值上限 6 | 32 个元素加一份比例尺共 17 B，未计对齐 |

### 1.2 学会计算动态范围与精度步长（ULP）

对保留全 1 指数作特殊值的 IEEE 二进制格式，最大有限值和正规区间内相邻格点的距离为

```math
v_{\max} = \bigl(2 - 2^{-M}\bigr) \times 2^{\,e_{\max}}, \qquad
\operatorname{ULP}(e) = 2^{\,e - M}
```

e_max = 2ᴱ − 2 − bias，M 为小数位数。例如 FP16 的 1.5 编为 0 | 01111 | 1000000000。E4M3FN 另有规则，指数 1111 仍能表示有限值，小数 111 留给 NaN，故最大值为 1.75 × 2⁸ = 448。

立刻用两组数字验算：
- **算 `FP16`（`E=5, M=10, bias=15`）的最大值**：`e_max = (32 − 2) − 15 = 15`，最大有限值 `v_max = (2 − 2⁻¹⁰) × 2¹⁵ = 65504`；
- **算 `BF16`（`M=7`）在不同区间的精度步长**：
  - 在 `[1, 2)`（`e = 0`）内：`ULP = 2^(0 − 7) = 1/128 ≈ 0.0078`；
  - 在 `[1024, 2048)`（`e = 10`）内：`ULP = 2^(10 − 7) = 8.0`——也就是说，当累加和滚到 `1024` 时，相邻两个能表示的 BF16 数之间整整隔了 `8`！

相比之下，**定点数（`INT8` / `INT4`）**没有指数位，映射回实数后的步长在整条数轴上恒等于同一个 **`scale`**。

### 1.3 什么是数值溢出？什么是理论上的精度损失？

以最近偶数舍入为例。BF16 在 1024 上方的下一格是 1032，1024 + 1 若直接存回 BF16 仍为 1024。1028 正好居中，也舍入到尾数末位为偶的 1024。先用 FP32 累加再转换，结果可能不同。

FP16 最大有限值 65504，上溢结果取决于舍入和饱和策略。另一端，若保留次正规数，最小正刻度为 2⁻²⁴。它的 0.75 倍仍舍入到该刻度，0.5 倍才舍入到零。开启 Flush-to-Zero 会改变这个边界。

在局部相邻格点之间就近舍入，绝对误差至多是间距的一半。超出量化范围被截断时，这个上界失效。

### 1.4 一次矩阵乘会用到几种精度？ {#14-现代模型各处的典型精度分布为什么必须引入量化与反量化}

先区分磁盘上的权重、算子输入、内部累加和输出。一个 70B 模型若全用 BF16，裸权重占 140 GB。即使线性层压到 4 位，也要另计分组参数和保留高精度的层。

例如低位权重可以解包后参与浮点乘法，累加用 FP32，输出再写回 BF16 残差流。Norm、Softmax 的归约精度和 KV 的存储精度应分别核对。

## 2. 同一个 0.8，为什么换个组就能保留下来？ {#2-量化与反量化核心机制}

均匀量化以 scale 为间距，零点 zp 指定实数 0 对应的整数码。下面取最近偶数舍入，再限制到编码范围。

```math
\begin{aligned}
q &= \operatorname{clamp}\!\left(\operatorname{round}\!\left(\frac{r}{\text{scale}}\right) + \text{zp},\; q_{\min},\; q_{\max}\right) \\[6pt]
\hat{r} &= (q - \text{zp}) \times \text{scale}
\end{aligned}
```

其中 `r` 为原始高精度浮点数，`scale` 为量化步长（缩放因子），`zp` 为整数零点偏移（对称量化时 `zp = 0`），`[q_min, q_max]` 为目标低比特表示范围，`q` 为量化后的低比特数值，`r̂` 为反量化还原的近似浮点值。

### 2.1 对称量化 vs 非对称量化 & 量化粒度

在下方交互图中切换 **对称 vs 非对称**、调整 **数据分布（含离群值 Outlier）** 与 **量化粒度（Per-Tensor vs Per-Group）**，直观观察量化网格如何贴合分布以及误差变化：

```learn-diagram
num-quant-mapping
```

- **对称**例取 zp = 0，INT4 只用 −7 到 7。把 [0.15, 0.42, 0.80, 1.00] 与 12 放一起，scale = 12/7，0.8 量化成 0，误差 0.8。让前四项单独成组，scale = 1/7，得到 6，恢复 6/7，误差约 0.057。
- **非对称**可按含零的区间宽度除以码距总数，选最近的合法零点。图中 [0,4] 映射到 UINT8，zp 恰好也是 0。
- 每张量一个 scale 最省元数据。权重按输出通道、激活按 token 或进一步分组可隔离部分离群值，但需要读更多比例尺。MXFP4 在组内仍用非均匀浮点格点，不能套整数等距公式。

### 2.2 PTQ（训练后量化）vs QAT（量化感知训练）

PTQ 在训练后量化，可借助校准集估计范围。QAT 在训练中模拟目标量化误差，让权重适应舍入和截断。训练时实际使用低精度算子又是另一项选择。

## 3. 看到 W8A8C8，能确定硬件执行什么吗？ {#3-实战推演给定任意-wxaxcx推导出哪里量化哪里反量化}

本图用 W、A、C 分别表示权重、激活与 KV Cache 的目标位宽。省略 C 时缓存精度未指定。

图中给出可能的执行方式，比例只比较等量元素的有效载荷，未计比例尺、填充和混合精度层。

```learn-diagram
num-quant-schemes
```

**先查编码。** W4A16 可以把 INT4 权重还原到 16 位后计算。W8A8 可能用整数也可能用浮点，激活比例尺可预先校准或运行时求得。W4A8 的解包位置和是否有原生混合乘法需查后端。

**再查缓存。** [vLLM-Ascend 的 ModelSlim 配置](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/configs/modelslim_config.py#L62-L86)区分 MXFP8、HiF8 和特定 QSA 的 INT8 等 C8 配方，也识别 QK 动态 MXFP4、V 按通道的 C4 标记。配置能识别标记，不保证设备支持。以 [C8-MXFP 分支](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/configs/modelslim_config.py#L1001-L1011)为例，还要核对缓存 dtype、层型和配方。

**最后查执行。** 缓存读取时可能在 Attention 内融合缩放，无需先写出整份高精度 KV。裸载荷减半也无法推出吞吐翻倍。

## 量化与精度排查的四个问题

1. 第一次出现非有限值或误差突增在哪一层？
2. 量化轴、分组边界、舍入和零点是否与导出端一致？
3. 哪些敏感层保留原精度，实际累加和写回各用什么格式？
4. 校准集是否覆盖目标长度和分布，换用高精度基线后误差如何变化？

只改存储格式能省多少？在[单独量化 KV 的对照](/learn/inference/quantization-memory#operator-case)里先按元素字节数计算，再检查缩放开销和误差。

下一篇[硬件基础：推理工程中的各类硬件单元](/learn/inference/hardware-basics)将把这些数据格式与算子放回真实机器，讲清 CPU、DRAM、SSD、HBM、GPU 与 NPU 各自在推理链路中扮演什么角色。

## 参考资料

- [ONNX QuantizeLinear · 舍入与饱和](https://onnx.ai/onnx/operators/onnx__QuantizeLinear.html) · [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/)

- [PyTorch 2.14：Tensor Attributes (dtype)](https://docs.pytorch.org/docs/2.14/tensor_attributes.html)
- [Micikevicius et al., FP8 Formats for Deep Learning](https://arxiv.org/abs/2209.05433)
- [OCP Microscaling Formats (MX) v1.0 Specification（MXFP4 / E8M0）](https://www.opencompute.org/documents/ocp-microscaling-formats-mx-v1-0-spec-final-pdf)
- [Xiao et al., SmoothQuant: Accurate and Efficient Post-Training Quantization for Large Language Models](https://arxiv.org/abs/2211.10438)
- [Lin et al., AWQ: Activation-aware Weight Quantization for LLM Compression and Acceleration](https://arxiv.org/abs/2306.00978)
