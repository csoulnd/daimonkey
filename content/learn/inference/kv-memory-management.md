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

即使空闲显存总量足够，分散的小块能否接住下一条长请求？

这一篇我们拆解现代推理引擎如何借鉴操作系统的虚拟内存思想，管好 HBM 里的每一块 KV Cache，并延伸到 2026 年最棘手的 **GDN/SSM 混合状态管理** 与 **多级 KV 卸载**。先看全景架构图：

```learn-diagram
sys-paged-kv
```

## 1. PagedAttention：把 KV Cache 变成操作系统的“虚拟分页内存”

### 1.1 连续分配的三大显存黑洞

考虑一种简单策略，按请求长度上限预留连续空间。这里有三笔需要分清的成本。

1. **预留浪费（Reserved）**：为未来可能生成的 4096 个 token 提前占坑，实际模型吐了 150 个字就结束，96% 的坑白占了；
2. **内部碎片**来自分配粒度对齐，已分配的空间里有一部分没存数据。动态扩容还可能需要搬移数据。
3. **外部碎片**指空闲空间合计足够，却找不到足够长的连续区域。

### 1.2 逻辑块 → 物理块（BlockTable）如何利用分散空间？

**PagedAttention（vLLM 核心基石）** 的思路与操作系统虚拟内存如出一辙：

- **固定大小的物理页（KV Block）**：启动时就把剩余 HBM 切分成成千上万个固定容量的小块（每块存 `block_size` 个 token 的 KV，常见 `16`、`32`、`64` 或昇腾/MLA 场景下的 `128`）；
- **逻辑连续、物理离散**：每个请求只需维护一张极轻的整数索引数组 **`BlockTable`**（例如 `Req A: [P2, P5, P1]`），模型逻辑上看到的依然是连续的序列 `0..S-1`，但底层物理内存可以散落在 HBM 任意空闲位置；
- **按需分配**时，新增 token 只需拿到足够的空闲页。调度器也可以提前预留。
- **代价**在尾页。等大页池内无需寻找连续大块。对长度 `S`、页长 `P` 的独立序列，紧凑分配时空槽数为 `⌈S/P⌉ × P − S`，小于一页。利用率还取决于长度分布、预留和缓存策略。

> **Block Size 怎么选？** `block_size` 越小，内部碎片越少、Prefix 命中粒度越细；但过小会增加 `BlockTable` 长度，并在底层 Attention 内核读 KV 时打碎访存连续性（降低硬件宽向量/片上 Tiling 效率）。因此 CUDA 常见 `16 / 32`，而昇腾 NPU / MLA 后端常采用 `64 / 128` 来迎合 Cube/Vector 块搬运粒度。

## 2. Automatic Prefix Caching（APC）：链式哈希与写时复制（CoW）

现代 Agent 应用有一个极其显著的共性：**成千上万条请求共享长达数千甚至数万 token 的相同 System Prompt、工具 Schema 定义、代码库上下文或历史多轮对话前缀！**

有了 PagedAttention 的固定大小物理页，实现**跨请求零拷贝 KV 共享**就水到渠成：

### 2.1 链式区块哈希（Chained Block Hashing）

- 相同 token 出现在不同上文之后，KV 可能不同。查找要覆盖此前的整个前缀。
- 以整页匹配为例，键可包含父页哈希、当前页的 token ID 和必要的隔离信息（如适配器标识、缓存盐）。模型、位置与缓存格式也要兼容。
- 命中仍驻留的完整前缀页时，块表可以指向同一物理页，增加引用计数，省去相应前缀的重复计算。

### 2.2 写时复制（Copy-on-Write）与 LRU 淘汰

- **分叉写入**时，若共享页已满，直接另取新页。只有共享的未满页需要独立修改时，才涉及先复制后写入。
- **回收**时，释放引用使计数下降。计数归零的缓存页可暂留供复用，空间不足时再按 LRU 等策略淘汰。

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

活跃 KV 和可复用前缀争用 HBM 时，可以把低频前缀卸载到主机或外部池。下表列举带宽量级，判断是否值得换入要用有效带宽。

| 层级 | 存储介质 | 典型带宽 | 存放对象 | 核心工程约束 |
|---|---|---|---|---|
| **L1 热缓存** | GPU / NPU **HBM** | 1.6–8 TB/s | 正在 Decode 的活跃 KV + 最高频 System Prompt | 延迟最低，容量最贵 |
| **L2 温缓存** | 主机 **DRAM**（锁页内存） | 32–64 GB/s（PCIe） | 刚结束的多轮对话历史、被 LRU 挤出 HBM 的前缀 | 异步 PCIe DMA 换入/换出，与计算重叠 |
| **L3 冷共享池** | **分布式内存池 / NVMe SSD** | 10–50 GB/s（RDMA/NVMe） | 跨节点共享的超大知识库上下文、超长文档会话 | 打破单机容量墙，实现跨实例前缀复用 |

**何时值得从 L2/L3 换入 KV，而不是干脆重新 Prefill？**
先假设传输与计算不重叠，比较同一前缀在关键路径上的增量耗时。

```math
T_{\text{load}} = T_{\text{extra}} + \frac{S \cdot \text{Bytes}_{\text{per\_tok}}}{\text{BW}_{\text{transfer}}} < T_{\text{recompute}}(S)
```

`S` 只计可复用的 token，额外时间包括查找、排队和格式转换。若存在重叠，只比较无法隐藏的部分。

### 前缀相同的 4100 个 token，为什么只复用了 4096 个？ {#request-case}

假设每个位置占 248 KiB，每页放 16 个位置，即 3.875 MiB。两条请求同时驻留，各有 8319 个位置，各占 520 页，尾页各空一格。假定模型、前缀和位置编码等缓存条件均匹配。

只复用整页时，`4100 = 256 × 16 + 4`。末尾 4 个相同 token 随各自的后续内容另算。物理页数从 1040 降到 `2 × 520 − 256 = 784`，即从 4030 降到 3038 MiB。

### 为什么池有命中，TTFT 仍可能升高？ {#pool-hit}

上例的 992 MiB 若以 31 GiB/s 换入，另加 5 ms，串行耗时为 36.25 ms。实际影响首个 token 用时（TTFT）的，是有多少等待落在关键路径上。

单独做一次带宽实验。固定请求和初始本地缓存，假设缺少的 **1 GiB** KV 关池时重算要 80 ms，开池时都能成功读回。查询与同步共 20 ms，另有 30 ms 可与两种方案共有的其他工作重叠。其余条件相同，只改变有效带宽。

| 有效带宽 | 纯传输 | 开池后暴露的等待 | TTFT 相对关池 |
|---|---:|---:|---:|
| 5 GiB/s | 200 ms | 200 + 20 − 30 = 190 ms | **增加 110 ms** |
| 20 GiB/s | 50 ms | 50 + 20 − 30 = 40 ms | **减少 40 ms** |

把有效带宽记为 B（GiB/s），解 `max(0, 1000/B + 20 − 30) < 80`，本例要超过约 **11.1 GiB/s** 才划算。若传输不能重叠，就不能扣掉这 30 ms。以上均为教学假设。

**看板显示外部命中 1024 个 token，来自哪里？** 假设看板汇总所有连接器报告的可用量，即使关闭 L2，P→D 交接也能显示 1024，另一套配置则可能全部来自主机 L2。这个假设看板没有区分来源。排查时先确认连接器，再分开核对候选可用量、调度实际采用量、恢复完成事件与真实读回字节。具体版本可对照 [vLLM 的调度记账](https://github.com/vllm-project/vllm/blob/v0.30.0/vllm/v1/core/sched/scheduler.py#L910-L913)和 [KV 卸载机制](https://docs.vllm.ai/en/v0.30.0/features/kv_offloading_usage/)。

多卡部署还要问一句，哪些 KV 留在本卡？下一篇看[Attention 与 MoE 如何分组](/learn/inference/parallel-communication)。

## 参考资料
- [Kwon et al., Efficient Memory Management for Large Language Model Serving with PagedAttention (SOSP 2023)](https://arxiv.org/abs/2309.06180)
- [Zheng et al., SGLang: Efficient Execution of Structured Language Model Programs (RadixAttention)](https://arxiv.org/abs/2312.07104)
