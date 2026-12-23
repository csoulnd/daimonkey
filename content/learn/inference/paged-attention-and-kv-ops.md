---
title: "KV 写入与标准 Attention 后端（FA / FlashInfer / FIA）"
type: guide
domain: inference
status: active
one_liner: "拆解 KV 写页、Online Softmax 分块、Split-K 与 FA/FlashInfer/FIA 后端。"
prereq: [dense-and-quantized-gemm]
related: []
sources:

  - https://arxiv.org/abs/2205.14135
  - https://arxiv.org/abs/2307.08691
  - https://github.com/vllm-project/vllm/tree/main/vllm/v1/attention/backends
  - https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/attention
version: "v0.1"
---

# KV 写入与标准 Attention 后端（FA / FlashInfer / FIA）

第六卷我们学过，调度器与内存管理器每步都会通过 `ForwardContext` 递给模型两份核心元数据：**`slot_mapping`**（新 token 该写进哪几个物理 KV 槽位）与 **`block_tables`**（每个请求的历史 KV 散落在哪些物理页里）。

真正把这两份元数据落成高效硬件计算的，是 **KV 写入核** 与 **多态 Attention 后端**。先看从写入到分块计算与双栈后端的完整链路图：

```learn-diagram
op-paged-attn-svg
```

## 1. 第一步：KV 散列写入算子（`reshape_and_cache`）

QKV 线性层刚算完当前批次的 `K`、`V`（形状 `[T, n_kv, d_h]`），它们在显存里是连续排列的，但物理 KV Pool 却是按 PagedAttention 切散的块（典型布局如 `[num_blocks, block_size, n_kv, d_h]`，或针对向量化访存重排后的块布局）：

- **算子职责**：以极低延迟按 `slot_mapping[t]` 算出对应的 `(block_idx = slot // block_size, block_offset = slot % block_size)`，并发把每个新 token 的 K/V 精准散列写入目标物理页；
- **可选的 KV 量化**可与写入融合。具体格式、缩放方向和是否另起内核取决于后端。
- **双栈真实映射**：
  - `vllm`（CUDA）：`csrc/cache_kernels.cu` → **`reshape_and_cache_flash`**；
  - `vllm-ascend`（CANN）：`torch_npu._npu_reshape_and_cache`。

### 每个 rank 只写 62 KiB，为什么还要读 496 MiB？ {#execution-case}

假设 TP=4 均分 8 个 KV 头，头维 128，BF16 每元素 2 B。每个 rank 每层新增 K、V 共 `2 × 2 × 128 × 2 = 1024 B`。输入占满 512 页，每页 16 个位置。首个输出送回模型时，零基位置 8192 进入逻辑页 512，偏移 0。

假设某层本地块表中，逻辑页 511、512 分别映射到物理页 37、9。位置 8191 写在槽 `37 × 16 + 15 = 607`，下一个槽却是 `9 × 16 = 144`。写入按槽号，读取按逻辑页顺序查表。

这一轮每个 rank 跨 62 层只新增 62 KiB，但全注意力仍要访问 8192 × 62 KiB = 496 MiB 的历史 KV（按每个元素读一次计）。当前新位置的读取另计。若切换内核后更快，却从跨页处开始输出不同，先做[跨页对照](/learn/inference/accuracy-eval-methods#execution-case)。

## 2. 微架构直觉专栏：为什么 FlashAttention 与 PagedAttention 早已合二为一？

很多停留在 2023 年认知的资料仍把 “FlashAttention（Prefill 用）” 和 “PagedAttention（Decode 用）” 当成两套截然不同的算子——但在今天的 **vLLM V1** 和 **CANN** 里，它们早已彻底融为一体！

### 2.1 FlashAttention 的本质：Online Softmax 分块不落盘

第五卷我们算过，朴素 Attention 在 `S=8192` 时单层 `Q·Kᵀ` 矩阵就要吞掉 **8.00 GB HBM**。FlashAttention 的核心突破极其优雅：

- 固定当前一块查询 `Q_i` 在片上高速缓存中，**循环逐块搬入历史 `K_j, V_j`**；
- 在片上算出局部打分 `S_ij = Q_i · K_jᵀ` 后，不写回 HBM，而是用 **Online Softmax** 技巧维护两个极小的片上标量——**当前最大值 `m_i`** 与 **指数归一化分母 `l_i`**；
- 每来一个新块 `j`，只需按 `exp(m_old - m_new)` 在片上等比例修正之前的局部输出 `O_i` 并累加新块贡献！全过程 **HBM 访存量从 `O(S²)` 暴降至 `O(S)`**，彻底消除 `S×S` 显存尖峰。

### 2.2 为什么 Paged 寻址天然长在 FlashAttention 身上？

仔细看上面那个外/内循环：**FlashAttention 本来就是按固定大小 `B_c` 一块一块去 HBM 读 `K_j, V_j` 的！**

- 连续内存版只是用 `base_ptr + j * stride` 算第 `j` 块的地址；
- **分页版**先根据逻辑位置确定页号、页内偏移，再查物理块表。分页管理地址，FlashAttention 分块累积注意力结果。计算块与物理页可能大小不同，内核还要处理跨页、尾块掩码和具体布局。

## 3. Decode 阶段的并行度危机：Split-K（Flash-Decoding）

Prefill 阶段有成千上万个 Query token，按 `(Batch, Head, Q_block)` 并行可以轻松喂满几百个 SM / AI Core。但到了低并发 Decode（比如 `B = 1, n_kv = 8`）：

- 全网总共只有区区 8 个独立的 KV 头工作块！如果每个块只派 1 个核心去顺序扫 128K 历史 KV，**芯片 90% 以上的核心都在围观摸鱼**，连 HBM 带宽都拉不满！
- **解法：Split-K（Flash-Decoding）**——把一条长序列的 KV 沿着长度 `S` 拆成 `K_split` 个并行分片，派给几十上百个空闲核心**同时并发扫描各自那一段物理块**，各自产出局部 `(O_s, LSE_s)`，最后再用 1 次极轻的规约核按 `LSE` 合并为精确全局输出——单请求长上下文 Decode 吞吐直接飙升数倍！

## 4. 双生态 Attention 后端源码对照：`FlashAttn / FlashInfer` vs 昇腾 `FIA`

| 维度 | `vllm`（CUDA 多后端插件体系） | `vllm-ascend`（昇腾一体化超级核） |
|---|---|---|
| **代码入口** | `vllm/v1/attention/backends/`（`flash_attn`、`flashinfer`、`triton_attn`） | `vllm_ascend/attention/attention_v1.py` |
| **核心执行算子** | **FA2 / FA3**（Hopper TMA 异步流水、变长混批主力）；**FlashInfer**（精于 Decode Split-K、动态 Plan 调度与 FP8 KV）；**Triton**（复杂 Mask 回退） | **`torch_npu.npu_fused_infer_attention_score`（FIA）** 单个超级融合大算子 |
| **编排特色** | 统一 `AttentionMetadata` 契约，按 GPU 代际、精度与混批特征动态选择最优后端 | 一个 FIA 通吃 Prefill / Decode / Chunked 混批 / Paged BlockTable / 反量化 KV，内部调优 Cube-Vector 流水，常配 `64/128` 大块对齐搬运 |

标准 MHA/GQA 后端已经彻底看透，但 2026 年的 DeepSeek-V4、Qwen3.8-Next、GLM-5.3 与 HY4 早已不止步于标准 GQA——下一篇[新型序列算子：MLA、稀疏索引与线性注意力（GDN）](/learn/inference/mla-sparse-and-linear-attn-ops)将直面最前沿的三类新型序列核！

## 参考资料
- [Dao et al., FlashAttention / FlashAttention-2](https://arxiv.org/abs/2307.08691)
- [vLLM V1 Attention Backends (`vllm/v1/attention/backends/`)](https://github.com/vllm-project/vllm/tree/main/vllm/v1/attention/backends)
- [vllm-ascend Attention & FIA Integration](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/attention)
