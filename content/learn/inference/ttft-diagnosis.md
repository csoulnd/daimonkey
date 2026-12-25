---
title: "故障诊断：三个请求首 token 都等了 400 ms，为什么下一步检查不同？"
type: guide
domain: inference
status: active
one_liner: "对齐客户端、P/D 调度与 KV 交接时间线，找出多出的 140 ms，再用反证排除错误归因。"
prereq: [perf-benchmark-metrics]
related: []
sources:
  - https://docs.vllm.ai/en/v0.35.0/usage/metrics/
  - https://docs.vllm.ai/en/v0.35.0/design/metrics/#interval-calculations
  - https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/developer_guide/performance_and_debug/service_profiling_guide.html
version: "v0.1"
---

# 故障诊断：三个请求首 token 都等了 400 ms，为什么下一步检查不同？

首个 token 比平时晚了 140 ms，后续输出仍然流畅。有人想扩 Prefill，有人想换网卡。先问一个能推翻自己判断的问题：**如果真是这里慢了，哪一段时间应该变长？**

## 把多出的 140 ms 放回请求里 {#trace}

下面是合成记录。代理等 Decode 侧产出后才向客户端返回首个 token。每个可见事件恰好含一个 token，末个到达即结束。切换请求，预测哪个环节变慢，再打开追踪。点阶段名称可以检查其他解释。

```learn-diagram
eval-ttft-trace
```

基准首个 token 到达前的八段耗时为 `20 + 40 + 100 + 20 + 20 + 20 + 30 + 10 = 260 ms`。四个 token 只有三个间隔，所以基准全程为 380 ms，慢请求为 520 ms，后者 TPOT 仍是 `(520 − 400) / 3 = 40 ms`。

**换一个代理，诊断入口就会变。** 若 P 在 160 ms 直接送出首个 token，D 到 400 ms 才送出第二个，客户端 TTFT 就是 160 ms，首段 ITL 是 240 ms。此时部分交接延迟可能落在两次输出之间。先核实返回策略和事件粒度，再解释[客户端的间隔](/learn/inference/perf-benchmark-metrics#itl-evidence)。

## 交接多等了 140 ms，带宽就只剩八分之一吗？ {#handoff}

先用请求 ID 串起 P、D 两端的记录，核对 rank、端点 ID 和有效载荷。分别标出等目标块、提交传输、完成通知和 D 获得调度的时刻。**只有**同样的 64 MiB 真正在 20 ms 和 160 ms 内传完，才能算出有效速率从 3.125 降到 0.390625 GiB/s。这仍是载荷速率。若设备一直只传了 20 ms，额外等待来自提交前排队，换链路就未必有用。

图中只累加关键路径上互不重叠的暴露区间。传输 160 ms 若有 100 ms 被独立计算完全遮住，只贡献 60 ms。真实记录先在同一进程内用单调时钟算差，再校准跨机、设备与主机的时钟域。请求 ID 能关联事件，不能校准时钟。各段 P99 不能相加，一条请求也不能代表 P99。复查同负载窗口，另列失败、取消与未收首个 token 的请求。

## 12 条请求都在等，哪一批已经取完 KV？ {#fetch}

在 vLLM 0.35.0 的 KV consumer 上，`vllm:num_requests_kv_fetch_by_stage` 是按阶段统计等待请求数的 Gauge。按待开始（`waiting_to_start`）、进行中（`in_progress`）、已取完待调度（`completed_waiting`）的顺序，三次独立快照分别为甲 10/1/1、乙 1/10/1、丙 1/1/10。哪一组应先查调度，而非传输？

<details><summary>展开判断 · 假设异步加载上限为 11，还能接一个吗？</summary>

丙有 10 条已经取完，仍未进入 Running。先看 D 侧运行名额和 token 预算。甲查准入与资源，乙对照实际完成事件。单次快照只能定位积压，不能给出时长、带宽或命中来源。

该版本调度器把进行中、已取完待调度及仍在跟踪的中止加载一起计入上限。假设中止项为零，乙、丙均为 11，不能再接。甲为 2，仅此限制允许再接，其他条件仍可能阻塞。

</details>

现场先看实际镜像暴露的 HELP、TYPE 和标签。引擎的 `vllm:request_queue_time_seconds` 与 `vllm:request_prefill_time_seconds` 都按秒统计，不能直接当成客户端 TTFT。`vllm:kv_cache_usage_perc` 是已用缓存块比例（0–1），不代表整卡 HBM。VA 镜像是否提供相同指标需实查。

<details><summary>核对依据 · 指标、时钟与昇腾采样</summary>
<p><a href="https://docs.vllm.ai/en/v0.35.0/usage/metrics/">vLLM 0.35.0 指标</a> · <a href="https://docs.vllm.ai/en/v0.35.0/design/metrics/#interval-calculations">计时边界</a> · <a href="https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/metrics/loggers.py#L536-L558">consumer 注册分支</a> · <a href="https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/core/sched/scheduler.py#L2774-L2782">异步准入条件</a></p>
<p><a href="https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/developer_guide/performance_and_debug/service_profiling_guide.html">VA 0.35.0rc 服务分析指南</a>要求按 P 与 D 实例分别配置采样。采集线程会争用 CPU，保留关闭采样的对照，只截取疑点附近的最短窗口。</p>
</details>
