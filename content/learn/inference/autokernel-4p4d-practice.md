---
title: "AutoKernel 实战：DeepSeek-V4.1-Flash 单机 4P+4D，吞吐接近为何达标率悬殊？"
type: guide
domain: inference
status: active
one_liner: "8×950DT 实测：沿 YoCo 看交接，复现六个负载点，定位首轮 32 秒的 JIT 停顿。"
prereq: [perf-benchmark-metrics]
related: []
sources:
  - https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/tree/4aaa869f6602bab0a4d872414565f67b68a03255/dt950
version: "v0.1"
---

# AutoKernel 实战：DeepSeek-V4.1-Flash 单机 4P+4D，吞吐接近为何达标率悬殊？

2026 年 12 月 26 日，同一批请求按 5 QPS 到达，首轮和补测分别输出 **663.64 和 671.99 tok/s**。可逐请求算 Strict SLO，达标率从 **6.64% 变成 100%**。为什么平均吞吐几乎看不见那次停顿？

## 同一台机器，为什么分成两组？ {#topology}

长 prompt 的大批量计算会挤占逐步生成的执行机会。采用[PD 分离](/learn/inference/batching-scheduling)，把两组工作放在不同 NPU 上，P 可以继续接收新输入，D 同时推进在途请求。代价是状态交接和固定配比带来的闲忙不均。看图时沿任意一对卡往下走，找到**第一个输出 token** 在哪里产生。

```learn-diagram
eval-ak-topology
```

这套 YoCo 路径中，P 只加载 L0–19 和 L20 边界所需部分。D 收到共享状态后，在 L20–39 完成尾段 Prefill，再用完整模型持续 Decode。**140 是边界激活覆盖的 token 上限**，不能拿它估算全部 KV 流量。另有约 189 GiB 的 Engram 参数表驻留主机 DDR，和[外部 KV 池](/learn/inference/kv-memory-management)用途不同。

| 本次运行 | Prefill | Decode |
|---|---:|---:|
| 每组并行 | DP4 / EP4 / CP1 | DP4 / EP4 / CP1 |
| 批次 token 上限 / 序列上限 | 16384 / 8 | 2048 / 12 |
| gpu_mem_utilization | 0.85 | 0.96 |
| 运行时 KV blocks | 244784 | 44712 |

最大序列长度 32768，lookahead 1，DFlash draft 5，开启 TreeSpark 和 QKV 压缩。两侧执行的层和缓存布局有别，不能按 block 数之比直接推算[容量或最优 P:D](/learn/inference/capacity-planning)。

## 怎样把软件版本和缓存一起固定？ {#deploy}

实测环境为 Linux arm64，8 × Ascend 950DT（每卡 96 GiB、28 Cube cores），单机 UB 1DMESH，宿主驱动 25.6.t6，镜像 CANN 9.2.1。使用 **DeepSeek-V4.1-Flash-1017** 真实权重，48 个分片共 510.297 GB。不要混用 1214 版本或把 dummy 跑通当作性能证据。

以下各段在同一 Bash 会话依次使用。先在独占机器确认八卡健康、空闲，主机 DDR 充足，按[仓库说明](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/tree/4aaa869f6602bab0a4d872414565f67b68a03255)为共享内存预留至少 256 GiB。原生 [Compose](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/docker/docker-compose.yml) 挂载设备和驱动，使用 privileged、host IPC 和 host 网络。仅在审核镜像和挂载后操作。替换两个绝对路径，选全新工作目录。

```bash
set -euo pipefail
export WORKDIR=/path/to/new-workdir
export MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017
export DATASET_DIR="$WORKDIR/datasets" OUTPUT_DIR="$WORKDIR/runs"
mkdir -p "$DATASET_DIR" "$OUTPUT_DIR" "$WORKDIR"/{jit-cache,test-configs}
cd "$WORKDIR"
git clone https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d.git source
git -C source checkout --detach 4aaa869f6602bab0a4d872414565f67b68a03255
export IMAGE_TAG=autokernel-opensource.tencentcloudcr.com/deepinfer-opensource/autokernel-deepseek-v4.1-flash-dt950-4p4d@sha256:5a09b35dba887c194645afe19493319e29824336568d16f07161cc465bf49e35
docker pull "$IMAGE_TAG"
printf '%s\n' "IMAGE_TAG=$IMAGE_TAG" "MODEL_DIR=$MODEL_DIR" \
  "DATASET_DIR=$DATASET_DIR" "OUTPUT_DIR=$OUTPUT_DIR" > test-configs/compose.env
docker compose --env-file test-configs/compose.env \
  -f source/dt950/docker/docker-compose.yml run -d -T --no-deps \
  --pull never --name autokernel-4p4d \
  -v "$WORKDIR/jit-cache:/workspace/ak-jit-cache" \
  -e TILELANG_CACHE_ROOT=/workspace/ak-jit-cache autokernel-4p4d sleep infinity
```

模型和数据集只读挂入容器，结果写回 `$OUTPUT_DIR`。默认缓存可能落在容器的 `/tmp/tilelang_cache_p{rank}` 或 `…_d{rank}`，重建容器就会丢。这里保留容器并单独挂载缓存，按镜像摘要、体系结构和芯片隔离目录，不混设 `DEEPINFER_JIT_CACHE_DIR`。编译产物可复用，不代表进程间能直接复用捕获的图。

## 怎样让每个 rank 遇到同样多的长请求？ {#workload}

固定生成 128 tokens，greedy。每 4 条按请求编号对 4 取余分配，轮换长请求落点。每个 rank 都有 48 短、16 长，共 192 × 1024 + 64 × 13888，平均 **4240 tokens**。原生 runner 另加两个隔离 token，文件里只填 1022 或 13886。以下在装有 Transformers 且能读取本地 tokenizer 的宿主环境生成 JSON 数组。

```bash
python - <<'PY'
import hashlib, json, os, random
from pathlib import Path
from transformers import AutoTokenizer
tok = AutoTokenizer.from_pretrained(os.environ["MODEL_DIR"],
                                    local_files_only=True, trust_remote_code=False)
special = set(tok.all_special_ids) | {
    i for i, t in tok.added_tokens_decoder.items() if t.special}
ids = sorted(i for i in set(tok.get_vocab().values()) - special if 100 <= i < 30000)
for name, count, seed in [("eval", 256, 20261226), ("warmup", 16, 20261227)]:
    rng, rows = random.Random(seed), []
    for i in range(count):
        long = (i // 4) % 4 == i % 4
        n = 13886 if long else 1022
        rows.append(dict(req_idx=i, source="synthetic_long_13888" if long else
                         "synthetic_short_1024", prompt_len=n,
                         prompt_token_ids=rng.choices(ids, k=n), max_tokens=128))
    data = json.dumps(rows, separators=(",", ":")).encode()
    (Path(os.environ["DATASET_DIR"]) / f"workload_{name}.json").write_bytes(data)
    print(name, hashlib.sha256(data).hexdigest())
PY
```

实测输入 SHA-256 如下。词表、特殊 ID 过滤和序列化都会影响结果。只匹配长度分布时可以对照负载形态，不能声称逐字节复现。

```text
eval    2ef49b2057897af67117583ae167e908c399b71ddacd0e9ca06cd3450be07c3e
warmup  3f05cb4dd36be85cf641556e99a7be893b875b5a81d5250e400c40438d194aef
```

## 同样 256 条请求，谁决定下一条何时进入？ {#run}

**Offline** 在有请求完成时补位，控制在途并发。**Online** 在引擎内部模拟 Poisson 到达，控制目标 QPS。它没有经过 OpenAI HTTP 或 SSE，有限时窗的实际完成率可以高于或低于目标。用[原生脚本](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/run_dt950_bench.py)分别保存结果。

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

保留日志、plan、逐请求 JSON（tokens、emit_s、planned_s）、runtime、trace 和 CSV。补测前后核对两个输入文件的摘要。实测 Online 两次 5 QPS 的 planned_s 逐条相同，Offline 每次按本轮完成时间放行。

## 哪个点吞吐最高，哪个点最容易掩盖停顿？ {#bench}

每点完成 256/256，共输出 32768 tokens。先看整机吞吐，再切换到 TTFT P90 或 Max-ITL，选择任意一行查分位数。六点中只有 C1 和 5 QPS 采用暖补测值，首轮另列。

```learn-diagram
eval-ak-results
```

Strict SLO 按请求同时检查 TTFT（输入 ≤4096 时 ≤2 s，更长时 ≤4 s）、TPOT ≤35 ms、请求内 P95 ITL ≤120 ms。Goodput 是每秒达标请求数。上表的 Max-ITL 取全局最大间隔，和逐请求 P95 的判据不同。一次发出的多个已接受草稿 token 共享发射时间戳，不能据此推断客户端逐字到达节奏。详见[指标口径](/learn/inference/perf-benchmark-metrics)。

### 已经预热了 16 条，为什么还会停 32 秒？ {#jit}

首轮命中此前没编译过的 `_copy_dflash_decode_input` 路径，延迟编译约 32 秒。Online 在停顿期间继续按计划到达，等待影响了许多请求；Offline C1 等上一条结束才放行下一条。前者首轮 TTFT P90 达 **29.578 秒**，后者只有 1 条未达标。预热条数并不能保证覆盖全部执行路径。

首轮 Offline / Online 日志分别有 495 / 100 次 TileLang 编译开始事件，这不是独立算子数。两次补测均为 0 次，D 主图、target sampling、DFlash 的捕获仍约需 3.5 / 0.8 / 0.7 秒。此前部分缓存的 Online 对应为 293.5 / 132 / 134 秒，缓存条件不同，不能把差值归功于单一开关。

首轮 1536/1536、补测 512/512，原生进程退出码均为 0。另一次 dummy 冒烟 16/16 不计入性能。DFlash Fused 与 PyTorch 参考的 168 个 eager 和 20 个 graph 用例完全一致，但仍有 ThreadSync 潜在竞争警告和退出时被忽略的进程组析构 ValueError。**本次只验证这组固定单机合成负载**，未验证语义精度、长期稳定性、多机服务或真实业务流量，也没有运行 vLLM-Ascend 对照。
