## 1. 获取代码与镜像 {#image}

同一 Bash 会话按顺序执行。只需替换模型绝对路径（含权重、config.json、tokenizer.json）。宿主机需 Git、Python 3、Docker Compose v2 和可用的 Ascend 驱动。

```bash
set -euo pipefail
WORKDIR=$(mktemp -d /var/tmp/ak-4p4d.XXXXXXXX)
export WORKDIR
export MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017
export DATASET_DIR="$WORKDIR/datasets" OUTPUT_DIR="$WORKDIR/runs"
test -r "$MODEL_DIR/tokenizer.json" && test -r "$MODEL_DIR/config.json" || { echo "检查 MODEL_DIR"; exit 1; }
mkdir -p "$DATASET_DIR" "$OUTPUT_DIR" "$WORKDIR"/{jit-cache,test-configs}
cd "$WORKDIR"
git clone https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d.git source
git -C source checkout --detach 4aaa869f6602bab0a4d872414565f67b68a03255
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
```

## 2. 生成并校验负载 {#workload}

每四条轮换一个长请求。runner 追加两个隔离 token，1022 / 13886 对应实际输入 1024 / 13888。1017 原词表再生成的两份文件与原件逐字节一致；换词表需重新核对。SHA-256 不匹配即停止。

```bash
python3 - <<'PY'
import hashlib, json, os, random
from pathlib import Path

tok = json.loads((Path(os.environ["MODEL_DIR"]) / "tokenizer.json").read_bytes())
vocab, added = tok["model"]["vocab"], tok.get("added_tokens", [])
ids = set(vocab.values() if isinstance(vocab, dict) else range(len(vocab)))
ids.difference_update(t["id"] for t in added if t.get("special"))
ids = sorted(i for i in ids if 100 <= i < 30000)

for name, count, seed, expected in [
    ("eval", 256, 20261226, "2ef49b2057897af67117583ae167e908c399b71ddacd0e9ca06cd3450be07c3e"),
    ("warmup", 16, 20261227, "3f05cb4dd36be85cf641556e99a7be893b875b5a81d5250e400c40438d194aef"),
]:
    rng, rows = random.Random(seed), []
    for i in range(count):
        long = (i // 4) % 4 == i % 4
        n = 13886 if long else 1022
        src = "synthetic_long_13888" if long else "synthetic_short_1024"
        rows.append(dict(req_idx=i, source=src, prompt_len=n,
                         prompt_token_ids=rng.choices(ids, k=n), max_tokens=128))
    path = Path(os.environ["DATASET_DIR"]) / f"workload_{name}.json"
    path.write_bytes(json.dumps(rows, separators=(",", ":")).encode())
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    print(path.name, actual)
    if actual != expected:
        raise SystemExit("SHA-256 不匹配，请核对 1017 词表和特殊 ID")
PY
```

## 3. 创建固定容器 {#deploy}

Compose 使用特权模式与宿主 IPC，需独占八卡，预留至少 256 GiB 共享内存。模型与负载只读挂载，输出和 JIT 缓存保留在工作目录。

```bash
printf '%s\n' "IMAGE_TAG=$IMAGE_TAG" "MODEL_DIR=$MODEL_DIR" \
  "DATASET_DIR=$DATASET_DIR" "OUTPUT_DIR=$OUTPUT_DIR" > test-configs/compose.env
docker compose --env-file test-configs/compose.env \
  -f source/dt950/docker/docker-compose.yml run -d -T --no-deps \
  --pull never --name autokernel-4p4d \
  -v "$WORKDIR/jit-cache:/workspace/ak-jit-cache" \
  -e TILELANG_CACHE_ROOT=/workspace/ak-jit-cache autokernel-4p4d sleep infinity
```

## 4. 启动引擎并测试 {#run}

原生 runner 初始化引擎并直接测试，无 HTTP 服务。Online 为内部 Poisson 到达。首轮可能触发延迟编译，完整跑完两轮后复用缓存补测首点。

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

## 5. 数据汇总 {#bench}

每点完成 256/256。输入 1024 × 192 条、13888 × 64 条，平均 4240 tokens。短 / 长占 75% / 25%。Online 无固定并发上限，在途为实测均值和峰值。

<!-- results -->

并发 1 和 5 QPS 采用暖补测，CSV 保留两条冷首点。未做 VA 对比。
{#jit}

Max ITL 为全局最大间隔。Strict SLO 逐请求检查 TTFT（短 ≤2 s、长 ≤4 s）、TPOT ≤35 ms 和 P95 ITL ≤120 ms。
{#limits}
