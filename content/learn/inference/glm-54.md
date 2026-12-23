---
title: "GLM-5.4：Loop Transformer、Damp Gates 与混合 KV"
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

# GLM-5.4：Loop Transformer、Damp Gates 与混合 KV

**同一组权重算两遍，第二遍为什么会得到不同的表示？** 2026 年 11 月发布的 GLM-5.4 将约 750B 规模的 GLM-5 基座继续训练成 Loop Transformer。第二轮接到的是第一轮更新过的隐藏状态，注意力可读的内容也发生了变化。

## 1. 哪些层执行两次？ {#1-精确-2628224-分段拓扑78-物理层-106-有效执行层}

- **Prelude** 处理文本或多模态输入，向循环段提供初始隐藏状态 h₀。
- **Loop Block** 中间 28 层按原顺序执行两轮。第 j 层的主干权重 Wⱼ 跨轮复用，28 层之间各有自己的权重。首轮建立全局上下文，次轮进一步精炼。
- **Coda** 接收第二轮结果并继续计算输出。按原图的 26–28×2–24 分段假设，可算出 78 个物理层、106 次层执行。官方说明确认了 28×2，前后段层数和准确起止层号仍缺少公开配置佐证。

## 2. 解决循环架构瓶颈的三项核心工程机制

1. **Damp Gates（逐 Token 门控渐进更新）**。每轮有独立的逐 token 门控，决定候选更新写入残差流的比例。首轮通常较保守，较难的 token 可写入更多。次轮通常写入更充分。
2. **Hybrid KV Cache**。第二轮沿用第一轮选中的稀疏 KV，同时生成自己的窗口 KV。即使位置相同，两份表示也可能不同。
3. **Sparse Index Reuse**。第二轮还复用第一轮选出的位置表，省去重复索引。与 [GLM-5.3 的跨层索引复用](/learn/inference/glm-5-and-53) 相比，这里要同时追踪跨轮的位置和数据。

### 同一个位置，第二轮能读到几份 KV？

先看位置 6，再切换到 2 和 5。回到第一轮调整门值，观察第二轮的输入如何跟着变化。

```learn-diagram
fam-glm-54
```

## 3. 显存账本与推理部署要点

- **共享权重仍有计算成本**。循环段执行 56 次层计算，复用权重无需再为这 28 层存一整套主干参数。单看参数规模无法推算实际驻留量和权重读取流量。
- **双流注意力**。相对再缓存一整段上下文，第二轮只额外保留滑窗范围的 KV。图中不假设窗口真实宽度、缓存页布局或双流归一化方式。
- **看清服务口径**。官方列出 1M 上下文、最大输出 128K，并报告离峰最高约 200 tokens/s、高峰约 70–80 tokens/s。这些是服务侧数据。评估长思考任务还要单看输出预算和尾延迟。

下一篇[DeepSeek-V4 与 V4-Flash：CSA+HCA 混合稀疏与 mHC](/learn/inference/deepseek-v4)将进入 DeepSeek 家族拆解。

## 参考资料
图中门值、候选增量、窗口和位置集合均为教学假设。公开说明未给出完整门控公式或可核验的逐层实现。

- [Z.ai · GLM-5.4 循环架构与三项改造](https://docs.z.ai/guides/llm/glm-5.4#architectural-modifications-at-750b-scale)
- [智谱 · 模型发布记录](https://docs.bigmodel.cn/cn/update/new-releases)
- [Z.ai Technical Blog：GLM-5.4 & Loop Transformer](https://z.ai/blog)
- [智谱开放平台：GLM-5 系列文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
