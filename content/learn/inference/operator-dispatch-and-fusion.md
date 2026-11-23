---
title: "算子全景、后端分发与双栈融合范式"
type: guide
domain: inference
status: active
one_liner: "对照 vLLM 与 vllm-ascend，建立六大推理算子族全景与双栈分发融合范式。"
prereq: [compilation-execution]
related: []
sources:

  - https://github.com/vllm-project/vllm
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 算子全景、后端分发与双栈融合范式

第六卷《推理系统与优化》一路拆到了 `Model Runner V2` 与 `Piecewise CUDA Graph / ACL Graph`——当框架调度气泡和内存碎片都被压干之后，推理最终跑多快，就完全取决于**落到 GPU 或 NPU 上的这组核心算子怎么执行**。

本卷《推理核心算子与硬件后端》不写枯燥的底层 PTX / AscendC 逐行汇编手册，而是紧贴 **`vllm`（V1/MRV2）** 与 **`vllm-ascend`（CANN / `csrc/`）** 的真实代码目录，从**张量契约、访存与融合动机、硬件内存排布以及双栈后端路由**四个视角，把现代 LLM 单次 Forward 中 100% 的耗时热点彻底打通。

先看整卷的统一算子分发与双栈对比全景图：

```learn-diagram
op-dispatch-svg
```

## 1. 一次现代 LLM Forward 的六大核心算子族

翻开 `vllm/model_executor/layers/` 与 `vllm_ascend/ops/`，你会发现生产级推理框架并不是零散核函数的堆砌，而是围绕 **六大算子族** 井然有序地组织起来的：

1. **逐元素、归一化与位置编码融合族**（`RMSNorm + Residual`、`SwiGLU`、`RoPE / mRoPE`）：FLOPs 占比不到 5%，却是 Decode 阶段消除小核 Launch 与 HBM 往返的必争之地；
2. **稠密与量化矩阵乘族**（`FP8` / `INT8` / `W4A16` / `FP4` Linear）：Prefill 拼峰值算力、Decode 拼权重带宽，占据全网最核心的矩阵计算份额；
3. **KV 写入与标准 Attention 后端族**（`reshape_and_cache` + `FlashAttention` / `FlashInfer` / 昇腾 `FIA`）：承接 PagedAttention BlockTable 与 Chunked Prefill 混批；
4. **新型序列混合算子族**（`MLA`、`Lightning Indexer` 动态稀疏、`GDN / Mamba` 线性状态与 `Context Parallel` 归约）：直接支撑 DeepSeek-V4、Qwen3.8、GLM-5.3 与混元 HY4 等 2026 主力底座；
5. **MoE 全链路算子族**（`Router → Permute/Align → EP Dispatch → Grouped GEMM → EP Combine/Unpermute`）：决定百亿/万亿级稀疏大模型的真实端到端吞吐；
6. **通信融合原语与采样/投机验证族**（`custom_all_reduce` / 昇腾 `MC2` 通算融合、大词表免排序采样与零同步 `RejectionSampler`）：守住多卡扩展与生成尾部的延迟下限。

## 2. 一套模型代码如何同时驱动 CUDA 与昇腾？`CustomOp` 动态分发

如果每支持一款新芯片就把 `deepseek.py`、`qwen.py`、`glm.py` 重写一遍，开源生态早崩溃了。vLLM 通过 **`CustomOp` 抽象与平台路由** 优雅解耦了模型定义与硬件后端：

- **声明与注册（`vllm/_custom_ops.py` & `CustomOp`）**：模型层代码（如 `RMSNorm`、`SiluAndMul`、`RotaryEmbedding`、`FusedMoE`）不直接硬编码 CUDA 内核，而是继承 `CustomOp`，在 `forward()` 中按 `current_platform` 动态分发到 `forward_cuda()`、`forward_hip()` 或 **`forward_oot()`（Out-Of-Tree 第三方插件）**；
- **昇腾零侵入接管（`vllm_ascend/ops/`）**：`vllm-ascend` 加载时通过 `@CustomOp.register_oot` 自动覆写同名算子，将调用精准路由到底层的 **`torch_npu`（CANN `aclnn` 官方算子库）**，对于最新模型前沿特性（如 `mRoPE`、`quant_lightning_indexer_v2`、`recurrent_gated_delta_rule`）则路由到自带的 **`vllm_ascend/csrc/` AscendC 自定义核**！

## 3. NVIDIA 与昇腾双栈的两大底层哲学差异

对照阅读后续六篇时，请始终带着以下两条双栈对照的“总纲”，几乎所有代码实现差异都能瞬间看懂：

### 3.1 融合粒度哲学：自动小核拼装 vs 粗粒度超级算子

- **NVIDIA / vLLM 路线**：GPU 的 SIMT 标量/向量核与 Tensor Core 紧耦合在同一个 SM 内部，加上 `Triton` 生态成熟，因此倾向 **“细粒度可组合核（CUTLASS / DeepGEMM / FlashInfer / Triton）+ `torch.compile` Functional IR 自动模式融合”**（例如自动把 `AllReduce + RMSNorm + Quant` 融成一个核）；
- **昇腾 / vllm-ascend 路线**：达芬奇架构在物理上将 **Cube（矩阵单元）** 与 **Vector（向量单元）** 分离，且对高频小核派发更敏感；因此更依赖 **CANN 粗粒度超级融合大算子**——在单核内部由编译器与专家手调完成 MTE 搬运、Cube 与 Vector 的深度流水（如一体化 `FIA`、`npu_mla_prolog`、`MC2` 通算融合大算子），再辅以 `AscendForwardContext` 显式编排多流重叠。

### 3.2 内存排布与数值生态差异

| 维度 | NVIDIA GPU（`vllm`） | 华为昇腾 NPU（`vllm-ascend`） |
|---|---|---|
| **主流生产低精度** | **FP8（Per-Token / Block-128）**、W4A16（Marlin）、**NVFP4 / MXFP4** | **INT8（`W8A8_DYNAMIC`）**、`W4A8_DYNAMIC`、`W4A4`、`W4A16` |
| **硬件友好权重排布** | 连续行/列主序、TMA 对齐、**Marlin 位交错打包** | 达芬奇硬件原生 **分形 NZ 布局**（加载期一次性完成转换） |
| **图执行与融合入口** | `torch.compile` + Piecewise CUDA Graph | CANN 大算子 + `AscendForwardContext` + ACL Graph |

立好了全景地图和双栈总纲，接下来我们从最容易被低估却天天拖慢 Decode 的第一族算子开始——[逐元素、归一化与位置编码融合算子](/learn/inference/elementwise-norm-position-ops)。

## 参考与修订

- [vLLM CustomOp & Platform Plugin Design](https://github.com/vllm-project/vllm)
- [vllm-project/vllm-ascend Operator Architecture](https://github.com/vllm-project/vllm-ascend)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：建立六大推理算子族全景、CustomOp 跨平台分发机制及 NVIDIA vs 昇腾双栈融合与布局哲学对照，配双主题架构图 `op-dispatch-svg` |
