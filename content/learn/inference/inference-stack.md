---
title: "推理软件栈：OS、驱动、运行时与框架"
type: guide
domain: inference
status: active
one_liner: "打通从模型代码到 GPU/NPU 的全栈路径：双生态分层、运算单元、SIMT/SIMD、GPU 编程组织、编译与图重放。"
prereq: [hardware-basics]
related: []
sources:
  - https://docs.nvidia.com/cuda/cuda-programming-guide/
  - https://docs.nvidia.com/cuda/cuda-programming-guide/02-basics/asynchronous-execution.html
  - https://docs.pytorch.org/docs/2.14/torch.compiler.html
  - https://www.hiascend.com/
  - https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py
  - https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py
version: "v0.3"
---

# 推理软件栈：OS、驱动、运行时与框架

上一篇拆开了服务器里的物理芯片与存储层级，但 `Y = XW` 不会自己跑到 Tensor Core 或 Cube 单元上。一行 Python 代码要真正驱动硬件干活，必须穿过推理框架、执行适配、硬件使能、驱动与操作系统一整条软件栈。

本篇沿六条主线把这条链路彻底打通：**双生态软件栈全景 → GPU/NPU 运算单元、SIMT vs SIMD 与 GPU 编程组织方式 → 异步执行与 Stream/Event → Eager、`torch.compile` 与 CUDA / Ascend ACL Graph 流程及收益 → 运行时显存分配器 → 分层排障清单。**

## 1. 软件栈全景：从导读六层落到 NVIDIA 与昇腾双生态

对照导读的六层架构，把推理工程师每天打交道的组件一一对号入座，重点看清**硬件使能层的四大件**（运行时、算子库、编译器、通信库）各自干什么。切换下方生态标签并点击任意一层查看细节：

```learn-diagram
stack-ecosystem-map
```

同一个 Python 函数名，为什么在两次请求里可能走到完全不同的底层实现？关键在**框架分派器（Dispatcher）**：

- PyTorch 收到 `F.linear` 或自定义 Attention 调用时，会同时检查输入张量的 **`device`、`dtype`、`shape`、`stride`、量化标志与可用后端**，再分派到具体 kernel（例如 NVIDIA 走 cuBLAS / FlashAttention / FlashInfer，昇腾经 `torch_npu` 走 CANN Ops / ATB）；
- 即使在同一个模型里，Prefill 与 Decode、不同 `head_dim` 或是否带块表，也可能命中完全不同的算子分支。

对照两组固定 commit 的真实源码线索可以直观看到上下两层的分工：

- [vLLM `LlamaAttention.forward`（128eb0f9ca38）](https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py)：负责模型层面的融合 QKV 投影、拆头、RoPE 与 Attention 调用，它本身不写死底层硬件 kernel；
- [vLLM-Ascend `attention_v1.py`（7d9e52da9760）](https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py)：负责后端适配层如何按昇腾算子契约组织 `TND`/`BNSD` 布局、序列长度、块表与 `torch_npu` 参数。

*(注：以上源码入口仅用于定位分层职责，不可直接假定两个独立快照是已验证兼容的安装组合。)*

## 2. 运算单元、SIMT vs SIMD 与 GPU 编程组织方式

要看懂算子库、Triton 或 Ascend C 在写什么，必须理解底层芯片的**功能单元分工**、**SIMT 与 SIMD 的执行差异**，以及 **GPU 编程的四级线程组织模型**。

### 2.1 GPU 与 NPU 常见的运算单元及作用

面对 Transformer 推理里的矩阵乘、Softmax/RMSNorm、地址索引与数据搬运，GPU 和 NPU 内部都按专职硬件单元分工协作：

| 类别 | NVIDIA GPU 对应单元 | 昇腾 NPU（达芬奇）对应单元 | 在 LLM 推理中的核心作用 |
|---|---|---|---|
| **矩阵计算单元** | **Tensor Core** | **Cube 单元** | 扛起 90%+ 算力：线性层 QKV/O/FFN 的 GEMM 与 Attention 中的 `QKᵀ`、`PV` 矩阵乘加 |
| **向量 / 标量计算单元** | **CUDA Core**（FP32/INT32 ALU） | **Vector 单元**（宽向量） + **Scalar 单元**（标量控制） | 逐元素激活（SiLU/GeLU）、RMSNorm、残差相加、量化缩放、地址与循环控制 |
| **特殊函数单元** | **SFU（Special Function Unit）** | **Vector 专用指令** | 计算 `exp`、`rsqrt`、`sin/cos`——直接决定 Softmax、RMSNorm 与 RoPE 的超越函数吞吐 |
| **数据搬运引擎** | **LD/ST 单元 & TMA**（Tensor Memory Accelerator） | **MTE1 / MTE2 / MTE3**（多路异步搬运引擎） | 在 HBM 与片上 SRAM / L1 / UB 之间搬运分块数据，与计算单元并行流水重叠 |

### 2.2 SIMT 与 SIMD 的本质区别

**SIMD（Single Instruction Multiple Data）** 与 **SIMT（Single Instruction Multiple Threads）** 都能“用一条指令做大量并行计算”，但它们的编程抽象与分支处理机制完全不同：

| 对比维度 | SIMD（单指令多数据） | SIMT（单指令多线程） |
|---|---|---|
| **典型硬件** | CPU（AVX2 / AVX-512 / NEON）、NPU **Vector 单元** | NVIDIA / AMD **GPU（以 Warp / Wavefront 为单位）** |
| **编程视角** | **显式向量视角**：程序员或编译器把多个连续数据打包进固定宽度的向量寄存器，显式调用宽指令一次算 N 个数 | **单线程标量视角**：程序员只写“单个线程怎么算自己的那份数据”，硬件自动把 **32 个线程打包成一个 Warp** 锁步发射 |
| **寄存器与状态** | 所有数据槽共享同一条指令流（单一 PC），没有独立线程状态 | Warp 内每个线程拥有**私有寄存器**与**逻辑独立程序计数器（PC）** |
| **条件分支处理** | 无硬件分支调度，必须由代码显式算出布尔向量掩码（Mask）再做混合选择（Predication） | 允许线程写普通 `if / else`；但若同一 Warp 内出现**分支发散（Warp Divergence）**，硬件只能把两条分支**串行执行两遍**（各自掩码屏蔽非活跃线程），算力吞吐减半！ |
| **隐藏访存延迟方式** | 主要靠硬件预取、大缓存或软件显式双缓冲流水（如 NPU MTE） | SM 同时驻留几十个 Warp，某 Warp 等 HBM 时，硬件调度器在 **1 个周期内零开销切换到另一个就绪 Warp** |

> **一句话记住**：SIMD 是“**1 个工人拿 1 把大宽铲子同时铲 8 份土**”，SIMT 是“**32 个工人各拿小铲子组成一个班（Warp），听同一个班长喊口令同步动作**——只要班里有人动作不一致（分支发散），就得分两轮喊口令，一半人干站着等”。

### 2.3 GPU 编程的四级层次组织方式

在 CUDA / Triton 编程模型中，一次 Kernel Launch 会把成千上万个线程组织成严格的四级层次，与 GPU 物理硬件和存储层级一一对应：

- **Grid（网格）**：一次 Kernel 启动的全部线程集合（按 1D/2D/3D 逻辑排布），映射到**整张 GPU**，所有线程共同可见片外 **Global Memory（HBM）**；
- **Thread Block / CTA（线程块）**：一组协作线程，由硬件调度器整体指派到**同一个 SM（流多处理器）** 上执行。块内线程**共享同一块片上 Shared Memory（SRAM）** 并可用 `__syncthreads()` 同步；不同 Block 之间彼此独立、不保证执行顺序，这让同一份代码可以无缝扩展到 40 个 SM 或 132 个 SM 的不同显卡；
- **Warp（线程束，NVIDIA 固定 32 线程）**：SM 上**硬件发射与调度的最小物理单位**，32 个连续线程按 SIMT 锁步执行。Warp 内支持极快的寄存器级直接交换（Warp Shuffle，广泛用于 Softmax / RMSNorm 的高效归约），且同 Warp 内 32 线程访问相邻 HBM 地址时会触发**合并访存（Memory Coalescing）**，把 32 次散读合成一次宽突发事务；
- **Thread（单线程）**：最小执行单元，独占一份高速**寄存器（Register）**，通过内置坐标 `blockIdx`、`blockDim`、`threadIdx` 计算自己负责的元素下标。

*(对比昇腾 NPU / Ascend C 视角：昇腾按多核 **SPMD（单程序多数据）** 把任务切分成多个逻辑 **Block** 映射到各个 **AI Core** 并行；单个 AI Core 内部不再维护几十个 SIMT Warp，而是以显式 **Tiling 分块 + Scalar 控制 + MTE/Cube/Vector 流水线双缓冲** 掩盖 HBM 延迟。)*

点击下方交互图切换两个标签，分别查看 **GPU 四级层次与硬件映射** 以及 **SIMD vs SIMT 分支发散演示**：

```learn-diagram
stack-gpu-simt
```

## 3. Host 与 Device 异步协同：Stream 队列与 Event 同步

理解了硬件内部怎样跑算子，再往上一层看 **CPU（Host）如何把算子交给 GPU/NPU（Device）**。

推理运行时（CUDA Runtime / AscendCL）默认采用**异步执行模型**：

- **提交不等于完成**：当 Python 执行 `y = x @ w` 并返回下一行时，CPU 往往只是把“启动 GEMM kernel”的命令塞进了设备的一个**任务队列（Stream）**里，设备端可能才刚排上队；
- **同 Stream 保序，跨 Stream 可并发**：塞进同一个 Stream 的任务按 FIFO 严格先后执行；放进不同 Stream 的任务（例如一条 Compute Stream 算矩阵乘，一条 Comm Stream 做多卡 AllReduce，或一条 Copy Stream 做 H2D 搬运）允许在硬件上**真正并行重叠**；
- **跨 Stream 依赖靠 Event**：如果流 B 的某个算子必须等流 A 的前序结果算完，不必让 CPU 傻等，只需在流 A 插入一个轻量级 **Event（事件）**，再让流 B `wait_event` 即可建立设备端硬件依赖。

这套异步机制直接带来两个推理工程高频坑：

1. **测算子耗时必须同步**：直接用 `time.time()` 包住一次矩阵乘，测到的往往只是几微秒的“CPU 入队耗时”，不是真实执行时间；必须先预热，再使用设备 Event 或在起止点显式 `synchronize()`；
2. **报错行号经常滞后**：某个 kernel 在设备端发生越界访存（illegal memory access），CPU 早已跑到几十行代码之后，直到遇到下一次显式同步点（如 `.cpu()`、`.item()` 或内存分配）错误才突然抛出。排障时可临时开启同步调试模式（如 `CUDA_LAUNCH_BLOCKING=1`）精准抓出事发算子，但**绝不能拿同步调试模式测性能**。

## 4. 三种执行模式与流程：Eager、`torch.compile` 与 CUDA / Ascend ACL Graph

在真实大模型 Decode 阶段，单步只处理很少的 token，一个融合算子在 GPU/NPU 上可能只跑 **5–20 微秒**；如果每层几十个小算子都靠 Python 解释器逐个走完框架分派再发给驱动，**CPU 发射耗时很容易超过设备计算耗时**，导致 GPU/NPU 出现大片空闲气泡！

现代推理框架主要用两类大杀器解决不同维度的开销：**编译融合（`torch.compile`）** 与 **静态图捕获重放（CUDA Graph / Ascend ACL Graph）**。切换下方交互图的三种模式，对照完整流程、双轨时间轴与收益边界：

```learn-diagram
stack-exec-flow
```

### 4.1 `torch.compile` 的主要流程与收益

`torch.compile` 是 PyTorch 2.x 的图编译管线，推理路径的核心流程分四步：

1. **TorchDynamo 字节码抓图**：在 Python 字节码层面拦截模型前向函数，把连续的张量操作提取为一张干净的 **FX 计算图**（遇到不支持的 Python 动态控制流或第三方副作用会触发 **Graph Break 图断裂**，把整张图切成多段）；
2. **AOTAutograd 算子规整**：把高层复合算子拆解为标准化基础原语（推理场景无需反向图，只保留前向）；
3. **后端图优化与算子融合（如 TorchInductor）**：分析相邻算子的数据依赖，把连续的逐元素操作、规约与量化（如 `残差加 + RMSNorm + FP8/INT8 量化` 或 `SiLU + 逐元素乘`）合并进**同一个片上循环**；
4. **代码生成与缓存**：把融合后的子图编译成 **Triton / C++ 机器码（Kernel）** 并缓存，后续同形状或动态符号范围内直接复用。

- **核心收益**：**真正减少设备端 Kernel 数量和中间张量的 HBM 读写往返**（在带宽受限的逐元素/Norm 算子上提速极明显），并减少 Python 解释器逐行调度；
- **主要边界**：首次运行存在**冷启动编译耗时**（生产通常持久化编译缓存或预热）；频繁 Graph Break 或动态 shape 触发重编译会抵消收益。

### 4.2 CUDA Graph 与 Ascend ACL Graph 的主要流程与收益

**CUDA Graph（NVIDIA）** 与 **Ascend ACL Graph（昇腾 CANN / `torch_npu` / vLLM-Ascend）** 走的是另一条思路——**录制与一次性重放**：

1. **Warmup（预热）**：先按目标形状在普通流里跑一两轮，确保算子库句柄初始化、内存池分配就绪；
2. **Capture（图捕获）**：开启流捕获模式，让模型按真实路径跑一遍前向；此时驱动并不真正执行计算，而是把整条流里发射的所有 Kernel、参数、固定显存地址与流间 Event 依赖全部**录制成一张静态执行图**并实例化；
3. **按 Batch 分桶预捕获**：因为图内张量形状和缓冲区地址必须固定，推理框架（如 vLLM / vLLM-Ascend）会在启动阶段按常见 `batch_size` 分桶（如 `1, 2, 4, 8, 16, 32, 64…`）分别捕获多张图，运行期把实际 batch pad 到最近的一档；
4. **原地更新 + Replay（重放）**：每轮 Decode 时，框架把新的 `input_ids`、位置编号、序列长度与 PagedAttention 块表**原地拷贝（in-place copy）**进预先绑定的固定显存缓冲区，随后 CPU **只发 1 条 Graph Launch 指令**，整张包含数百个算子的计算图便由运行时/设备端连续跑完！

- **核心收益**：**把几百次 CPU 逐算子发射压成 1 次下发，彻底消除小 batch Decode 时的 CPU-bound 发射空泡**，显著压低 TPOT（逐 token 延迟）；
- **核心边界**：Graph 重放**不会改变算子本身的数学计算量和 HBM 读写量**，也不能直接捕获带主机端动态条件分支（如 `if tensor.item() > 0`）或动态分配新显存的代码；若重放前忘记刷新固定缓冲里的 metadata（如 KV 长度或块表），即使不报错也会算出语义错误。

| 执行模式 | 改变设备端算子吗？ | 省掉的核心开销 | 对动态 Shape 的容忍度 | 推理工程常见用法 |
|---|---|---|---|---|
| **Eager** | 不改变 | 无（最灵活、好调试） | 原生支持任意动态 shape | 调试精度、变长极端分支、Prefill 大算子 |
| **`torch.compile`** | **改变（融合生成新 Kernel）** | **中间张量 HBM 读写** + 减少 Kernel 数 | 支持符号动态 shape，但防 Graph Break | 融合 Norm / 激活 / 残差 / 量化小算子 |
| **CUDA / ACL Graph** | 不改变 | **CPU 逐算子发射与调度空泡** | 要求固定地址与形状（需按 batch 分桶） | Decode 热路径标配；常与 `torch.compile` 叠加使用 |

> **工程最佳实践（vLLM / vLLM-Ascend 常见组合）**：`torch.compile` 与 CUDA Graph / ACL Graph **不是二选一，而是上下游互补**——先由编译融合把碎算子合成少而精的融合 Kernel（省 HBM 带宽），再把整步融合后的前向捕获进分桶 Graph（省 CPU 发射开销）。

## 5. 运行时显存分配器与异步生命周期

承接张量篇第 6.2 节的显存账本，从软件栈视角看清一个极常见现象：**为什么代码里已经 `del tensor`，`nvidia-smi` 或 `npu-smi` 显示的显存占用却一动不动？**

因为直接调用驱动级 `cudaMalloc / cudaFree`（或 `aclrtMalloc / aclrtFree`）不仅开销大，还可能触发隐式设备同步、打断流水线。PyTorch 等框架在运行时之上维护了一层**缓存显存分配器（Caching Allocator）**：

- **整块批发、池内零售**：分配器向驱动申请大块显存纳入缓存池（`reserved`），再按需切分给活跃张量（`allocated`）；张量释放时，显存归还给框架缓存池供下一轮零同步复用，**默认不立刻退还给驱动/OS**，所以外部工具看到的占用不变（不是内存泄漏！）；
- **异步缓冲区所有权**：Python 变量离开作用域只代表 Host 端引用归零，不代表设备 Stream 里排队等待的算子已经读完这块显存。同 Stream 内分配器可安全按序复用，**跨 Stream 共享张量时必须通过 `record_stream` 或 Event 延长生命周期**，否则可能被新算子提前覆写造成诡异精度损坏；
- **长稳运行防真泄漏**：请求取消、超时或异常退出时，调度器与 Worker 必须确保释放对应的 KV 块引用与临时缓冲，排查容量时始终把 `live tensors`、`allocated`、`reserved` 与工具进程占用分开看。

## 6. 分层排障速查表与最小可复现环境清单

出问题时先判断“异常属于哪一层”，可以省掉 80% 盲目排查时间：

| 故障现象 | 优先排查软件层 | 核心检查项与防误判提醒 |
|---|---|---|
| 设备不可见 / `undefined symbol` / 算子加载失败 | OS / 驱动 / 运行时与框架 ABI | 核对驱动版本、CUDA/CANN 版本、PyTorch / `torch_npu` 与插件 wheel 编译环境是否匹配，不必先怀疑模型权重 |
| `shape / layout` 报错或精度异常 | 模型适配层 / 算子分派契约 | 核对轴语义、stride、dtype 与后端要求（如 `TND` vs `BNSD`）；shape 相同不代表布局兼容 |
| 首次请求极慢、后续很快 | 编译器 / 图捕获 / 缓存层 | 区分首次 `torch.compile` 编译、CUDA/ACL Graph 分桶捕获与权重冷加载，勿把首次耗时当稳态吞吐 |
| 开了编译或 Graph 但吞吐没涨 | 编译 / 调度 / 算子分派层 | 用 Profiler 查是否发生 Graph Break、频繁重编译、fallback 到慢速算子，或此时本就卡在 HBM 带宽而非 CPU 发射 |
| 偶发 `NaN` 或异步越界报错 | 运行时 / 数值 / 同步语义 | 先固定输入和 `τ=0` 复现，开同步模式定位最早出错算子，再查全屏蔽 mask、除零、FP16 溢出或跨流覆写 |
| 显存 OOM 或长跑上涨 | 引擎 KV 管理 / 缓存分配器 | 区分权重、KV 块池、激活峰值、workspace 与分配器碎片；检查异常请求是否归还块表 |

### 最小可复现环境记录与三层证据原则

提交性能对比或 Bug 复现单时，一份合格的环境记录应包含：**模型与 tokenizer revision、推理框架与插件版本（含 commit）、驱动与 CUDA/CANN 运行时版本、硬件卡型、量化方案、启动参数（并行度/Graph/compile 开关）及输入输出长度与并发负载**。

做任何性能或路径判断时，严格区分三层证据：

1. **源码里存在该分支**（静态阅读结论）；
2. **本次请求实际命中了该分支**（日志或 Profiler kernel 名称证据）；
3. **本机在目标负载下实测到端到端收益**（预热后的稳态吞吐与延迟数据）。

至此，「数学与计算基础」卷全部收官。下一卷[模型结构：从 token 到 logits 的结构地图](/learn/inference/architecture-intro)将把前面建立的矩阵乘法、张量布局、概率采样、数值量化与软硬件栈，逐一装配成真实的大语言模型前向链路。

## 参考与修订

- [NVIDIA CUDA C++ Programming Guide](https://docs.nvidia.com/cuda/cuda-programming-guide/)
- [NVIDIA CUDA：Asynchronous Execution & Streams](https://docs.nvidia.com/cuda/cuda-programming-guide/02-basics/asynchronous-execution.html)
- [PyTorch 2.14：`torch.compiler` 与 `torch.compile` 官方文档](https://docs.pytorch.org/docs/2.14/torch.compiler.html)
- [昇腾社区（CANN / Ascend C / ACL Graph 文档入口）](https://www.hiascend.com/)
- [vLLM（128eb0f9ca38）：LlamaAttention.forward](https://github.com/vllm-project/vllm/blob/128eb0f9ca383353a867009126683e97dd0312e8/vllm/model_executor/models/llama.py)
- [vLLM-Ascend（7d9e52da9760）：attention_v1.py](https://github.com/vllm-project/vllm-ascend/blob/7d9e52da97606050f61f33275b9d9a0def86881a/vllm_ascend/attention/attention_v1.py)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：推理软件栈职责图（静态 SVG）、源码线索、编译/图捕获与排障层次 |
| 2026-11-23 | v0.3 | 重写完善 NVIDIA CUDA 与昇腾 CANN 双生态软件栈、GPU/NPU 常见运算单元、SIMT vs SIMD 与分支发散、GPU 编程四级层次（Grid/Block/Warp/Thread）、异步 Stream/Event、`torch.compile` 与 CUDA/Ascend ACL Graph 完整流程及收益对比、缓存显存分配器与分层排障；移除自测；升级为三组统一风格原生交互图（`stack-ecosystem-map` / `stack-gpu-simt` / `stack-exec-flow`） |
