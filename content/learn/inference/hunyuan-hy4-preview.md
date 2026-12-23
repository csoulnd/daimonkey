---
title: "混元 HY4-Preview：Gated DSA、IndexCache 与 MTP"
type: guide
domain: inference
status: active
one_liner: "拆解腾讯混元 770B 旗舰 HY4-Preview：Gated DSA、IndexCache 与 MTP。"
prereq: [deepseek-v41-flash]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
version: "v0.1"
---

# 混元 HY4-Preview：Gated DSA、IndexCache 与 MTP

**相邻两层读的是同一批位置，为什么输出还会变？** 在 HY4-Preview 中，位置表只回答“去哪里读”。每层有自己的查询和 KV，读出来的结果还要经过一道输出门。沿着这三步，就能分清 IndexCache 省下了什么。

## 1. 78 层稀疏注意力，为什么只做 21 次索引？ {#1-核心架构拆解}

先看总览的上轨。零基 L0 单独选一次。L1 到 L76 分成 19 组，每组首层选位置，随后三层沿用。最后的 L77 再选一次。对同一查询，运行 Indexer 的层数是 **1 + 19 + 1 = 21**，其余 **57 层**沿用编号。图中的 Full 指完整运行索引器，所有层的主注意力仍是稀疏注意力。

下轨是另一种分界。L0 使用稠密前馈，L1 起每个 token 在 256 个路由专家中选 8 个，另加 1 个共享专家。注意力与前馈各自从四路 iHC 残差读出一路，算完再分路加回。

## 2. L4 拿到 L1 的编号，还要自己算什么？ {#hy-preview-flow}

选 L4，沿虚线找位置表，沿绿色连线找 KV。L4 用自己的 Q 和选中位置的 K 算分，加权本层的 V。再切到 L5，主 KV 依旧属于当前层，变化的是索引器重新开始打分。

### 固定位置表，只改 V 或门值

下面只取一个头的一个输出分量。先改变本层 V，再切换门值。两个操作都能改变送进输出投影的数值，位置表始终不动。

```learn-diagram
fam-hy4-preview
```

## 3. 跳过 57 次索引，主 KV 能省多少？ {#2-显存账本与部署要点}

单靠跨层复用位置，**不会减少每层需要保存的主 KV 行数**。按参考实现，单层每个位置保存 512 维潜向量与 64 维旋转键。假设两者都用 BF16、单份存储，78 层每增加一个位置就是 78 × (512 + 64) × 2 = **89,856 B**。这笔账没计入索引、页对齐、并行复制或 MTP。实际读取多少字节还取决于内核怎样利用掩码。

权重与请求缓存也要分开核算。770B 参数若统一按一字节估算约 770 GB，49B 激活量不能替代驻留量。部署时可用大 EP 分摊专家权重，再检查 All-to-All、热点和通信重叠。原生 MTP 允许并行验证草稿，能否加速取决于接受长度和验证开销。

[GLM-5.3](/learn/inference/glm-5-and-53) 也跨层传递位置编号。[HY4-Flash](/learn/inference/hunyuan-hy4-flash) 改变了问题本身，有些层只读最近的窗口，还有些层在注意力之前就查了记忆表。

## 参考资料
- [腾讯模型卡与配置](https://huggingface.co/tencent/Hy4-preview/blob/705d81ee51566a186d645b74c974d642ef2828fe/config.json) · [模型说明](https://huggingface.co/tencent/Hy4-preview)
- [Transformers 参考实现 · MLA 缓存、位置表及输出门](https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/hy_v4/modeling_hy_v4.py#L525-L593)
- [CalvinXKY/InfraTech 架构索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
