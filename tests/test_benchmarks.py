import tempfile
import unittest
from pathlib import Path

from collector import benchmarks, searchindex


class Reports(unittest.TestCase):
    def test_public_entry(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            benchmarks.build(root)
            url = '/test-reports/autokernel-4p4d'
            self.assertIn(url, (root/'test-reports.html').read_text())
            detail = (root/(url[1:]+'.html')).read_text()
            for marker in ('topology', 'deploy', 'workload', 'run', 'bench', 'jit', 'ak-table', 'ak-csv', 'summary', 'limits', 'metrics', 'hardware'):
                self.assertIn('id="'+marker+'"', detail)
            for marker in ('architecture', 'memory', 'deployment', 'ak-commands', 'image', 'offline', 'online', 'fixed', 'va', 'migration', 'reading', 'progress', 'history'):
                self.assertEqual(detail.count('id="'+marker+'"'), 1)
            for marker in ('L20 · KV 边界', '47,066', '244,784', '114,048', '12 × 258', 'DP8', 'e5bdf4314', 'deepseek-v41-flash#3-模型结构细节'):
                self.assertIn(marker, detail)
            self.assertLess(detail.index('id="bench"'), detail.index('id="migration"'))
            self.assertLess(detail.index('id="progress"'), detail.index('id="history"'))
            self.assertNotIn('ak-lab', detail)
            self.assertEqual(detail.count('<pre>'), 8)
            self.assertTrue((root/'test-reports/autokernel-4p4d.sh').is_file())
            self.assertNotIn('import hashlib', detail)
            self.assertIn('27.9944', detail)
            for marker in ('1171.816', '14/256', 'Max-ITL P99', '4096/4096', 'va67-csv', 'strict_event_pct', 'strict_runner_pct', '0.30.0.post2.dev832+ge5bdf4314', '0.390625%', '93 号机', '99.609375%', '32585.867', '686.751', 'max_itl_p90_ms'):
                self.assertIn(marker, detail)
            self.assertIn('--fixed-1024', (root/'test-reports/autokernel-4p4d.sh').read_text())
            self.assertNotIn('noindex', detail)
            self.assertEqual(detail.split('id="ak67"')[1].split('</tbody>')[0].count('<tr><td>'), 8)
            self.assertIn('id="ak67-csv"', detail)
            self.assertNotIn('SIGABRT', detail)
            self.assertEqual([p[0] for p in benchmarks.AK67], [1,16,32,5,10,13,16,16])
            self.assertEqual(benchmarks.AK67[0][-1]*256/100, 255)
            script = (root/'test-reports/autokernel-4p4d.sh').read_text()
            self.assertIn('"$info:$info:ro"', script)
            self.assertIn('bench fixed-13888-128 --mode offline --concurrency 16', script)
            redirect = (root/(benchmarks.LEGACY[1:]+'.html')).read_text()
            self.assertIn(url, redirect)
            self.assertIn('location.hash', redirect)
            self.assertNotIn('ak-lab', redirect)
            pages = [i['url'] for i in searchindex._page_items({})]
            self.assertIn(url, pages)
            self.assertNotIn(benchmarks.LEGACY, pages)

    def test_event_gap_slo(self):
        self.assertEqual(len(benchmarks.VA67), len(benchmarks.AK67))
        for i, counts in [(4,[256,1,1,1,0,0,6,1]), (5,[256,12,7,6,2,0,53,6])]:
            self.assertEqual([r[i]*256/100 for r in benchmarks.VA67], counts)
        self.assertEqual([r[7] for r in benchmarks.VA67 if r[6]], [106,209,246])
