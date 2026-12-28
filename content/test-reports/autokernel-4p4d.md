本报告比较 AutoKernel（AK）单机 4P4D 与 vLLM-Ascend（VA）八卡混部。查看 [作者吞吐复现](#ak-online-check)、[新 VA 基线](#va-new-16k1k-c13) 和 [九组性能对照](#ak-va-current)。

## 1. 实验环境 {#hardware}

67 号机配备 8 张 Ascend 950DT，标称每卡 96 GiB，合计 768 GiB。AK 启动时读到每卡可用 HBM 为 91.75 GiB。

<details><summary>对照镜像 · AutoKernel 与 VA r371 nightly</summary>
<p>AutoKernel · 固定 digest</p><code>autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35</code>
<p>VA r371 · vLLM 0.35.0+empty · VA 0.30.0.post2.dev832+ge5bdf4314</p><code>swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:nightly-ci-main-a5-openeuler-cann9.3.0_20261217171500-20261222-r371</code>
</details>

<details><summary>单测镜像 · VA 0.1.dev8133+g09b4446c7 · vLLM 0.35.0+empty</summary>
<p><code>swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222</code></p>
<p>Image ID <code>sha256:3ef07cc83bd417e4dfb9efdfb320fe18daebb154fc9d0a7e91e072ed2bfbc000</code></p>
<p>Registry digest <code>sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb</code></p>
</details>

## 2. AutoKernel 框架分析 {#architecture}

AK 把八张卡分成两组。P 侧只装前 20 层（L0–19）和 L20构建共享 KV 所需的模块。D 侧接续尾段预填充，生成首个 token，此后每步都跑完整 40 层。**半栈节省的是 P 侧权重，D 仍需容纳全模型。**

<!-- flow -->

### D 侧怎样留出 KV 空间？ {#memory}

D 侧把 FP4 专家权重按 EP4 分片，词表嵌入按行分片。约 189 GiB 的 Engram 表由主机 DDR 共享，P 在卡上保留 10% 热表，D 不留热表。D 用紧凑 KV 布局，在较小的缓存预算内维持生成槽位。

### 两个框架各占多少显存，能跑多长的上下文？ {#memory-window}

**两端实际验证的最长请求均为 17,408 tokens（16,384 输入 + 1,024 输出）。** AK 的 D 侧用 EP4 承担完整模型，VA 混部用 EP8 分摊专家。两边的加载统计定义不同，不能直接相减得到权重节省量。

| 67 号机 · 每卡 GiB | AK P · EP4 | AK D · EP4 | 新 VA · EP8 |
|---|---:|---:|---:|
| 加载记录 | 39.43 初始 Torch | 78.66 初始 Torch | 46.52 权重 |
| Profile 峰值 | 42.02 Torch | 79.11 Torch | 1.31 激活 |
| 非 Torch | 8.82–8.83 | 3.66 | 4.99 |
| KV 分配记录 | 26.000 | 5.000 | 29.76 |
| 负载中整卡 HBM | 未采样 | 未采样 | 89.72–90.47 |
| 配置上限（tokens/请求） | 32,768 | 32,768 | 1,048,576 |

VA 整卡值取 19:55 定长 13888 → 128 测试时八卡的 npu-smi 快照，含系统底座。各行不可累加。**1 Mi tokens 是 VA 配置上限，7.74× 是单个 DP 引擎的容量估算，均未做满长验证。**

<details markdown="1"><summary>核对显存预算、块数和槽位限制</summary>

- **AK**　16K / 1K 运行的 Profile 初始设备占用 P 48.24、D 82.28 GiB。P / D 各有 244,784 / 47,066 个物理块，每块 128 tokens、114,048 B，D 含 8 个 scratch 块。P 每步预算 16,384 tokens。D 每 rank 12 个槽，按空池计算每槽上限 `min(258, floor((47066−2)/13)) = 258` 块。空池余量不会解除源码中的 32K 限制。
- **VA**　每卡可用 91.75 GiB，按 90% 预算约 82.58 GiB。图占 1.02 GiB，预热后 Torch reserved / allocated 分别为 77.56 / 76.82 GiB。各 DP 引擎日志估算 KV 容量 8,116,206–8,117,146 tokens，不能把八个引擎的容量合成一条请求的窗口。

</details>

<span id="reading"></span>模型原理见 [四路残差与 mHC](/learn/inference/mhc)、[L19 → L20 张量流](/learn/inference/deepseek-v41-flash#v41-flow) 和 [单层结构](/learn/inference/deepseek-v41-flash#3-模型结构细节)。

## 3. 部署与参数 {#deployment}

容器内模型路径为 `/models/DeepSeek-V4.1-Flash-1017`。以下容器需要设备权限，仅在受信任的专用主机上使用。

### 3.1　AutoKernel

原生 runner 同时初始化引擎和执行测试，不启动 HTTP 服务。最大长度 32,768。每个 D rank 有 12 个槽，四卡共 48 个，不能直接当作客户端并发。

<details id="ak-commands" markdown="1"><summary><strong>AK · 4aaa869f · P / D 各 DP4、EP4、CP1</strong></summary>

[固定版本 README](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/README.md) · [参数定义](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/run_dt950_bench.py#L155-L157)。AK 使用容器内原生 benchmark 初始化引擎，Online 在进程内按 Poisson 计划发压，不提供 HTTP 接口。VA 走主机 HTTP 回放。

- **D slots**　`--d-slots 12` 管每个 D rank，四卡共 48 个槽。外部并发上限和在途请求数另计。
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

两次均为 DP8 / TP1 / EP8 混部。新镜像用 1M 长度上限测试 C13，八组对照用 r371 和 32K 上限。两套启动参数分列，避免混用。

<details id="va-latest"><summary><strong>VA 新镜像 · 容器与起服命令 · DP8 / TP1 / EP8</strong></summary>
<h4>拉取单测镜像</h4>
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
  --max-model-len 1048576 --max-num-batched-tokens 4096 --enable-prefix-caching --max-num-seqs 64 \
  --gpu-memory-utilization "$SINGLE_GPU_MEMORY_UTILIZATION" --block-size 128 --quantization deepseek_v4_fp8 \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' --tokenizer-mode deepseek_v41 --tool-call-parser deepseek_v41 --reasoning-parser deepseek_v41 \
  --enable-auto-tool-choice --trust-remote-code --no-swa-bounded-replay \
  --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
  --additional-config '{"multistream_overlap_shared_expert":true,"combine_quant_mode":4}'</code></pre>
<p><a href="#va-new-16k1k-c13">第 4 节 B</a>查看 AISBench 基线。折叠的首轮命令对应 130 条。</p>
</details>

<details id="va"><summary><strong>VA · r371 nightly · vLLM 0.35.0 · DP8、TP1、EP8</strong></summary>
<p>单机混部 DP8 / TP1 / EP8，1017 权重，32K 上下文。实测为 nightly，core <code>0.35.0+empty</code>，VA <code>0.30.0.post2.dev832+ge5bdf4314</code>，非正式版或 RC1。</p>
<p>本地镜像 ID <code>sha256:0e58904a9742af45b26b53ffd958076b407d3335675ed157b1f2597463a24891</code></p>
<h4>VA · 主机启动容器</h4>
<p>按实测参数整理的 Bash 示例，仅在可信专用机使用。先指定主机模型目录 MODEL_DIR 和工作区 WORKDIR。核对本机设备、驱动及 UB 配置文件，ROOTINFO 在容器内保持同一路径。使用独立 IPC。</p>
<pre><code>IMAGE=swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:nightly-ci-main-a5-openeuler-cann9.3.0_20261217171500-20261222-r371
docker pull "$IMAGE"
ROOTINFO=/home/cann/atlas_850_2_uboe.json
docker run -it --runtime runc --net=host --shm-size=512g \
  --ulimit memlock=-1:-1 --cap-add IPC_LOCK --privileged \
  --security-opt label=disable --security-opt seccomp=unconfined \
  --device=/dev/davinci{0..7} --device=/dev/{davinci_manager,hisi_hdc,ummu,uburma,ubcore,ubmempfd,ubagg} \
  -v /usr/local/Ascend/driver:/usr/local/Ascend/driver:ro \
  -v /usr/local/Ascend/firmware:/usr/local/Ascend/firmware:ro \
  -v /usr/local/sbin/npu-smi:/usr/local/sbin/npu-smi:ro \
  -v /etc/ascend_install.info:/etc/ascend_install.info:ro \
  -v /etc/hccl_rootinfo.json:/etc/hccl_rootinfo.json:ro \
  -v /etc/hccn.conf:/etc/hccn.conf:ro -v "$ROOTINFO:$ROOTINFO:ro" \
  -v "${MODEL_DIR:?}:/models/DeepSeek-V4.1-Flash-1017:ro" \
  -v "${WORKDIR:?}:/work" --entrypoint /bin/bash "$IMAGE"</code></pre>
<h4>VA · 容器内启动</h4>
<pre><code>source /usr/local/Ascend/ascend-toolkit/set_env.sh
source /usr/local/Ascend/cann/share/info/ascendnpu-ir/bin/set_env.sh
source /usr/local/Ascend/nnal/atb/set_env.sh --cxx_abi=1
env VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1 VLLM_USE_V2_MODEL_RUNNER=1 \
  HCCL_OP_EXPANSION_MODE=CCU_SCHED HCCL_BUFFSIZE=1600 HCCL_CONNECT_TIMEOUT=1200 HCCL_EXEC_TIMEOUT=3600 \
  VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS=3000 OMP_PROC_BIND=false OMP_NUM_THREADS=10 \
  PYTORCH_NPU_ALLOC_CONF=expandable_segments:True VLLM_ENGINE_READY_TIMEOUT_S=3600 PYTHONFAULTHANDLER=1 \
  vllm serve /models/DeepSeek-V4.1-Flash-1017 --host 127.0.0.1 --port 18080 --served-model-name dsv41 \
  --data-parallel-size 8 --tensor-parallel-size 1 --enable-expert-parallel \
  --max-model-len 32768 --max-num-batched-tokens 4096 --max-num-seqs 64 \
  --gpu-memory-utilization 0.90 --block-size 128 --quantization deepseek_v4_fp8 \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' \
  --tokenizer-mode deepseek_v41 --tool-call-parser deepseek_v41 --reasoning-parser deepseek_v41 \
  --enable-auto-tool-choice --trust-remote-code --no-swa-bounded-replay \
  --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' \
  --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
  --additional-config '{"multistream_overlap_shared_expert":true,"combine_quant_mode":4}' --enable-scale-out</code></pre>
<h4>VA · 主机回放</h4>
<p>使用 <code>/inference/v1/generate</code> 的 Token ID 接口。长短各一次非流式冒烟验证，回显输入逐 token 一致，各输出 128 token。以下以 <code>$WORKDIR</code> 代指实验工作区，专用回放脚本和冻结数据未随 AK 脚本提供。</p>
<pre><code>python3 -u "$WORKDIR/scripts/replay_http.py" --base http://127.0.0.1:18080 \
  --group all --route auto --output-dir "$WORKDIR/log/tests/baseline-20261228-67-r02/round-01"</code></pre>
<p>对照<a href="https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/docs/source/tutorials/models/DeepSeek-V4.1-Flash.md#51-single-node-colocated-deployment">镜像对应文档</a>和 <a href="https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/tutorials/models/DeepSeek-V4.1-Flash.html#52-single-node-colocated-deployment">0.35 RC 指南</a>，单机混部示例同样使用 4096 / 64、DSpark 5、FULL_DECODE_ONLY、关闭 SWA bounded replay，未显式指定 Attention、Linear 和稀疏索引后端。实际分派仍需核实。</p>
<p>本轮为统一权重使用 1017 和 32768 上限，文档为 1214 和 1048576。现场使用 r371 nightly，另设本地端口、日志环境和 --enable-scale-out。未验证文档中的 28 Cube 预览镜像在 1017 单机上的表现。</p>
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

下表均为整机输出吞吐（tok/s）。样本数按 AK / VA 排列。混长输入按 3∶1 分配 1024 和 13888 tokens。C 为闭环并发上限，QPS 为开环目标到达率。

| 输入 → 输出 | 负载 | 样本数 | AK | 新 VA |
|---|---|---:|---:|---:|
| 混长 → 128 | C1 | 256 / 4 | 151.7851 | 104.6950 |
| 混长 → 128 | C16 | 256 / 64 | 1088.5054 | 269.2962 |
| 混长 → 128 | C32 | 256 / — | 1625.0990 | 刷新中 |
| 混长 → 128 | 5 QPS | 256 / — | 671.8327 | 刷新中 |
| 混长 → 128 | 10 QPS | 256 / — | 1197.2428 | 刷新中 |
| 混长 → 128 | 13 QPS | 256 / — | 1565.5118 | 刷新中 |
| 1024 → 128 | C16 | 256 / — | 1143.7111 | 刷新中 |
| 13888 → 128 | C16 | 256 / — | 686.7513 | 刷新中 |
| 16384 → 1024 | C13 | 52 / 52 | 1908.7376 | 734.6698 |

**混长闭环**用 AISBench 输入适配器还原 AK 冻结的 token ID 数组，含隔离前缀，保留原生 SSE 请求和统计。新 VA 正式样本取前 4 / 64 条，分别为 3 短 1 长、48 短 16 长，独立预热 16 条不计入。C1 只有 4 条，不据此判断稳定尾延迟。AK C1 保留首次 JIT 同期的 32.586 s 异常间隔。

<details markdown="1"><summary>新 VA 混长延迟 · C1 成功 4/4，C16 成功 64/64</summary>

| 负载 · ms | Mean | P50 | P90 | P99 |
|---|---:|---:|---:|---:|
| C1 TTFT | 581.3 | 322.5 | 1053.2 | 1333.1 |
| C1 TPOT | 5.0 | 4.2 | 7.4 | 8.4 |
| C1 E2EL | 1221.8 | 1163.1 | 1714.6 | 1831.3 |
| C1 ITL | 15.7 | 16.0 | 16.3 | 18.5 |
| C16 TTFT | 1376.7 | 1359.5 | 2333.1 | 3728.8 |
| C16 TPOT | 47.3 | 41.2 | 79.2 | 120.7 |
| C16 E2EL | 7385.1 | 7027.5 | 11092.7 | 16833.0 |
| C16 ITL | 147.7 | 26.9 | 353.0 | 925.1 |

C1 正式用时 4.8903979 s。C1 / C16 的 ITL 最大值分别为 18.7 / 957.6 ms。

</details>

**定长 C13** 对齐了长度、并发和样本数。AK 取相同文本的末尾 16,382 个 ID，另加两个隔离 token，替代原始前两个 ID。AK 记录引擎发射，VA 记录客户端 SSE，不能直接推导同一端到端口径的加速比。

<details id="ak-16k1k-c13" markdown="1"><summary>AK 定长 C13 · 原生延迟与 Strict SLO</summary>

闭环并发 13，预热 12 条。正式请求 **52/52 成功**，全部通过原生 Strict SLO。整机输出 **1908.7376 tok/s**（53,248 tokens ÷ 27.896972 s）。

| 延迟（ms） | Mean | P50 | P90 | P99 |
|---|---:|---:|---:|---:|
| TTFT | 1059.857 | 912.473 | 1548.623 | 2574.047 |
| TPOT | 5.192 | 5.012 | 6.572 | 7.051 |
| 请求内 Max-ITL | 65.409 | 65.177 | 66.321 | 95.126 |

先对每条请求取最大生成间隔，再对 52 个最大值统计分位数。全局最大值为 **95.156 ms**。计时取引擎原生发射时刻。

</details>

<details id="old-cases" markdown="1"><summary>历史对照 · 旧 VA r371 与 AK 八组数据及 CSV</summary>

两套配置合计 **4096/4096 成功**。每点 256 条，输出 128 tokens。C 表示闭环并发上限，QPS 表示 Poisson 目标到达率。三组开放到达逐条复用同一计划，时间差为 0。

AK 用原生 `run_dt950_bench.py`，VA 用 `replay_http.py`。前者记录引擎发射，后者记录客户端收到有效内容的 SSE 事件。此表反映两套配置的实测表现，不能视作同一工具的最优基线。

<!-- results -->

三组 Online 负载（5 / 10 / 13 QPS）下，r371 的平均在途请求数分别为 73.31、131.37、148.38，峰值为 106、209、246。目标 QPS 不等于并发数。

</details>

## 5. 实验进展分析 {#progress}

新 VA 已验收 **3/9**，包括定长 C13 和混长 C1、C16。混长 C32、三组开环和另外两组定长仍在刷新。开环计划逐条回放原 256 个到达时间。现阶段最接近的对照是 C13，但输入 ID 和计时边界仍有差别，不能将差距单独归因于 P/D 分离。

<details markdown="1"><summary>历史分析 · 仅适用于旧 VA r371 八组对照</summary>

混长 C16 下，AK 和 VA r371 都完成了 256 条请求，分别有 256 条和 1 条达到三项延迟阈值。定长 C16 下，短、长输入平均请求时长差额的 **86% 和 96% 出现在首 token 之后**。计时边界、调度和投机路径同时变化，无法分离出 4P4D 的单项收益。

**同输入不保证同一条生成轨迹。** 2048 对请求的编号、输入长度与输出长度均对齐。两边用 greedy，VA 通过 TITO 传 token IDs（temperature 0、top_p 1、detokenize 关闭、ignore_eos）。首 token 一致 **1513 / 2048（73.88%）**，完整 128 个 ID 一致 **129 / 2048（6.30%）**。后续专家路由和投机接受率可能随轨迹改变。不同镜像与执行路径下的输出差异不构成精度判定，本轮未做语义准确率测试。

<details markdown="1"><summary>定长时延分解与日志证据</summary>

每条请求输出 128 个 token。首个 token 等待计入 TTFT，余下 127 个间隔合计为 `127 × TPOT`。下表取逐请求**均值**，使用未舍入值计算，不能把各阶段的 P90 相加。最后一列是整组 256 条请求的墙钟时间。

| 输入 | 引擎 | TTFT 均值 (ms) | TPOT 均值 (ms) | 首 token 后均值 (s) | 整组 (s) |
|---|---|---:|---:|---:|---:|
| 1024 | AK | 105.245 | 12.885 | 1.636403 | 28.65059 |
| 1024 | VA | 511.287 | 32.634 | 4.144547 | 74.93031 |
| 13888 | AK | 2129.430 | 6.173 | 0.783909 | 47.71451 |
| 13888 | VA | 2542.298 | 80.637 | 10.240949 | 205.16664 |

短输入的平均请求时长相差 2.914 s，其中 **2.508 s（86%）** 出现在首 token 后。长输入相差 9.870 s，其中 **9.457 s（96%）** 在首 token 后。AK 记录引擎发出时间，VA 记录客户端收到有效 SSE 事件的时间。这一分解能定位差距出现的阶段，无法单独量出内核耗时。

**为什么 AK 的长输入反而有更低的 TPOT？** 闭环 C16 持续补入新请求，长输入让更多时间花在 Prefill。AK 的 D 侧平均活跃流数从 14.62 降至 4.21，两次 Decode 负载并不相同。VA 平均在途 15.91 / 15.95 包括等待和计算，不能当作 Decode batch。VA 混部每步调度预算 4096 tokens，13888 的新输入需要分段处理，可能与生成争用执行时间。AK 的 P 和 D 分卡运行。

<details><summary>VA 归档日志能确认哪些线索？</summary>

8 个 rank 都提示 4096 预算可能限制性能。ASCEND_DSA_V41_CACHE 无法原地更新草稿解码的注意力元数据，改为逐次 eager 重建元数据。该提示只涉及草稿路径。目标侧配置为 FULL_DECODE_ONLY，实际命中的后端仍需核查。

含冒烟与预热的全程计数增量为 2098 条成功、0 次抢占、0 个前缀缓存命中 token。草稿接受 184389 / 403840（45.66%），缺少逐组统计，不能用全程接受率解释某个定长点。

</details>

</details>

</details>

<details id="migration" markdown="1"><summary>下一步 · 迁移候选与验证依据</summary>

#### P0　先辨认已执行的路径

本次 VA 没有显式指定 attention、linear 或 sparse indexer top-k 后端。应先核对启动选择、实际 kernel、权重打包、图捕获及回退记录，再评估是否需要改代码。特别区分已合入的输入投影和 WoA/WoB（#24599）、C1/C2 的 MQA 与 DeepSelect（#24482）、POD A4W4 MegaMoE（#25709）和仍属草案的 [target/draft 槽位打包](https://github.com/vllm-project/vllm-ascend/pull/24623)。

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

<!-- historical -->
