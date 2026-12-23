---
title: "硬件基础：推理工程中的 CPU、DRAM、SSD、HBM、GPU 与 NPU"
type: guide
domain: inference
status: active
one_liner: "拆解 CPU、DRAM、SSD、HBM、GPU 与 NPU 在大模型推理全链路中的分工、存储层级与性能瓶颈。"
prereq: [numeric-formats]
related: []
sources:
  - https://docs.nvidia.com/cuda/cuda-programming-guide/
  - https://www.hiascend.com/
  - https://zhoujx4.github.io/llm-atlas/guide/gpu
version: "v0.3"
---

# 硬件基础：推理工程中的 CPU、DRAM、SSD、HBM、GPU 与 NPU

写完矩阵乘法、张量布局与量化之后，模型终究要跑在一台真实的服务器上。很多初学推理的同学容易以为“只要看 GPU/NPU 标称多少 TFLOP/s 就行了”，但真实生产环境里，冷启动卡在 **SSD**、高并发 KV 缓存溢出要借 **DRAM**、短步长调度气泡卡在 **CPU**、Decode 吐字速度卡在 **HBM 带宽**、多卡张量并行卡在 **NVLink / HCCS / RDMA**。

本篇从系统视角把推理服务器拆开：**全链路硬件单元协同 → 主机侧（CPU / DRAM / SSD）→ 加速卡内部（HBM / 片上 SRAM·UB / GPU & NPU 计算单元）→ 互联总线 → 用算术强度与 Roofline 判断瓶颈。**

## 1. 大模型推理是一条跨多级硬件的流水线

一次用户请求从发进服务到吐出最后一个 token，会依次经过外存、主机内存、CPU、高速互联与加速卡。不同推理阶段最忙碌的单元和主要瓶颈截然不同——点击下方交互图切换四个阶段观察：

```learn-diagram
hw-inference-pipeline
```

## 2. 主机侧三件套：CPU、DRAM 与 SSD 的真实作用

即使所有矩阵乘法都在 GPU/NPU 上跑，主机侧依然决定服务能不能稳、启动快不快、长上下文撑不撑得住：

| 硬件单元 | 典型容量 / 带宽数量级 | 在大模型推理中的核心作用 | 常见瓶颈信号 |
|---|---|---|---|
| **CPU** | 数十~百余核（低延迟、强分支控制） | HTTP 接入、Tokenizer 编解码、Continuous Batching 调度、PagedAttention 块表管理、Python/C++ 算子下发（Kernel Launch）与后处理 | 高并发/小模型/投机解码下，GPU 利用率呈锯齿空转（**CPU-bound / 调度气泡**）；常用 CUDA/ACL Graph 与异步调度缓解 |
| **DRAM**（主机内存） | 512 GB ~ 2 TB / 200~500 GB/s | 权重加载中转、**Pinned Memory（锁页内存）**加速 DMA 异步传输、**KV Cache 二级卸载池（DRAM Offload）**、MoE 冷专家权重暂存 | 内存不足触发 OOM 或 swap；未用锁页内存导致 H2D/D2H 拷贝拖慢并阻塞 CPU |
| **SSD / NVMe**（外存） | 数 TB ~ 数十 TB / 5~14 GB/s（顺序读） | 持久化存放模型权重（safetensors）、**三级 KV Prefix Cache 持久化存储**（如长系统提示词、高频知识文档缓存） | 容器冷启动/弹性扩容加载 100+ GB 权重耗时数分钟；多卡并发读同一盘导致 IO 争抢 |

> **工程直觉**：别把 DRAM 和 SSD 只当“装文件的盘”。在超长上下文（128K+）与多轮对话场景中，把不活跃请求的 KV Cache 从昂贵的 HBM 异步换出到 DRAM 甚至 NVMe SSD，再在下一轮复用（Prefix Cache），可以省去大量重复 Prefill 算力。

## 3. 加速卡内部：HBM、片上缓存与 GPU / NPU 单元对照

真正吞掉 95% 以上计算量的是加速卡（GPU / NPU / TPU）。理解它们的核心，是抓住**存储层级的带宽-容量倒金字塔**以及**矩阵单元 vs 向量单元**的分工。切换下方三个标签查看存储阶梯与 GPU / NPU 内部结构：

```learn-diagram
hw-chip-hierarchy
```

### 3.1 HBM 与片上缓存（SRAM / UB）：为什么一定要“分块复用”

- **HBM（High Bandwidth Memory，高带宽显存）**：紧贴芯片封装的堆叠内存，典型容量 64–192+ GB、带宽 **1.5–8 TB/s**（约为 DDR DRAM 的 5–20 倍）。它存放整套模型权重、活跃 KV Cache 与层间激活，直接决定**单卡能装多大参数/多长上下文**，以及 **Decode 阶段吐字速度上限**；
- **片上缓存（GPU 的 L2 + SM Shared Memory SRAM；昇腾 NPU 的 L1 / L0A·B·C / Unified Buffer）**：容量只有几十 MB，但带宽高达**数十 TB/s**、访问延迟极低。
- **核心工程启示**：从 HBM 搬 1 字节的能耗与延迟远高于在片上做一次乘加。后续章节的 **Tiling 分块 GEMM**、**算子融合（Operator Fusion）** 和 **FlashAttention**，本质都是在做同一件事——把一小块数据搬进片上 SRAM/UB 后反复算完，尽量不写回 HBM。

### 3.2 GPU、NPU 与 TPU 的计算单元分工

不同厂商的芯片命名不同，但面对 Transformer 的三类算子（矩阵乘、逐元素/归约、控制与地址计算），硬件分工高度相似：

| 芯片类型 | 矩阵计算核心（GEMM / Attention） | 向量 / 逐元素核心（Softmax / Norm / 激活） | 控制与数据搬运特点 |
|---|---|---|---|
| **GPU**（如 NVIDIA） | **Tensor Core**（支持 FP16/BF16/FP8/INT8 等高吞吐矩阵乘加） | **CUDA Core**（通用标量/SIMD 单元，处理逐元素、索引与规约） | 大量 SM 靠硬件线程束（Warp）切换隐藏访存延迟，配 Shared Memory + L2 |
| **NPU**（如昇腾达芬奇） | **Cube 单元**（专用大块矩阵乘引擎，高算力密度） | **Vector 单元**（专用向量引擎处理 Softmax、RMSNorm、RoPE 等） | **Scalar 单元**管控制，**MTE 搬运引擎**显式在 HBM ↔ L1/UB 间流水线双缓冲搬运 |
| **TPU**（简述对比） | **MXU（脉动阵列）**（极高矩阵乘能效） | **VPU（向量处理单元）** | 编译期高度静态规划片上 VMEM 访存与流水线 |

> **与《张量基础》硬件专属格式的呼应**：正因为昇腾达芬奇 **Cube 单元**每次指令以固定 **`16 × 16`**（FP16/BF16）或 **`16 × 32`**（INT8）分块为基本吞吐粒度，CANN 软件栈才专门设计了前文提到的 **`FRACTAL_NZ`（分形 Z）** 物理格式——把权重或 KV 提前按“块间列优先（N）、块内行优先（Z）”排好，让 **MTE 搬运引擎**从 HBM 读向 L1 / L0A·L0B 缓冲区时全部是连续突发传输，无需在片上边搬边转置。同理，NVIDIA **Tensor Core** 的 `mma.sync` / `wgmma` 指令也要求按线程束（Warp）寄存器片段与无 Bank Conflict 的方式喂数，这正是 GPU 侧出现 **TMA Shared Memory Swizzle** 以及 `vLLM` 加载期 **Marlin / CUTLASS 低比特权重交错重排格式**的硬件根源。

## 4. 互联总线：PCIe、NVLink / HCCS 与跨机 RDMA

单卡装不下超大模型（如 671B MoE）或需要压低单请求延迟时，必须多卡/多机并行，此时**互联带宽**立刻变成主角：

- **PCIe（Host ↔ Device，单卡约 32–128 GB/s）**：连接 CPU/DRAM 与 GPU/NPU，主导模型权重冷加载与 KV Cache 卸载（HBM ↔ DRAM）；带宽远低于 HBM，切忌在推理热路径里频繁把小张量拷回 CPU（如滥用 `.item()` 或 `.cpu()`）；
- **机内卡间高速互联（NVIDIA NVLink / 昇腾 HCCS，单卡数百 GB/s 级）**：支撑机内 **TP（张量并行）**——每一层 Attention 和 FFN 都要做 AllReduce 同步，没有高速卡间互联，通信耗时很快会超过计算耗时；
- **跨机高速网络（InfiniBand / RoCE RDMA）**：支撑跨节点 **DP（数据并行）**、**PP（流水线并行）**、**EP（MoE 专家并行的 All-to-All 分发）**，以及 **PD 分离架构**下把 Prefill 节点算好的 KV Cache 直接高速传给 Decode 节点。

## 5. 把硬件参数变成性能账本：算术强度与 Roofline

拿到一张卡的**峰值算力 `P_peak`（TFLOP/s）**和 **HBM 带宽 `BW`（TB/s）**，怎么判断一个算子到底卡算力还是卡带宽？看**算术强度（Arithmetic Intensity）**：

```math
I = \frac{F}{Q}\;\text{(FLOP/byte)}, \qquad
P_{\text{ideal}} = \min(P_{\text{peak}},\; \text{BW} \times I), \qquad
I^{*} = \frac{P_{\text{peak}}}{\text{BW}}
```

其中 `F` 为算子总浮点计算量（FLOPs），`Q` 为 HBM 总读写字节数（Bytes），`I` 为算术强度，`P_peak` 为硬件峰值算力（TFLOP/s），`BW` 为 HBM 带宽（TB/s），`I*` 为硬件算存比拐点。

- 当 `I < I*` 时，算子落在 **Memory-bound（带宽受限区）**——计算单元在干等 HBM 送数据；
- 当 `I > I*` 时，算子落在 **Compute-bound（算力受限区）**——HBM 喂得饱，速度受矩阵计算单元上限约束。

### 用一个数量例看清 Prefill 与 Decode 的本质差异

以一个 `BF16` 线性层 `X[M, K] @ W[K, N]`（取 `K = N = 4096`）为例：

- 权重矩阵 `W` 大小：`4096 × 4096 × 2 B = 32 MiB`；
- 计算量 `F ≈ 2 × M × K × N`；当只估算读取一次权重的流量时：
  - **Decode 单请求（`M = 1`）**：`F ≈ 33.5 MFLOPs`，读权重 `32 MiB`，算术强度 **`I ≈ 1 FLOP/byte`** —— 远低于现代加速卡 `100~300+ FLOP/byte` 的拐点，彻头彻尾**卡在 HBM 带宽**！（这也是为什么 `W4A16` 把权重压缩 4× 能直接大幅提速 Decode。）
  - **Prefill 或大 Batch（`M = 256`）**：同一份 `32 MiB` 权重从 HBM 读进来后，被 `256` 个 token 复用，算术强度跃升至 **`I ≈ 256 FLOP/byte`**（实际计入激活读写略低），直接跨过拐点进入**算力受限区**！

*(注：以上为简化理想下界，不包含片上缓存重读、跨卡通信与 CPU 调度开销；真实性能分析还需区分 **TTFT 首字延迟**、**TPOT 逐字延迟** 与 **系统吞吐 tokens/s**，且 GPU/NPU 异步执行计时必须用设备事件或显式同步，并在预热后测量稳态区间。)*

## 硬件瓶颈排查清单

1. **冷启动慢**：查 SSD 顺序读带宽、是否多卡争抢磁盘、权重格式（safetensors 零拷贝加载）与 PCIe 通道；
2. **GPU/NPU 利用率低且呈气泡状**：优先排查 CPU Tokenizer / 调度开销、是否频繁 `D2H` 同步（如每步 `.item()`）、是否开启图模式（CUDA/ACL Graph）；
3. **Decode 吐字慢但算力利用率低**：典型 HBM 带宽受限——检查能否合批提高 `M`、用 `W4A16`/`W8A8` 压缩权重读取、用 `C8`/GQA/MLA 减少 KV 读流量；
4. **长上下文 OOM 或多卡扩展性差**：核对 HBM 容量账本（权重 + KV + 激活），评估 KV 卸载到 DRAM/SSD，以及 TP/EP 跨卡互联是否成为瓶颈。

同一份数据经过 HBM 或跨机链路，时间下界可能相差很大。估算时先确认经过哪一段，再用实际搬运量除以该段有效带宽。

下一篇[推理软件栈：OS、驱动、运行时与框架](/learn/inference/inference-stack)将说明上层推理框架如何通过驱动、运行时和编译器驱动这些硬件单元协同工作。

## 参考资料
- [NVIDIA CUDA C++ Programming Guide](https://docs.nvidia.com/cuda/cuda-programming-guide/)
- [昇腾社区（Ascend 硬件与软件栈文档）](https://www.hiascend.com/)
- [LLM Atlas：GPU 基础](https://zhoujx4.github.io/llm-atlas/guide/gpu)
