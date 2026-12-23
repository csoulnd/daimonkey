"""Public-only news editions. Run via python -m scripts.news_refresh.

stage uses state/incoming.json (public seed from a dry run); daily performs
a single bounded feed pass. Neither mode opens the shared database or builds
the site. publish and rollback require an exact manifest and matching files.
"""
import argparse
import collections
import datetime as dt
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import shutil
import tempfile
import urllib.parse

import httpx
import jinja2
from collector import config, db, news, searchindex, sitegen
from collector.http import Http
from collector.sources.base import Ctx
from collector.sources.news_hn import NewsHnSource
from collector.sources.news_rss import NewsRssSource

DIST = config.DIST_DIR
STATE = config.DATA_DIR / 'public-news'
INDEX = 'assets/search-index.json'
PUBLIC = re.compile(r'(?:assets/search-index\.json|dir/(?:nv|harness|fm)/(?:news|digest(?:/\d{4}-W\d\d)?)\.html)(?:\.gz)?')
HOSTS = {'openai.com', 'techcrunch.com', 'www.theverge.com', 'www.technologyreview.com',
         'www.marktechpost.com', 'simonwillison.net', 'www.latent.space', 'export.arxiv.org',
         'www.qbitai.com', 'www.infoq.cn', 'hn.algolia.com'}


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    os.chmod(tmp.name, 0o644)
    os.replace(tmp.name, path)


def read(path):
    return path.read_bytes() if path.is_file() else None


def digest(blob):
    return hashlib.sha256(blob).hexdigest() if blob is not None else None


class PublicHttp(Http):
    def __init__(self):
        super().__init__()
        self._client.close()
        self._client = httpx.Client(timeout=15, trust_env=False, follow_redirects=False)
        self.status = {}

    def fetch(self, url, *args, **kwargs):
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != 'https' or parsed.netloc not in HOSTS or self.request_count >= 15:
            raise ValueError('outside public source budget')
        self._throttle(url)
        host = parsed.netloc
        self._client.cookies.clear()
        try:
            with self._client.stream('GET', url) as r:
                self.status.setdefault(host, []).append(r.status_code)
                if r.status_code != 200:
                    return httpx.Response(r.status_code)
                payload = bytearray()
                for part in r.iter_bytes(65536):
                    if len(payload) + len(part) > 8 * 1024**2:
                        raise ValueError('source too large')
                    payload.extend(part)
                return httpx.Response(200, content=payload, headers={'content-type': r.headers.get('content-type', '')})
        except Exception:
            self.status.setdefault(host, []).append(0)
            raise


def collect(work):
    # No db.conn(), environment credentials, LRU, AI, shared raw files or sitegen.build().
    http = PublicHttp()
    reg = config.registry()
    db.DATA_DIR, db.RAW_DIR = work, work / 'raw'
    c = sqlite3.connect(':memory:')
    c.row_factory = sqlite3.Row
    c.executescript(db.DDL)
    db.ensure_news_tables(c)
    ids = db.upsert_sources(c, [s for s in reg['sources'] if s['key'] in ('news_hn', 'news_rss') and s.get('enabled', True)])
    ctx = Ctx(c, http, ids, [], config.now_iso())
    failed = []
    try:
        if 'news_rss' in ids:
            _, notes = NewsRssSource().collect(ctx)
            failed += [n.split()[0] for n in notes if not re.match(r'^\w+ \+\d+/\d+', n)]
        if 'news_hn' in ids:
            _, notes = NewsHnSource().collect(ctx)
            if any(n.startswith('HN[') for n in notes):
                failed.append('news_hn')
        alt = collections.defaultdict(list)
        if c.execute("SELECT 1 FROM sqlite_master WHERE name='news_attributions'").fetchone():
            for r in c.execute("SELECT * FROM news_attributions"):
                a = dict(r)
                alt[a.pop("url_hash")].append(a)
        return dict(checked=config.now_iso(), failed=failed, checks=http.status,
                    rows=[dict(r, sources=alt[r['url_hash']]) for r in c.execute('SELECT * FROM news_items')])
    finally:
        http._client.close()
        c.close()


def clean(batch):
    if not any(200 in codes for codes in batch['checks'].values()):
        raise ValueError('no successful feed')
    accepted = []
    for n in batch['rows']:
        at = n['published_at'] or n['fetched_at']
        if at > n['fetched_at'] or n['fetched_at'] > batch['checked']:
            continue
        try:
            url = urllib.parse.urlsplit(n['url'])
            if url.scheme not in ('http', 'https') or not url.hostname or url.username:
                continue
        except ValueError:
            continue
        accepted.append(n)
    if not accepted:
        raise ValueError('no usable incoming items')
    return accepted


def env_for_news():
    # Reuse deployed templates (including news filter and week navigation).
    env = sitegen._env()
    overrides = {}
    for tpl in ('direction_news.html', 'news_digest.html', 'direction_digest.html', 'base.html'):
        src = env.loader.get_source(env, tpl)[0]
        src = src.replace('<a class="dim" href="/raw/{{ n.raw_payload_id }}">溯源</a>',
            '{% for a in n.sources if a.url != n.url or a.source_name != n.source_name %}'
            '<a class="dim" href="{{ a.url }}" rel="noopener" target="_blank">{{ a.source_name }}</a>{% endfor %}')
        src = src.replace('{{ (n.published_at or n.fetched_at)[:10] }}',
                          '{{ (n.published_at or n.fetched_at)[:10] }}{% if not n.published_at %} 收录{% endif %}')
        src = src.replace(' · 每条带来源与站内名次', ' · 同一事件合并')
        src = src.replace('新闻截至 {{ news_meta.last_fetched_at | dt if news_meta.last_fetched_at else \'暂无\' }}',
                          '{{ quality }}')
        src = src.replace('AI 生成 · 人工可复核修改', '按来源归档 · 同一事件合并')
        src = src.replace('生成于 {{ direction_digest.created_at | dt }}', '汇总于 {{ direction_digest.created_at | dt }}')
        src = src.replace('本周总结待更新', '本周暂无匹配新闻')
        src = src.replace('本期未附摘要。', '{{ edition }}。')
        src = src.replace('原始响应体保留期为 {{ meta.retention.raw_body_days }} 天，过期后仅保留元数据和校验值', '新闻以所列原文为准')
        src = src.replace(' · 手动更新', ' · 公开资讯')
        src = src.replace('全站新闻最近采集时间', '当前频道最近一条入选新闻的采集时间')
        src = src.replace('新闻采集 {{ news_meta.', '最近入选 {{ news_meta.')
        src = src.replace('{{ w.week }} · {{ w.count }} 条', '{{ w.week }} · {{ w.count }} 条{% if w.state %} · {{ w.state }}{% endif %}')
        overrides[tpl] = src
    env.loader = jinja2.ChoiceLoader([jinja2.DictLoader(overrides), env.loader])
    return env


def merge_search(index, rows, checked):
    before = [i for i in index['items'] if i['type'] != 'news']
    mapping = searchindex._direction_of_category(config.registry())
    labels = config.registry()['news']['categories']
    fresh = []
    for r in rows:
        cat = r['category']
        tag, direction = mapping.get(cat, ('other', '其他'))
        fresh.append(dict(type='news', title=r['title'][:140], url=r['url'],
                          subtitle=(r.get('summary') or r['source_name'])[:180],
                          date=(r['published_at'] or r['fetched_at'])[:10], source=r['source_name'],
                          tag=tag, category=labels.get(cat, '其他'), direction=direction, external=True))
    old = [i for i in index['items'] if i['type'] == 'news']
    by_url = {}
    for i in fresh + old:
        by_url.setdefault(news.url_hash(i['url']), i)
    ordered = sorted(by_url.values(), key=lambda i: i.get('date') or '', reverse=True)[:450]
    index['items'] = before + ordered
    index['counts']['news'] = len(ordered)
    index['news_checked_at'] = checked
    return encode(index)


def render(out, rows, batch, index):
    reg, env = config.registry(), env_for_news()
    checked = batch['checked']
    current = news.week_key(checked)
    dirs = [dict(key=k, **v) for k, v in reg['directions'].items()]
    common = dict(site=reg['site'], assets_v=sitegen._assets_version(),
                  meta=dict(methodology_version=reg['methodology']['version'], retention=reg['retention']),
                  nav_directions=[dict(d, href='/dir/'+d['key']) for d in dirs],
                  news_categories=reg['news']['categories'], news_rank={},
                  board_names={k: b['name'] for k, b in reg['boards'].items()})
    matcher = news.build_matcher(reg['products'])
    result = {}
    for d in dirs:
        key = d['key']
        if key not in ('fm', 'nv', 'harness'):
            raise ValueError('unexpected channel')
        prefix = f'dir/{key}'
        events = news.event_groups(rows, d['news_categories'])
        if not events:
            continue
        by_week = collections.defaultdict(list)
        for n in events:
            n['products'] = [p for p in news.match_products((n['title']+' '+(n['summary'] or '')).lower(), matcher)
                             if (DIST / 'product' / (p['slug']+'.html')).is_file()]
            by_week[news.week_key(n['published_at'] or n['fetched_at'])].append(n)
        archive = {}
        for page in (DIST / prefix / 'digest').glob('????-W??.html'):
            if not re.fullmatch(r'\d{4}-W\d\d', page.stem):
                continue
            start, end = news.week_range(page.stem)
            archive[page.stem] = dict(week=page.stem, start=start, end=end,
                                     count=page.read_text().count('class="news-item"'))
        for w, items in by_week.items():
            start, end = news.week_range(w)
            archive[w] = dict(week=w, start=start, end=end, count=len(items),
                              state='进行中' if w == current else '已结束 · 按收录汇总')
        weeks = [archive[w] for w in sorted(archive, reverse=True)]
        when = max(n['fetched_at'] for n in events)
        pub = max((n['published_at'] for n in events if n['published_at']), default='暂无')
        result[key] = dict(latest=pub, events=len(events), weeks=len(weeks))
        quality = f'最近检查 {sitegen.fmt_dt(checked)} · 最新原文 {pub[:10]}'
        feed_names = {f['key']:f['name'] for f in reg['news']['feeds']}
        if batch["failed"]:
            quality += ' · 未完全成功：' + '、'.join(feed_names.get(f, f) for f in batch['failed'])
        else:
            quality += ' · 本轮各源均返回'
        common.update(news_meta={'last_fetched_at':when}, quality=quality)
        def page(template, rel, kind='direction', **kw):
            path = f'{prefix}/{rel}'
            sitegen._render_page(env, common, out, template+'.html', path+'.html',
                                 seo_kind=kind, seo_ctx={'path':'/'+path}, **kw)
        page('direction_news', 'news', direction_news=events[:12],
             **sitegen.direction_page_context(d, 'news'))
        w = max(by_week)
        items = by_week[w]
        summary = f'{archive[w]["state"]} · {len(items)} 个事件，{len({a["source_key"] for n in items for a in n["sources"]})} 个来源。按时间选读：' + ' / '.join(n['title'][:72] for n in items[:3])
        page('direction_digest', 'digest',
             direction_digest=dict(week=w, summary=summary, current=w==current,
                                   week_start=archive[w]['start'], week_end=archive[w]['end'], created_at=checked),
             direction_digest_link=f'/{prefix}/digest/{w}.html', direction_digest_weeks=weeks,
             **sitegen.direction_page_context(d, 'digest'))
        for w, items in by_week.items():
            if w < current and (DIST / prefix / 'digest' / (w+'.html')).is_file():
                # Complete at the week boundary, never replace pre-existing editorial archives.
                if '进行中。按新闻分类' not in (DIST / prefix / 'digest' / (w+'.html')).read_text():
                    continue
            page('news_digest', f'digest/{w}', 'news', direction=d, news_page=True,
                 digest_home='/'+prefix, digest_home_label=d['name']+'频道',
                 week=w, week_start=archive[w]['start'], week_end=archive[w]['end'], archive=weeks,
                 cat_counts=collections.Counter(n['category'] for n in items), digest_items=items,
                 edition=archive[w]['state'])
    if not result:
        raise ValueError('no channel selected; keep prior publication')
    atomic(out / INDEX, merge_search(index, news.event_groups(rows), checked))
    return result


def target(name):
    if not PUBLIC.fullmatch(name) or (DIST/name).resolve() != DIST.resolve()/name:
        raise ValueError('non-public output')
    return DIST/name


def stage(work, batch):
    incoming = clean(batch)
    previous = read(STATE/'published.json')
    history = json.loads(previous) if previous else {}
    if batch['checked'] < history.get('checked', ''):
        raise ValueError('older than published')
    by_url = {news.url_hash(n['url']):n for n in history.get('rows', [])}
    for n in incoming:
        existing = by_url.setdefault(news.url_hash(n['url']), n)
        if existing is not n:
            origin = {k:n[k] for k in ('source_key', 'source_name', 'title', 'url')}
            for a in [origin, *n.get('sources', [])]:
                if a['source_key'] != existing['source_key'] and a not in existing.get('sources', []):
                    existing.setdefault('sources', []).append(a)
    rows = sorted(by_url.values(), key=lambda n:n['published_at'] or n['fetched_at'], reverse=True)
    # Bounded working set; originals and archived editions remain untouched.
    floor = (dt.date.fromisoformat(batch['checked'][:10])-dt.timedelta(days=56)).isoformat()
    rows = [r for r in rows if (r['published_at'] or r['fetched_at'])[:10] >= floor]
    src = target(INDEX).read_bytes()
    out = work/'new'
    result = render(out, rows, batch, json.loads(src))
    states = {}
    for p in sorted(out.rglob('*')):
        if not p.is_file():
            continue
        key = p.relative_to(out).as_posix()
        data = p.read_bytes()
        if key.endswith('.html') and (b'</html>' not in data or b'href="/raw/' in data):
            raise ValueError('invalid template output')
        for suffix, content in [('', data), ('.gz', gzip.compress(data, mtime=0))]:
            name = key+suffix
            old = read(target(name))
            if name == INDEX and src != old:
                raise ValueError('concurrent search change')
            if old is not None:
                atomic(work/'old'/name, old)
            if suffix:
                atomic(out/name, content)
            states[name] = [digest(old), digest(content)]
    if previous is not None:
        atomic(work/'old.json', previous)
    candidate = encode(dict(checked=batch['checked'], rows=rows))
    atomic(work/'new.json', candidate)
    manifest = dict(paths=states, state=[digest(previous), digest(candidate)],
                    checked=batch['checked'], failed=batch['failed'], checks=batch['checks'],
                    accepted=len(incoming), skipped=len(batch['rows'])-len(incoming), channels=result)
    atomic(work/'manifest.json', encode(manifest))
    return {k:v for k,v in manifest.items() if k not in ('paths','state')}


def deploy(work, undo=False):
    m = json.loads((work/'manifest.json').read_bytes())
    paths = [(target(k), work/'old'/k, work/'new'/k, v) for k,v in m['paths'].items()]
    paths.append((STATE/'published.json', work/'old.json', work/'new.json', m['state']))
    for p, old, new, checks in paths:
        if ([digest(read(old)), digest(read(new))] != checks or
                digest(read(p)) not in checks or (not undo and digest(read(p)) != checks[0])):
            raise ValueError('snapshot drift: '+p.name)
    applied = []
    try:
        for p, old, new, checks in paths:
            before = read(p)
            if digest(before) not in checks or (not undo and digest(before) != checks[0]):
                raise ValueError('concurrent change')
            blob = read(old if undo else new)
            if blob is None:
                p.unlink(missing_ok=True)
            else:
                atomic(p, blob)
            applied.append((p, before))
            if digest(read(p)) != checks[int(not undo)]:
                raise ValueError('verification failed')
    except BaseException:
        for p, before in reversed(applied):
            if before is None:
                p.unlink(missing_ok=True)
            else:
                atomic(p, before)
        raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['daily', 'stage', 'publish', 'rollback'])
    parser.add_argument('run', nargs='?')
    args = parser.parse_args()
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE/'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action in ('publish','rollback'):
            if not re.fullmatch(r'edition-[a-z0-9_]{8}', args.run or ''):
                raise ValueError('invalid edition')
            deploy(STATE/args.run, args.action == 'rollback')
            print(args.action, args.run)
            return
        if args.action == 'daily':
            # Fail closed instead of consuming the site's remaining disk or deleting old data.
            if shutil.disk_usage(STATE).free < 2 * 1024**3:
                raise OSError('less than 2 GiB free')
            if len(list(STATE.glob('edition-*'))) >= 180:
                raise OSError('review the news archives before creating more editions')
        work = Path(tempfile.mkdtemp(prefix='edition-', dir=STATE))
        print(work.name, flush=True)
        try:
            batch = collect(work) if args.action=='daily' else json.loads((STATE/'incoming.json').read_bytes())
            atomic(work/'incoming.json', encode(batch))
            if args.action == 'daily':
                print('feed status', encode(batch['checks']).decode(), flush=True)
            stats = stage(work, batch)
            print(encode(stats).decode(), flush=True)
            if args.action == 'daily':
                deploy(work)
                print('published', work.name)
                if stats['failed']:
                    print('partial', stats['failed'])
        except Exception as exc:
            print('failed', type(exc).__name__, 'check edition', work.name)
            raise SystemExit(1)


if __name__ == '__main__':
    main()
