---
name: learn-atlas
description: 学习内容（/learn，LLM 推理技术基础）的内容骨架、Markdown 渲染、登录编辑与知识库归档。适用场景：新增或修改学习文章、调整 series.yaml/章节顺序、修改 /learn 页面与样式、排查学习内容构建失败、把文章归档到 InferTechNote。
---

# 学习内容专家（/learn）

## 职责边界

- 负责 `content/learn/**`、`collector/learn.py`、`templates/learn_*.html`、`templates/_learn_tree.html`，以及 `static/assets/style.css` 的 `.learn-*` 段。
- 不负责 `/knowledge` 的渲染（[knowledge.py](../../collector/knowledge.py)）、报告厅与榜单。
- 内容以站点仓库为唯一事实源；InferTechNote 只做单向归档，站点永不读归档。

## Runbook

1. **新增文章**：在 `content/learn/inference/` 写 `<slug>.md`，frontmatter 必填 `title/type/domain/status/one_liner`；把 slug 加进 `series.yaml` 对应卷；更新 `ROADMAP.md` 状态。
2. **校验**：`sudo -u daimonkey -H .venv/bin/python -m unittest tests.test_learn`；`learn.load_all()` 会检查目录一一对应、prereq 顺序、one_liner 长度、domain/slug。
3. **构建**：`sudo -u daimonkey -H .venv/bin/python -c "from collector import sitegen; sitegen.build()"`（只建站，不跑 AI/采集）；或按仓库常规 `-m collector --build`。
4. **验收**：`/learn`、`/learn/inference/<slug>` 返回 200；左侧树、上下篇、TOC 正常；`scripts/verify.py` 全绿。
5. **发布**：保存即公开；审核是事后标记（P2）；改文后重新构建即可。
6. **归档**：文章定稿后生成对应原子笔记，与文章一起归档到 InferTechNote（P2 脚本，当前手动）。

## 约束

- slug 稳定；改名视为新篇，旧 URL 归档或 301。
- `series.yaml` 是完整课程目录：已发布只写 slug；规划章节写 `planned: true` + `title`，左侧显示“待发布”、不可点。
- `one_liner` ≤60 字，独立可读；`domain` 固定 `inference`。
- 学习页链接用 `/learn/<series>/<slug>`；知识库链接用 `/knowledge/notes/...` 或 `../knowledge/...`（构建期按 `kb_known` 改写）。
- 不放开 Markdown 原始 HTML；`viz`/`video` 将来由 builder 注入可信标记。
- 作者撰写的教程目标、卷表和章节结构是内容主线；软硬件架构图只辅助展示。图表/路线优化不得连带重写目标或正文；涉及扩大范围时先保留原稿并给独立对照版本供作者评估。
- 构建失败保留旧 `/learn` 输出，错误写 `data/learn-build-error.json`，不阻断榜单页。

## 常见调整

| 需求 | 落点 |
|---|---|
| 新增/调整章节顺序 | `content/learn/inference/series.yaml` |
| 改文章 | `content/learn/inference/<slug>.md` |
| 改列表/文章布局 | `templates/learn_index.html`、`learn_article.html`、`_learn_tree.html` |
| 改样式 | `static/assets/style.css` 的 `/* 学习内容 */` 段 |
| 改导航/侧栏 | `templates/base.html` 的 `learn_page` 分支 |
| 改校验规则 | `collector/learn.py` 的 `load_all()` |
| 首页入口 | `templates/index.html` 的「推理基础」卡 |

## 排障

| 症状 | 检查 |
|---|---|
| `/learn` 404 | `dist/learn.html` 是否存在；构建日志是否有 learn 异常 |
| 文章不在导航 | 是否已加入 `series.yaml`；`status` 是否 `archived` |
| 构建报 one_liner | 超过 60 字，或 frontmatter 缺字段 |
| 相对链接 404 | slug 是否在 `series.yaml`；资源是否在 `assets/` |
| 知识库链接失效 | `related` 路径是否在知识库快照中；缺失只告警不阻塞 |

## 决策记录

- 2026-10-22：主存储由知识库仓库改为站点 `content/learn/`；取消“未审不可见”门禁；知识库改为单向归档。
- 2026-10-23：`/learn` 骨架 +《导读》上线；HBM-UB-Cube 动态图暂缓，先做内容骨架与后续文章。
- 2026-10-23：文章写完后生成原子笔记归档（需求方决定），不只是镜像文章。
- 2026-10-24：接手核对：课程已重排为七卷 44 篇，已有《导读》《知识库核心思路》两篇，其余 42 篇待发布；最新内容状态以 `series.yaml` 与 `ROADMAP.md` 为准，设计文档实施表尚未列出第二篇。路线图建议先补请求生命周期、代价模型、KV Cache、数值格式四篇。服务器仓库属 `daimonkey` 用户，root SSH 检查 Git 时应使用 `sudo -u daimonkey git ...`，无需修改全局 safe.directory。服务器实际验证 `sudo -u daimonkey .venv/bin/python -m unittest tests.test_learn`：7 项通过；`/learn` HTTP 200。
- 2026-10-24（优化评估，建议尚未实施）：导读四图目前都是 Mermaid；`static/assets/knowledge.js` 在每次页面加载后按可见性调用 `engine.render()`，未缓存 SVG，且初始化固定 `theme: "dark"`。建议导读采用构建时输出的 HTML/CSS 分层架构与路线卡片，复杂连线图用预制 SVG，避免读者访问时执行图布局。应区分“技术栈架构”和“课程顺序”：前者覆盖硬件、OS/驱动、硬件使能（运行时/编译/算子/通信）、模型执行与推理框架；模型结构及权重作为输入，性能/精度验证贯穿各层。参考昇腾官网 https://www.hiascend.com/ 的硬件使能/AI 框架/推理引擎职责划分，避免把不同生态画成严格一一对应的调用栈。课程建议优先补软硬件栈与张量基础、理顺 tokenizer/embedding 与 dense FFN/MoE 前置关系，并将具体模型和特殊算子作为通用原理的案例。知识库建议明确学习篇、专题笔记与实验记录的不同职责；文章镜像承担备份，派生笔记承担检索，不把派生笔记当成备份。正式改动前以用户后续反馈确定范围。
- 2026-10-24（内容与静态架构落地）：按用户反馈独立“数学与计算基础”卷，保留并补齐线性代数、张量、概率、信息论；模型结构前置于推理基础，总计八卷 48 篇规划、2 篇已发布。`request-lifecycle` 保留 slug，聚焦 Prefill/Decode/采样；框架调度与执行器路径留在系统卷。导读删三张路线图，改文字；首图采用固定 `learn-diagram` / `inference-stack` 标记，由 `learn._render_diagrams()` 在 Markdown 清洗后注入白名单模板，未知标记保留代码，禁止动态模板路径。知识库核心重写为学习篇、专题笔记与实验记录，区分备份和提炼，并明确证据及版本关系。目录入口和页脚同步文案。本轮无新增项目依赖。
- 2026-10-24（本地验证）：建立 Python 3.12 虚拟环境并安装既有 requirements 锁定依赖；首次构建需先 `python -m collector --init-db`，然后 `python -m collector --build`。`.venv/bin/python -m unittest discover -s tests` 446 项通过；学习模块 8 项通过；`scripts/verify_learn.py` 通过；两项 knowledge Node 测试通过。`scripts/verify.py --base http://127.0.0.1:18081` 因本地空采集库缺少榜单/产品/新闻而中止，不能记为全站验收通过。浏览器验证明暗主题、1440/880/390px 布局及架构图跳转；880/390px 无横向溢出，导读未加载 Mermaid。服务器上传被自动审批拦截，当前成果仅在本地，待用户明确允许上传后再部署验证。
- 2026-10-24（服务器发布完成）：用户明确授权直接修改服务器后，重新核对远端工作区干净、版本一致且无更新任务运行；先在独立临时副本运行 446 项 Python 测试（1 项跳过）、内容链接校验和两项 Node 回归，均通过。按逐文件 SHA-256 校验确认线上源文件未被并行修改，备份涉及源文件后发布，执行 `sudo -u daimonkey -H env DM_SITE_URL=http://106.12.30.116:8080 .venv/bin/python -m collector --build`；生产 `scripts/verify.py` 143/143 通过。源文件备份目录名 `backups/learn-20261024-152215`；未改服务进程代码，无需重启。公网浏览器访问被策略拒绝，未取得线上截图；视觉证据来自此前本地同版明暗/窄屏检查。
- 2026-10-24（作者主线与对照评审）：用户指出上一轮导读重写改变了其教程目标与卷表组织，明确“卷表为主，架构图仅展示”。本轮新增 `docs/reviews/learn-introduction-20261024/` 原稿、最小改动版、上轮重写版快照；正式导读和课程目录保持本轮开始时的版本。最小改动版逐字保留首图前的目标/卷表与结尾，只替首图及图注和路线段落；独立 `/design/learn-introduction` 默认 A 版，可切 B 版，原始 Markdown 可展开；不进入课程目录/sitemap。原稿七卷和当前八卷的差异在评审页外层说明，待作者评估后再统一。8 项学习测试、原文范围检查、构建、noindex/sitemap 检查和主题脚本语法检查通过；本轮浏览器访问被授权策略拒绝，未做新的视觉验收。
- 2026-10-24（对照页上线验收）：独立对照页已发布，正式导读源文件 SHA-256 保持 `7cb3b399027497ba98686010fe10b39a6b1d08e3376b7733db7ed9fba3d84c20`。服务器学习模块 8 项测试及全站 `scripts/verify.py` 143/143 通过；备份目录名 `backups/learn-compare-20261024-153425`。发布新增文档目录时须先创建父目录并设置所属用户；首次尝试因父目录缺失触发源文件恢复，补齐后发布成功。

- 2026-10-24（作者确认 A 版）：用户明确选择对照页 A。正式 `introduction.md` 逐字采用 `minimal-change.md`，保留作者的教程目标、卷表、标题结构及结尾，仅更新图/图注与学习路线；B 版与原稿继续留作对照。此次不调整课程目录，不擅自统一原稿七卷表述和现目录八卷的差异。
- 2026-10-24（A 版发布验证）：本地学习模块 8 项测试、内容链接校验、A 版逐字一致性与原文范围检查通过；本地及服务器均执行 `-m collector --build`。服务器全站验收 143/143 通过，旧版备份目录名 `backups/learn-adopt-a-20261024-153948`。对照页已标注正式采用 A，原始快照和 B 版继续保留。
- 2026-10-24（导读按作者反馈精修）：卷表的卷名、顺序、内容范围与 `series.yaml` 八卷同步，导语及 one_liner 改为八卷；作者的教程目标及三条路线保持原样。架构图仅作无链接静态展示，保留六层主干，在推理框架上方设“模型定义与资源”（结构/权重/配置及 Tokenizer 配套资源），删除原图标题、模型输入条、跨层验证、层编号与课程跳转。结尾更新阅读建议及交流文字，三个联系入口保留 Markdown href，以内置 `attr_list` 扩展的 `.learn-contact` 类配合 CSS 卡片样式呈现，无新增依赖；bleach 仍清洗事件及内联样式。A/B 原稿正文快照保留，评审页标明正式页已继续迭代及图示复用当前样式。
- 2026-10-24（精修发布验证）：本地及服务器学习模块 8 项测试、`scripts/verify_learn.py` 通过；实际执行两端 `-m collector --build`，服务器全站 `scripts/verify.py` 143/143 通过。额外核对八卷名称/顺序/锚点与 series 完全一致、图内无链接且资源层在框架之上、删除项不再出现、三处联系卡片及 mailto 正确、作者目标逐字保留；attr_list 允许样式类但事件/内联样式仍被清洗。服务器源文件备份目录名 `backups/learn-refine-20261024-155211`。

- 2026-10-24（恢复 B 版参考与修订）：用户澄清要保留的是此前 B 版的修订记录和索引内容。正式导读恢复 B 的“参考与修订”段：昇腾/vLLM 参考链接、合并的 v0.2–v0.6 记录及 v0.7；保留现有 v0.8。frontmatter.sources 同步参考链接，页内目录随标题重建。范围检查确认该段之前的正文（含作者目标、卷表、图、路线及联系方式）逐字不变。
- 2026-10-24（参考与修订发布验证）：本地 8 项学习测试、内容链接校验、构建及生成 HTML 中参考链接/修订版本/目录锚点检查通过；服务器重建及全站验收 143/143 通过。源文件备份目录名 `backups/learn-refs-20261024-155522`。

- 2026-10-24（模型家族概览前置）：作者确认该卷仅简要介绍常见参数规模与结构，因此移至模型结构之后、推理基础之前；统一卷名“模型家族概览”，保留所有 part id/slug。同步导读卷表、路线、ROADMAP 与设计文档；仅借鉴 LLM Atlas 的总览＋家族页组织形式，具体数据仍须核对官方来源。未调整推理基础卷内顺序，未触碰线性代数草稿和接续记录。

- 2026-10-24（张量篇架构讨论）：作者要求讨论架构后再写；已定位 tensor-layout，提纲留存 ROADMAP，未创建正文或变更 planned。建议围绕轴语义→形状运算→reshape/置换→stride/连续性→dtype 展开，明确稠密 strided 张量适用范围；数据类型篇幅限于用途、字节数与转换，数值编码和误差留 numeric-formats。讨论确认前不将建议视为定稿。

- 2026-10-24（张量篇首稿）：作者授权开写后完成 docs/drafts/learn/tensor-layout.md v0.1，保留 planned。围绕稠密 strided 张量区分轴数/矩阵秩、shape/轴语义、reshape/换轴、视图/拷贝、dtype/累加精度和逻辑字节数/实际存储；连续性简化公式须排除长度 0/1 轴，非连续不等于不能 view，contiguous 不保证独立存储。七段示例在仓库外临时 Python 3.12.14 / PyTorch 2.14.1 CPU 环境逐段通过，不给站点新增 torch 依赖（本次 wheel 约 127 MB）。站点渲染检查覆盖六张表、七段代码、TOC 和公式文本；仅草稿无须构建或发布。

- 2026-10-25（张量篇提交）：按作者要求提交并推送张量篇草稿及本篇接续/专家记录；共享文档采用局部暂存，避免把此前课程页面等未提交改动带入。保持草稿和待发布状态，不触发站点构建或部署。

- 2026-10-26（张量篇转正式发布）：linear-algebra 与 tensor-layout 转入 `content/learn/inference/`，`series.yaml` 移除 planned；数学与计算基础卷已发布 2 篇，全系列 48 篇中已发布 4 篇。`docs/drafts/learn/tensor-layout.md` 保留为逐字写作记录，ROADMAP 的已发布计数同步修正；导读对照页、静态架构图与相关技能记录一并入库。

- 2026-11-20（线性代数逐节修订）：按作者要求从正文删去第 4 至第 7 节，目录由新正文自动生成。备份：`backups/learn-linear-algebra-20261120-155415`。学习模块 9 项测试、学习链接校验、生产重建和线上章节标题核对通过。全站验收 133/137，部分榜单原始数据 JSON 溯源接口返回 404。

- 2026-11-20（张量篇 v0.5 深度重构与原生交互图）：按作者要求精简前段基础、彻底移除全部自测与答案章节，将原 9–13 节的底层存储/拷贝机制与推理常见张量操作融通为主线：明确「逻辑视图（view） vs 底层存储（storage）」双视角，讲透「转置只改元数据、转置 + `contiguous()` 才新分配并重排物理存储」、`strideₖ == strideₖ₊₁ × shapeₖ₊₁` 合轴约束、`reshape` 隐式拷贝、`expand` 零步长、`gather`/切片存储成本、融合 QKV split / TND-BNSD / 分页 KV 与 48 MiB 峰值显存账本。新增白名单模板 `templates/_learn_tensor_layout.html`（`tensor-reshape-heads` / `tensor-storage-view` / `tensor-ops-storage`），扩展 `static/assets/learn-math.js` 与 `style.css` 的 `.learn-tensor*` 令牌样式（零新依赖，无 JS 保留静态完整示例）。踩坑记录：列表项内缩进 3 空格的 ```` ```text ```` 围栏不会被 Python-Markdown 识别为代码块而退化为行内 `<code>text ...`，浏览器截图核验时发现并改为行内公式。备份：`backups/learn-tensor-layout-20261120-171518`。验证：`node -c static/assets/learn-math.js` 通过；纯 Python 地址校验通过；`tests.test_learn` 10/10（新增张量三图与无自测断言）、全量 Python 单测 454/454、2 项 Node 测试、`scripts/verify_learn.py`（17 篇 0 链接错）通过；生产 `--build` 后线上 `/learn/inference/tensor-layout` 返回 200，浏览器实测明暗双主题、390px 窄屏无横向溢出及三图全部交互状态正常；`scripts/verify.py` 133/137（4 项 404 为既有榜单原始 JSON 溯源问题）。

- 2026-11-20（数学与计算基础卷全卷升级、信息论移除与双侧栏可调布局）：按作者 6 项计划完成整卷统一升级。① 移除 `information-theory.md` 及过期构建页，同步 `series.yaml`、`introduction.md` 卷表、`tensor-layout.md` 下篇链接、`ROADMAP.md` 与 `tests/test_learn.py`（总篇数 48→47、已发布 16 篇）。② 统一 `linear-algebra` 三图（`linear-matmul` / `linear-attention` / `linear-sharding`）为张量篇同款卡片/令牌配色与全点击交互（支持点列、点分数矩阵 S 联动 HV 汇总、切换单双栏切分）。③ 重写 `probability.md`（v0.3，无自测）：聚焦后处理采样管线（重复惩罚/温度/Top-k/Top-p/Min-p），新增投机解码拒绝采样、Attention `1/√dₖ` 方差缩放、Beam Search 与多次采样方差，配 `prob-sampling-lab` 与 `prob-speculative-reject` 两组原生交互图。④ 重写 `numeric-formats.md`（v0.3，无自测）：覆盖 FP32/FP16/BF16/FP8(E4M3·E5M2)/INT8/INT4 位宽、解释为何范围不同可通过 `scale+zp` 线性仿射映射做量化与反量化、对称/非对称与离群值粒度、PTQ/QAT 对比以及 `W8A8`/`W4A16`/`W8A8C8`/`W4A8` 命名与硬件瓶颈收益，配 `num-bit-layout` / `num-quant-mapping` / `num-quant-schemes` 三组交互图。⑤ 重写 `hardware-basics.md`（v0.3，无自测）：系统拆解 CPU、DRAM、SSD/NVMe、HBM、GPU（Tensor/CUDA Core + SRAM）与 NPU（昇腾达芬奇 Cube/Vector/Scalar/UB/L1）及 PCIe/NVLink/HCCS/RDMA 在推理全链路中的角色与 Roofline 权重复用，配 `hw-inference-pipeline` / `hw-chip-hierarchy` 两组交互图。⑥ 全站阅读页升级左右双侧栏可拖拽调整宽度（`#side-resizer` 180–420px / `#toc-resizer` 160–380px，双击复位，`localStorage` 持久化并在 `<head>` 预载防 FOUC），统一 `.learn-math` 卡片容器与 `.learn-page .page`（1380px）布局。备份：`backups/learn-math-vol-20261120-174500`。验证：`node -c`（`app.js` / `learn-math.js`）、纯 Python 采样与量化误差断言、`tests.test_learn` 11/11、全量 Python 单测 455/455、2 项 Node 测试、`scripts/verify_learn.py`（16 篇 0 链接错）、生产 `--build`（5 篇新页 HTTP 200、`information-theory` 返回 404）及浏览器明暗双主题/拖拽调宽/交互实测通过。

- 2026-11-23（推理软件栈篇 v0.3 重写与三组交互图）：按作者重点重写 `content/learn/inference/inference-stack.md`（移除自测），完整覆盖 NVIDIA CUDA 与昇腾 CANN 双生态软件栈、GPU（Tensor/CUDA Core/SFU/LD·ST·TMA）与 NPU（Cube/Vector/Scalar/MTE）运算单元分工、SIMT vs SIMD 与 Warp Divergence 分支发散、GPU 编程四级层次（Grid/Block/Warp/Thread 与 SM/Shared SRAM/Register 映射及昇腾 Ascend C SPMD 对照）、异步 Stream/Event 协同、`torch.compile`（TorchDynamo→AOTAutograd→Inductor→Triton）与 CUDA/Ascend ACL Graph（Warmup→分桶 Capture→原地更新→Replay）流程及叠加收益、Caching Allocator 与分层排障速查表。新增白名单模板 `templates/_learn_inference_stack_chapter.html`（`stack-ecosystem-map` / `stack-gpu-simt` / `stack-exec-flow`），同步扩展 `learn-math.js`、`style.css` 与 `tests/test_learn.py`。备份：`backups/learn-inference-stack-20261123-093200`。

- 2026-11-23（模型结构导读 v0.3 重写与卷内新技术归属审视）：重写 `content/learn/inference/architecture-intro.md`（移除自测），以现代 Pre-Norm Decoder-only 主干、Prefill/Decode 形状与三类状态账本、三种 Transformer 骨架掩码矩阵及更新后的八篇地图为主线；明确卷内新技术归属——Agent 协议（System Prompt / Tool Call / `<think>` / Prefix Cache）归 `tokenizer`、DeepSeek Engram（N-gram 条件记忆查表与主机预取）与 MTP 归 `embedding`（并在 `moe` 与条件计算对照）、激活函数（ReLU/ReLU²/GELU/SiLU/SwiGLU/GeGLU）归 `ffn-norm`、DeepSeek Lightning Indexer（DSA 动态 Top-K 稀疏注意力）归 `long-context-structure`。新增白名单模板 `templates/_learn_arch_intro.html`（`arch-transformer-flow` / `arch-skeleton-compare`），同步扩展 `learn-math.js`、`style.css` 与 `tests/test_learn.py`。备份：`backups/learn-arch-intro-20261123-100000`。

- 2026-11-23（模型结构全卷 7 篇全面重写与 14 组原生交互图）：按作者确认方案完成 `tokenizer` / `embedding` / `positional-encoding` / `attention-variants` / `ffn-norm` / `moe` / `long-context-structure` 全部 7 篇升级（均升至 v0.3 并彻底移除自测）：① `tokenizer` 补齐 Agent 协议（System Prompt / Tool Call / `<think>` / Tool&Reasoning Parser / 受限解码与 Prefix Cache 敏感性）；② `embedding` 更名为《词嵌入、N-gram 条件记忆与输出头》，补齐 DeepSeek Engram N-gram 查表与主机 DRAM 异步预取、MTP 多预测头与词表并行全局 Softmax；③ `positional-encoding` 强化 RoPE 相对距离不变性、两种配对防坑、mRoPE `[3,S]` 与 PI/NTK/YaRN 分频外推；④ `attention-variants` 强化 MHA/GQA/MQA/MLA 四代 KV 压缩、解耦 RoPE 与矩阵吸收推导；⑤ `ffn-norm` 更名为《FFN、激活函数、Norm 与残差》，系统对比 ReLU/ReLU²/GELU/SiLU/SwiGLU/GeGLU、门控 FFN 融合与 RMSNorm/QK-Norm；⑥ `moe` 补齐热点长尾木桶效应与 MoE（条件计算）vs Engram（条件记忆）双轴稀疏对照；⑦ `long-context-structure` 深度补齐 DeepSeek Lightning Indexer（DSA 两阶段动态 Top-K 稀疏与 FlashMLA 协同）及 4K→1M 定量复杂度账本。新增白名单模板 `templates/_learn_arch_part1.html`（6 图）与 `_learn_arch_part2.html`（8 图），同步扩展 `collector/learn.py`、`learn-math.js`、`style.css` 与 `tests/test_learn.py`。备份：`backups/learn-arch-vol-20261123-101500`。

- 2026-11-23（模型家族概览全卷 6 篇上线）：按作者确认取消 `kimi-family`，新增 `hunyuan-family` 与 `minimax-family`，全卷由 `model-families-intro` + `glm-family`（GLM-5.3/5.3-Flash）+ `deepseek-family`（V4-Pro/V4-Flash/V4.1-Flash）+`qwen-family`（Qwen3.8-Flash-Next）+ `hunyuan-family`（HY4-Preview/HY4-Flash）+ `minimax-family`（M1→M2.5/2.7→M3/M3.1-Flash）共 6 篇构成，全部正式发布（系列总数恢复 48 篇，已发布 22 篇；均无自测）。参考 CalvinXKY/InfraTech 模型卡与 2026 公开技术资料核对参数与架构口径。新增白名单模板 `templates/_learn_families.html`（7 组交互图），同步扩展 `series.yaml`、`introduction.md`、`ROADMAP.md`、`collector/learn.py`、`learn-math.js`、`style.css` 与 `tests/test_learn.py`。备份：`backups/learn-families-vol-20261123-105500`。

- 2026-11-23（模型家族概览 v0.2 架构图重构）：采纳作者反馈——`model-families-intro` 改按五大厂商（智谱 GLM / DeepSeek / 阿里 Qwen / 腾讯混元 / MiniMax）组织导读，去掉与第三卷重叠的“结构特性筛选与五大收敛线”；全卷 6 篇撤掉不适配的 4 格交互文字框，全部替换为参考 InfraTech 风格定制的 6 张原生双主题架构拓扑/层堆叠/参数全景 SVG（`fam-overview-vendors` + 5 张家族专属 `fam-*-arch`），并清理 `learn-math.js` 与 `style.css` 中废弃的旧交互代码。备份：`backups/learn-families-v2-20261123-142000`。

- 2026-11-23（第五卷更名《推理理论分析》并全卷 4 篇上线）：采纳作者意见——去掉与后两卷冲突的架构特性介绍，将第五卷重定位为纯粹的定量《推理理论分析》，由 `request-lifecycle`（各阶段运算特点与资源需求）、`cost-model`（FLOPs/访存与交互式 Roofline 实验室）、`kv-cache-basics`（显存与现代状态账本及并发反推）、`sharding-theory`（新增：DP/TP/PP/EP 多卡切分与资源通信理论）4 篇构成（系列总篇数 49 篇，已发布 26 篇；全卷零自测，所有数值公式经 Python 实测验算）。新增模板 `templates/_learn_inference_theory.html`，同步更新 `series.yaml`、`introduction.md`、`ROADMAP.md`、`collector/learn.py`、`learn-math.js`、`style.css` 与 `tests/test_learn.py`。备份：`backups/learn-theory-vol-20261123-145200`。

- 2026-11-23（卷 6–8 重构 + 新卷 6《推理系统与优化》全卷 9 篇上线）：按作者确认与 vllm/vllm-ascend 源码调研结果重排后半段路线图：① 原卷 7《推理系统与优化》前移为卷 6（精简为 9 篇，前移 `framework-lifecycle` 至第 2 篇、后移 `compilation-execution` 至第 9 篇压轴）并全部正式发布；② 原卷 6 后移为卷 7 并更名重构为《推理核心算子与硬件后端》（7 篇，对齐 vLLM V1 与 vllm-ascend 六大算子族，拆分 `mrope-cache`、合并 `matmul+quant`、`FA+PA` 与完整 5 段 MoE）；③ 卷 8 更名为《评测》（4 篇：评测全景、性能指标与压测、精度无损验证、主流评测数据集）。全系列现共 46 篇，已发布 35 篇（均零自测）。新增双主题架构 SVG 模板 `templates/_learn_systems_part1.html`（4 图）与 `_learn_systems_part2.html`（5 图）。备份：`backups/learn-vol6-batch1-20261123-153200`。

- 2026-11-23（卷 6 新增 Model Runner V2 章节）：应作者要求保留原 vLLM V1 骨架篇并紧随其后新增 `model-runner-v2`（《Model Runner V2：从 V1 到 V2 的 GPU 原生与异步重构》），形成 V1 vs V2 直接对照；覆盖 `RequestState` 固定槽位解耦、`StagedWriteTensor`、`req_indices` GPU 原生收集、Async-First 设备端闭环及 `vllm_ascend/worker/v2/`（HIXL/ACL Graph/`RecoverSSM`）。卷 6 扩为 10 篇（全系列 47 篇，已发布 36 篇），配图 `sys-mrv2-compare`。备份：`backups/learn-vol6-mrv2-20261123-155000`。

- 2026-11-23（第七卷《推理核心算子与硬件后端》全卷 7 篇上线）：严格对照 `vllm`（V1/MRV2）与 `vllm-ascend`（CANN/MC2/`csrc/`）真实源码体系，完成并发布全部 7 篇（`operator-dispatch-and-fusion`、`elementwise-norm-position-ops`、`dense-and-quantized-gemm`、`paged-attention-and-kv-ops`、`mla-sparse-and-linear-attn-ops`、`moe-execution-and-grouped-gemm`、`comm-and-sampling-ops`），在 GEMM 与 Attention 篇内嵌双硬件微架构直觉专栏；全系列现为 43/47 篇已发布（全卷零自测）。新增双主题架构 SVG 模板 `templates/_learn_operators_part1.html`（4 图）与 `_learn_operators_part2.html`（3 图）。备份：`backups/learn-vol7-ops-20261123-161200`。

- 2026-11-23（第八卷《评测》全卷 4 篇收官 · 全系列 47/47 篇 100% 发布）：完成并发布《评测》全部 4 篇（`eval-intro`、`perf-benchmark-metrics`、`accuracy-eval-methods`、`mainstream-datasets`），覆盖双门禁上线体系、TTFT/TPOT/ITL/Goodput 与帕累托前沿、五大压测避坑与主流工具、L1/L2/L3 三层精度对齐与逐层余弦二分定位、以及 2026 五大维度主流数据集与最小回归矩阵（全卷零自测）。新增双主题架构 SVG 模板 `templates/_learn_evaluation.html`（4 图）。备份：`backups/learn-vol8-eval-20261123-162300`。

- 2026-11-23（全站导读体检校对 + 第四卷模型家族 v0.3 交互计算流浏览器升级）：① 全面校对并修复 `introduction.md`、`knowledge-base-method.md`、`ROADMAP.md`、`long-context-structure.md`、`minimax-family.md`、`system-intro.md`、`compilation-execution.md` 与 `sys-overview-map` SVG 中残留的旧卷名/篇号漂移；② 应作者要求大改第四卷 5 个模型家族专章的架构图，脱胎于 `CalvinXKY/InfraTech` 风格升级为支持 **13 个代表型号切换 + 左栏整网层堆叠 + 右栏 6 步可点击前向计算流 + 张量维度与硬件特征实时检视器** 的原生双主题 SVG 交互浏览器（`data-fam-explorer`）。备份：`backups/learn-audit-and-vol4-v3-20261123-164500`。

### 2026-11-23 · 第四卷交互架构图按单型号拆分下沉至各小节（v0.4）
- **背景与决策**：用户反馈第四卷各厂商页顶部多型号切换器冗余（如 GLM 章节顶栏可切换多个型号），要求将各型号交互架构图直接拆分为独立单型号图并下沉到各自对应小节。
- **变更范围**：
  - `templates/_learn_families.html`：将原多型号容器改为 `kind == 'model'` 单型号模板（移除 `[data-fex-models]` 切换栏，固定 `data-fam-model` 属性）。
  - `static/assets/learn-math.js`：`[data-fam-explorer]` 运行时新增 `data-fam-model` 固定渲染模式，并为每个图实例生成全局唯一 SVG `<marker>` ID（`fex-arr-<fam>-<model>-<idx>`），防止同页多图箭头 ID 冲突。
  - `collector/learn.py`：用 13 个单型号图注册项（`fam-glm-5/53/53-flash`、`fam-ds-v4-pro/v4-flash/v41-flash`、`fam-qwen-35/38-next`、`fam-hy4-preview/flash`、`fam-mm-m1/m25/m3`）替代原 5 个汇总图。
  - 五篇家族页（`glm-family.md`、`deepseek-family.md`、`qwen-family.md`、`hunyuan-family.md`、`minimax-family.md`）升至 `v0.4`，`tests/test_learn.py` 同步更新图数与 `data-fam-model` 断言。
- **备份位置**：`/home/daimonkey/backups/learn-vol4-split-20261123-170500/`。

### 2026-11-23 · 修复左侧目录栏跳转后重置回顶部 Bug
- **问题**：静态多页站点点击左侧 `.kb-side-nav` 导航链接跳转后，浏览器重新加载页面导致左侧目录栏 `scrollTop` 重置为 `0`。
- **修复**：
  - `templates/base.html`：为 `.kb-side-nav` 添加 `data-side-scroll-key`（`learn` / `kb` 分区隔离），并在目录栏紧邻位置内联首帧无闪烁恢复脚本读取 `sessionStorage`。
  - `static/assets/app.js`：在 `#site-nav-fold` 展开状态恢复后二次校准 `.kb-side-nav` 的 `scrollTop`（监听 `scroll`、`click` 与 `pagehide` 实时保存）；当通过正文链接或直链跳到可视区外的章节时自动将当前高亮章节居中滚动至视野内，点击侧栏内链接则保持精确像素位置不动。
- **备份位置**：`/home/daimonkey/backups/side-scroll-fix-20261123-172500/`。

### 2026-12-28 · mHC 与跨层历史
- 模型原理与可切换张量流在 deepseek-v41-flash#v41-flow，报告只保留工程交接。更改步骤时同步检查 SVG、STEPS、jumpTo 和键盘定位。
- mhc-lab 四步只传播旁路时，第一列总和应为 2 或 10.125。构建后检查目录、manifest、搜索和问答链接。
- V4.1 整网六步验证：T=4096 时参考后半层 4096 行、AK 140 行，两者共享历史均为 4096 行。输入 y₀ 后才增至 4097 行。
