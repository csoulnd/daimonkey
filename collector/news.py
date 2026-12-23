"""AI Agent 新闻：URL 规范化去重、RSS/Atom 解析、确定性分类与产品关联。

不引入 LLM：分类用 registry.yaml -> news.keyword_rules 的关键词规则及强实体信号，
产品关联用产品名/仓库名/别名做词边界匹配，全程可复现。
"""
from __future__ import annotations

import hashlib
import html as html_lib
import json
import re
from functools import lru_cache
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from xml.etree import ElementTree as ET

from .config import now_iso, registry

TRACKING_PARAMS = {
    "fbclid", "gclid", "mc_cid", "mc_eid", "igshid", "spm", "ref", "ref_src",
    "si", "share_source",
}

_ASCII_TERM = re.compile(r"^[a-z0-9][a-z0-9 .+#/_-]*$")
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


# ---- URL 规范化与去重键 ----

def normalize_url(url: str) -> str:
    """剥推广/跟踪参数与 fragment，统一大小写与末尾斜杠。"""
    parts = urlsplit(url.strip())
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
             if k.lower() not in TRACKING_PARAMS
             and not k.lower().startswith("utm_")]
    path = parts.path.rstrip("/") or "/"
    return urlunsplit((parts.scheme.lower() or "https", parts.netloc.lower(),
                       path, urlencode(query), ""))


def url_hash(url: str) -> str:
    return hashlib.sha256(normalize_url(url).encode("utf-8")).hexdigest()


# ---- 文本清洗 ----

def strip_html(text: str | None) -> str:
    if not text:
        return ""
    return _WS_RE.sub(" ", html_lib.unescape(_TAG_RE.sub(" ", text))).strip()


def truncate(text: str, limit: int = 280) -> str:
    text = text.strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


# ---- RSS / Atom 解析（标准 XML，无需第三方库） ----

def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _child_text(el, name: str) -> str:
    for ch in el:
        if _local(ch.tag) == name:
            return "".join(ch.itertext()).strip()
    return ""


def _parse_date(s: str | None) -> str | None:
    if not s:
        return None
    s = s.strip()
    dt = None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        try:
            dt = parsedate_to_datetime(s)
        except (TypeError, ValueError):
            return None
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_rss_item(el) -> dict | None:
    link = _child_text(el, "link")
    title = _child_text(el, "title")
    if not link or not title:
        return None
    summary = _child_text(el, "description") or _child_text(el, "summary")
    date = None
    for name in ("pubDate", "date", "published"):
        date = _parse_date(_child_text(el, name))
        if date:
            break
    author = _child_text(el, "creator") or _child_text(el, "author")
    return {"title": title, "url": link, "summary": strip_html(summary),
            "author": author or None, "published_at": date, "points": None}


def _parse_atom_entry(el) -> dict | None:
    link = ""
    for ch in el:
        if _local(ch.tag) != "link":
            continue
        rel = ch.get("rel", "alternate")
        href = ch.get("href", "").strip()
        if href and (rel == "alternate" or not link):
            if rel == "alternate":
                link = href
                break
            link = href
    title = _child_text(el, "title")
    if not link or not title:
        return None
    summary = _child_text(el, "summary") or _child_text(el, "content")
    date = _parse_date(_child_text(el, "published")) or \
        _parse_date(_child_text(el, "updated"))
    author = ""
    for ch in el:
        if _local(ch.tag) == "author":
            author = _child_text(ch, "name") or "".join(ch.itertext()).strip()
            break
    return {"title": title, "url": link, "summary": strip_html(summary),
            "author": author or None, "published_at": date, "points": None}


def parse_feed(body: bytes) -> list[dict]:
    """RSS 2.0 / Atom / RSS 1.0（RDF）通吃：按本地标签名取 item/entry。"""
    root = ET.fromstring(body)
    items: list[dict] = []
    for el in root.iter():
        tag = _local(el.tag)
        if tag == "item":
            parsed = _parse_rss_item(el)
        elif tag == "entry":
            parsed = _parse_atom_entry(el)
        else:
            continue
        if parsed:
            items.append(parsed)
    return items


# ---- 标题优先；分流依据内容，不从订阅栏目推断硬件或模型。 ----

# 只允许有明显硬件 / 推理对象的文章进入硬件频道。
# “训练”“吞吐”“算力”等通用词本身不说明文章在谈加速器。
_HARDWARE = re.compile(
    r"(?<![a-z0-9])(?:[gnt]pus?|dcus?|hbm\d*[a-z]*|cuda|rocm|ascend|"
    r"h100|h200|b200|b300|gb200|gb300|mi3\d\d[x]?|blackwell|"
    r"vllm|sglang|tensorrt(?:-llm)?|kv[ -]cache|nvlink|inference (?:engine|chip|server)s?)"
    r"(?![a-z0-9])|昇腾|摩尔线程|显存|推理芯片|推理引擎|加速卡|AI\s*芯片", re.I)
_MODEL = re.compile(
    r"(?<![a-z0-9])(?:gpt|qwen|gemini|claude|deepseek|glm|llama|minimax|"
    r"grok|mistral|kimi|opus|sonnet)[ -]?(?:v|m|r)?\d|(?:基座|开源|推理|语言)模型|"
    r"(?<![a-z0-9])(?:llms?|vlms?|foundation models?|language models?)(?![a-z0-9])", re.I)
_AGENT = re.compile(r"智能体|(?<![a-z0-9])(?:agents?|agentic)(?![a-z0-9])", re.I)
_GENERIC = frozenset(("训练", "微调", "突破", "研究者", "强化学习", "多模态", "长上下文",
                      "reinforcement learning", "long context", "multimodal", "编排",
                      "orchestration", "goose", "amp", "o1", "o3", "o4"))
_RESEARCH = re.compile(r"评测|benchmark|arxiv|论文|evaluation|study|learning", re.I)


@lru_cache(maxsize=512)
def _pattern(term: str) -> re.Pattern:
    left = r"(?<![a-z0-9])" if re.match("[a-z0-9]", term) else ""
    right = r"(?![a-z0-9])" if re.search("[a-z0-9]$", term) else ""
    return re.compile(left + re.escape(term) + right)


def classify_topics(title: str, summary: str, rules: dict | None = None) -> list[str]:
    if rules is None:
        rules = registry()["news"]["keyword_rules"]
    return list(_topics(title, truncate(summary or ""), tuple(
        (key, tuple(words or ())) for key, words in rules.items())))


@lru_cache(maxsize=2048)
def _topics(title, summary, rules):
    scores = {}
    model_signal = re.search(
        r"模型|推理|权重|上下文|训练|评测|蒸馏|量化|性能|发布|新版本|"
        r"models?|benchmark|finetun|fine-tun|open.weight|reasoning|"
        r"tokeni[sz]|distillation|routing|inference|introducing|releases?", title, re.I)
    for weight, text in ((4, title.lower()), (1, summary.lower())):
        # 工具名不是同名基础模型的证据。
        model_text = text.replace("claude code", "").replace("gemini cli", "")
        for key, words in rules:
            target = model_text if key == "models" else text
            if key == "infra":
                hit = _HARDWARE.search(text)
            elif key == "research":
                hit = _RESEARCH.search(text) and (_MODEL.search(model_text) or "模型" in text)
            else:
                hit = any(_pattern(kw.lower()).search(target)
                          for kw in words if kw and kw.lower() not in _GENERIC)
                if key == "framework":
                    hit = hit or _AGENT.search(text)
                if key == "models":
                    hit = _MODEL.search(model_text) or (hit and model_signal)
            if hit:
                scores[key] = scores.get(key, 0) + weight
    # 摘要里顺带提及的产品或硬件不能把无关标题拉入频道。
    selected = [k for k in scores if scores[k] >= 4]
    if (not selected and scores.get("framework")
            and re.search(r"\b(?:uses? mcp|mcp server)\b", summary.lower())):
        selected.append("framework")
    return tuple(sorted(selected, key=scores.get, reverse=True)) or ("other",)


def classify(title: str, summary: str, default: str, rules: dict) -> str:
    """保留原标量接口，来源的默认栏目不再充当主题证据。"""
    return classify_topics(title, summary, rules)[0]


def _public_link(url: str) -> bool:
    try:
        parsed = urlsplit(url)
        return (parsed.scheme in ("http", "https") and bool(parsed.hostname)
                and parsed.username is None and "\\" not in url
                and not any(ord(ch) < 32 for ch in url))
    except ValueError:
        return False


def _source(row):
    return {key: row.get(key) for key in ("source_key", "source_name", "title", "url")}


def event_groups(rows, categories=None):
    """按传入顺序保留主报道。只有同 URL 或同日跨源的长标题精确复现才合并。"""
    groups, links, titles = [], {}, {}
    for row in rows:
        item = dict(row)
        title = item["title"]
        if not _public_link(item["url"]):
            continue
        topics = classify_topics(title, item.get("summary"))
        # 外部编辑已标注的非采集项不重写。
        if not item.get("source_key", "").startswith("news_") and item.get("category"):
            topics = [item["category"]]
        choices = [t for t in topics if not categories or t in categories]
        if not choices:
            continue
        link = normalize_url(item["url"])
        day = (item.get("published_at") or "")[:10]
        key = (day, _WS_RE.sub(" ", title.strip()).casefold())
        group = links.get(link)
        if not group and day and len(key[1]) >= 24:
            other = titles.get(key)
            if other and other.get("source_key") != item.get("source_key"):
                group = other
        if not group:
            group = dict(item, category=choices[0], topics=topics, sources=[])
            groups.append(group)
            titles[key] = group
        links[link] = group
        for source in [_source(item), *item.get("sources", [])]:
            if _public_link(source["url"]) and source not in group["sources"]:
                group["sources"].append(source)
    return groups


# ---- 产品关联（V2 联动：新闻条目自动打产品标） ----

def build_matcher(products: list[dict]) -> list[tuple[dict, list[re.Pattern]]]:
    """产品名 / 仓库名 / news_aliases 编译为匹配器；news_match: false 可禁用。

    ASCII 短词（如 vercel/ai 的 basename "ai"、"go"）词边界也会满篇命中，
    一律跳过：ASCII 词要求 >=3 字符，CJK/混排词要求 >=2 字符。
    """
    entries: list[tuple[dict, list[re.Pattern]]] = []
    for p in products:
        if p.get("news_match") is False:
            continue
        terms = {p["name"].strip()}
        if p.get("repo"):
            terms.add(str(p["repo"]).split("/")[-1])
        terms.update(a.strip() for a in p.get("news_aliases") or [] if a.strip())
        patterns = []
        for term in terms:
            if not term:
                continue
            low = term.lower()
            if _ASCII_TERM.match(low):
                if len(low) < 3:
                    continue
                # ASCII 词做边界匹配，避免 "cursor" 命中 "cursory"、"go" 满天飞
                patterns.append(re.compile(
                    r"(?<![a-z0-9])" + re.escape(low) + r"(?![a-z0-9])"))
            elif len(low) >= 2:
                patterns.append(re.compile(re.escape(low)))
        if patterns:
            entries.append((p, patterns))
    return entries


def match_products(text_lower: str, matcher: list, limit: int = 6) -> list[dict]:
    hits = []
    for p, patterns in matcher:
        if any(pat.search(text_lower) for pat in patterns):
            hits.append(p)
            if len(hits) >= limit:
                break
    return hits


# ---- ISO 周分组（每周 digest） ----

def week_key(iso: str) -> str:
    dt = datetime.fromisoformat((iso or "").replace("Z", "+00:00"))
    from zoneinfo import ZoneInfo
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    year, week, _ = dt.astimezone(ZoneInfo("Asia/Shanghai")).isocalendar()
    return f"{year}-W{week:02d}"


def week_range(key: str) -> tuple[str, str]:
    """'2026-W41' -> ('2026-10-05', '2026-10-11')，ISO 周一为一周之始。"""
    year, week = key.split("-W")
    monday = datetime.fromisocalendar(int(year), int(week), 1)
    sunday = monday + timedelta(days=6)
    return monday.strftime("%Y-%m-%d"), sunday.strftime("%Y-%m-%d")


# ---- 入库（去重：规范化 URL 的 sha256 唯一） ----

def save_items(c, entries: list[dict], *, source_key: str, source_name: str,
               matcher: list, rules: dict, region: str = "global") -> tuple[int, int]:
    """条目已含 category_default 与 raw_payload_id；返回 (入库, 采集到)。"""
    cfg = registry().get("news", {})
    lookback_days = int(cfg.get("lookback_days", 7))
    max_items = int(cfg.get("max_items_per_feed", 40))
    cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)
              ).strftime("%Y-%m-%dT%H:%M:%SZ")
    ts = now_iso()
    # 不擅改时区。发布时间超前的条目等后续采集，原始响应仍由来源模块保留。
    fresh = [e for e in entries
             if not e.get("published_at") or cutoff <= e["published_at"] <= ts]
    fresh.sort(key=lambda e: e.get("published_at") or "", reverse=True)
    inserted = 0
    c.execute("CREATE TABLE IF NOT EXISTS news_attributions ("
              "url_hash TEXT NOT NULL REFERENCES news_items(url_hash) ON DELETE CASCADE, "
              "source_key TEXT NOT NULL, source_name TEXT, title TEXT, url TEXT, "
              "PRIMARY KEY(url_hash, source_key))")
    for e in fresh[:max_items]:
        if not e.get("title") or not e.get("url"):
            continue
        if not _public_link(e["url"]):
            continue
        text = f"{e['title']} {e.get('summary') or ''}".lower()
        category = classify(e["title"], e.get("summary") or "",
                            e.get("category_default", "product"), rules)
        products = match_products(text, matcher)
        cur = c.execute(
            "INSERT OR IGNORE INTO news_items(url_hash, title, url, summary,"
            " source_key, source_name, category, region, author, published_at,"
            " points, product_ids, raw_payload_id, fetched_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (url_hash(e["url"]), e["title"].strip(), e["url"],
             truncate(e.get("summary") or ""), source_key, source_name,
             category, e.get("region") or region, e.get("author"),
             e.get("published_at"), e.get("points"),
             json.dumps([p["id"] for p in products], separators=(",", ":")),
             e.get("raw_payload_id"), ts))
        inserted += cur.rowcount
        if not cur.rowcount:
            c.execute("INSERT OR IGNORE INTO news_attributions "
                      "SELECT url_hash, ?, ?, ?, ? FROM news_items "
                      "WHERE url_hash=? AND source_key<>?",
                      (source_key, source_name, e["title"].strip(), e["url"],
                       url_hash(e["url"]), source_key))
    return inserted, len(entries)
