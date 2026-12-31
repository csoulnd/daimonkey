## 2. 950DT · P780 历史基线 {#950dt}

### 2.1 实验环境及说明 {#hardware}

8 × Ascend 950DT · 96 GiB / 卡 · DeepSeek-V4.1-Flash-1017 · DP8 / EP8 / TP1

<span id="container"></span>
<details class="env-step" markdown="1"><summary>拉取镜像 · docker pull</summary>

<button class="env-copy" type="button">复制 pull 命令</button>

```bash
docker pull swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb
```

</details>

<details class="env-step" markdown="1"><summary>用户提供的参考容器启动方式 · docker run</summary>

保存为 `run.sh`，用 `bash run.sh 镜像引用 容器名` 执行。脚本使用特权模式、主机网络及可写主机目录，仅适用于可信隔离主机。

950DT 实测也使用 512g，设备与挂载清单有差异。表内命令使用容器名 va-1017，需确保权重和缓存路径可用。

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

<details class="env-step" markdown="1"><summary>已测服务化配置 · 联合算子 · C96</summary>

C96 为当前闭环已测达标点中输出吞吐最高的一组。在宿主机执行，容器名为 va-1017。

<button class="env-copy" type="button">复制启动命令</button>

<!-- recommended-dt -->

</details>

### 2.2 实验结果 {#bench}

<span id="serving"></span><span id="command"></span><span id="evidence"></span><span id="ops-measurements"></span>

<!-- va-results -->
