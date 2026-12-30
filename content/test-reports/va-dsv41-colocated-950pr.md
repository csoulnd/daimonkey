## 1. 950PR {#950pr}

<span id="pr-study"></span>

### 1.1 实验环境及说明 {#pr-hardware}

8 × Ascend 950PR · 84 GiB / 卡 · DeepSeek-V4.1-Flash-1214 · DP8 / EP8 / TP1

<details class="env-step" markdown="1"><summary>拉取镜像 · docker pull</summary>

<button class="env-copy" type="button">复制 pull 命令</button>

```bash
docker pull swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb
```

</details>

<details class="env-step" markdown="1"><summary>用户提供的参考容器启动方式 · docker run</summary>

保存为 `run.sh`，用 `bash run.sh 镜像引用 容器名` 执行。脚本使用特权模式、主机网络及可写主机目录，仅适用于可信隔离主机。

950PR 实测使用 256g 共享内存，权重只读挂载到 /model。按表内命令启动前，须在下方启动参数中另加 <code>-v "$MODEL_DIR:/model:ro"</code>。

<button class="env-copy" type="button">复制 run 命令</button>

```bash
set -eu
if [ "$#" -ne 2 ]; then echo "用法: bash $0 IMAGE_ID NAME" >&2; exit 2; fi
IMAGE_ID=$1
NAME=$2
docker run -u root -it -d --name "${NAME}" --net=host --privileged=true --shm-size 512G \
  --device=/dev/davinci_manager --device=/dev/hisi_hdc --device=/dev/ummu --device=/dev/uburma \
  --device=/dev/davinci0 --device=/dev/davinci1 --device=/dev/davinci2 --device=/dev/davinci3 \
  --device=/dev/davinci4 --device=/dev/davinci5 --device=/dev/davinci6 --device=/dev/davinci7 \
  -v /usr/bin/urma_admin:/usr/bin/urma_admin -v /lib/route.conf:/lib/route.conf \
  -v /root/host:/root/host -v /usr/local/sbin/npu-smi:/usr/local/sbin/npu-smi \
  -v /usr/local/sbin:/usr/local/sbin -v /usr/local/dcmi:/usr/local/dcmi \
  -v /var/log/npu/:/usr/slog -v /mnt:/mnt -v /usr/lib64:/usr/lib64 -v /lib64:/lib64 \
  -v /etc/hccn.conf:/etc/hccn.conf -v /etc/hccl_rootinfo.json:/etc/hccl_rootinfo.json \
  -v /usr/local/bin/npu-smi:/usr/local/bin/npu-smi -v /home/:/home/ -v /etc/hixlep:/etc/hixlep \
  -v /usr/local/Ascend/driver:/usr/local/Ascend/driver -w /home "${IMAGE_ID}" bash
```

</details>

<details class="env-step" markdown="1"><summary>当前最优服务化配置 · 2,048 tokens/步 · C128</summary>

按已测时延余量推荐 C128，未确定全局最优。C160 是已测达标的最高并发。在已挂载 /model 的容器内执行。

<button class="env-copy" type="button">复制启动命令</button>

<!-- recommended-pr -->

</details>

### 1.2 实验结果 {#pr-bench}

<!-- va-results -->

<p><strong>建议从 2,048 预算、C128 起步。</strong>两轮整机输出 3,544.64–3,996.41 tok/s，卡均 443.08–499.55 tok/s，TPOT P90 为 40.599 和 37.249 ms。C160 是已测达标的最高并发，输出 3,801.15 tok/s，处于 C128 两轮之间。C128 的时延余量更大，吞吐最优点仍未确定。</p>

<p><strong>5,600 / 5,600 请求成功，零抢占。</strong>14 组中 13 组满足 TPOT P90 ≤ 50 ms。仅 4,096 预算 C136 超限（50.728 ms）。</p>

<p><strong>降低每步预算能解释多少收益？</strong>在 C128 重放 r02 时，预算从 4,096 降至 2,048，输出从 3,186.86 增至 3,996.41 tok/s（+25.4%），TPOT P90 从 46.478 降至 37.249 ms。实际命中率也上升了 0.70 个百分点。独立复测较 r02 高 11.2%，不能把全部差距归给分块。</p>

<p>每卡 KV 池从 15.22–15.23 增至 16.10–16.11 GiB。较小预算可能降低单步 Prefill 的显存峰值，尚无算子级测量确认。</p>

#### 原始数据索引 {#pr-archive}

各行展开「数据索引」可复制对应的相对路径。工作区下的 `va-dsv41-pr650e-native-20261229/<case>/` 保存正式汇总 `final-aggregate.json`、`run.sh` 与 `terminal.raw.txt`。按 `summary_ref` 和 `csv_ref` 定位原生结果。原始输出保留在实验区。

服务脚本目录按每步预算区分。

- 4096 · `va-dsv41-pr650e-fullops-20261229/`
- 2048 · `va-dsv41-pr650e-chunk2048-20261230/`
