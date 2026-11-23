---
title: "稠密与量化矩阵乘（FP8 / INT8 / W4A16 / FP4）"
type: guide
domain: inference
status: active
one_liner: "剖析 Tiling 微架构，对照 vLLM 与昇腾的 FP8/INT8/W4A16/FP4 量化 GEMM。"
prereq: [elementwise-norm-position-ops]
related: []
sources:

  - https://github.com/deepseek-ai/DeepGEMM
  - https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers/quantization
  - https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/quantization
version: "v0.1"
---

# 稠密与量化矩阵乘（FP8 / INT8 / W4A16 / FP4）

如果把 Transformer 里的线性投影（`QKV`、`O-proj`、`Gate/Up/Down`、`LM Head`）加起来，它们贡献了 Prefill 阶段 **70%–90% 的 FLOPs** 与 Decode 阶段**绝大部分权重读带宽**。在 `vllm` 与 `vllm-ascend` 源码中，稠密线性层（`linear.py`）和量化线性层（`quantization/`）共享同一套抽象骨架，只在底层按硬件与精度路由到不同的矩阵乘内核。

先通过一张图建立 **GPU Tensor Core vs 昇腾 Cube 的分块微架构直觉**，并横览三大量化 GEMM 范式：

```learn-diagram
op-gemm-quant-svg
```

## 1. 微架构直觉专栏：为什么 GEMM 必须分块（Tiling）？

第五卷 Roofline 已经说明，HBM 带宽（~1.6–3.35 TB/s）比片上算力（320–1979 TFLOPS）慢了两个数量级。如果算一次 `[M, K] × [K, N]` 的每个输出元素都要去 HBM 现读一整行 `A` 和一整列 `B`，芯片 99% 的时间都会饿死。

**分块（Tiling）+ 双缓冲（Double Buffering）** 是所有高性能 GEMM 的共同灵魂：

- 把大矩阵切成能放进片上高速缓存的小块 `BM × BK` 与 `BK × BN`，搬进片上一次后，让硬件矩阵引擎在极高的片上带宽下反复乘加复用 `BM` 和 `BN` 次；
- **双缓冲隐藏搬运**：当矩阵单元正在算第 `k` 块乘加时，异步搬运引擎已经把第 `k+1` 块从 HBM 预搬进另一块片上缓冲区！

对比两大硬件平台的具体数据通路：

- **NVIDIA GPU（Hopper / Blackwell）**：`HBM` ➔ **TMA（Tensor Memory Accelerator）** 异步硬件搬运 ➔ `Shared Memory` ➔ **Tensor Core（WGMMA）** 做 BF16 / FP8 / NVFP4 矩阵乘加 ➔ **FP32 寄存器累加器** ➔ 片上 **Epilogue** 顺手乘完量化 Scale 与 Bias 后写回 HBM；
- **华为昇腾 NPU（达芬奇架构）**：`GM（分形 NZ 布局）` ➔ **MTE2** 搬进 `L1` ➔ 再搬入矩阵专用 `L0A / L0B` ➔ **Cube 矩阵单元** 硬件执行 `16×16`（FP16/INT8）块乘加写入 `L0C` ➔ **Fixpipe** 沿途完成反量化缩放后直写回 GM 或无缝送入 **Vector 单元**做后续激活。

> **Prefill vs Decode 的核分化**：Prefill 阶段 `M = B·S` 很大，Tile 随便就能填满所有 SM / AI Core；但在 Decode 阶段 `M = B` 极小（如 `M = 1..16`），如果还按大 `BM=128` 切块，90% 的计算都在算空 Padding！因此推理引擎在 Decode 阶段必须自动切换为 **小 M 专用核**（如 Split-K GEMV 或 Marlin 窄块核），沿规约维 `K` 拆分并行度以榨干全卡 HBM 带宽。

## 2. 三大量化 GEMM 执行范式（双栈源码对照）

### 2.1 W8A8 缩放矩阵乘（高并发生产绝对主力）

权重和激活都是 8-bit，矩阵乘直接跑在硬件 **2× 峰值算力** 档位上，关键差异在于 **缩放因子（Scale）的粒度与融合位置**：

- **NVIDIA / `vllm`（FP8 路线）**：
  - `Per-Tensor / Per-Token FP8`：由 **`cutlass_scaled_mm`** 或 PyTorch **`torch._scaled_mm`** 执行，FP8 乘加累加到 FP32 后，在 Epilogue 阶段乘上 `scale_a · scale_b`；
  - `Block-wise FP8（DeepSeek 1×128 / 128×128 路线）`：传统单次 Epilogue 缩放扛不住细粒度每 128 个元素换一次 Scale，**`DeepGEMM`** 在内层 K 维循环中每累加完一个 128 块就即时把 Tensor Core 结果推送到 CUDA Core 按块做精确缩放再累回 FP32，以极小代价换来几乎零掉点的 FP8 精度！
- **昇腾 / `vllm-ascend`（INT8 `W8A8_DYNAMIC` 路线）**：
  - 位于 `vllm_ascend/quantization/` 与 `ops/linear/`，前序核通过 **`npu_dynamic_quant`** 实时算出每个 token 的 INT8 激活与 `per-token scale`，紧接着调用 **`npu_quant_matmul`**（权重加载期已转为分形 **NZ 布局**）直接驱动达芬奇 Cube 单元全速计算，并由 Fixpipe 核内完成反量化缩放。

### 2.2 Weight-Only 混合精度（W4A16 / W8A16）：极速在线解包

当显存极度紧张或处于中小并发 Decode（Memory-bound）时，只把权重压到 4-bit 搬运，算的时候在片上实时解包成 FP16/BF16：

- **NVIDIA / `vllm`（Marlin 内核神话）**：
  - 为什么早期 INT4 核慢？因为按位解压 INT4 需要大量串行移位掩码指令，反而卡住了指令发射；
  - **`Marlin`**（`vllm/model_executor/layers/quantization/kernels/mixed_precision/`）在**加载期（`process_weights_after_loading`）**就把 INT4 权重按极其精巧的**位交错排布**重新打包；运行时搬进寄存器后，仅需寥寥几条并行位运算（`lop3` 技巧）就能瞬间把 4-bit 解包成完美对齐 Tensor Core 寄存器布局的 FP16，实现逼近理论 `4×` 带宽极限的 Decode 提速！
- **昇腾 / `vllm-ascend`（`W4A16 / W8A16`）**：
  - 调用 CANN 的 **`npu_weight_quant_batchmatmul`**，加载期同样将低比特权重按硬件块重排，运行时在片上完成在线反量化后送入 Cube 执行 FP16 矩阵乘。

### 2.3 4-bit 激活与微缩放前沿（NVFP4 / MXFP4 与昇腾 W4A8 / W4A4）

2026 年新一代硬件正在把矩阵乘本身推向 4-bit：

- **NVIDIA / `vllm`**：Blackwell 架构提供原生 **NVFP4 / MXFP4** 微块缩放 Tensor Core 算子（每 16/32 个元素共享极轻的 FP8/E8M0 缩放因子）；在 Hopper 等旧架构上，vLLM 通过 **`marlin_utils_fp4.py`** 自动将 FP4 权重重排回退到 Marlin W4A16 混合精度核运行；
- **昇腾 / `vllm-ascend`**：通过 **`W4A8_DYNAMIC`**（4-bit 权重 + 8-bit 动态激活）与 **`W4A4_DYNAMIC`** 量化路径，配合专属重排与量化矩阵乘算子，进一步压低百亿/千亿 MoE 模型的单卡显存与算力门槛。

拿下线性矩阵乘这座大山后，下一篇我们攻克推理中最复杂的第二座大山——[KV 写入与标准 Attention 后端（FA / FlashInfer / FIA）](/learn/inference/paged-attention-and-kv-ops)。

## 参考与修订

- [DeepSeek-AI: DeepGEMM — Clean and Efficient FP8 GEMM Kernels](https://github.com/deepseek-ai/DeepGEMM)
- [vLLM Quantization Kernels & Marlin Implementation](https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers/quantization)
- [vllm-ascend Quantization & NZ Layout](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/quantization)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：补充 Tensor Core vs 达芬奇 Cube 分块微架构直觉，双栈对照拆解 W8A8（FP8/DeepGEMM/INT8）、W4A16（Marlin/NZ）与 FP4/W4A8 三大量化 GEMM 范式，配双主题架构图 `op-gemm-quant-svg` |
