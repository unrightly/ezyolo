/* Theme: follow system | light | dark.
 *
 * Loaded as a blocking script in <head> so `data-theme` is on <html> before
 * the first paint - otherwise a dark-mode user gets a white flash.
 *
 * The CSS keeps the dark palette on :root and the light one on
 * :root[data-theme="light"], so this file only ever writes "light" or "dark".
 */
(function () {
  var KEY = 'ezyolo.theme';           // 'auto' | 'light' | 'dark'
  var mq = window.matchMedia('(prefers-color-scheme: light)');
  var root = document.documentElement;
  var listeners = [];

  /* Small API for the canvas code: canvases can't inherit CSS colours, so
     they ask for the resolved value and re-read on a theme change. */
  window.ezyoloTheme = {
    cssVar: function (name, fallback) {
      var v = getComputedStyle(document.documentElement)
        .getPropertyValue(name).trim();
      return v || fallback;
    },
    onChange: function (fn) {
      if (typeof fn === 'function') listeners.push(fn);
    }
  };

  var MODES = [
    { id: 'auto',  label: '跟随系统', glyph: '\u25D0' },
    { id: 'light', label: '浅色',     glyph: '\u2600\uFE0E' },
    { id: 'dark',  label: '深色',     glyph: '\u263E' }
  ];

  function pref() {
    try { return localStorage.getItem(KEY) || 'auto'; } catch (e) { return 'auto'; }
  }
  function resolve(p) {
    return p === 'auto' ? (mq.matches ? 'light' : 'dark') : p;
  }

  function apply(p) {
    var t = resolve(p);
    root.setAttribute('data-theme', t);

    var btn = document.getElementById('themeToggle');
    if (btn) {
      var meta = MODES.filter(function (m) { return m.id === p; })[0] || MODES[0];
      btn.dataset.mode = p;
      btn.textContent = meta.glyph;
      btn.title = '主题：' + meta.label;
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-expanded', 'false');
    }

    var menu = document.getElementById('themeMenu');
    if (menu) {
      Array.prototype.forEach.call(menu.children, function (item) {
        item.setAttribute('aria-checked', item.dataset.mode === p ? 'true' : 'false');
      });
    }

    // canvases paint from CSS variables, so they must be told to repaint
    listeners.forEach(function (fn) {
      try { fn(t); } catch (e) { /* one bad listener must not break the rest */ }
    });
  }

  function setPref(p) {
    try { localStorage.setItem(KEY, p); } catch (e) { /* private mode */ }
    apply(p);
  }

  // theme first, before paint
  apply(pref());

  // follow the OS when in auto mode
  var onChange = function () { if (pref() === 'auto') apply('auto'); };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else if (mq.addListener) mq.addListener(onChange);

  /* ------------------------------------------------------------ menu ---- */
  var wrap = null, menu = null, btnEl = null;
  var closeTimer = null;

  function closeMenu(restoreFocus) {
    if (!menu || menu.hidden) return;
    menu.classList.add('closing');
    if (btnEl) btnEl.setAttribute('aria-expanded', 'false');
    closeTimer = setTimeout(function () {
      menu.hidden = true;
      menu.classList.remove('closing');
      if (restoreFocus && btnEl) btnEl.focus();
    }, 140);
  }

  function openMenu() {
    if (!menu) return;
    clearTimeout(closeTimer);
    menu.hidden = false;
    menu.classList.remove('closing');
    if (btnEl) btnEl.setAttribute('aria-expanded', 'true');
  }

  function buildMenu(btn) {
    btnEl = btn;
    wrap = document.createElement('div');
    wrap.id = 'themeWrap';
    btn.parentNode.replaceChild(wrap, btn);
    wrap.appendChild(btn);

    btn.type = 'button';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');

    menu = document.createElement('div');
    menu.id = 'themeMenu';
    menu.className = 'themeMenu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;

    MODES.forEach(function (m) {
      var item = document.createElement('button');
      item.type = 'button';
      item.dataset.mode = m.id;
      item.setAttribute('role', 'menuitemradio');
      item.innerHTML = '<span class="tick">\u2713</span>'
        + '<span class="glyph"></span><span class="lbl"></span>';
      item.querySelector('.glyph').textContent = m.glyph;
      item.querySelector('.lbl').textContent = m.label;
      item.addEventListener('click', function () {
        setPref(m.id);
        closeMenu(true);
      });
      menu.appendChild(item);
    });

    wrap.appendChild(menu);

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.hidden) openMenu(); else closeMenu(true);
    });

    document.addEventListener('pointerdown', function (e) {
      if (!wrap.contains(e.target)) closeMenu(false);
    }, true);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) {
        e.preventDefault();
        closeMenu(true);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var bar = document.getElementById('topbar');
    if (!bar) return;

    var btn = document.createElement('button');
    btn.id = 'themeToggle';
    bar.appendChild(btn);
    buildMenu(btn);
    apply(pref());                    // paints glyph + checked row
  });
})();
