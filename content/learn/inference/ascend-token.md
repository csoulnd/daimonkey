---
title: "一条请求如何在 vLLM-Ascend 中变成 token？"
type: guide
domain: inference
status: active
one_liner: "跟踪一次流式请求，拆开调度、NPU 前向、采样和 SSE 返回，解释为什么算了四轮只生成三个 token。"
prereq: [ascend-startup]
related: []
sources:
  - https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit
  - https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py
  - https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py
version: "v0.1"
---

# 一条请求如何在 vLLM-Ascend 中变成 token？

一次流式请求，服务端已经做完一轮前向，为什么客户端还没有收到第一个生成 token？看调度器交给 NPU 的**输入位置**。如果这一轮只算到了提示词的中间，模型还没看到完整问题。

下面固定一条纯文本请求 R。套用聊天模板、分词之后恰好有 6 个输入 ID，记作 x0 到 x5。最多生成 3 个 token，记作 y0 到 y2。先选第二轮，看看 y0 在哪里出现，再选第三轮，看看它何时成为输入。

```learn-diagram
sys-ascend-token
```

**示例边界**　单 API、单 EngineCore，单机 `mp` 执行器，TP2、PP1、DP1。普通全注意力解码模型，预填充和生成共用这两个 rank。开启分块预填充，关闭异步调度和投机解码。无前缀命中、抢占、提前停止、长提示限流或特殊块对齐。配置只允许一条活跃序列，模型上下文足够长。图中预算指每轮能分给 R 的逻辑位置上限。硬件可能另做填充。

**源码版本**　沿用[启动篇](/learn/inference/ascend-startup)的 VA cf80a9ee 验证记录，配套 vLLM core `f990bbe3`。以下代码摘自这两个固定提交。图中数值来自教学推演，没有运行 NPU 或发起真实模型请求。

<details><summary>核对本节源码（1）</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit">VA cf80a9ee 验证记录 · vllm-main-verified.commit</a></li></ul></details>

## 1. HTTP 消息在哪里变成引擎请求？

在 API 进程里，Chat 路由接收 `POST /v1/chat/completions`。以 `stream=true`、单候选普通采样为例，OpenAIServingChat 把整理好的模型输入交给 `engine_client.generate`，把结果生成器交给流式响应逻辑。

InputProcessor 构造的 EngineCoreRequest 里，`request_id` 标识这条请求，`prompt_token_ids` 是提示词 ID，`sampling_params` 带着生成上限等参数。此时 6 个 ID 都已知，还没有一个位置完成本次前向。

AsyncLLM._add_request 中为什么要先登记输出队列？即使结果立刻返回，API 侧也得找得到接收者。

以下摘录省略注释和空行。第一行将 request_id 与本地 collector 关联，第二行才跨过进程边界。

```python
self.output_processor.add_request(request, prompt, parent_req, index, queue)
await self.engine_core.add_request_async(request)
```

这里的 self.engine_core 是 AsyncLLM 持有的客户端。IPC 把 ADD 消息送到 EngineCore.add_request，调度器从这里开始排队。引擎向设备进程发起的 collective_rpc 则携带本轮执行计划。

Executor 是 EngineCore 进程内的控制对象。两个 Worker 分别拥有自己的 NPU 和模型分片。TP2 不会把这条请求变成两份独立答案。

<details><summary>核对本节源码（9）</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/openai/chat_completion/api_router.py#L56-L82">Chat 路由 · api_router.py#L56-L82</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/openai/chat_completion/serving.py#L382-L418">OpenAIServingChat · serving.py#L382-L418</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/input_processor.py#L601-L617">InputProcessor 构造的 EngineCoreRequest · input_processor.py#L601-L617</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/async_llm.py#L616-L634">AsyncLLM._add_request · async_llm.py#L616-L634</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/async_llm.py#L186-L220">AsyncLLM 持有的客户端 · async_llm.py#L186-L220</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core_client.py#L1409-L1414">ADD 消息与打包后的请求 · core_client.py#L1409-L1414</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py#L562-L593">EngineCore.add_request · core.py#L562-L593</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/executor/multiproc_executor.py#L429-L451">Executor 通过 collective_rpc 下发本轮计划 · multiproc_executor.py#L429-L451</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/__init__.py#L319-L339">EngineCoreOutput · __init__.py#L319-L339</a></li></ul></details>

## 2. Scheduler 为什么先发 4 个位置，再发 2 个？

第一轮从等待队列选入 R。普通分块路径用本轮可用预算截断待算位置，再交给 KVCacheManager.allocate_slots 安排缓存空间。先拿到可写的位置，执行 attention 时才写入 K、V。分到一页不代表整页都已计算。

第二轮，R 已在运行队列中。运行队列的计算在本文条件下可简化为 `min(剩余预算, 已知长度 − 已推进位置数)`。于是还有 `6 − 4 = 2` 个输入。即使预算还剩两个位置，也要先得到 y0，才能算它对应的下一行。

图中用了 SchedulerOutput 的这些字段。

- 第一轮的 `scheduled_new_reqs` 带入新请求。后续轮次通过 `scheduled_cached_reqs` 更新 Worker 已认识的请求。这里的 cached 指执行侧保留了请求状态，不表示命中了别人的前缀。
- `num_scheduled_tokens` 按请求记录位置数，`total_num_scheduled_tokens` 是整批之和。只有 R 时，两者数值才恰好一致。
- `finished_req_ids` 告诉 Worker 哪些旧状态可以清理。本轮采样后才触发的停止，不能提前填进本轮下发的计划。

有个容易误读的时间点。调度结束 时已经执行以下两行。

```python
request.num_computed_tokens += num_scheduled_token
request.num_in_flight_tokens += num_scheduled_token
```

因此，看到计数从 4 变成 6，只能说明调度账已推进。判断 NPU 是否做完，还要看本轮执行结果。

> **预算为什么能小于提示词长度？** 配置校验 要求此情况开启分块预填充，且批次 token 上限不能小于最大序列数。这里最大序列数取 1。VA 的填充逻辑 可以把物理批次容量调大，同时保留原逻辑预算。这个例子不要求实际引擎使用 4 行的图或 4 个位置的 KV 页。

<details><summary>核对本节源码（7）</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L1539-L1566">本轮可用预算截断待算位置 · scheduler.py#L1539-L1566</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L1660-L1680">KVCacheManager.allocate_slots · scheduler.py#L1660-L1680</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L914-L934">运行队列的计算 · scheduler.py#L914-L934</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/output.py#L278-L309">SchedulerOutput 定义 · output.py#L278-L309</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L2122-L2138">调度结束 · scheduler.py#L2122-L2138</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/config/scheduler.py#L464-L485">配置校验 · scheduler.py#L464-L485</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/platform.py#L1673-L1681">VA 的填充逻辑 · platform.py#L1673-L1681</a></li></ul></details>

## 3. NPU 前向返回 None，为什么引擎还会继续？

本例没有在途批次队列，选用 EngineCore.step。以下连续摘录展示了一次提交和一次等待。

```python
future = self.model_executor.execute_model(scheduler_output, non_block=True)
grammar_output = self.scheduler.get_grammar_bitmask(scheduler_output)
with self.log_error_detail(scheduler_output):
    model_output = self._wait_for_output(future)
    if model_output is None:
        model_output = self.model_executor.sample_tokens(grammar_output)
```

`non_block=True` 让调用先拿到 future，之后仍在这次 step 中等待结果。API 的异步流式响应、这次 RPC 的非阻塞提交、跨轮异步调度是三个不同的选择。

### 先定位输入，再看采样

VA 的 NPUWorker 分别调用 Runner 的 `execute_model` 和 `sample_tokens`。NPUModelRunner V2 复用上游执行框架。看 VA 自己的输入准备分支，可用第二轮来检查三个量。

| 逻辑量 | 单请求第二轮 | 含义 |
|---|---|---|
| input_ids | [x4, x5] | 从已保存的提示词里取余下的两个 ID |
| query_start_loc | [0, 2] | 这条请求在本批扁平输入中的起止偏移 |
| positions / seq_lens | [4, 5] / [6] | 写入位置从 4 开始，算完后上下文长 6 |

同一批次内的偏移从 0 开始，序列内的位置从 4 开始。两者混用就会读错历史。这里展示去掉填充后的逻辑量，另一条配置分支会交给上游准备输入。

上游 V2 前向 把隐藏状态、输入批次和注意力元数据留在 `ExecuteModelState`。单个流水段也是最后一个段，此路径返回 `None`。随后采样从保存的状态取回需要的行，算 logits、选 token。这里函数名和目录里保留了 GPU 字样，实际实例是 VA 的子类。

### 第一轮为什么没有 y0？

走普通采样分支，不启用额外 LM Head TP。即使内部走过 logits 和采样计算，采样器 仍会检查是否完成提示词。第一轮 `seq_len = 4 < prefill_len = 6`，有效采样数为 0。结果整理 按有效数量截断，这一行变成空列表。

这里有三个不同信号。前向返回 `None` 表示上述路径还要采样，采样行 `[]` 表示本轮没有有效输出，流式接口的 `[DONE]` 才表示事件流结束。

<details><summary>核对本节源码（9）</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py#L700-L728">EngineCore.step · core.py#L700-L728</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L1036-L1099">VA 的 NPUWorker · worker.py#L1036-L1099</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L795-L859">NPUModelRunner V2 · model_runner.py#L795-L859</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1211-L1263">VA 自己的输入准备分支 · model_runner.py#L1211-L1263</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1339-L1346">交给上游准备输入 · model_runner.py#L1339-L1346</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L2337-L2426">V2 前向 · model_runner.py#L2337-L2426</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1360-L1368">普通采样分支 · model_runner.py#L1360-L1368</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/sample/sampler.py#L189-L201">采样器 · sampler.py#L189-L201</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/async_utils.py#L213-L221">结果整理 · async_utils.py#L213-L221</a></li></ul></details>

## 4. 生成了 3 个 token，为什么只多算 2 个位置？

Scheduler.update_from_output 接回结果。普通未结束的部分预填充没有新 token，通常不为 R 构造生成输出。第二轮得到 y0，第三轮把 y0 当作输入得到 y1，第四轮输入 y1 得到 y2。此时长度检查 命中生成上限，请求由 RUNNING 进入 FINISHED_LENGTH_CAPPED。Prefill 和 Decode 描述运算阶段，并非这里的两个请求状态。

停止时一共知道 `6 + 3 = 9` 个 ID，本例做过前向的逻辑位置是 `4 + 2 + 1 + 1 = 8`。y2 已生成，但无须再输入模型。这个累计量也不代表结束后缓存仍然驻留。

这一步从设备返回的是 ModelRunnerOutput。调度器把它和原计划配对，才知道新 ID 属于哪个请求。下面是 step 末段的原码。

```python
engine_core_outputs = self.scheduler.update_from_output(
    scheduler_output, model_output
)
```

回到 API 进程，AsyncLLM 的后台任务 收取引擎输出，OutputProcessor 按请求取出新 ID、增量解码并写入请求队列。generate 从队列取结果交给 Chat 流式生成器，最终形成 SSE 数据帧。一个 token 可能还拼不出完整字符，事件也可能只含角色或结束信息。数 SSE 帧无法还原生成 token 数。

排查首字慢时，分别记录请求何时进入运行队列、何时出现首个有效 ID、何时收到首段非空文本。再结合入队时间和 Worker 日志，分辨排队、模型计算和返回链路各花了多久。指标口径可对照[推理阶段与性能指标](/learn/inference/request-lifecycle#request-case)。

<details><summary>核对本节源码（6）</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L2841-L2912">Scheduler.update_from_output · scheduler.py#L2841-L2912</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/utils.py#L98-L121">长度检查 · utils.py#L98-L121</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/async_llm.py#L906-L961">AsyncLLM 的后台任务 · async_llm.py#L906-L961</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/output_processor.py#L821-L907">OutputProcessor · output_processor.py#L821-L907</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/async_llm.py#L838-L853">generate · async_llm.py#L838-L853</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/openai/chat_completion/serving.py#L469-L505">Chat 流式生成器 · serving.py#L469-L505</a></li></ul></details>
