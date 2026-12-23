---
title: "从 vllm serve 到昇腾服务就绪：Worker READY 后还在等什么？"
type: guide
domain: inference
status: active
one_liner: "对照昇腾启动源码，区分端口绑定、进程握手、KV 分配和 HTTP 就绪。"
prereq: [framework-lifecycle]
related: []
sources:
  - https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit
  - https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py
version: "v0.1"
---

# 从 vllm serve 到昇腾服务就绪：Worker READY 后还在等什么？

两张 NPU 都已经加载权重，两个 Worker 也都发回了 READY。此时发出第一条请求，服务能接吗？**还不能据此判断。** Worker 通知的是执行器，前端还在等引擎完成 KV 规划、设备分配和预热。排查启动慢，先问清楚哪个进程在等谁。

本文跟踪单机、单 Python API 进程、DP1、TP2、PP1、`mp` 执行器、普通解码模型的冷启动。两个 rank 各用一张 NPU。沿用[框架概览](/learn/inference/framework-lifecycle)的进程分工，下面只讲这些角色如何建立起来。图中省略辅助进程，不代表系统中只有四个进程。

```learn-diagram
sys-ascend-ready
```

**源码坐标**　2026-12-23 读取 [vLLM-Ascend（VA）cf80a9ee](https://github.com/vllm-project/vllm-ascend/commit/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb)，其[验证文件](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit)指向 core `f990bbe3`（2026-12-20 UTC）。下文按这对快照讲解。同时抓取的 [core main e39b6b51](https://github.com/vllm-project/vllm/blob/e39b6b5187807e8296595eb4488ef87c2e9bb3e4/vllm/v1/executor/multiproc_executor.py#L1114-L1133) 也先发 Worker READY 再等消息队列，行号已有变化。这里给出源码证据，没有做双主线兼容性实测。

## 1. 端口已占用，为什么 HTTP 请求还进不来？

[CLI 的单服务分支](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/cli/serve.py#L161-L179) 进入 Python 启动器。[run_server 原文](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/launchers/api_server/entry.py#L165-L197)中这两行是连续的。

```python
listen_address, sock = setup_server(args, reuse_port=False)
await run_server_worker(listen_address, sock, args, **uvicorn_kwargs)
```

TCP 路径在 [create_server_socket](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/launchers/launcher.py#L426-L475) 里先 `bind`。此时地址已保留，HTTP 应用还没有开始处理请求。后一个函数名里的 worker 指 API 服务侧，和稍后负责设备计算的 NPUWorker 不同。

前端进入 [build_async_engine_client](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/launchers/api_server/entry.py#L35-L106)，由引擎参数生成 VllmConfig，再创建 AsyncLLM。[AsyncLLM](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/async_llm.py#L206-L225) 通过 EngineCoreClient 建立进程间通信。沿 [launch_core_engines 调用处](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core_client.py#L740-L849) 可以看到，前端会等待引擎侧的就绪响应。下面转到 EngineCore 进程。

## 2. 同一条启动命令，谁把设备执行切到昇腾？

[EngineCore 构造函数](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py#L159-L207) 先创建执行器，再初始化 KV，随后创建调度器。Executor 是本例引擎内的控制对象。它拉起两个 Worker 子进程，每个进程内都有设备 Worker 和 ModelRunner。

| 查找位置 | 读源码时跟踪的变化 |
|---|---|
| VA [插件入口](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/setup.py#L506-L515) → [register](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/__init__.py#L55-L83) | 平台入口返回 `vllm_ascend.platform.NPUPlatform` 的路径。通用插件另有初始化逻辑。进程内的补丁不会替其他进程完成注册。 |
| VA [平台选择](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/platform.py#L1161-L1177) → [硬件配置](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/device/hardware_profile.py#L467-L477) | `worker_cls=auto` 时，普通设备配置给出 `NPUWorker`。Xlite、特定硬件或显式指定类可走不同分支。 |
| core [WorkerWrapperBase.init_worker](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/worker_base.py#L333-L365) | Worker 进程加载通用插件，将类名解析为 Python 类。若实际实例不对，先查这里收到的配置。 |

[WorkerProc 初始化](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/executor/multiproc_executor.py#L839-L888)里，`init_worker`、`init_device`、`load_model` 依次执行。这里最值得跟进去的是 VA 的两个函数。

1. [NPUWorker.init_device](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L717-L780) 先完成设备初始化。沿 [分布式初始化](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L1677-L1697) 可见 HCCL 和模型并行组。TP2 的两个 rank 要互相等候，所以[执行器先启动全部本地 Worker](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/executor/multiproc_executor.py#L245-L270)，不能启动一个就等它全部完成。
2. `_make_model_runner` 在普通解码路径导入 [v2.NPUModelRunner](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L179-L192)。V1 指引擎架构，V2 指这里的执行器内部实现，两者可以同时成立。随后由 [load_model](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L1102-L1135) 装入模型权重。

## 3. 权重已加载，为什么还要做一次前向？

先看 [Worker 发回的消息](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/executor/multiproc_executor.py#L1111-L1130)。下面是其中的字典字段。

```python
"status": WorkerProc.READY_STR,
"handle": worker.worker_response_mq.export_handle(),
"peer_response_handles": worker.peer_response_handles,
```

它交回了消息队列句柄。接下来的代码还要等待队列就绪，然后进入工作循环。直到这里，执行器才有条件协调各 rank 做缓存规划。模型参数已经驻留，**还能拿出多少显存给 KV**，要看运行时占用。

- **测量**。在未手动指定 KV 容量的常规路径上，VA 的 [profile_run](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L846-L899) 用模拟输入做前向，观察非 KV 开销。临时激活可释放，但规划时必须为峰值留空间。
- **规划**。core 取得各层的缓存需求和各 rank 的可用字节数。[plan_kv_cache](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py#L300-L366) 返回调度器所需的逻辑配置和各 Worker 的配置。前者让调度器能够按块分配，后者描述设备侧怎样建立缓存。
- **分配**。VA [initialize_from_config](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L1548-L1568) 先按配置初始化 KV 传输组件，再调用 `model_runner.initialize_kv_cache`。此时分配的是缓存空间，尚没有这位用户的 prompt 对应的 K、V 值。

### 两张卡还剩 5 GiB，为什么不能按 5 GiB 接单？

只做容量演算。假设单层 GQA、8 个 KV 头、TP2 均分、每头 128 维、BF16、每块 16 个位置。每个 rank 的一块占 `2 × 16 × 4 × 128 × 2 = 32768 B`，即 32 KiB。若测量后可分别给这一层 3 GiB 和 2 GiB，两个 rank 分别能放 98304 和 65536 块。

同一逻辑块在两个 rank 都要有分片，能同时配齐的上限是 **65536 块**。多出的 1 GiB 不能替另一张卡存放缺失分片。本例忽略对齐、其他层和保留空间，不能拿这个上限当作真实并发数。异构缓存组还要看具体的规划结果。

## 4. 最后一个 READY 到来，首个请求一定快吗？

[core 的后续调用](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py#L403-L423) 会按配置预热，启用相应传输实例时才有 `notify_kv_cache_ready`。VA 在 [compile_or_warm_up_model](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/worker.py#L1160-L1338) 内按执行模式处理预热与图捕获。完成选定的形状集合，并不保证所有请求形状都已经走过。

[EngineCore 的启动握手](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/engine/core.py#L1621-L1654) 返回 READY 后，前端还要完成客户端握手并[创建应用、初始化状态、进入 serve_http](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/entrypoints/launchers/api_server/entry.py#L115-L149)。排障时，可以按上图选择最后一个**已证实**的节点，把等待缩小到下一段。若 HTTP 已能返回健康响应而第一条生成仍慢，再分别看排队、输入长度与实际执行形状。

本篇讲服务如何具备接单条件。一次请求真正开始运算后，首个 token 的时间要从[推理阶段与指标](/learn/inference/request-lifecycle)另算。
