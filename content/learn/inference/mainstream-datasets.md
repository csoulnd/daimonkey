---
title: "主流评测数据集地图：通用、推理、代码、长上下文与 Agent"
type: guide
domain: inference
status: active
one_liner: "盘点 2026 五大维度主流评测数据集，给出不同推理变更的最小必测回归组合。"
prereq: [accuracy-eval-methods]
related: []
sources:

  - https://github.com/SWE-bench/SWE-bench
  - https://github.com/hsiehjackson/RULER
  - https://gorilla.cs.berkeley.edu/leaderboard.html
  - https://livecodebench.github.io/
version: "v0.1"
---

# 主流评测数据集地图：通用、推理、代码、长上下文与 Agent

<strong id="eval-protocol">单针检索接近满分，长文推理就过关了吗？</strong> [RULER 论文](https://arxiv.org/abs/2404.06654v3)（2024 年 8 月修订）中，受测模型在基础单针检索上接近满分，换成多针、多跳与聚合等任务，随长度增加，多数模型明显掉分。这个结论限于论文的模型与任务，不能据此给 MMLU、GSM8K 或其他模型统一划一条饱和线。

做回归先固定题集版本、Prompt、CoT 设置、工具权限、采样预算和评分器，再看同一批题哪些由对变错。以 [HumanEval](https://arxiv.org/abs/2107.03374) 为例，`pass@k` 衡量抽 k 个候选至少一个通过的概率，不能把 pass@10 的高分当成单次生成的提升。

先看五大维度主流数据集全景与变更回归矩阵图：

```learn-diagram
eval-datasets-svg
```

## 1. 五大核心维度主流评测数据集详解

### 1.1 通用知识与指令遵循

- **`MMLU-Pro`**：将经典 MMLU 的 4 选项扩展至 **10 选项**并大幅提升推理题比例，显著压低随机猜测红利，是当前替代旧 MMLU 的通用综合基准；
- **`GPQA Diamond`**：由领域博士编写的物理、化学、生物高难研究生级问答集，抗搜索引擎与死记硬背，专测硬核科学推理；
- **`C-Eval` / `CMMLU`**：中文语境下最常用的综合知识与多学科覆盖基准（上线面向中文用户的量化/NPU 模型时常作必测项）；
- **`IFEval`（Instruction-Following Eval）**：通过**完全可程序化验证**的客观约束（字数、段落数、禁用词、JSON/Markdown 严格格式等）检验指令遵循能力——对量化导致的格式漂移非常敏感！

### 1.2 复杂数学与深度推理

- **`AIME 2024 / 2025`**：美国数学邀请赛真题（每年 30 题，答案为精确整数），是 2025–2026 检验推理模型思考链质量的头号标尺（因样本少，评测时通常采用 `Avg@16` 或 `Avg@32` 控方差）；
- **`MATH-500`**：从 MATH 竞赛题中精选的 500 题代表子集，成本可控、区分度稳健，是推理引擎 CI / 量化回归中最常用的数学主力集；
- **`HMMT` 与 `Humanity's Last Exam（HLE）`**：面向顶尖旗舰模型的防污染高难数学与跨学科极限推理基准。

### 1.3 代码生成与真实软件工程

- **`SWE-bench Verified` / `SWE-bench Multilingual`**：直接把真实开源 GitHub 仓库与 Issue 丢进 Docker 沙箱，要求模型定位多文件代码、编写补丁并通过指定的修复与防回归测试——**评估仓库级问题修复能力，比较时还要固定工具与执行预算**；
- **`LiveCodeBench`**：持续收录 Codeforces / AtCoder / LeetCode 最新竞赛题并标注发布时间，可按模型训练截止时间筛题以降低污染风险，且包含代码生成、自修复与执行预测多子任务；
- **`HumanEval+` / `MBPP+`（EvalPlus 增强版）**：在经典函数级编程题上扩充了数十倍严苛边界测试用例，运行极快，适合作为量化与新算子上线的**快速代码冒烟集**。

### 1.4 长上下文（64K – 1M）：稀疏注意力与 KV 量化的“照妖镜”

用单针检索做冒烟测试，再按退化现象选任务。稀疏索引可能漏掉多处证据，KV 量化也可能改变长距离检索的排序。

- **`RULER`（支持可配置 4K → 128K → 1M）**：超越简单检索，涵盖**多针提取（Multi-Key/Value）、多跳变量追踪（Variable Tracking）、高频词聚合与长文问答**，可在指定任务和阈值下估计有效上下文长度；
- **`LongBench v2`**：聚焦真实长文档、长代码库与长对话的深度综合理解，告别人工合成拼接模板；
- **`MRCR`（Multi-Round Coreference Resolution）** 与 **`NoLiMa`**：前者拷打百万字多轮混杂历史中精准捞取第 `k` 次出现对象的能力，后者彻底去掉提问与答案间的字面关键词重合——专门抓出稀疏索引器“只看浅层字面匹配、漏掉语义关联块”的隐患！

### 1.5 Agent 工具调用与原生多模态

- **`BFCL v3`（Berkeley Function Calling Leaderboard）**：评测单轮/并行/多轮函数调用、缺失参数追问、JSON Schema 严格合规与防幻觉拒答，是 Agent 线上服务最核心的工具调用标尺；
- **`τ-bench / τ²-bench`**：在航空、零售、电信等模拟业务环境中检验模型多轮交互、连续调工具与严格遵守业务政策的一致性（`pass^k` 指标专门衡量连续 `k` 次都稳定的可靠性！）；
- **`Terminal-Bench` / `OSWorld`**：真实命令行运维与跨应用桌面 GUI 操作（Computer-Use）标尺；
- **原生多模态代表集**：**`MMMU` / `MMMU-Pro`**（多学科图文推理）、**`MathVista`**（视觉数学）、**`OCRBench`**（文档密集文字识别）与 **`Video-MME`**（长视频理解）——专测 `mRoPE` 与视觉编码器推理路径是否准确对齐。

## 2. 推理工程师回归速查表：按变更类型挑最小必测集

实际工程不可能每次改一行算子就全跑完上面 20 个榜单。按你的变更风险精准选组合，花最小算力守住最大底线：

| 推理工程变更类型 | 最高风险退化点 | 推荐最小必测数据集组合 |
|---|---|---|
| **权重量化（FP8 / W8A8 / W4A16 / FP4）** | 长思考链中途算错、代码语法错、JSON 括号/字段漂移 | `L1 Logits 对齐` + **`MATH-500`**（或 `AIME`）+ **`LiveCodeBench`** + **`IFEval`** + **`BFCL v3`** |
| **KV Cache 量化（C8 / C4）与稀疏索引（DSA/QSA/MSA）** | 远距注意力衰减、稀疏索引器漏召回关键块 | **`RULER`（覆盖目标上线长度如 128K/1M）** + **`MRCR`** + **`LongBench v2`** |
| **混合线性架构（GDN/SSM）状态管理与投机回滚** | Prefix Cache 状态快照错位、投机拒绝后状态污染 | 多轮前缀复用 L1 对齐 + **`MRCR`** + **`BFCL v3` 多轮** + **`MATH-500`** |
| **推理引擎升级 / 跨芯片迁移（CUDA ➔ 昇腾 NPU）** | 算子精度偏差、分形 NZ 布局错误、mRoPE 切片错位 | `L1 逐层余弦对齐` + **`MMLU-Pro`** + **`MATH-500`** + **`BFCL v3`** +（多模态加 `MMMU`） |
| **线上业务上线终审** | 通用榜高分但特定垂直领域退化 | 以上对应组合 + **业务脱敏真实日志回放集（Golden Test Set）** |

---

## 评测卷结语：从模型结构到上线验证 {#全系列结语从-0-到-47-篇的知识闭环}

回看《LLM 推理技术基础》，一次推理请求把各卷的问题串了起来。

- **卷 1–2（导读与数学计算基础）** 帮你把线性代数、张量存储视图、概率采样、数值量化、硬件存储层级与软件栈彻底夯实；
- **卷 3–4（模型结构与五大 2026 模型家族）** 带你吃透从 Tokenizer、Engram、mRoPE、MLA、MoE、Lightning Indexer 到 GLM-5.3、DeepSeek-V4/V4.1、Qwen3.8-Next、混元 HY4 与 MiniMax M2.5/M3 的真实骨架；
- **卷 5（推理理论分析）** 教你用阶段特征、Roofline、显存状态总账与多卡切分公式算穿物理极限；
- **卷 6–7（推理系统与核心算子）** 紧贴 `vllm`（V1 & MRV2）与 `vllm-ascend` 真实双栈源码，打通调度、Paged KV、并行、量化、投机、图编译与六大核心算子族；
- **卷 8（评测）** 用性能帕累托前沿、三层精度对齐与五大权威数据集为每一次工程上线加上最后一道科学保险。

愿这套知识库成为你学习、查账与一线推理工程实战中常翻常新的案头地图！

## 参考资料
- [SWE-bench: Can Language Models Resolve Real-world GitHub Issues?](https://github.com/SWE-bench/SWE-bench)
- [Hsieh et al., RULER: What's the Real Context Size of Your Long-Context Language Models?](https://github.com/hsiehjackson/RULER)
- [Berkeley Function Calling Leaderboard (BFCL)](https://gorilla.cs.berkeley.edu/leaderboard.html)
- [LiveCodeBench: Holistic and Contamination Free Evaluation of Large Language Models for Code](https://livecodebench.github.io/)
