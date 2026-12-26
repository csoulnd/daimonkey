---
title: "本章导读：推理性能与精度评测全景"
type: guide
domain: inference
status: active
one_liner: "建立推理优化上线前的性能 SLO 与精度无损双门禁体系，区分三类核心评测。"
prereq: [comm-and-sampling-ops]
related: []
sources:

  - https://mlcommons.org/benchmarks/inference-datacenter/
  - https://docs.vllm.ai/en/latest/benchmarking/
version: "v0.1"
---

# 本章导读：推理性能与精度评测全景

走完前面七卷，我们从张量与硬件物理底座出发，一路打通了模型结构、2026 五大模型家族、理论 Roofline 与显存账本、现代推理系统（vLLM V1/MRV2、调度、Paged KV、并行、量化、投机、图编译）以及 CUDA/昇腾双栈核心算子。

但在真实工程里，**没有经过严谨评测验证的优化，本质上只是在蒙眼狂奔**：

- 切了 W4A16 或 FP4 量化，吞吐涨了 2 倍，结果线上代码生成的括号频繁出错、Agent 的 JSON 工具参数静默乱码；
- 开大了 Chunked Prefill 预算或关闭了投机，均值吞吐看似漂亮，结果 P99 字间延迟飙到 200 ms，用户体验直线崩塌；
- 从 CUDA 迁移到昇腾 NPU（或升级了新版本引擎），跑几条“你好”看起来没问题，一到 128K 长上下文才发现稀疏索引偏移导致胡言乱语。

第八卷《评测》专门建立一套**可落地、可复现的推理评测体系**。先看上线前的“双门禁”全景图：

```learn-diagram
eval-overview-svg
```

## 1. 先分清三类完全不同的评测（别混为一谈！）

很多团队把评测跑乱，根源是把下面三类目标截然不同的评测揉成了一锅粥：

| 评测类型 | 核心回答的问题 | 典型指标与工具 | 谁最关心？ |
|---|---|---|---|
| **① 模型能力评测（Capability Eval）** | 模型本身有多聪明？GLM-5.3 和 DeepSeek-V4 谁写代码更强？ | `SWE-bench`、`AIME`、`GPQA`、`BFCL`（OpenCompass / EvalScope） | 算法与模型选型团队 |
| **② 推理无损对齐评测（Fidelity / Parity Eval）** | 做了量化、稀疏、算子融合或跨芯片迁移后，**相对 BF16 基线有没有掉点？** | L1 Logits 余弦相似度 / KL 散度 + L2 PPL + L3 关键任务回归 | 推理引擎与量化部署工程师 |
| **③ 推理性能压测（Serving Performance Benchmark）** | 在满足线上延迟红线（SLA）的前提下，**每张卡能扛多大并发、单百万 token 成本多少？** | `TTFT / TPOT / ITL P99`、`Goodput`、`tok/s/GPU`（`vllm bench` / `AIPerf`） | 推理系统与容量规划工程师 |

对于推理工程上线，真正决定能否发版的是 **② 精度无损门禁（Gate 1）** 与 **③ 性能 SLO 门禁（Gate 2）** 的严格组合——**精度不达标一票否决，脱离延迟红线的最高吞吐同样无效！**

## 2. 受控对照的四条铁律

无论性能压测还是精度评测，只要漏掉下面四条里任何一条，对比结论就可能完全失真：

1. **同硬件与同资源口径**：明确单卡/多卡拓扑、互联方式与卡数，性能按 `tok/s/GPU` 归一化对比；
2. **同模板与同解码参数**：严格锁定 `Chat Template`、System Prompt、`stop_tokens`、`max_tokens` 与 `temperature/top_p`；
3. **同长度分布与同冷热缓存**：性能压测必须显式声明 `(ISL, OSL)` 长度分布以及 Prefix Cache 是冷启动还是指定命中率；
4. **基线优先**：所有优化结果必须与同一套受控环境下的 **BF16 官方基线** 并排呈现。

## 3. 本卷 7 篇导览 {#3-本卷-4-篇导览}

1. **[性能评测指标与压测方法](/learn/inference/perf-benchmark-metrics)**：系统梳理 TTFT、TPOT、ITL 分位、Goodput、MFU/MBU 与帕累托前沿曲线，拆解五大“假跑分”陷阱与主流压测工具；
2. **[故障诊断](/learn/inference/ttft-diagnosis)** 用三条同样慢的请求区分排队、计算与交接。
3. **[容量规划与成本](/learn/inference/capacity-planning)** 通过 P/D 组级供给和逐请求达标记录估算单位成本。
4. **[AutoKernel 4P+4D 实战](/learn/inference/autokernel-4p4d-practice)** 复现单机八卡测试，比较首轮和暖缓存下的达标率。
5. **[精度评测方法与误差归因](/learn/inference/accuracy-eval-methods)**：拆解「L1 Logits 微观对齐 → L2 分布快筛 → L3 生成式回归」三层金字塔，以及 5 分钟锁定故障层的逐层二分诊断法；
6. **[主流评测数据集地图](/learn/inference/mainstream-datasets)**：盘点 2026 年通用、数学推理、代码/SWE、长上下文与 Agent/多模态五大维度的权威数据集，并给出不同推理变更的“黄金最小回归组合”。

接下来进入[性能评测指标与压测方法：TTFT、TPOT、Goodput 与压测工具](/learn/inference/perf-benchmark-metrics)，先把性能这笔账测准。

## 参考资料
- [MLPerf Inference Datacenter Benchmark](https://mlcommons.org/benchmarks/inference-datacenter/)
- [vLLM Benchmarking Suite Documentation](https://docs.vllm.ai/en/latest/benchmarking/)
