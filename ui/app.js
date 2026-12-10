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
    get clientId() { return DEFAULT_WEB_CLIENT_ID; },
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

  // ---- the channels he actually opens, counted on this device ----
  // History answers "what did I watch recently"; this answers "which channels do I keep going back to",
  // and it does not get trimmed away when history fills up.
  const OPEN_MAX = 200;
  const HIDE_MAX = 500;
  function opensLoad() {
    try {
      const o = JSON.parse(localStorage.getItem('kt_chopen') || '{}');
      return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
    } catch (e) { return {}; }
  }
  function openBump(channelId, name) {
    if (!channelId) return;
    const o = opensLoad();
    const cur = o[channelId] || {};
    o[channelId] = { n: (cur.n || 0) + 1, at: Date.now(), t: name || cur.t || '' };
    const keep = Object.keys(o).sort((a, b) => (o[b].at || 0) - (o[a].at || 0)).slice(0, OPEN_MAX);
    const out = {};
    keep.forEach((k) => { out[k] = o[k]; });
    try { localStorage.setItem('kt_chopen', JSON.stringify(out)); } catch (e) {}
  }
  function opensRanked() {
    const o = opensLoad();
    return Object.keys(o).sort((a, b) => ((o[b].n || 0) - (o[a].n || 0)) || ((o[b].at || 0) - (o[a].at || 0)));
  }

  // ---- channels he asked never to see in the home feed ----
  function hiddenIds() { return readList('kt_hidech').filter(Boolean); }
  function hiddenSet() { const s = {}; hiddenIds().forEach((c) => { s[c] = 1; }); return s; }
  function hideChannel(channelId) {
    if (!channelId) return;
    const list = hiddenIds().filter((c) => c !== channelId);
    list.unshift(channelId);
    writeList('kt_hidech', list.slice(0, HIDE_MAX));
    try {
      const c = JSON.parse(localStorage.getItem('kt_feed') || 'null');
      if (c && Array.isArray(c.items)) {
        c.items = c.items.filter((v) => v.channelId !== channelId);
        localStorage.setItem('kt_feed', JSON.stringify(c));
      }
    } catch (e) {}
  }
  function unhideAll() {
    writeList('kt_hidech', []);
    try { localStorage.removeItem('kt_feed'); } catch (e) {}
  }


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
    if (/network|failed to lookup|dns|connection|404|1101/i.test(s)) return 'خدمة كاسر مش متاحة دلوقتي. اتأكد إن الـ Worker شغال، أو جرّب تاني بعد شوية.\n' + s;
    if (/quota/i.test(s)) return 'خلصت حصة اليوم من YouTube API (بتتجدد الساعة 10 صباحًا بتوقيت القاهرة تقريبًا).\n' + s;
    if (/keyInvalid|API key not valid|400/.test(s)) return 'المفتاح غير صحيح أو غير مفعّل لـ YouTube Data API v3.\n' + s;
    return 'حصل خطأ في الاتصال بيوتيوب.\n' + s;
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
      const age = ago(v.published) || '';
      const initial = String(v.channel || '?').trim().charAt(0) || '?';
      return '<a class="card" data-id="' + esc(v.id) + '" data-ch="' + esc(v.channelId || '') + '">' +
        '<div class="thumb">' + (v.thumb
          ? '<img loading="lazy" src="' + esc(v.thumb) + '" alt="" onerror="this.remove()">'
          : '<div class="ph">▶</div>') +
        (d ? '<span class="dur">' + d + '</span>' : '') +
        (pct ? '<span class="bar"><i style="width:' + pct.toFixed(1) + '%"></i></span>' : '') + '</div>' +
        '<div class="cbody"><div class="cav">' + esc(initial) + '</div><div class="ctxt">' +
        '<div class="t">' + esc(v.title) + '</div>' +
        '<div class="m" data-chmeta="' + esc(v.channelId || '') + '" data-age="' + esc(age) + '">' + esc(v.channel) +
        (views(v.views) ? ' · ' + views(v.views) : '') + (age ? ' · ' + age : '') + '</div>' +
        (opts.progress && v.pos > 0 ? '<div class="m">وقفت عند ' + clock(v.pos) + '</div>' : '') +
        '</div>' + (opts.remove
          ? '<button class="x" data-remove="' + esc(v.id) + '" aria-label="حذف">✕</button>'
          : '<span class="cdots">⋮</span>') +
        '</div></a>';
    }).join('');
  }
  function subsShort(n) {
    n = +n || 0;
    if (!n) return '';
    if (n >= 1e6) return String((n / 1e6).toFixed(1)).replace(/\.0$/, '') + ' مليون';
    if (n >= 1e3) return String((n / 1e3).toFixed(1)).replace(/\.0$/, '') + ' ألف';
    return String(n);
  }
  function channelLine(c) {
    const h = c.handle ? (c.handle.charAt(0) === '@' ? c.handle : '@' + c.handle) : (c.title || '');
    const s = subsShort(c.subs);
    return h + (s ? ' · ' + s : '');
  }
  function fillChannelMeta() {
    const els = Array.from(document.querySelectorAll('[data-chmeta]'));
    const ids = [];
    els.forEach((e) => { const v = e.getAttribute('data-chmeta'); if (v && ids.indexOf(v) < 0) ids.push(v); });
    if (!invoke || !ids.length) return;
    invoke('channel_info', { key: store.key, ids: ids.slice(0, 50).join(',') }).then((r) => {
      const map = {};
      ((r && r.items) || []).forEach((c) => { map[c.id] = c; });
      document.querySelectorAll('[data-chmeta]').forEach((el) => {
        const c = map[el.getAttribute('data-chmeta')];
        if (!c) return;
        const age = el.getAttribute('data-age') || '';
        el.textContent = channelLine(c) + (age ? ' · ' + age : '');
      });
    }).catch(() => {});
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

  // The subscription list changes slowly and costs one authorized call per page, so it is cached
  // for a day: the feed and the subscriptions tab then cost only the channel uploads.
  async function subsChannels() {
    try {
      const c = JSON.parse(localStorage.getItem('kt_subch') || 'null');
      if (c && c.at && Date.now() - c.at < 86400000 && c.ids && c.ids.length) return c.ids;
    } catch (e) {}
    const r = await invoke('subs_list', { clientId: store.clientId });
    const ids = (r.items || []).map((x) => x.channelId).filter(Boolean);
    try { localStorage.setItem('kt_subch', JSON.stringify({ at: Date.now(), ids: ids.slice(0, 80) })); } catch (e) {}
    return ids;
  }

  // ---- the personalized home feed: his channels first, trending only as filler ----
  const FEED_TTL = 15 * 60 * 1000;
  let feedBusy = false;
  function feedCache() {
    try {
      const c = JSON.parse(localStorage.getItem('kt_feed') || 'null');
      if (c && c.at && Date.now() - c.at < FEED_TTL && c.items && c.items.length) return c.items;
    } catch (e) {}
    return null;
  }
  function feedSave(list) {
    try { localStorage.setItem('kt_feed', JSON.stringify({ at: Date.now(), items: list.slice(0, 40) })); } catch (e) {}
  }
  // A channel's uploads are cached for a few minutes: a pull-to-refresh re-ranks the feed without
  // paying for every channel again, and a normal open inside the feed cache costs nothing at all.
  const UPCH_TTL = 60 * 60 * 1000;
  const UPCH_KEEP = 6 * 60 * 60 * 1000;
  let upchMem = null;
  function upchLoad() {
    if (upchMem) return upchMem;
    let raw = {};
    try {
      const c = JSON.parse(localStorage.getItem('kt_upch') || 'null');
      raw = (c && typeof c === 'object' && !Array.isArray(c)) ? c : {};
    } catch (e) { raw = {}; }
    const now = Date.now();
    upchMem = {};
    Object.keys(raw).forEach((k) => {
      const e = raw[k];
      if (e && e.at && now - e.at < UPCH_KEEP) upchMem[k] = e;
    });
    return upchMem;
  }
  function upchSave() {
    const cache = upchLoad();
    const keep = Object.keys(cache).sort((a, b) => (cache[b].at || 0) - (cache[a].at || 0)).slice(0, 80);
    const out = {};
    keep.forEach((k) => { out[k] = cache[k]; });
    try { localStorage.setItem('kt_upch', JSON.stringify(out)); } catch (e) {}
  }
  async function channelUp(channelId, fresh) {
    const cache = upchLoad();
    const hit = cache[channelId];
    if (!fresh && hit && hit.at && Date.now() - hit.at < UPCH_TTL && Array.isArray(hit.items)) return hit.items;
    const r = await invoke('channel_uploads', { key: store.key, channelId: channelId });
    const list = (r && r.items) || [];
    cache[channelId] = { at: Date.now(), items: list.slice(0, 12) };
    upchSave();
    return list;
  }
  function renderFeed(cont) {
    const parts = [];
    if (cont.length) parts.push(section('كمّل مشاهدة', cards(cont, { progress: true })));
    if (items.length) parts.push(section('لك', cards(items), 'من قنواتك'));
    view.innerHTML = parts.length ? parts.join('') : '<div class="empty">مفيش حاجة تتعرض.</div>';
    fillChannelMeta();
  }
  async function feed(force) {
    sheetHide();
    if (!invoke) { view.innerHTML = '<div class="err">\u0627\u0644\u062a\u0637\u0628\u064a\u0642 \u0644\u0627\u0632\u0645 \u064a\u0634\u062a\u063a\u0644 \u062f\u0627\u062e\u0644 Kaser Tube.</div>'; return; }
    const cont = continueWatching();
    const cached = force ? null : feedCache();
    if (cached) { items = cached; renderFeed(cont); return; }
    if (feedBusy) return;
    feedBusy = true;
    if (!items.length) view.innerHTML = '<div class="empty">\u0628\u062c\u0647\u0632 \u0635\u0641\u062d\u062a\u0643\u2026</div>';
    const diag = { subs: -1, likes: -1, mine: 0, opens: 0, hidden: 0, chans: 0, err: '' };
    try {
      await ensureAccount();
      const hidden = hiddenSet();
      diag.hidden = hiddenIds().length;
      const watched = {};
      histLoad().forEach((v) => { watched[v.id] = 1; });
      const seen = {};
      const pool = [];
      // _t is the tier, and the tier decides the order before anything else:
      // 3 = a channel he opens, 2 = a channel he liked something from, 1 = a subscription,
      // 0 = trending filler. Inside a tier the newest upload wins.
      const addTier = (list, tier, per, chId) => {
        let n = 0;
        (list || []).forEach((v) => {
          if (!v || !v.id || seen[v.id] || watched[v.id] || n >= per) return;
          if (!v.channelId && chId) v.channelId = chId;
          if (v.channelId && hidden[v.channelId]) return;
          seen[v.id] = 1;
          n += 1;
          v._t = tier;
          pool.push(v);
        });
      };
      const used = {};
      const chans = [];
      const take = (c, tier) => { if (c && !used[c] && !hidden[c]) { used[c] = 1; chans.push([c, tier]); } };
      const opened = opensRanked();
      diag.opens = opened.length;
      opened.slice(0, 6).forEach((c) => take(c, 3));
      const likedCh = [];
      if (acctSigned) {
        try {
          const lk = await invoke('liked_videos', { clientId: store.clientId });
          const lkItems = (lk && lk.items) || [];
          diag.likes = lkItems.length;
          addTier(lkItems, 2, 6);
          const likedSeen = {};
          lkItems.forEach((v) => {
            if (v.channelId && !likedSeen[v.channelId]) { likedSeen[v.channelId] = 1; likedCh.push(v.channelId); }
          });
          likedCh.slice(0, 4).forEach((c) => take(c, 2));
        } catch (e) { diag.likes = -1; diag.err = 'likes: ' + String(e).slice(0, 160); }
      }
      if (acctSigned) {
        try {
          const ids = await subsChannels();
          diag.subs = ids.length;
          // 80 subscriptions cannot all be fetched per build, so the subscription slice rotates:
          // every build covers the next few, and the channels he opens are always in it.
          const rest = ids.filter((c) => !used[c] && !hidden[c]);
          if (rest.length) {
            let cur = 0;
            try { cur = (+(localStorage.getItem('kt_subrot') || 0) || 0) % rest.length; } catch (e) { cur = 0; }
            const got = [];
            for (let i = 0; i < rest.length && got.length < 6; i += 1) got.push(rest[(cur + i) % rest.length]);
            got.forEach((c) => take(c, 1));
            try { localStorage.setItem('kt_subrot', String((cur + got.length) % rest.length)); } catch (e) {}
          }
        } catch (e) { diag.subs = -1; diag.err = (diag.err ? diag.err + ' | ' : '') + 'subs: ' + String(e).slice(0, 160); }
      }
      diag.chans = chans.length;
      await Promise.all(chans.map((c) => channelUp(c[0], !!force).catch(() => null)));
      // Every channel fetched in the last few hours stays in the pool, so the rotating subscription
      // slice adds up instead of replacing what the feed already had.
      const poolCache = upchLoad();
      const openedSet = {};
      opened.forEach((c) => { openedSet[c] = 1; });
      const likedSet = {};
      likedCh.forEach((c) => { likedSet[c] = 1; });
      const seenCh = {};
      const order = [];
      chans.forEach((c) => { if (!seenCh[c[0]]) { seenCh[c[0]] = 1; order.push(c[0]); } });
      Object.keys(poolCache).forEach((c) => { if (!seenCh[c]) { seenCh[c] = 1; order.push(c); } });
      order.forEach((c) => {
        const hit = poolCache[c];
        if (!hit || !Array.isArray(hit.items) || !hit.items.length) return;
        const tier = openedSet[c] ? 3 : (likedSet[c] ? 2 : 1);
        addTier(hit.items, tier, tier === 3 ? 3 : 2, c);
      });
      diag.mine = pool.length;
      // Trending is filler only: it goes after everything of his, never in front of it.
      if (pool.length && pool.length < 16) {
        try {
          const t = await invoke('trending', { key: store.key, region: store.region });
          addTier(t && t.items, 0, 16 - pool.length);
        } catch (e) {}
      }
      const when = (v) => { const t = new Date(v.published || 0).getTime(); return isNaN(t) ? 0 : t; };
      pool.sort((a, b) => ((b._t || 0) - (a._t || 0)) || (when(b) - when(a)));
      items = pool.slice(0, 40);
      diagSave(diag);
      if (!diag.mine) { renderEmptyFeed(); return; }
      feedSave(items);
      renderFeed(cont);
    } catch (e) {
      diag.err = String(e).slice(0, 200);
      diagSave(diag);
      view.innerHTML = '<div class="err">' + esc(errText(e)).replace(/\n/g, '<br>') + '</div>';
    } finally {
      feedBusy = false;
    }
  }

  // The home tab renders before the boot check has settled, so the feed asks once and waits:
  // without this it decides he is signed out and silently drops his subscriptions and likes.
  let acctChecked = false;
  async function ensureAccount() {
    if (acctChecked) return acctSigned;
    acctChecked = true;
    if (!invoke) return false;
    try {
      const ok = await ensureToken();
      if (ok) { acctSigned = true; return true; }
      const st = await invoke('oauth_status');
      acctSigned = !!(st && st.signed_in && ((st.expires_in || 0) > 0 || st.has_refresh));
    } catch (e) { acctSigned = false; }
    return acctSigned;
  }

  function renderEmptyFeed() {
    const why = acctSigned
      ? '\u0627\u0644\u062d\u0633\u0627\u0628 \u0627\u0644\u0644\u064a \u0645\u0633\u062c\u0644 \u062f\u062e\u0648\u0644 \u0645\u0641\u064a\u0634 \u0639\u0644\u064a\u0647 \u0627\u0634\u062a\u0631\u0627\u0643\u0627\u062a \u0648\u0644\u0627 \u0644\u0627\u064a\u0643\u0627\u062a\u060c \u0648\u0645\u0641\u064a\u0634 \u0641\u064a\u062f\u064a\u0648\u0647\u0627\u062a \u0627\u062a\u0641\u0631\u062c\u062a \u0639\u0644\u064a\u0647\u0627 \u0647\u0646\u0627 \u0644\u0633\u0647.'
      : '\u0645\u0634 \u0645\u0633\u062c\u0644 \u062f\u062e\u0648\u0644\u060c \u0641\u0645\u0641\u064a\u0634 \u0627\u0634\u062a\u0631\u0627\u0643\u0627\u062a \u0648\u0644\u0627 \u0644\u0627\u064a\u0643\u0627\u062a \u0623\u0642\u0631\u0627\u0647\u0627.';
    view.innerHTML = '<div class="setcard" style="margin-top:8px"><div class="sc-h">\u0635\u0641\u062d\u062a\u0643 \u0641\u0627\u0636\u064a\u0629</div>' +
      '<p class="muted" style="margin-top:0">' + why + '</p>' +
      '<p class="muted">\u0645\u0634 \u0647\u062d\u0637 \u0641\u064a\u062f\u064a\u0648\u0647\u0627\u062a \u0639\u0634\u0648\u0627\u0626\u064a\u0629 \u0639\u0634\u0627\u0646 \u062a\u0628\u0627\u0646 \u0645\u0644\u064a\u0627\u0646\u0629. \u0627\u062a\u0641\u0631\u062c \u0639\u0644\u0649 \u0643\u0627\u0645 \u0641\u064a\u062f\u064a\u0648 \u0647\u0646\u0627 \u0623\u0648 \u0627\u0634\u062a\u0631\u0643 \u0641\u064a \u0642\u0646\u0627\u0648\u0627\u062a\u060c \u0648\u0627\u0644\u0635\u0641\u062d\u0629 \u0647\u062a\u062a\u0628\u0646\u0649 \u0644\u0648\u062d\u062f\u0647\u0627.</p>' +
      '<button class="btn wide" id="goAcct">' + (acctSigned ? '\u0627\u0644\u062d\u0633\u0627\u0628 \u0648\u0627\u0644\u062a\u0633\u062c\u064a\u0644' : '\u0633\u062c\u0651\u0644 \u062f\u062e\u0648\u0644 \u0628\u062c\u0648\u062c\u0644') + '</button>' +
      '<button class="btn wide ghost" id="goTrend">\u0648\u0631\u064a\u0646\u064a \u0627\u0644\u062a\u0631\u0646\u062f \u0628\u062f\u0644 \u0643\u062f\u0647</button></div>';
    const a = $('#goAcct');
    if (a) a.onclick = () => setTab('you');
    const t = $('#goTrend');
    if (t) t.onclick = () => { items = []; load('home'); };
  }

  function diagSave(d) {
    try { localStorage.setItem('kt_feeddiag', JSON.stringify(Object.assign({ at: Date.now() }, d))); } catch (e) {}
  }
  function renderDiag() {
    const el = $('#diagLine');
    if (!el) return;
    let d = null;
    try { d = JSON.parse(localStorage.getItem('kt_feeddiag') || 'null'); } catch (e) {}
    if (!d) { el.textContent = '\u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629: \u0644\u0633\u0647 \u0645\u062a\u0628\u0646\u062a\u0634.'; return; }
    const t = new Date(d.at);
    const hh = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
    el.innerHTML = 'اشتراكات: ' + (d.subs < 0 ? '—' : d.subs) +
      ' · لايكات: ' + (d.likes < 0 ? '—' : d.likes) +
      ' · من حسابك: ' + (d.mine || 0) +
      ' · قنوات بتفتحها: ' + (d.opens || 0) +
      ' · آخر بناء: ' + hh +
      (d.hidden ? '<br>قنوات مخفية: ' + d.hidden : '') +
      (d.err ? '<br><span style="color:#ff8a80">' + esc(d.err) + '</span>' : '');
  }

  function renderHome() {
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
      (lastQuery ? '<div class="empty">نتائج: ' + esc(lastQuery) + '</div>'
        : '<p class="muted">اكتب في خانة البحث اللي فوق، ونتايجك هتظهر هنا.</p>');
  }

  function renderHistory() {
    const h = histLoad();
    if (!h.length) { view.innerHTML = '<div class="empty">السجل فاضي. بيتحفظ على الجهاز بس.</div>'; return; }
    view.innerHTML = section('السجل', cards(h, { progress: true, remove: true })) +
      '<button class="link" id="clearHist">امسح السجل كله</button>';
    const c = $('#clearHist');
    if (c) c.onclick = () => ask('تمسح السجل كله من الجهاز؟', 'امسح', () => { histClear(); renderHistory(); toast('اتمسح'); });
  }

  // ---- "لك": ranked from this device's own history, fetched through the official API ----
  let forYouBusy = false;
  async function forYou() {
    if (!invoke) { view.innerHTML = '<div class="err">التطبيق لازم يشتغل داخل Kaser Tube.</div>'; return; }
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

  // ---- in-app confirm sheet (no browser dialogs) ----
  function sheetHide() {
    const sh = $('#sheet');
    if (sh) sh.classList.add('hidden');
    const ps = $('#psheet');
    if (ps) ps.classList.add('hidden');
  }
  function ask(msg, okLabel, onYes) {
    const sh = $('#sheet');
    if (!sh) return;
    $('#sheetMsg').textContent = msg;
    $('#sheetYes').textContent = okLabel || 'تم';
    sh.classList.remove('hidden');
    $('#sheetNo').onclick = sheetHide;
    $('#sheetYes').onclick = () => { sheetHide(); if (onYes) onYes(); };
  }

  // Long-press or the ⋮ on a card: get this channel out of the home feed for good.
  function hideAsk(channelId, name) {
    if (!channelId) { toast('مش عارف القناة دي'); return; }
    ask('مش عايز أشوف "' + (name || 'القناة دي') + '" في الرئيسية؟ هتتشال من كل بناء جديد للرئيسية، وتقدر ترجّعها من الإعدادات.', 'شيلها', () => {
      hideChannel(channelId);
      toast('اتشالت من الرئيسية');
      if (tab === 'home') { items = items.filter((v) => v.channelId !== channelId); renderFeed(continueWatching()); }
    });
  }

  function renderHiddenBox() {
    const el = $('#hideBox');
    if (!el) return;
    const n = hiddenIds().length;
    if (!n) {
      el.innerHTML = 'مفيش قنوات مخفية. في الرئيسية: اضغط مطوّل على أي فيديو، أو على ⋮ جنبه، عشان تشيل قناته.';
      return;
    }
    el.innerHTML = 'مخفي ' + n + ' قناة.<br><button class="btn ghost wide" id="unhideAll">رجّع كل القنوات المخفية</button>';
    const b = $('#unhideAll');
    if (b) b.onclick = () => { unhideAll(); renderHiddenBox(); toast('رجعت كل القنوات'); };
  }

  const APP_VER = '0.7.4';
  const COUNTRIES = [['EG', 'مصر'], ['SA', 'السعودية'], ['AE', 'الإمارات'], ['MA', 'المغرب'], ['DZ', 'الجزائر'],
    ['TN', 'تونس'], ['LY', 'ليبيا'], ['SD', 'السودان'], ['JO', 'الأردن'], ['KW', 'الكويت'], ['QA', 'قطر'],
    ['BH', 'البحرين'], ['OM', 'عمان'], ['LB', 'لبنان'], ['IQ', 'العراق'], ['PS', 'فلسطين'], ['YE', 'اليمن'],
    ['TR', 'تركيا'], ['US', 'أمريكا'], ['GB', 'بريطانيا'], ['DE', 'ألمانيا'], ['FR', 'فرنسا'], ['CA', 'كندا'], ['AU', 'أستراليا']];

  function cardBox(title, body) {
    return '<div class="setcard"><div class="sc-h">' + title + '</div>' + body + '</div>';
  }

  function renderSettings() {
    const opts = COUNTRIES.map((c) => '<option value="' + c[0] + '"' + (store.region === c[0] ? ' selected' : '') + '>' + c[1] + '</option>').join('');
    view.innerHTML = '<div class="set">' +
      cardBox('الدولة للترند', '<select id="rg" class="inp">' + opts + '</select>') +
      '<div class="setcard"><div class="sc-h">الحساب</div><div id="acctBody"><p class="muted">بتحقق…</p></div><div id="diagLine" class="muted"></div></div>' +
      cardBox('الرئيسية', '<div id="hideBox" class="muted">…</div>') +
      cardBox('استيراد سجلك من Google Takeout',
        '<input id="takeout" class="hidden" type="file" accept=".json,application/json" multiple>' +
        '<button id="takeoutBtn" class="btn wide ghost">اختار ملف السجل</button>' +
        '<p class="muted" id="takeoutNote">بيتقري على الجهاز بس ومش بيتبعت لأي حد.</p>' +
        '<details class="acc"><summary>إزاي أنزّل ملف Takeout</summary><ol class="steps">' +
        '<li>افتح takeout.google.com وسطّر دخول بحسابك.</li>' +
        '<li>اختار YouTube and YouTube Music بس، وخلّي الصيغة JSON.</li>' +
        '<li>نزّل الملف وفك الضغط، هتلاقي watch-history.json و search-history.json.</li>' +
        '<li>ارجع هنا، اضغط "اختار ملف السجل"، واختار الملفين.</li></ol></details>') +
      '<div id="advHost"></div>' +
      '<p class="ver" id="ver">Kaser Tube ' + APP_VER + '</p>' +
      '</div>';
    $('#rg').onchange = () => {
      store.region = ($('#rg').value || 'EG').toUpperCase();
      toast('اتحفظ ✓');
    };
    const tk = $('#takeout');
    const tb = $('#takeoutBtn');
    if (tb && tk) tb.onclick = () => tk.click();
    if (tk) tk.onchange = () => importFiles(tk.files);
    bindVer();
    renderAcct();
    renderDiag();
    renderHiddenBox();
  }

  // The manual key is a fallback for the day the proxy is down. It stays off the screen unless the
  // version line is tapped seven times, so nobody in the family is ever asked to paste anything.
  let verTaps = 0;
  let verTimer = 0;
  function bindVer() {
    const ver = $('#ver');
    if (!ver) return;
    ver.onclick = () => {
      clearTimeout(verTimer);
      verTaps += 1;
      verTimer = setTimeout(() => { verTaps = 0; }, 1600);
      if (verTaps >= 7) { verTaps = 0; showAdvanced(); }
    };
  }

  function showAdvanced() {
    const host = $('#advHost');
    if (!host || $('#k')) return;
    host.innerHTML = cardBox('إعدادات متقدمة',
      '<p class="muted">التطبيق بيستخدم خدمة كاسر افتراضيًا ومش محتاج أي مفتاح. الخانة دي للحالة الوحيدة اللي الخدمة تكون واقفة فيها.</p>' +
      '<div class="field"><input id="k" class="inp" type="password" autocomplete="off" spellcheck="false" placeholder="AIza…" value="' + esc(store.key) + '">' +
      '<button id="eye" class="eye" type="button">إظهار</button></div>' +
      '<button id="save" class="btn wide">حفظ المفتاح</button>' +
      '<button id="clearKey" class="btn wide ghost">ارجع للخدمة التلقائية</button>');
    const k = $('#k');
    const eye = $('#eye');
    if (eye) eye.onclick = () => {
      const hidden = k.type === 'password';
      k.type = hidden ? 'text' : 'password';
      eye.textContent = hidden ? 'إخفاء' : 'إظهار';
    };
    $('#save').onclick = () => { store.key = k.value.trim(); toast('اتحفظ ✓'); };
    $('#clearKey').onclick = () => { store.key = ''; toast('رجعت للخدمة التلقائية'); renderSettings(); };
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

  const AUTH_TIMEOUT_MS = 90000;

  function authErrGet() { try { return JSON.parse(localStorage.getItem('kt_autherr') || 'null'); } catch (e) { return null; } }
  function authErrSet(m, stage) {
    try {
      if (!m) { localStorage.removeItem('kt_autherr'); return; }
      localStorage.setItem('kt_autherr', JSON.stringify({ m: String(m).slice(0, 500), s: stage || '', at: Date.now() }));
    } catch (e) {}
  }
  function stageSet(v) {
    try { if (v) localStorage.setItem('kt_authstage', v); else localStorage.removeItem('kt_authstage'); } catch (e) {}
  }
  function stageGet() { try { return localStorage.getItem('kt_authstage') || ''; } catch (e) { return ''; } }

  // Turns the raw Google error into one line he can act on; the raw text stays behind "تفاصيل".
  function authHint(raw) {
    const m = String(raw || '');
    if (/28444|developer console/i.test(m)) return 'جوجل مش قادر يتأكد من التطبيق: إعداد الـ Android client مش متطابق مع البصمة.';
    if (/access_denied|blocked|not completed|verification|unverified/i.test(m)) return 'جوجل رفض الوصول: التطبيق لسه مش موثّق وحسابك مش مضاف كـ Test user.';
    if (/invalid_client|unauthorized_client|invalid_request|redirect/i.test(m)) return 'إعداد الـ OAuth في جوجل ناقص.';
    if (/no credential|no google account/i.test(m)) return 'مفيش حساب جوجل متاح على الجهاز.';
    if (/cancel/i.test(m)) return 'التسجيل اتلغى قبل ما تختار حساب.';
    if (/network|unavailable|socket|timed out|no reply/i.test(m)) return 'مفيش رد من جوجل. اتأكد من النت وجرّب تاني.';
    if (/scope|permission/i.test(m)) return 'الصلاحيات المطلوبة مرفوضة من حساب جوجل.';
    return 'التسجيل ماحصلش. جرّب تاني.';
  }

  async function startAuth() {
    if (!invoke) { toast('التطبيق لازم يشتغل جوه Kaser Tube'); return; }
    authErrSet('');
    stageSet('اختيار الحساب');
    renderAcct();
    let timer = 0;
    const guard = new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error('no reply from Google after 90s (stage: ' + stageGet() + ')')), AUTH_TIMEOUT_MS);
    });
    try {
      const call = invoke('plugin:google-auth|sign_in', {
        payload: {
          clientId: store.clientId,
          scopes: GOOGLE_SCOPES,
          flowType: 'native',
          accessType: 'offline',
          prompt: 'consent',
        },
      });
      const r = await Promise.race([call, guard]);
      stageSet('استلام التوكن');
      if (!r || !r.accessToken) throw new Error('sign-in returned no access token');
      if (!(await storeToken(r))) throw new Error('could not store the access token');
      acctSigned = true;
      authErrSet('');
      stageSet('');
      toast('تم التسجيل ✓');
      syncTick();
    } catch (e) {
      acctSigned = false;
      authErrSet((e && e.message) || e, stageGet());
      stageSet('');
    } finally {
      clearTimeout(timer);
      renderAcct();
    }
  }

  async function renderAcct() {
    const box = $('#acctBody');
    if (!box) return;
    if (!invoke) { box.innerHTML = '<p class="muted">التطبيق لازم يشتغل جوه Kaser Tube.</p>'; return; }
    let st = { signed_in: false, expires_in: 0, has_refresh: false };
    try { st = (await invoke('oauth_status')) || st; } catch (e) {}
    if (!$('#acctBody')) return;
    acctSigned = !!(st && st.signed_in && ((st.expires_in || 0) > 0 || st.has_refresh));
    const err = authErrGet();
    const errBlock = err
      ? '<p class="errline">' + esc(authHint(err.m)) + '</p>' +
        '<details class="acc"><summary>تفاصيل للدعم</summary><code class="err-raw">' +
        esc((err.s ? err.s + '\n' : '') + err.m) + '</code></details>'
      : '';
    if (!acctSigned) {
      box.innerHTML =
        '<div class="status"><i class="dot"></i><span>مش مسجل دخول</span></div>' +
        '<button id="signIn" class="btn wide">سجّل دخول بجوجل</button>' +
        errBlock +
        '<p class="muted">بعد التسجيل: سجل المشاهدة يتزامن مع قائمة خاصة على حسابك، واللايك والاشتراك يشتغلوا.</p>';
      const b = $('#signIn');
      if (b) b.onclick = startAuth;
      return;
    }
    const pl = localStorage.getItem('kt_pl') || '';
    const pending = queued().length;
    box.innerHTML =
      '<div class="status"><i class="dot ok"></i><span>مسجل دخول ✓</span></div>' +
      '<p class="muted">' + (pl ? 'قائمة Kaser Tube History متصلة' : 'القائمة هتتعمل أول مزامنة') +
      ' · في الانتظار: ' + pending + ' · اتزامن: ' + synced().length + '</p>' +
      '<div class="row-actions"><button id="syncNow" class="btn">زامن دلوقتي</button>' +
      '<button id="signOut" class="btn ghost">خروج</button></div>' +
      errBlock;
    const sn = $('#syncNow');
    if (sn) sn.onclick = () => { syncStop = 0; syncTick(); toast('بزامن…'); };
    const so = $('#signOut');
    if (so) so.onclick = () => ask('تخرج من حساب جوجل؟ السجل اللي على الجهاز هيفضل زي ما هو.', 'خروج', async () => {
      try { await invoke('oauth_sign_out'); } catch (e) {}
      acctSigned = false;
      authErrSet('');
      toast('خرجت');
      renderAcct();
    });
  }

  function setTab(t) {
    sheetHide();
    tab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    const ch = $('#chips');
    if (ch) ch.classList.toggle('hidden', t !== 'home');
    const sf = $('#searchForm');
    if (sf && t !== 'search') sf.classList.add('hidden');
    if (t === 'home') { feed(false); }
    else if (t === 'shorts') shorts();
    else if (t === 'subs') subsFeed();
    else if (t === 'you') renderYou();
    else if (t === 'create') openCreate();
  }

  // ---- shorts: no Shorts API, so this is the short-video slice of a normal search ----
  async function shorts() {
    if (!invoke) { view.innerHTML = '<div class="err">التطبيق لازم يشتغل داخل Kaser Tube.</div>'; return; }
    view.innerHTML = '<div class="empty">بجيب شورتس…</div>';
    try {
      const r = await invoke('search', { key: store.key, query: '#shorts', page: null });
      const list = (r.items || []).filter((v) => { const d = secs(v.duration); return d > 0 && d <= 70; });
      items = list;
      view.innerHTML = list.length
        ? '<div class="sgrid">' + list.map((v) => '<a class="scard" data-id="' + esc(v.id) + '">' +
            '<div class="st"><img loading="lazy" src="' + esc(v.thumb) + '" alt="" onerror="this.remove()">' +
            (dur(v.duration) ? '<span class="dur">' + dur(v.duration) + '</span>' : '') + '</div>' +
            '<div class="t">' + esc(v.title) + '</div></a>').join('') + '</div>'
        : '<div class="empty">مفيش شورتس في النتايج دلوقتي. جرّب تاني بعد شوية.</div>';
    } catch (e) {
      view.innerHTML = '<div class="err">' + esc(errText(e)).replace(/\n/g, '<br>') + '</div>';
    }
  }

  // ---- subscriptions feed: his channels, newest uploads first ----
  let subsBusy = false;
  async function subsFeed() {
    if (!invoke) { view.innerHTML = '<div class="err">التطبيق لازم يشتغل داخل Kaser Tube.</div>'; return; }
    if (subsBusy) return;
    if (!acctSigned) {
      view.innerHTML = '<div class="empty">الاشتراكات محتاجة تسجيل دخول. من "انت" سجّل دخول بجوجل، وبعدها هتلاقي جديد قنواتك هنا.</div>';
      return;
    }
    subsBusy = true;
    view.innerHTML = '<div class="empty">بجيب جديد قنواتك…</div>';
    try {
      const chs = (await subsChannels()).slice(0, 12);
      if (!chs.length) { view.innerHTML = '<div class="empty">مشترك في ولا قناة لسه.</div>'; return; }
      const seen = {};
      const pool = [];
      for (const c of chs) {
        try {
          const u = await invoke('channel_uploads', { key: store.key, channelId: c });
          (u.items || []).slice(0, 4).forEach((v) => { if (v.id && !seen[v.id]) { seen[v.id] = 1; pool.push(v); } });
        } catch (e) {}
      }
      pool.sort((a, b) => new Date(b.published || 0) - new Date(a.published || 0));
      items = pool.slice(0, 30);
      view.innerHTML = items.length ? section('جديد من قنواتك', cards(items), String(items.length))
        : '<div class="empty">مفيش جديد من قنواتك دلوقتي.</div>';
      fillChannelMeta();
    } catch (e) {
      view.innerHTML = '<div class="err">' + esc(errText(e)).replace(/\n/g, '<br>') + '</div>';
    } finally {
      subsBusy = false;
    }
  }

  // ---- "انت": account, liked, playlists, history ----
  function renderYou() {
    const h = histLoad();
    view.innerHTML =
      section('الحساب', '<div class="setcard"><div id="acctBody"><p class="muted">بتحقق…</p></div><div id="diagLine" class="muted"></div></div>') +
      section('فيديوهات عجبتني', '<div id="likedBox"><p class="muted">بجيب…</p></div>') +
      section('قوائم التشغيل', '<div id="plBox"><p class="muted">بجيب…</p></div>') +
      section('السجل', h.length
        ? cards(h.slice(0, 12), { progress: true, remove: true }) + '<button class="link" id="clearHist">امسح السجل كله</button>'
        : '<div class="empty">السجل فاضي. بيتحفظ على الجهاز بس.</div>') +
      '<button class="btn wide ghost" id="goSettings">الإعدادات</button>';
    ensureAccount().then(() => { renderAcct(); renderDiag(); });
    const c = $('#clearHist');
    if (c) c.onclick = () => ask('تمسح السجل كله من الجهاز؟', 'امسح', () => { histClear(); renderYou(); toast('اتمسح'); });
    const g = $('#goSettings');
    if (g) g.onclick = () => renderSettings();
    fillChannelMeta();
    if (!acctSigned) {
      $('#likedBox').innerHTML = '<p class="muted">محتاجة تسجيل دخول.</p>';
      $('#plBox').innerHTML = '<p class="muted">محتاجة تسجيل دخول.</p>';
      return;
    }
    invoke('liked_videos', { clientId: store.clientId }).then((r) => {
      const list = (r && r.items) || [];
      const box = $('#likedBox');
      if (!box) return;
      box.innerHTML = list.length ? cards(list.slice(0, 12)) : '<p class="muted">مفيش فيديوهات عملتلها لايك لسه.</p>';
      fillChannelMeta();
    }).catch((e) => {
      const box = $('#likedBox');
      if (box) box.innerHTML = '<p class="muted">' + esc(errText(e)).split('\n')[0] + '</p>';
    });
    invoke('playlists_list', { clientId: store.clientId }).then((r) => {
      const list = (r && r.items) || [];
      const box = $('#plBox');
      if (!box) return;
      box.innerHTML = list.length
        ? list.map((p) => '<a class="plrow" data-pl="' + esc(p.id) + '"><span class="plt">' + esc(p.title) + '</span><span class="plc">' + esc(String(p.count || 0)) + ' فيديو</span></a>').join('')
        : '<p class="muted">مفيش قوائم تشغيل.</p>';
      box.querySelectorAll('[data-pl]').forEach((el) => {
        el.onclick = () => openPlaylist(el.getAttribute('data-pl'), list.find((x) => x.id === el.getAttribute('data-pl')));
      });
    }).catch((e) => {
      const box = $('#plBox');
      if (box) box.innerHTML = '<p class="muted">' + esc(errText(e)).split('\n')[0] + '</p>';
    });
  }

  async function openPlaylist(id, meta) {
    view.innerHTML = '<div class="empty">بجيب ' + esc(meta ? meta.title : 'القائمة') + '…</div>';
    try {
      const r = await invoke('playlist_items', { key: store.key, playlistId: id });
      const list = (r && r.items) || [];
      items = list;
      view.innerHTML = section(meta ? meta.title : 'قائمة', list.length ? cards(list) : '<div class="empty">القائمة فاضية.</div>') +
        '<button class="btn wide ghost" id="backYou">رجوع</button>';
      fillChannelMeta();
      const b = $('#backYou');
      if (b) b.onclick = () => renderYou();
    } catch (e) {
      view.innerHTML = '<div class="err">' + esc(errText(e)).replace(/\n/g, '<br>') + '</div>';
    }
  }

  // ---- the plus in the middle: honest, no fake upload ----
  function openCreate() {
    setTab('home');
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'home'));
    ask('الرفع من التطبيق مش متاح: يوتيوب مش بتسمح بالرفع من تطبيق طرف تالت غير بملف الفيديو كامل وحصة كبيرة. ترفع من تطبيق يوتيوب الرسمي، وبعدها الفيديو بيظهر هنا عادي.', 'تمام', null);
  }

  // ---- the chip row ----
  function chipGo(name, el) {
    document.querySelectorAll('#chips .chip').forEach((c) => c.classList.toggle('on', c === el));
    if (name === 'home') { items = []; feed(false); return; }
    if (name === 'trend') { items = []; load('home'); return; }
    if (name === 'more') {
      ask('فيه تصنيفات تانية كتير. أقرب حاجة دلوقتي: ابحث بالكلمة اللي عايزها من زرار البحث فوق.', 'تمام', null);
      return;
    }
    const map = { music: 'موسيقى', live: 'بث مباشر', podcast: 'بودكاست' };
    lastQuery = map[name] || name;
    const q = $('#q');
    if (q) q.value = lastQuery;
    items = [];
    tab = 'search';
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('on'));
    load('search');
  }

  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => {
    if (b.dataset.tab === 'home' && tab === 'home') { items = []; feed(true); return; }
    setTab(b.dataset.tab);
  }));
  const sbBtn = $('#searchBtn');
  if (sbBtn) sbBtn.onclick = () => {
    const f = $('#searchForm');
    const opening = f.classList.contains('hidden');
    f.classList.toggle('hidden', !opening);
    $('#chips').classList.toggle('hidden', opening || tab !== 'home');
    if (opening) $('#q').focus();
  };
  const scBtn = $('#searchClose');
  if (scBtn) scBtn.onclick = () => {
    $('#searchForm').classList.add('hidden');
    $('#chips').classList.toggle('hidden', tab !== 'home');
    $('#q').blur();
  };
  const bellBtn = $('#bell');
  if (bellBtn) bellBtn.onclick = () => setTab('subs');
  document.querySelectorAll('#chips .chip').forEach((c) => (c.onclick = () => chipGo(c.dataset.chip, c)));
  $('#searchForm').onsubmit = (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (!q) return;
    $('#q').blur();
    lastQuery = q;
    searchRemember(q);
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('on'));
    $('#chips').classList.add('hidden');
    tab = 'search';
    items = [];
    load('search');
  };

  // ---- pull to refresh on the home feed ----
  let ptr = { y: 0, on: false, pull: 0, busy: false };
  function ptrPaint(busy) {
    const el = $('#ptr');
    if (!el) return;
    const p = busy ? 46 : ptr.pull;
    const r = view.getBoundingClientRect();
    el.style.top = Math.round(r.top + 8) + 'px';
    el.classList.toggle('busy', !!busy);
    el.classList.toggle('on', !!busy || p > 8);
    el.style.transform = 'translate(-50%,' + Math.round(Math.max(0, p - 12)) + 'px)';
    view.style.transform = p > 0 ? 'translateY(' + Math.round(p) + 'px)' : '';
  }
  view.addEventListener('touchstart', (e) => {
    if (ptr.busy || tab !== 'home' || e.touches.length !== 1 || view.scrollTop > 0) return;
    ptr = { y: e.touches[0].clientY, on: true, pull: 0, busy: false };
  }, { passive: true });
  view.addEventListener('touchmove', (e) => {
    if (!ptr.on || ptr.busy) return;
    const dy = e.touches[0].clientY - ptr.y;
    if (dy <= 0) { ptr.on = false; ptr.pull = 0; ptrPaint(false); return; }
    ptr.pull = Math.min(110, dy * 0.6);
    ptrPaint(false);
    if (dy > 12 && e.cancelable) e.preventDefault();
  }, { passive: false });
  view.addEventListener('touchend', () => {
    if (!ptr.on || ptr.busy) return;
    const pulled = ptr.pull;
    ptr.on = false;
    ptr.pull = 0;
    if (pulled < 62) { ptrPaint(false); return; }
    ptr.busy = true;
    ptrPaint(true);
    items = [];
    Promise.resolve(feed(true)).catch(() => {}).then(() => {
      setTimeout(() => { ptr.busy = false; ptrPaint(false); }, 400);
    });
  }, { passive: true });

  // ---- long-press on a card: get that channel out of the home feed ----
  let lpTimer = 0;
  let lpFired = false;
  let lpAt = { x: 0, y: 0 };
  view.addEventListener('touchstart', (e) => {
    const card = e.target.closest('.card');
    if (!card || e.touches.length !== 1) return;
    lpFired = false;
    lpAt = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => {
      lpTimer = 0;
      lpFired = true;
      const v = items.find((x) => x.id === card.dataset.id);
      hideAsk(card.dataset.ch, (v && v.channel) || '');
    }, 550);
  }, { passive: true });
  view.addEventListener('touchmove', (e) => {
    if (!lpTimer) return;
    const t = e.touches[0];
    if (!t || Math.abs(t.clientX - lpAt.x) > 12 || Math.abs(t.clientY - lpAt.y) > 12) { clearTimeout(lpTimer); lpTimer = 0; }
  }, { passive: true });
  view.addEventListener('touchend', () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = 0; } }, { passive: true });

  view.addEventListener('click', (e) => {
    if (lpFired) { lpFired = false; e.preventDefault(); e.stopPropagation(); return; }
    const dots = e.target.closest('.cdots');
    if (dots) {
      e.preventDefault();
      e.stopPropagation();
      const card = dots.closest('.card');
      const v = card ? items.find((x) => x.id === card.dataset.id) : null;
      hideAsk(card && card.dataset.ch, (v && v.channel) || '');
      return;
    }
    const rm = e.target.closest('[data-remove]');
    if (rm) { e.preventDefault(); e.stopPropagation(); histRemove(rm.dataset.remove); renderHistory(); return; }
    const drop = e.target.closest('[data-drop]');
    if (drop) { e.preventDefault(); e.stopPropagation(); searchRemove(drop.dataset.drop); renderSearch(); return; }
    const chip = e.target.closest('.chip');
    if (chip) { lastQuery = chip.dataset.q; $('#q').value = lastQuery; searchRemember(lastQuery); items = []; load('search'); return; }
    if (e.target.closest('#clearSearch')) { searchClear(); renderSearch(); return; }
    const c = e.target.closest('.card, .scard');
    if (!c) return;
    const id = c.dataset.id;
    const v = items.find((x) => x.id === id) || histFind(id);
    if (v && v.channelId) openBump(v.channelId, v.channel);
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
  // A brightness drag used to persist and dim the whole app, feed included, until it looked like a
  // broken screen. Below half it is now repaired at boot, and the dim only ever applies to the player.
  let bright = +(localStorage.getItem('kt_bright') || 1);
  if (!(bright >= 0.5)) { bright = 1; try { localStorage.setItem('kt_bright', '1'); } catch (e) {} }

  function cmd(func, args) {
    try { frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func: func, args: args || [] }), '*'); } catch (e) {}
  }

  // Open a link in the phone's browser. The native opener is the reliable route on Android;
  // the window.open fallback is for the harness and for the day the plugin is missing.
  function openExternal(url) {
    if (!url) return;
    try {
      const p = invoke && invoke('plugin:opener|open_url', { url: url });
      if (p && p.catch) { p.catch(() => { try { window.open(url, '_blank'); } catch (e) {} }); return; }
    } catch (e) {}
    try { window.open(url, '_blank'); } catch (e) {}
  }

  // The embed URL is v0.5.0's, character for character: that is the build where playback worked.
  // The cookie-less host is used only as a retry when the normal embed reports it cannot play.
  // Three ways to ask YouTube for the same video, in order: the v0.5.0 URL, the cookie-less host,
  // then the plain embed with no JS API and no origin parameter. Only if all three fail do we
  // tell him in Arabic.
  function embedUrl(id, resume, mode) {
    const m = mode || 0;
    const base = m === 1 ? 'https://www.youtube-nocookie.com/embed/' : 'https://www.youtube.com/embed/';
    if (m === 2) return base + encodeURIComponent(id) + '?autoplay=1&playsinline=1&rel=0' + (resume || '');
    return base + encodeURIComponent(id) +
      '?autoplay=1&playsinline=1&rel=0&enablejsapi=1' + (resume || '') +
      '&origin=' + encodeURIComponent(location.origin);
  }

  // ---- a video YouTube will not play inside the app ----
  let tryStage = {};
  let deadTimer = 0;
  let deadSkip = 0;
  let autoSkip = false;
  function nextCandidate(id) {
    const i = items.findIndex((x) => x.id === id);
    if (i >= 0) {
      for (let k = i + 1; k < items.length; k += 1) if (items[k] && items[k].id && items[k].id !== id) return items[k];
    }
    const rel = (relList || []).filter((x) => x && x.id && x.id !== id);
    return rel[0] || null;
  }
  // A player that loads and then never starts is what YouTube's bot check looks like from here: no
  // error event ever arrives. Ten seconds of silence is enough to offer the way out without covering
  // the video, which still shows YouTube's own page and its own Sign in button.
  let stallTimer = 0;
  function stallHide() {
    clearTimeout(stallTimer);
    stallTimer = 0;
    const s = $('#stall');
    if (s) s.classList.add('hidden');
  }
  function stallArm() {
    stallHide();
    stallTimer = setTimeout(() => {
      stallTimer = 0;
      const d = $('#dead');
      if (d && !d.classList.contains('hidden')) return;
      if (playerState === 1) return;
      if (document.hidden) return;
      const s = $('#stall');
      if (s) s.classList.remove('hidden');
    }, 10000);
  }
  function watchUrl(id) { return 'https://www.youtube.com/watch?v=' + encodeURIComponent(id || currentId || ''); }
  function openInYouTube() { openExternal(watchUrl(currentId)); }
  const ytBtn = $('#ytopen');
  if (ytBtn) ytBtn.onclick = openInYouTube;
  const stallBar = $('#stall');
  if (stallBar) stallBar.onclick = openInYouTube;

  function deadHide() {
    clearTimeout(deadTimer);
    deadTimer = 0;
    const d = $('#dead');
    if (d) d.classList.add('hidden');
  }
  function deadShow(v, code) {
    stallHide();
    const d = $('#dead');
    if (!d) return;
    const id = (v && v.id) || currentId;
    // One retry on the cookie-less host: it plays where the main embed is refused by a consent wall
    // or by blocked third-party cookies inside a WebView. If that fails too, say it in Arabic.
    const stage = tryStage[id] || 0;
    if (id && stage < 2 && (code === 101 || code === 150 || code === 2 || code === 5)) {
      tryStage[id] = stage + 1;
      frame.src = embedUrl(id, '', tryStage[id]);
      return;
    }
    let msg = 'الفيديو ده مش بيشتغل هنا دلوقتي.';
    if (code === 100) msg = 'الفيديو ده مش موجود أو اتحذف من يوتيوب.';
    else if (code === 101 || code === 150) msg = 'يوتيوب رافض يشغّل الفيديو ده جوه التطبيق. جرّبه في يوتيوب نفسه.';
    else if (code === 2 || code === 5) msg = 'حصلت مشكلة في تشغيل الفيديو ده.';
    $('#deadMsg').textContent = msg;
    // The embed can also come back as YouTube's bot check ("Sign in to confirm you're not a bot"),
    // which fires no player error at all: the player simply never starts. The app has no signed-in
    // YouTube session in its WebView, so the only working exit is YouTube itself, where he is signed in.
    const bot = $('#deadBot');
    const known = !!(v && v.title) && code !== 100;
    if (bot) {
      bot.textContent = known ? 'يوتيوب طالب تسجيل دخول (Sign in to confirm you\u2019re not a bot)، والتطبيق مش مسجّل دخول فيه. اضغط الزرار تحت والفيديو هيتشغّل في المتصفح.' : '';
      bot.style.display = known ? '' : 'none';
    }
    const msgEl = $('#deadMsg');
    if (msgEl) msgEl.style.display = known ? 'none' : '';
    const urlEl = $('#deadUrl');
    if (urlEl) urlEl.style.display = known ? 'none' : '';
    // We only get here after the API already returned this video with a title, so the video itself
    // exists: what failed is the network path to the player. A VPN is the usual reason.
    const vpn = $('#deadVpn');
    if (vpn) {
      vpn.textContent = (code === 100 || !(v && v.title)) ? '' :
        'ولو عندك VPN شغال: اطفيه أو استثنِ التطبيق منه (Split tunneling) وجرّب تاني.';
    }
    $('#deadUrl').textContent = 'youtube.com/watch?v=' + id;
    d.classList.remove('hidden');
    $('#deadOpen').onclick = () => {
      clearTimeout(deadTimer);
      deadTimer = 0;
      openExternal('https://www.youtube.com/watch?v=' + encodeURIComponent(id));
    };
    // This player autoplays, so a dead video steps over to the next one instead of sitting there.
    // Two in a row is the cap: a channel of blocked videos must not spin.
    const nx = nextCandidate(id);
    if (nx && deadSkip < 2) {
      deadTimer = setTimeout(() => {
        deadTimer = 0;
        deadSkip += 1;
        toast('بنعدّي: ' + String(nx.title || '').slice(0, 36));
        autoSkip = true;
        openVideo(nx.id, nx);
      }, 3200);
    }
  }
  window.addEventListener('message', (e) => {
    if (!/youtube(-nocookie)?\.com$/.test(new URL(e.origin).hostname)) return;
    try {
      const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      if (d.event === 'onStateChange') {
        playerState = d.info;
        if (d.info === 1 || d.info === 3) stallHide();
        if (d.info === 0 && relList && relList.length) {
          const nx = relList.find((x) => x.id !== currentId);
          if (nx) { toast('بعده: ' + (nx.title || '').slice(0, 40)); openVideo(nx.id, nx); }
        }
      }
      else if (d.event === 'onError') {
        const known = items.find((x) => x.id === currentId) || histFind(currentId) || { id: currentId };
        deadShow(known, d.info);
      }
      else if (d.event === 'infoDelivery' && d.info) {
        if (typeof d.info.playerState === 'number') playerState = d.info.playerState;
        if (typeof d.info.currentTime === 'number') currentTime = d.info.currentTime;
        if (typeof d.info.duration === 'number') currentDur = d.info.duration;
        if (Array.isArray(d.info.availableQualityLevels)) qLevels = d.info.availableQualityLevels;
        if (typeof d.info.playbackQuality === 'string') qNow = d.info.playbackQuality;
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

  function applyBright() {
    const w = $('#watch');
    const inPlayer = !!w && !w.classList.contains('hidden');
    $('#dim').style.opacity = inPlayer ? String(Math.max(0, Math.min(0.5, 1 - bright))) : '0';
  }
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
  let qLevels = [];
  let qNow = '';
  // A single tap on the video shows or hides the control row; a double tap on a side jumps ten
  // seconds. Tapping must never pause on its own, which is what the old toggle did.
  let lastTap = 0;
  let tapTimer = 0;
  function tapSide(side) {
    const now = Date.now();
    if (now - lastTap < 340) {
      clearTimeout(tapTimer);
      lastTap = 0;
      const delta = side === 'l' ? -10 : 10;
      const to = Math.max(0, (currentTime || 0) + delta);
      cmd('seekTo', [to, true]);
      hud((delta > 0 ? '\u23e9 +10' : '\u23ea -10') + ' \u00b7 ' + clock(to));
      return;
    }
    lastTap = now;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      const p = $('#player');
      if (p) p.classList.toggle('hidebar');
    }, 340);
  }
  gesture($('#gl'), {
    start: () => bright,
    set: (b, d) => { bright = Math.max(0.5, Math.min(1, b + d * 1.2)); localStorage.setItem('kt_bright', bright); applyBright(); hud('☀ ' + Math.round(bright * 100) + '%'); },
  }, () => tapSide('l'));
  gesture($('#gr'), {
    start: () => vol,
    set: (b, d) => { vol = Math.max(0, Math.min(100, Math.round(b + d * 120))); localStorage.setItem('kt_vol', vol); cmd('setVolume', [vol]); hud('🔊 ' + vol + '%'); },
  }, () => tapSide('r'));

  let watching = false;
  function openVideo(id, v) {
    if (!id) return;
    if (!autoSkip) { deadSkip = 0; tryStage[id] = 0; }
    autoSkip = false;
    deadHide();
    playerState = -1;
    currentId = id;
    currentTime = 0;
    currentDur = 0;
    const saved = histFind(id);
    const resume = saved && saved.pos > 20 && (!saved.dur || saved.pos < saved.dur - 30) ? '&start=' + Math.round(saved.pos) : '';
    frame.src = embedUrl(id, resume, false);
    stallArm();
    $('#watch').classList.remove('hidden');
    applyBright();
    setFull(false);
    if (v) renderInfo(v); else $('#info').innerHTML = '<div class="muted">بجيب التفاصيل…</div>';
    if (v) histTouch(v);
    else if (saved) histTouch(saved);
    if (resume) toast('بيكمل من ' + clock(saved.pos));
    if (!watching) { history.pushState({ w: 1 }, ''); watching = true; }
    if (invoke) {
      invoke('video', { key: store.key, id: id }).then((full) => {
        if (full && currentId === id && !$('#watch').classList.contains('hidden')) { renderInfo(full); histTouch(full); }
      }).catch(() => {});
    }
  }
  function infoHtml(v) {
    let act = '';
    const d = v.description ? esc(v.description) : '';
    if (acctSigned && v && v.id) {
      act = '<div class="chips"><button class="chip" id="likeBtn">👍 لايك</button>' +
        (v.channelId ? '<button class="chip" id="subBtn" data-ch="' + esc(v.channelId) + '">اشترك</button>' : '') +
        '</div>';
    }
    return (v.title ? '<h2>' + esc(v.title) + '</h2>' : '') + '<div class="m">' + esc(v.channel) + (views(v.views) ? ' · ' + views(v.views) : '') +
      (ago(v.published) ? ' · ' + ago(v.published) : '') + '</div>' + act +
      (d ? '<div class="desc" id="desc">' + d + '</div><button class="more" id="descMore">المزيد</button>' : '') +
      '<div id="relWrap"></div><div id="cmtWrap"></div>';
  }
  function renderInfo(v) {
    $('#info').innerHTML = infoHtml(v);
    const more = $('#descMore');
    if (more) more.onclick = () => {
      const d = $('#desc');
      const open = d.classList.toggle('open');
      more.textContent = open ? 'أقل' : 'المزيد';
    };
    const chs = chaptersOf(v && v.description);
    const wrap = $('#relWrap');
    if (wrap && chs.length) {
      wrap.insertAdjacentHTML('beforebegin', '<div class="sec-h">الفصول</div><div class="prow chaps">' +
        chs.map((c) => '<button class="pchip" data-seek="' + c.sec + '">' + clock(c.sec) + ' · ' + esc(c.label) + '</button>').join('') + '</div>');
    }
    commentsPlaceholder();
    loadRelated(v || {});
  }
  let relKey = '';
  let relatedById = {};
  function vrow(v) {
    const th = v.thumb || v.thumbnail || '';
    const d = dur(v.duration);
    return '<a class="vrow" data-id="' + esc(v.id) + '"><div class="vt">' +
      (th ? '<img loading="lazy" src="' + esc(th) + '" alt="" onerror="this.remove()">' : '') +
      (d ? '<span class="dur">' + d + '</span>' : '') +
      '</div><div class="vi"><div class="vh">' + esc(v.title) + '</div><div class="vm">' + esc(v.channel || '') +
      (views(v.views) ? ' · ' + views(v.views) : '') + '</div></div></a>';
  }
  let relList = null;
  async function loadRelated(v) {
    const wrap = $('#relWrap');
    if (!wrap || !invoke) return;
    const ch = (v && v.channelId) || '';
    const vid = (v && v.id) || currentId;
    const key = vid + '|' + ch;
    const paint = (w, list) => {
      if (!list.length) { w.innerHTML = ''; return; }
      relatedById = {};
      list.forEach((x) => { relatedById[x.id] = x; });
      w.innerHTML = '<div class="sec-h">فيديوهات مقترحة<span>' + list.length + '</span></div>' + list.map(vrow).join('');
    };
    if (relKey === key) { if (relList) paint(wrap, relList); return; }
    relKey = key;
    relList = null;
    wrap.innerHTML = '<div class="sec-h">فيديوهات مقترحة</div><p class="muted">بجيب…</p>';
    const seen = {};
    if (vid) seen[vid] = 1;
    const list = [];
    if (ch) {
      try {
        const r = await invoke('channel_uploads', { key: store.key, channelId: ch });
        (r.items || []).forEach((x) => { if (x.id && !seen[x.id] && list.length < 12) { seen[x.id] = 1; list.push(x); } });
      } catch (e) {}
    }
    if (list.length < 6) {
      try {
        const t = await invoke('trending', { key: store.key, region: store.region });
        (t.items || []).forEach((x) => { if (x.id && !seen[x.id] && list.length < 12) { seen[x.id] = 1; list.push(x); } });
      } catch (e) {}
    }
    if (relKey !== key) return;
    relList = list;
    const w = $('#relWrap');
    if (w) paint(w, list);
  }
  function commentsPlaceholder() {
    const w = $('#cmtWrap');
    if (!w || !invoke) return;
    w.innerHTML = '<div class="sec-h">التعليقات</div><button class="btn ghost wide" id="loadCmt">اعرض التعليقات</button>';
    const b = $('#loadCmt');
    if (b) b.onclick = loadComments;
  }
  function cmt(c) {
    return '<div class="cmt"><div class="cmt-h"><span class="cmt-a">' + esc(c.author) + '</span><span>' +
      (c.likes ? '👍 ' + c.likes : '') + '</span></div><p class="cmt-t">' + esc(c.text) + '</p></div>';
  }
  async function loadComments() {
    const w = $('#cmtWrap');
    if (!w || !currentId) return;
    const id = currentId;
    w.innerHTML = '<div class="sec-h">التعليقات</div><p class="muted">بجيب التعليقات…</p>';
    let r = null;
    try { r = await invoke('comments', { key: store.key, videoId: id }); }
    catch (e) {
      if (id === currentId) w.innerHTML = '<div class="sec-h">التعليقات</div><p class="muted">التعليقات مش متاحة دلوقتي.</p>';
      return;
    }
    if (id !== currentId) return;
    const items = (r && r.items) || [];
    const head = '<div class="sec-h">التعليقات</div>';
    if (r && r.disabled) { w.innerHTML = head + '<p class="muted">التعليقات مقفولة على الفيديو ده.</p>'; return; }
    if (!items.length) { w.innerHTML = head + '<p class="muted">مفيش تعليقات لسه.</p>'; return; }
    w.innerHTML = '<div class="sec-h">التعليقات<span>' + items.length + '</span></div>' + items.map(cmt).join('');
  }
  // ---- player sheet: speed, captions, sleep timer ----
  let speed = +(localStorage.getItem('kt_speed') || 1);
  let sleepTimer = 0;
  function openPlayerSheet() {
    const body = $('#psheetBody');
    if (!body) return;
    const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    const sleeps = [0, 15, 30, 60];
    const qNames = { auto: 'تلقائي', hd1080: '1080p', hd720: '720p', large: '480p', medium: '360p', small: '240p', tiny: '144p' };
    const qList = (qLevels && qLevels.length ? ['auto'].concat(qLevels.filter((x) => x !== 'auto')) : ['auto', 'hd1080', 'hd720', 'large', 'medium', 'small']);
    body.innerHTML = '<div class="sc-h">الجودة</div><div class="prow">' +
      qList.map((q) => '<button class="pchip' + (q === (qNow || 'auto') ? ' on' : '') + '" data-q="' + q + '">' + (qNames[q] || q) + '</button>').join('') +
      '</div><p class="muted" style="margin-top:8px">الجودة بتتحدد كتعليم ليوتيوب، وممكن ما تتنفذش لو النت ضعيف.</p>' +
      '<div class="sc-h" style="margin-top:16px">سرعة التشغيل</div><div class="prow">' +
      speeds.map((x) => '<button class="pchip' + (x === speed ? ' on' : '') + '" data-speed="' + x + '">' + x + '×</button>').join('') +
      '</div><div class="sc-h" style="margin-top:16px">الترجمة</div><div class="prow">' +
      '<button class="pchip" data-cap="off">مقفولة</button>' +
      '<button class="pchip" data-cap="ar">عربي</button>' +
      '<button class="pchip" data-cap="en">English</button></div>' +
      '<div class="sc-h" style="margin-top:16px">مؤقت النوم</div><div class="prow">' +
      sleeps.map((m) => '<button class="pchip' + ((m === 0 && !sleepTimer) || (sleepTimer && m) ? '' : '') + '" data-sleep="' + m + '">' +
        (m ? m + ' دقيقة' : 'مقفول') + '</button>').join('') + '</div>';
    body.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => {
      const q = b.getAttribute('data-q');
      cmd('setPlaybackQuality', [q]);
      hud('\u0627\u0644\u062c\u0648\u062f\u0629: ' + (qNames[q] || q));
      body.querySelectorAll('[data-q]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    body.querySelectorAll('[data-speed]').forEach((b) => (b.onclick = () => {
      speed = +b.getAttribute('data-speed');
      localStorage.setItem('kt_speed', String(speed));
      cmd('setPlaybackRate', [speed]);
      hud(speed + '×');
      body.querySelectorAll('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    body.querySelectorAll('[data-cap]').forEach((b) => (b.onclick = () => {
      const c = b.getAttribute('data-cap');
      if (c === 'off') cmd('unloadModule', ['captions']);
      else { cmd('loadModule', ['captions']); cmd('setOption', ['captions', 'track', { languageCode: c }]); }
      hud(c === 'off' ? 'الترجمة مقفولة' : 'الترجمة: ' + c);
    }));
    body.querySelectorAll('[data-sleep]').forEach((b) => (b.onclick = () => {
      const m = +b.getAttribute('data-sleep');
      clearTimeout(sleepTimer);
      sleepTimer = 0;
      if (m) {
        sleepTimer = setTimeout(() => { cmd('pauseVideo'); hud('مؤقت النوم'); }, m * 60000);
        hud('هيقف بعد ' + m + ' دقيقة');
      } else hud('مؤقت النوم مقفول');
    }));
    $('#psheet').classList.remove('hidden');
  }
  function chaptersOf(text) {
    const out = [];
    String(text || '').split('\n').forEach((line) => {
      const m = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*[-–:]?\s*(.+)$/.exec(line);
      if (!m) return;
      const sec = (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
      if (sec > 0 && m[4] && m[4].trim().length > 1) out.push({ sec: sec, label: m[4].trim().slice(0, 80) });
    });
    return out.slice(0, 20);
  }
  function setFull(on) {
    $('#watch').classList.toggle('full', !!on);
    const b = $('#fs');
    if (b) b.textContent = on ? '✕' : '⤢';
  }
  function closeVideo() {
    if (currentId) {
      histProgress(currentId, currentTime, currentDur);
      if (currentTime >= 30) markWatched(currentId);
    }
    $('#watch').classList.add('hidden');
    sheetHide();
    applyBright();
    frame.src = 'about:blank';
    setFull(false);
    watching = false;
    currentId = '';
    relKey = '';
    if (tab === 'home') { if (items.length) renderFeed(continueWatching()); else renderHome(); }
    else if (tab === 'history') renderHistory();
  }
  $('#fs').onclick = () => setFull(!$('#watch').classList.contains('full'));
  $('#pset').onclick = () => openPlayerSheet();
  let capOn = false;
  $('#cc').onclick = () => {
    capOn = !capOn;
    if (capOn) { cmd('loadModule', ['captions']); cmd('setOption', ['captions', 'track', { languageCode: 'ar' }]); }
    else cmd('unloadModule', ['captions']);
    $('#cc').classList.toggle('on', capOn);
    hud(capOn ? '\u0627\u0644\u062a\u0631\u062c\u0645\u0629 \u0634\u063a\u0627\u0644\u0629' : '\u0627\u0644\u062a\u0631\u062c\u0645\u0629 \u0645\u0642\u0641\u0648\u0644\u0629');
  };
  $('#psheetClose').onclick = sheetHide;
  $('#psheet').onclick = (e) => { if (e.target.id === 'psheet') sheetHide(); };
  $('#back').onclick = () => {
    if ($('#watch').classList.contains('full')) { setFull(false); return; }
    if (watching) history.back(); else closeVideo();
  };
  window.addEventListener('popstate', () => {
    if ($('#watch').classList.contains('full')) { setFull(false); if (watching) history.pushState({ w: 1 }, ''); return; }
    if (watching) closeVideo();
  });

  document.addEventListener('click', (e) => {
    const seek = e.target.closest('[data-seek]');
    if (seek) { cmd('seekTo', [+seek.getAttribute('data-seek'), true]); cmd('playVideo'); return; }
    const row = e.target.closest('.vrow');
    if (row) { const it = relatedById[row.getAttribute('data-id')]; if (it) { openVideo(it.id, it); return; } }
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
  const sheetEl = $('#sheet');
  if (sheetEl) sheetEl.onclick = (e) => { if (e.target.id === 'sheet') sheetHide(); };
  window.addEventListener('popstate', sheetHide);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { sheetHide(); applyBright(); } });
  if (invoke) {
    // The native sign-in hands us a short-lived access token, so ask the plugin for a silent
    // renewal before deciding he is signed out. Without this the app quietly drops to signed out
    // about an hour after every sign-in and the like and subscribe buttons disappear.
    ensureToken().then((ok) => {
      if (ok) { acctSigned = true; syncTick(); return; }
      return invoke('oauth_status').then((st) => {
        acctSigned = !!(st && st.signed_in && ((st.expires_in || 0) > 0 || st.has_refresh));
        if (acctSigned) syncTick();
      });
    }).catch(() => {});
  }
  setTab('home');
})();
