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
vllm serve /home/weights/DeepSeek-V4.1-Flash-1017 --host localhost --port 8000 \
  --served-model-name dsv41 --data-parallel-size 8 --tensor-parallel-size 1 --enable-expert-parallel \
  --max-model-len 1048576 --max-num-batched-tokens 4096 --enable-prefix-caching --max-num-seqs 64 \
  --gpu-memory-utilization 0.90 --block-size 128 --quantization deepseek_v4_fp8 \
  --engram-config '{"cpu_offload":true,"dp_shared_memory":true}' --tokenizer-mode deepseek_v41 \
  --tool-call-parser deepseek_v41 --reasoning-parser deepseek_v41 --enable-auto-tool-choice \
  --trust-remote-code --no-swa-bounded-replay --compilation-config '{"cudagraph_mode":"FULL_DECODE_ONLY"}' \
  --speculative-config '{"method":"dspark","num_speculative_tokens":5}' \
{% if combined %}  --linear-backend deep_gemm --sparse-indexer-topk-backend deep_select \
  --kernel-config '{"moe_backend":"deep_gemm_mega_moe"}' \
{% endif %}  --additional-config '{"multistream_overlap_shared_expert":{{ "false" if combined else "true" }},"combine_quant_mode":4}'
SERVE
