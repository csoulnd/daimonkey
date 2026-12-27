<a id="workload" href="/test-reports/autokernel-4p4d.sh" download>下载完整复现脚本（只需指定 MODEL_DIR）</a> · 默认测混长；仅测定长时追加 `--fixed-1024`。

`MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017 bash autokernel-4p4d.sh`

## 拉取镜像 {#image}

```bash
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
```

## 启动固定容器 {#deploy}

手动执行时，给上面的脚本命令追加 `--prepare-only`，进入输出的工作目录。全流程脚本已自动执行以下步骤，无需重复启动。

```bash
docker compose --env-file test-configs/compose.env \
  -f source/dt950/docker/docker-compose.yml run -d -T --no-deps \
  --pull never --name autokernel-4p4d \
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

原生 runner 直接初始化引擎。暖补测分别改用 `--concurrency 1 --output-dir runs/warm-c1` 和 `--qps 5 --output-dir runs/warm-q5`，复用各自的共享表。首轮含延迟编译，缓存状态会影响耗时。

**可调**：并发、QPS、输出长度、每个 D rank 的槽位数、TreeSpark 和 QKV 补偿。后三项按默认值 12 / 1 / 1 显式传入。

**版本内置**：P/D 均为 DP4、EP4、CP1；本次两侧 max_num_batched_tokens 为 16384/2048，max_num_seqs 为 8/12，显存利用率配置为 0.85/0.96，max_model_len 为 32768。该版本未提供这些同名通用 CLI 参数。

## 定长 1024 → 128 · C16 {#fixed}

```bash
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/fixed-1024-128.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode offline --concurrency 16 \
  --d-slots 12 --treespark 1 --qkv-comp 1 --output-tokens 128 \
  --workload /datasets/fixed-1024-128/workload_eval.json \
  --warmup /datasets/fixed-1024-128/workload_warmup.json --output-dir runs/fixed-1024-128
```

**12 月 27 日实测** · Offline 并发上限 16，同一 1017 权重及容器，输入 1022 + 2 个隔离 token。预热 16 条，完成 256/256，耗时 27.9634 s。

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

## 混长六点 · 12 月 26 日 {#bench}

每点完成 256/256。输入 1024 × 192 条、13888 × 64 条，平均 4240 tokens。短 / 长占 75% / 25%。Online 无固定并发上限，在途为实测均值和峰值。

<!-- results -->

并发 1 和 5 QPS 采用暖补测，CSV 保留两条冷首点。
{#jit}

混长表列出全局最大间隔。Strict SLO 逐请求检查 TTFT（短 ≤2 s、长 ≤4 s）、TPOT ≤35 ms 和 P95 ITL ≤120 ms。
{#limits}

### 对照状态 · 暂停 {#comparison}

AutoKernel 13888 → 128、并发 16 待测。vLLM-Ascend 0.35 单机混部两次加载完 48 个分片后 Worker 收到 SIGABRT，未 Ready，无 HTTP 压测数据，原因未定。

计划用同一 1017 权重和冻结 token IDs，在 DP8 / TP1 / EP8 下对照混长并发 1、16、32，在线 5、10、13 QPS 及两个定长并发 16。AutoKernel 记录引擎发射，VA 计划记录客户端 SSE 到达，两者计时边界不同，暂不比较性能。
