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

- 若每个活跃专家单独做两次投影，主机可能提交大量小任务。平均 4 行并不能说明每个专家都有 4 行。
- 将相同专家的任务排在一起，Grouped GEMM 便可以让不同长度的矩阵乘共享一个调用入口。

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
- **Block Align**：有些实现为每位专家独立补齐行索引，避免一个计算块混入两套权重。有些按变长分段传参，或用掩码处理尾块。索引中的占位符也不一定对应实际分配的激活行。
### 同样 16 条任务，为什么一份排布需要 24 行？ {#expert-rows-topic}

固定 8 个 token、4 个本地专家、Top-2，不丢任务。每个字母代表原 token，两位编号表示两个不同的专家。按专家重排后仍须保留回到原 token 的映射。

### 第 ③ 段：EP 跨卡分发核（All-to-All Dispatch）

开启大规模专家并行（EP）时，目标专家权重分布在几十张不同的 GPU/NPU 上：

- **低精度通信**：将 BF16 激活转为 INT8 可使激活本体的字节数减半。实际传输还包括 scale、路由信息和填充，量化本身也有成本。
- **双栈王牌内核**：
  - **NVIDIA / `vllm`**：集成 **`DeepEP`**——拆分为两个极端特化模式：**`high_throughput`（大批量 Prefill 吃满 NVLink + RDMA 带宽）** 与 **`low_latency`（小批量 Decode 纯 RDMA 异步零等待，微秒级延迟）**；
  - **昇腾 / `vllm-ascend`**：位于 `moe_comm_method.py` 与 `token_dispatcher.py`，调用 CANN **MC2 融合分发大算子 `npu_moe_distribute_dispatch`**（`MoeDistributeDispatchV2`），把路由重排、量化与 HCCS/RDMA 跨卡发送融合在一起。

### 第 ④ 段：Grouped GEMM + 融合激活 + 并行共享专家

把属于本卡的任务按专家分组。下面是逻辑阶段，实际启动次数取决于实现与融合路径。

- **Grouped GEMM 1（Gate + Up 合并投影）**：按 `group_list` 一次性并发算完本卡所有专家的上投影，每个专家的输入行数 `M_e` 可以各不相同；
- **专家内融合激活**：立刻执行 `SwiGLU + Quant`（如 `silu_and_mul` / `AscendSwigluOAIAndMul`）；
- **Grouped GEMM 2（Down 投影）**：将中间特征投回隐藏维 `D`；
- **共享专家**：不依赖路由选择时可与部分通信重叠。实际重叠还取决于流依赖、可用计算资源与调度方式。
- **双栈计算核**：可见 Triton、CUTLASS 或 DeepGEMM 等实现，Ascend 的一条实际路径见下方。

### 第 ⑤ 段：EP 聚合与加权还原核（Combine & Unpermute）

- 通过 All-to-All Combine（`DeepEP` / `npu_moe_distribute_combine`）把各专家算完的结果发回原 token 所属卡；
- 最后由 Unpermute 还原核（如昇腾 `npu_moe_finalize_routing`）按第 ① 段算出的 `topk_weights` 把同一 token 命中的 `k` 个专家输出做加权求和，加上共享专家输出，交回残差主干。

## 3. 架构演进启示：为什么 vLLM 要做 `FusedMoEModularKernel`？

早期框架把“量化 + 通信 + Grouped GEMM”硬编码在一个巨无霸函数里，每多一种通信库（NVLink / DeepEP / FlashInfer）或每多一种量化格式（FP8 / NVFP4 / Marlin）就要做笛卡尔积式代码复制。

在 vLLM 的模块化设计中，可以把两个职责分开理解。

- **`FusedMoEPrepareAndFinalizeModular`**：只管前后的量化准备、重排与跨卡 All-to-All 分发/聚合；
- **`FusedMoEExpertsModular`**：只管本卡内的 Grouped GEMM + 激活计算。

组合时仍需核对分组描述、数据布局、量化格式和通信后端契约。

### group_list 里的 12 是行数还是结束位置？ {#gmm-source}

VA cf80a9ee 的一条 AllGather 路径用 npu_moe_init_routing 获取重排后的激活、原行映射和各专家计数。这里 group_list_type=1 表示 Count。另看动态 INT8 的分步实现，两个投影都向 npu_grouped_matmul 传入分组数据及类型。以下是接口语义简写，不代表所有后端都执行同一串内核。

```text
Dispatch → sorted rows + group_list + type
GMM1 → 门控激活与量化 → GMM2
Combine → 按原行映射还原
```

偏斜例中 E1 的 Count 是 5，累计结束位置却是 12。起点来自前一项 7，有效范围为 [7,12)。两种描述都不能单独证明硬件执行了多少个补齐行。该版本的 MC2 单测还分别覆盖了 W4A8 按通道权重的计数分支和分组权重的累计分支，需配合具体配置解读。
<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/fused_moe/token_dispatcher.py#L421-L440">VA · 重排与计数输出</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/methods/w8a8/w8a8_dynamic.py#L540-L581">VA · 两次 GMM 的分组参数</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/tests/ut/ops/test_token_dispatcher.py#L291-L330">VA · MC2 两种分组描述的测试条件</a></li></ul></details>\n\n再看[通信与采样](/learn/inference/comm-and-sampling-ops)，区分本地计算与跨卡搬运。

## 参考资料
- [vLLM FusedMoE Modular Kernel Architecture](https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers/fused_moe)
- [vllm-ascend FusedMoE & MC2 Dispatch/Combine](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/ops/fused_moe)
- [DeepSeek-AI: DeepEP Communication Library](https://github.com/deepseek-ai/DeepEP)
