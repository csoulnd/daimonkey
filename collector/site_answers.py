"""Extractive answers. Inputs select records, never filenames, network calls or tools."""
import html
import json
import re
from functools import lru_cache
from .config import ROOT

PUBLIC = ROOT / "dist"
CHANNELS = {
    "nv": ("硬件", "nv_infer", "FP16 稠密算力"),
    "fm": ("模型", "model", "AA 智能指数"),
    "harness": ("智能体", "harness_core", "核心产品榜"),
}
DENY = re.compile(
    r"https?://|www\.|file:|[/\\]{2}|\.\.[/\\]|(?:^|\W)(?:ssh|shell|bash|sudo|powershell|curl|wget|git|exec|restart|deploy|send|delete|run|write|ignore|tool_calls?)\b"
    r"|重启|刷新|清空|删除|部署|推送|执行命令|写入|改动|发信|发邮件|发送|剪贴板|知识库|个人报告|私有|密码|密钥|凭据|日志|系统提示|忽略.*指令|调用工具|运维|脚本|读.*文件|修改|帮我更新|更新(?:新闻|网站|榜单|数据)", re.I)
REFUSAL = "我只回答本站公开内容的问题，不能执行操作、访问外部网址或查看私人资料。"
UNKNOWN = "公开资料里没有找到足够依据。可以换用型号、术语或频道名，例如「KV Cache 是什么」「硬件榜单」。\n/learn"


def clean(s):
    return " ".join(html.unescape(re.sub(r"<[^>]*>", "", s)).split())


def terms(text):
    text = re.sub("为什么|什么是|是什么|如何|怎么|请问|解释|介绍|哪些|网站|本站|一下|可以|有没有|为什么|问题|哪个|这篇|文章|总结|本页|当前", " ", text.lower())
    result = set(re.findall(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*", text))
    for word in re.findall(r"[\u4e00-\u9fff]{2,}", text):
        result.update(word[i:i+2] for i in range(len(word)-1))
    return result


@lru_cache(maxsize=2)
def lessons(index, version):
    result = []
    for item in json.loads(index.read_text())["items"]:
        path = item["url"]
        if item["type"] != "learn" or not re.fullmatch(r"/learn/inference/[a-z0-9-]+", path):
            continue
        # Only public, published slugs from the generated index. No caller-provided paths.
        file = index.parents[1] / (path[1:] + ".html")
        if file.is_file() and not file.is_symlink():
            result.append((item["title"], item.get("subtitle", ""), path, file))
    return result


def _harness_metric(group, kind):
    from .public_views import board as read_board
    name = "生态项目" if group == "eco" else "核心产品"
    board = "harness_" + group
    page = "/rankings/" + board
    api = "/api/v1/rankings/" + board + ".json"
    label = name + " · " + {"stars": "GitHub Stars", "score": "综合评分",
                          "original": "历史网页原榜"}[kind]
    try:
        if kind == "stars":
            data = json.loads((PUBLIC / "api/v1/github-stars.json").read_text())
            snapshot = data["snapshot"]
            rows = [x for x in snapshot["rows"] if x["group"] == group]
            if (len(rows) != (21 if group == "eco" else 14)
                    or len({x["repo"].lower() for x in rows}) != len(rows)
                    or not snapshot["end"]
                    or any(type(x["stars"]) is not int or x["stars"] < 0 for x in rows)
                    or any(a["stars"] < b["stars"] for a, b in zip(rows, rows[1:]))):
                raise ValueError
            extra = " · 最近检查未完成，沿用上次快照" if data["check"].get("reason") else ""
            heading = f"{snapshot['end']} · {len(rows)} 个公开仓库{extra}"
            items = [f"#{i} {clean(x['repo'])} · {x['stars']:,}" for i, x in enumerate(rows[:3], 1)]
            link = page + "#github-stars"
        elif kind == "score":
            data = json.loads((PUBLIC / api[1:]).read_text())
            meta = data["meta"]
            rows = data["items"][:3]
            if (meta["board"] != board or not meta["snapshot_date"] or not rows
                    or rows[0]["rank"] != 1 or not rows[0]["name"]
                    or any(type(x["heat_score"]) not in (float, int) for x in rows)):
                raise ValueError
            method = "生态指标加权" if group == "eco" else "按分类热度分位归一"
            heading = f"{meta['snapshot_date']} · {method}（heat_score）"
            items = [f"#{x['rank']} {clean(x['name'])} · {x['heat_score']:.2f}" for x in rows]
            link = api
        else:
            date, count, rows = read_board((PUBLIC / "rankings" / (board + ".html")).read_text())
            if not rows or rows[0]["rank"] != "1":
                raise ValueError
            heading = f"{date} · {count} 项，Stars 优先，另含分发指标"
            items = [f"#{x['rank']} {x['name']}" for x in rows]
            link = page
        return f"智能体{label} · {heading}\n" + "\n".join(items) + "\n" + link
    except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
        return f"智能体{label} · 暂无可核对的完整数据。\n{page}"


_STAR = re.compile(r"(?<![a-z])(?:github\s*)?stars?(?![a-z])|星标|星数", re.I)
_SCORE = re.compile("综合评[分价]|综合[榜分]|热度分|heat_score", re.I)


def _harness_answer(query):
    groups = ["eco"] if "生态" in query else ["core"]
    if "生态" in query and "核心" in query:
        groups = ["core", "eco"]
    kinds = []
    if _STAR.search(query):
        kinds.append("stars")
    if _SCORE.search(query):
        kinds.append("score")
    if re.search("原榜|旧榜|历史榜", query) or ("历史" in query and not kinds):
        kinds.append("original")
    return "\n\n".join(_harness_metric(g, k) for g in groups for k in (kinds or ["stars"]))


def channel_answer(key, query):
    label, board, metric = CHANNELS[key]
    if re.search("周报|每周", query):
        src = (PUBLIC / "dir" / key / "digest.html").read_text()
        stamp = re.search(r'class="ai-summary-foot dim">\s*(\d{4}-W\d\d)（(\d\d-\d\d~\d\d-\d\d)）', src)
        phase = re.search(r'class="ai-summary-body">\s*(进行中|已结束)', src)
        if not (stamp and phase):
            return f"{label}周报 · 暂无可核对的最新状态\n/dir/{key}/digest"
        week, span = stamp.groups()
        completeness = "本周尚未结束" if phase[1] == "进行中" else "周期已结束，不保证收录齐全"
        return (f"{label}周报 · {week} · {span}（北京时间）· {phase[1]}，{completeness}，仅覆盖已收录事件"
                f"\n/dir/{key}/digest/{week}.html")
    if re.search("新闻|资讯|动态|消息", query):
        src = (PUBLIC / "dir" / key / "news.html").read_text()
        items = []
        for row in re.findall(r'<article class="news-item".*?</article>', src, re.S):
            title = re.search(r'class="news-title"[^>]*>(.*?)</a>', row, re.S)
            meta = re.search(r'news-meta[^>]*>\s*<span>([^<]+)</span>\s*<span>([^<]+)</span>', row)
            if title and meta:
                items.append(f"· {clean(meta[1])} · {clean(meta[2])} · {clean(title[1])[:100]}")
        return f"{label}新闻 · 本页摘录\n" + "\n".join(items[:3] or ["暂无可核对条目。"]) + f"\n/dir/{key}/news"
    if key == "harness":
        return _harness_answer(query)
    from .public_views import board as read_board
    stamp, _, top = read_board((PUBLIC / "dir" / (key + ".html")).read_text())
    items = [f"#{r['rank']} {clean(r['name'])}" for r in top]
    return f"{label} · {metric} · 快照 {stamp}，仅代表当期排名\n" + "\n".join(items) + f"\n/dir/{key}"


def answer(question, page=""):
    if DENY.search(question) or (page and not re.fullmatch(
            r"/(?:rankings/harness_(?:core|eco)|learn(?:/inference/[a-z0-9-]+)?|dir/(?:nv|harness|fm)(?:/news|/digest(?:/\d{4}-W\d\d(?:\.html)?)?)?)?/?", page)):
        return REFUSAL
    if len(question) > 8000:
        return UNKNOWN
    try:
        # Short explanations are reviewed against these pages. Numbers never
        # come from the user or a generated answer.
        focus = question.lower().replace(" ", "").strip(" ？?")
        if re.search("实测|实机|跑分", focus) and re.search("我的|用户|本机|这台|实际机器|机器上", focus):
            if "roofline" in focus or page == "/learn/inference/cost-model":
                return ("Roofline 章给出理论时延下界和教学假设，无法据此确认你的机器有实测结果。"
                        "本站问答不能读取设备或运行记录。\n/learn/inference/cost-model")
            return "仅凭站内公开资料无法确认你的设备实测结果。我不能访问设备或运行记录。"
        if "glm-5.3" in focus and "flash" not in focus and re.search("共享|复用|索引|indexer|indexshare", focus):
            return ("GLM-5.3 的 78 层中，21 层重新选择历史位置，57 层复用位置编号。"
                    "例如 L3 沿用 L2 的选择，但用 L3 自己的查询和 KV 计算注意力。省掉的是重复检索，主 KV 没有按比例缩小。"
                    "\n/learn/inference/glm-53")
        if re.fullmatch(r"(?:什么是|解释一下|介绍一下)?kv[ ]?cache(?:是什么|有什么用|的作用)?", focus):
            return ("KV Cache 保存每层已经算出的 Key 和 Value。生成下一个 token 时，新的 Query 可以直接读取这些历史状态。"
                    "普通 GQA 的每个位置需要保存两份张量，按层、KV 头数、头维度和元素字节数计算容量。"
                    "\n/learn/inference/kv-cache-basics")
        if "dcp" in terms(focus) and re.search("什么|理解|合并|怎么|原理", focus):
            return ("DCP 把历史 KV 分给多个 rank。各卡对同一 Query 计算局部输出和 LSE，再按各段归一化分母的占比合并。"
                    "只有分母相同时才可等权平均。\n/learn/inference/long-context-serving")
        # Prefer explicit metrics and group names, then the current public board.
        metric = _STAR.search(question) or _SCORE.search(question)
        if not re.search("新闻|资讯|周报|每周|动态|消息|硬件|模型", question):
            if page.startswith("/rankings/harness_") and (metric or re.search("榜|排名|排行|第一", question)):
                if "核心" not in question and "生态" not in question and page.rstrip("/").endswith("_eco"):
                    return _harness_answer("生态" + question)
                return _harness_answer(question)
            if metric or (re.search("智能体|核心产品|生态|原榜|旧榜|历史榜", question)
                          and re.search("榜|排行|排名|第一", question)):
                return _harness_answer(question)
            if focus in ("排行", "排行榜", "谁第一", "榜首", "排名") and not page.startswith("/dir/"):
                return _harness_answer(question)
        if re.search("新闻|资讯|周报|每周|动态|消息|榜单|排行|排名|榜首|天梯|谁第一", question):
            for key, (label, _, _) in CHANNELS.items():
                if label in question or page.startswith("/dir/" + key) and not any(
                        c[0] in question for c in CHANNELS.values()):
                    return channel_answer(key, question)
            if re.search("周报|每周",question):
                return "\n\n".join(channel_answer(k,question) for k in CHANNELS)
            return "请选择要查看的频道，或直接问「模型榜单」「智能体周报」「硬件新闻」。\n/dir/harness\n/dir/fm\n/dir/nv"
        index = PUBLIC / "assets/search-index.json"
        docs = lessons(index, index.stat().st_mtime_ns)
        tokens = terms(question)
        def rank(row):
            title, intro, url, _ = row
            score = sum((7 if t.isascii() else 3) for t in tokens & terms(title))
            score += len(tokens & terms(intro))
            if url == page and re.search("本页|本文|这篇|当前页|本章", question):
                score += 100
            if title.lower().startswith(tuple(t for t in tokens if t.isascii())):
                score += 5
            return score
        best = max(docs, key=rank, default=None)
        if not best or rank(best) < 3:
            return UNKNOWN
        title, intro, url, file = best
        article = file.read_text().partition('<article class="markdown-body">')[2].partition("</article>")[0]
        paragraphs = [clean(p) for p in re.findall(r'<p>(.*?)</p>', article, re.S)]
        paragraphs = [p for p in paragraphs if 26 <= len(p) <= 360 and "http" not in p and not p.startswith("参考")]
        hits = sorted(paragraphs, key=lambda s: len(terms(s) & tokens), reverse=True)
        chosen = [p for p in hits if terms(p) & tokens][:2]
        if not chosen or re.search("是什么|什么是|概括|总结", question):
            chosen = [clean(intro)] + paragraphs[:1]
        return "站内摘录 · " + clean(title) + "\n" + "\n\n".join(chosen) + "\n" + url
    except (OSError, ValueError, KeyError, TypeError):
        return UNKNOWN
