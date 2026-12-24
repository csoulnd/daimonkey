"""Explicit public release metadata check. No credentials, retries or article generation."""
import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import tempfile
import time

import httpx

REPOS = ('vllm-project/vllm', 'vllm-project/vllm-ascend',
         'sgl-project/sglang', 'NVIDIA/TensorRT-LLM')
LIMIT = 1024 * 1024
ROOT = Path(__file__).resolve().parents[1]


def get_rows(client, repo, state, now):
    with client.stream('GET', f'https://api.github.com/repos/{repo}/releases?per_page=5',
                       headers={'Accept':'application/vnd.github+json',
                                'User-Agent':'daimonkey-frontier/1', 'Accept-Encoding':'identity'}) as resp:
        state['http'] = resp.status_code
        left = state['remaining'] = int(resp.headers.get('x-ratelimit-remaining', '-1'))
        if resp.status_code != 200:
            raise ValueError('http')
        if left < 36:
            raise ValueError('quota')
        if resp.headers.get('content-encoding', 'identity').lower() != 'identity':
            raise ValueError('encoding')
        buf = bytearray()
        for chunk in resp.iter_bytes(16384):
            if len(buf)+len(chunk)>LIMIT:
                raise ValueError('size')
            buf.extend(chunk)
        rows = json.loads(buf)
    if not isinstance(rows,list) or not 1 <= len(rows) <= 5:
        raise ValueError('empty')
    out = {}
    for row in rows:
        tag = row['tag_name']
        when = datetime.fromisoformat(row['published_at'])
        url = f'https://github.com/{repo}/releases/tag/{tag}'
        if (type(row['id']) is not int or row['id']<=0 or type(row['prerelease']) is not bool
                or row['draft'] is not False or row['html_url'] != url or not when.tzinfo
                or when > datetime.fromisoformat(now) or not re.fullmatch(r'[a-zA-Z0-9][-a-zA-Z0-9._+]{0,90}',tag)):
            raise ValueError('schema')
        title = ' '.join((row.get('name') or tag).split())
        if re.match(r'^(ci|docs?|build|deps|dependencies)\b', title, re.I):
            continue
        status = ('RC' if re.search(r'rc\d+',tag,re.I) else '预发布') if row['prerelease'] else '正式发布'
        key = f"{repo}:{row['id']}"
        out[key] = dict(id=key, repo=repo, title=title[:160], tag=tag, url=url,
                        date=when.astimezone(timezone.utc).date().isoformat(),
                        published=when.isoformat(), status=status)
    if not out:
        raise ValueError('empty')
    return list(out.values())


def refresh(client, dest, now, dry, pause=0):
    old = json.loads(dest.read_text()) if dest.exists() else {}
    if not dry and old.get('checked_at','')[:10] >= now[:10]:
        raise ValueError('already checked today')
    states, rows = {}, []
    ok = True
    for repo in REPOS:
        state = states[repo] = {'last_ok':old.get('sources',{}).get(repo,{}).get('last_ok')}
        try:
            rows.extend(get_rows(client,repo,state,now))
            state['last_ok'] = now
        except (ValueError, KeyError, TypeError, AttributeError, httpx.HTTPError) as exc:
            state['error'] = str(exc) if type(exc) is ValueError and str(exc) in {
                'http','quota','schema','size','empty','encoding'} else type(exc).__name__
            ok = False
            break
        if repo != REPOS[-1] and pause:
            time.sleep(pause)
    prior = old.get('items',[])
    if ok:
        rows.sort(key=lambda x:x['published'],reverse=True)
        # A repository is one release topic; keep at most three per topic.
        items = [x for r in REPOS for x in [i for i in rows if i['repo']==r][:3]]
        items.sort(key=lambda x:x['published'],reverse=True)
    else:
        items = prior
    for repo in REPOS:
        states.setdefault(repo,dict(error='skipped',last_ok=old.get('sources',{}).get(repo,{}).get('last_ok')))
    result = dict(checked_at=now, ok=ok, sources=states, items=items,
                  changed_at=now if items!=prior else old.get('changed_at'),
                  added=len({i['id'] for i in items}-{i['id'] for i in prior}) if ok else None)
    if not dry:
        with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as tmp:
            path = Path(tmp.name)
            try:
                tmp.write(json.dumps(result,ensure_ascii=False).encode())
                tmp.flush()
                os.fsync(tmp.fileno())
                path.chmod(0o644)
                os.replace(path,dest)
            finally:
                path.unlink(missing_ok=True)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dry-run',action='store_true')
    args = parser.parse_args()
    dest = ROOT/'dist/inference-feed.json'
    dest.parent.mkdir(exist_ok=True)
    (ROOT/'data').mkdir(exist_ok=True)
    with open(ROOT/'data'/'frontier-check.lock','a+') as lock, httpx.Client(
            trust_env=False,follow_redirects=False,timeout=9) as client:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        now = datetime.now(timezone.utc).isoformat(timespec='seconds')
        lock.seek(0)
        if lock.read().strip() >= now[:10] or (dest.exists() and json.loads(dest.read_text())["checked_at"][:10] >= now[:10]):
            print(json.dumps(dict(status='daily-budget-used', at=now, requests=0)))
            raise SystemExit(0)
        lock.seek(0)
        lock.truncate()
        lock.write(now[:10])
        lock.flush()
        os.fsync(lock.fileno())
        data = refresh(client,dest,now,args.dry_run,pause=1)
        summary = {k:v for k,v in data.items() if k!='items'}
        summary['attempts'] = sum(s.get('error') != 'skipped' for s in data['sources'].values())
        summary['dry_run'] = args.dry_run
        print(json.dumps(summary))
        raise SystemExit(0 if data['ok'] else 1)
