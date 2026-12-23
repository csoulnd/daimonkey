/* 知识库：分页全文搜索与可见图表懒加载，无第三方网络请求。 */
(function () {
  "use strict";
  var query = document.getElementById("kb-query");
  var group = document.getElementById("kb-group");
  var state = document.getElementById("kb-search-state");
  var results = document.getElementById("kb-results");
  if (query) {
    var params = new URLSearchParams(location.search);
    var pathFilter = params.get("path") || "";
    query.value = params.get("q") || "";
    group.value = params.get("group") || "";
    var generation = 0;
    var controller;
    var more = document.createElement("button");
    more.type = "button";
    more.className = "kb-load-more";
    more.textContent = "加载更多结果";
    more.hidden = true;
    results.after(more);

    function search(append) {
      var current = ++generation;
      if (controller) controller.abort();
      controller = new AbortController();
      var offset = append ? results.children.length : 0;
      var request = new URLSearchParams({ q: query.value.trim(), group: group.value,
        path: pathFilter, offset: String(offset), limit: "40" });
      state.textContent = "正在搜索…";
      more.disabled = true;
      fetch("/api/v1/knowledge/search?" + request, { signal: controller.signal, cache: "no-store" })
        .then(function (r) {
          if (!r.ok) throw {status:r.status};
          return r.json();
        }).then(function (data) {
          if (current !== generation) return;
          if (!append) results.replaceChildren();
          var fragment = document.createDocumentFragment();
          data.results.forEach(function (n) {
            var a = document.createElement("a");
            a.className = "kb-result";
            a.href = n.url;
            var title = document.createElement("span");
            title.className = "kb-result-title";
            title.textContent = n.title;
            var path = document.createElement("span");
            path.className = "dim";
            path.textContent = n.group_name + " · " + n.path;
            a.append(title, path);
            if (n.preview) {
              var preview = document.createElement("span");
              preview.className = "kb-preview";
              preview.textContent = n.preview;
              a.append(preview);
            }
            fragment.append(a);
          });
          results.append(fragment);
          more.hidden = results.children.length >= data.total;
          more.disabled = false;
          state.textContent = (pathFilter ? "当前目录 " + pathFilter + " · " : "") +
            (data.total ? "找到 " + data.total + " 篇文档" : "没有匹配的文档，请换个关键词或分类");
          if (pathFilter) {
            var reset = document.createElement("a");
            reset.href = "/knowledge#kb-search";
            reset.textContent = " · 返回全部文档";
            state.append(reset);
          }
          var url = new URL(location.href);
          if (query.value.trim()) url.searchParams.set("q", query.value.trim()); else url.searchParams.delete("q");
          if (group.value) url.searchParams.set("group", group.value); else url.searchParams.delete("group");
          history.replaceState(null, "", url.pathname + url.search + url.hash);
        }).catch(function (error) {
          if (error.name === "AbortError" || current !== generation) return;
          more.disabled = false;
          more.hidden = true;
          if (error.status === 401 || error.status === 403) {
            results.replaceChildren();
            state.textContent = "登录已失效，请重新登录。";
            return;
          }
          state.textContent = "本次搜索失败，已保留上次结果。";
          var retry = document.createElement("button");
          retry.type = "button";
          retry.textContent = "重试搜索";
          retry.onclick = function () { search(append); };
          state.append(" ", retry);
        });
    }
    var timer;
    query.addEventListener("input", function () {
      ++generation;
      if (controller) controller.abort();
      clearTimeout(timer);
      timer = setTimeout(function () { search(false); }, 250);
    });
    group.addEventListener("change", function () { clearTimeout(timer); search(false); });
    more.addEventListener("click", function () { search(true); });
    if (query.value || group.value || pathFilter) search(false);
  }

  var codes = document.querySelectorAll(".markdown-body pre > code.language-mermaid");
  if (!codes.length) return;
  var libraryPromise;
  var queue = Promise.resolve();

  function library() {
    if (!libraryPromise) libraryPromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "/assets/mermaid-11.12.0.min.js";
      script.async = true;
      script.onload = function () {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark",
          fontFamily: 'system-ui, "Microsoft YaHei", sans-serif', suppressErrorRendering: true });
        resolve(mermaid);
      };
      script.onerror = function () { libraryPromise = null; script.remove(); reject(new Error("图表组件加载失败")); };
      document.head.append(script);
    });
    return libraryPromise;
  }

  function schedule(item) {
    if (item.pending || item.done) return;
    item.pending = true;
    item.button.disabled = true;
    item.button.textContent = "图表加载中…";
    queue = queue.then(function () {
      return new Promise(function (resolve) { setTimeout(resolve, 0); });
    }).then(function () { return library(); }).then(function (engine) {
      return engine.render("kb-diagram-" + item.number, item.code.textContent);
    }).then(function (rendered) {
      item.figure.innerHTML = rendered.svg;
      item.done = true;
    }).catch(function () {
      item.button.textContent = "图表加载失败，点击重试";
      item.button.disabled = false;
    }).finally(function () { item.pending = false; });
  }

  var observer = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) {
        observer.unobserve(entry.target);
        schedule(entry.target.kbDiagram);
      }
    });
  }, { rootMargin: "120px 0px" }) : null;

  codes.forEach(function (code, i) {
    var pre = code.parentElement;
    var figure = document.createElement("div");
    figure.className = "kb-diagram";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "kb-load-more";
    button.textContent = "加载图表";
    figure.append(button);
    var source = document.createElement("details");
    var caption = document.createElement("summary");
    caption.textContent = "查看图表源码";
    source.append(caption);
    pre.before(figure, source);
    source.append(pre);
    var item = { figure: figure, button: button, code: code, number: i, pending: false, done: false };
    figure.kbDiagram = item;
    button.addEventListener("click", function () { schedule(item); });
    if (observer) observer.observe(figure);
  });
})();

/* 手动同步只跟踪当前用户本次提交的任务。 */
(function () {
  "use strict";
  var $ = id => document.getElementById(id);
  var box = $("kb-config"), top = $("btn-kb-update");
  if (!box && !top) return;
  var msg = $("kb-config-msg");
  if (!msg) {
    msg = document.createElement("p");
    msg.className = "dim";
    document.querySelector("main").prepend(msg);
  }
  msg.setAttribute("role","status");
  var field = $("kb-repo-input"), save = $("kb-repo-save"), mine = $("kb-sync-mine");
  var busy = false, ready = !field, saved;
  var repo = "/api/v1/assistant/knowledge-repo";
  function controls() {
    [save, mine, top, field].forEach(el => { if (el) el.disabled = busy || !ready; });
  }
  function retry(label, fn) {
    var b = document.createElement("button");
    b.type="button"; b.textContent=label; b.onclick=fn;
    msg.append(" ",b);
  }
  async function request(url, opts) {
    var controller=new AbortController(), timer=setTimeout(()=>controller.abort(),15000);
    try {
      var r=await fetch(url,{cache:"no-store",credentials:"same-origin",signal:controller.signal,...opts});
      if(!r.ok) throw {status:r.status};
      return await r.json();
    } finally { clearTimeout(timer); }
  }
  function problem(e, text) {
    if(e.status===401 || e.status===403) {
      ready=false;
      msg.textContent="登录已失效。";
      var a=document.createElement("a");a.href="/login";a.textContent="重新登录";msg.append(a);
      return true;
    }
    msg.textContent=text;
    return false;
  }
  async function config() {
    box.hidden=false;
    // Page access is gated server-side. Keep inputs disabled until this account's GET succeeds.
    box.classList.remove("auth-only");
    controls();msg.textContent="正在读取配置…";
    try {
      var d=await request(repo);
      if(!Object.hasOwn(d,"repo")) throw Error();
      saved=field.value=d.repo || "";ready=true;
      msg.textContent=saved?"已配置个人仓库。":"当前使用默认共享库。同步会触发整站构建，可能调用摘要服务。";
    } catch(e) {
      if(!problem(e,"未读取到仓库配置，已暂停保存。"))retry("重新读取",config);
    } finally {controls();}
  }
  if(field){
    field.setAttribute("aria-label","个人知识库仓库地址");
    field.style.minWidth="0";
    field.style.maxWidth="100%";
    if (field.parentElement.classList.contains("kb-config-row")) field.parentElement.style.flexWrap="wrap";
    config();
    save.onclick=async function(){
      if(!ready||busy)return;
      busy=true;controls();msg.textContent="保存中…";
      try{
        var d=await request(repo,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({repo:field.value.trim()})});
        if(!d.ok)throw Error();
        saved=field.value=d.repo||"";
        msg.textContent=saved?"地址已保存，页面在同步成功后更新。":"已切换到默认共享库。";
        if(!saved)retry("重新打开",()=>location.replace("/knowledge"));
      }catch(e){problem(e,e.status===400?"请核对 GitHub 仓库地址。":"未能确认保存结果，请核对配置。");}
      finally{busy=false;controls();}
    };
  }
  async function poll(id, remaining) {
    busy=true;controls();
    try{
      var d=await request("/api/v1/update/status?job="+encodeURIComponent(id));
      if(d.id!==id)throw Error();
      if(d.state==="running"){
        if(remaining>0){msg.textContent="同步中…";setTimeout(()=>poll(id,remaining-1),3000);return;}
        throw Error();
      }
      if(!["success","failed"].includes(d.state))throw Error();
      msg.textContent=(d.state==="success"?"同步完成，正在重新打开。":"同步失败，请检查仓库地址后手动重试。")+
        (d.time?" · "+d.time.replace("T"," ").replace("Z"," UTC"):"");
      if(d.state==="success"){setTimeout(()=>location.reload(),900);return;}
    }catch(e){
      if(!problem(e,e.status===404?"已无法确认该任务，请重新打开知识库核实。":"未能确认进度，任务可能仍在运行。")&&e.status!==404)
        retry("重查进度",()=>poll(id,120));
    }
    busy=false;controls();
  }
  async function sync(event){
    event.preventDefault();event.stopImmediatePropagation();
    if(!ready||busy)return;
    if(field && field.value.trim()!==saved){msg.textContent="地址改动尚未保存。";return;}
    busy=true;controls();msg.textContent="正在请求同步…";
    try{
      var d=await request("/api/v1/update/knowledge",{method:"POST"});
      if(!d.job||d.kind!=="knowledge")throw Error();
      await poll(d.job,120);
    }catch(e){
      problem(e,e.status===409?"已有任务进行中，本次未启动。":"未能确认启动结果，请稍后核实。");
      busy=false;controls();
    }
  }
  [mine,top].forEach(b=>{if(b)b.addEventListener("click",sync,true);});
})();
