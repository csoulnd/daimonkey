---
title: "MoE：路由、专家与推理影响"
type: guide
domain: inference
status: active
one_liner: "拆解 MoE 路由、三本参数账、热点木桶效应、Grouped GEMM 通信，以及与 Engram 的双轴稀疏对照。"
prereq: [ffn-norm]
related: []
sources:
  - https://arxiv.org/abs/2401.04088
  - https://arxiv.org/abs/2412.19437
version: "v0.3"
---

# MoE：路由、专家与推理影响

**为什么每个 token 都只选两个专家，有时一张卡却要干三倍的活？** MoE（Mixture of Experts）把一个大 FFN 拆成多个专家。Top-k 限定单个 token 访问几个路由专家，哪些专家一起被选中、它们放在哪张卡上，才决定这一批任务落到哪里。

## 1. 从 Token 到专家再回来：MoE 的五步执行链

输入隐藏态 `X [T, D]` 进入 MoE 层后，经历一条清晰的五步流水：

1. **Router 打分**：一个轻量线性层 `[T, D] @ [D, E] → [T, E]` 给每个 token 算出 `E` 个专家的路由分数；
2. **Top-k 选择与权重归一化**：为每个 token 挑出分数最高的 `k` 个专家 ID，并在选出的 `k` 项上做归一化（如 Softmax 或 Sigmoid 归一化）得到组合权重 `w`；注意部分架构（如 DeepSeek-V3）采用“无辅助损失的动态偏置均衡”——**选专家时加偏置防热点，加权汇总时只用原始无偏置权重**，路由索引与组合权重并非同一变量！
3. **Dispatch**：按目标专家重排 token。若专家分布在不同设备，还要把激活送到目标卡，可使用 All-to-All 等方式。
4. **Grouped GEMM**：各专家收到的 token 数随路由变化，可以把多个不同形状的矩阵乘组织起来执行。
5. **Combine**：把各专家结果送回对应 token 并按权重加和，恢复 `[T,D]`。若模型还配置了共享专家，再合入该分支的结果。

## 2. 必须分开算的三本账与木桶长尾效应

读懂一个 MoE 模型（如 DeepSeek-V3 总参 671B、激活 37B，或 Qwen3-MoE），必须把三个数字彻底分开：

- **总参数量（决定 HBM 驻留显存）**：哪怕每个 token 只激活 5% 的参数，为了服务任意并发请求，**全部 `E` 个专家的权重通常仍必须全部常驻在多卡 HBM 里**——MoE 省的是单步 FLOPs 和低并发读权重流量，**并不省总显存容量**！
- **单 token 激活参数量（决定单请求理论计算量）**：仅包含共享层（Attention + Shared Expert）+ 每步被选中的 `k` 个路由专家；
- **批内专家并集**：数一数本批至少被选中一次的路由专家。同样是 8 个 token、每个选 2 个专家，反复命中同一对只能覆盖 2 个。加大并发提供了更多选择机会，具体覆盖多少还取决于路由分布。权重缓存、分块和重读也会影响 HBM 流量。

### 专家全被用到，两张卡就一定均衡吗？

先看均衡和热点两组。两组都用到全部专家，切换时留意每张卡上两个专家的任务之和。再试第三组，看看专家闲置和卡间均衡能否同时发生。

```learn-diagram
arch-moe-routing
```

**为什么跨卡任务数相同，通信量还可能不同？** 例如均衡组的 t2 同时选中远端的两个专家，若后端支持目标卡内再分发，一份激活即可供两者使用。图中按「token、远端目标卡」去重，只表示这种机会。实际字节数还要看分发、回收、对齐和传输协议。

若某卡上的任务处在关键路径上，其他卡可能等它返回。判断是否需要 EPLB 冗余部署，应结合各卡计算与通信时间线。可参照 [DeepSeek-V2 §2.2.3](https://arxiv.org/html/2405.04434v5#S2.SS2.SSS3) 对专家、设备与通信均衡的区分。

## 3. 双轴稀疏对照：MoE（条件计算）vs DeepSeek Engram（条件记忆）

把前面《词嵌入》篇介绍的 **DeepSeek Engram** 拉到一起看，现代大模型架构的稀疏化正在演化出两条正交轴线（切换下方交互图对比）：

```learn-diagram
arch-moe-vs-engram
```

- **MoE 解决“动态推理与多领域计算”**：需要按当前深层语义动态路由、用矩阵乘法做复杂非线性变换；
- **Engram 解决“静态事实与固定搭配记忆”**：无需动用昂贵的 Grouped GEMM 和跨卡 All-to-All，直接按确定性 N-gram 哈希做 `O(1)` 静态查表（还能卸载到主机 DRAM 异步预取）；
- 两者配合时存在明显的 **U 型最优配比**：把一部分原本分配给 MoE 静态记忆的冗余容量划给 Engram 条件记忆，既省 HBM 又提升了长程推理与代码/数学精度。

```python
# 纯 Python 验证：MoE Dispatch -> 专家计算 -> 加权 Combine 的索引回写与总槽数守恒
tokens = [[1.0, 2.0], [3.0, 4.0], [5.0, 6.0]]  # T=3, D=2
# Top-2 路由：(专家ID, 归一化权重)
routes = [
    [(0, 0.7), (2, 0.3)],
    [(0, 0.6), (1, 0.4)],
    [(2, 0.8), (0, 0.2)],
]

def expert_fn(eid, vec):
    scale = eid + 1.0  # 教学标量放大模拟不同专家
    return [v * scale for v in vec]

out = [[0.0, 0.0] for _ in tokens]
counts = {0: 0, 1: 0, 2: 0}
for t, rlist in enumerate(routes):
    for eid, w in rlist:
        counts[eid] += 1
        y = expert_fn(eid, tokens[t])
        out[t] = [a + w * b for a, b in zip(out[t], y)]

assert sum(counts.values()) == len(tokens) * 2
assert counts[0] == 3 and counts[1] == 1  # 专家 0 负载是专家 1 的 3 倍（热点不均）
assert abs(out[0][0] - (0.7 * 1.0 + 0.3 * 3.0)) < 1e-12
```

## 排查 MoE 推理性能与精度的要点

1. **盯紧专家负载分布（Hot Experts）**：线上监控各专家每轮收到的 `Tₑ` 最大值与均值之比，长尾严重时考虑启用冗余专家副本（EPLB）；
2. **核对 Top-k 后是否重新归一化权重**：不同模型配置（`norm_topk_prob` 开关、Sigmoid vs Softmax 路由、routing scale factor）差异极大，配置漏读会直接导致输出崩坏；
3. **区分小 Batch 与大 Batch 的并行策略**：低并发时 EP 通信开销可能盖过计算收益，高并发时 EP + DP 配合 DeepEP / 计算通信重叠才能吃满吞吐。

下一篇也是本卷收官篇——[长上下文结构：外推、压缩与稀疏注意力](/learn/inference/long-context-structure)将直面 128K–1M 超长上下文，重点拆解滑动窗口、分块稀疏与 **DeepSeek Lightning Indexer（DSA）**。

## 参考资料
文中纯 Python MoE 路由计数与加权回写验证已在 Python 3.12 实测断言通过。

- [Jiang et al., Mixtral of Experts](https://arxiv.org/abs/2401.04088)
- [DeepSeek-AI, DeepSeek-V3 Technical Report（细粒度共享专家与无辅助损失均衡）](https://arxiv.org/abs/2412.19437)
