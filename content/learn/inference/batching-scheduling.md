---
title: "批处理与调度：Continuous Batching、Chunked Prefill 与 PD 分离"
type: guide
domain: inference
status: active
one_liner: "拆解从静态批、连续批、Chunked Prefill 到 PD 分离的四代调度演进与权衡。"
prereq: [model-runner-v2]
related: []
sources:
  - https://www.usenix.org/conference/osdi22/presentation/yu
  - https://arxiv.org/abs/2403.02310
  - https://arxiv.org/abs/2401.09670
version: "v0.1"
---

# 批处理与调度：Continuous Batching、Chunked Prefill 与 PD 分离

第五卷的 Roofline 理论已经证明：Decode 阶段要想脱离 `B=1` 的带宽泥潭，**必须把多条并发请求拼成一个大 Batch 来摊薄权重搬运成本**。但真实线上的请求到达时间随机、输入长度从几十到几十万不等、输出长度更是执行前完全未知——如果只是简单地把请求凑成一批，立刻就会撞上延迟和吞吐的双重噩梦。

现代推理调度器的演进史，本质上就是解决“**高并发拼批**”与“**Prefill/Decode 互不打架**”的四代进化史。先通过时间轴一眼看清四代调度范式的区别：

```learn-diagram
sys-batching-timeline
```

## 1. 第一代 → 第二代：从 Static Batching 到 Continuous Batching

### 1.1 Static Batching（请求级批处理）的浪费

传统深度学习推理采用静态批：凑齐 8 条请求一起送进模型，直到这 8 条里**最长的一条**吐出 `EOS` 才把整批结果返回、释放槽位。

- 如果请求 1 只输出 20 个字，请求 2 要写 2000 字长思考链，那么请求 1 结束后的 **99% 时间**里，它的计算槽位和 KV 显存都只能干等着陪跑——GPU 算力和显存吞吐被尾气泡严重吞噬。

### 1.2 Continuous Batching（迭代级调度，Orca 范式）

核心洞察极其简洁：**调度粒度不再是“整条请求”，而是“单步迭代（Iteration）”！**

- 每跑完一步前向计算，调度器立刻检查哪些请求吐出了 `EOS` 或达到 `max_tokens`，**当场释放它们的槽位与 KV 物理页**；
- 下一毫秒的下一个 Iteration，立刻从等待队列里拉入新请求填补空位！
- 收益立竿见影：彻底消灭了长短输出混排造成的尾部空闲气泡，线上有效吞吐通常直接暴涨数倍。

## 2. 第三代：Chunked Prefill（分块预填充 + Token 预算混批）

纯粹的 Continuous Batching 上线后，工程师很快遇到了第二个经典难题——**Prefill 与 Decode 的抢占冲突（Preemption / Generation Stall）**：

- 当一批 32 个用户正在流畅地以 25 ms/token 节奏做 Decode 时，突然涌入一条 **32K 长文档 Prompt**；
- 如果采用“Prefill 优先”，GPU 必须花几百毫秒甚至几秒钟先把这条 32K Prompt 算完，期间那 32 个正在看字的用户会直接**卡死停顿**，TPOT/ITL 出现剧烈尖峰；
- 如果采用“Decode 优先”，新来的长请求又会被饿死，TTFT 直接爆表。

### Chunked Prefill 如何用“搭车”完美化解冲突？

以 **Sarathi-Serve** 与 **vLLM V1 Unified Scheduler** 为代表，调度器不再把 Prefill 和 Decode 割裂成两种互斥轮次，而是引入统一的**单步 Token 预算（`max_num_batched_tokens`，例如 2048 或 4096）**：

1. **先保障正在跑的 Decode 请求**：假设当前有 64 条 Decode 请求，每人本步只需 1 个新 token，共消耗 `64` 个预算；
2. **剩余预算全切给 Prefill 块**：把新来的 32K 长 Prompt 切成若干个例如 `2048 - 64 = 1984` token 的连续 **Chunk**，每步只塞入 1 个 Chunk，与那 64 个 Decode token 打包放进**同一个 Forward Batch** 里一起算！
3. **Roofline 上的双赢奇迹（Piggybacking 搭车效应）**：
   - 在第五卷我们算过，64 条 Decode 读完整份权重时依然处于 Memory-bound，Tensor Core 大量空转；
   - 把 1984 个 Prefill token 搭车拼进来后，线性投影矩阵乘变成 `[2048, D] × [D, D']`，**一次 HBM 权重读取同时完成了 64 条 Decode 和 1984 个 Prefill token 的线性计算**！既把硬件算力吃满，又把每步最大耗时死死封顶在可控毫秒数内，彻底抹平 ITL 抖动！

> **注意代价**：把一条 32K Prefill 拆成 16 个 Chunk 时，后面每个 Chunk 计算 Attention 都要重读前面已算好 Chunk 的历史 KV Cache（会带来少量额外的 KV 读带宽开销）。因此 Chunk 预算不能切得过碎，通常在 `1024–8192` token 之间按业务 TTFT/ITL 目标权衡。

## 3. 第四代：PD 分离（Prefill-Decode Disaggregation）

当集群规模扩大、并且面临 **Agent 动辄 64K–1M 超长输入 + 极严苛双 SLA（同时卡死 TTFT 和 TPOT）** 时，单机混排的 Chunked Prefill 也会触及物理天花板：

1. **最优并行配置天然冲突**：Prefill 算力密集，往往适合较小 TP 或开启 CP 拼算力；而超大 MoE 的 Decode 访存密集，往往需要大 EP + 大 Batch 摊薄权重搬运（比如 DeepSeek-V4.1-Flash 的 CED 架构本身 Prefill 只激活 8B、Decode 激活 16B！）；
2. **算力与带宽资源配比失衡**：混跑在同一张卡上，不可能同时给 Prefill 调出最低 TTFT 又给 Decode 调出最高并发吞吐。

### PD 分离架构的核心机制（DistServe / Mooncake / vLLM Disaggregated）

直接把集群在物理上分成两类专用实例池：

- **Prefill 实例池（P 节点）**：只接收新请求、全力吃满算力算完 Prompt，产出初始 KV Cache 后立刻脱手，专注压低 **TTFT**；
- **Decode 实例池（D 节点）**：只接收已经算好 KV 的请求，大并发平稳推进逐字生成，**永远不受任何突发长 Prompt 的算力冲击**，专注压低 **TPOT** 与提升并发吞吐；
- **中间桥梁：高速 KV 传输通道**：P 节点算完后，通过高速 RDMA / NVLink（如 NIXL、Mooncake Transfer Engine、昇腾 HCCS/RoCE KV Transfer）按层流水异步把 KV Cache 推给目标 D 节点的对应物理页。

### PD 分离的理论生效前提（别盲目上！）

PD 分离不是银弹，它有一条极清晰的**收益不等式**：

```text
T_kv_transfer(S)  ≪  T_prefill_interference
```

- 如果集群互联带宽极高（如 RDMA / NVLink），或者模型 KV 本身极度压缩（如 MLA / FP4 KV，128K 仅 100 MB 级，RDMA 仅需几毫秒），PD 分离能带来巨大的 Goodput 飞跃；
- 反之，若在普通低速以太网上跑传统未压缩的 70B BF16 GQA（128K 高达 40 GB KV！），光跨网传 KV 就要花几秒钟，反而得不偿失——此时单机/同池 **Chunked Prefill** 才是更务实的选择。

## 4. 进阶调度策略：Prefix 感知路由与抢占恢复

在真实多实例集群中，调度器还必须联动下一篇的显存管理：

- **Prefix-Aware Routing（前缀感知路由）**：面对多轮对话或共享超长 System Prompt 的 Agent 请求，网关层不能简单轮询（Round-Robin），而应把相同前缀哈希的请求优先路由到**已经缓存了对应 Prefix KV 的节点**，直接省去整段 Prefill；
- **抢占与恢复（Preemption：Recompute vs Swap）**：当正在跑的并发请求突然集体写出超长思考链、把物理 KV 块耗尽时，调度器必须果断暂停优先级最低（通常最后进入）的请求以防死锁——要么直接释放其 KV、空出显存后再**重算（Recompute）**，要么把它的 KV 异步换出到主机 DRAM、稍后**换入（Swap）**。在现代高算力芯片上，短上下文通常 Recompute 更快，超长上下文则倾向异步 Swap/Offload。

调度器每一步分配和回收的物理页，背后都由显存管理器精准掌控——下一篇[显存与 KV 管理：PagedAttention、Prefix Cache 与混合状态](/learn/inference/kv-memory-management)将彻底拆开这套“GPU 虚拟内存系统”。

## 参考与修订

- [Yu et al., Orca: A Distributed Serving System for Transformer-Based Generative Models (OSDI 2022)](https://www.usenix.org/conference/osdi22/presentation/yu)
- [Agrawal et al., Taming Throughput-Latency Tradeoff in LLM Inference with Sarathi-Serve](https://arxiv.org/abs/2403.02310)
- [Zhong et al., DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving](https://arxiv.org/abs/2401.09670)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：拆解 Static Batching、Continuous Batching、Chunked Prefill 搭车效应与 PD 分离生效前提，补充 Prefix 感知路由与抢占策略，配四代时间轴对比 SVG（`sys-batching-timeline`） |
