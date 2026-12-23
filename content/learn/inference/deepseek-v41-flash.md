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
- **CSA2 三态分层稀疏 + SWA Bounded Replay**：注意力层静态划分为 `Full` / `Reindex` / `Reuse` 三态成组复用主 KV 与 Top-K 索引，局部滑窗（如 `n_win = 128`）按需重算不落盘；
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

下图按 **40 层逐层序列（`L0–L19` Encoder 与 `L20–L39` Decoder）** 展示整网宏观结构、核心隐藏维度与跨层排布规律：包括浅层 SWA 启动、Engram 挂载点（`L1 / L14`）、`L19` 末层 Projected Global KV 投影桥，以及 CSA2 按「`Full` 建池 → `Reindex` 精选 → `Reuse` 复用 + `SWA` 交替」成组排布的层次结构：

```learn-diagram
fam-ds-v41-macro
```

## 3. 模型结构细节

下面以运算最完整的典型层（同时包含 **4 路 Single-Pass mHC 残差、Engram 门控注入、Q/KV 低秩投影、CSA2 + FP4 矩阵吸收、分组 O-Proj 与 SwiGLU MoE**）为蓝本，完整展开单层内部的运算逻辑、多流残差矩阵公式与每一步的精确张量维度变化。点击任意子模块或使用步进按钮即可下钻检查数学公式与维度变换：

```learn-diagram
fam-ds-v41-flash
```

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
