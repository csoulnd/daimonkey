---
title: "推理各阶段的运算特点与资源需求"
type: guide
domain: inference
status: active
one_liner: "拆解 Tokenize、查词表、Prefill、Decode 到采样的运算形态与资源瓶颈。"
prereq: [minimax-family]
related: []
sources:
  - https://arxiv.org/abs/2309.06180
  - https://jax-ml.github.io/scaling-book/inference/
version: "v0.1"
---

# 推理各阶段的运算特点与资源需求

前面三卷我们学完了数学与硬件底座、Transformer 与新一代稀疏/MoE 积木，以及五大 2026 模型家族的真实结构。从本卷《推理理论分析》开始，我们不再把模型当作静态的网络图，而是把它放到真实硬件上跑起来，先回答第一个最根本的问题：**一次 LLM 推理请求从输入到输出，每个子阶段到底在做什么运算、主要吃哪一类硬件资源？**

先看全链路五段运算形态与资源瓶颈全景图：

```learn-diagram
theory-stages-svg
```

## 1. 五个子阶段的运算形态与硬件消耗

一条推理请求并不是铁板一块的“跑一次模型”，而是由五类截然不同的硬件操作拼接而成：

### 1.1 Tokenize / Detokenize：CPU 标量逻辑

- **计算形态**：把 UTF-8 字符串按正则切块，再迭代执行 BPE / Unigram 合并规则，最终产出整数序列 `input_ids`；生成末尾则反查词表拼回文本流；
- **资源需求**：几乎不消耗任何 GPU/NPU 算力，完全落在 **CPU 单核标量指令与 L1/L2 缓存**上；
- **工程注意**：单条短文本只花亚毫秒，但在 **Agent 动辄 10 万字日志输入 + 高并发 API** 场景下，如果把分词放进 Python 主事件循环里，CPU 会直接卡住 GPU 发任务，拉高首字延迟（TTFT）。

### 1.2 查词表（Embedding Lookup）与条件记忆查表：离散随机访存（Gather）

- **计算形态**：很多人误以为“查词表”也是矩阵乘法——实际上 `Embedding(token_id)` 是标准的 **`Gather` 索引访存**，直接按整数 ID 偏移量从 `[V, D]` 大表里搬出对应行向量；新一代模型里的 **Engram / N-gram 条件记忆**（如 DeepSeek-V4.1-Flash 的 196B 表、HY4-Flash 的 64B 表）同样是确定性多头哈希 `Gather`；
- **资源需求**：**几乎零 FLOPs**，纯拼**随机访存带宽与内存容量**；当静态记忆表卸载在主机 DRAM 时，核心瓶颈变成 **PCIe DMA 带宽与异步预取隐藏延迟**；
- **体量对比**：单 token 查词表只搬运 `D × bytes`（例如 `D=4096` BF16 仅 8 KB），本身耗时极微，但当词表 `V` 高达 150K–256K 或带百亿级 Engram 表时，它对**静态容量布局**影响很大。

### 1.3 Prefill（预填充）：为什么是计算密集型？

拿到完整 Prompt 的 `S` 个输入 token 后，因为全部输入已知，所有位置可以在因果掩码保护下**一次并行前向计算**，并把每层的历史 `K / V`（或 MLA 潜向量 / 线性状态）写入缓存：

- **线性投影形态为标准大 `GEMM`**：假设批次总输入 token 数为 `T = B · S`（常见数百到数万），投影层执行的矩阵乘是 `[T, D] × [D, D']`。一份权重矩阵 `W` 从 HBM 搬进片上缓存后，会被 **`T` 个 token 重复乘加 `T` 次**！
- **极高的算术强度**：当 `T` 达到几百上千时，每搬 1 字节权重能撬动数百到上千次浮点运算，远高于硬件拐点（下一篇将精确推导），**Tensor Core / Cube 矩阵计算单元被彻底喂饱**，因此 Prefill 呈现典型的**计算密集型（Compute-bound）**特征；
- **长序列的二次算力压力**：除了线性层与 `S` 呈线性增长外，标准 Full Attention 的 `Q · Kᵀ` 与 `P · V` 随 `S²` 二次暴涨——这也是前两卷各大模型在 1M 长度上全面转向线性/稀疏索引注意力的根本原因。

### 1.4 Decode（自回归解码）：为什么是访存密集型？

Prefill 产出第 1 个输出 token 后，模型进入**自回归循环**：必须先算出第 `t` 个 token，才能把它作为输入去算第 `t+1` 个 token。这种串行数据依赖彻底改变了运算形态：

- **线性层退化为 `GEMV` / 瘦长 `GEMM`**：当单请求（`B=1`）解码时，输入矩阵退化成单个行向量 `[1, D]`。为了吐出这 **1 个 token**，芯片必须把整份激活参数权重（如 32B 模型 BF16 为 **64 GB**）从 HBM 完整搬进片上一次，结果每字节权重只做约 **1 次浮点运算**（算术强度 ≈ `1 FLOPs/Byte`），矩阵计算单元 99% 以上的时间都在空等数据！
- **Attention 每步重读全量历史 KV**：除了权重，每生成一个新 token，当前 `q_t` 还要和之前累积的全部 `S` 个历史 `K / V` 做点积与加权和——**上下文越长、并发越大，每步从 HBM 搬运 KV Cache 的字节数就越惊人**；
- **本质结论**：小到中等并发下的 Decode 是彻头彻尾的**访存带宽密集型（Memory-bandwidth-bound）**，速度天花板死死受限于 **HBM 带宽（GB/s）**而非峰值算力（TFLOPS）。

### 1.5 LM Head 与采样后处理：大词表投影 + 归约 + 同步点

- **超大词表投影**：最后一个线性层把隐藏向量 `[B, D]` 映射为全词表 logits `[B, V]`。在 Prefill 阶段必须**只切出每个序列最后一个 token** 再送入 LM Head，否则 `[B·S, V]` 会瞬间撑爆算力与显存；即便在 Decode 阶段，当 `V = 152,064`、`D = 5120` 时，单单 LM Head 一层权重在 BF16 下就有 `1.56 GB`，小激活模型（如 6B–12B 激活的 Flash 模型）里它占的带宽比例相当可观；
- **采样归约与 Host-Device 同步**：Softmax、Temperature 缩放、Top-K / Top-P 排序与多项式抽样（概率基础篇已推导数学细节）属于**规约与访存型算子**；更重要的是，每步结束常常需要把新生成的 Token ID 从设备侧拷回主机侧（**D2H 同步**）判断是否命中 `EOS` 或停止词，如果同步处理不当，会造成明显的 CPU 调度气泡。

## 2. 一张表看清各阶段资源账与推理核心指标

| 阶段 | 核心计算形态 | 主要瓶颈资源 | 权重复用度 | 直接对应的核心 SLO 指标 |
|---|---|---|---|---|
| **Tokenize** | 字符串正则 / BPE 合并 | **CPU 单核算力** | — | 计入 **TTFT**（首字延迟） |
| **Embedding / Engram** | 离散索引 **Gather** | **随机访存 / PCIe 带宽** | 极低 | 计入 **TTFT** 与每步 **TPOT** |
| **Prefill** | 大矩阵乘 **`GEMM`** + 写 KV | **GPU/NPU 峰值算力（TFLOPS）** | 极高（`B·S` 倍） | 决定 **TTFT** 主体 |
| **Decode** | **`GEMV` / 瘦 GEMM** + 读全量 KV | **HBM 访存带宽（GB/s）** | 极低（`B` 倍，KV 为 `1` 倍） | 决定 **TPOT / ITL**（字间延迟） |
| **LM Head + 采样** | 大词表投影 + 归约 + D2H | **大词表带宽 + CPU/GPU 同步** | 低 | 计入每步 **TPOT** |

三个必须牢记的推理观测指标定义：

- **TTFT（Time To First Token，首字延迟）**：从收到请求到吐出第 1 个 token 的耗时，主要由排队等待 + Tokenize + **Prefill** 决定；
- **TPOT / ITL（Time Per Output Token / Inter-Token Latency，字间延迟）**：生成阶段平均每吐 1 个 token 的耗时（其倒数即单用户阅读体感速度 `tokens/s`），主要由 **Decode 单步访存耗时** 决定；
- **系统总吞吐（System Throughput，tokens/s）**：单位时间内集群为所有并发用户合计产出的总 token 数——**提高并发 Batch 能大幅拉升系统总吞吐，但往往会轻微推高单用户的 TPOT**，这就是推理系统永恒的“延迟-吞吐权衡”。

下一篇[算力分析与 Roofline 模型：FLOPs、访存量与时延下界](/learn/inference/cost-model)将把这里的定性判断彻底数字化，推导出精确的 FLOPs、访存字节、算术强度、硬件拐点与理论时延下界。

## 参考与修订

- [Kwon et al., Efficient Memory Management for Large Language Model Serving with PagedAttention (vLLM)](https://arxiv.org/abs/2309.06180)
- [Austin et al., How to Scale Your Model: Inference Chapters (JAX Scaling Book)](https://jax-ml.github.io/scaling-book/inference/)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：按推理全链路拆解 Tokenize、查词表/Engram Gather、Prefill 计算密集、Decode 访存密集与 LM Head/采样同步的运算特点与资源需求，并映射至 TTFT/TPOT 指标，配双主题架构图 `theory-stages-svg` |
