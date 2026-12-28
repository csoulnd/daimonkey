**67 号机 · 8 × Ascend 950DT · DeepSeek-V4.1-Flash-1017**　同一台机器上，AutoKernel（AK）把四张卡交给 Prefill，另外四张卡负责首 token 和持续 Decode。vLLM-Ascend（VA）用八卡混部。两套配置都完成了全部请求，达到延迟目标的比例却差异明显。

<div class="ak-links"><a href="#architecture">01 计算交接</a><a href="#memory">显存账本</a><a href="#deployment">02 部署</a><a href="#bench">03 实测</a><a href="#migration">04 迁移评估</a><a href="#reading">05 模型导读</a><a href="#progress">06 进展</a><a href="#history">93 号机历史</a></div>

## 01　P 只跑前半，为什么 D 仍要装下 40 层？ {#architecture}

**Prefill 可以省掉大段重复计算，生成下一个 token 仍要走完整主干。** P 对全部输入执行 L0–19，再写 L20 边界 KV，不加载 LM Head、采样器或 NextN。D 接住尾段，跑完 L20–39 得到首个 token。后续每一步，主模型从 L0 走到 L39，并配合 DFlash 草稿验证。

<!-- flow -->

**两种数据的寿命不同。** 全局压缩 KV 和窗口状态支持后续查读。Hidden 是尾段当前的中间激活，Residual 与混合系数让 D 能接续多路残差计算。仅交接 KV，D 就缺少直接续算后半栈的输入。只交接 Hidden，又无法查询前文。

[DeepInfer 的有界重放](https://github.com/deepseek-ai/DeepInfer/blob/main/examples/yoco/README.md)已有保留窗口和回溯余量的机制。AK 在这套实现中将两段放到不同卡组，用 [HCCL 分段交接](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/disagg/hccl_bridge.py#L145-L163)。省下的主要是 **P 端后半模型驻留和长前缀的后半栈计算**。D 仍要存全套主干，不能据此推导它比同样 DP4/EP4 的混部实现少用权重。本次也未测 VA DP4/EP4。

## 同样有 91.75 GiB 可用 HBM，D 为什么只分到 5 GiB KV？ {#memory}

下表是各角色的**单卡**记录。设备初占、Torch 统计、profile 峰值与缓存预算取自不同口径和阶段，不能纵向相加。条长以 91.75 GiB 为满刻度，分别表示加载后 Torch 占用和实际 KV 分配。

<div class="ak-map">
<table class="ak-book" aria-label="单卡显存各阶段读数，容量单位 GiB">
<thead><tr><th>阶段 / GiB</th><th>P · 单卡</th><th>D · 单卡</th></tr></thead>
<tbody>
<tr><td>可用 HBM</td><td>91.75</td><td>91.75</td></tr>
<tr><td>模型加载后 Torch</td><td>39.432<span class="meter"><i style="--role:var(--p);width:42.98%"></i></span></td><td>78.657<span class="meter"><i style="--role:var(--d);width:85.73%"></i></span></td></tr>
<tr><td>设备初占</td><td>48.218</td><td>82.257</td></tr>
<tr><td>Profile 峰值 Torch</td><td>42.02</td><td>79.11</td></tr>
<tr><td>非 Torch</td><td>8.81</td><td>3.64</td></tr>
<tr><td>KV 预算</td><td>26.99</td><td>5.02</td></tr>
<tr><td>实际 KV 分配</td><td>26<span class="meter"><i style="--role:var(--p);width:28.34%"></i></span></td><td>5<span class="meter"><i style="--role:var(--d);width:5.45%"></i></span></td></tr>
<tr><td>块数（128 tokens/块）</td><td>244,784</td><td>47,066</td></tr>
</tbody></table>
</div>

D 卡加载后 Torch 占用已经比 P 多 39.225 GiB。按每块 114,048 B 复核，`47,066 × 114,048 ÷ 2³⁰ ≈ 5.00 GiB`。它是预分配池，不能用单 rank 的 12 × 258 个活跃槽逻辑块替代。

- **权重**　FP4 路由专家按 EP4 分片，每个专家层每卡约 96 个路由专家，其余主权重以 FP8 为主。Embedding 按词表行切分，D 每卡约 0.31 GiB，另用约 0.04 GiB 接收 UB 单边查表结果。
- **Engram**　八卡共享主机 DDR 中一份约 189 GiB 参数表。P 常驻 10% 热行，每卡约 4.58 GiB，另有 0.33 GiB 接收与缩放数据。D 不留热行，相关缓冲约 0.02 GiB。这是参数查表，和请求 KV 分开计。
- **缓存**　稀疏 FP4 与 MXFP8 滑窗采用紧凑布局，本次回退到 2 MiB 大页。D 与 VA 的利用率配置分别为 96% 和 90%，仅这一差值就对应 `91.75 × 0.06 = 5.505 GiB` 的名义预算差，不能当作实际节省量。

## 02　部署与参数 {#deployment}

[固定版本 README](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/README.md) · [参数定义](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/run_dt950_bench.py#L155-L157)。AK 使用容器内原生 benchmark 初始化引擎，Online 在进程内按 Poisson 计划发压，不提供 HTTP 接口。VA 走主机 HTTP 回放。

- **D slots**　`--d-slots 12` 管每个 D rank，四卡共 48 个槽。外部并发上限和在途请求数另计。
- **TreeSpark**　`--treespark 1` 把图中空余的查询行用于额外候选分支，暂存分支状态，验证后只提交选中路径。没有空行时无此空间。
- **QKV 补偿**　`--qkv-comp 1` 补偿特定 28 核融合内核对 q_a_norm 的 2 倍输出缩放。符合条件时另取 BF16 半值权重，逐位检查乘回 2 后是否还原，保留原权重。这是缩放补偿，不压缩 KV。两项开关都可设 0 或 1。

P/D 均为 DP4、EP4、CP1。该版本 worker 内置 P/D 批次 token 上限 16,384 / 2,048、序列上限 8 / 12、显存比例 0.85 / 0.96，最大长度 32,768。它们没有对应的通用 CLI 开关。


<a id="workload" href="/test-reports/autokernel-4p4d.sh" download>下载 AutoKernel 运行脚本</a> · 67 号机按混长、定长顺序跑八点。下载脚本生成同规格样本，未逐条验证与本次冻结 ID 相同。

`AK_HOST=67 MODEL_DIR=/path/to/DeepSeek-V4.1-Flash-1017 bash autokernel-4p4d.sh`

<details id="ak-commands" markdown="1"><summary><strong>AutoKernel · 展开镜像、容器、环境与测试命令</strong></summary>

主机准备 1017 模型目录、工作区和本机 rootinfo。容器内读取 <code>/datasets</code> 下的 workload_eval.json 和 workload_warmup.json，定长用对应子目录，结果写入挂载的 runs。实测冻结输入与到达计划未随脚本分发。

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

## 定长 1024 或 13888 → 128 · C16 {#fixed}

```bash
N=1024  # 长输入改为 13888
export DEEPINFER_ENGRAM_SHM_PATH="$AK_SHM/offline.bin"
python benchmarks/run_dt950_bench.py --system 4p4d --mode offline --concurrency 16 \
  --d-slots 12 --treespark 1 --qkv-comp 1 --output-tokens 128 \
  --workload /datasets/fixed-${N}-128/workload_eval.json \
  --warmup /datasets/fixed-${N}-128/workload_warmup.json --output-dir runs/fixed-${N}-128
```

</details>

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

## 03　67 号机 · 12 月 28 日同机对照 {#bench}

**AutoKernel（AK）与 vLLM-Ascend（VA）各 8 点，合计 4096/4096 成功。** 每点 256 条，均输出 128 tokens。混长输入为 192 × 1024 加 64 × 13888。C 为闭环并发上限，QPS 为到达目标。

三组 Online 逐请求回放 AK 的 Poisson 计划，最大计划时间差 0 s。5 / 10 / 13 QPS 下 VA 实际在途均值与峰值分别为 73.31 / 106、131.37 / 209、148.38 / 246。

<!-- results -->

### 对照能说明什么？

混长 C16 下，AK 与 VA 都成功返回 256 条，但分别有 **256 条和 1 条**同时达到三项延迟阈值。13 QPS 时 VA 的在途峰值达 246，TTFT P90 为 7.07 s。吞吐、排队和逐请求达标必须分开看，仅凭客户端时间不能定位某个算子。

本次比较的是 **固定 4P4D 与 DP8 / TP1 / EP8 混部两套完整配置**。VA 使用 nightly，显式关闭 SWA bounded replay，草稿为 DSpark 5 步。并行度、显存预算、调度、投机路径和计时边界均不同。八点数据不能分解出 YoCo 或任一融合的单项贡献，未做额外消融。

## 04　迁移到 vLLM-Ascend，先查什么？ {#migration}

以下是**静态审查与未来验收条件**。以 [实测镜像对应代码](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/worker/v2/model_runner.py#L1500-L1565) 为基准。[950 路线图](https://github.com/vllm-project/vllm-ascend/issues/24571) 中合入的功能不保证这条命令实际采用。AK 作者的[独立微基准](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/README.md#L185-L188)也不计入上表。

### P0　先辨认已执行的路径

本次 VA 没有显式指定 attention、linear 或 sparse indexer top-k 后端。应先核对启动选择、实际 kernel、权重打包、图捕获及回退记录，再评估是否需要改代码。特别区分已合入的输入投影和 WoA/WoB（#24599）、C1/C2 的 MQA 与 DeepSelect（#24482）、POD A4W4 MegaMoE（#25709）和仍属草案的 [target/draft 槽位打包](https://github.com/vllm-project/vllm-ascend/pull/24623)。

### P1　把融合与数值补偿拆开验证

**QKV。** VA 的 [pack_qkv_weights → project_qkv → project_decode_qkv](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/models/deepseek_v41/input_projections.py#L32-L153) 已有 K32 FP8 打包、DeepGEMM、归一化与转换、SWA 并流写和 Q-B 投影。未确认存在 [AK 的内部 2× 缩放](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/model_executor/models/v4_modules/v41f_projections.py#L62-L85)，直接折半可能改错数值。仅在确认内核契约后改局部投影，核对 Q、索引查询、KV 字节、RoPE 边界及图内外回退，再看 TPOT。

**树验证。** VA 的 DSpark 5 步不代表已回收空行。[V4.1 树解码开发 PR](https://github.com/vllm-project/vllm-ascend/pull/28454) 展示 1017 的 28 层路径，尚不能证明完整 40 层端到端收益。优先评估复用其写时复制和回滚机制，再试 [TreeSpark](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/model_executor/models/mtp/treespark.py#L141-L188) 在空行至少 2 且占图容量至少 12.5%、活跃序列及缓存满足限制时填入低置信位置的兄弟分支。需限制暂存预算，核对贪心逐 token、随机采样分布、拒绝后 C2 / Engram 状态，联看接受长度、单步耗时、ITL 和额外 HBM。接受更多也可能更慢。

### P2　容量优化要看能否多容纳有效请求

- **KV 页布局**　VA [A5 packed cache](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/models/deepseek_v41/cache_config.py#L32-L90) 已有 FP8 滑窗与 FP4 长程缓存。含 scale 的默认记录分别为 544 / 320 B，[FlashMLA](https://github.com/vllm-project/vllm-ascend/pull/24599) 特化为 528 / 288 B。单行不能与 AK 整块 114,048 B 相除。先核对 128-token 块、算子 ABI、TP/PP/PCP/DCP 均为 1、关闭 SP 等适用条件。变更读写两端布局前，按相同逻辑覆盖验证每请求字节、有效槽数、精度与图稳定性。
- **Engram**　VA 本次已用 CPU offload 和 DP 共享。[跨 DP HBM 行分片](https://github.com/vllm-project/vllm-ascend/pull/24606) 依赖 DeepEP 和图支持，要求启用 embedding_across_dp、关闭 DP 共享内存且 TP/PCP/DCP 为 1。AK 可借鉴的是 P 热行预取与晋升、D 不驻留的差异策略。混部没有固定 P/D 卡，先核对热度分布，再衡量命中、DDR 流量、查表 P99 和挤出的 KV。
- **普通词嵌入**　VA 已有 [跨 DP 分片](https://github.com/vllm-project/vllm-ascend/blob/e5bdf431446c0dd2627f749f53d0a2d1715b43a4/vllm_ascend/ops/vocab_parallel_embedding.py#L400-L430)，先核对 embedding_tensor_parallel_size。其路径是收集 ID、本地查表、ReduceScatter。改成 UB 单边取行涉及通信和图重放，需比较临时缓冲、填充及延迟，覆盖空闲 rank、主草稿共享、远端失败与回退。
- **长短聚批**　Chunked Prefill 控制计算切块，[ShortRequestFirst](https://docs.vllm.ai/projects/ascend/en/v0.35.0rc/user_guide/feature_guide/short_request_first.html) 才管优先级。RC 文档中默认关闭，支持混部和独立 P，不支持独立 D。先评估 threshold 和 long_max_wait_ms。再考虑 [AK 的五整数跨 DP 投票](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/deepinfer/disagg/adaptive_scheduler.py#L1-L91)，积压时将已到请求的查找范围由 4 扩到 12，聚合同长输入。比较短长 TTFT、队列尾部、跨卡步长差和长请求饥饿风险。

### P3　改写交接协议之前，先比较两种重放代价

[核心 RFC 57383](https://github.com/vllm-project/vllm/issues/57383) 让 P 处理前 N−W 个位置。[RFC 57738](https://github.com/vllm-project/vllm/issues/57738) 让 P 处理整段并传全局 KV，D 从 H−W 重放到 N。N 为输入长度，W 为窗口，H 是对齐后的命中边界，重算长度未必等于 128。两者仍是提案。有界重放本身也不会自动卸掉 P 的后半权重。

AK 直接传尾段 Hidden 与 Residual，减少 D 前半栈重算，代价是同时协调分段权重、KV / SWA / 索引状态、激活与请求元数据。需联改 ModelRunner、调度器和 KV connector，验证异构 DP/EP 映射、取消、超时、重试与状态回收。应先比较重算时间、交接流量、D 的 ITL 与端到端达标率。固定槽有利于图形状稳定，也可能闲置容量，不能直接取代分页调度。

## 05　从模型图读到实际执行 {#reading}

1. [架构总览](/learn/inference/deepseek-v41-flash#2-模型架构总览)　按可交互层号看 L1 / L14 的 Engram 和 L19→L20 的共享 KV 边界，再看 L24 重选位置、L25 沿用位置。两层读同一来源的 KV，各自用自己的查询计算输出。
2. [单层细节](/learn/inference/deepseek-v41-flash#3-模型结构细节)　跟踪低秩 Q、RoPE、局部 SWA 和按层启用的 CSA2 全局分支。典型层把功能集中在一张图里，并非每层都注入 Engram 或重新选位置。V4 的 HCA 层分布不能直接套到 V4.1。
3. [显存分析](/learn/inference/deepseek-v41-flash#4-显存占用分析)　约 890 B/token 是模型级估算。回到本页的[单卡账本](#memory)，才能核对这次实际分配的 5 GiB。

**执行顺序以[官方 forward](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py#L1256-L1274)为准。** 输入 ID 经 Embedding 形成四路残差。在挂载层，Engram 在 Block 前对 `[B,L,4,D]` 各流门控、广播 value，然后 mHC 才做 4→1 聚合。教学图把门控放在聚合之后，适合辨认模块，不能逐步照作代码顺序。

Attention 沿用上一层 FFN 给出的 pre_mix（首层初始化），写回四路后再按 Attention 输出的 pre_mix 聚合给 MoE。第二次写回后进入下一层，末端聚合、归一化、LM Head 输出 logits。参考实现的普通 forward 走完整层栈。[本报告交接图](#architecture)补充了 AK 在哪一步跨卡传状态、谁完成尾段和首 token。

## 06　实验进展 {#progress}

12 月 28 日，16/16 个测点完成，VA 回放正常退出。北京时间 16:17 八卡已释放，容器停止并保留，日志和编译缓存留存。本轮原始对照到此结束，未追加消融，迁移开发与验证尚未开始。

<!-- historical -->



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
