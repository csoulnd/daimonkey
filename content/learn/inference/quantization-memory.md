---
title: "系统视角量化优化：精度、显存与吞吐权衡"
type: guide
domain: inference
status: active
one_liner: "从离线准备、加载期 Marlin/NZ 重排到线上选型，权衡量化对精度、显存与吞吐的影响。"
prereq: [long-context-serving]
related: []
sources:

  - https://docs.vllm.ai/en/latest/features/quantization/
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 系统视角量化优化：精度、显存与吞吐权衡

同一模型换成 INT4，权重文件小了，为什么首字延迟还可能上升？要分开看存储的字节、加载时的转换，以及每轮前向真正执行的算子。

本篇站在**推理系统与引擎视角**（底层矩阵乘核留到第七卷），完整打通量化的“离线准备 → 加载重排 → 线上选型”全链路。先看全景图：

```learn-diagram
sys-quant-system
```

## 1. 为什么量化不是“把权重存小一点”那么简单？

### 1.1 哪些层保留高精度？ {#11-敏感层白名单回退高精度}

先查 checkpoint 的量化描述和每层实际选中的方法。Embedding、LM Head、MoE Router 或归一化层是否保留高精度取决于模型和量化方案。例如 Router 的两个候选分数很接近时，小误差就可能改变专家选择。可先比较路由结果，再验证任务精度。

### 1.2 权重什么时候改变布局？ {#12-加载期一次性权重重排process_weights_after_loading}

| 阶段 | 以 VA 的 W8A8_DYNAMIC Linear 为例 |
|---|---|
| 读 checkpoint | 按量化描述加载 INT8 权重和通道 scale。文件格式本身不决定 NPU 内部布局。 |
| 加载后处理 | process_weights_after_loading 将权重从 [N,K] 转置并连续化为 [K,N]，再交给 maybe_trans_nz 判断是否转换物理存储格式。 |
| 每轮前向 | 复用处理后的权重。本例还要为激活取得逐 token scale，并在矩阵乘输出中恢复尺度。 |

**转置和 NZ 可以分开验证。** 固定 VA cf80a9ee，普通二维矩阵只要 K 或 N 为 1，布局检查就跳过 NZ。对其他可转换的 INT8 权重，先看硬件是否强制 NZ，否则看 weight_nz_mode，设为 0 时不转。没有执行 NZ 转换的权重仍可完成前面的逻辑转置。

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/utils.py#L542-L575">布局判定</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/utils.py#L629-L643">转换入口</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/methods/w8a8/w8a8_dynamic.py#L116-L167">权重后处理与前向</a></li></ul></details>

### 1.3 哪些开销会随请求重复？ {#13-在线动态量化的零额外访存红线}

权重预打包可以把固定格式转换移到加载期。在线解包、反量化或中间张量搬运是否仍发生，要看实际内核。普通 BF16 输入在[本篇 W8A8 算例](#va-w8a8)中会调用动态量化。若上游已提供匹配的量化激活，可以复用。比较 RMSNorm 与量化融合前后，应检查中间 BF16 张量是否仍写回并重新读入。

## 2. 为什么大并发下 `W4A16` 有时候反而比 `FP8 / W8A8` 慢？

<div id="quant-compare"><strong>相同的矩阵形状，先判断时间花在搬权重还是做计算。</strong></div>

- **权重读取占主导。** 以 4096 × 4096 为例，只算紧凑权重，BF16、INT8、INT4 分别占 32、16、8 MiB。W4A16 读得更少，但还要计入 scale、对齐与解包。若时间主要花在读 KV，压缩权重能省下的时间就很有限。
- **算术占主导。** 一批 token 可以复用同一份权重。某些 W4A16 内核先解包再做半精度计算，W8A8 若能利用低精度矩阵单元，可能更快。实际结果还受形状、算子覆盖、激活量化和设备利用率影响。

**用首字时间反推上限。** 假设 TTFT 为 100 ms，其中关键路径上的矩阵乘占 40 ms。即使这部分实测快一倍，其他部分不变，也只降到 60 + 20 = 80 ms。若另有 8 ms 未被遮蔽的量化开销，则为 88 ms。这里的加速是假设，硬件峰值不能直接代入。整场吞吐还需按相同到达负载、输入输出长度、成功数和总耗时另测。

## 3. 生产级量化方案三维选型指南

| 方案 | 相对 16 位的理论载荷 | 需要核对的执行条件 | 精度检查 |
|---|---|---|---|
| FP8 | 权重 1/2 | 矩阵核支持、块缩放 | 范围和饱和 |
| INT8 W8A8_DYNAMIC | 权重 1/2 | 激活量化与逐行缩放 | 离群值 |
| W4A16 | 权重 1/4 | 打包、解包、反量化 | 分组与校准误差 |
| FP4 或 W4A8 | 权重 1/4 | 区分原生计算和转换路径 | 数学与代码任务 |
| KV C8 / C4 | KV 元素 1/2 或 1/4 | 后端读写格式支持 | 长文检索 |

### KV 改用 FP8，为什么整卡显存不会减半？ {#operator-case}

以 62 层、8 个 KV 头、头维 128 为例，TP=4 均分 KV 头。8192 个输入位置共 2 × 62 × 8 × 128 × 8192 个元素。固定权重、负载和缓存初态，关闭投机，只将每元素 2 B 的 BF16 换成 1 B 的 FP8，记录缩放方案。

仅算已写入的 prompt 数据，逻辑总量从 1984 降到 992 MiB，每 rank 从 496 降到 248 MiB，未计 scale 和页管理。减半的是 KV 元素占用，权重不变，缩放因子还会占用空间。反量化也有开销，因此要对照 TTFT、TPOT、输出吞吐和失败数。固定输入先做[跨页精度检查](/learn/inference/accuracy-eval-methods#execution-case)，再查长文检索和任务得分。

## 4. 两行 INT8 完全相同，为什么输出差一倍？ {#va-w8a8}

只跟踪一个普通 Linear。设输入 X 为 [M,K] 的 BF16 张量，M 个 token 各有 K 个特征，输出 N 个通道。沿昇腾的 `W8A8_DYNAMIC` 路径看，**权重的比例尺跟着输出通道走，激活的比例尺跟着 token 走**。

1. **加载权重。** [ModelSlim 按层选择方案](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/configs/modelslim_config.py#L961-L985)，由 [AscendLinearMethod](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/method_adapters.py#L203-L234) 调用具体实现。[动态 Linear](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/methods/w8a8/w8a8_dynamic.py#L72-L104) 为 checkpoint 准备 INT8 权重 [N,K] 和 weight_scale [N,1]。[加载后处理](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/methods/w8a8/w8a8_dynamic.py#L160-L167) 把权重转置并连续化为 [K,N]，按条件转 NZ 存储，scale 展平为 [N]。
2. **量化本轮输入。** [apply](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/quantization/methods/w8a8/w8a8_dynamic.py#L116-L153) 对普通 X 调用 `torch_npu.npu_dynamic_quant`，产生 INT8 的 Qx 和每个 token 的 pertoken_scale。若传入已经准备好或匹配的量化激活，可以复用数据和比例尺。
3. **矩阵乘并恢复尺度。** `torch_npu.npu_quant_matmul` 同时接收两组 scale。本例指定输出类型为输入的 BF16，得到 [M,N]。假设对称量化、无偏置，每个输出近似等于整数点积乘以对应的两把比例尺。

**手算一个 2×2 例子。** 两行 Qx 都是 [127, −64]。两个输出通道的量化权重分别为 [2,1] 和 [0,−1]，所以整数点积都是 [190,64]。先用通道 scale [1/2, 1/4] 得到 [95,16]，再逐行恢复。

| token | 激活 scale | BF16 输出 |
|---|---|---|
| A | 1/64 | [1.484375, 0.25] |
| B | 1/32 | [2.96875, 0.5] |

如果两个输出也完全相同，先检查是否把一行的 scale 广播给了整批。静态激活量化通常使用预先标定的尺度，权重单独量化的 W4A16 则保留 16 位激活。这个例子只核对缩放关系，省略内核对齐和舍入细节，不能据此推算端到端加速比。

[源码配套版本 · VA cf80a9ee 与 core f990bbe3](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit)

除了用量化把每次搬运的权重变小，还有另一条截然不同的思路可以突破 Decode 带宽墙：**既然权重读一次的耗时省不掉，能不能读一次权重就同时吐出好几个 token？** 这正是下一篇[投机解码系统机制：Draft/MTP/Eagle 与验证回滚](/learn/inference/speculative-decoding)要讲的魔法。

## 参考资料
- [vLLM Quantization Documentation](https://docs.vllm.ai/en/latest/features/quantization/)
- [vllm-project/vllm-ascend Quantization Support](https://github.com/vllm-project/vllm-ascend)
