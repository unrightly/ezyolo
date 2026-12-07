'use strict';

const $ = id => document.getElementById(id);
const token = new URLSearchParams(location.search).get('token') || '';
const COLORS = i => `hsl(${(i * 67 + 12) % 360} 88% 58%)`;

const PAL = { bg: '#08090c', label: '#08090b' };
function readPalette() {
  const t = window.ezyoloTheme;
  if (!t) return;
  PAL.bg = t.cssVar('--canvas-bg', '#08090c');
  PAL.label = t.cssVar('--canvas-label-fg', '#08090b');
}
readPalette();
if (window.ezyoloTheme) window.ezyoloTheme.onChange(() => { readPalette(); draw(); });
const cv = $('inferCv');
const ctx = cv.getContext('2d');

async function api(path, opts = {}) {
  const url = new URL(path, location.origin);
  if (token) url.searchParams.set('token', token);
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

let FILE = null;
let IMG = null;
let RESULT = null;
let timer = null;

/* ------------------------------------------------------------------ draw */
function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, w, h);
  if (!IMG) return;

  const scale = Math.min(w / IMG.naturalWidth, h / IMG.naturalHeight) * 0.98;
  const iw = IMG.naturalWidth * scale;
  const ih = IMG.naturalHeight * scale;
  const ox = (w - iw) / 2;
  const oy = (h - ih) / 2;
  ctx.drawImage(IMG, ox, oy, iw, ih);

  if (!RESULT) return;
  RESULT.detections.forEach(d => {
    const x = ox + (d.x - d.w / 2) * iw;
    const y = oy + (d.y - d.h / 2) * ih;
    const bw = d.w * iw, bh = d.h * ih;
    const col = COLORS(d.cls || 0);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, bw, bh);

    const label = `${d.name} ${(d.conf * 100).toFixed(0)}%`;
    ctx.font = '12px "Segoe UI", sans-serif';
    const tw = ctx.measureText(label).width + 8;
    const ly = Math.max(y - 17, 0);
    ctx.fillStyle = col;
    ctx.fillRect(x, ly, tw, 17);
    ctx.fillStyle = PAL.label;
    ctx.fillText(label, x + 4, ly + 12);
  });
}

/* ----------------------------------------------------------------- infer */
async function runInfer() {
  if (!FILE) return;
  $('mCount').textContent = '…';
  $('mMs').textContent = '…';
  const fd = new FormData();
  fd.append('image', FILE);
  fd.append('model', $('fModel').value);
  fd.append('conf', $('fConf').value);
  fd.append('iou', $('fIou').value);
  fd.append('imgsz', $('fImgsz').value);
  try {
    const url = '/api/infer' + (token ? '?token=' + token : '');
    const r = await fetch(url, { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    RESULT = j;
    renderResult();
    draw();
  } catch (e) {
    $('detList').textContent = '推理失败: ' + e.message;
    $('mCount').textContent = '—';
    $('mMs').textContent = '—';
  }
}

function renderResult() {
  if (!RESULT) return;
  $('mCount').textContent = RESULT.count;
  $('mMs').textContent = RESULT.ms + ' ms';
  const pc = RESULT.per_class || {};
  const keys = Object.keys(pc).sort((a, b) => pc[b] - pc[a]);
  $('classCounts').innerHTML = keys.length
    ? keys.map(k => `<span style="color:${COLORS(0)}">${k}</span> × ${pc[k]}`).join('　')
    : '无检出';

  const list = $('detList');
  if (!RESULT.detections.length) {
    list.textContent = '无检出（可降低 conf 试试）';
    return;
  }
  list.textContent = RESULT.detections.slice(0, 60).map((d, i) =>
    `${String(i + 1).padStart(2)}  ${d.name.padEnd(12)} ${(d.conf * 100).toFixed(1)}%  ` +
    `${Math.round(d.w * RESULT.width)}×${Math.round(d.h * RESULT.height)}px`
  ).join('\n');
}

/* ---------------------------------------------------------------- upload */
function useFile(f) {
  if (!f || !/^image\//.test(f.type)) return;
  FILE = f;
  if (IMG && IMG.src) URL.revokeObjectURL(IMG.src);
  IMG = new Image();
  IMG.onload = () => {
    $('inferHint').style.display = 'none';
    RESULT = null;
    draw();
    runInfer();
  };
  IMG.src = URL.createObjectURL(f);
}

/* ------------------------------------------------------------------ boot */
async function boot() {
  try {
    const w = await api('/api/weights');
    const sel = $('fModel');
    sel.innerHTML = '';
    if (!w.weights.length) {
      sel.innerHTML = '<option value="">（没有权重）</option>';
    } else {
      w.weights.forEach(x => {
        const o = document.createElement('option');
        o.value = x.path;
        o.textContent = x.name;
        sel.appendChild(o);
      });
      const pref = w.weights.find(x => /best\.pt$/.test(x.name))
        || w.weights.find(x => /yolo11s\.pt$/.test(x.name));
      if (pref) sel.value = pref.path;
    }
  } catch (e) {
    $('detList').textContent = '权重列表加载失败: ' + e.message;
  }

  $('vConf').textContent = $('fConf').value;
  $('vIou').textContent = $('fIou').value;

  const debounce = () => {
    $('vConf').textContent = $('fConf').value;
    $('vIou').textContent = $('fIou').value;
    clearTimeout(timer);
    timer = setTimeout(runInfer, 250);
  };
  ['fConf', 'fIou'].forEach(id => {
    $(id).oninput = debounce;
  });
  $('fImgsz').onchange = () => runInfer();
  $('fModel').onchange = () => { RESULT = null; draw(); runInfer(); };

  const dz = $('dropImg');
  const fi = $('fileImg');
  dz.onclick = () => fi.click();
  fi.onchange = () => { if (fi.files[0]) useFile(fi.files[0]); fi.value = ''; };
  ['dragover', 'dragenter'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.add('hot');
  }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.remove('hot');
  }));
  dz.addEventListener('drop', e => {
    const f = e.dataTransfer.files[0];
    if (f) useFile(f);
  });
  // dropping anywhere on the canvas also works
  document.getElementById('inferView').addEventListener('drop', e => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) useFile(f);
  });
  document.getElementById('inferView').addEventListener('dragover', e => e.preventDefault());

  window.addEventListener('resize', draw);

  $('btnExport').onclick = doExport;
}

async function doExport() {
  const model = $('fModel').value;
  if (!model) { alert('先选权重'); return; }
  const btn = $('btnExport');
  const out = $('exportOut');
  btn.disabled = true;
  btn.textContent = '导出中… 首次约 10–40 秒';
  out.innerHTML = '导出中（会在权重旁边生成 .onnx）…';
  try {
    const r = await api('/api/export', {
      method: 'POST',
      body: JSON.stringify({
        model,
        imgsz: Number($('fImgsz').value),
        opset: Number($('fOpset').value),
        simplify: $('fSimplify').checked,
        dynamic: $('fDynamic').checked,
        half: $('fHalf').value === '1',
      }),
    });
    if (!r.ok) throw new Error(r.error || '导出失败');
    const v = r.verify || {};
    const io = v.input
      ? `输入 <b>${v.input.name}</b> ${v.input.shape.join('×')}<br>`
        + `输出 ${v.outputs.map(o => o.shape.join('×')).join(' / ')}`
      : '';
    const proof = v.warn
      ? `<span style="color:var(--yellow)">${v.warn}</span>`
      : `<span class="badgeOk">ONNXRuntime 前向通过 · ${v.ort_ms} ms</span>`;
    out.innerHTML =
      `<b>${r.file}</b> · ${(r.bytes / 1e6).toFixed(2)} MB · opset ${r.opset}`
      + `${r.simplify ? ' · simplify' : ''}${r.dynamic ? ' · dynamic' : ''}`
      + `${r.half ? ' · fp16' : ''}<br>`
      + `<span style="color:var(--fg-dim);word-break:break-all">${r.path}</span><br>`
      + `${io}<br>${proof}`;
  } catch (e) {
    out.innerHTML = `<span style="color:var(--red)">导出失败: ${e.message}</span>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '导出为 ONNX（用左上 imgsz）';
  }
}

boot();
