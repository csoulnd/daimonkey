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

Transformer 的 QKV、输出投影和前馈层都用到矩阵乘。矩阵维度相同，缩放因子的分组方式不同，也可能改变累加顺序。

先通过一张图建立 **GPU Tensor Core vs 昇腾 Cube 的分块微架构直觉**，并横览三大量化 GEMM 范式：

```learn-diagram
op-gemm-quant-svg
```

## 1. 微架构直觉专栏：为什么 GEMM 必须分块（Tiling）？

同一块 A 可以服务多个输出列，同一块 B 可服务多个输出行。Roofline 比较的是计算强度与峰值算力除以带宽得到的门槛，两者单位都是 FLOP/Byte。

**分块与流水**分别解决数据复用和等待问题。

- 把大矩阵切成能放进片上高速缓存的小块 `BM × BK` 与 `BK × BN`，搬进片上一次后，让硬件矩阵引擎在极高的片上带宽下反复乘加复用 `BM` 和 `BN` 次；
- **双缓冲**让第 k 块计算与下一块搬运有机会重叠。能否遮住搬运取决于块大小、片上资源和两段耗时。

对比两大硬件平台的具体数据通路：

- **NVIDIA GPU（Hopper / Blackwell）**：`HBM` ➔ **TMA（Tensor Memory Accelerator）** 异步硬件搬运 ➔ `Shared Memory` ➔ **Tensor Core（WGMMA）** 做 BF16 / FP8 / NVFP4 矩阵乘加 ➔ **FP32 寄存器累加器** ➔ 片上 **Epilogue** 顺手乘完量化 Scale 与 Bias 后写回 HBM；
- **华为昇腾 NPU（达芬奇架构）**：`GM（分形 NZ 布局）` ➔ **MTE2** 搬进 `L1` ➔ 再搬入矩阵专用 `L0A / L0B` ➔ **Cube 矩阵单元** 硬件执行 `16×16`（FP16/INT8）块乘加写入 `L0C` ➔ **Fixpipe** 沿途完成反量化缩放后直写回 GM 或无缝送入 **Vector 单元**做后续激活。

Prefill 的矩阵行数取决于本轮实际获批的输入量，Decode 则取决于活跃序列和验证方式。小矩阵能否充分利用设备，还受分块、布局与内核选择影响。

### 为什么 QKV 拼接，而输出投影要归约？ {#operator-case}

以 M2.5 的一个 token 为例，隐藏宽度 3072、头维 128。教学设 TP=4，每个 rank 有 12 个 Q 头、2 个 K 头和 2 个 V 头。按数学乘法方向写，忽略填充与偏置。

- 本地 QKV 投影为 `[1,3072] × [3072,2048]`。其中 `2048 = (12 + 2 + 2) × 128`，乘加计 2 FLOP，共 12,582,912 FLOP。
- Attention 只输出 12 个查询头的结果，宽 `12 × 128 = 1536`。输出投影 `[1,1536] × [1536,3072]` 得到部分和。归约后回到宽 3072。

混批时，输入有多少个位置，投影就有多少行，列宽不变。到了[专家层](/learn/inference/moe-execution-and-grouped-gemm)，各专家收到的行数取决于路由。

## 2. 三大量化 GEMM 执行范式（双栈源码对照）

### 2.1 W8A8 缩放矩阵乘 {#21-w8a8-缩放矩阵乘高并发生产绝对主力}

某些设备上低精度矩阵乘的峰值更高。实际收益还取决于 M/N/K、尾块、缩放和访存。固定形状与输出精度，对比完整调用的耗时，再单独看 TTFT 与整场吞吐。

- **NVIDIA / `vllm`（FP8 路线）**：
  - 当激活按行、权重按输出列缩放时，固定输出元素的缩放乘积不随 K 变化，可以先累加再还原。
  - 若采用分块缩放，沿 K 的不同区间可能使用不同因子。需要保留每组的贡献，组长和计算 tile 宽度可以不同。
- **昇腾 / `vllm-ascend`（INT8 `W8A8_DYNAMIC` 路线）**：
  - [动态量化篇](/learn/inference/quantization-memory)已拆解激活量化。这里专看分组方式如何改变点积的还原顺序。

### 2.2 Weight-Only 混合精度（W4A16 / W8A16）：极速在线解包

当显存极度紧张或处于中小并发 Decode（Memory-bound）时，只把权重压到 4-bit 搬运，算的时候在片上实时解包成 FP16/BF16：

- **NVIDIA / Marlin**：
  - 打包降低了权重存储量，也引入解包与缩放开销。
  - 与 FP16 相比，4-bit 纯权重编码占四分之一。实际还要计入元数据和对齐，不能换算成四倍 Decode 提速。
- **昇腾 / `vllm-ascend`（`W4A16 / W8A16`）**：
  - 部分实现调用 npu_weight_quant_batchmatmul。具体打包和可用精度需按设备与量化方案核对。

### 2.3 4-bit 激活与微缩放前沿（NVFP4 / MXFP4 与昇腾 W4A8 / W4A4）

2026 年新一代硬件正在把矩阵乘本身推向 4-bit：

- **NVIDIA**：NVFP4 与 MXFP4 都使用微块缩放，块长和 scale 格式有别，选核还受硬件及软件版本限制。
- **昇腾**：权重位宽与激活位宽要分别核对。仅凭模型文件的 4-bit 标记无法确定实际乘法或累加精度。

### 为什么两个整数部分和抵消，结果却不是零？ {#tile-scale-topic}

计算 tile 决定一次处理多少项，量化组决定哪些项共用 scale。若一个 tile 跨越两组，就必须保留分界或在相加前完成相应的还原。下面是零点为 0 的数学伪码，不限定后端和指令。

```python
# X[1,K] × W[K,N] → Y[1,N]
for g in groups_along_K:
    partial = Xq[:, g] @ Wq[g, :]
    Y += partial * sx * sw[g, :]
```

这里 Y 从零开始。每组部分和可以留在片上。非零零点还要引入修正项。接下来看[分页 KV 寻址](/learn/inference/paged-attention-and-kv-ops)，理解分块计算如何配合不连续存储。

## 参考资料
- [DeepSeek-AI: DeepGEMM — Clean and Efficient FP8 GEMM Kernels](https://github.com/deepseek-ai/DeepGEMM)
- [vLLM Quantization Kernels & Marlin Implementation](https://github.com/vllm-project/vllm/tree/main/vllm/model_executor/layers/quantization)
- [vllm-ascend Quantization & NZ Layout](https://github.com/vllm-project/vllm-ascend/tree/main/vllm_ascend/quantization)
