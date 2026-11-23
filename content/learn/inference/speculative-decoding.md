---
title: "投机解码系统机制：Draft/MTP/Eagle 与验证回滚"
type: guide
domain: inference
status: active
one_liner: "拆解 Draft/MTP/Eagle 起草、主模型并行验证、KV 精准回滚与高并发自适应退让。"
prereq: [quantization-memory]
related: []
sources:

  - https://arxiv.org/abs/2211.17192
  - https://arxiv.org/abs/2401.15077
  - https://docs.vllm.ai/en/latest/features/spec_decode/
version: "v0.1"
---

# 投机解码系统机制：Draft/MTP/Eagle 与验证回滚

第二卷概率基础里我们已经证明了拒绝采样（Rejection Sampling）为何能让投机解码在数学上**严格无损、与目标大模型完全同分布**；第五卷 Roofline 又揭示了一个惊人的事实——在低中并发 Decode 阶段，芯片超过 90% 的矩阵计算单元其实都在闲着等权重搬运。

**投机解码（Speculative Decoding）** 的系统思想正是“废物利用”：**既然读一次大权重的时间已经花了，不如先用一个极轻的草稿器一口气猜出后面 `k` 个 token，再把这 `k+1` 个位置拼成一个小 Batch 塞进目标大模型里一次性并行验证！**

先看它在推理系统内的完整数据流与显存回滚闭环：

```learn-diagram
sys-spec-decode
```

## 1. 主流起草器（Draft）的三条工程演进路线

投机解码能不能跑快，核心取决于两个指标：**草稿器自身要足够快**、**猜中的平均接受长度（Mean Acceptance Length, `τ`）要足够长**。早期“外挂一个独立小模型（如 70B 配 7B）”在工程上非常笨重（既要对齐词表，又要额外维护一套小模型 KV Cache），如今生产系统全面转向三条更轻盈的路线：

1. **原生内置多步预测头（MTP / DFly2）**：
   - 如 DeepSeek-V3/V4、混元 **HY4-Preview（MTP）** 与 **HY4-Flash（DFly2 草稿器）**，在预训练/后训练阶段就随主干一同训练好轻量化预测头；
   - 推理期直接复用主模型最后一层隐状态，**零词表对齐风险、零额外独立大权重**，开箱即用；
2. **特征层轻量草稿头（EAGLE-2 / EAGLE-3）**：
   - 只需外挂一个极小（通常仅 1 层轻量 Decoder）的草稿头，把主干倒数层特征向量与上一词 Embedding 拼接后做轻量自回归（甚至配合动态树状草稿 Tree Attention），在代码和推理链任务上经常能做到单步平均接受 **3–5 个 token**；
3. **零算力检索式起草（N-gram / Suffix Decoding）**：
   - 直接在历史 Prompt、代码上下文或高频工具模板里匹配后缀 N-gram 当草稿，**完全不花 GPU 算力**！在代码重构、长文档编辑、RAG 摘要这类高文本复用场景下奇效惊人。

## 2. 验证、零同步提交与 KV 精准回滚

把投机解码塞进一个支持 Continuous Batching 和 PagedAttention 的生产引擎（如 vLLM V1），最难的不是数学公式，而是**状态机与显存回滚不能出错、且不能引入 CPU 同步阻塞**：

### 2.1 目标模型单次验证（Target Verification）

假设草稿器猜出了 `k = 4` 个词 `[d₁, d₂, d₃, d₄]`，ModelRunner 将 `[上步已确认末词, d₁, d₂, d₃, d₄]` 共 **5 个 token** 作为一个小片段送入目标模型前向：

- 在因果掩码下，目标模型**一次前向**同时产出这 5 个位置的精确概率分布 `p₁..p₅`；
- 紧接着在**设备端（GPU/NPU）**直接执行融合 **`RejectionSampler`** 核：
  - 若 `d₁, d₂` 被接受、`d₃` 被拒绝，则立即在 `d₃` 处从残差分布 `norm(max(0, p₃ - q₃))` 补采出正确词 `c₃`，本步共提交 **3 个合法 token `[d₁, d₂, c₃]`**；
  - 若 4 个草稿**全部被接受**，还能白赚 `p₅` 采样出的 **第 5 个 Bonus Token**——单步最多净赚 `k + 1` 个字！
  - 最差情况（第 1 个草稿就拒了），仍保证由 `p₁` 补采出 1 个合法 token，绝不空转。

### 2.2 显存管理器如何做 KV Cache 精准截断回滚？

在验证前向计算时，目标模型已经顺手把 `d₁, d₂, d₃, d₄` 的 KV 写进了物理 Block 槽位里。一旦 `d₃` 被拒绝：

- 属于 `d₁, d₂` 的 KV 槽位**直接保留**（省得下一步重算！）；
- 属于 `d₃, d₄` 的无效槽位必须**立即逻辑截断**（把请求长度回退到 `c₃` 之前；如果 `d₃, d₄` 恰好跨进了新申请的物理 Block，KV Cache Manager 立即把多余物理页归还空闲池）；
- **混合架构（GDN / Mamba）特别注意**：由于线性递归状态会原地覆盖，做投机验证前必须**保留验证前的状态快照**，待确认接受数量 `m` 后再精准步进提交，防止被拒绝的草稿永久污染递归状态！

## 3. 系统工程红线：为什么高并发下必须自适应关闭投机解码？

投机解码不是在任何流量下都稳赚不赔！它的物理前提是**“当前处于 Memory-bound，矩阵算力有富余”**：

- **低/中并发（例如 `B = 1..16`）**：批大小放大 `(k+1)` 倍后依然在 Roofline 拐点左侧，验证耗时几乎与普通 1 步持平，单用户 TPOT 实测常可飙升 **1.8×–3.0×**；
- **超高并发（例如 `B = 128..256`）**：原本普通 Decode 就已经逼近 Compute-bound 算力平台！此时强行塞进 `k+1` 倍草稿 token，验证时间会直接拉长数倍，而所有**被拒绝的草稿计算全成了纯算力浪费**，导致系统总吞吐不升反降！
- **生产最佳实践（Dynamic / Adaptive Speculation）**：调度器实时监测当前活跃批次大小 `B` 与近期平均接受率 `τ`——当 `B` 增大时动态调小 `k`（如 `5 → 3 → 1`），超过阈值自动无缝退回普通 Decode，确保全负载区间收益恒正。

至此，调度、显存、并行、长上下文、量化、投机六大系统特性全部拆解完毕。它们共同制造了一个极度动态的执行环境（变长混批、动态块表、多卡同步、可变草稿步数）——最后一篇[编译、图执行与算子边界：torch.compile、CUDA/ACL Graph](/learn/inference/compilation-execution)将揭晓现代框架如何在这个动态世界里实现**零 Host 派发开销的静态图重放**，并正式交棒给第七卷《推理核心算子与硬件后端》。

## 参考与修订

- [Leviathan et al., Fast Inference from Transformers via Speculative Decoding (ICML 2023)](https://arxiv.org/abs/2211.17192)
- [Li et al., EAGLE: Speculative Sampling Requires Rethinking Feature Uncertainty](https://arxiv.org/abs/2401.15077)
- [vLLM Speculative Decoding Documentation](https://docs.vllm.ai/en/latest/features/spec_decode/)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-23 | v0.1 | 首稿上线：拆解 MTP/DFly2/EAGLE/N-gram 三类草稿源、目标并行验证与零同步拒绝采样、KV/GDN 状态回滚以及高并发自适应退让策略，配双主题架构图 `sys-spec-decode` |
