## 测试结论 {#summary}

单机 8 卡、真实权重、合成输入。六个正式测点均完成 256 条请求，逐请求 Strict SLO 达标率均为 100%。其中两项采用暖缓存补测。**通过范围限于本次性能用例**。

- **Offline**：输入 1024 / 13888、输出 128 token，并发上限 32 的整机输出为 1668.04 tok/s，TTFT P99 为 1893.448 ms。
- **Online**：同一输入与输出分布，内部 Poisson 目标 13 QPS（平均在途 27.9944，峰值 41），实际完成 12.30128 req/s，整机输出 1574.56 tok/s。这个点不能证明能持续承载 13 QPS。
- **首轮异常**：5 QPS 首轮与暖补测的整机输出为 663.64 和 671.99 tok/s，Strict SLO 达标率分别为 6.64% 和 100%。首轮出现约 32 秒的延迟编译，单看总吞吐会漏掉这次停顿。

## 版本与硬件 {#hardware}

测试环境为 Linux arm64，8 × Ascend 950DT（每卡 96 GiB、28 Cube cores），单机 UB 1DMESH，宿主驱动 25.6.t6，镜像 CANN 9.2.1。使用 **DeepSeek-V4.1-Flash-1017** 真实权重，48 个分片共 510.297 GB。未使用 1214 版本。


## 单机拓扑与运行配置 {#topology}

四卡 Prefill 与四卡 Decode 分组执行，避免长输入与在途生成争用同一组计算资源。固定分组引入跨卡交接，负载偏斜时一组可能先空闲。本次未测同卡混部基线。

<!-- topology -->

这套 YoCo 路径中，P 只加载 L0–19 和 L20 边界所需部分。D 收到共享状态后，在 L20–39 完成尾段 Prefill，再用完整模型持续 Decode。**140 是边界激活覆盖的 token 上限**，不能拿它估算全部 KV 流量。另有约 189 GiB 的 Engram 参数表驻留主机 DDR，不计入 KV 池。

| 本次运行 | Prefill | Decode |
|---|---:|---:|
| 每组并行 | DP4 / EP4 / CP1 | DP4 / EP4 / CP1 |
| 批次 token 上限 / 序列上限 | 16384 / 8 | 2048 / 12 |
| gpu_mem_utilization | 0.85 | 0.96 |
| 运行时 KV blocks | 244784 | 44712 |

最大序列长度 32768，lookahead 1，DFlash draft 5，开启 TreeSpark 和 QKV 压缩。两侧执行的层和缓存布局有别，不能按 block 数之比直接推算容量或最优 P:D。

## 容器部署与缓存持久化 {#deploy}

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

## 负载分布与数据生成 {#workload}

固定生成 128 tokens，greedy。按请求编号对 4 取余分配，每 4 条轮换长请求落点。每个 rank 都有 48 短、16 长，共 192 × 1024 + 64 × 13888，平均 **4240 tokens**。原生 runner 另加两个隔离 token，文件里只填 1022 或 13886。以下在装有 Transformers 且能读取本地 tokenizer 的宿主环境生成 JSON 数组。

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

## 执行命令与到达模型 {#run}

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

## 指标与验收口径 {#metrics}

Strict SLO 按请求同时检查 TTFT（输入 ≤4096 时 ≤2 s，更长时 ≤4 s）、TPOT ≤35 ms、请求内 P95 ITL ≤120 ms。Goodput 是每秒达标请求数。图中的 Max-ITL 取全局最大间隔，和逐请求 P95 的判据不同。一次发出的多个已接受草稿 token 共享发射时间戳，不能据此推断客户端逐字到达节奏。TTFT、TPOT 和 ITL 均按原生引擎发射事件统计。本报告不使用外部客户端计时。

## 六个正式测点与首轮对照 {#bench}

每点完成 256/256，共输出 32768 tokens。每卡吞吐为整机输出除以 8，包含 P 组。六点中只有 Offline 并发上限 1 和 Online 目标 5 QPS 采用暖补测值，首轮另列。

每点输入均为 75% × 1024 和 25% × 13888 token，输出固定 128 token/请求。平均在途按每条请求从 planned_s 到最后一个 emit_s 的区间做占用积分，再除以总时长。峰值取同时在途最多的请求数，包含等待中的请求。Online 无固定并发上限，在途数不等于 Decode batch size。

<!-- results -->

### 首点异常分析 · 延迟编译 {#jit}

首轮命中此前没编译过的 `_copy_dflash_decode_input` 路径，延迟编译约 32 秒。Online 在停顿期间继续按计划到达，等待影响了许多请求；Offline 并发上限 1 等上一条结束才放行下一条。前者首轮 TTFT P90 达 **29.578 秒**，后者只有 1 条未达标。预热条数并不能保证覆盖全部执行路径。

首轮 Offline / Online 日志分别有 495 / 100 次 TileLang 编译开始事件，这不是独立算子数。两次补测均为 0 次，D 主图、target sampling、DFlash 的捕获仍约需 3.5 / 0.8 / 0.7 秒。此前部分缓存的 Online 对应为 293.5 / 132 / 134 秒，缓存条件不同，不能把差值归功于单一开关。

## 验证边界与资源回收 {#limits}

首轮 1536/1536、补测 512/512，原生进程退出码均为 0。另一次 dummy 冒烟 16/16 不计入性能。DFlash Fused 与 PyTorch 参考的 168 个 eager 和 20 个 graph 用例完全一致，但仍有 ThreadSync 潜在竞争警告和退出时被忽略的进程组析构 ValueError。**测试范围限于该单机合成负载**，未验证语义精度、长期稳定性、多机服务或真实业务流量，也没有运行 vLLM-Ascend 对照。

复现结束后，先核对日志、输出文件与退出码，确认没有测试进程占用设备，再停止本次专用容器。检查八卡进程和主机共享内存是否释放。缓存和输出目录由宿主机保留，避免清理其他任务的共享内存。这里给出回收步骤，未单独测量释放耗时。

```bash
docker stop autokernel-4p4d
```
