**以 TPOT P90 ≤ 50 ms 为约束，闭环 C80 的整机输出吞吐在达标组中最高，达到 2,026.78 tok/s。** 若更关注首 token 延迟，保持 C80、把请求速率设为 0.95 req/s，TTFT P90 从 18.30 s 降到 2.64 s，保留 84.1% 的输出吞吐。[跳到九组实测](#bench)

## 1. 实验环境 {#hardware}

单机 8 × Ascend 950DT，每卡 96 GiB。DeepSeek-V4.1-Flash-1017 真实权重，vLLM-Ascend 混部，DP8 / TP1 / EP8。九组实验共用同一服务。

<details><summary>镜像标签与本地 Image ID</summary>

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

开启前缀缓存与 DSpark 5。最大长度 1,048,576，每步预算 4,096 tokens，每引擎最多 64 条序列。下文 C 表示客户端并发上限。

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
vllm serve /home/weights/DeepSeek-V4.1-Flash-1017 --host 0.0.0.0 --port 8000 \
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

[前缀测试工具 · 4f47a7c](https://github.com/rayn-zzz/aisbench_auto_tools_prefix/tree/4f47a7cfa45bbf6f38ade57ec05120f1e0301de6) 配合 [AISBench · 7bcb644](https://github.com/AISBench/benchmark/tree/7bcb6440da11bef020943b2af9ed7c1ac8362306) 独立源码副本。工具 `config.py` 中将 WORK_PATH 指向该副本，启动前将环境变量 `PYTHONPATH` 指向同一目录、`PREFIX_DATASET_PATH` 指向本轮空数据目录（DATASET_PATH 读取此变量），MODEL_PATH 指向同一权重，MODEL_NAME 设为 dsv41，HOST_IP / HOST_PORT 为 127.0.0.1 / 8000。每轮使用独立数据和输出目录。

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

## 6. 混部优化方向与验证计划 {#optimization}

**先在相同发压条件下守住 TPOT P90 ≤ 50 ms，再比较整机输出吞吐。** [C80 闭环](#closed)与 [C80 · RR 0.95](#paced) 的 HBM 前缀命中率同为 88.23%，外部命中均为零，首 token 的 P90 却相差近 16 秒。降低发压速率能缓解等待，不能据此判断内核变快。以下方案尚未在新机实测。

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

新机先分别复现 C80 闭环与 RR 0.95。固定镜像、1017 权重、128K 入 / 2K 出、90% 重复、每轮 320 条。各对照组共用冻结的 token IDs 和到达规则，独立重置缓存，执行相同的 8 条预热。每个配置至少重复 3 次。

- **主指标**　成功率、整机输出 tok/s、TTFT 与 TPOT 的均值及 P90。按未舍入的 TPOT P90 判定是否达标，和同机同 RR 基线对比。
- **排查指标**　ITL P95 / P99 / 最大值、实测 HBM 前缀命中率、排队时间、混合步与纯 Decode 步占比、图回放率及峰值显存。保持流式打点不变，采集轮与性能轮分开记录。
