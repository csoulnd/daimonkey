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

同一行 RMSNorm，为什么有时一次调用就带上偏置，有时还要单独加一次？[图重放](/learn/inference/compilation-execution)可以减少派发开销，具体走哪条路径，还要看算子注册和调用条件。

以 QKV 投影为例。先用[线性代数](/learn/inference/linear-algebra)确认行列，再用[数值格式](/learn/inference/numeric-formats)区分存储与累加精度，最后对照[硬件层级](/learn/inference/hardware-basics)检查搬运和计算。下表按这条顺序定位算子族。

先看整卷的统一算子分发与双栈对比全景图：

```learn-diagram
op-dispatch-svg
```

## 1. 一次现代 LLM Forward 的六大核心算子族

翻开 `vllm/model_executor/layers/` 与 `vllm_ascend/ops/`，你会发现生产级推理框架并不是零散核函数的堆砌，而是围绕 **六大算子族** 井然有序地组织起来的：

1. **逐元素、归一化与位置编码融合族**（`RMSNorm + Residual`、`SwiGLU`、`RoPE / mRoPE`）：可通过融合减少小核启动与中间张量读写；
2. **稠密与量化矩阵乘族**（`FP8` / `INT8` / `W4A16` / `FP4` Linear）：Prefill 拼峰值算力、Decode 拼权重带宽，占据全网最核心的矩阵计算份额；
3. **KV 写入与标准 Attention 后端族**（`reshape_and_cache` + `FlashAttention` / `FlashInfer` / 昇腾 `FIA`）：承接 PagedAttention BlockTable 与 Chunked Prefill 混批；
4. **新型序列混合算子族**（`MLA`、`Lightning Indexer` 动态稀疏、`GDN / Mamba` 线性状态与 `Context Parallel` 归约）：直接支撑 DeepSeek-V4、Qwen3.8、GLM-5.3 与混元 HY4 等 2026 主力底座；
5. **MoE 全链路算子族**（`Router → Permute/Align → EP Dispatch → Grouped GEMM → EP Combine/Unpermute`）：决定百亿/万亿级稀疏大模型的真实端到端吞吐；
6. **通信融合原语与采样/投机验证族**（`custom_all_reduce` / 昇腾 `MC2` 通算融合、大词表采样与设备端 `RejectionSampler`）：守住多卡扩展与生成尾部的延迟下限。

## 2. 一套模型代码如何同时驱动 CUDA 与昇腾？`CustomOp` 动态分发

以普通 RMSNorm 为例，分清两个时点，才能知道该去哪里找分支。

- **构造时选实现**。core 的 RMSNorm 继承 CustomOp。VA 通过 register_oot 注册 AscendRMSNorm，实例化时按类名查表。CustomOp 初始化时用 dispatch_forward 绑定调用方法。启用该算子且平台为 OOT 时走 forward_oot，禁用时选 forward_native（可编译）。
- **执行时看参数**。进入 AscendRMSNorm 后，有没有 residual、VA 扩展是否可用、设备是否支持特定操作，才决定下一次调用。即使选中了插件类，也可能使用 torch_npu 的原生接口。

## 3. NVIDIA 与昇腾双栈的两大底层哲学差异

下面是常见实现取向。两端都可以组合编译器和手写融合核，具体以算子的分派条件为准。

### 3.1 融合粒度哲学：自动小核拼装 vs 粗粒度超级算子

- **NVIDIA / vLLM 路线**：GPU 的 SIMT 标量/向量核与 Tensor Core 紧耦合在同一个 SM 内部，加上 `Triton` 生态成熟，因此倾向 **“细粒度可组合核（CUTLASS / DeepGEMM / FlashInfer / Triton）+ `torch.compile` Functional IR 自动模式融合”**（例如自动把 `AllReduce + RMSNorm + Quant` 融成一个核）；
- **昇腾 / vllm-ascend 路线**：达芬奇架构在物理上将 **Cube（矩阵单元）** 与 **Vector（向量单元）** 分离，且对高频小核派发更敏感；因此更依赖 **CANN 粗粒度超级融合大算子**——在单核内部由编译器与专家手调完成 MTE 搬运、Cube 与 Vector 的深度流水（如一体化 `FIA`、`npu_mla_prolog`、`MC2` 通算融合大算子），再辅以 `AscendForwardContext` 显式编排多流重叠。

### 3.2 内存排布与数值生态差异

| 维度 | NVIDIA GPU（`vllm`） | 华为昇腾 NPU（`vllm-ascend`） |
|---|---|---|
| **主流生产低精度** | **FP8（Per-Token / Block-128）**、W4A16（Marlin）、**NVFP4 / MXFP4** | **INT8（`W8A8_DYNAMIC`）**、`W4A8_DYNAMIC`、`W4A4`、`W4A16` |
| **硬件友好权重排布** | 连续行/列主序、TMA 对齐、**Marlin 位交错打包** | 达芬奇硬件原生 **分形 NZ 布局**（部分路径加载时转换） |
| **图执行与融合入口** | `torch.compile` + Piecewise CUDA Graph | CANN 大算子 + `AscendForwardContext` + ACL Graph |

## 4. 关闭自定义扩展，残差融合还在吗？ {#norm-source}

固定 VA cf80a9ee / core f990bbe3，沿已启用的普通 AscendRMSNorm 走一次。先选 A3，再换 A6，最后关掉 residual。留意哪个调用消失了，哪个输出也跟着消失。

下面是 forward_oot 的简化转写，省略权重、ε 和未使用的统计量。带残差时，回传的 s 仍需留给后续层。

```python
if residual is None:
    y = rms_norm(x)
    return y + bias if bias_loaded else y
if enable_custom_op() and supports_add_rms_norm_bias:
    y, _, s = npu_add_rms_norm_bias(x, residual, bias)
else:
    y, _, s = npu_add_rms_norm(x, residual)
    if bias is not None:
        y.add_(bias)
return y, s
```

core 的算子开关与 VA 的扩展检查分属两层。前者若同时显式启用和禁用同名算子，执行 enabled() 检查时会报 ValueError。后者在 batch invariant 模式下返回 False，原生入口还可能被替换。这里的分支先看能力，不能据此假设调用报错后框架会自动重试。

在这个 Python 分支里，行数、dtype 和 ACL Graph 模式都没有直接参与判断。合法形状与精度仍受底层实现约束。要判断真实收益，应固定输入和输出精度，对比实际启动、访存和耗时。下一篇继续拆解[归一化与位置编码融合](/learn/inference/elementwise-norm-position-ops)。

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/layers/layernorm.py#L35-L97">core · RMSNorm 与原生入口</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/custom_op.py#L106-L135">core · 类替换和方法绑定</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/custom_op.py#L172-L205">core · 平台分发</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/custom_op.py#L269-L290">core · 配置冲突</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/utils.py#L1194-L1265">VA · 类映射与注册</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/utils.py#L799-L828">VA · 扩展检查</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/device/hardware_profile.py#L418-L452">VA · A3 能力集</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/device/hardware_profile.py#L635-L668">VA · A6 能力集</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/layernorm.py#L68-L121">VA · 偏置加载和 forward_oot</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/tests/ut/ops/test_layernorm.py#L333-L379">VA · mock 测试核对原生与自定义调用</a></li></ul></details>

## 参考资料
- [vLLM CustomOp & Platform Plugin Design](https://github.com/vllm-project/vllm)
- [vllm-project/vllm-ascend Operator Architecture](https://github.com/vllm-project/vllm-ascend)
