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
            self.assertNotIn('ak-lab', detail)
            self.assertEqual(detail.count('<pre>'), 6)
            self.assertTrue((root/'test-reports/autokernel-4p4d.sh').is_file())
            self.assertNotIn('import hashlib', detail)
            self.assertIn('27.9944', detail)
            for marker in ('1171.816', '14/256', 'Max-ITL P99', 'SIGABRT', 'max_itl_p90_ms'):
                self.assertIn(marker, detail)
            self.assertIn('--fixed-1024', (root/'test-reports/autokernel-4p4d.sh').read_text())
            self.assertNotIn('noindex', detail)
            redirect = (root/(benchmarks.LEGACY[1:]+'.html')).read_text()
            self.assertIn(url, redirect)
            self.assertIn('location.hash', redirect)
            self.assertNotIn('ak-lab', redirect)
            pages = [i['url'] for i in searchindex._page_items({})]
            self.assertIn(url, pages)
            self.assertNotIn(benchmarks.LEGACY, pages)
