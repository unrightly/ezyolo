'use strict';

/* ------------------------------------------------------------------ state */
const S = {
  ds: null, split: 'train', filter: 'all',
  items: [], idx: -1,
  classes: [], curClass: 0,
  boxes: [], sel: -1,
  undo: [], redo: [],
  dirty: false,
  img: null, iw: 0, ih: 0,
  scale: 1, ox: 0, oy: 0,
  hidden: false,
  mode: null, drag: null,
  spaceDown: false,
  token: new URLSearchParams(location.search).get('token') || '',
};

const COLORS = i => `hsl(${(i * 67 + 12) % 360} 88% 58%)`;

/* Canvas can't inherit CSS colours, so the theme exposes the resolved values.
   Re-read on every switch; the values are cheap to fetch once per change. */
const PAL = { bg: '#08090c', handle: '#ffffff', label: '#08090b' };
function readPalette() {
  const t = window.ezyoloTheme;
  if (!t) return;
  PAL.bg = t.cssVar('--canvas-bg', '#08090c');
  PAL.handle = t.cssVar('--canvas-handle', '#ffffff');
  PAL.label = t.cssVar('--canvas-label-fg', '#08090b');
}
readPalette();
if (window.ezyoloTheme) {
  window.ezyoloTheme.onChange(() => { readPalette(); draw(); });
}
const $ = id => document.getElementById(id);
const cv = $('cv');
const ctx = cv.getContext('2d');

/* -------------------------------------------------------------------- api */
async function api(path, opts = {}) {
  const url = new URL(path, location.origin);
  if (S.token) url.searchParams.set('token', S.token);
  const r = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`${r.status} ${t.slice(0, 200)}`);
  }
  return r.json();
}

/* ------------------------------------------------------------------ utils */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const cur = () => (S.idx >= 0 ? S.items[S.idx] : null);

function statusOf(boxes, hasFile) {
  if (!hasFile) return 'empty';
  if (!boxes.length) return 'emptyfile';
  for (const b of boxes) {
    if (b.cls < 0 || b.cls >= S.classes.length ||
        b.w <= 0 || b.h <= 0 ||
        b.x < 0 || b.x > 1 || b.y < 0 || b.y > 1 ||
        b.w > 1 || b.h > 1) return 'invalid';
  }
  return 'labeled';
}

function screenToImg(px, py) {
  return { x: (px - S.ox) / S.scale, y: (py - S.oy) / S.scale };
}
function boxScreen(b) {
  return {
    x: S.ox + (b.x - b.w / 2) * S.iw * S.scale,
    y: S.oy + (b.y - b.h / 2) * S.ih * S.scale,
    w: b.w * S.iw * S.scale,
    h: b.h * S.ih * S.scale,
  };
}

/* ----------------------------------------------------------------- render */
function draw() {
  const dpr = window.devicePixelRatio || 1;
  const cw = cv.clientWidth, ch = cv.clientHeight;
  if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
    cv.width = Math.round(cw * dpr);
    cv.height = Math.round(ch * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, cw, ch);
  if (!S.img) return;

  ctx.imageSmoothingEnabled = S.scale < 2.5;
  ctx.drawImage(S.img, S.ox, S.oy, S.iw * S.scale, S.ih * S.scale);

  if (S.hidden) return;

  S.boxes.forEach((b, i) => {
    const r = boxScreen(b);
    const col = COLORS(b.cls);
    const isSel = i === S.sel;
    const isModel = b.src === 'model';
    // model predictions are dashed, hand-drawn boxes solid: you can see at a
    // glance what still needs a human look
    ctx.setLineDash(isModel ? [7, 4] : []);
    ctx.lineWidth = isSel ? 3 : 2;
    ctx.strokeStyle = col;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);
    if (isSel) {
      // NOTE: 'hsl(...)22' is not a valid colour - the assignment would be
      // ignored and the box would keep painting with the last fillStyle
      // (the canvas background), which is what made the interior go black.
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = col;
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    // label
    const base = `${b.cls} ${S.classes[b.cls] ?? '?'}`;
    const name = b.conf != null ? `${base} ${Math.round(b.conf * 100)}%` : base;
    ctx.font = '12px "Segoe UI", sans-serif';
    const tw = ctx.measureText(name).width + 8;
    ctx.fillStyle = col;
    ctx.fillRect(r.x, Math.max(r.y - 17, 0), tw, 17);
    ctx.fillStyle = PAL.label;
    ctx.fillText(name, r.x + 4, Math.max(r.y - 17, 0) + 12);

    if (isSel) {
      const pts = handlePoints(r);
      pts.forEach(p => {
        ctx.fillStyle = PAL.handle;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.rect(p.x - 4, p.y - 4, 8, 8);
        ctx.fill();
        ctx.stroke();
      });
    }
  });

  $('zoomTag').textContent = `${Math.round(S.scale * 100)}%`;
}

function handlePoints(r) {
  const { x, y, w, h } = r;
  return [
    { x, y }, { x: x + w / 2, y }, { x: x + w, y },
    { x: x + w, y: y + h / 2 }, { x: x + w, y: y + h },
    { x: x + w / 2, y: y + h }, { x, y: y + h }, { x, y: y + h / 2 },
  ];
}

function fitView() {
  if (!S.img) return;
  const cw = cv.clientWidth, ch = cv.clientHeight;
  S.scale = Math.min(cw / S.iw, ch / S.ih) * 0.96;
  S.ox = (cw - S.iw * S.scale) / 2;
  S.oy = (ch - S.ih * S.scale) / 2;
}

/* ------------------------------------------------------------------- data */
async function loadState() {
  const st = await api('/api/state');
  const sel = $('dsSelect');
  sel.innerHTML = '';
  if (!st.datasets.length) {
    $('listMeta').textContent = '没有数据集，请先在 datasets/ 下建一个';
    return;
  }
  st.datasets.forEach(d => {
    const o = document.createElement('option');
    o.value = d.name;
    o.textContent = `${d.name} (${d.images} 图 / ${d.nc} 类)`;
    sel.appendChild(o);
  });
  if (S.ds && st.datasets.some(d => d.name === S.ds)) sel.value = S.ds;
  S.ds = sel.value;

  if (st.machine && st.machine.gpu_name) {
    const gb = st.machine.vram_gb ? ` ${st.machine.vram_gb}G` : '';
    $('machineTag').textContent = `GPU: ${st.machine.gpu_name}${gb}`;
  }
  await loadImages();
}

async function loadImages() {
  if (!S.ds) return;
  const q = new URLSearchParams({
    ds: S.ds, split: S.split, filter: S.filter,
  });
  const r = await api('/api/images?' + q);
  S.items = r.items;
  S.classes = r.classes;
  // split selector
  const ss = $('splitSelect');
  const prev = S.split;
  ss.innerHTML = '';
  r.splits.forEach(sp => {
    const o = document.createElement('option');
    o.value = sp;
    o.textContent = sp || 'flat';
    ss.appendChild(o);
  });
  if (r.splits.includes(prev)) ss.value = prev;
  S.split = ss.value;

  S.idx = -1;
  S.img = null;
  S.boxes = [];
  S.sel = -1;
  S.dirty = false;
  renderThumbs();
  renderClasses();
  renderBoxList();
  draw();
  $('emptyHint').style.display = S.items.length ? 'flex' : 'flex';
  $('emptyHint').textContent = S.items.length
    ? '点击左侧缩略图开始标注'
    : '当前筛选下没有图片';

  const bad = S.items.filter(i => i.status === 'invalid').length;
  const un = S.items.filter(i => i.status === 'empty' || i.status === 'emptyfile').length;
  $('listMeta').textContent =
    `${S.items.length} 张 · 未标 ${un} · 异常 ${bad}`;
}

function renderThumbs() {
  const box = $('thumbs');
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  S.items.forEach((it, i) => {
    const d = document.createElement('div');
    d.className = `thumb ${it.status}`;
    d.dataset.idx = i;
    d.title = `${it.name} · ${it.n} 框`;
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = `/api/thumb?ds=${encodeURIComponent(S.ds)}&split=${encodeURIComponent(S.split)}&name=${encodeURIComponent(it.name)}${S.token ? '&token=' + S.token : ''}`;
    d.appendChild(img);
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = it.name;
    d.appendChild(nm);
    const b = document.createElement('div');
    b.className = 'badge';
    b.textContent = it.n;
    d.appendChild(b);
    d.onclick = () => selectByIndex(i);
    frag.appendChild(d);
  });
  box.appendChild(frag);
}

function markSelected() {
  document.querySelectorAll('.thumb').forEach(el => {
    el.classList.toggle('sel', Number(el.dataset.idx) === S.idx);
  });
  const el = document.querySelector(`.thumb[data-idx="${S.idx}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

async function selectByIndex(i) {
  if (i === S.idx) return;
  if (S.dirty) await save();
  S.idx = i;
  await loadImage();
}

async function loadImage() {
  const it = cur();
  if (!it) return;
  $('emptyHint').style.display = 'none';

  const base = `ds=${encodeURIComponent(S.ds)}&split=${encodeURIComponent(S.split)}&name=${encodeURIComponent(it.name)}`;
  const tok = S.token ? '&token=' + S.token : '';
  const [label, img] = await Promise.all([
    api('/api/label?' + base),
    new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('图片加载失败'));
      im.src = `/api/image?${base}${tok}`;
    }),
  ]);

  S.img = img;
  S.iw = img.naturalWidth;
  S.ih = img.naturalHeight;
  S.boxes = label.boxes.map(b => ({ ...b }));
  if (label.classes && label.classes.length) S.classes = label.classes;
  S.sel = -1;
  S.undo = [];
  S.redo = [];
  S.dirty = false;
  S.hidden = false;

  fitView();
  renderClasses();
  renderBoxList();
  renderBoxCount();
  markSelected();
  draw();
  updateStatus();
}

/* --------------------------------------------------------------- mutating */
function pushUndo(snap) {
  S.undo.push(snap ?? JSON.stringify(S.boxes));
  if (S.undo.length > 50) S.undo.shift();
  S.redo.length = 0;
}

function undo() {
  if (!S.undo.length) return;
  S.redo.push(JSON.stringify(S.boxes));
  S.boxes = JSON.parse(S.undo.pop());
  S.sel = -1;
  S.dirty = true;
  renderBoxList();
  renderBoxCount();
  draw();
  updateStatus();
}

function redo() {
  if (!S.redo.length) return;
  S.undo.push(JSON.stringify(S.boxes));
  S.boxes = JSON.parse(S.redo.pop());
  S.sel = -1;
  S.dirty = true;
  renderBoxList();
  renderBoxCount();
  draw();
  updateStatus();
}

async function save() {
  const it = cur();
  if (!it || !S.dirty) return;
  const r = await api('/api/label', {
    method: 'POST',
    body: JSON.stringify({
      ds: S.ds, split: S.split, name: it.name, boxes: S.boxes,
    }),
  });
  it.n = r.n;
  it.status = statusOf(S.boxes, true);
  const el = document.querySelector(`.thumb[data-idx="${S.idx}"]`);
  if (el) {
    el.className = `thumb ${it.status}` + (S.idx === Number(el.dataset.idx) ? ' sel' : '');
    const b = el.querySelector('.badge');
    if (b) b.textContent = it.n;
  }
  S.dirty = false;
  updateStatus(`已保存 ${r.n} 个框`);
}

/* --------------------------------------------------------------- UI parts */
function renderClasses() {
  const box = $('classList');
  box.innerHTML = '';
  const counts = S.classes.map(() => 0);
  S.boxes.forEach(b => { if (counts[b.cls] != null) counts[b.cls]++; });
  S.classes.forEach((name, i) => {
    const d = document.createElement('div');
    d.className = 'clsItem' + (i === S.curClass ? ' active' : '');
    d.innerHTML = `<span class="chip" style="background:${COLORS(i)}"></span>
      <span class="idx">${i}</span><span class="nm"></span>
      <span class="cnt">${counts[i]}</span>`;
    d.querySelector('.nm').textContent = name;
    d.onclick = () => {
      S.curClass = i;
      if (S.sel >= 0) {
        pushUndo();
        S.boxes[S.sel].cls = i;
        S.dirty = true;
        renderBoxList();
        updateStatus();
      }
      renderClasses();
      draw();
    };
    box.appendChild(d);
  });
}

function renderBoxList() {
  const box = $('boxList');
  box.innerHTML = '';
  S.boxes.forEach((b, i) => {
    const d = document.createElement('div');
    d.className = 'boxItem' + (i === S.sel ? ' active' : '');
    d.innerHTML = `<span class="chip" style="background:${COLORS(b.cls)}"></span>
      <span class="nm"></span>
      <span class="tag${b.src === 'model' ? ' model' : ''}">${b.src === 'model' ? '模型' : ''}</span>
      <span class="wh">${Math.round(b.w * S.iw)}×${Math.round(b.h * S.ih)}</span>
      <span class="del" title="删除">✕</span>`;
    d.querySelector('.nm').textContent =
      `${i + 1}. ${S.classes[b.cls] ?? '?'}`
      + (b.conf != null ? ` ${Math.round(b.conf * 100)}%` : '');
    d.onclick = e => {
      if (e.target.classList.contains('del')) {
        pushUndo();
        S.boxes.splice(i, 1);
        S.sel = -1;
        S.dirty = true;
        renderBoxList(); renderBoxCount(); renderClasses(); draw(); updateStatus();
        return;
      }
      S.sel = i;
      renderBoxList();
      draw();
    };
    box.appendChild(d);
  });
}

function renderBoxCount() { $('boxCount').textContent = S.boxes.length; }

function updateStatus(extra) {
  const it = cur();
  const parts = [];
  if (it) {
    parts.push(`${S.idx + 1}/${S.items.length}`);
    parts.push(it.name);
    parts.push(`${S.iw}×${S.ih}`);
    parts.push(`${S.boxes.length} 框`);
  }
  parts.push(S.dirty ? '未保存' : '已同步');
  if (extra) parts.push(extra);
  const sb = $('statusbar');
  sb.innerHTML = '';
  parts.forEach((p, i) => {
    const s = document.createElement('span');
    s.textContent = p;
    if (i === parts.length - 2) s.className = S.dirty ? 'warn' : 'ok';
    sb.appendChild(s);
  });
  $('boxCount').textContent = S.boxes.length;
}

/* ---------------------------------------------------------- interactions */
let dragSnap = null;

function hitHandle(r, mx, my) {
  const pts = handlePoints(r);
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(mx - pts[i].x) <= 6 && Math.abs(my - pts[i].y) <= 6) return i;
  }
  return -1;
}

function hitBox(mx, my) {
  for (let i = S.boxes.length - 1; i >= 0; i--) {
    const r = boxScreen(S.boxes[i]);
    if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) return i;
  }
  return -1;
}

cv.addEventListener('pointerdown', e => {
  if (!S.img) return;
  cv.setPointerCapture(e.pointerId);
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const p = screenToImg(mx, my);

  const isPan = e.button === 1 || e.button === 2 || S.spaceDown;
  if (isPan) {
    S.mode = 'pan';
    S.drag = { sx: mx, sy: my, ox: S.ox, oy: S.oy };
    cv.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0) return;

  if (S.sel >= 0) {
    const h = hitHandle(boxScreen(S.boxes[S.sel]), mx, my);
    if (h >= 0) {
      dragSnap = JSON.stringify(S.boxes);
      const b = S.boxes[S.sel];
      S.mode = 'resize';
      S.drag = {
        h,
        x1: (b.x - b.w / 2) * S.iw, y1: (b.y - b.h / 2) * S.ih,
        x2: (b.x + b.w / 2) * S.iw, y2: (b.y + b.h / 2) * S.ih,
      };
      return;
    }
  }

  const bi = hitBox(mx, my);
  if (bi >= 0) {
    S.sel = bi;
    S.curClass = S.boxes[bi].cls;
    dragSnap = JSON.stringify(S.boxes);
    const b = S.boxes[bi];
    S.mode = 'move';
    S.drag = {
      px: p.x, py: p.y,
      x1: (b.x - b.w / 2) * S.iw, y1: (b.y - b.h / 2) * S.ih,
      x2: (b.x + b.w / 2) * S.iw, y2: (b.y + b.h / 2) * S.ih,
    };
    renderBoxList();
    renderClasses();
    draw();
    return;
  }

  S.sel = -1;
  dragSnap = JSON.stringify(S.boxes);
  S.mode = 'new';
  S.drag = { sx: clamp(p.x, 0, S.iw), sy: clamp(p.y, 0, S.ih) };
  draw();
});

cv.addEventListener('pointermove', e => {
  if (!S.img) return;
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;

  if (S.mode === 'pan') {
    S.ox = S.drag.ox + (mx - S.drag.sx);
    S.oy = S.drag.oy + (my - S.drag.sy);
    draw();
    return;
  }
  if (!S.mode) {
    // hover cursor
    if (S.sel >= 0 && hitHandle(boxScreen(S.boxes[S.sel]), mx, my) >= 0) {
      cv.style.cursor = 'nwse-resize';
    } else if (hitBox(mx, my) >= 0) {
      cv.style.cursor = 'move';
    } else {
      cv.style.cursor = 'crosshair';
    }
    return;
  }

  const p = screenToImg(mx, my);

  if (S.mode === 'new') {
    const x1 = Math.min(S.drag.sx, clamp(p.x, 0, S.iw));
    const y1 = Math.min(S.drag.sy, clamp(p.y, 0, S.ih));
    const x2 = Math.max(S.drag.sx, clamp(p.x, 0, S.iw));
    const y2 = Math.max(S.drag.sy, clamp(p.y, 0, S.ih));
    S.drag.cur = { x1, y1, x2, y2 };
    drawWithPreview();
    return;
  }

  if (S.mode === 'move') {
    let dx = (p.x - S.drag.px), dy = (p.y - S.drag.py);
    const w = S.drag.x2 - S.drag.x1, h = S.drag.y2 - S.drag.y1;
    dx = clamp(dx, -S.drag.x1, S.iw - S.drag.x2);
    dy = clamp(dy, -S.drag.y1, S.ih - S.drag.y2);
    S.boxes[S.sel] = normBox(
      S.drag.x1 + dx, S.drag.y1 + dy,
      S.drag.x1 + dx + w, S.drag.y1 + dy + h);
    draw();
    return;
  }

  if (S.mode === 'resize') {
    let { x1, y1, x2, y2 } = S.drag;
    const px = clamp(p.x, 0, S.iw), py = clamp(p.y, 0, S.ih);
    const h = S.drag.h;
    if ([0, 6, 7].includes(h)) x1 = Math.min(px, x2 - 2);
    if ([2, 3, 4].includes(h)) x2 = Math.max(px, x1 + 2);
    if ([0, 1, 2].includes(h)) y1 = Math.min(py, y2 - 2);
    if ([4, 5, 6].includes(h)) y2 = Math.max(py, y1 + 2);
    S.boxes[S.sel] = normBox(x1, y1, x2, y2);
    draw();
  }
});

function drawWithPreview() {
  draw();
  if (!S.drag || !S.drag.cur) return;
  const { x1, y1, x2, y2 } = S.drag.cur;
  ctx.save();
  ctx.globalAlpha = 0.10;
  ctx.fillStyle = COLORS(S.curClass);
  ctx.fillRect(
    S.ox + x1 * S.scale, S.oy + y1 * S.scale,
    (x2 - x1) * S.scale, (y2 - y1) * S.scale);
  ctx.globalAlpha = 1;
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = COLORS(S.curClass);
  ctx.lineWidth = 2;
  ctx.strokeRect(
    S.ox + x1 * S.scale, S.oy + y1 * S.scale,
    (x2 - x1) * S.scale, (y2 - y1) * S.scale);
  ctx.restore();
}

function normBox(x1, y1, x2, y2) {
  const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  return {
    cls: S.curClass,
    x: clamp(cx / S.iw, 0, 1),
    y: clamp(cy / S.ih, 0, 1),
    w: clamp(w / S.iw, 0, 1),
    h: clamp(h / S.ih, 0, 1),
  };
}

cv.addEventListener('pointerup', e => {
  if (S.mode === 'pan') {
    S.mode = null;
    cv.style.cursor = 'crosshair';
    return;
  }
  if (S.mode === 'new' && S.drag && S.drag.cur) {
    const { x1, y1, x2, y2 } = S.drag.cur;
    if ((x2 - x1) * S.scale > 3 && (y2 - y1) * S.scale > 3) {
      pushUndo(dragSnap);
      S.boxes.push(normBox(x1, y1, x2, y2));
      S.sel = S.boxes.length - 1;
      S.dirty = true;
      renderBoxList(); renderClasses(); renderBoxCount(); updateStatus();
    }
  } else if (S.mode === 'move' || S.mode === 'resize') {
    if (dragSnap && JSON.stringify(S.boxes) !== dragSnap) {
      pushUndo(dragSnap);
      S.dirty = true;
      renderBoxList(); renderClasses(); updateStatus();
    }
  }
  S.mode = null;
  S.drag = null;
  cv.style.cursor = 'crosshair';
  draw();
});

cv.addEventListener('contextmenu', e => e.preventDefault());

cv.addEventListener('wheel', e => {
  if (!S.img) return;
  e.preventDefault();
  const rect = cv.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const before = screenToImg(mx, my);
  const f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  S.scale = clamp(S.scale * f, 0.05, 30);
  S.ox = mx - before.x * S.scale;
  S.oy = my - before.y * S.scale;
  draw();
}, { passive: false });

/* ------------------------------------------------------------- keyboard */
window.addEventListener('keydown', async e => {
  const tag = (document.activeElement?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  if (e.code === 'Space') { S.spaceDown = true; e.preventDefault(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
  if (e.ctrlKey && (e.key.toLowerCase() === 'y')) { e.preventDefault(); redo(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); await save(); return; }

  if (/^[1-9]$/.test(e.key)) {
    const i = Number(e.key) - 1;
    if (i >= S.classes.length) return;
    S.curClass = i;
    if (S.sel >= 0) {
      pushUndo();
      S.boxes[S.sel].cls = i;
      S.dirty = true;
      renderBoxList();
      updateStatus();
    }
    renderClasses();
    draw();
    return;
  }

  switch (e.key) {
    case 'Delete':
    case 'Backspace':
      if (S.sel >= 0) {
        pushUndo();
        S.boxes.splice(S.sel, 1);
        S.sel = -1;
        S.dirty = true;
        renderBoxList(); renderClasses(); renderBoxCount(); draw(); updateStatus();
      }
      e.preventDefault();
      break;
    case 'a': case 'A': case 'ArrowLeft':
      if (S.idx > 0) selectByIndex(S.idx - 1);
      break;
    case 'd': case 'D': case 'ArrowRight':
      if (S.idx < S.items.length - 1) selectByIndex(S.idx + 1);
      break;
    case 'h': case 'H':
      S.hidden = !S.hidden; draw(); break;
    case 'c': case 'C':
      await copyPrev(); break;
    case 'Escape':
      S.sel = -1; renderBoxList(); draw(); break;
  }
});

window.addEventListener('keyup', e => {
  if (e.code === 'Space') S.spaceDown = false;
});

async function copyPrev() {
  if (S.idx <= 0) return;
  const prev = S.items[S.idx - 1];
  const r = await api('/api/label_all?' + new URLSearchParams({
    ds: S.ds, split: S.split, name: prev.name,
  }));
  if (!r.boxes.length) { updateStatus('上一张没有标注'); return; }
  pushUndo();
  // copied boxes are a human action - drop the model provenance
  S.boxes = r.boxes.map(b => ({ cls: b.cls, x: b.x, y: b.y, w: b.w, h: b.h }));
  S.dirty = true;
  renderBoxList(); renderClasses(); renderBoxCount(); draw(); updateStatus('已复制上一张标注');
}

/* ------------------------------------------------------------ toolbar UI */
$('dsSelect').onchange = async e => {
  if (S.dirty) await save();
  S.ds = e.target.value;
  S.split = 'train';
  await loadImages();
};
$('splitSelect').onchange = async e => {
  if (S.dirty) await save();
  S.split = e.target.value;
  await loadImages();
};
document.querySelectorAll('.filters button').forEach(b => {
  b.onclick = async () => {
    document.querySelectorAll('.filters button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    S.filter = b.dataset.filter;
    if (S.dirty) await save();
    await loadImages();
  };
});
$('btnSave').onclick = () => save();
$('btnCopy').onclick = () => copyPrev();
$('btnHide').onclick = () => { S.hidden = !S.hidden; draw(); };
$('btnFit').onclick = () => { fitView(); draw(); };
$('btnClear').onclick = () => {
  if (!S.boxes.length) return;
  if (!confirm('清空本图所有标注？')) return;
  pushUndo();
  S.boxes = [];
  S.sel = -1;
  S.dirty = true;
  renderBoxList(); renderClasses(); renderBoxCount(); draw(); updateStatus();
};
$('editClasses').onclick = () => {
  const bg = document.createElement('div');
  bg.className = 'modalBg';
  bg.innerHTML = `<div class="modal">
    <h2>编辑类别</h2>
    <div class="tip">每行一个类别名，顺序即类别 id。保存后会同步写入 configs/datasets/${S.ds}.yaml</div>
    <textarea id="clsText"></textarea>
    <div class="row">
      <button id="mCancel">取消</button>
      <button id="mSave" class="primary">保存</button>
    </div>
  </div>`;
  document.body.appendChild(bg);
  bg.querySelector('#clsText').value = S.classes.join('\n');
  bg.querySelector('#mCancel').onclick = () => dismissModal(bg);
  bg.querySelector('#mSave').onclick = async () => {
    const names = bg.querySelector('#clsText').value
      .split('\n').map(s => s.trim()).filter(Boolean);
    if (!names.length) { alert('至少一个类别'); return; }
    await api('/api/classes', {
      method: 'POST',
      body: JSON.stringify({ ds: S.ds, names }),
    });
    S.classes = names;
    dismissModal(bg);
    renderClasses();
    await loadImages();
  };
};

window.addEventListener('resize', () => { fitView(); draw(); });

/* =================================================== 素材导入 / 新建数据集 */

const IMG_RE = /\.(jpe?g|png|bmp|webp|tiff?|gif)$/i;
let pendingFiles = [];

function mkEl(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/* Modals leave the way they came in: scale + blur down, then unmount.
   Removing the node immediately would skip the exit entirely. */
function dismissModal(bg) {
  if (!bg || bg.dataset.closing) return;
  bg.dataset.closing = '1';
  bg.classList.add('closing');
  const done = () => { if (bg.isConnected) bg.remove(); };
  // child animations bubble up, so only the scrim's own end counts
  bg.addEventListener('animationend', e => { if (e.target === bg) done(); });
  setTimeout(done, 320);
}

function fmtSize(n) {
  if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n > 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function splitSelectHtml() {
  const cur = S.split || 'train';
  return ['train', 'val'].map(s =>
    `<option value="${s}"${s === cur ? ' selected' : ''}>${s}</option>`).join('');
}

/* ---------------------------------------------------------- 数据集管理 */
function openNewDatasetModal() { openDatasetManager(); }

function openDatasetManager() {
  const bg = mkEl(`<div class="modalBg">
    <div class="modal wide">
      <h2>数据集管理</h2>
      <div class="tip">删除会把整个文件夹移到 <code>.trash/</code>（不是真删），随时可以手动捞回来</div>
      <div class="fileList" id="dsList" style="max-height:190px"></div>

      <h2 style="margin-top:18px">新建数据集</h2>
      <div class="tip">名字只用英文/数字/下划线/点/横线，会建成 datasets/&lt;名字&gt;/images/{train,val}</div>
      <input id="ndName" placeholder="例如 mydata" style="width:100%;margin-bottom:10px">
      <div class="tip">类别：每行一个，顺序即编号</div>
      <textarea id="ndClasses" style="height:100px">object</textarea>
      <div class="row">
        <button data-close>关闭</button>
        <button id="ndOk" class="primary">创建</button>
      </div>
    </div>
  </div>`);
  document.body.appendChild(bg);

  const $q = s => bg.querySelector(s);
  let alive = true;
  bg.querySelector('[data-close]').onclick = () => { alive = false; dismissModal(bg); };

  async function refreshList() {
    if (!alive) return;
    const list = $q('#dsList');
    let r;
    try {
      r = await api('/api/datasets');
    } catch (e) {
      list.innerHTML = '<div class="fileRow"><span class="nm">读取失败: ' + e.message + '</span></div>';
      return;
    }
    list.innerHTML = '';
    if (!r.datasets.length) {
      list.innerHTML = '<div class="fileRow"><span class="nm" style="color:var(--fg-dim)">还没有数据集</span></div>';
      return;
    }
    r.datasets.forEach(d => list.appendChild(buildRow(d)));
  }

  function buildRow(d) {
    const row = mkEl(`<div class="fileRow dsRow">
      <span class="nm"></span>
      <span class="sz"></span>
      <button class="mini danger">删除</button>
    </div>`);
    row.querySelector('.nm').textContent = d.name;
    row.querySelector('.sz').textContent =
      `${d.images} 图 · ${d.nc} 类 · ${fmtSize(d.bytes || 0)}`;
    row.querySelector('.mini').onclick = () => confirmDelete(row, d);
    return row;
  }

  function confirmDelete(row, d) {
    row.innerHTML = '';
    row.classList.add('confirming');
    const wrap = mkEl(`<div class="confirmRow">
      <span>输入 <b></b> 确认：</span>
      <input placeholder="数据集名">
      <button class="mini primary" disabled>删除</button>
      <button class="mini cancel">取消</button>
    </div>`);
    wrap.querySelector('b').textContent = d.name;
    const inp = wrap.querySelector('input');
    const ok = wrap.querySelector('.primary');
    inp.oninput = () => { ok.disabled = inp.value.trim() !== d.name; };
    inp.onkeydown = e => {
      if (e.key === 'Enter' && !ok.disabled) ok.click();
      if (e.key === 'Escape') refreshList();
    };
    wrap.querySelector('.cancel').onclick = () => refreshList();
    ok.onclick = async () => {
      ok.disabled = true;
      ok.textContent = '删除中…';
      try {
        const r = await api('/api/dataset/delete', {
          method: 'POST',
          body: JSON.stringify({ name: d.name, confirm: inp.value.trim() }),
        });
        if (S.ds === d.name) S.ds = null;
        await refreshList();
        await loadState();
        updateStatus('已移到回收站：' + r.trash);
      } catch (e) {
        alert('删除失败: ' + e.message);
        refreshList();
      }
    };
    row.appendChild(wrap);
    inp.focus();
  }

  $q('#ndOk').onclick = async () => {
    const name = $q('#ndName').value.trim();
    const names = $q('#ndClasses').value.split('\n')
      .map(s => s.trim()).filter(Boolean);
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) { alert('名字只能用英文、数字、下划线、点、横线'); return; }
    if (!names.length) { alert('至少一个类别'); return; }
    try {
      await api('/api/dataset', {
        method: 'POST', body: JSON.stringify({ name, names }),
      });
      $q('#ndName').value = '';
      await refreshList();
      S.ds = name;
      await loadState();
      await loadImages();
      updateStatus('数据集已创建: ' + name);
    } catch (e) {
      alert('创建失败: ' + e.message);
    }
  };

  refreshList();
}

/* ------------------------------------------------------------ 导入弹窗 */
function renderPending() {
  const list = document.getElementById('impList');
  const cnt = document.getElementById('impCount');
  if (!list) return;
  list.innerHTML = '';
  pendingFiles.forEach((f, i) => {
    const row = mkEl(`<div class="fileRow">
      <span class="nm"></span><span class="sz">${fmtSize(f.size)}</span>
      <span class="del" style="cursor:pointer;color:var(--fg-dim)">✕</span>
    </div>`);
    row.querySelector('.nm').textContent = f.name;
    row.querySelector('.del').onclick = () => {
      pendingFiles.splice(i, 1);
      renderPending();
    };
    list.appendChild(row);
  });
  if (cnt) cnt.textContent = pendingFiles.length
    ? `已选 ${pendingFiles.length} 个文件`
    : '未选择文件';
}

/* ------------------------------------------------- 拖拽收集（含文件夹） */
async function collectDropFiles(dt) {
  const entries = [];
  if (dt.items) {
    // must be read synchronously inside the drop event
    for (const it of dt.items) {
      const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
      if (en) entries.push(en);
    }
  }
  if (!entries.length) return [...dt.files];

  const out = [];
  async function walk(entry) {
    if (entry.isFile) {
      out.push(await new Promise((res, rej) => entry.file(res, rej)));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  }
  for (const e of entries) await walk(e);
  return out;
}

function openImportModal(files) {
  if (!S.ds) { openNewDatasetModal(); return; }
  pendingFiles = [];
  const bg = mkEl(`<div class="modalBg">
    <div class="modal wide">
      <h2>导入素材 → <span style="color:var(--blue)"></span></h2>
      <div class="row" style="justify-content:flex-start;align-items:center;margin:0 0 10px">
        <span class="tip" style="margin:0">导入到</span>
        <select id="impSplit">${splitSelectHtml()}</select>
        <span class="tip" style="margin:0 0 0 auto">目标：datasets/${S.ds}/images/&lt;split&gt;</span>
      </div>
      <div class="tabs">
        <button class="active" data-tab="upload">本地上传</button>
        <button data-tab="folder">从文件夹导入</button>
      </div>

      <div class="tabPane" data-pane="upload">
        <div class="dropZone" id="dropZone">
          <div>把图片或整个文件夹拖到这里</div>
          <div class="tip" style="margin:6px 0 0">或点击选择文件（可多选）· jpg / png / bmp / webp / tif</div>
        </div>
        <input type="file" id="fileInput" multiple accept="image/*" style="display:none">
        <div class="tip" id="impCount" style="margin:8px 0 0">未选择文件</div>
        <div class="fileList" id="impList"></div>
        <div class="row">
          <button data-close>取消</button>
          <button id="doUpload" class="primary">开始上传</button>
        </div>
      </div>

      <div class="tabPane" data-pane="folder" hidden>
        <div class="row" style="justify-content:flex-start;margin-top:0">
          <input id="browsePath" style="flex:1" placeholder="绝对路径，例如 E:/素材/batch1">
          <button id="goBrowse">浏览</button>
        </div>
        <label class="chk" style="font-size:12px;margin:6px 0">
          <input type="checkbox" id="browseRecursive"> 包含子文件夹（递归）
        </label>
        <div class="pickBar">
          <label class="chk" style="margin:0">
            <input type="checkbox" id="pickAll"> 全选
          </label>
          <span class="tip" id="pickCount" style="margin:0">已选 0</span>
        </div>
        <div class="tip" id="browseMeta">输入路径后点「浏览」</div>
        <div class="fileList" id="browseList"></div>
        <div class="row">
          <button data-close>取消</button>
          <button id="doImport" class="primary">导入选中</button>
        </div>
      </div>
    </div>
  </div>`);
  document.body.appendChild(bg);
  bg.querySelector('h2 span').textContent = S.ds;

  const $q = sel => bg.querySelector(sel);
  bg.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => dismissModal(bg); });

  // tab switching
  bg.querySelectorAll('.tabs button').forEach(b => {
    b.onclick = () => {
      bg.querySelectorAll('.tabs button').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      bg.querySelectorAll('.tabPane').forEach(p => {
        p.hidden = p.dataset.pane !== b.dataset.tab;
      });
    };
  });

  // ---- upload tab
  const dz = $q('#dropZone');
  const fi = $q('#fileInput');
  dz.onclick = () => fi.click();
  fi.onchange = () => { addFiles([...fi.files]); fi.value = ''; };

  dz.addEventListener('dragover', e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.add('hot');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('hot'));
  dz.addEventListener('drop', async e => {
    e.preventDefault(); e.stopPropagation();
    dz.classList.remove('hot');
    dz.insertAdjacentHTML('beforeend', '');
    addFiles(await collectDropFiles(e.dataTransfer));
  });

  function addFiles(list) {
    const seen = new Set(pendingFiles.map(f => f.name + '|' + f.size));
    let added = 0;
    list.forEach(f => {
      if (!IMG_RE.test(f.name)) return;
      const k = f.name + '|' + f.size;
      if (seen.has(k)) return;
      seen.add(k);
      pendingFiles.push(f);
      added++;
    });
    renderPending();
    if (list.length && !added) updateStatus('没有可导入的图片（扩展名不匹配）');
  }

  $q('#doUpload').onclick = async () => {
    if (!pendingFiles.length) { alert('先选择文件'); return; }
    const split = $q('#impSplit').value;
    const btn = $q('#doUpload');
    btn.disabled = true;
    btn.textContent = '上传中… 0/' + pendingFiles.length;
    let done = 0, saved = 0, skipped = 0;
    // upload in chunks so one bad file does not lose the batch
    const CHUNK = 10;
    for (let i = 0; i < pendingFiles.length; i += CHUNK) {
      const fd = new FormData();
      fd.append('ds', S.ds);
      fd.append('split', split);
      pendingFiles.slice(i, i + CHUNK).forEach(f => fd.append('files', f));
      try {
        const url = '/api/upload' + (S.token ? '?token=' + S.token : '');
        const r = await fetch(url, { method: 'POST', body: fd });
        const j = await r.json();
        saved += j.saved; skipped += j.skipped;
      } catch (e) {
        skipped += Math.min(CHUNK, pendingFiles.length - i);
      }
      done += CHUNK;
      btn.textContent = `上传中… ${Math.min(done, pendingFiles.length)}/${pendingFiles.length}`;
    }
    dismissModal(bg);
    S.split = split;
    await loadImages();
    updateStatus(`已导入 ${saved} 张${skipped ? `，跳过 ${skipped} 张（重名或格式不符）` : ''}`);
  };

  // ---- folder tab
  let browseData = null;
  const pathIn = $q('#browsePath');
  const list = $q('#browseList');
  const meta = $q('#browseMeta');

  async function browse(p) {
    const recursive = $q('#browseRecursive').checked;
    meta.textContent = '读取中…';
    list.innerHTML = '';
    try {
      const r = await api('/api/browse?path=' + encodeURIComponent(p)
        + (recursive ? '&recursive=1' : ''));
      browseData = r;
      pathIn.value = r.path;
      meta.textContent = recursive
        ? `递归找到 ${r.files.length} 张图片`
        : `${r.dirs.length} 个文件夹 · ${r.files.length} 张图片`;
      if (r.parent && r.parent !== r.path && !recursive) {
        const up = mkEl('<div class="fileRow dir"><span class="nm">⬆ 上一级</span></div>');
        up.onclick = () => browse(r.parent);
        list.appendChild(up);
      }
      r.dirs.forEach(d => {
        const row = mkEl('<div class="fileRow dir"><span class="nm"></span></div>');
        row.querySelector('.nm').textContent = '📁 ' + d.name;
        row.onclick = () => browse(d.path);
        list.appendChild(row);
      });
      r.files.forEach(f => {
        const row = mkEl(`<div class="fileRow">
          <input type="checkbox" class="pick" style="width:auto">
          <span class="nm"></span><span class="sz">${fmtSize(f.size)}</span>
        </div>`);
        row.querySelector('.nm').textContent = f.name;
        row.dataset.path = f.path;
        row.querySelector('.pick').onchange = updatePickCount;
        row.onclick = e => {
          if (e.target.tagName !== 'INPUT') {
            const cb = row.querySelector('.pick');
            cb.checked = !cb.checked;
            updatePickCount();
          }
        };
        list.appendChild(row);
      });
      if (!r.files.length && !r.dirs.length) {
        list.innerHTML = '<div class="fileRow"><span class="nm" style="color:var(--fg-dim)">这个目录是空的</span></div>';
      }
      $q('#pickAll').checked = false;
      updatePickCount();
    } catch (e) {
      meta.textContent = '读取失败: ' + e.message;
    }
  }

  function updatePickCount() {
    const n = list.querySelectorAll('.pick:checked').length;
    const all = list.querySelectorAll('.pick').length;
    $q('#pickCount').textContent = `已选 ${n} / ${all}`;
    const pa = $q('#pickAll');
    pa.checked = all > 0 && n === all;
    pa.indeterminate = n > 0 && n < all;
  }

  $q('#pickAll').onchange = e => {
    list.querySelectorAll('.pick').forEach(cb => { cb.checked = e.target.checked; });
    updatePickCount();
  };
  $q('#browseRecursive').onchange = () => {
    if (pathIn.value.trim()) browse(pathIn.value.trim().replace(/\\/g, '/'));
  };

  $q('#goBrowse').onclick = () => {
    const p = pathIn.value.trim();
    if (!p) { alert('请输入绝对路径'); return; }
    browse(p.replace(/\\/g, '/'));
  };
  pathIn.onkeydown = e => { if (e.key === 'Enter') $q('#goBrowse').click(); };

  $q('#doImport').onclick = async () => {
    const rows = [...list.querySelectorAll('.fileRow')].filter(r => r.dataset.path);
    const picked = rows.filter(r => r.querySelector('.pick')?.checked).map(r => r.dataset.path);
    if (!picked.length) { alert('先勾选要导入的图片'); return; }
    const split = $q('#impSplit').value;
    const btn = $q('#doImport');
    btn.disabled = true; btn.textContent = '导入中…';
    try {
      const r = await api('/api/import', {
        method: 'POST',
        body: JSON.stringify({ ds: S.ds, split, paths: picked }),
      });
      dismissModal(bg);
      S.split = split;
      await loadImages();
      updateStatus(`已导入 ${r.copied} 张${r.skipped ? `，跳过 ${r.skipped} 张` : ''}`);
    } catch (e) {
      btn.disabled = false; btn.textContent = '导入选中';
      alert('导入失败: ' + e.message);
    }
  };

  // folder tab starts empty; the user types or pastes an absolute path
  if (files && files.length) addFiles(files);
}

/* ------------------------------------------------- 全页拖拽（不打开弹窗时） */
let dragDepth = 0;
let overlay = null;

function showOverlay() {
  if (overlay) return;
  overlay = mkEl('<div id="dropOverlay">松手即可导入到当前数据集</div>');
  document.body.appendChild(overlay);
}
function hideOverlay() {
  if (overlay) { overlay.remove(); overlay = null; }
}

document.addEventListener('dragenter', e => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  dragDepth++;
  showOverlay();
});
document.addEventListener('dragover', e => {
  if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
});
document.addEventListener('dragleave', e => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) hideOverlay();
});
document.addEventListener('drop', async e => {
  if (!e.dataTransfer) return;
  const hasItems = e.dataTransfer.items && e.dataTransfer.items.length;
  if (!e.dataTransfer.files.length && !hasItems) return;
  e.preventDefault();
  dragDepth = 0;
  hideOverlay();
  if (document.querySelector('.modalBg')) return;   // modal handles its own drop
  const all = await collectDropFiles(e.dataTransfer);
  const files = all.filter(f => IMG_RE.test(f.name));
  if (!files.length) { updateStatus('拖进来的东西里没有图片'); return; }
  openImportModal(files);
});

/* ------------------------------------------------------------- 按钮绑定 */
document.getElementById('btnAdd').onclick = () => openImportModal();
document.getElementById('btnNewDs').onclick = () => openNewDatasetModal();

/* ------------------------------------------------------- 模型预标注 */
async function initPrelabel() {
  try {
    const w = await api('/api/weights');
    const sel = $('preModel');
    sel.innerHTML = '';
    if (!w.weights.length) {
      sel.innerHTML = '<option value="">（没有权重，去模型库下载）</option>';
      return;
    }
    w.weights.forEach(x => {
      const o = document.createElement('option');
      o.value = x.path;
      o.textContent = x.name;
      sel.appendChild(o);
    });
    const pref = w.weights.find(x => /best\.pt$/.test(x.name))
      || w.weights.find(x => /yolo11s/.test(x.name));
    if (pref) sel.value = pref.path;
  } catch (e) { /* 权重列表拿不到不影响标注 */ }
}

function finalizePrelabel(boxes) {
  pushUndo();
  S.boxes = boxes;
  S.sel = -1;
  S.dirty = true;
  renderBoxList();
  renderClasses();
  renderBoxCount();
  draw();
  updateStatus();
}

const BTN_ONE = '预标注本图（可再调整）';
const BTN_ALL = '批量预标注（只处理没标的）';

$('preConf').oninput = () => {
  $('preConfV').textContent = $('preConf').value;
};

$('btnPreOne').onclick = async () => {
  const it = cur();
  if (!it) { updateStatus('先在左边选一张图'); return; }
  const model = $('preModel').value;
  if (!model) { alert('先在模型库下载权重'); return; }
  const btn = $('btnPreOne');
  btn.disabled = true;
  btn.textContent = '推理中…';
  $('preInfo').textContent = '推理中…';
  try {
    const r = await api('/api/prelabel', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'single', ds: S.ds, split: S.split, name: it.name,
        model, conf: Number($('preConf').value), iou: 0.45, imgsz: 416,
      }),
    });
    if (!r.ok) throw new Error(r.error || '失败');
    if (!r.boxes.length) {
      $('preInfo').textContent =
        `没检出目标（conf ${$('preConf').value}），把 conf 调低再试`;
      return;
    }
    let replace = true;
    if (S.boxes.length) {
      replace = confirm(
        `本图已有 ${S.boxes.length} 个框。\n\n确定 = 用模型结果替换\n取消 = 追加到现有框后面`);
    }
    const incoming = r.boxes.map(b => ({ ...b }));
    finalizePrelabel(replace ? incoming : S.boxes.concat(incoming));
    $('preInfo').textContent =
      `填入 ${incoming.length} 个框` + (r.dropped ? `，丢弃 ${r.dropped} 个越界类别` : '')
      + (r.warn ? `　⚠ ${r.warn}` : '') + '　调好后 Ctrl+S 保存';
  } catch (e) {
    $('preInfo').textContent = '失败: ' + e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = BTN_ONE;
  }
};

$('btnPreAll').onclick = async () => {
  const model = $('preModel').value;
  if (!model) { alert('先选模型'); return; }
  const ow = $('preOverwrite').checked;
  const msg = `对「${S.ds} / ${S.split || 'flat'}」批量预标注？\n\n`
    + (ow ? '⚠ 所有图片的标注都会被模型结果覆盖'
          : '只处理还没有标签文件的图片');
  if (!confirm(msg)) return;
  const btn = $('btnPreAll');
  btn.disabled = true;
  btn.textContent = '批处理中…';
  $('preInfo').textContent = '批量推理中，图多要等一会…';
  try {
    const r = await api('/api/prelabel', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'batch', ds: S.ds, split: S.split, model, overwrite: ow,
        conf: Number($('preConf').value), iou: 0.45, imgsz: 416,
      }),
    });
    if (!r.ok) throw new Error(r.error || '失败');
    await loadImages();
    $('preInfo').innerHTML =
      `写了 <b>${r.written}</b> 张（${r.empty} 张没检出目标），`
      + `丢弃越界类别 ${r.dropped} 个`
      + (r.truncated ? '，已达单次上限 3000 张' : '')
      + (r.warn ? `<br>⚠ ${r.warn}` : '');
  } catch (e) {
    $('preInfo').textContent = '失败: ' + e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = BTN_ALL;
  }
};

/* ------------------------------------------------------------------ boot */
(async function boot() {
  try {
    await loadState();
    updateStatus();
  } catch (e) {
    $('listMeta').textContent = '加载失败: ' + e.message;
    console.error(e);
  }
  initPrelabel();
})();
