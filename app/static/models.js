'use strict';

const $ = id => document.getElementById(id);
const token = new URLSearchParams(location.search).get('token') || '';

async function api(path, opts = {}) {
  const url = new URL(path, location.origin);
  if (token) url.searchParams.set('token', token);
  const r = await fetch(url, {
    headers: { 'Content-Type': 'application/json' }, ...opts,
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const fmtMB = n => (n / 1e6).toFixed(1) + ' MB';

let DATA = null;
const sel = {};          // family -> selected size
const jobs = {};         // "family-size" -> { id, state, pct, text, info }

function chipState(fam, s) {
  return jobs[`${fam.key}-${s.size}`];
}

function render() {
  const grid = $('famGrid');
  grid.innerHTML = '';
  DATA.families.forEach(fam => {
    const chosen = sel[fam.key] || fam.default_size || fam.sizes[0].size;
    sel[fam.key] = chosen;
    const sizeInfo = fam.sizes.find(s => s.size === chosen) || fam.sizes[0];

    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="head">
        <span class="ttl"></span>
        <span class="lic"></span>
      </div>
      <div class="note"></div>
      <div class="chips"></div>
      <div class="info"></div>
      <div class="actions">
        <div class="progress"><i></i></div>
        <span class="progressTxt">—</span>
      </div>`;
    card.querySelector('.ttl').textContent = fam.label;
    card.querySelector('.lic').textContent = fam.license;
    card.querySelector('.note').textContent = fam.note || '';

    const chips = card.querySelector('.chips');
    fam.sizes.forEach(s => {
      const c = document.createElement('div');
      const jb = chipState(fam, s);
      c.className = 'chipBtn'
        + (s.size === chosen ? ' sel' : '')
        + (s.downloaded ? ' have' : '');
      c.innerHTML = `<span class="dot"></span><span>${s.size}</span>`
        + (s.params_m ? `<span style="color:var(--fg-dim);font-size:11px">${s.params_m}M</span>` : '');
      c.onclick = () => { sel[fam.key] = s.size; render(); };
      if (jb && jb.state === 'downloading') c.title = '下载中…';
      chips.appendChild(c);
    });

    const info = card.querySelector('.info');
    const bits = [];
    bits.push(`文件 <b>${sizeInfo.file}</b>`);
    if (sizeInfo.params_m) bits.push(`参数量 <b>${sizeInfo.params_m}M</b>`);
    bits.push(sizeInfo.downloaded
      ? `状态 <b class="badgeOk">已下载 · ${fmtMB(sizeInfo.bytes)}</b>`
      : '状态 <b>未下载</b>');
    info.innerHTML = bits.join('　·　');

    const bar = card.querySelector('.progress > i');
    const txt = card.querySelector('.progressTxt');
    const jb = chipState(fam, sizeInfo);
    if (jb) {
      bar.style.width = (jb.pct || 0) + '%';
      txt.textContent = jb.text;
      txt.style.color = jb.state === 'error' ? 'var(--red)'
        : jb.state === 'done' ? 'var(--green)' : '';
    } else {
      txt.textContent = sizeInfo.downloaded ? '就绪' : '—';
    }

    const act = card.querySelector('.actions');
    if (!sizeInfo.downloaded) {
      const b = document.createElement('button');
      b.className = 'primary';
      b.textContent = '下载';
      b.onclick = () => startDownload(fam, sizeInfo.size);
      act.insertBefore(b, act.firstChild);
      if (jb && (jb.state === 'downloading' || jb.state === 'verifying')) {
        b.disabled = true;
        b.textContent = '下载中…';
      }
    } else {
      const b = document.createElement('button');
      b.textContent = '去训练 →';
      b.onclick = () => {
        location.href = '/train' + (token ? '?token=' + token : '');
      };
      act.insertBefore(b, act.firstChild);
    }

    grid.appendChild(card);
  });
}

async function loadModels() {
  DATA = await api('/api/models');
  const m = DATA.machine;
  if (m && m.gpu_name) {
    $('machineTag').textContent =
      `GPU: ${m.gpu_name}${m.vram_gb ? ' ' + m.vram_gb + 'G' : ''}`
      + (m.torch ? ` · torch ${m.torch.torch}` : '');
  }
  render();
}

function startDownload(fam, size) {
  const key = `${fam.key}-${size}`;
  if (jobs[key] && (jobs[key].state === 'downloading')) return;
  jobs[key] = { state: 'pending', pct: 0, text: '排队中…' };
  render();
  api('/api/models/download', {
    method: 'POST',
    body: JSON.stringify({ family: fam.key, size }),
  }).then(r => {
    jobs[key] = { id: r.job, state: 'downloading', pct: 0, text: '0%' };
    poll(key);
  }).catch(e => {
    jobs[key] = { state: 'error', pct: 0, text: '失败: ' + e.message };
    render();
  });
}

async function poll(key) {
  const jb = jobs[key];
  if (!jb || !jb.id) return;
  try {
    const j = await api('/api/models/job?id=' + encodeURIComponent(jb.id));
    const mb = (j.bytes / 1e6).toFixed(1);
    const total = j.total ? (j.total / 1e6).toFixed(1) : '?';
    if (j.state === 'downloading') {
      jobs[key] = { id: jb.id, state: j.state, pct: j.pct || 0,
        text: `${mb}/${total} MB · ${j.source}` };
      render();
      setTimeout(() => poll(key), 500);
    } else if (j.state === 'verifying') {
      jobs[key] = { id: jb.id, state: j.state, pct: 100, text: '校验权重…' };
      render();
      setTimeout(() => poll(key), 500);
    } else if (j.state === 'done') {
      const extra = j.warn ? j.warn :
        `${j.task || ''} nc=${j.nc ?? '?'} ${j.params_m ? j.params_m + 'M' : ''}`;
      jobs[key] = { id: jb.id, state: 'done', pct: 100, text: '完成 · ' + extra };
      await loadModels();
    } else {
      jobs[key] = { state: 'error', pct: 0, text: (j.error || '失败').slice(0, 80) };
      render();
    }
  } catch (e) {
    jobs[key] = { state: 'error', pct: 0, text: '轮询失败' };
    render();
  }
}

/* ---------------------------------------------------------- local .pt drop */
function bindUpload() {
  const dz = $('dropPt');
  const fi = $('ptInput');
  dz.onclick = () => fi.click();
  fi.onchange = () => { if (fi.files[0]) upload(fi.files[0]); fi.value = ''; };
  ['dragover', 'dragenter'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.add('hot');
  }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.remove('hot');
  }));
  dz.addEventListener('drop', e => {
    const f = e.dataTransfer.files[0];
    if (f) upload(f);
  });
}

async function upload(file) {
  if (!/\.pt$/i.test(file.name)) {
    $('ptInfo').textContent = '只支持 .pt 文件';
    return;
  }
  $('ptInfo').textContent = `上传中… ${fmtMB(file.size)}`;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const url = '/api/models/upload' + (token ? '?token=' + token : '');
    const r = await fetch(url, { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    $('ptInfo').innerHTML =
      `已存入 <b>${j.file}</b> · ${fmtMB(j.bytes)}`
      + (j.warn ? ` · <span style="color:var(--yellow)">${j.warn}</span>`
        : ` · <span class="badgeOk">${j.task || ''} nc=${j.nc ?? '?'}`
          + `${j.params_m ? ' · ' + j.params_m + 'M' : ''}</span>`);
    await loadModels();
  } catch (e) {
    $('ptInfo').innerHTML = `<span style="color:var(--red)">上传失败: ${e.message}</span>`;
  }
}

(async function boot() {
  bindUpload();
  try {
    await loadModels();
  } catch (e) {
    $('famGrid').innerHTML = `<div class="card">加载失败: ${e.message}</div>`;
  }
})();
