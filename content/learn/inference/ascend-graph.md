---
title: "为什么同一条请求有时走整图，有时走分段图或 Eager？"
type: guide
domain: inference
status: active
one_liner: "固定一个解码 token，换掉同批请求，对照 V2 怎样选图、补齐输入和更新昇腾注意力参数。"
prereq: [ascend-token]
related: []
sources:
  - https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit
  - https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/graph_mode.md
  - https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/cudagraph_utils.py
version: "v0.1"
---

# 为什么同一条请求有时走整图，有时走分段图或 Eager？

请求 A 正在解码，这轮只送进一个 token。旁边五条请求也各算一个位置，整批可以回放 Full Graph。把其中四条换成一段长度为 4 的新提示词，总工作量仍是 6 个输入位置，为什么 Attention 突然要在图外执行？

**选图发生在每轮前向，匹配对象是整个 batch。** 先固定启动策略，只换同批请求。再保持混批不变，换一套启动配置，看多出来的两个位置归谁。

```learn-diagram
sys-ascend-graph
```

**教学假设**　普通 decoder，Ascend Model Runner V2，单卡单微批，使用支持混批整图的 `attention_v1`。不启用投机、LoRA、上下文并行、PD 分离、Breakable 或 Xlite。调度预算和请求容量均至少为 9，图的最大档位刻意只设到 8。两套配置分别启动并成功捕获图中所列档位。这里算的是逻辑输入位置，没有测量 NPU 耗时。

## 启动时做了分段编译，为什么还能回放整图？

本文采用 VA `cf80a9ee` 及其验证记录指定的 core `f990bbe3`。以下是两次独立启动的参数片段，实验中的档位另作假设。

```bash
vllm serve /path/to/model --compilation-config '{"cudagraph_mode":"FULL_AND_PIECEWISE"}'
vllm serve /path/to/model --compilation-config '{"cudagraph_mode":"FULL"}'
```

1. **Compile 决定如何生成可调用的模型代码。** 常规编译路径用 torch.compile 获取 FX 图，昇腾选自己的后端，可由 Npugraph_ex 做算子融合。第一种策略按段编译。即使每段都已编译，CPU 仍可能逐段发起调用。
2. **Capture 决定哪些设备工作能一次提交。** 上游候选表列出需要捕获的档位。graph_manager_wrapper 换入 VA 的管理器。它在 capture 中给模型加上 ModelWithContext，再进入上游捕获循环。均匀解码的 Attention 若能纳入捕获，就可以和多个已编译段一起录进整图。
3. **Replay 决定这一轮怎样提交。** 整图覆盖这里的模型前向，调度、采样和 SSE 仍在外面。源码沿用 `cudagraph_mode` 这个上游字段名，昇腾回放用的是 ACLGraph。

VA 模式表描述的是普通路径。use_aclgraph 也接受另一种条件，启用 Breakable 时可绕过 torch.compile 仍做捕获。看见编译日志，无法据此判断某轮命中了哪张图。

对照管理器声明，下面按基类到子类的顺序摘录两份文件的声明，省略类体。VA 补上预热和设备回放，dispatch 沿用上游基类。

```python
class ModelCudaGraphManager(CudaGraphManager):
    ...

class ModelAclGraphManager(AscendGraphManagerMixin, ModelCudaGraphManager):
    ...
```

<details><summary>核对本节源码（10）</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit">VA cf80a9ee 配套记录 · vllm-main-verified.commit</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/cudagraph_utils.py#L311-L404">上游候选表 · cudagraph_utils.py#L311-L404</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1860-L1889">graph_manager_wrapper · model_runner.py#L1860-L1889</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/aclgraph_utils.py#L176-L207">capture · aclgraph_utils.py#L176-L207</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/aclgraph_utils.py#L219-L241">ModelWithContext · aclgraph_utils.py#L219-L241</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/cudagraph_utils.py#L520-L576">上游捕获循环 · cudagraph_utils.py#L520-L576</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/graph_mode.md#L44-L56">VA 模式表 · graph_mode.md#L44-L56</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L259-L266">use_aclgraph · model_runner.py#L259-L266</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/graph_mode.md#L222-L232">Breakable · graph_mode.md#L222-L232</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/aclgraph_utils.py#L70-L93">管理器声明 · aclgraph_utils.py#L70-L93</a></li></ul></details>

## 同样 6 个位置，查的是哪一张表？

execute_model 从 SchedulerOutput 读出每条请求的新增位置数及总数，再结合请求状态判断能否走均匀解码。dispatch_cg_and_sync_dp 在这个单卡例子里交给 dispatch 选 BatchExecutionDescriptor。下面摘录优先检查解码候选的三行原码。前提是已有统一的查询长度，candidates 中先放了按 token 找到的候选。

```python
n = cdiv(num_tokens, uniform_token_count)
if n < len(decode_descs):
    candidates = [decode_descs[n], *candidates]
```

- **混合策略，六条解码。** 每条查询长度 q = 1，最少需要 ⌈6 / 1⌉ = 6 个请求槽。预先建好的解码表给出最小可容纳档位 8，所以先试 FULL。若解码候选不兼容，还有按 token 查到的候选。
- **混合策略，两条解码加一段提示。** 长度为 1、1、4，失去统一的 q。按总数 6 找到 8-token 的 PIECEWISE。描述符的 `num_reqs=None` 表示这里没有固定请求槽要求，真实请求数仍是 3。
- **单一 FULL 策略。** 两批都走 token 表。后端允许时，混批也能命中整图。实际还要检查请求容量、查询长度限制、LoRA 和微批数。多 DP 时各 rank 还要协调执行形状。

<details><summary>核对本节源码（3）</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L2002-L2049">execute_model · model_runner.py#L2002-L2049</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/dp_utils.py#L290-L323">dispatch_cg_and_sync_dp · dp_utils.py#L290-L323</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/cudagraph_utils.py#L583-L627">dispatch · cudagraph_utils.py#L583-L627</a></li></ul></details>

## 补了两个位置，为什么不能把最后一条请求加长？

按图中顺序拼接，`query_start_loc` 是查询长度的前缀和。混批的 [0, 1, 2, 6] 表示第三条占区间 [2, 6)。如果直接改成 [0, 1, 2, 8]，Attention 会把两格填充也算进第三条，长度从 4 变成 6。

在本例 FULL 回放中，FIA 的 TND 布局要求末端边界等于输入第一维。VA 先计算真实边界，再由 _pad_query_start_loc_for_fia 追加虚拟区间 [6, 8)。均匀解码则保留每槽长度 1，追加 [6, 7) 和 [7, 8)。**两种补法都没有增加用户的输出长度。**

<details><summary>核对本节源码（2）</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1138-L1164">先计算真实边界 · model_runner.py#L1138-L1164</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1714-L1767">_pad_query_start_loc_for_fia · model_runner.py#L1714-L1767</a></li></ul></details>

## 换了一批 token，为什么旧图还有效？

看 输入缓冲区。同一个捕获档位复用预分配的地址，下一轮写入新的 input_ids、positions 和请求边界。历史长度、KV 块映射可以变。图复用的是执行安排，旧请求的注意力结果不会沿用。

上游前向分支对分段图调用 `run_pw_graph(model, model_inputs)`，切分点之间回放，图外算子读取本轮参数。整图只传 `run_fullgraph(batch_desc)`，输入已在约定缓冲区。若图带可更新任务，VA 回放函数从本轮 attn_metadata 解析任务，让更新流等待当前流，提交回放后在更新流调用 `graph.update`。这是主机提交顺序，不能由此推断设备已经用旧参数完成计算。

下面是单微批普通路径的分派伪代码。只保留模式、输入和返回值，省略上下文管理。

```python
if desc.cg_mode == FULL:
    return manager.run_fullgraph(desc)
if desc.cg_mode == PIECEWISE:
    return manager.run_pw_graph(model, model_inputs)
return model(**model_inputs)
```

跟进 run_pw_graph 的普通分支，也会看到 `model(**model_inputs)`。差别在调用时的执行上下文。PIECEWISE 允许模型内部回放各段，NONE 本轮不回放。只看外层这一行，分不出两种模式。

<details><summary>核对本节源码（4）</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1277-L1314">输入缓冲区 · model_runner.py#L1277-L1314</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L2299-L2346">上游前向分支 · model_runner.py#L2299-L2346</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/aclgraph_utils.py#L131-L174">VA 回放函数 · aclgraph_utils.py#L131-L174</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/cudagraph_utils.py#L655-L667">run_pw_graph 的普通分支 · cudagraph_utils.py#L655-L667</a></li></ul></details>

## 没看到回放日志，先查哪一处？

- **先看生效配置。** 后端支持表 里普通 attention_v1 声明 ALWAYS，mla_v1 和 sfa_v1 声明 UNIFORM_BATCH。混批 FULL 的例子不能照搬。用 `--enforce-eager` 做关闭图和编译的对照时，平台初始化 会打印 `Compilation disabled, using eager mode by default`。
- **再看本轮描述符。** 比较真实 token 数、请求数和返回的 cg_mode、num_tokens。图中 9 超过 8，普通路径返回 NONE，直接调 model。这一轮没回放，不能反推出启动时没有编译。整图成功提示 `ACL graph replay is active for the V2 target model` 使用 info_once，不是逐轮命中计数器。
- **若启动或运行中断，区分两类错误。** 捕获资源不足 可直接报错，可先缩减捕获档位。特定跨 DP 细粒度 TP 依赖图对齐通信，分派到 NONE 会抛 RuntimeError。两者都不能指望自动切到 Eager 继续服务。

回到[图编译与执行](/learn/inference/compilation-execution)，可以用同一个问题判断优化点：减少的是算子本身的工作，还是每轮提交这些算子的开销？

<details><summary>核对本节源码（4）</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/graph_mode.md#L105-L119">后端支持表 · graph_mode.md#L105-L119</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/platform.py#L1595-L1618">平台初始化 · platform.py#L1595-L1618</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/graph_mode.md#L121-L130">捕获资源不足 · graph_mode.md#L121-L130</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L1026-L1034">跨 DP 细粒度 TP · model_runner.py#L1026-L1034</a></li></ul></details>
