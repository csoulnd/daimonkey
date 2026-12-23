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

没有位置编码，模型就分不清顺序吗？无位置特征、无掩码的自注意力对 token 排列**等变**，交换输入行，输出也随之交换。掩码同步重排时同样成立。自回归模型却固定使用下三角掩码，换序会改变每行可见的前缀。

取标量 V 为 2 和 6，所有可见分数相等。按因果掩码求均值，输出为 [2, 4]。输入换序后得到 [6, 4]，与简单交换输出得到的 [4, 2] 不同。掩码能限制谁看谁，RoPE 进一步让打分直接感知相隔几步。

## 1. 为什么一起平移 Q 和 K，点积不变？ {#1-rope-的核心直觉把位置变成二维平面上的旋转角}

RoPE 不往 Embedding 上直接加位置向量，而是在 Attention 计算点积前，对 **Query 和 Key 的特征向量**按每两维一组切分，在二维平面上旋转一个与位置成正比的角度：

```math
\begin{aligned}
x_0' &= x_0 \cos(m\theta_i) - x_1 \sin(m\theta_i) \\[4pt]
x_1' &= x_0 \sin(m\theta_i) + x_1 \cos(m\theta_i) \\[4pt]
\theta_i &= \text{base}^{-2i / d}
\end{aligned}
```

d 是实际旋转的维数，可能只占一个头的一部分。每对分量共享一个角频率 θᵢ，base 取自模型配置。上式为未做长度缩放的形式。

固定一对同向单位向量 q = k = (1, 0)，每步旋转 15°。把 (m, n) 从 (4, 2) 换成 (6, 4)，再只改 m。观察两支箭头的夹角和点积。

```learn-diagram
arch-rope-rotation
```

为什么这样就能自动编码相对位置？因为二维旋转矩阵满足 `R(m)ᵀ R(n) = R(n − m)`：

```math
\bigl(R(m)\,q\bigr) \cdot \bigl(R(n)\,k\bigr) = q^{\top} R(m)^{\top} R(n)\, k = q^{\top} R(n - m)\, k
```

这里 R(m) 表示按各自频率旋转 m 步。固定内容时位置只通过 n − m 进入点积。图里取 Δ = m − n，余弦是偶函数，故同向单位向量得到 cos(Δθ)。一般向量还含正弦项，不能直接套 0.866。

- 高频对每一步更敏感，也更快绕回原角度。低频变化慢，能跨越更长距离。模型如何利用各频段取决于训练。

- **只作用于 Q 和 K，不作用于 V**：RoPE 只改变注意力打分里的位置关系，保留 Value 内容的原始语义空间。

## 2. 推理实现中最容易踩坑的两个细节

### 2.1 两种特征配对约定为何要与权重匹配？ {#21-两种特征配对约定绝对不能混用}

数学上把 `d` 维特征分成 `d/2` 对，工程源码里存在两种完全不同的切法（对应不同的权重排列顺序）：

| 配对方式 | 谁和谁配成一对 | 代表实现 | 混用后果 |
|---|---|---|---|
| **相邻配对（Interleaved）** | (0,1), (2,3), … | RoFormer 二维分组 | 形状仍可合法，实际旋转的特征对却变了 |
| **前后半切（Rotate-Half）** | (0,d/2), (1,d/2+1), … | Transformers 的 Llama rotate_half | 转换配对时需同步核对 Q、K 权重排列 |

### 2.2 KV Cache 与 `position_ids` 续接

若缓存的是已旋转的 K，历史 n = 2，新 Q 应在 m = 4，图中的夹角为 30°。只把新 Q 重置到 0，角度差会反号；同向单位向量的余弦恰好看不出错误。换成 n = 0 的历史项，正确点积是 cos 60° = 0.5，错误值却是 1。

打包多条请求时按各自逻辑位置续接，不要用物理槽位或拼接后的行号。复用旧 K 前还要核对位置映射和旋转频率。若变更了缩放规则，旧相位可能已经不适用。

## 3. mRoPE 多模态三维位置与长度外推（PI / NTK / YaRN）

mRoPE 处理多个坐标轴，PI 和 YaRN 调整距离到相位的映射。切换下图，注意区分这两个问题。

```learn-diagram
arch-rope-extrap
```

### 3.1 mRoPE（Multimodal RoPE）：一个 Token 的三维时空坐标

在视觉语言模型（如 Qwen2-VL / Qwen2.5-VL）中，图像被切成二维 Patch 网格、视频还带时间帧轴，仅用展平后的序号会把跨行距离与水平距离混在一起。

以 Qwen2-VL 为例，旋转分量分配给时间、高度、宽度三轴。

- 略去批维，可把三组位置编号写成 [3, S]，实际张量布局由实现决定。
- 遇到纯文本 token 时，三条轴填相同的递增编号（`T = H = W`），数学上**完全退化为标准 1D RoPE**；
- 遇到图像/视频 patch 时，`H` 和 `W` 按网格行列编号、`T` 按模型的时间规则取值；续写后续文本时，文本位置从上一张图/视频的最大坐标加 1 接续。

### 3.2 长度外推不是改个 `max_position_embeddings` 就行

改大长度上限能让框架接受更长的输入，却不会让模型学会使用更远的证据。某些慢频段可能进入训练中少见的相位区间。即使不越界，相似的相位也可能使远处干扰项难以区分。

- **PI** 将位置除以 s。取 s = 4，原图两步的 30° 变成 7.5°。原窗口容得下更多位置，邻近位置也变得更接近。
- **NTK-aware** 可通过改变 base 重分配频率。**YaRN** 按波长分段插值并调节注意力尺度。用不同距离的检索样本和短文本基线检验效果，不以能跑完为准。

下面换成方向不同的 q、k，每步 0.25 弧度。两次点积都约为 0.748068。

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
- [因果掩码与位置学习](https://arxiv.org/abs/2203.16634) · [Position Interpolation](https://arxiv.org/abs/2306.15595)

- [Su et al., RoFormer: Enhanced Transformer with Rotary Position Embedding (RoPE)](https://arxiv.org/abs/2104.09864)
- [Peng et al., YaRN: Efficient Context Window Extension of Large Language Models](https://arxiv.org/abs/2309.00071)
- [Wang et al., Qwen2-VL（mRoPE 多模态旋转位置编码）](https://arxiv.org/abs/2409.12191)
