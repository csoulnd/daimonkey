/* Independent, in-memory views of the ladder and the specification sheet. */
(function () {
  "use strict";
  const path = location.pathname.replace(/(?:\.html|\/)$/, "");
  if (!["/dir/nv", "/rankings/nv_infer"].includes(path)) return;

  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function action(label, fn) {
    const b = node("button", "", label);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  }
  function field(label, element) {
    const wrap = node("label");
    wrap.append(node("span", "", label), element);
    return wrap;
  }
  function numeric(text) {
    const value = text.replace(/,/g, "");
    return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;
  }
  function setup(table) {
    const specs = table.classList.contains("hw-spec-table");
    const title = specs ? "规格总表" : "硬件榜单";
    const view = table.parentElement;
    const head = table.tHead?.rows[0], body = table.tBodies[0];
    if (!head || !body?.rows.length || !view.matches(".tbl-scroll") || view.classList.contains("hc-view")) return;
    const labels = Array.from(head.cells, c => c.textContent.trim());
    const model = labels.indexOf(specs ? "型号" : "加速卡"), vendor = labels.indexOf("厂商");
    const memory = labels.findIndex(h => /^显存(?:容量)?\s*[（(]GB[）)]$/.test(h));
    const bandwidth = labels.findIndex(h => h.startsWith("显存带宽"));
    const fp16 = labels.findIndex(h => h.startsWith("FP16 算力"));
    const metrics = [memory, bandwidth, fp16];
    if ([model, vendor, ...metrics].includes(-1) ||
        Array.from(body.rows).some(row => row.cells.length !== labels.length)) return;
    const rows = Array.from(body.rows, (row, order) => {
      const cells = Array.from(row.cells), values = cells.map(c => c.textContent.trim());
      return {row, order, values, cells, name: values[model], vendor: values[vendor]};
    });
    const chosen = new Set();
    const toolbar = node("div", "hc-toolbar");
    toolbar.setAttribute("role", "group");
    toolbar.setAttribute("aria-label", title + "筛选与对比");
    const query = node("input"), source = node("select"), floor = node("select"), sort = node("select");
    query.type = "search";
    query.placeholder = "输入型号";
    query.autocomplete = "off";
    source.add(new Option("全部厂商", ""));
    new Set(rows.map(r => r.vendor)).forEach(v => source.add(new Option(v, v)));
    floor.add(new Option("不限", ""));
    [24, 48, 80, 128, 192, 256].forEach(n => {
      if (rows.some(r => numeric(r.values[memory]) >= n)) floor.add(new Option("≥ " + n + " GB", n));
    });
    sort.add(new Option(specs ? "原表顺序" : "原榜顺序", ""));
    metrics.forEach((index, i) => {
      const name = ["显存容量", "显存带宽", "FP16 算力"][i];
      sort.add(new Option(name + " ↓", index + ":desc"));
      sort.add(new Option(name + " ↑", index + ":asc"));
    });
    const reset = action("重置筛选", () => {
      query.value = source.value = floor.value = sort.value = "";
      apply();
      query.focus();
    });
    const caption = node("div", "hc-count");
    caption.setAttribute("role", "status");
    const clear = action("清空勾选", () => {
      chosen.clear();
      update();
      query.focus();
    });
    const compare = action("对比", openDialog);
    compare.className = "hc-primary";
    compare.setAttribute("aria-haspopup", "dialog");
    const top = node("div", "hc-fields");
    top.append(field("型号", query), field("厂商", source), field("最低显存", floor), field("排序", sort), reset);
    const summary = node("div", "hc-summary");
    summary.append(caption, clear, compare);
    toolbar.append(top, summary);
    const empty = node("p", "hc-empty", "本表没有匹配型号。请调整筛选条件。");
    empty.hidden = true;
    view.before(toolbar, empty);
    view.classList.add("hc-view");
    table.classList.add("hc-grid");

    // Reuse the original cells and links. Keep indices in the source schema.
    const rest = labels.map((_, i) => i).filter(i => ![model, ...metrics].includes(i));
    const order = [model, ...(specs ? [] : [0]), ...metrics, ...rest.filter(i => specs || i !== 0)];
    const headers = Array.from(head.cells);
    head.append(...order.map(i => headers[i]));
    headers[model].textContent = "勾选型号 · 2–4 款";
    if (!specs) headers[0].textContent = "原排名";
    rows.forEach(r => {
      r.row.append(...order.map(i => r.cells[i]));
      const cell = r.cells[model];
      const check = node("input");
      check.type = "checkbox";
      check.autocomplete = "off";
      check.setAttribute("aria-label", "对比 " + r.name);
      const hit = node("label", "hc-pick");
      hit.append(check);
      const name = node("span");
      name.append(...cell.childNodes);
      if (specs) name.prepend(node("small", "", r.vendor));
      const group = node("div", "hc-model");
      group.append(hit, name);
      cell.append(group);
      r.check = check;
      check.addEventListener("change", () => {
        if (check.checked && chosen.size < 4) chosen.add(r);
        else chosen.delete(r);
        update();
      });
    });

    function update() {
      let shown = 0, hiddenPicks = 0;
      rows.forEach(r => {
        const picked = chosen.has(r);
        r.check.checked = picked;
        r.check.disabled = !picked && chosen.size >= 4;
        r.row.classList.toggle("hc-picked", picked);
        if (!r.row.hidden) shown++;
        else if (picked) hiddenPicks++;
      });
      compare.disabled = chosen.size < 2;
      clear.disabled = !chosen.size;
      compare.textContent = "对比 " + chosen.size + "/4";
      caption.textContent = shown + " / " + rows.length + " 款" +
        (hiddenPicks ? " · 筛选外已选 " + hiddenPicks + " 款" : "") +
        (chosen.size === 4 ? " · 已达上限" : "");
      empty.hidden = shown > 0;
      view.hidden = !shown;
    }
    function apply() {
      const key = query.value.trim().toLowerCase();
      const [index, dir] = sort.value.split(":");
      const ordered = rows.slice().sort((a,b) => {
        if (!dir) return a.order - b.order;
        const av = numeric(a.values[index]), bv = numeric(b.values[index]);
        if (av === null || bv === null) return Number(av === null) - Number(bv === null) || a.order - b.order;
        return (dir === "asc" ? av - bv : bv - av) || a.order - b.order;
      });
      ordered.forEach(r => {
        r.row.hidden = !r.name.toLowerCase().includes(key) ||
          (!!source.value && source.value !== r.vendor) ||
          (!!floor.value && !(numeric(r.values[memory]) >= Number(floor.value)));
        body.append(r.row);
      });
      headers.forEach(h => h.removeAttribute("aria-sort"));
      if (dir) headers[index].setAttribute("aria-sort", dir === "asc" ? "ascending" : "descending");
      if (dir) view.setAttribute("aria-description", labels[index] + (dir === "asc" ? "升序" : "降序") + "，缺项置后");
      else view.removeAttribute("aria-description");
      view.scrollTop = view.scrollLeft = 0;
      update();
    }

    const dialog = node("dialog", "hc-dialog");
    dialog.setAttribute("aria-label", title + "型号对比");
    view.after(dialog);
    function openDialog() {
      if (chosen.size < 2 || chosen.size > 4) return;
      const bar = node("div", "hc-bar");
      const close = action("关闭", () => dialog.close());
      bar.append(node("strong", "", title + " · " + chosen.size + " 款"), close);
      const lead = node("p", "", "仅对比本表所列值。— 表示缺项，峰值算力不代表实测吞吐。" + (chosen.size > 2 ? " 窄屏可横滑查看更多型号。" : ""));
      const wrap = node("div", "hc-scroll");
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "region");
      wrap.setAttribute("aria-label", title + "对比结果，可横向滚动");
      const result = node("table", "hc-result");
      const heading = result.createTHead().insertRow();
      heading.append(node("th", "", "型号"));
      chosen.forEach(r => {
        const th = node("th", "", r.name);
        th.scope = "col";
        heading.append(th);
      });
      const tb = result.createTBody();
      [...metrics, ...rest].forEach(i => {
        const tr = tb.insertRow();
        const th = node("th", "", !specs && i === 0 ? "原排名" : labels[i]);
        th.scope = "row";
        tr.append(th);
        chosen.forEach(r => {
          const td = tr.insertCell();
          const link = r.cells[i].querySelector("a");
          if (link) td.append(link.cloneNode(true));
          else td.textContent = r.values[i];
        });
      });
      wrap.append(result);
      dialog.replaceChildren(bar, lead, wrap);
      dialog.showModal();
      close.focus();
    }
    dialog.addEventListener("close", () => compare.focus({preventScroll:true}));
    query.addEventListener("input", apply);
    [source, floor, sort].forEach(control => control.addEventListener("change", apply));
    apply();
  }
  function init() {
    document.querySelectorAll(".board-table, .hw-spec-table").forEach(setup);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, {once:true});
  else init();
})();
