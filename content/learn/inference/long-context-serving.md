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

### 1.2 DCP（Decode Context Parallel）：多卡并行扫 1M 历史 KV

即便 Prefill 算完了，在 Decode 阶段如果把一条 1M 请求的历史 KV 全塞在 1 张卡上，单步光读完这 1M KV 就可能卡死 TPOT。

- **DCP** 把同一条长请求的历史 KV 分散存放在 `P` 张卡的 HBM 上（每张卡只存 `1/P` 段历史 KV）；
- 每步 Decode 时，把当前极轻的新查询 `q_t` 广播给各卡，每张卡独立并行扫描本地那 `1/P` 段历史 KV，各自产出局部输出 `O_i` 和对数归一化因子 **`LSE_i`（Log-Sum-Exp）**；
- 最后只需做一次极轻量的跨卡规约（传输 `[B, H, d_h]` + `LSE` 标量），按 **Online Softmax / LSE 数学等价公式**（完整推导见[《概率基础》第 1.4 节](/learn/inference/probability)）精准合并为全局精确输出 `O`！
- **收益**：既把超长单请求的 KV 容量扩展了 `P` 倍，又把扫描历史 KV 的 HBM 带宽聚合了 `P` 倍！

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

讲完长上下文服务治理，接下来进入[系统视角量化优化：精度、显存与吞吐权衡](/learn/inference/quantization-memory)，把第二卷学过的数值精度落到真实引擎的部署选型与加载期重排上。

## 参考资料
- [Liu et al., Ring Attention with Blockwise Transformers for Near-Infinite Context](https://arxiv.org/abs/2310.01889)
- [Jacobs et al., DeepSpeed Ulysses: System Optimizations for Enabling Training Extreme Long Sequence Transformer Models](https://arxiv.org/abs/2309.14509)
- [vllm-project/vllm-ascend Context Parallel Design](https://github.com/vllm-project/vllm-ascend)
