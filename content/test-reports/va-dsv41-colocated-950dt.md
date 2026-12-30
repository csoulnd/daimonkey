## 2. 950DT {#950dt}

### 2.1 实验环境及说明 {#hardware}

8 × Ascend 950DT · 96 GiB / 卡 · DeepSeek-V4.1-Flash-1017 · DP8 / EP8 / TP1

<span id="container"></span>
<details class="env-step" markdown="1"><summary>拉取镜像 · docker pull</summary>

<button class="env-copy" type="button">复制 pull 命令</button>

```bash
docker pull swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb
```

</details>

<details class="env-step" markdown="1"><summary>用户提供的参考容器启动方式 · docker run</summary>

保存为 `run.sh`，用 `bash run.sh 镜像引用 容器名` 执行。脚本使用特权模式、主机网络及可写主机目录，仅适用于可信隔离主机。

950DT 实测也使用 512g，设备与挂载清单有差异。表内命令使用容器名 va-1017，需确保权重和缓存路径可用。

<button class="env-copy" type="button">复制 run 命令</button>

```bash
set -eu
if [ "$#" -ne 2 ]; then echo "用法: bash $0 IMAGE_ID NAME" >&2; exit 2; fi
IMAGE_ID=$1
NAME=$2
docker run -u root -it -d --name "${NAME}" --net=host --privileged=true --shm-size 512G \
  --device=/dev/davinci_manager --device=/dev/hisi_hdc --device=/dev/ummu --device=/dev/uburma \
  --device=/dev/davinci0 --device=/dev/davinci1 --device=/dev/davinci2 --device=/dev/davinci3 \
  --device=/dev/davinci4 --device=/dev/davinci5 --device=/dev/davinci6 --device=/dev/davinci7 \
  -v /usr/bin/urma_admin:/usr/bin/urma_admin -v /lib/route.conf:/lib/route.conf \
  -v /root/host:/root/host -v /usr/local/sbin/npu-smi:/usr/local/sbin/npu-smi \
  -v /usr/local/sbin:/usr/local/sbin -v /usr/local/dcmi:/usr/local/dcmi \
  -v /var/log/npu/:/usr/slog -v /mnt:/mnt -v /usr/lib64:/usr/lib64 -v /lib64:/lib64 \
  -v /etc/hccn.conf:/etc/hccn.conf -v /etc/hccl_rootinfo.json:/etc/hccl_rootinfo.json \
  -v /usr/local/bin/npu-smi:/usr/local/bin/npu-smi -v /home/:/home/ -v /etc/hixlep:/etc/hixlep \
  -v /usr/local/Ascend/driver:/usr/local/Ascend/driver -w /home "${IMAGE_ID}" bash
```

</details>

<details class="env-step" markdown="1"><summary>已测服务化配置 · 联合算子 · C96</summary>

C96 为当前闭环已测达标点中输出吞吐最高的一组。在宿主机执行，容器名为 va-1017。

<button class="env-copy" type="button">复制启动命令</button>

<!-- recommended-dt -->

</details>

### 2.2 实验结果 {#bench}

<span id="serving"></span><span id="command"></span><span id="evidence"></span><span id="ops-measurements"></span>

<!-- va-results -->

**950DT 闭环最高已测达标点为联合配置 C96**，整机输出 2,480.37 tok/s，TPOT P90 为 45.873 ms。更高并发尚未验证。[原配置](#closed) · [联合配置](#ops-concurrency)

**先看闭环，再看独立 A/B。** 闭环达到并发上限后，完成一条再补一条。每组预热 8 条，正式测 4C 条。不同轮次的前缀不完全相同，独立 A/B 则使用相同冻结输入和单独的发压条件，只在组内比较。

**闭环实测。** 联合配置从 C80 提至 C96，输出吞吐增加 10.08%。C96 稳态运行均值 92.22、排队均值 3.46，三组均未观察到抢占。最高已测达标并发不代表引擎极限。

**独立 A/B。** 联合配置让整机输出提高 12.24%，TPOT P90 从 52.005 ms 降到 29.988 ms。相同输入与发压设置下，基线出现背压，实际发送速率为 0.834 / 0.947 req/s。结果反映整套配置的收益，无法归因于单一算子。

#### 混部优化方向与验证计划 {#optimization}

##### 先改哪个变量？ {#sweep}

[表内服务化配置](#bench)启用 V2、前缀缓存、DSpark 5 和 `FULL_DECODE_ONLY`，关闭 SWA bounded replay。先用生效配置、启动日志和短时 Profiling 确认 Attention、Linear、Indexer、MoE 的实际执行路径。下表按验证顺序排列，每轮回到同一基线，只改一项。

<style>
.bm #va-sweep table{display:table;width:100%;table-layout:fixed}
.bm #va-sweep :is(th,td){min-width:0;white-space:normal;overflow-wrap:anywhere;vertical-align:top;text-align:left;padding:9px 8px}
.bm #va-sweep :is(th,td):first-child{width:18%}
.bm #va-sweep :is(th,td):nth-child(2){width:39%}
@media(max-width:560px){.bm #va-sweep :is(th,td){font-size:13px;padding:7px 4px;line-height:1.55}}
.bm .va-steps{display:grid;grid-template-columns:5em repeat(4,1fr);gap:5px;align-items:center;margin:1em 0 .5em;font-size:14px;font-variant-numeric:tabular-nums}
.bm .va-steps span{padding:7px 0;text-align:center;border:1px solid var(--line);border-radius:4px}
.bm .va-steps .pure{color:var(--acc);background:color-mix(in srgb,var(--acc) 9%,transparent);font-weight:650}
</style>
<div id="va-sweep" markdown="1">

| 优先级 | 单变量对照 | 如何判断 |
|---|---|---|
| P0 后端 | 若尚未启用且 A5 混部兼容，单测 [FlashMLA](https://github.com/vllm-project/vllm-ascend/pull/24599) | 核对实际命中、首 token 与续写一致性，再看 TTFT 和显存 |
| P0 分块 | 每步 token 预算 4096 → 2048 / 8192，优先调度 Decode，剩余预算做 [分块 Prefill](https://www.usenix.org/conference/osdi24/presentation/agrawal) | 小块能否缩短 ITL 长尾？同时看排队与 TTFT，不能套用 16K 入、1 出的单请求结果 |
| P0 节奏 | [Prefill 调度间隔](https://docs.vllm.ai/en/v0.35.0/configuration/engine_args/#-prefill-schedule-interval) 1 → 2 / 4，固定每步预算 | 纯 Decode 步和图回放占比是否上升？新请求多等了多久？ |
| P1 投机 | DSpark 草稿长度 5 → 3 / 1 / 关闭。关闭时移除投机配置 | 同看真实接受率、每步输出、步耗时及 TPOT，按净吞吐取舍 |

</div>

<div class="va-steps" role="img" aria-label="连续四个调度步示意。逐步接纳时每步混合预填充和解码，间隔二时第二和第四步只做解码。">
<b>逐步接纳</b><span>P + D</span><span>P + D</span><span>P + D</span><span>P + D</span>
<b>间隔 2</b><span>P + D</span><span class="pure">D</span><span>P + D</span><span class="pure">D</span>
</div>

每格代表一次调度，宽度不代表耗时。集中接纳 Prefill（P）能给纯 Decode（D）留出图回放机会，也可能推迟首 token。先确认镜像支持 `--prefill-schedule-interval`，再查 DP8 各 rank 的实际节奏，[饱和 rank 可能偏离预期](https://github.com/vllm-project/vllm/issues/67688)。

##### 哪些方向要等证据？ {#conditions}

<details markdown="1"><summary>后端与计算图 · 先确认 A5 混批命中</summary>

[参考实现 e5bdf4314](https://github.com/vllm-project/vllm-ascend/blob/e5bdf4314/vllm_ascend/models/deepseek_v41/model.py#L956-L966) 仅在明确选中 `FLASHMLA_MEGA_ATTN_DSV41` 时构造该路径。常规 A5 已有紧凑 KV；切换后 SWA / 长程 KV 每行从 544 / 320 B 变为 528 / 288 B，须重建缓存。先核对 TP、PP、PCP、DCP 均为 1、块长 128、无序列并行及算子包 ABI。

[社区 128K 入、1 出实验](https://github.com/vllm-project/vllm-ascend/pull/25405) 的 TTFT P95 从 7.294 s 降至 5.601 s，不能外推到这里的 2K 输出。[DeepSelect](https://github.com/vllm-project/vllm-ascend/pull/24482) 需检查混批形状与 API。若图填充浪费明显，按活跃请求分布调整捕获尺寸。[自适应投机](https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/tutorials/models/DeepSeek-V4.1-Flash.html#dspark-adaptive-verification-with-acl-graph) 的示例平台是 A3，A5 需另验。

</details>

<details markdown="1"><summary>缓存与尾窗重算 · 先区分命中、容量和实际计算</summary>

本轮八个 rank 均预热同一前缀，输入吞吐含复用量。多热点混发时再按 [Preble](https://arxiv.org/abs/2407.00023) 兼顾命中与负载，单独试验[缓存感知接纳窗口](https://docs.vllm.ai/en/v0.35.0/configuration/engine_args/)（`--cache-aware-admission-window` 取 0 / 4 / 8），监测冷请求等待与抢占。长短请求竞争时可另测 `--long-prefill-token-threshold`（0 / 1024 / 2048），限制单条长请求每步占用。本轮输入等长，暂不优先。

出现容量压力后再核查 [AscendStore](https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/user_guide/feature_guide/kv_cache_pool_ascend_store.html) 整块传输及图模式限制。

[SWA bounded replay](https://github.com/vllm-project/vllm-ascend/pull/26129) 可跳过非末块的后半层计算，最后重算尾窗。先确认镜像、Runner、图模式和全 rank 配置兼容，验证冷、热前缀输出一致后再测。社区纯 Prefill 收益不计入本次实测。

</details>

<details markdown="1"><summary>资源隔离 · 需要研发的方案</summary>

[POD-Attention](https://arxiv.org/abs/2410.18038) 让 P 和 D 在 GPU 同一 SM 内并行，移到 A5 需重做混合算子与切分。[动态算力配额](https://arxiv.org/abs/2504.19867) 可研究 [AIC/AIV 核数限制](https://www.hiascend.com/doc_center/source/en/CANNCommunityEdition/910/API/runtimeapi/aclcppdevg_03_1947.html)，但不能保证 HBM 隔离。[DBO](https://docs.vllm.ai/en/latest/design/dbo/) 重叠微批计算与通信，[该版本 MegaMoE](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/ops/fused_moe/deepgemm_mega_moe.py#L98-L99) 拒绝微批重叠，不能直接开启。

</details>

##### 怎样验收？ {#acceptance}

后续单变量实验先复现 C80 闭环。固定镜像、1017 权重、128K 入 / 2K 出、90% 重复、每轮 320 条。各对照组共用冻结的 token IDs 和并发上限，独立重置缓存，执行相同的 8 条预热。每个配置至少重复 3 次。

- **主指标**　成功率、整机输出 tok/s、TTFT 与 TPOT 的均值及 P90。按未舍入的 TPOT P90 判定是否达标，和同机同并发 基线对比。
- **排查指标**　ITL P95 / P99 / 最大值、实测 HBM 前缀命中率、排队时间、混合步与纯 Decode 步占比、图回放率及峰值显存。保持流式打点不变，采集轮与性能轮分开记录。

#### 原始数据索引 {#archive}

<section id="archive-index">
<p><strong>Ascend 950DT × 8 · 2026-12-29</strong>　截图和汇总可直接打开。下方目录相对原实验的工作根目录，<code>*</code> 匹配项目后缀或时间戳。设备回收后未复查文件是否仍在。</p>
<h5><a href="#closed">原配置闭环</a> · Image ID 3ef07cc83bd4</h5>
<p><a href="/test-reports/va-prefix/cases.json">原批次汇总 JSON</a> 含终端表格，按 <code>name</code> 选取下列六行。点击目录名查看对应截图。</p>
<p><code>va-newimage-1017-16k1k-c13-20261228-*/log/tests/prefix-128k2k-20261229/</code></p>
<p><a href="/test-reports/va-prefix/c16-rr0.png">c16-rr0</a> · <a href="/test-reports/va-prefix/c32-rr0.png">c32-rr0</a> · <a href="/test-reports/va-prefix/c64-rr0.png">c64-rr0</a> · <a href="/test-reports/va-prefix/c80-rr0.png">c80-rr0</a> · <a href="/test-reports/va-prefix/c88-rr0.png">c88-rr0</a> · <a href="/test-reports/va-prefix/c96-rr0.png">c96-rr0</a></p>
<h5><a href="#ops-concurrency">联合配置闭环</a> · Digest 4d50bc208b7f</h5>
<p>工作区 <code>va-dsv41-op-validation-20261229-*/</code>。以下路径在设备回收前已核验，三组均未保存原生截图。</p>
<ul>
<li>C64 · 256 条　<code>log/tests/cc-sweep-20261229/c64-rr0/</code></li>
<li>C80 · 320 条　<code>log/tests/cc-sweep-20261229/c80-rr0/</code></li>
<li>C96 · 384 条　<code>log/tests/cc-sweep-20261229/c96-rr0/</code></li>
</ul>
<p>各目录均含 <code>terminal.raw.txt</code>、<code>aisbench_result.csv</code>、<code>summary.json</code>、<code>system-metrics.jsonl</code> 和 <code>occupancy-summary.json</code>。</p>
<p>服务日志 <code>log/services/cc-sweep-20261229/server.log</code>，同轮运行记录按 <code>results.log</code> 查找。</p>
<h5><a href="#ops-ab">独立 A/B</a> · 同一工作区的 <code>log/tests/</code> 下</h5>
<ul>
<li>基线 C80　<code>baseline-r04/outputs/20261229_164554/</code>　<a href="/test-reports/va-prefix/baseline.png">基线截图</a></li>
<li>联合 C80　<code>full-ops-r04/outputs/20261229_163215/</code>　<a href="/test-reports/va-prefix/combined.png">联合截图</a></li>
</ul>
<p>原配置与 A/B 的每个测试目录下，<code>terminal.raw.txt</code> 为终端记录，<code>aisbench_result.csv</code> 为汇总。正式结果位于 <code>outputs/时间戳/performances/vllm-api-stream-chat/</code> 下的 <code>gsm8k.json</code> 和 <code>gsm8k.csv</code>。以正式请求数核对，排除预热。</p>
<details><summary>在原工作根目录用 Bash 查找文件 · 仅列路径</summary>
<button type="button" id="archive-copy">复制查找命令</button>
<pre><code>find va-newimage-1017-16k1k-c13-20261228-*/log/tests/prefix-128k2k-20261229/c{16,32,64,80,88,96}-rr0 \
     va-dsv41-op-validation-20261229-*/log/{tests,services}/cc-sweep-20261229 \
     va-dsv41-op-validation-20261229-*/log/tests/{baseline,full-ops}-r04 \
     -maxdepth 7 -type f \( -name terminal.raw.txt -o -name aisbench_result.csv \
     -o -name summary.json -o -name system-metrics.jsonl -o -name occupancy-summary.json \
     -o -name server.log -o -name results.log -o -name gsm8k.json -o -name gsm8k.csv \) -print</code></pre>
</details>
</section>
