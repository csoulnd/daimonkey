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

<span id="jit"></span>**AK 混长 C1 含冷编译异常。** 256 条中只有首请求出现 32.586 s 生成间隔，表中保留 151.785 tok/s，不作稳态值。VA 零命中验收 9/9，1,144/1,144 条请求成功，正式窗口均无抢占。

<details markdown="1"><summary>展开原始记录、敏感性估计与 SLO 口径</summary>

- **首请求**　TTFT 480.623 ms，TPOT 261.002 ms，E2EL 33.6279 s。4P Warmup Ready 后，TileLang 编译 `_copy_dflash_decode_input`（日志 07:12:47–07:13:19），与最大间隔的时间尺度吻合，无法单独确认因果。若同时扣除首条输出及其耗时，剩余吞吐为 `32640 / (215.88417593 − 33.62787279) ≈ 179.0885 tok/s`。仅为敏感性估计，未重测。
- **AK 定长 C16**　输入 1,024 / 13,888 时，分别有 14/256、4/256 条请求的最大间隔超过 100 ms，全局最大为 111.3 / 102.4 ms。两组 Strict SLO 仍为 100%，因为它检查短 / 长 TTFT ≤ 2 / 4 s、TPOT ≤ 35 ms 和每请求 P95 ITL ≤ 120 ms，允许个别间隔超过 100 ms。
- **VA 16K 基线**　关闭 APC 后，13 条预热与 52 条正式输入互不重复。前缀查询、命中、外部前缀命中及抢占计数增量均为零。较高的 TPOT 和 ITL 与 HTTP 流记录一致，SSE 分块间隔不能直接等同于 AK 引擎发射间隔。

</details>

### D　框架显存占用分析 {#memory}

<span id="physical-hbm"></span>**Ready 空闲 · 每卡 GiB**　AK 取八卡同步预热完成、首条正式请求前的快照。VA 取 6 次请求前快照，所有 rank 的运行和等待请求均为零。整卡读数已包含预分配的 KV。

| 角色 | 整卡 HBM | 物理余量 | 已分配 KV |
|---|---:|---:|---:|
| AK P | 82.117–82.119 | 13.881–13.883 | 26.00 |
| AK D | 91.715–91.717 | 4.283–4.285 | 4.75 |
| VA 混部 | 89.75–90.59 | 5.41–6.25 | 29.76 |

**启动 Profile · 每卡 GiB**　AK 初始 Torch 包含加载与转换，未单列纯权重。各行存在重叠，不能相加还原整卡读数。

| 项目 | AK P · EP4 | AK D · EP4 | VA · EP8 |
|---|---:|---:|---:|
| 纯权重 | — | — | 46.52 |
| 初始 Torch | 39.43 | 78.66 | — |
| 峰值 Torch（增量） | 42.02 (+2.59) | 79.11 (+0.45) | — |
| 激活峰值 | — | — | 1.31 |
| 非 Torch | 8.84 | 3.67–3.68 | 4.99 |
| State 预算 | 0.18 | 0.30 | — |
| NPU Graph | — | — | 1.02 |
| KV 预算 | 26.95 | 4.99 | — |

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

#### VA 四卡对齐实测与 D 侧显存差异 {#va-dp4-memory}

VA 新镜像与 1017 权重，DP4/EP4/TP1，32K 窗口，批次上限 2,048 tokens / 12 条，显存比例 96%，DSpark 5、块长 128、关闭 APC。配置保留本地 Prefill，仅近似对齐 AK D 侧。

| 配置 | 启动结果 | 每卡 KV |
|---|---|---|
| AK D · 四分片 | Ready | 4.75 GiB |
| VA · 词表 TP1 | Engram OOM | 未建池 |
| VA · 词表 TP4 | Engram OOM | 未建池 |

**AK D** 按峰值扣减，91.75 × 96% − 79.11 − 3.68 − 0.30 = **4.99 GiB**，按 256 MiB 向下对齐后分配 4.75 GiB。紧凑 KV 提高池内容量，不增加预算。

**VA** 两轮均读完 48 个权重分片，随后在 DeepEP 构造 EngramBuffer 时显存分配失败（ACL 207001），未进入 KV 评估。AK 的词表分片与接收区合计约 0.35 GiB，较完整表估省 0.88 GiB，但 VA 仅改用[词表四分片](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/ops/vocab_parallel_embedding.py#L95-L177) 生效后仍未启动。

两端 Engram 主表都在 DDR。[AK D](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/worker/base.py) 接收与缩放缓冲实测约 0.02 GiB，[VA](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/models/deepseek_v41/engram/edp_buffer.py) 仅缩放因子按布局估算约 1.43 GiB。两者口径不同，仍需核对接收区、大页及失败申请的实际大小。

## 5. 性能分析 {#progress}

<span id="limits"></span>两端使用相同的冻结输入，闭环 C1，每组 4 条正式请求依次执行，全部成功。以下为整机吞吐（tok/s），按成功 token 数除以正式测量时长。AK 计到引擎发射，VA 计到 HTTP 客户端接收。

<style>
.bm #limits-table{max-width:100%;overflow:auto}
.bm #limits-table table{width:100%;display:table;table-layout:auto;font-variant-numeric:tabular-nums}
.bm #limits-table :is(td,th){min-width:0;white-space:nowrap;text-align:right;padding:8px}
.bm #limits-table :is(td,th):first-child{text-align:left}
@media(max-width:560px){.bm #limits-table :is(td,th){font-size:12px;padding:7px 3px}.bm #limits-table :is(td,th):nth-child(-n+2){background:var(--panel)}}
@media(max-width:350px){.bm #limits-table :is(td,th){padding-inline:1px;letter-spacing:-.15px}}
</style>
<div id="limits-table" tabindex="0" role="region" aria-label="单并发整机吞吐，单位 token 每秒" markdown="1">

| 输入 → 输出 | 框架 | 输入 | 输出 | 总计 |
|---|---|---:|---:|---:|
| 16384 → 1 | AK | **28,613.950** | 1.747 | 28,615.697 |
| 16384 → 1 | VA | **11,638.144** | 0.710 | 11,638.854 |
| 128 → 1024 | AK | 49.160 | **393.279** | 442.439 |
| 128 → 1024 | VA | 33.919 | **271.356** | 305.275 |

</div>

### 5.1　生成首 token 需要多久？ {#single-request}

16K 入、1 出时，AK 平均 TTFT 为 **536.78 ms**，VA 默认 4K 分块为 **1,404.80 ms**。AK 输入吞吐为 VA 的 **2.46 倍**。只输出一个 token，TPOT 和 ITL 不适用。

**AK 的首 token 时间主要花在 P 侧。** 按原生时间戳，前 20 层从开始前向到同步完成平均 **495.58 ms（92.3%）**，D 侧尾段计算到首 token 为 30.01 ms，其余调度与交接共 11.18 ms。P 侧计时包含主机执行和设备同步，不能与 VA 全模型 Prefill 的 1,388.3 ms 直接当作同一算子比较。

<style>
@media(max-width:560px){
.bm #prefill-chunks table{display:table;width:100%;table-layout:auto}
.bm #prefill-chunks :is(th,td){font-size:12px;min-width:0;white-space:nowrap;padding:7px 2px;font-variant-numeric:tabular-nums}
}
</style>
<div id="prefill-chunks" markdown="1" style="overflow-x:auto">

**VA 分块对照已完成。** 16,384 入、1 出，C1，独立预热 12 条后使用相同的 4 条正式请求，各组均成功。VA 仅改变 `max_num_batched_tokens`，前缀零命中、无抢占。输入吞吐单位为 tok/s。TTFT 单位为 ms，VA 按 AISBench 原始时间戳复算。

| 预算 | 输入 | TTFT 均值 | P50 | P90 |
|---|---:|---:|---:|---:|
| VA 4K | 11,638.14 | 1,404.80 | 1,403.71 | 1,411.14 |
| VA 8K | 10,956.62 | 1,491.93 | 1,337.53 | 1,787.63 |
| VA 16K | 12,461.19 | 1,312.11 | 1,300.60 | 1,337.25 |
| AK 参考 | 28,613.95 | 536.78 | 537.31 | 538.11 |

</div>

VA 从 4K 调到 16K，平均 TTFT 降低 **6.60%**，输入吞吐提高 **7.07%**。8K 的 P50 改善，但首条耗时 1,977 ms 拉高均值，已保留。即使取本次最佳的 16K，AK 输入吞吐仍为 VA 的 **2.30 倍**，VA 平均 TTFT 为 AK 的 **2.44 倍**。分块只解释了部分差距。

### 5.2　没有其他请求插入，Decode 还有差距吗？ {#decode-c1}

长输出组平均 TPOT 为 AK **2.472 ms**、VA **3.411 ms**，AK 输出吞吐为 VA 的 **1.45 倍**。此时没有另一条请求的 Prefill 插入，说明 P/D 隔离无法解释全部差距。混长并发下，Prefill 对 Decode 等待时间的影响尚未量化。

### 5.3　TreeSpark 多验分支，吞吐提高了吗？ {#treespark-check}

**基础投机。** AK 的 DFlash 和 VA 的 DSpark 都使用 5 个草稿 token，一次目标验证可产出多个 token。长输出 C1 下，VA 为 271.356 tok/s，约 4.85 token/轮。两端步数和末尾裁剪口径略有不同，本次未关闭基础投机，无法估算其整体收益。

**额外树分支。** TreeSpark 利用计算图剩余填充位验证备选分支。保持 AK 的 DFlash 开启，只关 TreeSpark，每步有效产出从 4.966 降到 4.918，整机输出却从 393.279 升至 **406.223 tok/s**（+3.29%）。每组仅 4 条，未观察到额外分支的净收益。

**为什么多验分支没换来更高吞吐？** 只取每条请求第 129–896 个输出 token 范围内完整的发射批次，开、关两组各计 3,053 个 token。开启时每步产出提高 **0.50%**，但平均步间隔增加 **3.07%**，抵消了产出增量。

<style>
.bm #steady-window table{display:table;width:100%;table-layout:auto;font-variant-numeric:tabular-nums}
.bm #steady-window :is(th,td){min-width:0;text-align:right;padding:8px 4px}
.bm #steady-window :is(th,td):first-child{text-align:left}
@media(max-width:560px){.bm #steady-window :is(th,td){font-size:12px;padding:7px 2px}}
</style>
<div id="steady-window" markdown="1">

| 树分支 | 步数 | token/步 | 步间隔 | 提交至发射 |
|---|---:|---:|---:|---:|
| 开 | 597 | 5.114 | 12.030 | 11.449 |
| 关 | 600 | 5.088 | 11.671 | 11.124 |

</div>

后两列为每步平均耗时（ms）。步间隔从上次发射算到本次发射，除提交至同步发射外，还包含等待与准备。原生日志只能定位到执行阶段，无法分离算子耗时，也不能据此判断多并发收益。

[Ascend 树解码 RFC](https://github.com/vllm-project/vllm-ascend/issues/18797) 可作为复用起点。[Qwen 实验 PR](https://github.com/vllm-project/vllm-ascend/pull/23877) 利用矩阵对齐空位为低置信请求增加分支，每步接受量提高，但吞吐下降。评估图填充复用时还要计入额外计算、临时 KV 和状态提交成本。

**待验证。** AK 与 VA 的算子级 Profiling 待新机器就绪后进行。另一套 VA P/D 分离配置仅完成源码审阅，尚未部署或实测，不计入本报告基线。

## 6. 总结 {#conclusion}

### 6.1　性能 {#summary-performance}

**同机八卡的九组已测负载中，AK 整机输出吞吐均高于 VA 混部。**

- **P/D 分离部署的影响。** [混长 C16](http://106.12.30.116:8080/test-reports/autokernel-4p4d#ak-va-current) 输出 1,088.51 / 269.30 tok/s（**4.04 倍**）。长 Prefill 与稳态 Decode 分用两组卡，有助于减少长短混发时的跨请求等待。
- **YoCo 非对称分段。** P 一次跑完全序列的前 20 层，D 仅对末尾至多 140 个位置跑后 20 层，后续生成走完整 40 层。[16K 入、1 出 C1](http://106.12.30.116:8080/test-reports/autokernel-4p4d#single-request) 平均 TTFT 为 536.78 / 1,404.79 ms，输入吞吐比为 **2.46 倍**。VA 每步 4,096 tokens，至少调度四轮，每块跑完整 40 层。分块降低显存峰值，也增加调度、算子启动和历史 KV 访问开销。
- **Decode 效率。** [128 入、1K 出 C1](http://106.12.30.116:8080/test-reports/autokernel-4p4d#decode-c1) 输出 393.28 / 271.36 tok/s（**1.45 倍**），平均 TPOT 为 2.47 / 3.41 ms。双方均开启基础投机，每步已接近 5 个 token。

**下一步**　先固定 16K 入、1 出 C1 的 4 条请求，保持前缀零命中，只改 VA 的 `max_num_batched_tokens`，排除chunk干扰

另对 128 入、1K 出 C1 做稳态 Decode Profiling，跳过启动编译，按有效步和输出 token 拆分主机与设备耗时，定位关键算子、通信和图执行等待。

### 6.2　上下文能力 {#summary-context}

**[单请求实测](http://106.12.30.116:8080/test-reports/autokernel-4p4d#memory-window)中，AK 扩窗副本跑通 64K，128K 在 P 侧初始化失败。VA 跑通 1M。** VA 的 1M 验证使用原配置（每步 4,096 tokens）。

**为什么 1M 的 KV 只需约 0.870 GiB，AK 却没跑通 128K？** 891 B/token 只计压缩分页 KV，不含激活、算子工作区、滑窗和状态。扩窗时 P 同时调大最大长度和整段预填充预算。128K 启动时，Torch 峰值、非 Torch 和状态预算合计 **60.08 + 22.35 + 0.18 = 82.61 GiB**，已超过每卡预算 91.75 × 85% ≈ 77.99 GiB。

D 另有并发约束。原生长度上限为 32K，每卡 4.75 GiB 预分配池按固定槽位管理。即使只计分页 KV，12 个槽同时容纳 1M 长请求也约需 **10.44 GiB/卡**。

### 6.3　可借鉴方向 {#summary-directions}

<span id="migration"></span>

1. **模型感知的 P/D 切分。** VA 迁移优先看两处。模型侧由 P 加载部分权重，D 加载完整权重，首 token 补算尾段，后续跑全模型。传输侧通过 [KVConnector](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/distributed/kv_transfer/kv_connector/v1/base.py) 衔接 KV、隐藏激活、残差与状态，匹配两端 rank 和拓扑。调度、缓存元数据及 [V2 Runner](https://github.com/vllm-project/vllm-ascend/blob/v0.35.0rc1/vllm_ascend/worker/v2/model_runner.py) 的执行图优先复用，先验首 token 和续写一致性。非对称切分可以支撑双机P节点扩容。
2. **长窗内存管理。** 当前AK不支持chunkprefill和前缀复用。
3. **融合算子与计算图。** 先用 Profiling 确认关键路径上的热点，再验证迁移收益。
4. **树式投机。** 已有RFC跟踪 [VA RFC](https://github.com/vllm-project/vllm-ascend/issues/18797) 和 [对齐空位复用方案](https://github.com/vllm-project/vllm-ascend/pull/23877)。密集批次可能减少图填充空位，不同请求的置信度差异又可能提高备选分支价值。
5. **轻量服务化。** 先缓解窗口和内存复用限制，再评估 OpenAI 兼容 HTTP 接口、请求调度、生命周期管理和稳定性
