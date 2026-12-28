/* 学习页统一原生交互图脚本：覆盖线性代数、张量、概率采样、数值量化与硬件架构；无 JS 时保留默认完整静态视图。 */
(function () {
  "use strict";

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function setTabs(buttons, attr, activeVal) {
    buttons.forEach(function (btn) {
      var active = btn.getAttribute(attr) === activeVal;
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
    });
  }

  function addBadge(parent, label, code, cls) {
    var b = el("span", "learn-tensor-badge" + (cls ? " " + cls : ""));
    if (label) b.appendChild(document.createTextNode(label));
    if (code !== undefined) b.appendChild(el("code", "", code));
    parent.appendChild(b);
  }

  /* =========================================================
     1. 线性代数：矩阵乘法 / Attention 配对 / 权重切分
     ========================================================= */
  document.querySelectorAll('[data-linear-diagram="matmul"]').forEach(function (figure) {
    var tabs = figure.querySelectorAll("[data-matmul-col]");
    var nextBtn = figure.querySelector("[data-math-next]");
    var progress = figure.querySelector("[data-math-progress]");
    var calculation = figure.querySelector("[data-math-calculation]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !calculation) return;
    var terms = [
      "第 1 列：1 × 1 + 2 × 2 = 5",
      "第 2 列：1 × 0 + 2 × 1 = 2",
      "第 3 列：1 × 2 + 2 × (−1) = 0"
    ];
    var col = 0;

    function update() {
      setTabs(tabs, "data-matmul-col", String(col));
      figure.querySelectorAll("[data-math-weight] .learn-matrix-cell").forEach(function (cell) {
        var on = Number(cell.dataset.col) === col;
        cell.classList.toggle("is-part-a", on);
        cell.classList.toggle("is-highlight", false);
      });
      figure.querySelectorAll("[data-math-output] .learn-matrix-cell").forEach(function (cell) {
        var on = Number(cell.dataset.col) === col;
        cell.classList.toggle("is-highlight", on);
        cell.classList.toggle("is-acc-cell", on);
      });
      calculation.textContent = terms[col];
      if (progress) progress.textContent = "输出分量 " + (col + 1) + " / " + terms.length;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        col = Number(btn.getAttribute("data-matmul-col"));
        update();
      });
    });
    if (nextBtn) {
      nextBtn.addEventListener("click", function () {
        col = (col + 1) % terms.length;
        update();
      });
    }
    figure.querySelectorAll("[data-math-weight], [data-math-output]").forEach(function (box) {
      box.addEventListener("click", function (ev) {
        var cell = ev.target.closest("[data-col]");
        if (!cell) return;
        col = Number(cell.dataset.col);
        update();
      });
    });
    update();
  });

  document.querySelectorAll('[data-linear-diagram="attention"]').forEach(function (figure) {
    var qBtns = figure.querySelectorAll("[data-attn-q]");
    var kBtns = figure.querySelectorAll("[data-attn-k]");
    var sBox = figure.querySelector("[data-math-attn-s]");
    var scoreFormula = figure.querySelector("[data-attn-score-formula]");
    var outFormula = figure.querySelector("[data-attn-out-formula]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!qBtns.length || !kBtns.length || !sBox) return;
    var sub = ["₁", "₂", "₃"];
    var curQ = 0;
    var curK = 1;

    function update() {
      qBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-attn-q")) === curQ); });
      kBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-attn-k")) === curK); });
      figure.querySelectorAll("[data-math-attn-q] .learn-matrix-cell").forEach(function (c) {
        c.classList.toggle("is-part-a", Number(c.dataset.row) === curQ);
        c.classList.toggle("is-highlight", false);
      });
      figure.querySelectorAll("[data-math-attn-k] .learn-matrix-cell").forEach(function (c) {
        c.classList.toggle("is-part-b", Number(c.dataset.col) === curK);
      });
      figure.querySelectorAll("[data-math-attn-s] .learn-matrix-cell").forEach(function (c) {
        var hit = Number(c.dataset.row) === curQ && Number(c.dataset.col) === curK;
        c.classList.toggle("is-highlight", hit);
        c.classList.toggle("is-acc-cell", hit);
      });
      figure.querySelectorAll("[data-math-attn-h] .learn-matrix-cell").forEach(function (c) {
        c.classList.toggle("is-part-a", Number(c.dataset.row) === curQ);
        c.classList.toggle("is-highlight", false);
      });
      figure.querySelectorAll("[data-math-attn-v] .learn-matrix-cell").forEach(function (c) {
        c.classList.toggle("is-part-b", Number(c.dataset.col) === 0);
        c.classList.toggle("is-highlight", false);
      });
      figure.querySelectorAll("[data-math-attn-o] .learn-matrix-cell").forEach(function (c) {
        var hit = Number(c.dataset.row) === curQ && Number(c.dataset.col) === 0;
        c.classList.toggle("is-highlight", hit);
        c.classList.toggle("is-acc-cell", hit);
      });
      var qs = sub[curQ], ks = sub[curK];
      if (scoreFormula) {
        scoreFormula.textContent = "s" + qs + ks + " = q" + qs + " · k" + ks + " = q" + qs + "₁k" + ks + "₁ + q" + qs + "₂k" + ks + "₂（第 " + (curQ + 1) + " 个 query 与第 " + (curK + 1) + " 个 key 的匹配分）";
      }
      if (outFormula) {
        outFormula.textContent = "o" + qs + "₁ = h" + qs + "₁v₁₁ + h" + qs + "₂v₂₁ + h" + qs + "₃v₃₁";
      }
    }

    if (ctrl) ctrl.hidden = false;
    qBtns.forEach(function (b) { b.addEventListener("click", function () { curQ = Number(b.getAttribute("data-attn-q")); update(); }); });
    kBtns.forEach(function (b) { b.addEventListener("click", function () { curK = Number(b.getAttribute("data-attn-k")); update(); }); });
    sBox.addEventListener("click", function (ev) {
      var cell = ev.target.closest("[data-row][data-col]");
      if (!cell) return;
      curQ = Number(cell.dataset.row);
      curK = Number(cell.dataset.col);
      update();
    });
    update();
  });

  document.querySelectorAll('[data-linear-diagram="sharding"]').forEach(function (figure) {
    var tabs = figure.querySelectorAll("[data-shard-mode]");
    var grid = figure.querySelector("[data-shard-grid]");
    var lanes = figure.querySelectorAll("[data-shard-lane]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !grid) return;
    function setMode(mode) {
      setTabs(tabs, "data-shard-mode", mode);
      grid.classList.toggle("is-single-lane", mode !== "both");
      lanes.forEach(function (lane) {
        var key = lane.getAttribute("data-shard-lane");
        lane.hidden = mode !== "both" && mode !== key;
      });
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { setMode(btn.getAttribute("data-shard-mode")); }); });
    setMode("both");
  });

  /* =========================================================
     2. 张量：逻辑视图与存储 / 多头拆轴 / 推理操作存储
     ========================================================= */
  document.querySelectorAll('[data-tensor-diagram="storage"]').forEach(function (figure) {
    var modes = {
      orig: {
        name: "A", title: "逻辑视图 A（view shape [2, 3]）", shape: "[2,3]",
        rows: 2, cols: 3, stride: [3, 1], offset: 0,
        storageId: "storage #1", storageLabel: "底层 1D storage #1（初始连续分配，6 槽）",
        storage: [0, 1, 2, 3, 4, 5], used: [0, 1, 2, 3, 4, 5], contig: true,
        shareText: "storage #1（原始块）", order: "0 → 1 → 2 → 3 → 4 → 5",
        orderNote: "逐槽递增 → 标准连续",
        caption: "初始连续张量：按行主序遍历逻辑矩阵，恰好顺着底层 storage #1 依次读取。"
      },
      slice: {
        name: "S", title: "逻辑视图 S = A[1:, :]（view shape [1, 3]）", shape: "[1,3]",
        rows: 1, cols: 3, stride: [3, 1], offset: 3,
        storageId: "storage #1", storageLabel: "底层 1D storage #1（槽 0~2 虽不在切片内，整块仍被持有）",
        storage: [0, 1, 2, 3, 4, 5], used: [3, 4, 5], contig: true,
        shareText: "storage #1（零拷贝共享）", order: "3 → 4 → 5",
        orderNote: "从 offset=3 起逐槽递增 → 依然连续",
        caption: "整行切片只把 offset 推到 3，不发生拷贝；但哪怕只切了 1 行，底层整块 6 槽 storage 仍无法提前释放。"
      },
      trans: {
        name: "T", title: "逻辑视图 T = A.T（view shape [3, 2]）", shape: "[3,2]",
        rows: 3, cols: 2, stride: [1, 3], offset: 0,
        storageId: "storage #1", storageLabel: "底层 1D storage #1（与 A 共享同一块内存，未搬动）",
        storage: [0, 1, 2, 3, 4, 5], used: [0, 1, 2, 3, 4, 5], contig: false,
        shareText: "storage #1（零拷贝共享）", order: "0 → 3 → 1 → 4 → 2 → 5",
        orderNote: "跳跃访问 → 非连续",
        caption: "转置只交换 shape 与 stride，不搬动底层存储；逻辑行主序与物理存储顺序由此分离。"
      },
      contig: {
        name: "C", title: "逻辑视图 C = T.contiguous()（view shape [3, 2]）", shape: "[3,2]",
        rows: 3, cols: 2, stride: [2, 1], offset: 0,
        storageId: "storage #2", storageLabel: "底层 1D storage #2（新分配拷贝，物理顺序已按逻辑序重写）",
        storage: [0, 3, 1, 4, 2, 5], used: [0, 1, 2, 3, 4, 5], contig: true,
        shareText: "storage #2（独立新拷贝）", order: "0 → 1 → 2 → 3 → 4 → 5",
        orderNote: "逐槽递增 → 恢复标准连续",
        caption: "转置 + contiguous() 保持逻辑矩阵 C 与 T 逐项相等，但新分配了 storage #2 并把物理顺序改写为 [0,3,1,4,2,5]。"
      }
    };

    var tabs = figure.querySelectorAll("[data-storage-mode]");
    var stepBtn = figure.querySelector("[data-storage-step]");
    var viewTitle = figure.querySelector("[data-storage-view-title]");
    var matrixBox = figure.querySelector("[data-storage-matrix]");
    var stripLabel = figure.querySelector("[data-storage-strip-label]");
    var stripBox = figure.querySelector("[data-storage-strip]");
    var orderBox = figure.querySelector("[data-storage-order]");
    var metaBox = figure.querySelector("[data-storage-meta]");
    var formulaBox = figure.querySelector("[data-storage-formula]");
    var captionBox = figure.querySelector("[data-storage-caption]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!matrixBox || !stripBox || !formulaBox) return;

    var curMode = "trans";
    var curIndex = 1;

    function render() {
      var m = modes[curMode];
      var total = m.rows * m.cols;
      if (curIndex >= total) curIndex = 0;
      var selR = Math.floor(curIndex / m.cols);
      var selC = curIndex % m.cols;
      var selPhys = m.offset + selR * m.stride[0] + selC * m.stride[1];
      var selVal = m.storage[selPhys];

      setTabs(tabs, "data-storage-mode", curMode);
      viewTitle.textContent = m.title;
      matrixBox.className = "learn-matrix learn-matrix-cols-" + m.cols;
      matrixBox.textContent = "";
      for (var r = 0; r < m.rows; r++) {
        for (var c = 0; c < m.cols; c++) {
          var idx = r * m.cols + c;
          var phys = m.offset + r * m.stride[0] + c * m.stride[1];
          var btn = el("button", "learn-matrix-cell learn-tensor-cell" + (idx === curIndex ? " is-highlight" : ""));
          btn.type = "button";
          btn.dataset.idx = String(idx);
          btn.appendChild(el("b", "", m.storage[phys]));
          btn.appendChild(el("small", "", "(" + r + "," + c + ")"));
          matrixBox.appendChild(btn);
        }
      }

      stripLabel.textContent = m.storageLabel;
      stripBox.textContent = "";
      m.storage.forEach(function (val, slotIdx) {
        var unused = m.used.indexOf(slotIdx) === -1;
        var cls = "learn-tensor-slot";
        if (slotIdx === selPhys) cls += " is-highlight";
        else if (unused) cls += " is-unused";
        else if (curMode === "contig") cls += " is-part-c";
        var slot = el("span", cls);
        slot.appendChild(el("small", "", "槽" + slotIdx));
        slot.appendChild(el("b", "", val));
        stripBox.appendChild(slot);
      });

      orderBox.textContent = "";
      orderBox.appendChild(document.createTextNode("逻辑行主序读取物理槽："));
      orderBox.appendChild(el("code", "", m.order));
      orderBox.appendChild(document.createTextNode("（" + m.orderNote + "）"));

      metaBox.textContent = "";
      addBadge(metaBox, "view shape: ", m.shape, "");
      addBadge(metaBox, "stride: ", "(" + m.stride.join(",") + ")", "");
      addBadge(metaBox, "offset: ", String(m.offset), "");
      addBadge(metaBox, m.contig ? "标准连续" : "非连续", undefined, m.contig ? "" : "is-warn");
      addBadge(metaBox, m.shareText, undefined, "");

      formulaBox.textContent =
        m.name + "[" + selR + ", " + selC + "] → offset(" + m.offset + ") + " +
        selR + "×" + m.stride[0] + " + " + selC + "×" + m.stride[1] +
        " = " + m.storageId + "[" + selPhys + "]（值为 " + selVal + "）";
      captionBox.textContent = m.caption;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () {
        var nextMode = tab.getAttribute("data-storage-mode");
        if (!modes[nextMode]) return;
        curMode = nextMode;
        curIndex = (curMode === "trans" || curMode === "contig") ? 1 : 0;
        render();
      });
    });
    matrixBox.addEventListener("click", function (ev) {
      var btn = ev.target.closest("button[data-idx]");
      if (!btn) return;
      curIndex = Number(btn.dataset.idx);
      render();
    });
    if (stepBtn) {
      stepBtn.addEventListener("click", function () {
        var m = modes[curMode];
        curIndex = (curIndex + 1) % (m.rows * m.cols);
        render();
      });
    }
    render();
  });

  document.querySelectorAll('[data-tensor-diagram="heads"]').forEach(function (figure) {
    var rawStorage = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    var contigStorage = [0, 1, 4, 5, 8, 9, 2, 3, 6, 7, 10, 11];
    var steps = {
      input: {
        shape: "[1,3,4]", stride: "(12,4,1)", contig: true,
        storage: rawStorage, storageLabel: "底层 1D storage #1（12 槽 · 原始输入）",
        share: "storage #1（原始块）",
        note: "每个 token 有 4 个特征：前两列（蓝）归 Head 0，后两列（橙）归 Head 1。",
        panels: [{ title: "输入 X（S=3 × D=4）", cols: 4, sub: "每行 1 个 token", vals: rawStorage }]
      },
      bsnd: {
        shape: "[1,3,2,2]", stride: "(12,4,2,1)", contig: true,
        storage: rawStorage, storageLabel: "底层 1D storage #1（12 槽 · 零拷贝共享）",
        share: "storage #1（零拷贝）",
        note: "x.reshape(1, 3, 2, 2)：仅把末轴 4 拆成 H=2、d=2，元素逻辑顺序和物理顺序不变。",
        panels: [
          { title: "token 0（H=2 × d=2）", cols: 2, sub: "行0=H0 · 行1=H1", vals: [0, 1, 2, 3] },
          { title: "token 1（H=2 × d=2）", cols: 2, sub: "行0=H0 · 行1=H1", vals: [4, 5, 6, 7] },
          { title: "token 2（H=2 × d=2）", cols: 2, sub: "行0=H0 · 行1=H1", vals: [8, 9, 10, 11] }
        ]
      },
      bnsd: {
        shape: "[1,2,3,2]", stride: "(12,2,4,1)", contig: false,
        storage: rawStorage, storageLabel: "底层 1D storage #1（12 槽 · 仍与输入共享）",
        share: "storage #1（零拷贝）",
        note: "permute(0, 2, 1, 3)：Head 0 全蓝、Head 1 全橙，逻辑正确；因未搬动存储，stride 变为 (12,2,4,1) 非连续。",
        panels: [
          { title: "Head 0（3×2）", cols: 2, sub: "token 0/1/2 · 全蓝", vals: [0, 1, 4, 5, 8, 9] },
          { title: "Head 1（3×2）", cols: 2, sub: "token 0/1/2 · 全橙", vals: [2, 3, 6, 7, 10, 11] }
        ]
      },
      contig: {
        shape: "[1,2,3,2]", stride: "(12,6,2,1)", contig: true,
        storage: contigStorage, storageLabel: "底层 1D storage #2（新分配拷贝 · 蓝块与橙块各自紧邻）",
        share: "storage #2（独立新拷贝）",
        note: "heads.contiguous()：逻辑视图与 BNSD 完全一致，但物理存储已按头重排为先 6 个蓝槽、再 6 个橙槽。",
        panels: [
          { title: "Head 0（3×2）", cols: 2, sub: "物理槽 0~5 · 连续", vals: [0, 1, 4, 5, 8, 9] },
          { title: "Head 1（3×2）", cols: 2, sub: "物理槽 6~11 · 连续", vals: [2, 3, 6, 7, 10, 11] }
        ]
      },
      wrong: {
        shape: "[1,2,3,2]", stride: "(12,6,2,1)", contig: true, error: true,
        storage: rawStorage, storageLabel: "底层 1D storage #1（直接按顺序硬切，未换轴）",
        share: "storage #1（零拷贝但语义错）",
        note: "错误写法 x.reshape(1, 2, 3, 2)：shape 合法且连续，但 Head 0 混入了蓝橙两类特征——shape 对 ≠ 元素对！",
        panels: [
          { title: "错误的“Head 0”（3×2）", cols: 2, sub: "蓝橙混杂 · 跨头串味", vals: [0, 1, 2, 3, 4, 5] },
          { title: "错误的“Head 1”（3×2）", cols: 2, sub: "蓝橙混杂 · 跨头串味", vals: [6, 7, 8, 9, 10, 11] }
        ]
      }
    };

    var tabs = figure.querySelectorAll("[data-heads-step]");
    var viewBox = figure.querySelector("[data-heads-view]");
    var stripLabel = figure.querySelector("[data-heads-storage-label]");
    var stripBox = figure.querySelector("[data-heads-storage]");
    var metaBox = figure.querySelector("[data-heads-meta]");
    var noteBox = figure.querySelector("[data-heads-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!viewBox || !stripBox || !noteBox) return;

    function colorOf(v) { return (v % 4) < 2 ? "is-part-a" : "is-part-b"; }

    function render(stepKey) {
      var st = steps[stepKey];
      setTabs(tabs, "data-heads-step", stepKey);
      viewBox.textContent = "";
      var pair = el("div", "learn-tensor-pair");
      st.panels.forEach(function (p) {
        var item = el("div", "learn-math-item");
        item.appendChild(el("strong", "", p.title));
        var mat = el("div", "learn-matrix learn-matrix-cols-" + p.cols);
        p.vals.forEach(function (v) { mat.appendChild(el("span", "learn-matrix-cell " + colorOf(v), v)); });
        item.appendChild(mat);
        item.appendChild(el("small", "", p.sub));
        pair.appendChild(item);
      });
      viewBox.appendChild(pair);

      stripLabel.textContent = st.storageLabel;
      stripBox.textContent = "";
      st.storage.forEach(function (v, idx) {
        var slot = el("span", "learn-tensor-slot " + colorOf(v));
        slot.appendChild(el("small", "", idx));
        slot.appendChild(el("b", "", v));
        stripBox.appendChild(slot);
      });

      metaBox.textContent = "";
      addBadge(metaBox, "view shape: ", st.shape, "");
      addBadge(metaBox, "stride: ", st.stride, "");
      addBadge(metaBox, st.contig ? "标准连续" : "非连续", undefined, st.contig ? "" : "is-warn");
      addBadge(metaBox, st.share, undefined, st.error ? "is-err" : "");
      if (st.error) addBadge(metaBox, "元素错位！", undefined, "is-err");
      noteBox.textContent = st.note;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () {
        var key = tab.getAttribute("data-heads-step");
        if (steps[key]) render(key);
      });
    });
    render("bnsd");
  });

  document.querySelectorAll('[data-tensor-diagram="ops"]').forEach(function (figure) {
    var tabs = figure.querySelectorAll("[data-op-tab]");
    var panels = figure.querySelectorAll("[data-op-panel]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !panels.length) return;
    function activate(key) {
      setTabs(tabs, "data-op-tab", key);
      panels.forEach(function (p) { p.hidden = p.getAttribute("data-op-panel") !== key; });
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (tab) { tab.addEventListener("click", function () { activate(tab.getAttribute("data-op-tab")); }); });
    activate("qkv");
  });

  /* =========================================================
     3. 概率基础：后处理采样实验室 / 投机解码拒绝采样
     ========================================================= */
  document.querySelectorAll('[data-prob-diagram="sampling"]').forEach(function (figure) {
    var presets = {
      balanced: [
        { tok: "的", z: 3.2 }, { tok: "模型", z: 2.6 }, { tok: "系统", z: 2.0 },
        { tok: "张量", z: 1.3 }, { tok: "算子", z: 0.4 }, { tok: "苹果", z: -0.8 }
      ],
      sharp: [
        { tok: "的", z: 5.4 }, { tok: "模型", z: 2.3 }, { tok: "系统", z: 1.5 },
        { tok: "张量", z: 0.8 }, { tok: "算子", z: 0.1 }, { tok: "苹果", z: -1.2 }
      ],
      flat: [
        { tok: "的", z: 2.2 }, { tok: "模型", z: 2.0 }, { tok: "系统", z: 1.85 },
        { tok: "张量", z: 1.65 }, { tok: "算子", z: 1.4 }, { tok: "苹果", z: 0.9 }
      ]
    };

    var presetContexts = {
      balanced: "当前上文：「大模型推理引擎负责调度并加速整个推理的运行，核心组件包括 ___」（常规分布：多个合理候选竞争，上文已出现「的」）",
      sharp: "当前上文：「Attention 机制核心是计算 Query 和 Key ___」（高置信分布：语法强约束下「的」几乎一枝独秀）",
      flat: "当前上文：「接下来我们重点讨论推理优化中常见 ___」（平缓不确定：多个候选分数接近，高温下易混入长尾噪声词「苹果」）"
    };
    var contextBox = figure.querySelector("[data-prob-context]");
    var presetBtns = figure.querySelectorAll("[data-prob-preset]");
    var tempBtns = figure.querySelectorAll("[data-prob-temp]");
    var topkBtns = figure.querySelectorAll("[data-prob-topk]");
    var toppBtns = figure.querySelectorAll("[data-prob-topp]");
    var minpBtns = figure.querySelectorAll("[data-prob-minp]");
    var repBtn = figure.querySelector("[data-prob-rep]");
    var barsBox = figure.querySelector("[data-prob-bars]");
    var metaBox = figure.querySelector("[data-prob-meta]");
    var noteBox = figure.querySelector("[data-prob-note]");
    if (!barsBox || !metaBox) return;

    figure.querySelectorAll(".learn-math-control, .learn-prob-controls").forEach(function (c) { c.hidden = false; });

    var state = { preset: "balanced", temp: 1.0, topk: 0, topp: 1.0, minp: 0, rep: false };

    function render() {
      if (contextBox && presetContexts[state.preset]) {
        contextBox.textContent = presetContexts[state.preset];
      }
      presetBtns.forEach(function (b) { b.classList.toggle("is-active", b.getAttribute("data-prob-preset") === state.preset); });
      tempBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-prob-temp")) === state.temp); });
      topkBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-prob-topk")) === state.topk); });
      toppBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-prob-topp")) === state.topp); });
      minpBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-prob-minp")) === state.minp); });
      if (repBtn) {
        repBtn.classList.toggle("is-active", state.rep);
        repBtn.setAttribute("aria-pressed", state.rep ? "true" : "false");
      }

      // 0. 计算原始 Softmax 基准分布（τ=1.0、无惩罚、无截断），便于任意调参时对照
      var rawBase = presets[state.preset];
      var rawMax = rawBase.reduce(function (acc, it) { return Math.max(acc, it.z); }, -Infinity);
      var rawExps = rawBase.map(function (it) { return Math.exp(it.z - rawMax); });
      var rawSum = rawExps.reduce(function (a, b) { return a + b; }, 0);
      var rawProbs = rawExps.map(function (e) { return e / rawSum; });
      var isModified = (state.temp !== 1.0) || (state.topk > 0) || (state.topp < 1.0) || (state.minp > 0) || state.rep;

      // 1. 重复惩罚（在 logits 阶段施加于 "的"）
      var items = rawBase.map(function (it, idx) {
        var penalized = state.rep && idx === 0;
        var zAdj = penalized ? (it.z > 0 ? it.z / 1.5 : it.z * 1.5) : it.z;
        return { tok: it.tok, z: zAdj, rawZ: it.z, rawP: rawProbs[idx], penalized: penalized };
      });
      items.sort(function (a, b) { return b.z - a.z; });

      var probs, kept, reasons;
      if (state.temp === 0) {
        probs = items.map(function (_, i) { return i === 0 ? 1.0 : 0.0; });
        kept = items.map(function (_, i) { return i === 0; });
        reasons = items.map(function (_, i) { return i === 0 ? "贪心选中" : "贪心丢弃"; });
      } else {
        var m = items[0].z;
        var exps = items.map(function (it) { return Math.exp((it.z - m) / state.temp); });
        var sumE = exps.reduce(function (a, b) { return a + b; }, 0);
        probs = exps.map(function (e) { return e / sumE; });
        kept = items.map(function () { return true; });
        reasons = items.map(function () { return "保留"; });

        if (state.topk > 0) {
          for (var i = state.topk; i < items.length; i++) {
            kept[i] = false;
            reasons[i] = "Top-k 截断";
          }
        }
        if (state.topp < 1.0) {
          var cum = 0;
          for (var j = 0; j < items.length; j++) {
            if (!kept[j]) continue;
            if (j > 0 && cum >= state.topp) {
              kept[j] = false;
              reasons[j] = "Top-p 截断";
            } else {
              cum += probs[j];
            }
          }
        }
        if (state.minp > 0) {
          var pMax = probs[0];
          var thr = state.minp * pMax;
          for (var k = 1; k < items.length; k++) {
            if (kept[k] && probs[k] < thr) {
              kept[k] = false;
              reasons[k] = "Min-p 截断";
            }
          }
        }
      }

      var keptMass = 0;
      for (var t = 0; t < items.length; t++) if (kept[t]) keptMass += probs[t];
      var finalProbs = items.map(function (_, idx) { return kept[idx] ? (probs[idx] / (keptMass || 1)) : 0; });

      var entropy = 0;
      var keptCount = 0;
      finalProbs.forEach(function (fp, idx) {
        if (kept[idx]) keptCount++;
        if (fp > 1e-12) entropy -= fp * Math.log(fp);
      });
      var ppl = Math.exp(entropy);

      barsBox.textContent = "";
      items.forEach(function (it, idx) {
        var row = el("div", "learn-prob-row" + (kept[idx] ? "" : " is-cut"));
        var tokSpan = el("span", "learn-prob-tok");
        tokSpan.appendChild(el("b", "", it.tok));
        tokSpan.appendChild(el("small", "", "z=" + it.z.toFixed(1)));
        row.appendChild(tokSpan);

        var track = el("span", "learn-prob-track");
        if (isModified) {
          var rawBar = el("span", "learn-prob-raw");
          rawBar.style.width = (it.rawP * 100).toFixed(1) + "%";
          rawBar.title = "原始 Softmax (τ=1.0): " + (it.rawP * 100).toFixed(1) + "%";
          track.appendChild(rawBar);
        }
        var fillCls = "learn-prob-fill " + (!kept[idx] ? "is-unused-fill" : (it.penalized ? "is-part-b" : "is-part-a"));
        var fill = el("span", fillCls);
        fill.style.width = (finalProbs[idx] * 100).toFixed(1) + "%";
        track.appendChild(fill);
        row.appendChild(track);

        var valText = isModified
          ? ("原" + (it.rawP * 100).toFixed(1) + "% → " + (finalProbs[idx] * 100).toFixed(1) + "%")
          : ((finalProbs[idx] * 100).toFixed(1) + "%");
        row.appendChild(el("span", "learn-prob-val", valText));
        row.appendChild(el("span", "learn-prob-tag", reasons[idx]));
        barsBox.appendChild(row);
      });

      metaBox.textContent = "";
      addBadge(metaBox, "有效候选: ", keptCount + " / " + items.length, "");
      addBadge(metaBox, "最高概率 p_max: ", (finalProbs[0] * 100).toFixed(1) + "%", "");
      addBadge(metaBox, "截断前保留质量: ", (keptMass * 100).toFixed(1) + "%", keptMass < 0.999 ? "is-warn" : "");
      addBadge(metaBox, "等效困惑度 exp(H): ", ppl.toFixed(2), "");

      if (state.temp === 0) {
        noteBox.textContent = "τ = 0 走贪心（argmax）路径：100% 选中最高分候选「" + items[0].tok + "」，等效困惑度退化为 1.00。";
      } else {
        var parts = ["τ = " + state.temp];
        if (state.rep) parts.push("对“的”施加 1.5× 重复惩罚（排名可能下移）");
        if (state.topk > 0) parts.push("Top-k=" + state.topk);
        if (state.topp < 1) parts.push("Top-p=" + state.topp);
        if (state.minp > 0) parts.push("Min-p=" + state.minp + " (阈值=" + (state.minp * probs[0] * 100).toFixed(1) + "%)");
        noteBox.textContent = "当前管线：" + parts.join(" · ") + " → 重归一化后保留 " + keptCount + " 个候选。";
      }
    }

    presetBtns.forEach(function (b) { b.addEventListener("click", function () { state.preset = b.getAttribute("data-prob-preset"); render(); }); });
    tempBtns.forEach(function (b) { b.addEventListener("click", function () { state.temp = Number(b.getAttribute("data-prob-temp")); render(); }); });
    topkBtns.forEach(function (b) { b.addEventListener("click", function () { state.topk = Number(b.getAttribute("data-prob-topk")); render(); }); });
    toppBtns.forEach(function (b) { b.addEventListener("click", function () { state.topp = Number(b.getAttribute("data-prob-topp")); render(); }); });
    minpBtns.forEach(function (b) { b.addEventListener("click", function () { state.minp = Number(b.getAttribute("data-prob-minp")); render(); }); });
    if (repBtn) repBtn.addEventListener("click", function () { state.rep = !state.rep; render(); });
    render();
  });

  document.querySelectorAll("#tile-scale").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),set=(k,v)=>el(k).textContent=v;
    const target=document.getElementById("tile-scale-topic");
    if(target)target.after(root);
    let group=true;
    const buttons=root.querySelectorAll("[data-scale]"),vec=v=>"["+v.join(", ")+"]";
    function draw(){
      const k=+el("bk").value,scales=[[0.5,1],group?[1,0.5]:[0.5,1]];
      buttons.forEach(b=>b.setAttribute("aria-pressed",(b.dataset.scale==="group")===group));
      const x=[1,2,1,2],w=[[2,1,2,1],[1,1,-1,-1]],answer=[0,0],raw=[0,0],tile=[];
      for(let i=0;i<4;i+=k)tile.push("["+i+", "+(i+k)+")");
      set("tiles",tile.join(" → ")+(k===4&&group?" · 一个 tile 跨两组，不能先合并":""));
      scales.forEach((s,g)=>{
        const i=g*2,p=w.map(col=>col[i]*x[i]+col[i+1]*x[i+1]);
        const val=p.map((n,j)=>n*0.5*s[j]);
        val.forEach((n,j)=>{answer[j]+=n;raw[j]+=p[j];});
        set(g?"right":"left","K "+i+"–"+(i+1)+" · 部分和 "+vec(p)+" × 0.5 × "+vec(s)+" → "+vec(val));
      });
      set("wrong","先合整数 "+vec(raw)+"，再套首组 scale → [2, 0]。"+(group?"第二列 3 与 −3 被提前抵消。":"两段共用列缩放，结果一致。"));
      set("total","Restore → Sum · Y = "+vec(answer));
    }
    buttons.forEach(b=>b.onclick=()=>{group=b.dataset.scale==="group";draw();});
    el("bk").onchange=draw;
    draw();root.hidden=false;
  });

  document.querySelectorAll("#page-map").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),set=(k,v)=>el(k).textContent=v;
    const target=document.getElementById("page-map-topic");
    if(target)target.after(root);
    let layout=0;
    const tabs=root.querySelectorAll("[data-layout]");
    function draw(){
      const q=+el("query").value,table=[[2,0,3],[0,3,1]][layout],page=i=>Math.floor(i/4),slot=i=>table[page(i)]*4+i%4;
      tabs.forEach(btn=>btn.setAttribute("aria-pressed",+btn.dataset.layout===layout));
      set("addr","q="+q+" → 逻辑页 "+page(q)+"，偏移 "+q%4+" → 物理页 "+table[page(q)]+" → 槽 "+slot(q));
      const cells=Array.from({length:16},(_,i)=>{
        const p=table.indexOf(page(i)),t=p*4+i%4;
        const text=p<0?"未分配":t>8?"未写":t>q?"遮 "+t:"读 "+t;
        return '<span data-slot="'+i+'" class="'+(t===q?"here ":"")+(t>=0&&t<=q?"seen":"")+'">槽 '+i+'<br>'+text+'</span>';
      });
      el("pages").innerHTML=cells.join("");
      const keys=Array.from({length:q+1},(_,i)=>i);
      set("order","位置 0–"+q+" → 槽 "+keys.map(slot).join("、"));
      set("value","Output · ("+keys.join(" + ")+") / "+keys.length+" = "+keys.reduce((s,i)=>s+i,0)/keys.length);
    }
    tabs.forEach(btn=>btn.onclick=()=>{layout=+btn.dataset.layout;draw();});
    el("query").oninput=draw;el("tail").onclick=()=>{el("query").value=8;draw();};
    draw();root.hidden=false;
  });

  document.querySelectorAll("#expert-rows").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),set=(k,v)=>el(k).textContent=v;
    const target=document.getElementById("expert-rows-topic");
    if(target)target.after(root);
    let skew=true;
    const sets=root.querySelectorAll("[data-set]");
    function draw(){
      sets.forEach(btn=>btn.setAttribute("aria-pressed",(btn.dataset.set==="skew")===skew));
      const pairs=skew?["01","01","01","01","02","02","03","12"]:["01","01","01","01","23","23","23","23"];
      const groups=[[],[],[],[]],id=+el("eid").value,k=+el("align").value;
      set("route",pairs.map((pair,i)=>{
        const c="ABCDEFGH"[i];for(const e of pair)groups[+e].push(c);
        return c+"→"+pair;
      }).join(" · "));
      let start=0,offset=0;
      const ends=[],area=el("experts");area.replaceChildren();
      groups.forEach((g,i)=>{
        const n=g.length,m=Math.ceil(n/k)*k;
        const row=document.createElement("div");row.className="unit"+(id===i?" memory":"");
        row.innerHTML="E"+i+" · "+n+" → "+m+" 行<div class=slots>"+Array.from({length:m},(_,j)=>j<n?"<b>"+g[j]+"</b>":"<i>空</i>").join("")+"</div>";
        area.appendChild(row);
        if(i===id)set("segment","E"+i+" · 原区间 ["+start+", "+(start+n)+") → 对齐后有效 ["+offset+", "+(offset+n)+")"+(m===n?"，无占位":"，占位 ["+(offset+n)+", "+(offset+m)+")"));
        start+=n;offset+=m;ends.push(start);
      });
      set("bound","Count ["+groups.map(g=>g.length).join(", ")+"] → End ["+ends.join(", ")+"]");
      set("eff","有效 "+start+" / "+offset+" 行 · 占位 "+(offset-start)+" 行 · 有效占比 "+Number((100*start/offset).toFixed(2))+"%");
    }
    sets.forEach(btn=>btn.onclick=()=>{skew=btn.dataset.set==="skew";draw();});
    el("eid").onchange=el("align").onchange=draw;
    draw();root.hidden=false;
  });

  document.querySelectorAll("#resume-kv").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),set=(k,v)=>el(k).textContent=v;
    const target=document.getElementById("resume-kv-topic");
    if(target)target.after(root);
    let step=1;
    const buttons=root.querySelectorAll("[data-phase]");
    function draw(){
      const size=+el("pool").value,pre=size===3,paused=pre&&(step===1||step===2);
      const a=step===0?2:step===1?3:0,b=paused?0:step===3&&!pre?2:1;
      buttons.forEach(btn=>btn.setAttribute("aria-pressed",+btn.dataset.phase===step));
      set("reqa",step<2?"A · RUNNING · 已算 / 已知 8 / 9":"A · 结束 · 已算 9，EOS 无需再写 KV");
      const state=paused?"PREEMPTED · 0 / 4":step===3&&!pre?"RUNNING · 5 / 6":step===3||step===2?"RUNNING · 4 / 5":"RUNNING · 3 / 4";
      set("reqb","B · "+state);
      el("blocks").innerHTML=Array.from({length:size},(_,i)=>i<a?"<b>A</b>":i<a+b?"<b class=own>B</b>":"<span>空</span>").join("");
      const used=step===0?0:step===3?(pre?4:1):pre?1:2;
      set("budgetline","空闲 "+(size-a-b)+" 块 · "+(step===3?"下轮":"本轮")+"预算 "+used+" / 4 · 余 "+(4-used));
      set("explain",[
        "A 的两块刚好写满。B 的一块还空一格，但不能借给 A。",
        pre?"A 需要第 3 块。先抢占队尾 B，释放其块，再给 A。剩余 3 个预算不再准入 B。":"A 直接获得空闲块，B 在自己的尾块追加。两者各排入 1 个位置。",
        pre?"A 完成后释放 3 块。B 仍在等待队列，保留 4 个 token ID，无本地 KV。":"A 释放 3 块，B 保留 4 个 KV，刚生成第 5 个 token。",
        pre?"B 回到 RUNNING。重算 3 个位置，首次计算第 4 个，新增 1 个输出。":"B 不用重算。第 5 个位置首次写入第二块，再生成 1 个 token。"
      ][step]);
    }
    el("pool").onchange=draw;buttons.forEach(btn=>btn.onclick=()=>{step=+btn.dataset.phase;draw();});
    draw();root.hidden=false;
  });

  document.querySelectorAll("#gate-traffic").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),set=(k,v)=>el(k).textContent=v;
    const target=document.getElementById("gate-traffic-topic");
    if(target)target.after(root);
    function draw(){
      const m=+el("m").value,n=+el("n").value,copy=el("layout").value==="copy",u=m*n*2;
      const size=k=>Number((k*u/1024).toFixed(4))+" KiB";
      set("shape","X ["+m+", "+2*n+"] · U = "+u+" B · 输出行 "+n*2+" B");
      set("parts","读 gate、up 与写出结果共 3U。SiLU 输出、限幅后的 gate 与 up 额外读写 6U，共 "+size(9)+"。");
      set("fused",(copy?"连续化另读写 4U（"+size(4)+"）。":"连续输入无需复制。")+(n%16?"输出行未对齐 32 B。":"每行一次读入两半，写回结果，合计 3U = "+size(3)+"。"));
      set("total",n%16?"停止 · N 不是 16 的倍数，触发对齐断言。":"Y ["+m+", "+n+"] · 含准备共 "+size(copy?7:3)+"。对比可直接读原布局的拆分模型，少 "+size(copy?2:6)+"。");
    }
    root.querySelectorAll("select").forEach(x=>x.onchange=draw);
    draw();root.hidden=false;
  });

  document.querySelectorAll("#mla-layout").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),set=(k,v)=>el(k).textContent=v;
    const target=document.getElementById("mla-layout-topic");
    if(target)target.after(root);
    let decode=false;
    const buttons=root.querySelectorAll("[data-mode]");
    function draw(){
      const l=+el("len").value,t=decode?1:l,s=decode?l+1:l;
      buttons.forEach(b=>b.setAttribute("aria-pressed",String(+b.dataset.mode===Number(decode))));
      set("shape","X ["+t+", 2048] → Q ["+t+", 16, 128 + 64]"+(decode?" → 内容分量 128 → 512，位置分量不变。":"，逐行按因果掩码计算。"));
      set("write",(decode?"保留前 "+l+" 项，追加 1 项":"写入 "+l+" 项")+" → ["+s+", 512 + 64] · 每项 1152 B，共 "+(s*1.125)+" KiB。");
      set("kind",decode?"↓ FIA v2 · Absorbed":"↓ FIA · Expanded");
      set("read",decode?"页表定位 "+s+" 项。K 内容与 V 都取同一份 latent，64 维位置键只参与打分。":"本段 latent → K ["+l+", 16, 128] 与 V ["+l+", 16, 128]。位置键跨头共享，K 逻辑宽度 192。");
      set("result",(decode?"加权和 [1, 16, 512] → Value 投影 → ":"每头直接输出 → ")+"["+t+", 16, 128] → O Projection → ["+t+", 2048]");
    }
    buttons.forEach(b=>b.onclick=()=>{decode=b.dataset.mode==="1";draw()});
    el("len").onchange=draw;
    draw();root.hidden=false;
  });

  document.querySelectorAll("#norm-dispatch").forEach(root=>{
    const node=k=>root.querySelector("[data-n"+k+"]");
    const inputs=root.querySelectorAll("select");
    function draw(){
      const residual=+node("r").value,cap=node("d").value==="A3",ext=+node("e").value;
      const bias=+node("b").value,rows=+node("t").value;
      const path=!residual?"plain":ext&&cap?"custom":"native";
      const post=bias&&path!=="custom";
      node("why").textContent=!residual?"无 residual，直接走单输入接口。":
        !ext?"扩展检查为 False，保留原生 Add + RMSNorm。":
        cap?"A3 支持 ADD_RMS_NORM_BIAS_OP，扩展可用。":"A6 缺少 ADD_RMS_NORM_BIAS_OP，保留原生 Add + RMSNorm。";
      root.querySelectorAll("[data-path]").forEach(el=>el.setAttribute("aria-current",el.dataset.path===path));
      node("bias").textContent=!bias?"无 bias，无需相加。":post?"↓ Bias · 再调用 y.add_(bias)":"↓ Bias · 在同一接口内传入偏置";
      const s=residual?[1,1,1,3]:[1,1,1,1],mean=s.reduce((acc,x)=>acc+x*x,0)/s.length;
      const y=s.map(x=>(x/Math.sqrt(mean+1e-6)+bias*0.5).toFixed(5));
      node("ret").textContent="Output · "+(residual?"(y, s)":"y")+" · 每个张量 ["+rows+", 4096]";
      node("calc").textContent=(residual?"s = x + r":"s = x")+" = ["+s.join(", ")+"…]，均方 "+mean+"。y = s / √("+mean+" + ε)"+(bias?" + 0.5":"")+" ≈ ["+y.join(", ")+"…]";
      const kb=rows*4096*2/1024;
      node("bytes").textContent="单张量 "+kb+" KiB。"+(post?"后加偏置读、写 y 各一次，共 "+(2*kb)+" KiB。":"独立后加偏置的额外读写为 0 KiB。");
    }
    inputs.forEach(el=>el.onchange=draw);
    node("reset").onclick=()=>{inputs.forEach(el=>el.selectedIndex=0);draw();};
    const title=document.getElementById("norm-source");
    if(title?.nextElementSibling?.matches("p"))title.nextElementSibling.after(root);
    draw();root.hidden=false;
  });

  document.querySelectorAll("#dcp-merge").forEach(root=>{
    const el=k=>root.querySelector("[data-"+k+"]"),buttons=root.querySelectorAll("[data-dcp]");
    const fmt=x=>String(+x.toFixed(4)),list=v=>"["+v.map(fmt).join(", ")+"]";
    function reduce(scores,values){
      const max=Math.max(...scores),terms=scores.map(x=>Math.exp(x-max));
      const den=terms.reduce((a,b)=>a+b,0),w=terms.map(x=>x/den);
      return {max,den,w,lse:max+Math.log(den),out:w.reduce((y,x,i)=>y+x*values[i],0)};
    }
    function paint(mode){
      buttons.forEach(b=>b.setAttribute("aria-pressed",b.dataset.dcp===mode));
      const expA=[1,3],expB={base:[6,2],equal:[3,1],one:[6],empty:[]}[mode];
      const va=[0,4],vb=[8,0].slice(0,expB.length);
      const sa=expA.map(Math.log),sb=expB.map(Math.log);
      const a=reduce(sa,va),b=sb.length?reduce(sb,vb):null;
      function local(name,r,e,v){
        const caption="<b>Rank "+name+" · "+e.length+" 个有效位置</b>";
        if(!r)return caption+"无有效 key，Z = 0，LSE = −∞。不计算局部输出，合并时跳过。";
        return caption+"s = "+e.map(n=>n===1?"0":"ln "+n).join("，")+"<br>V = "+list(v)+
          "<br>m = "+fmt(r.max)+" · Z = "+fmt(r.den)+"<br>Softmax "+list(r.w)+
          "<br>O = "+fmt(r.out)+" · LSE = ln "+e.reduce((x,y)=>x+y)+" ≈ "+fmt(r.lse);
      }
      el("ranka").innerHTML=local("A",a,expA,va);el("rankb").innerHTML=local("B",b,expB,vb);
      const shards=b?[a,b]:[a],merge=reduce(shards.map(t=>t.lse),shards.map(t=>t.out));
      const direct=reduce(sa.concat(sb),va.concat(vb)),w=merge.w;
      const masses=[4,expB.reduce((x,y)=>x+y,0)];
      el("global").textContent="全局 LSE = ln ("+masses.join(" + ")+") ≈ "+fmt(merge.lse);
      root.querySelectorAll(".share span").forEach((s,i)=>s.style.width=(w[i]||0)*100+"%");
      el("weights").textContent="各卡权重 exp(LSEᵢ − 全局 LSE) · A "+fmt(w[0])+" / B "+fmt(w[1]||0);
      el("answer").textContent="合并输出 "+fmt(merge.out)+(b?" · 简单平均 "+fmt((a.out+b.out)/2):" · B 无局部均值");
      el("why").textContent={base:"两边各有两个位置，但指数和为 4 与 8。B 占 ⅔，不能各取一半。",equal:"B 的局部比例和输出没变，指数和从 8 降到 4。此时两卡恰好等权。",one:"B 只剩一个位置，指数和仍大于 A。有效位置个数不能代替权重。",empty:"A 占全部权重。先排除空片，避免未定义的局部结果污染合并。"}[mode];
      el("direct").textContent="全局权重 "+list(direct.w)+" · V "+list(va.concat(vb))+" → 直接输出 "+fmt(direct.out)+"，与合并差值 "+fmt(Math.abs(direct.out-merge.out))+"（四舍五入）。";
    }
    const section=document.getElementById("12-dcpdecode-context-parallel多卡并行扫-1m-历史-kv");
    if(section?.nextElementSibling?.matches("p"))section.nextElementSibling.after(root);
    buttons.forEach(b=>b.onclick=()=>paint(b.dataset.dcp));
    paint("base");root.hidden=false;
  });

  document.querySelectorAll("#spec-slots").forEach(root=>{
    const get=key=>root.querySelector("[data-"+key+"]"), buttons=root.querySelectorAll("[data-phase]");
    let phase=2;
    function paint(){
      const m=Number(get("accept").value),end=11+m,last=m===4?"bonus":"c"+(m+1);
      const inputs=["x","d1","d2","d3","d4"],issued=inputs.slice(1,1+m).concat(last);
      buttons.forEach(btn=>btn.setAttribute("aria-pressed",+btn.dataset.phase===phase));
      const why=m===4?"全部接受，p5 采出 bonus。":"d"+(m+1)+" 首拒，从第 "+(m+1)+" 行残差分布补采 "+last+"。";
      get("explain").textContent=[
        "草稿器只提议候选。本轮还没执行目标前向。",
        "输入 x 和四个草稿，一次前向得到五行 logits。x 对应 p1，d4 对应 p5。已写的候选仍待验证。",
        why+" 校正进度 15 − "+(4-m)+" = "+end+"。",
        last+" 作为新输入，"+(m===4?"写入空槽 15。":"覆盖槽 "+end+" 的 d"+(m+1)+"。")
      ][phase];
      const grid=get("rows");grid.replaceChildren();
      for(let pos=10;pos<=15;pos++){
        const i=pos-10,row=document.createElement("div");
        let token="—",label="空",state="empty";
        if(phase===3&&pos===end){token=last;label="新写有效";state="good";}
        else if(phase>0&&i<5){
          token=inputs[i];
          if(phase===1){label="已写 → p"+(i+1);state="trial";}
          else if(pos<end){label=i?"接受有效":"末词有效";state="good";}
          else{label=pos===end?"拒绝失效":"后续失效";state="stale";}
        }
        row.className="slot";row.dataset.state=state;
        row.innerHTML="<span>"+pos+"</span><b>"+token+"</b><span>"+label+"</span>";
        grid.appendChild(row);
      }
      get("valid").textContent=phase===1?"目标已写至 14 · 等待确认":"有效 KV · "+(phase===0?10:end+Number(phase===3))+" 个";
      get("issued").textContent=phase<2?"尚未提交新 token":"本轮新增 "+issued.length+" 个 · "+issued.join(" → ");
      get("pending").textContent=phase<2?"x 已经发出，不重复计数。":phase===2?last+" 已发出，尚无目标 KV。下一次输入位置 "+end+"。":"只补算 "+last+"，没有重复发出它。";
    }
    buttons.forEach(b=>b.onclick=()=>{phase=+b.dataset.phase;paint();});
    get("accept").onchange=()=>{phase=2;paint();};
    root.hidden=false;paint();
  });

  document.querySelectorAll('[data-prob-diagram="speculative"]').forEach(function (figure) {
    var tokens = [
      { tok: "推理", p: 0.45, q: 0.30, r: 0.60 },
      { tok: "加速", p: 0.20, q: 0.40, r: 0.00 },
      { tok: "矩阵", p: 0.20, q: 0.15, r: 0.20 },
      { tok: "带宽", p: 0.10, q: 0.05, r: 0.20 },
      { tok: "苹果", p: 0.05, q: 0.10, r: 0.00 }
    ];
    var tabs = figure.querySelectorAll("[data-spec-tok]");
    var cols = figure.querySelectorAll("[data-spec-col]");
    var metaBox = figure.querySelector("[data-spec-meta]");
    var noteBox = figure.querySelector("[data-spec-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !metaBox) return;

    function select(idx) {
      var t = tokens[idx];
      setTabs(tabs, "data-spec-tok", String(idx));
      cols.forEach(function (c) { c.classList.toggle("is-selected", Number(c.getAttribute("data-spec-col")) === idx); });
      var acc = Math.min(1.0, t.p / t.q);
      var rej = 1.0 - acc;
      metaBox.textContent = "";
      addBadge(metaBox, 'Target p("' + t.tok + '"): ', t.p.toFixed(2), "");
      addBadge(metaBox, 'Draft q("' + t.tok + '"): ', t.q.toFixed(2), "");
      addBadge(metaBox, "接受概率 min(1, p/q): ", (acc * 100).toFixed(1) + "%", rej > 0 ? "is-warn" : "");
      addBadge(metaBox, "拒绝转残差重采样: ", (rej * 100).toFixed(1) + "%", "");
      if (rej === 0) {
        noteBox.textContent = "Draft 对「" + t.tok + "」比大模型更保守（q=" + t.q.toFixed(2) + " ≤ p=" + t.p.toFixed(2) + "）：直接 100% 接受，零浪费！";
      } else {
        noteBox.textContent = "Draft 对「" + t.tok + "」过于乐观（q=" + t.q.toFixed(2) + " > p=" + t.p.toFixed(2) + "）：以 p/q = " + (acc * 100).toFixed(0) + "% 概率接受；若拒绝，则从残差分布（推理 60% / 矩阵 20% / 带宽 20%）补抽一个 token。";
      }
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { select(Number(btn.getAttribute("data-spec-tok"))); }); });
    cols.forEach(function (col) { col.addEventListener("click", function () { select(Number(col.getAttribute("data-spec-col"))); }); });
    select(1);
  });

  /* =========================================================
     4. 数值格式：位宽布局 / 量化映射 / W-A-C 方案对照
     ========================================================= */
  document.querySelectorAll('[data-num-diagram="bits"]').forEach(function (figure) {
    var fmts = {
      fp32: { w: "32 bit (4 B)", layout: "1S + 8E + 23M", max: "≈ 3.40 × 10³⁸", role: "累加器 / Norm / Softmax", cells: [["S", 1, "is-part-d"], ["E", 8, "is-part-a"], ["M", 12, "is-part-b", "23M (示意12格)"]], note: "FP32 兼具超大动态范围与约 7 位十进制精度，是矩阵乘内部累加与数值稳定计算的黄金基准。" },
      fp16: { w: "16 bit (2 B)", layout: "1S + 5E + 10M", max: "65504", role: "半精度权重/激活", cells: [["S", 1, "is-part-d"], ["E", 5, "is-part-a"], ["M", 10, "is-part-b"]], note: "FP16 尾数比 BF16 更细（10 位），但指数只有 5 位：激活或点积过大有上溢风险，结果取决于舍入方式。" },
      bf16: { w: "16 bit (2 B)", layout: "1S + 8E + 7M", max: "≈ 3.39 × 10³⁸", role: "主流权重与激活存储", cells: [["S", 1, "is-part-d"], ["E", 8, "is-part-a"], ["M", 7, "is-part-b"]], note: "BF16 与 FP32 拥有相同的 8 位指数，动态范围接近；代价是尾数缩减到 7 位（约 2~3 位有效十进制数字）。" },
      fp8e4m3: { w: "8 bit (1 B)", layout: "1S + 4E + 3M", max: "448", role: "前向推理权重/激活/KV", cells: [["S", 1, "is-part-d"], ["E", 4, "is-part-a"], ["M", 3, "is-part-b"]], note: "FP8 E4M3 把更多比特留给尾数，相对精度优于 E5M2，搭配外置 per-tensor/per-group scale 是当前 FP8 推理主力。" },
      fp8e5m2: { w: "8 bit (1 B)", layout: "1S + 5E + 2M", max: "57344", role: "大动态范围张量 / 梯度", cells: [["S", 1, "is-part-d"], ["E", 5, "is-part-a"], ["M", 2, "is-part-b"]], note: "FP8 E5M2 指数位与 FP16 相同、动态范围很大，但尾数仅 2 位，相邻可表示数步长较粗。" },
      int8: { w: "8 bit (1 B)", layout: "8 bit 定点整数", max: "[-128, 127]", role: "W8A8 / KV8 线性量化", cells: [["I", 8, "is-part-c"]], note: "INT8 没有指数位，256 个刻度等距分布；必须配合外置浮点 scale 才能表示小数或大数。" },
      int4: { w: "4 bit (0.5 B)", layout: "4 bit 定点整数", max: "[-8, 7]", role: "W4A16 / W4A8 极致权重压缩", cells: [["I", 4, "is-part-c"]], note: "INT4 只有 16 个离散值（2 个数打包进 1 字节），分组可降低局部舍入误差，也增加元数据。" },
      mxfp4: { w: "4.25 bit/元素 (4+8/32)", layout: "单元素 1S+2E+1M (E2M1) + 块共享 8E (E8M0)", max: "单元素 ±6.0 · 乘 2^e，e ∈ [−127,127]", role: "新一代硬件低比特权重/激活/KV", cells: [["S", 1, "is-part-d"], ["E", 2, "is-part-a"], ["M", 1, "is-part-b", "单元素 FP4 (E2M1)"], ["E", 8, "is-part-a", "+ 每32元素共享 8-bit 块指数 (E8M0)"]], note: "MXFP4 把每个元素压缩到 4 bit（仅 16 个浮点值 ±{0, 0.5, 1, 1.5, 2, 3, 4, 6}），再由每 32 个相邻元素共享 1 个 8-bit 纯指数 E8M0（2 的幂次缩放），平均仅占 4.25 bit/元素，原生乘加支持另查硬件。" }
    };
    var tabs = figure.querySelectorAll("[data-bit-fmt]");
    var strip = figure.querySelector("[data-bit-strip]");
    var meta = figure.querySelector("[data-bit-meta]");
    var note = figure.querySelector("[data-bit-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !strip) return;

    function render(key) {
      var f = fmts[key];
      setTabs(tabs, "data-bit-fmt", key);
      strip.setAttribute("aria-label", key.toUpperCase() + " 比特位分布");
      strip.textContent = "";
      f.cells.forEach(function (seg) {
        for (var i = 0; i < seg[1]; i++) {
          strip.appendChild(el("span", "learn-bit-cell " + seg[2], seg[0]));
        }
        if (seg[3]) strip.appendChild(el("span", "learn-tensor-badge", seg[3]));
      });
      meta.textContent = "";
      addBadge(meta, "位宽: ", f.w, "");
      addBadge(meta, "构成: ", f.layout, "");
      addBadge(meta, "最大有限值: ", f.max, "");
      addBadge(meta, "典型角色: ", f.role, "");
      note.textContent = f.note;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { render(btn.getAttribute("data-bit-fmt")); }); });
    render("bf16");
  });

  document.querySelectorAll('[data-num-diagram="quant"]').forEach(function (figure) {
    function quantExample(grouped) {
      var rows = [0.15, 0.42, 0.80, 1, 12].map(function (x, i) {
        var scale = (grouped && i < 4 ? 1 : 12) / 7;
        var q = Math.round(x / scale); // positive examples, no ties
        var value = q * scale;
        return [x.toFixed(2), String(q), value.toFixed(3), Math.abs(x-value).toFixed(3), !q];
      });
      return {range:"[0.15, 12]", grid:"INT4 [-7, 7]", scale:grouped ? "1/7 · 12/7" : "12/7", zp:"0",
        util:grouped ? "两组" : "整张量", warn:!grouped, rows:rows,
        note:grouped ? "前四项共用 1/7，12 单列。0.80 恢复到 6/7，多存一份 scale。" :
          "五项共用 12/7。0.80 小于半步 6/7，舍入到 0。切到分组，比较同一列。"};
    }
    var modes = {
      sym_bal: {
        range: "[-1.20, +1.20]", grid: "INT8 [-127, 127]", scale: "0.00945", zp: "0", util: "100%", warn: false,
        rows: [
          ["-1.20", "-127", "-1.200", "0.000"], ["-0.45", "-48", "-0.454", "0.004"],
          ["0.00", "0", "0.000", "0.000"], ["0.62", "66", "0.624", "0.004"], ["1.20", "127", "1.200", "0.000"]
        ],
        note: "对称量化（居中分布）：scale = max(|r|) / 127，zp = 0；覆盖对称网格两端，且矩阵乘直接满足 r̂₁·r̂₂ = (s₁s₂)·(q₁q₂)，无额外零点交叉项。"
      },
      sym_skew: {
        range: "[0.00, +4.00]", grid: "INT8 [-127, 127]", scale: "0.03150", zp: "0", util: "50% (负半轴闲置)", warn: true,
        rows: [
          ["0.00", "0", "0.000", "0.000"], ["0.35", "11", "0.346", "0.004"],
          ["1.25", "40", "1.260", "0.010"], ["2.70", "86", "2.709", "0.009"], ["4.00", "127", "4.000", "0.000"]
        ],
        note: "对称量化遇到全非负偏斜分布（如 ReLU 激活）：强制映射 [-4, +4]，导致 [-127, -1] 一半整数刻度完全浪费，步长被迫放大 2×！"
      },
      asym_skew: {
        range: "[0.00, +4.00]", grid: "UINT8 [0, 255]", scale: "0.01569", zp: "0 (对齐 0.0)", util: "100% (步长缩半)", warn: false,
        rows: [
          ["0.00", "0", "0.000", "0.000"], ["0.35", "22", "0.345", "0.005"],
          ["1.25", "80", "1.255", "0.005"], ["2.70", "172", "2.698", "0.002"], ["4.00", "255", "4.000", "0.000"]
        ],
        note: "区间 [0, 4] 用满 255 个间隔，步长约减半。这里 zp 恰为 0，没有额外零点项。"
      },
      outlier: quantExample(false),
      group: quantExample(true)
    };
    var tabs = figure.querySelectorAll("[data-q-mode]");
    var grid = figure.querySelector("[data-q-grid]");
    var meta = figure.querySelector("[data-q-meta]");
    var note = figure.querySelector("[data-q-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !grid) return;

    function render(key) {
      var m = modes[key];
      setTabs(tabs, "data-q-mode", key);
      grid.textContent = "";
      m.rows.forEach(function (r) {
        var card = el("div", "learn-quant-card" + (r[4] ? " is-err-card" : ""));
        card.appendChild(el("small", "", "原浮点 r"));
        card.appendChild(el("b", "", r[0]));
        card.appendChild(el("span", "learn-quant-arrow", "↓ 量化"));
        card.appendChild(el("code", r[4] ? "is-err-text" : "is-part-c", "q = " + r[1]));
        card.appendChild(el("span", "learn-quant-arrow", "↓ 反量化"));
        card.appendChild(el("small", "", "r̂ = " + r[2]));
        card.appendChild(el("em", "dim", "误差 " + r[3]));
        grid.appendChild(card);
      });
      meta.textContent = "";
      addBadge(meta, "原始区间: ", m.range, "");
      addBadge(meta, "目标网格: ", m.grid, "");
      addBadge(meta, "scale: ", m.scale, "");
      addBadge(meta, "zero_point: ", m.zp, "");
      addBadge(meta, "状态: ", m.util, m.warn ? "is-warn" : "");
      note.textContent = m.note;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { render(btn.getAttribute("data-q-mode")); }); });
    render("sym_bal");
  });

  document.querySelectorAll('[data-num-diagram="schemes"]').forEach(function (figure) {
    var schemes = {
      w16a16: {
        boxes: [["W · 权重存储", "BF16 / FP16", "2 B / 元素（基线）", "is-part-a"], ["A · 激活输入", "BF16 / FP16", "2 B / 元素（基线）", "is-part-b"], ["C · KV Cache", "BF16 / FP16", "2 B / 元素（基线）", "is-part-c"], ["计算与累加器", "16-bit 矩阵单元", "FP32 累加 → 输出 BF16", "is-part-d"]],
        badges: [["权重载荷: ", "1×"], ["KV 载荷: ", "1×"]],
        note: "BF16 基线，70B 个权重按每个 2 B 计算，共 140 GB。"
      },
      w4a16: {
        boxes: [["W · 权重存储", "INT4 (+Group Scale)", "0.5 B / 元素（裸载荷为四分之一）", "is-part-a"], ["A · 激活输入", "BF16 / FP16", "保持 16-bit（不量化激活）", "is-part-b"], ["C · KV Cache", "BF16 / FP16", "本例保持 16-bit", "is-part-c"], ["计算与累加器", "片上反量化→16-bit GEMM", "INT4 读入片上解包为 FP16/BF16 计算", "is-part-d"]],
        badges: [["权重载荷: ", "0.25×"], ["KV 载荷: ", "1×"]],
        note: "本例在片上解包权重，激活仍为 16 位。"
      },
      w8a8: {
        boxes: [["W · 权重存储", "INT8 / FP8", "1 B / 元素（裸载荷减半）", "is-part-a"], ["A · 激活输入", "INT8 / FP8", "1 B / 元素（动态/静态量化）", "is-part-b"], ["C · KV Cache", "BF16 / FP16", "本例保持 16-bit", "is-part-c"], ["计算与累加器", "8-bit Tensor/Cube", "直接 8-bit 矩阵乘 · INT32/FP32 累加", "is-part-d"]],
        badges: [["权重载荷: ", "0.5×"], ["KV 载荷: ", "1×"]],
        note: "本例输入取 8 位，KV 单独保留 16 位。"
      },
      w8a8c8: {
        boxes: [["W · 权重存储", "INT8 / FP8", "1 B / 元素（裸载荷减半）", "is-part-a"], ["A · 激活输入", "INT8 / FP8", "1 B / 元素（动态/静态量化）", "is-part-b"], ["C · KV Cache", "INT8 / FP8", "1 B / 元素（裸载荷减半）", "is-part-c"], ["计算与累加器", "8-bit 矩阵单元 + KV8 Attn", "INT32 / FP32 累加 → 反量化输出 BF16", "is-part-d"]],
        badges: [["权重载荷: ", "0.5×"], ["KV 载荷: ", "0.5×"]],
        note: "本例 KV 载荷减半，仍需核对 scale、页布局和实际 Attention 内核。"
      },
      w4a8: {
        boxes: [["W · 权重存储", "INT4 / FP4", "0.5 B / 元素（未计分组参数）", "is-part-a"], ["A · 激活输入", "FP8 / INT8", "1 B / 元素", "is-part-b"], ["C · KV Cache", "FP8 / BF16", "可独立选配 C8 或 C16", "is-part-c"], ["计算与累加器", "片上反量化→8-bit 矩阵单元", "本例解包到 8 位再计算", "is-part-d"]],
        badges: [["权重载荷: ", "0.25×"], ["KV 载荷: ", "按配置"]],
        note: "本例先转换权重。实际路径由量化配方和内核决定。"
      }
    };
    var tabs = figure.querySelectorAll("[data-sch-key]");
    var flow = figure.querySelector("[data-sch-flow]");
    var meta = figure.querySelector("[data-sch-meta]");
    var note = figure.querySelector("[data-sch-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !flow) return;

    function render(key) {
      var s = schemes[key];
      setTabs(tabs, "data-sch-key", key);
      flow.textContent = "";
      s.boxes.forEach(function (b) {
        var box = el("div", "learn-scheme-box " + b[3]);
        box.appendChild(el("small", "", b[0]));
        box.appendChild(el("strong", "", b[1]));
        box.appendChild(el("span", "", b[2]));
        flow.appendChild(box);
      });
      meta.textContent = "";
      s.badges.forEach(function (bg) { addBadge(meta, bg[0], bg[1], ""); });
      note.textContent = s.note;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { render(btn.getAttribute("data-sch-key")); }); });
    render("w8a8c8");
  });

  /* =========================================================
     5. 硬件基础：推理流水线协同 / 存储层级与芯片架构
     ========================================================= */
  document.querySelectorAll('[data-hw-diagram="pipeline"]').forEach(function (figure) {
    var stages = {
      load: {
        states: { ssd: ["is-hot-node", "顺序读百 GB safetensors 权重"], dram: ["is-active-node", "页缓存与锁页中转缓冲"], cpu: ["is-active-node", "解析权重元数据与切分"], link: ["is-hot-node", "PCIe 通道向各卡 H2D 灌入"], hbm: ["is-active-node", "接收并常驻模型权重"], core: ["is-idle", "等待权重加载完成"] },
        badges: [["主瓶颈: ", "SSD 读速 & PCIe H2D 带宽", "is-warn"], ["核心指标: ", "服务冷启动 / 扩容耗时", ""], ["常见优化: ", "safetensors / 并发加载 / 本地 NVMe", ""]],
        note: "以 70B BF16 本地加载为例，约 140 GB 的权重经主机内存传入设备。还要检查反序列化、格式转换与设备初始化时间。"
      },
      sched: {
        states: { ssd: ["is-idle", "仅持久化缓存命中时介入"], dram: ["is-active-node", "保存请求队列、词表与元数据"], cpu: ["is-hot-node", "Tokenizer / 批调度 / 块表 / 下发"], link: ["is-active-node", "PCIe 下发小块元信息与命令"], hbm: ["is-idle", "等待新一批计算任务"], core: ["is-idle", "若 CPU 慢于设备会出现空转气泡"] },
        badges: [["主瓶颈: ", "CPU 单核调度与 Python 开销", "is-warn"], ["核心指标: ", "GPU/NPU 空转气泡占比", ""], ["常见优化: ", "CUDA/ACL Graph · 异步调度 · 零拷贝", ""]],
        note: "调度与前后处理阶段：CPU 负责分词、Continuous Batching 组批和 PagedAttention 块表更新；小模型高 QPS 下极易变成 CPU-bound。"
      },
      prefill: {
        states: { ssd: ["is-idle", "空闲（Prefix 缓存未命中时）"], dram: ["is-idle", "仅异步接收新请求"], cpu: ["is-active-node", "异步准备下一批调度"], link: ["is-active-node", "多卡 TP 通过 NVLink/HCCS 同步"], hbm: ["is-active-node", "读一次权重服务整批数百~数千 token"], core: ["is-hot-node", "Tensor Core / Cube 执行 GEMM"] },
        badges: [["主瓶颈: ", "矩阵计算算力（Compute-bound）", "is-warn"], ["核心指标: ", "TTFT（首 token 延迟）", ""], ["常见优化: ", "FP8/W8A8 · FlashAttention · Chunked Prefill", ""]],
        note: "Prefill 的多行输入可以复用权重。能否越过拐点，取决于形状、实际字节数和硬件算存比。"
      },
      decode: {
        states: { ssd: ["is-idle", "超长上下文三级 KV 卸载兜底"], dram: ["is-active-node", "二级 KV 卸载池 · 锁页缓冲"], cpu: ["is-active-node", "调度 · 块表 · 异步下发"], link: ["is-active-node", "KV 搬运 · 按分片契约通信"], hbm: ["is-hot-node", "读参与计算的权重和所需 KV"], core: ["is-active-node", "Tensor/Cube 算力难以吃满"] },
        badges: [["主瓶颈: ", "HBM 显存带宽 / 容量", "is-warn"], ["核心指标: ", "TPOT（逐 token 延迟）", ""], ["常见优化: ", "合批 / 量化 / Paged KV / 投机解码", ""]],
        note: "小批量 Decode 要留意权重与历史 KV 读取。是否有跨卡归约或主机传输，取决于分片方式和卸载配置。"
      }
    };
    var tabs = figure.querySelectorAll("[data-hw-stage]");
    var nodes = figure.querySelectorAll("[data-hw-node]");
    var meta = figure.querySelector("[data-hw-meta]");
    var note = figure.querySelector("[data-hw-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !nodes.length) return;

    function render(key) {
      var st = stages[key];
      setTabs(tabs, "data-hw-stage", key);
      nodes.forEach(function (n) {
        var id = n.getAttribute("data-hw-node");
        var info = st.states[id];
        n.classList.remove("is-active-node", "is-hot-node", "is-idle");
        n.classList.add(info[0]);
        var sp = n.querySelector("span");
        if (sp) sp.textContent = info[1];
      });
      meta.textContent = "";
      st.badges.forEach(function (b) { addBadge(meta, b[0], b[1], b[2]); });
      note.textContent = st.note;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { render(btn.getAttribute("data-hw-stage")); }); });
    render("decode");
  });

  document.querySelectorAll('[data-hw-diagram="hierarchy"]').forEach(function (figure) {
    var tabs = figure.querySelectorAll("[data-hier-tab]");
    var panels = figure.querySelectorAll("[data-hier-panel]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !panels.length) return;
    function activate(key) {
      setTabs(tabs, "data-hier-tab", key);
      panels.forEach(function (p) { p.hidden = p.getAttribute("data-hier-panel") !== key; });
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { activate(btn.getAttribute("data-hier-tab")); }); });
    activate("pyramid");
  });

  /* =========================================================
     6. 推理软件栈：双生态地图 / GPU 编程层级与 SIMT-SIMD / 执行模式时间轴
     ========================================================= */
  document.querySelectorAll('[data-stack-diagram="ecosystem"]').forEach(function (figure) {
    var envs = {
      cuda: [
        { title: "1. 模型定义与资源", sub: "Safetensors 权重 · config.json · Tokenizer", cls: "is-part-d",
          kv: [["核心内容", "模型结构定义、权重分片（BF16/FP8/INT4）、词表与 Chat Template"],
               ["核心职责", "提供模型数学拓扑、量化 scale 元数据与分词规则，不含设备执行逻辑"],
               ["向下交付", "模型配置对象 + 权重文件映射（供推理框架并行切分加载）"],
               ["典型故障", "权重文件残缺、config 字段与框架版本不兼容、Tokenizer 特殊 token 错配"]] },
        { title: "2. 推理框架与引擎（NVIDIA）", sub: "vLLM / SGLang / TensorRT-LLM · 调度 · KV 管理", cls: "is-part-a",
          kv: [["代表组件", "vLLM / SGLang / TensorRT-LLM"],
               ["核心职责", "请求接入、Continuous Batching 调度、PagedAttention 块表管理、多卡并行编排与采样"],
               ["向下交付", "本轮组批后的输入张量、序列长度、KV 块表与并行通信调用"],
               ["典型故障", "KV Cache 块池耗尽触发抢占、批调度排队抖动、长上下文 OOM"]] },
        { title: "3. 模型执行与适配", sub: "PyTorch ATen · Dispatcher · torch.compile", cls: "is-part-a",
          kv: [["代表组件", "PyTorch（ATen 张量库 + Dispatcher + TorchDynamo/Inductor）"],
               ["核心职责", "按 device / dtype / stride / 量化方案分派算子；管理缓存显存分配器与图编译"],
               ["向下交付", "标准/自定义算子调用、Triton 融合 Kernel 与 Stream 异步入队命令"],
               ["典型故障", "shape/stride 不兼容报错、Graph Break 导致编译回退、跨流复用覆写"]] },
        { title: "4. 硬件使能（NVIDIA CUDA 四大件）", sub: "CUDA Runtime · cuBLAS/FlashAttn · Triton · NCCL", cls: "is-part-b",
          kv: [["运行时 Runtime", "CUDA Runtime (cudart)：显存分配、Stream 队列、Event 同步、CUDA Graph"],
               ["算子与通信库", "cuBLAS / cuDNN / FlashAttention / FlashInfer · 集合通信 NCCL"],
               ["编译器与 DSL", "NVCC / NVRTC / Triton（把计算描述编译成 PTX/SASS 机器码）"],
               ["典型故障信号", "CUDA version mismatch、undefined symbol、illegal memory access、NCCL timeout"]] },
        { title: "5. 操作系统与驱动", sub: "Linux Kernel · nvidia.ko · libcuda.so", cls: "is-part-c",
          kv: [["代表组件", "Linux（Ubuntu 等）+ NVIDIA Kernel Driver（nvidia.ko / libcuda.so）"],
               ["核心职责", "进程/主机内存与 PCIe 设备管理、驱动层上下文与硬件队列提交、容器设备透传"],
               ["向下交付", "通过 PCIe/硬件命令队列驱动 GPU 物理引擎"],
               ["典型故障", "nvidia-smi 不可见、驱动版本低于 CUDA Runtime 最低要求、容器未挂载设备"]] },
        { title: "6. 计算硬件（NVIDIA GPU）", sub: "Tensor/CUDA Core · SFU · SRAM · HBM · NVLink", cls: "",
          kv: [["核心单元", "Tensor Core（矩阵）、CUDA Core（标量/逐元素）、SFU（超越函数）、LD/ST·TMA"],
               ["存储与互联", "片上 Shared SRAM / L2 · 片外 HBM · 卡间 NVLink / 跨机 InfiniBand"],
               ["执行特点", "大量 SM 靠 SIMT Warp（32 线程）硬件切换隐藏 HBM 访存延迟"],
               ["典型瓶颈", "Prefill 卡 Tensor Core 算力；Decode 卡 HBM 显存带宽与容量"]] }
      ],
      ascend: [
        { title: "1. 模型定义与资源", sub: "Safetensors 权重 · config.json · Tokenizer", cls: "is-part-d",
          kv: [["核心内容", "与生态无关的模型权重、结构配置、Tokenizer 与量化参数"],
               ["核心职责", "同一份开源模型权重经由推理框架加载并按昇腾算子布局切分/转换"],
               ["向下交付", "权重分片与量化 scale（供 vLLM-Ascend / MindIE 加载）"],
               ["典型故障", "权重格式未对齐量化配置、词表与 Chat Template 缺失"]] },
        { title: "2. 推理框架与引擎（昇腾）", sub: "vLLM-Ascend / MindIE · 调度 · KV 块表", cls: "is-part-a",
          kv: [["代表组件", "vLLM-Ascend（基于 vLLM 插件机制）/ 昇腾 MindIE"],
               ["核心职责", "请求批调度、PagedAttention 块表、TND/BNSD 布局组织、ACL Graph 分桶重放"],
               ["向下交付", "符合昇腾算子契约的打包张量、序列长度元数据与算子选择路径"],
               ["典型故障", "后端布局（TND vs BNSD）契约不匹配、分桶图元数据未原地刷新"]] },
        { title: "3. 模型执行与适配", sub: "PyTorch + torch_npu / MindSpore", cls: "is-part-a",
          kv: [["代表组件", "PyTorch + torch_npu（PTA 插件）/ MindSpore"],
               ["核心职责", "将 PyTorch Dispatcher 的 NPU 分派路由到昇腾算子、缓存分配器与 ACL Graph 接口"],
               ["向下交付", "aclnn / ATB 算子调用、图捕获/重放命令与 NPU Stream 入队"],
               ["典型故障", "PyTorch 与 torch_npu 版本不匹配、未注册算子回退到 CPU 执行"]] },
        { title: "4. 硬件使能（昇腾 CANN 四大件）", sub: "AscendCL · CANN Ops/ATB · Ascend C/GE · HCCL", cls: "is-part-b",
          kv: [["运行时 Runtime", "AscendCL (ACL)：NPU 显存管理、Stream/Event 同步、ACL Graph 捕获重放"],
               ["算子与通信库", "CANN Ops (aclnn) / ATB（大模型加速库） · 集合通信 HCCL"],
               ["编译器与 DSL", "Ascend C / BiSheng 编译器 / GE（Graph Engine 图编译优化）"],
               ["典型故障信号", "CANN 环境变量未 source、aclnn 参数校验失败、HCCL 建链超时"]] },
        { title: "5. 操作系统与驱动", sub: "openEuler / Ubuntu · Ascend HDK Driver", cls: "is-part-c",
          kv: [["代表组件", "Linux（openEuler / Ubuntu 等）+ 昇腾 HDK 驱动与固件（npu-smi）"],
               ["核心职责", "管理 NPU 物理设备、内存映射、片间 HCCS 链路状态与容器设备挂载"],
               ["向下交付", "向达芬奇硬件任务调度器提交设备指令"],
               ["典型故障", "npu-smi 异常、驱动/固件与 CANN 版本不配套、HCCS 链路告警"]] },
        { title: "6. 计算硬件（昇腾 NPU）", sub: "Cube · Vector · Scalar · MTE · UB/L1 · HBM · HCCS", cls: "",
          kv: [["核心单元", "Cube（大块矩阵乘）、Vector（宽向量/Softmax/Norm）、Scalar（控制）、MTE（搬运）"],
               ["存储与互联", "片上 L1/L0/UB 显式双缓冲 · 片外 HBM · 机内 HCCS / 跨机 RoCE"],
               ["执行特点", "SPMD 多 AI Core 并行，单核靠显式 Tiling 与 MTE/Cube/Vector 流水重叠"],
               ["典型瓶颈", "Prefill 卡 Cube 算力；Decode 卡 HBM 带宽与片上流水线切分效率"]] }
      ]
    };
    var envTabs = figure.querySelectorAll("[data-eco-env]");
    var layerBox = figure.querySelector("[data-eco-layers]");
    var detailBox = figure.querySelector("[data-eco-detail]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!envTabs.length || !layerBox || !detailBox) return;

    var curEnv = "cuda";
    var curIdx = 3;

    function render() {
      var list = envs[curEnv];
      setTabs(envTabs, "data-eco-env", curEnv);
      layerBox.textContent = "";
      list.forEach(function (item, idx) {
        var btn = el("button", "learn-stack-row" + (item.cls ? " " + item.cls : "") + (idx === curIdx ? " is-selected" : ""));
        btn.type = "button";
        btn.dataset.ecoLayer = String(idx);
        btn.appendChild(el("b", "", item.title));
        btn.appendChild(el("span", "", item.sub));
        layerBox.appendChild(btn);
      });
      var sel = list[curIdx];
      detailBox.textContent = "";
      var hd = el("div", "learn-stack-inspector-head");
      hd.appendChild(el("strong", "", sel.title));
      detailBox.appendChild(hd);
      sel.kv.forEach(function (pair) {
        var row = el("div", "learn-stack-kv");
        row.appendChild(el("span", "", pair[0]));
        row.appendChild(el("code", "", pair[1]));
        detailBox.appendChild(row);
      });
    }

    if (ctrl) ctrl.hidden = false;
    envTabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        curEnv = btn.getAttribute("data-eco-env");
        render();
      });
    });
    layerBox.addEventListener("click", function (ev) {
      var row = ev.target.closest("[data-eco-layer]");
      if (!row) return;
      curIdx = Number(row.dataset.ecoLayer);
      render();
    });
    render();
  });

  document.querySelectorAll('[data-stack-diagram="gpu"]').forEach(function (figure) {
    var topTabs = figure.querySelectorAll("[data-gpu-tab]");
    var panels = figure.querySelectorAll("[data-gpu-panel]");
    var tierBtns = figure.querySelectorAll("[data-tier]");
    var tierMeta = figure.querySelector("[data-tier-meta]");
    var tierNote = figure.querySelector("[data-tier-note]");
    var simtBtns = figure.querySelectorAll("[data-simt-mode]");
    var simtLanes = figure.querySelector("[data-simt-lanes]");
    var simtMeta = figure.querySelector("[data-simt-meta]");
    var simtNote = figure.querySelector("[data-simt-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!topTabs.length) return;

    var tiers = {
      grid: {
        badges: [["对应硬件: ", "整张 GPU（跨全部 SM）"], ["可见存储: ", "Global Memory (HBM)"], ["同步机制: ", "通常依赖 Kernel 边界结束同步"], ["启动方式: ", "<<<gridDim, blockDim>>>"]],
        note: "Grid（网格）对应一次 Kernel Launch：例如矩阵乘输出被切成几百个 Tile，Grid 里就启动对应数量的 Block 铺满整张卡。"
      },
      block: {
        badges: [["对应硬件: ", "单个 SM（流多处理器）"], ["共享存储: ", "Shared Memory (片上 SRAM)"], ["同步机制: ", "__syncthreads() 块内屏障"], ["块间关系: ", "彼此独立（可任意并发调度）"]],
        note: "Block（线程块）是分块算子的核心协作单位：例如 FlashAttention 中一个 Block 负责若干 query 行，把 K/V 分块搬进 Shared Memory 供块内所有 Warp 反复复用。"
      },
      warp: {
        badges: [["对应硬件: ", "SM Warp Scheduler（固定 32 线程）"], ["通信方式: ", "Warp Shuffle 寄存器直连"], ["访存优化: ", "32 线程相邻地址自动合并访存"], ["核心风险: ", "分支发散（Warp Divergence）", "is-warn"]],
        note: "驻留 Warp 的上下文已在片上。若 A 等待数据，调度器可选就绪的 B。若 B 也在等数据且没有其他可发射指令，仍会停顿。"
      },
      thread: {
        badges: [["对应硬件: ", "单个计算通道（Lane）"], ["独占存储: ", "私有高速 Register（寄存器）"], ["坐标寻址: ", "blockIdx × blockDim + threadIdx"], ["编程视角: ", "写单线程标量逻辑"]],
        note: "Thread（单线程）拥有最快但容量有限的私有寄存器；若单线程占用寄存器过多，会导致 SM 能同时驻留的 Warp 变少（Occupancy 下降）。"
      }
    };

    var simtModes = {
      simd: {
        lanes: [0,1,2,3,4,5,6,7].map(function (i) { return ["Lane " + i, "v[" + i + "]×2", "is-part-a"]; }),
        badges: [["编程视角: ", "显式向量指令（1 指令打包 N 槽）"], ["控制流: ", "单一 PC · 显式向量掩码"], ["通道利用率: ", "100%（8/8 示意）"]],
        note: "SIMD（如 CPU AVX / NPU Vector）：单条宽向量指令同时对打包好的连续数组槽位做相同运算，向量宽度直接暴露给编译器/程序员。"
      },
      simt_ok: {
        lanes: [0,1,2,3,4,5,6,7].map(function (i) { return ["T" + i, "x[" + i + "]×2", "is-part-a"]; }),
        badges: [["编程视角: ", "单线程逻辑（硬件打包为 Warp）"], ["分支状态: ", "所有线程走同一路径"], ["Warp 利用率: ", "100%（8/8 示意）"]],
        note: "SIMT 无分支发散：Warp 内全部线程（此处以 8 线程示意 32 线程 Warp）执行相同指令，所有通道满载，访存地址连续还能触发合并访存。"
      },
      simt_div: {
        lanes: [
          ["T0 · 路径 A", "if 路径", "is-part-a"], ["T1 · 路径 A", "if 路径", "is-part-a"],
          ["T2 · 路径 A", "if 路径", "is-part-a"], ["T3 · 路径 A", "if 路径", "is-part-a"],
          ["T4 · 路径 B", "else (路径 A空转)", "is-part-b"], ["T5 · 路径 B", "else (路径 A空转)", "is-part-b"],
          ["T6 · 路径 B", "else (路径 A空转)", "is-part-b"], ["T7 · 路径 B", "else (路径 A空转)", "is-part-b"]
        ],
        badges: [["分支状态: ", "同 Warp 内 if / else 分裂", "is-warn"], ["路径: ", "蓝、橙各 4 个活跃通道", "is-warn"], ["等长路径活跃比例: ", "8 / (2 × 8) = 50%", "is-err"]],
        note: "用 8 个通道示意两条等长路径。每条路径只有一半通道参与，图中的两轮表示路径，不能由此推断实际周期数或吞吐减半。"
      }
    };

    function activateTop(key) {
      setTabs(topTabs, "data-gpu-tab", key);
      panels.forEach(function (p) { p.hidden = p.getAttribute("data-gpu-panel") !== key; });
    }

    function renderTier(key) {
      var t = tiers[key];
      tierBtns.forEach(function (b) { b.classList.toggle("is-selected", b.getAttribute("data-tier") === key); });
      tierMeta.textContent = "";
      t.badges.forEach(function (bg) { addBadge(tierMeta, bg[0], bg[1], bg[2] || ""); });
      tierNote.textContent = t.note;
    }

    function renderSimt(key) {
      var m = simtModes[key];
      simtBtns.forEach(function (b) { b.classList.toggle("is-active", b.getAttribute("data-simt-mode") === key); });
      simtLanes.textContent = "";
      m.lanes.forEach(function (ln) {
        var slot = el("div", "learn-tensor-slot " + ln[2]);
        slot.appendChild(el("small", "", ln[0]));
        slot.appendChild(el("b", "", ln[1]));
        simtLanes.appendChild(slot);
      });
      simtMeta.textContent = "";
      m.badges.forEach(function (bg) { addBadge(simtMeta, bg[0], bg[1], bg[2] || ""); });
      simtNote.textContent = m.note;
    }

    if (ctrl) ctrl.hidden = false;
    topTabs.forEach(function (btn) { btn.addEventListener("click", function () { activateTop(btn.getAttribute("data-gpu-tab")); }); });
    tierBtns.forEach(function (btn) { btn.addEventListener("click", function () { renderTier(btn.getAttribute("data-tier")); }); });
    simtBtns.forEach(function (btn) { btn.addEventListener("click", function () { renderSimt(btn.getAttribute("data-simt-mode")); }); });
    activateTop("hier");
    renderTier("block");
    renderSimt("simd");
  });

  document.querySelectorAll('[data-stack-diagram="exec"]').forEach(function (figure) {
    var modes = {
      eager: {
        steps: [
          ["步骤 1", "Python 逐行执行", "每次算子调用走一遍解释器", "is-part-d"],
          ["步骤 2", "Dispatcher 逐次分派", "检查 dtype/device/stride 选 kernel", "is-part-a"],
          ["步骤 3", "逐个入队 Stream", "小算子发射耗时可能盖过计算", "is-part-b"],
          ["步骤 4", "反复读写 HBM", "每个小算子的中间结果都落回 HBM", "is-part-c"]
        ],
        host: [["Launch K1", 20, "is-part-a"], ["Launch K2", 20, "is-part-b"], ["Launch K3", 20, "is-part-c"], ["Launch K4", 20, "is-part-d"]],
        dev: [["", 6, "gap"], ["K1", 10, "is-part-a"], ["空泡", 10, "bubble"], ["K2", 11, "is-part-b"], ["空泡", 9, "bubble"], ["K3", 10, "is-part-c"], ["空泡", 10, "bubble"], ["K4", 12, "is-part-d"]],
        badges: [["核心优点: ", "最灵活、原生支持任意动态 shape、好调试", ""], ["主要瓶颈: ", "CPU 发射空泡 + 中间张量反复写 HBM", "is-warn"], ["适用场景: ", "调试精度、Prefill 大算子、极端动态分支", ""]],
        note: "Eager 模式：小 batch Decode 下每个 kernel 仅跑数微秒，CPU 逐次发射跟不上设备速度，Device 轨道出现大片空闲气泡！"
      },
      compile: {
        steps: [
          ["步骤 1", "TorchDynamo 抓图", "拦截 Python 字节码提取 FX 计算图", "is-part-d"],
          ["步骤 2", "AOTAutograd 规整", "算子分解与标准化（推理仅保留前向）", "is-part-a"],
          ["步骤 3", "Inductor 算子融合", "把多个逐元素/Norm 合并为单次 HBM 读写", "is-part-b"],
          ["步骤 4", "生成融合 Kernel", "编译输出 Triton / C++ 机器码并缓存", "is-part-c"]
        ],
        host: [["Launch Fused-1", 26, "is-part-a"], ["Launch GEMM", 22, "is-part-b"], ["Launch Fused-2", 22, "is-part-c"]],
        dev: [["", 6, "gap"], ["Fused(Norm+Res+Quant)", 24, "is-part-a"], ["GEMM", 28, "is-part-b"], ["Fused(SiLU+Mul)", 22, "is-part-c"]],
        badges: [["核心收益: ", "算子融合 · 砍掉中间张量 HBM 读写", ""], ["Kernel 数量: ", "大幅减少", ""], ["主要代价: ", "首次编译耗时 · 防 Graph Break", "is-warn"]],
        note: "torch.compile 改变了设备端真正跑的算子——把 Norm、残差加、激活与量化融进同一个片上循环，直接省下多次 HBM 搬运。"
      },
      graph: {
        steps: [
          ["步骤 1", "Warmup 预热", "初始化算子库句柄与缓存池", "is-part-d"],
          ["步骤 2", "分桶 Capture 捕获", "按 bs=1,2,4,8… 录制静态算子序列与地址", "is-part-a"],
          ["步骤 3", "原地更新缓冲", "把新 token / KV 长度 / 块表写进固定显存", "is-part-b"],
          ["步骤 4", "单指令 Replay 重放", "CPU 仅发 1 次图命令，设备无缝连续跑完", "is-part-c"]
        ],
        host: [["原地写输入", 14, "is-part-d"], ["Graph Launch (×1)", 24, "is-part-a"], ["CPU 空闲可调度下轮", 40, "gap-label"]],
        dev: [["", 18, "gap"], ["K1", 12, "is-part-a"], ["K2", 14, "is-part-b"], ["K3", 14, "is-part-c"], ["K4", 14, "is-part-d"]],
        badges: [["核心收益: ", "彻底消除 CPU 逐算子发射空泡（Decode 标配）", ""], ["HBM 读写变化: ", "不改变算子本身的计算量与访存", "is-warn"], ["硬性约束: ", "固定 shape 与显存地址（需分桶捕获）", ""]],
        note: "CUDA Graph / Ascend ACL Graph 把数百次 CPU 下发压成 1 次 Graph Replay，设备轨道紧贴无缝衔接；若与 torch.compile 融合叠加效果最佳！"
      }
    };
    var tabs = figure.querySelectorAll("[data-exec-mode]");
    var stepsBox = figure.querySelector("[data-exec-steps]");
    var tlBox = figure.querySelector("[data-exec-timeline]");
    var metaBox = figure.querySelector("[data-exec-meta]");
    var noteBox = figure.querySelector("[data-exec-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !stepsBox || !tlBox) return;

    function buildRow(label, items) {
      var row = el("div", "learn-tl-row");
      row.appendChild(el("span", "learn-tl-label", label));
      var track = el("div", "learn-tl-track");
      items.forEach(function (it) {
        var cls = it[2] === "gap" ? "learn-tl-gap" : (it[2] === "bubble" ? "learn-tl-bubble" : (it[2] === "gap-label" ? "learn-tl-note" : "learn-tl-block " + it[2]));
        var blk = el("span", cls, it[0]);
        blk.style.width = it[1] + "%";
        track.appendChild(blk);
      });
      row.appendChild(track);
      return row;
    }

    function render(key) {
      var m = modes[key];
      setTabs(tabs, "data-exec-mode", key);
      stepsBox.textContent = "";
      m.steps.forEach(function (s) {
        var box = el("div", "learn-scheme-box " + s[3]);
        box.appendChild(el("small", "", s[0]));
        box.appendChild(el("strong", "", s[1]));
        box.appendChild(el("span", "", s[2]));
        stepsBox.appendChild(box);
      });
      tlBox.textContent = "";
      tlBox.appendChild(buildRow("Host CPU 发射", m.host));
      tlBox.appendChild(buildRow("Device 执行", m.dev));
      metaBox.textContent = "";
      m.badges.forEach(function (b) { addBadge(metaBox, b[0], b[1], b[2] || ""); });
      noteBox.textContent = m.note;
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { render(btn.getAttribute("data-exec-mode")); }); });
    render("compile");
  });

  /* =========================================================
     7. 模型结构导读：主干形状追踪 / 三种 Transformer 骨架掩码
     ========================================================= */
  document.querySelectorAll('[data-arch-diagram="flow"]').forEach(function (figure) {
    var data = {
      prefill: {
        tok: {
          io: "文本 + System/Tool 模板 → IDs [B, 512]",
          inner: "Special Tokens + 角色边界",
          state: "CPU 侧处理 · 决定 Prefix Cache 命中", warn: false,
          chap: "Tokenizer 与 Chat Template",
          note: "Prefill 阶段先按 Chat Template 把 System Prompt、工具定义与历史对话序列化为整数序列；比较实际 Token ID 和缓存键，才能判断可复用的完整块。"
        },
        emb: {
          io: "IDs [B, 512] → Hidden [B, 512, D]",
          inner: "1-gram 词表 [V, D]（可选 + Engram N-gram 查表）",
          state: "静态查表（N-gram 表可主机预取）", warn: false,
          chap: "词嵌入与输出头",
          note: "Embedding 本质是按整数下标 O(1) 抽行；若集成 DeepSeek Engram 等 N-gram 条件记忆，可在早期层直接注入静态事实向量、减轻后续层记忆负担。"
        },
        attn: {
          io: "[B, 512, D] → [B, 512, D]",
          inner: "Q:[B,Hq,512,d] · KV:[B,Hkv,512,d] · S:[B,Hq,512,512]",
          state: "写入 512 步初始 KV Cache", warn: true,
          chap: "位置编码 / 注意力变体 / 长上下文",
          note: "Attention 是唯一跨 token 交换信息的模块：Prefill 时整段 512 个 token 并行打分并写入初始 KV Cache；超长上下文下可通过 MLA 或 Lightning Indexer 稀疏索引压缩代价。"
        },
        ffn: {
          io: "[B, 512, D] → [B, 512, D]",
          inner: "门控 SwiGLU [B,512,I] 或 MoE Top-k 路由专家",
          state: "临时激活（算完即释放）", warn: false,
          chap: "FFN、Norm 与残差 / MoE",
          note: "FFN / MoE 逐 token 独立做非线性特征变换，不跨序列位置交互；Prefill 时 512 个 token 高度复用同一份权重，通常落在计算受限（Compute-bound）区。"
        },
        norm: {
          io: "[B, 512, D] → [B, 512, D]",
          inner: "沿末轴 D 统计均方根（RMSNorm）+ 残差直连",
          state: "极少量缩放参数 γ [D]", warn: false,
          chap: "FFN、Norm 与残差",
          note: "Pre-Norm + 残差主干保证了深层网络梯度与数值尺度稳定；工程上常与残差相加、量化融合进同一个 Kernel 以减少 HBM 往返。"
        },
        head: {
          io: "取末位 [B, 1, D] → Logits [B, 1, V]",
          inner: "LM Head [D, V]（可选 + MTP 多预测头）",
          state: "输出首 token 分布（无需物化全 512 位置）", warn: false,
          chap: "词嵌入与输出头 / 概率基础",
          note: "Prefill 只需对每条序列最后一个有效位置算 LM Head 即可开始采样首个输出 token；若带 MTP 头，还能同步产出草稿供投机解码。"
        }
      },
      decode: {
        tok: {
          io: "上一轮采样出的 1 个新 token → ID [B, 1]",
          inner: "检查是否命中 EOS / Tool 停止标记",
          state: "每步增量 1 个 token", warn: false,
          chap: "Tokenizer 与 Chat Template",
          note: "Decode 每轮只需把上一步刚采出的单个 token ID 送回模型，并由流式解析器实时检测停止标记、<think> 边界或 Tool Call 结构。"
        },
        emb: {
          io: "ID [B, 1] → Hidden [B, 1, D]",
          inner: "仅查 1 行向量（N-gram 查当前末尾 n-gram）",
          state: "查表访存极小", warn: false,
          chap: "词嵌入与输出头",
          note: "Decode 单步仅对新 token 做一次查表；即使挂载大体积 N-gram 静态表，由于下一轮地址可提前确定，仍可做异步预取隐藏延迟。"
        },
        attn: {
          io: "[B, 1, D] → [B, 1, D]",
          inner: "Q:[B,Hq,1,d] · 读历史 KV:[B,Hkv,513,d] · S:[B,Hq,1,513]",
          state: "追加 1 步并读取全部 513 步 KV", warn: true,
          chap: "位置编码 / 注意力变体 / 长上下文",
          note: "Decode 时 query 长度恒为 1，但每步都要把全部历史 KV（513 步）从 HBM 搬进片上与 Q 点积——这正是 GQA、MLA、KV8 与 Lightning Indexer 最发力的战场！"
        },
        ffn: {
          io: "[B, 1, D] → [B, 1, D]",
          inner: "M=B 很小 · 读取整份 FFN / 激活专家权重",
          state: "典型 HBM 带宽受限（Memory-bound）", warn: true,
          chap: "FFN、Norm 与残差 / MoE",
          note: "低并发 Decode 时矩阵乘的 M 很小，权重复用率极低，速度卡在 HBM 读权重带宽；MoE 与 W4A16/FP8 量化能直接砍掉每步搬运的权重字节数。"
        },
        norm: {
          io: "[B, 1, D] → [B, 1, D]",
          inner: "单 token 逐元素归约 · 极易受 CPU 发射开销影响",
          state: "依赖融合 Kernel + CUDA/ACL Graph", warn: false,
          chap: "FFN、Norm 与残差 / 推理软件栈",
          note: "Decode 单步的 Norm 和残差算子在设备端仅耗时数微秒，必须靠算子融合和 CUDA/ACL Graph 重放消除 CPU 发射气泡。"
        },
        head: {
          io: "[B, 1, D] → Logits [B, 1, V]",
          inner: "大词表 V（128K~256K）投影 + 后处理采样",
          state: "经温度 / Top-p / Min-p 选出下一 token", warn: false,
          chap: "词嵌入与输出头 / 概率基础",
          note: "当词表高达 150K+ 且单步 batch 较小时，LM Head 权重 [D, V] 的读取开销不可忽视；算出的 logits 随即进入后处理采样管线。"
        }
      }
    };
    var phaseBtns = figure.querySelectorAll("[data-arch-phase]");
    var stepBtns = figure.querySelectorAll("[data-arch-step]");
    var metaBox = figure.querySelector("[data-arch-meta]");
    var noteBox = figure.querySelector("[data-arch-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!phaseBtns.length || !stepBtns.length) return;

    var phase = "prefill";
    var step = "attn";

    function render() {
      var info = data[phase][step];
      setTabs(phaseBtns, "data-arch-phase", phase);
      stepBtns.forEach(function (b) { b.classList.toggle("is-selected", b.getAttribute("data-arch-step") === step); });
      metaBox.textContent = "";
      addBadge(metaBox, "输入/输出: ", info.io, "");
      addBadge(metaBox, "内部关键 shape: ", info.inner, "");
      addBadge(metaBox, "状态特征: ", info.state, info.warn ? "is-warn" : "");
      addBadge(metaBox, "对应章节: ", info.chap, "");
      noteBox.textContent = info.note;
    }

    if (ctrl) ctrl.hidden = false;
    phaseBtns.forEach(function (b) { b.addEventListener("click", function () { phase = b.getAttribute("data-arch-phase"); render(); }); });
    stepBtns.forEach(function (b) { b.addEventListener("click", function () { step = b.getAttribute("data-arch-step"); render(); }); });
    render();
  });

  document.querySelectorAll('[data-arch-diagram="skeleton"]').forEach(function (figure) {
    var modes = {
      decoder: {
        title: "因果下三角掩码（Causal Self-Attention）",
        axis: "列 = Key 位置（k0 → k3）",
        mask: [[1,0,0,0],[1,1,0,0],[1,1,1,0],[1,1,1,1]],
        cls: "is-part-a",
        head: "Causal Decoder-only（当前大语言模型绝对主流）",
        kv: [
          ["可见性规则", "每个位置只能看当前及过去 token（下三角可见，未来位置屏蔽为 −∞）"],
          ["KV Cache 行为", "历史 K/V 永不因新 token 改变，只需随 Decode 逐步追加（Prefix Cache 可复用）"],
          ["代表模型与任务", "Qwen / DeepSeek / GLM / LLaMA / Kimi · 通用对话、代码、推理与 Agent"]
        ]
      },
      encoder: {
        title: "全可见双向掩码（Bidirectional Self-Attention）",
        axis: "列 = 全部输入 Key（k0 → k3）",
        mask: [[1,1,1,1],[1,1,1,1],[1,1,1,1],[1,1,1,1]],
        cls: "is-part-c",
        head: "Encoder-only（语义理解、检索向量与重排模型）",
        kv: [
          ["可见性规则", "任意位置都能双向看到前后全部有效 token（仅屏蔽 padding 位）"],
          ["KV Cache 行为", "一次性前向编码整段输入，通常不做逐 token 自回归生成，无增量 KV 追加"],
          ["代表模型与任务", "BERT / BGE / RoBERTa · 向量 Embedding、Reranker、分类与打分"]
        ]
      },
      encdec: {
        title: "交叉注意力（Decoder Q → Encoder K/V 全可见）",
        axis: "列 = Encoder 输出位置（src0 → src3）",
        mask: [[1,1,1,1],[1,1,1,1],[1,1,1,1],[1,1,1,1]],
        cls: "is-part-b",
        head: "Encoder-Decoder（编码输入 + 条件自回归生成）",
        kv: [
          ["可见性规则", "Encoder 侧双向编码源序列；Decoder 侧既做因果自注意力，又通过 Cross-Attention 全看 Encoder 输出"],
          ["KV Cache 行为", "存在两套缓存：Cross-Attention 的源侧 K/V 算完一次恒定不变，Self-Attention 的目标侧 K/V 逐步追加"],
          ["代表模型与任务", "T5 / Whisper / 传统神经机器翻译 · 语音识别与条件序列转换"]
        ]
      }
    };
    var tabs = figure.querySelectorAll("[data-skel-mode]");
    var titleEl = figure.querySelector("[data-skel-title]");
    var axisEl = figure.querySelector("[data-skel-axis]");
    var matBox = figure.querySelector("[data-skel-matrix]");
    var detailBox = figure.querySelector("[data-skel-detail]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !matBox || !detailBox) return;

    function render(key) {
      var m = modes[key];
      setTabs(tabs, "data-skel-mode", key);
      titleEl.textContent = m.title;
      axisEl.textContent = m.axis;
      matBox.textContent = "";
      m.mask.forEach(function (row) {
        row.forEach(function (v) {
          matBox.appendChild(el("span", "learn-matrix-cell " + (v ? m.cls : "is-unused"), v ? "✓" : "×"));
        });
      });
      detailBox.textContent = "";
      var hd = el("div", "learn-stack-inspector-head");
      hd.appendChild(el("strong", "", m.head));
      detailBox.appendChild(hd);
      m.kv.forEach(function (pair) {
        var r = el("div", "learn-stack-kv");
        r.appendChild(el("span", "", pair[0]));
        r.appendChild(el("code", "", pair[1]));
        detailBox.appendChild(r);
      });
    }

    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (btn) { btn.addEventListener("click", function () { render(btn.getAttribute("data-skel-mode")); }); });
    render("decoder");
  });

  /* =========================================================
     8. 模型结构卷（Tokenizer / Embedding / RoPE / Attn / FFN / MoE / Long-Context）
     ========================================================= */
  document.querySelectorAll('[data-arch1-diagram="tok_template"]').forEach(function (figure) {
    var modes = {
      chat: {
        tokens: [["<|im_start|>system","is-part-d"],["你是技术助手","is-part-a"],["<|im_end|>","is-part-d"],["<|im_start|>user","is-part-d"],["解释一下 KV Cache","is-part-c"],["<|im_end|>","is-part-d"],["<|im_start|>assistant","is-part-d"],["KV Cache 缓存历史 K/V…","is-part-b"],["<|im_end|>","is-part-d"]],
        meta: [["Prefix Cache 命中: ","System + 历史对话轮次"],["解析器: ","普通流式文本解码"],["停止条件: ","命中 <|im_end|> 结束"]],
        note: "普通多轮对话：角色特殊标记划分每一轮边界；完整块仍在缓存且键匹配时，可复用对应前缀。"
      },
      agent: {
        tokens: [["<|im_start|>system","is-part-d"],["你是推理助手 + tools=[search, calc]","is-part-a"],["<|im_end|>","is-part-d"],["<|im_start|>user","is-part-d"],["查一下 HBM3e 带宽","is-part-c"],["<|im_end|>","is-part-d"],["<|im_start|>assistant","is-part-d"],["<tool_call>","is-part-d"],['{"name":"search","args":{"q":"HBM3e"}}',"is-part-b"],["</tool_call>","is-part-d"],["<|im_end|>","is-part-d"]],
        meta: [["Prefix Cache 命中: ","System + Tools（首段可复用）"],["推理侧解析器: ","Tool Call Parser 拦截 <tool_call>"],["停止条件: ","命中 <|im_end|> 交回外部执行工具"]],
        note: "Agent 工具调用本质是模板协议：System 段注入工具 Schema，模型吐出 <tool_call> 后停止，宿主执行工具再拼回 <tool_response> 继续续写。"
      },
      think: {
        tokens: [["<|im_start|>system","is-part-d"],["启用逐步推理","is-part-a"],["<|im_end|>","is-part-d"],["<|im_start|>user","is-part-d"],["算一下 128K 注意力倍数","is-part-c"],["<|im_end|>","is-part-d"],["<|im_start|>assistant","is-part-d"],["<think>","is-part-d"],["32 倍长度对应 32²=1024 倍…","is-part-b"],["</think>","is-part-d"],["计算量增长 1024 倍。","is-part-c"],["<|im_end|>","is-part-d"]],
        meta: [["Prefix Cache 命中: ","System + 前序问答"],["推理侧解析器: ","Reasoning Parser 拆分 <think> 进 reasoning_content"],["停止条件: ","</think> 切回正文，<|im_end|> 结束"]],
        note: "深度思考模型同样靠特殊标记划分思维链与最终答案，服务侧 Reasoning Parser 实时拆流，且下一轮常剔除历史 <think> 以节省上下文。"
      }
    };
    var tabs = figure.querySelectorAll("[data-tpl-mode]");
    var brkBtn = figure.querySelector("[data-tpl-break]");
    var stream = figure.querySelector("[data-tpl-stream]");
    var meta = figure.querySelector("[data-tpl-meta]");
    var note = figure.querySelector("[data-tpl-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !stream) return;
    var cur = "agent", broken = false;

    function render() {
      var m = modes[cur];
      setTabs(tabs, "data-tpl-mode", cur);
      if (brkBtn) { brkBtn.classList.toggle("is-active", broken); brkBtn.setAttribute("aria-pressed", broken ? "true" : "false"); }
      stream.textContent = "";
      m.tokens.forEach(function (tk, idx) {
        var cls = tk[1];
        var txt = tk[0];
        if (broken && idx === 1) { cls = "is-err-pill"; txt = "⚡[多1个空格] " + txt; }
        else if (broken && idx > 1 && cls === "is-part-a") { cls = "is-err-pill"; }
        stream.appendChild(el("span", "learn-tok-pill " + cls, txt));
      });
      meta.textContent = "";
      if (broken) {
        addBadge(meta, "与原序列共用: ", "0 个完整块（首块 ID 改变）", "is-err");
        addBadge(meta, "原缓存: ", "仍可供原序列使用", "is-warn");
        note.textContent = "本例首块已不同，后续块的父哈希也随之改变。若只改到第二块，第一块仍可匹配。";
      } else {
        m.meta.forEach(function (b) { addBadge(meta, b[0], b[1], ""); });
        note.textContent = m.note;
      }
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { cur = b.getAttribute("data-tpl-mode"); render(); }); });
    if (brkBtn) brkBtn.addEventListener("click", function () { broken = !broken; render(); });
    render();
  });

  document.querySelectorAll('[data-arch1-diagram="tok_bpe"]').forEach(function (figure) {
    var samples = {
      zh: { chunks: [["大模型","10421"],["推理","48209"],["加速","33105"],["的","9370"],["显存","87122"],["账本","61504"]], chars: "12 字符", cnt: "6 tokens", tip: "高频中文词直接合成单 Token", note: "高频词直接合并成单个 Token（如“大模型”“推理”），生僻词或跨语言片段会被拆成多个 UTF-8 字节级子词，直接拉长序列长度 S。" },
      code: { chunks: [["def","755"],[" flash","_attn","9812"],["(","7"],["q",",","11"],[" k",",","11"],[" v","):", "982"],["\n    ","262"],["return","471"]], chars: "33 字符", cnt: "8 tokens", tip: "空格缩进与关键字高频合并", note: "代码类文本里 4 空格缩进与常用关键字会被 BPE 合并成单 Token，但长自定义变量名会被切成多段子词。" },
      json: { chunks: [['{"',"4913"],["name","606"],['":"',"3309"],["search","1836"],['",',"497"],['"args":',"9104"],['{"q":',"8821"],['"HBM3e"}}',"7420"]], chars: "41 字符", cnt: "8~16 tokens", tip: "JSON 键名与花括号占额外 Token 预算", note: "Agent 工具调用里的 JSON 键名、引号和冗余缩进都会消耗真实 Token 预算；结构越冗长，Decode 步数越多、端到端越慢。" }
    };
    var tabs = figure.querySelectorAll("[data-bpe-sample]");
    var box = figure.querySelector("[data-bpe-chunks]");
    var meta = figure.querySelector("[data-bpe-meta]");
    var note = figure.querySelector("[data-bpe-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !box) return;
    function render(k) {
      var s = samples[k];
      setTabs(tabs, "data-bpe-sample", k);
      box.textContent = "";
      s.chunks.forEach(function (c, i) {
        var sp = el("span", "learn-tok-pill " + (i % 2 ? "is-part-b" : "is-part-a"));
        sp.appendChild(document.createTextNode(c[0]));
        sp.appendChild(el("small", "", "ID: " + c[c.length - 1]));
        box.appendChild(sp);
      });
      meta.textContent = "";
      addBadge(meta, "原始长度: ", s.chars, "");
      addBadge(meta, "切分 Token 数: ", s.cnt, "");
      addBadge(meta, "推理特点: ", s.tip, "");
      note.textContent = s.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-bpe-sample")); }); });
    render("zh");
  });

  document.querySelectorAll('[data-arch1-diagram="emb_engram"]').forEach(function (figure) {
    var modes = {
      base: {
        boxes: [["入口 · 1-gram 查表","Token Embedding","按单 token ID 从 [V,D] 抽 1 行（几乎零算力）","is-part-c"],["中间 · ×L 层","Transformer 主干","Attention + FFN/MoE 处理动态语义","is-part-a"],["出口 · 大 GEMM","LM Head [D, V]","对末位 token 投影到词表维 V 产出 logits","is-part-b"],["进阶 · 自投机","MTP 多预测头","后端支持时可提议草稿","is-part-d"]],
        meta: [["入口原语: ","O(1) 抽行 Gather"],["出口原语: ","大词表 GEMM（V 常达 150K+）"],["显存优化: ","Prefill 仅对末位有效 token 算 LM Head"]],
        note: "传统架构入口极轻、出口偏重；挂载 MTP 头后，输出端还能在推理期直接充当原生投机解码草稿头。"
      },
      engram: {
        boxes: [["步骤 1 · 压缩","Tokenizer 规范化","折叠大小写与空白变体，浓缩语义 ID 空间","is-part-d"],["步骤 2 · 哈希","多头 N-gram 哈希","对当前及前 n−1 个 token 计算确定性索引","is-part-a"],["步骤 3 · O(1) 查表","静态记忆大表","取出选中行，位置由部署决定","is-part-c"],["步骤 4 · 融合","上下文门控注入","按当前隐藏状态动态门控，加回残差主干","is-part-b"]],
        meta: [["计算原语: ","O(1) 静态查表（非 GEMM）"],["与 MoE 关系: ","条件记忆 vs 条件计算（双轴正交稀疏）"],["显存优势: ","已知地址 → 有机会提前取行","is-warn"]],
        note: "地址取决于已知 ID，门控还要等隐藏状态。设备缓存未命中时，取行与传输能否赶上这一步？"
      }
    };
    var tabs = figure.querySelectorAll("[data-emb-mode]");
    var flow = figure.querySelector("[data-emb-flow]");
    var meta = figure.querySelector("[data-emb-meta]");
    var note = figure.querySelector("[data-emb-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !flow) return;
    function render(k) {
      var m = modes[k];
      setTabs(tabs, "data-emb-mode", k);
      flow.textContent = "";
      m.boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        flow.appendChild(bx);
      });
      meta.textContent = "";
      m.meta.forEach(function (bg) { addBadge(meta, bg[0], bg[1], bg[2] || ""); });
      note.textContent = m.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-emb-mode")); }); });
    render("engram");
  });

  document.querySelectorAll('[data-arch1-diagram="emb_vocab_tp"]').forEach(function (figure) {
    var modes = {
      wrong: {
        boxes: [["Rank 0 各自 Softmax","[0.731, 0.269]","局部概率之和 = 1.00","is-part-a"],["Rank 1 各自 Softmax","[0.953, 0.047]","局部概率之和 = 1.00","is-part-b"],["直接拼接结果 ❌","总和 = 2.000！","非法分布：分片数 N 会把总和放大 N 倍！","is-err-box"]],
        note: "错误做法：每张卡只看到半张词表，各自做 Softmax 后直接拼接会导致总和变成 2.0，且 Rank 0 最大项被严重虚高！"
      },
      right: {
        boxes: [["Rank 0（前一半词表）","logits = [2.0, 1.0]","局部 max = 2.0","is-part-a"],["Rank 1（后一半词表）","logits = [3.0, 0.0]","局部 max = 3.0","is-part-b"],["轻量 AllReduce ✓","全局 max=3.0 · sum=1.55","每个预测位置归约 max 和 sum","is-part-c"]],
        note: "归约后各卡得到自己的概率分片。按词表顺序合看，约为 [0.237, 0.087, 0.644, 0.032]（总和 = 1.000）。"
      }
    };
    var tabs = figure.querySelectorAll("[data-vtp-mode]");
    var view = figure.querySelector("[data-vtp-view]");
    var note = figure.querySelector("[data-vtp-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !view) return;
    function render(k) {
      var m = modes[k];
      setTabs(tabs, "data-vtp-mode", k);
      view.textContent = "";
      m.boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        view.appendChild(bx);
      });
      note.textContent = m.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-vtp-mode")); }); });
    render("right");
  });

  document.querySelectorAll('[data-arch1-diagram="rope_rot"]').forEach(function (figure) {
    var mBtns = figure.querySelectorAll("[data-rope-m]");
    var nBtns = figure.querySelectorAll("[data-rope-n]");
    var flow = figure.querySelector("[data-rope-flow]");
    var meta = figure.querySelector("[data-rope-meta]");
    var note = figure.querySelector("[data-rope-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!mBtns.length || !flow) return;
    var curM = 4, curN = 2;
    function render() {
      mBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-rope-m")) === curM); });
      nBtns.forEach(function (b) { b.classList.toggle("is-active", Number(b.getAttribute("data-rope-n")) === curN); });
      var dm = curM - curN;
      var angM = curM * 15, angN = curN * 15, angD = dm * 15;
      var cosVal = Math.cos(angD * Math.PI / 180).toFixed(3);
      var phase = figure.querySelector("[data-phase]");
      if (phase) {
        phase.querySelector("[data-axis-q]").setAttribute("transform", "rotate(" + -angM + " 66 53)");
        phase.querySelector("[data-axis-k]").setAttribute("transform", "rotate(" + -angN + " 66 53)");
        phase.querySelector("[data-phase-q]").textContent = "Q → " + angM + "°";
        phase.querySelector("[data-phase-k]").textContent = "K ○ " + angN + "°";
        phase.querySelector("[data-phase-dot]").textContent = "Q · K = " + cosVal + (dm < 0 ? "  MASK" : "");
      }
      var boxes = [
        ["Query 旋转角", "m · θ = " + curM + " × 15° = " + angM + "°", "对 (q₀, q₁) 二维平面逆时针旋转 " + angM + "°", "is-part-a"],
        ["Key 旋转角", "n · θ = " + curN + " × 15° = " + angN + "°", "对 (k₀, k₁) 二维平面逆时针旋转 " + angN + "°", "is-part-b"],
        ["点积相对夹角", "(m − n) · θ = " + (angD >= 0 ? "+" : "") + angD + "°", "内积只依赖相对距离 Δ = " + dm, "is-part-c"],
        ["余弦调制 cos((m−n)θ)", "cos(" + angD + "°) = " + cosVal, "任何满足 m−n = " + dm + " 的位置对结果全同", "is-part-d"]
      ];
      flow.textContent = "";
      boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        flow.appendChild(bx);
      });
      meta.textContent = "";
      addBadge(meta, "绝对位置: ", "m=" + curM + ", n=" + curN, "");
      addBadge(meta, "相对距离 Δ = m − n: ", (dm >= 0 ? "+" : "") + dm, dm < 0 ? "is-warn" : "");
      addBadge(meta, "配对警示: ", "相邻配对 (2i,2i+1) ≠ 前后半切 (i, i+d/2)", "");
      note.textContent = dm < 0
        ? "注意：当前 m < n（Key 在 Query 之后），在自回归因果掩码下该位置会被屏蔽为 −∞。"
        : "验证不变性：只要保持相对距离 m − n = " + dm + "，无论把句子整体往后平移多少位，旋转后的点积调制因子都是 " + cosVal + "！";
    }
    if (ctrl) ctrl.hidden = false;
    mBtns.forEach(function (b) { b.addEventListener("click", function () { curM = Number(b.getAttribute("data-rope-m")); render(); }); });
    nBtns.forEach(function (b) { b.addEventListener("click", function () { curN = Number(b.getAttribute("data-rope-n")); render(); }); });
    render();
  });

  document.querySelectorAll('[data-arch1-diagram="rope_extrap"]').forEach(function (figure) {
    var modes = {
      mrope: {
        boxes: [["时间轴 T 频段","视频帧 / 文本步号","分配给每头特征的前段维度对","is-part-a"],["高度轴 H 频段","图像 Patch 行号","文本 token 时 T=H=W 退化为标准 1D RoPE","is-part-b"],["宽度轴 W 频段","图像 Patch 列号","精准表达视觉二维空间邻接关系","is-part-c"],["推理元数据要求","3 组 position_ids","shape [3, S]；Decode 续写须接续最大坐标","is-part-d"]],
        note: "mRoPE 把单头维度的旋转频段切给 (T, H, W) 三条轴：同一框架里同时统一纯文本、多图与视频输入，[3, S] 为省略批维的示意。"
      },
      pi: {
        boxes: [["核心操作","m → m / s","把目标长度强行除以倍数 s 压缩回原窗口","is-part-a"],["低频表现","角度留在训练区","减小未见相位的风险","is-part-c"],["高频代价","相邻词分辨率变钝","秒针也被压慢，削弱局部语序敏感度","is-part-b"],["工程条件","通常需长文本微调","直接零微调外推易掉点","is-part-d"]],
        note: "PI 取 s = 4，上图两步夹角从 30° 缩至 7.5°，同向单位向量的点积从 0.866 升至约 0.991。"
      },
      yarn: {
        boxes: [["高频段（秒针）","不插值（原速旋转）","保留这部分原始角频率","is-part-c"],["中频段（过渡）","线性平滑混合","避免频段跳变引起的分布不连续","is-part-a"],["低频段（时针）","按比例插值","延长慢频段周期","is-part-b"],["温度补偿","调整注意力尺度","效果需按长度评测","is-part-d"]],
        note: "这里画的是 YaRN 的分段处理。NTK-aware 可改 base，两者的频率映射不同。"
      }
    };
    var tabs = figure.querySelectorAll("[data-ext-mode]");
    var flow = figure.querySelector("[data-ext-flow]");
    var note = figure.querySelector("[data-ext-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !flow) return;
    function render(k) {
      var m = modes[k];
      setTabs(tabs, "data-ext-mode", k);
      flow.textContent = "";
      m.boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        flow.appendChild(bx);
      });
      note.textContent = m.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-ext-mode")); }); });
    render("mrope");
  });

  document.querySelectorAll("#attn-rows").forEach(function (lab) {
    const keys = [[1,0],[0,1],[1,1],[0,0],[2,2]];
    const controls = lab.querySelector(".controls");
    const hint = el("small","",controls.textContent);
    const control = el("button","","改为 V₄ = 10");
    control.type = "button";
    control.dataset.perturb = "";
    controls.replaceChildren();
    ["Q₃ · [1, 0]", "Q₄ · [0, 1]"].forEach((text,i)=>{
      const btn=el("button","",text);
      btn.type="button";
      btn.dataset.row=String(i+3);
      controls.appendChild(btn);
      lab.querySelector(".mask"+(i+3)).dataset.mask=String(i+3);
    });
    controls.append(control,hint);
    lab.querySelector(".out").setAttribute("aria-live","polite");
    const calc = lab.querySelector(".calc");
    let pos = 3, changed = false;
    function line(label, values) {
      const row = el("div","arow");
      row.appendChild(el("b","",label));
      values.forEach((v,i) => row.appendChild(el("span",i>pos?"off":"",String(v))));
      calc.appendChild(row);
    }
    function render() {
      lab.querySelectorAll("[data-row]").forEach(b => b.setAttribute("aria-pressed",+b.dataset.row===pos));
      lab.querySelectorAll("[data-mask]").forEach(b => b.classList.toggle("active",+b.dataset.mask===pos));
      control.setAttribute("aria-pressed",changed);
      control.textContent = changed ? "恢复 V₄ = 5" : "改为 V₄ = 10";
      const values = [1,2,3,4,changed?10:5];
      const dots = keys.map(key => key[pos-3]);
      const scaled = dots.map(x => x / Math.sqrt(2));
      const masked = scaled.map((x,i) => i>pos ? -Infinity : x);
      const sum = xs => xs.reduce((a,b)=>a+b,0);
      const denom = sum(masked.map(Math.exp));
      const weights = masked.map(x=>Math.exp(x)/denom);
      const terms = weights.map((w,i)=>w*values[i]);
      const show = xs => xs.map(x=>x===-Infinity?"−∞":x.toFixed(3));
      calc.replaceChildren();
      line("K",keys.map(k=>"["+k+"]")); line("V",values);
      line("Q·K",dots); line("÷ √2",show(scaled)); line("Mask",show(masked));
      line("Softmax",show(weights)); line("w × V",show(terms));
      lab.querySelector(".out").textContent = "O" + pos + " = " + sum(terms).toFixed(6) + " · " +
        (pos===3 ? "t4 在未来，exp(−∞) = 0，改 V₄ 不影响此行。" : "t4 可见，V₄ 增加 5 使输出增加 " + (5*weights[4]).toFixed(6) + "。");
      lab.querySelector(".sum").textContent = "Softmax 分母 Σ exp(Mask 后分数) = "+denom.toFixed(4)+"，权重和 = "+sum(weights).toFixed(4)+"。输出按未舍入的末行求和。";
    }
    control.onclick = () => { changed=!changed; render(); };
    lab.querySelectorAll("[data-row]").forEach(b=>b.onclick=()=>{pos=+b.dataset.row; render();});
    render();
    lab.querySelector(".controls").hidden=false;
  });

  document.querySelectorAll('[data-arch2-diagram="attn_kv"]').forEach(function (figure) {
    var modes = {
      mha: {
        boxes: [["Query 头","8 个 Q 头","每头独占 1 组 K/V","is-part-a"],["KV Cache 存储","8 组 K + 8 组 V","每 token 每层存 2×8×d 元素","is-part-b"],["相对体积","100%（基线）","长上下文极易爆显存与带宽","is-part-c"],["特点","原始多头基线","表达力强但 Decode 带宽代价高","is-part-d"]],
        pct: 100, label: "MHA", ratio: "1.00×", tag: "基线",
        note: "MHA（标准多头注意力）：每个 Q 头独享 K/V，参数与 KV Cache 最大，长上下文高并发时很快顶到 HBM 上限。"
      },
      gqa: {
        boxes: [["Query 头","8 个 Q 头（分 2 组）","Q0~Q3 共享 KV0 · Q4~Q7 共享 KV1","is-part-a"],["KV Cache 存储","2 组 K + 2 组 V","每 token 每层存 2×2×d 元素","is-part-b"],["相对体积","25%（压缩 4×）","Decode 读 KV 带宽同步降至 1/4","is-part-c"],["特点","主流黄金甜点","几乎无损 MHA 表达力，Qwen/LLaMA 标配","is-part-d"]],
        pct: 25, label: "GQA 4:1", ratio: "0.25×", tag: "省 75%",
        note: "GQA（分组查询注意力）让每 4 个 Query 头共享 1 组 K/V：不减少 Query 计算能力，却把 KV Cache 显存和 Decode 读 KV 带宽砍掉 75%。"
      },
      mqa: {
        boxes: [["Query 头","8 个 Q 头","全部 Q 头共享唯一 1 组 K/V","is-part-a"],["KV Cache 存储","1 组 K + 1 组 V","每 token 每层存 2×1×d 元素","is-part-b"],["相对体积","12.5%（压缩 8×）","极致省带宽","is-part-c"],["特点","激进压缩","部分模型训练稳定性与精度略逊于 GQA","is-part-d"]],
        pct: 12.5, label: "MQA 8:1", ratio: "0.125×", tag: "省 87.5%",
        note: "MQA（多查询注意力）把所有 Query 头压到唯一一套 KV 上：带宽极省，但今天大多模型更偏向 GQA 或 MLA 的折中方案。"
      },
      mla: {
        boxes: [["Query 头","全部 Q 头（如 128 头）","Decode 时吸收 W_UK 直接对 c_KV 打分","is-part-a"],["KV Cache 存储","单份潜向量 c_KV + k_R","如 512 + 64 = 576 维（不再存每头 K/V）","is-part-b"],["相对体积","≈ 6%（压缩 15×+）","大幅释放长上下文并发空间","is-part-c"],["特点","DeepSeek-V2/V3 核心","低秩压缩 + 解耦 RoPE + 矩阵吸收","is-part-d"]],
        pct: 7, label: "MLA", ratio: "~0.06×", tag: "省 93%+",
        note: "MLA（多头潜在注意力）：只存极窄的联合压缩潜向量 c_KV 与解耦位置向量 k_R，兼顾超越 MHA 的表达力与比 MQA 更低的 KV 体积！"
      }
    };
    var tabs = figure.querySelectorAll("[data-kv-mode]");
    var flow = figure.querySelector("[data-kv-flow]");
    var bars = figure.querySelector("[data-kv-bars]");
    var note = figure.querySelector("[data-kv-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !flow) return;
    function render(k) {
      var m = modes[k];
      setTabs(tabs, "data-kv-mode", k);
      flow.textContent = "";
      m.boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        flow.appendChild(bx);
      });
      if (bars) {
        var rows = bars.querySelectorAll(".learn-prob-row");
        if (rows[1]) {
          rows[1].querySelector(".learn-prob-tok small").textContent = m.label;
          rows[1].querySelector(".learn-prob-fill").style.width = m.pct + "%";
          rows[1].querySelector(".learn-prob-val").textContent = m.ratio;
          rows[1].querySelector(".learn-prob-tag").textContent = m.tag;
        }
      }
      note.textContent = m.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-kv-mode")); }); });
    render("gqa");
  });

  document.querySelectorAll('[data-arch2-diagram="attn_mla"]').forEach(function (figure) {
    var modes = {
      naive: {
        boxes: [["步骤 1 · 读缓存","读全部历史 c_KV","[Sk, dc]","is-part-a"],["步骤 2 · 展开大 K ❌","K = c_KV · W_UK","物化 [Sk, H×d] 巨型 K 矩阵！","is-err-box"],["步骤 3 · 展开大 V ❌","V = c_KV · W_UV","物化 [Sk, H×dv] 巨型 V 矩阵！","is-err-box"],["步骤 4 · 标准打分","Softmax(q·Kᵀ)·V","Decode 期 HBM 临时读写直接爆炸","is-part-b"]],
        note: "朴素展开在 Prefill 大 Sq 时可用（配合 FlashAttention）；但在 Decode（Sq=1）下若把历史 10 万步 c_KV 展开成大 K/V，会把省下来的带宽全部吐回去！"
      },
      absorb: {
        boxes: [["步骤 1 · 吸收 W_UK","q' = q · W_UKᵀ","把升维权重提前乘到单个 Query 上（几乎零开销）","is-part-a"],["步骤 2 · 直接打分","score = q' · c_KVᵀ","直接拿单份低秩潜向量 c_KV 点积，不解压大 K！","is-part-c"],["步骤 3 · 潜空间汇总","o_lat = softmax(s) · c_KV","直接在压缩潜空间里加权求和，不解压大 V！","is-part-b"],["步骤 4 · 吸收 W_UV","out = o_lat · (W_UV · W_O)","将 V 升维矩阵合并进输出投影，一次回到 D 维","is-part-d"]],
        note: "代数结合律创造奇迹：(q · W_UKᵀ) · c_KVᵀ ≡ q · (c_KV · W_UK)ᵀ！Decode 单步 HBM 只需搬运极小的 c_KV（+ 解耦 k_R），无需展开巨型完整 K/V。"
      }
    };
    var tabs = figure.querySelectorAll("[data-mla-mode]");
    var flow = figure.querySelector("[data-mla-flow]");
    var note = figure.querySelector("[data-mla-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !flow) return;
    function render(k) {
      var m = modes[k];
      setTabs(tabs, "data-mla-mode", k);
      flow.textContent = "";
      m.boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        flow.appendChild(bx);
      });
      note.textContent = m.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-mla-mode")); }); });
    render("absorb");
  });

  document.querySelectorAll('[data-arch2-diagram="ffn_act"]').forEach(function (figure) {
    var acts = {
      relu: { label: "ReLU(x)", sub: "负区全 0（高稀疏）", vals: [["-2.0","0.00"],["-1.0","0.00"],["0.0","0.00"],["1.0","+1.00"],["2.0","+2.00"]], badges: [["公式: ","max(0, x)"],["稀疏性: ","负半轴全 0（天然稀疏）"],["量化特性: ","全非负偏斜 → 可比较非对称量化","is-warn"],["代表: ","原始 Transformer / OPT"]], note: "ReLU 计算最简单、把非正输入置零，但负区梯度恒 0；输出全非负使对称量化浪费一半刻度。" },
      relu2: { label: "ReLU²(x)", sub: "零点同 ReLU", vals: [["-2.0","0.00"],["-1.0","0.00"],["0.0","0.00"],["1.0","+1.00"],["2.0","+4.00"]], badges: [["公式: ","max(0, x)²"],["稀疏性: ","正值平方，零点不变"],["算子成本: ","无超越函数（仅比较与平方）"],["代表: ","Primer / 部分稀疏友好模型"]], note: "ReLU² 兼顾了 ReLU 的高稀疏无超越函数优势与更平滑的一阶导数，但在大数值端增长更快，需防 FP16 溢出。" },
      gelu: { label: "GELU(x)", sub: "负区平滑微凹", vals: [["-2.0","-0.05"],["-1.0","-0.16"],["0.0","0.00"],["1.0","+0.84"],["2.0","+1.95"]], badges: [["公式: ","x · Φ(x)（常用 tanh 近似）"],["稀疏性: ","低（负区保留小幅非零）"],["算子成本: ","含超越函数（依赖 SFU/Vector 融合）"],["代表: ","BERT / GPT-2 / GPT-3"]], note: "GELU 按输入大小平滑加权通过，避免了 ReLU 在 0 点的硬折角，曾是 GPT-2/GPT-3 时代绝对主力。" },
      silu: { label: "SiLU(x)", sub: "x · sigmoid(x)", vals: [["-2.0","-0.24"],["-1.0","-0.27"],["0.0","0.00"],["1.0","+0.73"],["2.0","+1.76"]], badges: [["公式: ","x / (1 + e⁻ˣ)"],["形态: ","平滑非单调（x≈−1.28 处达谷底）"],["工程用法: ","可与门控乘法融合"],["代表: ","现代 SwiGLU 内部激活"]], note: "SiLU（Swish）形态与 GELU 高度相似且计算更简洁，是现代门控 FFN（SwiGLU）的核心激活核。" },
      swiglu: { label: "2·SiLU(x)", sub: "up = 2 · 降维前", vals: [-2,-1,0,1,2].map(function (x) {
        return [x.toFixed(1), (x > 0 ? "+" : "") + (2*x/(1+Math.exp(-x))).toFixed(2)];
      }), badges: [["公式: ","down(SiLU(xW_gate) ⊙ (xW_up))"],["矩阵数: ","3 矩阵（中间维常取 ≈ 8/3 D）"],["融合算子: ","gate+up 合并 GEMM + silu_and_mul","is-warn"],["代表模型: ","LLaMA / Qwen / DeepSeek / GLM"]], note: "此处 x 是 gate 投影结果。固定 up = 2，切换 SiLU 与 SwiGLU 比较乘积，之后仍需 down 投影。" }
    };
    var tabs = figure.querySelectorAll("[data-act-key]");
    var grid = figure.querySelector("[data-act-grid]");
    var meta = figure.querySelector("[data-act-meta]");
    var note = figure.querySelector("[data-act-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !grid) return;
    function render(k) {
      var a = acts[k];
      setTabs(tabs, "data-act-key", k);
      grid.textContent = "";
      a.vals.forEach(function (v) {
        var card = el("div", "learn-quant-card");
        card.appendChild(el("small", "", "输入 x"));
        card.appendChild(el("b", "", v[0]));
        card.appendChild(el("span", "learn-quant-arrow", "↓ " + a.label));
        card.appendChild(el("code", "is-part-c", v[1]));
        card.appendChild(el("small", "", a.sub));
        grid.appendChild(card);
      });
      meta.textContent = "";
      a.badges.forEach(function (bg) { addBadge(meta, bg[0], bg[1], bg[2] || ""); });
      note.textContent = a.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-act-key")); }); });
    render("swiglu");
  });

  document.querySelectorAll('[data-arch2-diagram="ffn_norm"]').forEach(function (figure) {
    var modes = {
      fuse: {
        boxes: [["合并投影","gate_up_proj","把 W_gate 和 W_up 拼成 1 次 [T,D]@[D,2I] 大 GEMM","is-part-a"],["融合激活","silu_and_mul","SiLU(a)⊙b 可避免中间激活写回再读","is-part-b"],["降维投影","down_proj","[T, I] @ [I, D] → 回到隐藏维 D","is-part-c"],["残差融合","fused_add_rmsnorm","残差相加与下层 RMSNorm 常融进同一个 Kernel","is-part-d"]],
        note: "Norm 包含特征归约。图中最后一步跨到下一次归一化，融合与否要看残差接口与后端支持。"
      },
      rms: {
        boxes: [["输入 x","[3,4] → [4,5]","同一行的每项都加 1","is-part-a"],["LayerNorm","[−1,1] → [−1,1]","两次标准差均为 0.5","is-part-b"],["RMSNorm · 原行","[0.849, 1.131]","[3,4] ÷ √12.5","is-part-c"],["RMSNorm · 平移","[0.883, 1.104]","[4,5] ÷ √20.5","is-part-d"]],
        note: "为手算取 γ = 1、β = ε = 0。减均值会抵消平移，直接除以均方根则保留差异。实际运行使用配置的 ε。"
      },
      qknorm: {
        boxes: [["Pre-Norm 主干","x = x + Sub(Norm(x))","残差绕过子层与归一化","is-part-a"],["Post-Norm（旧）","x = Norm(x + Sub(x))","相加后的整行再做归一化","is-part-b"],["QK-Norm（新趋势）","Norm(Q) · Norm(K)ᵀ","在点积前对 Q/K 按头做轻量 RMSNorm","is-part-c"],["核心收益","调节 Q、K 的尺度","提升超深层、低精度与长上下文数值稳定性","is-part-d"]],
        note: "Pre-Norm 稳定了主干残差流，而 QK-Norm（如 Qwen3 / Gemma）进一步管住了注意力打分自身的数值爆炸风险。"
      }
    };
    var tabs = figure.querySelectorAll("[data-norm-tab]");
    var flow = figure.querySelector("[data-norm-flow]");
    var note = figure.querySelector("[data-norm-note]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !flow) return;
    function render(k) {
      var m = modes[k];
      setTabs(tabs, "data-norm-tab", k);
      flow.textContent = "";
      m.boxes.forEach(function (b) {
        var bx = el("div", "learn-scheme-box " + b[3]);
        bx.appendChild(el("small", "", b[0])); bx.appendChild(el("strong", "", b[1])); bx.appendChild(el("span", "", b[2]));
        flow.appendChild(bx);
      });
      note.textContent = m.note;
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { render(b.getAttribute("data-norm-tab")); }); });
    render("fuse");
  });

  document.querySelectorAll("#moe-load").forEach(function (lab) {
    const cases = {
      bal: ["01","01","23","23","01","01","23","23"],
      skew: ["01","01","02","03","01","01","12","13"],
      pair: Array(8).fill("02")
    };
    const rank = e => Math.floor(e/2);
    const origin = i => Math.floor(i/4);
    const modes = lab.querySelectorAll("[data-moe-mode]");
    const tokens = lab.querySelectorAll("[data-token]");
    let mode="bal", focus=2;
    function render() {
      const routes = cases[mode].map(pair=>Array.from(pair,Number));
      const counts = [0,0,0,0];
      let remote=0, targets=0;
      modes.forEach(b=>b.setAttribute("aria-pressed",b.dataset.moeMode===mode));
      routes.forEach((pair,i)=>{
        const dest = new Set();
        pair.forEach(e=>{
          counts[e]++;
          if(rank(e)!==origin(i)){ remote++; dest.add(rank(e)); }
        });
        targets+=dest.size;
        tokens[i].setAttribute("aria-pressed",i===focus);
        tokens[i].querySelector("small").textContent="E"+pair.join("·E");
      });
      const active=routes[focus];
      const totals=[counts[0]+counts[1],counts[2]+counts[3]];
      const peak=Math.max(...totals);
      lab.querySelector("[data-trace]").textContent="t"+focus+" 从卡 "+origin(focus)+" → "+active.map(e=>"E"+e+"（卡 "+rank(e)+"）").join(" + ");
      lab.querySelector("[data-union]").textContent="Expert Union · "+counts.filter(Boolean).length+" / 4";
      lab.querySelectorAll(".load").forEach((row,e)=>{
        row.classList.toggle("selected",active.includes(e));
        row.querySelector("i").style.width=counts[e]*100/routes.length+"%";
        row.querySelector("span").textContent=counts[e];
      });
      lab.querySelectorAll(".rank").forEach((row,r)=>{
        row.classList.toggle("hot",totals[r]>totals[1-r]);
        row.querySelector("[data-total]").textContent=counts[r*2]+" + "+counts[r*2+1]+" = "+totals[r]+" 个任务";
      });
      lab.querySelector("[data-result]").textContent="最重卡 "+peak+" 个任务 / 均值 8 = "+(peak/8)+"×。"+{
        bal:"每位专家和两张卡都均衡。",skew:"四位专家都工作，卡 0 却承担了四分之三的任务。",pair:"E1、E3 闲置，但两张卡的任务数相等。"
      }[mode];
      lab.querySelector("[data-remote]").textContent="跨卡专家任务 "+remote+" 个 → 按 token 与远端卡去重后 "+targets+" 对（仅统计 Dispatch 方向）。";
    }
    modes.forEach(b=>b.onclick=()=>{mode=b.dataset.moeMode;render();});
    tokens.forEach(b=>b.onclick=()=>{focus=+b.dataset.token;render();});
    render();
    lab.querySelector(".controls").hidden=false;
  });

  document.querySelectorAll('[data-arch2-diagram="moe_engram"]').forEach(function (figure) {
    var tabs = figure.querySelectorAll("[data-sp-mode]");
    var grid = figure.querySelector("[data-sp-grid]");
    var lanes = figure.querySelectorAll("[data-sp-lane]");
    var ctrl = figure.querySelector(".learn-math-control");
    if (!tabs.length || !grid) return;
    function setMode(mode) {
      setTabs(tabs, "data-sp-mode", mode);
      grid.classList.toggle("is-single-lane", mode !== "both");
      lanes.forEach(function (l) { l.hidden = mode !== "both" && l.getAttribute("data-sp-lane") !== mode; });
    }
    if (ctrl) ctrl.hidden = false;
    tabs.forEach(function (b) { b.addEventListener("click", function () { setMode(b.getAttribute("data-sp-mode")); }); });
    setMode("both");
  });

  document.querySelectorAll(".lc-lab").forEach(function (figure) {
    const field = name => figure.querySelector("[data-" + name + "]");
    const write = (name, text) => { field(name).textContent = text; };
    const fmt = n => n.toLocaleString("en-US");
    const tri = n => n * (n + 1) / 2;
    function count() {
      const L = +field("length").value, k = +field("budget").value;
      const whole = field("phase").value === "prefill", m = Math.min(L, k);
      const dense = whole ? tri(L) : L;
      const pairs = whole ? tri(m) + (L - m) * m : m;
      write("input", whole ? "Prefill · " + fmt(L) + " 行" : "Decode · 1 行，含当前共 " + fmt(L) + " 个位置");
      write("index", "Indexer → " + fmt(dense) + " 个位置分数" + (whole ? "（1 + … + L）" : "（L）"));
      write("read", "Main Attention → " + fmt(pairs) + " 对 / 稠密 " + fmt(dense) + " 对");
      write("formula", whole ? "前 " + m + " 行共 " + fmt(tri(m)) + " 对，余下 " + fmt(L-m) + " 行各 " + m + " 对。" : "min(" + fmt(L) + ", " + k + ") = " + m + "，只计算最后一行。");
      write("answer", pairs === dense ? "K 足以覆盖所有可见位置，主配对没有减少。实现可跳过索引。" : "主配对减少 " + ((dense-pairs)*100/dense).toFixed(2) + "%。仍需索引和选取，不能按此折算加速比。");
      write("cache", "若保留全部 KV，仍须容纳 " + fmt(L) + " 个位置，约为 4K 的 " + (L/4096).toLocaleString("en-US",{maximumSignificantDigits:4}) + " 倍。");
    }
    function select() {
      const mode = field("method").value, ranked = mode === "dsa";
      field("budget").disabled = field("score").disabled = !ranked;
      const scores = [2,94,5,3,+field("score").value,4,1,6,11,15,91,99];
      const ids = scores.map((_, i) => i);
      const order = ids.slice().sort((a,b) => scores[b]-scores[a]);
      const k = +field("budget").value;
      const picked = ranked ? order.slice(0,k) : mode === "full" ? ids :
        mode === "swa" ? ids.slice(-4) : ids.filter(i => i < 4 || i >= 8);
      write("stage", {dsa:"Indexer · 12 个位置打分",full:"Full · 无筛选",swa:"Window · 最近 4 位",block:"Block · 首块 + 末尾窗口"}[mode]);
      const slots = field("slots");
      slots.replaceChildren();
      ids.forEach(i => {
        const hit = picked.includes(i);
        const tile = el("span", (hit ? "hit " : "") + (i===4 ? "proof" : ""), "t" + i + (hit ? " ✓" : ""));
        tile.appendChild(el("b", "", ranked ? (scores[i]/100).toFixed(2) : hit ? "选中" : "跳过"));
        slots.appendChild(tile);
      });
      write("select", (ranked ? "Top-" + k : "位置") + " → " + picked.map(i=>"t"+i).join(" · "));
      write("read", "Main Attention → 本层直接使用 " + picked.length + " 个位置的 KV");
      const rank = order.indexOf(4)+1;
      write("answer", (ranked ? "t4 排第 " + rank + "，" : "t4 ") +
        (picked.includes(4) ? "入选。当前行能直接访问定义，但未必答对。" : "漏选。当前行不能直接访问定义。") +
        (mode==="block" ? "此处只画两条原位置路径，压缩分支仍可能传递摘要。" : ""));
    }
    const render = field("length") ? count : select;
    figure.addEventListener("change", render);
    if (field("small")) field("small").onclick = () => {
      field("length").value = "12"; field("budget").value = "4"; count();
    };
    if (field("reset")) field("reset").onclick = () => {
      field("method").value = "dsa"; field("score").value = "88"; field("budget").value = "4"; select();
    };
    render();
    figure.querySelector(".lc-controls").hidden = false;
  });

  /* =========================================================
     9. 推理理论分析（Roofline 交互实验室 & 显存并发账本）
     ========================================================= */
  document.querySelectorAll('[data-theory-lab="roofline"]').forEach(function (figure) {
    var hwBtns = figure.querySelectorAll("[data-rf-hw]");
    var ctrl = figure.querySelector(".learn-math-control");
    var sliders = figure.querySelector("[data-rf-sliders]");
    var bInput = figure.querySelector("[data-rf-b]");
    var wSelect = figure.querySelector("[data-rf-w]");
    var gSelect = figure.querySelector("[data-rf-g]");
    var kvSelect = figure.querySelector("[data-rf-kv]");
    var bVal = figure.querySelector("[data-rf-b-val]");
    var wVal = figure.querySelector("[data-rf-w-val]");
    var gVal = figure.querySelector("[data-rf-g-val]");
    var plot = figure.querySelector("[data-rf-plot]");
    var meta = figure.querySelector("[data-rf-meta]");
    var note = figure.querySelector("[data-rf-note]");
    if (!hwBtns.length || !plot || !bInput || !wSelect || !gSelect) return;

    var SVG_NS = "http://www.w3.org/2000/svg";
    var batches = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512];
    var hws = {
      h100_bf16: { name: "H100 BF16", peak: 989, bw: 3.35 },
      h100_fp8: { name: "H100 FP8", peak: 1979, bw: 3.35 },
      a910b_fp16: { name: "教学档 FP16", peak: 320, bw: 1.60 }
    };
    var curHw = "h100_bf16";

    function svgEl(tag, attrs, text) {
      var n = document.createElementNS(SVG_NS, tag);
      Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
      if (text !== undefined) n.textContent = text;
      return n;
    }
    function xOf(oi) {
      var c = Math.max(0.75, Math.min(2000, oi));
      return 90 + 185 * Math.log10(c);
    }
    function yOf(tf) {
      var c = Math.max(1, Math.min(3000, tf));
      return 248 - 63 * Math.log10(c);
    }

    function render() {
      var hw = hws[curHw];
      var B = batches[parseInt(bInput.value, 10) || 0];
      var bwBytes = parseFloat(wSelect.value);
      var g = parseFloat(gSelect.value);
      var ridge = hw.peak / hw.bw;
      var D = 4096;
      var bAct = 2;
      var oiLin = (2 * B * D * D) / (bwBytes * D * D + 2 * B * D * bAct);
      var tfLin = Math.min(hw.peak, oiLin * hw.bw);
      var bKv = kvSelect ? Number(kvSelect.value) : 2;
      var oiAtt = (2 * g) / bKv;
      var tfAtt = Math.min(hw.peak, oiAtt * hw.bw);
      var bStar = Math.ceil(ridge * bwBytes * D / (2 * D - 2 * bAct * ridge));

      if (bVal) bVal.textContent = String(B);
      if (wVal) wVal.textContent = bwBytes === 2 ? "BF16 (2B)" : (bwBytes === 1 ? "8 位 (1B)" : "W4A16 (0.5B)");
      if (gVal) gVal.textContent = g === 1 ? "MHA (g=1)" : (g === 8 ? "GQA-8 (g=8)" : "MQA (g=64)");

      plot.textContent = "";
      var x0 = 66;
      var oi0 = Math.pow(10, (x0 - 90) / 185);
      var y0 = yOf(Math.min(hw.peak, oi0 * hw.bw));
      var xR = xOf(ridge);
      var yR = yOf(hw.peak);

      plot.appendChild(svgEl("polyline", {
        points: x0.toFixed(1) + "," + y0.toFixed(1) + " " + xR.toFixed(1) + "," + yR.toFixed(1) + " 782," + yR.toFixed(1),
        fill: "none", stroke: "var(--hue-blue)", "stroke-width": "2.6"
      }));
      plot.appendChild(svgEl("line", {
        x1: xR.toFixed(1), y1: yR.toFixed(1), x2: xR.toFixed(1), y2: "254",
        stroke: "var(--dim)", "stroke-dasharray": "4,3"
      }));
      var rAnchor = "start";
      var rTextX = xR + 8;
      plot.appendChild(svgEl("text", {
        x: rTextX.toFixed(1), y: (yR + 32).toFixed(1), "text-anchor": rAnchor,
        "class": "fam-mono", fill: "var(--hue-blue)"
      }, "R ≈ " + ridge.toFixed(0)));
      plot.appendChild(svgEl("text", {
        x: "774", y: "16", "text-anchor": "end", "class": "fam-mono-dim"
      }, hw.name + " 峰值 " + hw.peak + " TFLOPS"));

      var xL = xOf(oiLin), yL = yOf(tfLin);
      plot.appendChild(svgEl("circle", { cx: xL.toFixed(1), cy: yL.toFixed(1), r: "10", fill: "var(--hue-orange)" }));
      var lAnchor = xL > 390 ? "end" : "start";
      var lX = xL > 390 ? xL - 12 : xL + 12;
      plot.appendChild(svgEl("text", {
        x: lX.toFixed(1), y: Math.max(38, yL - 10).toFixed(1), "text-anchor": lAnchor,
        "class": "fam-mono", fill: "var(--hue-orange)"
      }, "GEMM · " + oiLin.toFixed(1)));

      var xA = xOf(oiAtt), yA = yOf(tfAtt);
      plot.appendChild(svgEl("circle", { cx: xA.toFixed(1), cy: yA.toFixed(1), r: "7", fill: "var(--hue-green)" }));
      var aAnchor = xA > 520 ? "end" : "start";
      var aX = xA > 520 ? xA - 12 : xA + 12;
      plot.appendChild(svgEl("text", {
        x: aX.toFixed(1), y: Math.min(246, yA + 24).toFixed(1), "text-anchor": aAnchor,
        "class": "fam-mono", fill: "var(--hue-green)"
      }, "KV · " + oiAtt.toFixed(1)));

      if (meta) {
        meta.textContent = "";
        addBadge(meta, "硬件拐点 Ridge: ", ridge.toFixed(1) + " FLOPs/B");
        addBadge(meta, "橙 · 线性层 OI: ", oiLin.toFixed(1) + " (" + (oiLin >= ridge ? "算力受限" : "访存受限") + ")");
        addBadge(meta, "理论交叉 B*: ", String(bStar));
        addBadge(meta, "绿 · Attention OI: ", oiAtt.toFixed(1) + " FLOPs/B（与 B 无关）", "is-warn");
      }
      if (note) {
        var usecMath = 2 * B * D * D / (hw.peak * 1e6);
        var usecRead = (bwBytes * D * D + 4 * B * D) / (hw.bw * 1e6);
        note.textContent = "GEMM · 计算 " + usecMath.toFixed(3) + " μs，搬运 " + usecRead.toFixed(3) +
          " μs。理想下界取较大值 " + Math.max(usecMath, usecRead).toFixed(3) +
          " μs。固定参考峰值，未计格式转换。Attention 单独按 2 × " + g + " ÷ " + bKv + " 估算 OI。";
      }
    }

    if (ctrl) ctrl.hidden = false;
    if (sliders) sliders.hidden = false;
    hwBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        curHw = b.getAttribute("data-rf-hw");
        setTabs(hwBtns, "data-rf-hw", curHw);
        render();
      });
    });
    bInput.addEventListener("input", render);
    wSelect.addEventListener("change", render);
    gSelect.addEventListener("change", render);
    if (kvSelect) kvSelect.addEventListener("change", render);
    render();
  });

  document.querySelectorAll('[data-theory-lab="memory"]').forEach(function (figure) {
    var tabs = figure.querySelectorAll("[data-mem-preset]");
    var ctrl = figure.querySelector(".learn-math-control");
    var subCtrl = figure.querySelector("[data-mem-controls]");
    var sSel = figure.querySelector("[data-mem-s]");
    var hbmSel = figure.querySelector("[data-mem-hbm]");
    var sVal = figure.querySelector("[data-mem-s-val]");
    var hbmVal = figure.querySelector("[data-mem-hbm-val]");
    var bars = figure.querySelector("[data-mem-bars]");
    var meta = figure.querySelector("[data-mem-meta]");
    var note = figure.querySelector("[data-mem-note]");
    if (!tabs.length || !sSel || !hbmSel || !bars) return;

    // Illustrative resident weights (decimal GB), logical payload in bytes.
    var presets = {
      "70b_gqa": { wHbm:140, wHost:0, token:327680, desc:"80 层 GQA · BF16，每位置 320 KiB。" },
      m25: { wHbm:229, wHost:0, token:126976, limit:196608, desc:"M2.5 · 假设 FP8 权重与 FP8 KV，每位置 124 KiB，不计 scale。" },
      m25_bf: { wHbm:229, wHost:0, token:253952, limit:196608, desc:"M2.5 · 假设 FP8 权重与 BF16 KV，每位置 248 KiB。" },
      qwen_next: { wHbm:125, wHost:51, token:24576, fixed:108*1048576, limit:262144, desc:"假设 QSA 主 KV 每位置 12×2×2×256×2 B = 24 KiB，GDN 矩阵 36×48×128²×4 B = 108 MiB。未计卷积和索引。" },
      ds_v41: { wHbm:552, wHost:196, token:890, desc:"仅估全局缓存平均 890 B/位置，忽略滑窗等开销。" }
    };
    var cur = "70b_gqa";

    function fmtS(s) { return s >= 1048576 ? "1M" : (Math.round(s / 1024) + "K"); }

    function render() {
      var p = presets[cur];
      var S = parseInt(sSel.value, 10);
      var hbm = parseFloat(hbmSel.value);
      var reserve = hbm / 10;
      var poolBytes = hbm * 900000000 - p.wHbm * 1e9;
      var kvPool = poolBytes / 1e9;
      var perReq = p.token * S + (p.fixed || 0);
      var maxB = Math.max(0, Math.floor(poolBytes / perReq));

      if (sVal) sVal.textContent = fmtS(S);
      if (hbmVal) hbmVal.textContent = hbm + " GB";

      bars.textContent = "";
      var bar = el("div", "learn-mem-bar");
      if (kvPool <= 0) {
        var over = el("div", "learn-mem-seg is-over", "权重与预留已耗尽容量");
        over.style.width = "100%";
        bar.appendChild(over);
      } else {
        var wPct = 100 * p.wHbm / hbm;
        var rPct = 10;
        var kPct = Math.max(0, 100 - wPct - rPct);
        var sW = el("div", "learn-mem-seg is-w", wPct >= 14 ? String(p.wHbm) : "");
        sW.style.width = wPct.toFixed(3) + "%"; sW.title = "权重 " + p.wHbm + " GB";
        var sK = el("div", "learn-mem-seg is-kv", kPct >= 40 ? ("状态池 " + kvPool + " GB") : (kPct >= 16 ? String(kvPool) : ""));
        sK.style.width = kPct.toFixed(3) + "%"; sK.title = "状态可用池 " + kvPool + " GB";
        var sR = el("div", "learn-mem-seg is-res", "10%");
        sR.style.width = rPct.toFixed(3) + "%"; sR.title = "预留 " + reserve + " GB";
        [sW, sK, sR].forEach(function (seg) { seg.style.paddingInline = "0"; bar.appendChild(seg); });
      }
      bars.appendChild(bar);

      if (meta) {
        meta.textContent = "";
        addBadge(meta, "HBM 权重: ", p.wHbm + " GB");
        addBadge(meta, "预留: ", reserve + " GB");
        if (p.wHost) addBadge(meta, "主机表: ", p.wHost + " GB");
        addBadge(meta, "单请求 " + fmtS(S) + " 状态: ", (perReq / 1073741824).toFixed(3) + " GiB");
        addBadge(meta, "容量上界: ", maxB + " 路", "is-warn");
      }
      if (note) {
        note.textContent = p.desc + (kvPool <= 0 ? "权重与预留合计超过节点容量。" :
          "扣除权重与 " + reserve + " GB 预留，还剩 " + kvPool + " GB。" +
          (maxB ? "按每条 " + perReq.toLocaleString("en-US") + " B 取整，可放 " + maxB + " 路。" : "不足一条满长请求。")) +
          (S > p.limit ? "该长度超过所引配置上限，仅作容量推算。" : "");
      }
    }

    if (ctrl) ctrl.hidden = false;
    if (subCtrl) subCtrl.hidden = false;
    tabs.forEach(function (b) {
      b.addEventListener("click", function () {
        cur = b.getAttribute("data-mem-preset");
        setTabs(tabs, "data-mem-preset", cur);
        render();
      });
    });
    sSel.addEventListener("change", render);
    hbmSel.addEventListener("change", render);
    render();
  });

  /* =========================================================
     10. 模型家族交互架构浏览器（InfraTech 风格：整网层堆叠 + 可点击前向计算流）
     ========================================================= */
  var FAM_EXPLORER_DATA = {
    glm: {
      def: "glm53f",
      models: {
        glm5: {
          tab: "① GLM-5 (744B/40B · 基座)",
          macroTitle: "GLM-5 · 78 层旗舰基座",
          macroSub: "MLA + DSA 稀疏注意力",
          stack: [
            ["输入 Embedding", "V = 154,880 · D = 6144", "blue"],
            ["L0–L2 · 3 层 Dense", "浅层稠密热身 · 稳定路由", "orange"],
            ["L3–L77 · 75 层 MoE", "MLA(DSA) + 256 选 8 + 1 共享", "blue"],
            ["Final RMSNorm + LM Head", "128K–200K 上下文 + MTP", "violet"]
          ],
          specs: ["总参: 744B（驻留 HBM）", "激活: ~40B / token", "核心: MLA + DSA + 256E8"],
          streams: 1, streamLabel: "Pre-Norm 单残差流",
          steps: [
            { t: "① 词嵌入与输入入口", s: "Token IDs ➔ 隐状态 [T, 6144]", shape: "[T] ➔ [T, 6144]", hw: "离散 Gather 访存", spec: "V=154,880 · D=6144",
              note: "GLM-5 主干隐藏维 D=6144。前 3 层采用稠密 FFN 热身，第 3 层起全面切换为细粒度 MoE。" },
            { t: "② RMSNorm + MLA 潜投影", s: "压出 c_KV (512) 与解耦 RoPE 维度", shape: "[T, 6144] ➔ c_KV [T, 512]", hw: "高算术强度 GEMM", spec: "MLA 压缩 KV 降 >90%",
              note: "通过低秩潜投影把庞大的 K/V 压缩进仅 512 维的 c_KV + 64 维解耦 RoPE 向量，大幅削减长上下文 KV 显存。" },
            { t: "③ MLA + DSA 稀疏注意力", s: "Lightning Indexer 挑 Top-K 物理块", shape: "Q·c_KVᵀ ➔ [T, 6144]", hw: "Decode 读潜向量带宽受限", spec: "DSA 动态 Top-K 稀疏",
              side: ["Lightning Indexer", "每层独立选 Top-K 页", "cyan"],
              note: "引入 DeepSeek 同源 DSA 动态稀疏索引器，按块快速筛选全局最相关历史 KV，避免长序列 O(L²) 算力失控。" },
            { t: "④ O-proj + 残差汇合 + Norm", s: "多头输出投影回 D=6144 并相加", shape: "[T, 6144] ➔ [T, 6144]", hw: "GEMM + AddRMSNorm 融合", spec: "单流 Pre-Norm 残差",
              note: "O 投影后经融合 Add+RMSNorm 回汇残差流，进入 MoE 门控与专家计算。" },
            { t: "⑤ 256 选 8 MoE + 共享专家", s: "Sigmoid 路由挑 8 个细粒度 SwiGLU 专家", shape: "[T, 6144] ➔ 激活 ~40B", hw: "Grouped GEMM + EP All2All", spec: "256 路由 + 1 共享专家",
              side: ["Shared Expert 旁路", "每 Token 必算 · 掩盖通信", "green"],
              note: "75 层 MoE 均配置 256 选 8 路由专家与 1 个常驻共享专家；部署时可将共享专家置于独立流掩盖 EP 通信。" },
            { t: "⑥ 残差输出 ➔ LM Head / MTP", s: "Final RMSNorm 映射至 154K 词表", shape: "[T, 6144] ➔ [B, 154880]", hw: "大词表投影 + 免排序采样", spec: "支持原生 MTP 投机头",
              side: ["原生 MTP 预测头", "推理期自投机加速吐字", "violet"],
              note: "主干输出经最终归一化与 LM Head 采样下个 Token，并可利用原生 MTP 头提升低并发 Decode 吞吐。" }
          ]
        },
        glm53: {
          tab: "② GLM-5.3 (753B/40B · 旗舰)",
          macroTitle: "GLM-5.3 · 1M 旗舰架构",
          macroSub: "DSA + IndexShare 跨层索引复用",
          stack: [
            ["输入 Embedding", "原生 1M 上下文扩展", "blue"],
            ["L0–L2 · Dense 热身", "稳定超长序列特征分布", "orange"],
            ["MoE · 重建索引（如 L6）", "轻量索引器建 Top-K 索引表", "cyan"],
            ["MoE · 复用索引（如 L7）", "复用位置表 · 本层仍算注意力", "green"],
            ["LM Head + 编码/Agent 优化", "slime 异步 RL 后训练", "violet"]
          ],
          specs: ["总参: ~753B（旗舰集群）", "激活: ~40B / token", "核心: DSA + IndexShare"],
          streams: 1, streamLabel: "Pre-Norm 单残差流",
          steps: [
            { t: "① 1M 长上下文输入嵌入", s: "支持超长代码仓与安全审计轨迹", shape: "[T] ➔ [T, D]", hw: "Gather + 长程 RoPE 缩放", spec: "原生 1M 上下文窗口",
              note: "GLM-5.3 面向超长代码库、复杂多轮 Agent 与漏洞审计，在 753B/40B 旗舰规模上打通原生 1M 窗口。" },
            { t: "② RMSNorm + MLA 压缩投影", s: "生成压缩潜向量与位置编码向量", shape: "[T, D] ➔ [c_KV, k_R]", hw: "FP8 / W8A8 量化 GEMM", spec: "MLA 极低单 Token KV",
              note: "沿用高效 MLA 潜向量压缩机制，为 1M 长度下控制单请求 KV 体积打牢底座。" },
            { t: "③ DSA + IndexShare 跨层复用", s: "仅关键层建索引，相邻层直接共享！", shape: "复用 Top-K 索引 ➔ 精算 MLA", hw: "大幅削减 1M 索引算力", spec: "跨层共享 Indexer 选词",
              side: ["IndexShare 缓存", "相邻稀疏块零重算复用", "cyan"],
              note: "GLM-5.3 最标志性的架构优化：相邻多个稀疏注意力层共享同一份 Indexer Top-K 选块结果，大幅省去 1M 长度下的重复检索开销。" },
            { t: "④ 残差回汇与归一化", s: "O-proj + TP AllReduce + AddRMSNorm", shape: "[T, D] ➔ [T, D]", hw: "跨通信融合核 / MC2", spec: "机内 TP + 跨机 EP 协同",
              note: "多卡集群部署时，O-proj 后紧接低延迟 AllReduce 或昇腾 MC2 通算融合核再回汇残差。" },
            { t: "⑤ 旗舰大 MoE FFN（~40B 激活）", s: "细粒度多专家 SwiGLU + 共享专家", shape: "[T, D] ➔ [T, D]", hw: "FP8 Grouped GEMM + EPLB", spec: "753B 总参 · ~40B 激活",
              side: ["Shared Expert", "常驻专家保障通用底座", "green"],
              note: "庞大的 753B 专家池需大 EP 均分显存，配合 EPLB 热点均衡和 TBO 双微批掩盖 All-to-All 通信。" },
            { t: "⑥ LM Head ➔ 长程 Agent 输出", s: "slime 异步强化学习强化工程闭环", shape: "[B, D] ➔ [B, V]", hw: "免排序 Top-K/P 采样", spec: "强编码 · 工具调用稳健",
              note: "在复杂多步工具调用与代码修改任务中保持极高稳定性，适合作为高难度任务旗舰集群主力。" }
          ]
        },
        glm53f: {
          tab: "③ GLM-5.3-Flash (320B/18B · 重设计)",
          macroTitle: "GLM-5.3-Flash · 混合高速底座",
          macroSub: "Linear+Sparse · IndexPool · mHC",
          stack: [
            ["原生多模态输入", "文本 · 图像 · 视频统一交错", "violet"],
            ["34 层 · 线性注意力", "定长递归状态 · 零 KV 膨胀", "green"],
            ["11 层 · DSA + IndexPool", "每 4 个索引键合成 1 个", "blue"],
            ["4 路 mHC + 前馈层", "L0–L2 稠密 · L3 起 MoE", "orange"],
            ["LM Head（128K 长输出）", "FlashX 冲 200+ tok/s", "cyan"]
          ],
          specs: ["总参: 320B（较旗舰减半）", "激活: 仅 18B / token", "收益: 算力↓3.01× · KV↓4.44×"],
          streams: 4, streamLabel: "mHC 多流超连接残差",
          steps: [
            { t: "① 原生多模态入口 + mHC 拓宽", s: "图文视频统一进多流残差轨道", shape: "[T] ➔ Multi-Stream [T, S, D]", hw: "ViT + 多流残差初始化", spec: "1M 输入 / 128K 长输出",
              note: "GLM-5.3-Flash 不是简单剪枝版，而是重设计的原生多模态底座，并将单残差主干拓宽为流形约束多流超连接（mHC）。" },
            { t: "② mHC 聚合 + 双轨序列投影", s: "局部层走线性投影，全局层走稀疏投影", shape: "mHC ➔ Q/K/V 或 Linear 门控", hw: "融合 Norm + 量化投影", spec: "Linear 与 Sparse 交替排布",
              note: "按层类型分流：局部层准备线性递归门控与状态投影，全局层准备稀疏注意力查询与压缩索引键。" },
            { t: "③ Linear + Sparse & IndexPool", s: "局部 O(1) 状态 + 全局池化索引稀疏", shape: "状态更新 / Top-K 稀疏计算", hw: "KV 降 ~4.44× · 算力降 ~3.01×", spec: "IndexPool 加权池化索引",
              side: ["IndexPool 缓存", "加权池化压缩 1M 索引页", "cyan"],
              note: "核心突破：多数层走 Linear Attention 彻底免除常规 KV 膨胀；少数全局稀疏层则用 IndexPool 对 1M 索引向量加权池化，大幅释放长上下文并发！" },
            { t: "④ mHC 流形约束多流回汇", s: "双随机矩阵约束混合各条并行残差流", shape: "回写多流残差 [T, S, D]", hw: "片上融合多流加 + RMSNorm", spec: "防深层梯度与激活爆炸",
              note: "mHC（Manifold-Constrained Hyper-Connections）通过流形约束确保多条残差流在超深层与长输出下保持严格数值稳定。" },
            { t: "⑤ 轻激活 18B MoE FFN", s: "总参 320B，单步仅激活 18B 参数", shape: "[T, D] ➔ 18B Grouped GEMM", hw: "Decode 读权重极轻！", spec: "较 GLM-5.3 激活量减半以上",
              side: ["320B 紧凑 HBM", "FP8 下单机 8 卡从容高并发", "green"],
              note: "FP8 权重约 320 GB，单机 8 卡即可轻松驻留；仅 18B 的单步激活权重读取，让 FlashX 档位可冲刺 200+ tok/s。" },
            { t: "⑥ 多流汇合 ➔ 128K 长输出解码", s: "支持超长思考链与多模态 Agent", shape: "[B, D] ➔ [B, V]", hw: "Piecewise Graph + 投机加速", spec: "高吞吐高并发线上主力",
              note: "把 1M 输入、128K 输出、原生多模态与极低 KV 体积集于一身，是智谱高性价比线上 API 的核心底座。" }
          ]
        },
        glm54: {
          tab: "④ GLM-5.4 (~750B/40B · Loop 旗舰)",
          macroTitle: "GLM-5.4 · Loop 旗舰",
          macroSub: "28 层×2 循环 · 门控 · 混合 KV",
          flowTitle: "28 层 × 2 次循环前向计算流（点击节点追踪）",
          stack: [
            ["原生多模态输入", "图文 · 视频 · 4K 视觉交错", "violet"],
            ["前段层 · 进入循环前", "特征提取与全局基底建立", "blue"],
            ["28 层 Loop 块 · Pass 1", "保守门控 · 建 DSA 索引与 KV", "cyan"],
            ["28 层 Loop 块 · Pass 2", "复用权重/索引/KV + 局部滑窗", "orange"],
            ["后段层 + LM Head (128K)", "隐空间深度推理 · 广义编码", "green"]
          ],
          specs: ["总参: ~750B (28L×2 共享)", "循环块执行 56 层次", "核心: Loop · 门控 · 混合 KV"],
          streams: 1, streamLabel: "Loop 门控渐进残差流",
          mergeSteps: [2, 4, 5],
          steps: [
            { t: "① 原生多模态与 1M 广义编码", s: "文本/4K 图像/视频统一映射进主干", shape: "图文输入 → 隐状态 h₀", hw: "ViT 视觉编码 + Gather", spec: "1M 上下文 / 128K 输出",
              note: "GLM-5.4 将原生高分辨率视觉（最高 4096×4096）、视频与代码统一进同一旗舰基座，支撑 UI 转代码、3D 着色器与机械 CAD 等广义编码（Generalized Coding）任务。" },
            { t: "② Loop Pass 1：DSA 与稀疏 KV", s: "28 层首轮前向，建索引与全局稀疏 KV", shape: "28L Pass 1 ➔ 稀疏索引+KV", hw: "Lightning Indexer + MLA", spec: "首轮建索引供次轮共享",
              side: ["Pass 1 索引+KV", "首轮落盘供 Pass 2 共享", "cyan"],
              note: "中间 28 层进入第 1 轮循环（Pass 1）：运行 MLA 与 DSA Lightning Indexer 选出全局 Top-K 稀疏块并生成首轮稀疏 KV 状态，同时将稀疏索引与压缩 KV 缓存下来供第 2 轮直接复用。" },
            { t: "③ Pass 1 逐 Token 保守门控", s: "Per-Token Gate 小步长写回防漂移", shape: "h₁ = h₀ + g₁(x) ⊙ Δh₁", hw: "融合 Gate + AddRMSNorm", spec: "自适应门控防范数爆炸",
              side: ["Per-Token Gate g₁", "保守步长 · 难词自适应", "green"],
              note: "多层权重循环最怕激活范数爆炸或分布漂移。GLM-5.4 为每次循环配备独立的逐 Token 门控（Per-Token Gate）：Pass 1 采用较保守的小门控值建立全局上下文，仅对高复杂度 Token 自适应加大首轮更新步长。" },
            { t: "④ Loop Pass 2：权重与索引复用", s: "同组 28 层二次执行，零重算复用索引", shape: "复用 W_loop(28L) + P1 Index", hw: "零增权重 HBM · 省二次索引", spec: "28 层 × 2 次循环共享",
              side: ["跨循环 Index 复用", "直接复用 P1 选词零重算", "violet"],
              note: "隐状态回流进同一组 28 层物理权重执行第 2 轮循环（Pass 2）。为避免 1M 长度下二次检索成为算力瓶颈，Pass 2 直接复用 Pass 1 生成的稀疏注意力索引（Sparse Index Reuse），省去整轮重算开销。" },
            { t: "⑤ Hybrid KV 滑窗 + 放开门控", s: "复用 P1 全局稀疏 KV + P2 局部滑窗", shape: "KV_global(P1) ∪ KV_win(P2)", hw: "仅增 1 个局部滑窗 KV 显存", spec: "双流重叠注意力 + 宽门控 g₂",
              side: ["Hybrid KV 双流池", "P1 全局 + P2 滑窗重叠", "orange"],
              note: "若为 Pass 2 重建全量 KV，1M 上下文显存会直接翻倍。GLM-5.4 让 Pass 2 直接复用 Pass 1 的全局稀疏 KV，仅在局部滑动窗口内维护 Pass 2 独立的新 KV（双流可在同位置重叠），再以放开的门控 g₂ 深度精炼特征！" },
            { t: "⑥ 旗舰 MoE ➔ 128K 深度推理", s: "循环结束后进入后段层与输出头", shape: "最终隐状态 → 词表分数", hw: "循环块增加一次前向计算", spec: "需控 Marathon 长考预算",
              side: ["隐空间深度循环", "需控 Marathon 长考预算", "blue"],
              note: "通过在隐空间内完成循环递进推理，GLM-5.4 无需将物理参数扩至 2T–3T 即可在复杂逻辑与长程编码上达到相近上限；工程部署时需注意 28 层双次执行带来的单步算力增长，并通过 Effort Level 控制马拉松式长考（Marathon Thinking）。" }
          ]
        }
      }
    },

    deepseek: {
      def: "v41flash",
      models: {
        v4pro: {
          tab: "① V4-Pro (1.6T/49B · 旗舰)",
          macroTitle: "DeepSeek-V4-Pro · 1.6T 旗舰",
          macroSub: "Hybrid (CSA+HCA) · MoE · mHC",
          stack: [
            ["输入 Embedding", "32T+ 语料预训练 · 1M 窗口", "blue"],
            ["L0–L1 · HCA + 滑窗", "L0–L2 使用哈希路由 MoE", "orange"],
            ["Hybrid CSA + HCA 层", "L2 起压缩稀疏与重压缩交替", "cyan"],
            ["超大细粒度 MoE + mHC", "1.6T 总参 / 49B 激活", "violet"],
            ["LM Head + 原生 MTP", "高难推理 / SWE-bench 旗舰", "green"]
          ],
          specs: ["总参: ~1.6T（多机大 EP）", "激活: ~49B / token", "核心: CSA+HCA · mHC · Muon"],
          streams: 4, streamLabel: "mHC 流形约束多流残差",
          steps: [
            { t: "① 输入嵌入 + mHC 多流初始化", s: "Muon 优化器与 mHC 护航 1.6T 扩展", shape: "[T] ➔ mHC 多流 [T, S, D]", hw: "Gather + 多流残差展宽", spec: "1M 上下文 · 1.6T 规模",
              note: "DeepSeek-V4-Pro 达到 1.6T 级总参数，依靠流形约束超连接（mHC）稳住超深超宽网络的残差信息通量。" },
            { t: "② RMSNorm + 查询与 KV 投影", s: "本层窗口 KV 与压缩分支", shape: "[T, D] ➔ 压缩 KV 潜向量", hw: "Block-wise FP8 DeepGEMM", spec: "单 token KV 极轻",
              note: "局部 KV 投影和压缩分支使用不同参数，索引键也有独立缓存。" },
            { t: "③ Hybrid Attention（CSA + HCA）", s: "压缩稀疏注意力 + 层次局部注意力协同", shape: "1M 稀疏全局 + 层次局部", hw: "FlashMLA / 稀疏块核", spec: "CSA + HCA 混合注意力栈",
              side: ["CSA 压缩稀疏池", "本层独立压缩与筛选", "cyan"],
              note: "打破单一全局注意力范式，以 CSA 压缩稀疏注意力管全局 1M 召回、HCA 读取全部重压缩条目。" },
            { t: "④ mHC 流形约束残差汇合", s: "多流残差加权融合 + Post-RMSNorm", shape: "mHC 汇合 ➔ [T, D]", hw: "融合 AddRMSNorm + FP8 Quant", spec: "零额外核心 GEMM 开销",
              note: "O 投影经多流残差回汇，通过片上融合算子减少多流读写往返 HBM 的额外带宽压力。" },
            { t: "⑤ 1.6T 细粒度 MoE（~49B 激活）", s: "多机宽 EP + DeepEP 异步分发", shape: "[T, D] ➔ 49B 激活计算", hw: "DeepGEMM + DeepEP + EPLB", spec: "1.6T 总参需多机大 EP 均分",
              side: ["TBO 双微批掩盖", "Attention DP + 大 EP 标配", "green"],
              note: "1.6T 权重可采用多机大 EP（配合 EPLB 专家均衡与 TBO 双微批重叠），在 Attention 侧走 DP 避免 KV 冗余复制。" },
            { t: "⑥ LM Head + 原生 MTP 头", s: "支持自投机验证拉升单请求吐字", shape: "[B, D] ➔ [B, V]", hw: "采样与验证", spec: "旗舰编码与复杂推理标杆",
              side: ["原生 MTP 头", "低并发 1 次读权重验多词", "violet"],
              note: "在多机低并发请求下，原生 MTP 草稿头能显著摊薄 49B 激活权重的搬运延迟。" }
          ]
        },
        v4flash: {
          tab: "② V4-Flash (284B/13B · 通用主力)",
          macroTitle: "DeepSeek-V4-Flash · 8 卡主力",
          macroSub: "284B 总参 / 仅 13B 激活 · 1M",
          stack: [
            ["输入 Embedding", "原生 1M 上下文", "blue"],
            ["L0–L1 · 仅滑窗", "L0–L2 使用哈希路由 MoE", "orange"],
            ["Hybrid CSA + HCA 层", "高性价比 1M 稀疏注意力", "cyan"],
            ["284B MoE + mHC", "仅 13B 激活 · 按实际容量部署", "green"],
            ["LM Head + 投机加速", "高并发通用 API 主力", "violet"]
          ],
          specs: ["总参: ~284B", "激活: 仅 ~13B / token", "主干: 43 层"],
          streams: 4, streamLabel: "mHC 多流超连接残差",
          steps: [
            { t: "① 输入嵌入 + mHC 多流残差", s: "与 V4-Pro 同源的现代多流骨架", shape: "[T] ➔ mHC 多流", hw: "Gather + 多流展宽", spec: "1M 上下文窗口",
              note: "V4-Flash 继承了 V4 旗舰的核心结构基因（CSA+HCA+mHC），主干为 43 层，前两层只用滑窗。" },
            { t: "② RMSNorm + 查询与 KV 投影", s: "极低单 Token KV 占用", shape: "[T, D] ➔ 潜向量", hw: "FP8 / W8A8 量化 GEMM", spec: "高并发 KV 池充裕",
              note: "权重驻留量还取决于各层精度与切分。缓存和执行工作区需要单独预算。" },
            { t: "③ CSA + HCA 混合稀疏注意力", s: "兼顾 1M 长程召回与低算力开销", shape: "稀疏全局 + 局部层次", hw: "FlashMLA / 稀疏核", spec: "打破 1M O(L²) 墙",
              side: ["CSA 稀疏索引", "限制主注意力候选数", "cyan"],
              note: "即便面对几十万字输入，CSA 压缩稀疏注意力也能保持极快的 Prefill 与轻盈的 Decode 读带宽。" },
            { t: "④ mHC 残差汇合 + 融合 Norm", s: "多流更新与回写", shape: "[T, D] ➔ [T, D]", hw: "custom_all_reduce / MC2", spec: "取决于并行布局",
              note: "mHC 在多条残差流之间传递信息。通信范围由并行部署决定。" },
            { t: "⑤ 284B MoE（仅 13B 激活！）", s: "单步读权重极轻，Decode 飞快", shape: "[T, D] ➔ 13B Grouped GEMM", hw: "FP8 Grouped GEMM", spec: "284B 总参 / 13B 激活",
              side: ["极低 Decode 墙", "13B 激活远轻于旗舰 49B", "green"],
              note: "单 token 激活参数与整批实际读取的权重字节不同，专家重叠程度也会影响读取。" },
            { t: "⑥ LM Head ➔ 高吞吐通用输出", s: "Piecewise CUDA / ACL Graph 全速重放", shape: "[B, D] ➔ [B, V]", hw: "模型执行器", spec: "单机高性价比全能主力",
              note: "极适合作为企业私有化或大规模线上 API 的高吞吐通用底座。" }
          ]
        },
        v41flash: {
          tab: "③ V4.1-Flash (CED 8B/16B · FP4 KV · 196B Engram)",
          macroTitle: "V4.1-Flash · 40 层 CED",
          macroSub: "552B 主干 + 196B Engram · 1M",
          stack: [
            ["图文多模态输入", "1M 超长 Agent 重输入专精", "blue"],
            ["前 20 层 · Causal Encoder", "Prefill 仅激活 8B！压低 TTFT", "green"],
            ["后 20 层 · Decoder", "Decode 升至 16B 激活保质量", "orange"],
            ["MLA + CSA2 + FP4 KV", "Full/Reindex/Reuse · ~890 B/tok!", "cyan"],
            ["196B 外置 Engram 表", "主机 DRAM 确定性异步预取", "violet"]
          ],
          specs: ["权重: 552B HBM + 196B DRAM", "非对称激活: 8B(P) / 16B(D)", "极限 KV: ~890 B/tok (FP4)"],
          streams: 4, streamLabel: "mHC 多流超连接残差",
          steps: [
            { t: "① CED 入口 + 确定性 Engram 寻址", s: "输入 Token ID 立刻并行触发主机预取", shape: "IDs ➔ 主干 [T, D] + 哈希查表", hw: "PCIe DMA 与主干计算重叠", spec: "196B Engram 放主机 DRAM",
              side: ["196B Engram 预取", "仅靠 Token ID 提前异步拉取", "green"],
              note: "V4.1-Flash 面向重输入 Agent 场景：196B 静态条件记忆表不占 HBM，仅依赖 Token ID 即可在浅层提前通过 PCIe 锁页内存异步预取！" },
            { t: "② 前 20 层 Causal Encoder（8B 激活）", s: "专为十万字 Prompt 砍低 Prefill 算力", shape: "Prefill 仅动用 8B 激活路径", hw: "TTFT 算力腰斩 · 契合 PD 分离", spec: "CED 非对称编码器阶段",
              note: "将 40 层拆成 20 层编码器 + 20 层解码器：读取海量代码仓库或工具日志时仅激活 8B，大幅压缩重输入场景的首字延迟。" },
            { t: "③ MLA + CSA2 三态层 + FP4 KV", s: "Full ➔ Reindex ➔ Reuse 逐级收窄索引", shape: "全网 KV 仅 ~890 字节/token!", hw: "1M 上下文 KV 仅 ~0.83 GB!", spec: "FP4 (E2M1) KV + 分层索引",
              side: ["FP4 KV + CSA2", "Reuse 层零重算复用索引", "cyan"],
              note: "把 MLA 潜向量进一步量化到 FP4（E2M1），并按 Full/Reindex/Reuse 静态分层复用索引与主 KV，64 路 128K 并发总 KV 也才 ~6.95 GB！" },
            { t: "④ 后 20 层 Decoder + mHC 汇合", s: "生成阶段激活升至 16B 守住代码/推理质量", shape: "Decode 路径 ➔ 16B 激活容量", hw: "PD 分离各自独立调优配比", spec: "编码 8B / 解码 16B 非对称",
              note: "进入逐字生成后，20 层 Decoder 动用翻倍的 16B 激活容量保推理链与代码质量，天然契合 PD 分离按阶段差异化配卡。" },
            { t: "⑤ 552B 主干 MoE + Engram 门控融合", s: "动态计算走 MoE，静态知识靠 Engram 汇入", shape: "MoE(HBM) + Engram(DRAM)", hw: "条件计算 × 条件记忆正交双轴", spec: "552B HBM + 196B DRAM",
              side: ["Engram 门控汇入", "O(1) 静态查表零矩阵算力", "green"],
              note: "把静态事实、常见短语与代码模板剥离进 196B Engram 大表，让 552B 主干 MoE 把宝贵的矩阵算力全部留给复杂逻辑推理。" },
            { t: "⑥ LM Head ➔ 多模态 Agent 输出", s: "支持图文交错输入与高频工具调用", shape: "[B, D] ➔ [B, V]", hw: "极低 KV 带宽 ➔ 超高并发", spec: "重输入 Agent 架构新标杆",
              note: "CED + CSA2 + FP4 KV + 196B Engram 四箭齐发，把传统 1M 上下文的“算力墙”与“KV 显存墙”同时击穿。" }
          ]
        }
      }
    },

    qwen: {
      def: "qwen38",
      models: {
        qwen35: {
          tab: "① Qwen3.5 (397B/17B · 3×GDN+Full 基线)",
          macroTitle: "Qwen3.5 · 混合线性先驱",
          macroSub: "3×GDN 线性 + 1×Full Attention",
          stack: [
            ["多模态输入嵌入", "262K 原生上下文", "blue"],
            ["3 × GDN 线性层", "Gated DeltaNet · O(1) 状态", "green"],
            ["1 × Full GQA 层", "每 4 层有 1 层可见全局前缀", "blue"],
            ["397B MoE（17B 激活）", "高性价比稀疏 FFN 主干", "orange"],
            ["LM Head 输出", "奠定 Qwen 混合架构路线", "violet"]
          ],
          specs: ["总参: 397B（MoE）", "激活: 17B / token", "比例: 3×GDN + 1×Full"],
          streams: 1, streamLabel: "Pre-Norm 单残差流",
          steps: [
            { t: "① 输入与多模态嵌入（mRoPE）", s: "支持图文视频交错长上下文", shape: "[T] ➔ [T, D]", hw: "Gather + mRoPE 位置编码", spec: "262K 上下文窗口",
              note: "Qwen3.5 率先把线性注意力混合架构推向大规模生产，成为 Qwen3.8-Next 的直接前身。" },
            { t: "② RMSNorm + 局部短卷积（GDN 层）", s: "经 causal_conv1d 提取局部时间特征", shape: "[T, D] ➔ Q, K, V, 衰减门控", hw: "变长 causal_conv1d 融合核", spec: "每 4 层中有 3 层走 GDN",
              note: "GDN 层先做极轻的短因果卷积与门控投影，为状态更新准备好衰减系数与写入增量。" },
            { t: "③ 3×GDN 线性状态 + 1×Full GQA", s: "75% 层定长状态不涨 KV，25% 层全局精算", shape: "GDN O(1) 状态 / Full KV", hw: "Prefill 块并行 · Decode 递归", spec: "整网常规 KV 暴降 75%！",
              side: ["O(1) 定长状态槽", "单份矩阵和卷积历史定长", "green"],
              note: "通过 3:1 混排，既用 GDN 砍掉了 3/4 层的常规 KV Cache 膨胀，又靠周期性 Full Attention 兜底精确检索与多跳推理。" },
            { t: "④ 残差回汇与归一化", s: "O-proj + AddRMSNorm 原地更新", shape: "[T, D] ➔ [T, D]", hw: "融合 AddRMSNorm", spec: "标准单流 Pre-Norm",
              note: "输出投影回残差主干后立即进入 MoE 路由层。" },
            { t: "⑤ 397B MoE（17B 激活）", s: "细粒度专家 + 共享专家 SwiGLU", shape: "[T, D] ➔ 17B Grouped GEMM", hw: "FP8 / W8A8 Grouped GEMM", spec: "397B 总参 / 17B 激活",
              side: ["高并发部署友好", "17B 激活兼顾质量与速度", "orange"],
              note: "可承载的请求数还受权重精度、全注意力层历史长度和状态池预算影响。" },
            { t: "⑥ LM Head 输出", s: "大词表免排序采样", shape: "[B, D] ➔ [B, V]", hw: "FlashInfer / npu_top_k_top_p", spec: "验证了 GDN 大规模可行性",
              note: "Qwen3.5 的痛点在于剩余 25% 的 Full Attention 层在更长上下文下仍有 O(L²) 压力，由此催生了 Qwen3.8-Next 的 QSA 升级。" }
          ]
        },
        qwen38: {
          tab: "② Qwen3.8-Flash-Next (125B+51B · 仅 6B 激活)",
          macroTitle: "Qwen3.8-Flash-Next · 预览",
          macroSub: "GDN + QSA · 4 路 GR · 仅 6B 激活",
          stack: [
            ["原生多模态输入", "256K 窗口 · 图文统一", "blue"],
            ["重复层 · GDN 线性层", "定长递归状态 · 零 KV 膨胀", "green"],
            ["周期层 · QSA 微块稀疏", "取代 Full Attn · 动态召回", "cyan"],
            ["4 路 Gated Residual", "4 条并行残差流动态门控", "violet"],
            ["125B MoE + 51B N-gram", "仅 ~6B 激活！极速低卡部署", "orange"]
          ],
          specs: ["权重: 125B HBM + 51B DRAM", "激活: 仅 ~6B / token！", "核心: GDN+QSA · 4 路 GR"],
          streams: 4, streamLabel: "4 路 Gated Residual 残差",
          steps: [
            { t: "① 输入嵌入 + 4 路 GR 轨道展开", s: "将隐藏流拓宽为 4 条并行门控残差通道", shape: "[T] ➔ 4-Stream [T, 4, D]", hw: "Gather + N-gram 异步预取", spec: "125B 主干 + 51B 外置表",
              side: ["51B N-gram 预取", "卸载主机 DRAM · O(1) 查表", "green"],
              note: "为了在仅 ~6B 超低激活计算下仍保持百亿级深层表征能力，Qwen3.8-Next 引入 4 路 Gated Residual 与 51B 可卸载 N-gram 表。" },
            { t: "② 4 路门控聚合 + GDN/QSA 投影", s: "从 4 条残差轨道动态门控聚合并投影", shape: "[T, 4, D] ➔ [T, D] 投影", hw: "需片上融合 4 路残差+Norm", spec: "Muon + AdamW 联合优化",
              note: "算子侧关键优化点：务必把 4 路残差的门控读取与 RMSNorm 做片上融合，避免 4 倍残差流反复读写 HBM。" },
            { t: "③ GDN 线性层 & QSA 微块稀疏层", s: "GDN 管定长状态，QSA 替换原 Full Attn！", shape: "O(1) GDN / QSA 微块 Top-K", hw: "KV 体积与二次算力双双大降", spec: "GDN + QSA 双重压缩",
              side: ["QSA 微块索引器", "轻量微块筛选 256K 远距段", "cyan"],
              note: "相比 Qwen3.5，把周期性的 Full Attention 进一步升级为 QSA（压缩微块稀疏索引），彻底消灭全局层的二次算力尾巴。" },
            { t: "④ 门控写回 4 路 GR 残差轨道", s: "按可学习门控权重更新 4 条并行支路", shape: "[T, D] ➔ 更新 [T, 4, D]", hw: "片上融合减少 HBM 写放大", spec: "同源对标 mHC / 4 路 iHC",
              note: "4 路 GR 与 DeepSeek/GLM 的 mHC、混元的 4 路 iHC 同属 2026 多流残差浪潮，以极小算力开销换取大幅容量提升。" },
            { t: "⑤ 125B MoE（~6B 激活）+ 51B N-gram", s: "主干 FP8 仅 125GB，单步激活仅 6B！", shape: "6B Grouped GEMM + N-gram 融合", hw: "Decode 读权重极度轻盈", spec: "6B 算力撬动 176B 总参知识",
              side: ["51B N-gram 汇入", "静态记忆不耗矩阵算力", "green"],
              note: "主干 125B 驻留 HBM（低卡数即可部署），51B N-gram 卸载主机 DRAM 异步预取，单步仅 6B 激活让 Decode 延迟压到极限！" },
            { t: "⑥ 4 路汇合 ➔ LM Head 输出", s: "高并发低成本部署典范", shape: "[B, D] ➔ [B, V]", hw: "严防 Python/采样抢占轻核", spec: "强烈依赖 MRV2 + Graph 捕图",
              note: "正因为单步激活只有 6B、计算极快，部署时必须开启 MRV2 GPU 原生输入准备与 Piecewise Graph，防止 Host 开销反客为主。" }
          ]
        }
      }
    },

    hunyuan: {
      def: "hy4f",
      models: {
        hy4p: {
          tab: "① HY4-Preview (770B/49B · 78 层旗舰)",
          macroTitle: "HY4-Preview · 78 层超大旗舰",
          macroSub: "Gated DSA + IndexCache · MTP",
          stack: [
            ["输入 Embedding", "原生 1M 上下文", "blue"],
            ["78 层超大主干", "Gated DSA + IndexCache 复用", "cyan"],
            ["4 路并行残差流", "稳住 78 层深网训练与通量", "violet"],
            ["256 选 8 + 1 共享 MoE", "770B 总参 / 49B 激活", "orange"],
            ["LM Head + 原生 MTP", "内置多步自投机预测头", "green"]
          ],
          specs: ["总参: 770B（78 层）", "激活: 49B / token", "核心: Gated DSA + MTP"],
          streams: 4, streamLabel: "4 路并行超连接残差",
          steps: [
            { t: "① 1M 输入嵌入 + 4 流残差展开", s: "面向旗舰推理与复杂长程任务", shape: "[T] ➔ 4-Stream [T, 4, D]", hw: "Gather + 多流残差", spec: "78 层超深骨架 · 1M",
              note: "HY4-Preview 直接对标 700B+ 旗舰阵营，用 4 条并行残差流保障 78 层超深主干的信息流畅传递。" },
            { t: "② RMSNorm + 门控稀疏投影", s: "输出 Q/K/V 及注意力门控分支", shape: "[T, D] ➔ Q, K, V, Gate", hw: "FP8 / W8A8 量化 GEMM", spec: "Gated Attention 抑制噪声",
              note: "从本层输入投影出门控分支，在注意力聚合完成后逐元素相乘，再送入输出投影。" },
            { t: "③ Gated DSA + IndexCache 跨层复用", s: "缓存并复用前层稀疏索引结果", shape: "Top-K 稀疏注意力 + 门控", hw: "压低 1M 长程索引算力", spec: "IndexCache 类似 IndexShare",
              side: ["IndexCache 复用", "避免 78 层反复扫 1M 索引", "cyan"],
              note: "借助 IndexCache 跨层复用稀疏索引，大幅降低 78 层超深模型在 1M 窗口下的检索耗时。" },
            { t: "④ 4 流残差回汇与归一化", s: "多流残差更新 + Post-RMSNorm", shape: "[T, D] ➔ [T, 4, D]", hw: "融合核减少 HBM 读写", spec: "多机大 EP 协同",
              note: "78 层里每层均需保持多流残差加与 RMSNorm 的片上紧融合。" },
            { t: "⑤ 256 选 8 + 1 共享 MoE（49B 激活）", s: "770B 庞大专家池多卡均分", shape: "[T, D] ➔ 49B Grouped GEMM", hw: "Grouped GEMM + EP + EPLB", spec: "256 路由 + 1 共享专家",
              side: ["Shared Expert", "独立计算流掩盖 EP 通信", "green"],
              note: "770B 总参需多卡 EP 部署，配合共享专家多流重叠与 EPLB 负载均衡消除路由拖尾。" },
            { t: "⑥ LM Head + 原生 MTP 预测头", s: "随主干联合训练，原生自投机加速", shape: "[B, D] ➔ 主词 + MTP 草稿", hw: "1 次读 49B 权重验多词", spec: "零词表对齐成本",
              side: ["原生 MTP 头", "拉升旗舰低并发吐字速率", "violet"],
              note: "原生 MTP 头让 49B 激活的大旗舰在中小并发下依然保持流畅的交互式吐字速度。" }
          ]
        },
        hy4f: {
          tab: "② HY4-Flash (220B 含 64B Engram / 12B · 42 层)",
          macroTitle: "HY4-Flash · 42 层紧凑主力",
          macroSub: "MLA+SWA · L1/11/21/31 Engram · DFly2",
          stack: [
            ["L0 · 1 层 Dense 热身", "D=3072 · V=120,832 · 1M", "orange"],
            ["L1–L41 · 41 层 MoE", "MLA 稀疏 与 SWA 滑窗交替", "blue"],
            ["L1 / L11 / L21 / L31", "均匀间隔 10 层注入 64B Engram!", "green"],
            ["4 路 iHC 恒等超连接", "Identity 约束稳住深层残差", "violet"],
            ["LM Head + DFly2 草稿器", "原生专用投机解码加速器", "cyan"]
          ],
          specs: ["总参: ~156B HBM + 64B Engram", "激活: 仅 ~11.3–12B / token", "核心: MLA+SWA · 4 路 iHC · DFly2"],
          streams: 4, streamLabel: "4 路 iHC 恒等超连接残差",
          steps: [
            { t: "① 词嵌入 + L0 Dense 热身", s: "D=3072、V=120,832，1 层 Dense 起步", shape: "[T] ➔ 4-Stream [T, 4, 3072]", hw: "极紧凑隐维 · 带宽友好", spec: "42 层紧凑骨架 · 1M 窗口",
              note: "HY4-Flash 全网仅 42 层（1 层 Dense + 41 层 MoE），D=3072，把所有 2026 最前沿省算力技术高度集成。" },
            { t: "② 4 路 iHC 聚合 + MLA / SWA 投影", s: "MLA 压缩潜向量，SWA 准备局部窗口", shape: "[T, 4, 3072] ➔ 潜向量 / QKV", hw: "融合 Norm + 量化线性投影", spec: "恒等约束超连接（iHC）",
              note: "4 路 iHC（Identity-Constrained Hyper-Connections）以恒等映射约束保障 4 条并行残差流的数值稳定性。" },
            { t: "③ MLA 稀疏 + SWA 滑窗交替注意力", s: "SWA 锁死局部 O(W) KV，MLA 稀疏管 1M", shape: "MLA 压缩稀疏 / SWA 滑窗", hw: "1M 窗口下 KV 极度轻盈", spec: "MLA 稀疏 + SWA 混合栈",
              side: ["SWA 循环复页", "超窗口旧块就地回收省 HBM", "cyan"],
              note: "SWA 层超过滑动窗口的旧 KV 物理页可即刻释放复用，MLA 稀疏层则以压缩潜向量 + 稀疏选块守住 1M 全局召回。" },
            { t: "④ 分层 64B Engram 注入（L1/11/21/31）", s: "2-gram / 3-gram 静态表按间隔 10 层均匀插入！", shape: "O(1) 哈希查表 ➔ 门控汇入残差", hw: "间隔 10 层留足 PCIe 预取窗!", spec: "64B 表可彻底卸载主机 DRAM",
              side: ["64B 分层 Engram", "L1/11/21/31 异步 DMA 重叠", "green"],
              note: "极其聪明的系统协同设计：把 64B Engram 均分并间隔 10 层插在 L1/11/21/31，主干跑 10 层的时间绰绰有余掩盖下一组主机 PCIe DMA 预取！" },
            { t: "⑤ 紧凑 MoE FFN（~12B 激活）", s: "主干约 156B 驻 HBM，单步仅 12B 激活", shape: "[T, 3072] ➔ 12B Grouped GEMM", hw: "低卡数高并发 Decode 极快", spec: "156B HBM + 64B DRAM",
              note: "扣除 64B 主机可卸载 Engram 后，驻留 HBM 的主干权重仅 ~156B，FP8 下单机 4–8 卡就能跑出极高并发。" },
            { t: "⑥ LM Head + DFly2 专用投机草稿器", s: "原生连训 DFly2 草稿模块拉满吐字速率", shape: "[B, 3072] ➔ 主词 + DFly2 草稿", hw: "1 次读 12B 权重并行验多步", spec: "12B 激活 × DFly2 极速叠 buff",
              side: ["DFly2 投机草稿器", "低并发吐字速度成倍跃升", "violet"],
              note: "本身仅 12B 激活就已经极轻，再叠加原生内置的 DFly2 专用草稿器，把每 token 推理经济性推向极致。" }
          ]
        }
      }
    },

    minimax: {
      def: "m3",
      models: {
        m1: {
          tab: "① M1 / 01 (456B/45.9B · Lightning 混合)",
          macroTitle: "MiniMax-M1-80k · 混合注意力",
          macroSub: "Lightning Linear + Softmax · 1M",
          stack: [
            ["输入 Embedding", "率先验证 1M 窗口", "blue"],
            ["多数层 · Lightning Linear", "线性注意力 O(L) 算力", "green"],
            ["少量层 · Softmax Attn", "周期保全局精确检索", "cyan"],
            ["大激活 MoE FFN", "456B 总参 / 45.9B 激活", "orange"],
            ["LM Head 输出", "第 1 代混合线性里程碑", "violet"]
          ],
          specs: ["总参: ~456B（MoE）", "激活: ~45.9B（偏重）", "路线: Lightning Linear 混合"],
          streams: 1, streamLabel: "Pre-Norm 单残差流",
          steps: [
            { t: "① 长文本输入嵌入", s: "业内最早跑通百万级上下文的开源大 MoE", shape: "[T] ➔ [T, D]", hw: "Gather 查表", spec: "原生 1M 上下文",
              note: "MiniMax-01 / M1 是大规模混合线性注意力的先行探路者，率先证明 1M 窗口不必硬扛纯 O(L²)。" },
            { t: "② RMSNorm + 线性/标准投影", s: "按层类型准备 Q/K/V 及线性衰减斜率", shape: "[T, D] ➔ Q, K, V", hw: "高算力 GEMM", spec: "每 8 层 7 线性 + 1 Softmax",
              note: "绝大多数层采用 Lightning Attention 线性投影，仅间隔穿插少量标准 Softmax 层。" },
            { t: "③ Lightning Linear + Softmax 混排", s: "块内并行 + 块间线性递推，算力 O(L)", shape: "线性状态递推 / 少量 Softmax", hw: "超长 Prefill 不撞 O(L²) 墙", spec: "初代混合线性探索",
              side: ["线性折中反思", "极复杂多跳检索仍有精度折中", "orange"],
              note: "线性层把百万长度计算复杂度降到线性，但在高度精密的多跳编码检索上仍有折中，促使下一代 M2 做出务实回调。" },
            { t: "④ 残差回汇与归一化", s: "O-proj + AddRMSNorm", shape: "[T, D] ➔ [T, D]", hw: "融合 AddRMSNorm", spec: "标准单流 Pre-Norm",
              note: "投影回残差主干后进入 MoE 专家层。" },
            { t: "⑤ 456B MoE（45.9B 激活）", s: "单步 45.9B 激活在 Decode 阶段仍较重", shape: "[T, D] ➔ 45.9B Grouped GEMM", hw: "Decode 权重搬运偏大", spec: "456B 总参 / 45.9B 激活",
              note: "相比 2026 年的 6B–22B 轻激活 MoE，M1 的 45.9B 激活量在低并发吐字速度与显存成本上仍有优化空间。" },
            { t: "⑥ LM Head 输出", s: "完成初代百万上下文线性探索", shape: "[B, D] ➔ [B, V]", hw: "标准采样输出", spec: "促成 M2 极简回调",
              note: "M1 积累的线上长上下文与 MoE 经验，直接指引 MiniMax 在 M2.5 转向极简 10B 激活 Full GQA。" }
          ]
        },
        m25: {
          tab: "② M2.5 / M2.7 (229B/10B · 极简 GQA)",
          macroTitle: "MiniMax-M2.5 · GQA",
          macroSub: "全层 Full GQA + FP8 · 仅 10B 激活",
          stack: [
            ["输入 Embedding", "192K–200K Agent 甜蜜区", "blue"],
            ["全层标准 Full GQA", "零定制算子 · 吃满 FlashAttn!", "cyan"],
            ["FP8 块量化 + 10B MoE", "229B 总参 / 仅 10B 激活", "orange"],
            ["自进化编码与 Agent", "M2.7 强化软件工程闭环", "green"],
            ["LM Head 输出", "吞吐轻松冲 100 tok/s", "violet"]
          ],
          specs: ["总参: ~229B（FP8 约 229GB）", "激活: 仅 ~10B / token！", "核心: Full GQA + FP8 极简稳产"],
          streams: 1, streamLabel: "Pre-Norm 单残差流",
          steps: [
            { t: "① 文本/代码输入嵌入", s: "聚焦 200K 以内高频编码与 Agent 场景", shape: "[T] ➔ [T, D]", hw: "极简标准 Tokenizer + Gather", spec: "192K–200K 上下文",
              note: "M2.5/M2.7 做了一次极其务实的工程减法：在 200K 甜蜜区内，放弃复杂异构层，全力榨干成熟算子生态！" },
            { t: "② RMSNorm + 标准 GQA QKV 投影", s: "FP8 块量化直接驱动 2× 矩阵峰值算力", shape: "[T, D] ➔ Q, K, V (GQA)", hw: "原生 FP8 / W8A8 GEMM", spec: "零特殊适配成本",
              note: "所有线性层均为标准 GQA + FP8 块量化，vLLM / SGLang / vllm-ascend 开箱即达近理论极限速度。" },
            { t: "③ 全层标准 Full GQA Attention", s: "100% 吃满 FA3 / FlashInfer / 昇腾 FIA", shape: "全量精确 Softmax Attention", hw: "无精度折中 · 编码检索极稳", spec: "200K 以上会撞 O(L²) 墙",
              side: ["成熟生态满血跑", "零定制核 · CUDA Graph 丝滑", "green"],
              note: "回归全层标准 Full GQA 换来了无懈可击的代码多跳精度与最低工程适配门槛，唯一天花板是跨过 200K 冲 1M 时的 O(L²) 代价。" },
            { t: "④ 残差回汇与归一化", s: "O-proj + AddRMSNorm + FP8 Quant", shape: "[T, D] ➔ [T, D]", hw: "Compile 自动融合核", spec: "机内 4–8 卡极低延迟",
              note: "229B FP8 总权重约 229 GB，单机 4–8 卡即可全量装下并留出充裕的 KV 空间。" },
            { t: "⑤ 极轻 10B 激活 MoE FFN", s: "总参 229B，每步仅激活 10B 参数！", shape: "[T, D] ➔ 10B Grouped GEMM", hw: "Decode 带宽开销极低！", spec: "轻松跑出 100+ tok/s",
              side: ["10B 轻激活红利", "比 M1 45.9B 轻 4.5 倍!", "orange"],
              note: "把激活参数从 M1 的 45.9B 猛砍到 10B，直接让单用户吐字速度和线上并发性价比实现质的飞跃。" },
            { t: "⑥ LM Head ➔ Agent 编码主力", s: "M2.7 进一步演化自进化软件工程能力", shape: "[B, D] ➔ [B, V]", hw: "Prefix Cache + Graph 全开", spec: "200K 内性价比标杆",
              note: "为了同时冲上 1M 窗口与原生多模态，MiniMax 最终在下一代 M3 祭出了自研 MSA 稀疏注意力。" }
          ]
        },
        m3: {
          tab: "③ M3 (428B/22B · MSA 稀疏多模态)",
          macroTitle: "MiniMax-M3 · 原生多模态稀疏",
          macroSub: "600M 视觉 + MSA 稀疏 + 128 选 4",
          stack: [
            ["~600M 原生视觉编码器", "图文视频统一交错输入", "violet"],
            ["自研 MSA 稀疏注意力", "L3–59 · 含当前块共至多 16 块", "cyan"],
            ["128 专家 Top-4 MoE", "428B 总参 / 22–23B 激活", "orange"],
            ["M3 共享专家", "兼顾旗舰精度与低成本 API", "green"],
            ["LM Head 输出", "Computer-Use 与 1M Agent", "blue"]
          ],
          specs: ["总参: 428B (+600M 视觉)", "激活: ~22–23B（128 选 4）", "核心: 自研 MSA 稀疏 · 1M"],
          streams: 1, streamLabel: "Pre-Norm 单残差流",
          steps: [
            { t: "① ~600M 原生视觉编码器 + 文本嵌入", s: "图像、视频帧与文本统一映射进语言主干", shape: "Img/Vid/Txt ➔ [T, D]", hw: "视觉 ViT 编码 + Gather", spec: "原生多模态 · Computer-Use",
              side: ["600M 视觉前端", "隔离批处理防阻塞语言 Decode", "violet"],
              note: "M3 从零步原生支持图文视频交错输入，直接面向桌面 Computer-Use 与多模态长上下文 Agent。" },
            { t:"② RMSNorm + Projection",s:"Q / K / V",shape:"64 Q · 4 KV · d=128",hw:"按层投影",spec:"GQA",note:"MSA 层另外生成索引查询与键。"},
            { t:"③ Attention",s:"按层选择读取范围",shape:"[T,D]",hw:"Attention",spec:"Full / MSA",note:"在上方追踪选块。"},
            { t:"④ 残差回汇与归一化",s:"O-proj + AddRMSNorm",shape:"[T,D]",hw:"输出投影",spec:"残差",note:"聚合各头输出，回到主干。"},
            { t:"⑤ 128 专家 Top-4 MoE",s:"路由到 4 个专家",shape:"[T,D]",hw:"Grouped GEMM",spec:"128 选 4",note:"跨卡流量取决于路由分布、专家放置与通信策略。"},
            { t:"⑥ LM Head",s:"词表投影",shape:"[B,D] → [B,V]",hw:"Matmul",spec:"M3",note:"输出词表 logits，再按策略采样。"}
          ]
        }
      }
    }
  };

  // GLM-5.4: the layer lens and the block-level scalar example have distinct scopes.
  document.querySelectorAll("#glm54-loop").forEach(function (lab) {
    const field = key => lab.querySelector("[data-"+key+"]");
    const write = (key,text) => {field(key).textContent=text;};
    const sparse = new Set([2,6]), windowIds = new Set([5,6,7]);
    const passes = lab.querySelectorAll("[data-pass]");
    const positions = lab.querySelectorAll("[data-pos]");
    let pass=2, pos=6, gates=[0.25,0.75];
    function draw() {
      const two=pass===2, j=+field("depth").value;
      const h1=1+gates[0], h2=h1+gates[1]*0.5;
      passes.forEach(b=>b.setAttribute("aria-pressed",pass===+b.dataset.pass));
      field("gate").value=gates[pass-1];
      write("glabel","Gate "+pass+" = "+gates[pass-1].toFixed(2));
      write("state",two?"Pass 2 · 输入 h₁ = "+h1.toFixed(2):"Pass 1 · 输入 h₀ = 1");
      write("path",two?"从首轮写回状态重新进入同一组 28 层。":"从 Prelude 进入 28 层循环段。");
      write("layer","↓ 第 "+j+" 层 · 共享 W["+j+"] · "+(j===1?"接收本轮入口状态":"接收本轮第 "+(j-1)+" 层输出"));
      write("index",two?"Reuse Index":"Indexer → Select");
      write("sub",two?"沿用首轮位置 2、6 及对应 KV¹，跳过重新筛选。":"对当前查询选出位置 2、6，保留位置表供次轮使用。");
      write("window",two?"Window KV²":"Build KV¹");
      write("local",two?"由本轮表示生成 KV²，窗口保留 5、6、7。":"由首轮表示生成本层 KV¹，按位置表读取其中的 2、6。");
      write("merge",two?"↓ Query² 读取稀疏与窗口两路":"↓ Query¹ 读取选中的 KV¹");
      positions.forEach(b=>{
        const t=+b.dataset.pos, flags=[sparse.has(t),two&&windowIds.has(t)];
        b.setAttribute("aria-pressed",pos===t);
        b.querySelectorAll("span").forEach((cell,i)=>{
          cell.classList.toggle("live54",flags[i]);
          cell.textContent=flags[i]?(i?"KV²":"KV¹"):"—";
        });
      });
      const old=sparse.has(pos), fresh=two&&windowIds.has(pos);
      const sources=[old?"KV¹["+pos+"]":"",fresh?"KV²["+pos+"]":""].filter(Boolean);
      write("source","第 "+j+" 层 · t"+pos+" → "+(sources.join(" + ")||"未被本行选中")+"。"+
        (old&&fresh?"位置相同，表示来自不同轮，值可能不同。":old?(two?"只读首轮保留的稀疏 KV。":"来自首轮，可供次轮沿用。"):fresh?"只读次轮窗口 KV。":"未直接读取，不代表缓存中不存在。"));
      write("count",two?"5 条来源记录，4 个位置。重叠不代表权重加倍。":"2 个稀疏位置。第二轮窗口尚未生成。");
      write("next","Gate "+pass+" → Residual");
      write("first","h₁ = 1 + "+gates[0].toFixed(2)+" × 1 = "+h1.toFixed(2));
      field("second").hidden=!two;
      write("second","h₂ = "+h1.toFixed(2)+" + "+gates[1].toFixed(2)+" × 0.5 = "+h2.toFixed(3));
      write("exit",two?"h₂ → Coda · 后段继续计算输出":"h₁ → Pass 2 · 作为第二轮入口");
    }
    passes.forEach(b=>b.onclick=()=>{pass=+b.dataset.pass;draw();});
    positions.forEach(b=>b.onclick=()=>{pos=+b.dataset.pos;draw();});
    field("depth").onchange=draw;
    field("gate").oninput=()=>{gates[pass-1]=+field("gate").value;draw();};
    field("reset").onclick=()=>{pass=2;pos=6;field("depth").value="1";gates=[0.25,0.75];draw();};
    draw();
  });

  document.querySelectorAll("[data-fam-explorer]").forEach(function (figure, figIdx) {
    var famKey = figure.getAttribute("data-fam-explorer");
    var fam = FAM_EXPLORER_DATA[famKey];
    if (!fam) return;

    var pinnedModel = figure.getAttribute("data-fam-model");
    var modelsBar = figure.querySelector("[data-fex-models]");
    var stepBar = figure.querySelector("[data-fex-stepbar]");
    var prevBtn = figure.querySelector("[data-fex-prev]");
    var nextBtn = figure.querySelector("[data-fex-next]");
    var resetBtn = figure.querySelector("[data-fex-reset]");
    var indEl = figure.querySelector("[data-fex-ind]");
    var svg = figure.querySelector("[data-fex-svg]");
    var meta = figure.querySelector("[data-fex-meta]");
    var note = figure.querySelector("[data-fex-note]");
    if (!svg) return;

    var SVG_NS = "http://www.w3.org/2000/svg";
    var curModel = (pinnedModel && fam.models[pinnedModel]) ? pinnedModel : fam.def;
    var curStep = 2; // default highlight the signature attention/sparse step!

    var HUE = {
      blue: "var(--hue-blue)",
      orange: "var(--hue-orange)",
      green: "var(--hue-green)",
      violet: "var(--hue-violet)",
      cyan: "var(--hue-cyan)"
    };

    function sEl(tag, attrs, text) {
      var n = document.createElementNS(SVG_NS, tag);
      Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
      if (text !== undefined) n.textContent = text;
      return n;
    }

    // Build model tabs only when figure is NOT pinned to a single model
    if (modelsBar) {
      if (pinnedModel && fam.models[pinnedModel]) {
        modelsBar.textContent = "";
        modelsBar.hidden = true;
      } else {
        modelsBar.textContent = "";
        Object.keys(fam.models).forEach(function (mk) {
          var btn = el("button", mk === curModel ? "is-active" : "", fam.models[mk].tab);
          btn.type = "button";
          btn.setAttribute("role", "tab");
          btn.setAttribute("aria-selected", mk === curModel ? "true" : "false");
          btn.setAttribute("data-fex-m", mk);
          btn.addEventListener("click", function () {
            curModel = mk;
            curStep = 2;
            setTabs(modelsBar.querySelectorAll("[data-fex-m]"), "data-fex-m", mk);
            render();
          });
          modelsBar.appendChild(btn);
        });
        modelsBar.hidden = false;
      }
    }
    if (stepBar) stepBar.hidden = false;

    // GLM-5 / 5.3: zero-based layer numbers from zai-org config.json.
    // 5.3 indexer_types begins full, full, full, shared x3, full, ...
    var sharedModel = curModel === "glm53";
    var layered = sharedModel || curModel === "glm5";
    var layer = 3;
    var chart = svg.parentNode;
    var jump = el("div", "fam-jump");
    var bridge = el("div", "fam-bridge");
    var reference = el("a", "");
    bridge.appendChild(reference);
    if (layered) {
      var picker = el("div", "fam-picker");
      var label = el("strong", "");
      var slider = document.createElement("input");
      slider.type = "range";
      slider.min = 0;
      slider.max = 77;
      slider.setAttribute("aria-label", "选择解码层，编号从 0 开始");
      slider.oninput = function () { chooseLayer(Number(slider.value)); };
      picker.append(label, slider);
      [2, 3, 6, 77].forEach(function (n) {
        var btn = el("button", "", "L" + n);
        btn.type = "button";
        btn.onclick = function () { chooseLayer(n); };
        picker.appendChild(btn);
      });
      figure.insertBefore(picker, stepBar);
      var config = el("a", "", "官方层配置 ↗");
      config.href = "https://huggingface.co/zai-org/GLM-5" + (sharedModel ? ".3" : "") + "/blob/main/config.json";
      bridge.appendChild(config);
    }
    function chooseLayer(n) {
      layer = n;
      if (curStep === 0 || curStep === 5) curStep = 2;
      render();
    }
    function layerView(base) {
      var source = sharedModel && layer >= 3 ? layer - (layer - 2) % 4 : layer;
      var reuse = source !== layer;
      var dense = layer < 3;
      var steps = base.steps.map(function (s) { return Object.assign({}, s); });
      var name = "L" + layer + " · " + (dense ? "Dense" : "MoE");
      label.textContent = name + (reuse ? " · 复用 L" + source : " · 本层选取");
      slider.value = layer;
      slider.setAttribute("aria-valuetext", label.textContent);
      picker.querySelectorAll("button").forEach(function (b) {
        b.setAttribute("aria-pressed", b.textContent === "L" + layer);
      });
      Object.assign(steps[0], {shape:"[T] → [T, 6144]",
        note:"每个输入位置查表得到 6144 维向量。下方以 T 表示本次处理的位置数，L0 是第一层。"});
      Object.assign(steps[1], {shape:"[T, 6144] → c_KV [T, 512] + k_R [T, 64]",
        spec:"KV 低秩维 512 · RoPE 维 64"});
      Object.assign(steps[2], {
        t: reuse ? "③ DSA · 复用 L" + source + " 的索引" : "③ DSA · L" + layer + " 计算索引",
        s:"按位置读取本层 KV，计算本层注意力",
        side:[reuse ? "IndexShare" : "Lightning Indexer", reuse ? "L" + source + " → L" + layer : "本层选 Top-K", "cyan"],
        shape:"索引 [T, K] → 按索引取 KV → 注意力",
        spec:"K ≤ 2048 · 每个查询的位置数", hw:reuse ? "跳过索引筛选，仍需读 KV" : "索引打分与 Top-K 筛选",
        note:(reuse ? "L" + source + " 已选好要读的位置。L" + layer + " 沿用这份位置表，仍用自己的 Q 和 KV 重新计算注意力。" :
          "索引器为每个查询筛出相关位置，注意力只在选中的位置上计算。") +
          (sharedModel ? " 对照 L2 → L3 → L6，观察索引何时更新。" : " 下一张图会展示如何跨层复用位置表。")
      });
      Object.assign(steps[3], {shape:"输出投影 → [T, 6144] + 残差 → [T, 6144]",
        note:"输出投影把多头结果映回残差宽度。相加并归一化后，进入" + (dense ? "稠密 FFN。" : "专家路由。")});
      if (dense) steps[4] = {t:"⑤ Dense FFN", s:"所有位置经过同一组前馈权重",
        shape:"[T, 6144] → [T, 12288] → [T, 6144]", hw:"稠密矩阵乘", spec:"L0–L2 · 无路由",
        note:"切到 L3 比较前馈层。中间计算变了，输出依然是 6144 维，可以和残差相加。"};
      else Object.assign(steps[4], {t:"⑤ MoE · 256 选 8 + 1 共享",s:"按权重汇合专家输出，再加共享分支",
        shape:"每个位置 6144 → 各专家中间维 2048 → 汇合为 6144",spec:"路由 8 / 256 · 共享 1",
        note:"注意力选择要读的历史位置，路由器选择执行计算的专家。切回 L2，可以看到相同输出宽度下的稠密路径。"});
      Object.assign(steps[5], {shape:"每个预测位置 [6144] → [154880]",
        s:"全部 78 层完成后映射到词表",
        note:"L0 至 L77 依次更新残差。只有走完整个主干，才经最终归一化和 LM Head 得到词表分数。"});
      steps[1].shortShape = "KV 512 + RoPE 64";
      steps[3].shortShape = "[T, 6144] + 残差";
      steps[4].shortShape = "6144 → 12288 → 6144";
      steps[5].shortShape = "6144 → 154880";
      return Object.assign({}, base, {steps:steps, flowTitle:name + " · 单层与整网出入口",
        currentBlock:curStep === 0 ? 0 : curStep === 5 ? base.stack.length-1 : dense ? 1 : reuse ? 3 : 2});
    }
    fam.models[curModel].steps.forEach(function (_, i) {
      var btn = el("button", "");
      btn.type = "button";
      btn.onclick = function () { curStep = i; render(); };
      jump.appendChild(btn);
    });
    var toggle = el("button", "fam-expand", "查看整网原图");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.onclick = function () {
      var open = chart.classList.toggle("fam-open");
      toggle.textContent = open ? "收起整网原图" : "查看整网原图";
      toggle.setAttribute("aria-expanded", open);
    };
    figure.insertBefore(jump, chart);
    figure.insertBefore(toggle, chart);
    figure.appendChild(bridge);
    // Keep experiments local to each pinned figure. Never mutate the shared model.
    var flash = curModel === "glm53f";
    var loop = curModel === "glm54";
    var prelude = false;
    var poolPick = 0, kvPick = 7;
    var flashLayer = 3, tokens = 8, pass = 1, gates = [0.25, 0.75];
    if (flash || loop) {
      var lab = el("section", "glm-lab");
      var controls = el("div", "glm-controls");
      var title = el("strong", "");
      var track = el("div", "glm-track");
      var output = el("div", "glm-readout");
      output.setAttribute("aria-live", "polite");
      var detail = el("div", "glm-detail");
      detail.setAttribute("aria-live","polite");
      lab.append(title, controls, track, detail, output);
      figure.insertBefore(lab, stepBar);
      var sourceLink = el("a", "", flash ? "官方层配置 ↗" : "官方循环结构 ↗");
      sourceLink.href = flash ? "https://huggingface.co/zai-org/GLM-5.3-Flash/blob/main/config.json" : "https://docs.z.ai/guides/llm/glm-5.4";
      var prior = el("a", "", flash ? "对照 · GLM-5.3 索引复用" : "对照 · Flash 索引池化");
      prior.href = "/learn/inference/" + (flash ? "glm-5-and-53" : "glm-53-flash");
      bridge.append(prior, sourceLink);
      if (flash) {
        var implementation = el("a", "", "KPool 实现 ↗");
        implementation.href = "https://www.amd.com/en/developer/resources/technical-articles/2026/tokenspeed-sets-the-state-of-the-art-for-glm-5-3-flash.html";
        bridge.appendChild(implementation);
      }
      var sliderLab = document.createElement("input");
      sliderLab.type = "range";
      sliderLab.min = 0;
      sliderLab.max = flash ? 44 : 100;
      sliderLab.step = flash ? 1 : 5;
      sliderLab.setAttribute("aria-label", flash ? "选择文本层，编号从 0 开始" : "当前轮的示例门值，百分比");
      var presets = flash ? [2,3,4,43,44] : [1,2];
      presets.forEach(function (n) {
        var button = el("button", "", flash ? "L" + n : "Pass " + n);
        button.type = "button";
        button.onclick = function () {
          if (flash) { flashLayer = n; curStep = 2; }
          else curStep = n === 1 ? 1 : 3;
          render();
        };
        controls.appendChild(button);
      });
      controls.appendChild(sliderLab);
      sliderLab.oninput = function () {
        if (flash) { flashLayer = Number(sliderLab.value); curStep = 2; }
        else { gates[pass-1] = Number(sliderLab.value)/100; curStep = pass * 2; }
        render();
      };
      if (flash) {
        var lengthBtn = el("button", "");
        lengthBtn.type = "button";
        lengthBtn.onclick = function () { tokens = tokens === 8 ? 16 : 8; poolPick = 0; curStep = 2; render(); };
        controls.appendChild(lengthBtn);
      }
    }
    function drawTrack(labelText, cells, tone, select) {
      var row = el("div", "glm-row");
      row.appendChild(el("span", "", labelText));
      var strip = el("div", "glm-strip");
      cells.forEach(function (cell,i) {
        var item = el(cell && select ? "button" : "span", cell ? tone : "", cell || "·");
        if (cell && select) {
          item.type = "button";
          item.setAttribute("aria-label", labelText + " " + cell);
          item.dataset.pick = i;
          item.onclick = function () { select(i); };
        }
        strip.appendChild(item);
      });
      row.appendChild(strip);
      track.appendChild(row);
    }
    function experiment(model) {
      var steps = model.steps.map(function (item) { return Object.assign({}, item); });
      var block, heading;
      track.replaceChildren();
      detail.textContent = "";
      function mark(i) {
        track.querySelectorAll("button").forEach(function (item) {
          item.setAttribute("aria-pressed", Number(item.dataset.pick) === i);
        });
      }
      if (flash) {
        // text_config.layer_types: 11 groups of [KDA, KDA, KDA, DSA], then KDA.
        var sparse = flashLayer % 4 === 3;
        var denseFFN = flashLayer < 3;
        heading = "L" + flashLayer + " · " + (sparse ? "DSA + IndexPool" : "线性注意力") + " · " + (denseFFN ? "Dense" : "MoE");
        title.textContent = heading + "　/　45 层，从 L0 起";
        sliderLab.value = flashLayer;
        sliderLab.setAttribute("aria-valuetext", heading);
        lengthBtn.textContent = tokens === 8 ? "增至 16 个位置" : "减至 8 个位置";
        var keys = Array.from({length:tokens/4}, function (_,i) { return (4*i+1) + "–" + (4*i+4); });
        drawTrack("位置分组", keys, "glm-history");
        if (sparse) {
          drawTrack("池化索引键", keys.map(function (_,i) {return "K" + (i+1);}), "glm-fresh", chooseKey);
          function chooseKey(i) {
            poolPick = i;
            mark(i);
            detail.textContent = "点选候选键 · K" + (i+1) + " → 展开位置 " + keys[i] + " → 读取这 4 个位置的主 KV";
          }
          chooseKey(poolPick);
          output.textContent = tokens + " 个索引键 → " + keys.length + " 个池化键。每 4 个键加权合成 1 个，原始注意力 KV 仍按位置保留。仅示意完整分组，不模拟尾组和 Top-K。";
        } else {
          drawTrack("递归状态", ["S₀ → S" + (tokens===8 ? "₈" : "₁₆") + " · 大小固定"], "glm-fresh");
          output.textContent = "依次读入 " + tokens + " 个位置，每次更新同一份定长状态。切到 L3 看同一段输入如何建立索引。";
        }
        Object.assign(steps[1], {s:sparse ? "生成查询、KV 和索引键" : "准备线性注意力的门控与投影"});
        steps[2] = sparse ? {
          t:"③ DSA · IndexPool", s:"先池化索引键，再筛选相关位置", shape:tokens+" 个索引键 → "+keys.length+" 个池化键",
          hw:"按索引读取历史 KV", spec:"index_kpool = 4", side:["IndexPool","每 4 个索引键合成 1 个","cyan"],
          note:"GLM-5.3 在层之间复用位置表。这里沿序列压缩索引键，节约的是索引器的缓存与检索开销。"
        } : {
          t:"③ 线性注意力 · KDA", s:"读旧状态，合入当前位置，再写回", shape:"S(t−1) → S(t)", hw:"定长状态读写",
          spec:"34 个线性层 · 11 个稀疏层", side:["递归状态","长度增加，状态形状不变","green"],
          note:"推理引擎复用前缀时，还要恢复该位置对应的递归状态。仅保存稀疏层的 KV 无法继续这个计算。"
        };
        if (denseFFN) steps[4] = {t:"⑤ Dense FFN", s:"所有位置走同一组前馈权重",shape:"4096 → 12288 → 4096",hw:"稠密矩阵乘",spec:"L0–L2",note:"切到 L4，注意力仍是线性的，前馈层却已切换为 MoE。"};
        else Object.assign(steps[4], {shape:"[T, 4096] → [T, 4096]",s:"路由、专家计算与加权合并",note:"对照 L3 和 L4，两层的注意力不同，前馈部分都使用专家路由。"});
        block = [0, sparse?2:1, sparse?2:1,3,3,4][curStep];
      } else {
        pass = curStep < 3 ? 1 : 2;
        var second = pass === 2;
        heading = "Pass " + pass + " · W · 28 层共享权重";
        title.textContent = heading + "　/　示例门值 " + gates[pass-1].toFixed(2);
        sliderLab.value = Math.round(100*gates[pass-1]);
        sliderLab.setAttribute("aria-valuetext","Pass " + pass + " · " + gates[pass-1].toFixed(2));
        function chooseKV(i) {
          kvPick = i+1;
          mark(i);
          var globalKV = [1,3,7].includes(kvPick);
          var localKV = second && kvPick >= 6;
          detail.textContent = "点选位置 · " + kvPick + " → " + (globalKV ? "首轮 KV₁" : "") + (globalKV && localKV ? " + " : "") + (localKV ? "次轮 KV₂" : "") + (globalKV && localKV ? "，同一位置的两份表示可以不同" : "");
        }
        drawTrack("首轮稀疏 KV", ["1","","3","","","","7",""], "glm-history", chooseKV);
        drawTrack("次轮局部 KV", second ? ["","","","","","6","7","8"] : Array(8).fill(""), "glm-fresh", chooseKV);
        chooseKV(!second && kvPick >= 6 ? 6 : kvPick-1);
        var h1 = 1 + gates[0], h2 = h1 + gates[1]*0.5;
        output.textContent = "标量示例 · h₀ = 1 → h₁ = 1 + " + gates[0].toFixed(2) + " × 1 = " + h1.toFixed(2) +
          (second ? " → h₂ = " + h1.toFixed(2) + " + " + gates[1].toFixed(2) + " × 0.5 = " + h2.toFixed(3) + "。" : "。切到 Pass 2，观察同一组权重如何接收新的输入。") +
          " 位置、窗口、门值与增量均为教学假设。";
        block = [prelude ? 1 : 0,2,2,3,3,4][curStep];
        if (prelude && curStep === 0) {
          steps[0].t = "① 前段层 · 准备循环输入";
          steps[0].note = "前段层把输入变为循环起点 h₀。选择 Pass 1 查看第一次更新。";
        }
        prelude = false;
        steps[1].note = "5.3 跨层共享索引，Flash 沿序列池化索引键。这里跨轮共享权重、索引和选中的全局 KV，第二轮另写局部 KV。";
        steps[1].side = ["首轮索引与 KV","留在缓存供次轮读取","cyan"];
        steps[2].shape = "示例 h₁ = " + h1.toFixed(2);
        steps[4].shape = "示例 h₂ = " + h2.toFixed(3);
        steps[4].note = "第二轮沿用首轮的索引和全局稀疏 KV，同时保留本轮窗口内的新 KV。共享权重仍要重新执行，门控决定本轮增量写回多少。";
      }
      presets.forEach(function (n,i) {
        controls.children[i].setAttribute("aria-pressed", n === (flash ? flashLayer : pass));
      });
      return Object.assign({},model,{steps:steps,currentBlock:block,flowTitle:heading});
    }

    // Compare logical entries for one final query. Excludes MTP, bytes and latency.
    var isV4 = curModel === "v4pro" || curModel === "v4flash";
    var isQ = curModel === "qwen35" || curModel === "qwen38";
    var pro = curModel === "v4pro", qsa = curModel === "qwen38";
    var pickedBlock=0;
    // Each entry names the specific published checkpoint represented by the controls.
    var probe = {
      hy4p:{name:"Hy4-Preview",last:77,first:2,pins:[0,1,2,4,5],jump:[1,2],source:"tencent/Hy4-preview/blob/main/config.json",compare:"glm-5-and-53",link:"对照 · IndexShare"},
      hy4f:{name:"Hy4-Flash",last:41,first:11,pins:[0,1,2,5,11,21,31],jump:[2,1],source:"tencent/Hy4-flash",compare:"deepseek-v41-flash",link:"对照 · Engram"},
      m1:{name:"M1-80k",last:79,first:6,pins:[0,6,7,8,15],jump:[6,7],source:"MiniMaxAI/MiniMax-M1-80k/blob/main/config.json",compare:"qwen-family",link:"对照 · 线性状态"},
      m25:{name:"M2.5",last:47,first:5,pins:[0,5,6,11,47],jump:[5,6],source:"MiniMaxAI/MiniMax-M2.5/blob/main/config.json",compare:"kv-cache-basics",link:"计算 KV 显存"},
      m3:{name:"M3",last:59,first:3,pins:[0,2,3,4,59],jump:[2,3],source:"MiniMaxAI/MiniMax-M3/blob/main/config.json",compare:"qwen-family",link:"对照 · QSA 微块"}
    }[curModel];
    var heads = curModel==="m25";
    var pins = probe ? probe.pins : [0,1,2,3];
    var initial = probe ? probe.first : isV4 ? 2 : 3;
    function probeView(n,steps) {
      var mode,items,detail,side,index,labels,rule;
      if (curModel==="hy4p") {
        var from = ixOrigin(n);
        if(ixLab)drawIx(n);
        var create = n===from;
        mode = create ? "建立索引" : "沿用 L"+from;
        index = create ? 1 : 2;
        labels = ["本层筛选","跨层复用"];
        items = [["位置表来源","L"+from],["可选上限",Math.min(length,2048)],["前馈层",n?"MoE":"Dense"]];
        side = "L"+from+" → L"+n;
        rule = "Gated DSA · IndexCache";
        detail = create ? "L0 和 L1 分别选取位置，此后从 L5 起每隔四层更新一次。选 L2 或 L4 查看同一份索引的去向。" :
          "L"+n+" 沿用 L"+from+" 的位置表，用本层的查询与 KV 计算注意力。位置表可以复用，注意力输出仍要更新。";
      } else if (curModel==="hy4f") {
        var sparse = n===0 || n%4===1;
        var memory = [1,11,21,31].includes(n);
        index = sparse ? 2 : 1;
        labels = ["SWA · 512 位滑窗","IndexPool · 稀疏选位"];
        mode = (sparse?"IndexPool":"SWA")+(memory?" + Engram":"");
        items = [["可读位置上限",sparse?Math.min(length,2048):512],["N-gram 查表",memory?"开启":"无"],["前馈层",n?"LatentMoE":"Dense"]];
        side = sparse?"分组选择":"当前及前 511 位";
        rule = sparse?"稀疏位置预算 2048":"局部因果窗口 512";
        detail = (memory?"本层查二元、三元组合的嵌入表。":"本层没有 Engram 查表。")+"对照 L1 与 L11，两层都注入外部记忆，却分别走稀疏检索和滑窗。";
        if(memoryLab)traceMemory(n,memory,mode);
        steps[1]={t:memory?"② Engram → iHC":"② iHC · 跳过 Engram",s:memory?"注意力前查表，按流加回":"本层不注入外部记忆",shape:"[T,4,3072] → [T,3072]",hw:"残差流聚合",spec:"按层独立",note:detail};
        steps[3]={t:"④ Attention 残差写回",s:"回到四路表示，再聚合进入 FFN",shape:"[T,4,3072]",hw:"iHC",spec:"4 路残差",note:"Engram 若启用，已在注意力前注入。此处汇合注意力输出，准备前馈输入。"};
      } else if (curModel==="m1") {
        var full = n%8===7;
        mode = full?"Softmax":"Lightning";
        index = full?2:1;
        labels = ["Lightning · 递归状态","Softmax · 历史 KV"];
        items = [["八层组内",n%8+1+" / 8"],["缓存形式",full?"逐位 KV":"定长状态"],["追加 1 位",full?"新增 KV":"更新状态"]];
        side = full?length+" 个历史位置":"状态形状不变";
        rule = "每 8 层中 7 层线性";
        detail = full?"本层可以读整个可见前缀。切回 L6，看相同长度下前一层如何保存历史。":"处理 "+length+" 个位置后，本层保留递归状态。切到 L7，完整前缀 KV 仍由另一层单独维护。";
      } else if (heads) {
        var group = Math.floor(n/6);
        mode="GQA · KV"+group;
        index=group===0?1:2;
        labels=["Q0–5 → KV0","Q6–47 → KV1–7"];
        items=[["共用一组 KV","Q"+group*6+"–"+(group*6+5)],["KV 头","KV"+group],["每层 KV",length*8*128*2*2/1048576+" MiB"]];
        side="Q"+n+" → KV"+group;
        rule="48 个 Q 头 · 8 个 KV 头";
        detail="跨过 Q5 → Q6，KV 头随之切换。显存按 M2.5 单请求单层、K 和 V 各 128 维、每元素 2 字节估算。换头不增加缓存，拉长上下文才增加。";
      } else {
        var msa=n>=3;
        var blocks=Math.ceil(length/128);
        mode=msa?"MSA":"全注意力";index=msa?2:1;
        labels=["L0–2 · 全注意力","L3 起 · MSA"];
        items=[["可见块",blocks],["读取块",msa?Math.min(blocks,16):blocks],["块容量",128]];
        side=msa?"当前块 + 至多 15 个历史块":"全前缀读取";
        rule=msa?"MSA · 16 块预算":"无稀疏筛选";
        detail=msa?"同组共享候选结果，各头独立计算注意力。":"前 3 层直接读取全部可见位置。";
        if(msaLab)drawMSA(n);
      }
      steps[2]={t:"③ "+mode,s:rule,shape:side,hw:rule,spec:probe.name,side:["当前路径",side,"cyan"],note:detail};
      if (curModel==="hy4p" || curModel==="hy4f") {
        var latent=curModel==="hy4f";
        steps[4]=n===0?{t:"⑤ Dense FFN",s:"L0 无专家路由",shape:"[T, D] → [T, D]",hw:"稠密计算",spec:"L0",note:"切换至 L1 后才开始专家路由。"}:
          {t:latent?"⑤ LatentMoE":"⑤ MoE",s:latent?"512 选 16 + 1 共享":"256 选 8 + 1 共享",shape:latent?"路由分支 3072 → 1536 → 3072":"[T, D] → [T, D]",hw:"分组矩阵乘",spec:probe.name,note:latent?"路由分支先降到 1536 维计算，映回 3072 维后与共享分支汇合。":"路由器选择计算专家，和稀疏注意力选择历史位置是两个独立问题。"};
      }
      return {mode:mode,items:items,detail:detail,index:index,labels:labels};
    }

    const memoryLab=figure.querySelector("#hy4-memory");
    function hField(key){return memoryLab.querySelector("[data-h-"+key+"]");}
    function initMemory(){
      options.hidden=true;options.style.display="none";
      memoryLab.hidden=false;
      hField("range").appendChild(range);
      memoryLab.querySelectorAll("[data-h-layer]").forEach(b=>b.onclick=()=>{
        pathLayer=+b.dataset.hLayer;curStep=1;render();
      });
      hField("ids").onchange=hField("score").onchange=()=>{curStep=1;render();};
      hField("reset").onclick=()=>{pathLayer=11;hField("ids").value="5";hField("score").value="4";curStep=1;render();};
    }
    function traceMemory(n,on,kind){
      const write=(key,value)=>{hField(key).textContent=value;};
      memoryLab.querySelectorAll("[data-h-layer]").forEach(b=>b.setAttribute("aria-pressed",+b.dataset.hLayer===n));
      hField("lookup").hidden=!on;
      hField("moe").hidden=n===0;
      hField("ids").disabled=hField("score").disabled=!on;
      const oldest=+hField("ids").value, two=(2*3)^(3*5), three=two^(oldest*7);
      const score=+hField("score").value;
      const gate=1/(1+Math.exp(-Math.sign(score)*Math.sqrt(Math.abs(score))));
      write("title","L"+n+" · "+kind);
      write("bi","2-gram · (2×3 ⊕ 3×5) mod 11 = "+two%11);
      write("tri","3-gram · ("+two+" ⊕ "+oldest+"×7) mod 13 = "+three%13);
      write("gate","g = sigmoid(sign(s) × √|s|) ≈ "+gate.toFixed(4));
      write("add","写回后 = 1 + g × 2 + 0.1 ≈ "+(1.1+2*gate).toFixed(4));
      write("attn",(on?"↓ 更新后的四路状态":"本层无 Engram，输入四路状态")+" → iHC + Norm → "+(n===0||n%4===1?"Sparse Attention":"SWA")+" → 残差写回");
      write("boundary",n===0?"L0 走 Dense FFN，不执行专家路由。":"路由专家的 1536 维输入来自 x 的降维投影，与查表向量分开。");
    }

    const ixLab=figure.querySelector("#hy-index");
    let ixBack=null,ixEdit=null;
    function ix(k){return ixLab.querySelector("[data-i-"+k+"]");}
    function ixOrigin(n){return n===0?0:n-(n-1)%4;}
    function ixReset(){
      length=8192;pathLayer=2;ixEdit=ixBack=null;ix("gate").value=0;
    }
    function initIx(){
      options.hidden=true;options.style.display="none";ixLab.hidden=false;
      ix("range").appendChild(range);
      function move(n){pathLayer=n;curStep=2;render();}
      ixLab.querySelectorAll("[data-i-layer]").forEach(b=>b.onclick=()=>{ixBack=null;move(+b.dataset.iLayer);});
      range.oninput=()=>{ixBack=null;move(+range.value);};
      ix("src").onclick=()=>{
        if(ixBack!==null){const n=ixBack;ixBack=null;move(n);}
        else{ixBack=pathLayer;move(ixOrigin(pathLayer));}
      };
      ix("size").onchange=()=>{length=+ix("size").value;move(pathLayer);};
      ix("gate").onchange=()=>move(pathLayer);
      ix("change").onclick=()=>{ixEdit=ixEdit===pathLayer?null:pathLayer;move(pathLayer);};
      ix("reset").onclick=()=>{ixReset();move(2);};
      ixReset();
    }
    function drawIx(n){
      const src=ixOrigin(n),full=src===n,edited=ixEdit===n;
      const a=src+1,b=src+9,v=2+(n-src)+(edited?4:0),w=6;
      const y=(3*v+w)/4,gate=1/(1+Math.exp(-Math.log(3)*Number(ix("gate").value)));
      ixLab.querySelectorAll("[data-i-layer]").forEach(btn=>btn.setAttribute("aria-pressed",+btn.dataset.iLayer===n));
      ix("size").value=length;ix("src").disabled=full&&ixBack===null;
      ix("src").textContent=ixBack!==null?"Back to L"+ixBack:full?"本层生成":"Source L"+src;
      ix("title").textContent="L"+n+" · "+(full?"Full Indexer":"Shared Index")+" · "+(n?"MoE":"Dense");
      ix("ids").textContent="L"+src+(full?" 新选":" → L"+n+" 沿用")+" ["+a+", "+b+"]（示意）";
      ix("kv").textContent="L"+n+" 写入当前位置，按 ID 读取本层 V["+a+"] = "+v+"，V["+b+"] = "+w;
      ix("limit").textContent="实际配置 · "+length+" 个因果可见位置，最多选 "+Math.min(length,2048)+" 个。"+(full?"本层运行 32 × 128 的索引头。":"本层跳过 Indexer，仍更新自己的 KV。");
      ix("sum").textContent="0.75 × "+v+" + 0.25 × "+w+" = "+y;
      ix("change").textContent=(edited?"撤销":"仅将")+" L"+n+" V["+a+"] +4";
      ix("out").textContent=y+" × σ(g) = "+y+" × "+gate.toFixed(2)+" = "+(y*gate).toFixed(4)+" → 输入 O Projection。位置表不受门值影响。";
    }
    const msaLab=figure.querySelector("#m3-blocks");
    let tracked=0,raised=-1;
    function mf(k){return msaLab.querySelector("[data-m-"+k+"]");}
    function resetMSA(){
      pathLayer=3;length=2049;tracked=0;raised=-1;mf("head").value=0;
    }
    function initMSA(){
      options.hidden=true;options.style.display="none";msaLab.hidden=false;
      mf("range").appendChild(range);
      const update=()=>{curStep=2;render();};
      msaLab.querySelectorAll("[data-m-layer]").forEach(b=>b.onclick=()=>{pathLayer=+b.dataset.mLayer;update();});
      mf("count").onchange=e=>{length=+e.target.value;tracked=0;raised=-1;update();};
      mf("head").oninput=()=>{raised=-1;update();};
      mf("pick").oninput=e=>{tracked=+e.target.value;drawMSA(pathLayer);};
      mf("boost").onclick=()=>{raised=raised===tracked?-1:tracked;drawMSA(pathLayer);};
      mf("reset").onclick=()=>{resetMSA();update();};
      resetMSA();
    }
    function drawMSA(n){
      const sparse=n>=3,h=+mf("head").value,g=Math.floor(h/16),last=Math.floor((length-1)/128),tail=length-last*128;
      const score=b=>b===last?-1:b===raised?last+1:g%2?last-b:b+1;
      const history=Array.from({length:last},(_,b)=>b).sort((x,y)=>score(y)-score(x));
      const active=new Set([last,...history.slice(0,sparse?15:last)]);
      const local=tracked===last,read=active.has(tracked);
      mf("count").value=length;mf("pick").max=last;mf("pick").value=tracked;
      msaLab.querySelectorAll("[data-m-layer]").forEach(b=>b.setAttribute("aria-pressed",+b.dataset.mLayer===n));
      mf("title").textContent="L"+n+" · "+(sparse?"MSA":"Full")+" · Q"+h+" → KV"+g;
      mf("cache").textContent="KV Cache · 历史 "+(length-1)+" 位 + 当前 t="+(length-1)+" → "+(last+1)+" 块，末块 "+tail+" 位。";
      mf("index").hidden=!sparse;mf("boost").disabled=!sparse||local;
      mf("boost").textContent=raised===tracked?"撤销提分":"提高本块分数";
      mf("rule").textContent="4 个 Index Q 共用 Index K。G"+g+" 的 Q"+(16*g)+"–"+(16*g+15)+" 共用选块。对每块可见位置取 max(qᵢ·kⱼ / √128)。历史 B号的示例分为 "+(g%2?last+" − B":"B + 1")+"，当前块占一个名额。"+(raised<0?"":" B"+raised+" 已提至 "+(last+1)+"。");
      const grid=mf("grid"),start=Math.max(0,Math.min(tracked-8,last-16));
      grid.replaceChildren();
      for(let b=start;b<=Math.min(last,start+16);b++){
        const tile=document.createElement("button");
        tile.dataset.block=b;tile.dataset.read=active.has(b);tile.dataset.local=b===last;
        tile.setAttribute("aria-pressed",b===tracked);
        tile.innerHTML="B"+b+"<small>"+(sparse?score(b)+" · ":"")+(b===last?"当前":active.has(b)?"读":"跳")+"</small>";
        tile.onclick=()=>{tracked=b;drawMSA(n);grid.querySelector('[aria-pressed=true]').focus({preventScroll:true});};
        grid.appendChild(tile);
      }
      mf("detail").textContent="B"+tracked+" · 位置 "+(128*tracked)+"–"+Math.min(length-1,128*tracked+127)+" → "+(!sparse?"Full 全读":local?"当前块强制保留，只读因果可见部分":"历史排名 "+(history.indexOf(tracked)+1)+(read?"，进入选集":"，仍在缓存，本次跳过"));
      mf("result").textContent=(active.size-1)+" × 128 + "+tail+" = "+((active.size-1)*128+tail)+" 位。Q"+h+" 对这些位置独立计算 Softmax 并加权 V。"+(sparse?"索引分数不参与这次加权。":"本层不做索引筛选。");
    }
    const stateLab=figure.querySelector("#q35-state");
    let prefixSize=4, stepNo=1, missingState=false;
    function qField(name){return stateLab.querySelector("[data-q-"+name+"]");}
    function syncQ(){
      length=prefixSize+stepNo;
      curStep=2;
      render();
    }
    function initQ(){
      panel.hidden=true;
      panel.style.display="none";
      stateLab.hidden=false;
      qField("range").appendChild(range);
      stateLab.querySelectorAll("[data-q-layer]").forEach(b=>b.onclick=()=>{
        pathLayer=+b.dataset.qLayer; syncQ();
      });
      stateLab.querySelectorAll("[data-q-step]").forEach(b=>b.onclick=()=>{
        stepNo=+b.dataset.qStep; syncQ();
      });
      qField("prefix").onchange=e=>{prefixSize=+e.target.value;syncQ();};
      qField("omit").onclick=()=>{missingState=!missingState;syncQ();};
      qField("reset").onclick=()=>{prefixSize=4;stepNo=1;missingState=false;pathLayer=2;syncQ();};
    }
    function drawQ(n,linear){
      const set=(name,val)=>{qField(name).textContent=val;};
      const len=prefixSize+stepNo, pos=len-1;
      stateLab.querySelectorAll("[data-q-layer]").forEach(b=>b.setAttribute("aria-pressed",+b.dataset.qLayer===n));
      stateLab.querySelectorAll("[data-q-step]").forEach(b=>b.setAttribute("aria-pressed",+b.dataset.qStep===stepNo));
      qField("prefix").value=prefixSize;
      qField("linear").hidden=!linear;
      qField("full").hidden=linear;
      qField("omit").hidden=!linear;
      qField("omit").setAttribute("aria-pressed",missingState);
      set("omit",missingState?"恢复 S₀ = 2":"漏恢复 S₀");
      set("title","L"+n+" · "+(linear?"Gated DeltaNet":"Full GQA"));
      set("input","t"+pos+" → L"+n+" · "+(linear?"QKV Projection":"Q/K/V Projection + RoPE (Q, K)"));
      set("desc","前缀 "+prefixSize+" 位 + 新增 "+stepNo+" 位。当前只计算 t"+pos+"。");
      const append=(node,t,fresh)=>node.appendChild(el("span",fresh?"new":"",t));
      if(linear){
        const conv=qField("conv");
        conv.replaceChildren();
        for(let i=pos-3;i<=pos;i++)append(conv,"t"+i,i===pos);
        set("drop","移出 t"+(pos-4)+"，写入 t"+pos+"。标签代表投影向量。");
        let state=missingState?0:2;
        const trace=[state];
        for(let i=1;i<=stepNo;i++){
          const v=2+i, decay=state*0.5, delta=(v-decay)*0.5;
          set("value","q = k = 1，v = "+v+"。");
          set("decay","D = α × "+state+" = "+decay);
          set("delta","δ = β × (v − D × k) = 0.5 × ("+v+" − "+decay+") = "+delta);
          state=decay+delta;
          trace.push(state);
          set("write","S"+i+" = D + k × δ = "+state);
        }
        const diff=(stepNo===1?2:2.5)-state;
        set("out","Core Readout · q × S"+stepNo+" = "+state);
        set("note","S 路径 "+trace.join(" → ")+(missingState?"。只漏恢复前缀矩阵，读出比完整恢复少 "+diff+"。":"。之后还需门控归一化和输出投影。"));
      }else{
        for(const [key,tag] of [["keys","K"],["values","V"]]){
          const strip=qField(key);
          strip.replaceChildren();
          append(strip,tag+"[0…"+(prefixSize-1)+"]",false);
          if(stepNo===2)append(strip,tag+"["+prefixSize+"]",false);
          append(strip,"+ "+tag+"["+pos+"]",true);
        }
        set("shape","K、V 各 [B, 2, "+len+", 256]，本步每条序列新增 2 × 2 × 256 = 1024 个元素。");
        set("read","t"+pos+" 的每个查询头可读取 t0–t"+pos+"，共 "+len+" 个位置。");
        set("out","本层每条序列共 "+(len*1024).toLocaleString("en-US")+" 个 K/V 元素");
        set("note","本层不读 GDN 的递归矩阵。隐藏表示仍由上一层传入。");
      }
      set("compare","同一长度下，每条序列、每层的状态对照 · GDN 1,048,576 个矩阵元素 + 49,152 个卷积元素，Full GQA "+(len*1024).toLocaleString("en-US")+" 个 K/V 元素。");
    }
    if(stateLab)initial=2;
    var pathLayer = initial, length = isV4 ? (pro ? 128 : 2052) : 8192;
    if(stateLab)length=prefixSize+stepNo;
    var cacheView = figure.querySelector(".v4read");
    var tracePos=126, lineNo=0, lowered=false;
    function cacheEl(key) { return cacheView.querySelector("[data-"+key+"]"); }
    function connectCache() {
      cacheView.hidden=false;
      panel.hidden=true;
      panel.style.display="none";
      cacheEl("depth-holder").appendChild(range);
      function sync(reset) {
        if(reset){lineNo=0; lowered=false;}
        curStep=2;
        render();
      }
      range.oninput=()=>{pathLayer=+range.value;sync(true);};
      cacheView.querySelectorAll("[data-layer-pick]").forEach(btn=>btn.onclick=()=>{
        pathLayer=+btn.dataset.layerPick; sync(true);
      });
      cacheView.querySelectorAll("[data-origin]").forEach(btn=>btn.onclick=()=>{
        tracePos=+btn.dataset.origin; sync(true);
      });
      cacheEl("context").onchange=e=>{length=+e.target.value;sync(true);};
      cacheEl("grow").onclick=()=>{length++;sync(false);};
      cacheEl("restart").onclick=()=>{length=pro?128:2052;pathLayer=2;tracePos=126;sync(true);};
      cacheEl("lines").querySelectorAll("button").forEach((btn,i)=>btn.onclick=()=>{
        lineNo=i;lowered=false;sync(false);
      });
      cacheEl("demote").onclick=()=>{lowered=!lowered;sync(false);};
    }
    function drawCache(mode,r,pool,limit,read) {
      const N=length, pos=tracePos<0?N-1:tracePos, arrived=pos<N;
      const low=Math.max(0,N-128), csa=r===4, group=r?Math.floor(pos/r):0;
      const tag=csa?"C":"H";
      const write=(k,value)=>{cacheEl("v-"+k).textContent=value;};
      const select=cacheEl("context");
      let custom=select.querySelector("[data-custom]");
      if(custom)custom.remove();
      if(!Array.from(select.options).some(o=>+o.value===N)){
        custom=new Option(String(N),String(N));custom.dataset.custom="";select.add(custom);
      }
      select.value=N;
      cacheEl("grow").disabled=N>=65536;
      cacheView.querySelectorAll("[data-layer-pick]").forEach(btn=>btn.setAttribute("aria-pressed",+btn.dataset.layerPick===(pathLayer<2?0:2+pathLayer%2)));
      cacheView.querySelectorAll("[data-origin]").forEach(btn=>btn.setAttribute("aria-pressed",+btn.dataset.origin===tracePos));
      write("title","L"+pathLayer+" · "+mode+" · Query t"+(N-1));
      write("input","t"+pos+" → "+(!arrived?"尚未到达":pos===N-1?"本步输入，投影并写入":"历史输入，追踪已有表示"));
      write("window","读 t"+low+"–"+(N-1)+"。"+(!arrived?"":pos>=low?"含 t"+pos:"t"+pos+" 已离窗"));
      write("slot","本步写槽 "+((N-1)%128)+(N>128?"，覆盖 t"+(N-129):"")+"。");
      cacheEl("compression").hidden=cacheEl("routing").hidden=!r;
      cacheView.querySelector(".branches").classList.toggle("single",!r);
      if(r){
        write("write",N%r?"本步未成组，暂存 "+N%r+" / "+r+" 位。":"本步新增 "+tag+(pool-1)+"。");
        write("buffer","主缓存已完成 "+pool+" 行。"+(csa?"另有 "+pool+" 行索引键。":"每 128 位一行。"));
        write("index",csa?"Indexer → Top-"+limit+" → "+read+" 个主 KV 行号":"All Rows → 全读 "+read+" 行");
        write("rank",csa?"独立索引键打分，按行号读主缓存，不展开原 token。":"无 Top-K，按组完成顺序读取。");
      }
      const ids=!arrived||!r?[]:csa?[group,group+1]:[group];
      if(lineNo>=ids.length)lineNo=0;
      const target=ids[lineNo], movable=csa&&pool>limit&&target<pool;
      if(!movable)lowered=false;
      const demote=cacheEl("demote");
      demote.hidden=!movable||target>=limit;
      demote.textContent=lowered?"恢复行号顺序":"将 "+tag+target+" 的示例排名移到末位";
      demote.setAttribute("aria-pressed",lowered);
      let selected=0, summary="";
      cacheEl("lines").querySelectorAll("button").forEach((btn,i)=>{
        btn.hidden=i>=ids.length;
        if(btn.hidden)return;
        const id=ids[i], from=Math.max(0,(id-(csa?1:0))*r), to=(id+1)*r-1;
        const rank=!lowered?id+1:id===target?pool:id>target?id:id+1;
        const ready=id<pool, hit=ready&&(!csa||rank<=limit);
        if(hit)selected++;
        btn.setAttribute("aria-pressed",i===lineNo);
        btn.textContent=tag+id+" · t"+from+"–"+to+" → "+(!ready?"待完成":hit?"本次读":"已存未读");
        if(i===lineNo)summary=tag+id+" · "+(!ready?"还需 "+(to-N+1)+" 位才能写入。":(csa?"示例第 "+rank+" 名。":"")+"Decode 主缓存槽 "+(128+id)+"。");
      });
      write("trace",!arrived?"当前长度尚未包含 t"+pos+"。":summary+"t"+pos+" → 窗口直接读 "+Number(pos>=low)+" 行，经压缩参与 "+selected+" 个已读条目。");
      write("read","窗口 "+Math.min(N,128)+" + 压缩 "+read+" = "+(Math.min(N,128)+read)+" 行。");
    }
    if (probe || isV4 || isQ) {
      var panel = el("section","attn-path");
      var heading = el("strong","");
      var options = el("div","attn-options");
      var lens = el("div","attn-options");
      var counts = el("div","attn-counts");
      var explain = el("div","");
      explain.setAttribute("aria-live","polite");
      var range = document.createElement("input");
      range.type = "range";
      range.min = 0;
      range.max = probe ? probe.last : isV4 ? (pro ? 60 : 42) : (qsa ? 47 : 59);
      range.setAttribute("aria-label",heads ? "选择查询头，从 Q0 起" : "选择主干层，从 L0 起");
      range.oninput = function () { pathLayer = Number(range.value); curStep = 2; render(); };
      panel.append(heading,options,lens,counts,explain);
      if (qsa) {
        var micro = el("div","attn-options");
        var groupHint = el("div","");
        groupHint.setAttribute("aria-live","polite");
        micro.appendChild(el("span","","手选微块"));
        [0,1,2,3].forEach(function (k) {
          var b=el("button","","B"+k);
          b.type="button";
          b.onclick=function(){pickedBlock=k;curStep=2;render();};
          micro.appendChild(b);
        });
        panel.append(micro,groupHint);
      }
      figure.insertBefore(panel,stepBar);
      pins.forEach(function (n) {
        var btn = el("button","",(heads?"Q":"L")+n);
        btn.type = "button";
        btn.onclick = function () { pathLayer = n; curStep = 2; render(); };
        options.appendChild(btn);
      });
      options.appendChild(range);
      lens.appendChild(el("span","","上下文"));
      [1024,8192,65536].forEach(function (n) {
        var btn = el("button","",n/1024+"K");
        btn.type = "button";
        btn.onclick = function () { length = n; curStep = 2; render(); };
        lens.appendChild(btn);
      });
      var familyLink = el("a","",isV4 ? "对照 · GLM 索引池化" : "对照 · Flash 线性状态");
      familyLink.href = "/learn/inference/glm-53-flash";
      var overview = el("a","","模型家族总览");
      overview.href = "/learn/inference/model-families-intro";
      var official = el("a","","官方资料 ↗");
      official.href = "https://huggingface.co/" + (isV4 ? "deepseek-ai/DeepSeek-V4-"+(pro?"Pro":"Flash")+"/blob/main/config.json" :
        qsa ? "Qwen/Qwen3.8-Flash-Next" : "Qwen/Qwen3.5-397B-A17B/blob/main/config.json");
      if (probe) {
        official.href="https://huggingface.co/"+probe.source;
        familyLink.href="/learn/inference/"+probe.compare;
        familyLink.textContent=probe.link;
      }
      bridge.append(familyLink,overview,official);
      if (isV4 && cacheView) connectCache();
      if(stateLab)initQ();
      if(memoryLab)initMemory();
      if(msaLab)initMSA();
      if(ixLab)initIx();
    }
    function attentionView(base) {
      var steps = base.steps.map(function (s) {return Object.assign({},s);});
      var mode, detail, index;
      var n = pathLayer;
      range.value = n;
      var items = [];
      var stack = base.stack.slice();
      if (probe) {
        var view = probeView(n,steps);
        mode=view.mode; detail=view.detail; index=view.index; items=view.items;
        stack[1]=[view.labels[0],"点击查看第一条路径","green"];
        stack[2]=[view.labels[1],"点击对照第二条路径","cyan"];
        if (curModel==="hy4f") stack[0]=["输入与分层 Engram","4 路残差 · 主干 3072 维","violet"];
        stack[3]=[steps[4].t.slice(1).trim(),curModel==="hy4f"?"注意力与记忆查表独立":"查看前馈计算","orange"];
      } else if (isV4) {
        // compress_ratios from the two released configs (backbone entries only).
        var ratio = n < 2 ? (pro ? 128 : 0) : n%2 ? 128 : 4;
        var pool = ratio ? Math.floor(length/ratio) : 0;
        var limit = pro ? 1024 : 512;
        var read = ratio === 4 ? Math.min(pool,limit) : pool;
        mode = ratio===4 ? "CSA" : ratio ? "HCA" : "仅滑窗";
        index = n < 2 ? 1 : 2;
        if(cacheView) drawCache(mode,ratio,pool,limit,read);
        items = [["局部窗口",Math.min(length,128)],["压缩条目",pool],["全局最多读",read]];
        detail = ratio===4 ? "每 4 个位置产生一个压缩条目，相邻组有重叠。索引器最多选 "+limit+" 条，切到 1K 看候选不足时的变化。" :
          ratio ? "每 128 个位置产生一个压缩条目。HCA 读取全部可见压缩条目，近邻细节另由滑窗保留。" :
          "Flash 的前两层只读滑窗。同样选 L0，对照 Pro 从首层就有的 HCA 分支。";
        steps[2] = {t:"③ "+mode+" · L"+n, s:ratio ? "局部滑窗与压缩历史并行读取" : "仅保留最近 128 个位置",shape:Math.min(length,128)+" 个局部位置 + "+read+" 个全局条目上限",
          hw:ratio===4?"压缩后筛选":ratio?"重压缩后全读":"局部窗口",spec:ratio?"压缩步长 "+ratio:"无压缩分支",
          side:[mode,ratio===4?"Top-K ≤ "+limit:ratio?"无索引筛选":"不建压缩池","cyan"],
          note:"按最后一个查询可见的完整组计数。压缩条目与局部窗口可能覆盖相同位置，数量不能直接换算成显存或时延。"};
        steps[4].t = n<3 ? "⑤ 哈希路由 MoE" : "⑤ 得分路由 MoE";
        steps[4].note = n<3 ? "L0–L2 按 Token ID 查表确定专家编号。切到 L3 对照基于隐状态的路由。" : "从 L3 开始，门控网络根据隐状态计算路由分数并选择专家。";
        steps[4].s = n<3 ? "Token ID → 专家编号" : "隐状态 → 路由打分 → 专家编号";
        steps[4].shape = "[T, D] → [T, D]";
      } else {
        var linear = n%4!==3;
        if(stateLab)drawQ(n,linear);
        mode = linear ? "Gated DeltaNet" : qsa ? "QSA" : "Full GQA";
        index = linear ? 1 : 2;
        var budget = Math.min(length,2048);
        if (qsa) {
          micro.hidden = groupHint.hidden = linear;
          micro.querySelectorAll("button").forEach(function (b,i) {b.setAttribute("aria-pressed",i===pickedBlock);});
          groupHint.textContent = "B"+pickedBlock+" → 位置 "+[0,1,2,3].map(function(i){return 4*pickedBlock+i;}).join("、")+"。仅示意前 4 块的粒度，不模拟索引器打分。";
        }
        items = linear ? [["输入位置",length],["递归状态","定长"],["更新后","S("+length+")"]] :
          qsa ? [["可见微块",length/4],["预算上限","512 块"],["最多读取",budget+" 位"]] :
          [["可见位置",length],["KV 头数",2],["逐头可读",length+" 位"]];
        detail = linear ? "每个新位置更新递归状态和短卷积缓存。长度增加时，状态的值改变，形状保持不变。" :
          qsa ? "以 4 个位置为一个微块，最多选择 512 块。切换 1K 与 64K，对照可见范围和选择预算。预算不等于缓存容量。" :
          "末位查询可访问整个因果前缀。对照下一张图的 L3，看 QSA 如何限制长前缀的读取范围。";
        steps[2] = {t:"③ "+mode+" · L"+n,s:linear?"更新递归状态和短卷积缓存":qsa?"选择微块后读取历史 KV":"读取可见前缀的完整 KV",
          shape:linear?"S(t−1) → S(t)":qsa?"最多 "+budget+" 个位置":length+" 个可见位置",
          hw:linear?"状态读写":qsa?"按块稀疏检索":"全前缀注意力",spec:"每 4 层中第 "+(n%4+1)+" 层",
          side:[linear?"线性状态":qsa?"微块预算":"全量读取",linear?"每层独立更新":qsa?"512 块 × 4 位":"2 个 KV 头","cyan"],
          note:"前三层各自更新线性状态，第四层使用"+(qsa?" QSA":"全注意力")+"。切换 L2 与 L3，留意两种缓存随上下文长度的变化。"};
        if (!qsa && !linear) Object.assign(steps[1],{t:"② RMSNorm + Q/K/V 投影",s:"为全注意力生成查询、键和值",shape:"32 个 Q 头 · 2 个 KV 头",note:"GQA 让多组查询共享两组 KV，仍然可读全部可见位置。",spec:"头维度 256",hw:"投影与缓存写入"});
      }
      var caption = (heads?"Q":"L")+n+" · "+mode;
      heading.textContent = (probe?probe.name+" · ":"")+caption+(heads?"　/　48 头，从 Q0 起":"　/　"+(Number(range.max)+1)+" 层，从 L0 起");
      range.setAttribute("aria-valuetext",caption);
      Array.from(options.querySelectorAll("button")).forEach(function (b,i){b.setAttribute("aria-pressed",pins[i]===n);});
      Array.from(lens.querySelectorAll("button")).forEach(function (b,i){b.setAttribute("aria-pressed",[1024,8192,65536][i]===length);});
      counts.replaceChildren();
      items.forEach(function (pair) {
        var item = el("div","",pair[0]);
        item.appendChild(el("strong","",pair[1]));
        counts.appendChild(item);
      });
      explain.textContent = detail;
      return Object.assign({},base,{stack:stack,steps:steps,flowTitle:caption+" · 末位查询",currentBlock:[0,index,index,3,3,4][curStep]});
    }

    function updateTrace(steps) {
      Array.from(jump.children).forEach(function (b,i) {
        b.textContent = steps[i].t;
        b.setAttribute("aria-pressed", i === curStep);
      });
      var dest = [
        ["embedding","词嵌入如何查表"],["attention-variants","注意力的投影与缓存"],
        ["long-context-structure","长上下文如何减少读取"],["ffn-norm","残差与归一化"],
        ["moe","专家路由如何分配计算"],["probability","从词表分数到采样"]
      ][curStep];
      if (probe && curStep===2) dest = heads ? ["kv-cache-basics","按头数估算 KV"] : ["attention-variants","注意力变体"];
      if ((curModel==="hy4p" || curModel==="hy4f") && pathLayer===0 && curStep===4) dest=["ffn-norm","稠密前馈层"];
      if (curModel==="hy4f" && curStep===3) dest=["deepseek-v41-flash","对照 Engram"];
      if (isQ && curStep===2) dest = pathLayer%4===3 ? ["attention-variants","全量和稀疏注意力"] : ["kv-memory-management","推理状态管理"];
      if (isV4 && curStep===2) dest = ["mla-sparse-and-linear-attn-ops","稀疏注意力算子"];
      if (flash && curStep === 2) dest = flashLayer % 4 === 3 ? ["kv-cache-basics","索引键与 KV 缓存"] : ["attention-variants","线性与稀疏注意力"];
      if (flash && curStep === 4 && flashLayer < 3) dest = ["ffn-norm","稠密前馈层"];
      if (loop && curStep < 5) dest = [
        ["glm-5-and-53","GLM 基座"],["kv-cache-basics","KV 如何保留历史"],
        ["ffn-norm","残差写回"],["long-context-structure","长上下文稀疏检索"],
        ["kv-memory-management","推理引擎如何管理 KV"]
      ][curStep];
      if ((flash || loop) && curStep === 5) dest = ["inference-stack","推理系统全流程"];
      if (layered && layer < 3 && curStep === 4) dest = ["ffn-norm","稠密前馈层如何变换维度"];
      reference.href = "/learn/inference/" + dest[0];
      reference.textContent = "回看 · " + dest[1] + " →";
    }

    function render() {
      var m = fam.models[curModel];
      if (layered) m = layerView(m);
      if (flash || loop) m = experiment(m);
      if (probe || isV4 || isQ) m = attentionView(m);
      var steps = m.steps;
      updateTrace(steps);
      if (curStep < 0) curStep = 0;
      if (curStep >= steps.length) curStep = steps.length - 1;
      var active = steps[curStep];
      var uid = famKey + "-" + curModel + "-" + figIdx;

      if (indEl) indEl.textContent = "步骤 " + (curStep + 1) + " / " + steps.length + " · " + active.t + "（点击图中任意节点直达）";
      if (prevBtn) prevBtn.disabled = curStep === 0;
      if (nextBtn) nextBtn.disabled = curStep === steps.length - 1;

      svg.setAttribute("role","group");
      svg.textContent = "";
      var defs = sEl("defs");
      var mk = sEl("marker", { id: "fex-arr-" + uid, viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "5.5", markerHeight: "5.5", orient: "auto-start-reverse" });
      mk.appendChild(sEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "var(--dim)" }));
      defs.appendChild(mk);
      var mkA = sEl("marker", { id: "fex-arra-" + uid, viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" });
      mkA.appendChild(sEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "var(--acc)" }));
      defs.appendChild(mkA);
      svg.appendChild(defs);

      /* ---------- LEFT PANE: Macro Layer Stack (x: 12..252) ---------- */
      svg.appendChild(sEl("rect", { x: 12, y: 10, width: 240, height: 428, rx: 10, fill: "var(--bg)", stroke: "var(--line-strong)" }));
      svg.appendChild(sEl("text", { x: 24, y: 32, "class": "fam-vendor", fill: "var(--hue-blue)" }, m.macroTitle));
      svg.appendChild(sEl("text", { x: 24, y: 48, "class": "fam-sub" }, m.macroSub));

      var stN = m.stack.length;
      var boxH = stN >= 5 ? 44 : 54;
      var gapY = stN >= 5 ? 12 : 16;
      var y0 = 60;
      m.stack.forEach(function (blk, idx) {
        var by = y0 + idx * (boxH + gapY);
        var col = HUE[blk[2]] || "var(--hue-blue)";
        var block = svg;
        if (layered || flash || loop || probe || isV4 || isQ) {
          block = sEl("g", {class:"fam-node", role:"button", tabindex:0, "data-block":idx,
            "aria-label":blk[0], "aria-pressed":idx === m.currentBlock});
          function selectBlock() {
            if (probe || isV4 || isQ) {
              if (idx===1 || idx===2) pathLayer = probe ? probe.jump[idx-1] : isV4 ? (idx===1?0:2) : (idx===1?2:3);
              curStep = [0,2,2,4,5][idx];
            } else if (flash) {
              if (idx === 1 || idx === 2) flashLayer = idx === 1 ? 4 : 3;
              curStep = [0,2,2,3,5][idx];
            } else if (loop) { prelude = idx === 1; curStep = [0,0,1,3,5][idx]; }
            else if (idx === 0 || idx === stN-1) curStep = idx === 0 ? 0 : 5;
            else {
              layer = idx === 1 ? 2 : sharedModel ? (idx === 2 ? 6 : 7) : 3;
              curStep = sharedModel && idx > 1 ? 2 : 4;
            }
            render();
            svg.querySelector('[data-block="' + idx + '"]').focus({preventScroll:true});
          }
          block.onclick = selectBlock;
          block.onkeydown = function (e) {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectBlock(); }
          };
          svg.appendChild(block);
        }
        block.appendChild(sEl("rect", { x: 24, y: by, width: 216, height: boxH, rx: 6, fill: col, "fill-opacity": idx === m.currentBlock ? "0.24" : "0.10", stroke: idx === m.currentBlock ? "var(--acc)" : col, "stroke-width": idx === m.currentBlock ? 2.6 : 1 }));
        block.appendChild(sEl("text", { x: 132, y: by + (boxH >= 50 ? 22 : 18), "text-anchor": "middle", "class": "fam-box-t" }, blk[0]));
        block.appendChild(sEl("text", { x: 132, y: by + (boxH >= 50 ? 40 : 34), "text-anchor": "middle", "class": "fam-box-s" }, blk[1]));
        if (idx < stN - 1) {
          svg.appendChild(sEl("line", {
            x1: 132, y1: by + boxH, x2: 132, y2: by + boxH + gapY - 2,
            stroke: "var(--dim)", "stroke-width": "1.3", "marker-end": "url(#fex-arr-" + uid + ")"
          }));
        }
      });

      // Bottom Specs box in Left Pane
      svg.appendChild(sEl("rect", { x: 24, y: 356, width: 216, height: 70, rx: 6, fill: "var(--panel2)", stroke: "var(--line)" }));
      m.specs.forEach(function (sp, si) {
        svg.appendChild(sEl("text", { x: 34, y: 375 + si * 19, "class": si === 1 ? "fam-mono" : "fam-mono-dim", fill: si === 1 ? "var(--hue-orange)" : "" }, sp));
      });

      /* ---------- RIGHT PANE: Clickable Forward Computation Flow (x: 266..808) ---------- */
      svg.appendChild(sEl("rect", { x: 266, y: 10, width: 542, height: 428, rx: 10, fill: "var(--bg)", stroke: "var(--line-strong)" }));
      svg.appendChild(sEl("text", { x: 280, y: 32, "class": "fam-vendor", fill: "var(--hue-orange)" }, m.flowTitle || "单层完整前向计算流（点击节点追踪）"));
      svg.appendChild(sEl("text", { x: 794, y: 32, "text-anchor": "end", "class": "fam-mono-dim" }, "InfraTech 风格拓扑"));

      // Left Residual Rail (1 stream vs 4 streams)
      var railColor = m.streams > 1 ? "var(--hue-violet)" : "var(--hue-blue)";
      svg.appendChild(sEl("rect", { x: 278, y: 48, width: 36, height: 376, rx: 6, fill: railColor, "fill-opacity": "0.10", stroke: railColor, "stroke-opacity": "0.7" }));
      if (m.streams > 1) {
        [287, 293, 299, 305].forEach(function (rx) {
          svg.appendChild(sEl("line", { x1: rx, y1: 58, x2: rx, y2: 414, stroke: railColor, "stroke-width": "1.2", "stroke-opacity": "0.6" }));
        });
      } else {
        svg.appendChild(sEl("line", { x1: 296, y1: 58, x2: 296, y2: 414, stroke: railColor, "stroke-width": "1.6", "stroke-opacity": "0.7" }));
      }
      svg.appendChild(sEl("text", { x: 296, y: 236, "text-anchor": "middle", "class": "fam-mono", fill: railColor, transform: "rotate(-90 296 236)" }, m.streamLabel));

      // Skip-connection taps into Step 3 (y=234+25) and Step 5 (y=358+25)
      (m.mergeSteps || [3, 5]).forEach(function (mergeIdx) {
        var my = 48 + mergeIdx * 62 + 25;
        svg.appendChild(sEl("line", {
          x1: 314, y1: my, x2: 326, y2: my,
          stroke: railColor, "stroke-width": "1.5", "stroke-dasharray": "3,2",
          "marker-end": "url(#fex-arr-" + uid + ")"
        }));
      });

      // 6 Clickable Step Nodes
      steps.forEach(function (st, i) {
        var ny = 48 + i * 62;
        var isAct = i === curStep;
        var isPast = i < curStep;
        var g = sEl("g", {
          "class": "fam-node" + (isAct ? " is-active" : (isPast ? " is-done" : "")),
          "data-step": i, tabindex: "0", role: "button",
          "aria-label": st.t + "：" + st.s
        });

        var boxStroke = isAct ? "var(--acc)" : (isPast ? "var(--hue-green)" : "var(--line-strong)");
        var boxFill = isAct ? "var(--acc)" : "var(--panel)";
        var fillOp = isAct ? "0.14" : "1";
        g.appendChild(sEl("rect", {
          x: 328, y: ny, width: 278, height: 50, rx: 7,
          fill: boxFill, "fill-opacity": fillOp,
          stroke: boxStroke, "stroke-width": isAct ? "2.2" : "1.1"
        }));
        g.appendChild(sEl("text", {
          x: 340, y: ny + 21, "class": "fam-box-t",
          fill: isAct ? "var(--acc)" : ""
        }, st.t));
        g.appendChild(sEl("text", { x: 340, y: ny + 39, "class": "fam-box-s" }, st.s));

        // Optional Right Side-Branch (Indexer / KV / Shared Expert / Engram / MTP)
        if (st.side) {
          var sCol = HUE[st.side[2]] || "var(--hue-cyan)";
          g.appendChild(sEl("line", {
            x1: 606, y1: ny + 25, x2: 622, y2: ny + 25,
            stroke: isAct ? "var(--acc)" : sCol, "stroke-width": isAct ? "1.8" : "1.3", "stroke-dasharray": "3,2"
          }));
          g.appendChild(sEl("rect", {
            x: 624, y: ny, width: 172, height: 50, rx: 7,
            fill: sCol, "fill-opacity": isAct ? "0.22" : "0.10",
            stroke: isAct ? "var(--acc)" : sCol, "stroke-width": isAct ? "1.8" : "1.1",
            "stroke-dasharray": isAct ? "none" : "4,2"
          }));
          g.appendChild(sEl("text", { x: 710, y: ny + 21, "text-anchor": "middle", "class": "fam-mono", fill: sCol }, st.side[0]));
          g.appendChild(sEl("text", { x: 710, y: ny + 39, "text-anchor": "middle", "class": "fam-box-s" }, st.side[1]));
        } else {
          // Subtle step tensor-shape tag on right side when no side-branch
          g.appendChild(sEl("rect", {
            x: 624, y: ny + 11, width: 172, height: 28, rx: 5,
            fill: "var(--panel2)", stroke: isAct ? "var(--acc)" : "var(--line)"
          }));
          g.appendChild(sEl("text", {
            x: 710, y: ny + 29, "text-anchor": "middle", "class": "fam-mono-dim",
            fill: isAct ? "var(--acc)" : ""
          }, st.shortShape || st.shape));
        }

        // Click & keyboard handlers
        g.setAttribute("aria-pressed", isAct);
        g.addEventListener("click", function () { curStep = i; render(); svg.querySelector('[data-step="' + i + '"]').focus({preventScroll:true}); });
        g.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); curStep = i; render(); svg.querySelector('[data-step="' + i + '"]').focus({preventScroll:true}); }
        });
        svg.appendChild(g);

        // Downward flow arrow to next step
        if (i < steps.length - 1) {
          var arrActive = i === curStep - 1 || i === curStep;
          svg.appendChild(sEl("line", {
            x1: 467, y1: ny + 50, x2: 467, y2: ny + 60,
            stroke: arrActive ? "var(--acc)" : "var(--dim)",
            "stroke-width": arrActive ? "1.8" : "1.3",
            "marker-end": arrActive ? ("url(#fex-arra-" + uid + ")") : ("url(#fex-arr-" + uid + ")")
          }));
        }
      });

      // Update bottom Inspector badges & note
      if (meta) {
        meta.textContent = "";
        addBadge(meta, "张量变换: ", active.shape);
        addBadge(meta, "计算/访存特征: ", active.hw);
        addBadge(meta, "关键规格: ", active.spec, "is-warn");
      }
      if (note) note.textContent = active.note;
    }

    if (prevBtn) prevBtn.addEventListener("click", function () { if (curStep > 0) { curStep--; render(); } });
    if (nextBtn) nextBtn.addEventListener("click", function () { if (curStep < fam.models[curModel].steps.length - 1) { curStep++; render(); } });
    if (resetBtn) resetBtn.addEventListener("click", function () {
      if (probe || isV4 || isQ) { pickedBlock=0; pathLayer = initial; length = 8192; }
      if(msaLab)resetMSA();
      if(ixLab)ixReset();
      if(memoryLab){hField("ids").value="5";hField("score").value="4";}
      if(stateLab){prefixSize=4;stepNo=1;missingState=false;length=5;}
      if(isV4){length=pro?128:2052;tracePos=126;lineNo=0;lowered=false;}
      if (flash) { flashLayer = 3; tokens = 8; poolPick = 0; }
      if (loop) { gates = [0.25,0.75]; kvPick = 7; }
      curStep = 0;
      render();
    });
    render();
  });


  // Render fenced ```math blocks with self-hosted KaTeX (click-to-zoom + copy LaTeX)
  if (typeof window.katex !== "undefined") {
    var formulaBlocks = document.querySelectorAll("pre > code.language-math");
    if (formulaBlocks.length) {
      function copyTex(tex, btn) {
        var finish = function () {
          if (!btn) return;
          var old = btn.textContent;
          btn.textContent = "已复制 ✓";
          btn.classList.add("is-done");
          setTimeout(function () {
            btn.textContent = old;
            btn.classList.remove("is-done");
          }, 1400);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(tex).then(finish, function () { fallbackCopy(tex, finish); });
        } else {
          fallbackCopy(tex, finish);
        }
      }
      function fallbackCopy(text, cb) {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); } catch (e) {}
        document.body.removeChild(ta);
        cb();
      }

      var modal = null;
      var modalStage = null;
      var modalSrc = null;
      var modalCopyBtn = null;
      var currentTex = "";

      function ensureModal() {
        if (modal) return;
        modal = document.createElement("div");
        modal.className = "learn-formula-modal";
        modal.hidden = true;
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-modal", "true");
        modal.setAttribute("aria-label", "公式放大视图");

        var dialog = document.createElement("div");
        dialog.className = "learn-formula-dialog";

        var head = document.createElement("div");
        head.className = "learn-formula-dialog-head";
        var title = document.createElement("span");
        title.textContent = "公式放大视图（按 Esc 或点击空白处关闭）";
        var actions = document.createElement("div");
        actions.className = "learn-formula-dialog-actions";

        modalCopyBtn = document.createElement("button");
        modalCopyBtn.type = "button";
        modalCopyBtn.className = "learn-formula-btn";
        modalCopyBtn.textContent = "复制 LaTeX";
        modalCopyBtn.addEventListener("click", function () { copyTex(currentTex, modalCopyBtn); });

        var closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "learn-formula-btn";
        closeBtn.textContent = "关闭";
        closeBtn.addEventListener("click", closeModal);

        actions.appendChild(modalCopyBtn);
        actions.appendChild(closeBtn);
        head.appendChild(title);
        head.appendChild(actions);

        modalStage = document.createElement("div");
        modalStage.className = "learn-formula-dialog-stage";

        modalSrc = document.createElement("pre");
        modalSrc.className = "learn-formula-dialog-src";

        dialog.appendChild(head);
        dialog.appendChild(modalStage);
        dialog.appendChild(modalSrc);
        modal.appendChild(dialog);
        document.body.appendChild(modal);

        modal.addEventListener("click", function (ev) {
          if (ev.target === modal) closeModal();
        });
        document.addEventListener("keydown", function (ev) {
          if (ev.key === "Escape" && modal && !modal.hidden) closeModal();
        });
      }

      function openModal(tex) {
        ensureModal();
        currentTex = tex;
        modalStage.textContent = "";
        try {
          window.katex.render(tex, modalStage, { displayMode: true, throwOnError: false, strict: false });
        } catch (err) {
          modalStage.textContent = tex;
        }
        modalSrc.textContent = tex;
        modal.hidden = false;
      }

      function closeModal() {
        if (modal) modal.hidden = true;
      }

      formulaBlocks.forEach(function (codeEl) {
        var pre = codeEl.parentElement;
        if (!pre || pre.dataset.katexRendered) return;
        var tex = (codeEl.textContent || "").trim();
        if (!tex) return;

        var box = document.createElement("div");
        box.className = "learn-formula";
        box.setAttribute("role", "math");

        var tools = document.createElement("div");
        tools.className = "learn-formula-tools";

        var zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.className = "learn-formula-btn";
        zoomBtn.textContent = "放大";
        zoomBtn.title = "点击放大查看公式";
        zoomBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          openModal(tex);
        });

        var copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "learn-formula-btn";
        copyBtn.textContent = "复制";
        copyBtn.title = "复制 LaTeX 源码";
        copyBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          copyTex(tex, copyBtn);
        });

        tools.appendChild(zoomBtn);
        tools.appendChild(copyBtn);

        var body = document.createElement("div");
        body.className = "learn-formula-body";
        body.title = "点击放大查看";
        body.addEventListener("click", function () { openModal(tex); });

        try {
          window.katex.render(tex, body, { displayMode: true, throwOnError: false, strict: false });
          box.appendChild(tools);
          box.appendChild(body);
          pre.dataset.katexRendered = "1";
          pre.replaceWith(box);
        } catch (err) {
          // Keep original code block if KaTeX fails
        }
      });
    }
  }


  /* =========================================================================
     DeepSeek-V4.1-Flash 单层完整计算流交互图（4 流 mHC + 精确维度 + 公式下钻）
     ========================================================================= */
  (function initDsV41Topology() {
    var figs = document.querySelectorAll('[data-fam-topo="ds-v41"]');
    if (!figs.length) return;
    var NS = "http://www.w3.org/2000/svg";
    function sEl(tag, attrs, txt) {
      var el = document.createElementNS(NS, tag);
      if (attrs) {
        Object.keys(attrs).forEach(function (k) {
          if (attrs[k] !== undefined && attrs[k] !== "") el.setAttribute(k, String(attrs[k]));
        });
      }
      if (txt !== undefined) el.textContent = txt;
      return el;
    }

    var STEPS = [
      {
        id: "engram", idx: 1, title: "① Engram · 进入 Block 前逐流注入",
        badge: "仅 L1 / L14", tone: "green",
        micro: ["N-gram ID", "查表与投影", "四路门控", "广播 value 加回四路"],
        formula: "对每个位置的第 r 路，X′ᵣ = Xᵣ + gateᵣ × value。门控依赖各自残差，value 在流间广播。",
        shape: "[T,4,5120] → [T,4,5120]",
        ops: "不挂载 Engram 的层直接传递四路输入。参数放置和预取开销由后端决定。"
      },
      {
        id: "mhc_pre", idx: 2, title: "② Single-Pass mHC · 聚合四路",
        badge: "H_pre [1,4]", tone: "violet",
        micro: ["四路残差", "上层 ffn_pre", "逐位置加权求和", "RMSNorm"],
        formula: "x_in = Σᵣ pre_mixᵣ X′ᵣ。首层选第 0 路。当前 Attention 的 hc_mixes 同时生成本次 post、comb 和给 FFN 的 attn_pre。",
        shape: "[T,4,5120] × 逐位置系数 [T,4] → [T,5120]",
        ops: "四路共享一次子层计算。读出权重无需归一到和为 1。"
      },
      {
        id: "qkv_proj",
        idx: 3,
        title: "③ 低秩 Q / 共享 KV 投影与部分旋转",
        badge: "q_rank=1280 · KV_h=1 · d_h=512",
        tone: "blue",
        micro: ["RMSNorm [T, 5120]", "Q: 5120→1280→64×512（含 64 维 RoPE）", "KV: 共享 K=V [T,1,512]", "量化写入 FP4 (E2M1)"],
        formula: "Q 经 1280 维低秩投影与归一化后展开为 64 个头。每头在最后 64 维应用 RoPE。解码器的全局 KV 从 L19 输出投影得到，在 L20 建立。",
        shape: "Q: [T, 64, 512]  |  KV: [T, 1, 512]  |  512 = 448 + 64（旋转部分）",
        ops: "Q 低秩瓶口（1280）大幅削减激活显存；KV 端单头共享（K=V）叠加 FP4 E2M1 分组量化，把 1M 上下文 KV 压至 0.85 GB。"
      },
      {
        id: "csa2_attn",
        idx: 4,
        title: "④ CSA2 分层稀疏索引 + FP4 MLA 注意力计算",
        badge: "Full / Reindex / Reuse · 1M 封顶",
        tone: "cyan",
        micro: ["Indexer Top-K 选块", "按索引读 FP4 KV 页", "SRAM 片上 FP4→BF16", "Score = Q·K^T / √d → Softmax", "O_raw = P·V [T, 64, 512]"],
        formula: "解码器的 L20 生成候选块，Reindex 层在池内重新选择位置，Reuse 层沿用最近的位置表。下式只展示全局分支，局部滑窗仍然参与注意力。",
        shape: "Q: [T, 64, 512] × K_sel: [TopK, 512]^T ➔ P: [T, 64, TopK] × V_sel: [TopK, 512] ➔ O_raw: [T, 64, 512]",
        ops: "FP4 E2M1 反量化与矩阵吸收必须在 FlashMLA 寄存器/SRAM 内融合，严禁把展开后的 BF16 KV 写回 HBM。"
      },
      {
        id: "mhc_post_attn",
        idx: 5,
        title: "⑤ 分组低秩 O-Proj + mHC 双随机流形混合写回",
        badge: "o_rank=1024(8g) · Sinkhorn 4×4",
        tone: "violet",
        micro: ["O_raw [T, 64, 512]", "8 组低秩 W_o (rank=1024)", "y_attn [T, 5120]", "H_res = Sinkhorn(H̃_res) [4×4]", "x_mid = H_res·x_l + H_post·y"],
        formula: "x_mid = H_res X′ + H_post y_attn。有限轮 Sinkhorn 只让 H_res 近似双随机。",
        shape: "O_raw [T, 32768] ➔ 8 组低秩 [T, 1024] ➔ y_attn [T, 5120] ➔ 混合写回 x_mid [T, 4, 5120]",
        ops: "写回后用 attn_pre 读出 FFN 输入。是否融合由具体后端决定。"
      },
      {
        id: "moe_ffn",
        idx: 6,
        title: "⑥ mHC 聚合 + 细粒度 SwiGLU MoE + mHC 写回",
        badge: "moe_d_ff=2304 · 8B(P)/16B(D)",
        tone: "orange",
        micro: ["H_pre @ x_mid [T, 5120]", "RMSNorm → Router Top-K", "Shared + Routed SwiGLU (2304)", "加权 Combine [T, 5120]", "H_res·x_mid + H_post·y_moe"],
        formula: "y_moe = FFN_shared(u) + Σ_{i∈TopK} w_i · (W_down(SiLU(u·W_gate) ⊙ (u·W_up)))，最终经第二轮 mHC（H_res + H_post）写回 4 路残差输出 x_{l+1}。",
        shape: "u: [T, 5120] ➔ 专家隐层 [T_e, 2304] ➔ y_moe: [T, 5120] ➔ 层输出 x_{l+1}: [T, 4, 5120]",
        ops: "Encoder 层激活 8B 轻量专家、Decoder 层激活 16B 强专家；通过 FP8 Grouped GEMM 与多卡 EP All-to-All 计算通信重叠执行。"
      }
    ];

    figs.forEach(function (fig, figIdx) {
      var svg = fig.querySelector("[data-topo-svg]");
      var drillEl = fig.querySelector("[data-topo-drill]");
      var pillEl = fig.querySelector("[data-topo-pill]");
      var prevBtn = fig.querySelector("[data-topo-prev]");
      var nextBtn = fig.querySelector("[data-topo-next]");
      var resetBtn = fig.querySelector("[data-topo-reset]");
      if (!svg || !drillEl) return;

      var curIdx = 0;
      // Released text_config, zero-based backbone only. Local SWA exists on all layers.
      var macro = document.querySelector('[data-fam-macro="ds-v41"]');
      if (macro) {
        var map = macro.querySelector("svg");
        var sources = [2,8,14,20], indices = sources.concat([24,28,32,36]);
        var cells = [];
        var explorer = el("section","attn-path");
        var picks = el("div","attn-options");
        var chosen = el("strong","");
        var readout = el("div","");
        var deep = el("button","");
        var jumpTo = 3;
        deep.type = "button";
        readout.setAttribute("aria-live","polite");
        var dial = document.createElement("input");
        dial.type = "range";
        dial.min = 0; dial.max = 39;
        dial.setAttribute("aria-label","选择 CED 主干层，从 L0 起");
        function mode(n) {
          return n<2 ? "SWA" : sources.includes(n) ? "Full" : indices.includes(n) ? "Reidx" : "Reuse";
        }
        function select(n) {
          var kind = mode(n);
          var kv = sources.filter(function (v) { return v<=n; }).pop();
          var ix = indices.filter(function (v) { return v<=n; }).pop();
          var memory = n===1 || n===14;
          var label = "L"+n+" · "+(n<20?"因果编码器":"解码器")+" · "+(kind==="Reidx"?"Reindex":kind)+(memory?" + Engram":"");
          chosen.textContent = label;
          dial.value = n;
          dial.setAttribute("aria-valuetext",label);
          cells.forEach(function (c,i) {c.setAttribute("aria-pressed",i===n);});
          picks.querySelectorAll("button").forEach(function (b) { b.setAttribute("aria-pressed",b.textContent==="L"+n); });
          var why = n<2 ? "本层只读局部滑窗。" : n===20 ? "用 L19 的编码器输出投影全局 KV，选出候选块与首份解码器索引。" :
            kind==="Full" ? "本层生成新的压缩 KV、索引键与位置表。" :
            kind==="Reidx" ? "在 L20 选出的候选块内重新筛选位置，沿用共享的全局 KV。" :
            "沿用 L"+ix+" 选出的位置，用本层查询重新计算注意力。";
          readout.textContent = (n<2 ? "" : "全局 KV 来自 L"+kv+" · 位置表来自 L"+ix+"。") + why +
            (memory ? " 这里还按相邻 Token 组合查 Engram 记忆表，在聚合前门控写回四路。" : n===19 ? " 此层的输出供 L20 建立共享 KV。" : "");
          jumpTo = memory ? 0 : n===19 || n===20 ? 2 : n<2 ? 1 : 3;
          deep.textContent = "查看单层示意 · " + ["Engram 查表","mHC 聚合","投影","稀疏注意力"][jumpTo] + " ↓";
        }
        [1,14,19,20,24,25].forEach(function(n) {
          var btn=el("button","","L"+n);
          btn.type="button";
          btn.onclick=function(){select(n);};
          picks.appendChild(btn);
        });
        picks.appendChild(dial);
        dial.oninput=function(){select(Number(dial.value));};
        deep.onclick=function(){
          curIdx=jumpTo; renderSvg(); renderDrill();
          drillEl.tabIndex=-1;
          drillEl.focus({preventScroll:true});
          drillEl.scrollIntoView({block:"center"});
        };
        var links=el("div","fam-bridge");
        [["/learn/inference/deepseek-v4","回看 · V4 压缩注意力"],["/learn/inference/kv-memory-management","KV 管理"],["https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/blob/main/config.json","官方配置 ↗"]].forEach(function(a){
          var link=el("a","",a[1]); link.href=a[0]; links.appendChild(link);
        });
        explorer.append(chosen,picks,readout,deep,links);
        macro.insertBefore(explorer,map);
        map.setAttribute("role","group");
        map.setAttribute("aria-label","40 层 CED 结构，可选择任一层查看 KV 与索引来源");
        map.querySelectorAll("text").forEach(function (t) {
          if (t.textContent.startsWith("排布规律")) t.textContent="每层都有局部滑窗。L0、L1 仅用滑窗；L2、L8、L14 更新编码器压缩 KV 和索引，L1 与 L14 接入 Engram。";
          if (t.textContent.startsWith("Decoder 以")) t.textContent="L20 投影共享 KV 并选择候选块。L24、L28、L32、L36 在候选块内重选，其余解码层复用最近的位置表。";
          if (t.textContent.startsWith("Full：")) t.textContent="Full：生成 KV 与索引";
          if (t.textContent.startsWith("Reuse：")) t.textContent="Reuse：沿用位置表";
        });
        map.querySelectorAll('rect[width="36"][height="46"]').forEach(function(rect) {
          var tag=rect.nextElementSibling;
          if (!tag || !/^L\d+$/.test(tag.textContent)) return;
          var n=Number(tag.textContent.slice(1)), kind=mode(n);
          var col="var(--hue-"+({SWA:"cyan",Full:"violet",Reidx:"orange",Reuse:"blue"})[kind]+")";
          var subtitle=tag.nextElementSibling;
          subtitle.textContent=kind;
          subtitle.setAttribute("fill",col);
          rect.setAttribute("stroke",col); rect.setAttribute("fill",col);
          var g=sEl("g",{role:"button",tabindex:0,"data-ced":n,"aria-label":"L"+n+" "+kind});
          rect.before(g);
          var foot=subtitle.nextElementSibling;
          g.append(rect,tag,subtitle);
          if(foot && foot.tagName==="text" && ["194","344"].includes(foot.getAttribute("y"))) g.appendChild(foot);
          g.onclick=function(){select(n);};
          g.onkeydown=function(e){if(e.key==="Enter"||e.key===" "){e.preventDefault();select(n);}};
          cells[n]=g;
        });
        select(20);
      }


      function renderDrill() {
        var m = STEPS[curIdx];
        svg.setAttribute("role","group");
        if (pillEl) pillEl.textContent = "步骤 " + (curIdx + 1) + " / " + STEPS.length + " · " + m.title;
        if (prevBtn) prevBtn.disabled = curIdx === 0;
        if (nextBtn) nextBtn.disabled = curIdx === STEPS.length - 1;

        drillEl.textContent = "";
        var hd = document.createElement("div");
        hd.className = "learn-topo-drill-hd";
        var tt = document.createElement("div");
        tt.className = "learn-topo-drill-title";
        tt.textContent = m.title;
        var bd = document.createElement("span");
        bd.className = "learn-topo-badge is-" + m.tone;
        bd.textContent = m.badge;
        hd.appendChild(tt);
        hd.appendChild(bd);
        drillEl.appendChild(hd);

        var micro = document.createElement("div");
        micro.className = "learn-topo-micro";
        m.micro.forEach(function (st, i) {
          var sp = document.createElement("span");
          sp.className = "learn-topo-micro-step";
          sp.textContent = st;
          micro.appendChild(sp);
          if (i < m.micro.length - 1) {
            var ar = document.createElement("span");
            ar.className = "learn-topo-micro-arr";
            ar.textContent = "→";
            micro.appendChild(ar);
          }
        });
        drillEl.appendChild(micro);

        var grid = document.createElement("div");
        grid.className = "learn-topo-grid";
        [
          ["核心运算逻辑与公式", m.formula],
          ["张量维度变化（config.json）", m.shape],
          ["硬件访存与算子融合", m.ops]
        ].forEach(function (pair) {
          var cell = document.createElement("div");
          cell.className = "learn-topo-cell";
          var k = document.createElement("div");
          k.className = "learn-topo-cell-k";
          k.textContent = pair[0];
          var v = document.createElement("div");
          v.textContent = pair[1];
          cell.appendChild(k);
          cell.appendChild(v);
          grid.appendChild(cell);
        });
        drillEl.appendChild(grid);
      }

      function renderSvg() {
        var uid = "dsv41l-" + figIdx;
        svg.textContent = "";
        var defs = sEl("defs");
        [
          ["arr-dim-" + uid, "var(--dim)"],
          ["arr-acc-" + uid, "var(--acc)"],
          ["arr-violet-" + uid, "var(--hue-violet)"],
          ["arr-blue-" + uid, "var(--hue-blue)"],
          ["arr-cyan-" + uid, "var(--hue-cyan)"],
          ["arr-green-" + uid, "var(--hue-green)"],
          ["arr-orange-" + uid, "var(--hue-orange)"]
        ].forEach(function (pair) {
          var mk = sEl("marker", { id: pair[0], viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" });
          mk.appendChild(sEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: pair[1] }));
          defs.appendChild(mk);
        });
        svg.appendChild(defs);

        svg.appendChild(sEl("rect", { x: 6, y: 6, width: 848, height: 508, rx: 10, fill: "var(--bg)", stroke: "var(--line)" }));

        // ---- LEFT RAIL: 4-Stream Single-Pass mHC Residual Highway (x: 20..188) ----
        svg.appendChild(sEl("rect", { x: 18, y: 18, width: 170, height: 484, rx: 9, fill: "var(--hue-violet)", "fill-opacity": "0.06", stroke: "var(--hue-violet)", "stroke-opacity": "0.7" }));
        svg.appendChild(sEl("text", { x: 103, y: 37, "text-anchor": "middle", "class": "topo-title", fill: "var(--hue-violet)" }, "4 路 mHC 残差高速轨"));
        svg.appendChild(sEl("text", { x: 103, y: 52, "text-anchor": "middle", "class": "topo-mono" }, "x_l : [T, 4, 5120]"));

        // Draw 4 parallel stream lines running top to bottom
        [52, 86, 120, 154].forEach(function (sx, si) {
          svg.appendChild(sEl("line", { x1: sx, y1: 64, x2: sx, y2: 472, stroke: "var(--hue-violet)", "stroke-width": "1.6", "stroke-opacity": "0.55" }));
          svg.appendChild(sEl("text", { x: sx, y: 488, "text-anchor": "middle", "class": "topo-tag", fill: "var(--hue-violet)" }, "S" + si));
        });

        // Draw Sinkhorn H_res (4x4) mixing nodes right on the 4-stream rail!
        // Mix 1 (after Attention, y=296)
        var mix1Sel = curIdx === 4;
        svg.appendChild(sEl("rect", {
          x: 32, y: 292, width: 142, height: 48, rx: 6,
          fill: "var(--bg)", stroke: mix1Sel ? "var(--acc)" : "var(--hue-violet)",
          "stroke-width": mix1Sel ? "2.4" : "1.4"
        }));
        svg.appendChild(sEl("text", { x: 103, y: 310, "text-anchor": "middle", "class": "topo-tag", fill: "var(--hue-violet)" }, "H_res (4×4 Sinkhorn)"));
        svg.appendChild(sEl("text", { x: 103, y: 327, "text-anchor": "middle", "class": "topo-mono" }, "H_res·x_l + H_post·y"));

        // Mix 2 (after MoE, y=412)
        var mix2Sel = curIdx === 5;
        svg.appendChild(sEl("rect", {
          x: 32, y: 408, width: 142, height: 48, rx: 6,
          fill: "var(--bg)", stroke: mix2Sel ? "var(--acc)" : "var(--hue-orange)",
          "stroke-width": mix2Sel ? "2.4" : "1.4"
        }));
        svg.appendChild(sEl("text", { x: 103, y: 426, "text-anchor": "middle", "class": "topo-tag", fill: "var(--hue-orange)" }, "H_res (4×4) + 写回"));
        svg.appendChild(sEl("text", { x: 103, y: 443, "text-anchor": "middle", "class": "topo-mono" }, "→ x_{l+1} [T, 4, 5120]"));

        // Helper for clickable computation nodes in the right area (x: 210..840)
        function drawNode(stepIdx, x, y, w, h, colVar, title, line1, line2, pill) {
          var sel = curIdx === stepIdx;
          var g = sEl("g", {
            "class": "topo-node",
            tabindex: "0",
            role: "button",
            "aria-label": title + "（点击查看公式与张量维度）"
          });
          g.appendChild(sEl("rect", {
            "class": "topo-box",
            x: x, y: y, width: w, height: h, rx: 8,
            fill: colVar,
            "fill-opacity": sel ? "0.20" : "0.09",
            stroke: sel ? "var(--acc)" : colVar,
            "stroke-width": sel ? "2.5" : "1.3"
          }));
          if (pill) {
            var pw = Math.max(78, pill.length * 6.8 + 16);
            g.appendChild(sEl("rect", { x: x + w - pw - 8, y: y + 8, width: pw, height: 18, rx: 9, fill: "var(--panel)", stroke: colVar, "stroke-opacity": "0.75" }));
            g.appendChild(sEl("text", { x: x + w - pw / 2 - 8, y: y + 20.5, "text-anchor": "middle", "class": "topo-tag", fill: colVar }, pill));
          }
          g.appendChild(sEl("text", { x: x + 14, y: y + 23, "class": "topo-title" }, title));
          if (line1) g.appendChild(sEl("text", { x: x + 14, y: y + 42, "class": "topo-mono" }, line1));
          if (line2) g.appendChild(sEl("text", { x: x + 14, y: y + 58, "class": "topo-sub" }, line2));
          g.addEventListener("click", function () { curIdx = stepIdx; renderSvg(); renderDrill(); });
          g.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); curIdx = stepIdx; renderSvg(); renderDrill(); svg.querySelectorAll(".topo-node")[stepIdx].focus({preventScroll:true}); }
          });
          svg.appendChild(g);
        }

        // Engram precedes Block.forward.
        svg.appendChild(sEl("path",{d:"M188 54H214 M504 54H530",stroke:"var(--hue-green)","stroke-width":2,"marker-end":"url(#arr-violet-"+uid+")"}));
        drawNode(0,218,18,286,72,"var(--hue-green)","① Engram · 可选","逐流 gate × 共享 value","写回 [T,4,5120]，其余层跳过","L1 / L14");
        drawNode(1,534,18,308,72,"var(--hue-violet)","② mHC 聚合","pre_mix × 四路残差 → RMSNorm","输出 [T,5120]","4 → 1");

        // Wire down from Row 1 -> Row 2 (③ Q/KV Proj)
        svg.appendChild(sEl("path", {
          d: "M 688 90 L 688 106 L 370 106 L 370 122",
          fill: "none", stroke: "var(--hue-blue)", "stroke-width": "1.8",
          "marker-end": "url(#arr-blue-" + uid + ")"
        }));
        svg.appendChild(sEl("text", { x: 528, y: 102, "text-anchor": "middle", "class": "topo-mono", fill: "var(--hue-blue)" }, "RMSNorm(x') : [T, 5120]"));

        // ---- ROW 2 (y: 126..202): ③ Low-Rank Q / Shared KV Projection ----
        drawNode(
          2, 218, 126, 624, 74, "var(--hue-blue)",
          "③ 低秩 Q 投影 + 共享 KV + 部分旋转",
          "Q 路: [T,5120] → W_dq [T,1280] → W_uq [T, 64, 512] （含 RoPE）",
          "KV 路: 单头共享 [T, 1, 512]，其中末 64 维应用 RoPE",
          "q_rank=1280 · KV_h=1"
        );

        // Wire down from ③ -> ④ CSA2 + FP4 MLA
        svg.appendChild(sEl("line", { x1: 530, y1: 200, x2: 530, y2: 224, stroke: "var(--hue-cyan)", "stroke-width": "2", "marker-end": "url(#arr-cyan-" + uid + ")" }));
        svg.appendChild(sEl("text", { x: 540, y: 216, "class": "topo-mono", fill: "var(--hue-cyan)" }, "Q:[T,64,512]（含 RoPE）+ FP4 KV 页"));

        // ---- ROW 3 (y: 228..302): ④ CSA2 Hierarchical Indexer + FP4 MLA ----
        drawNode(
          3, 218, 228, 624, 74, "var(--hue-cyan)",
          "④ CSA2 分层稀疏索引 + FP4 片上反量化 MLA 精算",
          "Indexer 选 Top-K 页 (Full→Reindex→Reuse) → SRAM 片上 FP4→BF16 反量化",
          "Softmax(Q·K_sel^T / √d) · V_sel  ➔  输出多头 O_raw : [T, 64, 512] (= 32,768 维)",
          "1M 算力封顶"
        );

        // Wire down from ④ -> ⑤ O-Proj + mHC Post
        svg.appendChild(sEl("line", { x1: 530, y1: 302, x2: 530, y2: 324, stroke: "var(--hue-violet)", "stroke-width": "2", "marker-end": "url(#arr-violet-" + uid + ")" }));
        svg.appendChild(sEl("text", { x: 540, y: 317, "class": "topo-mono", fill: "var(--hue-violet)" }, "O_raw : [T, 64, 512]"));

        // ---- ROW 4 (y: 328..396): ⑤ Grouped Low-Rank O-Proj + mHC Writeback ----
        drawNode(
          4, 218, 328, 624, 68, "var(--hue-violet)",
          "⑤ 分组低秩 O-Proj + mHC 流形混合写回",
          "O_raw [T,32768] → 8 组低秩 (o_rank=1024) → y_attn [T,5120] → H_post (4×1)",
          "与左轨 H_res (4×4 Sinkhorn)·x_l 汇合，输出中段 4 路残差态 x_mid : [T, 4, 5120]",
          "o_rank=1024 (8g)"
        );
        // Arrow from ⑤ back into Left Rail Mix 1!
        svg.appendChild(sEl("path", {
          d: "M 218 358 L 196 358 L 196 316 L 178 316",
          fill: "none", stroke: "var(--hue-violet)", "stroke-width": "2",
          "marker-end": "url(#arr-violet-" + uid + ")"
        }));

        // Arrow from Left Rail (x_mid) into ⑥ MoE FFN
        svg.appendChild(sEl("line", { x1: 188, y1: 422, x2: 214, y2: 422, stroke: "var(--hue-orange)", "stroke-width": "2", "marker-end": "url(#arr-orange-" + uid + ")" }));

        // ---- ROW 5 (y: 414..496): ⑥ mHC Pre + SwiGLU MoE + mHC Writeback ----
        drawNode(
          5, 218, 412, 624, 84, "var(--hue-orange)",
          "⑥ mHC 聚合 + 细粒度 SwiGLU MoE + 第二轮 mHC 写回",
          "H_pre·x_mid → RMSNorm [T,5120] → Router Top-K + Shared + Routed SwiGLU (d_ff=2304)",
          "加权 Combine → y_moe [T,5120] → 回写左轨 H_res·x_mid + H_post·y_moe → x_{l+1} [T,4,5120]",
          "8B(P) / 16B(D)"
        );
        // Arrow from ⑥ back into Left Rail Mix 2!
        svg.appendChild(sEl("path", {
          d: "M 218 468 L 196 468 L 196 440 L 178 440",
          fill: "none", stroke: "var(--hue-orange)", "stroke-width": "2",
          "marker-end": "url(#arr-orange-" + uid + ")"
        }));
      }

      if (prevBtn) prevBtn.addEventListener("click", function () { if (curIdx > 0) { curIdx--; renderSvg(); renderDrill(); } });
      if (nextBtn) nextBtn.addEventListener("click", function () { if (curIdx < STEPS.length - 1) { curIdx++; renderSvg(); renderDrill(); } });
      if (resetBtn) resetBtn.addEventListener("click", function () { curIdx = 0; renderSvg(); renderDrill(); });

      renderSvg();
      renderDrill();
    });
  })();

  /* =========================================================================
     DeepSeek-V4.1-Flash 上下文长度与显存/算力账本模拟器（32K–1M）
     ========================================================================= */
  (function initDsV41Budget() {
    var figs = document.querySelectorAll('[data-fam-budget="ds-v41"]');
    if (!figs.length) return;
    var NS = "http://www.w3.org/2000/svg";
    function sEl(tag, attrs, txt) {
      var el = document.createElementNS(NS, tag);
      if (attrs) {
        Object.keys(attrs).forEach(function (k) {
          if (attrs[k] !== undefined && attrs[k] !== "") el.setAttribute(k, String(attrs[k]));
        });
      }
      if (txt !== undefined) el.textContent = txt;
      return el;
    }

    function fmtGB(gb) {
      if (gb >= 1024) return (gb / 1024).toFixed(2) + " TB";
      if (gb >= 100) return gb.toFixed(0) + " GB";
      if (gb >= 10) return gb.toFixed(1) + " GB";
      return gb.toFixed(2) + " GB";
    }
    function fmtCtx(k) {
      return k >= 1024 ? "1M (1,024K)" : k + "K";
    }

    figs.forEach(function (fig) {
      var svg = fig.querySelector("[data-budget-svg]");
      var noteEl = fig.querySelector("[data-budget-note]");
      var slider = fig.querySelector("[data-budget-ctx-slider]");
      var ctxValEl = fig.querySelector("[data-budget-ctx-val]");
      var ctxBtns = fig.querySelectorAll("[data-budget-ctx]");
      var bBtns = fig.querySelectorAll("[data-budget-b]");
      if (!svg) return;

      var ctxK = 1024;
      var batchB = 16;
      var outTok = 512;

      function syncBtns() {
        if (slider) slider.value = String(ctxK);
        if (ctxValEl) ctxValEl.textContent = fmtCtx(ctxK);
        ctxBtns.forEach(function (btn) {
          btn.classList.toggle("is-active", Number(btn.getAttribute("data-budget-ctx")) === ctxK);
        });
        bBtns.forEach(function (btn) {
          btn.classList.toggle("is-active", Number(btn.getAttribute("data-budget-b")) === batchB);
        });
      }

      function render() {
        syncBtns();
        var tokens = ctxK * 1024;
        // Bytes per token across full model
        var gqaGB = (tokens * batchB * 327680) / (1024 * 1024 * 1024); // ~320 KB/tok (70B BF16 GQA)
        var mlaGB = (tokens * batchB * 71680) / (1024 * 1024 * 1024);  // ~70 KB/tok (V3 BF16 MLA)
        var v41GB = (tokens * batchB * 890) / (1024 * 1024 * 1024);    // ~890 B/tok (V4.1-Flash CED+FP4)

        // Active parameter-tokens (in B-param * K-tokens) for heavy-input Agent (input=ctxK*1024, output=512)
        var symAct = (tokens * 37 + outTok * 37) / 1e6; // relative unit (T-param-tokens)
        var v41PrefillAct = (tokens * 8) / 1e6;
        var v41DecodeAct = (outTok * 16) / 1e6;
        var v41Act = v41PrefillAct + v41DecodeAct;
        var speedup = symAct / v41Act;

        svg.textContent = "";
        svg.appendChild(sEl("rect", { x: 6, y: 6, width: 848, height: 320, rx: 10, fill: "var(--bg)", stroke: "var(--line)" }));

        // ---- TOP PANEL: KV Cache HBM Footprint Comparison (Log scale bar for readability) ----
        svg.appendChild(sEl("rect", { x: 18, y: 16, width: 824, height: 152, rx: 8, fill: "var(--panel)", "fill-opacity": "0.35", stroke: "var(--line-strong)" }));
        svg.appendChild(sEl("text", { x: 32, y: 37, "class": "fam-vendor", fill: "var(--hue-cyan)" }, "1. KV Cache 显存占用实算（" + fmtCtx(ctxK) + " × B=" + batchB + "，对数比例尺）"));
        svg.appendChild(sEl("text", { x: 828, y: 37, "text-anchor": "end", "class": "fam-mono-dim" }, "较传统 GQA 压缩 ~368× · 较前代 MLA 压缩 ~80×"));

        var barX = 256;
        var maxBarW = 396;
        var logMax = Math.log10(Math.max(gqaGB, 100) + 1);
        function barW(gb) {
          var v = Math.log10(gb + 1) / logMax;
          return Math.max(10, Math.min(maxBarW, Math.round(v * maxBarW)));
        }
        // 80GB single-GPU reference line
        var refX = barX + barW(80);
        svg.appendChild(sEl("line", { x1: refX, y1: 48, x2: refX, y2: 156, stroke: "var(--hue-red)", "stroke-width": "1.2", "stroke-dasharray": "3,3" }));
        svg.appendChild(sEl("text", { x: refX + 4, y: 58, "class": "fam-mono-dim", fill: "var(--hue-red)" }, "80GB 单卡线"));

        var kvRows = [
          { lbl: "传统 GQA (BF16 · ~320KB/tok)", gb: gqaGB, col: "var(--hue-red)", tag: "远超单机显存" },
          { lbl: "前代 MLA (BF16 · ~70KB/tok)", gb: mlaGB, col: "var(--hue-orange)", tag: "需跨机大池" },
          { lbl: "V4.1-Flash (FP4 · 890B/tok)", gb: v41GB, col: "var(--hue-cyan)", tag: v41GB <= 80 ? "单卡 80G 可装" : "8 卡轻松容纳" }
        ];
        kvRows.forEach(function (r, idx) {
          var ry = 66 + idx * 32;
          var w = barW(r.gb);
          svg.appendChild(sEl("text", { x: 32, y: ry + 14, "class": idx === 2 ? "fam-model" : "fam-mono-dim" }, r.lbl));
          svg.appendChild(sEl("rect", { x: barX, y: ry, width: maxBarW, height: 19, rx: 4, fill: "var(--bg)", stroke: "var(--line)" }));
          svg.appendChild(sEl("rect", { x: barX, y: ry, width: w, height: 19, rx: 4, fill: r.col, "fill-opacity": idx === 2 ? "0.85" : "0.42" }));
          svg.appendChild(sEl("text", { x: barX + maxBarW + 12, y: ry + 13.5, "class": "fam-mono", fill: r.col }, fmtGB(r.gb) + " · " + r.tag));
        });

        // ---- BOTTOM LEFT: Asymmetric Prefill/Decode Compute Savings ----
        svg.appendChild(sEl("rect", { x: 18, y: 178, width: 404, height: 136, rx: 8, fill: "var(--panel)", "fill-opacity": "0.35", stroke: "var(--line-strong)" }));
        svg.appendChild(sEl("text", { x: 32, y: 199, "class": "fam-vendor", fill: "var(--hue-blue)" }, "2. 重输入 Agent 激活计算量（输出 512 tok）"));
        var cBarW = 240;
        var v41W = Math.max(14, Math.round((v41Act / symAct) * cBarW));

        svg.appendChild(sEl("text", { x: 32, y: 226, "class": "fam-mono-dim" }, "对称 37B 激活（Prefill/Decode 同 37B）"));
        svg.appendChild(sEl("rect", { x: 32, y: 233, width: cBarW, height: 18, rx: 4, fill: "var(--hue-orange)", "fill-opacity": "0.45" }));
        svg.appendChild(sEl("text", { x: 32 + cBarW + 10, y: 246, "class": "fam-mono" }, "100% 基准"));

        svg.appendChild(sEl("text", { x: 32, y: 272, "class": "fam-model" }, "V4.1-Flash（Prefill 8B / Decode 16B）"));
        svg.appendChild(sEl("rect", { x: 32, y: 279, width: cBarW, height: 18, rx: 4, fill: "var(--bg)", stroke: "var(--line)" }));
        svg.appendChild(sEl("rect", { x: 32, y: 279, width: v41W, height: 18, rx: 4, fill: "var(--hue-blue)", "fill-opacity": "0.85" }));
        svg.appendChild(sEl("text", { x: 32 + cBarW + 10, y: 292, "class": "fam-mono", fill: "var(--hue-blue)" }, "仅占 " + (100 / speedup).toFixed(1) + "%（省 " + speedup.toFixed(1) + "×）"));

        // ---- BOTTOM RIGHT: Weight Residency Split (HBM vs Host DRAM) ----
        svg.appendChild(sEl("rect", { x: 434, y: 178, width: 408, height: 136, rx: 8, fill: "var(--panel)", "fill-opacity": "0.35", stroke: "var(--line-strong)" }));
        svg.appendChild(sEl("text", { x: 448, y: 199, "class": "fam-vendor", fill: "var(--hue-green)" }, "3. 748B 总参数分层驻留（HBM vs DRAM）"));

        var totW = 376;
        var hbmW = Math.round(totW * (552 / 748));
        var dramW = totW - hbmW;
        svg.appendChild(sEl("rect", { x: 448, y: 222, width: hbmW, height: 28, rx: 5, fill: "var(--hue-blue)", "fill-opacity": "0.25", stroke: "var(--hue-blue)" }));
        svg.appendChild(sEl("text", { x: 448 + hbmW / 2, y: 240, "text-anchor": "middle", "class": "fam-mono" }, "552B 主干 · FP8 ≈ 552GB (HBM)"));

        svg.appendChild(sEl("rect", { x: 448 + hbmW + 4, y: 222, width: dramW - 4, height: 28, rx: 5, fill: "var(--hue-green)", "fill-opacity": "0.25", stroke: "var(--hue-green)", "stroke-dasharray": "4,2" }));
        svg.appendChild(sEl("text", { x: 448 + hbmW + dramW / 2, y: 240, "text-anchor": "middle", "class": "fam-mono", fill: "var(--hue-green)" }, "196B DRAM"));

        svg.appendChild(sEl("text", { x: 448, y: 274, "class": "fam-mono-dim" }, "• 8×80G HBM (640GB) 装完 552GB 主干后剩 ~88GB KV 池"));
        svg.appendChild(sEl("text", { x: 448, y: 294, "class": "fam-mono-dim" }, "• 当前 " + fmtCtx(ctxK) + " × B=" + batchB + " KV 仅占 " + fmtGB(v41GB) + "，" + (v41GB <= 88 ? "单机 8×80G 即可跑满!" : "建议 8×96G 或 PD 分离扩容")));

        if (noteEl) {
          noteEl.textContent = "在 " + fmtCtx(ctxK) + " 上下文、B=" + batchB + " 并发下：传统 BF16 GQA 的 KV Cache 高达 " + fmtGB(gqaGB) + "，前代 BF16 MLA 为 " + fmtGB(mlaGB) + "，而 DeepSeek-V4.1-Flash 凭借 CED 投影共享与 FP4 (E2M1) 压缩仅需 " + fmtGB(v41GB) + "；同时在重输入 Agent 场景（输出 512 tok）下，8B Prefill / 16B Decode 非对称激活较 37B 对称模型节省约 " + speedup.toFixed(1) + "× 激活计算量。";
        }
      }

      if (slider) {
        slider.addEventListener("input", function () {
          ctxK = Number(slider.value) || 1024;
          render();
        });
      }
      ctxBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          ctxK = Number(btn.getAttribute("data-budget-ctx")) || 1024;
          render();
        });
      });
      bBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          batchB = Number(btn.getAttribute("data-budget-b")) || 16;
          render();
        });
      });

      render();
    });
  })();

})();

if(document.getElementById('mhc-lab')){
(()=>{
const root=document.getElementById('mhc-lab'),[m,h]=root.querySelectorAll('button'),o=root.querySelectorAll('output'),k=root.querySelector('input')
const X=[[2,0],[0,2]],mul=(a,b)=>a.map(([x,y])=>b[0].map((z,j)=>x*z+y*b[1][j])),fmt=a=>a.map(r=>'['+r.map(x=>+x.toFixed(6)).join(', ')+']').join(' ')
function show(constrained){
m.setAttribute('aria-pressed',constrained);h.setAttribute('aria-pressed',!constrained)
const R=constrained?[[.75,.25],[.25,.75]]:[[1,.5],[.5,1]],s=R[0][0]+R[0][1]
const z=mul([[.75,.25]],X),f=[[z[0][1],z[0][0]]],b=mul(R,X),d=[[1],[.5]].map(([v])=>f[0].map(x=>x*v))
root.querySelector('#mc-r').textContent='H_res = '+fmt(R)+' · 各行和与列和均为 '+s
;[z,f,b,d,b.map((r,i)=>r.map((v,j)=>v+d[i][j]))].forEach((a,i)=>o[i].textContent=fmt(a))
let a=X
for(let i=0;i<+k.value;i++)a=mul(R,a)
const ratio=(a[0][0]+a[1][0])/2
root.querySelector('#mc-k').textContent=k.value
o[5].textContent=fmt(a)+' · 第一列总和 '+(2*ratio)+' / 2 = '+ratio+' 倍'
root.querySelector('meter').value=ratio
}
m.onclick=()=>show(true);h.onclick=()=>show(false);k.oninput=()=>show(m.getAttribute('aria-pressed')==='true');show(true)
})()
}

// One logical request. Shapes omit batch and physical cache packing.
;document.querySelectorAll('.v41-wrap').forEach(fig=>{
 if(!fig.querySelector('[data-step41]'))return
 const all=s=>[...fig.querySelectorAll(s)]
 const field=k=>fig.querySelector('[data-v="'+k+'"]')
 let t=4096, step=0, ak=false
 function draw(){
   const n=ak?Math.min(140,t):t
   const last=step===5, rows=t+Number(last), blocks=Math.ceil(t/8)
   const h=r=>'['+r+',4,5120]'
   const steps=[
    ['一个 token 怎样变成四路？','Token IDs\n['+t+']','↓ Embedding ['+t+',5120] → 复制四路','Residual X\n'+h(t),'四路起点相同，初始 pre 为 [1,0,0,0]。它们属于同一个位置，不会把序列长度乘四。'],
    ['前 20 层输出了什么？','Residual X\n'+h(t),'↓ L0–19 · 每层 Attention → MoE','H '+h(t)+'\npre_mix ['+t+',4]','L1、L14 在进入 Block 前先用 Engram 更新四路，再由 mHC 聚合给子层。二合一只压缩缓存分支，传给 L20 的 H 仍有 '+t+' 行。'],
    ['共享池由什么组成？','H '+h(t)+'\npre_mix ['+t+',4]','↓ mHC → RMSNorm','X ['+t+',5120]\n↓ Wkv → Norm\nlatent ['+t+',512]','每个位置的四路先聚合成一行 X。由旋转前的 latent 生成索引键，latent 经 RoPE 写成全局 KV。两者都来自 L20 本次投影，三份 C2 没有拼进来。'],
    [ak?'为什么只重放末尾的位置？':'后 20 层怎样使用同一份历史？','L20 残差输入\n'+h(n),'↓ L20–39 · 本层 Q + SWA + 共享 KV → MoE','L39 输出\n'+h(n),'最后一个查询面对 '+blocks+' 个 8 行块，一级最多保留 '+Math.min(blocks,2048)+' 块，二级最多选 '+Math.min(t,512)+' 行。L24/28/32/36 在候选内重选，其余沿用位置。'+(ak?'D 只重放尾段，仍可读完整共享历史。':'共享位置不共享输出。切换 AK 4P4D，对照左侧行数。')],
    ['首个输出来自哪个位置？','H '+h(n)+'\n末层 pre ['+n+',4]','↓ mHC → RMSNorm → 取位置 '+(t-1)+' → LM Head','Logits [129280]\n→ 采样得到 y₀','本步只需要最后位置的词表分数。y₀ 是刚选出的 ID，还没有经过模型，右侧缓存只覆盖原输入。'],
    ['新 token 怎样走完整网？','输入 y₀ · 位置 '+t+'\nEmbedding → '+h(1),'↓ L0–39 → 聚合 → Norm → LM Head','Logits [129280]\n→ 采样得到 y₁','本步将 y₀ 写进各层滑窗和 L20 全局历史。原长度是偶数，三个 C2 分支各暂存一个未配对位置。y₁ 留到下一次输入。'+(ak?'此时由 D 执行完整主干。':'')]
   ]
   const [title,input,op,out,note]=steps[step]
   const fields={title,input,op,out,note,counter:(step+1)+' / 6',phase:(ak?(step<3?'P · ':'D · '):'Reference · ')+(last?'Decode':'Prefill'),
    swa:step?'SWA · L0–'+(step<3?'19':'39')+'\n各自最近 128 个位置':'SWA · 未写入',
    c2:step?'C2 · 各自独立\n'+[2,8,14].map(k=>'L'+k+' ['+Math.floor(t/2)+',512]').join('\n')+'\n各有索引键 ['+Math.floor(t/2)+',128]':'C2 · 未写入',
    global:step>=2?'L20 · 全局 KV\n['+rows+',512]':'L20 · 尚未投影',
    index:step>=2?'Index K\n['+rows+',128]':'Index K · 未写入',
    range:'后半层处理位置 '+(t-n)+'–'+(t-1)+' · '+n+' / '+t}
   for(const [key,value] of Object.entries(fields))field(key).textContent=value
   field('scale').hidden=step!==3
   fig.querySelector('.v41-track i').style.width=(100*n/t)+'%'
   for(const key of ['swa','c2','global','index'])field(key).classList.toggle('idle',step<(['swa','c2'].includes(key)?1:2))
   all('[data-step41]').forEach((b,i)=>{b.setAttribute('aria-current',i===step?'step':'false');b.classList.toggle('done',i<step)})
   all('[data-ak-t]').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.akT===t)))
   all('[data-path41]').forEach(b=>b.setAttribute('aria-pressed',String((b.dataset.path41==='ak')===ak)))
   all('[data-move]').forEach(b=>b.disabled=step+Number(b.dataset.move)<0||step+Number(b.dataset.move)>=steps.length)
 }
 fig.addEventListener('click',e=>{
   const b=e.target.closest('button')
   if(!b)return
   const d=b.dataset
   if(d.step41!==undefined)step=Number(d.step41)
   if(d.akT)t=Number(d.akT)
   if(d.path41)ak=d.path41==='ak'
   if(d.move)step+=Number(d.move)
   draw()
   if(b.disabled)fig.querySelector('[aria-current="step"]').focus({preventScroll:true})
 })
 draw()
})
