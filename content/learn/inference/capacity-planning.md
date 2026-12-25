---
title: "容量规划与成本：吞吐最高的方案，为什么反而多花两张卡？"
type: guide
domain: inference
status: active
one_liner: "调整 P/D 组数找瓶颈，再按双 SLO 计算 Goodput 和每百万有效输出 token 的成本。"
prereq: [perf-benchmark-metrics]
related: []
sources:
  - https://www.usenix.org/conference/osdi24/presentation/zhong-yinmin
  - https://docs.vllm.ai/en/stable/cli/bench/serve/
version: "v0.1"
---

# 容量规划与成本：吞吐最高的方案，为什么反而多花两张卡？

同样发出 100 条请求，方案 A 用 12 张卡，全部成功。方案 B 只用 10 张卡，失败了 10 条。如果只看准时交付的输出，谁更划算？先留一个猜想。

全文使用**合成教学数据**。固定同一模型、精度和卡型，每条请求输入 4096 个 token，成功时输出恰好 128 个，无前缀命中。吞吐、链路与价格都是假设，未在 GPU 或 NPU 上实测。

## P 和 D 各一组，为什么先堵在 D？ {#capacity}

把各段换成同一单位。一个 Prefill 组用 2 卡做 TP2，每秒处理 32768 个输入 token，折合 **8 请求/s**。一个 Decode 组用 4 卡做 TP4，每秒交付 4 条完整请求的解码工作量。这个组级 profile 已计入首词交接约定，不用 128 反推 Decode 步数。两端 PP 均为 1，增加组数就是复制整组。

假设每次交接需要 1 GiB，所有组共用一条有效带宽 10 GiB/s 的链路。先预测：从 2P + 1D 出发，只加一组 P，能接下每秒 7 条的持续到达吗？

```learn-diagram
capacity-lab
```

<details><summary>练习一 · 展开配卡推导</summary>

不能。供给上界是 min(8 × P 组数, 10, 4 × D 组数)。加 P 后仍卡在 D 的 4 请求/s。换成 1P + 2D，三段依次为 8、10、8，10 张卡就能通过初筛。若交接带宽减半，任意组数都过不了 5 请求/s。备用组不接流量时只计费，不加到供给里。

</details>

这是持续负载下的理想上界。恰好等于到达率就没有余量，低于上界也可能排队。重尾输入、路由偏斜、共享链路上的其他流量都会改变结果。改成 TP8 时通信和显存布局也变了，必须重测整组，不能把 TP4 的速率乘二。

## 总输出更多，为什么准时完成的请求更少？ {#goodput}

下面换到**两份固定的模拟观测记录**。它们不随上面的配卡器改变。每场从首个请求发出到全部结束共 20 秒，前 16 秒发出相同的 100 条请求，随后排空。A 用 2P + 2D，B 用 1P + 2D。两者采用不同批处理策略，完成率和延迟都是给定观测，不能把差异单独归因于卡数。

对每条成功请求，同时检查首词延迟 TTFT 和后续平均间隔 TPOT（首词到末词的时间除以 127）。先按 300 ms 和 25 ms 两条上限手算，边界值算达标。只知道两列各自的 P99，无法还原同一请求是否同时通过。

```learn-diagram
capacity-ledger
```

## 哪些费用要分摊给有效输出？ {#unit-cost}

在同一窗口里，Goodput = 双达标成功数 ÷ 20 秒。本例每条成功输出等长，所以有效输出速率 G = Goodput × 128。若输出长短不一，应把达标请求各自的实际输出数相加再除以窗口秒数。

**每百万有效输出 token 成本 =（全部计费卡数 × 每卡时价 + 其他每小时费用）× 1,000,000 ÷ (3600 × G)**。失败、超时、预留和排空期间仍然付费。这里的时价按秒折算，其他费用可含主机和网络。若 G 为零，单位成本未定义。

<details><summary>练习二 · 默认价格下，B 更便宜就一定能上线吗？</summary>

A 和 B 的成功输出分别为 640 和 576 token/s。双达标数只有 60 和 80，所以有效输出分别为 384 和 512 token/s。每卡时价 1.80 元，其他费用为零，A 花 0.12 元交付 7680 个有效 token，B 花 0.10 元交付 10240 个。每百万分别为 15.63 和 9.77 元。

若只要求 Goodput 至少 3.5 请求/s，B 能达到，A 反而不够。如果另有成功率至少 99% 的要求，B 的 90% 直接出局。还要核验 A 是否达到目标 Goodput、精度与尾延迟，不能据此宣布 A 合格。

</details>

**实际验收**可参考 [DistServe 的分阶段资源规划](https://www.usenix.org/conference/osdi24/presentation/zhong-yinmin)，固定模型、输入分布和缓存状态，按到达率逐档回放。支持该选项的 [vLLM bench serve](https://docs.vllm.ai/en/stable/cli/bench/serve/) 可用 `--goodput ttft:300 tpot:25` 指定毫秒阈值。另存逐请求结果，复核失败、排空窗口与计费边界，再做[精度验收](/learn/inference/accuracy-eval-methods)。
