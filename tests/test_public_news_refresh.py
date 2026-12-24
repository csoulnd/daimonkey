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

    def streamed(self, rss, hn, bad_host=None):
        # Replace only network I/O. Keep iter_bytes, framing, both parsers and publication.
        class Chunks(n.httpx.SyncByteStream):
            def __init__(self, body):
                self.body = body

            def __iter__(self):
                for offset in range(0, len(self.body), 997):
                    yield self.body[offset:offset+997]

        def transport(_, request):
            if request.url.host == bad_host:
                return n.httpx.Response(403)
            body = hn if request.url.host == 'hn.algolia.com' else rss
            return n.httpx.Response(200, stream=Chunks(body))

        with patch.object(n.httpx.HTTPTransport, 'handle_request', transport), \
                patch.object(n.PublicHttp, '_throttle', lambda c, url: setattr(c, 'request_count', c.request_count+1)), \
                patch.object(n.db, 'conn', side_effect=AssertionError), \
                patch.object(n.db, 'DATA_DIR', self.work), patch.object(n.db, 'RAW_DIR', self.work/'raw'):
            n.main('daily')

    rss = (b'<rss><channel>' + b' '*66000 +
           b'<item><title>NVIDIA B200 GPU</title><link>https://example.org/gpu</link></item></channel></rss>')
    hn = b' '*66000 + b'{"hits":[{"objectID":"42","title":"NVIDIA H100 GPU","url":"https://example.org/h100","points":100}]}'

    def check_record(self, expected, added):
        rec = json.loads((n.STATE/'last-check.json').read_bytes())
        self.assertEqual((rec['result'], rec['added']), (expected, added))
        status = (n.DIST/'dir/news-status.html').read_text()
        self.assertIn(f'本次发布新增 {added} 条', status)
        for body in (status, str(rec)):
            self.assertNotIn('secret-marker', body)
            self.assertNotIn('query=', body)
        return rec['diagnostics']

    def test_streamed_rss_hn_and_repeat(self):
        self.streamed(self.rss, self.hn)
        traces = self.check_record('success', 2)
        self.assertTrue(all(t['stage']=='ok' and t['parsed']==1 for t in traces))
        self.assertIn('news_hn', {t['source'] for t in traces})
        old = (n.STATE/'published.json').read_bytes()
        self.assertEqual(len(json.loads(old)['rows']), 2)
        with patch.object(n, 'deploy', side_effect=AssertionError):
            self.streamed(self.rss, self.hn)
        self.check_record('unchanged', 0)
        self.assertEqual((n.STATE/'published.json').read_bytes(), old)

    def test_streamed_partial_and_invalid(self):
        self.streamed(self.rss, b'{"hits": []}', 'www.qbitai.com')
        traces = self.check_record('partial', 1)
        self.assertTrue(any(t.get('status')==403 and t['stage']=='http' for t in traces))
        old = {p:p.read_bytes() for p in (n.STATE/'published.json', n.DIST/n.INDEX, n.DIST/'dir/nv/news.html')}
        for rss, hn in [(b'',b''), (b'<secret-marker>',b'secret-marker'), (b'<rss/>',b'{}')]:
            with self.assertRaises(RuntimeError):
                self.streamed(rss, hn)
            traces = self.check_record('failed', 0)
            self.assertTrue(all(t['stage']=='parse' and t.get('error') for t in traces))
            for path, data in old.items():
                self.assertEqual(path.read_bytes(), data)

    def test_streamed_body_limit(self):
        with patch.object(n.httpx.HTTPTransport, 'handle_request',
                          lambda _, request: n.httpx.Response(200, stream=n.httpx.ByteStream(b'x'*(8*1024**2+1)))):
            client = n.PublicHttp()
            try:
                with self.assertRaisesRegex(ValueError, 'source too large'):
                    client.fetch('https://openai.com/')
            finally:
                client._client.close()
