"""Manual public-only GitHub Stars edition. No credentials, redirects, retries or database.

python -m scripts.github_stars collect EMPTY_DIRECTORY
Review EMPTY_DIRECTORY/candidate.json before publish. publish/rollback use the
same directory. Never schedule these operations with the general update job.
"""
import argparse
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
import gzip
import http.client
import json
import os
from pathlib import Path
import re
import tempfile
import time

from collector.config import ROOT, registry

PUBLIC = ROOT / 'dist/api/v1'
NAME = 'github-stars.json'
RESERVE = 5
REPO = re.compile(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+')
GROUPS = {'core': 14, 'eco': 21}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def catalog(root):
    products = {p['slug']: p['repo'] for p in registry()['products'] if p.get('repo')}
    result = []
    for group, count in GROUPS.items():
        board = json.loads((root / f'rankings/harness_{group}.json').read_bytes())
        rows = []
        for item in board['items'] + board['observation']:
            slug = item['slug']
            if slug not in products:
                continue
            seed = products.pop(slug)
            product = json.loads((root / 'products' / (slug + '.json')).read_bytes())['product']
            repo = product['repo']
            require(repo == seed or seed in product['repo_aliases_list'], 'catalog')
            require(REPO.fullmatch(repo) and not {'.', '..'}.intersection(repo.split('/')), 'catalog')
            rows.append(dict(group=group, slug=slug, name=product['name'], repo=repo))
        require(len(rows) == count, 'coverage')
        result.extend(rows)
    require(not products and len({r['repo'].lower() for r in result}) == len(result), 'coverage')
    return result


def now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace('+00:00','Z')


def get(path):
    # Direct public TLS connection. No proxy credentials or .netrc lookup.
    conn = http.client.HTTPSConnection('api.github.com', timeout=14)
    try:
        conn.request('GET', path, headers={'User-Agent':'daimonkey-public-stars/1',
                                           'Accept':'application/vnd.github+json',
                                           'Cache-Control':'no-cache'})
        r = conn.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read(524288)
    finally:
        conn.close()


def collect(entries, fetch=get, sleep=time.sleep):
    check = dict(start=now(), requests=0, received=0, expected=len(entries), remaining=None)
    rows = []
    try:
        for index, entry in enumerate([None] + entries):
            if index:
                sleep(1.2)
            check['requests'] += 1
            status, headers, data = fetch('/repos/' + entry['repo'] if entry else '/rate_limit')
            check['http'] = status
            for field in ('limit','remaining','reset'):
                v = headers.get('x-ratelimit-'+field,'')
                check[field] = int(v) if v.isdecimal() else None
            require(status not in (403, 429) and 'retry-after' not in headers, 'rate')
            require(status == 200, 'http')
            require(check['remaining'] is not None and check['limit'] == 60 and check['reset']
                    and headers.get('x-ratelimit-resource') == 'core', 'headers')
            stamp = parsedate_to_datetime(headers['date'])
            require(abs(time.time()-stamp.timestamp()) < 180, 'age')
            obj = json.loads(data)
            if not index:
                check['initial'] = check['remaining']
                require(obj['resources']['core']['remaining'] == check['remaining'], 'headers')
            require(check['remaining'] >= len(entries)-index+RESERVE, 'budget')
            if not index:
                continue
            require(obj.get('private') is False and obj['full_name'].lower() == entry['repo'].lower(), 'identity')
            stars = obj.get('stargazers_count')
            require(type(stars) is int and stars >= 0, 'metric')
            rows.append(dict(entry, stars=stars, observed_at=stamp.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')))
            check['received'] += 1
    except (OSError, http.client.HTTPException, KeyError, AttributeError, TypeError, ValueError) as exc:
        check['reason'] = str(exc) if str(exc) in ('age','rate','budget','metric','identity','http','headers') else 'unavailable'
        check['checked_at'] = now()
        return dict(check=check, snapshot=None)
    check['checked_at'] = now()
    rows.sort(key=lambda r: (r['group'], -r['stars'], r['repo'].lower()))
    return dict(check=check, snapshot=dict(start=check['start'], end=check['checked_at'], rows=rows))


def read(p):
    return p.read_bytes() if p.exists() else b''


def digest(b):
    return hashlib.sha256(b).hexdigest()


def stage(folder, before, result):
    if before:
        last = json.loads(before)['snapshot']
        if not result['snapshot']:
            result['snapshot'] = last
        elif last:
            require(last['end'] < result['snapshot']['start'], 'non-monotonic snapshot')
    candidate = json.dumps(result, indent=2, ensure_ascii=False).encode()
    (folder/'previous.json').write_bytes(before)
    (folder/'candidate.json').write_bytes(candidate)
    (folder/'hashes').write_text(digest(before)+' '+digest(candidate))


def switch(folder, output, rollback=False):
    import fcntl
    values = [(folder/k).read_bytes() for k in ('previous.json','candidate.json')]
    require(list(map(digest,values)) == (folder/'hashes').read_text().split(), 'changed candidate')
    fd = os.open(output.parent, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        require(read(output) == values[int(rollback)] and not output.is_symlink(), 'newer edition')
        # A full static rebuild may have produced a derived gzip variant.
        variant = output.with_name(output.name + '.gz')
        if variant.exists():
            require(not variant.is_symlink() and gzip.decompress(variant.read_bytes()) == values[int(rollback)], 'unexpected compressed copy')
            variant.unlink()
        data = values[int(not rollback)]
        if not data:
            output.unlink()
        else:
            with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(f.name, 0o644)
            os.replace(f.name, output)
        os.fsync(fd)
    finally:
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['collect','publish','rollback'])
    parser.add_argument('folder', type=Path)
    args = parser.parse_args()
    folder = args.folder.resolve()
    require(not folder.is_relative_to(ROOT/'dist'), 'use a nonpublic staging directory')
    output = PUBLIC / NAME
    if args.action == 'collect':
        entries = catalog(PUBLIC)
        folder.mkdir(mode=0o700)
        before = read(output)
        result = collect(entries)
        stage(folder, before, result)
        print(result['check'])
    else:
        switch(folder, output, args.action == 'rollback')
