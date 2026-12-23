---
title: "GLM-5.4：同一组权重算两轮，为什么输出不同？"
type: guide
domain: inference
status: active
one_liner: "GLM-5.4 中间 28 层执行两轮，追踪门控写回与同一位置的两份 KV。"
prereq: [glm-53-flash]
related: []
sources:
  - https://z.ai/blog
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5.4：同一组权重算两轮，为什么输出不同？ {#glm-54loop-transformerdamp-gates-与混合-kv}

把一段网络再执行一次，输入已经变了。GLM-5.4 的第二轮接收第一轮写回的隐藏状态，还能同时读到两种来源的 KV。要看清第二轮多做了什么，可以分别追踪隐藏状态和历史位置。

## 1. 哪些层执行两次？ {#1-精确-2628224-分段拓扑78-物理层-106-有效执行层}

在约 750B 规模的主干中，Prelude 产生初始表示 h₀，中间的 28 层依次算出 h₁，再按原顺序从 h₁ 算出 h₂，最后交给 Coda。选中循环段的同一层，切换 Pass 1 和 Pass 2，留意哪一个权重标识保持不变。

循环段共有 **28 × 2 = 56 次层执行**。两轮复用对应层的主干权重，段内不同层仍有各自的权重。公开说明没有给出足以确定前后段长度的逐层配置，因此这里只用段内编号。

## 2. 第一轮写回多少，怎样影响第二轮？ {#2-解决循环架构瓶颈的三项核心工程机制}

Damp Gates 按轮次和 token 控制更新幅度。图中只取一个分量，用 `h′ = h + g × Δ` 演示。固定首轮增量为 1，把第一轮门值增加 0.25，第二轮的输入也会增加 0.25。真实增量会随输入变化，这个教学式只用来分离门值的影响。

### 同一个位置，第二轮能读到几份 KV？

选位置 6，再对照 2 和 5。先看每条连线从哪一轮出发，再判断第二轮读到了什么。

```learn-diagram
fam-glm-54
```

## 3. 已经复用稀疏 KV，为什么还要写窗口 KV？ {#3-显存账本与推理部署要点}

第二轮沿用第一轮选出的**位置编号和相应的稀疏 KV**，省去重新检索。与此同时，第二轮要利用更新后的表示处理近处信息，因此还生成自己的窗口 KV。

在图中假定的集合里，位置 2 只来自首轮，5 只来自次轮，6 同时出现。位置 6 的两份 KV 来自不同的隐藏状态，不能只按位置编号去重。[GLM-5.3 的 IndexShare](/learn/inference/glm-53) 则只跨层传递编号，各层独立读取主 KV。

额外的窗口存储随窗口范围变化。没有公开的窗口宽度、物理布局和双流计算细节，无法从 28 × 2 推算缓存字节数或端到端速度。

## 参考资料
图中门值、候选增量、窗口和位置集合均为教学假设。公开说明未给出完整门控公式或可核验的逐层实现。

- [Z.ai · GLM-5.4 循环架构与三项改造](https://docs.z.ai/guides/llm/glm-5.4#architectural-modifications-at-750b-scale)
- [智谱 · 模型发布记录](https://docs.bigmodel.cn/cn/update/new-releases)
- [Z.ai Technical Blog：GLM-5.4 & Loop Transformer](https://z.ai/blog)
- [智谱开放平台：GLM-5 系列文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
