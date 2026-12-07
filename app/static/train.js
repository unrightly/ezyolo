'use strict';

const $ = id => document.getElementById(id);
const token = new URLSearchParams(location.search).get('token') || '';
const V = (n, fb) => (window.ezyoloTheme ? window.ezyoloTheme.cssVar(n, fb) : fb);

async function api(path, opts = {}) {
  const url = new URL(path, location.origin);
  if (token) url.searchParams.set('token', token);
  const r = await fetch(url, {
    headers: { 'Content-Type': 'application/json' }, ...opts,
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

let MACHINE = null;
let POLL = null;

/* ------------------------------------------------------------------ form */
function batchOptions(imgsz) {
  const rec = MACHINE?.suggested_batch_yolo11s;
  const guess = rec && typeof rec === 'object' ? rec[String(imgsz)] : null;
  const out = [{ v: '-1', t: `自动 (-1)${guess ? ' · 预计 ' + guess : ''}` }];
  if (guess) out.push({ v: String(guess), t: `${guess}（本机推荐）` });
  [4, 8, 16, 24, 32, 48, 64].forEach(n => {
    if (n !== guess) out.push({ v: String(n), t: String(n) });
  });
  return out;
}

function fillBatch() {
  const imgsz = $('fImgsz').value;
  const sel = $('fBatch');
  const prev = sel.value;
  sel.innerHTML = '';
  batchOptions(imgsz).forEach(o => {
    const el = document.createElement('option');
    el.value = o.v; el.textContent = o.t;
    sel.appendChild(el);
  });
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  updateMemHint();
}

function updateMemHint() {
  const imgsz = Number($('fImgsz').value);
  const batch = $('fBatch').value;
  const rec = MACHINE?.suggested_batch_yolo11s?.[String(imgsz)];
  const vram = MACHINE?.vram_gb ? MACHINE.vram_gb + ' GB' : '未知';
  let s = `本机 ${MACHINE?.gpu_name || '未识别'} · 显存 ${vram}`;
  if (rec) s += `<br>416/512/640/768 推荐 batch：` +
    Object.values(MACHINE.suggested_batch_yolo11s).join(' / ');
  if (batch === '-1') s += '<br>当前：自动（约 60% 显存）';
  else s += `<br>当前：batch ${batch}，若 OOM 降到 ${Math.max(4, Math.floor(Number(batch) / 2))}`;
  $('memHint').innerHTML = s;
}

async function loadOptions() {
  const [st, w, models] = await Promise.all([
    api('/api/state'), api('/api/weights'), api('/api/models'),
  ]);
  MACHINE = models.machine || st.machine;
  if (MACHINE?.gpu_name) {
    $('machineTag').textContent =
      `GPU: ${MACHINE.gpu_name} · ${MACHINE.vram_gb || '?'}G · torch ${MACHINE.torch?.torch || '?'}`;
  }

  const ms = $('fModel');
  ms.innerHTML = '';
  if (!w.weights.length) {
    ms.innerHTML = '<option value="">（没有权重，先去模型库下载）</option>';
  } else {
    w.weights.forEach(x => {
      const o = document.createElement('option');
      o.value = x.path;
      o.textContent = `${x.name} (${(x.bytes / 1e6).toFixed(1)}MB)`;
      ms.appendChild(o);
    });
    const pref = w.weights.find(x => /yolo11s\.pt$/.test(x.name));
    if (pref) ms.value = pref.path;
  }

  const ds = $('fData');
  ds.innerHTML = '';
  if (!st.datasets.length) {
    ds.innerHTML = '<option value="">（没有数据集）</option>';
  } else {
    st.datasets.forEach(d => {
      const o = document.createElement('option');
      o.value = d.config;
      o.textContent = `${d.name} (${d.images} 图 / ${d.nc} 类)`;
      ds.appendChild(o);
    });
  }
  fillBatch();
}

/* ---------------------------------------------------------------- charts */
function drawChart(cv, rows, keys, colors, yFmt) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pad = { l: 42, r: 10, t: 10, b: 18 };
  const iw = w - pad.l - pad.r;
  const ih = h - pad.t - pad.b;

  ctx.strokeStyle = V('--chart-grid', '#22262e');
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (ih * i) / 4;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
  }

  if (!rows.length) {
    ctx.fillStyle = V('--chart-text', '#5b6472');
    ctx.font = '12px sans-serif';
    ctx.fillText('还没有数据', pad.l + 8, pad.t + ih / 2);
    return;
  }

  let min = Infinity, max = -Infinity;
  rows.forEach(r => keys.forEach(k => {
    const v = r[k];
    if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); }
  }));
  if (!Number.isFinite(min)) { min = 0; max = 1; }
  if (max - min < 1e-6) { max = min + 1; }
  const padY = (max - min) * 0.08;
  min -= padY; max += padY;

  const n = rows.length;
  const X = i => pad.l + (n === 1 ? iw / 2 : (iw * i) / (n - 1));
  const Y = v => pad.t + ih - ((v - min) / (max - min)) * ih;

  ctx.fillStyle = V('--chart-text', '#6b7482');
  ctx.font = '10px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const v = max - ((max - min) * i) / 4;
    const y = pad.t + (ih * i) / 4;
    ctx.fillText(yFmt(v), 4, y + 3);
  }
  ctx.fillText('1', pad.l, h - 4);
  ctx.fillText(String(rows[n - 1].epoch), w - pad.r - 12, h - 4);

  keys.forEach((k, ki) => {
    ctx.strokeStyle = colors[ki];
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let started = false;
    rows.forEach((r, i) => {
      const v = r[k];
      if (!Number.isFinite(v)) return;
      if (!started) { ctx.moveTo(X(i), Y(v)); started = true; }
      else ctx.lineTo(X(i), Y(v));
    });
    ctx.stroke();
  });
}

/* ------------------------------------------------------------------ poll */
function setState(txt, cls) {
  const el = $('mState');
  el.textContent = txt;
  el.className = 'v ' + (cls || '');
}

function renderSeries(series) {
  series = series || [];
  if (series.length) {
    const last = series[series.length - 1];
    $('mEpoch').textContent = last.epoch;
    $('mMap50').textContent = last.mAP50.toFixed(3);
    $('mMap95').textContent = last.mAP50_95.toFixed(3);
    $('mBox').textContent = last.box.toFixed(3);
  }
  drawChart($('chartMap'), series, ['mAP50', 'mAP50_95'],
    ['#58a6ff', '#2ea043'], v => v.toFixed(2));
  drawChart($('chartLoss'), series, ['box', 'cls', 'dfl'],
    ['#d29922', '#f85149', '#8b949e'], v => v.toFixed(1));
  CUR = series;
}

async function selectRun(name) {
  try {
    const r = await api('/api/train/curve?name=' + encodeURIComponent(name));
    VIEW = { name, series: r.series || [] };
    renderSeries(VIEW.series);
    setState('查看 ' + name, '');
    $('logPath').textContent = 'runs/' + name + '/results.csv';
    document.querySelectorAll('#runsTable tbody tr').forEach(tr => {
      tr.classList.toggle('sel', tr.dataset.run === name);
    });
  } catch (e) {
    alert('读取失败: ' + e.message);
  }
}

async function refresh() {
  let s;
  try {
    s = await api('/api/train/status');
  } catch (e) {
    setState('后端异常', '');
    return;
  }
  const series = s.series || [];
  if (s.running) VIEW = null;
  renderSeries(!s.running && VIEW ? VIEW.series : series);

  if (s.running) setState('运行中', 'green');
  else if (s.exit_code === 0) setState('完成', 'green');
  else if (s.exit_code !== null && s.exit_code !== undefined) setState('退出 ' + s.exit_code, '');
  else if (VIEW) setState('查看 ' + VIEW.name, '');
  else setState('空闲', '');

  $('btnStart').disabled = s.running;
  $('btnStop').disabled = !s.running;

  if (s.log) $('logPath').textContent = s.log;
  const lb = $('logBox');
  if (s.tail) {
    const atBottom = lb.scrollHeight - lb.scrollTop - lb.clientHeight < 40;
    lb.textContent = s.tail;
    if (atBottom) lb.scrollTop = lb.scrollHeight;
  }

  if (++RUNS_TICK % 4 === 0) loadRuns();
}

async function loadRuns() {
  try {
    const r = await api('/api/train/runs');
    const tb = document.querySelector('#runsTable tbody');
    tb.innerHTML = '';
    if (!r.runs.length) {
      tb.innerHTML = '<tr><td colspan="6" style="color:var(--fg-dim)">还没有训练记录</td></tr>';
      return;
    }
    r.runs.forEach(x => {
      const tr = document.createElement('tr');
      tr.dataset.run = x.name;
      tr.style.cursor = 'pointer';
      tr.innerHTML = `<td></td><td class="num">${x.epochs}</td>
        <td class="num">${x.best_mAP50.toFixed(4)}</td>
        <td class="num">${x.best_epoch}</td>
        <td class="num">${x.last_mAP50.toFixed(4)}</td>
        <td>${x.has_weights ? '<span class="badgeOk">best.pt</span>' : '—'}</td>`;
      tr.firstElementChild.textContent = x.name;
      tr.onclick = () => selectRun(x.name);
      tb.appendChild(tr);
    });
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ start */
$('btnStart').onclick = async () => {
  const model = $('fModel').value;
  const data = $('fData').value;
  if (!model) { alert('先选权重（模型库可下载）'); return; }
  if (!data) { alert('先选数据集'); return; }
  const body = {
    model, data,
    imgsz: Number($('fImgsz').value),
    batch: Number($('fBatch').value),
    epochs: Number($('fEpochs').value),
    patience: Number($('fPatience').value),
    workers: Number($('fWorkers').value),
    device: $('fDevice').value.trim() || '0',
    name: $('fName').value.trim(),
  };
  $('btnStart').disabled = true;
  try {
    const r = await api('/api/train/start', {
      method: 'POST', body: JSON.stringify(body),
    });
    VIEW = null;
    $('mEpoch').textContent = '—';
    $('mMap50').textContent = '—';
    $('mMap95').textContent = '—';
    $('mBox').textContent = '—';
    $('logBox').textContent = '启动中… pid=' + r.pid;
    setState('启动中', 'green');
    setTimeout(refresh, 600);
  } catch (e) {
    alert('启动失败: ' + e.message);
  } finally {
    $('btnStart').disabled = false;
  }
};

$('btnStop').onclick = async () => {
  if (!confirm('停止训练？已完成的 epoch 会保留在 runs/ 下。')) return;
  try {
    await api('/api/train/stop', { method: 'POST', body: '{}' });
    setState('已停止', '');
  } catch (e) { alert('停止失败: ' + e.message); }
  refresh();
};

$('fImgsz').onchange = fillBatch;
$('fBatch').onchange = updateMemHint;

window.addEventListener('resize', () => {
  drawChart($('chartMap'), CUR, ['mAP50', 'mAP50_95'], ['#58a6ff', '#2ea043'], v => v.toFixed(2));
  drawChart($('chartLoss'), CUR, ['box', 'cls', 'dfl'], ['#d29922', '#f85149', '#8b949e'], v => v.toFixed(1));
});

let CUR = [];
let VIEW = null;
let RUNS_TICK = 0;

(async function boot() {
  try {
    await loadOptions();
  } catch (e) {
    $('memHint').textContent = '初始化失败: ' + e.message;
  }
  await loadRuns();
  await refresh();
  POLL = setInterval(refresh, 1500);
})();
