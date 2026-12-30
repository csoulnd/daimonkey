import json
import tempfile
import unittest
from pathlib import Path
from collector import benchmarks, searchindex


class PrefixReport(unittest.TestCase):
    def test_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            benchmarks.build(root)
            url = '/test-reports/va-dsv41-colocated'
            from xml.etree import ElementTree
            urls = [i['url'] for i in searchindex._page_items({})]
            self.assertNotIn(url, urls)
            legacy = (root/(url[1:]+'.html')).read_text()
            self.assertIn('location.replace', legacy)
            for sku, n in [('950dt', 11), ('950pr', 14)]:
                path = url + '-' + sku
                self.assertIn(path, (root/'test-reports.html').read_text())
                self.assertIn(path, legacy)
                self.assertIn(path, urls)
                html = (root/(path[1:]+'.html')).read_text()
                self.assertIn('1. 实验环境及说明', html)
                self.assertEqual(html.count('class="row-open"'), n)
                self.assertEqual(html.count('class="ais-view"'), n)
                self.assertEqual(html.count('class="va-grid'), 1)
                self.assertNotIn('950PR' if sku=='950dt' else '950DT', html)
                self.assertNotRegex(html, r'/home/[a-z]\d{6}|\b(?:\d{1,3}\.){3}\d{1,3}\b|\d+号机')
            page = (root/(url[1:]+'-950dt.html')).read_text()
            pr = (root/(url[1:]+'-950pr.html')).read_text()
            figs = list((root/'test-reports/va-prefix').glob('*.svg'))
            self.assertEqual(len(figs),17)
            for f in figs:
                self.assertIn('非原生截图', ''.join(ElementTree.parse(f).getroot().itertext()))
                self.assertIn(f.name, pr if f.name.startswith('950pr') else page)
            self.assertEqual(pr.count('class="pr-result"'), 14)
            self.assertEqual(pr.count('--gpu-memory-utilization 0.86'), 14)
            self.assertEqual(pr.count('--max-num-batched-tokens 2048'), 4)
            self.assertEqual(pr.count('/final-aggregate.json'), 14)
            self.assertEqual(pr.count('根据原始数据还原'), 14)
            self.assertIn('c128-chunk2048-r01/run.sh', pr)
            self.assertEqual(page.count('原生截图 · 正式轮终端回放'), 8)
            self.assertIn('href="#ops-ab"', page)
            self.assertLess(page.index('id="ops-ab"'), page.index('id="optimization"'))
            for value in ('52.005045', '29.988047', '1633.93', '1833.88', '37,488,384'):
                self.assertIn(value, page)
            for name in ('baseline.png', 'combined.png'):
                self.assertTrue((root/'test-reports/va-prefix'/name).is_file())
                self.assertIn(name, page)
            self.assertNotIn('#paced', page)
            self.assertNotIn('rr095.png', page)
            self.assertEqual(page.count('class="row-open"'), 11)
            self.assertEqual(page.count('--request_rate 0.95'), 2)
            self.assertEqual(page.count('--request_rate 0 '), 9)
            self.assertEqual(page.count('根据原始数据还原'), 3)
            self.assertEqual(page.count('服务化配置 · vllm serve'), 11)
            self.assertEqual(page.count('deep_gemm_mega_moe"'), 4)
            self.assertIn('92.22 / 96', page)
            archive = page.split('id="archive-index"')[1].split('</section>')[0]
            self.assertIn('href="#archive"', page)
            self.assertIn('cases.json', archive)
            self.assertEqual(archive.count('.png"'), 8)
            for item in ('baseline-r04/outputs/20261229_164554', 'full-ops-r04/outputs/20261229_163215', 'log/services/cc-sweep-20261229/server.log',
                         'system-metrics.jsonl', 'occupancy-summary.json', 'results.log',
                         *(f'log/tests/cc-sweep-20261229/c{c}-rr0/' for c in (64, 80, 96)), 'archive-copy'):
                self.assertIn(item, archive)
            folder = root/'test-reports/va-prefix'
            rows = json.loads((folder/'cases.json').read_bytes())
            self.assertEqual(sum(x['n'] for x in rows), 2464)
            self.assertEqual([x['name'] for x in rows if x['tpot90'] > 50],
                             ['c88-rr0', 'c96-rr0', 'c80-rr100'])
            for x in rows:
                self.assertEqual(x['n'], 4*x['c'])
                self.assertAlmostEqual(x['queries']/x['n'], x['inp'], places=3)
                self.assertIn(str(x['n']*2048), x['raw'])
                self.assertTrue((folder/(x['name']+'.png')).is_file())
                for value in x['lat'] + x['rate']:
                    self.assertIn(value, x['raw'])

    def test_pr_metrics(self):
        data = json.loads((benchmarks.ROOT/'content/test-reports/va-prefix/pr.json').read_bytes())
        self.assertEqual(len({x['case'] for x in data}), 14)
        self.assertEqual(sum(x['n'] for x in data), 5600)
        self.assertEqual([x['case'] for x in data if x['tpot'][4]>50], ['c136-r01'])
        for x in data:
            self.assertEqual(x['c']*4,x['n'])
            self.assertEqual(x['generated_tokens'],2048*x['n'])
            self.assertAlmostEqual(x['out'],x['generated_tokens']/x['duration'],delta=.001)
            self.assertAlmostEqual(x['ins'],x['input_tokens']/x['duration'],delta=.05)
            self.assertAlmostEqual(x['total'],x['ins']+x['out'],delta=.0002)
            for key in ('ttft','tpot','e2el','itl'):
                self.assertEqual(len(x[key]),7 if key=='itl' else 8)
                self.assertEqual(x[key][1:],sorted(x[key][1:]))
