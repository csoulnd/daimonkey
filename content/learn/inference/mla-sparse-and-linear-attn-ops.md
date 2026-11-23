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

如果说上一篇的 FlashAttention / FlashInfer / FIA 覆盖了传统 MHA/GQA 架构，那么本篇则直奔 **2026 前沿主力模型（DeepSeek-V4/V4.1-Flash、GLM-5.3-Flash、Qwen3.8-Flash-Next、混元 HY4）** 最核心的三类新型序列算子：**MLA、动态稀疏索引（DSA / SFA）以及线性注意力 / SSM（GDN）**，外加长上下文 Context Parallel 跨卡归约核。

先看三大前沿序列算子族的双栈映射全景图：

```learn-diagram
op-modern-seq-svg
```

## 1. MLA（Multi-head Latent Attention）算子双形态

第三卷和第五卷我们已经从数学和 Roofline 上证明了 MLA 的威力：每层只缓存极窄的压缩潜向量 `c_KV` + 解耦位置向量 `k_R`，但要在硬件上真正跑出极限吞吐，算子实现必须按阶段裂变成**两条完全不同的执行路径**：

### 1.1 Prefill 路径：显式展开走标准 FlashAttention

- Prefill 阶段计算密集、显存读写次要；如果强行用吸收态把头维扩大到 `d_c = 512`，`Q · c_KVᵀ` 的 FLOPs 反而会比标准 `d_h = 128` 暴涨数倍；
- 因此 Prefill 路径直接用 `W_UK` / `W_UV` 把潜向量显式展开成标准 `K, V` 送入常规高速 FlashAttention / FIA，同时通过 **`concat_and_cache_mla`** 把压缩后的 `[c_KV, k_R]` 写入 Paged KV 池。

### 1.2 Decode 路径：矩阵吸收态专用核（FlashMLA vs `npu_mla_prolog`）

- Decode 阶段完全受限于 KV 带宽！算子把 `W_UK` 提前吸收进 Query（`q_absorbed = q_nope · W_UK`），于是**完全不需要还原庞大的 `K/V`**，直接让所有 Query 头共享读取同一份极窄的 `c_KV` 潜向量，把 Attention Decode 算术强度从 GQA 的 `8` 猛拉到 **`64–128 FLOPs/Byte`**！
- **双栈真实后端**：
  - **`vllm`（CUDA）**：`vllm/v1/attention/backends/mla/` 路由至 **`FlashMLA`**（针对 Hopper 架构手调的静态负载均衡 Split-K 核，原生支持 Paged 与 FP8/FP4 潜向量 KV）或 **`flashinfer_mla`**；
  - **`vllm-ascend`（CANN）**：`vllm_ascend/attention/mla_v1.py` 走昇腾特有的两段超级融合大算子——先由 **`npu_mla_prolog`** 一次性融合完成 Query/KV 投影、RoPE、矩阵吸收准备与量化，再由 **`npu_multi_head_latent_attention`** 全速完成压缩潜向量注意力计算。

## 2. 动态稀疏索引与稀疏块注意力（DSA / SFA / CSA2）

面向 DeepSeek-V4（DSA/CSA2）、GLM-5.3（DSA+IndexShare）与混元 HY4（Gated DSA）等 1M 上下文稀疏模型，Attention 后端裂变成严格衔接的两阶段核函数：

1. **Stage 1：轻量索引打分与 Top-K 筛选核（Lightning Indexer）**：
   - 把极低维的查询索引头与全量历史索引页做低精度（FP8 / INT8）快速点积打分，并按物理 Block 粒度选出得分最高的 `Top-K` 页号（如固定 `2048` token 对应的块）；
   - 在跨层复用层（如 `IndexShare` / `CSA2 Reuse`），直接跳过该核，复用 `ForwardContext` 缓存的索引张量！
2. **Stage 2：稀疏物理块精算核（Sparse FlashAttention）**：
   - 不再顺序遍历请求 `BlockTable` 里的全部物理页，而是只根据 Stage 1 产出的动态索引列表，把命中的 `Top-K` 物理页搬入片上做精确 MLA / Attention 计算——无论总上下文是 64K 还是 1M，核心计算与 HBM 读带宽被彻底常数封顶！
- **双栈真实后端**：
  - **`vllm`（CUDA）**：`flashinfer_mla_sparse` / `flashattn_mla_sparse`；
  - **`vllm-ascend`（CANN + AscendC）**：`vllm_ascend/attention/sfa_v1.py`，组合调用 `npu_lightning_indexer`（以及 `csrc/` 自定义量化索引核 `quant_lightning_indexer_v2`）+ **`npu_sparse_flash_attention`**。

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

承接第六卷《长上下文推理服务》，当单条 1M 序列通过 PCP/DCP 切分到多卡并行算 Attention 时，底层（如 `vllm_ascend/attention/context_parallel/` 下的 `mla_cp.py` / `sfa_cp.py` / `dsa_cp.py`）只需在标准核输出之上增加一个极轻的 **跨卡 Online Softmax LSE 合并核**——利用各卡传回的 `(O_i, LSE_i)` 一步精确还原全局注意力结果，让 MLA、稀疏与标准 Attention 全部无痛接入 1M 多卡并行！

攻克完所有序列混合算子后，下一篇我们拆解 2026 百亿/万亿旗舰模型里最复杂、也最容易藏性能坑的算子流水线——[MoE 全链路算子：路由、重排、Grouped GEMM 与 EP 分发](/learn/inference/moe-execution-and-grouped-gemm)。

## 参考与修订

- [DeepSeek-AI: FlashMLA — Efficient MLA Decoding Kernels](https://github.com/deepseek-ai/FlashMLA)
- [vLLM MLA & Mamba/GDN Attention Backends](https://github.com/vllm-project/vllm/tree/main/vllm/v1/attention/backends/mla)
- [vllm-ascend MLA / SFA / Context Parallel & csrc Kernels](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/attention)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：对照 vLLM 与 vllm-ascend 拆解 MLA 双形态（FlashMLA / `npu_mla_prolog`）、动态稀疏索引（Lightning Indexer / SFA）、GDN 线性状态（Chunkwise / Recurrent）与 CP LSE 归约核，配双主题架构图 `op-modern-seq-svg` |
