## 1. 950PR {#950pr}

<span id="pr-study"></span>

### 1.1 实验环境及说明 {#pr-hardware}

8 × Ascend 950PR · 84 GiB / 卡 · DeepSeek-V4.1-Flash-1214 · DP8 / EP8 / TP1

Bash 模板。设置 `MODEL_DIR` 为权重目录。八卡以标准设备名示例，额外设备、驱动及互联挂载未记录，须按本机配置填入 Bash 数组 `ASCEND_ARGS`。进入容器后执行表内服务命令。

<button class="env-copy" type="button">复制 pull 命令</button>

```bash
docker pull swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb
```

<button class="env-copy" type="button">复制 run 命令</button>

```bash
docker run -it --net=host --shm-size=256g \
  --device=/dev/davinci{0..7} "${ASCEND_ARGS[@]:?请设置本机设备与驱动挂载参数}" \
  -v "${MODEL_DIR:?请设置权重目录}:/model:ro" \
  swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222@sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb bash
```

### 1.2 实验结果 {#pr-bench}

<p><strong>建议从 2,048 预算、C128 起步。</strong>两轮整机输出 3,544.64–3,996.41 tok/s，卡均 443.08–499.55 tok/s，TPOT P90 为 40.599 和 37.249 ms。C160 是已测达标的最高并发，输出 3,801.15 tok/s，处于 C128 两轮之间。C128 的时延余量更大，吞吐最优点仍未确定。</p>

<p><strong>5,600 / 5,600 请求成功，零抢占。</strong>14 组中 13 组满足 TPOT P90 ≤ 50 ms。仅 4,096 预算 C136 超限（50.728 ms）。点击并发查看分位、配置、命令与数据索引。</p>

<!-- va-results -->

<p><strong>降低每步预算能解释多少收益？</strong>在 C128 重放 r02 时，预算从 4,096 降至 2,048，输出从 3,186.86 增至 3,996.41 tok/s（+25.4%），TPOT P90 从 46.478 降至 37.249 ms。实际命中率也上升了 0.70 个百分点。独立复测较 r02 高 11.2%，不能把全部差距归给分块。</p>

<p>每卡 KV 池从 15.22–15.23 增至 16.10–16.11 GiB。较小预算可能降低单步 Prefill 的显存峰值，尚无算子级测量确认。</p>

#### 原始数据索引 {#pr-archive}

各行展开「数据索引」可复制对应的相对路径。工作区下的 `va-dsv41-pr650e-native-20261229/<case>/` 保存正式汇总 `final-aggregate.json`、`run.sh` 与 `terminal.raw.txt`。按 `summary_ref` 和 `csv_ref` 定位原生结果。原始输出保留在实验区。

服务脚本目录按每步预算区分。

- 4096 · `va-dsv41-pr650e-fullops-20261229/`
- 2048 · `va-dsv41-pr650e-chunk2048-20261230/`
