"""Public benchmark reports built exclusively from reviewed static sources."""
import json
import hashlib
import re
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parents[1]
INDEX = '/test-reports'
LEGACY = '/learn/inference/autokernel-4p4d-practice'
REPORTS = [
    dict(slug='va-dsv41-colocated', date='2026-12-29',
         title='VA DSV4.1 单机混部优化专项',
         hardware='8 × Ascend 950DT · 96 GiB / 卡', status='9 组闭环 · 2 组独立 A/B · 3,104 / 3,104 成功 · TPOT P90 门槛 50 ms',
         mode='DeepSeek-V4.1-Flash-1017 · 128K 输入 / 2K 输出 · 并发与联合算子对照'),
    dict(slug='autokernel-4p4d', date='2026-12-28',
         title='AutoKernel 框架技术报告与性能分析',
         hardware='8 × Ascend 950DT · 96 GiB / 卡', status='VA 9/9 · 1,144/1,144 成功 · 16K / 1K C13 两端各 52/52 成功',
         mode='DeepSeek-V4.1-Flash-1017 · AutoKernel 4P4D 与 vLLM-Ascend 混部'),
]


def pages():
    return [("技术报告", INDEX, "公开性能测试、运行环境与实测数据")] + [
        (r["title"], INDEX + "/" + r["slug"], r["hardware"] + " · " + r["mode"])
        for r in REPORTS]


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

    for r in [None, *REPORTS]:
        body = ''
        if r:
            md = (ROOT/'content/test-reports'/(r['slug']+'.md')).read_text()
            body = markdown.markdown(md, extensions=['fenced_code', 'tables', 'attr_list', 'md_in_html'])
            if r['slug'] == 'va-dsv41-colocated':
                evidence = ROOT / 'content/test-reports/va-prefix'
                target = dist / 'test-reports/va-prefix'
                target.mkdir(parents=True, exist_ok=True)
                data = (evidence/'cases.json').read_bytes()
                rows = json.loads(data)
                (target/'cases.json').write_bytes(data)
                for name in [row['name'] + '.png' for row in rows] + ['baseline.png', 'combined.png']:
                    (target/name).write_bytes((evidence/name).read_bytes())
                pr = json.loads((evidence / 'pr.json').read_bytes())
                body = body.replace('<!-- pr-results -->', env.get_template('_va_pr.html').render(pr=pr))
                body = body.replace('<!-- va-results -->', env.get_template('_va_prefix.html').render(rows=json.loads((evidence/"comparison.json").read_bytes())))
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
