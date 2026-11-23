---
title: "Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构"
type: guide
domain: inference
status: active
one_liner: "对照 V1 拆解 Model Runner V2：状态解耦、GPU 原生与 Ascend V2。"
prereq: [framework-lifecycle]
related: []
sources:
  - https://vllm.ai/blog/model-runner-v2
  - https://github.com/vllm-project/vllm
  - https://github.com/vllm-project/vllm-ascend
version: "v0.1"
---

# Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构

上一篇我们保留并解剖了 **vLLM V1** 的三进程骨架与 `Persistent InputBatch` 机制。V1 通过进程解耦成功消灭了大量早期 Python 框架开销，但随着超轻激活模型（如 6B–18B Flash 档）、多模态、混合注意力（GDN/SSM）与复杂投机解码全面普及，V1 的核心执行器 `GPUModelRunner` 逐渐膨胀到数千行，并暴露出三道绕不过去的天花板。

2026 年，vLLM 推出了从第一性原理彻底重写的 **Model Runner V2（MRV2，最初通过 `VLLM_USE_V2_MODEL_RUNNER=1` 灰度，现已成为主流默认执行核）**，昇腾生态也同步在 **`vllm_ascend/worker/v2/`** 落地了对齐架构。本篇直接把 **V1 与 V2 放在同一视野里对照拆解**，看清这一代重构到底改了什么。

先看 V1 与 V2 执行核心的架构对照图：

```learn-diagram
sys-mrv2-compare
```

## 1. 为什么有了 V1 之后，还要重写 Model Runner V2？

在 V1 跑顺之后，工程实践暴露出三个深度耦合的结构性痛点：

1. **持久化状态与单步模型输入强耦合**：
   V1 为了省去每步在 Python 里重拼 BlockTable 和采样参数，把 `Persistent InputBatch` 的状态张量直接拿来当模型/采样器的输入张量。一旦某条请求中途结束或新请求插队，CPU 必须执行繁琐的整行挪移、换位重排（并额外维护一份 `CachedRequestState` 备份），布局约束极死；
2. **CPU 侧元数据簿记依然偏重**：
   大量 BlockTable 修补、Token 位置计算、采样与惩罚参数整理依然跑在 CPU 上，当新一代小激活 Flash 模型单步 GPU 耗时缩到几毫秒时，CPU 准备输入本身成了瓶颈；
3. **异步调度是“后打补丁”**：
   V1 的执行流最初按同步思维设计，异步调度与投机解码反馈是后来叠上去的，面对多步投机验证、混合状态回滚时同步边界脆弱且极难维护。

## 2. Model Runner V2 的三大设计哲学

MRV2 从零重构时立下了三条铁律：**Modular（模块化）**、**GPU-Native（GPU 原生）** 与 **Async-First（异步优先）**，并围绕这三条铁律重造了四个核心构件：

### 2.1 状态与输入彻底解耦：`RequestState` 固定槽位池 + `req_indices`

- **`RequestState`（生命周期固定槽位）**：MRV2 在 GPU（或 UVA 统一虚拟寻址内存）上预分配一个固定行数的全局请求状态池（例如 `max_num_reqs = 1024`），记录所有活跃请求的 `all_token_ids`、`prompt_len`、`prefill_len`、`total_len` 与 BlockTable。**每条请求从进入到结束，永远占用同一个固定槽位号，绝不在批变动时来回搬家！**
- **`req_indices` 与 `slot_mapping`（按索引并行收集）**：每步调度器决定本轮参与计算的请求后，不再挪动大张量，而是只下发一份极轻的映射表 **`req_indices`**（本步第 `i` 行对应 `RequestState` 的第几号槽位）与 **`slot_mapping`**；随后直接由 **GPU 并行核（Triton/CUDA）** 按索引原地 Gather 出本步真正的模型输入张量！

### 2.2 大状态张量的零全量拷贝更新：`StagedWriteTensor`

像全量 BlockTable 或超长 Token 历史矩阵动辄几十 MB，绝不能每步从 CPU 全量拷到 GPU。MRV2 引入了 **`StagedWriteTensor`** 抽象：

- 完整的基表永远常驻在 GPU 显存中；
- CPU 侧只收集本步真正发生变化的**微小增量 Diff**，打包进一块紧凑连续的暂存缓冲区（Staged Buffer）；
- 通过**一次极小的 H2D 拷贝 + 一次融合 Triton/CUDA 核**，在设备端并行把增量分散写回基表的准确位置——把 Host→Device 传输量与 Kernel Launch 次数同时打到谷底！

### 2.3 真正的 Async-First 与设备端闭环

- 在 MRV2 中，CPU 准备第 `t+1` 步与 GPU 执行第 `t` 步从底层数据结构上就是天然无锁重叠的；
- 采样（如 GPU 原生 Gumbel-Max 采样）与**投机解码的接受/拒绝结果全程留在 GPU 上**，下一步输入准备直接通过 `req_indices` 在设备端消费这些结果，彻底斩断每步必等 CPU-GPU 同步的隐性气泡；
- **`ModelState` 模块化隔离**：把多模态编码器、GDN/Mamba 递归状态、MTP/EAGLE 投机分支等模型专属逻辑抽离出通用 Runner 主干，新增前沿架构不再牵一发动全身。

## 3. 昇腾 `vllm-ascend` 的 V2 落地（`vllm_ascend/worker/v2/`）

在昇腾 NPU 插件 `vllm-ascend` 中，执行路径同样已全面向 **`vllm_ascend/worker/v2/`（MRV2）** 迁移并成为新特性首发底座：

- **上游控制面深度对齐**：不再在下游维护一套与上游割裂的调度或 EPLB 路由生命周期，而是直接承接上游控制策略，自身专注于昇腾设备侧路由、异步搬运适配器（如 **HIXL** 直连传输与 Gloo 回退）及执行编排；
- **全套前沿特性原生集成**：PCP/DCP 上下文并行、**ACL Graph** 捕图重放、面向昇腾优化的 **Triton-native 采样/惩罚/`slot_mapping` 核**，以及 **MTP / EAGLE / DFlash / 树状投机解码**（包含针对 GDN/SSM 混合递归模型的 **`RecoverSSM`** 验证回滚机制）均以 V2 Runner 为主干演进。

## 4. 一张表看懂 V1 vs V2 核心差异

| 对比维度 | vLLM V1（`GPUModelRunner` V1） | vLLM V2（`Model Runner V2 / MRV2`） |
|---|---|---|
| **代码组织** | 单体文件膨胀（6,700+ 行），通用与模型特化交织 | **高度模块化**：通用 Runner 主干与 `ModelState` 彻底隔离 |
| **持久化批状态** | `Persistent InputBatch` **强耦合**单步输入，需频繁行重排 | **`RequestState` 固定槽位永不移动**，与单步输入完全解耦 |
| **大状态同步** | CPU 侧维护冗余状态并逐项修补/拷贝 | **`StagedWriteTensor`**：打包紧凑 Diff ➔ 单次 H2D + 核内分散写 |
| **输入准备所在侧** | 大量簿记、索引拼装与参数整理仍在 CPU | **GPU-Native**：由 `req_indices` 驱动设备端 Triton/CUDA 核并行收集 |
| **异步与投机闭环** | 同步底座上后挂异步补丁，易引入隐性同步点 | **Async-First 原生设计**：投机/采样结果留在设备端无缝喂给下一步 |
| **`vllm-ascend` 路径** | 早期 V1 Worker + 较多下游自定义控制分支 | **`vllm_ascend/worker/v2/`**：紧跟上游控制面 + ACL Graph + `RecoverSSM` |

看清了从 V1 到 V2 的执行核演进之后，接下来进入[批处理与调度：Continuous Batching、Chunked Prefill 与 PD 分离](/learn/inference/batching-scheduling)，看看 `EngineCore` 的统一调度器是如何把千奇百怪的并发请求拼进每一步 Token 预算里的。

## 参考与修订

- [vLLM Blog: Model Runner V2 — A Modular and Faster Core for vLLM (2026-03-24)](https://vllm.ai/blog/model-runner-v2)
- [vllm-project/vllm Model Runner V2 Implementation](https://github.com/vllm-project/vllm)
- [vllm-project/vllm-ascend Worker V2 (`vllm_ascend/worker/v2/`)](https://github.com/vllm-project/vllm-ascend)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：保留 V1 基线形成直接对照，系统拆解 Model Runner V2（MRV2）的 `RequestState` 解耦、`StagedWriteTensor`、GPU 原生输入准备、Async-First 闭环及 `vllm_ascend/worker/v2/` 落地，配双主题对照图 `sys-mrv2-compare` |
