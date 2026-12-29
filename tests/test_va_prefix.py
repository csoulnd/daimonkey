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
            self.assertIn(url, (root/'test-reports.html').read_text())
            self.assertIn(url, [i['url'] for i in searchindex._page_items({})])
            page = (root/(url[1:]+'.html')).read_text()
            self.assertEqual(page.count('class="ais-view"'), 8)
            self.assertIn('href="#ops-ab"', page)
            self.assertLess(page.index('id="ops-ab"'), page.index('id="optimization"'))
            for value in ('52.005045', '29.988047', '1633.93', '1833.88', '37,488,384'):
                self.assertIn(value, page)
            for name in ('baseline.png', 'combined.png'):
                self.assertTrue((root/'test-reports/va-prefix'/name).is_file())
                self.assertIn(name, page)
            self.assertNotIn('#paced', page)
            self.assertNotIn('rr095.png', page)
            self.assertEqual(page.count('class="va-grid"'), 2)
            sections = page.split('class="va-grid"')[1:]
            self.assertEqual([t.count('class="row-open"') for t in sections], [6, 5])
            self.assertEqual(*[t.split('<thead>', 1)[1].split('</thead>', 1)[0] for t in sections])
            self.assertEqual(page.count('class="row-open"'), 11)
            self.assertEqual(page.count('--request_rate 0.95'), 2)
            self.assertEqual(page.count('--request_rate 0 '), 9)
            self.assertEqual(page.count('原生截图未保存'), 3)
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
