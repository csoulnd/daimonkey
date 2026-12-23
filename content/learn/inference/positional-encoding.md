---
title: "位置编码：RoPE、mRoPE 与长度外推"
type: guide
domain: inference
status: active
one_liner: "从旋转对与相对距离出发，讲清 RoPE 配对约定、KV 位置续接、多模态 mRoPE 与 PI/NTK/YaRN 外推。"
prereq: [embedding]
related: []
sources:
  - https://arxiv.org/abs/2104.09864
  - https://arxiv.org/abs/2309.00071
  - https://arxiv.org/abs/2409.12191
version: "v0.3"
---

# 位置编码：RoPE、mRoPE 与长度外推

自注意力里的点积 `q · k` 和逐 token 的 FFN 本身都是**顺序无关**的：把句子里的两个词调换位置，如果不注入位置信息，输出只是跟着一起调换。现代 LLM 几乎全面采用了 **RoPE（Rotary Position Embedding，旋转位置编码）** 及其多模态演进 **mRoPE**，因为它在几乎不增参数的同时，天然把**相对位置差 `m − n`** 写进了点积里，还完美兼容 KV Cache。

## 1. RoPE 的核心直觉：把位置变成二维平面上的旋转角

RoPE 不往 Embedding 上直接加位置向量，而是在 Attention 计算点积前，对 **Query 和 Key 的特征向量**按每两维一组切分，在二维平面上旋转一个与位置成正比的角度：

```math
\begin{aligned}
x_0' &= x_0 \cos(m\theta_i) - x_1 \sin(m\theta_i) \\[4pt]
x_1' &= x_0 \sin(m\theta_i) + x_1 \cos(m\theta_i) \\[4pt]
\theta_i &= \text{base}^{-2i / d}
\end{aligned}
```

其中 `(x₀, x₁)` 为单头特征中的第 `i` 对二维分量，`m` 为 token 所在序列位置，`d` 为单头特征维度，`θᵢ` 为第 `i` 对分量的旋转角频率，`base` 为频率基数（常见 `10000` 或长上下文的 `1000000`）。

在下方交互图中任意调节 Query 位置 `m` 和 Key 位置 `n`，验证只要相对距离 `Δ = m − n` 相同，点积调制因子就完全不变：

```learn-diagram
arch-rope-rotation
```

为什么这样就能自动编码相对位置？因为二维旋转矩阵满足 `R(m)ᵀ R(n) = R(n − m)`：

```math
\bigl(R(m)\,q\bigr) \cdot \bigl(R(n)\,k\bigr) = q^{\top} R(m)^{\top} R(n)\, k = q^{\top} R(n - m)\, k
```

其中 `R(m)`、`R(n)` 分别为位置 `m`、`n` 对应的块对角二维旋转矩阵，`n − m` 即两个 token 之间的相对距离。

- **高频维度对（小 `i`，`θᵢ` 大）**：位置走 1 步角度就转得很快，像时钟的“秒针”，专门捕捉**局部相邻词**的精细相对关系；
- **低频维度对（大 `i`，`θᵢ` 小）**：位置走几千步角度才缓缓转动，像“时针”，专门负责**长程上下文**的全局位置感知；
- **只作用于 Q 和 K，不作用于 V**：RoPE 只改变注意力打分里的位置关系，保留 Value 内容的原始语义空间。

## 2. 推理实现中最容易踩坑的两个细节

### 2.1 两种特征配对约定绝对不能混用

数学上把 `d` 维特征分成 `d/2` 对，工程源码里存在两种完全不同的切法（对应不同的权重排列顺序）：

| 配对方式 | 谁和谁配成一对 | 代表实现 | 混用后果 |
|---|---|---|---|
| **相邻配对（Interleaved）** | `(0, 1), (2, 3), …, (d−2, d−1)` | 原始论文 / 部分自研内核 | 形状完全合法、**不会报错**，但打分全错、模型瞬间吐乱码！ |
| **前后半切（Rotate-Half）** | `(0, d/2), (1, d/2+1), …, (d/2−1, d−1)` | Hugging Face Transformers / LLaMA / Qwen / vLLM 主流实现 | 同上——写自定义融合 RoPE kernel 或移植权重时必须逐位核对 |

### 2.2 KV Cache 与 `position_ids` 续接

在标准解码流程中，Key 在**做完 RoPE 旋转之后**存入 KV Cache（注：MLA 架构里带 RoPE 的分量与不带 RoPE 的压缩潜向量分开存放，下篇详述）。因此：

- Decode 生成第 `t` 步新 token 时，绝不能把 `position_ids` 重置回 `0`，必须传入它在整条序列中的**绝对位置下标 `t`**；
- 在 Continuous Batching（打包 `[T, D]`）中，多条请求拼在同一个张量里，每条请求各自处于不同的历史长度，推理引擎必须为每个 token 传入对应的 **`positions` 一维元数据数组**，并提前预计算一张共享的 `cos / sin` 查表缓存供所有层直接按 `positions` 索引读取。

## 3. mRoPE 多模态三维位置与长度外推（PI / NTK / YaRN）

切换下方交互图的三个标签，对比 **mRoPE** 与两种经典长度外推思路：

```learn-diagram
arch-rope-extrap
```

### 3.1 mRoPE（Multimodal RoPE）：一个 Token 的三维时空坐标

在视觉语言模型（如 Qwen2-VL / Qwen2.5-VL）中，图像被切成二维 Patch 网格、视频还带时间帧轴，硬把二维图像拉成一维序列会丢失上下左右的空间邻接性。

**mRoPE** 的做法非常优雅：把每个注意力头内部的 `d/2` 组旋转频段切成三段，分别绑定 **时间 `T`、高度 `H`、宽度 `W`** 三条位置轴：

- 推理侧传入的 `position_ids` 从一维 `[S]` 升级为三维 **`[3, S]`**；
- 遇到纯文本 token 时，三条轴填相同的递增编号（`T = H = W`），数学上**完全退化为标准 1D RoPE**；
- 遇到图像/视频 patch 时，`H` 和 `W` 按网格行列编号、`T` 按帧号递增；续写后续文本时，文本位置从上一张图/视频的最大坐标加 1 接续，保证全局位置单调不撞车。

### 3.2 长度外推不是改个 `max_position_embeddings` 就行

如果模型训练时只见过 4K 或 32K 长度，直接把位置拉到 128K，低频和部分中频维度会转到训练从未见过的角度区间，注意力分布立刻崩塌。主流外推策略按“如何改频率”分为两派：

- **位置插值（PI, Position Interpolation）**：把所有位置统一除以缩放倍数 `s`（`m → m / s`），把 128K 强行压缩塞回 32K 角度区间。缺点是连“秒针（高频维度）”也被压缩变钝，削弱了局部相邻词分辨力，通常需配合长文本微调；
- **NTK-aware 与 YaRN（分频外推，现代主流）**：核心洞察是**“高频看局部不能压，低频看全局才需要插值”**！NTK 通过调大 `base`（例如从 `10000` 拉到 `1,000,000`）重点拉伸低频周期；**YaRN** 更进一步，按波长把维度明确划分为高频（不插值）、中频（平滑过渡）、低频（线性插值）三区，并配合温度注意力缩放因子，在极少甚至零微调下就能把窗口外推数倍。

```python
import math

def rope_2d(x0, x1, pos, theta):
    c, s = math.cos(pos * theta), math.sin(pos * theta)
    return x0 * c - x1 * s, x0 * s + x1 * c

def dot(a, b):
    return a[0] * b[0] + a[1] * b[1]

q, k, theta = (1.3, -0.7), (0.5, 1.1), 0.25
# 验证绝对位置 (m=4, n=2) 与 (m=10, n=8) 相对距离同为 2 时，RoPE 点积完全相等
d1 = dot(rope_2d(*q, 4, theta), rope_2d(*k, 2, theta))
d2 = dot(rope_2d(*q, 10, theta), rope_2d(*k, 8, theta))
assert abs(d1 - d2) < 1e-12
```

## 排查位置编码问题的清单

1. **核对配对布局**：移植模型或手写融合 RoPE kernel 时，第一时间对照参考实现确认是 `rotate_half` 还是 `interleaved`；
2. **核对 `rope_theta` 与 `rope_scaling` 配置**：长上下文乱码常因漏传 `rope_scaling`（YaRN / linear / dynamic 参数）或 `base` 写错默认 `10000`；
3. **核对 Decode 步的 `position_ids`**：打包推理或 mRoPE 多模态推理中，确认每条请求的续写坐标与 Prefill 末位严格衔接。

下一篇[注意力及其变体：MHA / MQA / GQA / MLA](/learn/inference/attention-variants)将拆解旋转后的 Q、K 如何与 V 完成跨 token 交互，以及现代大模型如何靠 GQA 与 MLA 疯狂压缩 KV Cache。

## 参考资料
文中纯 Python RoPE 相对距离不变性验证已在 Python 3.12 实测断言通过。

- [Su et al., RoFormer: Enhanced Transformer with Rotary Position Embedding (RoPE)](https://arxiv.org/abs/2104.09864)
- [Peng et al., YaRN: Efficient Context Window Extension of Large Language Models](https://arxiv.org/abs/2309.00071)
- [Wang et al., Qwen2-VL（mRoPE 多模态旋转位置编码）](https://arxiv.org/abs/2409.12191)
