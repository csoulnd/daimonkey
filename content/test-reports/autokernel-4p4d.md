本报告比较 AutoKernel（AK）单机 4P4D 与 vLLM-Ascend（VA）八卡混部。查看 [作者吞吐复现](#ak-online-check)、[新 VA 基线](#va-new-16k1k-c13) 和 [九组性能对照](#ak-va-current)。

## 1. 实验环境 {#hardware}

67 号机配备 8 张 Ascend 950DT，标称每卡 96 GiB，合计 768 GiB。AK 启动时读到每卡可用 HBM 为 91.75 GiB。

<details><summary>AutoKernel · 4P4D</summary>
<p>AutoKernel · 固定 digest</p><code>autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35</code>
</details>

<details><summary>混部镜像 · VA 0.1.dev8133+g09b4446c7 · vLLM 0.35.0+empty</summary>
<p><code>swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222</code></p>
<p>Image ID <code>sha256:3ef07cc83bd417e4dfb9efdfb320fe18daebb154fc9d0a7e91e072ed2bfbc000</code></p>
<p>Registry digest <code>sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb</code></p>
</details>

## 2. AutoKernel 框架分析 {#architecture}

AK 把八张卡分成两组。P 侧只装前 20 层（L0–19）和 L20 构建共享 KV 所需的模块。D 侧接续尾段预填充，生成首个 token，此后每步都跑完整 40 层。**半栈节省的是 P 侧权重，D 仍需容纳全模型。**

<!-- flow -->

### 一条请求如何走完 4P4D？ {#ak-sequence}

<!-- sequence -->

P 与 D 分卡后，P 不占用 D 的计算卡。但 D 在步骤之间检查交接信号。新请求的同步、尾段计算和首采样可能推迟已有请求的下一步，图中间距不代表耗时。

[原生入口](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/run_dt950_bench.py#L183) · [创建工作进程](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/_dt950_worker.py#L1189-L1212) · [P 调度](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/_dt950_worker.py#L517-L650) · [D 接收与回收](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/_dt950_worker.py#L879-L1112)

<span id="reading"></span>模型原理见 [四路残差与 mHC](/learn/inference/mhc)、[L19 → L20 张量流](/learn/inference/deepseek-v41-flash#v41-flow) 和 [单层结构](/learn/inference/deepseek-v41-flash#3-模型结构细节)。

## 3. 部署与参数 {#deployment}

AK 容器内模型路径为 `/models/DeepSeek-V4.1-Flash-1017`。以下容器需要设备权限，仅在受信任的专用主机上使用。

### 3.1　AutoKernel

原生 runner 同时初始化引擎和执行测试，不启动 HTTP 服务。

<details id="ak-commands" markdown="1"><summary><strong>AK · 4aaa869f · P / D 各 DP4、EP4、CP1</strong></summary>

[固定版本 README](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/README.md) · [参数定义](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/run_dt950_bench.py#L155-L157)。AK 使用容器内原生 benchmark 初始化引擎，Online 在进程内按 Poisson 计划发压，不提供 HTTP 接口。VA 走主机 HTTP 回放。

- **D slots**　`--d-slots 12` 为每个 D rank 提供 12 个活跃 Decode 槽，4D 共 48 个。客户端并发可更高，超出的请求排队。
- **TreeSpark**　`--treespark 1` 把图中空余的查询行用于额外候选分支，暂存分支状态，验证后只提交选中路径。没有空行时无此空间。
- **QKV 补偿**　`--qkv-comp 1` 补偿特定 28 核融合内核对 q_a_norm 的 2 倍输出缩放。符合条件时另取 BF16 半值权重，逐位检查乘回 2 后是否还原，保留原权重。这是缩放补偿，不压缩 KV。两项开关都可设 0 或 1。

P/D 均为 DP4、EP4、CP1。该版本 worker 内置 P/D 批次 token 上限 16,384 / 2,048、序列上限 8 / 12、显存比例 0.85 / 0.96，最大长度 32,768。它们没有对应的通用 CLI 开关。


<a id="workload" href="/test-reports/autokernel-4p4d.sh" download>下载 AutoKernel 运行脚本</a> · 67 号机按混长、定长顺序跑八点。下载脚本生成同规格样本，未逐条验证与本次冻结 ID 相同。

`AK_HOST=67 MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017 bash autokernel-4p4d.sh`


主机准备 1017 模型目录、工作区和本机 rootinfo。容器内读取 <code>/datasets</code> 下的 workload_eval.json 和 workload_warmup.json，定长用对应子目录，结果写入挂载的 runs。实测冻结输入与到达计划未随脚本分发。

#### AutoKernel · 拉取镜像 {#image}

```bash
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
```

#### 启动固定容器 {#deploy}

67 号机按原路径只读挂载本机 rootinfo。手动操作时给脚本追加 `--prepare-only`，进入输出的工作目录。全流程脚本已自动执行以下步骤，无需重复启动。

```bash
docker compose --env-file test-configs/compose.env \
  -f source/dt950/docker/docker-compose.yml run -d -T --no-deps \
  --pull never --name autokernel-4p4d \
  -v /home/cann/atlas_850_2_uboe.json:/home/cann/atlas_850_2_uboe.json:ro \
  -v "$PWD/jit-cache:/workspace/ak-jit-cache" \
  -e TILELANG_CACHE_ROOT=/workspace/ak-jit-cache autokernel-4p4d sleep infinity
docker exec -it -w /workspace/autokernel-deepseek-v4.1-flash-dt950-4p4d autokernel-4p4d bash
```

#### 同一容器 Shell 内执行 {#run}

```bash
source /usr/local/Ascend/ascend-toolkit/set_env.sh
source /usr/local/Ascend/cann-9.2.1/share/info/ascendnpu-ir/bin/set_env.sh
source /usr/local/Ascend/nnal/atb/set_env.sh --cxx_abi=${ATB_CXX_ABI:-1}
AK_SHM=$(mktemp -d /dev/shm/ak-4p4d.XXXXXXXXXXXX)
```

Compose 注入 `DEEPINFER_ACCELERATOR=ascend` 和 `DEEPINFER_MODEL_DIR=/models/DeepSeek-V4.1-Flash-1017`。TILELANG_CACHE_ROOT 持久化编译缓存，两种模式各留一份约 189 GiB 的 Engram 共享表，需另留运行余量。

#### Offline {#offline}

```bash
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/offline.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode offline --concurrency 1 16 32 \
  --d-slots 12 --treespark 1 --qkv-comp 1 \
  --output-tokens 128 --workload /datasets/workload_eval.json \
  --warmup /datasets/workload_warmup.json --output-dir runs/offline
```

#### Online {#online}

```bash
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/online.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode online --qps 5 10 13 \
  --d-slots 12 --treespark 1 --qkv-comp 1 \
  --output-tokens 128 --workload /datasets/workload_eval.json \
  --warmup /datasets/workload_warmup.json --output-dir runs/online
```

原生 runner 直接初始化引擎。67 号机复用同一容器和 TileLang 缓存，保留混长 C1 首点。

#### 定长 1024 或 13888 → 128 · C16 {#fixed}

```bash
N=1024  # 长输入改为 13888
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/offline.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode offline --concurrency 16 \
  --d-slots 12 --treespark 1 --qkv-comp 1 --output-tokens 128 \
  --workload /datasets/fixed-${N}-128/workload_eval.json \
  --warmup /datasets/fixed-${N}-128/workload_warmup.json --output-dir runs/fixed-${N}-128
```

</details>

### 3.2　vLLM-Ascend

<span id="va"></span>九组均使用 DP8 / TP1 / EP8 混部、1017 权重、1 Mi tokens 配置上限。AISBench 通过流式 HTTP 采样。下方为 16K / 1K C13 的起服命令，明确关闭 APC。其余八组使用 <code>--enable-prefix-caching</code>，正式窗口均无命中。

<details id="va-latest"><summary><strong>VA 新镜像 · 容器与起服命令 · DP8 / TP1 / EP8</strong></summary>
<h4>拉取 VA 镜像</h4>
<pre><code>docker pull swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222</code></pre>
<h4>主机 · 启动容器</h4>
<p>将 HIXLEP_FILE、ROUTE_FILE 设为本机通信配置文件的绝对路径，WORKDIR 和 CACHE_DIR 分别指定工作目录与独立持久缓存目录。核对本机 rootinfo 和设备挂载。服务监听所有网卡的 8000 端口，仅在已限制访问的专用网络使用。</p>
<pre><code>IMAGE=swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222
ROOTINFO=/home/cann/atlas_850_2_uboe.json
: "${HIXLEP_FILE:?}" "${ROUTE_FILE:?}" "${CACHE_DIR:?}"
docker run -it --name va-newimage-1017-c13-20261228-67 --runtime runc --net=host --shm-size=512g \
  --ulimit memlock=-1:-1 --cap-add IPC_LOCK --privileged \
  --security-opt label=disable --security-opt seccomp=unconfined \
  --device=/dev/davinci{0..7} --device=/dev/{davinci_manager,hisi_hdc,ummu,uburma,ubcore,ubmempfd,ubagg} \
  -v /usr/local/Ascend/driver:/usr/local/Ascend/driver:ro \
  -v /usr/local/Ascend/firmware:/usr/local/Ascend/firmware:ro \
  -v /usr/local/sbin/npu-smi:/usr/local/sbin/npu-smi:ro \
  -v /etc/ascend_install.info:/etc/ascend_install.info:ro \
  -v /etc/hccl_rootinfo.json:/etc/hccl_rootinfo.json:ro \
  -v /etc/hccn.conf:/etc/hccn.conf:ro -v "$ROOTINFO:$ROOTINFO:ro" \
  -v /usr/local/dcmi:/usr/local/dcmi:ro \
  -v "$HIXLEP_FILE:$HIXLEP_FILE:ro" -v "$ROUTE_FILE:$ROUTE_FILE:ro" \
  -v /home/weights/DeepSeek-V4.1-Flash-1017:/home/weights/DeepSeek-V4.1-Flash-1017:ro \
  -v "$CACHE_DIR:/var/cache/cannbotdsl" \
  -v "${WORKDIR:?}:/work" --entrypoint /bin/bash "$IMAGE"</code></pre>
<h4>容器内 · 启动 1017 混部服务</h4>
<p>用 MODEL_PATH 覆盖默认 1214 权重，显式指定显存比例 0.90 并禁用遥测。未指定 1P1D 专用注意力后端，未启用外部池或额外 scale-out。</p>
<pre><code>set -eu
MODEL_PATH=/home/weights/DeepSeek-V4.1-Flash-1017
SINGLE_GPU_MEMORY_UTILIZATION=0.90
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
set +u
source /usr/local/Ascend/cann/set_env.sh
if [[ -f /usr/local/Ascend/nnal/atb/set_env.sh ]]; then source /usr/local/Ascend/nnal/atb/set_env.sh; fi
set -u
export GLOO_SOCKET_IFNAME=lo VLLM_USE_V2_MODEL_RUNNER=1 VLLM_USE_FASTOKENS=1
export HCCL_OP_EXPANSION_MODE=CCU_SCHED HCCL_BUFFSIZE=1600
export HCCL_CONNECT_TIMEOUT=1200 HCCL_EXEC_TIMEOUT=3600 VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS=3000
export OMP_PROC_BIND=false OMP_NUM_THREADS=10 PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
export ASCEND_LOCAL_COMM_RES='{"version":"1.3"}' CANNBOTDSL_CACHE_DIR=/var/cache/cannbotdsl
export VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1
vllm serve "$MODEL_PATH" --host 0.0.0.0 --port 8000 --served-model-name dsv41 \
  --data-parallel-size 8 --tensor-parallel-size 1 --enable-expert-parallel \
  --max-model-len 1048576 --max-num-batched-tokens 4096 --no-enable-prefix-caching --max-num-seqs 64 \
  --gpu-memory-utilization "$SINGLE_GPU_MEMORY_UTILIZATION" --block-size 128 --quantization deepseek_v4_fp8 \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' --tokenizer-mode deepseek_v41 --tool-call-parser deepseek_v41 --reasoning-parser deepseek_v41 \
  --enable-auto-tool-choice --trust-remote-code --no-swa-bounded-replay \
  --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
  --additional-config '{"multistream_overlap_shared_expert":true,"combine_quant_mode":4}'</code></pre>
<p><a href="#va-new-16k1k-c13">查看 AISBench 基线与终端输出</a></p>
</details>

## 4. 数据对比 {#bench}

### A　AutoKernel 作者吞吐复现 {#ak-online-check}

| 目标 QPS | 作者 AK（tok/s） | 67 号机 AK（tok/s） | 相对原文 |
|---:|---:|---:|---:|
| 10 | 1250.44 | 1197.24 | −4.25% |
| 13 | 1612.37 | 1565.51 | −2.91% |

**两个点基本复现了 AK 的吞吐量级。** [作者原始 CSV](https://raw.githubusercontent.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/results/online/online.csv) 取 `disagg_4p4d` 的每卡输出乘 8，差异按「实测 ÷ 原文 − 1」计算。作者使用 750 条 ShareGPT 和 250 条 LongBench，本次使用 256 条合成混长请求。输入内容和样本量不同，不能据此验证原文相对另一基线提升 26.2% 的结论。

<!-- ais-c13 -->

### C　AutoKernel 与新 VA 性能对比 {#ak-va-current}

同一负载上行为 AK，下行为 VA。默认对比整机吞吐。切换「时延」查看 TTFT、TPOT、ITL 和 E2EL。混长输入按 3∶1 组合 1,024 和 13,888 tokens。两端请求均全部成功。点击负载可查看该组全部指标。

<span id="comparison"></span><span id="old-cases"></span>

<!-- results -->

**闭环**以 C 限制并发。输出 128 的各组，AK 每组 256 条，VA 每组 4 × C 条，另有 16 条预热。混长使用输入适配器恢复冻结的整数 ID，包含隔离前缀。C1 的 VA 只有 4 条，尾分位不稳定。

**开环**按相同 token IDs 和 Poisson 计划回放，每组各 256 条。VA 原生 Max Concurrency 的 256 是工具上限。按请求起止时刻，5 / 10 / 13 QPS 的实际峰值为 **108 / 196 / 247**，相对计划的发送偏差 P99 约 16.1 / 16.3 / 16.7 ms。三组实际发送跨度均比计划短约 14 ms，未见整批错发迹象。

<span id="ak-16k1k-c13"></span>**定长 C13** AK 预热 12 条，正式 52 条全部达到原生 Strict SLO，最大发射间隔 95.156 ms。双方对齐了长度、并发和样本数。AK 取相同文本的末尾 16,382 个 ID，另加两个隔离 token，替代原始前两个 ID。AK 记录引擎发射，VA 记录客户端 SSE，不能直接推导同一端到端口径的加速比。

#### TPOT 差距来自公式吗？ {#tpot-check}

两端逐请求计算的都是 **(E2EL − TTFT) ÷ (输出 token 数 − 1)**。AK 取引擎首末发射时间，VA 取客户端 SSE 时间。下表从原始时间戳复算，保留三位小数，主表仍用工具原值。

| 负载 | 样本 AK / VA | AK 均值 ms | VA 均值 ms |
|---|---:|---:|---:|
| 混长 C1 | 256 / 4 | 5.238 | 5.043 |
| 混长 C16 | 256 / 64 | 10.375 | 47.311 |
| 混长 C32 | 256 / 128 | 13.001 | 67.795 |
| 16K / 1K C13 | 52 / 52 | 5.192 | 15.664 |

**混长 C16** 只取 AK 对应的前 64 条，均值仍为 9.701 ms。VA 有 992 个 SSE 间隔超过 100 ms，占间隔总时长的 90.53%。AK 没有超过 100 ms 的发射间隔。两类间隔的计数单位不同。

<details markdown="1"><summary>核对 C16 分位数与末次 SSE 打点</summary>

AK 全组 TPOT 的 P50 / P90 为 10.033 / 15.283 ms，VA 为 41.195 / 79.211 ms。相邻打点间隔的 P90 分别为 34.52 和 353.04 ms。

[AK 发射记录](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/_dt950_worker.py#L1085-L1095) 与 AISBench（`7bcb644`，`default_perf.py` 第 167–183 行）的分母一致。后者在 `base_api.py` 第 483–508 行记录非 DONE 事件，可能包含只报用量的帧。尝试去掉每条末次打点后，VA 平均 TPOT 仅变化约 0.001 ms，不能据此认定末帧类型。

</details>

#### 异常复核与计时边界 {#evidence}

<span id="jit"></span>**AK 混长 C1 含冷编译异常。** 256 条中只有首请求出现 32.586 s 生成间隔，表中保留 151.785 tok/s，不作稳态值。VA 九组正式窗口均无前缀命中、无抢占。

<details markdown="1"><summary>展开原始记录、敏感性估计与 SLO 口径</summary>

- **首请求**　TTFT 480.623 ms，TPOT 261.002 ms，E2EL 33.6279 s。4P Warmup Ready 后，TileLang 编译 `_copy_dflash_decode_input`（日志 07:12:47–07:13:19），与最大间隔的时间尺度吻合，无法单独确认因果。若同时扣除首条输出及其耗时，剩余吞吐为 `32640 / (215.88417593 − 33.62787279) ≈ 179.0885 tok/s`。仅为敏感性估计，未重测。
- **AK 定长 C16**　输入 1,024 / 13,888 时，分别有 14/256、4/256 条请求的最大间隔超过 100 ms，全局最大为 111.3 / 102.4 ms。两组 Strict SLO 仍为 100%，因为它检查短 / 长 TTFT ≤ 2 / 4 s、TPOT ≤ 35 ms 和每请求 P95 ITL ≤ 120 ms，允许个别间隔超过 100 ms。
- **VA 16K 基线**　关闭 APC 后，13 条预热与 52 条正式输入互不重复。前缀查询、命中、外部前缀命中及抢占计数增量均为零。较高的 TPOT 和 ITL 与 HTTP 流记录一致，SSE 分块间隔不能直接等同于 AK 引擎发射间隔。

</details>

### D　框架显存占用分析 {#memory}

<span id="physical-hbm"></span>**Ready 空闲实测**　VA 图捕获完成后，6 次请求前快照中，8 个 DP 的 Running 和 Waiting 均为零。单卡物理 96 GiB 还剩 **5.41–6.25 GiB**，已分配的 KV 池包含在占用中。AK 预热后立即提交请求，30 秒采样未捕获独立空闲快照。

| 每卡 GiB | AK P · EP4 | AK D · EP4 | VA · EP8 |
|---|---:|---:|---:|
| Ready 空闲整卡 HBM | — | — | 89.75–90.59 |
| 纯权重 | — | — | 46.52 |
| 加载适配后 Torch | 39.43 | 78.66 | — |
| 峰值 Torch（增量） | 42.02 (+2.59) | 79.11 (+0.45) | — |
| 激活峰值 | — | — | 1.31 |
| 非 Torch | 9.02 | 3.67–3.68 | 4.99 |
| State 预算 | 0.18 | 0.30 | — |
| NPU Graph | — | — | 1.02 |
| KV 预算 / 分配 | 26.77 / 26 | 4.99 / 4.75 | — / 29.76 |

AK 分项取同一次 16K 入、1 出的 C1 启动 Profile，初始 Torch 含运行时适配。VA 分项取混部启动日志。横线表示无独立读数，峰值和初值不可相加。

<span id="kv-per-token"></span><span id="kv-unit-proof"></span>**持久 KV**　AK 每块 114,048 B ÷ 128 = 891 B/token，滑窗和状态另计。VA 单个 DP 引擎的统一池可容纳约 812 万逻辑 tokens，含分组对齐约 3,937 B/token。两端均预分配，池内按块增长。

<span id="memory-window"></span><span id="ak-window"></span><span id="ak-window-profile"></span><span id="va-window"></span><span id="ak-active"></span>**实测窗口**　AK 原生上限 32K，16K 入 + 16K 出曾在 D 超时（ACL 507011）。扩窗副本短输出跑通 32K、64K（65,520 + 16），128K 时 P 工作区挤占预算，启动可用 KV 为零。VA 单请求跑通 **1,048,448 + 128**，满窗并发未验证。

#### VA 改为单机 4P4D 的单卡预算估算

| 同格式、TP1 不变 | 分组后每卡 GiB（估算） |
|---|---:|
| 路由专家增量 | 275.66895 × (1/4 − 1/8) ≈ 34.46 |
| 权重 | 46.52 + 34.46 ≈ 80.98 |
| 分配 KV 前 | 80.98 + 1.31 + 4.99 + 1.02 ≈ 88.30 |
| 90% 预算余量 | 91.75 × 0.90 − 88.30 ≈ **−5.72** |
| 用满可见显存时 | 91.75 − 88.30 ≈ 3.45 |

从 EP8 改为两组 EP4，若沿用混部的运行开销，90% 预算在分配 KV 前就已不足。按当前池约 27.2 万 tokens/GiB 折算，3.45 GiB 只是理论余量。P 采用 Eager、停用 DSpark 或调整 TP/EP 都会改变结果，单机 4P4D 尚未实测。

## 5. 实验进展分析 {#progress}

<span id="limits"></span>**12 月 28 日 20:39:27 · VA 零命中验收 9/9。** 第 4 节 1,144/1,144 条请求成功。C1 × 4 表示四条请求依次运行，排除其他请求的 P/D 互扰。

<style>
.bm #limits-table table{display:table;width:100%;white-space:normal;table-layout:fixed;font-size:14px}
.bm #limits-table :is(th,td){white-space:normal;min-width:0;vertical-align:top;padding:8px;text-align:left}
.bm #limits-table th:first-child{width:20%}
.bm #limits-table th:nth-child(2){width:22%}
@media(max-width:680px){
.bm #limits-table :is(table,tbody,tr){display:block}
.bm #limits-table thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.bm #limits-table td{display:grid;grid-template-columns:3em 1fr;border:none;padding:5px 8px}
.bm #limits-table td:first-child{font-weight:650;color:var(--acc);padding-top:12px}
.bm #limits-table td:before{content:"问题"}
.bm #limits-table td:nth-child(2):before{content:"条件"}
.bm #limits-table td:nth-child(3):before{content:"现状"}
.bm #limits-table td:nth-child(4):before{content:"待验"}
}
</style>
<div id="limits-table" markdown="1">

| 问题 | 条件 | 现状 | 待验 |
|---|---|---|---|
| ① 前缀命中已排除吗？ | VA C13 关闭 APC，独立预热 13 条，正式 52 条 | 已通过。九组正式窗口均无命中、无抢占 | 本轮已验收，后续仍按正式窗口检查计数器 |
| ② 窗口与并发能到哪里？ | C1 扩窗，核对槽位配置 | VA C1 达 1M。AK 副本 64K 成功，128K 的 P 侧 KV 预算归零 | 提高 P 预算或分块 Prefill 尚待验证。两端满窗并发未验 |
| ③ 首 token 时间花在哪？ | 16K 入、1 出，C1 × 4 | 暂缓，待实测。AK 半栈 P 还需 D 补尾，VA 做全模型预填充 | 对照分阶段耗时、TTFT 和输入 tok/s，不能把 TTFT 全算作 P |
| ④ 持续生成每步有多快？ | 128 入、1K 出，C1 × 4 | 暂缓，待实测。短输入、长输出突出 Decode | 核对 TPOT、每步输出数及 D 步耗时 |
| ⑤ 额外树分支值得吗？ | 同④，仅切 AK TreeSpark 1 / 0，固定 QKV 补偿 | 两端均用 5 步投机。AK 还利用图填充空位验分支，对照暂缓，独立收益待测 | 保留 DFlash，对照每步产出、步长和输出吞吐 |
| ⑥ 分卡后 D 仍会等吗？ | 混长请求与原生 trace 按请求对齐 | D 需交接、同步、补算至多 140 个位置并首次采样，可能推迟下一步 | 核对大间隔与交接窗口的重叠，不能仅凭重叠判因 |

</div>

**时延归因**　[逐请求复核](#tpot-check)排除了 TPOT 公式差异。混部时 Prefill 与 Decode 争用资源可能延长等待，仍需单并发对照才能判断。

**容量归因**　[AK 的 KV 更紧凑](#kv-per-token)，但 P 全量预填充的工作区会挤压 KV 预算，D 还要容纳完整模型权重并受槽位限制。判断[长窗与并发容量](#memory-window)时，两侧都要核对。

<details markdown="1"><summary>查看投机步数、图填充与交接证据</summary>

AK 16K / 1K C13 每条活跃序列每个 target 步平均输出 5.104 tokens，图填充 22.9%。仅凭这组记录不能推出 TreeSpark 的独立收益。

VA 混长 C1 的 4 条请求共起草 795、接受 358 个 token，159 轮。每轮另计一个基础输出，名义产出为 `1 + 358 / 159 ≈ 3.252`。AK 混长 C1 有 256 条，样本与统计口径均不同。

同机分卡后 P 仅有 4 张卡，半栈又改变了计算量。[D 侧交接路径](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/_dt950_worker.py#L809-L941) 显示交接可占用两次 Decode 之间的时间，未证明正在执行的内核被打断。

</details>

<details id="migration" markdown="1"><summary>下一步 · 迁移候选与验证依据</summary>

#### P0　先辨认已执行的路径

下列上游代码用于迁移研究，实际镜像分派需独立核验。本次 VA 没有显式指定 attention、linear 或 sparse indexer top-k 后端。应先核对启动选择、实际 kernel、权重打包、图捕获及回退记录，再评估是否需要改代码。特别区分已合入的输入投影和 WoA/WoB（#24599）、C1/C2 的 MQA 与 DeepSelect（#24482）、POD A4W4 MegaMoE（#25709）和仍属草案的 [target/draft 槽位打包](https://github.com/vllm-project/vllm-ascend/pull/24623)。

#### P1　把融合与数值补偿拆开验证

**QKV。** VA 的 [pack_qkv_weights → project_qkv → project_decode_qkv](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/models/deepseek_v41/input_projections.py#L32-L153) 已有 K32 FP8 打包、DeepGEMM、归一化与转换、SWA 并流写和 Q-B 投影。未确认存在 [AK 的内部 2× 缩放](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/model_executor/models/v4_modules/v41f_projections.py#L62-L85)，直接折半可能改错数值。仅在确认内核契约后改局部投影，核对 Q、索引查询、KV 字节、RoPE 边界及图内外回退，再看 TPOT。

**树验证。** VA 的 DSpark 5 步不代表已回收空行。[V4.1 树解码开发 PR](https://github.com/vllm-project/vllm-ascend/pull/28454) 展示 1017 的 28 层路径，尚不能证明完整 40 层端到端收益。优先评估复用其写时复制和回滚机制，再试 [TreeSpark](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/model_executor/models/mtp/treespark.py#L141-L188) 在空行至少 2 且占图容量至少 12.5%、活跃序列及缓存满足限制时填入低置信位置的兄弟分支。需限制暂存预算，核对贪心逐 token、随机采样分布、拒绝后 C2 / Engram 状态，联看接受长度、单步耗时、ITL 和额外 HBM。接受更多也可能更慢。

#### P2　容量优化要看能否多容纳有效请求

- **KV 页布局**　VA [A5 packed cache](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/models/deepseek_v41/cache_config.py#L32-L90) 已有 FP8 滑窗与 FP4 长程缓存。含 scale 的默认记录分别为 544 / 320 B，[FlashMLA](https://github.com/vllm-project/vllm-ascend/pull/24599) 特化为 528 / 288 B。单行不能与 AK 整块 114,048 B 相除。先核对 128-token 块、算子 ABI、TP/PP/PCP/DCP 均为 1、关闭 SP 等适用条件。变更读写两端布局前，按相同逻辑覆盖验证每请求字节、有效槽数、精度与图稳定性。
- **Engram**　VA 本次已用 CPU offload 和 DP 共享。[跨 DP HBM 行分片](https://github.com/vllm-project/vllm-ascend/pull/24606) 依赖 DeepEP 和图支持，要求启用 embedding_across_dp、关闭 DP 共享内存且 TP/PCP/DCP 为 1。AK 可借鉴的是 P 热行预取与晋升、D 不驻留的差异策略。混部没有固定 P/D 卡，先核对热度分布，再衡量命中、DDR 流量、查表 P99 和挤出的 KV。
- **普通词嵌入**　VA 已有 [跨 DP 分片](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/ops/vocab_parallel_embedding.py#L400-L430)，先核对 embedding_tensor_parallel_size。其路径是收集 ID、本地查表、ReduceScatter。改成 UB 单边取行涉及通信和图重放，需比较临时缓冲、填充及延迟，覆盖空闲 rank、主草稿共享、远端失败与回退。
- **长短聚批**　Chunked Prefill 控制计算切块，[ShortRequestFirst](https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/user_guide/feature_guide/short_request_first.html) 才管优先级。RC 文档中默认关闭，支持混部和独立 P，不支持独立 D。先评估 threshold 和 long_max_wait_ms。再考虑 [AK 的五整数跨 DP 投票](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/disagg/adaptive_scheduler.py#L1-L91)，积压时将已到请求的查找范围由 4 扩到 12，聚合同长输入。比较短长 TTFT、队列尾部、跨卡步长差和长请求饥饿风险。

#### P3　改写交接协议之前，先比较两种重放代价

[核心 RFC 57383](https://github.com/vllm-project/vllm/issues/57383) 让 P 处理前 N−W 个位置。[RFC 57738](https://github.com/vllm-project/vllm/issues/57738) 让 P 处理整段并传全局 KV，D 从 H−W 重放到 N。N 为输入长度，W 为窗口，H 是对齐后的命中边界，重算长度未必等于 128。两者仍是提案。有界重放本身也不会自动卸掉 P 的后半权重。

AK 直接传尾段 Hidden 与 Residual，减少 D 前半栈重算，代价是同时协调分段权重、KV / SWA / 索引状态、激活与请求元数据。需联改 ModelRunner、调度器和 KV connector，验证异构 DP/EP 映射、取消、超时、重试与状态回收。应先比较重算时间、交接流量、D 的 ITL 与端到端达标率。固定槽有利于图形状稳定，也可能闲置容量，不能直接取代分页调度。

</details>
