/* GO Glacier Lab — application. */
(function () {
  'use strict';

  const DAY = GO.DAY_MS;
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const SPIN_START = Forcing.idx(1994, 10);   // spin-up from 1 Oct 1994 (hydrological years 1995-1999)
  const START_YEAR = 1999;                    // geometry = state at the end of hydrological year 1999
  const CAL_END = 2020;
  const DN2000 = Date.UTC(2000, 0, 1) / DAY;
  const DN2010 = Date.UTC(2010, 0, 1) / DAY;
  const DN2020 = Date.UTC(2020, 0, 1) / DAY;
  const MB_LIM = 3;
  const EXAMPLE_GLACIER = 'RGI60-11.00897';

  const store = {
    get(k) { try { const v = localStorage.getItem('goglacierlab:' + k); return v ? JSON.parse(v) : null; } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('goglacierlab:' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };

  const S = {
    index: [], byId: {}, data: null, rgiid: null, geom: null,
    tab: 'calibrate',
    params: GO.defaults(),
    calSource: 'era5', calUpload: null,
    scenarios: [],
    calYear: 2020, calMapMode: 'mb',
    projMetric: 'volume', projYear: null, projMapScen: null, projMapMode: 'ice',
    cache: {}, glacierCache: {}, perGlacier: store.get('perGlacier') || {},
    cal: null, proj: null, playing: null,
  };

  // ------------------------------------------------------------------ helpers

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d) => (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
  const sgn = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
  const ICON = {
    good: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    warning: '<svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5v.01"/><path d="M10.3 3.9L2.6 17.3A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.7L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
    critical: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function download(name, text) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; render(); });
  }

  function savePerGlacier() {
    if (!S.rgiid) return;
    S.perGlacier[S.rgiid] = {
      params: S.params,
      calSource: S.calSource,
      calUpload: S.calUpload ? { name: S.calUpload.name, series: S.calUpload.series, z: S.calUpload.z, warnings: S.calUpload.warnings, first: S.calUpload.first, last: S.calUpload.last } : null,
      scenarios: S.scenarios.map(s => ({ id: s.id, name: s.name, raw: s.raw, z: s.z, bc: s.bc, slot: s.slot, first: s.first, last: s.last, warnings: s.warnings })),
    };
    store.set('perGlacier', S.perGlacier);
  }

  let hashTimer = null;
  function updateHash() {
    clearTimeout(hashTimer);
    hashTimer = setTimeout(() => {
      const p = GO.PARAMS.map(q => +S.params[q.key].toFixed(4)).join(',');
      const h = `#g=${S.rgiid}&p=${p}&tab=${S.tab}`;
      try { history.replaceState(null, '', h); } catch (e) { /* file:// */ }
      savePerGlacier();
    }, 250);
  }

  function parseHash() {
    const h = {};
    location.hash.replace(/^#/, '').split('&').forEach(kv => {
      const [k, v] = kv.split('=');
      if (k) h[k] = decodeURIComponent(v || '');
    });
    return h;
  }

  // ------------------------------------------------------------------ theme

  function isDark() {
    const t = document.documentElement.getAttribute('data-theme');
    if (t) return t === 'dark';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function initTheme() {
    const t = store.get('theme');
    if (t) document.documentElement.setAttribute('data-theme', t);
    $('#theme-btn').addEventListener('click', () => {
      const next = isDark() ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      store.set('theme', next);
      maps.forEach(m => m.setTheme(isDark()));
      drawGlobe();
      render();
    });
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (!document.documentElement.getAttribute('data-theme')) { maps.forEach(m => m.setTheme(isDark())); render(); }
      });
    }
  }

  // ------------------------------------------------------------------ parameters UI

  const pop = document.createElement('div');
  pop.className = 'pop';
  document.body.appendChild(pop);

  function showPop(btn, html) {
    pop.innerHTML = html;
    const r = btn.getBoundingClientRect();
    pop.style.opacity = 1;
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left = r.left + r.width / 2 - pw / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
    let top = r.top - ph - 8;
    if (top < 8) top = r.bottom + 8;
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }
  const hidePop = () => { pop.style.opacity = 0; };

  function decimals(step) { const s = String(step); return s.includes('.') ? s.split('.')[1].length : 0; }

  function buildParams() {
    const root = $('#params');
    root.innerHTML = '';
    const groups = [];
    GO.PARAMS.forEach(q => { if (!groups.includes(q.group)) groups.push(q.group); });
    groups.forEach(gname => {
      const g = document.createElement('div');
      g.className = 'pgroup';
      g.innerHTML = `<div class="pgroup-h">${gname}</div>`;
      GO.PARAMS.filter(q => q.group === gname).forEach(q => {
        const d = decimals(q.step);
        const el = document.createElement('div');
        el.className = 'param';
        el.dataset.k = q.key;
        const defPct = (q.def - q.min) / (q.max - q.min) * 100;
        el.innerHTML = `
          <div class="param-top">
            <span class="param-label">${q.label} <span class="param-sym">${q.sym}</span></span>
            <button class="info" type="button" aria-label="About ${q.label}">i</button>
            <input class="param-val" type="number" min="${q.min}" max="${q.max}" step="${q.step}" aria-label="${q.label} value">
            <span class="param-unit">${q.unit}</span>
          </div>
          <div class="range">
            <div class="rail"></div><div class="fill"></div><div class="def" style="left:${defPct}%" title="Default ${q.def}"></div>
            <input type="range" min="${q.min}" max="${q.max}" step="${q.step}" aria-label="${q.label}">
          </div>
          <div class="range-ends"><span>${q.min}</span><span>${q.max}</span></div>`;
        const range = el.querySelector('input[type=range]');
        const val = el.querySelector('.param-val');
        const info = el.querySelector('.info');
        range.addEventListener('input', () => setParam(q.key, +range.value));
        range.addEventListener('dblclick', () => setParam(q.key, q.def));
        val.addEventListener('change', () => {
          let v = parseFloat(val.value);
          if (!Number.isFinite(v)) v = S.params[q.key];
          setParam(q.key, Math.min(Math.max(v, q.min), q.max));
        });
        val.addEventListener('keydown', e => { if (e.key === 'Enter') val.blur(); });
        const html = `<b>${q.label}</b><br>${q.info}<br><span style="opacity:.7">Range ${q.min} to ${q.max}${q.unit ? ' ' + q.unit : ''}; default ${q.def}.</span>`;
        info.addEventListener('mouseenter', () => showPop(info, html));
        info.addEventListener('focus', () => showPop(info, html));
        info.addEventListener('mouseleave', hidePop);
        info.addEventListener('blur', hidePop);
        el._sync = () => {
          const v = S.params[q.key];
          range.value = v;
          if (document.activeElement !== val) val.value = v.toFixed(d);
          el.querySelector('.fill').style.width = ((v - q.min) / (q.max - q.min) * 100) + '%';
          el.classList.toggle('changed', Math.abs(v - q.def) > 1e-9);
        };
        g.appendChild(el);
      });
      root.appendChild(g);
    });
    syncParams();
  }

  function syncParams() { $$('.param').forEach(el => el._sync && el._sync()); }

  function setParam(k, v) {
    S.params[k] = v;
    syncParams();
    updateHash();
    schedule();
  }

  // ------------------------------------------------------------------ glacier loading

  async function loadIndex() {
    const r = await fetch('data/glaciers.json');
    if (!r.ok) throw new Error('Could not load the glacier list');
    S.index = await r.json();
    S.index.forEach(g => { S.byId[g.rgiid] = g; });
  }

  async function loadGlacier(rgiid) {
    if (!S.glacierCache[rgiid]) {
      const r = await fetch(`data/glaciers/${rgiid}.json`);
      if (!r.ok) throw new Error('Could not load ' + rgiid);
      S.glacierCache[rgiid] = await r.json();
    }
    return S.glacierCache[rgiid];
  }

  async function selectGlacier(rgiid, fromHash) {
    if (!S.byId[rgiid]) rgiid = S.byId[EXAMPLE_GLACIER] ? EXAMPLE_GLACIER : S.index[0].rgiid;
    if (S.rgiid && S.rgiid !== rgiid) savePerGlacier();
    document.body.classList.add('loading');
    stopPlay();
    let data;
    try { data = await loadGlacier(rgiid); }
    catch (e) { toast(e.message); document.body.classList.remove('loading'); return; }
    S.rgiid = rgiid;
    S.data = data;
    S.geom = GO.makeGeometry(data.geometry, 20);
    S.cache = {};

    const saved = S.perGlacier[rgiid] || {};
    if (!fromHash) S.params = Object.assign(GO.defaults(), saved.params || {});
    S.calSource = saved.calSource === 'upload' && saved.calUpload ? 'upload' : 'era5';
    S.calUpload = saved.calUpload ? Object.assign({ id: 'cal-' + Date.now() }, saved.calUpload) : null;
    S.scenarios = (saved.scenarios || []).map(s => Object.assign({}, s));
    S.projYear = null;
    S.projMapScen = S.scenarios.length ? S.scenarios[0].id : null;
    S.calYear = Math.min(S.calYear, CAL_END);

    store.set('last', rgiid);
    maps.forEach(m => m.setGlacier(data.grid, S.geom, isDark()));
    renderHero();
    renderSources();
    renderScenarioList();
    syncParams();
    updateHash();
    document.body.classList.remove('loading');
    render();
  }

  // ------------------------------------------------------------------ hero

  let land = null;
  async function loadLand() {
    if (land) return land;
    try {
      const r = await fetch('https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json');
      const topo = await r.json();
      land = topojson.feature(topo, topo.objects.land);
    } catch (e) { land = null; }
    return land;
  }

  function drawGlobe() {
    const svg = d3.select('#hero-globe');
    if (!S.data) return;
    const m = S.data.meta;
    const proj = d3.geoOrthographic().scale(56).translate([60, 60]).rotate([-m.lon, -Math.max(Math.min(m.lat, 60), -60) * 0.8]).clipAngle(90);
    const path = d3.geoPath(proj);
    svg.selectAll('*').remove();
    svg.append('path').attr('class', 'sphere').attr('d', path({ type: 'Sphere' }));
    svg.append('path').attr('class', 'grat').attr('d', path(d3.geoGraticule10()));
    if (land) svg.append('path').attr('class', 'land').attr('d', path(land));
    const p = proj([m.lon, m.lat]);
    if (p) {
      svg.append('circle').attr('class', 'pin-halo').attr('cx', p[0]).attr('cy', p[1]).attr('r', 11);
      svg.append('circle').attr('class', 'pin').attr('cx', p[0]).attr('cy', p[1]).attr('r', 4.5);
    }
  }

  function renderHero() {
    const m = S.data.meta, h = S.data.hugonnet['2000-2020'];
    $('#glacier-btn-name').textContent = m.name;
    $('#glacier-btn-sub').textContent = [m.country, m.region].filter(Boolean).join(' · ');
    $('#hero-eyebrow').textContent = [m.country, m.region, m.rgiid].filter(Boolean).join(' · ');
    $('#hero-name').textContent = m.name;
    document.title = m.name + ' · GO Glacier Lab';
    const facts = [
      [num(m.area_km2, m.area_km2 < 10 ? 2 : 1) + ' km²', 'Area' + (m.rgi_year ? ` (outline ${m.rgi_year})` : '')],
      [`${num(m.zmin, 0)}–${num(m.zmax, 0)} m`, 'Elevation range'],
      [num(m.zmed, 0) + ' m', 'Median elevation'],
      [num(m.volume_km3, m.volume_km3 < 1 ? 3 : 2) + ' km³', 'Ice volume (Farinotti 2019)'],
      [sgn(h.rate, 2) + ' ± ' + h.err.toFixed(2), 'm w.e. a⁻¹, 2000–2020 (Hugonnet)'],
    ];
    const detail = [false, false, true, true, false];
    $('#hero-facts').innerHTML = facts.map((f, i) => `<div class="fact${detail[i] ? ' detail' : ''}"><b>${f[0]}</b><span>${f[1]}</span></div>`).join('');
    $('#example-load').hidden = S.rgiid !== EXAMPLE_GLACIER;
    drawGlobe();
    loadLand().then(drawGlobe);
  }

  // ------------------------------------------------------------------ calibration forcing

  function era5Monthly() { return Forcing.fromEra5(S.data.era5); }

  /** Historical monthly series at Zmed used for calibration (and as the projection base). */
  function baseMonthly() {
    const m = S.data.meta;
    if (S.calSource === 'upload' && S.calUpload && !S.calUpload.error) {
      return Forcing.lapseShift(S.calUpload.series, S.calUpload.z, m.zmed);
    }
    return era5Monthly();
  }
  function baseKey() {
    return S.calSource === 'upload' && S.calUpload && !S.calUpload.error ? `up:${S.calUpload.id}:${S.calUpload.z}` : 'era5';
  }
  function baseLabel() { return baseKey() === 'era5' ? 'ERA5' : 'your historical data'; }

  function dailyFor(key, monthly) {
    if (!S.cache[key]) {
      const padded = Forcing.padStart(monthly, SPIN_START);
      S.cache[key] = { F: GO.dailyForcing(padded.series, S.data.meta.lat, S.data.meta.zmed), padded: padded.padded, monthly: padded.series };
    }
    return S.cache[key];
  }

  function validateCalUpload(u) {
    const s = u.series;
    const i0 = Forcing.startIdx(s), i1 = Forcing.endIdx(s);
    if (i0 > Forcing.idx(2000, 1) || i1 < Forcing.idx(2019, 12)) {
      u.error = `The file covers ${u.first} to ${u.last}. Calibration needs at least January 2000 to December 2019.`;
    } else u.error = null;
    u.spinNote = i0 > SPIN_START ? `Starts after October 1994: the five-year spin-up repeats your first year.` : null;
  }

  function renderSources() {
    const m = S.data.meta, e = S.data.era5;
    $$('#cal-source button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.calSource)));
    $('#cal-era5').hidden = S.calSource !== 'era5';
    $('#cal-upload').hidden = S.calSource !== 'upload';
    $('#era5-note').innerHTML = `Monthly ERA5 from the nearest grid cell (${e.cell_lat.toFixed(2)}°, ${e.cell_lon.toFixed(2)}°, surface at ${num(e.cell_z, 0)} m), `
      + `shifted ${sgn(e.shift_K, 2)} K to the glacier's median elevation (${num(m.zmed, 0)} m) with a 6.5 K km⁻¹ lapse rate.`;
    const info = $('#cal-file-info');
    const u = S.calUpload;
    if (!u) { info.innerHTML = ''; return; }
    info.innerHTML = `<div class="file-card">
        <div class="file-h"><span class="name">${esc(u.name)}</span><button class="x-btn" id="cal-remove" title="Remove">${ICON.x}</button></div>
        <div class="file-meta">${u.first} → ${u.last} · ${u.series.t.length} months</div>
        <div class="scen-opts">
          <label class="inline-field">Elevation of the temperatures <span><input type="number" id="cal-z" value="${u.z}" step="1"> m</span></label>
        </div>
        ${(u.warnings || []).map(w => `<div class="warn">${ICON.warning}<span>${esc(w)}</span></div>`).join('')}
        ${u.spinNote ? `<div class="warn">${ICON.warning}<span>${u.spinNote}</span></div>` : ''}
        ${u.error ? `<div class="err">${ICON.critical}<span>${esc(u.error)} Using ERA5 until a valid file is loaded.</span></div>` : ''}
      </div>`;
    $('#cal-remove').addEventListener('click', () => { S.calUpload = null; S.cache = {}; renderSources(); savePerGlacier(); schedule(); });
    $('#cal-z').addEventListener('change', ev => {
      const v = parseFloat(ev.target.value);
      if (Number.isFinite(v)) { u.z = v; S.cache = {}; savePerGlacier(); schedule(); }
    });
  }

  async function readFile(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('Could not read ' + file.name));
      r.readAsText(file);
    });
  }

  async function onCalFile(file) {
    try {
      const text = await readFile(file);
      const p = Forcing.parseCSV(text);
      const u = { id: 'cal-' + Date.now(), name: file.name, series: p.series, z: S.data.meta.zmed, warnings: p.warnings, first: p.first, last: p.last };
      validateCalUpload(u);
      S.calUpload = u;
      S.calSource = 'upload';
      S.cache = {};
      renderSources();
      savePerGlacier();
      schedule();
      toast(u.error ? 'File loaded, but it does not cover 2000–2019' : `Loaded ${file.name}`);
    } catch (e) { toast(e.message); }
  }

  // ------------------------------------------------------------------ scenarios

  function nextSlot() {
    const used = new Set(S.scenarios.map(s => s.slot));
    for (let i = 0; i < 6; i++) if (!used.has(i)) return i;
    return -1;
  }

  async function addScenarioText(text, name) {
    const slot = nextSlot();
    if (slot < 0) { toast('Up to 6 scenarios: remove one first'); return; }
    const p = Forcing.parseCSV(text);
    const sc = {
      id: 'sc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name: name.replace(/\.(csv|txt)$/i, ''), raw: p.series, z: S.data.meta.zmed, bc: false, slot,
      first: p.first, last: p.last, warnings: p.warnings,
    };
    S.scenarios.push(sc);
    if (!S.projMapScen) S.projMapScen = sc.id;
    renderScenarioList();
    savePerGlacier();
    schedule();
    toast(`Added ${sc.name}`);
  }

  async function onScenFiles(files) {
    for (const f of files) {
      try { await addScenarioText(await readFile(f), f.name); }
      catch (e) { toast(f.name + ': ' + e.message); }
    }
  }

  function scenInfo(sc) {
    const base = baseMonthly();
    const shifted = Forcing.lapseShift(sc.raw, sc.z, S.data.meta.zmed);
    const bc = Forcing.biasCorrect(shifted, base, 10);
    const sp = Forcing.splice(base, sc.bc && bc.ok ? bc.series : shifted);
    let error = null;
    if (!sp.series) error = `Your file starts in ${sc.first}, but the historical climate ends in ${Forcing.label(Forcing.endIdx(base))}: a gap of ${sp.gap} months. Start the file earlier.`;
    else if (Forcing.endIdx(sp.series) < Forcing.idx(2001, 9)) error = 'The scenario must run beyond 2001.';
    return { bc, sp, error, shifted };
  }

  function renderScenarioList() {
    const list = $('#scen-list');
    list.innerHTML = '';
    S.scenarios.forEach(sc => {
      const info = scenInfo(sc);
      const el = document.createElement('div');
      el.className = 'scen';
      const bcLabel = info.bc.ok
        ? `Bias-correct to ${baseLabel()} (monthly means over the ${Math.round(info.bc.years)}-year overlap, ${info.bc.from.slice(0, 4)}–${info.bc.to.slice(0, 4)})`
        : `Bias-correct to ${baseLabel()} (needs ≥ 10 years of overlap; this file has ${Math.max(0, Math.floor(info.bc.years))})`;
      el.innerHTML = `
        <div class="file-h">
          <span class="sw" style="background:var(--s${sc.slot + 1})"></span>
          <input class="scen-name" value="${esc(sc.name)}" aria-label="Scenario name">
          <button class="x-btn" title="Remove">${ICON.x}</button>
        </div>
        <div class="file-meta">${sc.first} → ${sc.last} · ${sc.raw.t.length} months</div>
        <div class="scen-opts">
          <label class="inline-field">Elevation of the temperatures <span><input type="number" class="scen-z" value="${sc.z}" step="1"> m</span></label>
          <label class="check ${info.bc.ok ? '' : 'disabled'}"><input type="checkbox" class="scen-bc" ${sc.bc && info.bc.ok ? 'checked' : ''} ${info.bc.ok ? '' : 'disabled'}><span>${bcLabel}</span></label>
        </div>
        ${(sc.warnings || []).map(w => `<div class="warn">${ICON.warning}<span>${esc(w)}</span></div>`).join('')}
        ${info.error ? `<div class="err">${ICON.critical}<span>${esc(info.error)}</span></div>` : ''}`;
      el.querySelector('.x-btn').addEventListener('click', () => {
        S.scenarios = S.scenarios.filter(s => s !== sc);
        if (S.projMapScen === sc.id) S.projMapScen = S.scenarios.length ? S.scenarios[0].id : null;
        renderScenarioList(); savePerGlacier(); schedule();
      });
      el.querySelector('.scen-name').addEventListener('input', ev => { sc.name = ev.target.value || 'Scenario'; savePerGlacier(); schedule(); });
      el.querySelector('.scen-z').addEventListener('change', ev => {
        const v = parseFloat(ev.target.value);
        if (Number.isFinite(v)) { sc.z = v; renderScenarioList(); savePerGlacier(); schedule(); }
      });
      el.querySelector('.scen-bc').addEventListener('change', ev => { sc.bc = ev.target.checked; savePerGlacier(); schedule(); });
      list.appendChild(el);
    });
  }

  // ------------------------------------------------------------------ runs

  function runCalibration() {
    const base = baseMonthly();
    const D = dailyFor('cal|' + baseKey(), base);
    const out = GO.run(S.geom, D.F, S.params, { start_year: START_YEAR, end_year: CAL_END });
    const A0 = out.A0;
    const m00 = GO.massAt(out, DN2000);
    const rate = (a, b, yrs) => (GO.massAt(out, b) - GO.massAt(out, a)) / A0 / yrs;
    return {
      out, base, D, A0,
      rates: { '2000-2010': rate(DN2000, DN2010, 10), '2010-2020': rate(DN2010, DN2020, 10), '2000-2020': rate(DN2000, DN2020, 20) },
      m00,
    };
  }

  function profileRange(out, k0) {
    const nb = out.nb, ny = out.years.length;
    const bmin = new Array(nb).fill(NaN), bmax = new Array(nb).fill(NaN);
    for (let k = k0 || 1; k < ny; k++) {
      for (let i = 0; i < nb; i++) {
        const v = out.binMB[k * nb + i];
        if (!Number.isFinite(v)) continue;
        if (!(v >= bmin[i])) bmin[i] = Number.isFinite(bmin[i]) ? Math.min(bmin[i], v) : v;
        if (!(v <= bmax[i])) bmax[i] = Number.isFinite(bmax[i]) ? Math.max(bmax[i], v) : v;
      }
    }
    return { bmin, bmax };
  }

  function runProjections() {
    const base = baseMonthly();
    const refD = dailyFor('ref|' + baseKey(), base);
    const ref = GO.run(S.geom, refD.F, S.params, { start_year: START_YEAR });
    const runs = [];
    S.scenarios.forEach(sc => {
      const info = scenInfo(sc);
      if (info.error) { runs.push({ sc, error: info.error }); return; }
      const key = `scen|${sc.id}|${sc.z}|${sc.bc && info.bc.ok}|${baseKey()}`;
      const D = dailyFor(key, info.sp.series);
      try {
        const out = GO.run(S.geom, D.F, S.params, { start_year: START_YEAR });
        runs.push({ sc, out, monthly: D.monthly, scenStart: Forcing.startIdx(sc.raw) });
      } catch (e) { runs.push({ sc, error: e.message }); }
    });
    return { ref, refMonthly: refD.monthly, runs, base };
  }

  // ------------------------------------------------------------------ render: calibration

  function zStatus(z) {
    const a = Math.abs(z);
    if (a <= 1) return { cls: 'good', text: 'Within 1σ' };
    if (a <= 2) return { cls: 'warning', text: 'Within 2σ' };
    return { cls: 'critical', text: 'Outside 2σ' };
  }

  function zbar(z) {
    const lim = 3.5, pos = v => 50 + Math.max(-lim, Math.min(lim, v)) / lim * 50;
    return `<div class="zbar" title="Model − observation, in units of the observational uncertainty">
      <div class="track"></div>
      <div class="band2" style="left:${pos(-2)}%;width:${pos(2) - pos(-2)}%"></div>
      <div class="band1" style="left:${pos(-1)}%;width:${pos(1) - pos(-1)}%"></div>
      <div class="mid" style="left:50%"></div>
      <div class="dot" style="left:${pos(z)}%"></div>
    </div>`;
  }

  function renderScores(cal) {
    const H = S.data.hugonnet;
    const cards = ['2000-2020', '2000-2010', '2010-2020'].map((k, i) => {
      const o = H[k], mv = cal.rates[k];
      if (!o || !Number.isFinite(mv)) return `<div class="score"><div class="score-h">${k.replace('-', '–')}<span class="status none">No data</span></div></div>`;
      const z = (mv - o.rate) / o.err;
      const st = zStatus(z);
      let hint = '';
      if (i === 0) {
        if (z < -1) hint = 'The model loses too much mass: it needs less melt energy or more snowfall.';
        else if (z > 1) hint = 'The model loses too little mass: it needs more melt energy or less snowfall.';
        else hint = 'Within the observational uncertainty. Do both decades and the WGMS record agree too?';
      }
      return `<div class="score ${i === 0 ? 'main' : ''}">
        <div class="score-h"><span>${i === 0 ? 'Mean balance, ' : ''}${k.replace('-', '–')}</span><span class="status ${st.cls}">${ICON[st.cls]}${st.text}</span></div>
        <div class="score-vals"><span class="score-big">${sgn(mv, 2)}<small>m w.e. a⁻¹</small></span>
          <span class="score-obs">observed <b>${sgn(o.rate, 2)} ± ${o.err.toFixed(2)}</b></span></div>
        ${zbar(z)}
        <div class="score-foot">${i === 0 ? hint : `Misfit ${sgn(z, 1)}σ`}</div>
      </div>`;
    });
    $('#scores').innerHTML = cards.join('');
  }

  function renderCalibration() {
    let cal;
    try { cal = runCalibration(); }
    catch (e) { toast(e.message); return; }
    S.cal = cal;
    const out = cal.out;
    renderScores(cal);

    // Mass chart
    const d0 = out.dayDn[0];
    const i0 = Math.max(0, DN2000 - d0);
    const n = out.runDays - i0;
    const days = new Float64Array(n), cum = new Float64Array(n);
    for (let i = 0; i < n; i++) { days[i] = out.dayDn[i0 + i]; cum[i] = (out.cumMass[i0 + i] - cal.m00) / cal.A0; }
    const atObs = [DN2010, DN2020].map(dn => ({ t: dn * DAY, v: (GO.massAt(out, dn) - cal.m00) / cal.A0 }));
    Charts.massChart($('#chart-mass'), { t0: DN2000 * DAY, end: (out.dayDn[out.runDays - 1] + 1) * DAY, days, cum, hug: S.data.hugonnet, atObs });

    // Map + profile for the selected year
    const lastYear = out.years[out.years.length - 1];
    const yr = Math.min(Math.max(S.calYear, 2000), lastYear);
    $('#cal-year').max = lastYear; $('#cal-year-max').textContent = lastYear; $('#cal-year').value = yr;
    $('#cal-map-year').textContent = yr;
    const k = yr - START_YEAR, nb = out.nb;
    const a0 = Array.from(out.binArea.subarray(0, nb));
    const a = Array.from(out.binArea.subarray(k * nb, (k + 1) * nb));
    const b = Array.from(out.binMB.subarray(k * nb, (k + 1) * nb));
    const mode = S.calMapMode;
    mapCal.update({ a0, a, mb: b, ela: out.ela[k], mode, lim: MB_LIM, label: mode === 'dhdt' ? '2000–2020' : String(yr) });
    const areaPct = out.area[k] / out.area[0] * 100;
    $('#cal-map-desc').innerHTML = mode === 'dhdt'
      ? 'Observed surface elevation change 2000–2020 (Hugonnet et al., 2021), m a⁻¹. Thinning (red) is strongest near the terminus.'
      : `Modelled ice at the end of ${yr - 1}/${String(yr).slice(2)}: ${num(out.area[k] / 1e6, 2)} km² (${areaPct.toFixed(0)}% of 2000). `
        + (mode === 'mb' ? 'Colour: that year\'s surface balance; dashed: ELA.' : 'Pale: ice lost since 2000.');
    renderRamp('#cal-ramp', mode, mode === 'dhdt' ? 'm a⁻¹' : 'm w.e.');

    const pr = profileRange(out, 1);
    Charts.profileChart($('#chart-profile'), { z: Array.from(S.geom.z), a0, a, b, bmin: pr.bmin, bmax: pr.bmax, ela: out.ela[k], year: yr });

    // Annual balance vs WGMS
    const years = [], model = [], winter = [], summer = [], obs = [];
    const w = S.data.wgms;
    for (let j = 1; j < out.years.length; j++) {
      const y = out.years[j];
      years.push(y); model.push(out.mb[j]); winter.push(out.mbw[j]); summer.push(out.mbs[j]);
      const wi = w ? w.year.indexOf(y) : -1;
      obs.push(wi >= 0 && w.annual[wi] != null ? w.annual[wi] : NaN);
    }
    Charts.annualChart($('#chart-annual'), { years, model, winter, summer, obs });
    const nObs = obs.filter(Number.isFinite).length;
    if (nObs) {
      const pairs = years.map((y, i) => [model[i], obs[i]]).filter(p => Number.isFinite(p[1]));
      const rmse = Math.sqrt(pairs.reduce((s, p) => s + (p[0] - p[1]) ** 2, 0) / pairs.length);
      const r = pearson(pairs.map(p => p[0]), pairs.map(p => p[1]));
      $('#annual-desc').innerHTML = `Hydrological years (October–September). Against ${nObs} WGMS glaciological years: RMSE ${rmse.toFixed(2)} m w.e., correlation ${r.toFixed(2)}.`;
    } else $('#annual-desc').textContent = 'Hydrological years (October–September). No WGMS glaciological record for these years.';

    // Climate
    const ann = Forcing.annual(cal.base);
    const sel = ann.year.map((y, i) => i).filter(i => ann.year[i] >= 1980);
    const yrs = sel.map(i => ann.year[i]);
    Charts.climateChart($('#chart-temp'), { years: yrs, values: sel.map(i => ann.t[i]), kind: 'line', cls: 'temp', label: 'Temperature (°C)', tipLabel: 'Mean', unit: '°C', digits: 2, window: [2000, 2020], windowLabel: 'Calibration' });
    Charts.climateChart($('#chart-prcp'), { years: yrs, values: sel.map(i => ann.p[i]), kind: 'bar', cls: 'prcp', label: 'Precipitation (mm a⁻¹, before k_p)', tipLabel: 'Total', unit: 'mm', digits: 0, window: [2000, 2020], windowLabel: 'Calibration' });
    $('#climate-desc').textContent = `Annual means at the median elevation (${num(S.data.meta.zmed, 0)} m) from ${baseLabel()}; thick line: 5-year mean. The model multiplies precipitation by k_p.`;
  }

  function pearson(x, y) {
    const n = x.length, mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
    return sxy / Math.sqrt(sxx * syy);
  }

  function renderRamp(sel, mode, unit) {
    const el = $(sel);
    if (mode === 'ice') {
      el.innerHTML = `<span class="key"><i class="chip" style="background:${isDark() ? '#cddce2' : '#eef3f5'}"></i>Ice</span>`
        + `<span class="key"><i class="chip lost"></i>Lost since 2000</span>`;
      return;
    }
    const stops = MapColors.DIV_LIGHT.map((c, i, a) => `rgb(${c.join(',')}) ${(i / (a.length - 1) * 100).toFixed(0)}%`).join(',');
    el.innerHTML = `<span>−${MB_LIM}</span><i class="bar" style="background:linear-gradient(90deg,${stops})"></i><span>+${MB_LIM} ${unit}</span>`
      + (mode === 'mb' ? `<span class="key"><i class="chip lost"></i>Lost</span>` : '');
  }

  // ------------------------------------------------------------------ render: projections

  const METRICS = {
    volume: { title: 'Ice volume', label: 'Volume (% of 2000)', unit: '%', digits: 1, zero: true, get: (o) => Array.from(o.vol, v => v / o.V0 * 100) },
    area: { title: 'Glacier area', label: 'Area (km²)', unit: 'km²', digits: 2, zero: true, get: (o) => Array.from(o.area, v => v / 1e6) },
    mb: { title: 'Annual mass balance', label: 'Balance (m w.e. a⁻¹); thick: 11-year mean', unit: 'm w.e.', digits: 2, smooth: true, get: (o) => Array.from(o.mb) },
    ela: { title: 'Equilibrium-line altitude', label: 'ELA (m); thick: 11-year mean', unit: 'm', digits: 0, smooth: true, get: (o) => Array.from(o.ela, (v, i) => (o.vol[i] > 0 ? v : NaN)) },
    temp: { title: 'Temperature at the median elevation', label: 'Annual mean (°C); thick: 11-year mean', unit: '°C', digits: 2, smooth: true, climate: 't' },
    prcp: { title: 'Precipitation', label: 'Annual total (mm, before k_p); thick: 11-year mean', unit: 'mm', digits: 0, smooth: true, climate: 'p' },
  };

  function seriesFor(metric, o, monthly) {
    const M = METRICS[metric];
    if (M.climate) {
      const ann = Forcing.annual(monthly);
      const idx = ann.year.map((y, i) => i).filter(i => ann.year[i] >= 2000);
      return { years: idx.map(i => ann.year[i]), values: idx.map(i => ann[M.climate][i]) };
    }
    const years = Array.from(o.years), values = M.get(o);
    if (metric === 'mb' || metric === 'ela') { years.shift(); values.shift(); }
    return { years, values };
  }

  function halfYear(o) {
    for (let k = 0; k < o.vol.length; k++) if (o.vol[k] <= 0.5 * o.V0) return o.years[k];
    return null;
  }
  function valAt(o, arr, y) { const k = y - o.years[0]; return k >= 0 && k < arr.length ? arr[k] : NaN; }

  function renderProjection() {
    const has = S.scenarios.length > 0;
    $('#proj-empty').hidden = has;
    $('#proj-content').hidden = !has;
    if (!has) return;
    let P;
    try { P = runProjections(); }
    catch (e) { toast(e.message); return; }
    S.proj = P;
    const ok = P.runs.filter(r => r.out);

    // Summary cards
    $('#proj-summary').className = 'scores proj';
    $('#proj-summary').innerHTML = P.runs.map(r => {
      const cls = 's' + (r.sc.slot + 1);
      if (r.error) return `<div class="score"><div class="scen-name"><i class="sw ${cls}"></i><span>${esc(r.sc.name)}</span></div><div class="err">${ICON.critical}<span>${esc(r.error)}</span></div></div>`;
      const o = r.out, yEnd = o.years[o.years.length - 1];
      const pct = o.vol[o.vol.length - 1] / o.V0 * 100;
      const h = halfYear(o);
      const v2050 = valAt(o, o.vol, 2050);
      return `<div class="score ${cls}">
        <div class="score-h"><span class="scen-name"><i class="sw ${cls}"></i><span>${esc(r.sc.name)}</span></span><span>${yEnd}</span></div>
        <div class="score-vals"><span class="score-big">${pct.toFixed(0)}%<small>of the 2000 volume left</small></span></div>
        <div class="mini-bar ${cls}"><i style="width:${Math.min(Math.max(pct, 0), 100)}%"></i></div>
        <div class="score-foot">${h ? `Half gone by <b>${h}</b>` : `Less than half lost by ${yEnd}`}${Number.isFinite(v2050) ? ` · ${(v2050 / o.V0 * 100).toFixed(0)}% in 2050` : ''}</div>
      </div>`;
    }).join('');

    // Main chart
    const M = METRICS[S.projMetric];
    $$('#proj-metric button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.projMetric)));
    $('#proj-title').textContent = M.title;
    const histEnd = Forcing.ym(Forcing.endIdx(P.base)).y;
    const series = ok.map(r => Object.assign({ name: r.sc.name, cls: 's' + (r.sc.slot + 1), smooth: M.smooth }, seriesFor(S.projMetric, r.out, r.monthly)));
    const refS = Object.assign({ name: baseKey() === 'era5' ? 'ERA5 only' : 'Historical only', cls: 'ref', ref: true, smooth: M.smooth }, seriesFor(S.projMetric, P.ref, P.refMonthly));
    const mapRun = ok.find(r => r.sc.id === S.projMapScen) || ok[0];
    const endY = mapRun ? mapRun.out.years[mapRun.out.years.length - 1] : 2100;
    if (S.projYear == null || S.projYear > endY) S.projYear = endY;
    Charts.projChart($('#chart-proj'), {
      series, reference: refS, label: M.label, unit: M.unit, digits: M.digits, zeroBased: M.zero,
      histEnd, histLabel: baseKey() === 'era5' ? 'ERA5 available' : 'Your historical data',
      marker: S.projYear, onPick: y => { S.projYear = Math.max(2000, Math.min(y, endY)); stopPlay(); schedule(); },
    });
    $('#proj-legend').innerHTML = series.map(s => `<span><i class="sw line ${s.cls}"></i>${esc(s.name)}</span>`).join('')
      + `<span><i class="sw line ref"></i>${refS.name}</span>`;
    $('#proj-desc').textContent = `Each scenario runs from 2000 with the parameters in the sidebar: ${baseLabel()} until the month before the scenario starts, then the scenario. Click the chart to choose the map year.`;

    // Map
    const selEl = $('#proj-map-scen');
    selEl.innerHTML = ok.map(r => `<option value="${r.sc.id}" ${mapRun && r.sc.id === mapRun.sc.id ? 'selected' : ''}>${esc(r.sc.name)}</option>`).join('');
    if (!mapRun) return;
    const o = mapRun.out, nb = o.nb;
    const yr = S.projYear;
    const k = yr - START_YEAR;
    $('#proj-year').min = 2000; $('#proj-year').max = endY; $('#proj-year').value = yr;
    $('#proj-year-max').textContent = endY;
    $('#proj-map-year').textContent = yr;
    const a0 = Array.from(o.binArea.subarray(0, nb));
    const a = Array.from(o.binArea.subarray(k * nb, (k + 1) * nb));
    const b = k >= 1 ? Array.from(o.binMB.subarray(k * nb, (k + 1) * nb)) : null;
    const vol = o.vol[k] / o.V0 * 100;
    mapProj.update({ a0, a, mb: b, ela: k >= 1 ? o.ela[k] : NaN, mode: S.projMapMode, lim: MB_LIM, label: String(yr) });
    const adv = a.some((v, i) => v > a0[i] * 1.0001);
    $('#proj-map-desc').innerHTML = `${esc(mapRun.sc.name)}: ${num(o.area[k] / 1e6, 2)} km² of ice, ${vol.toFixed(0)}% of the 2000 volume.`
      + (adv ? ' The glacier has advanced beyond its 2000 outline (not drawn).' : '');
    renderRamp('#proj-ramp', S.projMapMode, 'm w.e.');
    const pr = mapRun._pr || (mapRun._pr = profileRange(o, 1));
    Charts.profileChart($('#chart-proj-profile'), { z: Array.from(S.geom.z), a0, a, b: b || new Array(nb).fill(NaN), bmin: pr.bmin, bmax: pr.bmax, ela: k >= 1 ? o.ela[k] : NaN, year: Math.max(yr, 2000) });

    // Table
    const rows = ok.map(r => {
      const o2 = r.out, yE = o2.years[o2.years.length - 1];
      const last20 = Array.from(o2.mb).slice(-20).filter(Number.isFinite);
      const h = halfYear(o2);
      return `<tr><td><i class="sw s${r.sc.slot + 1}"></i>${esc(r.sc.name)}</td>
        <td>${Forcing.label(r.scenStart)} → ${r.sc.last}</td>
        <td>${fmtPct(valAt(o2, o2.vol, 2050), o2.V0)}</td>
        <td>${fmtPct(valAt(o2, o2.vol, 2100), o2.V0)}</td>
        <td>${(o2.vol[o2.vol.length - 1] / o2.V0 * 100).toFixed(0)}% (${yE})</td>
        <td>${num(o2.area[o2.area.length - 1] / 1e6, 2)}</td>
        <td>${h || '—'}</td>
        <td>${last20.length ? sgn(last20.reduce((s, v) => s + v, 0) / last20.length, 2) : '—'}</td></tr>`;
    });
    const R = P.ref, yR = R.years[R.years.length - 1];
    rows.push(`<tr class="ref"><td><i class="sw ref" style="background:var(--ink-2)"></i>${refS.name}</td><td>to ${Forcing.label(Forcing.endIdx(P.base))}</td><td>—</td><td>—</td>
      <td>${(R.vol[R.vol.length - 1] / R.V0 * 100).toFixed(0)}% (${yR})</td><td>${num(R.area[R.area.length - 1] / 1e6, 2)}</td><td>${halfYear(R) || '—'}</td><td>—</td></tr>`);
    $('#proj-table').innerHTML = `<thead><tr><th>Scenario</th><th>Scenario forcing</th><th>Volume 2050</th><th>Volume 2100</th><th>Volume at end</th><th>Area at end (km²)</th><th>Half gone by</th><th>Balance, last 20 yr</th></tr></thead><tbody>${rows.join('')}</tbody>`;
  }
  const fmtPct = (v, V0) => (Number.isFinite(v) ? (v / V0 * 100).toFixed(0) + '%' : '—');

  // ------------------------------------------------------------------ play

  function stopPlay() {
    if (S.playing) { clearInterval(S.playing); S.playing = null; }
    $('#proj-play').innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  }
  function togglePlay() {
    if (S.playing) { stopPlay(); return; }
    const max = +$('#proj-year').max;
    if (S.projYear >= max) S.projYear = 2000;
    $('#proj-play').innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
    S.playing = setInterval(() => {
      if (S.projYear >= max) { stopPlay(); return; }
      S.projYear++;
      render();
    }, 110);
  }

  // ------------------------------------------------------------------ render

  function render() {
    if (!S.data) return;
    $$('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.tab === S.tab)));
    $('#panel-calibrate').hidden = S.tab !== 'calibrate';
    $('#panel-project').hidden = S.tab !== 'project';
    $$('[data-only]').forEach(el => { el.hidden = el.dataset.only !== S.tab; });
    if (S.tab === 'calibrate') renderCalibration(); else renderProjection();
  }

  // ------------------------------------------------------------------ downloads

  function calCSV() {
    const c = S.cal, o = c.out, m = S.data.meta, w = S.data.wgms;
    const lines = [
      `GO Glacier Lab calibration: ${m.name} (${m.rgiid})`,
      `Forcing: ${baseKey() === 'era5' ? 'ERA5 (nearest cell, lapse-adjusted to ' + m.zmed + ' m)' : S.calUpload.name}`,
      'Parameters: ' + GO.PARAMS.map(q => `${q.key}=${S.params[q.key]}`).join(', '),
    ];
    ['2000-2010', '2010-2020', '2000-2020'].forEach(k => {
      const h = S.data.hugonnet[k];
      if (h) lines.push(`Mean balance ${k}: model ${c.rates[k].toFixed(3)}, Hugonnet et al. (2021) ${h.rate.toFixed(3)} +- ${h.err.toFixed(3)} m w.e. a-1`);
    });
    let s = lines.map(l => '# ' + l).join('\n') + '\n';
    s += 'hydrological_year,balance_mwe,winter_balance_mwe,summer_balance_mwe,volume_km3,area_km2,ela_m,aar,wgms_annual_balance_mwe\n';
    for (let k = 0; k < o.years.length; k++) {
      const y = o.years[k], wi = w ? w.year.indexOf(y) : -1;
      const f = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');
      s += [y, f(o.mb[k], 3), f(o.mbw[k], 3), f(o.mbs[k], 3), f(o.vol[k] / 1e9, 5), f(o.area[k] / 1e6, 4), f(o.ela[k], 0), f(o.aar[k], 3),
        wi >= 0 && w.annual[wi] != null ? w.annual[wi] : ''].join(',') + '\n';
    }
    return s;
  }

  function projCSV() {
    const P = S.proj, m = S.data.meta;
    let s = `# GO Glacier Lab projections: ${m.name} (${m.rgiid})\n# Parameters: ${GO.PARAMS.map(q => `${q.key}=${S.params[q.key]}`).join(', ')}\n`;
    s += `# Volume relative to the 2000 volume (${(P.ref.V0 / 1e9).toFixed(4)} km3)\n`;
    s += 'scenario,hydrological_year,balance_mwe,volume_km3,volume_pct_2000,area_km2,ela_m\n';
    const add = (name, o) => {
      for (let k = 0; k < o.years.length; k++) {
        const f = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');
        s += [`"${name.replace(/"/g, "'")}"`, o.years[k], f(o.mb[k], 3), f(o.vol[k] / 1e9, 5), f(o.vol[k] / o.V0 * 100, 2), f(o.area[k] / 1e6, 4), f(o.ela[k], 0)].join(',') + '\n';
      }
    };
    P.runs.filter(r => r.out).forEach(r => add(r.sc.name, r.out));
    add('historical only', P.ref);
    return s;
  }

  // ------------------------------------------------------------------ glacier picker

  let pickerBuilt = false;
  function openPicker() {
    const dlg = $('#glacier-dialog');
    dlg.showModal();
    if (!pickerBuilt) { buildPickerList(''); pickerBuilt = true; }
    highlightPicker();
    drawWorld();
    loadLand().then(drawWorld);
    setTimeout(() => $('#glacier-search').focus(), 50);
  }

  function buildPickerList(q) {
    q = q.trim().toLowerCase();
    const items = S.index.filter(g => !q || [g.name, g.country, g.region, g.rgiid].join(' ').toLowerCase().includes(q));
    const regions = {};
    items.forEach(g => { (regions[g.region] = regions[g.region] || []).push(g); });
    const html = Object.keys(regions).sort().map(r => `<div class="greg">${esc(r)}</div>` + regions[r].map(g => `
      <button class="gitem ${g.rgiid === S.rgiid ? 'sel' : ''}" data-id="${g.rgiid}">
        <span><span class="gn">${esc(g.name)}</span><br><span class="gs">${esc(g.country)} · ${num(g.area_km2, g.area_km2 < 10 ? 2 : 1)} km²</span></span>
        <span class="gr">${g.hugonnet != null ? sgn(g.hugonnet, 2) : ''}<br><span class="gs">m w.e. a⁻¹</span></span>
      </button>`).join('')).join('');
    $('#glacier-list').innerHTML = html || '<p class="note" style="padding:8px">No glaciers match.</p>';
    $$('#glacier-list .gitem').forEach(b => {
      b.addEventListener('click', () => pick(b.dataset.id));
      b.addEventListener('mouseenter', () => highlightDot(b.dataset.id));
      b.addEventListener('mouseleave', () => highlightDot(null));
    });
  }

  function pick(id) {
    $('#glacier-dialog').close();
    if (id !== S.rgiid) selectGlacier(id);
  }

  function highlightPicker() { $$('#glacier-list .gitem').forEach(b => b.classList.toggle('sel', b.dataset.id === S.rgiid)); }
  function highlightDot(id) { d3.selectAll('#world .gdot').classed('hl', d => d.rgiid === id).attr('r', d => (d.rgiid === id ? 7 : 4.5)); }

  function drawWorld() {
    const el = $('#world');
    const W = el.clientWidth - 24;
    if (W <= 0) return;
    const H = Math.round(W * 0.52);
    const proj = d3.geoNaturalEarth1().fitExtent([[2, 2], [W - 2, H - 2]], { type: 'Sphere' });
    const path = d3.geoPath(proj);
    const svg = d3.select(el).selectAll('svg').data([0]).join('svg').attr('viewBox', `0 0 ${W} ${H}`);
    svg.selectAll('*').remove();
    svg.append('path').attr('class', 'sphere').attr('d', path({ type: 'Sphere' }));
    svg.append('path').attr('class', 'grat').attr('d', path(d3.geoGraticule10()));
    if (land) svg.append('path').attr('class', 'land').attr('d', path(land));
    const tip = d3.select(el).selectAll('div.wtip').data([0]).join('div').attr('class', 'wtip');
    const data = S.index.slice().sort((a, b) => (a.rgiid === S.rgiid) - (b.rgiid === S.rgiid));
    svg.append('g').selectAll('circle').data(data).join('circle')
      .attr('class', d => 'gdot' + (d.rgiid === S.rgiid ? ' sel' : ''))
      .attr('cx', d => proj([d.lon, d.lat])[0]).attr('cy', d => proj([d.lon, d.lat])[1])
      .attr('r', d => (d.rgiid === S.rgiid ? 6.5 : 4.5))
      .on('mouseenter', (ev, d) => {
        const [x, y] = proj([d.lon, d.lat]);
        tip.text(d.name).style('opacity', 1).style('left', (x * el.clientWidth / (W + 24) + 20) + 'px').style('top', (y * el.clientWidth / (W + 24) - 6) + 'px');
        $$('#glacier-list .gitem').forEach(b => b.classList.toggle('hl', b.dataset.id === d.rgiid));
      })
      .on('mouseleave', () => { tip.style('opacity', 0); $$('#glacier-list .gitem').forEach(b => b.classList.remove('hl')); })
      .on('click', (ev, d) => pick(d.rgiid));
  }

  // ------------------------------------------------------------------ wiring

  let mapCal, mapProj;
  const maps = [];

  function setView(v, quiet) {
    S.view = v === 'detailed' ? 'detailed' : 'simple';
    document.body.classList.toggle('simple', S.view === 'simple');
    $$('#view-mode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === S.view)));
    if (S.view === 'simple' && !['volume', 'area'].includes(S.projMetric)) S.projMetric = 'volume';
    store.set('view', S.view);
    if (!quiet) render();
  }

  function wire() {
    $$('#view-mode button').forEach(b => b.addEventListener('click', () => setView(b.dataset.v)));
    $$('.tab').forEach(t => t.addEventListener('click', () => {
      S.tab = t.dataset.tab;
      stopPlay();
      updateHash();
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }));
    $('#glacier-btn').addEventListener('click', openPicker);
    $('#glacier-search').addEventListener('input', ev => buildPickerList(ev.target.value));
    $('#glacier-search').addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { const b = $('#glacier-list .gitem'); if (b) pick(b.dataset.id); }
    });
    $$('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
    $$('dialog').forEach(d => d.addEventListener('click', ev => { if (ev.target === d) d.close(); }));
    const about = ev => { ev.preventDefault(); $('#about-dialog').showModal(); };
    $('#about-btn').addEventListener('click', about);
    $('#about-link').addEventListener('click', about);
    $('#share-btn').addEventListener('click', async () => {
      updateHash();
      const p = GO.PARAMS.map(q => +S.params[q.key].toFixed(4)).join(',');
      const url = location.href.split('#')[0] + `#g=${S.rgiid}&p=${p}&tab=${S.tab}`;
      try { await navigator.clipboard.writeText(url); toast('Link copied: glacier and parameters'); }
      catch (e) { prompt('Copy this link', url); }
    });
    $('#reset-params').addEventListener('click', () => { S.params = GO.defaults(); syncParams(); updateHash(); schedule(); toast('Parameters reset to the defaults'); });

    $$('#cal-source button').forEach(b => b.addEventListener('click', () => {
      S.calSource = b.dataset.v; S.cache = {}; renderSources(); renderScenarioList(); savePerGlacier(); schedule();
    }));
    $('#era5-download').addEventListener('click', ev => {
      ev.preventDefault();
      const m = S.data.meta, e = S.data.era5;
      download(`${slug(m.name)}_ERA5_monthly.csv`, Forcing.toCSV(era5Monthly(), [
        'GO Glacier Lab - monthly climate forcing',
        `Glacier: ${m.name} (${m.rgiid}); temperatures are at the glacier median elevation, ${m.zmed} m`,
        `Source: ERA5 monthly means, nearest cell (${e.cell_lat}, ${e.cell_lon}) at ${e.cell_z} m, shifted ${e.shift_K} K (6.5 K/km)`,
        'temperature_C: monthly mean 2 m air temperature (deg C)',
        'precipitation_mm: monthly total precipitation (mm water equivalent)',
      ]));
    });

    const dropify = (label, input, onFiles) => {
      input.addEventListener('change', () => { if (input.files.length) onFiles(Array.from(input.files)); input.value = ''; });
      ['dragenter', 'dragover'].forEach(t => label.addEventListener(t, ev => { ev.preventDefault(); label.classList.add('over'); }));
      ['dragleave', 'drop'].forEach(t => label.addEventListener(t, () => label.classList.remove('over')));
      label.addEventListener('drop', ev => { ev.preventDefault(); if (ev.dataTransfer.files.length) onFiles(Array.from(ev.dataTransfer.files)); });
    };
    dropify($('#cal-drop'), $('#cal-file'), files => onCalFile(files[0]));
    dropify($('#scen-drop'), $('#scen-file'), onScenFiles);
    $('#example-load').addEventListener('click', async () => {
      try {
        const r = await fetch('example_forcing.csv');
        await addScenarioText(await r.text(), 'MIROC6 SSP2-4.5 (example)');
      } catch (e) { toast('Could not load the example file'); }
    });

    $('#cal-year').addEventListener('input', ev => { S.calYear = +ev.target.value; schedule(); });
    $$('#cal-map-mode button').forEach(b => b.addEventListener('click', () => {
      S.calMapMode = b.dataset.v;
      $$('#cal-map-mode button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      schedule();
    }));
    $$('#proj-metric button').forEach(b => b.addEventListener('click', () => { S.projMetric = b.dataset.v; schedule(); }));
    $('#proj-year').addEventListener('input', ev => { S.projYear = +ev.target.value; stopPlay(); schedule(); });
    $('#proj-map-scen').addEventListener('change', ev => { S.projMapScen = ev.target.value; schedule(); });
    $$('#proj-map-mode button').forEach(b => b.addEventListener('click', () => {
      S.projMapMode = b.dataset.v;
      $$('#proj-map-mode button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      schedule();
    }));
    $('#proj-play').addEventListener('click', togglePlay);
    $('#cal-download').addEventListener('click', () => { if (S.cal) download(`${slug(S.data.meta.name)}_calibration.csv`, calCSV()); });
    $('#proj-download').addEventListener('click', () => { if (S.proj) download(`${slug(S.data.meta.name)}_projections.csv`, projCSV()); });

    let rt = null;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { render(); if ($('#glacier-dialog').open) drawWorld(); }, 120); });
  }

  async function init() {
    initTheme();
    setView(store.get('view') || 'simple', true);
    mapCal = new GlacierMap($('#map-cal'));
    mapProj = new GlacierMap($('#map-proj'));
    maps.push(mapCal, mapProj);
    buildParams();
    wire();
    try { await loadIndex(); }
    catch (e) {
      document.querySelector('main').insertAdjacentHTML('afterbegin',
        `<div class="empty"><h2>Could not load the glacier data</h2><p>Serve this folder over HTTP (for example <code>python3 -m http.server</code>) rather than opening index.html directly.</p></div>`);
      return;
    }
    const h = parseHash();
    if (h.tab === 'project' || h.tab === 'calibrate') S.tab = h.tab;
    let fromHash = false;
    if (h.p) {
      const v = h.p.split(',').map(Number);
      if (v.length === GO.PARAMS.length && v.every(Number.isFinite)) {
        GO.PARAMS.forEach((q, i) => { S.params[q.key] = Math.min(Math.max(v[i], q.min), q.max); });
        fromHash = true;
      }
    }
    await selectGlacier(h.g || store.get('last') || EXAMPLE_GLACIER, fromHash);
  }

  init();
})();
