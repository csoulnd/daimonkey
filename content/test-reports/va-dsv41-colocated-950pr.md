## 实验进展与计划 {#device-progress}

- **[950PR](#950pr) · 已测 12 组。** 已完成基础并发摸测、同环境算子 [Profiling](#profiling) 和优化方案分析。UB / UDMA 异常影响了 [PP2 对照](#profile-pp2)的判断，待通信稳定后再评估切分收益。
- **[950DT-P780](#950dt) · 已测 4 组。** 已有混部基线，按设备排期开展单变量验证。P780 为机型标记，历史混部各轮未单独核实功耗。
- <span id="dt-p900"></span>**950DT-P900 · 待设备。** 尚未分配设备，暂无实测。到位后先核对硬件、镜像和权重，再按相同条件摸测并发，建立独立基线后调优。

**统一测试口径。** 使用 AISBench，128K 输入、2K 输出、前缀重复 90%，另记实际 HBM 命中率。各机型按相同并发档位 C 测试，每档 4 × C 条正式请求，TPOT P90 ≤ 50 ms 为达标线。[待验证方案](#profile-plan)分别与本机型基线对照，跨型号差异不直接归因于硬件。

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

<p><strong>推荐 2,048 预算、C128。</strong>整机输出 3,544.64 tok/s，单卡 443.08 tok/s，TPOT P90 为 40.599 ms。C160 是已测达标的最高并发，整机输出 3,801.15 tok/s，TPOT P90 为 47.182 ms，时延余量更小。</p>

<p>每个预算和并发组合只展示最后一次有效结果。12 组共 4,576 条请求全部成功，无抢占。仅 4,096 预算 C136 的 TPOT P90 超过 50 ms（50.728 ms）。</p>

<p>C128 下，预算从 4,096 降至 2,048，整机输出提升 11.2%，TPOT P90 从 46.478 降至 40.599 ms。两轮输入独立生成，不能把差异全部归于分块。</p>

<p>每卡 KV 池从 15.22–15.23 增至 16.10–16.11 GiB。较小预算可能降低单步 Prefill 的显存峰值，尚无算子级测量确认。</p>
