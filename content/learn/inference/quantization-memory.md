---
title: "系统视角量化优化：精度、显存与吞吐权衡"
type: guide
domain: inference
status: active
one_liner: "从离线准备、加载期 Marlin/NZ 重排到线上选型，权衡量化对精度、显存与吞吐的影响。"
prereq: [long-context-serving]
related: []
sources:

  - https://docs.vllm.ai/en/latest/features/quantization/
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 系统视角量化优化：精度、显存与吞吐权衡

第二卷《数值格式与量化基础》已经讲透了 FP8/INT8/INT4 的位编码、对称/非对称映射以及 `W8A8C8` 记法；第五卷 Roofline 也用数学证明了减半搬运字节对 Decode 访存墙的直接加速效果。但真正到了线上部署选型时，工程师面对的是一套复杂的**三维权衡**：**怎么选量化方案才既不掉点、又能装得下、还能把硬件真跑快？为什么有时候上了 INT4 量化，大并发吞吐反而变慢了？**

本篇站在**推理系统与引擎视角**（底层矩阵乘核留到第七卷），完整打通量化的“离线准备 → 加载重排 → 线上选型”全链路。先看全景图：

```learn-diagram
sys-quant-system
```

## 1. 为什么量化不是“把权重存小一点”那么简单？

推理引擎加载一份量化 Checkpoint 后，必须解决三个极其关键的系统工程问题，否则非但不能提速，还会引入灾难性的额外开销：

### 1.1 敏感层白名单回退高精度

并非模型里每一层都适合低比特量化。生产量化配置（`quantization_config`）普遍会自动跳过几类对数值扰动极度敏感的模块，保留 BF16/FP16：

- **Embedding 与 LM Head**：首尾映射直接决定词表语义与最终概率分布；
- **MoE Router（门控层）**：极微小的数值抖动就会让 Top-K 选出完全不同的专家，引发雪崩式掉点；
- **RMSNorm 与 MLA 潜向量极小投影层**：参数量极小（省不了多少显存），但对深层数值稳定至关重要。

### 1.2 加载期一次性权重重排（`process_weights_after_loading`）

磁盘上存的量化权重（如 Safetensors 里的标准行主序 INT4/FP8）**几乎永远不是 GPU Tensor Core 或昇腾 Cube 最爱吃的内存排布**！

- 如果等到线上每次推理再去转排布或逐位解包，性能会血崩；
- 因此现代框架（vLLM 与 `vllm-ascend`）都在**模型启动加载完毕后，一次性执行 `process_weights_after_loading()`**：
  - **NVIDIA GPU 侧**：把 INT4/FP4 权重按 **Marlin / CUTLASS** 专属的位交错格式重新打包，让在线反量化只需几条极轻位运算就能直接喂进 Tensor Core 寄存器；
  - **昇腾 NPU 侧**：把权重矩阵从通用 ND 布局离线转换为达芬奇硬件原生的**分形 NZ 布局**，消除在线搬运与格式转置瓶颈。

### 1.3 在线动态量化的“零额外访存”红线

在 `W8A8_DYNAMIC`（昇腾主力）或 `Block-wise FP8`（DeepSeek 路线）中，**激活值是在推理现场实时量化**的：

- 如果先算完 `RMSNorm` 把 BF16 激活写回 HBM，再起一个独立 `Quantize` 核把它读出来转 INT8/FP8 写回 HBM，一来一回多出两趟昂贵的 HBM 读写，收益瞬间缩水；
- 因此系统层必须把 **「前序算子 + 动态量化」做紧融合**（如 `Add + RMSNorm + DynamicQuant`、`SwiGLU + Quant`），让量化在片上寄存器/UB 里顺手完成，只把压缩后的低精度激活落回 HBM！

## 2. 为什么大并发下 `W4A16` 有时候反而比 `FP8 / W8A8` 慢？

这是推理系统选型中最经典的反直觉现象，用第五卷的 Roofline 一眼就能看穿：

- **中小并发（Decode Memory-bound）**：核心瓶颈是“把权重从 HBM 搬进片上”。`W4A16` 权重只有 `FP8` 的一半、只有 `BF16` 的 `1/4`，搬运快得多，因此单用户或中小并发下 `W4A16` 的 TPOT 往往是最快的！
- **大并发或重 Prefill（Compute-bound）**：一旦 Batch 拉大跨过 Roofline 拐点，瓶颈转为**芯片矩阵峰值算力**。此时：
  - **`W4A16`** 的矩阵乘依然跑在 **FP16/BF16 算力档位**（不仅没有翻倍算力，还要额外付出在线 `INT4 → FP16` 反量化指令开销），算力天花板远低于原生低精度；
  - **`W8A8`（GPU FP8 / 昇腾 INT8）** 则直接开启硬件 **2× 峰值算力**（如 H100 FP8 1979 TFLOPS vs BF16 989 TFLOPS），同时兼顾 `2×` 显存/带宽缩减——因此在大并发吞吐和 Prefill TTFT 上全面胜出！

## 3. 生产级量化方案三维选型指南

| 量化方案 | 显存压缩 | 硬件算力增益 | 典型掉点风险 | 最适合的生产场景与生态 |
|---|---|---|---|---|
| **FP8（W8A8 / Block-128）** | 权重 ↓2× | **2× 峰值算力** | 极低（几乎无损） | **Hopper / Blackwell GPU 大集群全场景主力**（DeepSeek / GLM / MiniMax） |
| **INT8 `W8A8_DYNAMIC`** | 权重 ↓2× | **2× Cube 算力** | 低（逐 token 抗离群值） | **昇腾 910B/C 集群高并发主力方案** |
| **W4A16（AWQ / GPTQ / Marlin）** | 权重 **↓4×** | 无（走 FP16 算力） | 中低（需校准集） | **显存紧缺、卡数受限或中小并发极致低 TPOT**（私有化/边缘部署） |
| **FP4（NVFP4/MXFP4）与 W4A8** | 权重 **↓4×** | **最高 2–4× 算力** | 中（数学/代码需严格校验） | **新一代 Blackwell 与昇腾超大 MoE 极致降本** |
| **KV Cache 量化（C8 / C4）** | **KV ↓2–4×** | 提 Decode 带宽上限 | 需关注长程大海捞针精度 | **64K–1M 长上下文并发撞显存墙时必开**（可与任意权重量化正交叠加） |

### KV 改用 FP8，为什么整卡显存不会减半？ {#operator-case}

以 62 层、8 个 KV 头、头维 128 为例，TP=4 均分 KV 头。8192 个输入位置共 2 × 62 × 8 × 128 × 8192 个元素。固定权重、负载和缓存初态，关闭投机，只将每元素 2 B 的 BF16 换成 1 B 的 FP8，记录缩放方案。

仅算已写入的 prompt 数据，逻辑总量从 1984 降到 992 MiB，每 rank 从 496 降到 248 MiB，未计 scale 和页管理。减半的是 KV 元素占用，权重不变，缩放因子还会占用空间。反量化也有开销，因此要对照 TTFT、TPOT、输出吞吐和失败数。固定输入先做[跨页精度检查](/learn/inference/accuracy-eval-methods#execution-case)，再查长文检索和任务得分。

除了用量化把每次搬运的权重变小，还有另一条截然不同的思路可以突破 Decode 带宽墙：**既然权重读一次的耗时省不掉，能不能读一次权重就同时吐出好几个 token？** 这正是下一篇[投机解码系统机制：Draft/MTP/Eagle 与验证回滚](/learn/inference/speculative-decoding)要讲的魔法。

## 参考资料
- [vLLM Quantization Documentation](https://docs.vllm.ai/en/latest/features/quantization/)
- [vllm-project/vllm-ascend Quantization Support](https://github.com/vllm-project/vllm-ascend)
