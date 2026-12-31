from html import unescape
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
            self.assertEqual(urls.count(url),1)
            html = (root/(url[1:]+'.html')).read_text()
            self.assertEqual(html.count('class="va-grid'),3)
            self.assertEqual(html.count('id="ais-zoom"'),1)
            self.assertNotRegex(html, r'/home/[a-z]\d{6}|\b(?:\d{1,3}\.){3}\d{1,3}\b|\d+号机')
            self.assertEqual(html.split('<h2 id="profiling">')[0].count('class="env-copy"'),6)
            for verb in ('pull','run'):
                self.assertEqual(html.split('<h2 id="profiling">')[0].count('docker '+verb+' '),2)
            for opt in ('实测使用 256g','--shm-size 512G','/model:ro','IMAGE_ID=$1','NAME=$2'):
                self.assertIn(opt,html)
            for i, sku in enumerate(('950pr','950dt'),1):
                path = url + '-' + sku
                self.assertNotIn(path, urls)
                self.assertNotIn(path, (root/'test-reports.html').read_text())
                legacy = (root/(path[1:]+'.html')).read_text()
                self.assertIn('location.replace', legacy)
                self.assertIn(url+'#'+sku, legacy)
                self.assertIn(f'{i}.1 实验环境及说明', html)
                self.assertIn(f'{i}.2 实验结果', html)
            pr, page = html.split('<h2 id="950dt">')
            page, profile = page.split('<h2 id="profiling">')
            page, pending = page.split('<h2 id="dt-b">')
            self.assertEqual(pending.count('<th scope="col">'),13)
            self.assertNotIn('class="row-open"',pending)
            self.assertIn('DT-B 待测试',pending)
            profile, history = profile.split('<h2 id="history">')
            for name in ('prefill','mixed','decode','interval','pp2','plan'):
                self.assertIn('href="#profile-'+name+'"',html)
                self.assertIn('id="profile-'+name+'"',profile)
            self.assertEqual(profile.count('class="env-copy"'),3)
            self.assertEqual(profile.count("docker run "),1)
            self.assertEqual(profile.count('<figure>'),3)
            self.assertEqual(profile.count('<table>'),9)
            for metric in ('198.60','88.1%','190.817','98.7%','110.29','48.55','46.47%','98.46%','3,573.86','2,066.57','42.18%','46.71%','50.20%','61.24','89.57%','3,583.77','13,184','39,552','−23.60%','−26.61%','VLLM_PP_LAYER_PARTITION=20,20'):
                self.assertIn(metric,profile)
            self.assertEqual(pr.count('class="row-open"'),12)
            for chapter, conclusion in [(pr,'推荐 2,048'), (page,'单卡输出为整机输出')]:
                self.assertLess(chapter.index('class="va-grid'),chapter.index(conclusion))
                self.assertEqual(chapter.count('class="env-step"'),3)
                self.assertNotIn('<!-- recommended-',chapter)
                cmd = chapter.split('复制启动命令')[1].split('<pre><code>')[1].split('</code>')[0]
                self.assertIn('vllm serve',cmd)
                self.assertEqual(unescape(chapter).count(unescape(cmd)),2)
                self.assertEqual(chapter.count('class="service"'),2 if chapter==pr else 1)
                self.assertEqual(chapter.count('>输入吞吐<'),1)
                self.assertNotIn('<th>每步预算',chapter)
            self.assertNotIn('vstat',html)
            for value in ['3996.41','3161.57']:
                self.assertNotIn(value,pr)
            for value in ['3544.64','3186.86','40.599','46.478']:
                self.assertIn(value,pr)
            for chapter, maximum, misses in [(pr,'3801.15',1),(page,'2480.37',0)]:
                self.assertEqual(chapter.count('class="flag pick"'),1)
                self.assertEqual(chapter.count('class="flag best"'),1)
                self.assertIn(maximum+'<small class="flag best"',chapter)
                self.assertEqual(chapter.count('class="flag over"'),misses)
            figs = list((root/'test-reports/va-prefix').glob('*.svg'))
            self.assertEqual(len(figs),17)
            for f in figs:
                self.assertIn('非原生截图', ''.join(ElementTree.parse(f).getroot().itertext()))
                self.assertIn(f.name, pr+history if f.name.startswith('950pr') else page)
            self.assertEqual(pr.count('class="pr-result"'), 12)
            self.assertEqual(pr.count('--gpu-memory-utilization 0.86'), 3)
            self.assertEqual(pr.count('--max-num-batched-tokens 2048'), 2)
            self.assertEqual((pr+history).count('/final-aggregate.json'), 14)
            self.assertEqual(pr.count('根据原始数据还原'), 12)
            self.assertIn('c128-chunk2048-r01/run.sh', history)
            for chapter,n in [(pr,12),(page,4)]:
                for excluded in ('时延分布','延迟分布','早期复测索引','混部优化方向与验证计划','原始数据索引'):
                    self.assertNotIn(excluded,chapter)
                for marker in ('class="row-open"', 'class="ais-view"', '复制测试命令','<summary>数据索引</summary>'):
                    self.assertEqual(chapter.count(marker),n)
                for item in chapter.split('class="service"')[1:]:
                    command=item.split('</pre>')[0]
                    for flag in ('--linear-backend deep_gemm','--sparse-indexer-topk-backend deep_select','deep_gemm_mega_moe'):
                        self.assertIn(flag,command)
            self.assertEqual(page.count('原生截图 · 正式轮终端回放'),1)
            self.assertNotIn('baseline.png',page)
            self.assertNotIn('1633.93',page)
            for key in ('combined.png','1833.88','29.988','92.22 / 96','full-ops-r04/outputs/20261229_163215','system-metrics.jsonl','occupancy-summary.json',*(f'cc-sweep-20261229/c{c}-rr0/' for c in (64,80,96))):
                self.assertIn(key,page)
            self.assertEqual(page.count('--request_rate 0.95'),1)
            self.assertEqual(page.count('--request_rate 0 '),3)
            self.assertEqual(page.count('根据原始数据还原'),3)
            self.assertEqual(history.count('.png"'),7)
            for key in ('cases.json','baseline.png','baseline-r04/outputs/20261229_164554','log/services/cc-sweep-20261229/server.log','results.log','archive-copy'):
                self.assertIn(key,history)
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
