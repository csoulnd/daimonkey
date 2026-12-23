---
title: "Qwen 系列：Qwen3.8-Flash-Next（Qwen4 预览）"
type: guide
domain: inference
status: active
one_liner: "拆解 Qwen3.8-Flash-Next：GDN+QSA 混合、4 路 GR 残差与 6B 激活。"
prereq: [hunyuan-hy4-flash]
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

**同一条请求又来一个 token，为什么 L2 改写旧状态，L3 却要追加一行？** [Qwen3.5-397B-A17B 文本配置](https://huggingface.co/Qwen/Qwen3.5-397B-A17B/blob/main/config.json) 的 60 层主干按 3+1 重复。零基 L0–2 各自保存 Gated DeltaNet 的卷积历史和递归矩阵，L3 单独保存 Full GQA 的 K/V。每层传给下一层的是隐藏表示，各层的缓存留在本层。

先追加两步，再模拟只漏恢复 L2 的递归矩阵。切换到 L3 对照可见位置数。图中保持其他输入不变，以便隔离误差，真实网络的后续层也会受上游变化影响。

```learn-diagram
fam-qwen-35
```

**分块算和逐步算，什么时候能接上？** 起始递归矩阵、卷积历史、输入顺序与门控相同，且块间正确传递末态时，两种算法表达同一递推，浮点舍入仍可能不同。[Transformers v5.5.0 参考实现](https://github.com/huggingface/transformers/blob/v5.5.0/src/transformers/models/qwen3_5_moe/modeling_qwen3_5_moe.py#L287-L485) 在本层已有缓存且输入长度为 1 时走增量路径。该版本的 chunk 分支传入 `initial_state=None`，不能据此假定任意多 token 续块会自动接上已有状态。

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
2. **混合缓存与前缀复用**。缓存管理器要在同一前缀边界找齐逐位置缓存和各 GDN 层的卷积、递归状态，或补算缺失部分。单份 GDN 状态大小固定，保留多个检查点仍要额外空间。实际页布局、状态精度和复用粒度依后端而定。
3. **51B N-gram 主机预取配置**：检查主机内存带宽、锁页内存配额与 PCIe 通道，确保 N-gram 异步预取能被前序层计算完全掩盖。

下一篇也是本卷压轴篇——[MiniMax 系列：M2.5 / M2.7 到 M3](/learn/inference/minimax-family)将复盘 MiniMax 极具特色的架构钟摆演进。

## 参考资料
数据核对日期：2026-11-23（整理自 Qwen3.5 官方发布、Qwen3.8-Flash-Next 开源预览配置及 CalvinXKY/InfraTech 模型档案）。

- [CalvinXKY/InfraTech：Qwen3.5 架构图与模型卡片](https://github.com/CalvinXKY/InfraTech/tree/main/models/qwen3_5)
- [CalvinXKY/InfraTech：Qwen3-VL 架构图（DeepStack + Interleaved-mRoPE）](https://github.com/CalvinXKY/InfraTech/tree/main/models/qwen3_vl)
