(function () {
  'use strict';
  const invoke = window.__TAURI__ && window.__TAURI__.core ? window.__TAURI__.core.invoke : null;
  const $ = (s) => document.querySelector(s);
  const view = $('#view');
  let tab = 'home';
  let lastQuery = '';
  let items = [];
  let next = null;

  // Public by design (it is visible in every OAuth request), so it ships with the app.
  const DEFAULT_WEB_CLIENT_ID = '1055110368783-d0db9ekn9tjib7ei029qm59le9enme23.apps.googleusercontent.com';

  const store = {
    get key() { return localStorage.getItem('kt_key') || ''; },
    set key(v) { localStorage.setItem('kt_key', v); },
    get region() { return localStorage.getItem('kt_region') || 'EG'; },
    set region(v) { localStorage.setItem('kt_region', v); },
    get clientId() { return localStorage.getItem('kt_clientid') || DEFAULT_WEB_CLIENT_ID; },
    set clientId(v) { localStorage.setItem('kt_clientid', v); },
  };

  function readList(k) { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function writeList(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  // ---- watch history: everything stays on this device ----
  const HIST_MAX = 200;
  function histLoad() {
    const raw = readList('kt_hist');
    let changed = false;
    const now = Date.now();
    const out = [];
    raw.forEach((v, i) => {
      if (!v || !v.id) return;
      if (!v.at) { v.at = now - (i + 1) * 60000; changed = true; }
      if (typeof v.pos !== 'number') { v.pos = 0; changed = true; }
      if (typeof v.dur !== 'number') { v.dur = 0; changed = true; }
      out.push(v);
    });
    if (changed) writeList('kt_hist', out);
    return out;
  }
  function histSave(list) { writeList('kt_hist', list.slice(0, HIST_MAX)); }
  function histFind(id) { return histLoad().find((v) => v.id === id) || null; }
  function histTouch(v) {
    if (!v || !v.id) return;
    const list = histLoad().filter((x) => x.id !== v.id);
    const prev = histFind(v.id);
    list.unshift({
      id: v.id, title: v.title || '', channel: v.channel || '', channelId: v.channelId || '',
      thumb: v.thumb || '', duration: v.duration || '', published: v.published || '', views: v.views || '',
      at: Date.now(), pos: prev ? prev.pos : 0, dur: prev ? prev.dur : 0,
    });
    histSave(list);
  }
  function histProgress(id, pos, dur) {
    const list = histLoad();
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return;
    if (pos > 0) list[i].pos = Math.round(pos);
    if (dur > 0) list[i].dur = Math.round(dur);
    histSave(list);
  }
  function histRemove(id) { histSave(histLoad().filter((x) => x.id !== id)); }
  function histClear() { writeList('kt_hist', []); }

  // ---- search history ----
  const SEARCH_MAX = 25;
  function searches() { return readList('kt_searches').filter((s) => s && s.q); }
  function searchRemember(q) {
    q = String(q || '').trim();
    if (!q) return;
    const list = searches().filter((s) => s.q.toLowerCase() !== q.toLowerCase());
    list.unshift({ q: q, at: Date.now() });
    writeList('kt_searches', list.slice(0, SEARCH_MAX));
  }
  function searchRemove(q) { writeList('kt_searches', searches().filter((s) => s.q !== q)); }
  function searchClear() { writeList('kt_searches', []); }


  // ---- Google Takeout import: his own export, read on the device ----
  // Takeout writes one record per event: header, title, titleUrl, subtitles, time,
  // products, activityControls, and details ("From Google Ads") on ads.
  const WATCH_VERBS = ['Watched', 'شاهدت', 'Seen', 'Vu', 'Viste', 'Gesehen', 'Assistiu', 'Odiya'];
  const SEARCH_VERBS = ['Searched for', 'بحثت عن', 'Recherche de', 'Gesucht nach', 'Pesquisou por', 'Buscou por'];
  function stripVerb(title, verbs) {
    let t = String(title || '').trim();
    for (const v of verbs) {
      if (t.toLowerCase().startsWith(v.toLowerCase() + ' ')) return t.slice(v.length).trim();
    }
    return t;
  }
  function videoIdOf(url) {
    try {
      const u = new URL(String(url || ''));
      const v = u.searchParams.get('v');
      if (v) return v;
      const m = /\/shorts\/([\w-]{6,})/.exec(u.pathname || '');
      return m ? m[1] : '';
    } catch (e) { return ''; }
  }
  function searchOf(entry) {
    try {
      const u = new URL(String(entry.titleUrl || ''));
      const q = u.searchParams.get('search_query');
      if (q) return q;
    } catch (e) {}
    const t = stripVerb(entry.title, SEARCH_VERBS);
    return t && t !== String(entry.title || '') ? t : '';
  }

  function parseTakeout(records) {
    const watch = [], search = [];
    (Array.isArray(records) ? records : []).forEach((e) => {
      if (!e || typeof e !== 'object') return;
      if (typeof e.details === 'string' && /google ads/i.test(e.details)) return;
      const at = Date.parse(e.time || '');
      if (!at) return;
      const url = String(e.titleUrl || '');
      const id = url.includes('/watch') || url.includes('/shorts/') ? videoIdOf(url) : '';
      if (id) {
        const sub = Array.isArray(e.subtitles) && e.subtitles[0] ? e.subtitles[0] : {};
        const chUrl = String(sub.url || '');
        const chId = /channel\/(UC[\w-]{20,})/.exec(chUrl);
        watch.push({
          id: id,
          title: stripVerb(e.title, WATCH_VERBS),
          channel: String(sub.name || ''),
          channelId: chId ? chId[1] : '',
          thumb: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
          duration: '', published: '', views: '',
          at: at, pos: 0, dur: 0,
        });
        return;
      }
      const q = searchOf(e);
      if (q) search.push({ q: q, at: at });
    });
    return { watch: watch, search: search };
  }

  function mergeImport(parsed) {
    const byId = {};
    const list = histLoad();
    list.forEach((v) => { byId[v.id] = v; });
    let added = 0;
    parsed.watch.sort((a, b) => b.at - a.at).slice(0, 500).forEach((v) => {
      const old = byId[v.id];
      if (old) {
        if (v.at > (old.at || 0)) old.at = v.at;
        if (!old.channel && v.channel) old.channel = v.channel;
        if (!old.channelId && v.channelId) old.channelId = v.channelId;
      } else {
        byId[v.id] = v;
        added++;
      }
    });
    const merged = Object.keys(byId).map((k) => byId[k]).sort((a, b) => (b.at || 0) - (a.at || 0));
    histSave(merged);

    const known = {};
    const sList = searches();
    sList.forEach((s) => { known[s.q.toLowerCase()] = s; });
    let sAdded = 0;
    parsed.search.sort((a, b) => b.at - a.at).slice(0, 300).forEach((s) => {
      const k = s.q.toLowerCase();
      if (!known[k]) { known[k] = { q: s.q, at: s.at }; sAdded++; }
    });
    const sMerged = Object.keys(known).map((k) => known[k]).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, SEARCH_MAX);
    writeList('kt_searches', sMerged);
    return { watch: added, search: sAdded };
  }

  function importFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    let pending = list.length;
    const all = { watch: [], search: [] };
    let failed = 0;
    list.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = parseTakeout(JSON.parse(String(reader.result || '[]')));
          all.watch = all.watch.concat(parsed.watch);
          all.search = all.search.concat(parsed.search);
        } catch (e) { failed++; }
        if (--pending === 0) {
          if (!all.watch.length && !all.search.length) {
            toast(failed ? 'الملف مش JSON صالح. نزّل الـ Takeout بصيغة JSON.' : 'مفيش سجل في الملف.');
            return;
          }
          const got = mergeImport(all);
          toast('اتضاف ' + got.watch + ' فيديو و ' + got.search + ' بحث');
          renderSettings();
        }
      };
      reader.onerror = () => { failed++; if (--pending === 0) toast('مقدرتش أقرأ الملف.'); };
      reader.readAsText(file);
    });
  }

  // ---- small helpers ----
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), 2500); }
  function dur(iso) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
    if (!m) return '';
    const h = +(m[1] || 0), mi = +(m[2] || 0), s = +(m[3] || 0);
    const p = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + p(mi) + ':' + p(s) : mi + ':' + p(s);
  }
  function secs(iso) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
    if (!m) return 0;
    return +(m[1] || 0) * 3600 + +(m[2] || 0) * 60 + +(m[3] || 0);
  }
  function clock(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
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
  function errText(e) {
    const s = String(e);
    if (s === 'no_key') return 'محتاج مفتاح YouTube API. افتح الإعدادات وحطه.';
    if (/quota/i.test(s)) return 'خلصت حصة اليوم من YouTube API (بتتجدد الساعة 10 صباحًا بتوقيت القاهرة تقريبًا).\n' + s;
    if (/keyInvalid|API key not valid|400/.test(s)) return 'المفتاح غير صحيح أو غير مفعّل لـ YouTube Data API v3.\n' + s;
    return s;
  }

  // ---- local taste profile, built only from this device's history ----
  const STOP = ('في من على عن الى إلى مع هذا هذه ذلك التي الذي اللي كان كانت يكون مش ما لا أن ان أو او ثم كل بعد قبل بين حتى عند قد لقد هو هي هم انا أنا احنا نحن انت أنت كيف ايه إيه فيديو video the a an and or of to in for on with is are was were this that these those my your how what why best new full official').split(' ');
  function tokens(title) {
    return String(title || '').toLowerCase()
      .replace(/[^\p{L}\p{N} ]+/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 2 && !STOP.includes(t))
      .slice(0, 24);
  }
  function affinity() {
    const list = histLoad().slice(0, 120);
    const now = Date.now();
    const ch = {}, kw = {};
    list.forEach((v) => {
      const days = Math.max(0, (now - (v.at || now)) / 86400000);
      const w = 1 / (1 + days / 10);
      if (v.channelId) ch[v.channelId] = (ch[v.channelId] || 0) + w;
      tokens(v.title).forEach((t) => { kw[t] = (kw[t] || 0) + w * 0.5; });
    });
    return { ch: ch, kw: kw };
  }
  function topChannels(n) {
    const ch = affinity().ch;
    return Object.keys(ch).sort((a, b) => ch[b] - ch[a]).slice(0, n);
  }
  function score(v, aff, watched) {
    let s = 0;
    if (v.channelId && aff.ch[v.channelId]) s += aff.ch[v.channelId] * 3;
    tokens(v.title).forEach((t) => { if (aff.kw[t]) s += aff.kw[t] * 1.2; });
    const days = (Date.now() - new Date(v.published || 0).getTime()) / 86400000;
    if (days >= 0 && days < 30) s += (30 - days) / 30;
    if (watched[v.id]) s -= 50;
    return s;
  }

  // ---- cards ----
  function cards(list, opts) {
    opts = opts || {};
    return list.map((v) => {
      const d = dur(v.duration) || (v.dur ? clock(v.dur) : '');
      const pct = opts.progress && v.dur > 0 && v.pos > 0 ? Math.min(100, (v.pos / v.dur) * 100) : 0;
      return '<a class="card' + (opts.row ? ' row' : '') + '" data-id="' + esc(v.id) + '">' +
        '<div class="thumb"><img loading="lazy" src="' + esc(v.thumb) + '" alt="">' +
        (d ? '<span class="dur">' + d + '</span>' : '') +
        (pct ? '<span class="bar"><i style="width:' + pct.toFixed(1) + '%"></i></span>' : '') + '</div>' +
        '<div class="t">' + esc(v.title) + '</div><div class="m">' + esc(v.channel) +
        (views(v.views) ? ' · ' + views(v.views) : '') + (ago(v.published) ? ' · ' + ago(v.published) : '') +
        (opts.progress && v.pos > 0 ? ' · وقفت عند ' + clock(v.pos) : '') + '</div>' +
        (opts.remove ? '<button class="x" data-remove="' + esc(v.id) + '" aria-label="حذف">✕</button>' : '') +
        '</a>';
    }).join('');
  }
  function section(title, body, sub) {
    return '<div class="sec"><div class="sec-h">' + esc(title) + (sub ? '<span>' + esc(sub) + '</span>' : '') + '</div>' + body + '</div>';
  }

  // ---- loading from the API ----
  async function load(kind, append) {
    if (!invoke) { view.innerHTML = '<div class="err">التطبيق لازم يشتغل داخل Kaser Tube.</div>'; return; }
    if (!append) { view.innerHTML = '<div class="empty">جاري التحميل…</div>'; items = []; next = null; }
    try {
      const r = kind === 'home'
        ? await invoke('trending', { key: store.key, region: store.region })
        : await invoke('search', { key: store.key, query: lastQuery, page: append ? next : null });
      items = items.concat(r.items || []);
      next = r.next || null;
      if (kind === 'home') renderHome(); else renderResults(kind);
    } catch (e) {
      view.innerHTML = '<div class="err">' + esc(errText(e)).replace(/\n/g, '<br>') + '</div>';
    }
  }

  function continueWatching() {
    return histLoad().filter((v) => v.pos > 15 && (!v.dur || v.pos < v.dur - 20)).slice(0, 8);
  }

  function renderHome() {
    if (!store.key) { renderSettings(); return; }
    const cont = continueWatching();
    const parts = [];
    if (cont.length) parts.push(section('كمّل مشاهدة', cards(cont, { progress: true })));
    if (items.length) parts.push(section('الترند', cards(items)));
    view.innerHTML = parts.length ? parts.join('') : '<div class="empty">مفيش حاجة تتعرض.</div>';
  }

  function renderResults(kind) {
    if (!items.length) { view.innerHTML = '<div class="empty">مفيش نتائج.</div>'; return; }
    view.innerHTML = cards(items) + (next && kind === 'search' ? '<button class="more">المزيد</button>' : '');
    const more = view.querySelector('.more');
    if (more) more.onclick = () => load('search', true);
  }

  function renderSearch() {
    const recent = searches();
    const chips = recent.length
      ? '<div class="chips">' + recent.map((s) => '<button class="chip" data-q="' + esc(s.q) + '">' + esc(s.q) + '<i data-drop="' + esc(s.q) + '">✕</i></button>').join('') + '</div>' +
        '<button class="link" id="clearSearch">امسح بحثي</button>'
      : '<div class="empty">مفيش بحث محفوظ. اللي تبحث عنه بيتحفظ هنا على الجهاز بس.</div>';
    view.innerHTML = section('بحثت عنه قبل كده', chips) +
      (lastQuery ? '<div class="empty">نتائج: ' + esc(lastQuery) + '</div>' : '');
  }

  function renderHistory() {
    const h = histLoad();
    if (!h.length) { view.innerHTML = '<div class="empty">السجل فاضي. بيتحفظ على الجهاز بس.</div>'; return; }
    view.innerHTML = section('السجل', cards(h, { progress: true, remove: true })) +
      '<button class="link" id="clearHist">امسح السجل كله</button>';
    const c = $('#clearHist');
    if (c) c.onclick = () => { if (confirm('تمسح السجل كله من الجهاز؟')) { histClear(); renderHistory(); toast('اتمسح'); } };
  }

  // ---- "لك": ranked from this device's own history, fetched through the official API ----
  let forYouBusy = false;
  async function forYou() {
    if (!invoke) { view.innerHTML = '<div class="err">التطبيق لازم يشتغل داخل Kaser Tube.</div>'; return; }
    if (!store.key) { renderSettings(); return; }
    if (forYouBusy) return;
    const channels = topChannels(4);
    if (!channels.length) {
      view.innerHTML = '<div class="empty">لسه مفيش سجل كفاية. اتفرج على كام فيديو وأنا أبني لك اقتراحات من اللي بتتفرج عليه، كله على الجهاز.</div>';
      return;
    }
    forYouBusy = true;
    view.innerHTML = '<div class="empty">بجهز اقتراحات من سجلك…</div>';
    try {
      const aff = affinity();
      const watched = {};
      histLoad().forEach((v) => { watched[v.id] = 1; });
      const seen = {};
      const pool = [];
      for (const id of channels) {
        try {
          const r = await invoke('channel_uploads', { key: store.key, channelId: id });
          (r.items || []).forEach((v) => { if (v.id && !seen[v.id]) { seen[v.id] = 1; pool.push(v); } });
        } catch (e) {}
      }
      const ranked = pool.map((v) => ({ v: v, s: score(v, aff, watched) })).sort((a, b) => b.s - a.s).slice(0, 24).map((x) => x.v);
      items = ranked;
      if (!ranked.length) { view.innerHTML = '<div class="err">مقدرتش أجيب اقتراحات دلوقتي. جرّب تاني بعد شوية.</div>'; }
      else view.innerHTML = section('لك', cards(ranked), 'من سجلك') +
        '<div class="empty">الاقتراحات دي بتتحسب على الجهاز من القنوات والكلمات اللي بتتفرج عليها. مش بترفع حاجة لأي حد.</div>';
    } finally {
      forYouBusy = false;
    }
  }

  function renderSettings() {
    const signed = !!store.clientId;
    view.innerHTML =
      '<div class="set"><label>مفتاح YouTube Data API v3</label><input id="k" type="password" autocomplete="off" value="' + esc(store.key) + '" placeholder="AIza…">' +
      '<label>الدولة (للترند)</label><input id="rg" maxlength="2" value="' + esc(store.region) + '">' +
      '<button id="save">حفظ</button>' +
      '<p class="empty">المفتاح بيتخزّن على الجهاز ده بس.<br>إزاي تجيبه:</p><ol>' +
      '<li>افتح console.cloud.google.com وأنشئ مشروع.</li>' +
      '<li>APIs &amp; Services ← Library ← YouTube Data API v3 ← Enable.</li>' +
      '<li>Credentials ← Create credentials ← API key.</li>' +
      '<li>انسخ المفتاح وحطه هنا.</li></ol>' +
      '<div class="acct"><label>استيراد سجلك من Google Takeout</label>' +
      '<p class="empty">نزّل Takeout من takeout.google.com، اختار YouTube and YouTube Music، وخلّي الصيغة JSON. هات ملف watch-history.json وملف search-history.json (أو الاتنين). بيتقروا على الجهاز بس ومش بيتبعتوا لأي حد.</p>' +
      '<input id="takeout" type="file" accept=".json,application/json" multiple>' +
      '<p class="empty" id="takeoutNote"></p></div>' +
      '<div class="acct"><label>الحساب</label>' +
      '<p class="empty">تسجيل الدخول بجوجل بضغطة واحدة: بيفتح حسابك في جوجل وترجع للتطبيق مسجل. بعدها سجل المشاهدة يتزامن مع قائمة خاصة على حسابك، واللايك والاشتراك يشتغلوا. محتاج <b>Web client ID</b> من Google Cloud (مش الـ Android client)، ومفيش أي سر أو كلمة سر بتتخزن هنا.</p>' +
      '<input id="cid" dir="ltr" placeholder="1234-abc.apps.googleusercontent.com" value="' + esc(store.clientId) + '">' +
      '<div id="authBox"><p class="empty">بتحقق…</p></div></div>' +
      '</div>';
    $('#save').onclick = () => {
      store.key = $('#k').value.trim();
      store.region = ($('#rg').value.trim() || 'EG').toUpperCase();
      store.clientId = $('#cid').value.trim();
      toast('اتحفظ');
      setTab('home');
    };
    const tk = $('#takeout');
    if (tk) tk.onchange = () => importFiles(tk.files);
    refreshAcct();
  }

  // ---- official sign-in (PKCE) and "Kaser Tube History" playlist sync ----
  const HISTORY_PL = 'Kaser Tube History';
  const SYNC_MAX = 10;
  let acctSigned = false;
  let syncing = false;
  let syncStop = 0;
  let authPending = null;

  function queued() { return readList('kt_syncq'); }
  function setQueued(v) { writeList('kt_syncq', v.slice(0, 500)); }
  function synced() { return readList('kt_synced'); }

  // Only videos actually watched count, and only once.
  function markWatched(id) {
    if (!id || !store.clientId || !acctSigned) return;
    if (synced().indexOf(id) >= 0 || queued().indexOf(id) >= 0) return;
    const q = queued();
    q.push(id);
    setQueued(q);
    syncTick();
  }

  async function syncTick() {
    if (!invoke || !store.clientId || syncing) return;
    if (Date.now() < syncStop) return;
    const q = queued();
    if (!q.length) return;
    syncing = true;
    try {
      if (!(await ensureToken())) return;
      let pl = localStorage.getItem('kt_pl') || '';
      if (!pl) {
        const made = await invoke('history_playlist', { clientId: store.clientId, title: HISTORY_PL });
        pl = (made && made.playlistId) || '';
        if (pl) localStorage.setItem('kt_pl', pl);
      }
      if (!pl) return;
      let have = synced();
      if (!have.length) {
        const r = await invoke('history_ids', { clientId: store.clientId, playlistId: pl });
        have = (r && r.ids) || [];
        writeList('kt_synced', have.slice(-2000));
      }
      const seen = {};
      have.forEach((i) => { seen[i] = 1; });
      const rest = [];
      let added = 0;
      for (const id of q) {
        if (seen[id]) continue;
        if (added >= SYNC_MAX) { rest.push(id); continue; }
        try {
          await invoke('history_add', { clientId: store.clientId, playlistId: pl, videoId: id });
          have.push(id);
          seen[id] = 1;
          added++;
        } catch (e) {
          const m = String(e || '');
          if (m.indexOf('quota') >= 0) { syncStop = Date.now() + 3600000; rest.push(id); }
          else if (m.indexOf('duplicate') >= 0 || m.indexOf('409') >= 0) { have.push(id); seen[id] = 1; }
          else { rest.push(id); }
        }
      }
      writeList('kt_synced', have.slice(-2000));
      setQueued(rest);
      if (tab === 'settings') renderSettings();
    } catch (e) {
    } finally {
      syncing = false;
    }
  }

  // ---- one-tap Google sign-in through Play Services (Credential Manager) ----
  const GOOGLE_SCOPES = [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube.force-ssl',
  ];

  async function storeToken(r) {
    if (!r || !r.accessToken) return false;
    const left = r.expiresAt ? Math.max(60, r.expiresAt - Math.floor(Date.now() / 1000)) : 3300;
    try {
      await invoke('oauth_set_token', { token: r.accessToken, expiresIn: left });
      return true;
    } catch (e) {
      return false;
    }
  }

  // Asks the SDK for a fresh access token. Silent when consent is still granted.
  async function ensureToken() {
    if (!invoke || !store.clientId) return false;
    let st = null;
    try { st = await invoke('oauth_status'); } catch (e) {}
    if (st && st.signed_in && (st.expires_in || 0) > 120) return true;
    try {
      const r = await invoke('plugin:google-auth|refresh_token', {
        payload: { clientId: store.clientId, scopes: GOOGLE_SCOPES },
      });
      if (await storeToken(r)) { acctSigned = true; return true; }
    } catch (e) {}
    return false;
  }

  async function startAuth() {
    if (!invoke) { toast('التطبيق لازم يشتغل داخل Kaser Tube'); return; }
    if (!store.clientId) { toast('حط الـ Web client ID الأول واحفظ'); return; }
    const box = $('#authBox');
    if (box) box.innerHTML = '<p class="empty">بفتح حساب جوجل…</p>';
    try {
      const r = await invoke('plugin:google-auth|sign_in', {
        payload: { clientId: store.clientId, scopes: GOOGLE_SCOPES, flowType: 'native' },
      });
      if (!(await storeToken(r))) throw new Error('token');
      acctSigned = true;
      toast('تم التسجيل');
      renderSettings();
      syncTick();
    } catch (e) {
      const msg = String((e && e.message) || e || '');
      let hint = 'التسجيل ماحصلش. جرّب تاني.';
      if (msg.indexOf('28444') >= 0) hint = 'جوجل مش قادر يتأكد من التطبيق: الباكدج أو البصمة مش متطابقة.';
      else if (/cancel/i.test(msg)) hint = 'اتلغى التسجيل. غالباً الـ Client ID مش Web application.';
      else if (/network|unavailable/i.test(msg)) hint = 'مفيش نت، أو Google Play Services مش متاح.';
      toast(hint);
      refreshAcct();
    }
  }

  async function refreshAcct() {
    const box = $('#authBox');
    if (!invoke || !box) return;
    let st = { signed_in: false };
    try { st = (await invoke('oauth_status')) || st; } catch (e) {}
    acctSigned = !!st.signed_in;
    if (!store.clientId) {
      box.innerHTML = '<p class="empty">محتاج الـ Web client ID الأول. لما تحطه وتعمل حفظ، زر التسجيل هيظهر هنا.</p>';
      return;
    }
    if (!acctSigned) {
      box.innerHTML = '<p class="empty">دوس زرار واحد: هيفتح حساب جوجل، تختار حسابك وتوافق، وترجع للتطبيق مسجل. بعدها سجل المشاهدة يتزامن مع قائمة خاصة على حسابك (Kaser Tube History)، واللايك والاشتراك يشتغلوا. النسخة على الجهاز بتفضل موجودة في الحالتين.</p>' +
        '<button id="signIn">سجّل دخول بجوجل</button>';
      const b = $('#signIn');
      if (b) b.onclick = startAuth;
      return;
    }
    const pl = localStorage.getItem('kt_pl') || '';
    const pending = queued().length;
    box.innerHTML =
      '<p class="empty">مسجل دخول ✓ القائمة: ' + (pl ? 'Kaser Tube History' : 'هتتعمل أول مزامنة') + '<br>' +
      'في الانتظار للرفع: ' + pending + ' فيديو · اتزامن قبل كده: ' + synced().length + '</p>' +
      '<button id="syncNow">زامن دلوقتي</button> <button id="signOut">اخرج</button>';
    const sn = $('#syncNow');
    if (sn) sn.onclick = () => { syncStop = 0; syncTick(); toast('بزامن…'); };
    const so = $('#signOut');
    if (so) so.onclick = async () => {
      try { await invoke('oauth_sign_out'); } catch (e) {}
      acctSigned = false;
      toast('خرجت');
      renderSettings();
    };
  }

  function setTab(t) {
    tab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    if (t === 'home') { store.key ? load('home') : renderSettings(); }
    else if (t === 'foryou') forYou();
    else if (t === 'search') { items = []; renderSearch(); if (lastQuery) load('search'); }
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
    searchRemember(q);
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'search'));
    tab = 'search';
    items = [];
    load('search');
  };

  view.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) { e.preventDefault(); e.stopPropagation(); histRemove(rm.dataset.remove); renderHistory(); return; }
    const drop = e.target.closest('[data-drop]');
    if (drop) { e.preventDefault(); e.stopPropagation(); searchRemove(drop.dataset.drop); renderSearch(); return; }
    const chip = e.target.closest('.chip');
    if (chip) { lastQuery = chip.dataset.q; $('#q').value = lastQuery; searchRemember(lastQuery); items = []; load('search'); return; }
    if (e.target.closest('#clearSearch')) { searchClear(); renderSearch(); return; }
    const c = e.target.closest('.card');
    if (!c) return;
    const id = c.dataset.id;
    const v = items.find((x) => x.id === id) || histFind(id);
    openVideo(id, v);
  });

  // ---- player and gestures ----
  const frame = $('#yt');
  let playerState = -1;
  let currentId = '';
  let currentTime = 0;
  let currentDur = 0;
  let lastSave = 0;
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
      else if (d.event === 'infoDelivery' && d.info) {
        if (typeof d.info.playerState === 'number') playerState = d.info.playerState;
        if (typeof d.info.currentTime === 'number') currentTime = d.info.currentTime;
        if (typeof d.info.duration === 'number') currentDur = d.info.duration;
        const now = Date.now();
        if (currentId && now - lastSave > 5000) {
          lastSave = now;
          histProgress(currentId, currentTime, currentDur);
          if (currentTime >= 30) markWatched(currentId);
        }
      }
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
    currentId = id;
    currentTime = 0;
    currentDur = 0;
    const saved = histFind(id);
    const resume = saved && saved.pos > 20 && (!saved.dur || saved.pos < saved.dur - 30) ? '&start=' + Math.round(saved.pos) : '';
    frame.src = 'https://www.youtube.com/embed/' + encodeURIComponent(id) +
      '?autoplay=1&playsinline=1&rel=0&enablejsapi=1' + resume + '&origin=' + encodeURIComponent(location.origin);
    $('#watch').classList.remove('hidden');
    $('#info').innerHTML = v ? infoHtml(v) : '';
    if (v) histTouch(v);
    else if (saved) histTouch(saved);
    if (resume) toast('بيكمل من ' + clock(saved.pos));
    if (!watching) { history.pushState({ w: 1 }, ''); watching = true; }
    if (invoke && store.key) {
      invoke('video', { key: store.key, id: id }).then((full) => {
        if (full && !$('#watch').classList.contains('hidden')) { $('#info').innerHTML = infoHtml(full); histTouch(full); }
      }).catch(() => {});
    }
  }
  function infoHtml(v) {
    let act = '';
    if (acctSigned && v && v.id) {
      act = '<div class="chips"><button class="chip" id="likeBtn">👍 لايك</button>' +
        (v.channelId ? '<button class="chip" id="subBtn" data-ch="' + esc(v.channelId) + '">اشترك</button>' : '') +
        '</div>';
    }
    return '<h2>' + esc(v.title) + '</h2><div class="m">' + esc(v.channel) + (views(v.views) ? ' · ' + views(v.views) : '') +
      (ago(v.published) ? ' · ' + ago(v.published) : '') + '</div>' + act +
      '<div class="desc">' + esc(v.description) + '</div>';
  }
  function closeVideo() {
    if (currentId) {
      histProgress(currentId, currentTime, currentDur);
      if (currentTime >= 30) markWatched(currentId);
    }
    $('#watch').classList.add('hidden');
    frame.src = 'about:blank';
    watching = false;
    currentId = '';
    if (tab === 'home') renderHome(); else if (tab === 'history') renderHistory();
  }
  $('#back').onclick = () => { if (watching) history.back(); else closeVideo(); };
  window.addEventListener('popstate', () => { if (watching) closeVideo(); });

  document.addEventListener('click', (e) => {
    const like = e.target.closest('#likeBtn');
    if (like) {
      if (!store.clientId || !acctSigned) { toast('محتاج تسجيل دخول'); return; }
      ensureToken().then((ok) => {
        if (!ok) { toast('التسجيل انتهى، سجّل دخول تاني'); return; }
        invoke('rate_video', { clientId: store.clientId, videoId: currentId, rating: 'like' })
          .then(() => { like.textContent = '👍 اتسجل'; like.disabled = true; })
          .catch(() => toast('اللايك ماحصلش'));
      });
      return;
    }
    const sub = e.target.closest('#subBtn');
    if (sub) {
      if (!store.clientId || !acctSigned) { toast('محتاج تسجيل دخول'); return; }
      ensureToken().then((ok) => {
        if (!ok) { toast('التسجيل انتهى، سجّل دخول تاني'); return; }
        invoke('subs_add', { clientId: store.clientId, channelId: sub.dataset.ch })
          .then(() => { sub.textContent = 'مشترك ✓'; sub.disabled = true; })
          .catch(() => toast('الاشتراك ماحصلش'));
      });
    }
  });

  // Boot: check the account quietly, then push anything waiting.
  if (invoke && store.clientId) {
    invoke('oauth_status').then((st) => {
      acctSigned = !!(st && st.signed_in);
      if (acctSigned) syncTick();
    }).catch(() => {});
  }
  setTab('home');
})();
