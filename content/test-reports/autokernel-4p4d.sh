#!/usr/bin/env bash
# MODEL_DIR=/absolute/DeepSeek-V4.1-Flash-1017 bash autokernel-4p4d.sh [--prepare-only | --fixed-1024 | --fixed-13888]
# WORKDIR optional: new or empty directory. Use only on an idle, dedicated 8 x 950DT host.
# Review pinned Compose first: privileged, host IPC/network, devices, driver mounts.
# Allow space for two ~189 GiB Engram tables plus runtime headroom in /dev/shm. The container and JIT cache are retained.
set -euo pipefail
: "${MODEL_DIR:?Specify an absolute MODEL_DIR containing the 1017 weights and tokenizer}"
[[ $# == 0 || ( $# == 1 && ( $1 == --prepare-only || $1 == --fixed-1024 || $1 == --fixed-13888 ) ) ]] || exit 2
# AK_HOST=67 uses this machine's local rootinfo and skips historical warm retests.
mounts=()
if [[ ${AK_HOST:-} == 67 ]]; then
  info=/home/cann/atlas_850_2_uboe.json
  [[ -f $info && -r $info ]] || { echo "Missing local rootinfo"; exit 2; }
  mounts=(-v "$info:$info:ro")
fi
for tool in git python3 docker; do command -v "$tool" >/dev/null; done
docker compose version
docker info >/dev/null
[[ $MODEL_DIR == /* && -r "$MODEL_DIR/config.json" && -r "$MODEL_DIR/tokenizer.json" ]] || exit 2
compgen -G "$MODEL_DIR/*.safetensors" >/dev/null || { echo "Missing weights"; exit 2; }
if [[ -z ${WORKDIR:-} ]]; then WORKDIR=$(mktemp -d /var/tmp/ak-4p4d.XXXXXXXX); fi
for path in "$MODEL_DIR" "$WORKDIR"; do
  [[ $path =~ ^/[a-zA-Z0-9_./-]+$ ]] || { echo "Use simple absolute paths"; exit 2; }
done
mkdir -p "$WORKDIR"
[[ -z $(ls -A "$WORKDIR") ]] || { echo "WORKDIR must be empty"; exit 2; }
export MODEL_DIR WORKDIR
printf 'WORKDIR=%s\n' "$WORKDIR"
export DATASET_DIR="$WORKDIR/datasets" OUTPUT_DIR="$WORKDIR/runs"
test -r "$MODEL_DIR/tokenizer.json" && test -r "$MODEL_DIR/config.json" || { echo "检查 MODEL_DIR"; exit 1; }
mkdir -p "$DATASET_DIR" "$OUTPUT_DIR" "$WORKDIR"/{jit-cache,test-configs}
cd "$WORKDIR"
git clone https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d.git source
git -C source checkout --detach 4aaa869f6602bab0a4d872414565f67b68a03255
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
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
fixed = Path(os.environ["DATASET_DIR"]) / "fixed-1024-128"
fixed.mkdir()
for name, count, seed, expected in [
    ("eval", 256, 2026122700+1024, "5df7ad17ff58144cb85c9c807fe0a9c1393ba36788effd83b8efce4a02f5bfd3"),
    ("warmup", 16, 2026122800+1024, "e48d100e71c289f9c023d1355e9b80cb1873ef77a62e2f443cfd6fc6343fbda1"),
]:
    rng = random.Random(seed)
    rows = [dict(req_idx=i, source="synthetic_fixed_1024", prompt_len=1022,
                 prompt_token_ids=rng.choices(ids, k=1022), max_tokens=128)
            for i in range(count)]
    path = fixed / f"workload_{name}.json"
    path.write_bytes(json.dumps(rows, separators=(",", ":")).encode())
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    print("fixed-1024-128", path.name, actual)
    if actual != expected:
        raise SystemExit("Fixed input checksum mismatch")
# Same shape and rank split. The long fixture is illustrative, not an archived hash.
fixed = fixed.parent / "fixed-13888-128"
fixed.mkdir()
for name, count, seed in [("eval",256,2026122700+13888),("warmup",16,2026122800+13888)]:
    rng = random.Random(seed)
    rows = [dict(req_idx=i, source="synthetic_fixed_13888", prompt_len=13886,
                 prompt_token_ids=rng.choices(ids, k=13886), max_tokens=128)
            for i in range(count)]
    data = json.dumps(rows,separators=(",",":")).encode()
    (fixed / f"workload_{name}.json").write_bytes(data)
    print(fixed.name,name,hashlib.sha256(data).hexdigest())
PY
printf '%s\n' "IMAGE_TAG=$IMAGE_TAG" "MODEL_DIR=$MODEL_DIR" \
  "DATASET_DIR=$DATASET_DIR" "OUTPUT_DIR=$OUTPUT_DIR" > test-configs/compose.env

if [[ ${1:-} == --prepare-only ]]; then
  printf 'cd %q\n' "$WORKDIR"
  exit 0
fi
existing=$(docker ps -aq --filter 'name=^/autokernel-4p4d$')
[[ -z $existing ]] || { echo "Container autokernel-4p4d already exists"; exit 2; }
# Private namespace for this run. A .ready marker cannot identify weights.
# Never remove other jobs' files. Reclaim only this directory after all users exit.
shm=$(mktemp -d /dev/shm/ak-4p4d.XXXXXXXXXXXX)
printf 'Engram directory: %s\n' "$shm"
docker compose --env-file test-configs/compose.env \
  -f source/dt950/docker/docker-compose.yml run -d -T --no-deps \
  --pull never --name autokernel-4p4d \
  "${mounts[@]}" -v "$WORKDIR/jit-cache:/workspace/ak-jit-cache" \
  -e TILELANG_CACHE_ROOT=/workspace/ak-jit-cache autokernel-4p4d sleep infinity
root=/workspace/autokernel-deepseek-v4.1-flash-dt950-4p4d
bench() {
  local name=$1
  shift
  test ! -e "$OUTPUT_DIR/$name"
  local file="$shm/$2.bin" dataset=/datasets
  if [[ $name == fixed-*-128 ]]; then
    dataset=/datasets/$name
  fi
  [[ $1 == --mode && ( $2 == offline || $2 == online ) ]] || exit 2
  if [[ $name == "$2" || ${only:-} == --fixed-* ]]; then
    [[ ! -e $file && ! -L $file && ! -e $file.ready && ! -L $file.ready ]] ||
      { echo "Engram path already exists: $file"; exit 2; }
  fi
  docker exec -e DEEPINFER_ENGRAM_SHM_PATH="$file" \
    -w "$root" autokernel-4p4d bash -c '
      source /usr/local/Ascend/ascend-toolkit/set_env.sh &&
      source /usr/local/Ascend/cann-9.2.1/share/info/ascendnpu-ir/bin/set_env.sh &&
      source /usr/local/Ascend/nnal/atb/set_env.sh --cxx_abi=${ATB_CXX_ABI:-1} &&
      exec "$@"' -- python benchmarks/run_dt950_bench.py \
    --system 4p4d "$@" --d-slots 12 --treespark 1 --qkv-comp 1 --output-tokens 128 \
    --workload "$dataset/workload_eval.json" --warmup "$dataset/workload_warmup.json" \
    --output-dir "$root/runs/$name" 2>&1 | tee "$OUTPUT_DIR/$name.log"
}
only=${1:-}
if [[ $only == --fixed-* ]]; then
  bench "${1#--}-128" --mode offline --concurrency 16
  exit 0
fi
bench offline --mode offline --concurrency 1 16 32
bench online --mode online --qps 5 10 13
if [[ ${AK_HOST:-} == 67 ]]; then
  bench fixed-1024-128 --mode offline --concurrency 16
  bench fixed-13888-128 --mode offline --concurrency 16
  exit 0
fi
# 缓存就绪后，仅补测两组首点，保留原始目录
bench warm-c1 --mode offline --concurrency 1
bench warm-q5 --mode online --qps 5
