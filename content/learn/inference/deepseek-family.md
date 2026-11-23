---
title: "DeepSeek 系列：V4、V4-Flash 与 V4.1-Flash"
type: guide
domain: inference
status: active
one_liner: "拆解 DeepSeek-V4 与 V4.1-Flash：CED、CSA2、FP4 KV 与 Engram。"
prereq: [glm-family]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro
  - https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash
version: "v0.4"
---

# DeepSeek 系列：V4、V4-Flash 与 V4.1-Flash

如果说 DeepSeek-V3 / V3.2 凭借 **MLA + 细粒度 MoE + Lightning Indexer（DSA）** 重新定义了 2025 年的大模型推理效率标准，那么 2026 年的 **DeepSeek-V4** 与 **DeepSeek-V4.1-Flash** 则把“算软硬一体协同省显存、省算力”推向了新极限——尤其是面向 **Agent 重输入、1M 上下文** 的革命性非对称架构。

## 1. 产品线定位与核心规格

| 型号 | 定位 | 总参数 / 外置记忆 | 单 Token 激活 | 上下文 | 核心架构标签 |
|---|---|---|---|---|---|
| **DeepSeek-V4-Pro** | 超大规模高难推理旗舰 | **~1.6T** | ~49B | 1M | Hybrid Attention（**CSA + HCA**）+ MoE + **mHC** |
| **DeepSeek-V4-Flash** | 通用低时延高性价比 | **~284B** | ~13B | 1M | Hybrid Attention（**CSA + HCA**）+ MoE + **mHC** |
| **DeepSeek-V4.1-Flash** | 重输入 Agent / Coding 专精（多模态） | **~552B 主干 + ~196B Engram** | **Prefill 8B / Decode 16B** | 1M | **CED（20 编 + 20 解）** + **MLA + CSA2** + **FP4 KV** + **196B Engram** |

## 2. 标志性结构拆解

### 2.1 DeepSeek-V4-Pro（1.6T 旗舰）：Hybrid Attention（CSA + HCA）与 mHC

旗舰版 **DeepSeek-V4-Pro（~1.6T 总参 / ~49B 激活）** 不再只用单一全局注意力，而是把 **CSA（Compressed Sparse Attention，压缩稀疏注意力）** 与局部/层次注意力 **HCA** 混排，并引入 **mHC（Manifold-Constrained Hyper-Connections）** 多流残差约束，让 1.6T 超大参数规模在 32T+ 语料与 1M 上下文下保持稳定收敛与高推理吞吐：

```learn-diagram
fam-ds-v4-pro
```

### 2.2 DeepSeek-V4-Flash（284B / 13B）：单机 8 卡高并发主力

与 V4-Pro 同源的 **DeepSeek-V4-Flash（~284B 总参 / 仅 ~13B 激活）** 保留了相同的 **CSA + HCA 混合稀疏栈与 mHC 残差约束**，但把总参数与激活量大幅压缩到单机 8 卡即可轻松落地的甜点区间——FP8 权重约 284 GB，为长上下文 KV 池与高并发 Batch 留出充裕显存：

```learn-diagram
fam-ds-v4-flash
```

### 2.3 DeepSeek-V4.1-Flash 的四大极限推理设计

面向 Agent 与代码库分析（动辄几十万 token 输入、几百 token 输出），**DeepSeek-V4.1-Flash** 几乎把前卷学过的每项优化都做到了极致：

1. **CED（Causal Encoder-Decoder）实现 Prefill / Decode 非对称激活**：
   把 40 层 Transformer 拆成 **20 层 Causal Encoder + 20 层 Decoder**——Prefill 读取海量输入时仅激活 **8B 参数**（大幅砍低超长 Prompt 的 TTFT），进入 Decode 逐步生成高质量代码与推理链时再激活 **16B 参数**！
2. **CSA2 三态稀疏层 + 分层索引器（Hierarchical Sparse Indexer）**：
   把各注意力层静态划分为三种模式——**`Full`（全计算） / `Reindex`（重建 Top-K 索引） / `Reuse`（直接复用前层索引与主 KV）**；深层索引器只在浅层筛选出的候选池里进一步精选，把 1M 长度下的索引算力彻底封顶。
3. **MLA + FP4 KV Cache（E2M1 格式）**：
   在 MLA 本身已高度压缩潜向量的基础上，把缓存进一步量化到 **FP4（E2M1）**，整个 40 层模型每 token 的全局 KV 占用被压缩到惊人的 **~890 字节**！（意味着 100 万 token 的完整上下文 KV Cache 也只需要 **~0.85 GB** 显存！）
4. **~196B 独立 Engram 条件记忆**：
   把庞大的静态知识、代码模板与语言搭配卸载到 196B 静态 N-gram 条件记忆表中——地址确定、不增主干矩阵算力，支持主机 DRAM 异步预取。

```learn-diagram
fam-ds-v41-flash
```

## 3. 推理显存与瓶颈账本

- **V4-Pro（1.6T / 49B）**：典型多机大 EP（Expert Parallelism）+ PD 分离部署，依赖高带宽 RDMA（All-to-All）与 DeepEP 通信计算重叠；
- **V4-Flash（284B / 13B）**：FP8 下约 ~284 GB，单机 8 卡即可轻松落地，13B 激活让 Decode 吞吐极高；
- **V4.1-Flash（552B 主干 + 196B Engram）**：账本必须分成两块算——**552B 主干权重按量化后放多卡 HBM**，**196B Engram 静态表可卸载至主机大 DRAM 靠确定性异步预取**；加上 ~890 B/token 的 FP4 KV，整套系统把传统长上下文的“KV 显存墙”几乎夷为平地。

## 4. 推理部署与算子适配清单

1. **CED 与非对称批调度**：V4.1-Flash 的 Prefill（8B）与 Decode（16B）计算图与激活路径不同，非常契合 **PD 分离（Prefill-Decode Disaggregation）** 分别调优硬件配比；
2. **CSA2 + FP4 KV 定制算子**：需依赖支持 FP4 E2M1 反量化融合与分层 Top-K 分页索引的专用内核（如 FlashMLA / DeepGEMM 及对应昇腾 CANN 算子）；
3. **Engram 主机预取流水线**：部署 196B Engram 时务必开启 Pinned Memory（锁页内存）与提前 1~2 层发起的异步 PCIe DMA 预取，防止主机查表拖慢设备主干。

下一篇[Qwen 系列：Qwen3.8-Flash-Next](/learn/inference/qwen-family)将拆解阿里如何用 GDN 线性注意力、QSA 微块稀疏与 51B N-gram 做到仅 6B 激活。

## 参考与修订

数据核对日期：2026-11-23（整理自 DeepSeek V4 官方模型卡、V4.1-Flash 公开架构披露及 CalvinXKY/InfraTech 模型档案）。

- [CalvinXKY/InfraTech：DeepSeek-V4 架构图与模型卡片](https://github.com/CalvinXKY/InfraTech/tree/main/models/deepseek_v4)
- [Hugging Face：DeepSeek-V4-Pro 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro)
- [Hugging Face：DeepSeek-V4-Flash 模型卡](https://huggingface.co/deepseek-ai/DeepSeek-V4-Flash)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：覆盖 DeepSeek-V4-Pro/Flash（CSA+HCA+mHC）与 V4.1-Flash（CED 非对称 8B/16B、CSA2、FP4 KV ~890 B/token 与 196B Engram），配交互图 `fam-deepseek-ced` |
| 2026-11-23 | v0.2 | 将 4 格交互文字卡替换为 `DeepSeek-V4.1-Flash` CED 纵贯架构拓扑双主题 SVG 图（`fam-deepseek-arch`） |
| 2026-11-23 | v0.3 | 升级为 InfraTech 风格可交互计算流架构浏览器（支持切换 V4-Pro / V4-Flash / V4.1-Flash 并逐节点追踪 CED、CSA2 与 Engram 前向流） |
| 2026-11-23 | v0.4 | 取消顶栏跨型号切换，拆分为 `fam-ds-v4-pro`、`fam-ds-v4-flash`、`fam-ds-v41-flash` 三张独立单型号交互计算流图并下沉至各对应小节 |
