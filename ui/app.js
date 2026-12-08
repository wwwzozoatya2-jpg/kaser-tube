(function () {
  'use strict';
  const invoke = window.__TAURI__ && window.__TAURI__.core ? window.__TAURI__.core.invoke : null;
  const $ = (s) => document.querySelector(s);
  const view = $('#view');
  let tab = 'home';
  let lastQuery = '';

  const store = {
    get key() { return localStorage.getItem('kt_key') || ''; },
    set key(v) { localStorage.setItem('kt_key', v); },
    get region() { return localStorage.getItem('kt_region') || 'EG'; },
    set region(v) { localStorage.setItem('kt_region', v); },
    get history() { try { return JSON.parse(localStorage.getItem('kt_hist') || '[]'); } catch (e) { return []; } },
    set history(v) { localStorage.setItem('kt_hist', JSON.stringify(v)); },
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), 2500); }

  function dur(iso) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
    if (!m) return '';
    const h = +(m[1] || 0), mi = +(m[2] || 0), s = +(m[3] || 0);
    const p = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + p(mi) + ':' + p(s) : mi + ':' + p(s);
  }
  function views(n) {
    n = +n; if (!n && n !== 0) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + ' مليون مشاهدة';
    if (n >= 1e3) return Math.round(n / 1e3) + ' ألف مشاهدة';
    return n + ' مشاهدة';
  }
  function ago(iso) {
    const d = (Date.now() - new Date(iso).getTime()) / 1000;
    if (!d || d < 0) return '';
    const u = [[31536000, 'سنة'], [2592000, 'شهر'], [604800, 'أسبوع'], [86400, 'يوم'], [3600, 'ساعة'], [60, 'دقيقة']];
    for (const [s, n] of u) if (d >= s) return 'من ' + Math.floor(d / s) + ' ' + n;
    return 'الآن';
  }

  function cards(items) {
    return items.map((v) =>
      '<a class="card" data-id="' + esc(v.id) + '"><div class="thumb"><img loading="lazy" src="' + esc(v.thumb) + '" alt="">' +
      (dur(v.duration) ? '<span class="dur">' + dur(v.duration) + '</span>' : '') + '</div>' +
      '<div class="t">' + esc(v.title) + '</div><div class="m">' + esc(v.channel) + ' · ' + views(v.views) + ' · ' + ago(v.published) + '</div></a>'
    ).join('');
  }

  function errText(e) {
    const s = String(e);
    if (s === 'no_key') return 'محتاج مفتاح YouTube API. افتح الإعدادات وحطه.';
    if (/quota/i.test(s)) return 'خلصت حصة اليوم من YouTube API (بتتجدد الساعة 10 صباحًا بتوقيت القاهرة تقريبًا).\n' + s;
    if (/keyInvalid|API key not valid|400/.test(s)) return 'المفتاح غير صحيح أو غير مفعّل لـ YouTube Data API v3.\n' + s;
    return s;
  }

  let items = [];
  let next = null;

  async function load(kind, append) {
    if (!invoke) { view.innerHTML = '<div class="err">التطبيق لازم يشتغل داخل Kaser Tube.</div>'; return; }
    if (!append) { view.innerHTML = '<div class="empty">جاري التحميل…</div>'; items = []; next = null; }
    try {
      const r = kind === 'home'
        ? await invoke('trending', { key: store.key, region: store.region })
        : await invoke('search', { key: store.key, query: lastQuery, page: append ? next : null });
      items = items.concat(r.items || []);
      next = r.next || null;
      renderList(kind);
    } catch (e) {
      view.innerHTML = '<div class="err">' + esc(errText(e)).replace(/\n/g, '<br>') + '</div>';
    }
  }

  function renderList(kind) {
    if (!items.length) { view.innerHTML = '<div class="empty">مفيش نتائج.</div>'; return; }
    view.innerHTML = cards(items) + (next && kind === 'search' ? '<button class="more">المزيد</button>' : '');
    const more = view.querySelector('.more');
    if (more) more.onclick = () => load('search', true);
  }

  function renderHistory() {
    const h = store.history;
    view.innerHTML = h.length ? cards(h) : '<div class="empty">السجل فاضي. بيتحفظ على الجهاز بس.</div>';
  }

  function renderSettings() {
    view.innerHTML =
      '<div class="set"><label>مفتاح YouTube Data API v3</label><input id="k" type="password" autocomplete="off" value="' + esc(store.key) + '" placeholder="AIza…">' +
      '<label>الدولة (للترند)</label><input id="rg" maxlength="2" value="' + esc(store.region) + '">' +
      '<button id="save">حفظ</button>' +
      '<p class="empty">المفتاح بيتخزّن على الجهاز ده بس.<br>إزاي تجيبه:</p><ol>' +
      '<li>افتح console.cloud.google.com وأنشئ مشروع.</li>' +
      '<li>APIs &amp; Services ← Library ← YouTube Data API v3 ← Enable.</li>' +
      '<li>Credentials ← Create credentials ← API key.</li>' +
      '<li>انسخ المفتاح وحطه هنا.</li></ol></div>';
    $('#save').onclick = () => {
      store.key = $('#k').value.trim();
      store.region = ($('#rg').value.trim() || 'EG').toUpperCase();
      toast('اتحفظ');
      setTab('home');
    };
  }

  function setTab(t) {
    tab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    if (t === 'home') { store.key ? load('home') : renderSettings(); }
    else if (t === 'search') { lastQuery ? load('search') : (view.innerHTML = '<div class="empty">اكتب اللي عايزه فوق.</div>'); }
    else if (t === 'history') renderHistory();
    else renderSettings();
  }

  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
  $('#searchForm').onsubmit = (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (!q) return;
    $('#q').blur();
    lastQuery = q;
    tab = 'search';
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'search'));
    load('search');
  };
  view.addEventListener('click', (e) => {
    const c = e.target.closest('.card');
    if (!c) return;
    const id = c.dataset.id;
    const v = items.find((x) => x.id === id) || store.history.find((x) => x.id === id);
    openVideo(id, v);
  });

  // ---- player and gestures ----
  const frame = $('#yt');
  let playerState = -1;
  let vol = +(localStorage.getItem('kt_vol') || 100);
  let bright = +(localStorage.getItem('kt_bright') || 1);

  function cmd(func, args) {
    try { frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func: func, args: args || [] }), '*'); } catch (e) {}
  }
  window.addEventListener('message', (e) => {
    if (!/youtube(-nocookie)?\.com$/.test(new URL(e.origin).hostname)) return;
    try {
      const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      if (d.event === 'onStateChange') playerState = d.info;
      else if (d.event === 'infoDelivery' && d.info && typeof d.info.playerState === 'number') playerState = d.info.playerState;
    } catch (err) {}
  });
  frame.addEventListener('load', () => {
    try { frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*'); } catch (e) {}
    cmd('setVolume', [vol]);
  });

  function applyBright() { $('#dim').style.opacity = String(Math.max(0, Math.min(0.85, 1 - bright))); }
  applyBright();

  function hud(text) {
    const h = $('#hud');
    h.textContent = text;
    h.classList.remove('hidden');
    clearTimeout(hud.h);
    hud.h = setTimeout(() => h.classList.add('hidden'), 700);
  }

  function gesture(el, onMove, onTap) {
    let y0 = 0, t0 = 0, base = 0, moved = false;
    el.addEventListener('touchstart', (e) => {
      y0 = e.touches[0].clientY; t0 = Date.now(); moved = false; base = onMove.start();
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      const dy = y0 - e.touches[0].clientY;
      if (Math.abs(dy) > 8) moved = true;
      if (moved) onMove.set(base, dy / (el.clientHeight || 200));
      e.preventDefault();
    }, { passive: false });
    el.addEventListener('touchend', () => {
      if (!moved && Date.now() - t0 < 350) onTap();
    });
  }
  const toggle = () => cmd(playerState === 1 ? 'pauseVideo' : 'playVideo');
  gesture($('#gl'), {
    start: () => bright,
    set: (b, d) => { bright = Math.max(0.15, Math.min(1, b + d * 1.2)); localStorage.setItem('kt_bright', bright); applyBright(); hud('☀ ' + Math.round(bright * 100) + '%'); },
  }, toggle);
  gesture($('#gr'), {
    start: () => vol,
    set: (b, d) => { vol = Math.max(0, Math.min(100, Math.round(b + d * 120))); localStorage.setItem('kt_vol', vol); cmd('setVolume', [vol]); hud('🔊 ' + vol + '%'); },
  }, toggle);

  let watching = false;
  function openVideo(id, v) {
    if (!id) return;
    playerState = -1;
    frame.src = 'https://www.youtube.com/embed/' + encodeURIComponent(id) +
      '?autoplay=1&playsinline=1&rel=0&enablejsapi=1&origin=' + encodeURIComponent(location.origin);
    $('#watch').classList.remove('hidden');
    $('#info').innerHTML = v ? infoHtml(v) : '';
    if (v) {
      const h = store.history.filter((x) => x.id !== id);
      h.unshift(v);
      store.history = h.slice(0, 100);
    }
    if (!watching) { history.pushState({ w: 1 }, ''); watching = true; }
    if (invoke && store.key) {
      invoke('video', { key: store.key, id: id }).then((full) => {
        if (full && !$('#watch').classList.contains('hidden')) $('#info').innerHTML = infoHtml(full);
      }).catch(() => {});
    }
  }
  function infoHtml(v) {
    return '<h2>' + esc(v.title) + '</h2><div class="m">' + esc(v.channel) + ' · ' + views(v.views) + ' · ' + ago(v.published) + '</div><div class="desc">' + esc(v.description) + '</div>';
  }
  function closeVideo() {
    $('#watch').classList.add('hidden');
    frame.src = 'about:blank';
    watching = false;
  }
  $('#back').onclick = () => { if (watching) history.back(); else closeVideo(); };
  window.addEventListener('popstate', () => { if (watching) closeVideo(); });

  setTab('home');
})();
