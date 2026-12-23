---
title: "MiniMax-M3：多写一个 token，为什么反而少读 127 个位置？"
type: guide
domain: inference
status: active
one_liner: "跟踪末位查询怎样在 16 个名额中保留当前块，再从主 KV 读取选中的位置。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/MiniMaxAI/MiniMax-M3/blob/8f11016727d9e05be3ca12d45ce8ad88ccb2bafe/config.json
  - https://arxiv.org/abs/2606.13392
version: "v0.1"
---

# MiniMax-M3：多写一个 token，为什么反而少读 127 个位置？

第 2048 个位置刚好填满 16 个块。再写一个位置，缓存增加一行，当前查询却可能只见到 1921 个位置。关键在于当前块必须占用一个选块名额，哪怕它才写了一行。

## 为什么同一个边界在 L2 看不到？

这里看多模态输入进入语言主干后的序列位置。L0–2 用全注意力和 Dense 前馈，L3–59 用 MiniMax Sparse Attention（MSA）和 MoE。切换 L2、L3，注意新增的索引支路和始终保留的主 KV。

```learn-diagram
fam-mm-m3
```

64 个查询头按 16 个一组，共用 4 组主 K/V。每组的候选块相同，组内各头仍会算出自己的权重。前馈层另从 128 个专家中选 4 个，并运行共享专家。专家路由与历史选块互相独立。

## 一块落选，数据还在吗？ {#block-read}

选 L3，把可见长度从 2048 调到 2049。追踪 B0，点“提高本块分数”，再看哪个块退出选集。示例故意给当前块最低分，检查它能否留下。

**先排块，再算注意力。** 报告式 6 用独立的索引查询和索引键计算 `qᵢ · kⱼ / √128`，对每块因果可见的位置取最大值。式 7 按组选择块。该配置不强制开头块，强制保留一个当前块。式 8 用主 Q 对选中位置的主 K 重新计算分数，Softmax 后加权主 V。索引分数到此已完成任务。

2049 个位置分成 16 个完整历史块和一个仅有 1 位的当前块。选集最多容纳 `15 × 128 + 1 = 1921` 位，比 2048 少 127。让 B0 回到选集只改变读取谁，缓存内仍有 2049 个位置。

## 16 个名额为什么算不出显存？

以单个 MSA 层的 BF16 主 KV 为例，每位置 `2 × 4 × 128 × 2 = 2048 B`。2049 位合计 4098 KiB，索引键、页表和工作区另计。选块不会释放落选的历史，也不保证内核只搬运这些有效字节。不同查询组可以选中不同的块。

## 参考资料

[模型卡](https://huggingface.co/MiniMaxAI/MiniMax-M3/blob/8f11016727d9e05be3ca12d45ce8ad88ccb2bafe/README.md) · [层配置](https://huggingface.co/MiniMaxAI/MiniMax-M3/blob/8f11016727d9e05be3ca12d45ce8ad88ccb2bafe/config.json) · [技术报告 §3.1，式 6–8](https://arxiv.org/html/2606.13392v1#S3.SS1) · [强制选块测试](https://github.com/MiniMax-AI/MSA/blob/3418b9cf6811c501b75efb6a399c42713d65a8f8/tests/smoke/test_sparse_topk_forced.py#L23-L56) · [执行参考](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/models/minimax_m3/nvidia/model.py) · [家族对照](/learn/inference/minimax-family)
