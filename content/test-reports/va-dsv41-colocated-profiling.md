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

### 3.5 缩小 EP 域：PP2×DP4 实机对照 {#profile-pp2}

<style>
#va-profile .pp-grid{max-height:55vh}
#va-profile .pp-grid :is(th,td:first-child){position:sticky;background:var(--panel);z-index:1}
#va-profile .pp-grid th{top:0;background:color-mix(in srgb,var(--cfg) 16%,var(--panel));z-index:2}
#va-profile .pp-grid :is(th,td):first-child{left:0;box-shadow:1px 0 var(--line)}
#va-profile .pp-grid th:first-child{z-index:3}
#va-profile .pp-command code{overflow-wrap:anywhere}
#va-profile .pp-command pre{overflow:auto;white-space:pre}
#va-profile .pp-shot{display:block;width:100%;min-width:680px;max-width:none}
</style>

<div class="pf-wrap pp-grid" tabindex="0" role="region" aria-label="PP2 正式性能对照" markdown="1">

| 配置 | 成功 | 整机 / 单卡输出 (tok/s) | TPOT P50 / P90 (ms) | TTFT P50 / P90 (ms) | 用时 (s) | 并发均值 / 峰值 | 命中率 | 草稿接受率 |
|---|---|---|---|---|---|---|---|---|
| DP8 / EP8 | 512/512 | 3,573.86 / 446.73 | 31.87 / 39.48 | 1,806.83 / 21,924.65 | 293.402 | 122.596 / 128 | 89.57% | 62.80% |
| PP2 / DP4 / EP4 | 512/512 | **3,583.77 / 447.97** | 31.88 / 39.80 | 1,343.39 / 16,090.73 | 292.590 | 120.5386 / 128 | 89.92% | 63.12% |

</div>

**整机吞吐基本持平（+0.28%）。** 8×950PR（84 GiB/卡），P2 镜像、1214 权重，128K 入、2K 出、90% 前缀重复，C128 闭环，seed 2128。两轮均无抢占。相对 [DP8 历史基线](#profile-interval)，PP2 的 TPOT P90 增加 0.32 ms，TTFT P90 降低 26.61%。引擎预热覆盖从 7/8 变为 4/4，未命中输入从 7,001,564 降至 6,765,788 tokens（−3.37%），不能单独归因于 EP 切分。

**两段串成一条流水线。** 每个请求依次经过 PP0（rank 0、2、4、6）和 PP1（rank 1、3、5、7），每段 EP4、TP1。按配置与镜像代码，两个阶段分别执行 L0–19、L20–39，未采逐层 trace。模型加载占用分别为 40.43、42.77 GiB/卡，PP0 可用 KV 为 21.24–21.26 GiB/卡。

<details><summary>PP2 · AISBench 结果图（根据聚合数据重建，非原生截图）</summary>
<div class="pf-wrap" tabindex="0"><img class="pp-shot" alt="PP2 聚合重建，整机输出 3583.7737 tok/s，TPOT P90 39.80 ms" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4NDAiIGhlaWdodD0iNDI4IiBmb250LWZhbWlseT0ibW9ub3NwYWNlIiBmb250LXNpemU9IjE2IiB4bWw6c3BhY2U9InByZXNlcnZlIj48cmVjdCB3aWR0aD0iODQwIiBoZWlnaHQ9IjQyOCIgZmlsbD0iIzEwMTkyMiIvPjx0ZXh0IHg9IjIyIiB5PSIzMCIgZmlsbD0iIzY1ZTJjYSI+QUlTQmVuY2ggICAvICAgUFAyIMOXIERQNCAgIMK3ICAg6IGa5ZCI5pWw5o2u6YeN5bu677yI6Z2e5Y6f55Sf5oiq5Zu+77yJPC90ZXh0Pjx0ZXh0IHg9IjIyIiB5PSI1OSIgZmlsbD0iIzY1ZTJjYSI+Q29tbW9uIE1ldHJpY3MgICAgICAgICAgICAgICAgICAgICAgICAgICBWYWx1ZTwvdGV4dD48dGV4dCB4PSIyMiIgeT0iODgiIGZpbGw9IiNlMWVhZjIiPlN1Y2Nlc3NmdWwgLyBGYWlsZWQgUmVxdWVzdHMgICAgICAgICAgICAgNTEyIC8gMDwvdGV4dD48dGV4dCB4PSIyMiIgeT0iMTE3IiBmaWxsPSIjZTFlYWYyIj5CZW5jaG1hcmsgRHVyYXRpb24gICAgICAgICAgICAgICAgICAgICAgIDI5Mi41ODk5MDAgczwvdGV4dD48dGV4dCB4PSIyMiIgeT0iMTQ2IiBmaWxsPSIjZTFlYWYyIj5SZXF1ZXN0IFRocm91Z2hwdXQgICAgICAgICAgICAgICAgICAgICAgIDEuNzQ5OSByZXEvczwvdGV4dD48dGV4dCB4PSIyMiIgeT0iMTc1IiBmaWxsPSIjZTFlYWYyIj5JbnB1dCBUb2tlbnMgICAobWluIC8gYXZnIC8gbWF4KSAgICAgICAgIDEzMTEwMSAvIDEzMTEwMi40Mjk3IC8gMTMxMTE1PC90ZXh0Pjx0ZXh0IHg9IjIyIiB5PSIyMDQiIGZpbGw9IiNlMWVhZjIiPk91dHB1dCBUb2tlbnMgcGVyIFJlcXVlc3QgICAgICAgICAgICAgICAgMjA0ODwvdGV4dD48dGV4dCB4PSIyMiIgeT0iMjMzIiBmaWxsPSIjZTFlYWYyIj5Ub3RhbCBJbnB1dCAvIE91dHB1dCAvIEFsbCBUb2tlbnMgICAgICAgIDY3MTI0NDQ0IC8gMTA0ODU3NiAvIDY4MTczMDIwPC90ZXh0Pjx0ZXh0IHg9IjIyIiB5PSIyNjIiIGZpbGw9IiM2NWUyY2EiPlRocm91Z2hwdXQgKHRvay9zKSAgICAgICAgICAgICAgICAgICAgICAgSW5wdXQgICAgICAgIE91dHB1dCAgICAgIFRvdGFsPC90ZXh0Pjx0ZXh0IHg9IjIyIiB5PSIyOTEiIGZpbGw9IiNlMWVhZjIiPjggTlBVcyAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgMjI5NDE0Ljc3ICAgIDM1ODMuNzczNyAgIDIzMjk5OC41NDwvdGV4dD48dGV4dCB4PSIyMiIgeT0iMzIwIiBmaWxsPSIjZTFlYWYyIj5QZXIgTlBVICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDI4Njc2Ljg1ICAgICA0NDcuOTcgICAgICAyOTEyNC44MjwvdGV4dD48dGV4dCB4PSIyMiIgeT0iMzQ5IiBmaWxsPSIjNjVlMmNhIj5MYXRlbmN5IChtcykgICAgICAgICAgICBBdmVyYWdlICAgICAgICAgIFA1MCAgICAgICAgICBQOTAgICAgICAgICBQOTk8L3RleHQ+PHRleHQgeD0iMjIiIHk9IjM3OCIgZmlsbD0iI2UxZWFmMiI+VFRGVCAgICAgICAgICAgICAgICAgICAgNDQ2OS42MCAgICAgICAgICAxMzQzLjM5ICAgICAgMTYwOTAuNzMgICAg4oCUPC90ZXh0Pjx0ZXh0IHg9IjIyIiB5PSI0MDciIGZpbGw9IiNlMWVhZjIiPlRQT1QgICAgICAgICAgICAgICAgICAgIDMxLjQ2NzUgICAgICAgICAgMzEuODggICAgICAgIDM5LjgwICAgICAgIDQ2LjkyPC90ZXh0Pjwvc3ZnPg=="></div>
<p>输入吞吐含前缀命中，未命中输入约 23,123.79 tok/s。每条输出 2,048 tokens，E2E 均值约 68.88 s，按平均 TTFT + 2,047 × 平均 TPOT 推导。未取得 E2E P90。</p>
<p>四引擎各完成 127 / 129 / 127 / 129 条，平均运行 114.193、等待 5.796，KV 使用率峰值 12.26%。8 个 worker 均完成图捕获，初始化预热缩至 1,296 tokens，调度上限仍为 2,048。</p>
</details>

<details class="pp-command"><summary>容器 · Bash 启动模板</summary>
<p>预设容器名 NAME、本地镜像 P2_IMAGE、权重目录 WEIGHTS 和独立工作目录 WORK。</p>
<p><button class="env-copy" type="button">复制命令</button></p>
<pre><code>docker run -d --name "$NAME" --label pp.owner="$NAME" \
  --cidfile "$WORK/cid" --network host --pid host \
  --privileged --user root --shm-size 256g \
  --device=/dev/davinci{0,1,2,3,4,5,6,7} \
  --device=/dev/{davinci_manager,hisi_hdc,ummu,uburma} \
  -v /usr/local/Ascend/driver:/usr/local/Ascend/driver:ro \
  -v /usr/local/dcmi:/usr/local/dcmi:ro \
  -v /usr/local/bin/npu-smi:/usr/local/bin/npu-smi:ro \
  -v /etc/ascend_install.info:/etc/ascend_install.info:ro \
  -v "$WEIGHTS:/model:ro" -v "$WORK:/work" -w /work \
  "$P2_IMAGE" sleep infinity</code></pre>
</details>

<details class="pp-command"><summary>服务 · 容器内执行</summary>
<p>使用容器内 Bash，按 20 / 20 层分段。</p>
<p><button class="env-copy" type="button">复制命令</button></p>
<pre><code>set -e
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
source /usr/local/Ascend/cann/set_env.sh
if [[ -f /usr/local/Ascend/nnal/atb/set_env.sh ]]; then
  source /usr/local/Ascend/nnal/atb/set_env.sh
fi
export ASCEND_LOCAL_COMM_RES='{"version":"1.3"}'
export ASCEND_RT_VISIBLE_DEVICES=0,1,2,3,4,5,6,7
export CANNBOTDSL_CACHE_DIR=/var/cache/cannbotdsl
export GLOO_SOCKET_IFNAME=lo
export HCCL_BUFFSIZE=1600
export HCCL_CONNECT_TIMEOUT=1200
export HCCL_EXEC_TIMEOUT=3600
export HCCL_OP_EXPANSION_MODE=CCU_SCHED
export OMP_NUM_THREADS=10 OMP_PROC_BIND=false
export PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
export VLLM_ENGINE_READY_TIMEOUT_S=2400
export VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS=3000
export VLLM_USE_FASTOKENS=1 VLLM_USE_V2_MODEL_RUNNER=1
export VLLM_PP_LAYER_PARTITION=20,20
exec vllm serve /model \
  --served-model-name dsv41 --host localhost --port 8000 \
  --data-parallel-address localhost --data-parallel-rpc-port 13345 \
  --data-parallel-size 4 --pipeline-parallel-size 2 \
  --tensor-parallel-size 1 --enable-expert-parallel \
  --block-size 128 --enable-prefix-caching \
  --max-model-len 1048576 --max-num-batched-tokens 2048 \
  --max-num-seqs 64 --gpu-memory-utilization 0.86 \
  --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
  --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' \
  --kernel-config '{"moe_backend":"deep_gemm_mega_moe"}' \
  --additional-config '{"combine_quant_mode":4,"multistream_overlap_shared_expert":false}' \
  --linear-backend deep_gemm --quantization deepseek_v4_fp8 \
  --sparse-indexer-topk-backend deep_select --no-swa-bounded-replay \
  --tokenizer-mode deepseek_v41 --reasoning-parser deepseek_v41 \
  --tool-call-parser deepseek_v41 --enable-auto-tool-choice \
  --trust-remote-code</code></pre>
</details>

<details class="pp-command"><summary>测试 · AISBench 独立客户端</summary>
<p>客户端共享内存 4 GiB。先用 X-data-parallel-rank 逐引擎生成 32 tokens，再分别预热 117,994 输入 tokens。脚本另有 8 条预热，正式配置 temperature=0、ignore_eos=True。PREFIX_JSONL 与 FORMAL_JSONL 指向冻结数据，脚本 SHA256 <code>dc04d4c2c79e0202b6eefe14c0e4434c9f1628cb17824798015a49ffd163880d</code>。</p>
<p><button class="env-copy" type="button">复制命令</button></p>
<pre><code>export AISBENCH_REPLAY_PREFIX="$PREFIX_JSONL"
timeout --signal=TERM 900 /usr/bin/python3 -c \
'import random,runpy; random.seed(2128); runpy.run_path("aisbench_test.py",run_name="__main__")' \
  --input_len 131072 --output_len 2048 \
  --data_num 512 --concurrency 128 --request_rate 0 \
  --test_type stream --dataset_type prefix_cache \
  --prefix_num 1 --repeat_rate 90% --prefix_test \
  --dp 4 --seed 2128 --npu_num 8 --dataset "$FORMAL_JSONL"</code></pre>
</details>

**反序插入诊断：其他引擎仍会减速。** 四引擎各 32 条解码流（128K 入、2K 出），全部收到首 token 后第 3 秒和第 8 秒向引擎 0 各插入一条输出 1 token 的请求。两轮交换顺序，表中统计其余 96 条流的客户端接收量。

<div class="pf-wrap pp-grid" tabindex="0" role="region" aria-label="PP2 反序插入诊断" markdown="1">

| 插入顺序 | 新算 tokens | 前 2 s | 后 0–2 s | 后 2–4 s | 首窗变化 | 插入耗时 (ms) |
|---|---|---|---|---|---|---|
| A · 对照 | 128 | 16,353 | 15,629 | 16,090 | −4.43% | 265.67 |
| A · 长 P | 13,184 | 16,120 | 12,315 | 16,269 | **−23.60%** | 897.12 |
| B · 长 P | 13,184 | 17,569 | 12,894 | 17,247 | **−26.61%** | 905.09 |
| B · 对照 | 128 | 17,324 | 16,546 | 17,378 | −4.49% | 289.42 |

</div>

其余引擎未命中增量为零，无抢占。插入期间投机接受率达 99.39%–99.64%，高于正式负载。DP8 同时向三引擎插入共 39,552 个新算 tokens，每引擎 16 条流。PP2 仅向一个引擎插入 13,184 个，每引擎 32 条流。两次负载不同，无法据此计算缩小 EP 域的改善比例，客户端窗口也不能替代设备单步计时。

**PP2 已跑通，切分收益仍无法判断。** 正式压测末尾约 50 秒及后续 P 插入诊断均与 UDMA 超时重叠。基础通信检查通过，但未覆盖 IPoURMA 故障路径。保留本轮读数，待通信稳定后再评估。

退出时请求已排空，worker 仍以 `mode=abort` 结束。下轮需验证正值 `--shutdown-timeout` 和外层退出宽限期。

### 3.6 优化与验证顺序 {#profile-plan}

<div class="pf-wrap" tabindex="0" role="region" aria-label="优化验证优先级" markdown="1">

| 优先级 | 待验证项 | 验证方法与判断依据 |
|---|---|---|
| 1 · 先审计 | SWA bounded replay | 纯 P 曾使用。先核对混批裁剪原理、镜像代码与已知 issue，确认 D 验证行和缓存状态完整。再对照 OFF / ON，先验首 token、续写与精度，再看后段缩行和吞吐。 |
| 2 · 单变量 | DSpark K5 → K3 | 固定请求、预热和其余配置。比较真实接受率、每步产出与耗时，核对整机输出吞吐和 TPOT P90。 |
| 3 · 对照 | EPLB OFF / ON | 先采真实专家分派，核对冗余专家的显存余量。比较负载分布、重平衡开销与端到端表现，保留真实路由。 |
| 4 · 算子 A/B | D 侧 MegaMoE FP4 激活 | 先验证独立 D 参考配置的执行路径和精度，再固定其余参数，对混部进程全局切换后端，在纯 D、纯 P 和混发下分别比较 MegaMoE 耗时、TPOT、TTFT 与整机输出吞吐。 |
| 低 · 调度 | 分块与长请求阈值 | 暂保留每步 2,048 tokens，后置调整 `long_prefill_token_threshold`。[调度间隔](#profile-interval)保留 1，改为 2 后吞吐下降 42.18%，TPOT P90 超限。 |
| 低 · 拓扑 | [PP2 × DP4](#profile-pp2) | 吞吐基本持平。通信异常与测量窗口重叠，暂不据此选择拓扑。 |

</div>

**Replay 先保持关闭。** P2 普通 Prefill 裁剪时每请求保留末 128 行，Decode 保留全部验证行。请求 `prompt_logprobs` 会绕过裁剪，单测这条路径无法验证精度。OFF / ON 对照需覆盖冷启动、长前缀命中、同卡 P+D、DSpark 5 和图切换。核对贪心输出、首个生成 token 的 logprob、异常 EOS，以及 SWA KV 近似重建与写回、填充和投机状态。

[上游问题 #64584](https://github.com/vllm-project/vllm/issues/64584) 可供排查。[多路 PCP 修复](https://github.com/vllm-project/vllm-ascend/pull/22453)和 [A3 配置示例](https://github.com/vllm-project/vllm-ascend/pull/29083) 均不能证明 P2 混部安全。

**K3 需要更短的周期。** 固定 Replay OFF、chunk 2,048、interval 1。BS16 下，target / draft 逻辑行数从 96 / 80 降至 64 / 48。K5 实测接受率 62.8%，平均每次输出 4.137 个 token。即使 K3 全接受，每次最多输出 4 个，周期也需缩短约 3.3% 才能打平。当前权重块宽为 5，先核对 K3 兼容性。

**EPLB 先核实负载。** [前后两段 MoE 均变慢](#profile-mixed)，增量 158.84 ms 中有 110.29 ms 发生在最后一张卡入核前，尚不能判定专家偏斜。支持专家副本映射，但 OFF 默认不分配本地专家计数，缺测不能记零。排除 `enable_force_eplb`，待路由重排稳定后比较逐专家计数、显存和吞吐。

**FP4 权重与激活需分开看。** P2 混部基线 `deep_gemm_mega_moe` 以 FP4 存储权重，核内转为 FP8。两次专家 GEMM 的激活及 Dispatch 均用 FP8，融合 Combine 用 BF16。1P1D 参考配置中 P 沿用该后端，D 使用 `--kernel-config '{"moe_backend":"deep_gemm_mega_moe_opt"}'`（路由专家激活 FP4，共享专家仍为 FP8）。P2 在进程初始化时选定后端，未见混部按步切换精度的逻辑。独立 D 的低延迟模式另受 `kv_consumer` 和容量阈值控制。混部适用性与收益尚未实测。

<figure>
<figcaption>Prefill 放行策略 · 研究示意，尚无收益实测</figcaption>
<div class="pf-line">分散准入<div class="pf-strip"><span class="pf-p">P+D</span><span class="pf-p">P+D</span><span class="pf-p">P+D</span><span class="pf-p">P+D</span></div></div>
<div class="pf-line">全组协同<div class="pf-strip"><span class="pf-p">P+D</span><span class="pf-d">纯 D</span><span class="pf-d">纯 D</span><span class="pf-p">P+D</span></div></div>
</figure>

**单卡拆批解决不了跨卡等待。** 候选方案由 EP 全组同步 P 放行轮，在 TTFT 预算内短暂等待。按未命中 token、当前 D 负载和 KV 余量分配请求，兼顾前缀局部性。每轮留出 D 额度，并限制 P 最长等待，避免饥饿。混批图适配、协同调度和路由均需开发。

<details markdown="1"><summary>如何验证专家负载与调度收益</summary>

`X-data-parallel-rank` 可用于定向诊断，先核实实际 engine 映射。MegaMoE 的 `cumulative_local_expert_recv_stats` 仅在存在 `router.eplb_state` 时传入本地专家计数，无法还原来源卡到目的卡的完整矩阵。

尚无真实逐专家统计。先做不改变路由的采样，记录物理专家与目的卡的最大值 / 均值、变异系数、填充量、有效 M 和通信，再评估 EPLB 与冗余专家。阶段拆分、等待可视化和非阻塞流水需要算子或运行时支持。

</details>

**验收条件**　固定到达流与缓存状态，要求 TPOT P90 ≤ 50 ms。同步对比整机输出 tok/s、每卡秒产出、TTFT、最大输出间隔、P 等待、全 EP 纯 D 轮占比、专家分布和真实接受率。
</section>
