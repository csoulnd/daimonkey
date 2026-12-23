---
title: "注意力及其变体：MHA / MQA / GQA / MLA"
type: guide
domain: inference
status: active
one_liner: "拆解自注意力打分与因果缓存，对比 MHA/GQA/MQA 与 MLA 低秩矩阵吸收如何逐级压缩 KV Cache。"
prereq: [positional-encoding]
related: []
sources:
  - https://arxiv.org/abs/1706.03762
  - https://arxiv.org/abs/2305.13245
  - https://arxiv.org/abs/2405.04434
version: "v0.3"
---

# 注意力及其变体：MHA / MQA / GQA / MLA

Attention 是 Transformer 内部唯一跨 token 交换信息的模块，也是长上下文与高并发 Decode 阶段最容易把 **HBM 容量和带宽** 打满的模块。过去几年大模型注意力结构的演进——从 **MHA → MQA / GQA → MLA**——本质上都在回答同一个推理工程问题：

> **如何在尽量不损失模型表达能力的前提下，把每个 token 必须存进 KV Cache 的字节数压缩到极致？**

## 1. 自注意力的两次矩阵乘与因果掩码顺序

对单个注意力头，设 Query 形状 `[Sq, d]`、含当前块的 Key `[Sk, d]`、含当前块的 Value `[Sk, dv]`：

```math
S = \frac{Q K^{\top}}{\sqrt{d}} + M_{\text{causal}}, \qquad
H = \operatorname{softmax}(S,\; \text{dim}=-1), \qquad
O = H V
```

其中 `Q` 形状 `[Sq, d]`、`K` 形状 `[Sk, d]`、`V` 形状 `[Sk, dv]`；`M_causal` 为因果掩码（对所有 `k_pos > q_pos` 位置填 `−∞`，必须在 Softmax 之前施加）；`S` 与注意力权重 `H` 形状为 `[Sq, Sk]`；输出 `O` 形状为 `[Sq, dv]`。

两条必须记牢的推理细节：

- **掩码一定在 Softmax 之前施加**：先设 `−∞` 再算 Softmax，屏蔽位才严格变为 `0`，剩余可见位置的权重之和才等于 `1`；若先 Softmax 再清零，概率和不再为 `1`；
- **同一公式，不同行数**。从头做稠密因果 Prefill，分数形状为 `[S,S]`。若已有 3 个历史位置，本次追加两个已知输入，只需两个新查询，形状为 `[2,5]`。普通单步 Decode 只提交一行，若历史有 4 个位置，则形状为 `[1,5]`。

### 两个新查询一起算，前一个会偷看后一个吗？

看绝对位置。缓存中已有 t0–t2 的 K/V，这次只投影 t3、t4。按 `key_pos ≤ query_pos` 对齐，第一行可见 4 位，第二行可见 5 位。试着只把 V₄ 从 5 改成 10，再切换查询观察哪一行改变。

<div id="attn-rows" class="learn-math attnrows">
<strong>Q × Kᵀ → Causal Mask → Softmax → Output</strong>
<div class="both">
<div class="controls">只改 Value，Q 和 K 固定。</div>
<div>
<div class="masks" aria-label="两行因果可见性"><div class="mask3"><b>Q3</b><span class="old">t0 ✓</span><span class="old">t1 ✓</span><span class="old">t2 ✓</span><span class="fresh">t3 ✓</span><span class="off">t4 ×</span></div><div class="mask4"><b>Q4</b><span class="old">t0 ✓</span><span class="old">t1 ✓</span><span class="old">t2 ✓</span><span class="fresh">t3 ✓</span><span class="fresh">t4 ✓</span></div></div>
<div class="calc"></div>
<div class="out">Q₃ 的最后一项被遮住，V₄ 对这行贡献为零。</div>
<div class="sum"></div>
</div>
</div>
<span>教学单头，Q 为 [2,2]，K 为 [5,2]，V 为 [5,1]。K/V 前三行来自缓存。逐项展示逻辑运算，内核可以跳过掩码项，显示值四舍五入。</span>
</div>

[Transformer §3.2](https://arxiv.org/html/1706.03762v7#S3.SS2) 给出缩放点积公式。[FlashAttention 2.1 的例子](https://github.com/Dao-AILab/flash-attention#21-change-behavior-of-causal-flag) 采用这种右下对齐。换接口时要核对非方阵的掩码约定。

## 2. MHA、GQA、MQA 与 MLA：四代 KV 压缩机制对比

每层单 token 的标准 KV Cache 体积为 `2 × Hkv × d × element_size`（系数 `2` 来自 K 和 V 各存一份）。切换下方交互图的四种架构，直接对比 KV Cache 缩减倍数与工程权衡：

```learn-diagram
arch-attn-kv
```

- **MHA（Multi-Head Attention）**：`Hq = Hkv`，每个 Query 头配独占的 K/V 头，表达能力强，但 KV Cache 极其庞大；
- **MQA（Multi-Query Attention）**：所有 Query 头共用唯一一组 K/V（`Hkv = 1`），KV 体积缩到 `1/Hq`，但直接训练或转换有时会造成精度轻微下降；
- **GQA（Grouped-Query Attention，当前开源主流）**：把 `Hq` 个 Query 头分成 `Hkv` 组（如 Qwen / LLaMA 常见的 `4:1` 或 `8:1`），每组共享一套 K/V。注意一个常见误区：**GQA 显著砍掉了 KV 投影参数、KV Cache 显存与 Decode 读 KV 带宽，但 `Q @ Kᵀ` 和 `H @ V` 的总 FLOPs 由 `Hq` 决定，并未按比例缩小**；
- **MLA（Multi-Head Latent Attention，DeepSeek-V2/V3 核心架构）**：不再只靠“减少头数”，而是直接对 K 和 V 做**联合低秩压缩**——把整层所有头的 K/V 投影进一个极窄的**共享潜在向量 `c_KV`**（例如维度 `d_c = 512`，远小于原来的 `2 × H × d`），KV Cache **只存这一份压缩潜向量 `c_KV`**（外加一小段带 RoPE 的解耦位置向量 `k_R`，维度仅 64）！

## 3. MLA 的灵魂：矩阵吸收（Projection Absorption）

看到 MLA 只存 `c_KV`，很多同学会立刻追问：**“如果 Decode 时每步都要把历史 10 万个 token 的 `c_KV` 用升维矩阵 `W_UK`、`W_UV` 重新乘回完整的 `K` 和 `V`，那 HBM 临时显存和带宽岂不是又爆回去了？”**

答案就是 MLA 最惊艳的代数技巧——**矩阵吸收**。切换下方交互图对比「朴素展开」与「矩阵吸收」两条路径：

```learn-diagram
arch-attn-mla-absorb
```

利用矩阵乘法的结合律，Decode 阶段无需还原每个历史 token 的大 `K` 与大 `V`：

```math
\begin{aligned}
\text{朴素展开：}\quad \text{score} &= q \cdot \bigl(c_{\text{KV}} W_{\text{UK}}\bigr)^{\top} \\[4pt]
\text{矩阵吸收：}\quad \text{score} &= \bigl(q W_{\text{UK}}^{\top}\bigr) \cdot c_{\text{KV}}^{\top}
\end{aligned}
```

其中 `q` 为当前单个 query 向量，`c_KV` 为历史 token 缓存的低维压缩潜向量，`W_UK` 为 Key 的升维投影权重；矩阵吸收利用结合律把 `W_UKᵀ` 提前乘到 `q` 上，避免对全部 `Sk` 个历史 token 展开完整 Key 矩阵。

同理，在 `H @ V = H @ (c_KV · W_UV)` 后接输出投影 `W_O` 时，先在低维潜空间里算完 `o_lat = H @ c_KV`，再把 `W_UV` 合并吸收进 `W_O` 一次投影回隐藏维 `D`！

- **为什么 RoPE 要“解耦”（Decoupled RoPE）？** 如果直接对 `c_KV` 乘完 `W_UK` 之后的结果做 RoPE，旋转矩阵 `R(n)` 会卡在 `W_UK` 和 `c_KV` 中间，破坏结合律导致无法吸收！DeepSeek-V2 专门拆出一小段不参与压缩、只负责携带旋转位置的 `k_R`（全头共享），既保留了 RoPE 相对位置能力，又让主干 `c_KV` 完美支持矩阵吸收！
- **Prefill vs Decode 双路径**：Prefill 时 `Sq` 很大，吸收后反而增加潜空间维度上的重复计算，因此框架常在 **Prefill 走标准展开 + FlashAttention**、在 **Decode 走矩阵吸收 + FlashMLA**。

## 4. 从稠密注意力走向混合架构与稀疏索引

MHA/GQA/MLA 压缩的是**单个 token 的 KV 维数（纵向压缩）**，但它们依然是**稠密注意力**——每个 query 都要访问全部 `L` 个历史位置，Prefill 复杂度仍为 `O(L²)`。

为了进一步突破 128K–1M 超长上下文瓶颈，现代大模型在注意力层衍生出两条新路径：

- **混合注意力（Hybrid Attention）**：把极低复杂度的**线性注意力（Linear Attention / Gated DeltaNet / Mamba 状态空间）**或滑动窗口层与少量全注意力层交替堆叠，把大部分层的缓存从线性增长压成固定状态大小；
- **学习型动态稀疏注意力（如 DeepSeek Lightning Indexer / DSA）**：在 MLA 之上加一层极轻量的索引打分器，先粗筛出 Top-K 最相关历史位置再执行主注意力——这部分将在本卷收官篇[长上下文结构](/learn/inference/long-context-structure)中专题拆解。

*(至于为什么 融合内核算稠密注意力时可以不把完整的 `[Sq, Sk]` 分数矩阵落回 HBM，而是靠片上分块在线计算 Softmax，将在算子卷《FlashAttention》深入展开。)*

```python
# 纯 Python 验证 MLA 矩阵吸收代数等价性：(q @ W_uk^T) @ c_kv^T == q @ (c_kv @ W_uk)^T
def matmul(A, B):
    return [[sum(A[i][k] * B[k][j] for k in range(len(B))) for j in range(len(B[0]))] for i in range(len(A))]

def transpose(M):
    return [list(col) for col in zip(*M)]

q = [[0.5, -1.0, 0.8, 0.2]]                     # [1, d=4]
c_kv = [[1.0, 0.5], [-0.4, 0.9], [0.2, -0.6]]   # [Sk=3, dc=2] 低秩潜缓存
W_uk = [[0.3, -0.2, 0.5, 0.1], [0.7, 0.4, -0.1, 0.6]]  # [dc=2, d=4]

# 路径 1：朴素展开完整 K = c_kv @ W_uk ([3, 4])
K_full = matmul(c_kv, W_uk)
score_naive = matmul(q, transpose(K_full))

# 路径 2：矩阵吸收 q_absorb = q @ W_uk^T ([1, 2])，直接与 c_kv^T 点积
q_absorb = matmul(q, transpose(W_uk))
score_absorb = matmul(q_absorb, transpose(c_kv))

assert all(abs(a - b) < 1e-12 for a, b in zip(score_naive[0], score_absorb[0]))
```

## 排查注意力模块问题的要点

1. **查 `Hq / Hkv` 与张量并行整除约束**：若 `Hkv = 4` 却开 `TP = 8`，单卡分不到整数个 KV 头，框架必须复制 KV 头才能并行；
2. **查 Prefill / Decode 算子分派**：MLA 模型在 Prefill 与 Decode 常走不同后端路径（标准展开 vs 矩阵吸收），精度对齐时需分别验证；
3. **查掩码与缩放顺序**：确认 `1/√d` 缩放与因果 `−∞` 掩码都在 Softmax 之前完成。

下一篇[FFN、激活函数、Norm 与残差](/learn/inference/ffn-norm)将深入 Transformer 的另一半主力——门控 FFN、常见激活函数、归一化与残差主干。

## 参考资料
文中纯 Python MLA 矩阵吸收等价性验证已在 Python 3.12 实测断言通过。

- [Vaswani et al., Attention Is All You Need](https://arxiv.org/abs/1706.03762)
- [Ainslie et al., GQA: Training Generalized Multi-Query Transformer Models from Multi-Head Checkpoints](https://arxiv.org/abs/2305.13245)
- [DeepSeek-AI, DeepSeek-V2（MLA 与矩阵吸收）](https://arxiv.org/abs/2405.04434)
