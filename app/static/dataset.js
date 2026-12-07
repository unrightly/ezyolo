'use strict';

const $ = id => document.getElementById(id);
const token = new URLSearchParams(location.search).get('token') || '';
const COLORS = i => `hsl(${(i * 67 + 12) % 360} 88% 58%)`;

/* charts paint with CSS variables so they follow the theme */
const V = (n, fb) => (window.ezyoloTheme ? window.ezyoloTheme.cssVar(n, fb) : fb);

async function api(path, opts = {}) {
  const url = new URL(path, location.origin);
  if (token) url.searchParams.set('token', token);
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

let DS = null;
let STATS = null;

/* --------------------------------------------------------------- charts */
function setup(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function drawBars(cv, labels, values) {
  const { ctx, w, h } = setup(cv);
  if (!values.length) return;
  const pad = { l: 42, r: 12, t: 12, b: 26 };
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const max = Math.max(...values, 1);
  const bw = iw / values.length;

  ctx.strokeStyle = V('--chart-grid', '#22262e');
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (ih * i) / 4;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillStyle = V('--chart-text', '#6b7482'); ctx.font = '10px sans-serif';
    ctx.fillText(String(Math.round(max - (max * i) / 4)), 6, y + 3);
  }

  values.forEach((v, i) => {
    const bh = (v / max) * ih;
    const x = pad.l + bw * i + bw * 0.18;
    const y = pad.t + ih - bh;
    ctx.fillStyle = COLORS(i);
    ctx.fillRect(x, y, bw * 0.64, bh);
    ctx.fillStyle = V('--chart-value', '#d7dae0');
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(v), x + bw * 0.32, y - 3);
    ctx.fillStyle = V('--chart-text', '#8b929e');
    ctx.font = '10.5px sans-serif';
    const t = labels[i].length > 8 ? labels[i].slice(0, 8) + '…' : labels[i];
    ctx.fillText(t, x + bw * 0.32, h - 8);
    ctx.textAlign = 'left';
  });
}

function drawScatter(cv, pts) {
  const { ctx, w, h } = setup(cv);
  const pad = { l: 42, r: 12, t: 12, b: 26 };
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;

  ctx.strokeStyle = V('--chart-grid', '#22262e');
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (ih * i) / 4;
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillStyle = V('--chart-text', '#6b7482'); ctx.font = '10px sans-serif';
    ctx.fillText((100 - i * 25) + '%', 4, y + 3);
  }
  ctx.fillStyle = V('--chart-text', '#6b7482');
  ctx.fillText('宽 →', w - pad.r - 34, h - 8);
  ctx.save();
  ctx.translate(12, pad.t + 30);
  ctx.fillText('高 ↓', 0, 0);
  ctx.restore();

  if (!pts.length) {
    ctx.fillStyle = V('--chart-text', '#5b6472'); ctx.font = '12px sans-serif';
    ctx.fillText('没有标注数据', pad.l + 10, pad.t + ih / 2);
    return;
  }
  // reference lines: 416 px equivalent sizes
  [[0.05, '#2c313a'], [0.1, '#39414d']].forEach(([f, c]) => {
    ctx.strokeStyle = c; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(pad.l, pad.t + ih - f * ih);
    ctx.lineTo(pad.l + f * iw, pad.t + ih); ctx.stroke();
    ctx.setLineDash([]);
  });

  pts.forEach(([pw, ph]) => {
    const x = pad.l + Math.min(pw / 1000, 1) * iw;
    const y = pad.t + ih - Math.min(ph / 1000, 1) * ih;
    ctx.fillStyle = V('--chart-point', 'rgba(88,166,255,0.55)');
    ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  });
}

/* ------------------------------------------------------------------ data */
function statCard(k, v, cls) {
  return `<div class="metric"><div class="k">${k}</div>
    <div class="v ${cls || ''}">${v}</div></div>`;
}

async function load() {
  const st = await api('/api/state');
  const sel = $('dsSel');
  sel.innerHTML = '';
  st.datasets.forEach(d => {
    const o = document.createElement('option');
    o.value = d.name;
    o.textContent = `${d.name} (${d.images} 图 / ${d.nc} 类)`;
    sel.appendChild(o);
  });
  if (!st.datasets.length) {
    $('statCards').innerHTML = '<div class="info">还没有数据集</div>';
    return;
  }
  if (DS && st.datasets.some(d => d.name === DS)) sel.value = DS;
  DS = sel.value;
  await loadStats();
}

async function loadStats() {
  STATS = await api('/api/stats?ds=' + encodeURIComponent(DS));
  const s = STATS;
  const total = s.per_class.reduce((a, b) => a + b, 0);
  const splitTxt = Object.entries(s.splits).map(([k, v]) => `${k} ${v}`).join(' / ');
  $('statCards').innerHTML =
    statCard('图片', splitTxt) +
    statCard('实例', total) +
    statCard('已标注', s.status.labeled, 'green') +
    statCard('未标注', s.status.empty + s.status.emptyfile) +
    statCard('异常', s.status.invalid, s.status.invalid ? 'blue' : '');

  drawBars($('cvClass'), s.classes, s.per_class);
  drawScatter($('cvSize'), s.sizes_permille || []);
  advice(s);
}

function advice(s) {
  const pts = s.sizes_permille || [];
  if (!pts.length) { $('adviceBody').textContent = '没有框数据'; return; }
  const short = pts.map(([w, h]) => Math.min(w, h) / 1000).sort((a, b) => a - b);
  const med = short[Math.floor(short.length / 2)];
  const p10 = short[Math.floor(short.length * 0.1)];
  const med416 = med * 416, p10_416 = p10 * 416, med640 = med * 640;

  let verdict, cls;
  if (med416 < 12) { verdict = '目标偏小，416 会掉点，建议 640'; cls = 'warn'; }
  else if (med416 < 20) { verdict = '目标中等偏小，416 可用但 640 更稳'; cls = 'warn'; }
  else { verdict = '目标尺度合适，416 够用'; cls = 'ok'; }

  $('sizeAdvice').innerHTML = `<span class="${cls}" style="font-size:12px">${verdict}</span>`;
  $('adviceBody').innerHTML =
    `框短边（归一化）中位数 <b>${(med * 100).toFixed(1)}%</b>，10% 分位 <b>${(p10 * 100).toFixed(1)}%</b><br>` +
    `换算成像素：416 输入 → 中位 <b>${med416.toFixed(1)}px</b>、最小 10% 约 <b>${p10_416.toFixed(1)}px</b>；` +
    `640 输入 → 中位 <b>${med640.toFixed(1)}px</b><br>` +
    `<span style="color:var(--fg-dim)">经验值：短边 &lt;12px 基本学不到，12–20px 勉强，&gt;20px 舒服。</span>`;
}

/* ------------------------------------------------------------------ scan */
const LABELS = {
  missing_label: '有图无标签（会当负样本）',
  empty_label: '标签为空（0 框）',
  bad_class: '类别越界',
  bad_coord: '坐标越界',
  tiny_box: '超小框（面积 &lt;0.02%）',
  extreme_aspect: '极端长宽比（&gt;8:1）',
  duplicate: '疑似重复图',
  corrupt: '无法解码',
};
const HINTS = {
  missing_label: '如果这些图确实没有目标，可以留作负样本；否则是漏标。',
  empty_label: '空 txt 和有图无标签等价，ultralytics 会当背景图。',
  bad_class: '类别 id ≥ 数据集类别数，训练会直接报错或错位。',
  bad_coord: '框超出图像边界，训练会裁切或报错。',
  tiny_box: '框太小，416 分辨率下会退化成噪声。',
  extreme_aspect: '细长框通常是标注拖歪了。',
  duplicate: '重复图会让验证集指标虚高。',
  corrupt: '文件损坏，训练会崩。',
};

async function scan() {
  $('btnScan').disabled = true;
  $('scanStatus').textContent = '扫描中…（逐张算哈希，图多会慢）';
  $('scanBody').innerHTML = '<div class="info">扫描中…</div>';
  try {
    const r = await api('/api/scan', {
      method: 'POST', body: JSON.stringify({ ds: DS }),
    });
    const bad = Object.values(r.counts).reduce((a, b) => a + b, 0);
    $('scanSummary').innerHTML = bad
      ? `<span style="color:var(--yellow)">发现 ${bad} 项问题 / 共 ${r.total} 张</span>`
      : `<span class="badgeOk">未发现问题 / 共 ${r.total} 张</span>`;
    $('scanStatus').textContent = '';

    const body = $('scanBody');
    body.innerHTML = '';
    Object.entries(LABELS).forEach(([k, label]) => {
      const n = r.counts[k] || 0;
      if (!n) return;
      const box = document.createElement('div');
      box.className = 'scanItem';
      const head = document.createElement('div');
      head.className = 'scanHead';
      head.innerHTML = `<span class="dot" style="background:var(--yellow)"></span>
        <b>${label}</b><span class="cnt">${n}</span><span class="hint"></span>`;
      head.querySelector('.hint').textContent = HINTS[k] || '';
      const list = document.createElement('div');
      list.className = 'scanList';
      const items = r.issues[k] || [];
      list.textContent = items.map(it =>
        it.names ? it.names.join('  =  ') : `${it.split || ''}/${it.name}`
      ).join('\n');
      head.onclick = () => { list.hidden = !list.hidden; };
      box.appendChild(head);
      box.appendChild(list);
      list.hidden = true;
      body.appendChild(box);
    });
    if (!body.children.length) {
      body.innerHTML = '<div class="info badgeOk">全部检查项通过，可以开始训练。</div>';
    }
  } catch (e) {
    $('scanBody').innerHTML = `<div class="info" style="color:var(--red)">体检失败: ${e.message}</div>`;
    $('scanStatus').textContent = '';
  } finally {
    $('btnScan').disabled = false;
  }
}

$('dsSel').onchange = () => { DS = $('dsSel').value; loadStats(); };
$('btnReload').onclick = () => loadStats();
$('btnScan').onclick = scan;

window.addEventListener('resize', () => {
  if (!STATS) return;
  drawBars($('cvClass'), STATS.classes, STATS.per_class);
  drawScatter($('cvSize'), STATS.sizes_permille || []);
});

(async function boot() {
  try {
    await load();
  } catch (e) {
    $('statCards').innerHTML = `<div class="info" style="color:var(--red)">加载失败: ${e.message}</div>`;
  }
})();
