"""Reviewed public sources only. Release feeds never enter the answer corpus."""
import re

REVIEW = '2026-12-28'
URL = [
    "https://vllm.ai/blog/2026-12-23-glm54-day0",
    "https://vllm.ai/blog/2026-12-18-vllm-ascend-eplb",
    "https://vllm.ai/blog/2026-12-16-kimi-k31-pro-di-mi355x",
    "https://vllm.ai/blog/2026-12-14-atlas-950-superpod-deepseek-v41-flash",
    "https://arxiv.org/abs/2612.22688",
    "https://github.com/vllm-project/vllm-ascend/releases/tag/v0.35.0rc1",
    "https://github.com/vllm-project/vllm-ascend/releases/tag/v0.30.0.post2",
    "https://github.com/vllm-project/vllm/releases/tag/v0.35.0",
    "https://github.com/sgl-project/sglang/releases/tag/v1.0.1",
    "https://github.com/NVIDIA/TensorRT-LLM/releases/tag/v1.4.0rc8",
    "https://github.com/NVIDIA/TensorRT-LLM/releases/tag/v1.3.0",
    "https://github.com/vllm-project/vllm/pull/67532",
    "https://github.com/vllm-project/vllm/pull/58625",
    "https://github.com/vllm-project/vllm/pull/70003",
    "https://github.com/vllm-project/vllm/releases/tag/v0.36.0"
]
TOPICS = ['KV / PD / CP','Attention / 量化','MoE / 通信','调度 / 图模式','SpecDecode','框架','论文']
# Source, date, topic ids, headline, takeaway, evidence boundary, chapter references.
CARDS = [
    (11,'12-25','05','PP 切分不同，同一段前缀为什么会缓存未命中？',
     'Mooncake Store 改用全局层范围标识缓存。默认范围仍随流水线并行度（PP）变化。读写双方设置相同的 store_pp_size，且每个实际分段都落在指定边界上，才能跨 PP 复用。切在范围内部会启动失败。',
     '12 月 4 日合并。作者在单机 B300 上用 Qwen3-0.6B、独立 RDMA Store 和 128-token 块测试。设 store_pp_size=2，PP2 与 PP1 双向均取回全部 28,032 个可复用 token，16 个请求无失败。贪心输出与写方一致的有 15 个，与原同 PP 命中基线相同。不能据此推断逐位相同，也不能外推到 P→D 直传或 AscendStore。',
     [('kv-memory-management','KV 池化'),('parallel-communication','流水线并行')]),
    (12,'12-25','5','权重加载完，为什么主机还保留大量文件缓存？',
     '读过的权重文件可能仍在 Linux 页缓存里。默认关闭的 --release-weight-page-cache 开启后，默认加载器记录文件，主模型和草稿模型加载并完成全局同步后，用 POSIX_FADV_DONTNEED 建议内核回收文件页。下次冷启动可能要重新读盘。',
     '12 月 9 日合并。作者用 Linux aarch64、Python 3.12 做 CPU 实验。512 MiB 文件开启选项后，驻留页从读后的 424 MiB 降到 0，关闭时保持 512 MiB。脏页或映射页未必释放。这里测的是文件页，不能当作进程 RSS 降幅，也不卸载模型权重、Engram 或请求 KV。其他加载器和 Ascend 路径需另核。',
     [('ascend-startup','权重加载'),('serving-readiness','服务就绪')]),
    (13,'12-25','4125','草稿接受率下降，为什么输出吞吐反而上升？',
     'GLM-5.3-Flash 的 Hopper TP4 专用解码路径融合了 KDA 卷积、投影、递推与门控 RMSNorm，同时优化 MLA 投影和 KV 写入、MoE 与通信。每步成本下降可以抵消接受率损失。作者测得接受率从 63.59% 降到 61.12%，平均 TPOT 从 2.33 降到 2.08 ms，输出从 422.65 升到 472.66 tok/s。',
     '12 月 2 日合并。随机输入 2、输出 1,024 token，32 个请求，另预热 4 次。配置并发 1，日志峰值 2，MTP 5 步，贪心且忽略 EOS。吞吐提升约 11.83% 是组合改动的结果，不能归给单一算子，也不代表 Ascend、AutoKernel 或混合长序列的表现。',
     [('glm-53-flash','混合注意力'),('speculative-decoding','投机解码'),('mla-sparse-and-linear-attn-ops','算子路径')]),
    (0,'12-23','01','GLM-5.4 跑了 106 层，为什么只存 78 层权重？',
     '中间 28 层执行两轮，前后各有 26 和 24 层。第二轮沿用第一轮选出的稀疏位置和对应 KV，同时为最近 128 个 token 生成自己的窗口 KV。',
     'vLLM-Ascend 在 Atlas 950 上用 QSMLA 对两路做一次联合 Softmax，分别归一化后再相加会改变结果。HiSparse 可把主 KV 放在主机、窗口放在设备。文中 GB300 的端到端数据不能外推到 A3 或 950。',
     [('glm-54','双轮执行'),('mla-sparse-and-linear-attn-ops','稀疏算子')]),
    (5,'12-22','150','Qwen3.8 的 P 和 D，能各自选择 KV 精度吗？',
     'vLLM-Ascend 0.35.0rc1 为 A2/A3 的 ModelSlim INT8 提供 C8 分离部署路径。Atlas 950 的 D256 QSA 支持 MXFP8 或 MXFP4 缓存，生产和消费两端要选同一种格式。',
     'MXFP4 依赖逐层校准的 fa_v.scale。检查配置时分开看量化和并行支持，未量化 QSA 的 PCP 路径有独立的上下文并行约束。RC 记录见 #25441、#24381、#25593，不能据此断言所有组合都可用。',
     [('quantization-memory','量化与存储'),('long-context-serving','上下文并行')]),
    (1,'12-18','23','Async EPLB 搬专家时，谁还在处理请求？',
     '放置决策与权重搬运移到推理之外。HIXL 从远端 HBM 按层读取 FRACTAL_NZ 权重，在推理步之间提交新路由，避免正在计算的请求读到半套权重。',
     '官方用 8 张 A5、CANN 9.3、DeepSeek-V4.1-Flash MXFP、5-token MTP、DP8/TP1/EP8、PD 合设、FULL_DECODE_ONLY 图模式。AISBench 16K 入 / 1K 出、并发 64、忽略 EOS，从关闭到异步 STAIR + HIXL（8 冗余专家，窗口 300，间隔 500），输出 562.5 → 604.5 tok/s，平均 TPOT 105.6 → 97.3 ms。不同负载或回退传输需重测。',
     [('moe-execution-and-grouped-gemm','专家计算'),('parallel-communication','并行通信')]),
    (2,'12-16','0','Kimi-K3.1-Pro 的每美元 token 数，算进了什么？',
     'MI355X 上用 MoRI 主机池复用状态，让 Prefill 与 Decode 分别组织并行。缓存命中减少了重算，计费分母和输入口径会显著影响性价比。',
     '官方 1P2D 共 24 张 MI355X、DCP8、并发 64 的推算按每 GPU 小时 1.50 美元，38.01M token/美元包含缓存输入，并采用单节点插值。交互速率 104.5 tok/s/user 来自 P90 ITL 的倒数，不能当作全场输出吞吐。',
     [('kv-memory-management','缓存池'),('perf-benchmark-metrics','读懂评测')]),
    (3,'12-14','23','Wide EP 扩到 64 卡，能单独算出通信收益吗？',
     'Atlas 950 SuperPoD 上，DeepSeek-V4.1-Flash W4A4 每 NPU 32 个请求，DEP8 → DEP64 的 Decode 输出由 3409.63 增至 6604.65 tok/s/NPU，步长从 30.13 降至 15.80 ms。',
     '实验使用模拟 KV（128K 入 / 1K 出）、强制均衡路由、每卡一个冗余专家和合成 DSpark 接受长度 3.25。Engram 也从 EP8 的 CPU 移至 EP16 以上的 HBM，无法分离通信的单项贡献，亦非端到端结果。',
     [('moe','路由负载'),('ascend-graph','执行图')]),
    (4,'12-14','406','Coda 只读部分 KV 起草，验证会漏掉历史吗？',
     '起草仅使用 GPU 驻留的历史子集，验证阶段为一批候选加载一次完整 KV。论文把逻辑页与追加写入的物理段分开，按层预取以重叠搬运和计算。',
     'arXiv 2612.22688 v1 是预印本。起草误差可能压低接受率，评估时应同时记录接受长度与实际传输量。不能据论文推断现有框架发行版已提供这条路径。',
     [('speculative-decoding','拒绝采样'),('kv-memory-management','缓存管理')]),
    (6,'12-08','035','为什么保存 KV 要等最后一个 worker 读完？',
     'vLLM-Ascend 0.30.0.post2 修复了分块 Prefill 中滑窗已释放 slot 仍被发布、批量保存时源 block 提前释放的问题。异步保存开始后，读者仍可能需要原地址。',
     '排查时核对 #21556、#23180 及调度器传播 has_sync_kv_loads 的 #21454。#22132 将 MemFabric / MemCache Hybrid 更新至 1.3.1，需另查现场版本与连接器。',
     [('kv-memory-management','页与生命周期'),('batching-scheduling','调度')]),
    (7,'12-08','35','vLLM 0.35.0 如何少做两次 Prefill？',
     'Mamba 在块中间恢复的特定路径把三次前向合为一次（#66938）。减少的是恢复过程中的调用次数，不能推导整个 Prefill 快了三倍。',
     '另两项改动有不同的入口。MRV2 可用 --async-scheduling-depth 调节调度深度（#64145），纯 TP 有双批重叠路径（#63483）。需分别确认模型、后端与显存余量，不能把核心框架新能力视作 Ascend 已适配。',
     [('model-runner-v2','Model Runner V2'),('batching-scheduling','连续批处理')])
]
VERSIONS = [
    ('vLLM','0.36.0','12-25',14,'正式版'),
    ('vLLM-Ascend','0.35.0rc1','12-22',5,'RC'),
    ('vLLM-Ascend','0.30.0.post2','12-08',6,'维护版'),
    ('SGLang','1.0.1','12-22',8,'正式版'),
    ('TensorRT-LLM','1.4.0rc8','12-21',9,'RC'),
    ('TensorRT-LLM','1.3.0','11-20',10,'正式版')
]


def pages():
    rows = [('/inference','推理前沿','技术精选、框架版本与待核验线索')]
    for i, date, tags, title, lead, _, _ in CARDS:
        rows.append((f'/inference#read-{i}', title, '推理前沿 ' +
                     ' '.join(TOPICS[int(t)] for t in tags) + ' ' + lead))
    return [dict(type='page', url=url, title=title, subtitle=sub, keywords=title+' '+sub)
            for url,title,sub in rows]


def lookup(query):
    if re.search('版本|发行|稳定版|rc[0-9]',query):
        return f'推理前沿 · {REVIEW} 核验（未验证本机兼容性）\n' + '\n'.join(
            f'{n} {tag} · {s} · 2026-{date}' for n,tag,date,_,s in VERSIONS) + '\n/inference#versions'
    tokens = re.findall(r'[a-z][a-z0-9.\-]*|[\u4e00-\u9fff]{2}', query)
    def score(row):
        return sum(len(t) for t in set(tokens) if t in str(row).lower().replace(' ', '') and t not in ('推理','前沿'))
    rows = sorted(CARDS,key=score,reverse=True)
    hits = [r for r in rows if score(r)]
    if not hits and not re.search('前沿|新进展|精选|最新',query):
        return '未在人工精选中找到匹配资料。\n/inference'
    return '\n'.join(f'2026-{date} · {title}\n{lead}\n{note}\n/inference#read-{i}'
                     for i,date,_,title,lead,note,_ in (hits or rows)[:2])


def render():
    from .sitegen import _env, registry
    from hashlib import sha256
    from pathlib import Path
    reg = registry()
    nav = [dict(name=v['name'],icon=v.get('icon','i-index'),href='/dir/'+k)
           for k,v in reg['directions'].items()]
    src = _env().get_template('frontier.html').render(
        site=reg['site'], meta={}, frontier_page=True, nav_directions=nav, review=REVIEW,
        cards=CARDS, versions=VERSIONS, topics=TOPICS, urls=URL,
        meta_desc='从原始报告读懂推理框架、KV 管理、并行与算子的新进展。')
    def version(m):
        file = Path(__file__).resolve().parents[1]/'static'/m[1]
        return '/'+m[1]+'?v='+sha256(file.read_bytes()).hexdigest()[:12]
    return re.sub(r'/(assets/[\w.-]+)\?v=',version,src)
