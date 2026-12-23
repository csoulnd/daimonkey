---
title: "性能评测指标与压测方法：TTFT、TPOT、Goodput 与压测工具"
type: guide
domain: inference
status: active
one_liner: "系统梳理 TTFT/TPOT/ITL/Goodput 与帕累托前沿，避开压测陷阱并对比主流工具。"
prereq: [eval-intro]
related: []
sources:

  - https://docs.vllm.ai/en/latest/benchmarking/
  - https://github.com/ai-dynamo/aiperf
  - https://github.com/modelscope/evalscope
version: "v0.1"
---

# 性能评测指标与压测方法：TTFT、TPOT、Goodput 与压测工具

在第五卷我们从理论上定义了 TTFT、TPOT 与系统吞吐；但在真实压测现场，同样一套硬件和模型，换一种压测姿势能测出相差 **3–5 倍** 的“漂亮数字”。本篇从工程实测视角，讲清**当下主流的性能评测指标体系、帕累托前沿（Pareto Frontier）分析法、五大常见压测陷阱，以及主流开源压测工具**。

先看延迟-吞吐帕累托前沿、避坑要点与工具全景图：

```learn-diagram
eval-perf-svg
```

## 1. 主流推理性能评测指标字典

生产级性能评测必须把指标拆成**用户体验（延迟）**、**集群效率（吞吐/Goodput）**与**硬件利用率**三组同时上报：

| 类别 | 核心指标 | 精确定义与工程解读 |
|---|---|---|
| **单请求延迟** | **TTFT**（Time To First Token） | 从发起请求到收到第 1 个输出 token 的耗时；包含网络排队 + Tokenize + Prefill，决定“首字响应快不快” |
| **单请求延迟** | **TPOT**（Time Per Output Token） | 从首个到末个 token 的时间除以 `输出数 − 1`。输出不足两个时无定义。 |
| **单请求延迟** | **ITL**（Inter-Token Latency） | 相邻两个输出 token 之间的**逐次真实间隔**；均值与 TPOT 接近，但 **P99 ITL** 能立刻暴露 Chunked 抢占或 GC 卡顿！ |
| **单请求延迟** | **E2E Latency** | 端到端总耗时（非流式 API、批量离线推理与 Agent 工具同步等待核心关注项） |
| **系统效率** | **Output / Total Throughput** | 单位时间内集群合计产出的**输出 tok/s**（常更关注）或**输入+输出总 tok/s**，归一化到单卡记为 **`tok/s/GPU`** |
| **系统效率** | **Goodput（有效吞吐）** | **同时满足 `TTFT ≤ T₁` 且 `TPOT ≤ T₂` 双 SLA 达标条件的有效请求率或有效吞吐**——2026 线上容量规划的绝对核心指标！ |
| **硬件利用率** | **MFU / MBU** | 实测有效算力 / 硬件峰值算力（Prefill 核心看 **MFU**）；实测有效显存读写带宽 / HBM 理论带宽（Decode 核心看 **MBU**） |

## 2. 脱离延迟谈吞吐就是耍流氓：帕累托前沿（Pareto Frontier）

很多厂商宣传海报只丢出一个极大 Batch（如 `B = 512`）跑出来的“峰值吞吐”，绝口不提此时单用户 TPOT 已经慢到 `180 ms/tok`（每秒只蹦 5 个字，根本没法交互！）。

固定负载分布，扫描并发度或到达率。图中横轴使用每条请求平均间隔的 P99（TPOT P99），纵轴看输出吞吐。若关注逐次卡顿，另看 ITL 分布。

- 在横轴上按业务需求划出 **SLA 红线**（例如交互对话要求 `TTFT P99 ≤ 1.5s`、`TPOT P99 ≤ 50ms`，即 `≥ 20 tok/s`）；
- 红线左侧只表示 TPOT P99 通过，还要检查 TTFT 和失败率。计算 Goodput 要逐条核对是否同时达标。
- 在相同约束下比较可持续吞吐，同时记录延迟变化。

### 首个 token 快了，整场就更快吗？ {#request-case}

下面用一组教学时间戳区分单条延迟和整场吞吐。比较两种配置时，固定输入、到达序列和缓存初态，同时报告失败数。

- **一条成功请求**输入 8192、输出 128 个 token。客户端从 0 ms 发出，200 ms 收首个，2740 ms 收末个。TTFT 为 200 ms，TPOT 为 `(2740 − 200) ÷ 127 = 20 ms`，即首个之后平均 50 token/s。单次 ITL 仍可能超过 20 ms。
- **一场测试**从首次发出到全部结束共 10 s，发出 10 条，成功 8 条各输出 128 个，失败 2 条不计产出。成功吞吐 `8 ÷ 10 = 0.8 请求/s`，输出吞吐 `8 × 128 ÷ 10 = 102.4 token/s`。若仅 6 条同时满足 TTFT ≤ 300 ms 和 TPOT ≤ 25 ms，Goodput 为 `0.6 请求/s`。

若请求只输出一个 token，仍能报告 TTFT，但没有第二个时间戳可算 TPOT。

若首字慢、后续却很稳，先把[请求时间线拆到调度器和 Worker](/learn/inference/framework-lifecycle#execution-case)，再判断该优化排队、计算还是传输。

## 3. 科学压测方法与必避的五大“假跑分”陷阱

### 3.1 两种压测流控模式怎么选？

- **固定并发数模式（Concurrency Sweep，如 `C = 1, 4, 16, 64, 128`）**：压测客户端始终维持 `C` 条在途请求（完成 1 条立刻补发 1 条），最适合快速摸清引擎在不同 Batch 下的 Roofline 吞吐极限与显存水位；
- **泊松到达率模式（Poisson Request Rate, `QPS = λ`）**：模拟真实线上用户的随机突发到达，会真实触发请求排队等待（Queueing Delay），是验证 **Goodput 与 P99 TTFT SLA** 不可或缺的准线上压测方式。

### 3.2 长度分布设计

- **标准 `(ISL, OSL)` 网格扫描**：便于跨框架/跨芯片横向对标，业界典型组合包括短对话 `1K / 1K`、常规 `4K / 1K`、长思考链 `2K / 8K`、以及 Agent 重输入 `32K / 512` 与 `128K / 1K`；
- **真实业务 Trace 回放**：抽取线上脱敏日志或 ShareGPT / 真实多轮 Agent 轨迹，还原异构长度方差与真实多轮 Prefix 复用比例。

### 3.3 五大经典“假跑分”陷阱

1. **Prefix Cache 意外污染**：用同一条固定文本反复并发压测，引擎开启 APC 后直接 99% 命中缓存跳过了 Prefill，测出离谱的虚假 TTFT！**测冷启动必须给每条请求头部注入唯一随机盐值**；
2. **忘记开启 `ignore_eos`（控制真实 OSL）**：要求测 `OSL = 1024`，但模型答到第 80 个字就吐出 `EOS` 结束了，导致实际平均输出只有 80 token，吞吐与显存压力完全失真；
3. **缺少 Warmup 预热**：把前几条触发 `torch.compile`、CUDA/ACL Graph 捕获和显存池初始化的冷启动耗时算进了正式统计；
4. **只报平均值、隐藏 P99 尾延迟**：偶发的长 Prompt 抢占、KV 换出或 Python GC 停顿在均值里几乎看不出来，却会让真实用户明显感觉“卡顿”；
5. **客户端成为瓶颈**：单进程 Python 压测脚本在高 QPS 流式 SSE 接收下可能自己先跑满 CPU，拉高客户端侧观测到的假延迟——压测端务必多进程/异步并监控客户端 CPU。

## 4. 当下主流性能压测工具地图

- **`vllm bench serve` / `vllm bench throughput`**：vLLM 官方内置统一压测套件，开箱支持 OpenAI 接口、泊松到达、ShareGPT/随机长度、多轮前缀命中率控制以及 Goodput SLA 自动评估；
- **`EvalScope Perf`（魔搭开源）**：国内生态（含 NVIDIA 与昇腾 NPU）使用极广，支持流式指标、多模态图文压测、可视化报表与 OpenAI 兼容端点；
- **`NVIDIA AIPerf`（原 GenAI-Perf 演进版）**：精细统计 TTFT/ITL 全分位分布、自动扫描并发曲线，原生适配 vLLM、SGLang 与 TensorRT-LLM；
- **`SGLang bench_serving`**：轻量高速，内置多种随机/多轮 Prefix 压测模式；
- **`MLPerf Inference` & `InferenceMAX`**：面向跨代硬件与整机方案对比的行业权威标准，强制把性能吞吐与严格精度达标线绑定在一起。

性能数字跑漂亮了，但模型有没有变笨、量化有没有静默掉点？下一篇[精度评测方法与误差归因：量化/优化无损验证与对齐](/learn/inference/accuracy-eval-methods)将拆解三层精度验证体系与逐层二分排障法。

## 参考资料
- [vLLM Benchmarking Suite](https://docs.vllm.ai/en/latest/benchmarking/)
- [NVIDIA AIPerf (GenAI-Perf Next)](https://github.com/ai-dynamo/aiperf)
- [ModelScope EvalScope Performance Benchmark](https://github.com/modelscope/evalscope)
