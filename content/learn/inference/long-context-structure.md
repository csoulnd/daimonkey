---
title: "长上下文结构：外推、压缩与稀疏注意力"
type: guide
domain: inference
status: active
one_liner: "拆解超长上下文 O(L²) 瓶颈，对比滑动窗口、分块稀疏与 DeepSeek Lightning Indexer。"
prereq: [moe]
related: []
sources:
  - https://arxiv.org/abs/2309.00071
  - https://arxiv.org/abs/2502.11089
version: "v0.3"
---

# 长上下文结构：外推、压缩与稀疏注意力

当业务场景从 4K 短对话推进到 128K 代码仓分析、长文档研报甚至 1M 上下文 Agent 记忆时，模型结构的瓶颈会发生剧烈转移：原本只占很小比例的 Attention 计算量按长度的平方 **`O(L²)`** 爆炸，而 KV Cache 容量与 Decode 读 KV 带宽按 **`O(L)`** 持续吃干整张卡的 HBM。

## 1. 定量看清长度暴涨后的三类瓶颈

切换下方上下文长度（`4K → 32K → 128K → 1M`），直观观察 Full Attention 算力、稠密 KV 显存与固定 Top-K 稀疏注意力之间的数量级分化：

```learn-diagram
arch-lc-cost
```

面对超长上下文，工程与架构上的全部手段可以归为**三类正交路线**，切忌混为一谈：

| 路线 | 解决的核心矛盾 | 代表技术 | 会丢失历史信息吗？ |
|---|---|---|---|
| **① 位置外推** | 超过训练长度后位置编码角度越界崩塌 | RoPE `base` 放大、PI、NTK、YaRN | 不删 token，但不降低 `O(L²)` 算力与 KV 体积 |
| **② KV 压缩（纵向）** | 每个 token 存的 KV 字节数太大 | GQA、MLA（潜在向量）、KV8/KV4 量化、Hybrid Linear Attention | 有损低秩/量化近似，但仍保留全序列可见性 |
| **③ 稀疏注意力（横向）** | 每个 Query 没必要读遍 100 万个历史位置 | **Sliding Window（SWA）**、**分块稀疏（NSA）**、**DeepSeek Lightning Indexer（DSA）** | 跳过低相关位置，把复杂度压到 `O(L·K)` 或 `O(L·W)` |

## 2. 稀疏注意力演进：从滑动窗口到 DeepSeek Lightning Indexer（DSA）

在真实长文本里，当前正在生成的 token 往往只需要回顾最近的一小段局部上下文，以及前面几十万字里少数几个关键段落（如函数定义、人物设定或前面工具返回的数据）——其余 98% 的历史注意力权重几乎接近 `0`。

切换下方交互图的 4 种模式，直观对比不同稀疏机制如何挑选历史 KV：

```learn-diagram
arch-lc-sparse
```

### 2.1 Sliding Window Attention（SWA，固定局部窗口）

- **机制**：每层每个 Query 只看最近 `W` 个历史 token（如 `W = 4096`），缓存写成环形缓冲区（Ring Buffer），单层复杂度降为 `O(L · W)`；
- **跨层感受野传播**：虽然单层只看 `W`，堆叠 `L_layers` 层后理论感受野可达 `L_layers × W`，但远距离信息经过多次层间传递衰减严重，因此现代模型（如 Gemma / 部分 Qwen 变体）通常把 **SWA 层与少数 Full Attention 层交替混排**。

### 2.2 分块原生稀疏注意力（Block / NSA）

- **机制**：把历史按固定块（如每 64 个 token 一块）压缩成粗粒度代表向量，由粗打分挑出少数关键块，再与局部滑动窗口拼在一起算精细注意力；
- **优点**：按连续块访问 HBM 对 GPU Tensor Core 与合并访存极其友好，更容易写出高硬件利用率的融合内核。

### 2.3 DeepSeek Lightning Indexer（DSA：动态细粒度 Top-K 索引稀疏）

为了在 128K–1M 超长上下文下兼顾**全局任意位置的精准召回**与**极低计算成本**，**DeepSeek Sparse Attention（DSA）** 引入了核心组件 **Lightning Indexer（闪电索引器）**，把一次沉重的全注意力拆成极高效的两阶段流水：

1. **阶段 1 · 轻量极速粗筛（Lightning Indexer）**：在真正执行昂贵的主 Attention / MLA 之前，先用一组极轻量的低维/少头索引器（采用极简激活与低精度运算，如 FP8）快速扫过全部历史 token，为当前 Query 与每个历史位置打出相关性得分；
2. **阶段 2 · 动态 Top-K 选词**：Token Selector 只保留得分最高的 **Top-K** 个历史位置（例如无论总长度是 128K 还是 1M，都固定只选 `K = 2048` 个最相关 token）；
3. **阶段 3 · 稀疏主注意力执行**：主干的 MLA / Attention **只针对这动态选出的 `K` 个历史位置**计算精确注意力！复杂度由此从 `O(L²)` 断崖式降到 **`O(L · K)`**。

从推理系统与硬件协同视角看，Lightning Indexer 有两个必须理解的工程要点：

- **训练对齐（Distillation）**：索引器通常以稠密全注意力模型为老师，在续训阶段用 KL 散度对齐稀疏分布与全注意力分布，确保“挑出来的 2048 个位置”真正抓住了语义关键点；
- **不规则稀疏访存与算子协同**：动态 Top-K 选出的历史下标在物理内存中是**离散跳读**的，朴素实现很容易拖垮 GPU 带宽利用率；因此 vLLM 等推理引擎必须配合定制内核（如 **DeepGEMM + FlashMLA 稀疏分页内核**）与 Paged KV 块表协同，把不规则索引读取与计算紧密流水化。

## 3. 调度优化 vs 结构改变：分清 Chunked Prefill 与稀疏注意力

在长上下文推理排障中，经常有人把 **Chunked Prefill（分块预填充）** 与稀疏注意力搞混：

- **Chunked Prefill 是纯粹的调度优化，不改变任何数学语义**：把一条 64K 的长输入拆成 16 块（每块 4K）分批做 Prefill，中间可以穿插服务其他请求的 Decode 步，避免单条长请求把全系统卡死数秒；它算出来的 KV Cache 和最终 logits 与整段一次性 Prefill 在数学上完全等价；
- **稀疏注意力 / Token 驱逐（Eviction）改变了注意力可见性**：前者是模型原生训练/对齐好的结构约束，后者（推理期临时扔掉旧 KV）属于有损近似——一旦扔掉了后面问题恰好要考的细节，信息就永久不可恢复。

## 4. 如何判断一个模型的超长上下文“真的可用”？

不要只看模型卡片上写着 `context_length = 128K` 或单一“大海捞针（Single-Needle NIAH）”绿图：

- 单针检索只考浅层定位，很多模型 128K 单针 100% 绿，一遇到**多针聚合（Multi-Needle）**、**跨数十万字的多跳推理**或**长对话中段细节回溯（Lost-in-the-Middle）**准确率就腰斩；
- 评测长上下文推理服务时，应同时记录不同长度档位（4K / 32K / 128K）下的 **TTFT、TPOT、单卡最大并发数与真实长程任务精度曲线**。

```python
# 纯 Python 演示：128K (131072) 下，Full Attention 与固定 Top-K=2048 稀疏注意力的配对计算量对比
def attn_pairs(seq_len, top_k=None):
    # 因果下三角配对数：Full = L*(L+1)/2；Top-K 稀疏每位置最多看 min(pos+1, top_k)
    if top_k is None:
        return seq_len * (seq_len + 1) // 2
    head_full = min(seq_len, top_k)
    return head_full * (head_full + 1) // 2 + max(0, seq_len - top_k) * top_k

full_128k = attn_pairs(131072)
dsa_128k = attn_pairs(131072, top_k=2048)
reduction = 1.0 - dsa_128k / full_128k
assert reduction > 0.968  # 128K 下主注意力配对量减少超过 96.8%！
```

至此，「模型结构」全卷八篇全部收官——我们从一条带 System Prompt 和 Tool Call 的消息出发，一路追踪了 Tokenizer、Embedding / Engram N-gram、RoPE / mRoPE、MHA / GQA / MLA、激活函数与门控 FFN、MoE 以及超长上下文 Lightning Indexer 稀疏注意力。下一卷[模型家族概览：五大厂商谱系与架构对照](/learn/inference/model-families-intro)将进入 2026 五大代表模型家族的架构与交互计算流对照，随后展开推理理论分析、推理系统与优化、核心算子与评测。

## 参考与修订

文中纯 Python 128K 因果配对量与 Top-K=2048 缩减比例计算已在 Python 3.12 实测断言通过。

- [Peng et al., YaRN: Efficient Context Window Extension of Large Language Models](https://arxiv.org/abs/2309.00071)
- [Yuan et al., Native Sparse Attention (NSA): Hardware-Aligned and Natively Trainable Sparse Attention](https://arxiv.org/abs/2502.11089)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：长上下文外推/压缩/稀疏分类、可见性检查与 Chunked Prefill（静态 SVG 图） |
| 2026-11-23 | v0.3 | 重构并深度补充 DeepSeek Lightning Indexer（DSA 两阶段动态 Top-K 索引稀疏、蒸馏对齐与 FlashMLA 分页硬件协同）、4K→1M 定量复杂度账本与 SWA/NSA 演进对比；移除自测；升级为两组双主题原生交互图（`arch-lc-sparse` / `arch-lc-cost`） |
