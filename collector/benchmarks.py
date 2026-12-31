"""Public benchmark reports built exclusively from reviewed static sources."""
from html import escape
import json
import hashlib
import re
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parents[1]
INDEX = '/test-reports'
LEGACY = '/learn/inference/autokernel-4p4d-practice'
REPORTS = [
    dict(slug='va-dsv41-colocated', va=True, weights='1214 / 1017', date='2026-12-30',
         title='VA DSV4.1 单机混部优化专项',
         hardware='8 × Ascend 950PR · 84 GiB / 卡 ｜ 8 × Ascend 950DT · 96 GiB / 卡',
         status='950PR 12 组 · 950DT 4 组 · TPOT P90 门槛 50 ms',
         mode='128K 输入 / 2K 输出 · 联合算子配置下的并发实测'),
    dict(slug='autokernel-4p4d', date='2026-12-28',
         title='AutoKernel 框架技术报告与性能分析',
         hardware='8 × Ascend 950DT · 96 GiB / 卡', status='VA 9/9 · 1,144/1,144 成功 · 16K / 1K C13 两端各 52/52 成功',
         mode='DeepSeek-V4.1-Flash-1017 · AutoKernel 4P4D 与 vLLM-Ascend 混部'),
]


def pages():
    return [("技术报告", INDEX, "公开性能测试、运行环境与实测数据")] + [
        (r["title"], INDEX + "/" + r["slug"], r["hardware"] + " · " + r["mode"])
        for r in REPORTS]


def _result_figures(env, target, rows, sku):
    """Render only measured aggregate fields when no terminal capture exists."""
    template = env.get_template('_va_restore.svg')
    for x in rows:
        if x.get('pic'):
            continue
        if sku == '950pr':
            cols = ['Avg', 'Min', 'P50', 'P75', 'P90', 'P95', 'P99', 'Max']
            latency = {k.upper(): list(x[k]) for k in ('ttft', 'tpot', 'e2el', 'itl')}
            latency['ITL'].insert(5, None)
            name = x['case']
            label = f"950PR / {name} / budget {x['budget']}"
            rates, qps, hit = [x['ins'], x['out'], x['total']], x['qps'], x['hit']
        else:
            cols = ['Avg', 'P50', 'P90', 'P95', 'P99', 'Max']
            latency = x['lat']
            name = f"{x['group']}-c{x['c']}"
            label = f"950DT / full ops / C{x['c']}"
            rates, qps = x['rate'][:3], x['rate'][3]
            hit = f"{100*x['hits']/x['queries']:.2f}"
        filename = f'{sku}-{name}.svg'
        (target / filename).write_text(template.render(
            x=x, label=label, duration=x['duration'], rates=rates, qps=qps,
            hit=hit, cols=cols, latency=latency), encoding='utf-8')
        x['figure'] = INDEX + '/va-prefix/' + filename


def build(dist):
    from .sitegen import _env, registry
    env, reg = _env(), registry()
    nav = [dict(name=v['name'], icon=v.get('icon', 'i-index'), href='/dir/'+k)
           for k, v in reg['directions'].items()]

    def version(m):
        digest = hashlib.sha256((ROOT/'static'/m[1]).read_bytes()).hexdigest()
        return '/'+m[1]+'?v='+digest[:12]

    def write(url, content):
        file = dist / (url.lstrip('/') + '.html')
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content, encoding='utf-8')

    for sku in ('950pr', '950dt'):
        url = INDEX + '/va-dsv41-colocated'
        write(url + '-' + sku, env.get_template('_va_legacy.html').render(url=url, sku=sku))
    for r in [None, *REPORTS]:
        body = ''
        if r:
            parts = ['-950pr', '-950dt', '-profiling'] if r.get('va') else ['']
            md = '\n\n'.join((ROOT/'content/test-reports'/(r['slug']+part+'.md')).read_text()
                              for part in parts)
            body = markdown.markdown(md, extensions=['fenced_code', 'tables', 'attr_list', 'md_in_html'])
            if r.get('va'):
                evidence = ROOT / 'content/test-reports/va-prefix'
                target = dist / 'test-reports/va-prefix'
                target.mkdir(parents=True, exist_ok=True)
                for sku in ('950pr', '950dt'):
                    pr = sku == '950pr'
                    if not pr:
                        data = (evidence/'cases.json').read_bytes()
                        (target/'cases.json').write_bytes(data)
                        for name in [row['name'] + '.png' for row in json.loads(data)] + ['baseline.png', 'combined.png']:
                            (target/name).write_bytes((evidence/name).read_bytes())
                    rows = json.loads((evidence / ('pr.json' if pr else 'comparison.json')).read_bytes())
                    _result_figures(env, target, rows, sku)
                    archived = []
                    if pr:
                        latest = {(x['budget'], x['c']): x for x in sorted(rows, key=lambda r: r['timestamp'])}
                        archived = [x for x in rows if latest[x['budget'], x['c']] is not x]
                        rows = sorted(latest.values(), key=lambda r: (-r['budget'], r['c']))
                        early = archived
                    else:
                        if any(x["config"] not in ("原配置", "A 基线", "联合", "B 联合") for x in rows):
                            raise ValueError("Review unclassified 950DT service configuration")
                        history = [x for x in rows if x['config'] in ('原配置', 'A 基线')]
                        rows = [x for x in rows if x['config'] in ('联合', 'B 联合')]
                        body += '\n' + env.get_template('_va_history.html').render(archived=early, history=history)
                    key = 'pr' if pr else 'dt'
                    command = env.get_template('_pr_serve.sh' if pr else '_va_serve.sh').render(
                        budget=2048, combined=True)
                    body = body.replace(f'<!-- recommended-{key} -->',
                                        '<pre><code>' + escape(command, quote=False) + '</code></pre>')
                    body = body.replace('<!-- va-results -->', env.get_template('_va_grid.html').render(
                        rows=rows, archived=archived, is_pr=pr), 1)
            if r['slug'] == 'autokernel-4p4d':
                evidence = ROOT / 'content/test-reports'
                name = 'final-comparison-sanitized.json'
                data = (evidence/name).read_bytes()
                if hashlib.sha256(data).hexdigest() != '1ecbb7437e62ec0d5836eba825999fc3f1b5b86a4f0289ed81987b5be4d77301':
                    raise ValueError('Check reviewed benchmark evidence')
                cases = json.loads(data)['cases']
                (dist/'test-reports').mkdir(exist_ok=True, parents=True)
                (dist/'test-reports'/name).write_bytes(data)
                pic = 'ais67-c13-52.png'
                (dist/'test-reports'/pic).write_bytes((evidence/pic).read_bytes())
                body = body.replace('<!-- ais-c13 -->', env.get_template('_ais_c13.html').render(va=cases[8]['va']))
                body = body.replace('<!-- results -->', env.get_template('_benchmark_ak.html').render(cases=cases))
                flow, sequence = env.get_template('_benchmark_ak_flow.html').render().split('<!-- sequence -->')
                body = body.replace('<!-- flow -->', flow).replace('<!-- sequence -->', sequence)
        html = env.get_template('benchmarks.html').render(
            site=reg['site'], meta={}, benchmark_page=True, nav_directions=nav,
            report=r, reports=REPORTS, body=body, index=INDEX,
            meta_desc=r['title'] if r else '公开性能技术报告、版本与运行条件、实测结果。')
        write(INDEX + ('/'+r['slug'] if r else ''), re.sub(r'/(assets/[\w.-]+)\?v=', version, html))
    write_script = dist / "test-reports/autokernel-4p4d.sh"
    write_script.write_bytes((ROOT / "content/test-reports/autokernel-4p4d.sh").read_bytes())
    write(LEGACY, """<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="robots" content="noindex"><title>技术报告已迁移</title>
<a href="/test-reports/autokernel-4p4d">打开 AutoKernel 4P+4D 技术报告</a>
<script>location.replace('/test-reports/autokernel-4p4d'+location.hash)</script></html>""")
