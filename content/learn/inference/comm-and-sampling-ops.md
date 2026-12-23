---
title: "通信融合原语与采样 / 投机验证算子"
type: guide
domain: inference
status: active
one_liner: "拆解定制 AllReduce、昇腾 MC2 通算融合、免排序大词表采样与零同步投机验证核。"
prereq: [moe-execution-and-grouped-gemm]
related: []
sources:

  - https://github.com/vllm-project/vllm/tree/main/vllm/distributed/device_communicators
  - https://github.com/vllm-project/vllm/tree/main/vllm/v1/sample
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 通信融合原语与采样 / 投机验证算子

到了第七卷最后一篇，我们已经看清了逐元素、量化 GEMM、标准 Paged/FIA、MLA/稀疏/GDN 以及 MoE 全链路五大算子族。但在真实多卡生产部署中，还有位于**层间同步**与**生成末尾**的两类算子常常在 Profiler 里异军突起，悄悄吃掉 10%–25% 的端到端时间：

1. **多卡 TP 通信与通算融合原语**：每层两次同步 AllReduce，小包卡延迟、大包卡串行；
2. **大词表采样与投机验证核**：词表膨胀到 150K–256K 后，朴素排序采样和 CPU 同步判定会直接拖慢轻激活模型的 TPOT！

先看这两端关键算子的双栈对比全景图：

```learn-diagram
op-comm-sample-svg
```

## 1. 集合通信与通算融合：打破 TP 多卡同步墙

每层的集合通信次数取决于切分方式。例如 80 层且每层恰有两次独立 AllReduce，才得到每步 160 次。融合、序列并行和专家并行都可能改变这个计数。

### 选了八个专家，就要跨卡发送八次吗？ {#operator-case}

先分清输出投影的部分和与发给专家的激活。两种通信的目标不同。

- **投影归约**取 TP=4。假设用 BF16 汇总每个 rank 的局部输出，一行 `3072 × 2 = 6144 B`，即 6 KiB。2048 行是 12 MiB。这里算的是每个 rank 的归约输入，链路流量还取决于算法和拓扑。
- **专家交换**另设纯 EP=4，将 256 个专家按编号连续均分。教学路由为 `0、1、64、65、128、129、192、193`。从 rank 0 发起时，两条本地、六条远端，目的地只有三个远端 rank。若后端按目的 rank 去重，同一 token 的激活只需向每个远端 rank 发一次，再由目的端分给本地专家。实际还要看元数据和回传。

分析时间线时，分别标出投影归约、专家分派和结果回收。只数专家个数，无法推算链路实际传输了多少字节。

两大生态针对这个痛点演化出了各具代表性的“破墙利器”：

### 1.1 NVIDIA / `vllm`：低延迟定制 P2P 核 + 编译期图融合

- **`custom_all_reduce` & `symm_mem`（`vllm/distributed/device_communicators/`）**：
  - 标准通用集合通信库（NCCL）面向大张量吞吐调优，但小包启动延迟偏高；
  - vLLM 为机内 NVLink P2P 环境手写了定制 **`custom_all_reduce`**（以及新一代基于对称内存的 `symm_mem` 核），直接绕过通用调度开销、支持单跳/双跳极低延迟 P2P 读写，并且**原生兼容 Piecewise CUDA Graph 捕获与重放**；
- **跨边界图融合（`fuse_allreduce_rms`）**：
  - 通过 `vllm/compilation/` 的 Functional IR Pass，把 `AllReduce` 刚出炉的数据无缝送入融合的 `Residual Add + RMSNorm + FP8 Quant` 核，省掉多趟 HBM 往返。

### 1.2 昇腾 / `vllm-ascend`：MC2 核内通算融合大算子

昇腾在多卡 TP 优化上走出了一条极具杀伤力的**核内切块流水（MC2，MatMul-Communication Fusion）**路线：

- **`npu_mm_all_reduce_base`（MatMul + AllReduce 融合，`VLLM_ASCEND_ENABLE_MATMUL_ALLREDUCE=1`）**：
  - 传统做法是等整张 `O-proj` 或 `FFN down-proj` 矩阵乘全部算完写回 GM，再发起一次全量 HCCL AllReduce——计算与通信完全串行；
  - MC2 大算子把矩阵输出切分成若干块 Tile：**Cube 单元刚算完第 0 块，片上通信引擎立刻把它发上 HCCS 互联做 AllReduce，与此同时 Cube 毫不间断继续算第 1 块！** 整个通信过程被深度折叠进矩阵计算耗时之中；
- **`npu_all_gather_base_mm`（AllGather + MatMul 融合）**：
  - 反向对称：面对需要前置 `AllGather` 收集激活再做矩阵乘的场景，边收激活分片边喂进 Cube 计算，双向消除通信空窗。

## 2. 大词表免排序采样算子（150K–256K Vocab）

2026 年主流模型的词表尺寸普遍来到 **128K–256K**。当 LM Head 吐出 `[B, V]` 的 logits 后，如何极快地完成 Temperature 缩放、Penalties 惩罚与 Top-K / Top-P 过滤抽样？

### 2.1 为什么朴素 `argsort` 在生产中不可接受？

朴素实现把整行 20 万个概率从大到小做一次全量 `O(V log V)` 排序，再算前缀和截断 Top-P。在 `6B–12B` 激活的 Flash 模型里，整层 Transformer 计算才几十微秒，一次大词表全量排序竟然能霸占近毫秒级的宝贵时间！

### 2.2 双栈高速采样方案

- **`vllm`（`vllm/v1/sample/`）**：
  - `sampler.py` 对 `temperature == 0` 走极简 **Greedy `argmax` 快路径**；
  - `topk_topp_sampler.py` 接入 **FlashInfer sorting-free Top-K / Top-P 采样核**——利用基于概率阈值的迭代二分筛选（Dual-Pivot / Rejection 过滤）与 **Gumbel-Max 技巧**，**完全跳过全量排序**，直接在 `O(V)` 级别一遍扫出合法采样结果；
- **`vllm-ascend`（`patch_sampler.py` & `sample/`）**：
  - 依托设备端融合算子 **`npu_top_k_top_p`**（以及 MRV2 下的昇腾 Triton-native 采样与惩罚核），把温度缩放、Softmax、Top-K/Top-P 过滤与抽样一气呵成锁在设备端执行，彻底消灭碎算子派发与 Host 交互。

## 3. 零同步投机解码验证核（`RejectionSampler`）

第六卷《投机解码系统机制》中，我们强调了验证提交不能引入 CPU-GPU 同步等待。真正把这步落地的，正是设备端的 **`RejectionSampler`** 核（`vllm/v1/sample/rejection_sampler.py`）：

- 传统朴素写法把草稿概率和目标概率拷回 CPU 用 Python `for` 循环逐词比对接受与否，每步都会打断 GPU 流水线、破坏 CUDA/ACL Graph；
- 生产核（vLLM 的 **Triton `rejection_sampler`** 与 `vllm-ascend` V2 适配核）把整个验证逻辑搬到设备端并行执行：
  1. 并行比较每个草稿位置的 `u < p(d_i) / q(d_i)`，找出每条请求**第一个被拒绝的位置**；
  2. 在拒绝位立即从归一化残差分布 `norm(max(0, p - q))` 采出 **Recovered 修正词**，全接受时输出 **Bonus 奖励词**；
  3. 配合 **Model Runner V2**，接受数量与新 Token IDs 全程留在设备端，下一步输入准备直接消费，真正实现**零 Host 同步阻塞 + 全程图模式兼容**！

---

到这里，第七卷《推理核心算子与硬件后端》全部 7 篇正式收官！我们对照 `vllm` 与 `vllm-ascend` 真实代码，把从 `CustomOp` 分发、逐元素融合、量化 GEMM、Paged/FIA、MLA/稀疏/GDN、MoE 全链路到通信融合与采样验证的全部核心执行层彻底打通。

一切架构、系统与算子优化上线前，都必须经受最严格的科学与工程检验——最后一卷[评测：推理性能与精度评测全景](/learn/inference/eval-intro)将系统梳理当下最主流的**性能与精度评测指标、无损验证方法与权威评测数据集**！

## 参考资料
- [vLLM Distributed Device Communicators (`custom_all_reduce` / `symm_mem`)](https://github.com/vllm-project/vllm/tree/main/vllm/distributed/device_communicators)
- [vLLM V1 Sampler & RejectionSampler (`vllm/v1/sample/`)](https://github.com/vllm-project/vllm/tree/main/vllm/v1/sample)
- [vllm-ascend MC2 MatMul-AllReduce & NPU Sampling](https://github.com/vllm-project/vllm-ascend)
