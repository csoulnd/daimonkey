"""Public benchmark reports built exclusively from reviewed static sources."""
import csv
import hashlib
import re
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parents[1]
INDEX = '/test-reports'
LEGACY = '/learn/inference/autokernel-4p4d-practice'
REPORTS = [
    dict(slug='autokernel-4p4d', date='2026-12-28',
         title='DeepSeek-V4.1-Flash 单机 4P4D：架构、性能与 vLLM-Ascend 迁移分析',
         hardware='8 × Ascend 950DT · 96 GiB / 卡', status='新 VA · 16K / 1K · C13 · 130/130 成功 ｜ 原八组对照 · 4096/4096 成功',
         mode='AutoKernel 与 VA · 真实权重 · 合成输入 · Offline 并发 / Online Poisson'),
]


# Load, output tok/s, TTFT P90, TPOT P90, global Max-ITL (ms), strict SLO (%).
AK67 = [
    (1, 151.7850942933, 476.133630145, 6.149633111, 32585.8666501, 99.609375),
    (16, 1088.50537952, 867.805345217, 15.283043859, 67.884860095, 100),
    (32, 1625.09901228, 1123.017669888, 20.032047795, 76.887689997, 100),
    (5, 671.8327127718, 753.998508113, 11.911639133, 91.361099854, 100),
    (10, 1197.242767001, 936.719939184, 16.151144765, 71.239039768, 100),
    (13, 1565.511830906, 1134.39602164, 19.778727321, 77.655139845, 100),
    (16, 1143.711113158, 119.410719955, 18.495588659, 111.26262974, 100),
    (16, 686.751301878, 2465.178634971, 9.609657243, 102.374359965, 100),
]


# Same workload order as AK67. Output tok/s, TTFT/TPOT P90 ms, global SSE
# event gap ms, event-based and original SLO %, online mean/peak in flight.
VA67 = [
    (103.32087523920144, 1393.246749881655, 7.992617206603992, 20.83921991288662, 100, 100, None, None),
    (278.3001314372598, 1788.0333450157195, 81.35743618128807, 536.5168103016913, 0.390625, 4.6875, None, None),
    (360.7133044082791, 2432.4690049979836, 127.62992421355773, 1135.5777997523546, 0.390625, 2.734375, None, None),
    (639.3764289077642, 2583.160949607406, 177.75758019626494, 490.9120798110962, 0.390625, 2.34375, 73.31, 106),
    (1006.9787084735398, 5030.874799252169, 174.79820405389734, 1348.5110797919333, 0, 0.78125, 131.37, 209),
    (1165.6474838846605, 7070.348395985313, 155.0186660606414, 641.707309987396, 0, 0, 148.38, 246),
    (437.3130032161618, 696.2048499844968, 49.71359814993861, 437.0459201745689, 2.34375, 20.703125, None, None),
    (159.71407738664942, 3527.422755025327, 126.05219972356568, 493.92161006107926, 0.390625, 2.34375, None, None),
]


def pages():
    return [("测试报告", INDEX, "公开性能测试、运行环境与实测数据")] + [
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
            if r['slug'] == 'autokernel-4p4d':
                evidence = ROOT / 'content/test-reports'
                for name in ('ais67-c13.png', 'ais67-c13.csv'):
                    (dist/'test-reports').mkdir(exist_ok=True, parents=True)
                    (dist/'test-reports'/name).write_bytes((evidence/name).read_bytes())
                with (evidence/'ais67-c13.csv').open(encoding='utf-8-sig') as fp:
                    metrics = {row['Performance Parameters']: row for row in csv.DictReader(fp)}
                rows = [(label, [metrics[key][col].split()[0] for col in ('Average','Median','P90','P99')])
                        for label,key in [('TTFT','TTFT'),('TPOT','TPOT'),('E2EL','E2EL'),('ITL','ITL'),('单用户','OutputTokenThroughput')]]
                body = body.replace('<!-- ais-c13 -->', env.get_template('_ais_c13.html').render(ais_rows=rows))
                marker = '<!-- results -->'
                if any(body.count(m) != 1 for m in (marker, '<!-- historical -->', '<!-- flow -->')):
                    raise ValueError(marker)
                current, history = env.get_template('_benchmark_ak.html').render(
                    points=AK67, va=VA67).split('<!-- historical -->')
                body = body.replace(marker, current).replace('<!-- historical -->', history)
                body = body.replace('<!-- flow -->', env.get_template('_benchmark_ak_flow.html').render())
        html = env.get_template('benchmarks.html').render(
            site=reg['site'], meta={}, benchmark_page=True, nav_directions=nav,
            report=r, reports=REPORTS, body=body, index=INDEX,
            meta_desc=r['title'] if r else '公开性能测试报告、版本与运行条件、实测结果。')
        write(INDEX + ('/'+r['slug'] if r else ''), re.sub(r'/(assets/[\w.-]+)\?v=', version, html))
    write_script = dist / "test-reports/autokernel-4p4d.sh"
    write_script.write_bytes((ROOT / "content/test-reports/autokernel-4p4d.sh").read_bytes())
    write(LEGACY, """<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="robots" content="noindex"><title>测试报告已迁移</title>
<a href="/test-reports/autokernel-4p4d">打开 AutoKernel 4P+4D 测试报告</a>
<script>location.replace('/test-reports/autokernel-4p4d'+location.hash)</script></html>""")
