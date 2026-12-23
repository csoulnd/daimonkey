---
title: "精度评测方法与误差归因：量化/优化无损验证与对齐"
type: guide
domain: inference
status: active
one_liner: "拆解 L1 Logits 对齐、L2 分布快筛与 L3 任务回归三层精度校验及逐层二分定位法。"
prereq: [perf-benchmark-metrics]
related: []
sources:

  - https://github.com/EleutherAI/lm-evaluation-harness
  - https://github.com/open-compass/opencompass
  - https://github.com/modelscope/evalscope
version: "v0.1"
---

# 精度评测方法与误差归因：量化/优化无损验证与对齐

同一批 100 题，两版都答对 80 题。若新版修好 10 题，同时把原来答对的 10 题改错，准确率不变，逐题对错却翻转了 20%。如果退化集中在工具调用，平均分能代替验收吗？

下图左边区分三种证据，右边用一条假设曲线示意怎样缩小排查范围。

```learn-diagram
eval-acc-svg
```

## 1. 张量接近、分布接近、任务通过，各能证明什么？ {#1-三层递进精度校验金字塔}

### L1 · 参考值接近零时，误差怎么看？ {#l1-微观数值与-logits-对齐最快定位最精准}

固定模型版本、分词结果、逻辑位置与输入前缀。逐步强制喂入相同 token，避免一个采样差异改变后续全部输入。验证移植用同精度参考，验证量化另与原精度对比。先查形状、布局及非有限值。

[PyTorch allclose](https://docs.pytorch.org/docs/2.8/generated/torch.allclose.html) 对有限值逐元素判断，第二个参数 b 是参考值。

```math
|a-b|\leq \mathrm{atol}+\mathrm{rtol}\,|b|
```

教学取 atol = 0.001、rtol = 0.01。同样差 0.005，参考为 0 时相对误差无定义，绝对差超过 0.001，失败。参考为 1 时允许 0.011，通过。实际容差应按算子、精度和参考实现确定。重复基线能估计波动，不能发现基线自身的系统性错误。

再按 token 报最大绝对误差、误差分位数和超差比例。logits 从 [1, 1.001] 变为 [1.001, 1]，余弦接近 1，按上例逐元素也通过，Top-1 却交换了。检查前两名间距，同时看同一词表上的 KL(P基线 ∥ P候选) 与 Top-k 重合度。

### L2 · 困惑度（PPL）与多项选择对数似然快筛

固定 tokenizer、滑动窗口和计分 mask。把有效目标 token 的负对数概率求和，除以有效 token 总数再取指数，得到 PPL。不能把长短不一的逐句 PPL 直接平均。

多选题还要复用同一选项模板与长度归一化规则。这些打分可省去随机生成，但平均损失会稀释少数关键位置的退化。

### L3 · 同为 80 分，哪些请求退化了？ {#l3-生成式端到端任务回归上线黄金标准}

回到开头的 100 题。按题号配对，70 题都对，10 题都错，另有 10 题退化、10 题修复。原本答对的题中有 **10/80 = 12.5%** 退化。若只修复 8 题，准确率从 80% 到 78%，下降 2 个百分点，相对下降 2.5%。

- **基准比较**沿用任务规定的提示、生成预算、采样参数、工具权限与判分器。Avg@n 汇总 n 次得分，pass@k 看 k 个候选中至少一个成功，不能混报。
- **随机波动**记录种子、重复次数和失败数。多次生成按题归组，报告配对差异和不确定性。区间跨过零仍可能包含不可接受的损失。
- **合同验收**事先约定关键子集、退化预算、超时计分和判定方法。若证据不足，保留未决结论。数值容差无法替业务决定可接受损失。

## 2. 先排雷：四类常见评测偏差 {#2-先排雷90-的假掉点都出在这-4-个坑里}

先对照同一题的输入 ID、原始生成和最终判分，排除协议差异。

1. **Chat Template**。对照系统消息、BOS、特殊 token 和工具 schema。
2. **截断**。检查 finish reason 与生成长度，区分未输出最终答案和答案错误。
3. **停用词（Stop Tokens）配置遗漏或误杀**：漏配 `<|eot_id|>` 导致复读机，或误把 `\n\n` 当停止符截断代码块；
4. **答案抽取正则（Parser）不兼容**：模型输出了 `\boxed{42}` 或等价分数，旧评测脚本的正则没抓出来被误判 0 分。

## 3. 真掉点怎么抓？逐层二分定位实战法

排除配置差异后，固定一条可复现的请求，区分地址映射错误与数值偏差。

### 误差只在换页时出现，怎样复现？ {#execution-case}

每页放 16 个位置，固定权重、分词结果、BF16 KV、TP=4 和调度顺序。两端喂入同一串 token，分别取前 8191、8192、8193 个作为输入，再强制追加相同 token。这样能对照写入旧页末格、新页首格和第二格，避免采样分叉。

先按逻辑位置还原每个 rank 的 K、V，再比对注意力输出和 logits。不同进程的物理页号可以不同。只有跨页时异常，优先查块表和掩码。若都在重复基线的误差范围内，再回到[性能评测](/learn/inference/perf-benchmark-metrics#request-case)做同负载复测。

1. **固定单条能复现差异的 Prompt**，开启调试 Hook，在基线与待测后端同时 dump 每一层（`Embedding → Layer 0..L-1 → Final Norm → LM Head`）的输出张量；
2. **抽查中间层**，同时比较最大绝对误差与余弦相似度。
   - 用基线重复运行的波动与任务容差判断偏差，单一相似度阈值不能排除局部错误。
   - 若误差出现后持续可见，可用二分缩小范围。若误差会减弱或抵消，逐层检查首次异常。
3. **在异常层重放相同输入**。先比较 Norm、QKV、RoPE 与 Attention，再查输出投影、跨卡归约和 FFN。用参考算子替换可疑节点，观察差异能否复现或消失。

## 4. 主流开源精度评测框架

[lm-evaluation-harness](https://github.com/EleutherAI/lm-evaluation-harness/blob/main/docs/task_guide.md) 的任务定义区分 loglikelihood 与 generate_until。使用 OpenCompass、EvalScope 或 LightEval 时也要核对实际任务配置、抽取器和聚合方式。保存版本与逐题判分，才能重算[数据集](/learn/inference/mainstream-datasets)上的差异。

## 参考资料
- [EleutherAI: lm-evaluation-harness](https://github.com/EleutherAI/lm-evaluation-harness)
- [OpenCompass Evaluation Platform](https://github.com/open-compass/opencompass)
- [ModelScope EvalScope](https://github.com/modelscope/evalscope)
