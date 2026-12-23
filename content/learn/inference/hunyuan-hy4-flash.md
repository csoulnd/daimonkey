---
title: "混元 HY4-Flash：MLA+SWA、LatentMoE 与分层 Engram"
type: guide
domain: inference
status: active
one_liner: "精读 HY4-Flash：1:3 MLA+SWA、LatentMoE、分层 Engram 与 DFly2。"
prereq: [hunyuan-hy4-preview]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
version: "v0.1"
---

# 混元 HY4-Flash：MLA+SWA、LatentMoE 与分层 Engram

**同一个 token，换了前文就会换专家吗？** HY4-Flash 有两次容易混淆的选择。Engram 根据相邻 token 的组合查记忆表，Router 根据当前隐藏表示选专家。前一次查表可能影响后一次路由，但查表地址不能直接给出专家编号。

## 1. 哪些层需要检索远处的历史？ {#1-五大推理加速原语拆解}

从零开始数，L0 和 L1 都是稀疏注意力。其后重复十组，每组先走三层滑窗，再走一层稀疏注意力。因此 42 层里有 **12 层 Sparse、30 层 SWA**。常说的 1∶3 描述重复段，不适用于全网计数。

总览中另标出四个记忆注入点。配置使用一基编号 2、12、22、32，对应图中的 L1、L11、L21、L31。选 L1 和 L11，两层都查表，却只有 L1 会做远距离稀疏检索。

## 2. L11 只看 512 个位置，怎样用到查表结果？ {#hy-flash-flow}

查表发生在注意力之前。以普通文本为例，二元和三元组合各用 8 个哈希头，每头取 96 维，合计 **2 × 8 × 96 = 1536 维**。记忆分支按各路匹配情况更新四路残差，iHC 再聚合成 3072 维输入。L11 的窗口包含当前位置和前 511 个位置，限制的是直接可读的 KV，无法由此断定隐藏表示只含最近 512 个位置的信息。

### 固定当前 token，只改前两位中的第一位，哪张表会换行？ {#固定当前-token只改前两位中的第一位哪张表会换行}

先在 L11 把 5、3、2 换成 7、3、2。二元后缀没变，三元地址在这个缩例里改变。如果在最后一个 token 前切块，vLLM 的 [V2 lookback](https://github.com/vllm-project/vllm/blob/9d15398b3ed9f6225da3f84166ff633b977b8f70/vllm/models/hy_v4_flash/common/engram.py#L149-L185) 会带上同一序列的前两个 ID，所以切块本身不改变查表输入。再调整匹配分，观察同一行的信号能写回多少。切到 L2，滑窗仍在，查表分支消失。

```learn-diagram
fam-hy4-flash
```

## 3. 同样是 1536 维，为什么不能直接送进专家？ {#2-显存拆账与部署清单}

注意力写回之后，前馈子层重新从四路残差读出 3072 维向量 x。Router 用 x 从 512 个专家中选 16 个。路由分支把 **x 投影到 1536 维**，执行专家计算、加权汇合，再升回 3072 维。共享专家直接处理 x。这里的 1536 来自降维投影，和查表向量只是宽度相同。只有 L0 使用稠密前馈。

### 推理时，哪些成本随请求增长？

- **KV 历史**随层型变化。SWA 只需访问窗口，稀疏层仍保留供远距离读取的主 KV。IndexPool 把四个索引键归成一组，选择后展开位置。分组没有把四行主 KV 合成一行。腾讯模型卡给出的 KV 容量约为 HY3 的 1/24、HY4 的 1/6，具体比例依赖比较设置，容量规划需核对当前后端的精度、分页与实际保留策略。
- **记忆表**是模型参数。腾讯列出主干约 155.5B、Engram 约 63.5B，前者不含记忆表、视觉编码器和 DFly2。其中[学得的嵌入表约占 63.4B](https://huggingface.co/tencent/Hy4-Flash/blob/1e3e4005da28b6ef7f53c1298b09c8e00bfc659e/README_CN.md)，不随单次请求的长度增长。若表在主机上，隔十层才查一次提供了预取机会，是否能遮住传输还要看地址何时就绪。

这里只展开文本主干。视觉编码器与 DFly2 草稿分支另计。下一篇 [Qwen 系列](/learn/inference/qwen-family) 将对照另一种保存历史的方法，观察递推状态如何代替部分层的逐位置读取。

## 参考资料
- [腾讯模型卡与规格](https://huggingface.co/tencent/Hy4-flash) · [固定配置](https://huggingface.co/tencent/Hy4-flash/blob/1e3e4005da28b6ef7f53c1298b09c8e00bfc659e/config.json)
- 腾讯推荐的 Transformers PR #50903，取提交 `eb1d5db4` 的 [IndexPool](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L352-L467)、[查表门控](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L792-L832)、[写回顺序](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L897-L946)与 [LatentMoE](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L271-L297)。
- [CalvinXKY/InfraTech 架构索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
