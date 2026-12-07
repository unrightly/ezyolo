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

var W_ALL = [];
var W_Q = '';
var W_SEL = new Set();

function visibleWeights() {
  var q = W_Q.trim().toLowerCase();
  return q ? W_ALL.filter(function (w) { return w.name.toLowerCase().indexOf(q) >= 0; }) : W_ALL;
}

function syncBar() {
  var vis = visibleWeights();
  var sel = vis.filter(function (w) { return W_SEL.has(w.path); }).length;

  var all = document.getElementById('wAll');
  if (all) {
    all.checked = vis.length > 0 && sel === vis.length;
    all.indeterminate = sel > 0 && sel < vis.length;
    all.disabled = vis.length === 0;
  }
  var info = document.getElementById('wSelInfo');
  if (info) info.textContent = '已选 ' + sel;

  var del = document.getElementById('wDelSel');
  if (del) {
    del.disabled = sel === 0;
    if (!del.dataset.armed) del.textContent = '删除选中';
  }
}

function renderWeights() {
  var box = $('weightsList');
  if (!box) return;

  // a selection that is not on screen must not linger
  var paths = {};
  W_ALL.forEach(function (w) { paths[w.path] = 1; });
  W_SEL.forEach(function (p) { if (!paths[p]) W_SEL.delete(p); });

  var list = visibleWeights();
  box.innerHTML = '';

  if (!W_ALL.length) {
    box.innerHTML = '<div class="wRow"><span class="wName" style="color:var(--label-3)">还没有权重</span></div>';
    $('wSummary').textContent = '';
    syncBar();
    return;
  }
  if (!list.length) {
    box.innerHTML = '<div class="wRow"><span class="wName" style="color:var(--label-3)">没有匹配的权重</span></div>';
    $('wSummary').textContent = '0 / ' + W_ALL.length;
    syncBar();
    return;
  }

  var total = 0;
  list.forEach(function (w) {
    total += w.bytes;
    var row = document.createElement('div');
    row.className = 'wRow' + (W_SEL.has(w.path) ? ' sel' : '');
    row.innerHTML = '<input type="checkbox" class="wPick">'
      + '<span class="wName"></span><span class="wSrc"></span>'
      + '<span class="wSize"></span><button class="mini">删除</button>';
    row.querySelector('.wName').textContent = w.name;
    row.querySelector('.wSrc').textContent = w.name.indexOf('/') >= 0 ? '训练产物' : '预训练';
    row.querySelector('.wSize').textContent = fmtMB(w.bytes);

    var pick = row.querySelector('.wPick');
    pick.checked = W_SEL.has(w.path);
    pick.onchange = function () {
      if (pick.checked) W_SEL.add(w.path); else W_SEL.delete(w.path);
      row.classList.toggle('sel', pick.checked);
      syncBar();
    };
    // clicking anywhere else on the row toggles too
    row.addEventListener('click', function (e) {
      if (e.target === pick || e.target.tagName === 'BUTTON') return;
      pick.checked = !pick.checked;
      pick.dispatchEvent(new Event('change'));
    });

    var btn = row.querySelector('button.mini');
    var armed = false, timer = null;
    btn.onclick = async function () {
      if (!armed) {
        armed = true;
        btn.textContent = '确认删除';
        btn.classList.add('danger');
        timer = setTimeout(function () {
          if (!armed) return;
          armed = false;
          btn.textContent = '删除';
          btn.classList.remove('danger');
        }, 3000);
        return;
      }
      clearTimeout(timer);
      armed = false;
      btn.disabled = true;
      btn.textContent = '删除中…';
      try {
        await api('/api/weights/delete', {
          method: 'POST', body: JSON.stringify({ paths: [w.path] }),
        });
      } catch (e) {
        btn.disabled = false;
        btn.textContent = '失败';
        btn.title = e.message;
        return;
      }
      W_SEL.delete(w.path);
      await loadModels();
    };
    box.appendChild(row);
  });

  $('wSummary').textContent = W_Q.trim()
    ? list.length + ' / ' + W_ALL.length + ' 个 · ' + fmtMB(total)
    : W_ALL.length + ' 个 · ' + fmtMB(W_ALL.reduce(function (a, w) { return a + w.bytes; }, 0));
  syncBar();
}

async function loadWeights() {
  try {
    const r = await api('/api/weights');
    W_ALL = r.weights || [];
  } catch (e) {
    const box = $('weightsList');
    if (box) box.innerHTML = '<div class="wRow"><span class="wName">读取失败: ' + e.message + '</span></div>';
    return;
  }
  renderWeights();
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
  loadWeights();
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

  var search = document.getElementById('wSearch');
  if (search) {
    search.addEventListener('input', function () {
      W_Q = search.value;
      W_SEL.clear();                 // filtered-out rows must not stay selected
      var clear = document.getElementById('wClear');
      if (clear) clear.hidden = !W_Q;
      renderWeights();
    });
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { search.value = ''; search.dispatchEvent(new Event('input')); }
    });
  }
  var clearBtn = document.getElementById('wClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      search.value = '';
      search.dispatchEvent(new Event('input'));
      search.focus();
    });
  }

  var all = document.getElementById('wAll');
  if (all) {
    all.addEventListener('change', function () {
      var vis = visibleWeights();
      if (all.checked) vis.forEach(function (w) { W_SEL.add(w.path); });
      else W_SEL.clear();
      renderWeights();
    });
  }

  var delSel = document.getElementById('wDelSel');
  if (delSel) {
    var armed = false, timer = null;
    delSel.addEventListener('click', async function () {
      var vis = visibleWeights().filter(function (w) { return W_SEL.has(w.path); });
      if (!vis.length) return;

      if (!armed) {                  // two-step: nothing is destroyed on the first click
        armed = true;
        delSel.dataset.armed = '1';
        delSel.textContent = '确认删除 ' + vis.length + ' 项';
        timer = setTimeout(function () {
          armed = false;
          delete delSel.dataset.armed;
          delSel.textContent = '删除选中';
          syncBar();
        }, 3000);
        return;
      }

      clearTimeout(timer);
      armed = false;
      delete delSel.dataset.armed;
      delSel.disabled = true;
      delSel.textContent = '删除中…';
      try {
        var r = await api('/api/weights/delete', {
          method: 'POST',
          body: JSON.stringify({ paths: vis.map(function (w) { return w.path; }) }),
        });
        vis.forEach(function (w) { W_SEL.delete(w.path); });
        await loadModels();
        if (r.errors && r.errors.length) {
          delSel.textContent = '部分失败';
          delSel.title = r.errors.map(function (e) { return e.path + ': ' + e.error; }).join(' | ');
        }
      } catch (e) {
        delSel.disabled = false;
        delSel.textContent = '失败';
        delSel.title = e.message;
      }
    });
  }

  try {
    await loadModels();
  } catch (e) {
    $('famGrid').innerHTML = `<div class="card">加载失败: ${e.message}</div>`;
  }
})();
