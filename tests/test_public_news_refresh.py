"""Synthetic only. No sockets, shared DB or live writes."""
import gzip
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from scripts import news_refresh as n


class TestPublicNews(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        mock = patch.multiple(n, STATE=self.root/'state', DIST=self.root/'dist')
        mock.start()
        self.addCleanup(mock.stop)
        self.batch = dict(checked='2026-12-23T09:13:12Z', failed=[], checks={'x':[200]}, rows=[
            dict(url='https://example.org/x', title='NVIDIA B200 GPU Blackwell', source_key='news_x',
                 source_name='test', summary='<script>no</script>', category='infra', points=None,
                 fetched_at='2026-12-23T08:05:02Z', published_at='2026-12-23T08:05:00Z')])
        self.index = n.encode(dict(items=[dict(type='learn',url='/learn')],counts=dict(learn=1)))
        n.atomic(n.DIST/n.INDEX,self.index)
        self.work = self.root/'run'

    def test_rollback_and_search(self):
        self.batch['rows'].append(dict(self.batch['rows'][0],published_at='2026-12-24T00:00:00Z'))
        m = n.stage(self.work,self.batch)
        self.assertEqual((m['accepted'],m['skipped']), (1,1))
        n.deploy(self.work)
        self.assertEqual(json.loads((n.DIST/n.INDEX).read_bytes())['items'][0], dict(type='learn',url='/learn'))
        path = n.DIST/'dir/nv/news.html'
        self.assertNotIn('<script>no',path.read_text())
        self.assertEqual(gzip.decompress(Path(str(path)+'.gz').read_bytes()),path.read_bytes())
        n.deploy(self.work,True)
        self.assertFalse(path.exists())
        self.assertEqual((n.DIST/n.INDEX).read_bytes(),self.index)

    def test_isolation(self):
        for key in ['reports/index.html', 'dir/../login.html', 'learn/index.html','assets/assistant.js']:
            with self.assertRaises(ValueError):
                n.target(key)
        for changes in [dict(rows=[]),dict(checks={'x':[301]})]:
            with self.assertRaises(ValueError):
                n.stage(self.work,dict(self.batch,**changes))
        self.assertEqual((n.DIST/n.INDEX).read_bytes(),self.index)

    def test_concurrent_change(self):
        n.stage(self.work,self.batch)
        n.atomic(n.DIST/n.INDEX,b'drift')
        with self.assertRaises(ValueError):
            n.deploy(self.work)
        self.assertFalse((n.DIST/'dir/nv/news.html').exists())

    def test_idempotent(self):
        n.stage(self.work,self.batch)
        n.deploy(self.work)
        m = n.stage(self.root/'again',self.batch)
        self.assertEqual(m['channels']['nv']['events'],1)
        self.assertEqual((self.work/'new'/n.INDEX).read_bytes(),(self.root/'again/new'/n.INDEX).read_bytes())

    def test_local_week(self):
        self.assertEqual(n.news.week_key("2026-12-23T09:13:12Z"),"2026-W52")
        self.assertEqual(n.news.week_key("2026-12-27T16:00:00Z"),"2026-W53")
        self.assertEqual(n.news.week_range("2026-W53"),("2026-12-28","2027-01-03"))
        self.assertEqual(n.news.week_key("2027-01-03T15:59:59Z"),"2026-W53")
        self.assertEqual(n.news.week_key("2027-01-03T16:00:00Z"),"2027-W01")

    def test_keep_last_publication(self):
        n.stage(self.work,self.batch)
        n.deploy(self.work)
        old = (n.STATE/'published.json').read_bytes()
        for status,rows,outcome in [(200,self.batch['rows'],'unchanged'),(304,[],'not_modified'),(503,[],'failed')]:
            nxt = dict(self.batch,checked="2026-12-23T12:00:00Z",checks={"x":[status]},rows=rows)
            with patch.object(n,'collect',return_value=nxt),patch.object(n,'deploy',side_effect=AssertionError):
                if status==503:
                    with self.assertRaises(RuntimeError):
                        n.main("daily")
                else:
                    n.main("daily")
            self.assertEqual(json.loads((n.STATE/'last-check.json').read_bytes())['result'],outcome)
            self.assertEqual((n.STATE/'published.json').read_bytes(),old)

    def test_daily_transport_without_network(self):
        # An enabled feed cannot redirect to another host. No retries or site database.
        def fake_fetch(client, url):
            host = n.urllib.parse.urlsplit(url).netloc
            client.status.setdefault(host, []).append(200)
            if host == 'hn.algolia.com':
                return n.httpx.Response(200, json={'hits': []})
            data = '<rss><channel><item><title>NVIDIA B200 GPU</title><link>https://example.org/a</link></item></channel></rss>'
            return n.httpx.Response(200, content=data.encode())

        with patch.object(n.PublicHttp,'fetch',fake_fetch), patch.object(n.db,'conn',side_effect=AssertionError), \
                patch.object(n.db,'DATA_DIR',self.work), patch.object(n.db,'RAW_DIR',self.work/'raw'):
            batch = n.collect(self.work)
            self.assertEqual(len(batch['rows']),1)
            self.assertGreater(len(batch['rows'][0]['sources']),1)
            self.assertEqual(batch['failed'],[])
        client = n.PublicHttp()
        try:
            with self.assertRaises(ValueError):
                client.fetch('https://example.org/redirection')
        finally:
            client._client.close()
