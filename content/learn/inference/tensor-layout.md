---
title: "张量基础：形状、布局与数据类型"
type: guide
domain: inference
status: active
one_liner: "从推理常见多维张量布局出发，讲清逻辑视图与底层存储分离、常见张量操作的实际存储变化与真实显存账本。"
prereq: [linear-algebra]
related: []
sources:
  - https://docs.pytorch.org/docs/2.14/tensor_attributes.html
  - https://docs.pytorch.org/docs/2.14/tensor_view.html
  - https://docs.pytorch.org/docs/2.14/notes/broadcasting.html
  - https://docs.pytorch.org/docs/2.14/generated/torch.matmul.html
  - https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.view.html
  - https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.element_size.html
  - https://github.com/pytorch/pytorch/blob/v2.14.1/torch/nn/modules/linear.py
  - https://github.com/pytorch/pytorch/blob/v2.14.1/aten/src/ATen/native/TensorShape.cpp
  - https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py
  - https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py
version: "v0.7"
---

# 张量基础：形状、布局与数据类型

上一篇以二维矩阵 `Y = XW`（`[T, d_in]`）为主线，引入了 token 轴与 feature 轴。实际推理过程中的张量组织形式通常是多维的，常见的有 `BSD`、`BSND`、`BNSD`、`TND` 等；同时在 metadata 准备阶段和预处理阶段还会出现很多诸如 `reshape`、`squeeze`、`permute`、`slice` 等张量操作，再结合数值精度的转化（如 `FP16`/`BF16` 与 `FP32`/`FP8` 互转），又会引入大量的类型转换（`cast` / `.to(dtype)`）操作。

读懂这些多维布局与张量操作，只看 `shape` 远远不够，必须始终分清两个视角：

- **逻辑视图（view 视角）**：由 `shape`、`stride` 和 `offset` 决定的逻辑形状与索引规则——也就是你写 `X[b, s, d]` 时“看到”的张量；
- **底层存储（storage 视角）**：数据在一维线性内存（storage）里的真实物理排列——也就是硬件真正读写的一串连续槽位。

我们即将学习的就是推理常见的张量布局和对应张量操作的实际变化。

## 1. 推理中常见的多维张量组织形式

### 1.1 按推理模块拆解常见张量布局：基础主干、Attention 与 MoE

张量的 `shape` 是各轴长度的有序列表，轴的数量叫阶数（`ndim`），普通稠密张量的逻辑元素数等于各轴长度乘积 `numel`。口语里“三维张量”指 3 个轴，“特征维度为 4”指单轴长度；还要区分**矩阵秩**——一个 `[3, 4]` 矩阵永远是二阶张量，矩阵秩只反映数值上的线性无关方向数。

在 `vLLM` 和 `vLLM-Ascend` 等真实推理引擎中，不同计算模块对轴的组织需求不同，常见布局可按实际使用场景拆分为三类：

#### （1）基础主干与残差流布局：`BSD` 与紧凑打包 `TD`

在 Embedding 输出、RMSNorm、稠密线性层（QKV/FFN 投影）以及层间残差流上，尚未拆出注意力头，张量只围绕**批（`B`）、序列位置（`S`）或有效 token 总数（`T`）、以及总隐藏特征（`D`，昇腾 CANN 文档常记为 `H`）**组织：

| 布局名 | 形状记法 | 轴语义 | 典型推理使用场景 |
|---|---|---|---|
| `BSD`（或 `BSH`） | `[B, S, D]` | 批、补齐后的序列位置、总隐藏特征 | 规则矩形 batch 下的 Embedding、Norm、Linear 与层间残差流（变长请求需补 `PAD`） |
| `TD`（去 padding 紧凑打包） | `[T, D]` | 整个批次去 padding 后的有效 token 总数、总隐藏特征 | 现代推理框架（vLLM / vLLM-Ascend）主干残差流的默认紧凑优化布局 |

增加前置批轴不改变线性层的规则：`[B, S, D] @ [D, O] → [B, S, O]`。对照 [PyTorch v2.14.1 `Linear.forward`](https://github.com/pytorch/pytorch/blob/v2.14.1/torch/nn/modules/linear.py#L130-L134)，它直接把输入交给 `F.linear(input, self.weight, self.bias)`，按最后一轴做特征映射，保留前面所有批轴和序列轴。

#### （2）Attention 与 KV Cache 相关布局：`BSND`、`BNSD`、`TND` 与分页块布局

进入多头注意力（MHA / GQA / MLA）阶段后，总特征 `D` 被拆分为头数 `N`（本篇公式中也记为 `H`）与单头维度 `d`（`D = N × d`），同时还要组织物理 KV Cache 池：

| 布局名 | 形状记法 | 轴语义 | 典型推理使用场景 |
|---|---|---|---|
| `BSND` | `[B, S, H, d]` | 批、序列位置、注意力头、单头特征 | QKV 线性投影刚把末轴 `D` 拆成 `(H, d)` 后的自然顺序 |
| `BNSD` | `[B, H, S, d]` | 批、注意力头、序列位置、单头特征 | 将头轴 `H` 提前，便于按最后两轴 `[S, d]` 做每个头独立的批量矩阵乘法 |
| `TND` | `[T, H, d]` | 打包有效 token 总数、注意力头、单头特征 | 连续批处理下 FlashAttention / FIA 算子最常用的变长输入布局（需配序列边界 metadata） |
| Paged KV（`NHD` / `HND`） | `[2, num_blocks, block_size, N_kv, d]`（或 `N_kv` 与 `block_size` 互换） | K/V、物理块数、每块 token 容量、KV 头数、单头特征 | vLLM / vLLM-Ascend 分页 KV 缓存池的典型物理存储形状（MLA 下则压缩为单头 `[num_blocks, block_size, 1, d_latent]`） |

#### （3）MoE（混合专家）模块相关布局：Token-TopK 路由、展开激活与 3D 专家权重

进入 MoE 层（如 DeepSeek / Qwen-MoE 的 `FusedMoE`）时，不再出现序列轴 `S`，而是围绕**有效 token 数（`T`）、每个 token 选中的专家数（`K`，即 Top-K）以及当前卡持有的专家数（`E`）**来组织：

| 布局形态 | 形状记法 | 轴语义 | 典型推理使用场景 |
|---|---|---|---|
| Token-TopK 路由与展开布局 | 专家 ID `topk_ids [T, K]`、路由权重 `topk_weights [T, K]`；展开激活 `[T, K, D]` 或 `[T * K, D]` | 有效 token 数、Top-K 专家槽位、隐藏特征 | Router 选出 Top-K 专家后输出 `topk_ids`（直接是选中的专家编号）与 `topk_weights`（加权系数）；每个 token 按 `topk_ids` 分发给 `K` 个专家计算，再按 `topk_weights` 加权合并回 `[T, D]` |
| 3D 专家权重布局 | `w13: [E, 2 * I, D]`、`w2: [E, D, I]` | 本地专家数、专家 FFN 中间维 `I`、隐藏维 `D` | 把当前卡上的 `E` 个专家权重打包成三维张量，供 Grouped GEMM 一次性消费 |
| 专家分组紧凑布局（Grouped Ragged） | `[sum(tokens_per_expert), D]` + `expert_tokens_meta` | 按专家聚类重排后的总 token 行数、隐藏特征 | 将命中同一专家的 token 搬到连续行，配合每个专家的 token 计数列表送入 Grouped GEMM |

### 1.2 为什么 `TD / TND` 是紧凑优化布局：带 PAD 的 `BSD` vs 无 PAD 的 `TD`

普通多维张量（`BSD`）必须是一个**规则的矩形盒子**，每条请求的序列轴长度 `S` 只能迁就批次里最长的那一条。实际推理中，不同请求的长度往往相差悬殊（尤其是 Prefill 混着单 token 的 Decode）。例如一个批次包含 3 条请求，有效长度分别为 `5`、`2`、`1`（真实 token 总数只有 `8` 个）：

- **带 PAD 的 `BSD`（`[3, 5, D]`）**：必须补齐成 `3 × 5 = 15` 个槽位，其中 `7` 个全是无效 `PAD` 填充空洞（近一半显存与算力都在算空气；长短悬殊时有效率甚至不足 5%）；
- **无 PAD 的 `TD`（`[8, D]`，拆头后即 `TND [8, H, d]`）**：取消 `B` 和 `S` 的矩形约束，把所有有效 token 首尾相接排成一维连续序列，`0` 个 `PAD`、有效率 **100%**。

```learn-diagram
tensor-bsd-vs-td
```

去掉 `B` 和 `S` 边界后，两类算子各得其所：
- **Linear / RMSNorm / FFN / MoE** 本来就是逐 token 独立计算的，直接消费紧凑的 `[T, D]`，一丁点多余计算都没有；
- **Attention** 是唯一需要区分“谁属于哪条请求”的环节——它在 **metadata 准备阶段** 额外构造前缀边界数组 `cu_seqlens`（vLLM 中称 `query_start_loc`，如上图 `[0, 5, 7, 8]`）、位置索引 `positions` 与 `slot_mapping` 等辅助张量，告诉算子 `[0, 5)`、`[5, 7)`、`[7, 8)` 分别属于不同请求，互不干扰。

> **注意**：从 `BSD` 到 `TD / TND` 不是简单的 `reshape(-1, D)`——它剔除了所有无效 `PAD`，且下游 Attention 算子必须依赖配套的序列边界 metadata 来隔离不同请求。

需要特别强调的是：**`BSD`、`BSND`、`BNSD`、`TND` 描述的首先都是逻辑轴顺序（view 视角）**。同一个逻辑形状背后，底层的物理内存排列可能完全不同。接下来我们先建立张量的底层物理模型，再用这把统一的尺子逐个拆解常见 PyTorch 张量操作。

## 2. 底层物理模型：逻辑视图（View）与一维存储（Storage）

### 2.1 一维线性 Storage 与地址映射公式

物理内存（CPU DRAM 或 GPU/NPU HBM）本质上是一段**一维线性字节数组**，硬件里并没有天然的“三维或四维格子”。深度学习框架用一个极简的抽象把一维内存解释成多维张量（见 [PyTorch Tensor Attributes](https://docs.pytorch.org/docs/2.14/tensor_attributes.html)）：

> **普通稠密 strided 张量 = 一块底层一维存储（storage） + 一份解释它的视图元数据（shape / stride / storage_offset / dtype / device）**

| 视角 | 核心属性 | 回答的问题 |
|---|---|---|
| **逻辑视图（view 视角）** | `shape`、`stride`、`storage_offset` | 对外暴露的逻辑形状是什么？访问 `X[i₀, i₁, …]` 时该去哪个槽位取值？ |
| **底层存储（storage 视角）** | `storage`、物理排列、`dtype`、`device` | 数据真实存放在哪块一维缓冲里？哪些元素在物理内存中彼此紧挨着？占多少真实字节？ |

从逻辑视角看，**视图本质上是一个地址映射函数**。任意合法逻辑下标 `(i₀, i₁, …, iₙ₋₁)` 映射到底层一维 `storage` 的物理槽位与字节偏移为：

```math
\begin{aligned}
\text{物理元素位置} &= \text{offset} + \sum_{k} \bigl(i_k \times \text{stride}_k\bigr) \\[4pt]
\text{物理字节偏移} &= \text{物理元素位置} \times \text{element\_size}
\end{aligned}
```

其中 `iₖ` 是第 `k` 轴的逻辑下标，`element_size` 是单个元素占用的字节数（由 `dtype` 决定）。

- **`strideₖ`（步长）**：第 `k` 轴下标加 `1`（其余轴下标不动）时，在底层一维 `storage` 中需要跨过多少个**元素**；
- **`offset`（`storage_offset`）**：逻辑起点 `X[0, 0, …]` 相对底层 `storage` 起始位置跳过多少个元素。

### 2.2 标准连续（Contiguous）与零拷贝视图的统一判据

后续分析每一个张量操作，只需要用以下两条判据：

1. **标准行主序连续（Contiguous）**：
   对所有轴长度大于 1 的稠密张量，PyTorch 默认行主序连续要求：**最后一轴 `stride = 1`，前面每一轴的步长等于其后所有轴长度的乘积**，即 `strideₖ = ∏ₘ>ₖ shapeₘ`（例如 `[2, 3, 4]` 的标准连续步长为 `(12, 4, 1)`）。物理直觉很直接：**按行主序（最后一轴变化最快）遍历逻辑张量时，地址公式算出的物理槽位恰好逐个 `+1`，逻辑顺序与物理排列完全重合。**（注：长度为 0 或 1 的退化轴不套用该简化公式，以 `is_contiguous()` 为准；`offset != 0` 的整行切片依然连续。）
2. **零拷贝视图（Zero-Copy View） vs 物理拷贝（Copy）**：
   只要一次张量操作**仅靠改写 `(shape, stride, offset)` 元数据就能表达新的索引映射**，框架就不搬动底层数据，返回共享同一块 `storage` 的零拷贝视图（`data_ptr()` 相同或仅偏移 `offset`）；一旦单组 `(shape, stride, offset)` 表达不了目标映射（或类型/排列强制改变），就必须**新分配 `storage` 并执行物理拷贝**。

## 3. 常见张量操作逐个拆解

### 3.1 索引、切片与增删轴：`slice`、`split`、`squeeze / unsqueeze`

**核心结论**：只改写 `(shape, stride, offset)` 元数据，**零拷贝共享原 `storage`**。  
**参考签名**：[`torch.split`](https://docs.pytorch.org/docs/2.14/generated/torch.split.html)、[`torch.squeeze`](https://docs.pytorch.org/docs/2.14/generated/torch.squeeze.html)、[`torch.unsqueeze`](https://docs.pytorch.org/docs/2.14/generated/torch.unsqueeze.html)、[`Tensor.untyped_storage`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.untyped_storage.html)。

```python
import torch

x = torch.arange(24, dtype=torch.float32).reshape(2, 3, 4)   # stride=(12, 4, 1)

# 1. 整数索引降轴 vs 切片保轴（均为零拷贝视图）
a = x[:, 1, :]         # shape=(2, 4),    stride=(12, 1),    offset=4（跳过第 0 行 4 个元素）
b = x[:, 1:2, :]       # shape=(2, 1, 4), stride=(12, 4, 1), offset=4
assert a.untyped_storage().data_ptr() == x.untyped_storage().data_ptr()

# 2. squeeze / unsqueeze：删增长度为 1 的退化轴（零拷贝）
c = b.squeeze(1)       # shape=(2, 4)
d = c.unsqueeze(1)     # shape=(2, 1, 4)

# 3. 融合 QKV 按列 split：三个视图共享同一块 storage
qkv = torch.arange(16).reshape(2, 8)
q, k, v = qkv.split([4, 2, 2], dim=-1)
assert q.storage_offset() == 0 and k.storage_offset() == 4 and v.storage_offset() == 6
assert q.stride() == (8, 1) and not q.is_contiguous()        # 行间夹着 k 和 v，整体非连续
```

```learn-diagram
tensor-slice-split
```

**工程注意**：
- 预处理和 metadata 准备阶段优先写 `squeeze(dim)` 显式指定轴，避免无参 `squeeze()` 在 `B = 1` 时误删批轴；
- 从大张量切出的小视图仍持有整块大 `storage` 引用，长期缓存前需调用 `.clone()` 断开绑定。

### 3.2 广播与扩展：隐式广播规则与 `expand`

**核心结论**：通过把扩展轴的步长设为 **`stride = 0`**，实现**零拷贝逻辑扩展**。  
**参考签名**：[`Tensor.expand`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.expand.html)、[Broadcasting semantics](https://docs.pytorch.org/docs/2.14/notes/broadcasting.html)。

广播对齐遵循两条规则：① **从最右侧轴向左对齐**，维数较少的张量在左侧自动补 `1`；② 对应轴必须**长度相等**或**其中一方为 `1`**，长度为 `1` 的轴按 `stride = 0` 逻辑扩展。

```python
import torch

# 1. 推理最常见用法：给 [B=2, S=3, D=4] 的每个 token 加特征偏置 bias [4]
x = torch.zeros(2, 3, 4)                     # shape=(2, 3, 4)
bias = torch.tensor([1., 2., 3., 4.])        # shape=(4,) → 左侧补 1 对齐为 (1, 1, 4)
y = x + bias                                 # shape=(2, 3, 4)，每个 token 都加上 [1, 2, 3, 4]
assert y[1, 2].tolist() == [1., 2., 3., 4.]

# 2. 广播的底层真相：expand 把扩展轴的 stride 设为 0（零拷贝共享同一块 storage）
b_view = bias.view(1, 1, 4).expand(2, 3, 4)  # 逻辑 shape=(2, 3, 4)，物理内存中仍只有 4 个数
assert b_view.stride() == (0, 0, 1) and b_view.data_ptr() == bias.data_ptr()

# 3. 常见避坑：想给 Batch 0 加 10、Batch 1 加 20，但恰好 B == D == 2
z = torch.zeros(2, 3, 2)                     # [B=2, S=3, D=2]
scale = torch.tensor([10.0, 20.0])           # shape=(2,)
wrong = z + scale                            # 右对齐成 [1, 1, 2] → 错加到特征轴 D！
right = z + scale.view(2, 1, 1)              # 显式指明 [B, 1, 1] → 正确按批轴 B 广播
assert wrong[0, 0].tolist() == [10.0, 20.0] and wrong[1, 0].tolist() == [10.0, 20.0]
assert right[0, 0].tolist() == [10.0, 10.0] and right[1, 0].tolist() == [20.0, 20.0]
```

```learn-diagram
tensor-expand-broadcast
```

**工程注意**：
- 含 `stride = 0` 的 `expand` 视图存在物理地址重叠，**禁止原地写入（in-place write）**；
- 形状能广播通过 ≠ 语义正确，当多条轴长度碰巧相等（如 `B == D`）时，必须用 `.view(B, 1, 1)` 或 `.unsqueeze()` 显式锁定目标轴。

### 3.3 换轴与连续化：`transpose / permute` vs `contiguous()`

**核心结论**：`transpose / permute` 仅交换 `shape` 与 `stride`（**零拷贝**，常导致非连续）；对非连续张量调用 `contiguous()` 会**新分配 `storage` 并按新逻辑序重排物理内存**。  
**参考签名**：[`torch.transpose`](https://docs.pytorch.org/docs/2.14/generated/torch.transpose.html)、[`torch.permute`](https://docs.pytorch.org/docs/2.14/generated/torch.permute.html)、[`Tensor.contiguous`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.contiguous.html)、[`Tensor.clone`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.clone.html)。

```python
import torch

a = torch.arange(6).reshape(2, 3)    # storage #1 = [0,1,2,3,4,5], stride=(3, 1)
t = a.transpose(0, 1)                # shape=(3, 2), stride=(1, 3), 非连续，共享 storage #1
assert t.stride() == (1, 3) and not t.is_contiguous()

t[0, 1] = 30
assert a[1, 0].item() == 30          # 改 t 会同步改掉 a（同一物理槽 3）

c = t.contiguous()                   # 新分配 storage #2 = [0,30,1,4,2,5], stride=(2, 1)
assert torch.equal(c, t) and c.stride() == (2, 1) and c.is_contiguous()
c[0, 1] = -1
assert a[1, 0].item() == 30          # c 已有独立拷贝，不再影响 a
```

```learn-diagram
tensor-storage-view
```

**底层源码与机制**：对照 [PyTorch v2.14.1 `TensorShape.cpp`](https://github.com/pytorch/pytorch/blob/v2.14.1/aten/src/ATen/native/TensorShape.cpp#L1745-L1786)，`permute` 核心只做一步步长重排并构造视图（零字节拷贝）：

```cpp
new_strides[i] = old_strides[d];
return self.as_strided(new_sizes, new_strides);
```

因此转置后逻辑序访问物理槽变为 `0 → 3 → 1 → 4 → 2 → 5`（非连续）；再调 `contiguous()` 时，为了同时满足“逻辑值与 `T` 一致”和“标准连续步长 `(2, 1)`”，框架只能**新分配 `storage #2`** 并按逻辑顺序重写物理内存为 `[0, 3, 1, 4, 2, 5]`。

**工程注意**：
- 若张量本身已连续，`x.contiguous()` 会直接返回 `x` 自身（不拷贝）；需要独立可写副本时必须显式调用 `clone()`。

### 3.4 重塑与多头拆分：`view` vs `reshape`

**核心结论**：`view` 强制零拷贝，要求合并/拆分后的新轴在底层内存中呈**等差数列**（即相邻轴满足步长衔接 `strideₖ == strideₖ₊₁ × shapeₖ₊₁`，如转置后的物理槽序 `0, 3, 1, 4, 2, 5` 差值在 `+3/-2` 间跳变，单一步长无法表达就会报错）；`reshape` 在步长兼容时返回视图，不兼容时**隐式触发整块拷贝**。  
**参考签名**：[`Tensor.view`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.view.html)、[`torch.reshape`](https://docs.pytorch.org/docs/2.14/generated/torch.reshape.html)。

```python
import torch

a = torch.arange(6).reshape(2, 3)
# 同为 [3, 2]，reshape 按原遍历顺序重切行，transpose 交换行列语义：
assert a.reshape(3, 2).tolist() == [[0, 1], [2, 3], [4, 5]]
assert a.transpose(0, 1).tolist() == [[0, 3], [1, 4], [2, 5]]

# 1. view 受步长衔接约束；reshape 在不兼容时隐式拷贝
t = a.transpose(0, 1)                       # shape=(3, 2), stride=(1, 3)，不满足 1 == 3 * 2
try:
    t.view(-1)
except RuntimeError:
    pass                                    # view 强制零拷贝，步长不兼容直接报错

flat = t.reshape(-1)                        # reshape 悄悄触发 clone().contiguous() 后再 view
assert flat.tolist() == [0, 3, 1, 4, 2, 5] and flat.data_ptr() != t.data_ptr()

# 2. 整体非连续也能局部零拷贝 view（例如融合 QKV 切出的 Q）
q = torch.arange(16).reshape(2, 8)[:, :4]   # shape=(2, 4), stride=(8, 1)，整体非连续
q_heads = q.view(2, 2, 2)                   # 末轴步长为 1，拆头 view 零拷贝成功
assert q_heads.stride() == (8, 2, 1) and q_heads.data_ptr() == q.data_ptr()
```

```learn-diagram
tensor-reshape-heads
```

**底层源码与机制**：对照 [PyTorch v2.14.1 `TensorShape.cpp`](https://github.com/pytorch/pytorch/blob/v2.14.1/aten/src/ATen/native/TensorShape.cpp#L2047-L2083) 中 `reshape` 的实现：

```cpp
auto stride = at::detail::computeStride(self.sizes(), self.strides(), shape);
// 步长兼容时直接返回视图；不兼容时退回下面这行触发隐式拷贝：
return at::_unsafe_view(self.clone(at::MemoryFormat::Contiguous), shape);
```

**工程注意**：
- 多头注意力从 `BSD [B, S, D]` 拆到 `BNSD [B, H, S, d]` 必须**先拆末轴（`BSND`）、再 `permute` 换轴（`BNSD`）**；直接 `x.reshape(B, H, S, d)` 虽然 `shape` 合法，却会把不同 token 与不同头的特征错位混在一起。

### 3.5 不规则收集与拼接：`gather` / `index_select` / `cat`

**核心结论**：单一 `(offset, stride)` 无法表达不规则索引或多块拼接，**必然新分配目标 `storage` 并执行物理拷贝**。  
**参考签名**：[`torch.gather`](https://docs.pytorch.org/docs/2.14/generated/torch.gather.html)、[`torch.index_select`](https://docs.pytorch.org/docs/2.14/generated/torch.index_select.html)、[`torch.cat`](https://docs.pytorch.org/docs/2.14/generated/torch.cat.html)、[`torch.stack`](https://docs.pytorch.org/docs/2.14/generated/torch.stack.html)。

```python
import torch

x = torch.arange(12).reshape(3, 4)

# 1. 对比：连续切片只改 offset，零拷贝
s = x[1:2, :]
assert s.untyped_storage().data_ptr() == x.untyped_storage().data_ptr()

# 2. index_select / gather：按索引表收集，必须新建 storage 并拷贝
idx = torch.tensor([2, 0])
g = x.index_select(0, idx)           # 取出第 2 行和第 0 行 → [[8, 9, 10, 11], [0, 1, 2, 3]]
assert g.untyped_storage().data_ptr() != x.untyped_storage().data_ptr()

# 3. cat / stack：拼接多块独立张量，必然新建 storage 并拷贝
c = torch.cat([x[:1], x[2:]], dim=0)
assert c.untyped_storage().data_ptr() != x.untyped_storage().data_ptr()
```

**工程注意**：
- Packing 去 padding、Embedding 查表、MoE 按 `topk_ids` 分发 token 本质都属于不规则收集拷贝，访存局部性直接影响带宽利用率；
- 切忌在循环中反复 `torch.cat` 增长张量（会引发 `O(N²)` 拷贝），应预分配缓冲区或最后一次性拼接。

### 3.6 归约与批量矩阵乘法：`sum / softmax` 与 `matmul`

**核心结论**：实质性数值计算算子，**产出全新的结果 `storage`**；其中输入转置视图（如 `k.transpose(-2, -1)`）可由底层 GEMM 直接按转置标记消费而无需提前拷贝。  
**参考签名**：[`torch.sum`](https://docs.pytorch.org/docs/2.14/generated/torch.sum.html)、[`torch.mean`](https://docs.pytorch.org/docs/2.14/generated/torch.mean.html)、[`torch.softmax`](https://docs.pytorch.org/docs/2.14/generated/torch.softmax.html)、[`torch.matmul`](https://docs.pytorch.org/docs/2.14/generated/torch.matmul.html)。

```python
import torch

# 1. 归约（sum / mean / max）：keepdim=True 保留长度为 1 的轴，便于直接广播
h = torch.randn(2, 3, 4)                                # [B, S, D]
rms = h.pow(2).mean(dim=-1, keepdim=True).sqrt()        # [B, S, 1]（沿特征轴归约）
h_norm = h / rms                                        # [B, S, 4] / [B, S, 1] 自动广播

# 2. 批量矩阵乘法（matmul）：最后两轴做 [M, K] @ [K, N] → [M, N]，前置批轴/头轴广播对齐
B, H, Sq, Sk, d = 2, 2, 3, 4, 2
q = torch.randn(B, H, Sq, d)                            # [B, H, Sq, d]
k = torch.randn(B, H, Sk, d)                            # [B, H, Sk, d]
v = torch.randn(B, H, Sk, d)                            # [B, H, Sk, d]
scores = (q @ k.transpose(-2, -1)) / (d ** 0.5)         # [B, H, Sq, Sk] ← 沿末轴 d 点积
weights = torch.softmax(scores, dim=-1)                 # [B, H, Sq, Sk] ← 沿 key 轴 Sk 归一化
out = weights @ v                                       # [B, H, Sq, d]  ← 对 V 加权求和
assert tuple(scores.shape) == (B, H, Sq, Sk) and tuple(out.shape) == (B, H, Sq, d)
```

**工程注意**：
- 归约时 `dim=-1`（沿特征轴）与 `dim=1`（沿序列轴）语义完全不同；
- `matmul` 的内侧收缩轴 `K` 必须严格相等，不能靠广播补齐。

### 3.7 精度转换：`cast`（`.to(dtype)`）

**核心结论**：当目标 `dtype` 与当前不同时，保持 `shape` 不变，但**新分配大小为 `numel × new_element_size` 的 `storage`** 并逐元素重编码数值；目标类型相同时直接返回自身（零拷贝）。  
**参考签名**：[`Tensor.to`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.to.html)、[`Tensor.element_size`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.element_size.html)。

```python
import torch

x_bf16 = torch.randn(2, 4, dtype=torch.bfloat16)        # element_size = 2 B
x_fp32 = x_bf16.to(torch.float32)                       # cast：新建 storage，每元素 4 B，数值重新编码
assert x_fp32.data_ptr() != x_bf16.data_ptr()
assert x_bf16.element_size() == 2 and x_fp32.element_size() == 4

# 目标 dtype 与当前相同时，直接返回自身（零拷贝）
assert x_bf16.to(torch.bfloat16).data_ptr() == x_bf16.data_ptr()
```

| `dtype` | 每元素字节数（`element_size`） | 典型推理用途 |
|---|---|---|
| `torch.bool` | 1 | 有效位置与布尔掩码（按 **1 字节**存储，不是 1 bit） |
| `torch.int8` / `uint8` / `float8_*` | 1 | 8-bit 量化权重、激活或 KV Cache 存储 |
| `torch.float16` / `bfloat16` | 2 / 2 | 主流推理权重与激活存储格式（同占 2B，动态范围与尾数精度不同） |
| `torch.int32` / `int64` | 4 / 8 | `cu_seqlens`、`slot_mapping`、`block_table`、`topk_ids` 等 metadata |
| `torch.float32` | 4 | 归一化、Softmax、采样 logits 及累加器数值稳定计算 |

**推理中常见的 `cast` 场景**：
- **`BF16 / FP16 ↔ FP32`**：输入升到 `FP32` 并非提高输入本身精度，而是为 RMSNorm、Softmax、RoPE 及采样 logits 的**中间平方、指数与长向量累加**留出足够位宽与动态范围以保证输出精度，算完再降回 `BF16 / FP16`；
- **`int64 → int32`**：metadata 准备阶段把 PyTorch 默认 `int64` 的 `cu_seqlens`、`slot_mapping`、`block_table`、`topk_ids` 转为底层算子常用的 `int32`；
- **权重加载期精度对齐**：将磁盘权重统一转成目标运行精度（如 `BF16` 或 `FP16`）。

**工程注意**：
- **并非任意精度都能直接 `.to()` 强转**：`BF16/FP32 → FP16` 需警惕 `FP16` 上限 `65504` 溢出变 `inf/NaN`；而浮点转 `INT8 / FP8`（上限仅 `448`）或 4-bit 量化**不能**直接 `.to()`（否则小数截断或大面积溢出），必须走带 `scale` 缩放的量化算子；
- `.to(dtype)` 做数值重编码，切勿与按新类型重解释原始字节的 `view(dtype)` 混淆；存储 `dtype`（如 `BF16`）也不等于算子内部累加精度（GEMM / FlashAttention 硬件内部通常仍用 `FP32` 累加），细节留给《数值格式》。

### 3.8 推理常见张量操作速查表

基于 PyTorch 普通稠密 strided 张量（更多边界见 [Tensor Views 官方文档](https://docs.pytorch.org/docs/2.14/tensor_view.html)）：

| 操作 | 典型推理阶段与用途 | 底层存储行为 | 读代码 / 排障重点检查 |
|---|---|---|---|
| `slice` / [`split`](https://docs.pytorch.org/docs/2.14/generated/torch.split.html) / [`chunk`](https://docs.pytorch.org/docs/2.14/generated/torch.chunk.html) | 融合 QKV 拆分、截取末位 token | 零拷贝视图（改 `offset / shape`） | 切出后的 `stride` 是否连续；小切片是否拖住大块 `storage` |
| [`squeeze`](https://docs.pytorch.org/docs/2.14/generated/torch.squeeze.html) / [`unsqueeze`](https://docs.pytorch.org/docs/2.14/generated/torch.unsqueeze.html) | Metadata 与预处理增删长度为 1 的轴 | 零拷贝视图 | 避免无参 `squeeze()` 在 `B=1` 时误删批轴 |
| [`expand`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.expand.html) / 广播 | 对齐偏置、位置或掩码 | 零拷贝视图（扩展轴 `stride=0`） | 重叠物理地址禁止原地写入；`B==D` 时显式补轴 |
| [`transpose`](https://docs.pytorch.org/docs/2.14/generated/torch.transpose.html) / [`permute`](https://docs.pytorch.org/docs/2.14/generated/torch.permute.html) | `BSND ↔ BNSD` 换轴、转置 `Kᵀ` | 零拷贝视图（交换 `shape` 与 `stride`） | 结果常变为非连续；下游算子是否接受该 `stride` |
| [`contiguous()`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.contiguous.html) | 适配要求连续内存的算子 | 已连续返回自身；否则**新分配并重排物理顺序** | 物理内存顺序已改变；不可代替 `clone()` 保证独立可写副本 |
| [`view(shape)`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.view.html) | 拆头、合并 feature 轴 | 强制零拷贝（步长不兼容直接报错） | 元素对应关系是否正确；被合并轴是否满足 `stride` 衔接 |
| [`reshape(shape)`](https://docs.pytorch.org/docs/2.14/generated/torch.reshape.html) | 同上，容忍非连续输入 | 兼容则视图，否则**隐式分配并拷贝** | 跑通 ≠ 零拷贝；检查 `is_contiguous()` 与 `data_ptr()` |
| [`clone()`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.clone.html) | 保留独立可写副本、断开大存储引用 | **必然新分配并拷贝** | 瞬时双倍显存；可解除小切片对原大块 `storage` 的绑定 |
| [`gather`](https://docs.pytorch.org/docs/2.14/generated/torch.gather.html) / [`index_select`](https://docs.pytorch.org/docs/2.14/generated/torch.index_select.html) | Packing 去 padding、Embedding 查表、MoE 分发 | **新分配并按索引表收集拷贝** | 访存随机性、拷贝带宽开销、配套序列边界 metadata |
| [`cat`](https://docs.pytorch.org/docs/2.14/generated/torch.cat.html) / [`stack`](https://docs.pytorch.org/docs/2.14/generated/torch.stack.html) | 拼接多段激活或分片结果 | **必然新分配并拷贝** | 循环内反复 `cat` 会导致 `O(N²)` 拷贝开销 |
| [`.to(dtype)`](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.to.html)（`cast`） | `BF16 ↔ FP32` 精度转换、`int64 → int32` | 类型不同时**新分配并重新编码数值** | 元素字节数变化；转换执行瞬间新旧两块缓冲同时存活 |

## 4. 走进真实推理引擎：典型场景与显存峰值账本

把前面建立的「逻辑视图 vs 底层存储」框架放进真实推理引擎（vLLM / vLLM-Ascend），就能直接看透核心链路的数据流与显存账本。切换下方四个标签，对照推理中最典型的四类存储映射：

```learn-diagram
tensor-ops-storage
```

### 4.1 融合 QKV 投影拆分、`TND / BNSD` 契约与分页 KV 块表

1. **融合 QKV 投影后的 `split + view`（对照 [vLLM `LlamaAttention.forward`](https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py)）**：
   框架将 Q、K、V 合并为一次矩阵乘产出 `[T, q_size + 2 × kv_size]`，随后沿末轴 `split` 拆出 `q`、`k`、`v`：
   - **三个变量共享同一块 `storage`**：`split` 只是赋予 `q`、`k`、`v` 不同的 `storage_offset`，零拷贝；
   - **整体非连续但局部可拆头**：`q` 的相邻两行之间隔着同行的 `k` 和 `v`，所以 `q.is_contiguous() == False`；但 `q` 的最后一轴 `stride = 1`，满足局部步长衔接，因此 `q.view(T, Nq, d)` 拆成 `TND` 依然是零拷贝视图。

2. **`TND` 与 `BNSD` 的转换及算子契约（对照 [vLLM-Ascend `attention_v1.py`](https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py)）**：
   打包布局 `TND` 必须配合序列边界、历史 KV 长度与块表 metadata 才能完成注意力计算。在 `attention_v1.py` 中，`full_graph_fia` 路径直接消费 `TND`，而在特定分支会通过换轴转为 `BNSD`，并在无块表分支对 `K/V` 显式调用 `contiguous()`。因此，**是否需要换轴或 `contiguous()` 取决于目标算子的输入契约**，不能脱离算子下“某硬件只能用某种布局”的绝对结论。

3. **分页 KV Cache：超出 `stride` 的二级块表寻址**：
   PagedAttention 把逻辑序列按固定块大小 `P` 切分，通过 `block_table` 将逻辑 token `t` 映射到离散物理块 `block_table[t // P]` 的槽位 `t % P`（对应交互图标签 ④）。由于离散物理块之间没有固定步长，单组 `(shape, stride, offset)` 无法表达，必须由算子结合 `slot_mapping` 与 `block_table` 直接做二级寻址。

### 4.2 从逻辑字节数到真实执行显存峰值

单个普通稠密张量的逻辑字节数为：

```math
\text{逻辑字节数} = \text{numel} \times \text{element\_size}
```

其中 `numel` 为各轴长度乘积（逻辑元素总数），`element_size` 为单元素字节数。

但在分析推理显存或排查 OOM 时，**绝不能把所有张量变量的逻辑字节数简单相加**。结合前文的 `storage` 与操作机制，真实显存账本有四处关键差异（以一个 **48 MiB** 的张量 `A` 为例）：

1. **视图共享导致重复计数**：
   同时持有 48 MiB 的 `A`、`A` 的零拷贝转置视图 `V`（或 QKV `split` 出的切片）、以及独立拷贝 `C`：按变量逻辑字节数相加是 `144 MiB`，但 `A` 与 `V` 共享同一块 `storage`，真实物理占用只有 **`96 MiB`**。
2. **小切片拖住大块 `storage`（隐式显存驻留）**：
   从 48 MiB 的临时大张量 `A` 中切出 1 KiB 的小视图 `tiny = A[:1, :512]` 并长期保存，即使 `del A`，只要 `tiny` 存活，**整块 48 MiB 的底层 `storage` 就无法释放**。此时必须用 `tiny = A[:1, :512].clone()` 断开与原存储的绑定。
3. **`contiguous()` 与 `cast`（`.to(dtype)`）的瞬时双缓冲峰值**：
   算子执行瞬间，输入缓冲与新分配的输出缓冲必须同时存活：
   - 对 48 MiB 非连续张量执行 `C = T.contiguous()`：搬运完成前新旧两块并存，瞬时峰值达 **`96 MiB`**；
   - 对 48 MiB 的 `BF16` 张量执行 `X_fp32 = X_bf16.to(torch.float32)`：读取 48 MiB 旧缓冲并写入 96 MiB 新缓冲期间两份并存，瞬时峰值达 **`144 MiB`**（这也是长序列 Prefill 中若对大张量做整块 `FP32` cast 极易触发 OOM 的原因）。
4. **区分三层显存统计口径**：
   实际 GPU/NPU 监控中，要把张量**逻辑字节数**、分配器当前**活跃已分配量（allocated）**以及分配器向设备预留的**缓存池总量（reserved，含未释放碎片与复用池）**分开报告，后续《代价模型》与《显存与 KV 管理》会深入展开。

## 5. 延伸预告：稀疏、分布式与硬件计算加速专属格式（昇腾 `NZ` 与 NVIDIA 重排格式）

本篇前面讨论的张量均建立在**单卡普通稠密 strided 张量（PyTorch 标准行主序，昇腾中统称 `ND` 格式）**之上。随着后续章节深入模型架构、分布式并行与底层硬件算子，还会遇到三类突破普通 `stride` 的张量组织形式（此处仅介绍核心概念，具体实现将在后续《硬件基础》《显存与量化优化》和《稠密与量化 GEMM》中展开）：

1. **稀疏张量格式（Sparse Layouts）**：
   当矩阵或注意力掩码中绝大多数元素为零（或仅保留动态 Top-K 块，如 DeepSeek DSA / NSA）时，不再保存全量稠密格子，而是只保存非零数据块（`values`）与对应的块坐标索引（`indices`）。
2. **分布式分片张量（Distributed / Sharded Tensors）**：
   在张量并行（TP）、序列并行（SP/CP）或专家并行（EP）下，一个逻辑上的完整大张量被沿特定维度切分到多张 GPU/NPU 的显存中，单卡只持有局部切片（local shard），跨卡还原依赖集合通信。
3. **纯粹服务于矩阵计算加速的硬件私有重排格式（昇腾 `FRACTAL_NZ` vs NVIDIA 专属重排）**：
   无论是昇腾 NPU 的 **达芬奇 Cube 单元** 还是 NVIDIA GPU 的 **Tensor Core**，硬件底层都不是“一行一行”算矩阵乘法的，而是每次指令直接吞吐一个固定大小的**二维小方砖（Tile / Fragment）**。如果权重或激活仍按普通行主序（`ND`）存放，同一个小方砖的不同行在物理内存中相隔很远，硬件搬运时既无法做 100% 连续突发读取，还会在片上缓存里产生跨步冲突。为此，两大硬件生态都引入了专属的物理重排格式：

| 维度 | 昇腾 NPU（CANN / `vLLM-Ascend`） | NVIDIA GPU（CUDA / CUTLASS / `vLLM`） |
|---|---|---|
| **代表格式名称** | **`FRACTAL_NZ`（分形 Z 格式，简称 `NZ`）**（以及卷积/多模态中的 `FRACTAL_Z`、`NC1HWC0 / 5HD`） | **Marlin / CUTLASS 权重交错打包格式**、**TMA Shared Memory Swizzle（`SWIZZLE_128B`）**、**`cublasLt COL32_2R_4R4` / `NC/32HW32`** |
| **物理组织规律** | 将普通二维矩阵 `[M, K]`（`ND`）切分为 **`16 × 16`**（FP16/BF16）或 **`16 × 32`**（INT8）的小方砖，**块与块之间按列优先（N 型）排列，每个小方砖内部按行优先（Z 型）连续存放**，物理形状变为 4D `[ceil(K/C0), ceil(M/16), 16, C0]` | 在模型加载期（如 `marlin_permute_weights`）将二维量化权重按 **`16 × 64` 宏块 + Warp 32 线程寄存器 `mma.sync` 交错顺序**预先重排；或在 H100/B200 片上搬运时按 XOR 地址交错（Swizzle）重排分块（Blackwell FP4 的缩放因子还需排成 `32 × 4` 交错瓦片） |
| **暴露层级与加速本质** | 作为 CANN 框架级 `ACL Format` 显式存在（可通过 `torch_npu.npu_format_cast` 转换），让 MTE 搬运引擎从 HBM 到 L1/L0 缓存实现 **100% 连续整块读取**，直接喂给 `16 × 16` Cube 单元，免去运行期在线转置 | 标准 FP16/BF16 GEMM 由硬件 `ldmatrix` / TMA 指令在核内隐式完成；低比特量化（W4A16 / FP8 / FP4）则在权重加载期显式重排，保证 HBM 128-bit 向量化读取后在寄存器内原地解包直通 Tensor Core |

接下来的[《概率基础》](/learn/inference/probability)为条件分布、后处理采样与投机解码建立数学语言；[《数值格式》](/learn/inference/numeric-formats)则进一步拆解 `FP16`、`BF16`、`FP8`、`INT8` 与 `FP4` 的位级编码与量化映射。

## 参考资料

本文概念以普通稠密多维数组为起点，API 与机制核对 PyTorch 2.14 官方文档及 v2.14.1 源码，推理案例核对固定 commit 的 vLLM / vLLM-Ascend 源码。文中纯 Python 地址验证已在 Python 3.12 实测通过；PyTorch 断言沿用并核对自先前在 Python 3.12.14 / PyTorch 2.14.1 CPU 环境的验证（未在 GPU/NPU 上实测性能，跨版本或跨框架时应以目标环境实测为准）。

- [Tensor Attributes：dtype、device、layout 与 stride](https://docs.pytorch.org/docs/2.14/tensor_attributes.html)
- [Tensor Views：共享存储、视图与拷贝](https://docs.pytorch.org/docs/2.14/tensor_view.html)
- [Broadcasting semantics：广播对齐规则](https://docs.pytorch.org/docs/2.14/notes/broadcasting.html)
- [torch.matmul：批量矩阵乘法](https://docs.pytorch.org/docs/2.14/generated/torch.matmul.html)
- [Tensor.view：形状与 stride 的兼容条件](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.view.html)
- [Tensor.element_size：每元素字节数](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.element_size.html)
- [PyTorch v2.14.1 源码：Linear.forward](https://github.com/pytorch/pytorch/blob/v2.14.1/torch/nn/modules/linear.py#L130-L134)
- [PyTorch v2.14.1 源码：permute 与 reshape](https://github.com/pytorch/pytorch/blob/v2.14.1/aten/src/ATen/native/TensorShape.cpp)
- [vLLM（128eb0f9ca38）：LlamaAttention.forward](https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py)
- [vLLM-Ascend（7d9e52da9760）：attention_v1.py](https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py)
