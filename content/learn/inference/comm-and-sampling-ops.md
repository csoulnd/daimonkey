---
title: "通信融合原语与采样 / 投机验证算子"
type: guide
domain: inference
status: active
one_liner: "拆解定制 AllReduce、昇腾 MC2 通算融合、大词表过滤、设备抽样与结果回传。"
prereq: [moe-execution-and-grouped-gemm]
related: []
sources:

  - https://github.com/vllm-project/vllm/tree/main/vllm/distributed/device_communicators
  - https://github.com/vllm-project/vllm/tree/main/vllm/v1/sample
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 通信融合原语与采样 / 投机验证算子

到了第七卷最后一篇，我们已经看清了逐元素、量化 GEMM、标准 Paged/FIA、MLA/稀疏/GDN 以及 MoE 全链路五大算子族。但在真实多卡生产部署中，还有位于**层间同步**与**生成末尾**的两类算子值得在 Profiler 中分开计时：

1. **多卡 TP 通信与通算融合原语**：以每层两次 AllReduce 为例，小包卡延迟、大包卡串行；
2. **大词表采样与投机验证核**：词表过滤、抽取 ID 和把结果送回主机，分别花了多少时间？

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

以 MC2 为例，`npu_mm_all_reduce_base` 允许矩阵乘与归约分块流水。若通信能在后续矩阵块计算时推进，关键路径上暴露的通信时间就会缩短。需要前置收集输入时，还可考察 `npu_all_gather_base_mm`。能否命中融合路径、尾部还有多少等待，要结合切分方式、形状和实际执行记录判断。

## 2. 缩小了候选集，为什么还没有 token ID？ {#2-大词表免排序采样算子150k256k-vocab}

[GLM-5](https://huggingface.co/zai-org/GLM-5/blob/main/config.json) 的 vocab_size 为 154880，[Qwen3-8B](https://huggingface.co/Qwen/Qwen3-8B/blob/main/config.json) 为 151936。以 GLM-5 的一行完整 logits 为例，假设 FP32，原始数据占 154880 × 4 = 619520 B，即 605 KiB。这里按模型配置计算，未计分片、填充或中间副本。

### 2.1 选出候选与抽取一个 ID {#21-为什么朴素-argsort-在生产中不可接受}

假设四个词的概率依次为 [0.5, 0.3, 0.15, 0.05]。只开 Top-P，阈值 0.75，前两个词的累计概率达到 0.8。保留后重新归一化，抽中它们的概率分别为 0.625 和 0.375。**过滤决定谁能入选，抽样决定这次选谁。** 全排序能实现这种筛选，实际是否排序取决于后端。

### 2.2 看一次 Ascend V2 的普通采样 {#22-双栈高速采样方案}

<div id="va-filter"><strong>logits → 惩罚与温度处理 → 候选过滤 → 抽取 ID → 按有效数返回</strong></div> {#va-filter}

固定下方版本，选普通文本生成、无投机、VA 对应覆盖已注册的路径。core 的 Sampler 先检查后端与采样参数。即便有 FlashInfer，可用性也受贪心请求、显式 seed 和处理后 logprobs 等条件限制。沿 VA 的分步路径看两个独立选择。

**第一步 · 过滤。** 默认掩码为负无穷且硬件支持时，下方源码中的 NPU 分支返回过滤后的 logits。两项都关闭时原样返回。非默认掩码或缺少能力时另走参考实现。
```python
if k is None and p is None:
    return logits
return torch_npu.npu_top_k_top_p(logits, k=k, p=p)
```

**第二步 · 抽样。** 上游入口名为 gumbel_sample，VA 可将它映射到 categorical_sample。温度为零取贪心结果，否则按概率质量抽样。假设采样器看到 GLM-5 完整词表，每块 8192 项，向上取整为 19 块，再补到 32 块，满足本版上限 64。还需硬件支持 FUSED_CATEGORICAL_SAMPLING 才走融合分支，否则分步执行。单核抽样不包含前面所有 logits 处理和过滤。

**主机在哪里重新参与？** 普通生成无需为抽取一个 ID 把整行 605 KiB logits 搬回 CPU。AsyncOutput 可以异步拷回 ID、有效数量和按需返回的 logprobs，读取结果前仍需等待就绪。可对照[请求篇的输出处理](/learn/inference/ascend-token#request-objects)。

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/sample/sampler.py#L265-L355">core · Sampler 分派</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/triton_kernel_overrides.py#L125-L159">VA · 抽样覆盖</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/triton_kernel_overrides.py#L228-L236">VA · 过滤覆盖</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/sample/apply_top_k_top_p.py#L14-L90">过滤分支</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/sample/categorical_sample.py#L16-L33">词表分块常量</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/sample/categorical_sample.py#L597-L729">抽样分支</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/async_utils.py#L147-L219">结果回传与裁剪</a></li></ul></details>

## 3. 投机验证能省掉哪一段等待？ {#3-零同步投机解码验证核rejectionsampler}

在标准随机投机验证中，目标分布为 p，草稿分布为 q。对从 q 抽出的候选 d，接受概率是 min(1, p(d) / q(d))。按顺序保留首个拒绝位置之前的草稿，在拒绝处从归一化的正残差 max(p − q, 0) 补采。若全部接受，目标模型可再给出一个奖励 token。贪心验证另按目标选择判断。

设备端验证可以避免把每个候选的分布逐次传给 CPU 判定。下一轮可在设备侧复用结果，主机调度、结果回传与图捕获条件仍需独立检查。

---

用[性能与精度评测](/learn/inference/eval-intro)检验优化时，固定采样参数和输入分布，分别比较设备耗时、输出等待与端到端 TPOT。

## 参考资料
- [vLLM Distributed Device Communicators (`custom_all_reduce` / `symm_mem`)](https://github.com/vllm-project/vllm/tree/main/vllm/distributed/device_communicators)
- [vLLM V1 Sampler & RejectionSampler (`vllm/v1/sample/`)](https://github.com/vllm-project/vllm/tree/main/vllm/v1/sample)
- [vllm-ascend MC2 MatMul-AllReduce & NPU Sampling](https://github.com/vllm-project/vllm-ascend)
