---
title: "生产服务与探针：模型加载完了，为什么还不能接流量？"
type: guide
domain: inference
status: active
one_liner: "用 Kubernetes 探针区分启动、摘流与重启，判断何时扩容以及怎样排空 P/D 交接。"
prereq: [framework-lifecycle]
related: []
sources:
  - https://kubernetes.io/docs/concepts/workloads/pods/probes/
  - https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/
  - https://docs.vllm.ai/en/v0.35.0/serving/online_serving/
  - https://docs.vllm.ai/en/v0.35.0/deployment/k8s/
  - https://github.com/vllm-project/vllm-ascend/blob/v0.35.0rc1/vllm_ascend/worker/worker.py
version: "v0.1"
---

# 生产服务与探针：模型加载完了，为什么还不能接流量？

冷启动第 60 秒，权重已就位。此时把请求交给新副本，它可能连保存第一条请求所需的 KV 空间都还没分配。反过来，已上线的副本在权重同步期间暂时无法生成，立刻重启又会让它从头加载。怎么分清这两种等待？

## 谁决定下一条请求发给谁？ {#probes}

在普通 Kubernetes Service 下，**Startup** 给初始化留时间，成功前不启动另外两类探针。**Readiness** 控制副本能否接收常规新流量。**Liveness** 独立判断容器是否应该继续运行。探针只提供信号，端点变化传播到路由还要时间。

下面用合成时钟模拟一个副本。设 Startup 在 HTTP 存活检查成功后放行，Readiness 连续两次失败摘流、两次成功恢复，Liveness 连续三次失败触发容器终止，示例采用 Always 重启策略。运行中的每一步代表一次相关检查或一个业务事件，不等长。先猜同步期间第二次就绪检查失败会发生什么。

```learn-diagram
sys-serving-readiness
```

<details><summary>练习一 · 同步期间连续两次无法生成，随后只成功一次，副本能接新请求了吗？</summary>

还不能。第二次失败时就绪状态变为否，进程仍活着。第一次成功只累计到 1/2，下一次连续成功才重新获得资格。若此时又失败，连续成功计数归零。存活检查一直成功，不触发重启。

</details>

**启动预算从冷启动分布取值。** 分开记录拉取权重、设备初始化、KV 规划、编译和首次可服务时刻，用目标环境慢启动样本加余量。周期 10 秒、允许连续失败 18 次只给出约 180 秒的量级，首检时刻、超时和探测调度都会改变实际边界。启动探针失败达到阈值也会终止容器，过短可能导致反复冷启动。

## 为什么存活返回 200，生成却返回 503？ {#generation}

[vLLM 0.35.0 的接口文档](https://docs.vllm.ai/en/v0.35.0/serving/online_serving/#generation-readiness-check)中，`/health` 检查 API 与引擎进程存活，`/health_generate` 还检查各引擎 rank 的生成就绪状态。睡眠或暂停可能返回 503。一次探测超时也可能只是单步过长，不能据此认定死锁。

- 忙碌的 rank 不额外执行前向。普通空闲 rank 在各 worker 做一次 dummy forward。
- MoE 数据并行是例外。空闲 rank 只验证引擎响应，避免在 DP 执行波次外插入可能死锁的计算。因此成功响应不能证明真实请求一定满足延迟目标。

[官方容器示例](https://docs.vllm.ai/en/v0.35.0/deployment/k8s/#generation-readiness-probe)将 Kubernetes 的 `timeoutSeconds` 设得比端点的 `timeout_s` 更长，以免外层先放弃。不要把同步期间会失败的生成检查当作存活判据。

**昇腾侧要分开核实。** [VA 0.35.0rc1 的 Worker](https://github.com/vllm-project/vllm-ascend/blob/v0.35.0rc1/vllm_ascend/worker/worker.py#L795-L804) 显式指定 KV 预算时仍调用 `profile_run` 做编译，省去的是预算测算。[非 eager 分支](https://github.com/vllm-project/vllm-ascend/blob/v0.35.0rc1/vllm_ascend/worker/worker.py#L1234-L1235) 后续还有图捕获入口。图中按就绪里程碑分段，编译可能更早发生。实际镜像的端点和 NPU 探测路径需另验，勿直接套用上游 GPU 行为。[启动源码篇](/learn/inference/ascend-startup) 展示另一对固定快照的进程握手。

## 探针全绿，队列却在变长，该加哪一组？ {#scale}

先限流、给队列设上限，再看持续窗口。若输入堆积而 Decode 有余量，核对 P 组的处理速率。若首词正常而输出间隔恶化，检查 D 组在途序列、KV 和带宽。两端都在等交接时，继续加卡可能只会加重链路竞争。

[Kubernetes HPA](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/) 读取自定义队列或外部指标需要相应的指标适配器。用[整组实测容量](/learn/inference/capacity-planning#capacity)核算余量，检查可用 NPU 能否放下完整并行组，并把冷启动和缩容稳定窗口计入决策。单条慢请求不足以决定扩容。

<details><summary>练习二 · 滚动更新已摘除 P 端点，正在生成的请求数为零，能立即回收它的 KV 吗？</summary>

不能仅凭这两个信号判断。先停止新配对与新请求，保留已有交接所需的连接。确认 D 端兼容模型、布局和分片，按连接器协议等待读取完成或安全取消，核对在途请求、传输和引用都已释放。达到宽限期限仍未完成，需要明确失败的请求与清理责任，再退出。端点摘除不保证旧连接断开或远端读操作结束。

</details>

维护与缩容都要预留排空时间。Kubernetes 终止通知与端点更新可以并行，应用自身也要拒绝新工作。具体的状态归属见 [P/D 直接交接与缓存池](/learn/inference/kv-memory-management#pd-layout)。
