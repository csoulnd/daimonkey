**以 TPOT P90 ≤ 50 ms 为约束，闭环 C80 的整机输出吞吐在达标组中最高，达到 2,026.78 tok/s。** 若更关注首 token 延迟，保持 C80、把请求速率设为 0.95 req/s，TTFT P90 从 18.30 s 降到 2.64 s，保留 84.1% 的输出吞吐。[跳到九组实测](#bench)

## 1. 实验环境 {#hardware}

单机 8 × Ascend 950DT，每卡 96 GiB。DeepSeek-V4.1-Flash-1017 真实权重，vLLM-Ascend 混部，DP8 / TP1 / EP8。九组实验共用同一服务。

<details><summary>镜像标签与本地 Image ID</summary>

```text
swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222
sha256:3ef07cc83bd417e4dfb9efdfb320fe18daebb154fc9d0a7e91e072ed2bfbc000
```

</details>

## 2. 容器脚本 {#container}

在隔离的八卡主机执行。容器使用特权模式与主机网络，需限制 8000 端口访问。挂载清单按实测主机列出，先核对本机驱动、互联配置和模型目录。

<details><summary>启动容器 · Bash</summary>

```bash
set -eu
IMG=swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb
docker pull "$IMG"
P="$PWD/va-1017"
mkdir -p "$P/cannbotdsl-cache"
D=()
for d in /dev/davinci{0..7} /dev/davinci_manager /dev/hisi_hdc /dev/ummu /dev/uburma /dev/ubcore /dev/ubmempfd /dev/ubagg; do
  test -e "$d"
  D+=(--device "$d")
done
for f in /usr/local/Ascend/{driver,firmware} /usr/local/dcmi /usr/local/sbin/npu-smi /etc/{ascend_install.info,hccn.conf,hccl_rootinfo.json,hixlep} /home/cann/atlas_850_2_uboe.json /lib/route.conf /home/weights/DeepSeek-V4.1-Flash-1017; do
  test -e "$f"
  D+=(-v "$f:$f:ro")
done
docker run -d --runtime runc --name va-1017 --net=host --shm-size=512g \
  --ulimit memlock=-1:-1 --cap-add IPC_LOCK --privileged \
  --security-opt label=disable --security-opt seccomp=unconfined "${D[@]}" \
  -v "$P":/work -v "$P/cannbotdsl-cache":/var/cache/cannbotdsl "$IMG" sleep infinity
```

</details>

## 3. 服务化脚本 {#serving}

开启前缀缓存与 DSpark 5。最大长度 1,048,576，每步预算 4,096 tokens，每引擎最多 64 条序列。下文 C 表示客户端并发上限。

<details><summary>加载运行环境并启动 vLLM · Bash</summary>

```bash
docker exec -i va-1017 bash <<'SERVE'
set -e
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
source /usr/local/Ascend/cann/set_env.sh
if [[ -f /usr/local/Ascend/nnal/atb/set_env.sh ]]; then source /usr/local/Ascend/nnal/atb/set_env.sh; fi
export GLOO_SOCKET_IFNAME=lo VLLM_USE_V2_MODEL_RUNNER=1 VLLM_USE_FASTOKENS=1
export HCCL_OP_EXPANSION_MODE=CCU_SCHED HCCL_BUFFSIZE=1600
export HCCL_CONNECT_TIMEOUT=1200 HCCL_EXEC_TIMEOUT=3600 VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS=3000
export OMP_PROC_BIND=false OMP_NUM_THREADS=10 PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
export ASCEND_LOCAL_COMM_RES='{"version":"1.3"}' CANNBOTDSL_CACHE_DIR=/var/cache/cannbotdsl
export VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1
vllm serve /home/weights/DeepSeek-V4.1-Flash-1017 --host 0.0.0.0 --port 8000 \
  --served-model-name dsv41 --data-parallel-size 8 --tensor-parallel-size 1 --enable-expert-parallel \
  --max-model-len 1048576 --max-num-batched-tokens 4096 --enable-prefix-caching --max-num-seqs 64 \
  --gpu-memory-utilization 0.90 --block-size 128 --quantization deepseek_v4_fp8 \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' --tokenizer-mode deepseek_v41 \
  --tool-call-parser deepseek_v41 --reasoning-parser deepseek_v41 --enable-auto-tool-choice \
  --trust-remote-code --no-swa-bounded-replay --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' \
  --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
  --additional-config '{"multistream_overlap_shared_expert":true,"combine_quant_mode":4}'
SERVE
```

</details>

## 4. 测试命令 {#command}

[前缀测试工具 · 4f47a7c](https://github.com/rayn-zzz/aisbench_auto_tools_prefix/tree/4f47a7cfa45bbf6f38ade57ec05120f1e0301de6) 配合 [AISBench · 7bcb644](https://github.com/AISBench/benchmark/tree/7bcb6440da11bef020943b2af9ed7c1ac8362306) 独立源码副本。工具 `config.py` 中将 WORK_PATH 指向该副本，启动前将环境变量 `PYTHONPATH` 指向同一目录、`PREFIX_DATASET_PATH` 指向本轮空数据目录（DATASET_PATH 读取此变量），MODEL_PATH 指向同一权重，MODEL_NAME 设为 dsv41，HOST_IP / HOST_PORT 为 127.0.0.1 / 8000。每轮使用独立数据和输出目录。

```bash
C=80 RR=0.95 SEED=2026122908
python3 aisbench_test.py --input_len 131072 --output_len 2048 \
  --data_num "$((4*C))" --concurrency "$C" --request_rate "$RR" \
  --test_type stream --dataset_type prefix_cache --prefix_num 1 \
  --repeat_rate 90% --prefix_test --dp 8 --seed "$SEED" --npu_num 8
```

每轮先发 8 条前缀预热请求，各输出 1 token，不计入正式结果。正式请求数为 4C，文本回编码与聊天模板使实际输入均值略高于 131,072，输出均为 2,048 tokens。各轮重新生成输入，token ID 未逐条对齐。

## 5. 实测结果 {#bench}

**2,464 / 2,464 成功。** RR 是目标发压速率，QPS 是每秒完成请求数。HBM 命中率取正式轮八卡前缀命中 tokens / 查询 tokens，90% 仅为输入重复比例。整机吞吐按完整输入、输出及两者合计分别统计，含命中的输入 tokens。

<!-- va-results -->
