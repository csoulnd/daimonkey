---
title: "编译、图执行与算子边界：torch.compile、CUDA/ACL Graph"
type: guide
domain: inference
status: active
one_liner: "拆解 Piecewise CUDA Graph / ACL Graph 分段捕图与编译融合，交棒卷 7 算子后端。"
prereq: [speculative-decoding]
related: []
sources:

  - https://blog.vllm.ai/2025/01/27/v1-engine-release.html
  - https://docs.vllm.ai/en/latest/design/torch_compile/
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 编译、图执行与算子边界：torch.compile、CUDA/ACL Graph

第二卷《推理软件栈》我们已经学过 `torch.compile` 与 CUDA Graph / 昇腾 ACL Graph 的基本概念：在 Decode 阶段，尤其是对 `Qwen3.8-Next`（6B 激活）、`MiniMax-M2.5`（10B 激活）这类超轻模型，单层耗时只有几十微秒，如果走 Python Eager 逐算子派发，**CPU 下发内核的 Launch 延迟比 GPU/NPU 真正算的时间还长**！

但学完前面八篇之后，你会立刻意识到一个极其棘手的系统矛盾：**CUDA Graph / ACL Graph 要求捕获期与重放期的张量形状和内存地址完全固定（静态）；可我们刚刚引入的 Continuous Batching、Chunked Prefill 混批、PagedAttention 变长 BlockTable 和可变步数投机解码，偏偏每一步都在动态变化！**

现代推理框架（vLLM V1 与 `vllm-ascend`）是如何用 **Piecewise 分段捕图 + 编译器自动融合** 化解这一矛盾的？先看全景图：

```learn-diagram
sys-graph-compile
```

## 1. 为什么传统 Full Graph 在混批时代不够用了？

在早期引擎（vLLM v0）里，CUDA Graph 只敢针对**“纯 Decode 步”**捕获整张模型前向图——只要本步调度器混进了哪怕 1 个 Chunked Prefill 块，或者遇到变长 Attention 元数据变化，整步就不得不**降级回退到慢速 Eager 模式**，吞吐瞬间断崖下跌。

仔细解剖一层 Transformer 里的全部操作，工程师发现了一个决定性的结构规律：

- 真正高度依赖动态序列长度、变长 `BlockTable` 与混批因果掩码的，**几乎只有 `Attention` 这一个算子**！
- 其余 95% 以上的算子——`RMSNorm`、`QKV 线性投影`、`RoPE`、`O-proj`、`AllReduce`、`SwiGLU`、`MoE`、`动态量化`——它们只关心一个极其简单的维度：**本步总 Token 数 `T`**（输入张量都是规整的二维 `[T, D]`）！

## 2. Piecewise CUDA Graph / ACL Graph：把动态 Attention “抠出来”

正是基于上述洞察，vLLM V1 与 `vllm-ascend` 全面转向 **Piecewise（分段）捕图范式**：

1. **按分割点切图（Graph Splitting）**：
   - 在模型计算图捕获阶段，系统将 `Unified Attention`（以及少数动态路由边界）标记为**显式切分点（Splitting Op）**；
   - 整网因此被切成一串首尾相连的静态子图（`Segment A`：Norm + QKV + RoPE → *动态 Attention* → `Segment B`：O-proj + AllReduce + Norm + FFN/MoE → 下一层……）；
2. **按档位预捕获（Bucket Capture）与 Padding 重放**：
   - 引擎启动热身期，只需对一组离散的 `T` 档位（例如 `1, 2, 4, 8, 16, 24, 32, 48, 64, 128, 256, 512...`）提前把所有静态子图捕获进 CUDA Graph / ACL Graph 缓存；
   - 线上真实跑到某一步（哪怕是 **64 条 Decode + 1 个 180 token 的 Chunked Prefill = 244 tokens** 的复杂混批！），ModelRunner 只需把输入张量轻微 Padding 到最近档位 `256`，然后**静态子图直接零开销整图重放，仅在 Attention 切分点动态读取本步 `AttentionMetadata` 调起 FlashAttention / FlashInfer / 昇腾 FIA**！
3. **收益**：不仅纯 Decode 享受零 Launch 气泡，连 **Chunked Prefill 混批与投机解码验证** 也能让 95% 以上的计算全部跑在静态图里！

## 3. NVIDIA 与昇腾双生态在编译与融合上的哲学分岔

虽然两端都走向了 Piecewise 分段图，但底层硬件特性决定了它们在“图内算子融合”上走出了两条截然不同的工程路径：

### 3.1 NVIDIA / vLLM：`torch.compile` + Functional IR 自动模式融合

- **TorchDynamo** 在模型加载期把 PyTorch 模型追踪为纯函数 FX 图，并在切分点处拆段；
- **vLLM Functional IR Custom Passes** 自动扫描相邻小算子并做跨边界融合——最典型的如把通信后的 **`AllReduce + Residual Add + RMSNorm + FP8 Dynamic Quant`** 自动替换成一个极速融合核，一举砍掉多趟 HBM 中间读写；
- **TorchInductor** 为剩余逐元素与归约操作即时生成融合 **Triton 内核**，再整体封装进 Piecewise CUDA Graph。

### 3.2 昇腾 / vllm-ascend：超级融合大算子 + `AscendForwardContext` + ACL Graph

- 达芬奇 NPU 架构物理分离了 **Cube（矩阵单元）** 与 **Vector（向量单元）**，且对高频碎核派发更加敏感；
- 因此 `vllm-ascend` 不过度依赖碎片化小核自动拼接，而是优先调用 CANN 深度手工调优的**粗粒度超级融合大算子**——例如把整个 Attention + 量化 + Mask 打包的 **`npu_fused_infer_attention_score`（FIA）**、把 MLA 预处理打包的 **`npu_mla_prolog`**、以及把矩阵乘与集合通信在核内切块流水的 **MC2 大算子（`npu_mm_all_reduce_base`）**；
- 再通过 **`AscendForwardContext`** 显式把动态元数据、MoE 通信模式与多流状态透传给每一层，并用 **ACL Graph** 分段捕获/重放压低 Host 派发开销。

## 4. 承上启下：通往第七卷《推理核心算子与硬件后端》的接口契约

走到这里，第六卷《推理系统与优化》全部 10 篇正式收官！回头看整张系统图景：

- **框架骨架、异步调度与 Piecewise 图执行**，已经把 Python、CPU、调度气泡和内存碎片全部挤干；
- **调度器、Paged KV、并行编排、量化与投机解码**，则把每一个计算需求精确翻译成了一份清晰的**算子输入契约**（如 `BlockTable`、`SlotMapping`、重排后的量化权重、路由索引、通信组）；
- 剩下的决定最终端到端极限速度的，就是这些契约落到 GPU / NPU 上之后，**到底由哪几大核心算子族来执行、NVIDIA（CUDA/Triton/FlashInfer）与昇腾（CANN/MC2/AscendC）又各自是如何映射实现的**。

下一卷[推理核心算子与硬件后端：算子全景、后端分发与双栈融合范式](/learn/inference/operator-dispatch-and-fusion)将对照 `vllm` 与 `vllm-ascend` 真实源码，逐族解剖从 `CustomOp` 分发、逐元素融合、量化 GEMM、Paged/FIA、MLA/稀疏/GDN、MoE 全链路到通信融合与采样验证的全部核心算子！

## 参考与修订

- [vLLM V1 Architecture & Piecewise CUDA Graph](https://blog.vllm.ai/2025/01/27/v1-engine-release.html)
- [vLLM `torch.compile` Integration Design](https://docs.vllm.ai/en/latest/design/torch_compile/)
- [vllm-project/vllm-ascend ACL Graph & Forward Context](https://github.com/vllm-project/vllm-ascend)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：拆解 Piecewise CUDA Graph / ACL Graph 分段捕图机制、双生态编译与融合哲学分岔，并建立通往第七卷算子层的清晰契约，配双主题架构图 `sys-graph-compile` |
