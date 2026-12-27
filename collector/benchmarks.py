"""Public benchmark reports built exclusively from reviewed static sources."""
import hashlib
import re
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parents[1]
INDEX = '/test-reports'
LEGACY = '/learn/inference/autokernel-4p4d-practice'
REPORTS = [
    dict(slug='autokernel-4p4d', date='2026-12-26 至 27',
         title='DeepSeek-V4.1-Flash AutoKernel 单机 4P+4D 性能测试报告',
         hardware='8 × Ascend 950DT · 96 GiB / 卡', status='混长六点与定长 1024 已完成 · 其余暂停',
         mode='真实权重 · 合成输入 · Offline 并发 / Online Poisson'),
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
            body = markdown.markdown(md, extensions=['fenced_code', 'tables', 'attr_list'])
            if r['slug'] == 'autokernel-4p4d':
                marker = '<!-- results -->'
                if body.count(marker) != 1:
                    raise ValueError(marker)
                body = body.replace(marker, env.get_template('_benchmark_ak.html').render())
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
