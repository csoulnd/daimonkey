## 1. 950PR {#950pr}

<span id="pr-study"></span>

### 1.1 实验环境及说明 {#pr-hardware}

8 × Ascend 950PR，每卡 84 GiB。镜像 650E P2 · ARM64 temp-20261222。DeepSeek-V4.1-Flash-1214，DP8 / EP8 / TP1。使用 DeepGEMM Linear、DeepSelect 和 MegaMoE。

<details><summary>镜像与测试条件</summary>
<p><code>swr.cn-north-12.myhuaweicloud.com/atlas_inference/vllm-ascend:dsv4.1-650e-p2-w4a4-aot-a5-openeuler-50891361642-1-arm64-temp-20261222</code><br>RepoDigest <code>sha256:4d50bc208b7f099ad4018a6a1ff444a3602c6f4301180b911b3b853e623e8deb</code></p>
<p>服务容器使用 host 网络、256g 共享内存和 8 张 NPU，权重只读挂载至 <code>/model</code>。测试端使用独立 CPU 容器 <code>ghcr.io/aisbench/aisbench_benchmark:v3.1-20261013-master-openeuler24.03-py311-aarch64</code>，AISBench 3.1.20261013 搭配实验区本地 prefix 脚本。</p>
<p>每轮独立统计 4 × C 条正式请求，另有 8 条预热。聊天模板使实际输入约为 131,100–131,116 tokens。忽略 EOS，每条生成 2,048 tokens。90% 是设定的前缀重复比例，HBM 列为实际 token 命中率。</p></details>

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
