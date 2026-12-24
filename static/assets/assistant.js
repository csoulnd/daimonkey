/* 站内问答。会话元数据只在登录后打开面板时加载。 */
(function () {
  "use strict";

  var API = "/api/v1/assistant";
  var SIZE_KEY = "dm-asst-size";
  var AVATAR_KEY = "dm-avatar";
  var FONT_KEY = "asst-font-scale";

  var state = {
    authed: false, user: null, sessionId: null, archived: new Set(),
    running: false, open: false, renameTarget: null, deleteTarget: null,
    /* 头像（平静/开心/生气）与「大窗」前的尺寸 */
    avatar: "monkey", preMax: null, petBound: false
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function on(id, evt, fn, opts) {
    var n = $(id);
    if (n) n.addEventListener(evt, fn, opts);
  }
  function msg(text, isErr) {
    var box = $("asst-msg");
    if (box) {
      box.textContent = text || "";
      box.title = text || "";
      box.className = "asst-msg" + (isErr ? " err" : "");
    }
  }
  function scrollMessages() {
    var box = $("asst-messages");
    if (box) box.scrollTop = box.scrollHeight;
  }

  /* ======================================================================
     头像：三张脸（平静 / 开心 / 生气）选择 + 三处联动 applyAvatar()
     ====================================================================== */
  var AVATARS = ["monkey", "happy", "angry"];
  var AVATAR_LABELS = { monkey: "平静", happy: "开心", angry: "生气" };

  function getAvatar() {
    try {
      var v = localStorage.getItem(AVATAR_KEY);
      if (AVATARS.indexOf(v) >= 0) return v;
    } catch (e) { /* 隐私模式 */ }
    return "monkey";
  }
  function saveAvatar(v) {
    try { localStorage.setItem(AVATAR_KEY, v); } catch (e) { /* 隐私模式 */ }
  }

  /* 宠物 / 面板标题的猴子脸：face=null 时回到当前头像对应的基础脸 */
  var _faceTimer = null;
  function petFace(face) {
    if (_faceTimer) { clearTimeout(_faceTimer); _faceTimer = null; }
    var base = state.avatar === "monkey" ? "#i-monkey" : "#i-monkey-" + state.avatar;
    var href = face ? "#i-monkey-" + face : base;
    ["asst-pet", "asst-panel-title"].forEach(function (id) {
      var wrap = $(id);
      if (!wrap) return;
      var use = wrap.querySelector("use");
      if (use) use.setAttribute("href", href);
      if (face) wrap.setAttribute("data-face", face);
      else wrap.removeAttribute("data-face");
    });
  }
  function petFaceThen(face, ms) {
    petFace(face);
    _faceTimer = setTimeout(function () { petFace(null); _faceTimer = null; }, ms);
  }

  /* 把「当前头像」应用到：顶栏 #i-ava-* + 悬浮宠物 + 面板标题 + 文字标签 */
  function applyAvatar(face) {
    if (AVATARS.indexOf(face) < 0) face = "monkey";
    state.avatar = face;
    var use = document.querySelector("#account-box .avatar use");
    if (use) use.setAttribute("href", "#i-ava-" + face);
    petFace(null);
    var label = $("asst-avatar-face");
    if (label) label.textContent = AVATAR_LABELS[face] || "";
    syncFacePicker(face);
  }

  /* 短促 scale 动画：让「顶栏 + 宠物 + 面板标题」的变化被看见。
     prefers-reduced-motion 由 CSS 媒体查询关掉。 */
  function pulseAvatar() {
    [
      document.querySelector("#account-box .avatar svg"),
      document.querySelector("#asst-pet .pet-icon"),
      document.querySelector("#asst-panel-title .pet-icon")
    ].forEach(function (node) {
      if (!node) return;
      node.classList.remove("avatar-pop");
      void node.getBoundingClientRect();   // 强制回流，保证连续选择时动画可重播
      node.classList.add("avatar-pop");
      node.addEventListener("animationend", function () {
        node.classList.remove("avatar-pop");
      }, { once: true });
    });
  }

  /* 选中一张脸：持久化 + 三处联动 + 动画 + 状态提示；菜单保持打开便于连续试 */
  function selectAvatar(face) {
    if (AVATARS.indexOf(face) < 0) return getAvatar();
    saveAvatar(face);
    applyAvatar(face);
    pulseAvatar();
    msg("表情：" + (AVATAR_LABELS[face] || face));
    return face;
  }

  /* ======================================================================
     登录态（面板内不再有登录表单）
     ====================================================================== */
  /* 需要权限的动作统一包装：未登录连入口都不可见，这里只做防御性拦截 */
  function requireAuth(action) {
    if (!state.authed) return Promise.resolve(null);
    return action();
  }

  function api(path, options) {
    return fetch(API + path, Object.assign({ credentials: "same-origin", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error" },
      options || {})).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        return { ok: r.ok, status: r.status, body: body };
      });
    }).catch(function () {
      // 网络层失败(断网/服务重启):返回统一形状,调用方按非 2xx 处理
      return { ok: false, status: 0, body: {} };
    });
  }

  /* 登出/登录失效后清掉面板里可能残留的上一账号数据（面板已隐藏，双保险） */
  function clearAssistantData() {
    ["asst-session-list", "asst-messages", "asst-usage"]
      .forEach(function (id) {
        var n = $(id);
        if (n) n.textContent = "";
      });
    selectGeneration++;
    listGeneration++;
    $("asst-input").value = "";
    $("asst-rename-input").value = "";
    hideInlineRows();
    msg("");
  }

  function showUser(name) {
    state.authed = !!name;
    state.user = name || null;
    if (!name) clearAssistantData();
    var label = $("asst-account-name");
    if (label) {
      label.textContent = name || "";
      label.hidden = !name;
    }
    renderAccount(name);
    applyAvatar(getAvatar());
    // 工作台入口显隐:localStorage 记录 + html.authed 类,
    // head 预载脚本在首帧前挂类,已登录刷新不再闪烁;探针失败自动摘除。
    // 悬浮宠物 #asst-pet 由 CSS 依据 html.authed 显隐；这里同步绑定/解绑入口。
    document.documentElement.classList.toggle("authed", !!name);
    setEntryEnabled(!!name);
    try {
      if (name) {
        localStorage.setItem("authed", "1");
        localStorage.setItem("authuser", name);
      } else {
        localStorage.removeItem("authed");
        localStorage.removeItem("authuser");
      }
    } catch (e) { /* 隐私模式 */ }
  }

  /* 三张脸的 radiogroup：44px 圆形缩略图 + 中文名，当前项高亮环 + aria-pressed/checked */
  function syncFacePicker(face) {
    var btns = document.querySelectorAll(".avatar-face-picker .avatar-face");
    Array.prototype.forEach.call(btns, function (btn) {
      var on = btn.getAttribute("data-face") === face;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("aria-checked", on ? "true" : "false");
      var item = btn.parentNode;
      if (item && item.classList) item.classList.toggle("on", on);
    });
  }

  function buildFacePicker() {
    var picker = el("div", "avatar-face-picker");
    picker.setAttribute("role", "radiogroup");
    picker.setAttribute("aria-label", "换个表情");
    picker.appendChild(el("div", "avatar-face-cap", "换个表情"));
    var row = el("div", "avatar-face-row");
    AVATARS.forEach(function (face) {
      var item = el("div", "avatar-face-item");
      var btn = el("button", "avatar-face");
      btn.type = "button";
      btn.setAttribute("data-face", face);
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-label", AVATAR_LABELS[face]);
      btn.title = AVATAR_LABELS[face];
      btn.innerHTML = '<svg aria-hidden="true"><use href="#i-ava-' + face + '"/></svg>';
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();          // 保持菜单打开，方便连续试三张脸
        selectAvatar(face);
      });
      /* radiogroup 方向键：移动焦点并立即选中（Tab / Enter 仍由原生 button 提供） */
      btn.addEventListener("keydown", function (ev) {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].indexOf(ev.key) < 0) return;
        ev.preventDefault();
        var dir = (ev.key === "ArrowRight" || ev.key === "ArrowDown") ? 1 : -1;
        var idx = AVATARS.indexOf(face);
        var next = AVATARS[(idx + dir + AVATARS.length) % AVATARS.length];
        var nb = picker.querySelector('.avatar-face[data-face="' + next + '"]');
        if (nb) { nb.focus(); selectAvatar(next); }
      });
      item.appendChild(btn);
      item.appendChild(el("span", "avatar-face-name", AVATAR_LABELS[face]));
      /* 点中文名也能选中；圆圈按钮自身已 stopPropagation，不会重复触发 */
      item.addEventListener("click", function (ev) {
        ev.stopPropagation();
        selectAvatar(face);
      });
      row.appendChild(item);
    });
    picker.appendChild(row);
    syncFacePicker(getAvatar());
    return picker;
  }

  /* 顶栏账号区：只在 showUser() 时重建一次；document 级「点外面关闭」监听
     由 init() 统一安装一次，不再在 renderAccount 内重复 addEventListener。 */
  function renderAccount(name) {
    var old = $("account-box");
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var loginLink = $("nav-login");
    if (loginLink) loginLink.style.display = name ? "none" : "";
    if (!name || !loginLink || !loginLink.parentNode) return;

    var box = el("span", "account-box");
    box.id = "account-box";

    var avatar = el("button", "avatar");
    avatar.type = "button";
    avatar.title = name;
    avatar.setAttribute("aria-label", "账号菜单：" + name);
    avatar.setAttribute("aria-haspopup", "true");
    avatar.setAttribute("aria-expanded", "false");
    avatar.innerHTML = '<svg aria-hidden="true"><use href="#i-ava-' + getAvatar() + '"/></svg>';

    var menu = el("div", "avatar-menu");
    menu.hidden = true;
    var mi1 = el("div", "avatar-name", name);
    var mi2 = buildFacePicker();
    var mi3 = el("button", "avatar-out", "退出登录");
    mi3.type = "button";

    avatar.addEventListener("click", function (ev) {
      ev.stopPropagation();
      menu.hidden = !menu.hidden;
      avatar.setAttribute("aria-expanded", menu.hidden ? "false" : "true");
    });
    mi3.addEventListener("click", logout);
    menu.appendChild(mi1);
    menu.appendChild(mi2);
    menu.appendChild(mi3);
    box.appendChild(avatar);
    box.appendChild(menu);
    loginLink.parentNode.insertBefore(box, loginLink);
  }


  function logout() {
    api("/logout", { method: "POST" }).then(function (res) {
      if (!res.ok && res.status !== 401) { msg("退出失败，请重试", true); return; }
      handleAuthExpired();
    });
  }

  function updateComposer() {
    var archived = state.archived.has(state.sessionId);
    $("asst-input").disabled = archived || state.running;
    $("asst-input").placeholder = archived ? "历史会话只读，请新建会话" : "输入问题，Ctrl+Enter 发送";
    $("asst-send").disabled = archived || state.running;
    $("asst-new").disabled = state.running;
    $("asst-mode-hint").textContent = archived ? "只读历史" : "仅查本站公开内容";
  }

  // 不传查询参数、片段或私人页面。历史文本及链接均按不可信数据处理。
  function contextPath(path) {
    return /^\/(?:inference|rankings\/harness_(?:core|eco)|learn(?:\/inference\/[a-z0-9_-]+)?|dir\/(?:fm|nv|harness)(?:\/(?:news|digest(?:\/\d{4}-W\d{2}(?:\.html)?)?))?)\/?$/.test(path);
  }
  function answerLine(box, line) {
    var path = line.split("#")[0];
    if ((contextPath(path) || /^\/api\/v1\/rankings\/harness_(core|eco)\.json$/.test(path) || /^\/(?:product\/[a-z0-9_-]+|rankings\/[a-z0-9_-]+|sources|api)$/.test(path)) &&
        (line === path || /^#[\w\u3400-\u9fff₀-ₙ-]+$/.test(line.slice(path.length)))) {
      var link = el("a", "", line);
      link.href = location.origin + line;
      link.referrerPolicy = "no-referrer";
      link.addEventListener("click", closePanel);
      box.appendChild(link);
    } else box.appendChild(document.createTextNode(line));
  }

  /* ======================================================================
     面板尺寸：clamp / dvh 默认值在 CSS 里，JS 只负责拖拽后的像素记忆
     ====================================================================== */
  function isMobileSheet() {
    return (window.innerWidth || 1024) <= 720;
  }
  function sizeLimits() {
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    return {
      vw: vw, vh: vh,
      maxW: Math.max(280, vw - 32),
      maxH: Math.max(320, vh - 44)
    };
  }
  function clampSize(w, h) {
    var l = sizeLimits();
    return {
      w: Math.round(Math.min(Math.max(Number(w) || 300, 300), l.maxW)),
      h: Math.round(Math.min(Math.max(Number(h) || 360, 360), l.maxH))
    };
  }
  function readSavedSize() {
    try {
      var raw = localStorage.getItem(SIZE_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !isFinite(o.w) || !isFinite(o.h)) return null;
      return clampSize(o.w, o.h);
    } catch (e) { return null; }
  }
  function saveSize(size) {
    try { localStorage.setItem(SIZE_KEY, JSON.stringify(clampSize(size.w, size.h))); }
    catch (e) { /* 隐私模式 */ }
  }
  /* size=null 表示交回 CSS 的 clamp() 默认值 */
  function applySize(size) {
    var panel = $("asst-panel");
    if (!panel) return;
    if (isMobileSheet() || !size) {
      panel.style.removeProperty("--asst-w");
      panel.style.removeProperty("--asst-h");
      panel.removeAttribute("data-sized");
      return;
    }
    var c = clampSize(size.w, size.h);
    panel.style.setProperty("--asst-w", c.w + "px");
    panel.style.setProperty("--asst-h", c.h + "px");
    panel.setAttribute("data-sized", "1");
  }
  /* 面板实际宽度 < 380px 时收起副标题/用户名，避免标题与窗口按钮互相挤压 */
  function syncChrome() {
    var panel = $("asst-panel");
    if (!panel) return;
    var r = panel.getBoundingClientRect();
    var w = (r && r.width) || 0;
    panel.classList.toggle("compact", w > 0 && w < 380);
    var maxBtn = $("asst-max");
    if (maxBtn) {
      var maxUse = maxBtn.querySelector("use");
      if (maxUse) maxUse.setAttribute("href", panel.classList.contains("max") ? "#i-restore" : "#i-maximize");
    }
  }
  function currentPanelSize() {
    var panel = $("asst-panel");
    var r = panel ? panel.getBoundingClientRect() : null;
    if (r && r.width > 0 && r.height > 0) {
      return { w: Math.round(r.width), h: Math.round(r.height) };
    }
    var saved = readSavedSize();
    if (saved) return saved;
    var l = sizeLimits();
    return {
      w: Math.round(Math.min(480, Math.max(360, l.vw * 0.32))),
      h: Math.round(Math.min(760, Math.max(420, l.vh * 0.66)))
    };
  }
  function maxSize() {
    var l = sizeLimits();
    return {
      w: Math.min(l.maxW, Math.max(680, Math.round(l.vw * 0.58))),
      h: Math.min(l.maxH, Math.round(l.vh * 0.86))
    };
  }
  /* 打开面板 / 窗口 resize 时使用的尺寸：大窗优先，其次记忆值，否则 CSS 默认 */
  function preferredSize() {
    var panel = $("asst-panel");
    if (panel && panel.classList.contains("max") && !isMobileSheet()) return maxSize();
    return readSavedSize();
  }
  function resetSize() {
    try { localStorage.removeItem(SIZE_KEY); } catch (e) { /* 隐私模式 */ }
    state.preMax = null;
    var panel = $("asst-panel");
    if (panel) panel.classList.remove("max");
    var btn = $("asst-max");
    if (btn) {
      btn.setAttribute("aria-pressed", "false");
      btn.title = "大窗 / 小窗切换";
    }
    applySize(null);
    syncChrome();
    msg("已恢复默认尺寸");
  }
  function toggleMax() {
    if (isMobileSheet()) return;
    var panel = $("asst-panel");
    if (!panel) return;
    var on = !panel.classList.contains("max");
    if (on) {
      state.preMax = currentPanelSize();
      panel.classList.add("max");
      applySize(maxSize());
    } else {
      panel.classList.remove("max");
      applySize(state.preMax || readSavedSize());
      state.preMax = null;
    }
    syncChrome();
    var btn = $("asst-max");
    if (btn) {
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.title = on ? "切换回小窗" : "切换大窗";
    }
  }
  /* 左上角拖拽点：面板锚在右下，向左/向上拖 = 变宽/变高 */
  function initResize() {
    var grip = $("asst-resize");
    var panel = $("asst-panel");
    if (!grip || !panel) return;
    var drag = null;
    grip.addEventListener("pointerdown", function (ev) {
      if (isMobileSheet()) return;
      ev.preventDefault();
      var size = currentPanelSize();
      drag = { x: ev.clientX, y: ev.clientY, w: size.w, h: size.h };
      panel.classList.add("resizing");
      if (grip.setPointerCapture && ev.pointerId != null) {
        try { grip.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
      }
    });
    grip.addEventListener("pointermove", function (ev) {
      if (!drag) return;
      ev.preventDefault();
      applySize({ w: drag.w + (drag.x - ev.clientX), h: drag.h + (drag.y - ev.clientY) });
    });
    function finish(ev) {
      if (!drag) return;
      drag = null;
      panel.classList.remove("resizing");
      if (grip.releasePointerCapture && ev.pointerId != null) {
        try { grip.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
      }
      if (!isMobileSheet()) {
        saveSize(currentPanelSize());
        state.preMax = null;   // 大窗里手动拖过尺寸后，再切回小窗以新尺寸为准
      }
      syncChrome();
    }
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
    grip.addEventListener("dblclick", function (ev) { ev.preventDefault(); resetSize(); });
  }

  /* ======================================================================
     面板开合（未登录不开放）
     ====================================================================== */
  function petOpen(ev) {
    if (ev) ev.preventDefault();
    openPanel();
  }
  function petKey(ev) {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openPanel();
    }
  }
  /* 登录态开关助手入口：未登录时宠物不可见/不可聚焦/不绑定任何点击；
     #asst-panel 同时 hidden + inert + aria-hidden，键盘 Tab/Esc 都进不去。 */
  function setEntryEnabled(enabled) {
    var pet = $("asst-pet");
    var panel = $("asst-panel");
    if (pet) {
      if (enabled) {
        pet.removeAttribute("inert");
        pet.removeAttribute("aria-hidden");
        pet.setAttribute("tabindex", "0");
        if (!state.petBound) {
          pet.addEventListener("click", petOpen);
          pet.addEventListener("keydown", petKey);
          state.petBound = true;
        }
      } else {
        pet.setAttribute("inert", "");
        pet.setAttribute("aria-hidden", "true");
        pet.setAttribute("tabindex", "-1");
        pet.setAttribute("aria-expanded", "false");
        pet.classList.remove("hide");
        if (state.petBound) {
          pet.removeEventListener("click", petOpen);
          pet.removeEventListener("keydown", petKey);
          state.petBound = false;
        }
      }
    }
    if (!enabled) {
      if (state.open) closePanel();
      if (panel) {
        panel.hidden = true;
        panel.setAttribute("inert", "");
        panel.setAttribute("aria-hidden", "true");
      }
      setDrawer(false);
    }
  }

  function openPanel() {
    if (!state.authed) return;   // 未登录不存在「点宠物→提示登录」的路径
    state.open = true;
    var panel = $("asst-panel");
    var pet = $("asst-pet");
    if (panel) {
      panel.hidden = false;
      panel.removeAttribute("inert");
      panel.removeAttribute("aria-hidden");
    }
    if (pet) {
      pet.classList.add("hide");
      pet.setAttribute("aria-expanded", "true");
    }
    applySize(preferredSize());
    syncChrome();
    refreshAll();
    setTimeout(function () {
      var input = $("asst-input");
      if (input) input.focus();
    }, 30);
  }
  function closePanel() {
    state.open = false;
    var panel = $("asst-panel");
    var pet = $("asst-pet");
    if (panel) {
      panel.hidden = true;
      panel.setAttribute("inert", "");
      panel.setAttribute("aria-hidden", "true");
    }
    if (pet) {
      pet.classList.remove("hide");
      pet.setAttribute("aria-expanded", "false");
      if (state.authed) pet.focus();   // 键盘用户关闭面板后回到入口
    }
    setDrawer(false);
  }

  function refreshAll() {
    if (state.running) return;
    refreshSessions();
    refreshUsage();
    if (state.sessionId) selectSession(state.sessionId);
    else renderMessages([]);
  }

  var listGeneration = 0;
  function leavePrivatePage() {
    if (/^\/(reports|notes|clipboard|knowledge)(?:[./]|$)/.test(location.pathname)) {
      document.documentElement.hidden = true;
      location.replace("/login");
    }
  }
  // An expired clipboard session is different from temporary connectivity loss.
  var clipStatus = $("clip-sync-state");
  if (clipStatus) {
    new MutationObserver(function () {
      if (/登录/.test(clipStatus.textContent)) {
        api("/session").then(function (res) {
          if (res.status === 401 || (res.ok && !res.body.authed)) handleAuthExpired();
        });
      }
    }).observe(clipStatus, {childList:true});
  }
  window.addEventListener("storage", function (e) {
    if (state.authed && ((e.key === "authuser" && e.newValue !== state.user) ||
        (e.key === "authed" && e.newValue !== "1"))) {
      // 避免重写其他标签页刚登录的账号。
      document.documentElement.hidden = true;
      location.reload();
    }
  });
  window.addEventListener("pageshow", function(e) {
    if (e.persisted && state.authed) location.reload();
  });
  function handleAuthExpired() {
    leavePrivatePage();
    state.sessionId = null;
    state.archived.clear();
    state.running = false;
    updateComposer();
    showUser(null);   // state.authed=false + 移除 html.authed + setEntryEnabled(false)
    var lo = $("asst-logout");
    if (lo) lo.hidden = true;
  }

  function refreshSessions() {
    var request = ++listGeneration;
    api("/sessions").then(function (res) {
      if (!state.authed || request !== listGeneration) return;
      if (res.status === 401) { handleAuthExpired(); return; }
      if (!res.ok) { msg("会话列表加载失败，请重新打开面板", true); return; }
      var list = $("asst-session-list");
      if (!list) return;
      list.textContent = "";
      var sessions = res.body.sessions || [];
      state.archived.clear();
      sessions.forEach(function (s) {
        if (s.mode === "ops" || s.read_only) state.archived.add(s.id);
        var li = el("li", s.id === state.sessionId ? "on" : "");
        li.dataset.sid = String(s.id);  // selectSession 高亮同步依赖此标记
        var title = el("span", "asst-s-title", (s.title || ("会话 " + s.id)));
        title.title = s.title || "";
        li.appendChild(title);
        title.tabIndex = 0;
        title.setAttribute("role", "button");
        title.onkeydown = function (ev) {
          if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); selectSession(s.id); }
        };
        if (state.archived.has(s.id)) {
          li.appendChild(el("span", "asst-s-mode", "只读"));
        } else {
          var acts = el("span", "asst-s-acts");
          var btnRename = el("button");
          btnRename.type = "button";
          btnRename.title = "重命名";
          btnRename.setAttribute("aria-label", "重命名");
          btnRename.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg>';
          btnRename.onclick = function (ev) { ev.stopPropagation(); openRename(s); };
          var btnDel = el("button");
          btnDel.type = "button";
          btnDel.title = "删除";
          btnDel.setAttribute("aria-label", "删除");
          btnDel.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg>';
          btnDel.onclick = function (ev) { ev.stopPropagation(); openDelete(s); };
          acts.appendChild(btnRename);
          acts.appendChild(btnDel);
          li.appendChild(acts);
        }
        li.onclick = function () { selectSession(s.id); };
        list.appendChild(li);
      });
      if (state.sessionId && !sessions.some(function (s) { return s.id === state.sessionId; })) {
        state.sessionId = null;
        selectGeneration++;
        renderMessages([]);
      }
      updateComposer();
      if (!sessions.length) {
        list.appendChild(el("li", "asst-s-empty",
          "（暂无活跃会话，点上方「＋ 新会话」）"));
        return;
      }
    });
  }
  /* 会话切换：高亮同步 + 异步竞态防护（晚到的旧响应不再覆盖新内容） */
  var selectGeneration = 0;

  function highlightSession() {
    document.querySelectorAll("#asst-session-list li").forEach(function (li) {
      li.classList.toggle("on", li.dataset.sid === String(state.sessionId));
    });
  }

  function selectSession(id) {
    if (state.running || !state.authed) return;
    $("asst-messages").textContent = "";
    msg("");
    state.sessionId = id;
    highlightSession();
    updateComposer();
    setDrawer(false);
    var generation = ++selectGeneration;
    api("/sessions/" + id + "/messages").then(function (res) {
      if (!state.authed || generation !== selectGeneration) return;
      if (res.status === 401) return handleAuthExpired();
      if (res.ok) renderMessages(res.body.messages || []);
      else msg("会话加载失败，请重新选择", true);
    });
  }
  function newSession() {
    if (state.running || !state.authed) return;
    setDrawer(false);
    selectGeneration++;
    state.sessionId = null;
    highlightSession();
    updateComposer();
    renderMessages([]);
    msg("");
    $("asst-input").focus();
  }
  /* ---- 面板内闭环：行内重命名 / 行内删除确认（不用浏览器原生弹窗，避免焦点抢占导致页面滚动） ---- */
  function anyInlineRowOpen() {
    return ["asst-rename-row", "asst-delete-row"]
      .some(function (id) { var n = $(id); return n && !n.hidden; });
  }
  function hideInlineRows() {
    ["asst-rename-row", "asst-delete-row"].forEach(function (id) {
      var n = $(id); if (n) n.hidden = true;
    });
  }

  function openRename(session) {
    var row = $("asst-rename-row");
    var input = $("asst-rename-input");
    if (!row || !input) return;
    hideInlineRows();
    setDrawer(false);
    state.renameTarget = session.id;
    input.value = session.title || "";
    row.hidden = false;
    input.focus();
    input.select();
  }

  function submitRename() {
    var row = $("asst-rename-row");
    var input = $("asst-rename-input");
    var sid = state.renameTarget;
    if (row) row.hidden = true;
    state.renameTarget = null;
    if (!sid || !input || state.running) return;
    var title = input.value.trim();
    if (!title) return;
    requireAuth(function () {
      return api("/sessions/" + sid + "/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title })
      }).then(function (res) {
        if (res.ok) { msg("已重命名"); refreshSessions(); }
        else { msg(res.body.error || "重命名失败", true); }
      });
    });
  }

  function openDelete(session) {
    var row = $("asst-delete-row");
    if (!row) return;
    hideInlineRows();
    setDrawer(false);
    state.deleteTarget = session.id;
    row.hidden = false;
  }

  function submitDelete() {
    var row = $("asst-delete-row");
    var sid = state.deleteTarget;
    if (row) row.hidden = true;
    state.deleteTarget = null;
    if (!sid || state.running) return;
    requireAuth(function () {
      return api("/sessions/" + sid, { method: "DELETE" }).then(function (res) {
        if (res.ok) {
          if (state.sessionId === sid) {
            state.sessionId = null;
            selectGeneration++;
            renderMessages([]);
          }
          refreshSessions();
          msg("会话已删除");
        } else { msg(res.body.error || "删除失败", true); }
      });
    });
  }

  function renderMessages(items) {
    var box = $("asst-messages");
    if (!box) return;
    box.textContent = "";

    if (!items.length) {
      if (state.archived.has(state.sessionId)) {
        box.appendChild(el("div", "asst-empty", "历史会话只读，请新建会话提问。"));
        return;
      }
      var welcome = el("div", "asst-welcome");
      welcome.appendChild(el("strong", "", "想了解什么？"));
      welcome.appendChild(el("span", "", "可以查找本站公开的学习文章、新闻和榜单。选择示例后可编辑再发送。"));
      ["KV Cache 是什么？", "GLM-5.3 为什么能共享索引？", "有哪些硬件新闻？"].forEach(function (question) {
        var button = el("button", "", question);
        button.type = "button";
        button.onclick = function () {
          if (state.running) return;
          $("asst-input").value = question;
          $("asst-input").focus();
        };
        welcome.appendChild(button);
      });
      box.appendChild(welcome);
      return;
    }
    items.forEach(function (m) {
      if (m.role !== "user" && m.role !== "assistant") return;
      var bubble = el("div", "asst-bubble " + (m.role === "user" ? "u" : "a"));
      var body = el("div", "asst-bubble-body");
      var content = String(m.content || "");
      if (m.role === "user" || state.archived.has(state.sessionId)) body.textContent = content;
      else content.split(/\r?\n/).forEach(function (line, i) {
        if (i) body.appendChild(document.createTextNode("\n"));
        answerLine(body, line.trim());
      });
      bubble.appendChild(body);
      box.appendChild(bubble);
    });
    box.scrollTop = box.scrollHeight;
  }

  async function sendMessage() {
    var input = $("asst-input");
    var text = input.value.trim();
    if (!text || state.running || !state.authed || state.archived.has(state.sessionId)) return;
    var generation = ++selectGeneration;
    state.running = true;
    updateComposer();
    msg("查找站内资料…");
    petFace("thinking");
    try {
      if (!state.sessionId) {
        var created = await api("/sessions", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: text.slice(0, 36) })
        });
        if (generation !== selectGeneration) return;
        if (created.status === 401) return handleAuthExpired();
        if (!created.ok || !Number.isInteger(created.body.session_id)) {
          msg("新建会话失败，问题已保留", true); return;
        }
        state.sessionId = created.body.session_id;
        refreshSessions();
      }
      var body = {session_id: state.sessionId, message: text};
      if (contextPath(location.pathname)) body.page = location.pathname;
      var res = await api("/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (generation !== selectGeneration) return;
      if (res.status === 401) return handleAuthExpired();
      if (!res.ok || res.status !== 200) {
        msg(res.body.error || "暂时无法确认结果，问题已保留", true);
        return;
      }
      input.value = "";
      state.running = false;
      selectSession(state.sessionId);
      refreshUsage();
    } finally {
      state.running = false;
      updateComposer();
      petFace(null);
      if (state.open) input.focus();
    }
  }

  function refreshUsage() {
    api("/usage").then(function (res) {
      if (!state.authed || !res.ok) return;
      var v = (res.body.usage || {}).interactive;
      $("asst-usage").textContent = v && v.limit ? "今日问答 " + v.requests + "/" + v.limit : "";
    });
  }

  /* ======================================================================
     移动端会话抽屉
     ====================================================================== */
  function setDrawer(open) {
    var panel = $("asst-panel");
    var btn = $("asst-mobile-sessions");
    if (panel) panel.classList.toggle("drawer-open", !!open);
    if (btn) {
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-controls", "asst-side-col");
    }
  }

  /* ======================================================================
     初始化
     ====================================================================== */
  function init() {
    // 兼容旧静态页面，不留失效的控件。
    ["asst-mode", "asst-experts", "asst-approval", "asst-stop"].forEach(function (id) {
      var node = $(id);
      if (node) node.remove();
    });
    $("asst-pet").title = "站内问答";
    $("asst-pet").setAttribute("aria-label", "打开站内问答");
    $("asst-panel").setAttribute("aria-label", "站内问答");
    $("asst-panel").querySelector(".asst-title-text").textContent = "站内问答";
    $("asst-input").setAttribute("aria-label", "站内提问");
    on("asst-logout", "click", logout);
    /* 宠物点击/键盘只在登录后由 setEntryEnabled() 绑定，未登录没有任何入口交互 */
    on("asst-min", "click", closePanel);

    /* 字号动态缩放（面板令牌 --asst-scale，记忆在 localStorage） */
    var FONT_STEPS = [0.85, 1, 1.15, 1.3];
    var fontScale = 1;
    try {
      var saved = parseFloat(localStorage.getItem(FONT_KEY));
      if (saved >= 0.8 && saved <= 1.4) fontScale = saved;
    } catch (e) { /* 隐私模式 */ }
    function applyFontScale() {
      var panel = $("asst-panel");
      if (panel) panel.style.setProperty("--asst-scale", String(fontScale));
      try { localStorage.setItem(FONT_KEY, String(fontScale)); } catch (e) { /* 忽略 */ }
    }
    applyFontScale();
    function stepFontScale(delta) {
      var idx = FONT_STEPS.indexOf(fontScale);
      if (idx < 0) idx = FONT_STEPS.indexOf(1);
      idx = Math.min(FONT_STEPS.length - 1, Math.max(0, idx + delta));
      fontScale = FONT_STEPS[idx];
      applyFontScale();
      msg("字号 " + Math.round(fontScale * 100) + "%");
    }
    on("asst-font-minus", "click", function () { stepFontScale(-1); });
    on("asst-font-plus", "click", function () { stepFontScale(1); });
    on("asst-max", "click", toggleMax);
    on("asst-reset", "click", resetSize);

    /* 行内重命名 / 删除确认（会话栏每项的重命名/删除按钮触发 openRename/openDelete） */
    on("asst-rename-ok", "click", submitRename);
    on("asst-rename-cancel", "click", function () {
      var row = $("asst-rename-row"); if (row) row.hidden = true;
    });
    on("asst-rename-input", "keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); submitRename(); }
      else if (ev.key === "Escape") {
        ev.stopPropagation();
        var row = $("asst-rename-row"); if (row) row.hidden = true;
      }
    });
    on("asst-delete-ok", "click", submitDelete);
    on("asst-delete-cancel", "click", function () {
      var row = $("asst-delete-row"); if (row) row.hidden = true;
    });

    on("asst-new", "click", newSession);
    on("asst-mobile-sessions", "click", function (ev) {
      ev.stopPropagation();
      var panel = $("asst-panel");
      setDrawer(!(panel && panel.classList.contains("drawer-open")));
    });

    on("asst-form", "submit", function (ev) {
      ev.preventDefault();
      sendMessage();
    });
    on("asst-input", "keydown", function (ev) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        sendMessage();
      }
    });

    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape" || !state.open) return;
      var panel = $("asst-panel");
      if (panel && panel.classList.contains("drawer-open")) { setDrawer(false); return; }
      if (anyInlineRowOpen()) { hideInlineRows(); return; }
      closePanel();
    });

    document.addEventListener("click", function (ev) {
      var box = $("account-box");
      if (box) {
        var menu = box.querySelector(".avatar-menu");
        if (menu && !menu.hidden && !box.contains(ev.target)) {
          menu.hidden = true;
          var avatar = box.querySelector(".avatar");
          if (avatar) avatar.setAttribute("aria-expanded", "false");
        }
      }
      var panelEl = $("asst-panel");
      if (panelEl && panelEl.classList.contains("drawer-open")) {
        var side = $("asst-side-col");
        var toggle = $("asst-mobile-sessions");
        if (side && !side.contains(ev.target) && !(toggle && toggle.contains(ev.target))) {
          setDrawer(false);
        }
      }
    });

    initResize();

    setEntryEnabled(false);
    updateComposer();
    api("/session").then(function (res) {
      var body = res.body;
      if (!res.ok && res.status !== 401) {
        var link = $("nav-login") || $("account-box");
        if (link) {
          var again = el("button", "login-link", "重查登录状态");
          again.type = "button";
          again.onclick = function () { location.reload(); };
          link.after(again);
        }
        return;
      }
      var authed = !!(res.ok && body && body.authed);
      if (!authed) leavePrivatePage();
      var lo = $("asst-logout");
      if (authed) {
        showUser(body.user || null);
        if (lo) lo.hidden = false;
      } else {
        showUser(null);        // 清除可能过期的缓存并关闭/隐藏入口
        if (lo) lo.hidden = true;
      }
    });

    /* 窗口尺寸变化：重算记忆尺寸；移动端交回 CSS 全屏 sheet */
    var resizeTimer = null;
    window.addEventListener("resize", function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        applySize(preferredSize());
        syncChrome();
        if (!isMobileSheet()) setDrawer(false);
      }, 120);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
