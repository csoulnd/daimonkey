---
title: "GLM-5.3-Flash：为什么 L3 追加 KV，L4 却改写状态？"
type: guide
domain: inference
status: active
one_liner: "拆解 320B/18B 混合多模态底座：Linear+Sparse、IndexPool 与 mHC。"
prereq: [glm-5-and-53]
related: []
sources:
  - https://huggingface.co/zai-org/GLM-5.3-Flash/blob/46a050bec13002ad29ee795c16e61cf4fa3c4a9c/config.json
  - https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/glm5_next/modeling_glm5_next.py
  - https://z.ai/blog
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5.3-Flash：为什么 L3 追加 KV，L4 却改写状态？ {#glm-53-flashlinearsparseindexpool-与-mhc}

让一个 token 经过相邻的两层。L3 会在主缓存里多留一行，L4 则把新信息写进已有矩阵。两层都能利用过去，但恢复同一段前缀时，需要找回的东西不同。

## 1. 两层都用 MoE，历史存在哪里？ {#1-三件套架构突破}

GLM-5.3-Flash 约有 320B 参数，每个 token 激活约 18B。按文本主干零基编号，45 层中有 11 层稀疏注意力（L3、L7、…、L43），其余 34 层使用 KDA。选 L3 和 L4，对照绿色的状态分支。前馈都是 MoE，只有 L3 能按位置回读主 KV。

```learn-diagram
fam-glm-53-flash
```

## 2. 四个索引键合成一个，为什么主 KV 仍多一行？ {#2-显存账本与部署清单}

在 L3，把实验从第 7 个位置推进到第 8 个。尾部的三个索引键等到第四个到齐，IndexPool 才用学到的权重把它们合成一个组键。**索引按组打分，注意力按位置取值**。这四个位置在主缓存里仍各有一行 512 维潜向量。

长序列中，参考实现最多选 512 个完整组，展开得到至多 2048 个位置，另处理尚未成组的尾部。短例只演示分组。与 [GLM-5.3](/learn/inference/glm-53) 沿层号复用位置不同，这里改变的是沿序列检索的粒度。

## 3. L4 不追加主 KV，为什么还得保存两种状态？

Q、K、V 投影先经过核宽 4 的因果短卷积，因此下一步仍要用到最近的投影。随后，KDA 对每个头的 128 × 128 矩阵先衰减，再根据预测误差更新，最后用查询读出。64 个头的当前矩阵大小不随序列长度增加。

图里的标量例把旧值 4 衰减为 2，目标值是 6。令键和缩放后的查询都为 1，更新结果为 **2 + β × (6 − 2)**。把 β 从 50% 调到 75%，输出从 4 变成 5，L3 的主 KV 长度不变。

## 4. mHC 的四路信号也要按历史位置保存吗？

mHC 在层间传递当前 token 的四路残差。每个子层先读出一个 4096 维向量，计算后再把结果分配回四路。它连接注意力和前馈，和 KDA 跨时间步更新的记忆承担不同职责。

恢复前缀时，稀疏层要找到对应的主 KV 和索引状态，KDA 层则要恢复同一边界的卷积历史和递推矩阵。没有匹配的快照就得从更早的可恢复位置重算，保存多个边界也会增加内存占用。

[GLM-5.4](/learn/inference/glm-54) 把复用放在另一个维度。同一组权重再执行一轮时，哪些历史还可以沿用？

## 参考资料
- [GLM-5.3-Flash 官方层配置](https://huggingface.co/zai-org/GLM-5.3-Flash/blob/46a050bec13002ad29ee795c16e61cf4fa3c4a9c/config.json)
- [Transformers 的 KDA 递推](https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/glm5_next/modeling_glm5_next.py#L714-L820)与[尾组处理](https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/glm5_next/modeling_glm5_next.py#L835-L1025)

- [Z.ai Technical Blog](https://z.ai/blog)
- [智谱开放平台：GLM-5 系列文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
