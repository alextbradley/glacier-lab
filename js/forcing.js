/* GO Glacier Lab — monthly forcing utilities.
 *
 * A monthly series is { y0, m0, t: number[], p: number[] }: contiguous months starting at
 * year y0, month m0 (1-12); t is the monthly mean air temperature (degC) at the glacier
 * median elevation, p the monthly total precipitation (mm w.e.).
 */
(function (root) {
  'use strict';

  const idx = (y, m) => y * 12 + (m - 1);
  const ym = i => ({ y: Math.floor(i / 12), m: (i % 12) + 1 });
  const startIdx = s => idx(s.y0, s.m0);
  const endIdx = s => startIdx(s) + s.t.length - 1;
  const label = i => { const d = ym(i); return d.y + '-' + String(d.m).padStart(2, '0'); };

  function fromEra5(era5) {
    const [y, m] = era5.start.split('-').map(Number);
    return { y0: y, m0: m, t: era5.t.slice(), p: era5.p.slice() };
  }

  function slice(s, i0, i1) {
    const a = Math.max(i0, startIdx(s)), b = Math.min(i1, endIdx(s));
    const d = ym(a);
    return { y0: d.y, m0: d.m, t: s.t.slice(a - startIdx(s), b - startIdx(s) + 1), p: s.p.slice(a - startIdx(s), b - startIdx(s) + 1) };
  }

  /** Monthly climatology (12 values) of t and p over [i0, i1]. */
  function climatology(s, i0, i1) {
    const st = new Array(12).fill(0), sp = new Array(12).fill(0), n = new Array(12).fill(0);
    const a = Math.max(i0 == null ? -Infinity : i0, startIdx(s)), b = Math.min(i1 == null ? Infinity : i1, endIdx(s));
    for (let i = a; i <= b; i++) {
      const k = i - startIdx(s), m = i % 12;
      if (Number.isFinite(s.t[k]) && Number.isFinite(s.p[k])) { st[m] += s.t[k]; sp[m] += s.p[k]; n[m]++; }
    }
    return { t: st.map((v, m) => v / n[m]), p: sp.map((v, m) => v / n[m]), n };
  }

  /**
   * Parse a forcing CSV. Accepts comment lines starting with '#', comma / semicolon / tab
   * delimiters, either year + month columns or a date column (YYYY-MM or YYYY-MM-DD),
   * a temperature column (temp*, t2m, tas) and a precipitation column (prec*, tp, pr).
   * Gaps are filled with the monthly climatology of the file and reported in warnings.
   */
  function parseCSV(text, opts) {
    opts = opts || {};
    const warnings = [];
    const comments = [];
    const lines = text.replace(/^﻿/, '').split(/\r\n|\n|\r/);
    let header = null, delim = ',';
    const rows = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#')) { comments.push(line.replace(/^#\s?/, '')); continue; }
      if (!header) {
        delim = [',', ';', '\t'].reduce((best, d) => (line.split(d).length > line.split(best).length ? d : best), ',');
        header = line.split(delim).map(h => h.trim().replace(/^"|"$/g, '').toLowerCase());
        continue;
      }
      rows.push(line.split(delim).map(v => v.trim().replace(/^"|"$/g, '')));
    }
    if (!header) throw new Error('The file is empty.');

    const find = (tests) => header.findIndex(h => tests.some(t => (t instanceof RegExp ? t.test(h) : h === t)));
    const cYear = find(['year', 'yr', 'yyyy']);
    const cMonth = find(['month', 'mon', 'mm']);
    const cDate = find(['date', 'time', /^yyyy-mm/]);
    const cT = find([/^temp/, 't2m', 'tas', /^t\b/, /temperature/, /^t_/, /^air/]);
    const cP = find([/^prec/, 'tp', 'pr', /^p\b/, /precipitation/, /^p_/, /rain/]);
    if (cT < 0) throw new Error('No temperature column found. Name it "temperature_C" (header row: ' + header.join(', ') + ').');
    if (cP < 0) throw new Error('No precipitation column found. Name it "precipitation_mm" (header row: ' + header.join(', ') + ').');
    if ((cYear < 0 || cMonth < 0) && cDate < 0) throw new Error('Need "year" and "month" columns (or a "date" column in YYYY-MM format).');

    const recs = new Map();
    let bad = 0;
    rows.forEach(r => {
      let y, m;
      if (cYear >= 0 && cMonth >= 0) { y = parseInt(r[cYear], 10); m = parseInt(r[cMonth], 10); }
      else {
        const mt = /^(\d{4})[-/.](\d{1,2})/.exec(r[cDate] || '');
        if (mt) { y = +mt[1]; m = +mt[2]; }
      }
      const t = parseFloat(r[cT]), p = parseFloat(r[cP]);
      if (!(y > 1000 && y < 3000 && m >= 1 && m <= 12)) { bad++; return; }
      recs.set(idx(y, m), { t: Number.isFinite(t) ? t : NaN, p: Number.isFinite(p) ? p : NaN });
    });
    if (bad) warnings.push(bad + ' row' + (bad > 1 ? 's' : '') + ' without a valid year and month were ignored.');
    if (recs.size < 12) throw new Error('Found only ' + recs.size + ' valid months; need at least a full year.');

    const keys = [...recs.keys()].sort((a, b) => a - b);
    const i0 = keys[0], i1 = keys[keys.length - 1];
    const s = { y0: ym(i0).y, m0: ym(i0).m, t: [], p: [] };
    for (let i = i0; i <= i1; i++) {
      const r = recs.get(i) || { t: NaN, p: NaN };
      s.t.push(r.t); s.p.push(r.p);
    }

    // Unit sanity checks
    const tv = s.t.filter(Number.isFinite).sort((a, b) => a - b);
    const pv = s.p.filter(Number.isFinite);
    const tMed = tv[Math.floor(tv.length / 2)];
    if (tMed > 150) {
      s.t = s.t.map(v => v - 273.15);
      warnings.push('Temperatures look like kelvin; converted to °C.');
    }
    if (pv.some(v => v < 0)) throw new Error('Precipitation has negative values.');
    const pMean = pv.reduce((a, b) => a + b, 0) / pv.length;
    if (pMean < 1) warnings.push('Precipitation is very small (mean ' + pMean.toFixed(3) + ' per month). It should be a monthly total in mm, not m or a rate.');

    // Fill gaps with the file's own monthly climatology
    const clim = climatology(s);
    let filled = 0;
    for (let k = 0; k < s.t.length; k++) {
      const m = (i0 + k) % 12;
      if (!Number.isFinite(s.t[k]) || !Number.isFinite(s.p[k])) {
        filled++;
        if (!Number.isFinite(s.t[k])) s.t[k] = clim.t[m];
        if (!Number.isFinite(s.p[k])) s.p[k] = clim.p[m];
      }
    }
    if (filled) warnings.push(filled + ' missing month' + (filled > 1 ? 's were' : ' was') + ' filled with the monthly average of the file.');
    if (s.t.some(v => !Number.isFinite(v))) throw new Error('Some calendar months have no data at all.');

    return { series: s, warnings, comments, first: label(i0), last: label(i1), months: s.t.length };
  }

  /** Shift temperature from elevation zData to zTarget with a lapse rate (K per km). */
  function lapseShift(s, zData, zTarget, lapse) {
    const dT = -(lapse == null ? 6.5 : lapse) / 1000 * (zTarget - zData);
    return dT === 0 ? s : Object.assign({}, s, { t: s.t.map(v => v + dT) });
  }

  /**
   * Monthly bias correction of s against ref over their overlap: temperature offsets and
   * precipitation ratios per calendar month (ratios clipped to 0.1-10). Needs >= minYears overlap.
   */
  function biasCorrect(s, ref, minYears) {
    const a = Math.max(startIdx(s), startIdx(ref)), b = Math.min(endIdx(s), endIdx(ref));
    const years = (b - a + 1) / 12;
    if (years < (minYears || 10)) return { ok: false, years: Math.max(years, 0) };
    const cs = climatology(s, a, b), cr = climatology(ref, a, b);
    const dT = cr.t.map((v, m) => v - cs.t[m]);
    const ratio = cr.p.map((v, m) => Math.min(Math.max(cs.p[m] > 0 ? v / cs.p[m] : 1, 0.1), 10));
    const out = Object.assign({}, s, {
      t: s.t.map((v, k) => v + dT[(startIdx(s) + k) % 12]),
      p: s.p.map((v, k) => v * ratio[(startIdx(s) + k) % 12]),
    });
    return { ok: true, series: out, dT, ratio, years, from: label(a), to: label(b) };
  }

  /** The base series up to the month before scen starts, then scen. */
  function splice(base, scen) {
    const s0 = startIdx(scen);
    if (s0 <= startIdx(base)) return { series: scen, gap: 0 };
    if (s0 > endIdx(base) + 1) return { series: null, gap: s0 - endIdx(base) - 1 };
    const head = slice(base, startIdx(base), s0 - 1);
    return { series: { y0: head.y0, m0: head.m0, t: head.t.concat(scen.t), p: head.p.concat(scen.p) }, gap: 0 };
  }

  /**
   * Make the series start at month index i0 (for model spin-up) by prepending
   * repeats of its first full year, aligned to calendar months.
   */
  function padStart(s, i0) {
    const k0 = startIdx(s);
    if (k0 <= i0) return { series: s, padded: 0 };
    const n = k0 - i0;
    const t = new Array(n), p = new Array(n);
    for (let j = 0; j < n; j++) {
      const i = i0 + j;
      const k = ((i - k0) % 12 + 12) % 12;          // same calendar month in the first year of s
      t[j] = s.t[k]; p[j] = s.p[k];
    }
    const d = ym(i0);
    return { series: { y0: d.y, m0: d.m, t: t.concat(s.t), p: p.concat(s.p) }, padded: n };
  }

  /** Calendar-year mean temperature and total precipitation (complete years only). */
  function annual(s) {
    const out = { year: [], t: [], p: [] };
    let k = 0;
    if (s.m0 !== 1) k = 13 - s.m0;
    for (; k + 11 < s.t.length; k += 12) {
      let st = 0, sp = 0;
      for (let j = 0; j < 12; j++) { st += s.t[k + j]; sp += s.p[k + j]; }
      out.year.push(ym(startIdx(s) + k).y); out.t.push(st / 12); out.p.push(sp);
    }
    return out;
  }

  function toCSV(s, comments) {
    const lines = (comments || []).map(c => '# ' + c);
    lines.push('year,month,temperature_C,precipitation_mm');
    for (let k = 0; k < s.t.length; k++) {
      const d = ym(startIdx(s) + k);
      lines.push(d.y + ',' + d.m + ',' + s.t[k].toFixed(2) + ',' + s.p[k].toFixed(1));
    }
    return lines.join('\n') + '\n';
  }

  root.Forcing = { idx, ym, label, startIdx, endIdx, fromEra5, slice, climatology, parseCSV, lapseShift, biasCorrect, splice, padStart, annual, toCSV };
})(typeof window !== 'undefined' ? window : globalThis);
