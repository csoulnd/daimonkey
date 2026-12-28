<a id="workload" href="/test-reports/autokernel-4p4d.sh" download>下载 AutoKernel 运行脚本</a> · 67 号机按混长、定长顺序跑八点。长输入脚本生成同规格样本，未逐条核对原始 ID。

`AK_HOST=67 MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017 bash autokernel-4p4d.sh`

## AutoKernel · 拉取镜像 {#image}

```bash
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
```

## 启动固定容器 {#deploy}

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

## 同一容器 Shell 内执行 {#run}

```bash
source /usr/local/Ascend/ascend-toolkit/set_env.sh
source /usr/local/Ascend/cann-9.2.1/share/info/ascendnpu-ir/bin/set_env.sh
source /usr/local/Ascend/nnal/atb/set_env.sh --cxx_abi=${ATB_CXX_ABI:-1}
AK_SHM=$(mktemp -d /dev/shm/ak-4p4d.XXXXXXXXXXXX)
```

Compose 注入 `DEEPINFER_ACCELERATOR=ascend` 和 `DEEPINFER_MODEL_DIR=/models/DeepSeek-V4.1-Flash-1017`。TILELANG_CACHE_ROOT 持久化编译缓存，两种模式各留一份约 189 GiB 的 Engram 共享表，需另留运行余量。

## Offline {#offline}

```bash
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/offline.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode offline --concurrency 1 16 32 \
  --d-slots 12 --treespark 1 --qkv-comp 1 \
  --output-tokens 128 --workload /datasets/workload_eval.json \
  --warmup /datasets/workload_warmup.json --output-dir runs/offline
```

## Online {#online}

```bash
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/online.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode online --qps 5 10 13 \
  --d-slots 12 --treespark 1 --qkv-comp 1 \
  --output-tokens 128 --workload /datasets/workload_eval.json \
  --warmup /datasets/workload_warmup.json --output-dir runs/online
```

原生 runner 直接初始化引擎。67 号机复用同一容器和 TileLang 缓存，保留混长 C1 首点。

**可调**：并发、QPS、输出长度、每个 D rank 的槽位数、TreeSpark 和 QKV 补偿。后三项按默认值 12 / 1 / 1 显式传入。

**版本内置**：P/D 均为 DP4、EP4、CP1；本次两侧 max_num_batched_tokens 为 16384/2048，max_num_seqs 为 8/12，显存利用率配置为 0.85/0.96，max_model_len 为 32768。该版本未提供这些同名通用 CLI 参数。

## 定长 1024 或 13888 → 128 · C16 {#fixed}

```bash
N=1024  # 长输入改为 13888
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/offline.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode offline --concurrency 16 \
  --d-slots 12 --treespark 1 --qkv-comp 1 --output-tokens 128 \
  --workload /datasets/fixed-${N}-128/workload_eval.json \
  --warmup /datasets/fixed-${N}-128/workload_warmup.json --output-dir runs/fixed-${N}-128
```

<details id="va"><summary><strong>vLLM-Ascend · 展开镜像、启动与回放命令</strong></summary>
<p>单机混部 DP8 / TP1 / EP8，1017 权重，32K 上下文。实测为 nightly，core <code>0.35.0+empty</code>，VA <code>0.30.0.post2.dev832+ge5bdf4314</code>，非正式版或 RC1。</p>
<p>镜像 <code>swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:nightly-ci-main-a5-openeuler-cann9.3.0_20261217171500-20261222-r371</code><br>本地镜像 ID <code>sha256:0e58904a9742af45b26b53ffd958076b407d3335675ed157b1f2597463a24891</code></p>
<p>CANN 9.3.0.P250 · torch-npu 2.13.0.post1+dev20261216 · DeepGEMM 0.1.6+gfd5d22d.p2.cann9.3.0.20261217171500</p>
<p>容器沿用 67 号机设备、驱动与只读 rootinfo 挂载。权重只读挂到 <code>/models/DeepSeek-V4.1-Flash-1017</code>，工作区挂到 <code>/work</code>。专用测试机参数为 <code>--runtime runc --net=host --shm-size=512g --ulimit memlock=-1:-1 --cap-add IPC_LOCK --privileged --security-opt label=disable --security-opt seccomp=unconfined</code>，使用独立 IPC。</p>
<h2>VA · 容器内启动</h2>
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
<h2>VA · 主机回放</h2>
<p>使用 <code>/inference/v1/generate</code> 的 Token ID 接口。长短各一次非流式冒烟验证，回显输入逐 token 一致，各输出 128 token。以下以 <code>$WORKDIR</code> 代指实验工作区，专用回放脚本和冻结数据未随 AK 脚本提供。</p>
<pre><code>python3 -u "$WORKDIR/scripts/replay_http.py" --base http://127.0.0.1:18080 \
  --group all --route auto --output-dir "$WORKDIR/log/tests/baseline-20261228-67-r02/round-01"</code></pre>
</details>

## 67 号机 · 12 月 28 日同机对照 {#bench}

**AutoKernel（AK）与 vLLM-Ascend（VA）各 8 点，合计 4096/4096 成功。** 每点 256 条，均输出 128 tokens。混长输入为 192 × 1024 加 64 × 13888。C 为闭环并发上限，QPS 为到达目标。

三组 Online 逐请求回放 AK 的 Poisson 计划，最大计划时间差 0 s。5 / 10 / 13 QPS 下 VA 实际在途均值与峰值分别为 73.31 / 106、131.37 / 209、148.38 / 246。

<!-- results -->

### 定长 1024 → 128 · 12 月 27 日

**93 号机** · Offline 并发上限 16，同一 1017 权重及容器，输入 1022 + 2 个隔离 token。预热 16 条，完成 256/256，耗时 27.9634 s。

| 指标 | 实测 |
|---|---:|
| 输出吞吐 | 1171.816 tok/s |
| TTFT P90 | 117.941 ms |
| TPOT P90 | 17.982 ms |
| Max-ITL P90 | 65.308 ms |
| Max-ITL P99 | 108.168 ms |
| 全局最大间隔 | 108.168 ms |
| Strict SLO | 256/256 |

Max-ITL 先取每条请求的最大间隔，再跨请求取分位。14/256 条超过 100 ms；本点达标条件为 TTFT ≤2 s、TPOT ≤35 ms、**请求内 P95 ITL ≤120 ms**。
