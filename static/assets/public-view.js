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
  const home = $("#observatory");
  if(check && !home) read("/dir/news-status.html").then(doc=>{
    const when = text("main p",doc).match(/\d{4}-\d\d-\d\dT\d\d:\d\d/);
    if(when) check.textContent = "新闻检查 " + when[0].replace("T"," ") + " UTC · " + text("main strong",doc) + " ↗";
  }).catch(()=>{check.textContent="未取得检查状态 · 查看记录 ↗"});
  if(!home)return;
  const ask = $("#portal-assistant");
  ask.addEventListener("click", e=>{
    const pet = $("#asst-pet"), panel = $("#asst-panel");
    if(!document.documentElement.classList.contains("authed") || !pet || !panel)return;
    if(panel.hidden) pet.click();
    if(!panel.hidden){e.preventDefault();$("#asst-input")?.focus()}
  });
  const cards = home.querySelectorAll("[data-channel]");
  function applySummary(data) {
    if(check) check.textContent = data?.checked && data.state
      ? "新闻检查 " + data.checked.replace("T"," ") + " UTC · " + data.state + " ↗"
      : "未取得检查状态 · 查看记录 ↗";
    for(const card of cards) {
      const item = data?.cards?.[card.dataset.channel];
      const time = $("time",card), week = $(".pv-week span",card);
      if(item?.title && item.date) {
        time.textContent = item.date;
        $(".pv-news strong",card).textContent = item.title;
      } else time.textContent += " · 构建时保存";
      if(item?.week) week.textContent = item.week + (item.phase ? " · " + item.phase : "");
      else week.textContent += " · 存档";
    }
    if(data?.day) $("#pv-count").textContent="新闻索引共 "+data.count+" 条，其中最新日期 "+data.day+" 有 "+data.on_day+" 条。按原文日期统计，缺日期时采用收录日。索引最多保留 450 条。";
  }
  get("/api/v1/home-summary.json").then(r=>r.json()).then(applySummary).catch(()=>applySummary(null));
})();
