"""Exercise the deployed CLI without opening a socket or using production data."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest
from unittest.mock import patch

import httpx


class Daily(unittest.TestCase):
    def test_command(self):
        base = Path(__file__).resolve().parents[1]
        unit = (base/'deploy/daimonkey-frontier.service').read_text()
        self.assertIn('ExecStart=__INSTALL_ROOT__/.venv/bin/python -I -B __INSTALL_ROOT__/scripts/frontier_refresh.py', unit)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root/'scripts').mkdir()
            cli = root/'scripts/frontier_refresh.py'
            shutil.copyfile(base/'scripts'/cli.name, cli)
            dest = root/'dist/inference-feed.json'
            calls = []
            def handler(req):
                calls.append(req.url.path)
                self.assertEqual(req.method, 'GET')
                self.assertEqual(req.url.host, 'api.github.com')
                self.assertEqual(req.url.query, b'per_page=5')
                self.assertFalse({'authorization','cookie'} & set(req.headers))
                repo = req.url.path[7:-9]
                raw = json.dumps([dict(id=55, name='Example', tag_name='v3.0',
                    html_url=f'https://github.com/{repo}/releases/tag/v3.0',
                    draft=False, prerelease=False, published_at='2025-01-01T00:00:00Z')]).encode()
                return httpx.Response(200, headers={'x-ratelimit-remaining':'50'},
                                      stream=httpx.ByteStream(raw))
            real = httpx.Client
            def offline(**kwargs):
                self.assertFalse(kwargs['trust_env'])
                self.assertFalse(kwargs['follow_redirects'])
                self.assertEqual(kwargs['timeout'], 9)
                return real(transport=httpx.MockTransport(handler), **kwargs)
            with patch('httpx.Client',offline), patch('sys.argv',[str(cli)]), patch('time.sleep'):
                for i in range(2):
                    log = io.StringIO()
                    with self.assertRaises(SystemExit) as exit_, contextlib.redirect_stdout(log):
                        runpy.run_path(str(cli), run_name='__main__')
                    self.assertEqual(exit_.exception.code,0)
                    self.assertEqual(len(calls),4)
                    if i:
                        self.assertEqual(json.loads(log.getvalue())['requests'],0)
                        self.assertEqual(dest.read_bytes(),before)
                    else:
                        before = dest.read_bytes()
                        self.assertEqual(json.loads(log.getvalue())['added'],4)
            self.assertEqual(calls, [f'/repos/{r}/releases' for r in (
                'vllm-project/vllm','vllm-project/vllm-ascend',
                'sgl-project/sglang','NVIDIA/TensorRT-LLM')])
