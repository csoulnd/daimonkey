---
title: "导读"
type: guide
domain: inference
status: active
one_liner: "从模型架构到算子执行：八卷内容、软硬件架构图与三条学习路线。"
prereq: []
related: []
sources: ["https://www.hiascend.com/", "https://docs.vllm.ai/en/v0.32.0/design/arch_overview/"]
version: ""
---

# 导读

> LLM 大模型入门基础教程：从基础模型架构到最终的算子执行，逐步构建推理加速知识地图。每个层次都用尽量直观的可视化拆解，从基础公式入手，配合源码食用更佳。

## 整体架构

本知识库共八卷，以下是各卷收录的内容：

| 卷 | 回答的问题 | 主要内容 |
|---|---|---|
| [导读](/learn#part-guide) | 这套教程怎么读 | 教程目标、知识体系、学习路线与知识库核心思路 |
| [数学与计算基础](/learn#part-prerequisites) | 理解推理需要哪些基础 | 线性代数、张量、概率、数值格式、硬件基础与推理软件栈 |
| [模型结构](/learn#part-architecture) | 模型由哪些计算组成 | Tokenizer/Agent 协议、词嵌入与 N-gram 条件记忆、RoPE/mRoPE、MLA、激活与 Norm、MoE、稀疏长上下文 |
| [模型家族概览](/learn#part-families) | 认识常见模型的规模与结构 | GLM、DeepSeek、Qwen、混元、MiniMax 的代表型号、参数规模与常见结构 |
| [推理理论分析](/learn#part-foundations) | 阶段运算特征与定量理论边界 | 阶段资源需求、FLOPs/Roofline、显存与状态账本、多卡切分分析 |
| [推理系统与优化](/learn#part-systems) | 框架如何编排调度与内存 | vLLM V1/MRV2 骨架、批处理与 PD 分离、Paged KV、并行编排、长上下文、量化、投机解码与图执行 |
| [推理核心算子与硬件后端](/learn#part-operators) | 系统特性如何落到 GPU/NPU 内核 | 对照 vLLM 与 vllm-ascend：分发融合、量化 GEMM、Paged/FIA、MLA/稀疏/GDN、MoE 与通信采样 |
| [评测](/learn#part-practice) | 如何科学衡量性能与精度 | 性能评测指标与压测工具、精度无损校验方法，以及通用/代码/推理/长上下文/Agent 数据集 |

一个记忆方法：**模型结构决定要算什么，算子决定怎么算得快，系统决定什么时候算、在哪里算、和谁一起算。**

```learn-diagram
inference-stack
```

上图辅助展示推理软硬件之间的关系；本教程的内容组织以上方卷表为主。

## 学习建议

按目标选一条路线，不必从头读到尾。

**路线 A · 系统入门**：先补必要的数学与计算基础，理解模型结构，通过模型家族概览认识真实模型，再学习推理理论分析；随后进入推理系统与优化，按需下钻核心算子与评测。

**路线 B · 算子与性能**：从模型结构与推理理论分析出发，重点学习推理系统与优化、推理核心算子与硬件后端（CUDA/昇腾双栈），再结合评测卷做压测与精度对齐。

**路线 C · 问题驱动**：带着显存、吞吐、延迟或精度问题查阅对应章节，遇到不熟悉的机制再回补前置知识。

## 写在最后

这套教程会随着学习和实践持续补充。希望它既能帮助你建立从模型结构到算子执行的整体认识，也能在遇到具体问题时，成为一份方便回查的参考。

接下来，可以从[课程目录](/learn)选择适合自己的章节；想了解内容如何组织与沉淀，可以先读[《知识库核心思路》](/learn/inference/knowledge-base-method)。

如果发现错误、有值得补充的内容，或想交流推理优化，欢迎通过以下方式联系我：

- [**网站仓库** *csoulnd/daimonkey* 查看源码、反馈问题](https://github.com/csoulnd/daimonkey){: .learn-contact }
- [**知识库** *csoulnd/InferTechNote* 查阅笔记、交流补充](https://github.com/csoulnd/InferTechNote){: .learn-contact }
- [**邮件联系** *daidaicurry@foxmail.com* 交流想法与实践经验](mailto:daidaicurry@foxmail.com){: .learn-contact }

## 参考与修订

架构分层参考[昇腾软硬件平台](https://www.hiascend.com/)，框架职责参考[vLLM 架构说明](https://docs.vllm.ai/en/v0.32.0/design/arch_overview/)，按本教程的推理范围重新组织。

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-10-23 | v0.1 | 初稿：五卷结构、读法、写作约定 |
| 2026-10-24 | v0.2–v0.6 | 重排七卷，补学习路线，将写作约定移入《知识库核心思路》 |
| 2026-10-24 | v0.7 | 增加静态软硬件全景；数学与计算基础独立成卷，模型结构前置；三条路线改为文字 |
| 2026-10-24 | v0.8 | 按当前目录同步八卷表；精简架构图为六层静态主干；优化结尾与联系入口 |
| 2026-11-23 | v0.9 | 全系列 8 卷 47 篇完结校对：同步八卷表（推理理论分析 / 推理系统 V1·V2 / 核心算子与硬件后端 / 评测）及三条学习路线措辞 |
