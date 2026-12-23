---
title: "新型序列算子：MLA、稀疏索引与线性注意力（GDN）"
type: guide
domain: inference
status: active
one_liner: "对照 vLLM 与昇腾，拆解 MLA、Lightning Indexer 稀疏、GDN 与 CP 算子。"
prereq: [paged-attention-and-kv-ops]
related: []
sources:

  - https://github.com/deepseek-ai/FlashMLA
  - https://github.com/vllm-project/vllm/tree/main/vllm/v1/attention/backends/mla
  - https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/attention
version: "v0.1"
---

# 新型序列算子：MLA、稀疏索引与线性注意力（GDN）

同一份 KV，为什么 Prefill 传给算子的是展开后的 K、V，Decode 却能让 K 和 V 指向同一份缓存？先沿张量走一遍，再看稀疏算子多出的索引输入。

图中列的是不同的实现选择。以实际后端和层类型为准。

```learn-diagram
op-modern-seq-svg
```

## 1. MLA（Multi-head Latent Attention）算子双形态

以 [DeepSeek-V2-Lite 配置](https://huggingface.co/deepseek-ai/DeepSeek-V2-Lite/blob/main/config.json) 为例。每层 16 个头，但每个位置只需一份共享的 512 维潜向量与 64 维位置键。下面取单请求、TP=1、BF16 KV、无前缀复用和投机，按 VA 的普通 MLA 路径推演。

### 1.1 Prefill 为什么展开 K、V？ {#11-prefill-路径显式展开走标准-flashattention}

一段新输入可以并行算多个 Query。每头把潜向量分别投影成 128 维内容键和 128 维 Value，打分时再加 64 维位置分量的点积。这样降低了每对位置的点积宽度，代价是展开和临时存储。
VA 这一支的 FIA 在 head_padding > 0 时拼接位置分量，否则可以单传 query_rope、key_rope。图里的 192 是逻辑宽度，不要求内存连续。

### 1.2 Decode 为什么能让 K、V 共用地址？ {#12-decode-路径矩阵吸收态专用核flashmla-vs-npu_mla_prolog}

把内容键投影移到 Query 一侧，点积就能直接读 512 维潜向量。位置分量仍单独参与打分。对同一批潜向量求加权和，再做线性 Value 投影，等价于先投影再求和。这样无需逐头展开历史 K、V。

VA 的普通 metadata builder 默认以 1 个查询位置为 Decode 阈值，启用投机时加上草稿数并检查不超过 16。短扩展是否按 Decode 处理还受 PCP 分区与 DCP 重算配置影响。外接 FlashMLA 提前分流，不能拿历史长度直接选核。

### 追踪一次缓存写入，下一步谁来读？ {#mla-layout-topic}
## 2. 稀疏算子拿到的是位置还是物理页？ {#2-动态稀疏索引与稀疏块注意力dsa-sfa-csa2}

这里切换到 VA 的 SFA 实现，上一例的 V2-Lite 没有这条索引分支。

1. **Indexer** 接收 hidden_states、查询特征和自己的 metadata。有运行时索引器时，即使关闭 compute_topk，仍可能调用它维护缓存。静态共享层没有运行时索引器，只取已有 topk_indices。
2. **Sparse Attention** 在有本地 Query 时接收本层查询、主 KV、topk_indices、注意力元数据及有效长度。索引约束参与计算的候选，不能当成已解析的物理页地址，复用它也不等于共享另一层的 KV。

例如两个候选位置可能落在同一页。仅凭候选数，推不出实际访存事务数，更不能忽略索引阶段的成本。

## 3. 线性注意力 / SSM 状态算子（GDN / Mamba）

对于 **Qwen3.8-Flash-Next（GDN 线性 + QSA 稀疏）** 与 **GLM-5.3-Flash（Linear + Sparse）**，线性注意力层彻底抛弃了随长度增长的 KV Cache，转而依赖两类全新算子：

- **短因果卷积核（`causal_conv1d`）**：在进入线性递推前执行局部时间窗卷积，推理核必须支持变长混批（`varlen`）并原地维护每条请求的定长卷积状态缓冲；
- **双模式线性递推核（Gated DeltaNet / Delta Rule）**：
  - **Prefill（Chunkwise Parallel）**：绝不能傻傻按时间步 `t = 1..S` 串行循环（那样会退化成极慢的标量访存！），而是将序列切成固定 Chunk（如 64 token），**块内改写成矩阵乘喂饱 Tensor Core / Cube，块间做状态传递**；
  - **Decode（Recurrent Step）**：每步只需把该请求的 `O(1)` 定长状态矩阵 `[n_h, d_k, d_v]` 搬进片上，做一次原地更新并产出当前输出向量。
- **双栈真实后端**：
  - **`vllm`（CUDA）**：`gdn_attn` 与 `vllm/model_executor/layers/mamba/`（`gdn/`、`ops/causal_conv1d.py`，底层大量依托 **FLA / Triton** 块并行与递归核）；
  - **`vllm-ascend`（CANN + AscendC）**：在 `csrc/` 提供针对昇腾 Vector/Cube 调优的 **`recurrent_gated_delta_rule`** 等自定义核。

## 4. 长上下文 Context Parallel（PCP / DCP）跨卡归约核

按位置切分历史时，还要处理查询分发、缓存归属和局部结果的[归一化合并](/learn/inference/long-context-serving#dcp-merge)。具体通信取决于后端。

### 在哪里核对算子边界？ {#mla-source}

以下简写 VA cf80a9ee 的不同分支，省略量化、图捕获和并行细节。若 runner 交来融合缓存 Tensor，按 kv_lora_rank 切出的两段是视图，无需复制。

```text
MLA metadata → split_decodes_and_prefills
  Prefill → FIA(Q, K, V) → head output
  Decode  → q_nope @ W_UK_T
          → FIA_v2(ql, latent, latent,
                   RoPE, block_table, lengths)
          → _v_up_proj → head output
SFA 另路 → Indexer 或 IndexCache
         → sparse attention(Q, KV, indices, meta)
```

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L498-L508">阈值</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L730-L746">短扩展和外接后端</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L1373-L1384">Q 分头与吸收</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L1908-L1936">Prefill FIA</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L3211-L3235">Decode 页表与位置分量</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L3281-L3287">FIA v2 与输出投影</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/mla_v1.py#L3760-L3774">融合缓存视图</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/sfa_v1.py#L2189-L2234">SFA 的索引与精算边界</a></li></ul></details>

下一篇看[MoE 全链路算子](/learn/inference/moe-execution-and-grouped-gemm)。

## 参考资料
- [DeepSeek-AI: FlashMLA — Efficient MLA Decoding Kernels](https://github.com/deepseek-ai/FlashMLA)
- [vLLM MLA & Mamba/GDN Attention Backends](https://github.com/vllm-project/vllm/tree/main/vllm/v1/attention/backends/mla)
- [vllm-ascend MLA / SFA / Context Parallel & csrc Kernels](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/attention)
