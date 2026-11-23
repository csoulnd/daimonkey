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
version: "v0.3"
---

# 概率基础：条件概率、分布与后处理采样

语言模型每次前向计算结束，并不是直接吐出一个确定答案，而是在整个词表上输出一组未归一化的打分（logits），再转化为**离散概率分布**。真正决定最终吐出哪个 token、文本是保守稳定还是发散随机，以及多步解码能否加速且不损精度，全靠这一套概率语言。

本篇沿三条线展开：**自回归条件概率与 Softmax → 后处理参数如何重塑分布（附实时交互实验室）→ 大模型推理中其他与概率强相关的核心机制（投机解码拒绝采样、Attention 缩放、Beam Search 与多次采样）。**

## 1. 离散分布与自回归条件概率链

词表中的每个 token 都是离散类别编号（`0, 1, …, V−1`），编号大小没有连续几何距离。模型在位置 `t` 给出的是离散概率质量分布（PMF），满足每项 `pᵢ ≥ 0` 且 `Σᵢ pᵢ = 1`。

自回归生成依赖**条件概率链式法则**：生成整段输出 `y₁, …, yₙ` 的联合概率，是每一步在既有前缀下预测下一个 token 的条件概率连乘：

```text
P(y₁, y₂, …, yₙ | x) = ∏ₜ₌₁ⁿ P(yₜ | x, y₁, …, yₜ₋₁)
```

每一步的条件都包含此前已经采样出的所有 token：第一步选了不同分支，第二步面对的条件分布会彻底改变。

在推理工程与评测中，极少直接把几千个小于 1 的概率相乘（连乘很快就会下溢成 `0`），而是统一转入**对数空间（log-prob）**把乘法变成加法：

```text
log P(y₁, …, yₙ | x) = Σₜ₌₁ⁿ log P(yₜ | x, y₁, …, yₜ₋₁)
```

对每步平均负对数概率再取指数，就是评测里常见的**困惑度（Perplexity, PPL）**：`PPL = exp(−(1/n) Σ log P(yₜ | …))`。它可以直观理解为“模型平均每一步等效于在多少个等概率候选里猜词”——分布越集中，PPL 越接近 `1`；分布越平缓，PPL 越大。

## 2. 从 Logits 到概率：Softmax 数值稳定与 Attention 缩放

### 2.1 Logits 的差值决定概率，减去最大值防溢出

设模型在当前位置输出的 logits 向量为 `z = [z₁, …, zᵥ]`，带温度 `τ > 0` 的 Softmax 定义为：

```text
m  = maxⱼ zⱼ
pᵢ = exp((zᵢ − m) / τ) / Σⱼ exp((zⱼ − m) / τ)
```

两个关键性质直接决定工程实现：

- **平移不变性与防溢出**：所有 logit 同减最大值 `m` 不改变精确数学结果，但保证所有指数项 `≤ exp(0) = 1`，避免半精度（FP16/BF16）下直接算 `exp(100)` 溢出成 `Inf / NaN`；
- **差值而非绝对值决定优势**：任意两个候选的概率比满足 `pᵢ / pⱼ = exp((zᵢ − zⱼ) / τ)`。logits `[1002, 1001, 1000]` 与 `[2, 1, 0]` 给出**完全相同**的概率分布，不能用单个 logit 的绝对值判断模型是否自信。

对形状为 `[B, S, V]` 的输出，Softmax 必须固定 `B` 和 `S`，沿词表轴 `dim=-1` 归一化；若沿错轴，数值可能表面合法，含义却彻底错乱。

### 2.2 为什么 Attention 点积要除以 `√dₖ`？

这是概率方差在模型结构里的直接体现：假设 query 向量 `q` 与 key 向量 `k` 的每个分量近似零均值、方差为 `1` 且彼此独立，那么长度为 `dₖ` 的点积 `q · k = Σᵢ₌₁ᵈᵏ qᵢkᵢ` 的均值仍为 `0`，但**方差会放大到 `dₖ`**（标准差放大 `√dₖ` 倍）。

当 `dₖ = 128` 时，点积的标准差超过 `11`，logits 之间的差值极大，送进 Softmax 后分布会迅速**饱和成接近 one-hot**（最大项趋近 `1`，其余趋近 `0`，梯度近乎消失）。除以 `√dₖ` 恰好把点积方差拉回 `1`，让 Attention 权重落在平滑可控的区间。

## 3. 后处理采样：参数如何一步步重塑概率分布

拿到一行的 logits 后，推理引擎（如 vLLM、SGLang、Transformers）会按顺序经过一条**后处理管线（Logits Processors → Sampler）**，把原始分数一步步加工成最终抽样分布：

```text
原始 logits → ① 重复/存在/频率惩罚 → ② 温度缩放 (÷τ) → ③ Softmax → ④ Top-k / Top-p / Min-p 截断 → ⑤ 重归一化 → ⑥ 按 CDF 抽样
```

在下方**交互式后处理采样实验室**中，切换预设场景并任意组合调节 `温度 τ`、`Top-k`、`Top-p`、`Min-p` 与 `重复惩罚`，直接观察每根概率柱、被截断候选与等效困惑度的实时变化：

```learn-diagram
prob-sampling-lab
```

把常用后处理参数的真实作用和工程边界一次看清：

| 后处理策略 | 作用位置 | 如何改变分布 | 典型问题与适用场景 |
|---|---|---|---|
| **重复惩罚**<br>Repetition / Presence / Frequency Penalty | logits 阶段（Softmax 之前） | 对历史已出现 token 压低分数（如正分 `÷ penalty`、负分 `× penalty`，或扣除固定/按频次递增的惩罚项） | 抑制复读机循环；惩罚过重会破坏固定术语、代码变量名或 JSON 键名 |
| **温度 `τ`**<br>Temperature | logits 阶段（`z / τ`） | `τ < 1` 拉大高分差值使分布更尖；`τ > 1` 压平差值抬高长尾；`τ = 0` 在接口中特判为**贪心 `argmax`**（不真正除以 0） | 降温提确定性、升温增多样性；正温度**不改变候选排序**，但单独升温会让极低概率噪声词冒泡 |
| **Top-k** | 截断阶段 | 只保留分数最高的 `k` 个候选，其余设为 `−∞` 后重归一化 | 规则简单、算子开销低；缺陷是候选数写死——高置信时多留废词，平缓分布时又可能切得太狠 |
| **Top-p（Nucleus）** | 截断阶段 | 按概率降序累加，取使累计概率首次 `≥ p` 的最小集合（至少留 1 个），其余置 `−∞` 后重归一化 | **自适应候选数**：高置信时只留 1–2 个词，不确定时放宽候选；配合高温时仍可能带入极小长尾词 |
| **Min-p** | 截断阶段 | 以最高概率 `p_max` 为锚，仅保留满足 `pᵢ ≥ min_p × p_max` 的候选 | 比 Top-p 更抗高温发散：只要高置信（`p_max` 大）就自动提高门槛，平缓时则放宽门槛 |
| **重归一化 + CDF 抽样** | 采样阶段 | 截断后剩余概率之和 `< 1`，重新除以残余总和使其和为 `1`；取均匀随机数 `u ∈ [0, 1)` 落入累计分布区间 | 固定 `seed` 可复现抽样过程（注意批大小变化或浮点非结合性仍可能导致边界 token 翻盘） |

> **工程细节**：同时开启多个截断器时，执行顺序会影响结果（例如先 `Top-k` 再 `Top-p`，还是先 `Min-p` 再 `Top-p`）；不同框架对 `repetition_penalty` 和 `temperature` 的先后约定也有细微差异，对齐推理精度时务必核对具体框架的 LogitsProcessor 顺序。

## 4. 推理中还有哪些强相关的概率机制？

除了单步后处理采样，大模型推理里还有四类核心技术直接建立在概率论之上：

### 4.1 投机解码（Speculative Decoding）的拒绝采样

Decode 阶段一次只吐一个 token，严重受显存带宽限制。投机解码用一个小而快的 **Draft 模型** 连续猜 `K` 个草稿 token（分布记为 `q(x)`），再交给 **Target 大模型** 一次前向并行验证（真实分布记为 `p(x)`）。

最精妙的问题是：**为什么不是直接拿 `argmax` 比对，而要引入拒绝采样（Rejection Sampling）？** 因为在非贪心采样（`τ > 0`）下，我们需要保证整套加速流程吐出的 token **在数学上严格服从大模型原分布 `p(x)`，一丁点精度都不损失**！

它的核心规则只有三条（点击下方交互图中的不同 Draft 候选，观察接受概率与残差分布）：

1. 若 `q(x) ≤ p(x)`：说明小模型比大模型还保守，**100% 直接接受** `x`；
2. 若 `q(x) > p(x)`：说明小模型对 `x` 过于乐观，只以概率 `p(x) / q(x)` 接受；
3. 一旦在某一步拒绝：丢弃该步及之后所有草稿，从**残差分布** `p'(x) = norm(max(0, p(x) − q(x)))` 中重新抽一个修正 token（正好把被大模型看重但小模型低估的概率质量补回来！）。

```learn-diagram
prob-speculative-reject
```

### 4.2 序列级解码：为什么“每步选最大”不等于“整句概率最大”

- **贪心解码（Greedy）** 每步只取 `argmax P(yₜ | y_{<t})`，是局部最优：可能第一步为了多拿 0.05 概率走进死胡同，导致整句联合概率 `∏ P(yₜ | …)` 反而远低于另一条路径；
- **束搜索（Beam Search）** 在每步维护累计对数概率 `Σ log P(yₜ | …)` 最高的 `B` 条候选序列；由于每多生成一个 token 都会加上一个负数 `log p ≤ 0`，Beam Search 天生偏爱短句，工程上常配合**长度惩罚** `score / length^α` 抵消这种偏差。

### 4.3 多次采样与方差：Pass@k、Majority Voting 与 Test-Time Scaling

当推理系统对同一道题采样 `N` 次（如代码评测的 `Pass@k`、数学推理的 Self-Consistency 多数投票或 Best-of-N 奖励重排），单次正确与否近似伯努利试验 `Bernoulli(p)`：

- 单次样本的方差为 `p(1 − p)`，独立采样 `N` 次求平均时，均值估计的标准差按 `√(p(1−p)/N)` 缩小；
- 这解释了两件事：评测模型差距时，只跑几十道题且 `N=1` 往往噪声极大，**无法靠 1% 的波动下结论**；而在 Test-Time Scaling 中，适当提高温度 `τ` 拉大样本多样性，反而能提升多次采样覆盖到正确解的概率 `1 − (1 − p)^k`。

### 4.4 MoE 门控路由的边际概率分布

在混合专家模型（MoE）中，Router 线性层对每个 token 输出各专家的 logits，再经 Softmax 得到路由概率并取 Top-k 专家加权。训练中的辅助负载均衡损失，本质上就是衡量“一个 batch 内各专家被选中的平均路由概率”与“理想均匀分布 `1/E`”之间的偏离——偏离过大就会导致推理时单卡专家热点排队（负载不均）。

```python
import math

def softmax(logits, temp=1.0):
    m = max(logits)
    exps = [math.exp((z - m) / temp) for z in logits]
    s = sum(exps)
    return [e / s for e in exps]

# 1. 验证平移不变性与温度效应
assert all(abs(a - b) < 1e-12 for a, b in zip(softmax([1002, 1001, 1000]), softmax([2, 1, 0])))
p_cold = softmax([3.2, 2.6, 2.0], temp=0.4)
p_warm = softmax([3.2, 2.6, 2.0], temp=1.6)
assert p_cold[0] > p_warm[0]

# 2. 验证投机解码拒绝采样严格守恒：最终边缘分布 ≡ Target 分布 p
p = [0.45, 0.20, 0.20, 0.10, 0.05]
q = [0.30, 0.40, 0.15, 0.05, 0.10]
accept_total = sum(min(pi, qi) for pi, qi in zip(p, q))
reject_prob = 1.0 - accept_total
residual_raw = [max(0.0, pi - qi) for pi, qi in zip(p, q)]
residual = [r / sum(residual_raw) for r in residual_raw]
final_p = [qi * min(1.0, pi / qi) + reject_prob * ri for pi, qi, ri in zip(p, q, residual)]
assert all(abs(a - b) < 1e-12 for a, b in zip(final_p, p))
```

## 排查概率与采样问题的检查顺序

1. **先查 Softmax 轴与掩码**：确认沿词表轴（或 key token 轴）归一化，检查是否存在整行被屏蔽为 `−∞` 引发 `NaN`；
2. **再查后处理参数与顺序**：核对 `temperature = 0` 是否走了贪心分支、重复惩罚是否误伤结构化输出、Top-k / Top-p / Min-p 的先后次序；
3. **再查随机性与统计量**：对比推理精度时先用 `τ = 0` 排除采样方差，多次采样评测时估算样本量是否足够压低方差。

下一篇[数值格式与量化基础](/learn/inference/numeric-formats)将深入解释 FP16、BF16、FP8 与 INT8/INT4 如何编码这些 logits 与权重，以及不同精度范围为何能做量化与反量化。

## 参考与修订

文中纯 Python 验证代码（Softmax 平移不变性、温度效应与投机解码无损守恒）已在 Python 3.12 实测断言通过；交互图中的 logits 为教学示例，不代表具体模型实测输出。

- [Holtzman et al., The Curious Case of Neural Text Degeneration (Top-p / Nucleus Sampling)](https://arxiv.org/abs/1904.09751)
- [Leviathan et al., Fast Inference from Transformers via Speculative Decoding](https://arxiv.org/abs/2211.17192)
- [Nguyen et al., Turning Up the Heat: Min-p Sampling for Creative and Coherent LLM Outputs](https://arxiv.org/abs/2407.01082)
- [PyTorch 2.14：torch.nn.functional.softmax](https://docs.pytorch.org/docs/2.14/generated/torch.nn.functional.softmax.html)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：概率质量/密度、条件概率、温度曲线与 Top-k/Top-p 静态 SVG 图 |
| 2026-11-20 | v0.3 | 聚焦推理后处理采样链路（重复惩罚/温度/Top-k/Top-p/Min-p），补充投机解码拒绝采样、Attention `1/√dₖ` 方差缩放、Beam Search 与多次采样方差；移除自测；升级为两组统一风格原生交互图（`prob-sampling-lab` / `prob-speculative-reject`） |
