---
title: "线性代数：向量、矩阵与线性变换"
type: guide
domain: inference
status: active
one_liner: "从模型中的特征映射与相似度打分，理解矩阵形状、线性变换与权重切分。"
prereq: [introduction, knowledge-base-method]
related: []
sources:
  - https://textbooks.math.gatech.edu/ila/matrix-multiplication.html
  - https://textbooks.math.gatech.edu/ila/linear-transformations.html
  - https://textbooks.math.gatech.edu/ila/dot-product.html
  - https://docs.pytorch.org/docs/2.14/generated/torch.nn.Linear.html
  - https://arxiv.org/abs/1706.03762v7
version: "v0.4"
---

# 线性代数：向量、矩阵与线性变换

大模型的前向计算中，矩阵乘法不断出现：线性层用它组合特征，Attention 用它计算匹配分数，再根据分数汇总信息。到了多卡执行，同一次矩阵乘法又会被拆成几部分，交给不同设备完成。

理解这些计算，可以从一个问题出发：**输出中的一个数，是由哪些输入相乘、相加得到的？** 这个问题既能解释矩阵的形状，也能帮助判断权重切分之后，局部结果应该怎样合并。

| 符号 | 含义 |
|---|---|
| `X` | 输入矩阵，约定按行排列：每一行是一个 token 的特征向量 |
| `W` | 权重矩阵 |
| `@` | 矩阵乘法 |
| `ᵀ` | 转置（交换矩阵的行与列） |

## 1. 矩阵乘法：把输入特征组合成输出特征

Q/K/V 投影、FFN 和输出头都包含矩阵乘法。省略偏置，其计算公式为：

```math
Y = XW, \qquad Y_{ij} = \sum_{k=1}^{n} X_{ik} W_{kj}
```

其中 `i` 为输出行号（第 `i` 个 token），`j` 为输出列号（第 `j` 个输出特征），`k` 沿输入特征维 `n` 做乘积累加。

```learn-diagram
linear-matmul
```

**输入的一行与权重的一列相乘求和，得到一个输出分量。** 图中 `[1, 2]` 经过三列权重，得到 `[5, 2, 0]`；切换输出列，可以查看各分量的计算。

形状为 `m × n` 的矩阵与形状为 `n × p` 的矩阵相乘，得到形状为 `m × p` 的结果，形状变化如下：

```math
(m \times n) \;@\; (n \times p) \;\longrightarrow\; (m \times p)
```

放到模型中，`m` 是 token 数，`n`、`p` 是输入、输出特征数。同一组权重分别作用于每个 token，将其从 `n` 维映射到 `p` 维，token 数不变。矩阵乘法的规则与推导见[教程](https://textbooks.math.gatech.edu/ila/matrix-multiplication.html)。

本文按“输入维 × 输出维”表示权重；[PyTorch Linear](https://docs.pytorch.org/docs/2.14/generated/torch.nn.Linear.html) 的 weight 按相反顺序存储，因此计算时使用其转置。

## 2. 点积：计算 query 与 key 的匹配分数

Attention 使用点积衡量 query 与 key 的匹配程度（它采用缩放点积计算分数，再通过 softmax 得到注意力权重）。两个同维向量的点积公式为：

```math
q \cdot k = \sum_{i=1}^{d} q_i k_i
```

其中 `q`、`k` 均为 `d` 维向量，`qᵢ`、`kᵢ` 是它们在第 `i` 个特征维上的分量。

Q、K 都按行保存各 token 的向量，因此计算所有配对时，需要将 K 转置，得到 `S = QKᵀ`。

```learn-diagram
linear-attention
```

图中采用 **3 个 token 的单头自注意力**，Q、K、V 都是 `3 × 2`：每行对应一个 token，每个向量有 2 个特征。`QKᵀ` 得到 `3 × 3` 的分数矩阵，其中 `s₁₂` 是第 1 个 query 与第 2 个 key 的点积。

**K 与 V 按 token 位置一一配对。** 对于第 1 个 query，得到的三个注意力权重分别作用于 `v₁`、`v₂`、`v₃`，加权求和得到第 1 行输出；其余 query 同理。因此 `O = HV` 的形状为 `(3 × 3) @ (3 × 2) → (3 × 2)`。

这里采用常见的 Q/K/V 单头特征维度相同的例子。点积规则见[教程](https://textbooks.math.gatech.edu/ila/dot-product.html)，注意力计算见 [Transformer 原论文第 3.2 节](https://arxiv.org/abs/1706.03762v7)。

## 3. 线性变换：从一次乘法到权重切分

沿用前文的 `Y = XW`，先认清三个张量的轴：

| 张量 | 形状 | 行轴 | 列轴 |
|---|---|---|---|
| 输入 X | `[T,d_in]` | token | 输入 feature |
| 权重 W | `[d_in,d_out]` | 输入 feature | 输出 feature |
| 输出 Y | `[T,d_out]` | token | 输出 feature |

`T` 是 token 数。权重的两条轴分别是输入、输出特征；沿不同轴切分，会得到不同含义的局部结果，后续合并方式也不同，通过切分的维度还可以间接推导出通信方式。下面保持 token 轴完整，只看权重的这两种切法。

### 线性提供了哪些可拆分的关系

对于固定权重，`T(X) = XW` 是线性变换，意味着它保持加法和数乘：

```math
\begin{aligned}
T(X_1 + X_2) &= T(X_1) + T(X_2) \\[4pt]
T(cX) &= c\,T(X)
\end{aligned}
```

其中 `X₁`、`X₂` 为同形状输入矩阵，`c` 为任意标量常数。

矩阵乘法对加法的分配关系，以及各输出列可以独立计算的结构，使下面的分块计算成立。定义与推导见[线性变换教程](https://textbooks.math.gatech.edu/ila/linear-transformations.html)。以下继续使用 `W：d_in × d_out`，沿特征轴切分，token 轴保持完整。

```learn-diagram
linear-sharding
```

### 切输出特征：每块负责一部分答案

将 `W` 按列分为 `[W₁ | W₂]`，两块读取完整输入 `X`，分别计算后沿列拼接：

```math
Y = \bigl[\, XW_1 \;\big|\; XW_2 \,\bigr]
```

其中 `W₁`、`W₂` 是权重矩阵 `W` 按列（输出特征维）切分后的左右两块，`[· | ·]` 表示沿列拼接。

因此，**按输出 feature 轴切分，得到的是完整输出的不同部分，需要恢复完整输出时沿该轴拼接。** 实际并行系统常用等宽分片；这里用不等宽的小例子展示同一个关系。

### 切输入特征：每块负责一部分贡献

将 `X` 的输入特征与 `W` 的对应行一起分块，各块计算后相加：

```math
Y = X_1 W_1 + X_2 W_2
```

其中 `X₁`、`X₂` 是输入 `X` 按列（输入特征维）切分的两块，`W₁`、`W₂` 是权重 `W` 对应按行切分的上下两块。

因此，**按输入 feature 轴切分，得到的是同一输出的部分贡献，恢复时对应元素求和。** 两块局部结果形状相同，并不意味着它们各自已经是完整答案。

| 权重切分（本文 W 约定） | 局部结果 | 合并方式 |
|---|---|---|
| 切列，即切输出特征 | 不同输出分量 | 拼接 |
| 切行，即切输入特征 | 同一输出的部分贡献 | 求和 |

若实现把权重转置存储，行列名称会交换，输入维与输出维的含义仍然不变。阅读张量并行代码时，应先认清特征轴，再判断分片方式。

实际工程中的 TP、EP、SP 等并行方案还需考虑权重与 token 的分配、通信及归一化等算子的衔接，后续将在《MoE：路由、专家与推理影响》《FFN、Norm 与残差》和《并行与通信》中展开。

## 检查一次线性计算的四个问题

读到一个矩阵乘法，先标明 token、输入 feature、输出 feature 等轴；读到权重切分，再判断局部结果是“不同的输出分量”还是“同一输出的部分贡献”，从而确定需要拼接还是求和。这把模型公式的语义、形状和执行方式连在了一起。

用[M2.5 的两次投影](/learn/inference/dense-and-quantized-gemm#operator-case)检验这个判断。一次得到不同的头，另一次得到同一输出的部分和。

下一篇[张量基础：形状、布局与数据类型](/learn/inference/tensor-layout)将二维规则扩展到 batch、序列与注意力头等多个轴，并说明这些数据在内存中怎样组织。

## 参考资料
| 主题 | 教程或原始资料 |
|---|---|
| 矩阵乘法规则与推导 | [Interactive Linear Algebra：Matrix Multiplication](https://textbooks.math.gatech.edu/ila/matrix-multiplication.html) |
| 点积、长度与角度 | [Interactive Linear Algebra：Dot Products](https://textbooks.math.gatech.edu/ila/dot-product.html) |
| 线性变换定义与几何解释 | [Interactive Linear Algebra：Linear Transformations](https://textbooks.math.gatech.edu/ila/linear-transformations.html) |
| 权重形状与偏置约定 | [PyTorch 2.14：Linear](https://docs.pytorch.org/docs/2.14/generated/torch.nn.Linear.html) |
| Attention 中的打分与汇总 | [Attention Is All You Need，§3.2](https://arxiv.org/abs/1706.03762v7) |
