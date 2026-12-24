(() => {
  const root = document.querySelector('.fr');
  const buttons = [...root.querySelectorAll('button[data-tag]')];
  const cards = [...root.querySelectorAll('article')];
  function filter(tag) {
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.tag === tag));
    for (const card of cards) card.hidden = !card.dataset.tags.includes(tag);
    document.getElementById('fr-count').textContent = cards.filter(c => !c.hidden).length + ' 条';
  }
  for (const b of buttons) b.onclick = () => {
    filter(b.dataset.tag);
    if (location.hash.startsWith('#read-')) history.replaceState(null, '', location.pathname);
  };
  function reveal() {
    const card = cards.find(c => '#' + c.id === location.hash);
    if (!card) return;
    if (card.hidden) filter('');
    card.querySelector('details').open = true;
    card.scrollIntoView();
  }
  addEventListener('hashchange', reveal);
  reveal();

  const status = document.getElementById('fr-status');
  const list = document.getElementById('fr-list');
  const checks = document.getElementById('fr-checks');
  const repos = new Set(['vllm-project/vllm','vllm-project/vllm-ascend','sgl-project/sglang','NVIDIA/TensorRT-LLM']);
  const reviewed = new Set([...root.querySelectorAll('#versions a')].map(a => a.href));
  const fmt = x => x ? x.slice(0,19).replace('T',' ') : '暂无';
  fetch('/inference-feed.json', {cache:'no-cache'}).then(r => {
    if (!r.ok) throw Error();
    return r.json();
  }).then(data => {
    const links = document.createDocumentFragment();
    for (const item of data.items) {
      if (!repos.has(item.repo) || !/^[a-z0-9._+-]+$/i.test(item.tag) ||
          item.url !== 'https://github.com/'+item.repo+'/releases/tag/'+item.tag) throw Error();
      if (reviewed.has(item.url)) continue;
      const a = document.createElement('a');
      a.href = item.url;
      a.rel = 'noreferrer';
      const time = document.createElement('time');
      time.textContent = item.date;
      a.append(time, item.repo.split('/')[1]+' · '+item.status+' · '+item.title+' ↗');
      links.append(a);
    }
    for (const key of repos) {
      const s = data.sources[key];
      const p = document.createElement('p');
      p.textContent = key+' · '+(s.error === 'skipped' ? '本轮未检查' : s.error ? '失败 '+s.error : '成功')+
        (s.http ? ' HTTP '+s.http : '')+' · 上次成功 '+fmt(s.last_ok);
      checks.append(p);
    }
    status.textContent = 'UTC · 检查 '+fmt(data.checked_at)+' · 快照变更 '+fmt(data.changed_at)+' · '+
      (data.ok ? '快照新增 '+data.added+' 条 · 去重后待核验 '+links.childElementCount+' 条' : data.changed_at ? '检查未完成，保留上次快照' : '检查未完成，暂无可信快照');
    if (links.childElementCount) list.replaceChildren(links);
    else if (data.ok) list.textContent = '暂无待核验版本。';
  }).catch(() => { status.textContent = '本地快照暂不可用，请以上方人工核验记录为准。'; });
})();
