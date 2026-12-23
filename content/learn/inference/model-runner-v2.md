---
title: "Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构"
type: guide
domain: inference
status: active
one_liner: "对照 V1 拆解 Model Runner V2：状态解耦、GPU 原生与 Ascend V2。"
prereq: [framework-lifecycle]
related: []
sources:
  - https://vllm.ai/blog/model-runner-v2
  - https://github.com/vllm-project/vllm
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构

[V1 骨架篇](/learn/inference/framework-lifecycle)介绍了谁调度、谁执行。这一篇只进 Worker 看一次前向。假设调度器给两条请求分了 1 和 4 个位置。为什么本轮有 5 个输入，却只取 2 行隐藏状态，最后甚至只返回 1 个 token？

这里的 **V2 是 Model Runner 的代际**。它仍在 V1 EngineCore 下工作。先对照两代执行器，再在[混批实验](#mrv2-lab)里点选 b127 和 b128，观察连续两个位置为什么写到相距很远的 KV 槽。

```learn-diagram
sys-mrv2-compare
```

## 1. 为什么有了 V1 之后，还要重写 Model Runner V2？

旧 Runner 的 Persistent InputBatch 让请求的历史状态与这一步的批内顺序共用布局。某条请求结束，留下一个空洞。为了把活跃请求排紧或让解码排在预填充前面，主机可能需要搬移其他请求的状态行，同时维护 CachedRequestState。

如果每次模型前向很短，整理块表、位置和采样参数的时间就更显眼。再加上异步调度或投机验证，主机决定下一步工作时，设备可能还没算出上一步实际接受了多少 token。V2 把**跨步保留的状态**与**本步需要的排列**分开，让设备能接着前一步的结果工作。

## 2. Model Runner V2 的三大设计哲学

### 2.1 状态与输入彻底解耦：`RequestState` 固定槽位池 + `req_indices`

图中的 req_indices 表示行映射概念。这个版本用 idx_mapping。假设 A、B 在 RequestState 中分别占槽 7、2。本步按 A、B 排列，映射就是 [7,2]。若下一步只调 B，批次行变成 0，状态槽仍是 2。请求移除后槽可复用。这个 2 与 KV 写入位置无关。

### 2.2 大状态张量的零全量拷贝更新：`StagedWriteTensor`

看 add_request 的写入。新请求把已知 token 写进 all_token_ids 的指定行，长度计数也可以单独更新，再由 apply_staged_writes 提交。相比每步搬整张历史表，更新范围随变化量走。不同字段可能使用不同缓冲区，不能据此断定整轮只有一次传输。块号由独立的 BlockTables 管理。

### 2.3 真正的 Async-First 与设备端闭环

A 本步的输入 a 是上一步采出的 token。Runner 可以直接读 last_sampled_tokens，无需主机把它取回再发下去。另一方面，客户端仍要收到有效结果，主机也要维护调度状态。VA 的 sample_tokens 在上游采样后记录设备到主机传输的就绪点。是否能重叠取决于依赖和配置。

## 3. 昇腾 `vllm-ascend` 的 V2 落地（`vllm_ascend/worker/v2/`）

固定 VA cf80a9ee 对应 core f990bbe3，选普通文本 decoder、Eager、非 LM-head TP，不取 prompt logprobs。上面的 M2.5 折叠图保留 v0.30.0 的单层例子，下面沿当前快照读混批实验。

### 谁创建执行器，谁决定批内顺序？ {#runner-state}

VA · NPUWorker._make_model_runner 为普通模型创建 NPUModelRunner(GPUModelRunner)。基类名保留 GPU，实际传入的是 NPU 设备。VA 在 execute_model 中调用上游主流程，后续对 self 的调用仍会进入子类覆盖的方法。

core · execute_model 先处理结束请求，再加入 scheduled_new_reqs、更新 scheduled_cached_reqs 并提交变更。调度器传来 num_scheduled_tokens = {A: 1, B: 4} 和增量块信息。Runner 按排序规则把一步解码排在较长的预填充之前，再由请求 ID 查状态槽。

下面把上游主干压缩为伪代码，省去无工作、异常和特殊模型分支。留意 self.prepare_inputs，基类在这里调用到子类。

```python
self.finish_requests(step)
self.add_requests(step)
self.update_requests(step)
state, q = self.gather_batch_req_state(step, False)
# 省略图选择，desc 为本轮描述符
batch = self.prepare_inputs(step, state, desc, 0)
tables, slots = self.prepare_attn(batch)
```

### 怎样从两条请求得到五行输入？ {#runner-input}

VA · prepare_inputs 在 use_upstream_inputs 为真时委托基类。这里跟踪另一支 _prepare_inputs_impl。它用调度量的前缀和划出请求边界，再取提示词、计算位置并填入解码 token，最终构造 AscendInputBatch。

| 字段 | 本步有效值 | 用途 |
|---|---|---|
| idx_mapping | [7, 2] | 找跨步状态 |
| query_start_loc | [0, 1, 5] | A 占第 0 行，B 占第 1 到 4 行 |
| input_ids | [a, b126, b127, b128, b129] | 记号代表实际 token ID |
| positions | [128, 126, 127, 128, 129] | 各请求内的位置 |
| seq_lens | [129, 130] | 已算长度加本轮输入长度 |

### 同为位置 128，为什么要写两个槽？ {#runner-kv}

core · prepare_attn 按 idx_mapping 收集块表，再计算 slot_mappings。看 AscendBlockTables 调用的 VA 槽位核。在本例的单组、无上下文并行条件下，先用位置整除 128 查本请求的物理块号，再用余数定位块内偏移。

A 和 B 的位置 128 都落在各自的第二块，A 查到 2，B 查到 3。因此 A 写 2 × 128 = 256，B 写 3 × 128 = 384。B 的前一个位置 127 还在块 6，槽号是 895。整个映射形状为 [1,5]。**块表定位历史，槽号定位本轮新增的 K、V**，同一位置编号并不意味着共享历史。

VA · AscendModelState.prepare_attn 将上述映射、长度和批次信息交给注意力元数据构造逻辑。上游前向分支在 Eager 下调用模型。本例得到 [5,H] 的隐藏状态，H 是隐藏宽度。若启用[图模式](/learn/inference/ascend-graph)，缓冲区还可能包含填充。

### 算了两行 logits，为什么 B 的输出可以为空？ {#runner-sample}

无投机时每条取一行。行索引计算用每段结束位置减 1，得到 [0,4]。普通路径的 VA · sample 委托 core · sample，由 ModelState 默认方法 从 [5,H] 中取 [2,H]，经词表投影得到 [2,V]。V 是词表大小。

采样器还要计算有效结果数。B 的 seq_len 为 130，若 prefill_len 为 132，候选不会进入生成序列。普通返回路径按有效数裁剪，B 对应空列表 []。它的 KV 和计算进度仍然保留。

下面三行分别摘自行索引核、默认 ModelState 和有效计数核，跨函数并列展示。

```python
logits_start = query_end - num_logits
return hidden_states[input_batch.logits_indices]
num_sampled = tl.where(is_chunked_prefilling, 0, num_sampled)
```

把[实验](#mrv2-lab)中 B 的总长改成 130。写入地址和取样行都不变，变化的是末行现在已经看完提示词。产生的 y₀ 要等下一轮作为输入参与前向，才会有自己的 KV。

## 4. 一张表看懂 V1 vs V2 核心差异

| 维度 | 旧 Runner | Model Runner V2 |
|---|---|---|
| 批次变化 | 持久批中的行可能重排 | 保留状态槽，重建本步映射 |
| 历史更新 | 主机负责更多表项整理 | 分字段暂存增量，设备按索引取数 |
| 采样反馈 | 需协调批次重排与反馈时机 | 设备可直接消费上一步结果，主机另取有效输出 |
| 模型特化 | 更多逻辑集中在 Runner 内 | ModelState 和后端覆盖具体输入与注意力准备 |

想知道调度器为何给 A 分 1 个位置、给 B 分 4 个，可以接着看[批处理与调度](/learn/inference/batching-scheduling)。

<details><summary>核对固定版本源码 · 按上文顺序展开</summary><ol><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L1496-L1530">idx_mapping · model_runner.py#L1496-L1530</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/states.py#L9-L70">RequestState · states.py#L9-L70</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/states.py#L120-L134">移除后槽可复用 · states.py#L120-L134</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/states.py#L98-L125">add_request 的写入 · states.py#L98-L125</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/block_table.py#L138-L172">BlockTables · block_table.py#L138-L172</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L431-L444">VA 的 sample_tokens · model_runner.py#L431-L444</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit">VA cf80a9ee 对应 core f990bbe3 · vllm-main-verified.commit</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L766-L781">VA · NPUWorker._make_model_runner · worker.py#L766-L781</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L179-L214">NPUModelRunner(GPUModelRunner) · model_runner.py#L179-L214</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L795-L854">execute_model · model_runner.py#L795-L854</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L1976-L1992">core · execute_model · model_runner.py#L1976-L1992</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L2820-L2832">排序规则 · model_runner.py#L2820-L2832</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1334-L1345">VA · prepare_inputs · model_runner.py#L1334-L1345</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1138-L1164">调度量的前缀和 · model_runner.py#L1138-L1164</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1215-L1263">取提示词、计算位置并填入解码 token · model_runner.py#L1215-L1263</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1283-L1329">AscendInputBatch · model_runner.py#L1283-L1329</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L1788-L1809">core · prepare_attn · model_runner.py#L1788-L1809</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/block_table.py#L100-L134">AscendBlockTables · block_table.py#L100-L134</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/block_table/compute_slot_mappings.py#L89-L117">VA 槽位核 · compute_slot_mappings.py#L89-L117</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_states/default.py#L728-L765">VA · AscendModelState.prepare_attn · default.py#L728-L765</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L2334-L2347">前向分支 · model_runner.py#L2334-L2347</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/input_batch.py#L465-L479">行索引计算 · input_batch.py#L465-L479</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1360-L1378">VA · sample · model_runner.py#L1360-L1378</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L1852-L1870">core · sample · model_runner.py#L1852-L1870</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_states/interface.py#L300-L308">ModelState 默认方法 · interface.py#L300-L308</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/sample/sampler.py#L185-L200">采样器 · sampler.py#L185-L200</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/input_batch.py#L552-L565">有效结果数 · input_batch.py#L552-L565</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/async_utils.py#L210-L219">返回路径 · async_utils.py#L210-L219</a></li></ol></details>

## 参考资料
- [vLLM Blog: Model Runner V2 — A Modular and Faster Core for vLLM (2026-03-24)](https://vllm.ai/blog/model-runner-v2)
- [vllm-project/vllm Model Runner V2 Implementation](https://github.com/vllm-project/vllm)
- [vllm-project/vllm-ascend Worker V2 (`vllm_ascend/worker/v2/`)](https://github.com/vllm-project/vllm-ascend)
