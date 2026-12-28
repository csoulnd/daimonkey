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
version: "v0.4"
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

## 从 4096 个输入到两个输出，整网怎样走？ {#v41-flow}

先沿「参考实现」走六步。左边看**本步传出的激活**，右边看**下个位置还能读到什么**。到第 4 步切换 AK 4P4D，观察哪一个行数变了。图中省略 batch 维，按零基层号和逻辑形状计数，不代表物理打包或传输字节。

```learn-diagram
v41-flow
```

### 前 20 层输出了什么？

以位置 4095 为例。走完 L19，它仍有四条 5120 维向量，另有四个读出系数。把四条向量按系数加权相加，才得到 L20 的一条子层输入。**4096 个位置各做一次，整段不会被压成一个向量。** 这一步的矩阵计算见 [mHC 手算](/learn/inference/mhc#mhc-lab)。

<span id="512-行和-1024-行分别从哪来"></span>

### 共享池由什么组成？

L2、L8、L14 分别投影本层输入，用学得的门控将位置 0、1 聚成第 0 行，2、3 聚成第 1 行。每层各得 2048 行，分别给自己的层组使用。L20 则从 L19 传来的四路状态重新计算，一位置一行。**512 维 KV 提供内容，128 维索引键帮助选择位置。** 每层仍有自己的滑窗和查询，早期查询只能看见因果允许的历史。

### AK 为什么只重放末尾的位置？

[参考 forward](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/314113f8a7dadb388215396ba5fbee2c610a04d6/inference/model.py#L1255-L1274) 逐层处理全部输入。[AK 的 4P4D 实现](https://github.com/autokernel-sz/autokernel-deepseek-v4.1-flash-4p4d/blob/4aaa869f6602bab0a4d872414565f67b68a03255/dt950/benchmarks/_dt950_worker.py) 让 P 先完成前 20 层和覆盖全长的 L20 共享 KV，D 无需用全部位置重建这份历史。D 还要填好后半层各自的局部滑窗，所以保留 **128 个窗口位置和回溯余量**，本配置最多 140 个位置。这个界限依赖具体掩码和回溯规则，需[校验有界重放](https://github.com/deepseek-ai/DeepInfer/blob/main/examples/yoco/README.md)，不能仅凭窗口宽度推广到其他模型。

### 新 token 怎样走完整网？

<details><summary>预测一下：已经看见 y₀，L20 有 4096 行还是 4097 行？生成 y₁ 又要算几层？</summary>
<p>刚采样出 y₀ 时只有 4096 行。把 y₀ 作为第 4097 个输入时，它从 L0 走到 L39，经过 L20 时新增一行。末层根据这个新位置预测 y₁。这里用单步自回归解释，未展开投机验证与多 token 同步发射。</p>
</details>

[1017 层配置](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017/blob/main/config.json) · [AutoKernel 部署与显存](/test-reports/autokernel-4p4d#architecture)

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
