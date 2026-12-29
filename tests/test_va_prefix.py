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
            self.assertEqual(page.count('class="ais-view"'), 11)
            self.assertIn('href="#ops-ab"', page)
            self.assertLess(page.index('id="ops-ab"'), page.index('id="optimization"'))
            for value in ('52.005045', '29.988047', '1,633.93', '1,833.88', '37,488,384'):
                self.assertIn(value, page)
            for name in ('baseline.png', 'combined.png'):
                self.assertTrue((root/'test-reports/va-prefix'/name).is_file())
                self.assertIn(name, page)
            self.assertIn('50.0208', page)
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
