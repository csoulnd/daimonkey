## 3. 混部 Profiling 分析与优化方向 {#profiling}

<style>
#va-profile{--pfg:#c58b40;--dfg:#309e92;--cfg:#6e90c4;font-variant-numeric:tabular-nums}
#va-profile table{display:table;width:100%;margin:0;white-space:nowrap;font-size:14px}
#va-profile :is(td,th){text-align:right;padding:8px 10px}
#va-profile :is(td,th):first-child{text-align:left}
#va-profile th{background:color-mix(in srgb,var(--cfg) 16%,var(--panel))}
#va-profile .pf-wrap{overflow:auto;margin:12px 0;border-radius:5px}
#va-profile .pf-wrap b{color:var(--acc)}
#va-profile figure{margin:18px 0;padding:14px;border:1px solid var(--line);border-radius:7px}
#va-profile figcaption{font-weight:650;margin-bottom:10px}
#va-profile .pf-line{display:grid;grid-template-columns:8em 1fr;align-items:center;gap:8px;margin:6px 0;font-size:13px}
#va-profile .pf-strip{display:flex;gap:3px}
#va-profile .pf-strip span{flex:1;text-align:center;padding:8px 2px;background:color-mix(in srgb,var(--cfg) 16%,var(--panel));border-top:2px solid var(--cfg);border-radius:3px}
#va-profile .pf-strip .pf-p{--cfg:var(--pfg)}
#va-profile .pf-strip .pf-d{--cfg:var(--dfg)}
#va-profile .pf-strip .pf-mo{flex:2}
#va-profile .pf-strip .pf-compact{flex:.55}
#va-profile .pf-chain{display:flex;gap:6px;align-items:center;justify-content:center;font-size:14px}
#va-profile .pf-chain span{padding:10px 6px;flex:1;text-align:center;background:color-mix(in srgb,var(--cfg) 12%,var(--panel));border-radius:4px}
#va-profile .pf-chain span:last-child{--cfg:var(--dfg)}
#va-profile .pf-chain i{color:var(--acc)}
#va-profile .pf-wrap:focus-visible{outline:2px solid var(--acc)}
@media(max-width:600px){#va-profile .pf-line{grid-template-columns:1fr;gap:2px}#va-profile figure{padding:9px}#va-profile .pf-chain{flex-direction:column;gap:0}#va-profile .pf-chain span{width:95%}#va-profile .pf-chain i{transform:rotate(90deg)}}
</style>

<section id="va-profile" markdown="1">

<div class="pf-wrap" role="region" tabindex="0" aria-label="五份采集的对照条件" markdown="1">

| 设备窗口 | 并行 | 输入 / 输出 | 关键条件 |
|---|---|---|---|
| 950PR 混部 | DP8 / EP8 | 128K / 2K | C128 · 90% 前缀重复 |
| 950PR 纯 P | DP8 / EP8 | 128K / 1 | 新增 4,096 · 预算 2,048 |
| 950DT 纯 P | DP8 / EP8 | 128K / 1 | 新增 4,096 · 预算 8,192 |
| 950PR 纯 D | DP8 / EP8 | 128K / 1K | 每卡 16 请求 · DSpark 5 |
| 950DT 纯 D | DP16 / EP16 | 双机 · 仅可见 8/16 卡 | 每卡 64 请求 · MTP 3 |

</div>

五份采集共覆盖 40 个可见 rank，使用 MindIE Profiler 与时间戳交叉核对。950PR 每卡 84 GiB，TP1、DSpark 5、FULL_DECODE_ONLY，基线关闭 SWA bounded replay。950DT 每卡 96 GiB，纯 P 为 28 AIC / 780 W，纯 D 为 20 AIC / 830.4 W。

**比较范围**　纯 P 和纯 D 只覆盖局部设备窗口。硬件、图模式、并行规模和负载均有差异。分离部署的端到端单卡吞吐需要用总输出除以 P、D 两侧合计卡秒，本次没有这条完整基线。

### 3.1 纯 Prefill 的时间差，88.1% 出现在后 20 层 {#profile-prefill}

<div class="pf-wrap" tabindex="0" role="region" aria-label="每新增4096个token的设备窗口毫秒数" markdown="1">

| 每新增 4,096 tokens · ms | 950PR | 950DT | PR − DT |
|---|---|---|---|
| 前 20 层 | 237.57 | 210.78 | 26.79 |
| 后 20 层 | 216.36 | 17.76 | **198.60** |
| 合计 | **453.93** | **228.54** | **225.39** |
| 其中 MoE · 前 / 后 | 113.45 / 109.66 | 116.56 / 6.84 | — |

</div>

两组均命中 126,976 个前缀 token（96.875%）。PR 合计两个 2,048 行窗口，40 层主投影均为 M2048，未见 replay。DT 每窗 457.08 ms，按新增量折半。前段 M8192，后段仅 M384（3 槽 × 128），每卡观察到 8 次 decoder replay。**M 表示计算行数**，两组后段的工作量不同，无法单独归因于硬件、分块或某个算子。

<figure>
<figcaption>DSV4.1 有界回放 · 混合批次算例，非实测</figcaption>
<div class="pf-chain"><span>前段 M2048<br>1,952 P + 96 D</span><i>→</i><span>最后一个 KV 源层<br>写完整历史 KV</span><i>→</i><span>裁剪长 P 查询<br>保留全部 D 验证行</span><i>→</i><span>后段 M224<br>128 P + 96 D</span></div>
</figure>

算例假设只有一个长 P 请求，尾窗 128，满足模型和执行路径约束且未计填充。本轮 PR 混部实际仍为 M2048。20 / 20 是这次模型的分段，不能据此推断通用 P/D 分离只执行半个模型。

### 3.2 本卡只跑 Decode，为什么一轮仍从 30 ms 增至 191 ms？ {#profile-mixed}

<div class="pf-wrap" tabindex="0" role="region" aria-label="950PR 局部周期及MoE时间" markdown="1">

| 950PR 设备窗口 · ms | 前 20 层 | 后 20 层 | 整轮 | MoE 前 / 后 |
|---|---|---|---|---|
| 纯 D · M96 | 12.873 | 12.692 | **29.854** | 6.170 / 6.333 |
| 混部 · 本卡 D M96 | 93.194 | 91.590 | **190.817** | 86.224 / 85.116 |
| 同轮 · 本卡 P+D M2048 | 93.072 | 91.565 | 190.804 | 34.030 / 34.776 |
| 全卡 M2048 · 第 3–8 轮 | 113.318 | 104.819 | 224.276 | 55.449 / 53.913 |

</div>

前后段按互斥设备墙钟统计，含各段前置操作，MoE 已包含在段内。第 18–23 轮，rank 0/3/7 带 P，rank 1/2/6 跑 16 个 D，rank 4/5 跑 15 个 D。全组共 6,612 行，纯 D 组为 768 行。这是输入形状，不能当作输出量或专家分派数。

<figure>
<figcaption>同轮 MoE · 先后关系示意，非等比例时间轴</figcaption>
<div class="pf-line">仅 D · M96<div class="pf-strip"><span class="pf-d">先入核</span><span class="pf-mo">MoE 执行中</span><span>结束</span></div></div>
<div class="pf-line">带 P · M2048<div class="pf-strip"><span class="pf-p pf-mo">P + D 前置计算</span><span>后入核</span><span>结束</span></div></div>
</figure>

**差值集中在 MoE。** 同为本卡 M96，前、后段 MoE 分别增加 80.05、78.78 ms，合计 158.84 ms，占局部周期增量约 98.7%。Attention 为 2.33 → 2.35 ms，含投影的量化矩阵乘为 6.46 → 6.53 ms。优先检查 EP 组内 P/D 工作量不对称和全组新增专家计算。

**不能把 98.7% 解释为通信占比。** 240/240 次观测中最后入核的卡均带 P，八卡起点偏差中位数 2.266 ms，终点仅 0.078 ms。增量中 110.29 ms（69.4%）出现在最后一张卡入核前，余下 48.55 ms 在其后。前段可能同时计算，后段也可能等待，仍需拆分 dispatch、compute、combine。

<details markdown="1"><summary>采集覆盖、图执行与专家偏斜证据</summary>

8 卡 × 26 轮中，144 个本卡窗口有 P+D 证据，64 个仅有 D。8,320 个主干层实例都没有后段缩行。混部 26 轮主干逐算子执行，草稿走图 26 次，纯 D 参考窗口记录 22 对 target / draft 图。

MAC 时间 3.43 → 22.15 ms，但跨卡 MAC 最大值 / 均值从 1.717 降至 1.611。MAC 不是专家 token 直方图，当前不足以证明热点专家导致了更严重的计算偏斜。

</details>

### 3.3 纯 Decode 的验证速率不能直接当成输出吞吐 {#profile-decode}

<div class="pf-wrap" tabindex="0" role="region" aria-label="纯 Decode 验证能力" markdown="1">

| 纯 D 窗口 | 每卡请求 / 草稿长度 | Target / Draft 行数 | 周期 ms | 验证请求/s/卡 |
|---|---|---|---|---|
| 950PR | 16 / 5 | 96 / 80 | 29.908 | 535 |
| 950DT | 64 / 3 | 256 / 192 | 36.374 | 1,759 |

</div>

**分离部署也要关注 MoE。** DT 纯 P 每新增 8,192 tokens 的 457.08 ms 中，MoE 占 246.80 ms（前后段 233.12 / 13.68 ms，约 54%）。纯 D 周期 36.374 ms 中，Target MoE 占 16.196 ms（44.5%），Attention 为 4.522 ms。MoE 从早期 13.29 增至后期 17.30 ms，热点专家与跨机同步仍待核实。未采 P→D 传输和完整资源用量，无法判断端到端瓶颈。

每卡请求数除以周期得到验证速率。PR 混部和纯 D 控制窗口的草稿接受率分别为 46.47% 和 98.46%，按 1 + 5 × 接受率估算，每次验证产出约 3.324 和 5.923 个 token。请求与窗口不同，历史混部首轮的 63.12% 也不能替代当前值。DT 未采到 MTP 3 接受率。

<details markdown="1"><summary>算子窗口与待复现的 16 → 17 槽变化</summary>

纯 D 的 Target MoE 为 12.56 / 16.20 ms（PR / DT），MqsmlaKernel 与 sparse_attn_fwd 为 2.16 / 4.52 ms，QuantBatchMatmulV3 为 4.10 / 1.19 ms。批量与融合范围不同，不能直接当作迁移收益。

另在 PR 混部 M2048 的 rank 0/7，第 11–16 轮到第 17–23 轮，槽位从 16 增至 17，L2–39 的 Mqsmla 约从 498 增至 923–932 μs，MAC 占比从约 94% 降到 51–52%。先匹配 M、实际新增 P、D 与上下文分布、候选 K，再扫 15/16/17/18 槽，核对图模式、tiling 与 PMU。尚不能认定为固定阈值或缺陷。

</details>

### 3.4 实机验证：跨卡 P/D 干扰与调度开关 {#profile-interval}

<div class="pf-wrap" tabindex="0" role="region" aria-label="C128 调度间隔对照" markdown="1">

| 指标 | interval = 1 | interval = 2 |
|---|---|---|
| 整机 / 单卡输出 (tok/s) | **3,573.86 / 446.73** | 2,066.57 / 258.32 |
| TPOT P50 / P90 (ms) | 31.87 / **39.48** | 32.00 / **61.24** |
| TTFT P50 / P90 (ms) | 1,806.83 / 21,924.65 | 3,199.02 / 161,071.27 |
| 客户端并发均值 / 峰值 | 122.596 / 128 | 116.042 / 128 |
| 系统 Running / Waiting 均值 | 113.83 / 8.35 | 85.60 / 26.97 |
| 草稿接受率 | 62.80% | 62.75% |
| 累计输出达到 10% / 正式总时长 (s) | 52.93 / 293.402 | 210.00 / 507.399 |

</div>

**保留 interval = 1。** 改为 2 后，整机输出吞吐下降 42.18%，TPOT P90 超过 50 ms。差距主要出现在早期，累计输出达到 10% 就多用了约 157 秒。

950PR 八卡沿用 P2、DP8/EP8/TP1、每步 2,048 tokens、DSpark 5 和 FULL_DECODE_ONLY。128K 入、2K 出，前缀重复 90%，C128 闭环，仅改 `--prefill-schedule-interval`。两轮各 512/512 成功，输出各 1,048,576 tokens，均无抢占。每轮前缀命中均为 60,122,880 / 67,124,444（89.57%），但预热只覆盖 7/8 卡，分别漏了 rank 3 和 1。每档只测一次，无法排除命中分布的影响，也不足以判定调度器缺陷。

<div class="pf-wrap" tabindex="0" role="region" aria-label="插入 Prefill 后两秒内其余五卡输出" markdown="1">

| 其余五卡 2 秒输出 (tokens) | 热前缀对照 | 插入长 P | 降幅 |
|---|---|---|---|
| interval = 1 | 28,067 | 14,956 | **46.71%** |
| interval = 2 | 28,566 | 14,227 | **50.20%** |

</div>

**三卡增加 Prefill 工作，其余五卡的 Decode 也变慢。** 诊断时每卡保持 16 个 D 请求（128K 入、2,048 出）。三张目标卡各预热 117,964 tokens，长 P 请求实际命中 117,888，各需新算 13,184，对照各新算 128。其余五卡没有新增 P 的 KV，草稿接受率仍接近 99%。降幅只描述插入后两秒的局部干扰。此轮未采设备 trace 或算子形状，无法拆出 MegaMoE 通信等待占比。

**EP 域切分（暂无 PP 性能数据）。** 两套独立 DP4/TP1/EP4 每卡仅权重估计就需至少 80.10 GiB，超过 950PR 运行时可见的 79.81 GiB。DP4×TP2 若仍用 EP8，也无法隔离。

可试 PP2×DP4×TP1。每段 20 层、理论 EP4，每卡主干专家权重约 33.62 GiB，与 EP8 相当。每个请求依次经过两段，不能独立分流。P2 镜像已有 DSpark 辅助状态传输和 A5 缓存镜像逻辑，图模式兼容性、流水线气泡、显存峰值和吞吐仍待实测。

### 3.5 优化与验证顺序 {#profile-plan}

<div class="pf-wrap" tabindex="0" role="region" aria-label="优化验证优先级" markdown="1">

| 顺序 | 现有入口或研发项 | 验证重点 |
|---|---|---|
| 1 · 配置 | `--swa-bounded-replay` | 先校验输出，再看后段 M、耗时与各 rank 一致性 |
| 2 · 已测 | [调度间隔 1 与 2](#profile-interval) | 保留 1，间隔 2 的 TPOT P90 超限 |
| 3 · 观测 | MegaMoE 真实分派 | 区分专家工作量、等待和通信 |
| 4 · 开发 | EP 协同准入与路由 | 限制 P 突发，保留连续纯 D 轮 |

</div>

P2 镜像（vLLM `0.35.0+empty`、VA `0.1.dev8133+g09b4446c7`）已核实上述配置入口。基线显式关闭回放，开启后的精度与收益尚未验证。interval 使用 DP 公共轮号，有 D 且未受容量限制等条件下才可能延后 P，包括在途 P，无法保证整个 EP 严格分时。每步预算暂固定 2,048，序列上限、实际并发、草稿长度和图桶留作后续单变量。

<figure>
<figcaption>Prefill 放行策略 · 研究示意，尚无收益实测</figcaption>
<div class="pf-line">分散准入<div class="pf-strip"><span class="pf-p">P+D</span><span class="pf-p">P+D</span><span class="pf-p">P+D</span><span class="pf-p">P+D</span></div></div>
<div class="pf-line">全组协同<div class="pf-strip"><span class="pf-p">P+D</span><span class="pf-d">纯 D</span><span class="pf-d">纯 D</span><span class="pf-p">P+D</span></div></div>
</figure>

**单卡拆批解决不了跨卡等待。** 候选方案由 EP 全组同步 P 放行轮，在 TTFT 预算内短暂等待。按未命中 token、当前 D 负载和 KV 余量分配请求，兼顾前缀局部性。每轮留出 D 额度，并限制 P 最长等待，避免饥饿。混批图适配、协同调度和路由均需开发。

<details markdown="1"><summary>如何验证专家负载与调度收益</summary>

`X-data-parallel-rank` 可用于定向诊断，先核实实际 engine 映射。MegaMoE 的 `cumulative_local_expert_recv_stats` 仅在存在 `router.eplb_state` 时传入清零的本地专家 int32 计数，默认关闭 EPLB 时为 None。它不能还原来源卡到目的卡的完整矩阵。强制 EPLB 会替换真实路由，只用于诊断。

尚无真实逐专家统计。先做不改变路由的采样，记录物理专家与目的卡的最大值 / 均值、变异系数、填充量、有效 M 和通信，再评估 EPLB 与冗余专家。阶段拆分、等待可视化和非阻塞流水需要算子或运行时支持。

</details>

**验收条件**　固定到达流与缓存状态，要求 TPOT P90 ≤ 50 ms。同步对比整机输出 tok/s、每卡秒产出、TTFT、最大输出间隔、P 等待、全 EP 纯 D 轮占比、专家分布和真实接受率。
</section>
