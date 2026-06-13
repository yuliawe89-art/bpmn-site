/* ============================================================
   Редактор схем (BPMN / IDEF0)
   Чистый JavaScript, без сторонних библиотек.
   Хранит схемы в браузере (localStorage) + экспорт в файл и PNG.
   ============================================================ */

(function () {
  "use strict";

  // ---------- Короткие помощники ----------
  const $ = (sel) => document.querySelector(sel);
  const SVGNS = "http://www.w3.org/2000/svg";
  const uid = () => "id" + Math.random().toString(36).slice(2, 9);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function el(name, attrs) {
    const node = document.createElementNS(SVGNS, name);
    if (attrs) for (const k in attrs) node.setAttribute(k, attrs[k]);
    return node;
  }

  // ---------- Ссылки на DOM ----------
  const canvas = $("#canvas");
  const viewport = $("#viewport");
  const layerLanes = $("#layer-lanes");
  const layerConnectors = $("#layer-connectors");
  const layerShapes = $("#layer-shapes");
  const layerUI = $("#layer-ui");
  const textEditor = $("#text-editor");
  const statusbar = $("#statusbar");

  // ---------- Состояние ----------
  const STORE_KEY = "diagram-docs-v1";
  let store = { docs: [], currentId: null }; // список схем
  let diagram = { shapes: [], connectors: [] }; // текущая схема
  let view = { scale: 1, tx: 40, ty: 40 };
  let selection = null; // { kind:'shape'|'connector', id }
  let mode = "select"; // 'select' | 'arrow' | 'line'
  let pendingStart = null; // для рисования стрелки
  let history = [];
  let future = [];

  // ---------- Загрузка / сохранение в браузере ----------
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) store = JSON.parse(raw);
    } catch (e) { /* игнорируем */ }

    if (!store.docs || store.docs.length === 0) {
      // Первый запуск — кладём три готовых шаблона.
      store.docs = [
        { id: uid(), name: "BPMN: процесс закупки", data: window.TEMPLATES.bpmn() },
        { id: uid(), name: "IDEF0: декомпозиция A1–A5", data: window.TEMPLATES["idef0-decomp"]() },
        { id: uid(), name: "IDEF0: контекст A0", data: window.TEMPLATES["idef0-context"]() },
      ];
      store.currentId = store.docs[0].id;
      saveStore();
    }
    if (!store.currentId || !store.docs.find((d) => d.id === store.currentId)) {
      store.currentId = store.docs[0].id;
    }
  }

  function saveStore() {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  }

  function currentDoc() {
    return store.docs.find((d) => d.id === store.currentId);
  }

  function persistCurrent() {
    const doc = currentDoc();
    if (doc) {
      doc.data = clone(diagram);
      saveStore();
    }
  }

  function setStatus(msg) {
    statusbar.textContent = msg;
  }

  // ---------- История (отмена/повтор) ----------
  function pushHistory() {
    history.push(clone(diagram));
    if (history.length > 60) history.shift();
    future = [];
  }
  function undo() {
    if (history.length === 0) return;
    future.push(clone(diagram));
    diagram = history.pop();
    selection = null;
    render();
    persistCurrent();
  }
  function redo() {
    if (future.length === 0) return;
    history.push(clone(diagram));
    diagram = future.pop();
    selection = null;
    render();
    persistCurrent();
  }
  // Вызывать ПЕРЕД изменением, затем render()+persist()
  function commit(fn) {
    pushHistory();
    fn();
    render();
    persistCurrent();
  }

  // ---------- Геометрия ----------
  function getShape(id) { return diagram.shapes.find((s) => s.id === id); }
  function shapeCenter(s) { return { x: s.x + s.w / 2, y: s.y + s.h / 2 }; }

  // Точка на границе фигуры в направлении к точке T
  function edgePoint(s, T) {
    const c = shapeCenter(s);
    const hw = s.w / 2, hh = s.h / 2;
    let dx = T.x - c.x, dy = T.y - c.y;
    if (dx === 0 && dy === 0) return c;
    let t;
    if (s.type === "circle") {
      t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
    } else if (s.type === "diamond") {
      t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    } else {
      t = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
    }
    return { x: c.x + dx * t, y: c.y + dy * t };
  }

  // Возвращает точку конца коннектора (привязка к фигуре или свободная)
  function endpointRef(end) {
    if (end.shape) {
      const s = getShape(end.shape);
      return s ? shapeCenter(s) : { x: end.x || 0, y: end.y || 0 };
    }
    return { x: end.x, y: end.y };
  }
  function resolveEnd(end, other) {
    if (end.shape) {
      const s = getShape(end.shape);
      if (s) return edgePoint(s, other);
    }
    return { x: end.x, y: end.y };
  }
  function connectorPoints(c) {
    const aRef = endpointRef(c.from);
    const bRef = endpointRef(c.to);
    const a = resolveEnd(c.from, bRef);
    const b = resolveEnd(c.to, aRef);
    return { a, b };
  }

  // ---------- Перенос текста по словам ----------
  function wrapText(text, maxWidth, fontSize) {
    const avg = fontSize * 0.56;
    const maxChars = Math.max(1, Math.floor(maxWidth / avg));
    const out = [];
    (text || "").split("\n").forEach((para) => {
      const words = para.split(/\s+/).filter(Boolean);
      if (words.length === 0) { out.push(""); return; }
      let line = "";
      words.forEach((w) => {
        const test = line ? line + " " + w : w;
        if (test.length > maxChars && line) {
          out.push(line);
          line = w;
        } else {
          line = test;
        }
      });
      if (line) out.push(line);
    });
    return out.length ? out : [""];
  }

  function renderTextInto(group, s) {
    const fontSize = s.fontSize || 13;
    const pad = s.type === "text" ? 2 : 8;
    const lines = wrapText(s.text, s.w - pad * 2, fontSize);
    const lineH = fontSize * 1.25;
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    const total = lines.length * lineH;
    const startY = cy - total / 2 + fontSize * 0.9;
    const t = el("text", {
      "text-anchor": "middle",
      "font-family": "Arial, sans-serif",
      "font-size": fontSize,
      fill: s.textColor || "#1f2430",
      "pointer-events": "none",
    });
    lines.forEach((ln, i) => {
      const tspan = el("tspan", { x: cx, y: startY + i * lineH });
      tspan.textContent = ln;
      t.appendChild(tspan);
    });
    group.appendChild(t);
  }

  // ---------- Отрисовка ----------
  function render() {
    viewport.setAttribute("transform", `translate(${view.tx},${view.ty}) scale(${view.scale})`);
    layerLanes.innerHTML = "";
    layerConnectors.innerHTML = "";
    layerShapes.innerHTML = "";
    layerUI.innerHTML = "";

    // дорожки (сзади)
    diagram.shapes.filter((s) => s.type === "lane").forEach(renderLane);
    // коннекторы
    diagram.connectors.forEach(renderConnector);
    // остальные фигуры
    diagram.shapes.filter((s) => s.type !== "lane").forEach(renderShape);

    renderSelection();
    $("#zoom-label").textContent = Math.round(view.scale * 100) + "%";
    renderDocList();
  }

  function renderLane(s) {
    const g = el("g", { "data-id": s.id, "data-kind": "shape" });
    g.style.cursor = "move";
    const labelW = 28;
    g.appendChild(el("rect", {
      x: s.x, y: s.y, width: s.w, height: s.h,
      fill: s.fill || "#ffffff", "fill-opacity": 0.4,
      stroke: s.stroke || "#888", "stroke-width": s.strokeWidth || 1,
    }));
    g.appendChild(el("rect", {
      x: s.x, y: s.y, width: labelW, height: s.h,
      fill: s.labelFill || "#eef0f3",
      stroke: s.stroke || "#888", "stroke-width": s.strokeWidth || 1,
    }));
    const cx = s.x + labelW / 2;
    const cy = s.y + s.h / 2;
    const tx = el("text", {
      x: cx, y: cy, "text-anchor": "middle",
      "font-family": "Arial, sans-serif", "font-size": s.fontSize || 13,
      fill: "#1f2430", transform: `rotate(-90 ${cx} ${cy})`, "pointer-events": "none",
    });
    tx.textContent = s.text || "";
    g.appendChild(tx);
    layerLanes.appendChild(g);
  }

  function renderShape(s) {
    const g = el("g", { "data-id": s.id, "data-kind": "shape" });
    g.style.cursor = "move";
    const fill = s.fill || "#ffffff";
    const stroke = s.stroke || "#222222";
    const sw = s.strokeWidth || 1;
    const dash = s.dash || "";

    if (s.type === "rect" || s.type === "text") {
      g.appendChild(el("rect", {
        x: s.x, y: s.y, width: s.w, height: s.h,
        // прозрачная (не "none") заливка у надписи — чтобы по ней можно было кликнуть
        fill: s.type === "text" ? "transparent" : fill,
        stroke: s.type === "text" ? "none" : stroke,
        "stroke-width": sw, "stroke-dasharray": dash,
      }));
    } else if (s.type === "round") {
      g.appendChild(el("rect", {
        x: s.x, y: s.y, width: s.w, height: s.h, rx: 14, ry: 14,
        fill, stroke, "stroke-width": sw, "stroke-dasharray": dash,
      }));
    } else if (s.type === "circle") {
      g.appendChild(el("ellipse", {
        cx: s.x + s.w / 2, cy: s.y + s.h / 2, rx: s.w / 2, ry: s.h / 2,
        fill, stroke, "stroke-width": sw, "stroke-dasharray": dash,
      }));
    } else if (s.type === "diamond") {
      const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      g.appendChild(el("polygon", {
        points: `${cx},${s.y} ${s.x + s.w},${cy} ${cx},${s.y + s.h} ${s.x},${cy}`,
        fill, stroke, "stroke-width": sw, "stroke-dasharray": dash,
      }));
    }
    renderTextInto(g, s);
    layerShapes.appendChild(g);
  }

  function renderConnector(c) {
    const { a, b } = connectorPoints(c);
    const g = el("g", { "data-id": c.id, "data-kind": "connector" });
    g.style.cursor = "pointer";
    // невидимая толстая линия для удобного клика
    g.appendChild(el("line", {
      x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      stroke: "transparent", "stroke-width": 12,
    }));
    const line = el("line", {
      x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      stroke: c.stroke || "#222", "stroke-width": c.strokeWidth || 1,
      "stroke-dasharray": c.dash || "",
    });
    if (c.type !== "line") line.setAttribute("marker-end", "url(#arrowhead)");
    g.appendChild(line);

    if (c.label) {
      const mx = (a.x + b.x) / 2 + (c.labelDx || 0);
      const my = (a.y + b.y) / 2 + (c.labelDy || 0);
      const t = el("text", {
        x: mx, y: my, "text-anchor": "middle",
        "font-family": "Arial, sans-serif", "font-size": c.fontSize || 11,
        "font-style": "italic", fill: "#444", "pointer-events": "none",
      });
      // фон под подписью для читаемости
      t.textContent = c.label;
      const bg = el("rect", { fill: "#f8f9fb", "fill-opacity": 0.85, "pointer-events": "none" });
      g.appendChild(bg);
      g.appendChild(t);
      // подгоняем фон под текст после вставки
      requestAnimationFrame(() => {
        try {
          const bb = t.getBBox();
          bg.setAttribute("x", bb.x - 2);
          bg.setAttribute("y", bb.y);
          bg.setAttribute("width", bb.width + 4);
          bg.setAttribute("height", bb.height);
        } catch (e) {}
      });
    }
    layerConnectors.appendChild(g);
  }

  // ---------- Выделение (рамка, маркеры) ----------
  function renderSelection() {
    if (!selection) return;
    if (selection.kind === "shape") {
      const s = getShape(selection.id);
      if (!s) return;
      layerUI.appendChild(el("rect", {
        x: s.x - 3, y: s.y - 3, width: s.w + 6, height: s.h + 6, class: "sel-outline",
      }));
      const corners = [
        ["nw", s.x, s.y], ["ne", s.x + s.w, s.y],
        ["se", s.x + s.w, s.y + s.h], ["sw", s.x, s.y + s.h],
      ];
      const hs = 5 / view.scale;
      corners.forEach(([pos, hx, hy]) => {
        const h = el("rect", {
          x: hx - hs, y: hy - hs, width: hs * 2, height: hs * 2,
          class: "handle", "data-handle": pos,
        });
        layerUI.appendChild(h);
      });
    } else if (selection.kind === "connector") {
      const c = diagram.connectors.find((x) => x.id === selection.id);
      if (!c) return;
      const { a, b } = connectorPoints(c);
      const r = 6 / view.scale;
      [["from", a], ["to", b]].forEach(([which, p]) => {
        layerUI.appendChild(el("circle", {
          cx: p.x, cy: p.y, r, class: "endpoint", "data-endpoint": which,
        }));
      });
    }
  }

  // ---------- Координаты экрана -> мир ----------
  function toWorld(evt) {
    const rect = canvas.getBoundingClientRect();
    const sx = evt.clientX - rect.left;
    const sy = evt.clientY - rect.top;
    return { x: (sx - view.tx) / view.scale, y: (sy - view.ty) / view.scale };
  }

  // ---------- Взаимодействие мышью ----------
  let drag = null;

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) {
      // средняя/правая кнопка — панорамирование
      if (e.button === 1 || e.button === 2) startPan(e);
      return;
    }
    const w = toWorld(e);
    const handleEl = e.target.closest("[data-handle]");
    const endpointEl = e.target.closest("[data-endpoint]");
    const node = e.target.closest("[data-id]");

    // Режим рисования стрелки/линии
    if (mode === "arrow" || mode === "line") {
      handleArrowClick(node, w);
      return;
    }

    if (handleEl && selection && selection.kind === "shape") {
      pushHistory();
      drag = { type: "resize", corner: handleEl.dataset.handle, start: w,
               orig: clone(getShape(selection.id)) };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (endpointEl && selection && selection.kind === "connector") {
      pushHistory();
      drag = { type: "endpoint", which: endpointEl.dataset.endpoint };
      layerUI.style.pointerEvents = "none"; // чтобы видеть фигуру под курсором
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    if (node) {
      const id = node.dataset.id;
      const kind = node.dataset.kind;
      selection = { kind, id };
      renderSelection();
      updateProps();
      if (kind === "shape") {
        const s = getShape(id);
        pushHistory();
        drag = { type: "move", offset: { x: w.x - s.x, y: w.y - s.y } };
        canvas.setPointerCapture(e.pointerId);
      }
      render();
      return;
    }

    // пустое место — снимаем выделение и панорамируем
    selection = null;
    updateProps();
    render();
    startPan(e);
  });

  function startPan(e) {
    drag = { type: "pan", start: { x: e.clientX, y: e.clientY }, orig: { tx: view.tx, ty: view.ty } };
    canvas.classList.add("panning");
    canvas.setPointerCapture(e.pointerId);
  }

  canvas.addEventListener("pointermove", (e) => {
    if (mode === "arrow" || mode === "line") { updateArrowPreview(toWorld(e)); }
    if (!drag) return;
    if (drag.type === "pan") {
      view.tx = drag.orig.tx + (e.clientX - drag.start.x);
      view.ty = drag.orig.ty + (e.clientY - drag.start.y);
      viewport.setAttribute("transform", `translate(${view.tx},${view.ty}) scale(${view.scale})`);
      return;
    }
    const w = toWorld(e);
    if (drag.type === "move") {
      const s = getShape(selection.id);
      s.x = Math.round(w.x - drag.offset.x);
      s.y = Math.round(w.y - drag.offset.y);
      render();
    } else if (drag.type === "resize") {
      resizeShape(getShape(selection.id), drag.corner, drag.orig, w);
      render();
    } else if (drag.type === "endpoint") {
      const c = diagram.connectors.find((x) => x.id === selection.id);
      const node = document.elementFromPoint(e.clientX, e.clientY);
      const shapeNode = node && node.closest('[data-kind="shape"]');
      if (shapeNode) {
        c[drag.which] = { shape: shapeNode.dataset.id };
      } else {
        c[drag.which] = { x: Math.round(w.x), y: Math.round(w.y) };
      }
      render();
    }
  });

  canvas.addEventListener("pointerup", (e) => {
    if (drag) {
      const wasEdit = drag.type === "move" || drag.type === "resize" || drag.type === "endpoint";
      canvas.classList.remove("panning");
      layerUI.style.pointerEvents = "";
      drag = null;
      if (wasEdit) persistCurrent();
    }
  });

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  function resizeShape(s, corner, orig, w) {
    let x = orig.x, y = orig.y, ww = orig.w, hh = orig.h;
    const right = orig.x + orig.w, bottom = orig.y + orig.h;
    if (corner.includes("e")) ww = w.x - orig.x;
    if (corner.includes("s")) hh = w.y - orig.y;
    if (corner.includes("w")) { x = w.x; ww = right - w.x; }
    if (corner.includes("n")) { y = w.y; hh = bottom - w.y; }
    s.w = Math.max(24, Math.round(ww));
    s.h = Math.max(20, Math.round(hh));
    s.x = Math.round(x);
    s.y = Math.round(y);
  }

  // ---------- Рисование стрелки/линии ----------
  let previewLine = null;
  function setMode(m) {
    mode = m;
    pendingStart = null;
    clearPreview();
    canvas.classList.toggle("adding", m !== "select");
    $("#btn-arrow").classList.toggle("active", m === "arrow");
    $("#btn-line").classList.toggle("active", m === "line");
    if (m === "select") setStatus("Готово.");
    else setStatus("Кликните по первому блоку (или по пустому месту), затем по второму.");
  }
  function handleArrowClick(node, w) {
    const end = node && node.dataset.kind === "shape"
      ? { shape: node.dataset.id }
      : { x: Math.round(w.x), y: Math.round(w.y) };
    if (!pendingStart) {
      pendingStart = end;
      setStatus("Теперь кликните по второму блоку (или точке).");
    } else {
      const c = {
        id: uid(), type: mode === "line" ? "line" : "arrow",
        from: pendingStart, to: end,
        stroke: "#222", strokeWidth: 1, fontSize: 11, label: "",
      };
      commit(() => diagram.connectors.push(c));
      selection = { kind: "connector", id: c.id };
      setMode("select");
      updateProps();
      render();
    }
  }
  function updateArrowPreview(w) {
    if (!pendingStart) return;
    clearPreview();
    const start = endpointRef(pendingStart);
    previewLine = el("line", {
      x1: start.x, y1: start.y, x2: w.x, y2: w.y,
      stroke: "#2563eb", "stroke-width": 1, "stroke-dasharray": "4 3",
    });
    layerUI.appendChild(previewLine);
  }
  function clearPreview() {
    if (previewLine && previewLine.parentNode) previewLine.parentNode.removeChild(previewLine);
    previewLine = null;
  }

  // ---------- Добавление фигур ----------
  const DEFAULTS = {
    rect:   { w: 130, h: 60, text: "Текст" },
    round:  { w: 130, h: 60, text: "Текст" },
    circle: { w: 56, h: 56, text: "" },
    diamond:{ w: 70, h: 70, text: "?" },
    text:   { w: 120, h: 24, text: "Надпись", fontSize: 13 },
    lane:   { w: 600, h: 100, text: "Роль" },
  };
  function addShape(type) {
    const d = DEFAULTS[type];
    // центр видимой области
    const rect = canvas.getBoundingClientRect();
    const cx = (rect.width / 2 - view.tx) / view.scale;
    const cy = (rect.height / 2 - view.ty) / view.scale;
    const s = Object.assign({
      id: uid(), type,
      x: Math.round(cx - d.w / 2), y: Math.round(cy - d.h / 2),
      w: d.w, h: d.h, text: d.text,
      fill: "#ffffff", stroke: "#222222", strokeWidth: 1, fontSize: d.fontSize || 13,
    }, type === "lane" ? { fill: "#ffffff", x: 40, y: Math.round(cy - d.h / 2) } : {});
    commit(() => diagram.shapes.push(s));
    selection = { kind: "shape", id: s.id };
    updateProps();
    render();
    setStatus("Добавлено. Двойной клик — изменить текст.");
  }

  // ---------- Удаление ----------
  function deleteSelected() {
    if (!selection) return;
    commit(() => {
      if (selection.kind === "shape") {
        diagram.shapes = diagram.shapes.filter((s) => s.id !== selection.id);
        // отвязываем коннекторы от удалённой фигуры (превращаем в свободные точки)
        diagram.connectors.forEach((c) => {
          ["from", "to"].forEach((k) => {
            if (c[k].shape === selection.id) {
              const s = { x: c[k].x || 0, y: c[k].y || 0 };
              c[k] = s;
            }
          });
        });
      } else {
        diagram.connectors = diagram.connectors.filter((c) => c.id !== selection.id);
      }
    });
    selection = null;
    updateProps();
  }

  // ---------- Редактирование текста по двойному клику ----------
  canvas.addEventListener("dblclick", (e) => {
    const node = e.target.closest("[data-id]");
    if (!node) return;
    if (node.dataset.kind === "shape") {
      startTextEdit(getShape(node.dataset.id));
    } else if (node.dataset.kind === "connector") {
      const c = diagram.connectors.find((x) => x.id === node.dataset.id);
      const val = prompt("Подпись стрелки:", c.label || "");
      if (val !== null) commit(() => (c.label = val));
    }
  });

  let editing = null;
  function startTextEdit(s) {
    editing = s;
    // textEditor расположен внутри .canvas-wrap, поэтому координаты — локальные для холста
    const sx = s.x * view.scale + view.tx;
    const sy = s.y * view.scale + view.ty;
    textEditor.style.left = sx + "px";
    textEditor.style.top = sy + "px";
    textEditor.style.width = Math.max(60, s.w * view.scale) + "px";
    textEditor.style.height = Math.max(24, s.h * view.scale) + "px";
    textEditor.style.fontSize = (s.fontSize || 13) * view.scale + "px";
    textEditor.value = s.text || "";
    textEditor.classList.remove("hidden");
    textEditor.focus();
    textEditor.select();
  }
  function finishTextEdit(save) {
    if (!editing) return;
    if (save) commit(() => (editing.text = textEditor.value));
    editing = null;
    textEditor.classList.add("hidden");
  }
  textEditor.addEventListener("blur", () => finishTextEdit(true));
  textEditor.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finishTextEdit(true); }
    if (e.key === "Escape") { e.preventDefault(); finishTextEdit(false); }
    e.stopPropagation();
  });

  // ---------- Панель свойств ----------
  function updateProps() {
    const empty = $("#props-empty"), body = $("#props-body");
    if (!selection) { empty.classList.remove("hidden"); body.classList.add("hidden"); return; }
    empty.classList.add("hidden"); body.classList.remove("hidden");

    if (selection.kind === "shape") {
      const s = getShape(selection.id);
      $("#field-size").classList.remove("hidden");
      $("#field-dash").classList.remove("hidden");
      $("#prop-text").value = s.text || "";
      $("#prop-fill").value = toHex(s.fill || "#ffffff");
      $("#prop-stroke").value = toHex(s.stroke || "#222222");
      $("#prop-fontsize").value = s.fontSize || 13;
      $("#prop-strokewidth").value = s.strokeWidth || 1;
      $("#prop-dash").value = s.dash || "";
      $("#prop-x").value = s.x; $("#prop-y").value = s.y;
      $("#prop-w").value = s.w; $("#prop-h").value = s.h;
    } else {
      const c = diagram.connectors.find((x) => x.id === selection.id);
      $("#field-size").classList.add("hidden");
      $("#prop-text").value = c.label || "";
      $("#prop-fill").value = "#ffffff";
      $("#prop-stroke").value = toHex(c.stroke || "#222222");
      $("#prop-fontsize").value = c.fontSize || 11;
      $("#prop-strokewidth").value = c.strokeWidth || 1;
      $("#prop-dash").value = c.dash || "";
      const m = connectorPoints(c);
      $("#prop-x").value = Math.round(m.a.x); $("#prop-y").value = Math.round(m.a.y);
    }
  }

  function toHex(c) {
    if (!c || c === "none") return "#ffffff";
    if (c[0] === "#") return c.length === 4
      ? "#" + c.slice(1).split("").map((x) => x + x).join("") : c;
    return "#ffffff";
  }

  function bindProp(id, apply) {
    const node = $("#" + id);
    // снимок состояния ДО редактирования — чтобы отмена работала корректно
    node.addEventListener("focus", () => pushHistory());
    node.addEventListener("input", () => {
      if (!selection) return;
      const target = selection.kind === "shape"
        ? getShape(selection.id)
        : diagram.connectors.find((x) => x.id === selection.id);
      if (!target) return;
      apply(target, node.value);
      render();
    });
    node.addEventListener("change", () => persistCurrent());
  }
  bindProp("prop-text", (t, v) => { if (t.label !== undefined && selection.kind === "connector") t.label = v; else t.text = v; });
  bindProp("prop-fill", (t, v) => { if (selection.kind === "shape") t.fill = v; });
  bindProp("prop-stroke", (t, v) => { t.stroke = v; });
  bindProp("prop-fontsize", (t, v) => { t.fontSize = +v; });
  bindProp("prop-strokewidth", (t, v) => { t.strokeWidth = +v; });
  bindProp("prop-dash", (t, v) => { t.dash = v; });
  bindProp("prop-x", (t, v) => { if (selection.kind === "shape") t.x = +v; });
  bindProp("prop-y", (t, v) => { if (selection.kind === "shape") t.y = +v; });
  bindProp("prop-w", (t, v) => { if (selection.kind === "shape") t.w = Math.max(24, +v); });
  bindProp("prop-h", (t, v) => { if (selection.kind === "shape") t.h = Math.max(20, +v); });

  $("#prop-front").addEventListener("click", () => reorder(1));
  $("#prop-back").addEventListener("click", () => reorder(-1));
  function reorder(dir) {
    if (!selection || selection.kind !== "shape") return;
    const arr = diagram.shapes;
    const i = arr.findIndex((s) => s.id === selection.id);
    if (i < 0) return;
    commit(() => {
      const [s] = arr.splice(i, 1);
      if (dir > 0) arr.push(s); else arr.unshift(s);
    });
  }

  // ---------- Масштаб ----------
  function setScale(newScale, centerX, centerY) {
    const rect = canvas.getBoundingClientRect();
    const cx = centerX !== undefined ? centerX : rect.width / 2;
    const cy = centerY !== undefined ? centerY : rect.height / 2;
    const wx = (cx - view.tx) / view.scale;
    const wy = (cy - view.ty) / view.scale;
    view.scale = clamp(newScale, 0.2, 4);
    view.tx = cx - wx * view.scale;
    view.ty = cy - wy * view.scale;
    render();
  }
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    setScale(view.scale * factor, e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });

  function contentBBox() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    diagram.shapes.forEach((s) => {
      minX = Math.min(minX, s.x); minY = Math.min(minY, s.y);
      maxX = Math.max(maxX, s.x + s.w); maxY = Math.max(maxY, s.y + s.h);
    });
    diagram.connectors.forEach((c) => {
      const { a, b } = connectorPoints(c);
      [a, b].forEach((p) => {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      });
    });
    if (!isFinite(minX)) return { x: 0, y: 0, w: 400, h: 300 };
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  function zoomFit() {
    const bb = contentBBox();
    const rect = canvas.getBoundingClientRect();
    const pad = 40;
    const scale = Math.min(
      (rect.width - pad * 2) / bb.w,
      (rect.height - pad * 2) / bb.h
    );
    view.scale = clamp(scale, 0.2, 2);
    view.tx = pad - bb.x * view.scale + (rect.width - pad * 2 - bb.w * view.scale) / 2;
    view.ty = pad - bb.y * view.scale + (rect.height - pad * 2 - bb.h * view.scale) / 2;
    render();
  }

  // ---------- Список схем ----------
  function renderDocList() {
    const ul = $("#doc-list");
    ul.innerHTML = "";
    store.docs.forEach((doc) => {
      const li = document.createElement("li");
      if (doc.id === store.currentId) li.classList.add("active");
      const name = document.createElement("span");
      name.className = "doc-name";
      name.textContent = doc.name;
      name.title = "Кликните, чтобы открыть. Двойной клик — переименовать.";
      li.appendChild(name);
      const del = document.createElement("button");
      del.className = "doc-del";
      del.textContent = "✕";
      del.title = "Удалить схему";
      li.appendChild(del);

      name.addEventListener("click", () => switchDoc(doc.id));
      name.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const v = prompt("Название схемы:", doc.name);
        if (v) { doc.name = v; saveStore(); renderDocList(); }
      });
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        if (store.docs.length === 1) { alert("Нельзя удалить единственную схему."); return; }
        if (confirm(`Удалить схему «${doc.name}»?`)) {
          store.docs = store.docs.filter((d) => d.id !== doc.id);
          if (store.currentId === doc.id) store.currentId = store.docs[0].id;
          saveStore();
          loadCurrentIntoEditor();
        }
      });
      ul.appendChild(li);
    });
  }
  function switchDoc(id) {
    persistCurrent();
    store.currentId = id;
    saveStore();
    loadCurrentIntoEditor();
  }
  function loadCurrentIntoEditor() {
    const doc = currentDoc();
    diagram = clone(doc.data);
    selection = null;
    history = []; future = [];
    updateProps();
    zoomFit();
    setStatus(`Открыта схема: ${doc.name}`);
  }

  function createDocFromTemplate(key) {
    const titles = {
      bpmn: "BPMN: процесс закупки",
      "idef0-decomp": "IDEF0: декомпозиция A1–A5",
      "idef0-context": "IDEF0: контекст A0",
      blank: "Новая схема",
    };
    let data;
    if (key === "blank") data = { shapes: [], connectors: [] };
    else data = window.TEMPLATES[key]();
    // уникальное имя
    let base = titles[key], name = base, n = 2;
    while (store.docs.some((d) => d.name === name)) name = `${base} (${n++})`;
    const doc = { id: uid(), name, data };
    store.docs.push(doc);
    store.currentId = doc.id;
    saveStore();
    loadCurrentIntoEditor();
  }

  // ---------- Экспорт / импорт ----------
  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  function exportJSON() {
    const doc = currentDoc();
    download((doc.name || "схема") + ".json",
      JSON.stringify({ name: doc.name, data: diagram }, null, 2),
      "application/json");
    setStatus("Файл схемы скачан.");
  }
  function importJSON(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const obj = JSON.parse(reader.result);
        const data = obj.data || obj; // поддержка обоих форматов
        if (!data.shapes) throw new Error("нет фигур");
        const name = (obj.name || file.name.replace(/\.json$/i, "")) + "";
        const doc = { id: uid(), name, data };
        store.docs.push(doc);
        store.currentId = doc.id;
        saveStore();
        loadCurrentIntoEditor();
        setStatus("Файл загружен как новая схема.");
      } catch (e) {
        alert("Не удалось прочитать файл схемы.");
      }
    };
    reader.readAsText(file);
  }

  function exportPNG() {
    const bb = contentBBox();
    const pad = 30;
    const W = Math.ceil(bb.w + pad * 2);
    const H = Math.ceil(bb.h + pad * 2);
    // строим отдельный SVG без интерфейсных слоёв
    const svg = el("svg", {
      xmlns: SVGNS, width: W, height: H, viewBox: `${bb.x - pad} ${bb.y - pad} ${W} ${H}`,
    });
    svg.appendChild(canvas.querySelector("defs").cloneNode(true));
    svg.appendChild(el("rect", { x: bb.x - pad, y: bb.y - pad, width: W, height: H, fill: "#ffffff" }));
    svg.appendChild(layerLanes.cloneNode(true));
    svg.appendChild(layerConnectors.cloneNode(true));
    svg.appendChild(layerShapes.cloneNode(true));

    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    const svgUrl = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(xml)));
    img.onload = () => {
      const scale = 2;
      const cv = document.createElement("canvas");
      cv.width = W * scale; cv.height = H * scale;
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      cv.toBlob((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = (currentDoc().name || "схема") + ".png";
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
        setStatus("Картинка PNG скачана.");
      });
    };
    img.onerror = () => alert("Не удалось создать картинку.");
    img.src = svgUrl;
  }

  // ---------- Кнопки и горячие клавиши ----------
  document.querySelectorAll("[data-add]").forEach((b) =>
    b.addEventListener("click", () => addShape(b.dataset.add)));
  $("#btn-arrow").addEventListener("click", () => setMode(mode === "arrow" ? "select" : "arrow"));
  $("#btn-line").addEventListener("click", () => setMode(mode === "line" ? "select" : "line"));
  $("#btn-delete").addEventListener("click", deleteSelected);
  $("#btn-undo").addEventListener("click", undo);
  $("#btn-redo").addEventListener("click", redo);
  $("#btn-zoom-in").addEventListener("click", () => setScale(view.scale * 1.2));
  $("#btn-zoom-out").addEventListener("click", () => setScale(view.scale / 1.2));
  $("#btn-zoom-fit").addEventListener("click", zoomFit);
  $("#btn-save").addEventListener("click", () => { persistCurrent(); setStatus("Сохранено в браузере ✓"); });
  $("#btn-export-json").addEventListener("click", exportJSON);
  $("#btn-export-png").addEventListener("click", exportPNG);
  $("#btn-import-json").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (e) => {
    if (e.target.files[0]) importJSON(e.target.files[0]);
    e.target.value = "";
  });
  document.querySelectorAll(".template-btn").forEach((b) =>
    b.addEventListener("click", () => createDocFromTemplate(b.dataset.template)));

  document.addEventListener("keydown", (e) => {
    if (editing) return;
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelected(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" ||
             (e.shiftKey && e.key.toLowerCase() === "z"))) { e.preventDefault(); redo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); persistCurrent(); setStatus("Сохранено ✓"); }
    else if (e.key === "Escape") { setMode("select"); selection = null; updateProps(); render(); }
  });

  window.addEventListener("beforeunload", persistCurrent);
  window.addEventListener("resize", () => render());

  // ---------- Запуск ----------
  loadStore();
  loadCurrentIntoEditor();
})();
