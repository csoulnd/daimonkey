---
title: "概率基础：条件概率、分布与后处理采样"
type: guide
domain: inference
status: active
one_liner: "从自回归条件分布出发，讲清 Softmax、温度与 Top-k/Top-p/Min-p 后处理，以及投机解码等概率机制。"
prereq: [tensor-layout]
related: []
sources:
  - https://arxiv.org/abs/1904.09751
  - https://arxiv.org/abs/2211.17192
  - https://arxiv.org/abs/2407.01082
  - https://docs.pytorch.org/docs/2.14/generated/torch.nn.functional.softmax.html
version: "v0.4"
---

# 概率基础：条件概率、分布与后处理采样

LLM 每次前向计算结束，并不是直接吐出一个确定答案，而是在整个词表上输出一组未归一化的打分（logits），再转化为**离散概率分布**，随后依据采样策略选出对应的 `token_id`，最终解码为你看到的“词”。

通过本篇的概率论基础，你可以直观感受到各类后处理参数（温度、Top-k、Top-p、Min-p、重复惩罚）究竟在如何重塑分布、影响生成结果，看清投机解码（Speculative Decoding）无损加速背后的概率原理，同时理解 Attention 缩放、Online Softmax 与跨卡 LSE 归约（PCP/DCP）、Beam Search 以及 MoE 门控路由等推理核心技术。

## 1. 从 Logits 到概率：对数空间、Softmax 与缩放

### 1.1 对数空间（`log-prob`）：把条件概率累乘变累加

自回归模型逐个生成 token：给定输入 `x`，整段输出 `y₁, …, yₙ` 的联合概率是每一步条件概率的连乘。推理工程中绝不直接把成百上千个小于 1 的概率相乘（浮点连乘很快下溢成 `0`），而是统一转入**对数空间**，把累乘转化为数值稳定的累加：

```math
\begin{aligned}
P(y_1, \dots, y_n \mid x) &= \prod_{t=1}^{n} P(y_t \mid x, y_1, \dots, y_{t-1}) \\[6pt]
\log P(y_1, \dots, y_n \mid x) &= \sum_{t=1}^{n} \log P(y_t \mid x, y_1, \dots, y_{t-1})
\end{aligned}
```

其中 `x` 为输入提示词，`yₜ` 为第 `t` 步生成的 token，`y₁, …, yₜ₋₁` 为此前已生成的前缀，共生成 `n` 步。

后续的 Beam Search 路径打分、推理引擎返回的 `logprobs`，以及评测困惑度 `PPL = exp(−(1/n) Σ log P(yₜ | …))`，都直接建立在这个累加形式上。

### 1.2 Softmax：差值决定概率，减最大值防溢出

每一步前向输出词表维度的未归一化打分 `z = [z₁, …, zᵥ]`（logits），带温度 `τ > 0` 的 Softmax（参考 [`torch.nn.functional.softmax`](https://docs.pytorch.org/docs/2.14/generated/torch.nn.functional.softmax.html)）将其映射为离散概率分布：

```math
m = \max_{j} z_j, \qquad
p_i = \frac{\exp\!\left(\dfrac{z_i - m}{\tau}\right)}{\displaystyle\sum_{j=1}^{V} \exp\!\left(\dfrac{z_j - m}{\tau}\right)}
```

其中 `V` 为词表大小，`zᵢ` 为第 `i` 个候选词的原始 logit 打分，`m` 为该行最大 logit 值，`τ > 0` 为温度系数，`pᵢ` 为归一化后的概率。

工程实现紧盯三条要点：
- **平移不变性与防溢出**：所有 logit 同减最大值 `m` 不改变数学结果，但保证所有指数项 `≤ exp(0) = 1`，防止 `FP16/BF16` 下直接算 `exp(100)` 溢出成 `Inf / NaN`；
- **决定概率大小的是 logits 之间的差值，而不是单个值的绝对大小**：两候选词的概率比满足 `pᵢ / pⱼ = exp((zᵢ − zⱼ) / τ)`。因此不能因为某词的 logit 高达 `25` 就认为模型很自信——若第二名是 `24.9`（差值仅 `0.1`），两者概率几乎持平；反之即使第一名是 `-1`，只要第二名是 `-10`（差值 `9`），第一名概率也接近 `100%`。同理，`[1002, 1001, 1000]` 与 `[2, 1, 0]` 经 Softmax 后得到**完全相同**的分布；
- **归一化轴不能错**：对 `[B, S, V]` 的 logits，必须沿词表轴 `dim = -1` 归一化。

### 1.3 Attention 缩放：为什么点积要除以 `√dₖ`？

这是概率方差与 Softmax 饱和特性的直接联动：若 `q`、`k` 各分量近似零均值、方差为 `1` 且独立，长度为 `dₖ` 的点积方差会放大到 `dₖ`，标准差放大 `√dₖ` 倍：

```math
\operatorname{Var}(q \cdot k) = \operatorname{Var}\!\left(\sum_{i=1}^{d_k} q_i k_i\right) = d_k
\quad \Longrightarrow \quad
\operatorname{Var}\!\left(\frac{q \cdot k}{\sqrt{d_k}}\right) = 1
```

当 `dₖ = 128` 时未缩放点积的标准差超过 `11`，差值过大，送进 Softmax 后分布会瞬间**饱和成接近 one-hot**（最大项趋近 `1`、其余趋近 `0`）。除以 `√dₖ` 恰好将方差拉回 `1`，让注意力权重落在平滑可控的区间。

### 1.4 分块与跨卡 Softmax：Online Softmax、LSE 归约与 PCP / DCP / SP

前面 `1.2` 的标准 Softmax 假设能一次性看到整行所有打分 `z₁, …, zₙ`。但在长上下文 Attention 推理中，单次计算往往只能看到局部一段 `K/V`——要么受限于片上 SRAM 容量需要分块扫描（FlashAttention），要么超长序列的 `K/V` 被沿长度维切到了多张卡上（PCP / DCP / Split-K）。

之所以**无需把全部原始注意力分数拼回一块**就能算出数学上完全等价的全局输出 `O`，依靠的是 Softmax 指数归一化的可分块性质，工程上对应两种等价计算形式：

**① 递推形式：Online Softmax（用于 FlashAttention 片上分块、Ring PCP）**

按块依次扫过第 `t` 段 `K/V`，先算出当前块的局部最大值 `m̃ₜ = max(Sₜ)`、局部指数和 `l̃ₜ = Σ exp(Sₜ − m̃ₜ)` 以及局部未归一化输出 `Õₜ = exp(Sₜ − m̃ₜ) Vₜ`，再在线更新全局统计量 `(m, l, O)`：

```math
\begin{aligned}
m_{\text{new}} &= \max(m_{\text{old}},\, \tilde{m}_t) \\[4pt]
l_{\text{new}} &= l_{\text{old}} \cdot \exp(m_{\text{old}} - m_{\text{new}}) + \tilde{l}_t \cdot \exp(\tilde{m}_t - m_{\text{new}}) \\[4pt]
O_{\text{new}} &= \frac{l_{\text{old}} \cdot \exp(m_{\text{old}} - m_{\text{new}}) \cdot O_{\text{old}} + \exp(\tilde{m}_t - m_{\text{new}}) \cdot \tilde{O}_t}{l_{\text{new}}}
\end{aligned}
```

其中 `m_old / m_new` 为更新前后的历史最大注意力打分，`l_old / l_new` 为对应的指数归一化分母，`O_old / O_new` 为更新前后的归一化注意力输出，`m̃ₜ`、`l̃ₜ`、`Õₜ` 分别为第 `t` 块的局部最大值、局部指数和与局部未归一化输出。每当新块刷出更大的最大值时，只需给旧状态乘上修正因子 `exp(m_old − m_new) ≤ 1` 即可无损重缩放，无需回头重算历史块。

**② 并行归约形式：LSE（Log-Sum-Exp）合并（用于 DCP、Flash-Decoding Split-K）**

当 `P` 张卡（或 `K_split` 个计算核心）各自独立并行算完本地那段 `K/V` 的局部归一化输出 `Oᵢ` 后，只需额外产出一个标量对数归一化因子 `LSEᵢ`，即可在最后一步精确合成为全局输出 `O`：

```math
\begin{aligned}
\mathrm{LSE}_i &= m_i + \log \sum_{j \in \mathcal{B}_i} \exp(s_j - m_i), \qquad
M = \max_{1 \le i \le P} \mathrm{LSE}_i \\[6pt]
\mathrm{LSE}_{\text{global}} &= M + \log \sum_{i=1}^{P} \exp(\mathrm{LSE}_i - M), \qquad
O = \sum_{i=1}^{P} \underbrace{\exp(\mathrm{LSE}_i - \mathrm{LSE}_{\text{global}})}_{w_i}\, O_i
\end{aligned}
```

其中 `ℬᵢ` 为第 `i` 张卡（或分片）负责的 key 索引集合，`sⱼ` 为单个 key 的缩放点积打分，`mᵢ = max_{j ∈ ℬᵢ} sⱼ` 为局部最大值，`LSEᵢ` 为第 `i` 份的局部对数指数和，`M` 为跨分片最大 `LSE`（减 `M` 防止指数溢出），`wᵢ = exp(LSEᵢ − LSE_global)` 为第 `i` 份局部输出在全局中的精确权重（满足 `Σ wᵢ = 1`），`O` 为最终全局注意力输出。将 `Oᵢ = (Σ_{j ∈ ℬᵢ} exp(sⱼ) vⱼ) / exp(LSEᵢ)` 代入即见 `exp(LSEᵢ)` 分子分母恰好抵消，数学上与全量拼接后算一次 Softmax **零误差等价**，而跨卡通信只需传局部输出 `Oᵢ` 和标量 `LSEᵢ`。

**③ 工程映射：PCP、DCP 与 SP 在 Softmax 上的核心区别**

| 并行方式 | `K/V` 序列是否跨卡切分 | Attention Softmax 计算形式 |
| --- | --- | --- |
| **PCP（Ring Attention）** | 是（各卡持有不同段 `K/V`，沿环传递） | 每轮收到新 `K/V` 块按 **Online Softmax 递推** 更新 `(m, l, O)`（或汇总各轮 `(Oᵢ, LSEᵢ)` 合并） |
| **DCP / Split-K（Flash-Decoding）** | 是（历史 KV 分散在多卡/多核，广播 `qₜ`） | 各卡独立算本地 `(Oᵢ, LSEᵢ)`，最后做一次 **LSE 归约合并** |
| **SP（Megatron TP+SP / Ulysses SP）** | **否**（算 Attention 时单卡可见完整 `K/V` 序列） | **标准单卡 Softmax**（片内走 FlashAttention），**无需跨卡 LSE 归约** |

> **为什么 SP 不需要跨卡 Softmax 归约？** 经典的 **Megatron TP+SP** 只在 LayerNorm / Dropout 等逐 token 算子处沿序列切分，进入 Attention 前会先通过 `AllGather` 恢复完整序列（再按 Head 做 TP）；**DeepSpeed-Ulysses SP** 则在进入 Attention 前通过 `All-to-All` 把「按序列 `S` 切分」临时转换为「按注意力头 `H` 切分」，每张卡拿到完整长度 `S` 的局部 Head。因此两类 SP 在执行 Attention 时单卡内已持有完整序列的 `K/V`，只需做单卡内 Softmax；唯有 `K/V` 沿序列维留在不同卡上的 **PCP（Ring）** 与 **DCP** 才需要跨卡 Online Softmax / LSE 合并（详见[长上下文推理服务](/learn/inference/long-context-serving)与[PagedAttention 与 KV 算子](/learn/inference/paged-attention-and-kv-ops)）。

## 2. 后处理采样：参数如何一步步重塑概率分布

拿到当前步 LM Head 输出的原始 logits 后，推理引擎（如 vLLM、SGLang、Transformers）会按固定管线（Logits Processors → Sampler）依次加工并抽样出最终的 `token_id`：

```learn-diagram
prob-sampling-pipeline
```

### 2.1 管线各环节解析

1. **① 重复 / 存在 / 频率惩罚（Logits 阶段）**：
   - **作用**：在 Softmax 之前，对上文中已经出现过的 token 压低打分（如 `repetition_penalty` 对正分除以惩罚因子、负分乘以惩罚因子；`presence_penalty` / `frequency_penalty` 则按是否出现或出现次数扣除固定分值）。
   - **边界**：能有效抑制“复读机”死循环；但惩罚过重容易误伤固定术语、代码变量名或 JSON 键名。
2. **② 温度缩放 `τ`（Logits 阶段）**：
   - **作用**：将 logits 统一除以温度系数（`z' = z / τ`）。`τ < 1` 拉大高分与低分的差值，使分布更尖锐保守；`τ > 1` 压平差值，抬高长尾候选概率；接口传入 `τ = 0` 时直接特判为**贪心 `argmax`**（不会真的除以 0）。
   - **边界**：正温度不改变候选词的相对排名，但单独调高温度会让极低概率的无关噪声词（如上下文聊推理却冒出“苹果”）获得抽样机会。
3. **③ Softmax（概率映射）**：
   - 将缩放后的 logits 转化为离散概率分布，其平移防溢出与差值特性见第 1.2 节，此处不再赘述。
4. **④ 候选截断：Top-k / Top-p / Min-p（过滤长尾噪声）**：
   - **Top-k**：只保留概率最高的 `k` 个候选，其余置零。实现简单，但候选数写死——高置信时多留废词，平缓分布时又容易切掉合理答案。
   - **Top-p（Nucleus Sampling）**：按概率从高到低累加，只保留累计概率首次 `≥ p` 的最小集合（至少留 1 个）。能**自适应候选数量**，高置信时只留 1–2 个词、不确定时自动放宽。
   - **Min-p**：以最高概率 `p_max` 为锚，仅保留满足 `pᵢ ≥ min_p × p_max` 的候选。相比 Top-p 更抗高温发散——只要模型很确信（`p_max` 很大），门槛会自动抬高把长尾噪声彻底挡在外面。
5. **⑤ 重归一化与按 CDF 抽样（产出 `token_id`）**：
   - 截断后剩余候选的概率之和 `< 1`，需除以残余总和重新归一化使总和回到 `1`；随后生成均匀随机数 `u ∈ [0, 1)`，落入累计分布（CDF）的哪个区间就输出对应的 `token_id`（固定 `seed` 可复现抽样过程，但批大小变化或浮点非结合性仍可能在概率极接近的边界处导致翻盘）。

> **工程细节**：同时开启多个截断器时，执行顺序会影响最终候选集（例如先 `Top-k` 再 `Top-p`，还是先 `Min-p` 再 `Top-p`）；不同框架对 `repetition_penalty` 与 `temperature` 的先后顺序也有细微差异，做跨引擎精度对齐时需核对具体框架的 LogitsProcessor 顺序。

### 2.2 交互演示：结合上下文实时调节后处理参数

下面给出一句真实的推理上文，你可以切换三种分布场景（常规 / 高置信 / 平缓不确定），并任意组合调节 `温度 τ`、`Top-k`、`Top-p`、`Min-p` 与 `重复惩罚`，直观观察上述各环节如何一步步改变候选概率与等效困惑度：

```learn-diagram
prob-sampling-lab
```

## 3. 推理中还有哪些强相关的概率机制？

除了单步后处理采样，大模型推理里还有三类核心技术直接建立在概率论之上：

### 3.1 投机解码（Speculative Decoding）的拒绝采样

Decode 阶段一次只吐一个 token，严重受显存带宽限制。投机解码用一个小而快的 **Draft 模型** 连续猜 `K` 个草稿 token（分布记为 `q(x)`），再交给 **Target 大模型** 一次前向并行验证（真实分布记为 `p(x)`）。

最精妙的问题是：**为什么不是直接拿 `argmax` 比对，而要引入拒绝采样（Rejection Sampling）？** 因为在非贪心采样（`τ > 0`）下，我们需要保证整套加速流程吐出的 token **在数学上严格服从大模型原分布 `p(x)`，一丁点精度都不损失**！

它的核心规则只有三条（对照下方左图的原始 `p(x)` / `q(x)` 分布与右图拒绝采样后的最终合成分布）：

1. 若 `q(x) ≤ p(x)`：说明小模型比大模型还保守，**100% 直接接受** `x`；
2. 若 `q(x) > p(x)`：说明小模型对 `x` 过于乐观，只以概率 `p(x) / q(x)` 接受；
3. 一旦在某一步拒绝：丢弃该步及之后所有草稿，从**残差分布** `p'(x) = norm(max(0, p(x) − q(x)))` 中重新抽一个修正 token（正好把被大模型看重但小模型低估的概率质量补回来！）。

```learn-diagram
prob-speculative-reject
```

### 3.2 序列级解码：为什么“每步选最大”不等于“整句概率最大”

- **贪心解码（Greedy）** 每步只取 `argmax P(yₜ | y_{<t})`，是局部最优：可能第一步为了多拿 0.05 概率走进死胡同，导致整句联合概率 `∏ P(yₜ | …)` 反而远低于另一条路径；
- **束搜索（Beam Search）** 在每步维护累计对数概率 `Σ log P(yₜ | …)` 最高的 `B` 条候选序列；由于每多生成一个 token 都会加上一个负数 `log p ≤ 0`，Beam Search 天生偏爱短句，工程上常配合**长度惩罚** `score / length^α` 抵消这种偏差。

### 3.3 MoE 门控路由

在混合专家模型（MoE）中，Router 的本质同样是算离散概率：对每个 token 输出各专家的 logits，经 Softmax（或 Sigmoid）得到路由概率分布，再取 Top-k 专家按概率加权汇总。

## 排查概率与采样问题的检查顺序

1. **先查 Softmax 轴与掩码**：确认沿词表轴（或 key token 轴）归一化，检查是否存在整行被屏蔽为 `−∞` 引发 `NaN`；
2. **再查后处理参数与顺序**：核对 `temperature = 0` 是否走了贪心分支、重复惩罚是否误伤结构化输出、Top-k / Top-p / Min-p 的先后次序；
3. **再查随机性与确定性基线**：对比跨框架或量化推理精度时，先固定 `τ = 0`（贪心）排除采样随机性，再开启随机采样复核。

下一篇[数值格式与量化基础](/learn/inference/numeric-formats)将深入解释 FP16、BF16、FP8 与 INT8/INT4 如何编码这些 logits 与权重，以及不同精度范围为何能做量化与反量化。

## 参考资料
交互图中的 logits 为教学示例，不代表具体模型实测输出。

- [Holtzman et al., The Curious Case of Neural Text Degeneration (Top-p / Nucleus Sampling)](https://arxiv.org/abs/1904.09751)
- [Leviathan et al., Fast Inference from Transformers via Speculative Decoding](https://arxiv.org/abs/2211.17192)
- [Nguyen et al., Turning Up the Heat: Min-p Sampling for Creative and Coherent LLM Outputs](https://arxiv.org/abs/2407.01082)
- [PyTorch 2.14：torch.nn.functional.softmax](https://docs.pytorch.org/docs/2.14/generated/torch.nn.functional.softmax.html)
