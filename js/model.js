/* GO Glacier Lab — model core.
 *
 * A port of the GO-VA model as implemented in the Glacier-attribution MATLAB code:
 *   daily_forcing.m    monthly -> daily forcing (temperature interpolated between mid-month
 *                      points, precipitation spread evenly over the month)
 *   toa_radiation.m    daily top-of-atmosphere radiation (GO mb.py sin_toa)
 *   seb_vas_model.m    GO's simplified surface energy balance (Giesen & Oerlemans, 2012)
 *                      on elevation bins + whole-glacier volume-area scaling each year
 *   vas_redistribute.m area change applied at the terminus (GO geometry.py scale)
 *
 * Works in the browser (window.GO) and in a bare JS engine (globalThis.GO) for testing.
 */
(function (root) {
  'use strict';

  const DAY_MS = 86400000;

  // Parameters: GO lhs.py ranges for 2 m temperature forcing; defaults are the midpoints
  // (scripts/run_seb_vas.m). gamma is the volume-area scaling exponent.
  const PARAMS = [
    { key: 'ice_albedo', label: 'Bare-ice albedo', sym: 'α<sub>ice</sub>', min: 0.15, max: 0.55, step: 0.005, def: 0.35, unit: '', group: 'Radiation',
      info: 'Fraction of sunlight reflected by bare glacier ice once the snow has melted. Dirty ice (low albedo) absorbs more energy and melts faster.' },
    { key: 'trans', label: 'Atmospheric transmissivity', sym: 'τ', min: 0.3, max: 0.7, step: 0.005, def: 0.5, unit: '', group: 'Radiation',
      info: 'Fraction of top-of-atmosphere sunshine that reaches the glacier surface. Lower values mean cloudier skies and less melt energy.' },
    { key: 't_sens', label: 'Heat-flux sensitivity', sym: 'c', min: 10, max: 40, step: 0.5, def: 25, unit: 'W m⁻² K⁻¹', group: 'Turbulent & longwave heat',
      info: 'How much the temperature-dependent heat flux ψ (turbulent and longwave exchange) increases for each degree that the air is warmer than T_tip.' },
    { key: 't_constant', label: 'Base heat flux', sym: 'ψ<sub>min</sub>', min: -100, max: -30, step: 0.5, def: -65, unit: 'W m⁻²', group: 'Turbulent & longwave heat',
      info: 'The heat flux ψ when the air is at or below T_tip. Negative: in cold conditions the surface loses energy (mostly longwave radiation).' },
    { key: 't_tip', label: 'Threshold temperature', sym: 'T<sub>tip</sub>', min: -4.5, max: 1.5, step: 0.05, def: -1.5, unit: '°C', group: 'Turbulent & longwave heat',
      info: 'Air temperature above which ψ starts to rise with temperature. Lower values switch on the warm-air heat flux earlier.' },
    { key: 'pcorr', label: 'Precipitation factor', sym: 'k<sub>p</sub>', min: 1, max: 3, step: 0.01, def: 2, unit: '×', group: 'Accumulation',
      info: 'Multiplier on the reanalysis precipitation. Coarse reanalysis grids under-estimate snowfall on high mountains, so this is usually above 1.' },
    { key: 'snow_trans', label: 'Snow/rain threshold', sym: 'T<sub>snow</sub>', min: -1, max: 3, step: 0.05, def: 1, unit: '°C', group: 'Accumulation',
      info: 'Precipitation falls as snow (and adds mass) where the air temperature in an elevation band is below this value; above it, rain runs off.' },
    { key: 'gamma', label: 'Volume–area exponent', sym: 'γ', min: 0.5, max: 3, step: 0.025, def: 1.375, unit: '', group: 'Geometry',
      info: 'Exponent in V = c·A^γ. Sets how quickly the glacier area (and terminus) responds to a change in volume. 1.375 is the theoretical value for valley glaciers.' },
  ];

  const DEFAULT_OPTS = {
    lapse_rate: 6.5,          // K per km
    dV_factor: 1000 / 900,    // m w.e. -> m ice
    max_inc: 1.5,
    snow_albedo: 0.9,
    firn_albedo: 0.55,
    alb_time_scale: 21.9,     // days
    alb_depth_scale: 0.001,   // m w.e.
    layer_depth: 2,           // m
    ice_density: 900,
    sheat_ice: 2090,
    lf: 3.34e5,
    spinup_years: 5,
  };

  // ---------------------------------------------------------------- forcing

  /** Day of year (1-based) of a UTC day number. */
  function dayOfYear(y, dn) {
    return dn - Math.round(Date.UTC(y, 0, 1) / DAY_MS) + 1;
  }

  /** Daily mean top-of-atmosphere solar radiation (W m-2). Port of toa_radiation.m. */
  function toaRadiation(doy, lat) {
    const S0 = 1366.0, r_mean = 149.6;
    const latr = lat * Math.PI / 180;
    const dec = (23.45 * Math.PI / 180) * Math.sin(2 * Math.PI * (doy - 81) / 365);
    const m = 2 * Math.PI * (doy - 4) / 365.25;
    const v = m + 0.0333988 * Math.sin(m) + 0.0003486 * Math.sin(2 * m) + 0.0000050 * Math.sin(3 * m);
    const r = 149.457 * ((1 - 0.0167 * 0.0167) / (1 + 0.0167 * Math.cos(v)));
    const s = S0 * Math.pow(r_mean / r, 2);
    const cosH0 = Math.min(Math.max(-Math.tan(latr) * Math.tan(dec), -1), 1);
    const H0 = Math.acos(cosH0);
    return (s / Math.PI) * (H0 * Math.sin(latr) * Math.sin(dec) + Math.cos(latr) * Math.cos(dec) * Math.sin(H0));
  }

  /**
   * Daily forcing from a contiguous monthly series. Port of daily_forcing.m.
   * monthly: { y0, m0 (1-12), t: [degC at z_ref], p: [mm per month] }
   */
  function dailyForcing(monthly, lat, z_ref) {
    const nm = monthly.t.length;
    const mStart = new Float64Array(nm), mDays = new Int32Array(nm), mid = new Float64Array(nm);
    for (let k = 0; k < nm; k++) {
      const y = monthly.y0 + Math.floor((monthly.m0 - 1 + k) / 12);
      const mo = (monthly.m0 - 1 + k) % 12;
      const s = Math.round(Date.UTC(y, mo, 1) / DAY_MS);
      const e = Math.round(Date.UTC(y, mo + 1, 1) / DAY_MS);
      mStart[k] = s; mDays[k] = e - s;
      mid[k] = s + (e - s - 1) / 2;              // MATLAB: start + (last day - start) / 2
    }
    const d0 = mStart[0], nd = mStart[nm - 1] + mDays[nm - 1] - d0;
    const dn = new Float64Array(nd), t = new Float64Array(nd), p = new Float64Array(nd), toa = new Float64Array(nd);
    const month = new Uint8Array(nd), dom = new Uint8Array(nd), hyd = new Int16Array(nd);
    let k = 0, j = 0;
    for (let i = 0; i < nd; i++) {
      const day = d0 + i;
      dn[i] = day;
      while (k < nm - 1 && day >= mStart[k + 1]) k++;
      while (j < nm - 1 && day > mid[j + 1]) j++;           // mid[j] <= day <= mid[j+1]
      if (day <= mid[0]) t[i] = monthly.t[0];
      else if (day >= mid[nm - 1]) t[i] = monthly.t[nm - 1];
      else {
        const f = (day - mid[j]) / (mid[j + 1] - mid[j]);
        t[i] = monthly.t[j] + f * (monthly.t[j + 1] - monthly.t[j]);
      }
      p[i] = monthly.p[k] / mDays[k] / 1000;
      const date = new Date(day * DAY_MS);
      const y = date.getUTCFullYear();
      month[i] = date.getUTCMonth() + 1;
      dom[i] = date.getUTCDate();
      hyd[i] = y + (month[i] >= 10 ? 1 : 0);
      toa[i] = toaRadiation(dayOfYear(y, day), lat);
    }
    return { dn, t, p, toa, month, dom, hyd, lat, z_ref };
  }

  // ---------------------------------------------------------------- geometry

  /**
   * Bins for the model from the glacier geometry (lowest first), with npad empty bins
   * below the terminus so the glacier can advance.
   */
  function makeGeometry(g, npad) {
    npad = npad == null ? 20 : npad;
    const n = g.z.length;
    const dz = n > 1 ? g.z[1] - g.z[0] : 30;
    const z = new Float64Array(n + npad), a = new Float64Array(n + npad);
    let V = 0;
    for (let i = 0; i < npad; i++) z[i] = g.z[0] - dz * (npad - i);
    for (let i = 0; i < n; i++) {
      z[npad + i] = g.z[i]; a[npad + i] = g.a[i]; V += g.a[i] * g.h[i];
    }
    return { z, a, V, npad, dz };
  }

  /** Add or remove area dA at the terminus. Port of vas_redistribute.m (in place). */
  function vasRedistribute(a, dA, max_inc) {
    const n = a.length;
    let idx = -1;
    for (let i = 0; i < n; i++) if (a[i] > 0) { idx = i; break; }
    if (idx < 0) return;
    if (dA < 0) {
      dA = -dA;
      while (dA > 0 && idx < n) {
        if (dA > a[idx]) { dA -= a[idx]; a[idx] = 0; idx++; }
        else { a[idx] -= dA; dA = 0; }
      }
    } else {
      while (dA > 0) {
        if (idx > 0 && idx < n - 1 && a[idx] + dA > a[idx + 1] * max_inc) {
          dA = a[idx] + dA - a[idx + 1] * max_inc;
          a[idx] = a[idx + 1] * max_inc;
          idx--;
        } else { a[idx] += dA; dA = 0; }
      }
    }
  }

  // ---------------------------------------------------------------- model

  /**
   * Run the SEB + VAS model. Port of seb_vas_model.m.
   *   geom    from makeGeometry: z, a, V (state at the end of hydrological year start_year)
   *   F       from dailyForcing
   *   p       parameter object (keys of PARAMS)
   *   o       { start_year, end_year, spinup_years, ... DEFAULT_OPTS }
   * Returns annual series (index 0 = initial state) and daily cumulative mass change.
   */
  function run(geom, F, p, o) {
    o = Object.assign({}, DEFAULT_OPTS, o || {});
    const nb = geom.z.length;
    const z = geom.z;
    const a = Float64Array.from(geom.a);
    let V = geom.V;
    let A = 0; for (let i = 0; i < nb; i++) A += a[i];
    const A0 = A;
    const c = o.c != null ? o.c : V / Math.pow(A, p.gamma);

    const nd = F.dn.length;
    const hyd = F.hyd;
    const firstNeeded = o.start_year - o.spinup_years + 1;
    let lastFull = hyd[nd - 1];
    if (!(F.month[nd - 1] === 9 && F.dom[nd - 1] === 30)) lastFull -= 1;
    const endYear = o.end_year == null ? lastFull : Math.min(o.end_year, lastFull);

    let dFirst = -1, dLast = -1;
    for (let d = 0; d < nd; d++) {
      if (hyd[d] >= firstNeeded && hyd[d] <= endYear) { if (dFirst < 0) dFirst = d; dLast = d; }
    }
    if (dFirst < 0 || hyd[dFirst] !== firstNeeded || F.month[dFirst] !== 10) {
      throw new Error('Forcing must start by 1 October ' + (firstNeeded - 1) + ' for ' + o.spinup_years + ' spin-up years');
    }
    if (endYear <= o.start_year) throw new Error('Forcing ends before the first model year');

    // Fixed per-bin quantities
    const dT = new Float64Array(nb);
    for (let i = 0; i < nb; i++) dT[i] = (z[i] - F.z_ref) * o.lapse_rate / 1000;
    let tmean = 0;
    for (let d = dFirst; d <= dLast; d++) tmean += F.t[d];
    tmean /= (dLast - dFirst + 1);
    const tsubReset = new Float64Array(nb);
    for (let i = 0; i < nb; i++) tsubReset[i] = Math.min(tmean - dT[i], 0);
    const resetMonth = F.lat < 0 ? 5 : 11;

    const sd = new Float64Array(nb), dts = new Float64Array(nb), tsub = Float64Array.from(tsubReset);
    const mbiz = new Float64Array(nb);
    const binAcc = new Float64Array(nb);             // annual per-bin balance accumulator

    const alb0 = o.snow_albedo - o.firn_albedo;
    const subFac = 1 / (o.ice_density * o.sheat_ice * o.layer_depth);
    const meltFac = 1 / (o.lf * 1000);

    function sebDay(d) {
      const Td = F.t[d], P = F.p[d] * p.pcorr, toaT = F.toa[d] * p.trans;
      const reset = F.month[d] === resetMonth && F.dom[d] === 1;
      let num = 0, den = 0;
      for (let i = 0; i < nb; i++) {
        const T = Td - dT[i];
        if (a[i] === 0) {
          // Ice-free bin: no weight in the balance, snow depth held at 0 (so no refreezing
          // and no subsurface warming); only the snowfall clock and the reset evolve.
          sd[i] = 0;
          if (T < p.snow_trans && P > 0) dts[i] = 0; else dts[i] += 1;
          if (reset) tsub[i] = tsubReset[i];
          mbiz[i] = NaN;
          continue;
        }
        const psi = T >= p.t_tip ? p.t_constant + p.t_sens * (T - p.t_tip) : p.t_constant;
        const albSnow = o.firn_albedo + alb0 * Math.exp(-dts[i] / o.alb_time_scale);
        const alb = albSnow + (p.ice_albedo - albSnow) * Math.exp(-sd[i] / o.alb_depth_scale);
        let Q = (psi + (1 - alb) * toaT) * 86400;
        if (Q < 0) Q = 0;
        let r = 1 - Math.exp(tsub[i]);
        r = r < 0 ? 0 : (r > 1 ? 1 : r);
        if (sd[i] === 0) r = 0;
        const melt = (1 - r) * Q * meltFac;
        const snow = T < p.snow_trans ? P : 0;
        const b = snow - melt;
        mbiz[i] = b;
        num += a[i] * b; den += a[i];
        let s = sd[i] + b;
        sd[i] = (s > 0 && a[i] !== 0) ? s : 0;
        if (snow > 0) dts[i] = 0; else dts[i] += 1;
        if (reset) tsub[i] = tsubReset[i];
        else tsub[i] += r * Q * subFac;
      }
      return den > 0 ? num / den : 0;
    }

    // Spin-up with fixed geometry: hydrological years firstNeeded..start_year
    let d = dFirst;
    while (d <= dLast && hyd[d] <= o.start_year) { sebDay(d); d++; }

    // Run
    const ny = endYear - o.start_year + 1;
    const out = {
      years: new Int16Array(ny), mb: new Float64Array(ny).fill(NaN), mbw: new Float64Array(ny).fill(NaN),
      mbs: new Float64Array(ny).fill(NaN), vol: new Float64Array(ny), area: new Float64Array(ny),
      front: new Float64Array(ny).fill(NaN), ela: new Float64Array(ny).fill(NaN), aar: new Float64Array(ny).fill(NaN),
      elaFlag: new Int8Array(ny), binArea: new Float64Array(ny * nb), binMB: new Float32Array(ny * nb).fill(NaN),
      nb, A0, V0: V, c,
    };
    for (let k = 0; k < ny; k++) out.years[k] = o.start_year + k;
    out.vol[0] = V; out.area[0] = A; out.binArea.set(a, 0);
    out.front[0] = frontZ();

    // Daily cumulative mass change (m3 w.e.) from the start of the run
    const runDays = dLast - d + 1;
    out.dayDn = F.dn.subarray(d, dLast + 1);
    out.cumMass = new Float64Array(runDays);
    let cum = 0, di = 0;

    function frontZ() { for (let i = 0; i < nb; i++) if (a[i] > 0) return z[i]; return NaN; }

    for (let k = 1; k < ny; k++) {
      const yr = out.years[k];
      if (A <= 0) {
        for (; d <= dLast && hyd[d] === yr; d++) out.cumMass[di++] = cum;
        out.vol[k] = 0; out.area[k] = 0;
        continue;
      }
      let bw = 0, bs = 0;
      binAcc.fill(0);
      for (; d <= dLast && hyd[d] === yr; d++) {
        const smb = sebDay(d);
        const m = F.month[d];
        if (m >= 10 || m <= 4) bw += smb; else bs += smb;
        for (let i = 0; i < nb; i++) binAcc[i] += mbiz[i];
        cum += smb * A;
        out.cumMass[di++] = cum;
      }
      const mb = bw + bs;
      out.mb[k] = mb; out.mbw[k] = bw; out.mbs[k] = bs;

      // ELA and AAR from the per-bin balance over the ice-covered bins
      let accA = 0, iFirst = -1, iLast = -1;
      for (let i = 0; i < nb; i++) {
        out.binMB[k * nb + i] = binAcc[i];
        if (a[i] > 0) { if (iFirst < 0) iFirst = i; iLast = i; if (binAcc[i] > 0) accA += a[i]; }
      }
      out.aar[k] = accA / A;
      if (binAcc[iFirst] >= 0) { out.ela[k] = z[iFirst]; out.elaFlag[k] = -1; }
      else {
        let found = false;
        for (let i = iFirst; i < iLast; i++) {
          if (binAcc[i] < 0 && binAcc[i + 1] >= 0) {
            out.ela[k] = z[i] + (z[i + 1] - z[i]) * (-binAcc[i]) / (binAcc[i + 1] - binAcc[i]);
            found = true; break;
          }
        }
        if (!found) { out.ela[k] = z[iLast]; out.elaFlag[k] = 1; }
      }

      // Volume from mass balance, whole-glacier area from volume-area scaling,
      // area change at the terminus
      V = Math.max(V + o.dV_factor * A * mb, 0);
      vasRedistribute(a, Math.pow(V / c, 1 / p.gamma) - A, o.max_inc);
      A = 0; for (let i = 0; i < nb; i++) A += a[i];
      out.vol[k] = V; out.area[k] = A; out.binArea.set(a, k * nb);
      out.front[k] = frontZ();
    }
    out.runDays = di;
    return out;
  }

  /** Cumulative mass change (m3 w.e.) at UTC day number dn, by interpolation of the daily series. */
  function massAt(out, dn) {
    const d0 = out.dayDn[0];
    const i = Math.round(dn - d0) - 1;          // value at end of the previous day
    if (i < 0) return 0;
    if (i >= out.runDays) return NaN;
    return out.cumMass[i];
  }

  function defaults() {
    const p = {};
    PARAMS.forEach(q => { p[q.key] = q.def; });
    return p;
  }

  root.GO = { PARAMS, DEFAULT_OPTS, toaRadiation, dailyForcing, makeGeometry, vasRedistribute, run, massAt, defaults, DAY_MS };
})(typeof window !== 'undefined' ? window : globalThis);
