---
title: "显存与 KV 管理：PagedAttention、Prefix Cache 与混合状态"
type: guide
domain: inference
status: active
one_liner: "拆解 PagedAttention 分页映射、前缀哈希共享（CoW）、GDN 混合状态与多级 KV 卸载。"
prereq: [batching-scheduling]
related: []
sources:
  - https://arxiv.org/abs/2309.06180
  - https://arxiv.org/abs/2312.07104
version: "v0.1"
---

# 显存与 KV 管理：PagedAttention、Prefix Cache 与混合状态

在第五卷《显存占用分析》里，我们用公式算出了一个节点扣除权重后剩下的“理论 KV 池容量”。但在早期推理框架里，**哪怕池子里明明还有 200 GB 显存，实际跑出来的并发数也常常不到理论值的一半**——罪魁祸首就是**连续显存预分配带来的严重碎片**，以及**重复前缀造成的冗余存储**。

这一篇我们拆解现代推理引擎如何借鉴操作系统的虚拟内存思想，管好 HBM 里的每一块 KV Cache，并延伸到 2026 年最棘手的 **GDN/SSM 混合状态管理** 与 **多级 KV 卸载**。先看全景架构图：

```learn-diagram
sys-paged-kv
```

## 1. PagedAttention：把 KV Cache 变成操作系统的“虚拟分页内存”

### 1.1 连续分配的三大显存黑洞

如果不分页，每来一条请求就必须按 `max_model_len`（或 `max_tokens`）在 HBM 里提前切出一整块**物理连续**的张量，结果产生三类致命浪费：

1. **预留浪费（Reserved）**：为未来可能生成的 4096 个 token 提前占坑，实际模型吐了 150 个字就结束，96% 的坑白占了；
2. **内部碎片（Internal Fragmentation）**：即使动态扩容，反复 `realloc + memcpy` 既慢又产生多余缓冲；
3. **外部碎片（External Fragmentation）**：不同长度的请求进来又退出，把 HBM 切得像瑞士奶酪，总空闲空间很大却拼不出一段连续大块！

### 1.2 逻辑块 → 物理块（BlockTable）如何彻底消除碎片？

**PagedAttention（vLLM 核心基石）** 的思路与操作系统虚拟内存如出一辙：

- **固定大小的物理页（KV Block）**：启动时就把剩余 HBM 切分成成千上万个固定容量的小块（每块存 `block_size` 个 token 的 KV，常见 `16`、`32`、`64` 或昇腾/MLA 场景下的 `128`）；
- **逻辑连续、物理离散**：每个请求只需维护一张极轻的整数索引数组 **`BlockTable`**（例如 `Req A: [P2, P5, P1]`），模型逻辑上看到的依然是连续的序列 `0..S-1`，但底层物理内存可以散落在 HBM 任意空闲位置；
- **按需逐页分配**：只有当当前最后一个物理页写满 `block_size` 个 token 时，KV Cache Manager 才从空闲队列里再拨 1 个新块！
- **结果**：**外部碎片严格归零**，每条请求的内部碎片最多只有最后一个未满的块（平均仅 `block_size / 2` 个 token），显存实际利用率轻松拉升到 **96%+**！

> **Block Size 怎么选？** `block_size` 越小，内部碎片越少、Prefix 命中粒度越细；但过小会增加 `BlockTable` 长度，并在底层 Attention 内核读 KV 时打碎访存连续性（降低硬件宽向量/片上 Tiling 效率）。因此 CUDA 常见 `16 / 32`，而昇腾 NPU / MLA 后端常采用 `64 / 128` 来迎合 Cube/Vector 块搬运粒度。

## 2. Automatic Prefix Caching（APC）：链式哈希与写时复制（CoW）

现代 Agent 应用有一个极其显著的共性：**成千上万条请求共享长达数千甚至数万 token 的相同 System Prompt、工具 Schema 定义、代码库上下文或历史多轮对话前缀！**

有了 PagedAttention 的固定大小物理页，实现**跨请求零拷贝 KV 共享**就水到渠成：

### 2.1 链式区块哈希（Chained Block Hashing）

- 注意一个关键陷阱：同一段文字出现在第 10 块和出现在第 1 块，因为受之前上下文的因果 Attention 影响，生成的 KV 值是完全不同的！
- 因此，每个写满的物理块计算全局唯一键时，必须把 **「前一个块的哈希值 + 当前块内所有 token ID（及多模态/LoRA 盐值）」** 串在一起做哈希：`hash(Block_k) = H(hash(Block_{k-1}), tokens_k)`（在 SGLang 中则以 **RadixAttention 基数树** 形式显式组织前缀节点，本质同源）；
- 当新请求进来时，KV Cache Manager 逐块比对哈希：只要命中，就把对应物理页号直接填进新请求的 `BlockTable`、把该块的引用计数 **`ref_cnt += 1`**——**整段前缀 0 显存新增、0 Prefill 计算！**

### 2.2 写时复制（Copy-on-Write）与 LRU 淘汰

- **分叉安全（CoW）**：共享的前缀块都是只读的；一旦两条请求的文本在第 `k` 块出现分叉（如不同用户的提问），或者 Beam Search / 并行采样从同一前缀分出多条分支，管理器立刻分配新的私有物理块写入，绝不污染共享页；
- **优雅缓存淘汰**：当一条请求结束释放 `BlockTable` 时，对应物理块的 `ref_cnt` 减至 `0`，但**并不立刻清空内容**，而是挂入 **LRU（最近最少使用）淘汰队列**；只要 HBM 还没满，后续进来的新对话依然能热命中这些前缀；一旦有新请求需要空块，就按 LRU 顺序瞬时回收最久未用的 `ref_cnt=0` 物理块！

## 3. 2026 混合架构的新难题：GDN / SSM 线性状态如何纳入统一管理？

前面两节对纯 Attention（MHA / GQA / MLA）非常完美，但第四卷我们看到，**Qwen3.8-Flash-Next（GDN 线性 + QSA 稀疏）**、**GLM-5.3-Flash（Linear + Sparse）** 和 **HY4-Flash（MLA + SWA）** 都是**混合架构**！这给 KV 管理器带来了两个全新挑战：

1. **多形态内存池统一编排**：
   - 标准 Attention 层需要随 `S` 增长的 `O(S)` Paged Block；
   - **SWA（滑动窗口）层** 超过窗口 `W` 后的旧物理块可以**就地循环复用 / 提前释放**，不能傻傻存满 1M 长度；
   - **GDN / Mamba 线性层** 不存历史 token，而是每请求占 1 个 **`O(1)` 定长状态槽位**（如 `[n_h, d_k, d_v]`）。
   - vLLM V1 的 **`KV Cache Manager`（Hybrid Memory Allocator）** 把不同层按内存行为分组（Full Attention Group / SWA Group / Mamba-GDN Group），在统一调度器下协调分配，避免某一组先爆池导致死锁。
2. **线性状态的 Prefix Caching 与回滚困境**：
   - 线性递归状态每前进一步都会**原地覆写（In-place Update）**，不像 KV Cache 天然保留每一步的历史切片！
   - 如果想让 GDN / Mamba 混合模型也享受 Prefix Caching（或者在投机解码拒绝时回滚到上一步），系统必须在**对齐的 Block 边界（或 Checkpoints）主动对定长状态做快照副本（State Snapshot）**——这正是混合架构显存管理比纯 Transformer 复杂得多的核心原因。

## 4. 超越单机 HBM：多级 KV 存储与卸载（L1 HBM → L2 DRAM → L3 SSD/池）

随着 128K–1M 长对话与多轮 Agent 成为常态，单机 HBM 根本装不下全量活跃用户的历史 Prefix KV。现代推理系统（如 vLLM KV Connector、LMCache、Mooncake）普遍构建起**三级 KV 缓存金字塔**：

| 层级 | 存储介质 | 典型带宽 | 存放对象 | 核心工程约束 |
|---|---|---|---|---|
| **L1 热缓存** | GPU / NPU **HBM** | 1.6–8 TB/s | 正在 Decode 的活跃 KV + 最高频 System Prompt | 延迟最低，容量最贵 |
| **L2 温缓存** | 主机 **DRAM**（锁页内存） | 32–64 GB/s（PCIe） | 刚结束的多轮对话历史、被 LRU 挤出 HBM 的前缀 | 异步 PCIe DMA 换入/换出，与计算重叠 |
| **L3 冷共享池** | **分布式内存池 / NVMe SSD** | 10–50 GB/s（RDMA/NVMe） | 跨节点共享的超大知识库上下文、超长文档会话 | 打破单机容量墙，实现跨实例前缀复用 |

**何时值得从 L2/L3 换入 KV，而不是干脆重新 Prefill？**
决定权掌握在一条朴素的物理不等式手里：

```text
T_load_kv = (S · Bytes_per_tok) / BW_transfer   <   T_recompute_prefill(S)
```

- 对传统大 KV 模型（如 70B BF16 GQA，`320 KB/tok`），PCIe 读 128K（40 GB）要 ~0.8 秒，不一定比高算力卡直接重算快很多；
- 但对 **MLA / FP8 / FP4 KV** 模型（如 128K 仅需几百 MB 到几 GB），通过 PCIe 或 RDMA 换入只需**几十毫秒**，比重新 Prefill 128K 快出一个数量级——**架构层的 KV 压缩与系统层的多级 KV 卸载形成了惊人的正向飞轮！**

至此，单机维度的框架骨架、调度器与显存管理器已经完全打通。下一篇[分布式并行编排：TP/DP/PP/EP、EPLB 与通算掩盖](/learn/inference/parallel-communication)将把视野扩展到多卡多机集群，拆解超大 MoE 模型在生产线上如何协同并行与掩盖通信延迟。

## 参考与修订

- [Kwon et al., Efficient Memory Management for Large Language Model Serving with PagedAttention (SOSP 2023)](https://arxiv.org/abs/2309.06180)
- [Zheng et al., SGLang: Efficient Execution of Structured Language Model Programs (RadixAttention)](https://arxiv.org/abs/2312.07104)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：拆解 PagedAttention 分页映射、链式哈希 Prefix Caching（CoW/LRU）、GDN/SWA 混合状态管理及 HBM→DRAM→SSD 多级 KV 卸载权衡，配双主题架构图 `sys-paged-kv` |
