---
title: "长上下文推理服务：Context Parallel 与稀疏索引调度"
type: guide
domain: inference
status: active
one_liner: "拆解 PCP/DCP 上下文并行、ZigZag 切分、稀疏索引两段式调度与长短池隔离。"
prereq: [parallel-communication]
related: []
sources:

  - https://arxiv.org/abs/2310.01889
  - https://arxiv.org/abs/2309.14509
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# 长上下文推理服务：Context Parallel 与稀疏索引调度

[模型结构](/learn/inference/long-context-structure)决定要保留哪些历史，服务端还要决定放在哪里、何时读取。先区分首字等待、KV 容量和同批短请求的延迟。

本篇从推理系统编排视角，拆解解决超长上下文服务的两大核心武器：**Context Parallel（PCP / DCP）** 与 **稀疏索引两段式调度**。先看全景图：

```learn-diagram
sys-long-ctx
```

## 1. Context Parallel（CP）：把单条超长序列沿长度 `S` 切到多卡

[张量并行](/learn/inference/sharding-theory)按头切分可能遇到复制。另一种选择是沿序列长度 `S` 划分工作。下文区分 Prefill 阶段的 PCP 与 Decode 阶段的 DCP。

### 1.1 PCP（Prefill Context Parallel）：压低超长 Prompt 的 TTFT

把长度 `S` 的 Prompt 切成若干段分给 `P` 张卡并行预填充，但有一个经典的**因果掩码负载倾斜陷阱**：

- 如果简单顺序切分（GPU 0 拿前 `0..S/3`，GPU 2 拿末 `2S/3..S`），由于因果注意力里第 `i` 个 token 只需看前面 `i` 个 token，GPU 2 的 Attention 计算量竟然是 GPU 0 的 **5 倍**！
- **工程标配：ZigZag（首尾对称）负载均衡切分**——把序列切成 `2P` 段，让 GPU 0 同时拿最轻的「第 0 段」和最重的「最后一段」，GPU 1 拿「第 1 段 + 倒数第 2 段」……每张卡的三角计算量严格相等！
- **跨卡交换 K/V 的两种主流协议**：
  - **Ring Attention**：各卡组成逻辑环，边算本地 Q 与当前 K/V 块的注意力，边把下一份 K/V 沿环异步传给邻居，用计算掩盖通信；
  - **DeepSpeed-Ulysses**：进入 Attention 前做一次 `All-to-All`，把「按序列 `S` 切分」临时转成「按注意力头 `H` 切分」，算完本地标准 FlashAttention 后再 `All-to-All` 换回——通信量更低、对超长 `S` 极其友好，但受限于头数 `H` 必须能被 `CP` 整除。

### 1.2 DCP：两卡各算一半，为什么不能平均？ {#12-dcpdecode-context-parallel多卡并行扫-1m-历史-kv}

PCP 拆预填充工作，DCP 把解码要读的历史位置分给多卡。取**同一个查询、同一层、同一头**，各卡看到互不重叠的有效 KV。两卡都把局部权重归一到 1，因此仅看局部输出，已经看不出哪边的原始分数更高。

试试把 B 的每个分数都减去 ln 2。卡内相对比例没变，但 B 的指数和减半。归并时，每卡每个查询头都要带回自己的对数归一化因子 LSE，才能恢复它在全局里的份额。推导见[概率基础 §1.4](/learn/inference/probability#14-分块与跨卡-softmaxonline-softmaxlse-归约与-pcp-dcp-sp)。

**逻辑分片如何落到页上？** TP 常按头拆分，MLA 的压缩历史可能在 TP 组内重复。DCP 可沿位置重新分配这些历史。设交错粒度为 I，两卡轮转时位置 t 属于 ⌊t/I⌋ mod 2。I=1 是逐 token 交错，I 等于页长则逐页交错。若每页 128 位、历史长 129，按页切是 128 与 1，两个 rank 都可能各占一页。页尾、复制的当前片段、工作区和预留池都影响 HBM。

**读量少一半，延迟也减半吗？** 查询可能先要跨卡收集，局部输出向量和逐行 LSE 也要交换。最慢分片、链路、同步和计算重叠决定收益。配对数不能直接换算成传输字节、带宽或 TPOT。

## 2. 稀疏注意力在推理系统层的两段式调度

对于原生带稀疏索引器的 2026 新一代架构（DeepSeek `CSA2` / `DSA`、GLM `IndexShare` / `IndexPool`、Qwen `QSA`、混元 `Gated DSA + IndexCache`），推理引擎不能把它当成一个普通的 Attention 黑盒，而必须在**内存管理器与调度器层面做三项深度协同**：

1. **两段式执行编排**：
   - 第一段：轻量 Indexer 扫描全量压缩索引缓存，快速输出本步每个 token 选中的 **`Top-K` 物理页号列表**；
   - 第二段：稀疏 Attention 后端只根据这份动态页号列表，把命中的 `Top-K` 物理页搬进片上精算——无论上下文拉到 128K 还是 1M，精算阶段的 HBM 读带宽都被常数封顶；
2. **跨层索引复用（IndexShare / CSA2 Reuse）的状态透传**：
   - 索引器只在指定的 `Reindex` 层运行一次，其产出的 `Top-K` 页号张量被挂在 **`ForwardContext`** 里，后续多个 `Reuse` 层直接读取复用，既省算力又省索引显存；
3. **Indexer Cache 与主 KV 池的原子协同管理**：
   - 每个物理 Block 现在对应“主 KV 页 + 压缩索引页”两份数据；在做 PagedAttention 分配、Prefix Caching 哈希命中、LRU 淘汰以及多级 DRAM 卸载时，两份页表必须保持严格原子同步，绝不能出现“主 KV 命中但索引缓存丢失”的错位。

## 3. 线上长短请求混跑治理：防止 1M 长尾拖垮全局 SLA

假定全注意力的 KV 每个位置占 248 KiB。输入从 8192 增到 32768 个位置，缓存从 1984 MiB 增到 32768 × 248 ÷ 1024 = 7936 MiB，接近 8 GiB。调小每轮预算只改变每轮的工作量，完整输入写完后仍需保留这些 KV。

- **Token 预算严控**：开启 Chunked Prefill，强制把超长 Prompt 切成固定上限（如 `4K–8K`）的 Chunk 逐步消化，避免单步前向耗时失控；
- **长短请求分池路由（Length-Tiered Routing）**：大型生产集群通常在接入层按输入长度分流——例如 `< 32K` 走低延迟标准快车道池，`≥ 32K / 128K+` 路由到专门开启 **PCP/DCP + 大容量 DRAM/SSD Prefix 池** 的长上下文专线池，互不干扰！

### Ascend MLA 怎样归并历史分片？ {#dcp-source}

固定 VA cf80a9ee / core f990bbe3。按该版 Ascend 指南，A2/A3 的普通 MLA 在 PCP=1 时复用 TP ranks，TP 必须能被 DCP 整除。例如 TP2 + DCP2 共用两卡。独立 SFA 开启 DCP 要求 DCP=TP。**GQA/MQA 目标模型须保持 DCP=1**，草稿模型另看其自身切分。通用交错公式不代表可以任意配粒度，该版常规路径建议省略配置或与最终 KV 块大小一致。

```text
AscendMlaDCPImpl.reorg_decode_q
  ↓ 已复制完整组头则复用，否则按头收集 Q
Local Attention → 各行输出 + LSE
  ↓ DCPImplMixin._merge_dcp_attention_output
dcp_a2a_fused → 按头交换，归并各历史片
```

若走历史与当前分算的分支，先延后归并，复制的当前片只计一次。以下是简化转写，省略形状、掩码和流同步。

```python
recv = self._merge_dcp_attention_output(
    history_output, history_lse, defer_combine=True)
out = fused_dcp_lse_combine(
    recv, self.kv_lora_rank, scatter_dim=1,
    local_output=current_output, local_lse=current_lse)
```

此合并算子屏蔽非有限 LSE 及对应输出。示例只讨论至少一侧有效的情况，不能据此推断所有后端的全遮蔽行为。

<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/context_parallel.md#L47-L63">VA · 设备与后端支持表</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/docs/source/user_guide/feature_guide/context_parallel.md#L163-L206">VA · 独立 DCP 拓扑与交错</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/config/parallel.py#L640-L650">core · 交错粒度语义</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/block_table/compute_slot_mappings.py#L78-L117">VA · 位置到本地槽位</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/context_parallel/mla_cp.py#L458-L467">VA · Q 投影分片收集</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/context_parallel/common_cp.py#L169-L193">VA · 组内交换</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/attention/context_parallel/mla_cp.py#L771-L807">VA · 历史与当前分开计算</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/ops/triton/docs/fused_dcp_lse_combine.md#L6-L14">VA · 有效行与空分片处理</a></li></ul></details>

讲完长上下文服务治理，接下来进入[系统视角量化优化：精度、显存与吞吐权衡](/learn/inference/quantization-memory)，把第二卷学过的数值精度落到真实引擎的部署选型与加载期重排上。

## 参考资料
- [Liu et al., Ring Attention with Blockwise Transformers for Near-Infinite Context](https://arxiv.org/abs/2310.01889)
- [Jacobs et al., DeepSpeed Ulysses: System Optimizations for Enabling Training Extreme Long Sequence Transformer Models](https://arxiv.org/abs/2309.14509)
- [vllm-project/vllm-ascend Context Parallel Design](https://github.com/vllm-project/vllm-ascend)
