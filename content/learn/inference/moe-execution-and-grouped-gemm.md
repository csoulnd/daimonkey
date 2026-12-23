---
title: "MoE 全链路算子：路由、重排、Grouped GEMM 与 EP 分发"
type: guide
domain: inference
status: active
one_liner: "按五段式流水拆解 MoE 路由、块对齐重排、Grouped GEMM、共享专家与 EP 分发核。"
prereq: [mla-sparse-and-linear-attn-ops]
related: []
sources:

  - https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers/fused_moe
  - https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/ops/fused_moe
  - https://github.com/deepseek-ai/DeepEP
version: "v0.1"
---

# MoE 全链路算子：路由、重排、Grouped GEMM 与 EP 分发

在第四卷我们看到，2026 年几乎所有主力旗舰与 Flash 模型（DeepSeek-V4、GLM-5.3、Qwen3.8-Next、HY4、MiniMax-M3）都已经全面 MoE 化。很多人提起 MoE 算子只想到 `Grouped MatMul`，但在真实生产框架（`vllm/model_executor/layers/fused_moe/` 与 `vllm_ascend/ops/fused_moe/`）中，**Grouped GEMM 只是整条五段式执行流水线的第 ④ 步**——前后的重排对齐与跨卡 EP 分发/聚合，往往才是真正拉垮尾延迟的幕后黑手！

先看生产级 MoE 五段式全链路算子架构与双栈映射图：

```learn-diagram
op-moe-pipeline-svg
```

## 1. 为什么不能写一个 `for` 循环逐个专家算 GEMM？

假设模型有 `E = 256` 个路由专家，本步批次有 `T = 128` 个 token（Top-8 路由，共产生 `1024` 次专家命中，平均每个专家仅分到 **4 个 token**）：

- 如果按朴素写法写一个 Python/CUDA `for e in range(256)` 逐个挑出属于专家 `e` 的 token 做小矩阵乘，会瞬间发出 **512 次零碎 Kernel Launch**，每一次 Launch 都在算一个微小的 `[4, D]` 矩阵，GPU/NPU 算力利用率会直接跌穿 5%！
- 生产框架的解法是**五段式批量流水线**，把 256 个专家打包成一次统一执行。

## 2. 逐段拆解生产级 MoE 五大核心算子

### 第 ① 段：门控路由核（Gating & Top-K）

- 计算每个 token 对 `E` 个专家的路由分数，执行 `Softmax`（或 DeepSeek 路线的 `Sigmoid + Bias` 组限流路由），选出得分最高的 `Top-k` 专家编号 `topk_ids` 与归一化权重 `topk_weights`；
- **精度检查**：相邻候选分数接近时，微小扰动也可能改变入选集合。先比较路由 logits 和所选专家，再决定打分精度。
- **昇腾融合核**：`npu_moe_gating_top_k` / `npu_moe_gating_top_k_softmax` 一次性完成打分、组限流与 Top-K 筛选。

### 一行输入为什么变成八条分派？ {#operator-case}

[M2.5 配置](https://huggingface.co/MiniMaxAI/MiniMax-M2.5/blob/main/config.json)指定 256 个专家、每 token 选 8 个，打分函数为 Sigmoid。[vLLM v0.30.0](https://github.com/vllm-project/vllm/blob/v0.30.0/vllm/model_executor/models/minimax_m2.py#L88-L122) 用 GateLinear 产生路由 logits，交给 FusedMoEFactory 构造的专家模块。

单个 token 形成 8 条逻辑分派。2048 行混批产生 `2048 × 8 = 16384` 条，均摊每专家 64 行。实际用各专家收到的行数分组计算，再按原 token 加权合并。检查负载时并排看最大行数和均值。若某专家有 160 行，峰均比是 2.5，不能据此直接推断慢了 2.5 倍。

### 第 ② 段：Token 重排与块对齐核（Permute & Block Align）

这是 MoE 性能最容易被忽略的关键一环：

- 原本属于同一专家的 token 散落在输入批次的各行里。重排核按目标 `expert_id` 把所有命中的 token 拷贝聚合到连续内存段，并产出每个专家的起始偏移量（`group_list` / `expert_offsets`）；
- **为什么还要做 Block Align（块对齐填充）？** GPU Tensor Core（如 Triton `fused_moe`）要求每个专家的 M 维按 Tile 块大小（如 `block_size_m = 16/64`）对齐，否则一块 Tile 会跨两个不同专家的权重！因此 vLLM 专门设计了 **`moe_align_block_size`**（及分布式版 `fused_globalize_align_block_size`）做极速计数排序与填充；昇腾侧则由 **`npu_moe_init_routing_v2`** 一步完成路由索引重排、Token 展开与分组偏移统计（并可顺带完成激活量化）。

### 第 ③ 段：EP 跨卡分发核（All-to-All Dispatch）

开启大规模专家并行（EP）时，目标专家权重分布在几十张不同的 GPU/NPU 上：

- **低精度先量化再通信**：为了把跨卡 All-to-All 带宽直接砍半，现代实现普遍在发包前先将 token 激活量化为 **FP8 / INT8**，连同缩放因子一起发送！
- **双栈王牌内核**：
  - **NVIDIA / `vllm`**：集成 **`DeepEP`**——拆分为两个极端特化模式：**`high_throughput`（大批量 Prefill 吃满 NVLink + RDMA 带宽）** 与 **`low_latency`（小批量 Decode 纯 RDMA 异步零等待，微秒级延迟）**；
  - **昇腾 / `vllm-ascend`**：位于 `moe_comm_method.py` 与 `token_dispatcher.py`，调用 CANN **MC2 融合分发大算子 `npu_moe_distribute_dispatch`**（`MoeDistributeDispatchV2`），把路由重排、量化与 HCCS/RDMA 跨卡发送融合在一起。

### 第 ④ 段：Grouped GEMM + 融合激活 + 并行共享专家

把属于本卡的所有活跃专家打包进**单次 Kernel Launch**：

- **Grouped GEMM 1（Gate + Up 合并投影）**：按 `group_list` 一次性并发算完本卡所有专家的上投影，每个专家的输入行数 `M_e` 可以各不相同；
- **专家内融合激活**：立刻执行 `SwiGLU + Quant`（如 `silu_and_mul` / `AscendSwigluOAIAndMul`）；
- **Grouped GEMM 2（Down 投影）**：将中间特征投回隐藏维 `D`；
- **并行 Shared Expert 旁路**：因为共享专家完全不依赖路由和跨卡 Dispatch，框架（如 `vllm_ascend/ops/fused_moe/moe_mlp.py`）把共享专家的稠密 GEMM 放到独立计算流上，专门用来掩盖第 ③ 段 Dispatch 或第 ⑤ 段 Combine 的通信耗时！
- **双栈计算核**：`vllm` 路由至 Triton `fused_moe`、**CUTLASS Grouped GEMM** 或 **DeepGEMM（Block-wise FP8 Grouped GEMM）**；`vllm-ascend` 调用 **`npu_grouped_matmul`**（原生支持 W8A8 / W4A8 量化与 NZ 布局）。

### 第 ⑤ 段：EP 聚合与加权还原核（Combine & Unpermute）

- 通过 All-to-All Combine（`DeepEP` / `npu_moe_distribute_combine`）把各专家算完的结果发回原 token 所属卡；
- 最后由 Unpermute 还原核（如昇腾 `npu_moe_finalize_routing`）按第 ① 段算出的 `topk_weights` 把同一 token 命中的 `k` 个专家输出做加权求和，加上共享专家输出，交回残差主干。

## 3. 架构演进启示：为什么 vLLM 要做 `FusedMoEModularKernel`？

早期框架把“量化 + 通信 + Grouped GEMM”硬编码在一个巨无霸函数里，每多一种通信库（NVLink / DeepEP / FlashInfer）或每多一种量化格式（FP8 / NVFP4 / Marlin）就要做笛卡尔积式代码复制。

vLLM 最新重构出的 **`FusedMoEModularKernel`** 干净地将 MoE 执行切为两大正交插件接口：

- **`FusedMoEPrepareAndFinalizeModular`**：只管前后的量化准备、重排与跨卡 All-to-All 分发/聚合；
- **`FusedMoEExpertsModular`**：只管本卡内的 Grouped GEMM + 激活计算。

任意新通信后端与任意新量化矩阵乘核从此可以自由拼装组合！

走完了整层模型最重的 MoE 五段流水线，还剩首尾两端决定扩展率与最后 1 毫秒延迟的压轴算子族——[通信融合原语与采样 / 投机验证算子](/learn/inference/comm-and-sampling-ops)。

## 参考资料
- [vLLM FusedMoE Modular Kernel Architecture](https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers/fused_moe)
- [vllm-ascend FusedMoE & MC2 Dispatch/Combine](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/ops/fused_moe)
- [DeepSeek-AI: DeepEP Communication Library](https://github.com/deepseek-ai/DeepEP)
