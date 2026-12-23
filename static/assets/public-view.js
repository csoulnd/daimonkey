(() => {
  "use strict";
  const $ = (s, root=document) => root.querySelector(s);
  const get = async url => {
    const r = await fetch(url,{credentials:"omit",cache:"no-cache",redirect:"error"});
    if(!r.ok) throw new Error("unavailable");
    return r;
  };
  const read = async url => new DOMParser().parseFromString(await (await get(url)).text(),"text/html");
  const text = (s,root) => $(s,root)?.textContent.trim() || "";
  const check = $("[data-check]");
  if(check) read("/dir/news-status.html").then(doc=>{
    const when = text("main p",doc).match(/\d{4}-\d\d-\d\dT\d\d:\d\d/);
    if(when) check.textContent = "新闻检查 " + when[0].replace("T"," ") + " UTC · " + text("main strong",doc) + " ↗";
  }).catch(()=>{check.textContent="未取得检查状态 · 查看记录 ↗"});
  const home = $("#observatory");
  if(!home)return;
  const ask = $("#portal-assistant");
  ask.addEventListener("click", e=>{
    const pet = $("#asst-pet"), panel = $("#asst-panel");
    if(!document.documentElement.classList.contains("authed") || !pet || !panel)return;
    if(panel.hidden) pet.click();
    if(!panel.hidden){e.preventDefault();$("#asst-input")?.focus()}
  });
  for(const card of home.querySelectorAll("[data-channel]")){
    const key=card.dataset.channel;
    if(!["harness","fm","nv"].includes(key))continue;
    read("/dir/"+key+"/news").then(doc=>{
      const day=text(".news-meta span",doc);
      let headline=text(".news-title",doc);
      if(key==="harness") {
        const match=Array.from(doc.querySelectorAll(".news-item")).find(row=>
          text(".news-meta span",row)===day &&
          /智能体|\b(?:agents?|agentic|mcp|openclaw|claude code|codex)\b/i.test(text(".news-title",row)));
        if(match) headline=text(".news-title",match);
      }
      if(!headline||!day)throw new Error("empty");
      $("time",card).textContent=day;
      $(".pv-news strong",card).textContent=headline;
    }).catch(()=>{$("time",card).textContent+=" · 构建时保存"});
    read("/dir/"+key+"/digest").then(doc=>{
      const week=text(".ai-summary-foot",doc).match(/\d{4}-W\d\d/);
      const phase=text(".ai-summary-body",doc).match(/^(进行中|已结束)/);
      if(week)$(".pv-week span",card).textContent=week[0]+(phase?" · "+phase[0]:"");
    }).catch(()=>{$(".pv-week span",card).textContent+=" · 存档"});
  }
  get("/assets/search-index.json").then(r=>r.json()).then(data=>{
    const news=data.items.filter(i=>i.type==="news");
    const dates=news.map(i=>i.date).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)).sort();
    const last=dates.at(-1);
    if(last)$("#pv-count").textContent="新闻索引共 "+news.length+" 条，其中最新日期 "+last+" 有 "+dates.filter(d=>d===last).length+" 条。按原文日期统计，缺日期时采用收录日。索引最多保留 450 条。";
  }).catch(()=>{});
})();
