---
title: "多卡切分与资源分析：TP、PP、DP、EP 的显存、算力与通信账"
type: guide
domain: inference
status: active
one_liner: "从显存、带宽、时延与通信量四维，理论对比 DP、TP、PP、EP 多卡切分策略。"
prereq: [kv-cache-basics]
related: []
sources:
  - https://arxiv.org/abs/1909.08053
  - https://jax-ml.github.io/scaling-book/inference/
version: "v0.1"
---

# 多卡切分与资源分析：TP、PP、DP、EP 的显存、算力与通信账

前两篇我们站在单卡（或逻辑单池）算清了时间账与空间账。但在真实部署里，只要出现以下两种情况之一，就必须引入**多卡切分（Sharding / Parallelism）**：

1. **装不下（显存容量瓶颈）**：例如 `GLM-5.3`（753B）、`DeepSeek-V4-Pro`（1.6T），单卡 80GB/141GB HBM 根本放不下静态权重；
2. **跑不快（算力或 HBM 带宽瓶颈）**：即使模型单卡勉强能放下（如 32B/70B），单卡的 3.35 TB/s 带宽或 TFLOPS 无法满足业务要求的严格 TTFT / TPOT 时延红线。

多卡切分本质上是一笔**资源置换交易**：你用**切分某个维度**换取了单卡显存下降、带宽聚合或吞吐扩张，但必然要付出对应的**集合通信（Collective Communication）或流水线气泡代价**。本篇只做理论层面的资源与通信账分析（具体的通信计算重叠算子、DeepEP 与 NCCL/HCCL 工程调优留到第七卷《并行与通信》）。

先看四种核心切分策略的全景对照图：

```learn-diagram
theory-sharding-svg
```

## 1. 四种核心切分策略：切什么、省什么、花什么？

### 1.1 DP（Data Parallelism，数据并行）：切请求，零推理通信

- **切分方式**：每张卡（或每个实例）保存一份**完整模型权重**，把到来的并发请求 `Batch` 拆开分给不同副本独立处理；
- **资源收益**：不减少单卡权重显存，也不能降低单个请求的 TTFT / TPOT；但系统总 KV 池容量和**系统总吞吐近乎线性扩展 `N` 倍**；
- **通信代价与互联要求**：推理前向过程**零卡间通信**（仅有前端网关分发请求），对卡间互联带宽零要求，普通跨机以太网即可水平扩容。

### 1.2 TP（Tensor Parallelism，张量并行）：切层内矩阵与注意力头，专攻低时延

- **切分方式**：按 Megatron 经典的**列切 + 行切**把同一层内的权重矩阵拆到 `N` 张卡上——Attention 按头数拆 `W_Q/W_K/W_V`（列切）与 `W_O`（行切），FFN 先列切 `W_gate/W_up` 再行切 `W_down`；
- **资源收益**：
  - 可均分且不复制的权重和 KV 各降为 `1/N`。GQA 的 KV 头不够分时，某些实现会复制。
  - 多卡可以并行读取本地权重，但能否缩短单请求时延，还要扣除同步与负载不均的代价。
- **通信代价**以常见行并行输出为例，若每层分别在 Attention 和 FFN 输出处做一次 AllReduce，共 `2L` 次。其他布局和融合方式会改变次数。
- **单卡 Ring AllReduce 理论流量公式**（批次 token 数 `T`，隐藏维 `D`，激活精度 `b` 字节）：

```math
\text{Bytes}_{\text{AR\_per\_rank}} = 2 \cdot \frac{N - 1}{N} \cdot T \cdot D \cdot b
```

其中 `N` 为张量并行卡数（TP size），`T` 为批次 token 数，`D` 为隐藏维度，`b` 为激活单元素字节数。

用一组教学参数复算，`TP=8, L=80, D=8192, BF16`。上式只计每个 rank 的发送量，假设各次通信串行。

- **Decode** 单行输入 `8192 × 2 = 16 KiB`，环上发送 `16 × 1.75 = 28 KiB`。若每次启动 10 μs，160 次仅启动就需 1.6 ms。
- **Prefill** 的 4096 行共 64 MiB，每次发送 112 MiB。160 次共 `17920 MiB = 17.5 GiB`。按有效单向带宽 450 或 50 GB/s（十进制），纯传输分别约 41.8 或 375.8 ms。
- **以 M2.5 为例**，[TP=8 和 16 的对照](/learn/inference/parallel-communication#tp-case)展示了 KV 复制的边界。比较每卡驻留量时，别把这里的发送量也加进去。

### 1.3 PP（Pipeline Parallelism，流水线并行）：按层切分，专攻跨机装超大模型

- **切分方式**：把 `L` 层 Transformer 切成 `N` 段（Stage），每张卡/每个节点只负责连续的 `L/N` 层；
- **资源收益**：单卡权重和 KV 均分 `1/N`，轻松把跨节点才能装下的超大模型放进集群；
- **代价与局限**：
  - 单个请求必须**依次串行**流过 Stage 0 → Stage 1 → … → Stage N-1，因此 **PP 无法降低单请求的 TTFT 或 TPOT**（反而因跨段转发略微增加延迟）；
  - 若请求太少，其余 Stage 会处于空闲等待，形成**流水线气泡（Bubble）**，必须靠持续流入的 Micro-batch 填满流水才能换取高吞吐；
- **通信代价与互联要求**：相邻 Stage 之间只需做**点对点（P2P）激活传递**，每次仅传 1 份 `[T, D]` 激活张量，总通信量比 TP 少一个数量级——非常契合跨节点相对低带宽的网络。

### 1.4 EP（Expert Parallelism，专家并行）：MoE 专属，按专家切分

- **切分方式**：面向 `GLM-5.3 / DeepSeek-V4 / Qwen3.8-Next / HY4 / MiniMax-M3` 这类大规模 MoE，把 `E` 个路由专家均匀分布到 `N` 张卡上（每卡只存 `E/N` 个专家）；
- **资源收益**：
  - 完美均分最吃显存的庞大专家总参（降为 `1/N`）；
  - 相比对细粒度小专家强行做 TP（会把本来就很窄的单个专家矩阵切得太碎、矩阵核吃不饱），**EP 保留了每个专家完整的矩阵维度**，计算效率高得多；
- **通信代价与瓶颈**：每层 MoE 前后各需 1 次 **`All-to-All`**（`Dispatch` 把 token 发往命中专家所在卡，`Combine` 把结果收回原卡），通信量与路由 `Top-k` 成正比；同时高度敏感于**路由热点不均**——只要某张卡上的热门专家收到了远超平均数的 token，全网所有卡都得等它算完才能 `Combine`！
- **互联要求**：中高到极高（机内 NVLink / HCCS 或高带宽跨机 IB / RoCE RDMA）。

> 补充：**CP（Context Parallelism，上下文并行）** 是面向 128K–1M 超长 Prompt 的补充切分维度——把单条超长序列沿长度 `S` 切到多卡共同做 Prefill，避免单卡激活爆炸和超长 TTFT（跨卡传递 K/V 块，具体 Ring / Ulysses 实现留到第七卷《长上下文推理》）。

## 2. 一张表总结：切分策略 ➔ 硬件资源账本

| 切分策略 | 切分维度 | 单卡权重 | 单卡 KV | 单请求时延（TTFT/TPOT） | 系统总吞吐 | 集合通信原语 | 匹配的硬件互联层 |
|---|---|---|---|---|---|---|---|
| **DP** | 请求 Batch | `1×`（不省） | 总池 `N×` | 不变 | **近线性 `N×`** | 无（仅路由） | 跨机普通网络 |
| **TP** | 层内矩阵 / 头 | 可均分部分 `1/N` | 按头均分或复制 | 取决于计算与同步 | 随负载而变 | 示例每层 2 次 AllReduce | 优先高速互联 |
| **PP** | 模型层数 `L` | **`1/N`** | **`1/N`** | 略增（串行+转发） | 需 Micro-batch 填满 | 段间 **P2P Send/Recv** | 跨机以太网 / IB |
| **EP** | MoE 专家数 `E` | 专家 **`1/N`** | 不切（常配 DP/TP） | 视通信与热点而定 | **大幅提升**（MoE） | 每层 **2×All-to-All** | **NVLink/HCCS 或高带宽 RDMA** |

## 3. 生产级混合切分的直觉选型法则

把本卷四篇的理论串起来，面对任意一台或多台集群，选切分方案只需要按顺序问三个问题：

1. **先算显存账（第三篇）**：单卡能装下权重 + 目标并发 KV 吗？装不下就必须切权重（Dense 优先机内 `TP`，跨机补 `PP`；MoE 优先 `EP`）；
2. **再算时延红线（第二篇）**：装得下但单卡 Decode TPOT / Prefill TTFT 超标吗？超标就在机内高带宽域开 **`TP`** 聚合 HBM 带宽与算力；
3. **最后扩总吞吐**：满足单请求时延红线后，剩下的卡全开 **`DP`**（对超大 MoE 常在 Attention 侧走 `DP` 省 KV 同步、在 MoE 侧走大 `EP` 摊平专家显存），实现吞吐线性扩展。

## 4. 为什么 Column 切权重的行，Row 却要把结果相加？ {#va-tp}

先看一个 token。设 TP=2，输入 X = [1, 2]，串联两层无偏置 Linear，中间省略激活。**Column 和 Row 按数学式 X·W 的 W 命名**，而 PyTorch 的 Linear 计算 X·Aᵀ。普通未量化 checkpoint 里的 A 按 [out, in] 存放，两个轴正好反过来。

**加载时切哪一维？** [core 的参数定义](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/layers/linear.py#L192-L207) 标记 output_dim=0、input_dim=1。从完整权重加载时，第 r 个 rank 在相应轴从 r × 分片宽度开始取一段。[Column](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/layers/linear.py#L600-L642) 切输出轴，[Row](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/layers/linear.py#L1841-L1890) 切输入轴。若方法选中 weight_loader_v2，切片由参数对象的 [load_column_parallel_weight](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/parameter.py#L137-L146) 或 [load_row_parallel_weight](https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/model_executor/parameter.py#L208-L220) 完成。

| 本地计算 | rank 0 | rank 1 |
|---|---|---|
| Column 从 [4,2] 取两行 | [1,0]、[0,1] | [1,1]、[2,0] |
| 同一 X 乘本地权重的转置 | [1,2] | [3,2] |
| Row 从 [2,4] 取两列 | 两行分别为 [1,0]、[0,1] | 两行分别为 [2,0]、[0,3] |
| 用各自的中间结果做点积 | [1,2] | [6,6] |

Column 两卡分别持有前两个和后两个特征。设置 `gather_output=False`，下一层 `input_is_parallel=True` 就能直接接住。Row 两卡算的却是**同一对输出坐标的部分和**，所以 `reduce_results=True` 时 AllReduce 得到 [7,8]。只验第一项也能看出区别，1×1 + 2×0 + 3×2 + 2×0 = 7。

**昇腾实现还会在哪里通信？** 普通张量没有命中 custom_op 时，[AscendColumn](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/linear.py#L585-L595) 和 [AscendRow](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/linear.py#L428-L439) 回到上游前向，本地未量化乘法走 [unquantized_gemm](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/linear.py#L154-L167)。另看[非 MoE 的 MLP TP 分派](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/linear_op.py#L479-L492)，命中专用 gate_up_proj / down_proj 时，[前者先 AllGather，后者做 ReduceScatter](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/linear_op.py#L338-L375)。对二维激活 [token, hidden]，这里聚散的是第 0 维 token，与拼接输出特征的 gather_output 不同。上表只演示普通分片，不能从量化打包后的物理形状反推切轴。

[源码配套版本 · VA cf80a9ee 与 core f990bbe3](https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/.github/vllm-main-verified.commit)

到这里，第五卷《推理理论分析》全部收官——我们用纯粹的物理与数学模型算清了**阶段资源、Roofline 算力带宽、显存状态与多卡切分**四笔硬账。下一卷[推理系统与优化：系统加速地图与 vLLM V1 全景](/learn/inference/system-intro)将正式进入真实推理引擎，看调度器、PagedAttention、EPLB/TBO、量化、投机解码与 Piecewise 图执行如何把这些理论上限榨成真实线上吞吐！

## 参考资料
流量按上文 Ring AllReduce 公式估算，未计协议开销、竞争或重叠。可对照[通信算子中的归约输入](/learn/inference/comm-and-sampling-ops#operator-case)。

- [Shoeybi et al., Megatron-LM: Training Multi-Billion Parameter Language Models Using Model Parallelism](https://arxiv.org/abs/1909.08053)
- [Austin et al., How to Scale Your Model: Parallelism & Inference](https://jax-ml.github.io/scaling-book/inference/)
