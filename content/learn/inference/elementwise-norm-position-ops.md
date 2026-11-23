---
title: "逐元素、归一化与位置编码融合算子"
type: guide
domain: inference
status: active
one_liner: "剖析 RMSNorm、SwiGLU、RoPE/mRoPE 与跨通信融合核如何压榨 Decode 访存带宽。"
prereq: [operator-dispatch-and-fusion]
related: []
sources:

  - https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers
  - https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/ops
version: "v0.1"
---

# 逐元素、归一化与位置编码融合算子

如果你打开一次 70B 或 Flash 模型的 Decode Profiler（如 Nsight Systems 或 Ascend msProf），常常会惊讶地发现：那些在第五卷算力账本里 **FLOPs 占比不到 5%** 的“配角”——`Residual Add`、`RMSNorm`、`SwiGLU`、`RoPE / mRoPE` 和 `Dynamic Quant`——如果没做好融合，竟然能吃掉 **20%–35% 的真实解码时间**！

原因在 Roofline 模型里一目了然：它们的算术强度大多只有 **`0.25–2 FLOPs/Byte`**，属于最极端的 Memory-bound 算子；每拆开多跑一个独立 Kernel，就要多付出一次 CPU Launch 延迟和两趟完整的 HBM 读写往返。

先看融合前后的 HBM 访存差距以及四大高频融合族的双栈对照：

```learn-diagram
op-elem-fuse-svg
```

## 1. 为什么非融合小核会“悄悄偷走”大量 HBM 带宽？

以 Transformer 每层末尾最经典的三连操作 `Residual Add → RMSNorm → INT8/FP8 Dynamic Quant` 为例，输入形状 `[T, D]`（BF16，记字节数为 `M`）：

- **未融合（3 个独立 Kernel）**：
  1. `Add`：读 `x` (`M`) + 读 `residual` (`M`) + 写 `h` (`M`) = `3M`；
  2. `RMSNorm`：读 `h` (`M`) + 读 `weight` + 写 `y` (`M`) ≈ `2M`；
  3. `Dynamic Quant`：读 `y` (`M`) + 写 `y_q` (`0.5M`) + 写 `scale` ≈ `1.5M`；
  - 合计 **3 次 Kernel Launch、高达 `6.5M` 的 HBM 访存**！
- **片上紧融合（1 个 Fused Kernel）**：
  - 只需把 `x` 和 `residual` 从 HBM 读进片上寄存器/SRAM（或昇腾 Vector 的 Unified Buffer）一次，在片上依次完成加法、平方和归约求 RMS、乘缩放权重、求每行最大值 `amax` 并完成 INT8/FP8 量化，最后把更新后的 `residual` 和压缩后的 `y_q` 写回 HBM——**仅 1 次 Launch、访存降至 `~3.5M`，带宽开销直接砍掉近一半！**

## 2. 生产框架里的四大核心融合模式（双栈实测对照）

### 2.1 残差 + 归一化（+ 在线量化）融合

- **计算契约**：给定 `(x, residual, weight, eps)`，原地更新 `residual = x + residual`，同时输出归一化（以及可选的量化）结果，供紧随其后的 QKV 或 FFN 量化线性层直接消费；
- **`vllm`（CUDA）**：位于 `vllm/model_executor/layers/layernorm.py` 与 `csrc/layernorm_kernels.cu`，核心为 **`fused_add_rms_norm`**；启用 FP8/INT8 时结合 `torch.compile` 或融合核直接产出 `(quantized_out, scales)`；
- **`vllm-ascend`（CANN）**：位于 `vllm_ascend/ops/layernorm.py`，直接调用 **`torch_npu.npu_add_rms_norm`**（及带量化输出的融合变体），一次在 Vector 单元 UB 内跑完残差加、归约与量化。

### 2.2 门控激活融合（SwiGLU / GeGLU + 反量化/量化）

- **计算契约**：第三卷学过，现代 FFN 的 `W_gate` 与 `W_up` 通常合并为一次宽 GEMM 输出 `[T, 2·D_ff]`。激活核把后一维对半切开，原地算出 `SiLU(gate) ⊙ up`（输出 `[T, D_ff]`），直接避免把切分后的两个中间张量落回 HBM；
- **`vllm`（CUDA）**：`vllm/model_executor/layers/activation.py` → **`silu_and_mul`** / **`gelu_and_mul`**（及 FP8 量化输出融合版）；
- **`vllm-ascend`（CANN）**：`vllm_ascend/ops/activation.py` → **`npu_swiglu`** / **`AscendSwigluOAIAndMul`**，在量化 MoE/FFN 路径中进一步将“上投影输出反量化 → SwiGLU 激活 → 下投影前动态量化”压成极少数片上步骤。

### 2.3 位置编码旋转（RoPE 与多模态 mRoPE 原地核）

- **为什么不能用通用 PyTorch 切片拼 RoPE？** 朴素写 `x1, x2 = x.chunk(2); torch.cat([-x2, x1])` 会触发多次拷贝和临时张量分配；生产算子直接传入预计算的 `(cos_sin_cache, positions)`，在片上按 `positions` 查出对应角度，**原地（In-place）旋转 `Q` 和 `K`**；
- **多模态 mRoPE 的专用核需求**：像 Qwen2.5-VL / Qwen3.5 / GLM 多模态模型采用的 **mRoPE**，每个 token 携带 `(T, H, W)` 三个位置坐标，并且把一个注意力头 `d_h` 切成三段（`mrope_section`）分别按时间/高/宽旋转。通用 1D RoPE 核处理不了三维索引，因此 `vllm`（`rotary_embedding/`）与 `vllm-ascend`（`vllm_ascend/ops/rotary_embedding.py` 的 `npu_rotary_mul` 及 **`csrc/mrope`** 自定义 AscendC 核）都提供了支持多维 Section 索引的原地旋转核——既零额外显存，又避免在 Python 里拆拼张量。

### 2.4 跨通信边界的图级融合：`AllReduce → Add → RMSNorm → Quant`

在 TP 多卡推理中，每层 `O-proj` 和 `FFN down-proj` 之后紧跟着一次 `AllReduce`，紧接着又是 `Add + RMSNorm + Quant`：

- **`vllm`**：在 `vllm/compilation/` 中开启 `PassConfig` 下的 **`fuse_allreduce_rms`**，由 Functional IR 自动匹配这一模式，把跨卡归约完成的数据直接送进融合 RMSNorm+Quant 核；
- **`vllm-ascend`**：与 **MC2 通算融合大算子**（第七篇详述）衔接，把矩阵乘+AllReduce 与后续的 `npu_add_rms_norm` 紧连编排，把层间边界气泡压到最低。

清扫完这些最容易拖慢 Decode 的轻量融合算子后，下一篇我们正面硬刚整网最重、算力与带宽占比最高的基石——[稠密与量化矩阵乘（FP8 / INT8 / W4A16 / FP4）](/learn/inference/dense-and-quantized-gemm)。

## 参考与修订

- [vLLM Model Executor Layers (LayerNorm / Activation / RoPE)](https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers)
- [vllm-ascend Custom Ops & csrc/mrope](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/ops)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：定量对比融合前后 HBM 访存差距，对照 vLLM 与 vllm-ascend 拆解 Add+RMSNorm、SwiGLU、RoPE/mRoPE 及跨通信融合四大算子模式，配双主题架构图 `op-elem-fuse-svg` |
