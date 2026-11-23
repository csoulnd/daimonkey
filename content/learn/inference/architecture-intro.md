---
title: "本章导读：从 token 到 logits"
type: guide
domain: inference
status: active
one_liner: "建立现代 Decoder-only 模型的主干数据流、Prefill/Decode 形状账本与本卷八篇地图。"
prereq: [inference-stack]
related: []
sources:
  - https://arxiv.org/abs/1706.03762
version: "v0.3"
---

# 本章导读：从 token 到 logits

上一卷《数学与计算基础》补齐了矩阵乘法、张量布局、采样概率、数值量化和软硬件栈。进入「模型结构」卷，我们把这些积木真正装配成一台大语言模型，回答一个贯穿整个推理工程的问题：

> **一条用户消息（含系统提示词、工具定义或多轮对话）进到模型里，究竟经过了哪些子模块、每一步的张量形状怎么变、哪些状态会随生成不断增长？**

本篇以当前主流的 **Pre-Norm、自回归 Decoder-only 架构** 为主干，建立全卷统一的符号约定与形状账本，对比三种 Transformer 骨架，并给出涵盖 Agent 协议、激活函数、条件记忆（N-gram）与动态稀疏索引（Lightning Indexer）等现代演进的全卷学习地图。

## 1. 先沿主干走一遍：Prefill 与 Decode 的形状全景

现代大模型虽然在注意力变体、激活函数、MoE 或稀疏索引上不断推陈出新，但主干数据流始终高度规整：输入先经协议化切分成整数 ID，再经查表进入隐藏维 `D` 的残差主干，穿过 `L` 个结构块（Block）后，最后经输出头（LM Head）映射回词表维 `V` 的 logits。

在下方交互图中切换 **① Prefill** 与 **② Decode 单步**，并点击任意模块查看该处张量形状、KV 状态变化与对应章节：

```learn-diagram
arch-transformer-flow
```

读懂这张主干图，只需死守三条结构铁律：

- **残差主干维度恒定为 `D`**：无论中间每个 Block 内部是 MHA、GQA、MLA、Dense FFN、MoE 还是注入了 N-gram 查表记忆，它的输入和输出都必须回到 `[B, S, D]`（打包形态为 `[T, D]`），才能与残差直连相加；
- **区分“层深度”与“序列位置”两种顺序**：网络沿 `L` 层串行加深；而在同一层内，Prefill 可以把已知输入的所有 `S` 个位置并行算出，Decode 则每轮只新进 `1` 个 query token，却要回看全部历史 KV；
- **区分“结构定义”与“执行路径”**：数学上 LM Head 对每个位置都产生 `[B, S, V]`，但推理引擎在 Prefill 结束时通常只对每条序列**最后一个有效 token** 计算输出头，避免白白物化整段 `[B, S, V]` 的巨型 logits 张量。

## 2. 统一本卷符号与三类显存状态账本

为了在后续七篇里零歧义地追踪形状和源码，全卷统一以下符号约定（矩阵乘法统一写作 `Y = XW`，`W` 按 `[输入维, 输出维]` 记；阅读 PyTorch `nn.Linear` 源码时注意权重按相反顺序 `[O, I]` 存储）：

| 符号 | 含义 | 易混辨析 |
|---|---|---|
| `B` / `S` / `T` | 批大小 / 单条序列长度 / 打包总有效 token 数 | 变长 batch 去 padding 打包后常用 `[T, D]` 替代 `[B, S, D]` |
| `D` / `I` | 隐藏特征维（`hidden_size`） / FFN 中间维 | `I` 常见于门控 FFN（约 `8/3 D`），切勿与词表大小 `V` 混淆 |
| `Hq` / `Hkv` | Query 头数 / KV 头数 | MHA 中两者相等；GQA/MQA 中 `Hkv < Hq` |
| `d` / `dv` | QK 每头维度 / V 每头维度 | 常见相等，但在 MLA 等结构中允许 `d ≠ dv` |
| `V` / `L` | 词表大小 / Transformer 层数 | `V` 只出现在输入查表和最终 LM Head（及 MTP 头） |

把模型结构里的全部张量按**生命周期与增长规律**分进三本账，后续看显存与代价模型就不会乱：

1. **静态权重（Weights）**：加载后固定常驻 HBM（若采用 DeepSeek Engram 这类超大静态 N-gram 查表，还可按确定性地址卸载到主机 DRAM 异步预取）；
2. **临时激活（Activations）**：只在当前层计算期间存活，随本轮并发处理的 token 数 `T` 线性变化，算完即释放或复用；
3. **动态状态缓存（KV Cache / 压缩潜向量）**：跨 Decode 步持续累积，随序列长度与并发请求数同步膨胀——这也是 GQA、MLA、KV8 量化与稀疏注意力诞生的根本驱动力。

## 3. 用一个极小模型手算整条前向形状

取一个极简玩具配置：`B = 1`、`S = 3`、`D = 8`、`Hq = Hkv = 2`（每头 `d = 4`）、`I = 16`、`V = 32`：

```text
1. 输入 Token IDs:        [1, 3]                           （整数索引）
2. Embedding 查表:        [1, 3] → [1, 3, 8]               （表形状 [32, 8]）
3. Q/K/V 投影与拆头:      [1, 3, 8] → Q, K, V 各自 [1, 2, 3, 4]
4. 自注意力打分与汇总:    Q @ Kᵀ → [1, 2, 3, 3] → Softmax @ V → [1, 2, 3, 4]
5. 合头 + O 投影 + 残差:  [1, 2, 3, 4] → [1, 3, 8]
6. 门控 FFN (SwiGLU):     [1, 3, 8] → gate/up [1, 3, 16] → down [1, 3, 8] + 残差
7. Final Norm + LM Head:  取末位 [1, 1, 8] @ [8, 32] → [1, 1, 32]（下一 token logits）
```

在进入下一轮 Decode 时，输入变成新生成的 `1` 个 token `[1, 1]`，此时 `Q` 是 `[1, 2, 1, 4]`，而追加新条目后的 `K / V` 缓存变成 `[1, 2, 4, 4]`，打分矩阵随之变为 `[1, 2, 1, 4]`——**query 长度与 KV 长度从此分道扬镳**，看推理源码时必须始终分开记录。

## 4. 三种 Transformer 骨架的本质区别

“Decoder-only”不只是类名的差别，它直接决定了注意力掩码形态、信息流方向与推理期能否逐 token 复用 KV Cache。切换下方交互图对照三种骨架的可见性矩阵：

```learn-diagram
arch-skeleton-compare
```

当前通用大语言模型几乎全部收敛到 **Causal Decoder-only**，因为单主干结构统一、预训练效率高，且因果下三角掩码天然保证“历史 token 的 Key/Value 永远不会被后续 token 改写”，让 KV Cache 追加和 Prefix Cache 跨请求复用成为可能。

## 5. 本卷八篇如何衔接（含现代 LLM 新结构落点）

围绕上面这条从文本到 logits 的数据流，本卷其余七篇依次拆解每一个环节，并把近年来 Agent 应用与大模型架构的新演进精准落到各自所属的模块中：

| 顺序 | 章节 | 解决什么核心问题 | 涵盖的经典与前沿重点 |
|---|---|---|---|
| 1 | [Tokenizer 与 Chat Template](/learn/inference/tokenizer) | 文本与多轮/Agent 协议如何变成 Token ID 序列 | BPE 子词切分、**System Prompt**、**Tool Call / Function Calling 与 `<think>` 特殊标记协议**、停止条件、Prefix Cache 敏感性 |
| 2 | [词嵌入、N-gram 条件记忆与输出头](/learn/inference/embedding) | 离散 ID 如何进出连续向量空间，以及静态查表边界 | Token Embedding、权重共享、词表并行 Softmax、LM Head 与 **MTP（多 Token 预测头）**、**DeepSeek Engram（N-gram 条件记忆查表与主机预取）** |
| 3 | [位置编码：RoPE、mRoPE 与长度外推](/learn/inference/positional-encoding) | 无序点积如何感知一维文本与多模态时空位置 | RoPE 旋转对、相对距离注入、多模态 **mRoPE**、位置插值与 YaRN/NTK 外推 |
| 4 | [注意力及其变体](/learn/inference/attention-variants) | 跨 token 信息交换与单步 KV 维度压缩 | 缩放点积与因果 mask、**MHA → MQA → GQA → MLA（低秩潜在缓存与矩阵吸收）**、混合/线性注意力接口 |
| 5 | [FFN、激活函数、Norm 与残差](/learn/inference/ffn-norm) | 逐 token 非线性特征变换与深层数值稳定 | **常见激活函数（ReLU / ReLU² / GELU / SiLU / SwiGLU / GeGLU）**、门控 FFN 融合、LayerNorm vs RMSNorm、Pre-Norm 与 QK-Norm |
| 6 | [MoE：路由、专家与推理影响](/learn/inference/moe) | 参数量暴涨时如何只激活一小部分计算 | Top-k 路由与共享专家、总参/激活参/驻留显存三本账、负载均衡与 Grouped GEMM、**MoE（条件计算）与 Engram（条件记忆）双轴稀疏对照** |
| 7 | [长上下文结构](/learn/inference/long-context-structure) | 上下文拉到 128K–1M 时如何突破 `O(L²)` 瓶颈 | 外推 vs 压缩 vs 稀疏注意力三分法、Sliding Window、分块稀疏（NSA）、**DeepSeek Lightning Indexer（DSA 动态 Top-K 索引稀疏）** 与不规则访存代价 |

## 读懂一个新模型架构时的四个问题

拿到一篇新模型技术报告或打开一份 `modeling_*.py` 源码时，不必被几十个超参吓到，按顺序问完这四个问题就能把结构看透：

1. **输入输出协议变了吗？**（Tokenizer 词表大小 `V`、Chat Template 中的 System/Tool/Thinking 标记、是否有 MTP 多预测头）
2. **跨 token 怎么交换信息、缓存存什么？**（GQA 的 `Hq/Hkv` 比、MLA 潜向量维数、是否引入 Sliding Window / Linear Attention / Lightning Indexer 稀疏索引）
3. **逐 token 变换怎么省算力或扩容量？**（激活函数与门控 FFN 宽度、是否 MoE 及总专家/激活专家数、是否引入 Engram N-gram 条件记忆查表）
4. **哪些改动改变了推理瓶颈？**（是压低了 KV Cache 显存、减少了 Decode 权重读取，还是引入了新的跨卡通信/不规则索引访存）

下一篇从整条链路的起点出发：[Tokenizer 与 Chat Template](/learn/inference/tokenizer)。

## 参考与修订

- [Vaswani et al., Attention Is All You Need](https://arxiv.org/abs/1706.03762)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：Decoder-only 形状主干图（静态 SVG）、符号表、三种 Transformer 骨架对照与自测 |
| 2026-11-23 | v0.3 | 统一为双主题原生交互图风格（`arch-transformer-flow` 支持 Prefill/Decode 形状追踪、`arch-skeleton-compare` 展示三种掩码矩阵）；按最新大模型架构更新全卷八篇地图（明确 Agent Tool Call/System Prompt、激活函数、DeepSeek Engram N-gram 与 Lightning Indexer DSA 归属）；移除自测 |
