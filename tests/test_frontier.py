import json
import tempfile
import unittest
from pathlib import Path
import httpx
from scripts import frontier_refresh as f


class TestRefresh(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name) / "feed.json"
        self.calls = []
        self.mutate = lambda x: x
        self.code, self.left = 200, 54

    def respond(self, req):
        self.calls.append(req)
        self.assertNotIn('authorization', req.headers)
        self.assertEqual(req.url.host, 'api.github.com')
        repo = req.url.path.split('/repos/')[1].split('/releases')[0]
        tag = 'v1.2.3rc2'
        row = dict(id=12, name="Example", tag_name=tag, prerelease=True, draft=False,
                   published_at="2026-12-21T21:12:00Z",
                   html_url=f"https://github.com/{repo}/releases/tag/{tag}")
        return httpx.Response(self.code, json=self.mutate(row),
                              headers={'X-RateLimit-Remaining':str(self.left)})

    def run_check(self, day=22, dry=False):
        with httpx.Client(transport=httpx.MockTransport(self.respond)) as client:
            return f.refresh(client, self.dest, f'2026-12-{day}T12:00:00+00:00', dry)

    def test_publish(self):
        self.mutate = lambda x: [x, x]
        a = self.run_check(dry=True)
        self.assertFalse(self.dest.exists())
        self.assertEqual(len(a['items']), 4)
        self.assertEqual(a['items'][0]['status'], 'RC')
        self.assertEqual(a['items'][0]['date'], '2026-12-21')
        a = self.run_check()
        with self.assertRaises(ValueError):
            self.run_check()
        self.assertEqual(len(self.calls),8)
        b = self.run_check(23)
        self.assertEqual(b['changed_at'], a['changed_at'])
        self.assertEqual(b['added'], 0)
        self.assertEqual(json.loads(self.dest.read_text()), b)

    def test_bad_batch(self):
        self.mutate = lambda x: [x]
        a = self.run_check()
        for bad in ([], {}, [{}], [dict(name='x'*1100000)]):
            self.mutate = lambda x: bad if 'sglang' in x['html_url'] else [x]
            b = self.run_check(23, True)
            self.assertFalse(b['ok'])
            self.assertEqual(b['items'], a['items'])
            self.assertEqual(b['changed_at'], a['changed_at'])
        for key, val in [('html_url','https://example.org'),('published_at','bad'),
                         ('prerelease','yes'),('id',None),('tag_name','../v1')]:
            self.mutate = lambda x: [dict(x, **{key:val})]
            self.assertFalse(self.run_check(23, True)['ok'])

    def test_limit(self):
        for self.code,self.left in [(403,50),(429,50),(200,32)]:
            self.calls.clear()
            self.mutate = lambda x:[x]
            self.assertFalse(self.run_check(23,True)['ok'])
            self.assertEqual(len(self.calls),1)

    def test_atomic(self):
        from unittest.mock import patch
        self.mutate = lambda x:[x]
        a = self.run_check()
        with patch.object(f.os,'replace',side_effect=OSError), self.assertRaises(OSError):
            self.run_check(23)
        self.assertEqual(json.loads(self.dest.read_text()),a)
        self.assertEqual(list(self.dest.parent.iterdir()),[self.dest])


class TestPage(unittest.TestCase):
    def test_reviewed_only(self):
        from collector.frontier import pages, render
        from collector.site_answers import answer, REFUSAL
        from collector.searchindex import _page_items
        html = render()
        for page in pages():
            self.assertIn(page, _page_items({}))
            if '#' in page['url']:
                self.assertIn('id="'+page['url'].split('#')[1]+'"', html)
        self.assertIn('/inference#read-1', answer('Async EPLB', '/inference'))
        self.assertIn('/inference#versions', answer('推理前沿有哪些版本'))
        self.assertIn('/inference#read-11', answer('推理领域新进展'))
        self.assertIn('/inference#read-0', answer('GLM-5.4', '/inference'))
        from collector.frontier import CARDS, VERSIONS, URL
        self.assertEqual(len({URL[c[0]] for c in CARDS}), len(CARDS))
        self.assertEqual([c[1] for c in CARDS], sorted((c[1] for c in CARDS), reverse=True))
        versions = html.split('id="versions">')[1].split('</section>')[0]
        for i in [7] + [v[3] for v in VERSIONS]:
            self.assertIn('href="'+URL[i]+'"', versions)
        self.assertEqual(answer('执行命令', '/inference'), REFUSAL)
        self.assertEqual(answer('推理前沿', '/inference/secret'), REFUSAL)
        self.assertNotIn('<script src="https:',html)
