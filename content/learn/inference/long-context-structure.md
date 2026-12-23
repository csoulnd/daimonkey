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

同一段 128K 代码里，问题在文件末尾，答案却藏在开头的函数定义里。只读最近一段可能错过定义，读遍全文又很贵。**如果只让主注意力看 2048 个位置，谁负责找出这 2048 个？**

## 1. 定量看清长度暴涨后的三类瓶颈

先固定一层、无前缀命中，L 包含当前 token。完整 Prefill 有 L 个查询，第 i 行只有 i 个可见位置（从 1 数起）。Decode 单步只看最后一行。切换长度与阶段，对照同长度的稠密基线。

```learn-diagram
arch-lc-cost
```

再分清三种可以组合使用的手段。位置能否表示、历史如何存储、查询能看到什么，各自解决不同问题。

| 路线 | 解决的核心矛盾 | 代表技术 | 会丢失历史信息吗？ |
| **① 位置外推** | 超出训练位置范围后效果可能下降 | RoPE 频率调整、PI、NTK、YaRN | 不直接删除 token，也不减少稠密配对 |
| **② KV 压缩** | 每个位置的 KV 字节数太大 | GQA、MLA、KV8/KV4 量化 | 仍可保留全序列位置，表示精度与共享方式不同 |
| **③ 稀疏注意力** | 每个查询要计算的主注意力位置太多 | 滑动窗口、分块选择、DSA | 未选位置不能被这一行直接读取，历史 KV 可能仍需保留 |
| **③ 稀疏注意力（横向）** | 每个 Query 没必要读遍 100 万个历史位置 | **Sliding Window（SWA）**、**分块稀疏（NSA）**、**DeepSeek Lightning Indexer（DSA）** | 跳过低相关位置，把复杂度压到 `O(L·K)` 或 `O(L·W)` |

## 2. 稀疏注意力演进：从滑动窗口到 DeepSeek Lightning Indexer（DSA）

### 只读四个位置，能找到远处的函数定义吗？

设定义在 t4，当前查询在 t11。先把 Top-K 从 4 改为 3，再恢复到 4 并降低 t4 的排名。比较这两次漏选，哪一次减少了主注意力配对？

```learn-diagram
arch-lc-sparse
```

### 2.1 Sliding Window Attention（SWA，固定局部窗口）

- **机制**：窗口层每个 Query 最多看最近 W 个位置（含当前），由位置直接确定范围，无需学习型索引器。可用环形缓冲区，主配对量为 O(L · W)。
- **跨层感受野传播**：连续 N 层、步长 1、窗口宽 W 时，理论覆盖至多 1 + N × (W − 1) 个位置。多层传递不保证能还原远处细节，有些模型会穿插全注意力层。

### 2.2 分块原生稀疏注意力（Block / NSA）

- **机制**：NSA 的压缩、选择和局部窗口分支分别计算，再由门控合并。图中仅展示选定块和局部窗口直接覆盖的原位置，压缩分支还可携带其他位置的信息。
- **取舍**：按块读取有利于连续访存，但选中一个块也可能带入许多无关位置。粗筛的单位是块，不能直接套用逐 token 的索引计数。

### 2.3 DeepSeek Lightning Indexer（DSA：动态细粒度 Top-K 索引稀疏）

以 **DeepSeek-V3.2** 为例，跟踪最后一个查询。图里的 K=4 用于手算，官方配置的 `index_topk` 为 2048。

1. **Lightning Indexer** 用索引查询与可见位置的索引键做点积，经 ReLU 和各索引头加权求和，每个位置得到一个排名分。它与主注意力的 Softmax 权重含义不同。
2. **Top-K** 输出位置 ID。第 i 行最多选 `min(i, K)` 个。若有效候选更少，就按实际可选数计。候选表随查询变化，下一行仍可能选回上一行跳过的 KV。
3. **Main Attention** 在论文的 MLA 多查询模式下，各主查询头共用入选的潜在 KV，各自计算注意力权重并汇合值向量。入选意味着能参与计算，不能保证最终答案正确。

**主配对减少了，为什么耗时未必同比减少？**

- **计算边界**。这个逐位置打分的 Indexer 在完整 Prefill 中仍有 O(L²) 个逻辑配对，主注意力降到 O(L·K)。两者每对的工作量不同。块级选择、跨层索引复用需分别计数，短序列实现还可能跳过筛选。
- **访存与质量**。Top-K 选择、离散页访问以及其他层都占时间。逻辑位置数无法推出实际 HBM 字节数。训练中用主注意力分布指导索引器，也不保证每条证据入选。

## 3. 调度优化 vs 结构改变：分清 Chunked Prefill 与稀疏注意力

在长上下文推理排障中，经常有人把 **Chunked Prefill（分块预填充）** 与稀疏注意力搞混：

- **Chunked Prefill** 将 64K 输入分成 16 个 4K 调度块。若完整保留先前 KV、位置与掩码，最后一块仍能看见前 15 块允许访问的历史，数学语义不变，浮点结果可能有微差。
- **稀疏选择与驱逐**。本行没选 t4，下一行仍可选它。若已把它从所有可用缓存驱逐，要再次直接读取就需要重新计算或从其他来源恢复。

## 4. 如何判断一个模型的超长上下文“真的可用”？

不要只看模型卡片上写着 `context_length = 128K` 或单一“大海捞针（Single-Needle NIAH）”绿图：

- 单针检索只考定位。可固定问题与长度，将证据分别放在开头、中间和末尾，再增加需要同时找到两处定义的任务。若能取得位置表，分开记录证据入选率与最终答对率。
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

## 参考资料
上面的断言仅验证因果主配对数，不计索引器、设备填充、物理传输或端到端延迟。

- [Peng et al., YaRN: Efficient Context Window Extension of Large Language Models](https://arxiv.org/abs/2309.00071)
- [DeepSeek-V3.2 §2.1 · Indexer 与主注意力](https://arxiv.org/html/2512.02556v1#S2.SS1) · [官方配置](https://huggingface.co/deepseek-ai/DeepSeek-V3.2/blob/main/config.json)
- [Native Sparse Attention · 三分支结构](https://arxiv.org/abs/2502.11089)
