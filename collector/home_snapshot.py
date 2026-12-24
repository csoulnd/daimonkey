"""One small projection of published files. No account, DB, feed or request inputs."""
import html
import json
import re
import threading
from functools import lru_cache

CHANNELS = ("harness", "fm", "nv")
FILES = ("dir/news-status.html", "assets/search-index.json") + tuple(
    f"dir/{key}/{page}.html" for key in CHANNELS for page in ("news", "digest"))
_lock = threading.Lock()


def _revision(root):
    keys = []
    for name in FILES:
        path = root / name
        if path.resolve() != path.absolute():
            raise ValueError("unexpected public path")
        info = path.stat()
        if info.st_size > 4 * 1024**2:
            raise ValueError("oversize summary source")
        keys.append((info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns))
    return tuple(keys)


def _first(pattern, s):
    m = re.search(pattern, s)
    return html.unescape(m[1]).strip() if m else ""


def _headline(page, key):
    first = None
    for row in re.finditer(r'<article class="news-item".*?</article>', page, re.S):
        day = _first(r'news-meta[^>]*>\s*<span>([0-9-]{10})</span>', row[0])
        title = _first(r'class="news-title"[^>]*>([^<]+)</a>', row[0])
        if not day or not title or (first and first[0] != day):
            break
        first = first or (day, title)
        if key != "harness" or re.search(
                r'智能体|\b(?:agents?|agentic|mcp|openclaw|claude code|codex)\b', title, re.I):
            return day, title
    return first or ("", "")


@lru_cache(maxsize=1)
def _project(root, revision):
    status = (root / FILES[0]).read_text()
    checked = _first(r'最近检查 (\d{4}-\d\d-\d\dT\d\d:\d\d)', status)
    state = _first(r'<strong>([^<]+)</strong>', status)
    news = [i.get("date", "") for i in json.loads((root / FILES[1]).read_bytes())["items"]
            if i.get("type") == "news"]
    day = max((d for d in news if d and re.fullmatch(r'\d{4}-\d\d-\d\d', d)), default="")
    cards = {}
    for key in CHANNELS:
        folder = root / "dir" / key
        date, title = _headline((folder / "news.html").read_text(), key)
        digest = (folder / "digest.html").read_text()
        week = _first(r'class="ai-summary-foot dim">\s*(\d{4}-W\d\d)', digest)
        phase = _first(r'class="ai-summary-body">\s*(进行中|已结束)', digest)
        cards[key] = dict(date=date, title=title, week=week, phase=phase)
    if revision != _revision(root):
        raise ValueError("edition changed")
    return dict(checked=checked, state=state, cards=cards, count=len(news),
                day=day, on_day=news.count(day))


def snapshot(root):
    # Serialize cold reads. Never keep full HTML, the search index or a user query.
    with _lock:
        return _project(root, _revision(root))
