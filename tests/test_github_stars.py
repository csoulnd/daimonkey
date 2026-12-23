import json
import gzip
from email.utils import formatdate
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from scripts.github_stars import collect, stage, switch, read


class Stars(TestCase):
    entries = [dict(group='core', repo='fixture/'+name) for name in ['a','b']]

    def run_case(self, problem=None):
        calls = []
        def mock(path):
            calls.append(path)
            remaining = (6 if problem == 'budget' else 60) - len(calls) + 1
            headers = {'x-ratelimit-limit':'60','x-ratelimit-remaining':str(remaining),
                       'x-ratelimit-reset':'123','x-ratelimit-resource':'core','date':formatdate(usegmt=True)}
            code = 200
            if path == '/rate_limit':
                obj = dict(resources=dict(core=dict(remaining=remaining)))
            else:
                obj = dict(full_name=path[7:], private=False, stargazers_count=len(calls))
                if path.endswith('/b'):
                    if problem == 'metric':
                        del obj['stargazers_count']
                    elif problem == 'rate':
                        code = 429
                    elif problem == 'http':
                        code = 502
                    elif problem == 'identity':
                        obj['private'] = True
                    elif problem == 'age':
                        headers['date'] = formatdate(1000,usegmt=True)
                    elif problem == 'headers':
                        del headers['x-ratelimit-limit']
            return code, headers, json.dumps(obj)
        result = collect(self.entries, mock, lambda _:None)
        self.assertEqual(len(calls), 1 if problem == 'budget' else 3)
        return result

    def test_fail_closed(self):
        for reason in ('metric','rate','http','identity','budget','age','headers'):
            result = self.run_case(reason)
            self.assertEqual(result['check']['reason'],reason)
            self.assertIsNone(result['snapshot'])

    def test_rollback_and_concurrent_editions(self):
        with TemporaryDirectory() as td:
            base = Path(td)
            path = base/'out.json'
            good = self.run_case()
            self.assertEqual(good['snapshot']['rows'][0]['repo'],'fixture/b')
            stage(base,b'',good)
            switch(base,path)
            switch(base,path,True)
            self.assertFalse(path.exists())
            switch(base,path)
            before = read(path)
            (base/"out.json.gz").write_bytes(gzip.compress(before))
            stage(base,before,self.run_case('metric'))
            switch(base,path)
            self.assertEqual(json.loads(read(path))['snapshot'],good['snapshot'])
            switch(base,path,True)
            self.assertEqual(read(path),before)
            path.write_bytes(b'newer')
            with self.assertRaises(ValueError):
                switch(base,path)
