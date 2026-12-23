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

拼批可以让线性层复用权重，但各条请求仍有自己的历史 KV。新来的长输入能占多少计算量，才不至于让正在生成的用户等太久？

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
- 有新请求且有可用 KV 页和调度预算时，可以及时填补空位。收益随到达率与长度分布变化。

## 2. 第三代：Chunked Prefill（分块预填充 + Token 预算混批）

纯粹的 Continuous Batching 上线后，工程师很快遇到了第二个经典难题——**Prefill 与 Decode 的抢占冲突（Preemption / Generation Stall）**：

- 当一批 32 个用户正在流畅地以 25 ms/token 节奏做 Decode 时，突然涌入一条 **32K 长文档 Prompt**；
- 如果采用“Prefill 优先”，GPU 必须花几百毫秒甚至几秒钟先把这条 32K Prompt 算完，期间那 32 个正在看字的用户会直接**卡死停顿**，TPOT/ITL 出现剧烈尖峰；
- 如果采用“Decode 优先”，新来的长请求又会被饿死，TTFT 直接爆表。

### Chunked Prefill 怎样分配预算？ {#chunked-prefill-如何用搭车完美化解冲突}

以 **Sarathi-Serve** 与 **vLLM V1 Unified Scheduler** 为代表，调度器不再把 Prefill 和 Decode 割裂成两种互斥轮次，而是引入统一的**单步 Token 预算（`max_num_batched_tokens`，例如 2048 或 4096）**：

1. **先保障正在跑的 Decode 请求**：假设当前有 64 条 Decode 请求，每人本步只需 1 个新 token，共消耗 `64` 个预算；
2. **剩余预算全切给 Prefill 块**：把新来的 32K 长 Prompt 切成若干个例如 `2048 - 64 = 1984` token 的连续 **Chunk**，每步只塞入 1 个 Chunk，与那 64 个 Decode token 打包放进**同一个 Forward Batch** 里一起算！
3. **线性层与注意力分开看**。
   - 混批后，线性投影可以处理 `[2048, D] × [D, D′]`，增加权重复用机会。实际读几遍权重要看分块和缓存。
   - 注意力仍按请求的上下文取数，预算相同也可能有不同的 ITL。

> 这里按 32K = 32768 个 token 计算。若每轮最多给长输入 1984 个位置，16 轮只完成 31744 个，还需第 17 轮处理 1024 个。后续块还要访问之前的 KV。

## 3. 第四代：PD 分离（Prefill-Decode Disaggregation）

当集群规模扩大、并且面临 **Agent 动辄 64K–1M 超长输入 + 极严苛双 SLA（同时卡死 TTFT 和 TPOT）** 时，单机混排的 Chunked Prefill 也会触及物理天花板：

1. **最优并行配置天然冲突**：Prefill 算力密集，往往适合较小 TP 或开启 CP 拼算力；而超大 MoE 的 Decode 访存密集，往往需要大 EP + 大 Batch 摊薄权重搬运（比如 DeepSeek-V4.1-Flash 的 CED 架构本身 Prefill 只激活 8B、Decode 激活 16B！）；
2. **算力与带宽资源配比失衡**：混跑在同一张卡上，不可能同时给 Prefill 调出最低 TTFT 又给 Decode 调出最高并发吞吐。

### PD 分离架构的核心机制（DistServe / Mooncake / vLLM Disaggregated）

直接把集群在物理上分成两类专用实例池：

- **Prefill 实例池（P 节点）**：只接收新请求、全力吃满算力算完 Prompt，产出初始 KV Cache 后立刻脱手，专注压低 **TTFT**；
- **Decode 实例池（D 节点）**接手后续生成。分池减少了直接计算争用，仍可能受共享网络、缓存到达和排队影响。
- **中间桥梁：高速 KV 传输通道**：P 节点算完后，通过高速 RDMA / NVLink（如 NIXL、Mooncake Transfer Engine、昇腾 HCCS/RoCE KV Transfer）按层流水异步把 KV Cache 推给目标 D 节点的对应物理页。

### PD 分离的理论生效前提（别盲目上！）

先只看干扰与传输两项。若下面的关系成立，分离更有机会获益。

```math
T_{\text{kv\_transfer}}(S) \;\ll\; T_{\text{prefill\_interference}}
```

其中 `T_kv_transfer(S)` 为跨节点传输长度为 `S` 的 KV Cache 所需时间，`T_prefill_interference` 为 Prefill 与 Decode 混跑时造成的干扰拖慢时间。

- 比较相同负载下的关键路径，计入额外排队、布局转换以及未被流水隐藏的传输。
- 若 P 端直接返回首个 token，交接等待可能出现在首个 ITL。若要等 D 端接收后才返回，TTFT 也会受影响。

## 4. 进阶调度策略：Prefix 感知路由与抢占恢复

在真实多实例集群中，调度器还必须联动下一篇的显存管理：

- **Prefix-Aware Routing（前缀感知路由）**：面对多轮对话或共享超长 System Prompt 的 Agent 请求，网关层不能简单轮询（Round-Robin），而应把相同前缀哈希的请求优先路由到**已经缓存了对应 Prefix KV 的节点**，直接省去整段 Prefill；
### 还剩三个 token 的预算，为什么 B 不能继续？ {#resume-kv-topic}

Token 预算限制本轮可算的位置数，KV 分配还要看每个请求能否拿到所需块。下面固定普通全注意力、同步 FCFS、无前缀命中、无共享、无投机预留或外部存储，块可立即归还。A 比 B 先入队，两者都已在运行。A 本轮采到 EOS，B 每次采到非终止 token。

**恢复时重建的是计算状态。** B 的 4 个已知 token 包括 3 个已计算位置和上次生成、还没前向的末词。恢复时前三个重算，最后一个首次算，旧词不会再发一次。若有命中可复用的前缀，实际重算量可能更小。释放引用不必清零物理页，有在途写入还可能延迟归还。

### 谁清理状态，谁重新接收请求？ {#resume-source}

固定 core f990bbe3 / VA cf80a9ee。以下是本例的简化分支，省略优先级、异步与连接器逻辑。

```text
Scheduler.schedule → A 的 allocate_slots 失败
  ↓ FCFS 取 running 队尾，确认块可释放
_preempt_request(B) → 归还块，进度清零
  ↓ PREEMPTED → 放回 waiting 队首
preempted_req_ids → Runner 移除请求槽
  ↓ 后续轮次重新查前缀、分配块
scheduled_new_reqs → Runner 重建 B 的状态
```

本次发生抢占，调度器跳过等待队列的常规准入。B 恢复时与首次进入的 WAITING 请求一样按完整请求下发，再回到 RUNNING。VA 的 NPUModelRunner.update_requests 在无块复制时直接转给 core 实现。图中“已算”按完成的前向计，调度器的 num_computed_tokens 可预先推进。

Swap 或外部 offload 需要额外的搬运与恢复机制，这条抢占路径没有依据上下文长度自动切换到 CPU 换出。
<details><summary>核对源码 · VA cf80a9ee / core f990bbe3</summary><ul><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L999-L1030">core · 分配与牺牲请求选择</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L1081-L1092">core · FCFS 抢占</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L1189-L1195">core · 等待队列准入</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L1794-L1813">core · 恢复下发</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L2074-L2120">core · 抢占与重新排队</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/core/sched/scheduler.py#L3683-L3694">core · 延迟释放条件</a></li><li><a href="https://github.com/vllm-project/vllm-ascend/blob/cf80a9eeafe0a81ef7404af6f3b253b1ecef4cbb/vllm_ascend/worker/v2/model_runner.py#L955-L965">VA · 更新入口</a></li><li><a href="https://github.com/vllm-project/vllm/blob/f990bbe307ffeeecf9cdcde976cbbed038ed6cf1/vllm/v1/worker/gpu/model_runner.py#L1377-L1409">core · 删除与重建</a></li></ul></details>

调度器每一步分配和回收的物理页，背后都由显存管理器精准掌控——下一篇[显存与 KV 管理：PagedAttention、Prefix Cache 与混合状态](/learn/inference/kv-memory-management)将彻底拆开这套“GPU 虚拟内存系统”。

## 参考资料
- [Yu et al., Orca: A Distributed Serving System for Transformer-Based Generative Models (OSDI 2022)](https://www.usenix.org/conference/osdi22/presentation/yu)
- [Agrawal et al., Taming Throughput-Latency Tradeoff in LLM Inference with Sarathi-Serve](https://arxiv.org/abs/2403.02310)
- [Zhong et al., DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving](https://arxiv.org/abs/2401.09670)
