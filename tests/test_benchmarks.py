import json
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
            for marker in ('architecture', 'ak-sequence', 'ak-steps', 'memory', 'deployment', 'ak-commands', 'image', 'offline', 'online', 'fixed', 'va', 'migration', 'reading', 'progress'):
                self.assertEqual(detail.count('id="'+marker+'"'), 1)
            for marker in ('703.9638','6580.9','557.9','VA 零命中验收 9/9','框架显存占用分析','−5.72','1,048,448 + 128','89.75–90.59','82.117–82.119','91.715–91.717','4.283–4.285','26.95','4.75','ACL 507011','65,520 + 16','891 B/token','ak-window-profile','ais67-c13-52.png','ais-zoom','report-menu','1,144/1,144','9/9'):
                self.assertIn(marker,detail if marker != '9/9' else (root/'test-reports.html').read_text())
            for old in ('扩窗参数、逐档时延','六次单请求验证','D 活跃峰值','3027.4499','734.6698','6.11%','复测中','r371','647.8428','130 / 130','ais67-c13.png','刷新中','93 号机'):
                self.assertNotIn(old,detail)
            for marker in ('5. 性能分析','6. 总结','conclusion','decode-c1','single-request','treespark-check','28,613.950','11,638.144','393.279','271.356','406.223','2.46 倍','1.45 倍'):
                self.assertIn(marker,detail)
            self.assertNotIn('暂缓，待实测',detail)
            self.assertNotIn('ak-lab', detail)
            self.assertGreaterEqual(detail.count('<pre>'), 8)
            latest = detail.split('id="va-latest"')[1].split('</details>')[0]
            for flag in ('--no-enable-prefix-caching', '--max-model-len 1048576', 'VLLM_USE_FASTOKENS=1', 'CANNBOTDSL_CACHE_DIR=', '--port 8000', 'SINGLE_GPU_MEMORY_UTILIZATION=0.90'):
                self.assertIn(flag, latest)
            for flag in ('--enable-scale-out', '--attention-backend', 'r371'):
                self.assertNotIn(flag, latest)
            self.assertEqual(detail.count('<h2 '), 6)
            self.assertIn('class="kb-reading"', detail)
            self.assertIn('AutoKernel 框架技术报告与性能分析', detail)
            self.assertTrue((root/'test-reports/autokernel-4p4d.sh').is_file())
            self.assertNotIn('import hashlib', detail)
            self.assertNotIn('1171.816', detail)
            self.assertLess(detail.index('id="ak-va-current"'),detail.index('id="memory"'))
            self.assertNotIn('<table', detail.split('<section class="c13"')[1].split('</section>')[0])
            self.assertIn('id="ak67" data-view="rate"',detail)
            self.assertEqual(detail.count('data-stat="'), 4)
            self.assertEqual(detail.count('<span data-ms='), 90)
            self.assertIn('--fixed-1024', (root/'test-reports/autokernel-4p4d.sh').read_text())
            self.assertNotIn('noindex', detail)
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
                measured = json.loads((Path(d)/'test-reports/final-comparison-sanitized.json').read_bytes())['cases'][i]['ak']['common']['achieved_out_tok_s']
                for val in (f'{8*npu:.2f}', f'{measured:.2f}', f'−{1-measured/(8*npu):.2%}'):
                    self.assertIn(val, body)
            for val in ('ak-online-check','ak-16k1k-c13','52/52','95.156', f'{52*1024/27.896972:.4f}'):
                self.assertIn(val, body)

    def test_nine_point_metrics(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            benchmarks.build(root)
            cases = json.loads((root/'test-reports/final-comparison-sanitized.json').read_bytes())['cases']
            html = (root/'test-reports/autokernel-4p4d.html').read_text()
            self.assertEqual(len(cases), 9)
            self.assertEqual([c['va']['actual_timing']['peak_inflight'] for c in cases], [1,16,32,108,196,247,16,16,13])
            for i,c in enumerate(cases):
                va, ak = c['va'], c['ak']
                n = [4,64,128,256,256,256,64,64,52][i]
                common = va['native_common']
                self.assertEqual(len(common), 12)
                self.assertEqual(common['Success Requests']['total'], n)
                self.assertEqual(common['Failed Requests']['total'], 0)
                self.assertEqual(common['Total Generated Tokens']['total'], n*(1024 if i==8 else 128))
                self.assertEqual(ak['common']['success'], 52 if i==8 else 256)
                self.assertEqual(len(va['native_detail']),8)
                self.assertEqual(len(ak['derived_detail']),10)
                block = html.split('id="case-'+c['case']+'"')[1].split('</details></div>')[0]
                for row in va['native_detail']:
                    for k in ('Average','Min','Max','Median','P75','P90','P99','N'):
                        self.assertIn('<td>'+row[k]+'</td>',block)
