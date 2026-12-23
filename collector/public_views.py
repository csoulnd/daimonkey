"""Public-only presentation pass after the site and independent news feeds are built."""
import gzip
import hashlib
import html
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from .config import ROOT

CHANNELS = (
    ('harness', '智能体', 'AGENTS', 'i-index', '核心产品 · Stars 优先', '项'),
    ('fm', '模型', 'MODELS', 'i-method', 'AA 智能指数', '款'),
    ('nv', '硬件', 'HARDWARE', 'i-chip', 'FP16 稠密 · TFLOPS', '款'),
)


def public_meta(meta):
    for source in meta['sources']:
        for key in ('notes', 'rate_limit'):
            if key in source:
                source[key] = ''
    if isinstance(meta.get('last_run'), dict) and 'error_summary' in meta['last_run']:
        meta['last_run']['error_summary'] = None
    return meta


def plain(s):
    return ' '.join(html.unescape(re.sub('<[^>]*>', '', s)).split())


def board(page):
    """Read the rendered public order, not the independent legacy scoring API."""
    date = re.search(r'class="asof">[^<]*?(\d{4}-\d\d-\d\d)', page)
    table = re.search(r'<table class="tbl board-table[^>]*>.*?<tbody>(.*?)</tbody>', page, re.S)
    if not date or not table:
        raise ValueError('Missing board date or table')
    rows = re.findall(r'<tr\b.*?</tr>', table[1], re.S)
    top = []
    for row in rows[:3]:
        cells = re.findall(r'<td\b[^>]*>(.*?)</td>', row, re.S)
        if len(cells) < 4:
            raise ValueError('Missing public columns')
        link = re.search(r'href="(/product/[a-zA-Z0-9._-]+)"[^>]*>(.*?)</a>', cells[1], re.S)
        if not link:
            raise ValueError('Missing public product')
        top.append(dict(rank=plain(cells[0]), name=plain(link[2]), url=link[1],
                        value=plain(cells[3].split('<i ')[0])))
    return date[1], len(rows), top


def stars_links(path, page):
    """Add a stable entry point without changing any historical table values."""
    groups = {'index.html':'home', 'dir/harness.html':'both',
              'rankings/harness_core.html':'core', 'rankings/harness_eco.html':'eco'}
    group = groups.get(path)
    if not group:
        return page
    if 'id="github-stars"' not in page:
        if group == 'home':
            marker = '<div class="pv-rule">'
            block = '<div id="github-stars"></div>'
            page = page.replace('榜单快照 <b>', '原榜快照 <b>').replace('榜单卡列出网页顺序中的前三项', '智能体卡优先列出独立 GitHub Stars 快照，其他榜单卡列出网页顺序中的前三项')
        else:
            marker = '<div class="metric-card dir-board">' if group == 'both' else '<p class="board-subtitle">'
            block = (f'<section id="github-stars" class="gh-sheet" data-group="{group}">'
                     '<a href="/api/v1/github-stars.json">GitHub Stars 独立快照</a></section>'
                     '<h2>历史榜单与原始指标</h2>')
        if marker not in page:
            raise ValueError('Missing board mount: '+path)
        page = page.replace(marker, block+marker, 1)
    page = page.replace('榜单快照超过', '原榜快照超过').replace('class="asof">榜单快照 ', 'class="asof">原榜快照 ')
    page = re.sub(r'<!--gh-->.*?<!--/gh-->', '', page, flags=re.S)
    def asset(ext):
        name = 'github-stars.' + ext
        rev = hashlib.sha256((ROOT / 'static/assets' / name).read_bytes()).hexdigest()[:12]
        return '/assets/' + name + '?v=' + rev
    tags = f'<link rel="stylesheet" href="{asset("css")}"><script defer src="{asset("js")}"></script>'
    return page.replace('</head>', '<!--gh-->'+tags+'<!--/gh--></head>')


def render(root):
    from .sitegen import fmt_dt
    from jinja2 import Environment, FileSystemLoader

    env = Environment(loader=FileSystemLoader(ROOT / 'templates'), autoescape=True)
    env.filters['dt'] = fmt_dt
    meta = public_meta(json.loads((root / 'api/v1/meta.json').read_bytes()))
    result = {'api/v1/meta.json': json.dumps(meta, ensure_ascii=False, indent=2).encode()}
    channels = []
    pages = {}
    for key, label, en, icon, metric, unit in CHANNELS:
        path = f'dir/{key}.html'
        page = pages[path] = (root / path).read_text()
        stamp, total, top = board(page)
        news = (root / f'dir/{key}/news.html').read_text()
        digest = (root / f'dir/{key}/digest.html').read_text()
        title = re.search(r'class="news-title"[^>]*>(.*?)</a>', news, re.S)
        date = re.search(r'news-meta[^>]*>\s*<span>([^<]+)', news)
        if key == 'harness' and date:
            for row in re.findall(r'<article class="news-item".*?</article>', news, re.S):
                item = re.search(r'class="news-title"[^>]*>(.*?)</a>', row, re.S)
                if item and f'<span>{date[1]}</span>' in row and re.search(
                        r'智能体|\b(?:agents?|agentic|mcp|openclaw|claude code|codex)\b', plain(item[1]), re.I):
                    title = item
                    break
        week = re.search(r'ai-summary-foot[^>]*>(\d{4}-W\d\d)', digest)
        channels.append(dict(key=key, label=label, en=en, icon=icon, metric=metric, unit=unit,
                             total=total, top=top, stamp=stamp, date=date[1] if date else '暂无',
                             headline=plain(title[1]) if title else '查看频道',
                             week=week[1] if week else '查看各期'))
    stamps = {c['stamp'] for c in channels}
    index = json.loads((root / 'assets/search-index.json').read_bytes())
    home = env.get_template('_public_home.html').render(
        snapshot=next(iter(stamps)) if len(stamps) == 1 else '各榜日期见下方',
        channels=channels, lessons=sum(i['type'] == 'learn' for i in index['items']),
        archive=f"{meta['counts']['news_items']:,}", archived_at=fmt_dt(meta['last_collected_at']),
        built=datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC'))
    for name in ('index', 'api', 'sources'):
        path = name + '.html'
        src = (root / path).read_text()
        body = home
        if name != 'index':
            tpl = env.get_template(path)
            body = ''.join(tpl.blocks['content'](tpl.new_context(dict(sources=meta['sources']))))
        if not body.strip() or '<main>' not in src:
            raise ValueError(path)
        pages[path] = re.sub('<main>.*?</main>', lambda _: '<main>'+body+'</main>', src, flags=re.S)
    for name, key in [('harness_core','harness'), ('harness_eco','harness'), ('model','fm'), ('nv_infer','nv')]:
        path = f'rankings/{name}.html'
        page = (root / path).read_text()
        def history(m):
            return (m[0].replace('本周要点', '历史摘要').replace('**', '')
                    .replace('</section>', f'<a href="/dir/{key}/digest">查看最近周报 →</a></section>'))
        pages[path] = re.sub(r'<section class="ai-summary weekly-points" aria-label="本周要点".*?</section>',
                             history, page, flags=re.S)
    def asset(file):
        rev = hashlib.sha256((ROOT / 'static/assets' / file).read_bytes()).hexdigest()[:12]
        return '/assets/' + file + '?v=' + rev

    for path, page in pages.items():
        page = re.sub(r'<!--pv-->.*?<!--/pv-->', '', page, flags=re.S)
        page = page.replace('<i></i>数据截至', '榜单快照').replace('>数据超过 48 小时', '>榜单快照超过 48 小时')
        page = page.replace('，可到首页点「全量更新」刷新', '，新闻独立更新')
        page = page.replace('v1.8 · 手动更新', '榜单手动 · 新闻独立更新')
        page = page.replace('title="数据截至（最后采集时间）">截至 ', 'title="历史采集库">快照 ')
        page = page.replace('站点全部数据源、采集频率、授权与原始响应保留策略；每个数字都可回查原始响应。', '每日新闻源检查记录与历史采集库的来源状态。')
        page = page.replace('可到首页点「全量更新」刷新', '新闻独立更新')
        methods = iter(['核心产品按 GitHub Stars 降序，无仓库的产品按下载及商店指标列后。',
                        '生态项目单列，按 GitHub Stars 优先排序。'])
        def note(m):
            info = m[1]
            count = len(re.findall(r'<tr\b', m[2].split('<tbody>')[-1]))
            if 'Stars' in info:
                info = ('框架、协议与工具单列，按 GitHub Stars 优先排序。' if 'harness_eco' in path
                        else next(methods, info))
            elif 'AA ' in info:
                info = ('按 <a href="https://artificialanalysis.ai/">Artificial Analysis</a> 智能指数降序，'
                        '同系列取代表版本。编码与 Agent 分数为历史参考，缺值不计为零。')
            elif 'FP16' in info:
                info = '按单 GPU 的 FP16 稠密峰值降序，缺值列后。系统型号按单 GPU 口径展示，非整机或集群吞吐。显存栏为规格值，可用容量以具体产品文档为准。'
            return f'<p class="dim board-sort-note">覆盖 {count} 项 · {info}</p>' + m[2]
        page = re.sub(r'<p class="dim board-sort-note">(.*?)</p>(.*?</tbody>)', note, page, flags=re.S)
        tags = ''
        for prefix in ['public-view'] + (['hw-compare'] if path in ('dir/nv.html','rankings/nv_infer.html') else []):
            tags += f'<link rel="stylesheet" href="{asset(prefix+".css")}"><script defer src="{asset(prefix+".js")}"></script>'
        page = page.replace('</head>', '<!--pv-->'+tags+'<!--/pv--></head>')
        page = re.sub(r'/assets/search.js\?v=[\w.-]+', asset('search.js'), page)
        result[path] = stars_links(path, page).encode()
    return result


def rebuild():
    root = ROOT / 'dist'
    for path, data in render(root).items():
        for suffix, b in [('', data), ('.gz', gzip.compress(data, mtime=0))]:
            dest = root / (path + suffix)
            tmp = dest.with_name(dest.name + '.pv-new')
            tmp.write_bytes(b)
            os.replace(tmp, dest)
