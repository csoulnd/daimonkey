---
title: "混元 HY4-Flash：MLA+SWA、LatentMoE 与分层 Engram"
type: guide
domain: inference
status: active
one_liner: "精读 HY4-Flash：1:3 MLA+SWA、LatentMoE、分层 Engram 与 DFly2。"
prereq: [hunyuan-hy4-preview]
related: []
sources:
  - https://github.com/CalvinXKY/InfraTech/tree/main/models
version: "v0.1"
---

# 混元 HY4-Flash：MLA+SWA、LatentMoE 与分层 Engram

**HY4-Flash**（总参 ~224B 含 64B Engram / 仅 **~12B 激活** · 42 层 `1 Dense + 41 MoE` · `D=3072` · `V=120,832` · 1M 上下文 · 原生多模态）是 2026 年极佳的推理工程样板：在办公与真实任务上与旗舰 HY4-Preview 持平，但单任务推理成本直降至 **1/13**、解码速度突破 **150+ tok/s**。

## 1. 五大推理加速原语拆解

1. **1:3 混合注意力（MLA 稀疏 + SWA 交替）**：前 2 层后按 **3 层 SWA 滑窗配 1 层 MLA 稀疏（IndexPool 组级选择 Top-2048）** 交替排布，将 KV Cache 压至 HY3 的 **1/24**、HY4 旗舰的 **1/6**，且避开了线性注意力复杂的 Prefix State Checkpoint 问题；
2. **LatentMoE（低维潜空间 MoE · 512 选 16 + 1 共享）**：不同于传统 MoE 在完整隐藏维运行路由专家，HY4-Flash 将 **512 个细粒度路由专家（Top-16）** 放进压缩的低维潜空间计算，在保住高路由容量的同时大幅削减激活 FLOPs 与专家通信带宽；
3. **4 路 iHC（Identity Hyper-Connections）**：在仅 `D = 3072` 的紧凑隐维上用 4 路恒等超连接保持多通道带宽；
4. **分层挂载 64B Engram（第 1 / 11 / 21 / 31 层）**：将 2-gram / 3-gram 的 64B 静态表均匀间隔 10 层插入全网——主干运行 10 层的计算窗口绰绰有余掩盖下一张子表从 Host DRAM 发起的异步 PCIe DMA 预取；
5. **内置 SigLIP2 视觉编码器 + 5 层 0.85B `DFly2` 投机草稿器**：视觉侧采用 `SigLIP2-So400m` + MLP（~0.43B 激活）；草稿侧内置 5 层 **DFly2**，**直接复用主干模型的 KV Cache 与稀疏索引**，结合 Megakernel 与 4-bit 量化实现 150+ tok/s。

```learn-diagram
fam-hy4-flash
```

## 2. 显存拆账与部署清单

- **160B HBM + 64B Host DRAM**：扣除 64B 可卸载的 Engram 表，需常驻 GPU HBM 的主干与视觉权重仅约 **160B**（FP8 下 ~160 GB，4 卡 80G 甚至双卡大显存即可跑满 1M 窗口）；
- **异构 KV 池隔离分配**：PagedAttention 分配器需对 SWA 层（固定环形滑窗页，超窗即刻回收）与 MLA 稀疏层（低秩潜向量 + IndexPool）按不同槽宽独立建池；
- **分层 DMA 预取与 DFly2 联动**：利用 L1/11/21/31 的 10 层间隔提前预取 Engram，并开启 DFly2 复用主干 KV 与稀疏索引。

下一篇[Qwen 系列：从 Qwen3.5 到 Qwen3.8-Flash-Next](/learn/inference/qwen-family)将拆解阿里如何用 GDN + QSA 与 51B N-gram 做到仅 6B 激活。

## 参考资料
数据核对日期：2026-12-08（整理自腾讯混元 HY4-Flash 公开技术资料及 InfraTech 模型档案）。

- [CalvinXKY/InfraTech：主流大模型架构索引](https://github.com/CalvinXKY/InfraTech/tree/main/models)
