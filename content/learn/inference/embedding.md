---
title: "词嵌入、N-gram 条件记忆与输出头"
type: guide
domain: inference
status: active
one_liner: "讲清词嵌入查表、DeepSeek Engram N-gram 条件记忆与主机预取、大词表输出头及 MTP。"
prereq: [tokenizer]
related: []
sources:
  - https://docs.pytorch.org/docs/2.14/generated/torch.nn.Embedding.html
  - https://arxiv.org/abs/2412.19437
version: "v0.3"
---

# 词嵌入、N-gram 条件记忆与输出头

拿到形状为 `[B, S]` 的整数 Token ID 后，模型需要两道“出入口”：入口处的 **词嵌入（Token Embedding）** 把离散编号变成连续向量 `[B, S, D]`，出口处的 **输出头（LM Head）** 把最终隐藏状态 `[B, S, D]` 投射回词表打分 `[B, S, V]`。

同时，近年来大模型架构在“查表”这一原语上走出了一条全新的稀疏演进路线——以 **DeepSeek Engram（基于 N-gram 的条件记忆）** 为代表，把静态事实与局部短语记忆直接卸载到超大 `O(1)` 查表结构中，与 MoE 的“条件计算”形成双轴互补。

## 1. 入口查表 vs 出口投影：两种完全不同的计算成本

虽然入口 `Embedding`（表形状 `[V, D]`）和出口 `LM Head`（权重形状 `[D, V]`）参数规模完全一样，但在推理硬件上它们的计算代价截然不同：

- **Token Embedding 是 `O(1)` 按行抽数（Gather）**：数学上等价于 `one_hot(id) @ W_emb`，但工程上绝不会真的构造长度为 150,000 的 one-hot 向量去做乘法——它只按整数 ID 从 HBM 取出对应那 1 行（`D × 2 B`，仅几 KB），几乎零 FLOPs、访存极小；
- **LM Head 是实打实的巨型矩阵乘法**：必须把隐藏向量与全部 `V` 列（如 `151,936` 个词表项）逐一做点积得到 logits。

| 操作 | 权重形状 | 计算原语 | 推理期耗时特点 |
|---|---|---|---|
| **Token Embedding** | `[V, D]` | 按 ID 索引取行（`gather`） | 极快，耗时几乎可忽略 |
| **LM Head（输出头）** | `[D, V]` | 大规模 GEMM（`[B, 1, D] @ [D, V]`） | 词表 `V ≥ 128K` 且小 batch 时显存读权重与计算量均不可忽视 |

**权重共享（Tied Embeddings）**：中小模型（如 1B–7B）常让 Embedding 与 LM Head 共享同一块底层存储以节省几亿参数显存；超大模型（如 70B+）词表占比相对小，且输入语义空间与输出预测分布需求不同，通常解除共享各自独立。

## 2. 从 1-gram 查表到 DeepSeek Engram：N-gram 条件记忆

传统 Transformer（即便加了 MoE）一直存在一个结构性低效：**它缺少原生的“静态知识查表”原语**。当模型想回忆一个固定实体或常用短语（例如历史年份、专有名词、固定语法搭配）时，只能被迫消耗前面好几层昂贵的 Attention 和 FFN 矩阵乘去“动态重建”一个静态事实——等于把昂贵的 GPU 算力当硬盘用。

**DeepSeek Engram（Conditional Memory via Scalable Lookup）** 把经典 N-gram 查表深度融入了现代 Transformer，与传统的 1-gram Token Embedding 形成自然延伸。切换下方交互图的两个标签，对照传统查表与 Engram N-gram 架构：

```learn-diagram
arch-emb-engram
```

拆解 Engram 的四个核心步骤与推理工程红利：

1. **Tokenizer 规范化压缩（Canonical Compression）**：现代子词词表里 `"Apple"`、`" apple"`、`"APPLE"` 分属不同 ID，直接做 N-gram 组合会极度稀疏；Engram 先建立多对一规范化映射（折叠大小写、重音与多余空白），把语义密度浓缩到紧凑 ID 空间；
2. **多头 N-gram 哈希（Multi-Head Hashing）**：对当前位置及前 `n−1` 个连续规范化 ID（如 2-gram、3-gram）通过多组轻量哈希函数映射到静态大表的槽位索引，避免组合爆炸；
3. **`O(1)` 静态记忆查表与主机 DRAM 异步预取**：因为 N-gram 哈希地址只依赖已知的输入 Token ID（**地址完全确定、不依赖前面层的动态隐藏状态**！），在推理执行到对应层之前，引擎就能提前算好下一批需要哪些行，**把几十上百 GB 的超大 N-gram 静态表放在廉价的主机 DRAM 中，通过 PCIe 异步预取到 GPU/NPU，几乎不挤占昂贵的 HBM 且几乎零延迟开销**；
4. **上下文门控融合（Context-Aware Gating）**：查出的静态向量不直接粗暴相加，而是由当前层的动态隐藏状态计算门控权重，决定保留多少记忆信息后融入残差主干。

> **架构级意义**：MoE 走的是**条件计算（Conditional Computation）**——按动态隐藏状态路由、只算少数专家 FFN；Engram 走的是**条件记忆（Conditional Memory）**——按确定性 N-gram 哈希做 `O(1)` 查表，把静态记忆从网络早期层剥离出来，腾出有效深度给复杂推理与长上下文！下一篇与《MoE》中还会从双轴稀疏角度继续对照。

## 3. 大词表输出头并行与 MTP（多 Token 预测头）

### 3.1 词表并行（Vocab Parallel）与全局 Softmax

当词表膨胀到 `V = 151,936` 或 `256,000`、`D = 8192` 时，单是 `LM Head` 一张 BF16 权重矩阵就超过 **2.5–4 GB**。在张量并行（TP）下，框架常沿词表轴 `V` 把输出头切成多片放到不同卡上（即线性代数篇的“切输出特征”）。

点击下方交互图对比错误与正确做法：

```learn-diagram
arch-emb-vocab-tp
```

每张卡算出自己的局部 logits 后，**绝不能各自算 Softmax 再拼接**（2 张卡拼起来概率总和会变成 2！）。正确做法是两卡仅同步极小的两个标量——**全局最大值 `AllReduce(max)`** 与 **全局指数和 `AllReduce(sum)`**，既保持精确全局概率，又避免了把几十万维的 logits 在卡间全量搬运。

### 3.2 Prefill 末位裁剪与 MTP（Multi-Token Prediction）输出头

- **Prefill 只算有效末位**：对长度 4096 的输入做 Prefill，如果把全部 4096 个位置都送进 LM Head，单张 FP32 logits 张量就会吃掉 `4096 × 150K × 4 B ≈ 2.4 GB` 显存！推理引擎只挑出每条序列的**最后一个有效 token** 过 LM Head；
- **MTP（多 Token 预测头，如 DeepSeek-V3 等现代模型标配）**：在主 LM Head（预测 `t+1`）之外，额外挂接 1~多个轻量预测模块，在训练期同步预测 `t+2, t+3`。到了推理阶段，这些 MTP 头**无需额外再部署一个独立小模型**，直接变身内置的 **Self-Speculative Draft 头**——配合概率篇讲过的拒绝采样，实现原生无损的投机解码加速！

```python
import math

# 纯 Python 验证：2 卡词表并行下，仅同步全局 max 与 sum 即可精确还原全局 Softmax
rank0_logits = [2.0, 1.0]
rank1_logits = [3.0, 0.0]

# 错误做法：各自做局部 softmax 后拼接
def local_softmax(xs):
    m = max(xs)
    es = [math.exp(x - m) for x in xs]
    s = sum(es)
    return [e / s for e in es]

wrong = local_softmax(rank0_logits) + local_softmax(rank1_logits)
assert abs(sum(wrong) - 2.0) < 1e-12  # 总和错变成 2！

# 正确做法：AllReduce(max) -> 局部 exp 求和 -> AllReduce(sum)
global_max = max(max(rank0_logits), max(rank1_logits))
e0 = [math.exp(x - global_max) for x in rank0_logits]
e1 = [math.exp(x - global_max) for x in rank1_logits]
global_sum = sum(e0) + sum(e1)
right = [e / global_sum for e in e0] + [e / global_sum for e in e1]
ref = local_softmax(rank0_logits + rank1_logits)
assert all(abs(a - b) < 1e-12 for a, b in zip(right, ref))
```

## 排查 Embedding 与输出头问题的要点

1. **查词表对齐**：模型配置的 `vocab_size` 可能为硬件对齐（如 64/128 的倍数）略大于 Tokenizer 实际词数，注意不要把 padding 出的多余词表位当真实 token；
2. **查 Prefill 显存尖峰**：确认输出头只在末位 token 上计算，避免整段序列物化 `[T, V]` logits 导致 OOM；
3. **查超大静态查表部署**：若模型包含 Engram 等 N-gram 静态大表，重点核对主机 DRAM 锁页内存与异步预取流水是否隐藏了 PCIe 延迟。

下一篇[位置编码：RoPE、mRoPE 与长度外推](/learn/inference/positional-encoding)将说明进入残差主干的 token 向量如何获得一维文本与多模态时空位置感知。

## 参考与修订

文中纯 Python 词表并行 Softmax 规约验证已在 Python 3.12 实测断言通过。

- [PyTorch 2.14：torch.nn.Embedding](https://docs.pytorch.org/docs/2.14/generated/torch.nn.Embedding.html)
- [DeepSeek-V3 Technical Report（MTP 多 Token 预测头）](https://arxiv.org/abs/2412.19437)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：Embedding 查表与输出头投影、权重共享与词表并行（静态 SVG 图） |
| 2026-11-23 | v0.3 | 升级标题并深度补充 DeepSeek Engram（N-gram 条件记忆查表与主机 DRAM 异步预取）、MTP 多 Token 预测头与 Prefill 末位裁剪；移除自测；升级为两组双主题原生交互图（`arch-emb-engram` / `arch-emb-vocab-tp`） |
