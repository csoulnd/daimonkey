---
title: "Qwen3.8-Flash-Next：选了 512 个微块，为什么还要保存整段 KV？"
type: guide
domain: inference
status: active
one_liner: "追踪 QSA 的索引键和主 KV，再区分四路残差、N-gram 记忆与请求缓存。"
prereq: [model-families-intro]
related: []
sources:
  - https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/812d96e10a0dd82b69d749e68693698cf6c36daa/config.json
  - https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/qwen4_exp/modeling_qwen4_exp.py
version: "v0.1"
---

# Qwen3.8-Flash-Next：选了 512 个微块，为什么还要保存整段 KV？

一段 64K 的历史可以分成 16,384 个完整微块。即使当前查询只选其中 512 块，下一次查询也可能选中完全不同的一批。理解这款预览模型，要把检索用的索引和真正参与注意力的内容分开。

## 同一组四层，为什么只有一层需要选历史？

文本主干按 3 层 Gated DeltaNet（GDN）加 1 层 Qwen Sparse Attention（QSA）重复 12 次。L2 把历史写入本层的卷积和递推状态。L3 仍保存逐位置主 K/V，另有索引分支决定本次访问范围。配置中每第四层标作 `full_attention`，这里按该型号的实现展开为 QSA。

```learn-diagram
fam-qwen-38-next
```

## 选中 B2，主注意力拿到一个向量还是四个位置？ {#block-test}

选 L3，切到 64K 并点 B2。按无填充的零基编号，B2 对应位置 8、9、10、11。索引分支把四个索引键取均值、归一化，再使用组首的旋转位置。选中这个块后，四个位置的主 K/V 分别参与注意力，权重仍由主查询和各自的键决定。

切回 1K，只有 256 个完整块，预算可以覆盖全部。参考实现以 **2048 个位置**为预算，每组 4 位，最多选 512 个完整组。若末尾不满一组，默认另纳入至多 3 个尾部位置。实验长度都是 4 的倍数，手选只演示编号映射。

## 为什么限制选读范围，缓存仍然增长？

每个 QSA 层有 24 个查询头、2 个 KV 头，每头 256 维。若主 K/V 按 BF16 紧凑保存，64K 时单层是 `65536 × 2 × 2 × 256 × 2 = 128 MiB`。完整组选读预算对应 4 MiB 的逻辑内容。索引键、临时状态和物理布局另计。

参考实现也可以从行号构造掩码，再调用注意力后端。若后端先读完整 K/V 再应用掩码，实际流量就不会按 128∶4 缩小。索引打分本身也有成本。

## L1 查表和 L3 选块，用的是同一种记忆吗？

切到 L1。配置的 `ple_layer_ids=[2]` 使用一基编号。当前 token 与邻近 ID 组成二元、三元组合，查出训练得到的嵌入。查表结果经门控和短卷积加回四路残差，再进入注意力。GR 按元素门控读出、按分支标量写回；四路信号属于当前 token，和逐位置的请求 KV 分开管理。

官方列出 **125B 主干、约 6B 激活**，另列 51B N-gram 嵌入与 4B MTP。查表权重可以考虑卸载，能否隐藏传输要看访问时机、带宽和并发。原生上下文为 262,144 个 token。

## 参考资料

[官方预览模型卡](https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/812d96e10a0dd82b69d749e68693698cf6c36daa/README.md) · [文本配置](https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/812d96e10a0dd82b69d749e68693698cf6c36daa/config.json) · [微块选择与主注意力](https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/qwen4_exp/modeling_qwen4_exp.py#L736-L1125) · [GR 和查表写回](https://github.com/huggingface/transformers/blob/fe275240f1d891e3411c1d688cfeb14dab5f3a6e/src/transformers/models/qwen4_exp/modeling_qwen4_exp.py#L1231-L1555) · [家族对照](/learn/inference/qwen-family)
