---
title: "投机解码系统机制：Draft/MTP/Eagle 与验证回滚"
type: guide
domain: inference
status: active
one_liner: "拆解 Draft/MTP/Eagle 起草、主模型并行验证、KV 精准回滚与高并发自适应退让。"
prereq: [quantization-memory]
related: []
sources:

  - https://arxiv.org/abs/2211.17192
  - https://arxiv.org/abs/2401.15077
  - https://docs.vllm.ai/en/latest/features/spec_decode/
version: "v0.1"
---

# 投机解码系统机制：Draft/MTP/Eagle 与验证回滚

目标模型一次算了 5 个位置，为什么只发出 3 个 token，最后一个还没有自己的 KV？第二卷的拒绝采样解释精确算法如何保持目标分布，这里看系统怎样让已提交的序列和缓存对齐。

低并发 Decode 若受权重带宽限制，可以用富余算力同时验证多个位置。能否提速取决于额外起草成本、验证耗时和实际接受长度。

先看它在推理系统内的完整数据流与显存回滚闭环：

```learn-diagram
sys-spec-decode
```

## 1. 主流起草器（Draft）的三条工程演进路线

同样的接受长度，起草耗时越高，收益越小。独立草稿模型还需要额外权重、词表对齐和缓存。下面比较三种起草方式。

1. **原生内置多步预测头（MTP / DFly2）**：
   - 如 DeepSeek-V3/V4、混元 **HY4-Preview（MTP）** 与 **HY4-Flash（DFly2 草稿器）**，在预训练/后训练阶段就随主干一同训练好轻量化预测头；
   - 可利用目标模型特征起草，具体输入、附加权重和缓存取决于模型实现。
2. **特征层轻量草稿头（EAGLE-2 / EAGLE-3）**：
   - 利用目标模型的中间特征和 token 信息预测候选。树形候选还要处理分支可见性，不能直接套用下面的单链回退。
3. **检索式起草（N-gram / Suffix Decoding）**：
   - 从已有序列匹配后缀并提议续写，省去神经草稿模型前向，仍有检索和数据搬运成本。

## 2. 多算的 KV 怎么回退？ {#2-验证零同步提交与-kv-精准回滚}

以下固定单请求、单链、普通分页注意力，没有 EOS、抢占或长度截断。只跟踪目标模型，草稿器的缓存另计。

### 2.1 目标模型单次验证（Target Verification）

假设草稿器猜出了 `k = 4` 个词 `[d₁, d₂, d₃, d₄]`，ModelRunner 将 `[上步已确认末词, d₁, d₂, d₃, d₄]` 共 **5 个 token** 作为一个小片段送入目标模型前向：

- 在因果掩码下，一次前向产出 5 行 logits，经采样规则得到目标分布 p₁..p₅。
- 以下用有草稿分布 q 的标准随机拒绝采样，取首个拒绝点，后续行不再用于提交。贪心验证则比较目标选词。
  - 若 d₁、d₂ 被接受，d₃ 被拒绝，从残差分布 `norm(max(0, p₃ − q₃))` 补采 c₃。本步新增 [d₁, d₂, c₃]。
  - 若 4 个草稿全部接受，从 p₅ 再采一个 Bonus Token，本轮新增 5 个 token。
  - 若首个候选就被拒绝，按同一拒绝采样规则从归一化的正残差分布补采一个 token。

### 2.2 显存管理器如何做 KV Cache 精准截断回滚？

对照[上方槽位图](#spec-slots)，起点已有 10 个有效 KV，末词 x 已输出、尚未前向。接受两个草稿时，**新写且有效的是 x、d₁、d₂，新增输出却是 d₁、d₂、c₃**。c₃ 来自读入 d₂ 的那行 logits，写入槽 13 的仍是 d₃ 的 KV。

回退后有效长度为 15 − 2 = 13。下次把 c₃ 作为输入，若块映射未变，就覆盖槽 13。槽 14 即使仍有旧值，也不能作为有效前缀读取。能否跨请求复用还取决于完整块、前缀匹配和缓存策略。跨块回收时机由管理器决定，递归状态还需单独支持恢复或按接受长度提交。

## 3. 怎样判断投机解码是否值得开启？ {#3-系统工程红线为什么高并发下必须自适应关闭投机解码}

### 一次验证更慢，为什么生成反而可能更快？ {#operator-case}

固定目标模型、采样规则、KV 精度和输入负载。分别关闭和启用投机，记录起草、验证、回滚、每轮提交数及额外显存。

沿用上面四个候选接受前两个的例子。假设起草、验证与提交共用 42 ms，提交 3 个 token，折合 14 ms/token。若第一项就拒绝，同样 42 ms 只产出一个。对照普通 Decode 的 20 ms/token，前者节省时间，后者更慢。这是教学轮次，整段应以总耗时除以实际提交总数。

固定前缀核对目标 logits 和回滚后的 KV，贪心时比较选词，随机采样时用重复试验比较分布和任务质量。再按并发档位检查[整场吞吐、延迟与失败数](/learn/inference/perf-benchmark-metrics#request-case)。

### NPU 已经验证完，谁来确认长度？ {#spec-commit}

固定 VA cf80a9ee 与 core f990bbe3，取 MRV2 普通自回归、同步调度、单流水段、每步额外采样 1 个 token 的 MTP 分支。四个候选是教学设定。启用其他 proposer、异步调度或特殊采样时，字段和时机会不同。

```text
Worker · AscendMTPSpeculator
  ↓ 上轮提议 → 本轮安排的草稿
NPUModelRunner.sample
  ↓ 目标 logits + 批次 + 可用的 draft logits
RejectionSampler → IDs / 数量 / 拒绝数
  ↓ AsyncOutput · 异步复制，取结果时等待
EngineCore · Scheduler.update_from_output
  ↓ 校正计算进度 → 处理新 token 与停止条件
```

VA 将普通 MTPSpeculator 映射到 AscendMTPSpeculator。没有草稿或验证器时 sample 走普通采样。设备端得到结果后，core 可把回传与下一次提议重叠。取回结果仍有同步点，设备计数与调度器的请求进度各自维护。

```python
# 简化转写，仅限当前有效结果且计算进度为正
accepted = max(len(generated_token_ids) - 1, 0)
rejected = len(scheduled_spec_token_ids) - accepted
request.num_computed_tokens -= rejected
```

这里扣掉的是首拒及其后全部草稿。以 VA 的 NZ 写入路径为例，slot mapping 决定实际写入位置。调度器校正计数本身不清零 HBM。接下来可看[变长批次如何分派到执行图](/learn/inference/compilation-execution)。

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/spec_decode/__init__.py#L69-L116">VA · MTP 类映射与构造</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1393-L1409">VA · sample 分支</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/spec_decode/rejection_sampler.py#L304-L333">core · 验证输入</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L2507-L2586">core · 输出复制与下一轮提议</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/async_utils.py#L201-L218">core · 主机取回有效输出</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L2807-L2818">core · 调度器扣减</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/block_table/compute_slot_mappings.py#L105-L117">VA · 单卡槽位映射</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/attention_v1.py#L1939-L1954">VA · NZ 缓存写入</a></li></ul></details>

## 参考资料
- [Leviathan et al., Fast Inference from Transformers via Speculative Decoding (ICML 2023)](https://arxiv.org/abs/2211.17192)
- [Li et al., EAGLE: Speculative Sampling Requires Rethinking Feature Uncertainty](https://arxiv.org/abs/2401.15077)
- [vLLM Speculative Decoding Documentation](https://docs.vllm.ai/en/latest/features/spec_decode/)
