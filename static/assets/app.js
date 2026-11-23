/* 手动更新按钮 + 榜单视图切换 + 侧栏开合（无框架，原生 JS） */
(function () {
  "use strict";

  /* 刷新图标：更新中/恢复按钮都用 innerHTML 保留图标 */
  var IC_REFRESH = '<svg class="ic" aria-hidden="true"><use href="#i-refresh"/></svg>';

  /* ---- 左侧侧栏：开合 + 记忆 + 当前页高亮 ---- */
  var SIDE_KEY = "side";
  function setSide(open) {
    document.documentElement.classList.toggle("no-side", !open);
    try { localStorage.setItem(SIDE_KEY, open ? "open" : "closed"); } catch (e) { /* 隐私模式 */ }
  }
  var btnClose = document.getElementById("side-close");
  var btnOpen = document.getElementById("side-open");
  if (btnClose) btnClose.addEventListener("click", function () { setSide(false); });
  if (btnOpen) btnOpen.addEventListener("click", function () { setSide(true); });
  var here = location.pathname.replace(/\/+$/, "") || "/";
  document.querySelectorAll(".tree a").forEach(function (a) {
    var dp = a.dataset.path || "";
    var on = dp === here || here.startsWith(dp + "/");
    if (on) a.classList.add("on");
  });

  /* ---- 学习页：全局导航收起，展开状态本地记忆 ---- */
  var siteFold = document.getElementById("site-nav-fold");
  if (siteFold) {
    try {
      if (localStorage.getItem("learn-nav") === "open") siteFold.open = true;
    } catch (e) { /* 隐私模式 */ }
    siteFold.addEventListener("toggle", function () {
      try { localStorage.setItem("learn-nav", siteFold.open ? "open" : "closed"); } catch (e) { /* 隐私模式 */ }
    });
  }

  /* ---- 左侧目录栏滚动位置持久化（跨页跳转不重置回顶部） ---- */
  var sideNav = document.querySelector(".kb-side-nav[data-side-scroll-key]");
  if (sideNav) {
    var scrollKey = "dm-side-scroll:" + sideNav.dataset.sideScrollKey;
    var saveSideScroll = function () {
      try { sessionStorage.setItem(scrollKey, String(Math.round(sideNav.scrollTop))); } catch (e) { /* 隐私模式 */ }
    };
    var restoreSideScroll = function () {
      var saved = null;
      try {
        var raw = sessionStorage.getItem(scrollKey);
        if (raw !== null && raw !== "") {
          var parsed = parseInt(raw, 10);
          if (!isNaN(parsed) && parsed >= 0) saved = parsed;
        }
      } catch (e) { /* 隐私模式 */ }
      if (saved !== null) sideNav.scrollTop = saved;
      var activeLink = sideNav.querySelector("a.on, a[aria-current='page']");
      if (activeLink && sideNav.clientHeight > 0) {
        var navRect = sideNav.getBoundingClientRect();
        var linkRect = activeLink.getBoundingClientRect();
        var outAbove = linkRect.top < navRect.top;
        var outBelow = linkRect.bottom > navRect.bottom;
        if (saved === null || outAbove || outBelow) {
          var targetTop = sideNav.scrollTop + (linkRect.top - navRect.top) - (sideNav.clientHeight - linkRect.height) / 2;
          sideNav.scrollTop = Math.max(0, Math.round(targetTop));
        }
      }
    };
    restoreSideScroll();
    var scrollRaf = 0;
    sideNav.addEventListener("scroll", function () {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(function () {
        scrollRaf = 0;
        saveSideScroll();
      });
    }, { passive: true });
    sideNav.addEventListener("click", function (ev) {
      if (ev.target && ev.target.closest("a")) saveSideScroll();
    });
    window.addEventListener("pagehide", saveSideScroll);
  }

  /* ---- 榜单页视图切换 ---- */
  document.querySelectorAll(".view-toggle .tg").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".view-toggle .tg").forEach(function (b) {
        b.classList.remove("active");
      });
      btn.classList.add("active");
      var heat = document.getElementById("tbl-heat");
      var mom = document.getElementById("tbl-mom");
      if (!heat || !mom) return;
      heat.classList.toggle("hidden", btn.dataset.view !== "heat");
      mom.classList.toggle("hidden", btn.dataset.view !== "mom");
    });
  });

  /* ---- 主题切换（明/暗，记忆 + 跟随系统初始值已在 base.html 预设） ---- */
  var btnTheme = document.getElementById("btn-theme");
  if (btnTheme) {
    btnTheme.addEventListener("click", function () {
      var root = document.documentElement;
      var toLight = root.dataset.theme !== "light";
      if (toLight) root.dataset.theme = "light";
      else delete root.dataset.theme;
      try { localStorage.setItem("theme", toLight ? "light" : "dark"); } catch (e) { }
    });
  }

  /* ---- 数据过期横幅：关闭后按「最后采集时间」记住，本次数据不再打扰 ---- */
  var btnStaleClose = document.getElementById("stale-close");
  if (btnStaleClose) {
    btnStaleClose.addEventListener("click", function () {
      var banner = document.getElementById("stale-banner");
      document.documentElement.classList.add("stale-dismissed");
      try {
        var staleAt = banner && banner.getAttribute("data-stale-at");
        if (staleAt) localStorage.setItem("dm-stale-dismissed", staleAt);
      } catch (e) { /* 隐私模式 */ }
    });
  }

  /* ---- 手动更新（POST /api/v1/update + 轮询状态，成功后刷新页面）---- */
  // 清除旧令牌；更新按钮与智能助手共用登录态（Cookie 7 天），
  // 未登录时才弹密码框，输入的密码同时用于建立会话。
  try {
    sessionStorage.removeItem("utoken");
    var oldUrl = new URL(location.href);
    oldUrl.searchParams.delete("utoken");
    history.replaceState(null, "", oldUrl.pathname + oldUrl.search + oldUrl.hash);
  } catch (e) { /* 隐私模式等场景忽略 */ }

  function askPassword() {
    return new Promise(function (resolve) {
      var dialog = document.createElement("dialog");
      dialog.setAttribute("aria-label", "输入账号密码");
      dialog.className = "pwd-dialog";
      dialog.innerHTML = '<form><h3 style="margin-top:0">需要权限</h3>'
        + '<label>用户名<input type="text" name="username" required maxlength="32" autocomplete="username" style="display:block;margin:12px 0;padding:10px;font-size:16px"></label>'
        + '<label>密码<input type="password" name="password" required autocomplete="current-password" style="display:block;margin:12px 0;padding:10px;font-size:16px"></label>'
        + '<div style="display:flex;gap:12px;justify-content:flex-end"><button type="button">取消</button><button type="submit">确定</button></div></form>';
      document.body.appendChild(dialog);
      var finished = false;
      function finish(value) {
        if (finished) return;
        finished = true;
        dialog.close();
        dialog.remove();
        resolve(value);
      }
      dialog.querySelector("form").addEventListener("submit", function (e) {
        e.preventDefault();
        finish({
          username: dialog.querySelector('input[name="username"]').value.trim(),
          password: dialog.querySelector('input[name="password"]').value
        });
      });
      dialog.querySelector('button[type="button"]').addEventListener("click", function () { finish(null); });
      dialog.addEventListener("cancel", function (e) { e.preventDefault(); finish(null); });
      dialog.showModal();
      dialog.querySelector('input[name="username"]').focus();
    });
  }

  /* 用账号建立助手会话（一次登录，本浏览器获得完全权限） */
  function establishSession(credentials) {
    return fetch("/api/v1/assistant/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials)
    }).then(function (r) {
      if (r.ok) {
        try {
          localStorage.setItem("authed", "1");
          if (credentials && credentials.username)
            localStorage.setItem("authuser", credentials.username);
        } catch (e) { /* 忽略 */ }
      }
      return r.ok;
    }).catch(function () { return false; });
  }

  function sessionAuthed() {
    return fetch("/api/v1/assistant/session", { credentials: "same-origin" })
      .then(function (r) { return r.json(); })
      .then(function (s) { return !!s.authed; })
      .catch(function () { return false; });
  }

  function poll(btn, orig) {
    var ticks = 0;
    var timer = setInterval(function () {
      if (++ticks > 360) {   // ~15 分钟仍 running:放弃轮询,提示人工查看
        clearInterval(timer);
        btn.disabled = false;
        btn.innerHTML = orig;
        alert("更新耗时异常(超过15分钟仍在运行)。\n可查看 data/logs/ 下最新日志,或刷新页面查看状态。");
        return;
      }
      fetch("/api/v1/update/status", { cache: "no-store" })
        .then(function (r) { return r.json(); })
        .then(function (s) {
          if (s.state === "running") {
            btn.innerHTML = IC_REFRESH + " 更新中…";
            return;
          }
          clearInterval(timer);
          if (s.state === "success" || s.state === "partial") {
            location.reload();
          } else {
            btn.disabled = false;
            btn.innerHTML = orig;
            var detail = s.build_error || s.error;
            alert("更新结束：" + s.state + (detail ? "\n" + detail : "\n详见 data/logs/"));
          }
        })
        .catch(function () { /* 瞬时网络问题，下个周期重试 */ });
    }, 2500);
  }

  function trigger(btn, endpoint) {
    var orig = btn.innerHTML;
    fetch(endpoint, { method: "POST", credentials: "same-origin" })
      .then(function (res) {
        if (res.status === 401) {
          btn.disabled = false;
          alert("未登录或登录已过期，请重新点击并输入账号密码。");
          return;
        }
        if (!res.ok && res.status !== 409) throw new Error("HTTP " + res.status);
        btn.disabled = true;
        poll(btn, orig);
      })
      .catch(function () {
        btn.disabled = false;
        alert("更新接口不可用。\n\n请先启动本地服务：python3 scripts/serve.py\n"
              + "或在项目目录手动执行：python3 -m collector --update，完成后刷新页面。");
      });
  }

  function bindUpdate(btn, endpoint) {
    btn.addEventListener("click", function () {
      btn.disabled = true;  // 异步链全程防重复点击
      var restore = function () { btn.disabled = false; };
      fetch("/api/v1/update/status", { cache: "no-store" })
        .then(function (r) { return r.json(); })
        .then(function (st) {
          if (st.state === "running") {
            poll(btn, btn.innerHTML);
            return;
          }
          sessionAuthed().then(function (authed) {
            if (authed) { trigger(btn, endpoint); return; }
            askPassword().then(function (credentials) {
              if (!credentials || !credentials.password) { restore(); return; }
              establishSession(credentials).then(function (ok) {
                if (ok) { trigger(btn, endpoint); } else { restore(); }
              });
            });
          });
        })
        .catch(function () {
          restore();
          alert("更新接口不可用。\n\n请先启动本地服务：python3 scripts/serve.py\n"
                + "或在项目目录手动执行：python3 -m collector --update，完成后刷新页面。");
        });
    });
  }

  var btnMain = document.getElementById("btn-update");
  if (btnMain) bindUpdate(btnMain, "/api/v1/update");
  var btnNews = document.getElementById("btn-news-update");
  if (btnNews) bindUpdate(btnNews, "/api/v1/update/news");
  var btnKb = document.getElementById("btn-kb-update");
  if (btnKb) bindUpdate(btnKb, "/api/v1/update/knowledge");

  /* ---- 左右侧栏拖拽调整宽度（桌面端；双击恢复默认，持久化至 localStorage） ---- */
  function bindColResizer(handleId, targetSel, cssVar, storageKey, minW, maxW, cls, isRight) {
    var handle = document.getElementById(handleId);
    if (!handle) return;
    handle.addEventListener("dblclick", function () {
      document.documentElement.style.removeProperty(cssVar);
      try { localStorage.removeItem(storageKey); } catch (e) {}
    });
    handle.addEventListener("mousedown", function (ev) {
      if (ev.button === 0) ev.preventDefault();
    });
    handle.addEventListener("pointerdown", function (ev) {
      if (ev.button !== 0) return;
      ev.preventDefault();
      var target = document.querySelector(targetSel);
      if (!target) return;
      var startX = ev.clientX;
      var startW = target.getBoundingClientRect().width;
      document.documentElement.classList.add(cls);
      try { if (handle.setPointerCapture) handle.setPointerCapture(ev.pointerId); } catch (e) {}
      function onMove(e) {
        var dx = e.clientX - startX;
        var next = Math.round(Math.max(minW, Math.min(maxW, isRight ? (startW - dx) : (startW + dx))));
        document.documentElement.style.setProperty(cssVar, next + "px");
      }
      function onUp() {
        document.documentElement.classList.remove(cls);
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        var val = parseInt(document.documentElement.style.getPropertyValue(cssVar), 10);
        if (val >= minW && val <= maxW) {
          try { localStorage.setItem(storageKey, String(val)); } catch (e) {}
        }
      }
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });
  }
  bindColResizer("side-resizer", ".side", "--side-w", "dm-side-w", 180, 420, "is-resizing-side", false);
  bindColResizer("toc-resizer", ".kb-toc", "--toc-w", "dm-toc-w", 160, 380, "is-resizing-toc", true);
})();
