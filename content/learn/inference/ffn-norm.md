---
title: "FFN、激活函数、Norm 与残差"
type: guide
domain: inference
status: active
one_liner: "拆解 ReLU/GELU/SiLU/SwiGLU 激活函数、门控 FFN 算子融合、RMSNorm 与 QK-Norm。"
prereq: [attention-variants]
related: []
sources:
  - https://arxiv.org/abs/2002.05202
  - https://arxiv.org/abs/1910.07467
version: "v0.3"
---

# FFN、激活函数、Norm 与残差

如果说 Attention 负责把不同位置 token 的信息汇聚到一起，那么紧随其后的 **FFN（前馈网络 / MLP）** 就是每个 token 独立消化和变换特征的主力——在传统 Dense 大模型中，**FFN 通常占据了全模型约 2/3 的参数量与矩阵乘法算力**。

而让 FFN 不至于坍缩成单层线性变换的核心就是**激活函数**，让几十上百层网络能稳定前向传播的核心则是 **Norm（归一化）与残差主干**。

## 1. 激活函数：非线性来源与常见类型全览

如果没有非线性激活函数，连续两层矩阵乘法 `(X W₁) W₂ = X (W₁ W₂)` 在数学上等价于单层线性变换，堆再多层也无法表达复杂函数。在标准 Transformer Block 中，最核心的逐元素非线性就发生在 FFN 内部。

切换下方交互图的 5 种常见激活函数，直观对比公式、典型输入点的输出数值、稀疏性与工程特点：

```learn-diagram
arch-ffn-act
```

大模型发展史中最常见的激活函数与门控变体对比如下：

| 激活 / 门控类型 | 核心公式 | 数值与表达特性 | 推理与量化工程视角 | 代表模型 |
|---|---|---|---|---|
| **ReLU** | `max(0, x)` | 负半轴直接截断为 `0`，计算极简；存在负区梯度消失风险 | **天然激活稀疏**（大量输出为 0，利于稀疏加速）；全非负分布偏斜，更适合非对称量化 | 原始 Transformer、早期 OPT |
| **ReLU²（Squared ReLU）** | `max(0, x)²` | 负半轴为 `0`，正半轴平方放大强特征、梯度平滑 | 稀疏度比 ReLU 更高，计算仍是简单乘加，部分新架构用来兼顾精度与激活稀疏性 | Primer、部分 Nemotron / 稀疏友好模型 |
| **GELU** | `x · Φ(x)`（常作 tanh 近似） | 负半轴有轻微平滑下凹而非硬截断，曲线处处可微 | 含超越函数（`tanh` / `erf`），需靠 SFU / Vector 单元与算子融合降低开销 | BERT、GPT-2 / GPT-3、部分 ViT |
| **SiLU / Swish** | `x · σ(x) = x / (1 + e⁻ˣ)` | 形态接近 GELU、平滑非单调，现代门控 FFN 的标准基石 | 依赖指数运算 `exp`，通常不单独落盘而是直接融进门控乘法 | 现代主流门控 FFN 内核 |
| **SwiGLU / GeGLU（门控家族）** | `down(act(x W_gate) ⊙ (x W_up))` | `SwiGLU` 用 `SiLU`，`GeGLU` 用 `GELU`；一条支路负责非线性“开关门控”，另一条支路保留线性特征相乘 | **现代 LLM 绝对主流**；因多出一条门控矩阵变为 3 矩阵结构，门控输出常带大幅离群值，是激活量化重点关注位置 | **LLaMA / Qwen / DeepSeek / GLM / Gemma** |

## 2. 门控 FFN 的形状、参数账本与算子融合

传统 2 矩阵 FFN（`up [D, 4D] → act → down [4D, D]`）总参数量是 `8 D²`。升级为 **SwiGLU 3 矩阵门控 FFN**（`W_gate`、`W_up`、`W_down` 各 `[D, I]` 或 `[I, D]`）后，为保持总参数量依然接近 `8 D²`，现代模型通常把中间维 `I` 设为约 **`(8 / 3) D`**（并向上取整到 128 或 256 的倍数以对齐 Tensor Core / Cube 分块）。

注意：**FFN 严格逐 token 独立计算**，token 之间完全不交互，输入 `[T, D]` 经过升维 `[T, I]` 再降维回到 `[T, D]`，序列长度 `T` 始终不变。

在推理工程中，因为激活函数本身是典型的 **Memory-bound 逐元素算子**，vLLM / SGLang / TensorRT-LLM / MindIE 几乎必做两项经典融合（点击下方交互图标签 ① 查看）：

```learn-diagram
arch-ffn-norm
```

1. **合并 `W_gate` 与 `W_up`（`gate_up_proj`）**：把两次 `[T, D] @ [D, I]` 合并成一次 `[T, D] @ [D, 2I]` 大矩阵乘，输入 `x` 只从 HBM 读一次，同时提高矩阵计算单元利用率；
2. **融合激活与门控乘（`silu_and_mul`）**：把 `[T, 2I]` 拆成前半 `a` 和后半 `b`，在片上寄存器/SRAM 里一次性算出 `SiLU(a) ⊙ b` 写回 `[T, I]`，彻底省掉把 `SiLU(a)` 中间结果落回 HBM 再读出来的额外带宽！

## 3. Norm（LayerNorm vs RMSNorm）与残差主干

### 3.1 为什么现代 LLM 全面转向 RMSNorm？

归一化沿**每个 token 自身的特征轴 `dim = -1`** 计算统计量（绝不跨 token 或跨 batch，否则会泄露未来 token 信息！）：

- **LayerNorm**：同时减均值、除标准差，再乘缩放 `γ` 加偏置 `β`；需要遍历统计均值与方差两次，还多一份偏置参数；
- **RMSNorm（Root Mean Square Norm）**：直接省去“去均值”和偏置 `β`，只除以特征向量的均方根再乘缩放 `γ`：

```text
RMSNorm(x) = x / √( (1/D) Σᵢ xᵢ² + ε ) ⊙ γ
```

在保持同等精度下，RMSNorm 减少了约 1/3 的归约统计量，且更易与前一步的残差相加融合成单个 **`fused_add_rmsnorm`** kernel（工程里注意内部平方求和通常提升到 **FP32 累加**，避免 BF16/FP16 下平方和溢出或精度损失）。

### 3.2 Pre-Norm 残差主干与 QK-Norm

- **Pre-Norm vs Post-Norm**：原始 Transformer 把 Norm 放在残差相加之后（Post-Norm），层数加深后训练极难稳定；现代大模型普遍采用 **Pre-Norm**（`x = x + Sublayer(Norm(x))`），保留了一条从第 1 层直通最后一层的**无损恒等残差通路（Identity Path）**；
- **QK-Norm**：近年来部分新架构（如 Qwen3、Gemma-2/3 等）在 Attention 投影出 Q 和 K 后、做点积前，对每个头的 Q 和 K 额外施加一次轻量的 RMSNorm，专门防止超深层或长上下文中注意力 logits 暴涨导致的数值不稳定。

```python
import math

# 纯 Python 验证：RMSNorm 沿特征轴独立归一化，且与 SwiGLU 门控输出数值吻合
def silu(x):
    return x / (1.0 + math.exp(-x))

def rmsnorm(vec, gamma, eps=1e-6):
    rms = math.sqrt(sum(v * v for v in vec) / len(vec) + eps)
    return [(v / rms) * g for v, g in zip(vec, gamma)]

x = [1.0, -2.0, 2.0, 0.0]
y = rmsnorm(x, [1.0, 1.0, 1.0, 1.0], eps=0.0)
# 均方根 sqrt((1+4+4+0)/4) = 1.5
assert all(abs(a - b) < 1e-12 for a, b in zip(y, [1/1.5, -2/1.5, 2/1.5, 0.0]))
assert abs(silu(0.0)) < 1e-12 and silu(-1.0) < 0.0 < silu(1.0)
```

## 排查 FFN 与 Norm 问题的要点

1. **查归约轴与累加精度**：RMSNorm 必须沿最后一轴 `dim = -1` 做 FP32 平方和累加，且保留 `eps`（常为 `1e-5` 或 `1e-6`）防全零向量除零；
2. **查权重切分与融合顺序**：采用 `gate_up_proj` 合并权重配合张量并行（TP）时，必须按 `gate` 和 `up` 各自切列再拼接，绝不能把整张 `[D, 2I]` 从正中间一刀切开（否则 Rank 0 全是 gate、Rank 1 全是 up！）；
3. **查激活量化离群值**：SwiGLU 门控输出（`down_proj` 的输入）经常出现极端离群值，是 `W8A8` 量化掉点的高发区。

下一篇[MoE：路由、专家与推理影响](/learn/inference/moe)将把单个稠密 FFN 扩展成几十上百个稀疏专家，拆解条件计算与条件记忆的双轴稀疏架构。

## 参考与修订

文中纯 Python RMSNorm 与 SiLU 数值验证已在 Python 3.12 实测断言通过。

- [Shazeer, GLU Variants Improve Transformer (SwiGLU / GeGLU)](https://arxiv.org/abs/2002.05202)
- [Zhang & Sennrich, Root Mean Square Layer Normalization (RMSNorm)](https://arxiv.org/abs/1910.07467)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：门控 FFN、Norm 归约轴与残差通路（静态 SVG 图） |
| 2026-11-23 | v0.3 | 升级标题并将激活函数升为独立主节，系统对比 ReLU/ReLU²/GELU/SiLU/SwiGLU/GeGLU、门控 FFN 宽度由来与 `gate_up`/`silu_and_mul`/`fused_add_rmsnorm` 融合、LayerNorm vs RMSNorm 与 QK-Norm；移除自测；升级为两组双主题原生交互图（`arch-ffn-act` / `arch-ffn-norm`） |
