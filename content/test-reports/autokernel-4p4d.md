## 1. 拉取镜像 {#image}

```bash
set -euo pipefail
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
```

## 2. 启动固定容器 {#deploy}

同一 Bash 会话顺序执行。替换两个绝对路径，首次使用空工作目录。Compose 使用特权模式和宿主 IPC，需独占八卡并预留至少 256 GiB 共享内存。
{#topology}

```bash
export WORKDIR=/path/to/new-workdir
export MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017
export DATASET_DIR="$WORKDIR/datasets" OUTPUT_DIR="$WORKDIR/runs"
mkdir -p "$DATASET_DIR" "$OUTPUT_DIR" "$WORKDIR"/{jit-cache,test-configs}
cd "$WORKDIR"
git clone https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d.git source
git -C source checkout --detach 4aaa869f6602bab0a4d872414565f67b68a03255
printf '%s\n' "IMAGE_TAG=$IMAGE_TAG" "MODEL_DIR=$MODEL_DIR" \
  "DATASET_DIR=$DATASET_DIR" "OUTPUT_DIR=$OUTPUT_DIR" > test-configs/compose.env
docker compose --env-file test-configs/compose.env \
  -f source/dt950/docker/docker-compose.yml run -d -T --no-deps \
  --pull never --name autokernel-4p4d \
  -v "$WORKDIR/jit-cache:/workspace/ak-jit-cache" \
  -e TILELANG_CACHE_ROOT=/workspace/ak-jit-cache autokernel-4p4d sleep infinity
```

模型和数据只读挂载，结果与 JIT 缓存保存在宿主机。停止后用 `docker start autokernel-4p4d` 复用，重测时更换输出名。

## 3. 初始化引擎并执行测试 {#run}

原生 runner 启动引擎并执行测试，无独立 HTTP 服务。Offline 限制并发，Online 在引擎内模拟 Poisson 到达，无固定并发上限。

在 `$DATASET_DIR` 预置 `workload_eval.json`（256 条）和 `workload_warmup.json`（16 条）。JSON 数组字段为 `req_idx, source, prompt_len, prompt_token_ids, max_tokens`。合成输入 1022 / 13886 各占 75% / 25%，runner 加 2 个隔离 token，greedy 输出 128。
{#workload}

```bash
root=/workspace/autokernel-deepseek-v4.1-flash-dt950-4p4d
bench() {
  local name=$1
  shift
  test ! -e "$OUTPUT_DIR/$name"
  docker exec -e DEEPINFER_ENGRAM_SHM_PATH=/dev/shm/autokernel-example.bin \
    -w "$root" autokernel-4p4d bash -c '
      source /usr/local/Ascend/ascend-toolkit/set_env.sh &&
      source /usr/local/Ascend/cann-9.2.1/share/info/ascendnpu-ir/bin/set_env.sh &&
      source /usr/local/Ascend/nnal/atb/set_env.sh --cxx_abi=${ATB_CXX_ABI:-1} &&
      exec "$@"' -- python benchmarks/run_dt950_bench.py \
    --system 4p4d "$@" --output-tokens 128 \
    --workload /datasets/workload_eval.json --warmup /datasets/workload_warmup.json \
    --output-dir "$root/runs/$name" 2>&1 | tee "$OUTPUT_DIR/$name.log"
}
bench offline --mode offline --concurrency 1 16 32
bench online --mode online --qps 5 10 13
# 缓存就绪后，仅补测两组首点，保留原始目录
bench warm-c1 --mode offline --concurrency 1
bench warm-q5 --mode online --qps 5
```

## 4. 数据汇总 {#bench}

每点完成 256/256。输入 1024 × 192 条、13888 × 64 条，平均 4240 tokens。在途为实测均值与峰值。

<!-- results -->

并发 1 和 5 QPS 采用暖补测，CSV 保留两条冷首点。未做 VA 对比。
{#jit}

Max ITL 为全局最大间隔。Strict SLO 逐请求检查 TTFT（短 ≤2 s、长 ≤4 s）、TPOT ≤35 ms 和 P95 ITL ≤120 ms。
{#limits}
