---
title: "张量基础：形状、布局与数据类型"
type: guide
domain: inference
status: active
one_liner: "从轴与形状出发，讲清逻辑视图与底层存储的分离、转置连续化、推理常见张量操作与真实显存账本。"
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
version: "v0.5"
---

# 张量基础：形状、布局与数据类型

上一篇以二维矩阵 `Y = XW`（`[T, d_in]`）为主线，引入了 token 轴与 feature 轴。真实推理中，模型还要同时组织批（batch）、序列位置（sequence）和多个注意力头（head），于是代码里频繁出现 `[B, S, D]`、`reshape`、`permute`、`contiguous`、`split`、`gather` 与 `bfloat16`。

读懂这些操作，只看 `shape` 远远不够，必须始终分清两个视角：

- **逻辑视图（view 视角）**：由 `shape`、`stride` 和 `offset` 决定的逻辑形状与索引规则——也就是你写 `X[b, s, d]` 时“看到”的张量；
- **底层存储（storage 视角）**：数据在一维线性内存（storage）里的真实物理排列——也就是硬件真正读写的一串连续槽位。

本篇按三条主线推进：**先快速统一轴语义与形状运算 → 再深入拆解逻辑视图与底层存储的分离（重点回答为什么转置不拷贝，而「转置 + `contiguous()`」会改变存储方式）→ 最后把推理中的常见张量操作与真实显存峰值账本连起来。**

本文把张量作为深度学习中的多维数组来讲解，布局部分限定为普通稠密 strided 张量与 PyTorch 标准行主序连续格式；稀疏、分布式与硬件专用分块格式留给后续章节。

## 1. 轴语义与常见形状运算

### 1.1 从二维 `[T, D]` 到 `[B, S, D]` 与打包 `[T, D]`

张量的 `shape` 是各轴长度的有序列表，轴的数量叫阶数（`ndim`），普通稠密张量的逻辑元素数等于各轴长度乘积 `numel`。口语里“三维张量”指 3 个轴，“特征维度为 4”指单轴长度；还要区分**矩阵秩**——一个 `[3, 4]` 矩阵永远是二阶张量，矩阵秩只反映数值上的线性无关方向数。

在上一篇 `[T, D]` 的基础上加入批轴 `B`，把单条输入的 token 位置记为 `S`，多头时再把总特征 `D` 拆为头数 `H` 与每头维度 `d`（`D = H × d`）：

| 形状 | 阶数 | 典型含义 | 常见场景 |
|---|---|---|---|
| `[B, S, D]` | 3 | 批、补齐后的序列位置、总特征 | 规则 batch 的线性层与残差流 |
| `[T, D]` | 2 | 整个批次的有效 token 总数、总特征 | 去 padding 后的打包输入（packing） |
| `[B, S, H, d]` / `[B, H, S, d]` | 4 | 拆头后的多头表示（`BSND` / `BNSD`） | 多头注意力的 Q / K / V |

增加批轴不改变线性层的规则：`[B, S, D] @ [D, O] → [B, S, O]`。对照 [PyTorch v2.14.1 `Linear.forward`](https://github.com/pytorch/pytorch/blob/v2.14.1/torch/nn/modules/linear.py#L130-L134)，它直接把输入交给 `F.linear(input, self.weight, self.bias)`，按末轴做特征映射，保留前面所有批轴和序列轴。

当批次里各请求长度不同（例如长度为 3 和 2），补齐成 `[2, 3, D]` 会产生无效 padding；推理引擎常把有效 token 紧凑拼成 `[T, D]`（`T = 3 + 2 = 5`），同时用边界数组 `boundaries = [0, 3, 5]` 标出两条请求的区间 `[0, 3)` 与 `[3, 5)`。打包不是简单的 `reshape(-1, D)`：它移除了 padding，且注意力算子必须依赖序列边界防止不同请求相互看见。

### 1.2 索引、广播、归约与批量矩阵乘法

日常追踪模型形状，抓住四条核心规则即可：

| 运算 | 形状规律 | 易错提醒 |
|---|---|---|
| 索引与切片 | 整数索引移除该轴（`X[:, 1, :] → [B, D]`）；切片保留该轴（`X[:, 1:2, :] → [B, 1, D]`） | 优先用 `squeeze(dim)` 显式指定轴，避免无参 `squeeze()` 在 `B=1` 时误删批轴 |
| 广播（[官方规则](https://docs.pytorch.org/docs/2.14/notes/broadcasting.html)） | 从最右侧对齐，缺失前置轴按 `1` 补齐；每对轴相等或一方为 `1` | 形状合法 ≠ 语义正确：若 `B == D`，直接把 `[B]` 加到 `[B, S, D]` 会错加到特征轴，应显式写成 `[B, 1, 1]` |
| 归约（`sum`/`mean`） | 沿指定轴聚合，`keepdim=True` 保留长度为 `1` 的轴以便继续广播 | `dim=-1` 沿特征轴聚合，`dim=1` 沿序列轴聚合，语义完全不同 |
| 批量矩阵乘法（[matmul](https://docs.pytorch.org/docs/2.14/generated/torch.matmul.html)） | 最后两轴做矩阵乘法 `[M, K] @ [K, N] → [M, N]`，前面所有批轴按广播对齐 | 内侧相乘轴 `K` 必须严格相等，不通过广播补齐 |

把批量矩阵乘法和归约连起来，就能一次追完多头注意力的核心形状链（设 query 长 `Sq`、key/value 长 `Sk`）：

```text
Q:                      [B, H, Sq, d]
K.transpose(-2, -1):    [B, H, d,  Sk]
scores = Q @ Kᵀ:        [B, H, Sq, Sk]   ← 沿末轴 d 点积
weights = softmax(-1):  [B, H, Sq, Sk]   ← 沿 key 轴 Sk 归一化
out = weights @ V:      [B, H, Sq, d]    ← 对 [B, H, Sk, d] 加权求和
```

```python
import torch

x = torch.arange(24, dtype=torch.float32).reshape(2, 3, 4)
assert tuple(x[:, 1, :].shape) == (2, 4)          # 整数降轴
assert tuple(x[:, 1:2, :].shape) == (2, 1, 4)     # 切片保轴

# B == D 时的广播陷阱：必须显式补轴到 [B, 1, 1]
z = torch.zeros(2, 3, 2)
w = torch.tensor([10.0, 20.0])
assert (z + w)[0, 0].tolist() == [10.0, 20.0]                  # 误加到特征轴
assert (z + w[:, None, None])[1, 0].tolist() == [20.0, 20.0]   # 正确按批广播

# 批量矩阵乘法：注意力的打分与汇总形状
B, H, Sq, Sk, d = 2, 2, 3, 4, 2
q = torch.randn(B, H, Sq, d)
k = torch.randn(B, H, Sk, d)
v = torch.randn(B, H, Sk, d)
scores = (q @ k.transpose(-2, -1)) / (d ** 0.5)
out = torch.softmax(scores, dim=-1) @ v
assert tuple(scores.shape) == (B, H, Sq, Sk) and tuple(out.shape) == (B, H, Sq, d)
```

## 2. 改形状与换轴：为什么 shape 对了元素还可能错

### 2.1 `reshape` 重分组 vs `transpose / permute` 换轴

同样把 `[2, 3]` 变成 `[3, 2]`：

- **`reshape(3, 2)`** 保持原有逻辑遍历顺序 `[0, 1, 2, 3, 4, 5]`，只是把每行切分点从 3 个改成 2 个，得到 `[[0, 1], [2, 3], [4, 5]]`；
- **`transpose(0, 1)`** 交换两条轴的索引语义，要求 `T[j, i] = A[i, j]`，得到 `[[0, 3], [1, 4], [2, 5]]`。

两者目标 `shape` 完全相同，中间一行却一个是 `[2, 3]`、一个是 `[1, 4]`。因此 **shape 匹配只能说明张量合法，不能证明元素对应正确**。

### 2.2 多头拆分与 `BSND` / `BNSD` / `TND`

把 `[B, S, D]` 拆成 `H` 个头、每头 `d` 维并按头分组，需要**先拆轴、再换轴**：

1. `split = x.reshape(B, S, H, d)`（`BSND`）：只把末轴 `D` 切成 `(H, d)`，不改变元素顺序；
2. `heads = split.permute(0, 2, 1, 3)`（`BNSD`）：交换序列轴 `S` 与头轴 `H`，满足 `heads[b, h, s, j] = x[b, s, h × d + j]`。

如果图省事直接写 `x.reshape(B, H, S, d)`，输出 `shape` 一样，却把不同 token、不同头的特征硬生生混在一起。点击下方步骤，重点对比 **③ 换轴 BNSD**、**④ 连续化** 与 **✕ 直接 reshape** 的色块与底层存储：

```learn-diagram
tensor-reshape-heads
```

工程接口常把逻辑轴顺序缩写成布局名（设接口约定 `B=batch`、`S=sequence`、`N=head 数`、`D=每头维数`）：

| 布局名 | 轴语义 | 本篇形状记法 | 说明 |
|---|---|---|---|
| `BSND` | batch、sequence、head、head dim | `[B, S, H, d]` | 线性投影刚拆头后的常见顺序 |
| `BNSD` | batch、head、sequence、head dim | `[B, H, S, d]` | 便于按最后两轴 `[S, d]` 做批量矩阵乘 |
| `TND` | 打包有效 token、head、head dim | `[T, H, d]` | 去 padding 后的打包布局，需另配序列边界 |

这些缩写描述的都是**逻辑轴顺序（view 视角）**，并不自动保证底层内存连续；同样是 `BNSD`，上面步骤 ③ 和步骤 ④ 的物理存储截然不同。下面进入本篇核心：逻辑视图与底层存储究竟如何工作。

## 3. 逻辑视图与底层存储：为什么「转置 + 连续化」会改变存储方式

### 3.1 把张量拆成两个视角：view（视图）与 storage（存储）

物理内存（CPU 内存或 GPU/NPU 显存）本质上是一段**一维线性字节数组**，硬件里并没有天然的“三维格子”。深度学习框架用一个极简的抽象把一维内存变成多维张量（见 [PyTorch Tensor Attributes](https://docs.pytorch.org/docs/2.14/tensor_attributes.html)）：

> **稠密 strided 张量 = 一块底层一维存储（storage） + 一份解释它的视图元数据（shape / stride / storage_offset / dtype / device）**

把这两个视角分开看，很多困惑会瞬间消失：

| 视角 | 关键信息 | 回答的问题 |
|---|---|---|
| **逻辑视图（view 视角）** | `shape`、`stride`、`storage_offset` | 对外暴露的逻辑形状（view shape）是什么？索引 `X[i₀, i₁, …]` 该去哪里取值？ |
| **底层存储（storage 视角）** | `storage`、物理排列、`dtype`、`device` | 数据真实存放在哪块一维缓冲里？哪些元素在物理内存中彼此紧挨着？占多少真实字节？ |

从逻辑视角看，**视图本质上是一个地址映射函数**。设底层一维存储的元素序列为 `S`，任意合法逻辑下标 `(i₀, i₁, …, iₙ₋₁)` 映射到的物理元素位置为：

```text
物理位置 = offset + Σₖ (iₖ × strideₖ)
字节偏移 = 物理位置 × element_size
```

- `strideₖ`（步长）：第 `k` 轴下标加 1 时，在底层一维 `storage` 中需要前进多少个**元素**；
- `offset`（`storage_offset`）：逻辑起点 `X[0, 0, …]` 相对底层 `storage` 开头跳过多少个元素。

只要一次张量变换**仅通过改写 `(shape, stride, offset)` 这组地址参数就能表达**，框架就不需要搬动底层数据，直接返回一个共享同一块 `storage` 的**零拷贝视图**。对照 [PyTorch v2.14.1 `TensorShape.cpp`](https://github.com/pytorch/pytorch/blob/v2.14.1/aten/src/ATen/native/TensorShape.cpp#L1745-L1786)，`permute` 的核心逻辑只有两步（源码中不连续，此处摘出关键行）：

```cpp
new_strides[i] = old_strides[d];
return self.as_strided(new_sizes, new_strides);
```

它把原第 `d` 轴的长度与步长搬到新第 `i` 轴，再基于原 `storage` 构造视图，全程零字节拷贝。

### 3.2 为什么转置不拷贝，而「转置 + `contiguous()`」会改变存储方式

现在把目光聚焦到最关键的实验：从 `A = arange(6).reshape(2, 3)` 出发，依次观察 **原矩阵 A** → **切片 `A[1:, :]`** → **转置 `T = A.transpose(0, 1)`** → **转置后连续化 `C = T.contiguous()`**。在下方交互图中切换状态，并点击逻辑矩阵的格子（或点“按逻辑序步进”），观察底层 1D storage 的真实变化：

```learn-diagram
tensor-storage-view
```

把这四步拆成三条因果链，就能彻底看懂为什么“转置 + 连续化”会改变物理存储方式：

1. **什么是“标准连续（contiguous）”？**
   对所有轴长度大于 1 的稠密张量，标准行主序连续要求：最后一轴 `stride = 1`，前面每一轴的步长等于其后所有轴长度之积，即 `strideₖ = ∏ₘ>ₖ shapeₘ`（例如 `[2, 3, 4] → stride = (12, 4, 1)`）。它的物理含义极其直观：**当你按行主序（最后一轴变化最快）遍历逻辑张量时，地址映射函数算出来的物理槽位恰好逐个 `+1`，与底层 storage 的物理排列顺序完全一致。**（注：长度为 0 或 1 的退化轴不套用该简化公式，代码里以 `is_contiguous()` 为准；`offset != 0` 的整行切片如 `A[1:, :]` 依然连续。）

2. **单独做“转置”发生了什么？——逻辑序与物理序分家**
   原矩阵 `A [2, 3]` 对应的底层 `storage #1` 物理排列是 `[0, 1, 2, 3, 4, 5]`，`stride = (3, 1)`。
   执行 `T = A.transpose(0, 1)` 后：

    - **底层 `storage #1` 一动不动**，里面依然是 `[0, 1, 2, 3, 4, 5]`；
    - 视图元数据被改写成 `shape = (3, 2)`、`stride = (1, 3)`；
    - 检验元素 `T[0, 1]`：`0 + 0×1 + 1×3 = 3`，正好等于 `A[1, 0]`；
    - 但若按 `T` 的逻辑行主序依次读取 `T[0,0], T[0,1], T[1,0], T[1,1], T[2,0], T[2,1]`，访问到的物理槽位是 **`0 → 3 → 1 → 4 → 2 → 5`**——每次走列都要跳 3 格！因此 `T` 的逻辑顺序与 `storage #1` 的物理排列不再重合，`T.is_contiguous()` 变为 `False`。

3. **再做 `C = T.contiguous()` 发生了什么？——新分配存储并按逻辑序重写物理排列**
   `contiguous()` 必须同时满足两个硬约束：

    - **约束一（逻辑不变）**：`C` 的逻辑形状 `[3, 2]` 和每个坐标的值必须与 `T` 逐项相等（`C[0,1]` 必须还是 `3`）；
    - **约束二（物理连续）**：`C` 必须满足 `[3, 2]` 的标准连续步长 `stride = (2, 1)`，即 `C[0, 1]` 必须位于物理槽 `0×2 + 1×1 = 1`！

   在原有 `storage #1 = [0, 1, 2, 3, 4, 5]` 上，槽 `1` 里放的是数字 `1` 而不是 `3`，所以**绝无可能只改元数据就满足这两个约束**。框架只能**新分配一块独立的 `storage #2`**，沿着 `T` 当前的逻辑遍历顺序逐个搬运元素，把物理内存重写为 **`[0, 3, 1, 4, 2, 5]`**！

   这一步带来的两个直接后果：

    - **存储排列变了**：原来在内存中相邻的是原矩阵的同一行（`0, 1, 2`）；现在紧挨着存放的是转置后的同一行，也就是原矩阵的同一列（`0, 3`、`1, 4`、`2, 5`）；
    - **共享关系断了**：`T` 与 `A` 共享 `storage #1`，改 `T[0, 1] = 30` 会同步改掉 `A[1, 0]`；而 `C` 拥有全新的 `storage #2`，改 `C` 不会影响 `A` 或 `T`。

> **关键防坑**：如果一个张量**本来就连续**，`x.contiguous()` 会直接返回 `x` 自身（**不拷贝、不新建 storage**）。因此永远不要用 `contiguous()` 代替 `clone()` 来保证“独立可写副本”。

## 4. 视图兼容条件与隐式拷贝：`view`、`reshape`、`expand` 与 `gather`

理解了“视图 = 地址函数，拷贝 = 新建 storage”，就能回答工程中四个最常踩坑的问题。

### 4.1 合轴为什么受 `stride` 约束？为什么 `reshape` 会悄悄拷贝？

很多人误以为“只要非连续就不能 `view`，只要 `reshape` 跑通了就是零拷贝”——这两句都是错的。

对普通非退化轴（长度 > 1），要把相邻的两条逻辑轴 `k` 和 `k+1` **在不搬动数据的前提下**合并为一条长度为 `shapeₖ × shapeₖ₊₁` 的新轴，底层物理访问必须能被**单一新步长**覆盖，即必须满足**步长衔接条件**：

```text
strideₖ == strideₖ₊₁ × shapeₖ₊₁
```

用一组数字立刻验证：

- **可以零拷贝合并**：连续张量 `[2, 3, 4]` 的 `stride = (12, 4, 1)`。检查后两轴：`stride₁(4) == stride₂(1) × shape₂(4)`，说明读完一行的 4 个槽后，下一个物理槽正好是下一行的起点，因此 `view(2, 12)` 成立，新步长为 `(12, 1)`。
- **无法零拷贝合并**：换轴得到 `[2, 4, 3]`，其 `stride = (12, 1, 4)`。检查后两轴：读完第 2 轴的 3 个元素跨度是 `3 × 4 = 12`，但第 1 轴的步长只有 `1`（`1 ≠ 4 × 3`）。物理下标序列 `0, 4, 8, 1, 5, 9, …` 根本不是等差数列，找不到任何单一 `stride` 能描述它，因此 `view(2, 12)` 或 `view(-1)` 必然报 `RuntimeError`。
- **非连续照样可以 `view`**：只要**被拆分或合并的那几条局部轴自身满足衔接**，即便张量整体 `is_contiguous() == False`，`view` 依然可以零拷贝成功！下一节的融合 QKV 拆分就是典型例子（`Q [T, 4]` 的 `stride = (8, 1)`，整体非连续，但末轴步长为 `1`，可以零拷贝 `view(T, 2, 2)` 拆头）。

再对照 [PyTorch v2.14.1 `TensorShape.cpp` 的 `reshape`](https://github.com/pytorch/pytorch/blob/v2.14.1/aten/src/ATen/native/TensorShape.cpp#L2047-L2083)（摘出关键分支）：

```cpp
auto stride = at::detail::computeStride(self.sizes(), self.strides(), shape);
// 步长兼容时直接返回共享存储视图；不兼容时退回到下面这行：
return at::_unsafe_view(self.clone(at::MemoryFormat::Contiguous), shape);
```

看清这两行源码，就知道为什么**代码里没写 `contiguous()` 或 `clone()`，`reshape()` 依然可能触发整块张量的隐式拷贝**。排查性能或显存问题时，四层证据不可互相替代：

> **判语义看元素映射 → 判布局看 `stride / offset` → 判共享看 `storage` 关系 → 判快慢看实际 profile。**

### 4.2 广播视图 `expand`（`stride = 0`）的重叠陷阱

广播之所以不先复制数据，核心机制是把扩展轴的步长设为 **`stride = 0`**。例如形状 `[1, 2]`（`stride = (2, 1)`）经过 `expand(3, 2)` 后，逻辑视图变成 `[3, 2]`，`stride = (0, 1)`：

- `X[0, j]`、`X[1, j]`、`X[2, j]` 算出的物理地址全是 `0 + i×0 + j×1 = j`；
- 多个逻辑位置指向同一个物理槽位，**零拷贝省显存，但绝不是独立可写单元**。

对含 `stride = 0` 的重叠视图做原地写入（in-place write）会破坏语义，框架通常会直接拒绝；手写 `as_strided` 更必须严格校验越界与重叠。

### 4.3 相同输出 `shape`，截然不同的存储成本：连续切片 vs `gather`

同样产出形状为 `[T, D]` 的张量，底层成本可能天差地别：

- **连续范围切片**（如 `X[start:end, :]`）：只调整 `offset` 与 `shape`，零拷贝；但视图仍持有原来的大块 `storage`；
- **列表索引 / 布尔索引 / `gather` / `index_select`**（如去 padding 打包、MoE token dispatch、embedding 查表）：要按不规则索引表去收集元素，单一 `(offset, stride)` 无法表达，**必须新分配目标 `storage` 并执行拷贝**；读写是否连续、是否存在重复索引，都会直接影响算子实现与带宽利用率。

下面一段实验集中验证：共享存储与原地修改、`T.contiguous()` 物理重排、`view` 报错 vs `reshape` 隐式拷贝、非连续局部 `view` 成功、`expand` 零步长与 `gather` 地址差异：

```python
import torch

# 1. 原矩阵、切片、转置与转置+连续化
a = torch.arange(6).reshape(2, 3)
s = a[1:, :]                         # offset=3，仍连续，共享 storage #1
t = a.transpose(0, 1)                # stride=(1,3)，非连续，共享 storage #1
assert s.storage_offset() == 3 and s.is_contiguous()
assert a.stride() == (3, 1) and t.stride() == (1, 3) and not t.is_contiguous()

t[0, 1] = 30
assert a[1, 0].item() == 30          # t 与 a 共享同一物理槽位

c = t.contiguous()                   # 新分配 storage #2，物理排列重排
assert torch.equal(c, t) and c.stride() == (2, 1) and c.is_contiguous()
c[0, 1] = -1
assert a[1, 0].item() == 30          # c 已有独立拷贝，不再影响 a

# 2. view 受 stride 约束；reshape 在不兼容时隐式拷贝
try:
    t.view(-1)
except RuntimeError:
    pass
else:
    raise AssertionError("转置后的 stride=(1,3) 不兼容直接 view(-1)")

flat = t.reshape(-1)                 # 触发隐式拷贝后展平
assert flat.tolist() == [0, 30, 1, 4, 2, 5]

# 3. 非连续张量也能局部零拷贝 view（例如融合 QKV 切出的 Q）
qkv = torch.arange(16).reshape(2, 8)
q = qkv[:, :4]                       # shape=(2,4), stride=(8,1)，整体非连续
assert not q.is_contiguous()
q_heads = q.view(2, 2, 2)            # 末轴连续，拆头 view 零拷贝成功
assert q_heads.stride() == (8, 2, 1)

# 4. expand 的零步长视图：不分配新存储
row = torch.tensor([[10, 20]])
rep = row.expand(3, 2)
assert rep.stride() == (0, 1) and rep.data_ptr() == row.data_ptr()
```

下面再用 8 行纯 Python 直接校验切片、`gather` 与 `stride = 0` 广播的地址映射规则（不依赖框架分配器）：

```python
storage = list(range(12))
slice_row1 = [storage[4 + j * 1] for j in range(4)]                    # offset=4, stride=1
gather_rows = [[storage[t * 4 + j] for j in range(4)] for t in [2, 0]] # 按索引表收集
expand_addrs = [4 + i * 0 for i in range(3)]                           # stride=0 重叠地址
assert slice_row1 == [4, 5, 6, 7]
assert gather_rows == [[8, 9, 10, 11], [0, 1, 2, 3]]
assert expand_addrs == [4, 4, 4]
```

## 5. 常见推理张量操作与真实存储映射

把前面建立的「逻辑视图 vs 底层存储」框架带进真实推理代码，常见的张量操作立刻就能看透底层发生了什么。切换下方四个标签，对照推理中最常出现的四类存储模式：

```learn-diagram
tensor-ops-storage
```

### 5.1 融合投影后的 QKV 拆分（对照 vLLM）

现代推理框架常把 Q、K、V 三个线性投影合并成一次大矩阵乘，产出沿末轴拼接的融合张量 `[T, q_size + 2 × kv_size]`，随后再 `split` 拆成 `q`、`k`、`v`。

沿 [vLLM `LlamaAttention.forward`](https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py) 阅读链路（融合投影 → 末轴 `split` → RoPE → Attention → 输出投影），用第 3–4 节的存储机制能直接看出三件事：

- **三个变量、一块存储**：`split` 只是按宽度切出三个带不同 `offset` 的视图，并没有新分配三块内存；
- **为什么 `q` 整体非连续却能拆头**：`q` 的两行之间夹着 `k` 与 `v`，因此 `q.stride() == (8, 1)`、`q.is_contiguous() == False`；但每行内部 `stride = 1`，满足局部步长衔接，因此 `q.view(T, Nq, d)` 依然零拷贝成立；
- **切忌写死全模型头数**：在张量并行下，`q_size` 与 `kv_size` 是当前 rank 切分后的局部宽度，且 GQA 中 Q 头数与 KV 头数不必相等。

### 5.2 `TND` 与 `BNSD`：布局缩写、算子契约与是否需要 `contiguous()`

在打包推理中，`[T, N, D]`（`TND`）的 `T` 是多个请求打包后的 query token 总数，仅靠这组 `shape` 还不足以算注意力，必须同时配合序列边界、各请求历史 KV 长度、块表与 `dtype`（Decode 阶段每条请求只有 1 个 query token，但它要访问的 KV 历史远不止 1）。

对照 [vLLM-Ascend `attention_v1.py`](https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py)：其 `full_graph_fia` 路径使用 `TND`，在特定分支转为 `BNSD`，并在无块表分支对 `K/V` 调用 `contiguous()`；同一文件还存在其他算子路径。因此**不要下“某硬件必须全用 TND”或“非连续一定更慢”的绝对结论**——是否需要 `contiguous()`，由当前张量的 `stride` 与目标算子的输入契约共同决定，性能影响必须在目标硬件上实测。

### 5.3 分页 KV 存储：超出 `stride` 的二级块表寻址

PagedAttention 为了消除长短请求混合时的显存碎片，把一条逻辑序列切分成固定大小的块（每块 `P` 个 token），用**块表（`block_table`）**做二级地址映射：

```text
逻辑块号 b = t // P
块内槽位 s = t % P
物理块号   = block_table[b]
```

每个物理槽内部再存放 `[Nkv, d]`（K 与 V 各有一份）。对照交互图标签 ④：

- **它不是普通的 `view / stride`**：离散物理块之间的跳跃没有固定步长，单组 `(shape, stride, offset)` 根本表达不了，必须由算子查块表寻址；
- **有效数据量 ≠ 分配容量**：普通稠密缓存的有效数据量约 `2 × 有效 token 数 × Nkv × d × element_size`，而物理块池按整块预分配，还包含最后一个块里的未使用空槽；
- 具体后端的缓存轴序因实现而异（例如上述 Ascend 文件的 `get_kv_cache_shape` 会按布局配置选择不同轴序），此处不模拟专用 NZ 分块或量化尺度。

### 5.4 常见张量操作：视图、拷贝与存储检查清单

把最常遇到的操作汇总成一张排查速查表（基于 PyTorch 普通稠密 strided 张量常见行为，具体边界见 [Tensor Views 官方文档](https://docs.pytorch.org/docs/2.14/tensor_view.html)）：

| 操作 | 典型推理用途 | 常见存储行为 | 读代码 / 排障重点检查 |
|---|---|---|---|
| `slice / split / chunk` | 融合 QKV 拆分、截取部分 token | 通常零拷贝视图 | 新 `offset`、原 `stride`、小切片是否仍拖住大 `storage` |
| `view(shape)` | 拆头、合并 feature 轴 | 强制零拷贝（不兼容即报错） | 轴元素对应是否正确；被合并轴是否满足 `stride` 衔接 |
| `reshape(shape)` | 同上，容忍非连续输入 | 兼容则视图，否则**隐式拷贝** | 跑通 ≠ 零拷贝；检查 `is_contiguous()` 与 storage 共享 |
| `transpose / permute` | `BSND ↔ BNSD` 换轴、转置 `Kᵀ` | 零拷贝视图（改元数据） | 结果常变为非连续；下游算子是否接受该 `stride` |
| `contiguous()` | 适配要求连续输入的算子 | 已连续返回自身；否则**新分配并重排存储** | 物理顺序会改变；不要拿它代替 `clone()` 保证独立副本 |
| `clone()` | 需要可独立修改的副本、断开大存储引用 | 必然新分配并拷贝 | 瞬时双倍显存；断开对原大块 storage 的生命周期绑定 |
| `unsqueeze / expand` | 加轴、对齐偏置或掩码 | 零拷贝视图（`expand` 设 `stride=0`） | 重叠视图不可原地写入；逻辑 `numel` 远大于真实存储 |
| `gather / index_select` / 布尔索引 | Packing 去 padding、MoE dispatch、查表 | **新分配并收集拷贝** | 拷贝开销、访存局部性、序列边界元数据是否同步更新 |
| `cat / stack` | 拼接多段 KV、合并分片输出 | **必然新分配并拷贝** | 不要误当零成本视图；循环中反复 `cat` 会引发 `O(N²)` 拷贝 |
| `.to(dtype)` | `BF16 ↔ FP32` 类型转换 | 类型不同时**新分配并转换拷贝** | 精度变化；转换瞬间旧新两块缓冲同时存活 |

*(注：本节 vLLM / vLLM-Ascend 源码链接于 2026-11-04 按固定 commit 核对，用于追踪张量语义与存储契约，未在 GPU/NPU 上实测算子性能。)*

## 6. 数据类型、逻辑字节数与真实执行峰值

### 6.1 常见 `dtype` 与类型转换边界

`shape` 管组织，`stride` 管寻址，`dtype` 管每个物理槽位如何编码数值（见 [PyTorch Tensor Attributes](https://docs.pytorch.org/docs/2.14/tensor_attributes.html) 与 [element_size](https://docs.pytorch.org/docs/2.14/generated/torch.Tensor.element_size.html)）：

| `dtype` | 每元素字节数 | 常见用途 |
|---|---|---|
| `torch.bool` | 1 | 有效位置与布尔掩码（按 1 字节存储，**不是** 1 bit） |
| `torch.int8` / `uint8` | 1 | 小整数或量化存储（简单强转不等于完整量化方案） |
| `torch.int32` / `int64` | 4 / 8 | 长度计数、块表、token ID 与索引张量 |
| `torch.float16` / `bfloat16` | 2 / 2 | 权重与激活主流存储格式（同占 2B 但范围与精度不同） |
| `torch.float32` / `float64` | 4 / 8 | 累加器、归一化/softmax 数值稳定计算与对照实验 |

- **`.to(dtype=...)`** 保持逻辑形状不变，但在目标类型不同时会**新分配存储并重新编码数值**（可能截断小数或引入舍入），不要和只改形状解释的 `view(shape)` 混淆；
- 混合类型运算的提升规则并非简单“谁字节大用谁”，且算子内部的累加精度可以高于输入输出的存储 `dtype`（例如 BF16 输入在 FP32 中累加）。位编码、溢出与舍入细节留给《数值格式》。

### 6.2 从 `numel × element_size` 到一轮执行的真实显存峰值

对普通稠密张量，逻辑数据字节数是建立显存账本的第一步：

```text
逻辑字节数 = numel × element_size
```

例如 `[2, 3, 4]` 有 24 个元素，FP32 占 96 字节，BF16 占 48 字节。但**千万不要把所有变量的逻辑字节数简单相加当作显存占用**——真实执行中的显存账本至少有四类关键偏差（下面以一个 **48 MiB** 的张量 `A` 为例）：

1. **视图共享导致重复计数**：
   同时持有 48 MiB 的 `A`、它的零拷贝转置视图 `V`、以及拷贝后的 48 MiB 张量 `C`：

    - 按变量逻辑字节数累加：`48 + 48 + 48 = 144 MiB`（错误）；
    - 按底层独立 `storage` 计算：`A` 与 `V` 共享同一块，`C` 独占另一块，真实数据存储只有 **`96 MiB`**。
2. **小切片拖住大块 `storage`（隐蔽的内存泄漏）**：
   从 48 MiB 的 `A` 中只切出一个 1 KiB 的小视图 `tiny = A[:1, :512]` 并长期缓存，即使后面执行 `del A`，只要 `tiny` 还活着，**整块 48 MiB 的底层 `storage` 就无法释放**！逻辑 `numel` 很小，真实占用却纹丝不动。此时需要显式 `tiny = A[:1, :512].clone()` 断开与大 `storage` 的绑定。

3. **连续化与类型转换的瞬时双缓冲峰值**：
   显存峰值不只看最终保留下来的张量，还要看算子执行瞬间**旧缓冲与新缓冲是否同时存活**：

    - 执行 `C = T.contiguous()`（48 MiB 非连续张量）：拷贝完成前新旧两块并存，瞬时峰值达到 **`96 MiB`**；
    - 执行 `X_fp32 = X_bf16.to(torch.float32)`（48 MiB → 96 MiB）：读取旧 BF16 并写入新 FP32 期间两份并存，瞬时峰值达到 **`144 MiB`**，外加部分算子的临时 workspace。
4. **把三层显存口径分开报告**：
   实际 GPU/NPU 监控中，除了张量的**逻辑字节数**和底层**活跃已分配量（allocated）**，分配器还会向设备预留缓存池（**reserved**，含碎片与复用池）。汇报显存或定位 OOM 时，必须把这三层口径区分清楚，后续《代价模型》与《显存与 KV 管理》会继续展开。

## 排查张量问题的四步顺序

读模型公式或定位张量 bug、隐式拷贝与显存异常时，可以固定按以下四步拆解：

1. **先定轴语义与 `shape`**：给每条轴写明含义（`B/S/T/H/d`），按广播、归约和批量矩阵乘规则推导输出形状；
2. **再核对元素对应关系**：检查 `reshape` 与 `transpose/permute` 有没有混用，验证关键坐标的元素映射（如 `heads[b,h,s,j] == x[b,s,h×d+j]`）；
3. **再查 `stride`、`offset` 与 `storage` 共享**：判断当前操作是零拷贝视图（含 `stride=0` 重叠或小切片拖住大存储）还是新分配拷贝（`contiguous`、`reshape` 退回拷贝、`gather`、`cat`）；
4. **最后核对 `dtype` 与生命周期峰值**：确认存储类型与累加精度，区分逻辑字节数、活跃分配和双缓冲瞬时峰值。

接下来的《概率基础》为条件分布、后处理采样与投机解码建立语言；《数值格式》进一步解释 FP16/BF16 与低比特如何编码数值。进入模型结构与算子卷后，本篇的逻辑视图与物理存储视角会直接用于理解多头注意力、KV Cache、FlashAttention 与 PagedAttention 的数据搬运和显存账本。

## 参考与修订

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

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-10-24 | v0.1 | 首稿：轴与形状、索引与广播、reshape 与换轴、stride 与视图、dtype 与逻辑字节数；附 CPU PyTorch 实验 |
| 2026-10-26 | v0.2 | 从前篇 token/feature 轴承接 batch 与多头排布，补 Linear 二维对照、打包 token 与序列边界、BSND/BNSD/TND、注意力轴追踪及固定版本源码导读 |
| 2026-11-04 | v0.3 | 新增六组张量/存储图及固定 commit 的推理源码导读 |
| 2026-11-04 | v0.4 | 补充视图地址函数、合轴 stride 约束、切片与 gather 及执行峰值分析 |
| 2026-11-20 | v0.5 | 精简前段基础并移除自测；以「逻辑视图 vs 底层存储」与「转置+连续化如何重排物理存储」为主线重写，将推理常见张量操作与存储/拷贝/峰值机制打通，并将静态 SVG 升级为三组明暗自适应原生交互图（`tensor-reshape-heads` / `tensor-storage-view` / `tensor-ops-storage`） |
