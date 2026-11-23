---
title: "数值格式与量化基础：FP16 / BF16 / FP8 / INT 与 W8A8C8"
type: guide
domain: inference
status: active
one_liner: "系统拆解推理常见精度格式、量化与反量化原理、对称/非对称、PTQ/QAT 以及 W8A8C8 等量化方案。"
prereq: [probability]
related: []
sources:
  - https://docs.pytorch.org/docs/2.14/tensor_attributes.html
  - https://arxiv.org/abs/2209.05433
  - https://arxiv.org/abs/2211.10438
  - https://arxiv.org/abs/2306.00978
version: "v0.3"
---

# 数值格式与量化基础：FP16 / BF16 / FP8 / INT 与 W8A8C8

前面几篇讨论了矩阵乘法和张量存储，落到真实设备上，一个 70B 参数的模型按 FP32 存需要约 280 GB，按 BF16 存降到约 140 GB，按 INT4 存则只需约 35 GB。数值格式不仅决定了**显存装不装得下、搬运有多快**，还决定了**算子会不会溢出、精度能保住多少**。

本篇围绕大模型推理最核心的四个问题展开：**常见数据精度格式的位宽取舍 → 为什么表示范围完全不同的格式之间可以做量化与反量化 → 对称/非对称量化与 PTQ/QAT 的工程差异 → 读懂 `W8A8`、`W4A16`、`W8A8C8` 等量化对象命名。**

## 1. 大模型推理常见的数据精度格式

在二进制里，同样是 16 bit 或 8 bit，把比特分配给**指数位（Exponent，决定能表示多大/多小的动态范围）**还是**尾数位（Mantissa，决定相邻两个可表示数之间有多密）**，会带来截然不同的数值特性。点击下方格式切换观察比特位布局：

```learn-diagram
num-bit-layout
```

推理工程中最常见的格式对比如下：

| 格式 | 位宽 / 字节 | 位分配（S/E/M） | 大致最大有限值 | 典型推理角色 |
|---|---|---|---|---|
| **FP32** | 32 bit / 4 B | 1 + 8 + 23 | `≈ 3.40 × 10³⁸` | 矩阵乘内部累加器、Softmax / RMSNorm / RoPE 等数值敏感运算 |
| **FP16** | 16 bit / 2 B | 1 + 5 + 10 | `65504` | 精度比 BF16 细，但指数仅 5 位，大激活值易溢出成 `Inf` |
| **BF16** | 16 bit / 2 B | 1 + 8 + 7 | `≈ 3.39 × 10³⁸` | 与 FP32 同动态范围、几乎不溢出，当前 LLM 权重与激活主流基线 |
| **FP8 E4M3** | 8 bit / 1 B | 1 + 4 + 3 | `448` | 尾数更细，主流用于前向推理的权重、激活与 KV Cache 量化 |
| **FP8 E5M2** | 8 bit / 1 B | 1 + 5 + 2 | `57344` | 指数与 FP16 相同、范围更大，适合动态范围偏大的张量或梯度 |
| **INT8** | 8 bit / 1 B | 8 bit 定点整数 | `[-128, 127]` 或 `[0, 255]` | 无指数位、步长均匀，配合外置 `scale` 用于 W8A8 / KV8 量化 |
| **INT4 / NF4** | 4 bit / 0.5 B | 4 bit 定点 / 分位点 | 仅 16 个离散刻度 | 极致压缩权重体积（2 个数打包进 1 字节），典型用于 W4A16 / W4A8 |

浮点数的精度是**相对尺度**：数越小刻度越密，数越大相邻两个可表示数的间隔（ULP）越宽；而定点数（INT8 / INT4）在整条数轴上步长完全均匀。

## 2. 量化与反量化：为什么表示范围不同，却可以做量化？

初学者最常问的问题是：**BF16 能表示到 `±3.4 × 10³⁸`，INT8 只能表示 `-128 ~ 127` 这 256 个整数，两边范围差了几十个数量级，怎么可能把一个转成另一个？**

答案藏在**实际张量的局部取值范围**与**外置缩放标尺（`scale`）**里：

1. **真实权重和激活远没有用满整个浮点宇宙**：
   BF16 有 8 位指数是为了覆盖通用科学计算；但在大模型某一层、某一个输出通道或某一组 128 个权重里，所有数值往往紧密集中在一个极窄的有限区间 `[r_min, r_max]`（例如 `[-0.85, +1.15]`）。

2. **量化不是直接强转 `cast`，而是「区间映射 + 共享标尺」**：
   直接 `tensor.to(torch.int8)` 会把 `[-0.85, +1.15]` 全部截断成 `-0, 0, 1`，信息瞬间清零；真正的**线性均匀量化（Uniform Affine Quantization）**是先算出一个高精度浮点标尺 `scale`（步长）和可选偏移 `zero_point`（零点），把 `[r_min, r_max]` 等比例缩放、铺满整数网格 `[q_min, q_max]` 再四舍五入：

```text
量化（Quantize）:     q  = clamp(round(r / scale) + zp, q_min, q_max)
反量化（Dequantize）: r̂ = (q − zp) × scale
```

换句话说：**浮点数是“每个元素都自己背着一个指数位”，而量化是“把一整组元素共有的数量级抽出来，存成一个共享的高精度 `scale`，组内每个元素只存低比特整数刻度编号 `q`”。** 这样既抹平了原本巨大的范围差异，又把每元素存储压缩到 8 bit 甚至 4 bit。

### 2.1 对称量化 vs 非对称量化

根据 `zero_point` 是否固定为 `0`，线性量化分为两类。切换下方交互图的 4 个场景，对比刻度利用率、误差与离群值影响：

```learn-diagram
num-quant-mapping
```

| 对比维度 | 对称量化（Symmetric） | 非对称量化（Asymmetric） |
|---|---|---|
| **映射区间** | 强制关于 `0` 对称：`[-α, +α]`，其中 `α = max(|r_min|, |r_max|)` | 紧贴真实上下界 `[r_min, r_max]` |
| **核心公式** | `zp = 0`，`scale = α / q_max`（INT8 常取 `[-127, 127]`） | `scale = (r_max − r_min) / (q_max − q_min)`，`zp = round(q_min − r_min / scale)` |
| **刻度利用率** | 分布关于 0 对称时（如多数权重）利用率高；**分布偏斜或全非负时浪费一半刻度** | **永远 100% 用满整数刻度**，偏斜激活（如 ReLU / Softmax 后）精度更高 |
| **矩阵乘计算开销** | 极干净：`r̂₁·r̂₂ = (s₁s₂)·(q₁q₂)`，直接做纯整数 GEMM 后乘一次标尺 | 展开出现交叉项 `(q₁−z₁)(q₂−z₂) = q₁q₂ − z₁q₂ − z₂q₁ + z₁z₂`，需额外补偿计算 |

### 2.2 量化粒度如何对抗离群值（Outlier）

误差主要来自两处：**区间内的舍入误差（≤ 0.5 × scale）**与**超出裁剪范围的截断饱和误差**。大模型激活和权重常混入极少数幅值比普通值大十倍以上的**离群值（Outlier）**：

- **Per-Tensor（整张张量共用 1 个 `scale`）**：只要出现一个超大离群值，`scale` 被迫拉大 10 倍，其余 99.9% 的普通值全部挤进 `0, ±1` 几个刻度，精度雪崩；
- **Per-Channel（权重按输出通道）/ Per-Token（激活按每个 token）**：每个通道或每个 token 各自维护独立的 `scale`，极大隔离离群值，且与矩阵乘法的规约维度天然对齐；
- **Per-Group（分组量化，如每 128 个权重一组）**：W4 量化标配——每 128 个 INT4 权重配一个 FP16/BF16 `scale`（仅增加约 `16 / 128 = 0.125 bit/参数` 的极小额外存储），就能把 4-bit 精度拉到接近无损。

## 3. 训练后量化（PTQ）与训练感知量化（QAT）

确定了量化公式后，如何拿到最佳的权重、裁剪阈值与 `scale`？工业界分为两大路线：

| 对比维度 | PTQ（Post-Training Quantization，训练后量化） | QAT（Quantization-Aware Training，训练感知量化） |
|---|---|---|
| **基本做法** | 模型训练完成后，**不重新训练**，仅用少量校准集（Calibration Data，通常几百条文本）做前向统计激活分布或逐层最小化重构误差 | 在训练或微调阶段的前向图中插入**伪量化节点（Fake Quantize：先量化再立刻反量化）**，反向传播通过直通估计器（STE）让权重主动适应量化噪声 |
| **算力与时间成本** | 极低（单机几分钟到几小时即可产出量化权重） | 高（需要训练数据、反向传播显存与大规模 GPU/NPU 算力） |
| **精度表现** | FP8 / W8A8 几乎无损；W4A16 配合平滑/误差补偿算法精度也很高 | 极低比特（如原生 W4A4、甚至 2-bit/1.58-bit）下的精度上限显著高于 PTQ |
| **代表方法** | SmoothQuant（把激活离群值平滑迁移到权重）、AWQ（保护关键显著通道）、GPTQ（二阶误差逐列补偿） | 原生 FP8 / INT4 QAT 微调与从头低比特训练 |

在 LLM 推理部署中，**PTQ 是绝对主流**（开发周期短、无需原始全量语料）；当业务对极低比特（如 W4A4）有严苛精度要求且拥有训练预算时，才会引入 QAT。

## 4. 量化对象的命名体系：`W8A8`、`W4A16`、`W8A8C8` 与 `W4A8`

工程文档和推理框架里经常见到 `W4A16`、`W8A8`、`W8A8C8`、`KV8` 等缩写，拆开三个字母就一目了然：

- **`W`（Weight）**：模型权重矩阵的存储与参与计算位宽；
- **`A`（Activation）**：层间激活张量的位宽；
- **`C` / `KV`（KV Cache）**：自回归生成阶段缓存的历史 Key / Value 张量位宽（未写 `C` 时默认 KV Cache 维持 BF16/FP16，即 `C16`）。

不同量化对象瞄准的是完全不同的硬件瓶颈。点击下方交互图切换 5 种常见方案，对照权重、激活、KV Cache 的存储与 GEMM 执行路径：

```learn-diagram
num-quant-schemes
```

理解这套命名体系，记住两条最重要的推理工程规律：

1. **看清瓶颈再选方案（Memory-bound vs Compute-bound）**：
    - **`W4A16`（仅量化权重）**：权重在 HBM 里按 INT4 存放（读取流量降 ~4×），算子加载到片上 SRAM 后**即时反量化回 FP16/BF16**，再用 FP16 Tensor Core / Cube 计算。因此它对 **Decode 阶段（低并发、显存带宽瓶颈）加速极大**，但在 Prefill 大算力场景下，计算单元仍是 FP16 速率，甚至可能因片上反量化开销略慢于 `W8A8`；
    - **`W8A8`（权重与激活双 8-bit，INT8 或 FP8）**：权重和激活都不需要还原到 16-bit，直接送入 **INT8 / FP8 专用矩阵计算单元**，理论算力翻倍且权重带宽减半，**Prefill 算力与 Decode 带宽双收益**；
    - **`W8A8C8`（权重 + 激活 + KV Cache 全 8-bit）**：在长上下文或高并发服务中，KV Cache 往往反超权重成为第一显存与带宽杀手。加上 `C8`（KV8）把 KV Cache 压到 1 字节/元素，显存容量接近翻倍、能塞进更大 batch，同时直接砍半 Attention 阶段读 KV 的 HBM 带宽；
    - **`W4A8`**：结合两者优势——权重 4-bit 省显存与 Decode 带宽，片上反量化到 8-bit 与 8-bit 激活一起跑 FP8/INT8 矩阵单元。
2. **永远把「存储 dtype、乘法 dtype、累加 dtype」分开看**：
   哪怕是 `W8A8`（INT8 × INT8 或 FP8 × FP8），沿着 `K = 4096` 做点积累加时，结果范围远超 8 bit，硬件矩阵单元内部**依然用 INT32 或 FP32 累加器**做高精度累加，最后乘回 `scale_a × scale_w` 反量化并写回 BF16/FP16。精度出问题时，不能只看存储格式，还要核对累加精度与反量化融合顺序。

```python
# 用纯 Python 对比：偏斜区间 [0.0, 4.0] 下，对称量化 vs 非对称量化的误差差异
vals = [0.0, 0.35, 1.25, 2.70, 4.0]

# 对称 INT8 [-127, 127]：zp = 0，负半轴全部浪费
s_sym = max(abs(min(vals)), abs(max(vals))) / 127
q_sym = [max(-127, min(127, round(v / s_sym))) for v in vals]
err_sym = [abs(v - q * s_sym) for v, q in zip(vals, q_sym)]

# 非对称 UINT8 [0, 255]：拉满全部 255 格，最大舍入误差减半
s_asym = (max(vals) - min(vals)) / 255
zp = round(0 - min(vals) / s_asym)
q_asym = [max(0, min(255, round(v / s_asym) + zp)) for v in vals]
err_asym = [abs(v - (q - zp) * s_asym) for v, q in zip(vals, q_asym)]

assert max(err_asym) < max(err_sym)
assert s_asym < s_sym * 0.51  # 步长缩小近一半
```

## 量化与精度排查的四个问题

1. **先分清是“溢出”还是“舍入”**：出现 `Inf/NaN` 多半是 FP16 动态范围溢出或 Softmax/除法未防零；精度缓慢掉点则重点检查离群值与量化粒度；
2. **核对量化对象与业务瓶颈是否匹配**：单并发显存紧首选 `W4A16`，高吞吐 Prefill/Decode 均衡选 `W8A8`（FP8/INT8），长上下文高并发必须把 `C8`（KV Cache 量化）纳入账本；
3. **检查 `scale` 粒度与反量化时机**：确认 Per-Tensor / Per-Channel / Per-Group 尺度与算子契约一致，留意反量化是在片上融合还是落回 HBM；
4. **验证累加精度与校准集代表性**：确保内部累加保持 INT32/FP32，PTQ 校准集覆盖实际业务分布（如代码、长上下文、多语言）。

下一篇[硬件基础：推理工程中的各类硬件单元](/learn/inference/hardware-basics)将把这些数据格式与算子放回真实机器，讲清 CPU、DRAM、SSD、HBM、GPU 与 NPU 各自在推理链路中扮演什么角色。

## 参考与修订

文中纯 Python 对称/非对称量化误差对比已在 Python 3.12 实测断言通过；交互图中的采样数值用于说明机制，具体硬件吞吐收益取决于目标 GPU/NPU 架构与算子实现。

- [PyTorch 2.14：Tensor Attributes (dtype)](https://docs.pytorch.org/docs/2.14/tensor_attributes.html)
- [Micikevicius et al., FP8 Formats for Deep Learning](https://arxiv.org/abs/2209.05433)
- [Xiao et al., SmoothQuant: Accurate and Efficient Post-Training Quantization for Large Language Models](https://arxiv.org/abs/2211.10438)
- [Lin et al., AWQ: Activation-aware Weight Quantization for LLM Compression and Acceleration](https://arxiv.org/abs/2306.00978)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：数值格式、误差曲线与量化尺度传递（静态 SVG 图） |
| 2026-11-20 | v0.3 | 重写聚焦推理常见精度格式、量化/反量化原理解释（为何范围不同可映射）、对称/非对称量化、PTQ/QAT 与 `W8A8`/`W4A16`/`W8A8C8`/`W4A8` 命名体系；移除自测；升级为三组统一风格原生交互图（`num-bit-layout` / `num-quant-mapping` / `num-quant-schemes`） |
