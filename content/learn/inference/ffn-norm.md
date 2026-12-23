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

在门控 FFN 中，两个形状完全相同的投影，交换顺序却会得到不同结果。再看归一化，把一行所有特征同时加 1，LayerNorm 和 RMSNorm 也会给出不同的响应。

## 1. 为什么 SiLU 的输出还能是负数？ {#1-激活函数非线性来源与常见类型全览}

连续两次线性投影可以合成一次。ReLU 将负数截为零，SiLU 用正的 sigmoid 值乘回输入，因此负数仍可通过。门控结构又多了一次与另一条分支的逐元素乘法。

切换下方交互图的 5 种常见激活函数，直观对比公式、典型输入点的输出数值、稀疏性与工程特点：

```learn-diagram
arch-ffn-act
```

大模型发展史中最常见的激活函数与门控变体对比如下：

| 激活 / 门控类型 | 核心公式 | 数值与表达特性 | 推理与量化工程视角 | 代表模型 |
|---|---|---|---|---|
| ReLU | max(0, x) | 负半轴归零 | 零值能否省计算取决于稀疏支持 | 原始 Transformer |
| ReLU² | max(0, x)² | 同一输入的数学零点与 ReLU 相同 | 大正值平方后更易上溢 | Primer |
| **GELU** | `x · Φ(x)`（常作 tanh 近似） | 负半轴有轻微平滑下凹而非硬截断，曲线处处可微 | 含超越函数（`tanh` / `erf`），需靠 SFU / Vector 单元与算子融合降低开销 | BERT、GPT-2 / GPT-3、部分 ViT |
| **SiLU / Swish** | `x · σ(x) = x / (1 + e⁻ˣ)` | 形态接近 GELU、平滑非单调，现代门控 FFN 的标准基石 | 依赖指数运算 `exp`，通常不单独落盘而是直接融进门控乘法 | 现代主流门控 FFN 内核 |
| SwiGLU / GEGLU | down(act(gate) ⊙ up) | 分别用 SiLU、GELU | 量化时检查乘积离群值 | Llama 使用 SwiGLU |

## 2. 两路投影形状一样，为什么不能交换？ {#2-门控-ffn-的形状参数账本与算子融合}

取 gate = 1、up = 2，乘积 SiLU(1) × 2 ≈ 1.462。交换后 SiLU(2) × 1 ≈ 1.762。上图 SwiGLU 档固定 up = 2，显示的是降维之前的乘积。

忽略偏置，普通 FFN 的两次投影共 2DI 个参数，SwiGLU 的 gate、up、down 共 3DI。若要与宽度 4D 的普通 FFN 等参数，可取 I ≈ 8D/3。实际宽度和对齐取决于模型配置。

Dense FFN 对每行复用同一组权重。MoE 中一个专家只处理分给它的行，再按路由权重汇合。图中 T 是参与本次投影的行数。

```learn-diagram
arch-ffn-norm
```

1. **合并投影**。按行向量约定，[T,D] 乘 [D,2I] 得到两路结果。合并可减少发射次数，不保证 HBM 只读一次输入。
2. **融合门控**。直接生成 [T,I]，若原路径单独写出再读取 SiLU(gate)，融合可省去这一对中间读写。BF16 下逻辑量为 4TI B。小张量要看启动成本，大张量还要看缓存与分块，不据此承诺加速。

## 3. Norm（LayerNorm vs RMSNorm）与残差主干

### 3.1 所有特征一起加 1，哪种归一化会抵消它？ {#31-为什么现代-llm-全面转向-rmsnorm}

对 [T,D] 的每一行，取 μ 为该行均值。LayerNorm 先减均值，再除以带 ε 的总体标准差项。RMSNorm 直接用原值的均方。

```math
\operatorname{LayerNorm}(x)=\frac{x-\mu}{\sqrt{\operatorname{mean}((x-\mu)^2)+\varepsilon}}\odot\gamma+\beta
```

```math
\operatorname{RMSNorm}(x) = \frac{x}{\sqrt{\dfrac{1}{D}\displaystyle\sum_{i=1}^{D} x_i^2 + \varepsilon}} \odot \gamma
```

令 γ = 1、β = 0，仅为手算非退化输入暂取 ε = 0。把 [3,4] 换成 [4,5]，两行减均值后都是 [−0.5,0.5]，LayerNorm 均为 [−1,1]。RMSNorm 的分母从 √12.5 变为 √20.5，方向和结果都改变。

实际保留模型的 ε，放在根号内。若 x 全零，正 ε 可避免 0/0。统一放大输入时，ε 的相对影响也会改变。少算均值不意味着固定节省三分之一时间。

### 3.2 Pre-Norm 残差主干与 QK-Norm

- **Pre-Norm** 为 x + Sub(Norm(x))，残差支路绕过 Norm。Post-Norm 为 Norm(x + Sub(x))。二者相加与归一化的顺序不同。
- **QK-Norm** 在注意力打分前处理 Q 和 K。例如按头归一化时归约的是头维，区别于主干对整行隐藏特征归一化。

```python
import math

# 用非零向量隔离 RMS 分母，并验证门控的次序
def silu(x):
    return x / (1.0 + math.exp(-x))

def rmsnorm(vec, gamma, eps=1e-6):
    rms = math.sqrt(sum(v * v for v in vec) / len(vec) + eps)
    return [(v / rms) * g for v, g in zip(vec, gamma)]

x = [1.0, -2.0, 2.0, 0.0]
y = rmsnorm(x, [1.0, 1.0, 1.0, 1.0], eps=0.0)
# 均方根 sqrt((1+4+4+0)/4) = 1.5
assert all(abs(a - b) < 1e-12 for a, b in zip(y, [1/1.5, -2/1.5, 2/1.5, 0.0]))
assert abs(silu(1.0) * 2 - 1.46211715726) < 1e-10
assert silu(2.0) > silu(1.0) * 2
```

## 排查 FFN 与 Norm 问题的要点

1. **查归约轴与精度**。与 FP32 参考对比，核对平方、求和、缩放和写回各自的 dtype。数学定义不规定每个内核的累加精度。
2. **查 TP 配对**。若本地要直接做门控，每个 rank 需拿到同一组通道的 gate 与 up。将按支路拼接的 [D,2I] 正中切给两卡会把它们拆散。
3. **查残差返回值**。以 [VA 的 AscendRMSNorm.forward_oot](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/layernorm.py#L95-L121) 为例，省略可选偏置后，调用关系如下。

```text
x             → npu_rms_norm      → y
x, residual   → Add 与 RMSNorm 融合 → y, residual_new
```

第二行的两个输入由融合算子内部相加，下一层还需要相加后的残差。自定义扩展开启且设备支持对应能力时才走带 bias 的自定义实现，否则调用 torch_npu.npu_add_rms_norm。可以在[算子分派实验](/learn/inference/operator-dispatch-and-fusion)对照两条路径。

## 参考资料
- [Ba et al., Layer Normalization](https://arxiv.org/abs/1607.06450)

- [Shazeer, GLU Variants Improve Transformer (SwiGLU / GeGLU)](https://arxiv.org/abs/2002.05202)
- [Zhang & Sennrich, Root Mean Square Layer Normalization (RMSNorm)](https://arxiv.org/abs/1910.07467)
