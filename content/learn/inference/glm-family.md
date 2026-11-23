---
title: "GLM 系列：GLM-5.3 与 GLM-5.3-Flash"
type: guide
domain: inference
status: active
one_liner: "拆解 GLM-5.3 与 5.3-Flash：DSA+IndexShare、线性稀疏混合与 mHC。"
prereq: [model-families-intro]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.4"
---

# GLM 系列：GLM-5.3 与 GLM-5.3-Flash

智谱（Z.ai）的 GLM-5 世代完成了从传统 GQA 向 **MLA + 稀疏注意力 + 高稀疏 MoE** 的关键跨越：年初的基座 GLM-5（744B 总参 / 40B 激活，前 3 层 Dense + 路由/共享专家 Top-8）率先将注意力替换为 **MLA(DSA)**；随后的 **GLM-5.3** 与全新重设计底座 **GLM-5.3-Flash / FlashX** 则直奔 1M 超长上下文、原生多模态与高吞吐 Agent 工程场景。

## 1. 双轨定位与规格对照

| 型号 | 定位 | 总参数 / 激活参数 | 上下文 / 输出 | 注意力与核心创新 |
|---|---|---|---|---|
| **GLM-5（基座参考）** | 初代 5 系旗舰 | ~744B / ~40B | 200K | 前 3 层 Dense + MoE（Top-8 + 共享专家）、MLA(DSA) |
| **GLM-5.3** | 复杂编码与 Agent 旗舰 | ~753B / ~40B | **1M** | MoE 旗舰主干 + **DSA + IndexShare**（跨块复用索引器） |
| **GLM-5.3-Flash / FlashX** | 高吞吐低成本多模态主力 | **320B / 18B** | **1M / 128K 输出** | **Linear + Sparse 混合注意力** + **IndexPool** + **mHC** + 原生多模态 |

## 2. 标志性结构拆解

### 2.1 GLM-5（基座参考）：从 GQA 跨越到 MLA(DSA) + 细粒度 MoE

作为 GLM-5 世代的起点，**GLM-5（744B 总参 / 40B 激活，78 层）** 确立了该家族的核心骨架：前 3 层保持 Dense FFN 稳住早期特征提取，后 75 层全面切换为 **MLA + DeepSeek Sparse Attention（DSA）+ 256 路由专家 Top-8 + 共享专家 + MTP**。点击下方架构图任意计算节点，可逐步追踪单层张量变换：

```learn-diagram
fam-glm-5
```

### 2.2 GLM-5.3 的 `IndexShare`：砍掉稀疏索引器本身的重复算力

上一卷讲过，DeepSeek Sparse Attention（DSA）的 Lightning Indexer 虽然很轻，但当上下文拉到 **1M** 且每层都各自算一遍索引打分时，索引器本身的累计开销也会凸显出来。**GLM-5.3** 在此基础上采用 **IndexShare**——让相邻稀疏注意力块**共享并复用同一个 Indexer 的选词结果**，直接省掉大量重复打分 FLOPs：

```learn-diagram
fam-glm-53
```

### 2.3 GLM-5.3-Flash 的三件套：`Linear + Sparse`、`IndexPool` 与 `mHC`

**GLM-5.3-Flash** 并非把 GLM-5.3 简单剪枝缩小，而是面向推理经济性重新设计的原生多模态底座（30T 多模态语料预训练）：

- **Hybrid Attention（Linear + Sparse 混合栈）**：用线性注意力的定长递归状态吃掉局部与中程依赖，只把全局跨段检索交给稀疏注意力层，直接把注意力计算量较 GLM-5.3 压低 **~3.01×**；
- **IndexPool（加权池化压缩索引缓存）**：1M 长度下，连 Indexer 自己的 Key 缓存也会变得庞大；IndexPool 通过加权池化压缩索引缓存向量，配合混合注意力把整模 KV Cache 体积较 GLM-5.3 压低 **~4.44×**；
- **mHC（Manifold-Constrained Hyper-Connections）**：把单路残差流升级为受流形约束的多流超连接，在仅 18B 激活参数与 320B 总参规模下保持跨模态、长程推理的训练与收敛稳定性。

```learn-diagram
fam-glm-53-flash
```

## 3. 推理显存与瓶颈账本

- **GLM-5.3（~753B / 40B）**：FP8 权重约需 750+ GB 显存，属于典型多机 / 8–16 卡集群部署档位；1M 场景的瓶颈重点在长上下文 Indexer + 稀疏 MLA 访存与 EP 跨卡通信；
- **GLM-5.3-Flash（320B / 18B）**：FP8 权重约 ~320 GB（单机 8 卡 80G/96G 即可充裕部署并留出超大 KV 池），单步激活仅 18B，KV 体积缩至 5.3 的不到四分之一；搭配 **FlashX** 极速推理档位可面向 200+ tokens/s 的高响应 Agent 与视觉编程循环。

## 4. 推理部署与算子适配清单

1. **关注混合层 KV / State 双管理器**：部署 GLM-5.3-Flash 时，推理引擎必须同时维护**线性层的定长递归 State** 与**稀疏层的 Paged KV + IndexPool 缓存**（注意 Prefix Cache 复用时线性层需要状态快照 checkpoint，不能只靠块表拼接）；
2. **核对 IndexShare / DSA 融合内核**：确认 vLLM / SGLang 或昇腾适配层已开启对应稀疏索引内核，避免长上下文回退到稠密算子；
3. **多模态预处理与 128K 长输出调度**：Flash 原生支持图文/视频/文件交错输入，需防范视觉编码器与 Prefill 抢占调度气泡，并合理配置 128K 长输出的 KV 抢占水位。

下一篇[DeepSeek 系列：V4、V4-Flash 与 V4.1-Flash](/learn/inference/deepseek-family)将拆解 DeepSeek 在 CED 非对称激活、CSA2 与 196B Engram 上的极限推理设计。

## 参考与修订

数据核对日期：2026-11-23（整理自智谱 Z.ai 官方发布、技术文档及 InfraTech 开源模型架构档案）。

- [CalvinXKY/InfraTech：GLM-5 架构图与模型卡片](https://github.com/CalvinXKY/InfraTech/tree/main/models/glm_5)
- [智谱开放平台：GLM-5 系列模型文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：覆盖 GLM-5 基座脉络、GLM-5.3（DSA+IndexShare）与 GLM-5.3-Flash（Linear+Sparse+IndexPool+mHC）架构与部署清单，配交互图 `fam-glm-compare` |
| 2026-11-23 | v0.2 | 将 4 格交互文字卡替换为 `GLM-5.3` vs `GLM-5.3-Flash` 双栏架构拓扑双主题 SVG 图（`fam-glm-arch`） |
| 2026-11-23 | v0.3 | 升级为 InfraTech 风格可交互计算流架构浏览器（支持切换 GLM-5 / 5.3 / 5.3-Flash 并逐节点追踪前向张量流） |
| 2026-11-23 | v0.4 | 取消顶栏跨型号切换，拆分为 `fam-glm-5`、`fam-glm-53`、`fam-glm-53-flash` 三张独立单型号交互计算流图并下沉至各对应小节 |
