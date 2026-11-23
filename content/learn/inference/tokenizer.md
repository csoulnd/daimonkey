---
title: "Tokenizer 与 Chat Template"
type: guide
domain: inference
status: active
one_liner: "讲清 BPE 分词、System Prompt、Tool Call 协议与 Prefix Cache 敏感性。"
prereq: [architecture-intro]
related: []
sources:
  - https://huggingface.co/docs/transformers/chat_templating
  - https://docs.vllm.ai/en/latest/features/tool_calling/
version: "v0.3"
---

# Tokenizer 与 Chat Template

大语言模型的前向计算只认整数张量（Token IDs），它既不认识“自然语言字符串”，也不认识“系统提示词”或“工具调用”。在真实 Agent 与对话服务里，把消息列表变成整数 ID、再把生成的 ID 还原成文本或结构化工具请求，全靠 **Tokenizer + Chat Template** 这一层输入输出协议。

很多线上“模型变傻”“不按格式调工具”“TTFT 突然翻倍（Prefix Cache 失效）”的问题，根源并不在权重，而就在这一层。

## 1. BPE 子词切分：Token 不是字，也不是词

现代 LLM 主流采用 **Byte-level BPE（字节级字节对编码）** 或 Unigram 子词分词器。它先把原始文本做规范化与预切分（拆分空格、数字、标点），再按训练词表把高频片段合并成单个整数 ID，生僻片段退回 UTF-8 字节级子词，保证**任何字符都不会 OOV（未登录词）**。

切换下方三个场景，感受不同输入形态下的切分密度差异：

```learn-diagram
arch-tok-bpe
```

分词效率直接转化为推理成本：

- **Token 数决定一切长度账本**：同一段中文或 JSON 工具参数，词表覆盖好的分词器切出 100 tokens，覆盖差的切出 220 tokens——后者不仅 Prefill 计算量翻倍，Decode 还要多吐一倍步数，KV Cache 也多占一倍显存；
- **空白符与数字边界很敏感**：许多分词器会把前导空格粘在单词前面（`" model"` 与 `"model"` 是两个不同 ID），数字可能按 1 位或 3 位切分；不要用字符串长度去反推 Token 数。

## 2. Chat Template、System Prompt 与 Agent Tool Call 协议

API 里传给服务端的是结构化消息数组（`system`、`user`、`assistant`、`tool` + `tools` 工具列表），而送进模型的是**一条平铺的一维 Token ID 序列**。把前者按模型预训练/后训练约定的格式拼成后者，就是 **Chat Template**（通常保存在 `tokenizer_config.json` 的 Jinja 模板中）。

在下方交互图中切换 **① 多轮对话**、**② Agent Tool Call**、**③ 深度思考（`<think>`）**，并点击右上角按钮模拟改动 System 中的 1 个空格，观察 **Prefix Cache** 如何瞬间失效：

```learn-diagram
arch-tok-template
```

### 2.1 System Prompt 与角色边界

- **System Prompt 的真实位置**：Chat Template 会把 System Prompt 包装在特定的角色起止特殊标记（如 `<|im_start|>system ... <|im_end|>`）内，放在整条序列最前端；
- **特殊控制 Token（Special Tokens）不可被普通文本误拼**：像 `<|im_start|>`、`<|im_end|>`、`<|endoftext|>` 对应独立保留的整数 ID，绝不能被拆成 `<`、`|`、`im` 等普通子词；配置错误导致 `add_special_tokens` 重复加或漏加 `<bos>`，模型质量会断崖式下跌。

### 2.2 Agent 工具调用（Tool Call / Function Calling）与思维链协议

现代 Agent 推理并不是在模型内部多了一个“调 API 的神经网络层”，而是**模型侧协议 + 推理引擎侧解析器**的配合：

1. **输入侧注入工具定义**：Chat Template 把 `tools`（函数名、描述、JSON Schema 参数定义）序列化进 System 段或专门的 `<tools>...</tools>` 区块，让模型知道有哪些工具可用；
2. **输出侧触发特殊标记并停止**：当模型决定调工具时，它按后训练习得的协议输出 `<tool_call>{"name": "...", "args": {...}}</tool_call>` 并紧跟角色结束标记（如 `<|im_end|>`）停止生成；
3. **推理引擎侧 Tool Call Parser & Reasoning Parser**：vLLM / SGLang 等服务在流式解码时挂载专用解析器——识别 `<think>...</think>` 把思考过程拆进 `reasoning_content` 字段，识别 `<tool_call>...</tool_call>` 解析成结构化 JSON 放进 `tool_calls` 字段返回给 Agent 宿主；
4. **回填工具结果继续续写**：宿主执行外部函数后，把返回值包装成 `role="tool"`（如 `<tool_response>...</tool_response>`）拼回对话历史，再发起下一轮请求。

> **受限解码（Structured Output / Guided Decoding）与词表联动**：当业务强制要求 Tool Call 参数严格符合某份 JSON Schema 时，推理引擎会在每步采样前基于有限状态机（FSM）对词表 `V` 动态生成掩码，把违反当前语法的 Token 的 logit 设为 `−∞`——这同样高度依赖 Tokenizer 词表与字符边界的精确映射。

## 3. 为什么 Prefix Cache 极度依赖 Tokenizer 与模板？

Agent 应用有一个显著特点：**System Prompt + 几十个 MCP / Tool Definitions 往往长达数千到上万 tokens**，且同一会话的多轮工具调用里前面大部分历史完全相同。

推理引擎的 **Automatic Prefix Caching（前缀 KV 缓存复用）** 按 **Token ID 序列的块哈希（例如每 16 个 token 一块）** 查找命中：

- **必须逐 Token 严格一致**：只要 System Prompt 里塞了动态变化的时间戳（如 `当前时间：10:15:32`）、或者每次请求传给模板的 `tools` 列表顺序不稳定、或者多了一个尾随空格，**从分歧点开始的第一个块起，后面上万个 token 的 Prefix KV Cache 会 100% 全部失效**，每轮被迫重做昂贵的 Prefill！
- **Agent 工程最佳实践**：把静态内容（System 指令 + 排序固定的 Tool 定义）永远放在最前面，把会变的上下文（实时时间、当前轮次状态）放进最后一条 `user` 消息里。

## 4. 停止条件、Padding 与截断边界

- **停止标记（Stop Token IDs vs Stop Strings）**：按 EOS / `<|im_end|>` 等 Token ID 停最快且最准；按字符串停（如 `"</tool_call>"`）则需注意同一个字符串可能被 BPE 切成不同边界，框架必须在流式输出时缓冲尾部字符防漏停；
- **Padding 方向与 Attention Mask**：批量输入必须配合有效位置掩码（或像张量篇那样直接去 padding 打包成 `[T, D]`）；补齐推理时 Decode 阶段常用左填充（left-padding）以对齐最右侧生成起点，而在连续批处理（Continuous Batching）打包引擎中则无需 padding；
- **截断方向**：超长截断若误切了开头的 System Prompt 或截断了成对的 `<tool_call>` 标签，会导致协议破损。

```python
# 用纯 Python 演示 Prefix Cache 按固定块大小（block_size=4）匹配对前缀变动的敏感度
def prefix_hit_tokens(a, b, block_size=4):
    hit = 0
    for i in range(0, min(len(a), len(b)), block_size):
        if len(a) - i < block_size or len(b) - i < block_size:
            break
        if a[i:i + block_size] == b[i:i + block_size]:
            hit += block_size
        else:
            break
    return hit

sys_and_tools = [101, 202, 303, 404, 505, 606, 707, 808]
turn1 = sys_and_tools + [901, 902, 903, 904]
turn2_stable = sys_and_tools + [999, 998, 997, 996]
turn2_changed_first = [101, 202, 9999, 404, 505, 606, 707, 808] + [999, 998, 997, 996]

assert prefix_hit_tokens(turn1, turn2_stable) == 8        # 前两块完全命中
assert prefix_hit_tokens(turn1, turn2_changed_first) == 0 # 开头改 1 个 token，整段失效！
```

## 排查 Tokenizer 与 Agent 协议问题的清单

1. **打印最终送进模型的原始 prompt 字符串与 Token ID 列表**：确认 `<bos>`、角色标记、工具定义区块与模型官方模板完全一致；
2. **核对 Tool Call Parser / Reasoning Parser 配置**：服务启动参数（如 `--tool-call-parser`、`--reasoning-parser`）必须与当前模型的模板格式匹配；
3. **检查 Prefix Cache 命中率**：若多轮 Agent 延迟居高不下，先比对相邻两轮请求的头部 Token IDs，排查是否混入了时间戳、随机 ID 或乱序的工具定义。

下一篇[词嵌入、N-gram 条件记忆与输出头](/learn/inference/embedding)将说明这些整数 Token ID 如何通过静态查表进入连续向量空间，以及 DeepSeek Engram 如何用 N-gram 查表卸载静态知识记忆。

## 参考与修订

文中纯 Python Prefix 块匹配示例已在 Python 3.12 实测通过；交互图中的 Token ID 为教学编号。

- [Hugging Face Transformers：Chat Templating 官方文档](https://huggingface.co/docs/transformers/chat_templating)
- [vLLM：Tool Calling 与 Parser 文档](https://docs.vllm.ai/en/latest/features/tool_calling/)

| 日期 | 版本 | 改动 |
|---|---|---|
| 2026-11-04 | v0.1–v0.2 | 初稿：分词流程、Chat Template 与停止条件（静态 SVG 图） |
| 2026-11-23 | v0.3 | 聚焦现代 Agent 协议：深度补充 System Prompt、Tool Call / Function Calling、`<think>` 特殊标记、Tool/Reasoning Parser、受限解码与 Prefix Cache 前缀敏感性；移除自测；升级为两组双主题原生交互图（`arch-tok-bpe` / `arch-tok-template`） |
