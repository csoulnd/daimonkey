---
title: "GLM-5.3-Flash：Linear+Sparse、IndexPool 与 mHC"
type: guide
domain: inference
status: active
one_liner: "拆解 320B/18B 混合多模态底座：Linear+Sparse、IndexPool 与 mHC。"
prereq: [glm-5-and-53]
related: []
sources:
  - https://huggingface.co/zai-org/GLM-5.3-Flash/blob/main/config.json
  - https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm5_next/modeling_glm5_next.py
  - https://z.ai/blog
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5.3-Flash：Linear+Sparse、IndexPool 与 mHC

**GLM-5.3-Flash / FlashX** 并非把 GLM-5.3 简单剪枝缩小，而是面向推理经济性重新设计的 **320B 总参 / 18B 激活** 原生多模态底座（1M 输入 / 128K 长输出）。

## 1. 同一个 token 经过 L3 和 L4，为什么只有一层追加主 KV？ {#1-三件套架构突破}

按文本主干零基编号，45 层里有 11 层稀疏注意力（L3、L7、…、L43），其余 34 层用 KDA。先看相邻两层。L3 和 L4 的前馈部分都是 MoE，变化发生在注意力怎么保存历史。

- **L3 · Sparse Attention** 追加主 KV。IndexPool 把四个索引键加权合成一个，选中一组后再按位置读取本层主 KV。这里沿序列池化，和 GLM-5.3 跨层复用位置表不同。
- **L4 · KDA** 读本层上一步的短卷积历史和递推矩阵，更新后再读出结果。序列增长时，单个活跃序列的当前状态形状不变。前缀复用若另存多个检查点，仍要额外占用内存。
- 两层经 **mHC** 多流残差连接传递隐藏表示。图中选 L3，回到写入前，再进入 L4。试着改写入比例，观察哪些缓存保持原样。

```learn-diagram
fam-glm-53-flash
```

## 2. 显存账本与部署清单

- **权重能放下，能接多少请求？** 若全部按 1 字节估算，320B 权重约 320 GB，均分八卡约 40 GB/卡。还要扣掉量化元数据、复制权重、运行时工作区和缓存，不能由此推算吞吐。
- **前缀恢复** 既要定位稀疏层的 KV 和索引，也要拿到对应边界的 KDA 状态。若没有可用快照，需从可恢复位置重算。图中的尾组规则采用 Transformers 参考实现，短序列只展示分组，不模拟长上下文的实际 Top-k 选择。
- **多模态与 128K 长输出调度**：防范视觉编码器与 Prefill 抢占调度气泡，并合理设置长输出 KV 抢占水位。

下一篇[GLM-5.4：Loop Transformer、Damp Gates 与混合 KV](/learn/inference/glm-54)将深入智谱最新的 26–28×2–24 循环深度旗舰。

## 参考资料
- [GLM-5.3-Flash 官方层配置](https://huggingface.co/zai-org/GLM-5.3-Flash/blob/main/config.json)
- [Transformers 的 KDA 递推](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm5_next/modeling_glm5_next.py#L495-L514)与[尾组处理](https://github.com/huggingface/transformers/blob/main/src/transformers/models/glm5_next/modeling_glm5_next.py#L987-L1025)

- [Z.ai Technical Blog](https://z.ai/blog)
- [智谱开放平台：GLM-5 系列文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
