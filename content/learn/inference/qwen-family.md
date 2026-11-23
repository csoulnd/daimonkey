---
title: "Qwen 系列：Qwen3.8-Flash-Next（Qwen4 预览）"
type: guide
domain: inference
status: active
one_liner: "拆解 Qwen3.8-Flash-Next：GDN+QSA 混合、4 路 GR 残差与 6B 激活。"
prereq: [deepseek-family]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/qwen3_5
  - https://github.com/CalvinXKY/InfraTech/tree/main/models/qwen3_vl
version: "v0.4"
---

# Qwen 系列：Qwen3.8-Flash-Next（Qwen4 预览）

通义千问（Qwen）家族在 2026 年的架构演进脉络极为清晰：从 Qwen3 时代经典的 GQA + MoE / QK-Norm，到 **Qwen3.5（397B 总参 / 17B 激活，262K）** 引入 **Gated DeltaNet（GDN）+ Gated Attention** 线性混合架构，再到作为 **Qwen4 前瞻预览的 `Qwen3.8-Flash-Next`**（内部模型类型 `qwen4_exp`），把**激活稀疏度、混合稀疏注意力与外置 N-gram 查表**推向极致。

## 1. 架构脉络与核心规格

| 型号 | 定位 | 总参数 / 外置记忆 | 单 Token 激活 | 上下文 | 核心结构标签 |
|---|---|---|---|---|---|
| **Qwen3.5（演进基线）** | 线性混合主力 | 397B（MoE 版） | 17B | 262K | **Gated DeltaNet + Gated Attention** + MoE |
| **Qwen3.8-Flash-Next** | **Qwen4 架构预览（多模态）** | **~125B 主干 + ~51B N-gram** | **仅 ~6B** | **256K** | **GDN 线性 + QSA 微块稀疏** + **4 路 GR 残差** + **51B 可卸载 N-gram** |

## 2. 标志性结构拆解

### 2.1 演进基线 Qwen3.5：`3×GDN + 1×Full` 线性混合栈

**Qwen3.5（397B 总参 / 17B 激活，262K）** 是通义家族全面拥抱混合线性注意力的里程碑——每 4 层为一组，前 3 层运行 **Gated DeltaNet（GDN）** 定长递归状态，第 4 层保留一层 **Gated Full Attention** 做全局精确召回，再接稀疏 MoE，在大幅削减 KV Cache 的同时守住了复杂推理精度：

```learn-diagram
fam-qwen-35
```

### 2.2 Qwen3.8-Flash-Next（Qwen4 预览）：`GDN + QSA`、4 路 `GR` 与 51B 外置 N-gram

作为 Qwen4 前瞻预览，**`Qwen3.8-Flash-Next`** 把线性混合、微块稀疏、多流残差与外置记忆四条路线汇成一套仅 **6B 激活** 的极轻主干：

- **混合注意力栈：`Gated DeltaNet (GDN)` + `QSA`**：大量前/中层仍由 GDN 线性层以定长矩阵状态压缩近程历史（Decode 访存恒定、不随长度 `L` 增长）；关键全局层则从 Full Attention 进一步升级为 **QSA（Qwen Sparse Attention）**，借助压缩微块索引器（Micro-block Indexer）动态筛选高相关历史片段，彻底消除 256K 下的 `O(L²)` 算力墙；
- **4 路 Gated Residual（GR）多流残差**：和 DeepSeek / GLM 的 `mHC` 异曲同工，把单条残差主干拓宽为 **4 分支动态门控残差**，在仅 6B 激活参数的超高稀疏度下维持跨层信息通量；
- **51B 外置 N-gram Embedding 表 + 极简 6B 激活**：主干 MoE 为 ~125B，外挂一张 **51B 参数的局部 N-gram 查表记忆**——依靠输入 Token ID 做确定性 `O(1)` 寻址，可**直接卸载到主机 DRAM 中并在推理前向中异步预取到 GPU/NPU**，几乎不吃宝贵 HBM。

```learn-diagram
fam-qwen-38-next
```

## 3. 推理显存与瓶颈账本

- **极低 HBM 门槛**：125B 主干做 FP8 量化仅约 ~125 GB（W4A16 甚至压到 ~70 GB 级），51B N-gram 表放主机 DRAM 预取，单机 2–4 张大显存卡即可跑通；
- **Decode 极速吞吐**：每步只读 **~6B 激活权重**，配合 GDN 定长状态大幅削减常规 KV Cache 体积，单请求 TPOT 极低，高并发下更容易通过合批把算术强度拉起；
- **需要注意的新开销**：GDN 线性层的状态更新（Chunkwise Prefill / Recurrent Decode）与 4 路 GR 残差会带来额外的片上融合需求，必须用融合 Triton / CUDA / CANN 内核避免碎小算子反复写 HBM。

## 4. 推理部署与算子适配清单

1. **GDN + QSA 混合内核支持**：确认推理框架（vLLM / SGLang）支持 `Gated DeltaNet` 的 chunked-prefill 融合核与 `QSA` 微块索引稀疏核；
2. **Prefix Cache 与线性状态快照**：与所有混合线性注意力模型一样，GDN 层的历史状态不是按 token 切片拼接的 KV 块，开启 Prefix Caching 时必须依赖框架的 **Recurrent State Checkpoint** 机制；
3. **51B N-gram 主机预取配置**：检查主机内存带宽、锁页内存配额与 PCIe 通道，确保 N-gram 异步预取能被前序层计算完全掩盖。

下一篇[混元系列：HY4 与 HY4-Flash](/learn/inference/hunyuan-family)将拆解腾讯混元 4 如何把 MLA 稀疏、SWA、4 路 iHC、分层 Engram 与 DFly2 草稿器融为一体。

## 参考与修订

数据核对日期：2026-11-23（整理自 Qwen3.5 官方发布、Qwen3.8-Flash-Next 开源预览配置及 CalvinXKY/InfraTech 模型档案）。

- [CalvinXKY/InfraTech：Qwen3.5 架构图与模型卡片](https://github.com/CalvinXKY/InfraTech/tree/main/models/qwen3_5)
- [CalvinXKY/InfraTech：Qwen3-VL 架构图（DeepStack + Interleaved-mRoPE）](https://github.com/CalvinXKY/InfraTech/tree/main/models/qwen3_vl)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：覆盖 Qwen3.5 线性混合基线与 Qwen3.8-Flash-Next（125B+51B N-gram / 6B 激活、GDN+QSA、4 路 GR 残差），配交互图 `fam-qwen-next` |
| 2026-11-23 | v0.2 | 将 4 格交互文字卡替换为 `Qwen3.8-Flash-Next` 混合层堆叠与单 Block 拓扑双主题 SVG 图（`fam-qwen-arch`） |
| 2026-11-23 | v0.3 | 升级为 InfraTech 风格可交互计算流架构浏览器（支持切换 Qwen3.5 / Qwen3.8-Flash-Next 并逐节点追踪 GDN、QSA、4 路 GR 与 51B N-gram 前向流） |
| 2026-11-23 | v0.4 | 取消顶栏跨型号切换，拆分为 `fam-qwen-35` 与 `fam-qwen-38-next` 两张独立单型号交互计算流图并下沉至各对应小节 |
