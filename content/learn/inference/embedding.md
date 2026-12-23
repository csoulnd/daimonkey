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

输入的 token ID 一旦确定，就能算出要查哪一行。Engram 把这个思路延伸到连续多个 token。地址能提前算出来，数据能否赶在这一层使用前到达？

## 1. 入口查表 vs 出口投影：两种完全不同的计算成本

虽然入口 `Embedding`（表形状 `[V, D]`）和出口 `LM Head`（权重形状 `[D, V]`）参数规模完全一样，但在推理硬件上它们的计算代价截然不同：

- **Token Embedding** 等价于 one_hot(id) 乘嵌入矩阵，通常直接取一行。固定宽度下，索引次数不随词表大小增长。读出一行 BF16 仍需 D × 2 B 的有效数据。
- **LM Head 是实打实的巨型矩阵乘法**：必须把隐藏向量与全部 `V` 列（如 `151,936` 个词表项）逐一做点积得到 logits。

| 操作 | 权重形状 | 计算原语 | 推理期耗时特点 |
|---|---|---|---|
| **Token Embedding** | `[V, D]` | 按 ID 取行 | 受访问局部性和表的驻留位置影响 |
| **LM Head（输出头）** | `[D, V]` | 大规模 GEMM（`[B, 1, D] @ [D, V]`） | 词表 `V ≥ 128K` 且小 batch 时显存读权重与计算量均不可忽视 |

**权重共享（Tied Embeddings）**：中小模型（如 1B–7B）常让 Embedding 与 LM Head 共享同一块底层存储以节省几亿参数显存；超大模型（如 70B+）词表占比相对小，且输入语义空间与输出预测分布需求不同，通常解除共享各自独立。

## 2. Engram 提前知道地址，为什么仍会等数据？ {#2-从-1-gram-查表到-deepseek-engramn-gram-条件记忆}

同一个词尾接在不同词根后面，普通词嵌入查到同一行。Engram 把前面的 ID 也纳入寻址，可以取到不同的组合特征。**表里的向量是训练得到的模型权重**，可跨请求读取。KV Cache 则记录具体前缀在各层算出的状态，不能仅凭相同词尾复用。

```learn-diagram
arch-emb-engram
```

先看哪些操作只依赖 ID，哪些还要等隐藏状态。

1. **规范化**。论文中的映射把部分大小写、空白等变体归到相同 ID，减少重复组合。
2. **多头 N-gram 哈希（Multi-Head Hashing）**：对当前位置及前 `n−1` 个连续规范化 ID（如 2-gram、3-gram）通过多组轻量哈希函数映射到静态大表的槽位索引，避免组合爆炸；
3. **取行**。Prefill 已知提示词，可提前对多个位置寻址。逐步 Decode 要等新 token 确定，才能查包含它的组合。若表在主机，后端可尝试用前面几层的计算覆盖取行与传输。
4. **上下文门控融合（Context-Aware Gating）**：查出的静态向量不直接粗暴相加，而是由当前层的动态隐藏状态计算门控权重，决定保留多少记忆信息后融入残差主干。

**假设一批请求查表去重后，设备端未命中的行共 8 MiB。** 若主机到设备有效带宽为 16 GiB/s，纯传输需 8 ÷ (16 × 1024) 秒，约 0.488 ms。到消费点前只有 0.300 ms 可重叠，仍需等约 **0.188 ms**。若本地命中使传输减半，0.244 ms 才有机会完全被覆盖。

这里只算传输。实际还要看主机查找、排队和同步。设备缓存与暂存区也占显存。具体后端是否支持预取、怎样搬运，要查实现，不能从地址可预测直接推出。

## 3. 大词表输出头并行与 MTP（多 Token 预测头）

### 3.1 词表并行（Vocab Parallel）与全局 Softmax

D = 8192 时，BF16 输出头按 V × D × 2 B 计。V 取 151936 和 256000，分别约 2.49 GB、4.19 GB。可以沿词表轴把权重分给两卡。

点击下方交互图对比错误与正确做法：

```learn-diagram
arch-emb-vocab-tp
```

两卡各自做 Softmax 再拼接，总和会是 2。若只需保留各自的概率分片，每个预测位置可先归约全局最大值，再归约移位后的指数和。后续若要收齐全部 logits 或跨卡选词，还要另看通信。

### 3.2 Prefill 末位裁剪与 MTP（Multi-Token Prediction）输出头

- **Prefill 末位裁剪**。4096 个位置、150000 个词的 FP32 logits 共 2.4576 GB。只预测下一词时可先取最后一个有效位置再投影。若要返回提示词各位置的概率，则需覆盖相应位置。
- **MTP**。以 DeepSeek-V3 为例，训练时还预测后续位置。支持该路径的引擎可用 MTP 提议草稿，再由主模型验证。收益取决于接受长度和验证成本。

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
2. **查 Prefill 显存尖峰**。先确认调用方需要哪些位置的 logits，再核对投影行数。
3. **查超大静态查表部署**：若模型包含 Engram 等 N-gram 静态大表，重点核对主机 DRAM 锁页内存与异步预取流水是否隐藏了 PCIe 延迟。

下一篇[位置编码：RoPE、mRoPE 与长度外推](/learn/inference/positional-encoding)将说明进入残差主干的 token 向量如何获得一维文本与多模态时空位置感知。

## 参考资料
- [DeepSeek-AI，Conditional Memory via Scalable Lookup](https://arxiv.org/abs/2601.07372) · [官方 Engram 实现](https://github.com/deepseek-ai/Engram)

- [PyTorch 2.14：torch.nn.Embedding](https://docs.pytorch.org/docs/2.14/generated/torch.nn.Embedding.html)
- [DeepSeek-V3 Technical Report（MTP 多 Token 预测头）](https://arxiv.org/abs/2412.19437)
