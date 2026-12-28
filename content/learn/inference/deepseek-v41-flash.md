---
title: "DeepSeek-V4.1-Flash：CED 非对称双塔、FP4 KV 与 Engram"
type: guide
domain: inference
status: active
one_liner: "精读 V4.1-Flash：CED 非对称双塔、CSA2、FP4 KV 与 Engram。"
prereq: [deepseek-v4]
related: []
sources:
  - https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/README.md
  - https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/config.json
  - https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash
version: "v0.3"
---

# DeepSeek-V4.1-Flash：CED 非对称双塔、FP4 KV 与 Engram

## 1. 架构设计

**DeepSeek-V4.1-Flash** 是 DeepSeek 面向重输入 Agent 与多文件代码分析（长输入、短输出、原生多模态）推出的主力推理架构。它跳出了传统对称 Decoder-only 范式，核心特点可归纳为四点：

- **CED 非对称编解码**：将 40 层主干拆为 **20 层 Causal Encoder（Prefill 仅激活 8B）+ 20 层 Causal Decoder（Decode 激活 16B）**，大幅压低超长 Prompt 的 Prefill 计算量，同时保住 Decode 阶段的推理与编码质量；
- **投影共享 FP4 全局 KV**：Decoder 的全局 KV Cache 不再由每层独立计算，而是直接从 Encoder 末层隐状态统一投影生成并量化至 **FP4（E2M1）**，整网每 Token 全局 KV 压缩至 **~890 字节**（HBM 较前代降 4×、SSD 缓存降 8×）；
- **CSA2 三态分层稀疏 + SWA Bounded Replay**：注意力层静态划分为 `Full` / `Reindex` / `Reuse` 三态成组复用主 KV 与 Top-K 索引，各层独立维护 128 位置的滑窗。
- **196B 外置 Engram + Single-Pass mHC + DSpark**：静态 N-gram 知识卸载至主机 DRAM（在早期指定层如 `L1 / L14` 注入），主干采用 **4 流 Single-Pass mHC（`[T, 4, 5120]`）** 流形约束残差，输出端集成 DSpark 原生投机解码。

| 规格项 | 参数与配置（参考 `config.json`） |
|---|---|
| 总参数 / 外置记忆 | **~552B 主干（HBM）** + **~196B Engram（Host DRAM）** |
| 单 Token 激活参数 | **Prefill 8B / Decode 16B**（非对称激活） |
| 整网层数与切分 | **40 层** = `L0–L19`（20 层 Causal Encoder）+ `L20–L39`（20 层 Causal Decoder） |
| 隐藏维度与残差流 | `hidden_size = 5120` · **4 路 Single-Pass mHC**（残差态 `[T, 4, 5120]`） |
| 注意力头与低秩投影 | `n_heads = 64` · `n_kv_heads = 1`（共享 K=V）· `head_dim = 512` · `rope_dim = 64` · `q_lora_rank = 1280` · `o_lora_rank = 1024 (8 groups)` |
| MoE 维度与上下文 | `moe_intermediate_size = 2304` · 原生多模态 · **1M 上下文** · **FP4 KV ~890 B/tok** |

## 2. 模型架构总览

每层都计算自己的滑窗注意力。选择 L19 和 L20 看全局 KV 的来源，再对照 L24、L25 如何使用同一份 KV 和位置表。

```learn-diagram
fam-ds-v41-macro
```

## 3. 模型结构细节

图中把可选路径放在一起。只有 L1 / L14 在 Block 前将 Engram 的 value 广播到四路，分别用本路门控写回。其他层直接从第②步开始。聚合系数的来源见 [mHC 与 Single-Pass](/learn/inference/mhc)。

```learn-diagram
fam-ds-v41-flash
```

## L19 输出的 T 个位置，怎样变成 L20 共享历史？ {#v41-flow}

**仍有 T 个位置。** 输入 1024 个 token，L19 输出的 H 是 `[1024, 4, 5120]`，每个位置保留四条 5120 维残差流。另有 `pre_mix [1024, 4]`，给出下一次逐位置聚合的四个系数。与此同时，各层已经写下供后续查询的历史。**继续往下算的 H，与留给以后读的缓存，是两类不同的输出。**

下图省略 batch 维，按零基层号画出逻辑张量。切换输入长度可以对照H 保留的位置数、二合一缓存的行数和重选时的候选上限。形状不代表物理打包格式或实际传输字节。

```learn-diagram
v41-flow
```

### 512 行和 1024 行分别从哪来？

**前 20 层留下三份独立的全局历史。** 每层有自己的 128 位置滑窗。L2、L8、L14 还分别从本层输入投影，再用学得的门控权重把相邻两个位置聚合为一行。以 L2 为例，位置 0 和 1 形成第 0 行，2 和 3 形成第 1 行。1024 个位置形成 512 行，每行 512 维，另有 128 维索引键。三层各保存一份，供各自层组共享。二合一只作用于这条缓存分支；遇到奇数长度时，末尾未成对的位置先留在压缩状态里。

**L20 从 H 重新投影，完全不需要拼接上面三份 KV。** 取最后一个输入位置 1023，四条残差各乘该位置的系数再求和，得到一条 5120 维向量。对所有位置分别做同一操作，经 RMSNorm 得到 `X [1024, 5120]`。L20 用 Wkv 投影并归一化，每个位置生成一行 512 维 latent。此处比例是 1:1，不再把相邻位置合并。

- **读什么**　latent 经 RoPE 形成共享全局 KV，逻辑形状 `[1024, 512]`。L20–39 共用这份历史，每层另算自己的局部 SWA。
- **读哪里**　从旋转前的 latent 另投影出索引键 `[1024, 128]`。L20 选位置并给出候选块，L24、L28、L32、L36 在候选范围内用自己的查询重选，其余后半层沿用最近一次选择。沿用位置的层仍独立计算注意力输出。

用最后一个查询复算：1024 行按每块 8 行划分，只有 128 块。一级最多保留 2048 块，二级每个查询最多选 512 个有效位置。更早的查询还受因果限制。这里的 8 行是索引分组，与显存账本里 128 tokens 的分配块不同。

**普通 forward 与尾段重放。** [参考实现](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py#L1255-L1274) 逐层传递四路状态和下一次聚合的系数。Prefill 一次处理多个位置，Decode 增加新位置并读取既有历史。末层聚合后再经 Norm 和 LM Head。

[1017 配置](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017/blob/main/config.json) 决定层型和索引上限。对局部窗口做有界重放需要另行验证回溯范围和掩码。[AutoKernel 的跨卡交接](/test-reports/autokernel-4p4d#architecture) 只传最多 140 个位置的尾段激活，这是特定部署的实现选择。

## 4. 显存占用分析

V4.1-Flash 的显存与算力开销按 **GPU HBM（552B FP8 主干 + ~890 B/tok 投影共享 FP4 KV）** 与 **Host DRAM（196B Engram 静态表）** 分层核算。拖动下方滑块切换上下文长度（`32K`–`1M`）与并发数 `B`，实时对比传统 GQA、前代 MLA 与 V4.1-Flash 的显存占用及非对称激活算力：

```learn-diagram
fam-ds-v41-budget
```

读到这里，试着把“选哪些位置”和“从哪层读 KV”分开。V4.1 的 L24 重新选位置，L25 沿用选择，两层都读 L20 的 KV。再看[混元 HY4-Preview](/learn/inference/hunyuan-hy4-preview)，从 L1 到 L2 传递的是位置，还是连 KV 一起传递？

## 5. 参考资料

数据核对日期：2026-12-08（整理自 DeepSeek-V4.1-Flash `config.json`、公开架构披露及 CalvinXKY/InfraTech 模型档案）。

- DeepSeek-V4.1-Flash 官方资料 · [模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/README.md#L45-L51) · [层号与张量配置](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/config.json) · [索引与 KV 复用实现](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py#L614-L767)
- [CalvinXKY/InfraTech：DeepSeek-V4 架构档案](https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4)
- [Hugging Face：DeepSeek-V4-Flash 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash)
