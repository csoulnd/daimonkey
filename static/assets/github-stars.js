/* A separate, complete edition. Legacy scores and histories stay untouched. */
(async () => {
  "use strict";
  const root = document.querySelector("#github-stars");
  if (!root) return;
  const card = root.closest(".pv-channel");
  const api = "/api/v1/github-stars.json";
  const node = (tag, text, href) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (href) el.href = href;
    return el;
  };
  const fmt = val => val.slice(0,16).replace("T"," ");
  const stars = row => row.stars.toLocaleString("en-US");
  try {
    const r = await fetch(api, {cache:"no-cache", credentials:"omit", redirect:"error"});
    if (!r.ok) throw Error();
    const {check, snapshot} = await r.json();
    const groups = [["core","核心产品",14],["eco","生态项目",21]];
    if (!snapshot || snapshot.rows.length!==35 ||
        new Set(snapshot.rows.map(x=>x.repo.toLowerCase())).size!==35 ||
        snapshot.rows.some(x=>!Number.isSafeInteger(x.stars)||x.stars<0||!/^[\w.-]+\/[\w.-]+$/.test(x.repo)))
      throw Error();
    const parts = groups.map(([g,name,n])=>{
      const rows=snapshot.rows.filter(x=>x.group===g);
      if(rows.length!==n || rows.some((x,i)=>i && rows[i-1].stars<x.stars)) throw Error();
      return {g,name,rows};
    });
    const day=snapshot.end.slice(0,10);
    if(card){
      const list = node("ol");
      for(const row of parts[0].rows.slice(0,3)){
        const li=node("li"),link=node("a",null,"/dir/harness#github-stars");
        link.append(node("span",row.name),node("b",stars(row)));
        li.append(link);list.append(li);
      }
      card.querySelector("ol").replaceWith(list);
      card.querySelector(".pv-rule").replaceChildren(node("b","核心 · GitHub Stars · "+day),node("span","14 库"));
      card.querySelector(".pv-more").href="/dir/harness#github-stars";
      root.textContent=check.reason?"最近检查未完成，保留上次完整快照。":"";
      return;
    }
    const detail = document.createDocumentFragment();
    detail.append(node("h2","GitHub Stars · "+day));
    const status=node("p","采集 "+fmt(snapshot.start)+" 至 "+fmt(snapshot.end)+" UTC。最近检查 "+
      fmt(check.checked_at)+" UTC · "+check.received+"/"+check.expected+
      (check.reason?"，检查未完成，保留上次完整快照。":"，完整。"));
    status.className="dim";detail.append(status);
    const desc=node("p","仅比较已配置公开仓库的累计 Stars，同值按仓库名排列。无仓库产品、下载量和历史评分另见下方旧榜。");
    desc.append(" ",node("a","逐库时间与数据 ↗",api));detail.append(desc);
    const grid=node("div");grid.className="gh-grid";
    for (const {g,name,rows} of parts) {
      if(root.dataset.group!=="both" && root.dataset.group!==g)continue;
      const box=node("section");
      box.append(node("h3",name+" · "+rows.length+" 个仓库"));
      const line=(row,i)=>{
        const a=node("a",null,"https://github.com/"+row.repo);
        a.append(node("small",i+1),node("span",row.repo),node("b",stars(row)));
        a.title=row.name+" · "+row.observed_at;
        return a;
      };
      rows.slice(0,5).forEach((x,i)=>box.append(line(x,i)));
      const rest=node("details");rest.append(node("summary","其余 "+(rows.length-5)+" 个仓库"));
      rows.slice(5).forEach((x,i)=>rest.append(line(x,i+5)));
      box.append(rest);grid.append(box);
    }
    detail.append(grid);
    root.replaceChildren(detail);
  } catch {
    root.textContent="GitHub 独立快照暂不可用，仍可查阅原榜。";
  }
})();
