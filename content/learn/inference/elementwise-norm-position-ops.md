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

明明只多了几次逐元素计算，为什么时间线上会出现一串小核？沿一次门控激活检查输入、中间结果和必须保留的输出，就能找到真正可省的搬运。

先区分算子边界上的逻辑读写与设备测出的 HBM 流量。缓存、编译器融合、布局调整和图重放都会影响结果。

先看归一化与激活的常见融合位置。

```learn-diagram
op-elem-fuse-svg
```

## 1. 为什么非融合小核会“悄悄偷走”大量 HBM 带宽？

以 Transformer 每层末尾最经典的三连操作 `Residual Add → RMSNorm → INT8/FP8 Dynamic Quant` 为例，输入形状 `[T, D]`（BF16，记字节数为 `M`）：

- **未融合（3 个独立 Kernel）**：
  1. `Add`：读 `x` (`M`) + 读 `residual` (`M`) + 写 `h` (`M`) = `3M`；
  2. `RMSNorm`：读 `h` (`M`) + 读 `weight` + 写 `y` (`M`) ≈ `2M`；
  3. `Dynamic Quant`：读 `y` (`M`) + 写 `y_q` (`0.5M`) + 写 `scale` ≈ `1.5M`；
  - 若中间结果都物化，忽略参数与 scale，合计约 6.5M 逻辑读写。
- **理想融合的下界**：
  - 读两个输入 2M，写量化输出 0.5M。若残差和 h 仍要返回，再写 M，合计 3.5M。实际接口若还返回未量化的 y，也要计入。

## 2. 四种融合的适用边界 {#2-生产框架里的四大核心融合模式双栈实测对照}

### 2.1 残差 + 归一化（+ 在线量化）融合

- **计算契约**：给定 `(x, residual, weight, eps)`，原地更新 `residual = x + residual`，同时输出归一化（以及可选的量化）结果，供紧随其后的 QKV 或 FFN 量化线性层直接消费；
- **`vllm`（CUDA）**：位于 `vllm/model_executor/layers/layernorm.py` 与 `csrc/layernorm_kernels.cu`，核心为 **`fused_add_rms_norm`**；启用 FP8/INT8 时结合 `torch.compile` 或融合核直接产出 `(quantized_out, scales)`；
- **VA**：普通 AscendRMSNorm 是否带上残差、偏置，要看[实际分派条件](/learn/inference/operator-dispatch-and-fusion#norm-dispatch)。动态量化需要另外核对调用。

### 2.2 门控激活融合（SwiGLU / GeGLU + 反量化/量化）

- **计算契约**：第三卷学过，现代 FFN 的 `W_gate` 与 `W_up` 通常合并为一次宽 GEMM 输出 `[T, 2·D_ff]`。激活核把后一维对半切开，原地算出 `SiLU(gate) ⊙ up`（输出 `[T, D_ff]`），直接避免把切分后的两个中间张量落回 HBM；
- **`vllm`（CUDA）**：`vllm/model_executor/layers/activation.py` → **`silu_and_mul`** / **`gelu_and_mul`**（及 FP8 量化输出融合版）；
- **VA**：普通 AscendSiluAndMul 调用 npu_swiglu。Step 变体另有上下限处理，不能直接用普通 SwiGLU 替代。

### 2.3 位置编码旋转（RoPE 与多模态 mRoPE 原地核）

- **为什么不能用通用 PyTorch 切片拼 RoPE？** 朴素写 `x1, x2 = x.chunk(2); torch.cat([-x2, x1])` 会触发多次拷贝和临时张量分配；生产算子直接传入预计算的 `(cos_sin_cache, positions)`，在片上按 `positions` 查出对应角度，**原地（In-place）旋转 `Q` 和 `K`**；
- **多模态 mRoPE 的专用核需求**：像 Qwen2.5-VL / Qwen3.5 / GLM 多模态模型采用的 **mRoPE**，每个 token 携带 `(T, H, W)` 三个位置坐标，并且把一个注意力头 `d_h` 切成三段（`mrope_section`）分别按时间/高/宽旋转。通用 1D RoPE 核处理不了三维索引，因此 `vllm`（`rotary_embedding/`）与 `vllm-ascend`（`vllm_ascend/ops/rotary_embedding.py` 的 `npu_rotary_mul` 及 **`csrc/mrope`** 自定义 AscendC 核）都提供了支持多维 Section 索引的原地旋转核——既零额外显存，又避免在 Python 里拆拼张量。

### 2.4 跨通信边界的图级融合：`AllReduce → Add → RMSNorm → Quant`

部分 TP 配置中，输出投影的规约后紧接残差、归一化及量化。相邻调用只提供融合机会，还要满足图模式匹配、张量布局和通信组约束。

- **`vllm`**：在 `vllm/compilation/` 中开启 `PassConfig` 下的 **`fuse_allreduce_rms`**，由 Functional IR 自动匹配这一模式，把跨卡归约完成的数据直接送进融合 RMSNorm+Quant 核；
- **VA**：矩阵乘与通信的融合、归一化与激活的融合属于不同边界。需检查实际生成图和算子时间线。

### SwiGLU Step 少写了什么，什么时候又要复制？ {#gate-traffic-topic}

VA cf80a9ee 的 Step Triton 实现按行读入连续的 [gate | up]，前后各 N 项。注意限幅顺序。令 L=7，若 gate=8、up=−9，先算 SiLU(8)≈7.997，再截成 7，乘以 −7，结果是 −49。

```text
AscendSwigluStepAndMul.forward_oot
  ↓ swiglustep_forward_triton
[... , 2N] → 连续行 → 切成 gate 和 up
  ↓ FP32 计算，再转回输入 dtype
min(SiLU(gate), L) × clamp(up, −L, L)
  ↓ [... , N]
```

末维必须是偶数。非连续输入先 contiguous()，随后检查输出行对齐。直接 forward_oot 不会因为对齐失败而自动退回。另一个 swiglustep_forward 入口要求提供 limit，缺少 Triton 才走 native。以上约束仅针对这里的 Step 实现。

实测时固定输入、精度和步数，先对齐输出，再分别检查布局复制、启动次数与内存计数器。下一篇转到[矩阵乘分块](/learn/inference/dense-and-quantized-gemm)。
<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/activation.py#L37-L97">普通与 Step 入口</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/activation/swiglustep.py#L61-L76">逐行计算与限幅次序</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/activation/swiglustep.py#L78-L119">连续化、对齐和输出形状</a></li></ul></details>

## 参考资料
- [vLLM Model Executor Layers (LayerNorm / Activation / RoPE)](https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers)
- [vllm-ascend Custom Ops & csrc/mrope](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/ops)
