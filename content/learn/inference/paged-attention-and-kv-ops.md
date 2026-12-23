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
  - VA 普通注意力的写入路径可通过 DeviceOperator.reshape_and_cache 把 K/V 与槽号交给设备实现，具体算子受设备和缓存格式影响。

### 每个 rank 只写 62 KiB，为什么还要读 496 MiB？ {#execution-case}

假设 TP=4 均分 8 个 KV 头，头维 128，BF16 每元素 2 B。每个 rank 每层新增 K、V 共 `2 × 2 × 128 × 2 = 1024 B`。输入占满 512 页，每页 16 个位置。首个输出送回模型时，零基位置 8192 进入逻辑页 512，偏移 0。

假设某层本地块表中，逻辑页 511、512 分别映射到物理页 37、9。位置 8191 写在槽 `37 × 16 + 15 = 607`，下一个槽却是 `9 × 16 = 144`。写入按槽号，读取按逻辑页顺序查表。

这一轮每个 rank 跨 62 层只新增 62 KiB，但全注意力仍要访问 8192 × 62 KiB = 496 MiB 的历史 KV（按每个元素读一次计）。当前新位置的读取另计。若切换内核后更快，却从跨页处开始输出不同，先做[跨页对照](/learn/inference/accuracy-eval-methods#execution-case)。

## 2. 分页寻址与分块注意力怎样配合？ {#2-微架构直觉专栏为什么-flashattention-与-pagedattention-早已合二为一}

分页描述 K/V 放在哪里，FlashAttention 描述怎样分块计算。一个后端可以同时支持两者，也可以用独立的分页解码算子。

### 2.1 FlashAttention 的本质：Online Softmax 分块不落盘

以 1 个请求、64 个查询头、8192 个位置为例。若为每个头完整保存 BF16 分数矩阵，仅这一项就是 64 × 8192² × 2 B = 8 GiB。分块计算可以避免完整矩阵落盘。

- 固定当前一块查询 `Q_i` 在片上高速缓存中，**循环逐块搬入历史 `K_j, V_j`**；
- 在片上算出局部打分 `S_ij = Q_i · K_jᵀ` 后，不写回 HBM，而是用 **Online Softmax** 技巧维护两个极小的片上标量——**当前最大值 `m_i`** 与 **指数归一化分母 `l_i`**；
- 每来一个新块 `j`，只需按 `exp(m_old - m_new)` 在片上等比例修正之前的局部输出 `O_i` 并累加新块贡献！全过程 **HBM 访存量从 `O(S²)` 暴降至 `O(S)`**，彻底消除 `S×S` 显存尖峰。

### 2.2 为什么 Paged 寻址天然长在 FlashAttention 身上？

计算 tile 与物理页不必同宽。跨页时，即便逻辑位置相邻，下一次读取也可能跳到另一段内存。

- 连续内存版只是用 `base_ptr + j * stride` 算第 `j` 块的地址；
- **分页版**先根据逻辑位置确定页号、页内偏移，再查物理块表。分页管理地址，FlashAttention 分块累积注意力结果。计算块与物理页可能大小不同，内核还要处理跨页、尾块掩码和具体布局。
### 地址跳了，为什么注意力结果不变？ {#page-map-topic}

把 9 个已写入位置当作一次带因果掩码的回放。换表时同步搬移模拟 KV。只改指针却不搬数据会读错。槽号按一层的逻辑缓存定义，不代表实际字节地址。

## 3. Decode 阶段的并行度危机：Split-K（Flash-Decoding）

低并发 Decode 的查询行少，单按查询分工可能不够。可把同一头的历史分成若干段，让多个计算单元协作。

- 在上图选 q=4。若按页切分，第一段有 4 项，第二段仅 1 项。等分数下段均值是 1.5 和 4，按 4∶1 合并才得到 2。
- 一般分数需要[按 LSE 合并](/learn/inference/long-context-serving#dcp-merge)。这里是单设备的 Split-K，额外归并也有代价。切段方式是教学假设，不推断 FIA 内部如何分工。

## 4. 双生态 Attention 后端源码对照：`FlashAttn / FlashInfer` vs 昇腾 `FIA`

| 维度 | `vllm`（CUDA 多后端插件体系） | `vllm-ascend`（昇腾一体化超级核） |
|---|---|---|
| **代码入口** | `vllm/v1/attention/backends/`（`flash_attn`、`flashinfer`、`triton_attn`） | `vllm_ascend/attention/attention_v1.py` |
| **典型入口** | FA / FlashInfer 等 | FIA 或独立 Paged Attention（PA） |
| **读取依据** | 按后端契约提供序列元数据 | FIA 的缓存分支也接收块表与 KV 有效长度 |

### 有页表就一定走 PA 吗？ {#fia-path}

VA cf80a9ee，限定 AscendAttentionBackendImpl 的普通非空、非扩散请求。简化流程如下，排除 C8 和 MLA 专用实现。

```text
forward_impl → DecodeOnly 且没有滑窗？
  否 → forward_fused_infer_attention
  是 → using_paged_attention(query.shape[0], …)
       命中 → forward_paged_attention
       其余 → forward_fused_infer_attention
```

该检查先排除投机配置和不支持 PA 的设备。之后 head_size=512 有特殊路径，其他头维要求 FULL_DECODE_ONLY 且本次 query 行数命中 pa_shape_list。FIA 在 DecodeOnly 下仍使用缓存视图、block_tables 和 seq_lens_list。是否分页与选中哪个调用要分开看。
<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/attention_v1.py#L1399-L1438">VA · 分派入口</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/utils.py#L334-L351">VA · PA 判定</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/device/utils.py#L20-L22">VA · 特殊头维常量</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/attention_v1.py#L944-L988">VA · FIA 元数据</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/attention_v1.py#L1321-L1356">VA · 写入</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/block_table/compute_slot_mappings.py#L90-L117">VA · 槽号与无效位置</a></li></ul></details>\n\n接下来对照[MLA、稀疏与线性注意力算子](/learn/inference/mla-sparse-and-linear-attn-ops)。

## 参考资料
- [Dao et al., FlashAttention / FlashAttention-2](https://arxiv.org/abs/2307.08691)
- [vLLM V1 Attention Backends (`vllm/v1/attention/backends/`)](https://github.com/vllm-project/vllm/tree/main/vllm/v1/attention/backends)
- [vllm-ascend Attention & FIA Integration](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/attention)
