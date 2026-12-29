**[最新实验 · 联合配置闭环扫描](#ops-concurrency)**　C96 输出 2,480.37 tok/s，TPOT P90 为 45.873 ms，是目前验证通过的最高并发。

**[联合算子 A/B](#ops-ab)**　C80、RR 0.95 下，整机输出吞吐提高 12.24%，TPOT P90 由超限转为达标。

**前九组以 TPOT P90 ≤ 50 ms 为约束，闭环 C80 的整机输出吞吐在达标组中最高，达到 2,026.78 tok/s。** 若更关注首 token 延迟，保持 C80、把请求速率设为 0.95 req/s，TTFT P90 从 18.30 s 降到 2.64 s，保留 84.1% 的输出吞吐。[跳到九组实测](#bench)

## 1. 实验环境 {#hardware}

单机 8 × Ascend 950DT，每卡 96 GiB。DeepSeek-V4.1-Flash-1017 真实权重，vLLM-Ascend 混部，DP8 / TP1 / EP8。并发与速率扫描的九组共用同一服务；联合算子实验分别启动两套配置。

<details><summary>前九组 · 镜像标签与本地 Image ID</summary>

```text
swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222
sha256:3ef07cc83bd417e4dfb9efdfb320fe18daebb154fc9d0a7e91e072ed2bfbc000
```

</details>

## 2. 容器脚本 {#container}

在隔离的八卡主机执行。容器使用特权模式与主机网络，需限制 8000 端口访问。挂载清单按实测主机列出，先核对本机驱动、互联配置和模型目录。

<details><summary>启动容器 · Bash</summary>

```bash
set -eu
IMG=swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb
docker pull "$IMG"
P="$PWD/va-1017"
mkdir -p "$P/cannbotdsl-cache"
D=()
for d in /dev/davinci{0..7} /dev/davinci_manager /dev/hisi_hdc /dev/ummu /dev/uburma /dev/ubcore /dev/ubmempfd /dev/ubagg; do
  test -e "$d"
  D+=(--device "$d")
done
for f in /usr/local/Ascend/{driver,firmware} /usr/local/dcmi /usr/local/sbin/npu-smi /etc/{ascend_install.info,hccn.conf,hccl_rootinfo.json,hixlep} /home/cann/atlas_850_2_uboe.json /lib/route.conf /home/weights/DeepSeek-V4.1-Flash-1017; do
  test -e "$f"
  D+=(-v "$f:$f:ro")
done
docker run -d --runtime runc --name va-1017 --net=host --shm-size=512g \
  --ulimit memlock=-1:-1 --cap-add IPC_LOCK --privileged \
  --security-opt label=disable --security-opt seccomp=unconfined "${D[@]}" \
  -v "$P":/work -v "$P/cannbotdsl-cache":/var/cache/cannbotdsl "$IMG" sleep infinity
```

</details>

## 3. 服务化脚本 {#serving}

下例将监听地址统一写为 localhost，客户端共享主机网络。开启前缀缓存与 DSpark 5。最大长度 1,048,576，每步预算 4,096 tokens，每引擎最多 64 条序列。下文 C 表示客户端并发上限。

<details><summary>加载运行环境并启动 vLLM · Bash</summary>

```bash
docker exec -i va-1017 bash <<'SERVE'
set -e
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
source /usr/local/Ascend/cann/set_env.sh
if [[ -f /usr/local/Ascend/nnal/atb/set_env.sh ]]; then source /usr/local/Ascend/nnal/atb/set_env.sh; fi
export GLOO_SOCKET_IFNAME=lo VLLM_USE_V2_MODEL_RUNNER=1 VLLM_USE_FASTOKENS=1
export HCCL_OP_EXPANSION_MODE=CCU_SCHED HCCL_BUFFSIZE=1600
export HCCL_CONNECT_TIMEOUT=1200 HCCL_EXEC_TIMEOUT=3600 VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS=3000
export OMP_PROC_BIND=false OMP_NUM_THREADS=10 PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
export ASCEND_LOCAL_COMM_RES='{"version":"1.3"}' CANNBOTDSL_CACHE_DIR=/var/cache/cannbotdsl
export VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1
vllm serve /home/weights/DeepSeek-V4.1-Flash-1017 --host localhost --port 8000 \
  --served-model-name dsv41 --data-parallel-size 8 --tensor-parallel-size 1 --enable-expert-parallel \
  --max-model-len 1048576 --max-num-batched-tokens 4096 --enable-prefix-caching --max-num-seqs 64 \
  --gpu-memory-utilization 0.90 --block-size 128 --quantization deepseek_v4_fp8 \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' --tokenizer-mode deepseek_v41 \
  --tool-call-parser deepseek_v41 --reasoning-parser deepseek_v41 --enable-auto-tool-choice \
  --trust-remote-code --no-swa-bounded-replay --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' \
  --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
  --additional-config '{"multistream_overlap_shared_expert":true,"combine_quant_mode":4}'
SERVE
```

</details>

## 4. 测试命令 {#command}

[前缀测试工具 · 4f47a7c](https://github.com/rayn-zzz/aisbench_auto_tools_prefix/tree/4f47a7cfa45bbf6f38ade57ec05120f1e0301de6) 配合 [AISBench · 7bcb644](https://github.com/AISBench/benchmark/tree/7bcb6440da11bef020943b2af9ed7c1ac8362306) 独立源码副本。工具 `config.py` 中将 WORK_PATH 指向该副本，启动前将环境变量 `PYTHONPATH` 指向同一目录、`PREFIX_DATASET_PATH` 指向本轮空数据目录（DATASET_PATH 读取此变量），MODEL_PATH 指向同一权重，MODEL_NAME 设为 dsv41，HOST_IP / HOST_PORT 为 localhost / 8000。每轮使用独立数据和输出目录。

```bash
C=80 RR=0.95 SEED=2026122908
python3 aisbench_test.py --input_len 131072 --output_len 2048 \
  --data_num "$((4*C))" --concurrency "$C" --request_rate "$RR" \
  --test_type stream --dataset_type prefix_cache --prefix_num 1 \
  --repeat_rate 90% --prefix_test --dp 8 --seed "$SEED" --npu_num 8
```

每轮先发 8 条前缀预热请求，各输出 1 token，不计入正式结果。正式请求数为 4C，文本回编码与聊天模板使实际输入均值略高于 131,072，输出均为 2,048 tokens。各轮重新生成输入，token ID 未逐条对齐。

## 5. 实测结果 {#bench}

**2,464 / 2,464 成功。** RR 是目标发压速率，QPS 是每秒完成请求数。HBM 命中率取正式轮八卡前缀命中 tokens / 查询 tokens，90% 仅为输入重复比例。整机吞吐按完整输入、输出及两者合计分别统计，含命中的输入 tokens。

<!-- va-results -->

### 5.4　联合算子 A/B · C80，RR 0.95 {#ops-ab}

**联合配置让 TPOT P90 从 52.005 ms 降到 29.988 ms，跨过 50 ms 达标线。整机输出吞吐提高 12.24%。** 两组都使用 8 × 950DT、1017 权重和同一冻结文件。每组先预热 8 条，再测 320 条，全部成功。这里仅比较本轮 A/B，前九组用于并发与发压速率选型。

每条平均输入 131,102.4406 tokens，输出 2,048 tokens。两组 HBM 前缀命中均为 **89.36%**（37,488,384 / 41,952,781），总输出均为 655,360 tokens。

<style>
.bm #ops-table table{display:table;width:100%;table-layout:auto;font-variant-numeric:tabular-nums}
.bm #ops-table :is(td,th){text-align:right;min-width:0;white-space:nowrap;padding:6px}
.bm #ops-table :is(td,th):first-child{text-align:left;white-space:normal}
@media(max-width:560px){.bm #ops-table :is(td,th){font-size:12px;padding:6px 2px}}
</style>
<div id="ops-table" markdown="1">

| 整机指标 | 基线 | 联合配置 |
|---|---:|---:|
| 输入 tok/s | 104,595.80 | 117,395.44 |
| **输出 tok/s** | **1,633.93** | **1,833.88** |
| 总计 tok/s | 106,229.73 | 119,229.31 |
| 实发 / 完成 req/s | 0.8337 / 0.7978 | 0.9473 / 0.8954 |
| 平均并发 | 68.44 | 43.48 |
| 正式时长 s | 401.09 | 357.36 |
| TTFT P90 ms | 2,650.97 | 2,012.11 |
| **TPOT P90 ms** | **52.005** | **29.988** |
| E2EL P90 s | 109.21 | 63.41 |

</div>

**同一目标 RR，实际发压不同。** 基线在 C80 上限下出现背压，发完 320 条用了 382.65 s，联合组用了 336.75 s。联合组的 TTFT、TPOT、E2EL P90 分别降低 24.10%、42.34%、41.94%。收益包含请求接纳节奏的变化，仅代表本负载下的整套配置。

<details markdown="1"><summary>两组改了什么？查看启动参数差异和版本</summary>

基线沿用[第 3 节脚本](#serving)。联合组增加前三项，并用末行**替换**原 `--additional-config`，关闭共享专家多流重叠，保持 combine_quant_mode 为 4。两组均未指定 FlashMLA Mega Attention；独立单卡数值校验不计入混部结果。

```bash
--linear-backend deep_gemm \
--sparse-indexer-topk-backend deep_select \
--kernel-config '{"moe_backend":"deep_gemm_mega_moe"}' \
--additional-config '{"multistream_overlap_shared_expert":false,"combine_quant_mode":4}'
```

两组均为每卡 96 GiB、28 Cube / 56 Vector，驱动 26.3.0.b081。DP8 / EP8 / TP1、每步 4,096 tokens、64 条序列、显存比例 0.90、块长 128、DSpark 5、前缀缓存、FULL_DECODE_ONLY 与关闭 SWA bounded replay 均不变。

- 定制镜像同[实验环境](#hardware)，本轮镜像标识 `sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb`。
- vLLM `4cc0dd4cb95e7cbe783e2532778520cfda95b914`，vLLM-Ascend `09b4446c763ea3bb1cef4a50d54682aad4db3967`。
- 冻结输入 SHA-256 `64b0833feef9affc3a898b4f26ae9759ba9aa4060c5fa37efeb1c256caedebf3`。沿用[第 4 节工具版本](#command)，客户端独立 CPU 容器，host 网络、4 GiB 共享内存，不映射 NPU。

```bash
export TORCH_DEVICE_BACKEND_AUTOLOAD=0 OMP_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false
export LD_LIBRARY_PATH=/usr/local/python3.12.13/lib:/usr/local/lib
```

</details>

<details markdown="1"><summary>请求时间戳复算 · 均值、分位数与最大值</summary>

单位 ms。下表按 AISBench 详情时间戳复算，原生截图保留工具显示精度。ITL 按 SSE 事件间隔统计，DSpark 一次事件可能返回多个 token。TPOT 按首 token 之后的生成时长除以 2,047 计算。

<div class="va-grid" role="region" aria-label="A/B 延迟分布，可左右滚动" tabindex="0" markdown="1">

| 指标 | 均值 | P50 | P90 | P95 | P99 | 最大 |
|---|---:|---:|---:|---:|---:|---:|
| TTFT 基线 | 2124.373 | 2095.960 | 2650.967 | 3013.154 | 3650.162 | 12956.255 |
| TTFT 联合 | 1656.663 | 1549.348 | 2012.109 | 2541.403 | 3002.567 | 16010.733 |
| TPOT 基线 | 40.869 | 43.651 | 52.005045 | 54.331 | 60.204 | 64.030 |
| TPOT 联合 | 22.911 | 22.630 | 29.988047 | 31.505 | 35.571 | 40.351 |
| ITL 基线 | 166.156 | 35.471 | 380.537 | 395.104 | 427.125 | 12574.991 |
| ITL 联合 | 91.981 | 38.227 | 299.721 | 312.625 | 347.325 | 5518.829 |
| E2EL 基线 | 85784.047 | 91316.120 | 109208.887 | 113304.256 | 125386.582 | 132662.765 |
| E2EL 联合 | 48556.085 | 47588.844 | 63405.314 | 66619.933 | 75246.736 | 84032.880 |

</div>

TTFT 最大值从 12.96 s 升到 16.01 s。P90 改善并不意味着每条请求都更快。

</details>

<section class="c13">
<details><summary>A　基线 · AISBench 正式双表 · 320/320</summary>
<button class="ais-view" type="button" aria-haspopup="dialog"><img loading="lazy" alt="基线配置正式轮 AISBench 结果" src="/test-reports/va-prefix/baseline.png">点击放大</button>
<a href="/test-reports/va-prefix/baseline.png" download>下载 PNG</a> · 原生终端表逐字回放
</details>
<details><summary>B　联合配置 · AISBench 正式双表 · 320/320</summary>
<button class="ais-view" type="button" aria-haspopup="dialog"><img loading="lazy" alt="联合配置正式轮 AISBench 结果" src="/test-reports/va-prefix/combined.png">点击放大</button>
<a href="/test-reports/va-prefix/combined.png" download>下载 PNG</a> · 原生终端表逐字回放
</details>
</section>

### 5.5　联合算子配置并发上限探索与系统实际并发 {#ops-concurrency}

**C96 是本轮最高已测达标点。** 整机输出比同配置 C80 提高 **10.08%**，TPOT P90 为 **45.873 ms**，仍低于 50 ms。更高并发尚未验证，不能据此确定引擎上限。

沿用[联合配置](#ops-ab)的 DeepGEMM Linear、DeepSelect 和 MegaMoE。RR = 0 不限发送速率，客户端最多同时保留 C 条请求，完成即补发。每组先独立预热 8 条（各输出 1 token），再测 4C 条。正式请求 **960 / 960 成功**，每条输出 2,048 tokens。

<style>
.bm .cap-table table{display:table;width:100%;table-layout:auto;font-variant-numeric:tabular-nums}
.bm .cap-table :is(th,td){text-align:right;white-space:nowrap;min-width:0;padding:7px}
.bm .cap-table :is(th,td):first-child{text-align:left;white-space:normal}
@media(max-width:560px){.bm .cap-table :is(th,td){font-size:12px;padding:6px 2px}}
</style>
<div class="cap-table" markdown="1">

| 指标 | C64 | C80 | C96 |
|---|---:|---:|---:|
| 成功数 | 256 | 320 | 384 |
| **输出 tok/s** | **2,117.16** | **2,253.16** | **2,480.37** |
| TTFT P90（秒） | 13.54 | 27.83 | 19.18 |
| TPOT P90（ms） | 35.326 | 41.570 | 45.873 |
| HBM 前缀命中 | 88.52% | 87.67% | 88.52% |

</div>

三组均为 128K 输入、2K 输出、90% 重复。各组随机种子与公共前缀不同，TTFT 波动无法单独归因于并发或某个算子。

**客户端设 C96，服务端实际跑了多少？** 稳态期间，客户端有 99.669% 的时间保持 96 条在途。服务端平均有 92.22 条运行、3.46 条排队，运行峰值达到 96 条。

<div class="cap-table" markdown="1">

| 稳态指标 | C64 | C80 | C96 |
|---|---:|---:|---:|
| 在途达到 C 的时间占比 | 99.728% | 99.666% | 99.669% |
| Running 均值 | 62.36 | 76.49 | 92.22 |
| Running 峰值 | 64 | 80 | 96 |
| Waiting 均值 | 1.47 | 3.28 | 3.46 |
| 单 rank KV 池占用峰值 | 5.60% | 5.93% | 6.36% |

</div>

三组均无抢占，暂未观察到 KV 容量瓶颈。KV 池占用率只反映已分配池的使用情况，不能当作整卡显存占用率。排队原因标为 capacity 也不足以证明 KV 耗尽。

<details id="ops-measurements" markdown="1"><summary>正式轮完整吞吐、延迟分位与采样口径</summary>

**全程统计**　按 AISBench 汇总字段列出。实发速率按发送窗口计算，完成速率按完整测量时长计算。

<div class="va-grid" tabindex="0" role="region" aria-label="三组正式轮吞吐" markdown="1">

| 指标 | C64 | C80 | C96 |
|---|---:|---:|---:|
| 正式时长（秒） | 247.6371 | 290.8629 | 317.0620 |
| 全程平均并发 | 61.6285 | 77.3598 | 92.6422 |
| 实发 req/s | 1.1282 | 1.1892 | 1.3104 |
| 完成 req/s | 1.0338 | 1.1002 | 1.2111 |
| 平均输入 tokens | 131102.1875 | 131102.4562 | 131102.4036 |
| 总输入 tokens | 33562160 | 41952786 | 50343323 |
| 总输出 tokens | 524288 | 655360 | 786432 |
| 命中 tokens | 29707776 | 36781056 | 44561664 |
| 输入 tok/s | 135529.6076 | 144235.6252 | 158780.7065 |
| 输出 tok/s | 2117.1625 | 2253.1581 | 2480.3732 |
| 总计 tok/s | 137646.7701 | 146488.7833 | 161261.0797 |

</div>

**延迟分布（ms）**　按原生时间戳复算。ITL 取 SSE 事件间隔，一次事件可携带多个 token。

<div class="va-grid" tabindex="0" role="region" aria-label="正式轮延迟分位，可横向滚动" markdown="1">

| 指标 | 均值 | P50 | P90 | P95 | P99 | 最大 |
|---|---:|---:|---:|---:|---:|---:|
| TTFT C64 | 4786.151 | 1732.464 | 13544.448 | 26897.786 | 31765.548 | 32722.808 |
| TTFT C80 | 6262.288 | 1945.563 | 27828.930 | 32655.888 | 36526.377 | 38247.624 |
| TTFT C96 | 6161.745 | 1993.824 | 19182.091 | 33433.482 | 38818.455 | 41071.030 |
| TPOT C64 | 26.785 | 27.449 | 35.326 | 37.412 | 40.712 | 41.544 |
| TPOT C80 | 31.291 | 32.061 | 41.570 | 42.989 | 48.255 | 49.778 |
| TPOT C96 | 34.358 | 35.239 | 45.873 | 49.025 | 53.278 | 58.286 |
| ITL C64 | 105.072 | 41.575 | 307.409 | 319.940 | 355.805 | 4200.173 |
| ITL C80 | 120.291 | 43.556 | 315.196 | 341.126 | 384.111 | 10299.472 |
| ITL C96 | 132.547 | 45.629 | 325.720 | 347.481 | 393.001 | 8321.794 |
| E2EL C64 | 59615.288 | 60305.849 | 78753.610 | 83429.058 | 89972.702 | 94801.296 |
| E2EL C80 | 70315.914 | 71768.561 | 91621.162 | 99337.393 | 106928.087 | 115032.208 |
| E2EL C96 | 76493.008 | 77116.782 | 101626.739 | 106728.768 | 116552.961 | 121433.704 |

</div>

**稳态窗口**　从首个正式请求发出后 10 秒到最后一次发送。客户端按请求起止时间重建在途数。服务端每秒先将 8 个 rank 同时刻的 Running、Waiting 分别求和，再统计均值与峰值。三档分别采样 216、259、282 次，每个采样点的 Running + Waiting 均达到对应 C 的 95% 以上。

</details>

**待验证**　更高并发可从 C112 继续。另以 C96 的完成速率 1.2111 req/s 为参照，拟测 RR 1.03、1.15、1.21，观察首 token 等待与吞吐的取舍。这三档尚无实测结果。

## 6. 混部优化方向与验证计划 {#optimization}

**先在相同发压条件下守住 TPOT P90 ≤ 50 ms，再比较整机输出吞吐。** [C80 闭环](#closed)与 [C80 · RR 0.95](#paced) 的 HBM 前缀命中率同为 88.23%，外部命中均为零，首 token 的 P90 却相差近 16 秒。降低发压速率能缓解等待，不能据此判断内核变快。[联合算子对照](#ops-ab)已完成，单后端归因与调度节奏调整仍待验证。

### 先改哪个变量？ {#sweep}

[当前脚本](#serving)启用 V2、前缀缓存、DSpark 5 和 `FULL_DECODE_ONLY`，关闭 SWA bounded replay。先用生效配置、启动日志和短时 Profiling 确认 Attention、Linear、Indexer、MoE 的实际执行路径。下表按验证顺序排列，每轮回到同一基线，只改一项。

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

### 哪些方向要等证据？ {#conditions}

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

### 怎样验收？ {#acceptance}

后续单变量实验分别复现 C80 闭环与 RR 0.95。固定镜像、1017 权重、128K 入 / 2K 出、90% 重复、每轮 320 条。各对照组共用冻结的 token IDs 和到达规则，独立重置缓存，执行相同的 8 条预热。每个配置至少重复 3 次。

- **主指标**　成功率、整机输出 tok/s、TTFT 与 TPOT 的均值及 P90。按未舍入的 TPOT P90 判定是否达标，和同机同 RR 基线对比。
- **排查指标**　ITL P95 / P99 / 最大值、实测 HBM 前缀命中率、排队时间、混合步与纯 Decode 步占比、图回放率及峰值显存。保持流式打点不变，采集轮与性能轮分开记录。
