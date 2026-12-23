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

**同一个 token，换了前文就会换专家吗？** HY4-Flash 的 Engram 按局部 token 组合查表，Router 则根据当前层的隐藏表示选专家。两者可以相互影响，但查表地址无法直接给出专家编号。主干共 42 层，宽度 3072，L0 使用 Dense FFN，其余 41 层使用 MoE。

## 1. 五大推理加速原语拆解

1. **1:3 混合注意力（MLA 稀疏 + SWA 交替）**：前 2 层后按 **3 层 SWA 滑窗配 1 层 MLA 稀疏（IndexPool 组级选择 Top-2048）** 交替排布，将 KV Cache 压至 HY3 的 **1/24**、HY4 旗舰的 **1/6**，且避开了线性注意力复杂的 Prefix State Checkpoint 问题；
2. **LatentMoE**。Router 用 3072 维输入从 512 个路由专家中选 16 个。路由分支降到 1536 维完成专家计算和加权聚合，再升回 3072 维。共享专家直接接收原宽度输入。
3. **4 路 iHC（Identity Hyper-Connections）**：在仅 `D = 3072` 的紧凑隐维上用 4 路恒等超连接保持多通道带宽；
4. **Engram**。零基 L1、L11、L21、L31 在注意力前注入记忆。每个阶次有 8 个哈希头，每头查 96 维。二元和三元合计 1536 维，恰与路由专家的输入等宽，两个向量来自不同路径。
5. **视觉与投机解码**。视觉编码器处理图像，DFly2 用于草稿生成。本图选取已有两个前文 token 的普通文本位置，省略视觉掩码与草稿路径。

### 固定当前 token，只改前两位中的第一位，哪张表会换行？

先在 L11 改前文，再改变一条残差流的匹配分。切到 L2 看没有 Engram 时保留下来的计算。

```learn-diagram
fam-hy4-flash
```

## 2. 显存拆账与部署清单

- **先分清参数和容量**。官方列出不含 Engram、视觉与 DFly2 的主干约 155.5B 参数，Engram 约 63.5B 参数。实际驻留还取决于存储精度、分片和卸载策略。
- **缓存按层核算**。窗口层只需访问最近 512 个位置，稀疏层还要保留检索所需的历史。逻辑可见范围与物理页分配应分别核对。
- **预取能否隐藏传输？** 若将表放到主机，需核对地址何时可用、传输耗时和计算重叠窗口。相隔 10 层提供了预取机会，不能保证完全覆盖传输。

下一篇[Qwen 系列：从 Qwen3.5 到 Qwen3.8-Flash-Next](/learn/inference/qwen-family)将拆解阿里如何用 GDN + QSA 与 51B N-gram 做到仅 6B 激活。

## 参考资料
- [腾讯模型卡与规格](https://huggingface.co/tencent/Hy4-flash) · [配置](https://huggingface.co/tencent/Hy4-flash/blob/main/config.json)
- 腾讯推荐的 Transformers PR #50903，取提交 `eb1d5db4` 的 [查表与门控](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L705-L746)、[层内注入](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L832-L856)与 [LatentMoE](https://github.com/huggingface/transformers/blob/eb1d5db464b0df81793f914849142e9b82e056c7/src/transformers/models/hy_v4_flash/modeling_hy_v4_flash.py#L243-L272)。

- [CalvinXKY/InfraTech：主流大模型架构索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
