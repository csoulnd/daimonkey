---
title: "GLM-5.4：Loop Transformer、Damp Gates 与混合 KV"
type: guide
domain: inference
status: active
one_liner: "拆解 GLM-5.4 的 26–28×2–24 权重共享循环深度、Damp Gates 与混合 KV。"
prereq: [glm-53-flash]
related: []
sources:
  - https://z.ai/blog
  - https://docs.bigmodel.cn/cn/guide/models/text/glm-5
version: "v0.1"
---

# GLM-5.4：Loop Transformer、Damp Gates 与混合 KV

2026 年 11 月发布的 **GLM-5.4** 打破了传统 Transformer 每层仅执行一次的静态深度范式：它基于 ~750B 的 GLM-5 预训练基座，通过持续预训练改造为首款旗舰 **Loop Transformer**，在不膨胀物理权重显存的前提下把推理深度推向 **2T–3T 参数级** 上限。

## 1. 精确 `26–28×2–24` 分段拓扑（78 物理层 → 106 有效执行层）

- **Prelude（L1–L26，执行 1 次）**：处理文本与原生多模态（最高 `4096×4096` 图像/视频）特征，构造初始深层表示；
- **Loop Block（L27–L54，28 层权重共享 × 2 次循环）**：Pass 1 建立全局上下文与推理骨架，Pass 2 复用同一组物理权重回流精炼与自校正，把大量多跳思考压缩在隐空间（Implicit Depth）内；
- **Coda（L55–L78，执行 1 次）**：接收第 2 轮精炼特征并完成最终输出投影（支持 1M 上下文 / 128K 输出）。

## 2. 解决循环架构瓶颈的三项核心工程机制

1. **Damp Gates（逐 Token 门控渐进更新）**：为每轮循环引入独立逐 Token 门控控制残差写回步长——Pass 1 采用保守小门控稳定激活范数（防循环爆炸与分布漂移），Pass 2 放开门控宽度充分写入精炼特征；
2. **Hybrid KV Cache（跨循环全局稀疏 KV 共享 + 局部滑窗）**：Pass 2 直接复用 Pass 1 已选出的全局稀疏 KV，仅在局部滑动窗口内维护 Pass 2 新生成的独立 KV，避免 1M 场景下 KV 显存翻倍；
3. **跨循环稀疏索引复用**：Pass 2 直接复用 Pass 1 的 DSA 稀疏索引，省去二次 1M 检索算力。

```learn-diagram
fam-glm-54
```

## 3. 显存账本与推理部署要点

- **以单步算力换显存容量**：物理权重仍维持 ~750 GB（FP8），KV 几乎不因循环翻倍；代价是中间 28 层执行两遍带来单 Token 算力与读权重带宽上升，经融合核优化后离峰可达 ~200 tok/s、高负载约 70–80 tok/s；
- **双流注意力与融合核**：循环层 Pass 2 需支持「全局稀疏 Paged KV + 局部滑窗 KV」双流重叠注意力，以及 Fused Gated Residual Add；
- **防范 Marathon Thinking 尾延迟**：隐空间循环叠加显式 Thinking 在高歧义任务上偶发超长反思，线上服务需配置思考预算（Effort Level）与最大输出截断水位。

下一篇[DeepSeek-V4 与 V4-Flash：CSA+HCA 混合稀疏与 mHC](/learn/inference/deepseek-v4)将进入 DeepSeek 家族拆解。

## 参考资料
数据核对日期：2026-12-08。

- [Z.ai Technical Blog：GLM-5.4 & Loop Transformer](https://z.ai/blog)
- [智谱开放平台：GLM-5 系列文档](https://docs.bigmodel.cn/cn/guide/models/text/glm-5)
