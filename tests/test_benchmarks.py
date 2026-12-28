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
            for marker in ('topology', 'deploy', 'workload', 'run', 'bench', 'jit', 'ak-gaps', 'ak67-csv', 'summary', 'limits', 'metrics', 'hardware'):
                self.assertIn('id="'+marker+'"', detail)
            for marker in ('architecture', 'memory', 'deployment', 'ak-commands', 'image', 'offline', 'online', 'fixed', 'va', 'migration', 'reading', 'progress'):
                self.assertEqual(detail.count('id="'+marker+'"'), 1)
            for marker in ('deepseek-v41-flash#v41-flow', '四路残差与 mHC', '10.240949', '9.457 s（96%）', '47,066', '244,784', '39.43', '78.66', '89.72–90.47', '17,408', '7.74×', 'DP8', 'e5bdf4314', 'deepseek-v41-flash#3-模型结构细节'):
                self.assertIn(marker, detail)
            self.assertLess(detail.index('id="bench"'), detail.index('id="migration"'))
            self.assertNotIn('93 号机', detail)
            self.assertLess(detail.index('id="va-new-16k1k-c13"'), detail.index('id="old-cases"'))
            for value in ('647.8428','130 / 130','5148.5','55.2312','ais-zoom','report-menu'):
                self.assertIn(value, detail)
            for ext in ('png','csv'):
                self.assertTrue((root/'test-reports'/('ais67-c13.'+ext)).is_file())
            self.assertEqual(detail.count('>刷新中</td>'), 6)
            self.assertIn('734.6698',detail)
            self.assertIn('269.2962',detail)
            self.assertIn('104.6950',detail)
            self.assertIn('ais67-c13-52.png',detail)
            self.assertNotIn('ak-lab', detail)
            self.assertEqual(detail.count('<pre>'), 13)
            latest = detail.split('id="va-latest"')[1].split('</details>')[0]
            for flag in ('--enable-prefix-caching', '--max-model-len 1048576', 'VLLM_USE_FASTOKENS=1', 'CANNBOTDSL_CACHE_DIR=', '--port 8000', 'SINGLE_GPU_MEMORY_UTILIZATION=0.90'):
                self.assertIn(flag, latest)
            for flag in ('--enable-scale-out', '--attention-backend', 'r371'):
                self.assertNotIn(flag, latest)
            self.assertEqual(detail.count('<h2 '), 5)
            self.assertIn('class="kb-reading"', detail)
            self.assertIn('AutoKernel 框架技术报告与性能分析', detail)
            self.assertTrue((root/'test-reports/autokernel-4p4d.sh').is_file())
            self.assertNotIn('import hashlib', detail)
            self.assertNotIn('1171.816', detail)
            self.assertEqual(detail.count('data-stat="'), 4)
            self.assertEqual(detail.count('<td data-ms>'), 32)
            self.assertEqual(detail.count('ttft_mean_ms,ttft50_ms,ttft99_ms,tpot_mean_ms,tpot50_ms,tpot99_ms'), 2)
            for marker in ('192×1024 + 64×13888', 'Engine emit', 'HTTP SSE', '4096/4096', 'va67-csv', 'strict_event_pct', 'strict_runner_pct', '0.30.0.post2.dev832+ge5bdf4314', '0.390625%', '99.609375%', '32585.867', '686.751'):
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

    def test_ak_online_and_c13(self):
        with tempfile.TemporaryDirectory() as d:
            benchmarks.build(Path(d))
            body = (Path(d)/'test-reports/autokernel-4p4d.html').read_text()
            for i, npu in [(4,1250.43839325977/8),(5,1612.36738557521/8)]:
                measured = benchmarks.AK67[i][1]
                for val in (f'{8*npu:.2f}', f'{measured:.2f}', f'−{1-measured/(8*npu):.2%}'):
                    self.assertIn(val, body)
            for val in ('ak-online-check','ak-16k1k-c13','52/52','95.156','95.126', f'{52*1024/27.896972:.4f}'):
                self.assertIn(val, body)
            self.assertNotIn('没有对应 AK 数据',body)

    def test_event_gap_slo(self):
        self.assertEqual(len(benchmarks.VA67), len(benchmarks.AK67))
        for i, counts in [(4,[256,1,1,1,0,0,6,1]), (5,[256,12,7,6,2,0,53,6])]:
            self.assertEqual([r[i]*256/100 for r in benchmarks.VA67], counts)
        self.assertEqual([r[7] for r in benchmarks.VA67 if r[6]], [106,209,246])
