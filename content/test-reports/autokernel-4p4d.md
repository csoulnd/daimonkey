<a id="workload" href="/test-reports/autokernel-4p4d.sh" download>下载运行脚本</a> · 67 号机按混长、定长顺序跑八点。长输入脚本生成同规格样本，未逐条核对原始 ID。

`AK_HOST=67 MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017 bash autokernel-4p4d.sh`

## 拉取镜像 {#image}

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

## 67 号机 · 12 月 28 日实测 {#bench}

每点成功 256/256。混长为 192 × 1024 加 64 × 13888，定长每条等长，输出均为 128 tokens。两组定长均为 Offline。C 表示闭环并发上限，QPS 表示开放到达目标。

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
