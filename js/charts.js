/* GO Glacier Lab — charts (D3 v7). Colours come from CSS custom properties. */
(function (root) {
  'use strict';

  const DAY = 86400000;
  const fmt = (v, d) => (v >= 0 ? '' : '−') + Math.abs(v).toFixed(d == null ? 2 : d);
  const fmtS = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d == null ? 2 : d);

  function frame(el, height, margin) {
    const W = Math.max(el.clientWidth, 260);
    const m = Object.assign({ top: 16, right: 16, bottom: 30, left: 48 }, margin || {});
    const svg = d3.select(el).selectAll('svg.chart').data([0]).join('svg').attr('class', 'chart')
      .attr('width', W).attr('height', height).attr('viewBox', `0 0 ${W} ${height}`);
    svg.selectAll('*').remove();
    const g = svg.append('g').attr('transform', `translate(${m.left},${m.top})`);
    let tip = d3.select(el).selectAll('div.tip').data([0]).join('div').attr('class', 'tip');
    return { svg, g, w: W - m.left - m.right, h: height - m.top - m.bottom, m, W, H: height, tip };
  }

  function yAxis(g, y, w, ticks, fmtTick) {
    const ax = g.append('g').attr('class', 'axis y');
    const tv = y.ticks(ticks || 5);
    ax.selectAll('line').data(tv).join('line').attr('class', d => (d === 0 ? 'zero' : 'grid'))
      .attr('x1', 0).attr('x2', w).attr('y1', d => y(d)).attr('y2', d => y(d));
    ax.selectAll('text').data(tv).join('text').attr('x', -8).attr('y', d => y(d)).attr('dy', '0.32em')
      .attr('text-anchor', 'end').text(fmtTick || (d => d3.format('~g')(d).replace('-', '−')));
  }

  function xAxisTime(g, x, h, ticks) {
    const ax = g.append('g').attr('class', 'axis x').attr('transform', `translate(0,${h})`);
    ax.append('line').attr('class', 'base').attr('x1', 0).attr('x2', x.range()[1]);
    const tv = x.ticks(ticks || 6);
    ax.selectAll('text').data(tv).join('text').attr('x', d => x(d)).attr('y', 18).attr('text-anchor', 'middle')
      .text(d => (d instanceof Date ? d.getUTCFullYear() : d));
    ax.selectAll('line.tick').data(tv).join('line').attr('class', 'tick').attr('x1', d => x(d)).attr('x2', d => x(d)).attr('y1', 0).attr('y2', 4);
  }

  function yLabel(fr, text) {
    fr.svg.append('text').attr('class', 'ylabel').attr('x', 2).attr('y', 11).text(text);
  }

  function showTip(fr, html, px, py) {
    const t = fr.tip.html(html).style('opacity', 1);
    const node = t.node();
    const tw = node.offsetWidth, th = node.offsetHeight;
    let left = px + fr.m.left + 14;
    if (left + tw > fr.W) left = px + fr.m.left - tw - 14;
    let top = py + fr.m.top - th / 2;
    top = Math.max(0, Math.min(top, fr.H - th));
    t.style('left', left + 'px').style('top', top + 'px');
  }
  const hideTip = fr => fr.tip.style('opacity', 0);

  // ------------------------------------------------------------------ calibration

  /**
   * Cumulative mass change since 1 Jan 2000 (m w.e.), model (daily) vs Hugonnet et al. (2021).
   * d: { t0 (ms), days: Float64Array (UTC day numbers), cum: Float64Array, hug: {...}, end (ms) }
   */
  function massChart(el, d) {
    const fr = frame(el, 340, { left: 52, right: 24, top: 26 });
    const { g, w, h } = fr;
    const x = d3.scaleUtc().domain([new Date(d.t0), new Date(d.end)]).range([0, w]);
    const hug = d.hug;
    const vals = Array.from(d.cum).filter(Number.isFinite);
    const obs = [];
    if (hug['2000-2010']) obs.push({ t: Date.UTC(2010, 0, 1), v: hug['2000-2010'].rate * 10, e: hug['2000-2010'].err * 10, key: '2000–2010' });
    if (hug['2000-2020']) obs.push({ t: Date.UTC(2020, 0, 1), v: hug['2000-2020'].rate * 20, e: hug['2000-2020'].err * 20, key: '2000–2020' });
    const ext = d3.extent(vals.concat([0], obs.flatMap(o => [o.v - o.e, o.v + o.e])));
    const pad = (ext[1] - ext[0]) * 0.08 || 1;
    const y = d3.scaleLinear().domain([ext[0] - pad, ext[1] + pad]).nice().range([h, 0]);
    yAxis(g, y, w, 6);
    xAxisTime(g, x, h, Math.max(3, Math.min(10, Math.floor(w / 75))));
    yLabel(fr, 'Cumulative mass change since 2000 (m w.e.)');

    // Target corridor from the 20-year rate
    if (hug['2000-2020']) {
      const r = hug['2000-2020'].rate, e = hug['2000-2020'].err;
      const t1 = Date.UTC(2020, 0, 1);
      const pts = [[d.t0, 0], [t1, (r + e) * 20], [t1, (r - e) * 20]];
      g.append('path').attr('class', 'corridor')
        .attr('d', 'M' + pts.map(p => [x(new Date(p[0])), y(p[1])].join(',')).join('L') + 'Z');
      g.append('line').attr('class', 'corridor-mid').attr('x1', x(new Date(d.t0))).attr('y1', y(0)).attr('x2', x(new Date(t1))).attr('y2', y(r * 20));
    }

    // Model
    const line = d3.line().defined(v => Number.isFinite(v[1])).x(v => v[0]).y(v => v[1]);
    const pts = [];
    const step = Math.max(1, Math.floor(d.days.length / (w * 1.5)));
    for (let i = 0; i < d.days.length; i += step) pts.push([x(new Date(d.days[i] * DAY)), y(d.cum[i])]);
    g.append('path').attr('class', 'series s1 thick').attr('d', line(pts));

    // Observations
    const og = g.append('g').attr('class', 'obs');
    obs.forEach(o => {
      const cx = x(new Date(o.t));
      og.append('line').attr('class', 'errbar').attr('x1', cx).attr('x2', cx).attr('y1', y(o.v - o.e)).attr('y2', y(o.v + o.e));
      og.append('line').attr('class', 'errcap').attr('x1', cx - 5).attr('x2', cx + 5).attr('y1', y(o.v - o.e)).attr('y2', y(o.v - o.e));
      og.append('line').attr('class', 'errcap').attr('x1', cx - 5).attr('x2', cx + 5).attr('y1', y(o.v + o.e)).attr('y2', y(o.v + o.e));
      og.append('rect').attr('class', 'obs-mark').attr('x', cx - 5).attr('y', y(o.v) - 5).attr('width', 10).attr('height', 10)
        .attr('transform', `rotate(45 ${cx} ${y(o.v)})`);
    });

    // Model at the observation dates
    d.atObs.forEach(m => {
      if (!Number.isFinite(m.v)) return;
      g.append('circle').attr('class', 'model-mark s1').attr('cx', x(new Date(m.t))).attr('cy', y(m.v)).attr('r', 4.5);
    });

    // Direct labels
    const lastI = d.days.length - 1;
    if (lastI > 0 && Number.isFinite(d.cum[lastI])) {
      g.append('text').attr('class', 'dlabel s1').attr('x', w - 2).attr('y', y(d.cum[lastI]) + (d.cum[lastI] > (obs[1] ? obs[1].v : 0) ? -10 : 16))
        .attr('text-anchor', 'end').text('GO model');
    }
    if (obs.length) {
      const o = obs[obs.length - 1];
      g.append('text').attr('class', 'dlabel ink').attr('x', x(new Date(o.t)) - 12).attr('y', y(o.v - o.e) + 16).attr('text-anchor', 'end')
        .text('Hugonnet et al. (2021)');
    }

    // Hover
    const cross = g.append('g').attr('class', 'cross').style('opacity', 0);
    cross.append('line').attr('y1', 0).attr('y2', h);
    const dot = cross.append('circle').attr('r', 4).attr('class', 's1');
    g.append('rect').attr('class', 'hit').attr('width', w).attr('height', h)
      .on('mousemove', ev => {
        const [mx] = d3.pointer(ev);
        const t = x.invert(mx).getTime();
        const dn = Math.round(t / DAY);
        const i = Math.min(Math.max(dn - d.days[0], 0), d.days.length - 1);
        const v = d.cum[i];
        cross.style('opacity', 1).attr('transform', `translate(${x(new Date(d.days[i] * DAY))},0)`);
        dot.attr('cy', y(v));
        const date = new Date(d.days[i] * DAY);
        let html = `<div class="tip-h">${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}</div>`
          + `<div class="tip-r"><span class="sw s1"></span>Model<b>${fmt(v)} m w.e.</b></div>`;
        obs.forEach(o => {
          if (Math.abs(o.t - date.getTime()) < 120 * DAY) html += `<div class="tip-r"><span class="sw ink diamond"></span>Hugonnet ${o.key}<b>${fmt(o.v)} ± ${o.e.toFixed(2)}</b></div>`;
        });
        showTip(fr, html, x(date), y(v));
      })
      .on('mouseleave', () => { cross.style('opacity', 0); hideTip(fr); });
  }

  /** Annual balance by hydrological year: model bars + WGMS glaciological dots. */
  function annualChart(el, d) {
    const fr = frame(el, 260, { left: 48, right: 12, top: 26 });
    const { g, w, h } = fr;
    const years = d.years;
    const x = d3.scaleBand().domain(years).range([0, w]).paddingInner(0.28).paddingOuter(0.1);
    const all = d.model.concat(d.obs.filter(Number.isFinite), [0]);
    const ext = d3.extent(all);
    const y = d3.scaleLinear().domain([Math.min(ext[0], -0.5), Math.max(ext[1], 0.5)]).nice().range([h, 0]);
    yAxis(g, y, w, 5);
    const ax = g.append('g').attr('class', 'axis x').attr('transform', `translate(0,${h})`);
    const every = w < 420 ? 5 : 2;
    ax.selectAll('text').data(years.filter(yr => yr % every === 0)).join('text').attr('x', yr => x(yr) + x.bandwidth() / 2).attr('y', 18)
      .attr('text-anchor', 'middle').text(yr => yr);
    yLabel(fr, 'Annual balance (m w.e.)');

    const r = Math.min(3, x.bandwidth() / 2);
    g.append('g').selectAll('path').data(years.map((yr, i) => ({ yr, v: d.model[i] })).filter(o => Number.isFinite(o.v))).join('path')
      .attr('class', 'bar s1')
      .attr('d', o => roundedBar(x(o.yr), y(0), x.bandwidth(), y(o.v) - y(0), r));
    g.append('g').selectAll('circle').data(years.map((yr, i) => ({ yr, v: d.obs[i] })).filter(o => Number.isFinite(o.v))).join('circle')
      .attr('class', 'obs-dot').attr('cx', o => x(o.yr) + x.bandwidth() / 2).attr('cy', o => y(o.v)).attr('r', 4.5);

    const hl = g.append('rect').attr('class', 'band-hl').attr('y', 0).attr('height', h).style('opacity', 0);
    g.append('rect').attr('class', 'hit').attr('width', w).attr('height', h)
      .on('mousemove', ev => {
        const [mx] = d3.pointer(ev);
        const i = Math.min(Math.max(Math.floor((mx - x.step() * x.paddingOuter()) / x.step()), 0), years.length - 1);
        const yr = years[i];
        hl.style('opacity', 1).attr('x', x(yr) - x.step() * x.paddingInner() / 2).attr('width', x.step());
        let html = `<div class="tip-h">${yr - 1}/${String(yr).slice(2)} (Oct–Sep)</div>`
          + `<div class="tip-r"><span class="sw s1"></span>Model annual<b>${fmtS(d.model[i])}</b></div>`
          + `<div class="tip-r sub">winter ${fmtS(d.winter[i])} · summer ${fmtS(d.summer[i])}</div>`;
        if (Number.isFinite(d.obs[i])) html += `<div class="tip-r"><span class="sw ink round"></span>WGMS annual<b>${fmtS(d.obs[i])}</b></div>`;
        showTip(fr, html, x(yr) + x.bandwidth() / 2, y(d.model[i] || 0));
      })
      .on('mouseleave', () => { hl.style('opacity', 0); hideTip(fr); });
  }

  function roundedBar(x0, y0, bw, hgt, r) {
    // bar from baseline y0 with signed height hgt (screen units); rounded at the data end
    const up = hgt < 0;
    const H = Math.abs(hgt);
    r = Math.min(r, H, bw / 2);
    if (up) {
      const yt = y0 - H;
      return `M${x0},${y0}V${yt + r}Q${x0},${yt} ${x0 + r},${yt}H${x0 + bw - r}Q${x0 + bw},${yt} ${x0 + bw},${yt + r}V${y0}Z`;
    }
    const yb = y0 + H;
    return `M${x0},${y0}V${yb - r}Q${x0},${yb} ${x0 + r},${yb}H${x0 + bw - r}Q${x0 + bw},${yb} ${x0 + bw},${yb - r}V${y0}Z`;
  }

  /**
   * Two facets sharing elevation: hypsometry (area per band, initial vs selected year) and
   * the balance profile of the selected year with the range over all years.
   * d: { z: [], a0: [], a: [], b: [] (selected), bmin: [], bmax: [], ela, year, showProfile }
   */
  function profileChart(el, d) {
    const fr = frame(el, 340, { left: 50, right: 12, top: 26, bottom: 34 });
    const { g, w, h } = fr;
    const idx = d.z.map((_, i) => i).filter(i => d.a0[i] > 0 || d.a[i] > 0);
    if (!idx.length) return;
    const dz = d.z.length > 1 ? d.z[1] - d.z[0] : 30;
    const y = d3.scaleLinear().domain([d.z[idx[0]] - dz / 2, d.z[idx[idx.length - 1]] + dz / 2]).range([h, 0]);
    const showP = d.showProfile !== false;
    const gap = 26;
    const w1 = showP ? Math.round((w - gap) * 0.42) : w, w2 = w - gap - w1;

    // Elevation axis
    const ax = g.append('g').attr('class', 'axis y');
    const tv = y.ticks(6);
    ax.selectAll('line').data(tv).join('line').attr('class', 'grid').attr('x1', 0).attr('x2', w).attr('y1', v => y(v)).attr('y2', v => y(v));
    ax.selectAll('text').data(tv).join('text').attr('x', -8).attr('y', v => y(v)).attr('dy', '0.32em').attr('text-anchor', 'end').text(v => d3.format(',')(v));
    yLabel(fr, 'Elevation (m)');

    // Facet 1: hypsometry
    const amax = d3.max(idx, i => Math.max(d.a0[i], d.a[i])) / 1e6;
    const x1 = d3.scaleLinear().domain([0, amax]).nice(3).range([0, w1]);
    const f1 = g.append('g');
    const bh = Math.max(1, Math.abs(y(0) - y(dz)) - 1.5);
    f1.selectAll('rect.a0').data(idx).join('rect').attr('class', 'hyp0').attr('x', 0).attr('y', i => y(d.z[i]) - bh / 2).attr('height', bh).attr('width', i => x1(d.a0[i] / 1e6));
    f1.selectAll('rect.a').data(idx).join('rect').attr('class', 'hyp').attr('x', 0).attr('y', i => y(d.z[i]) - bh / 2).attr('height', bh).attr('width', i => x1(d.a[i] / 1e6));
    const fx1 = f1.append('g').attr('class', 'axis x').attr('transform', `translate(0,${h})`);
    fx1.append('line').attr('class', 'base').attr('x1', 0).attr('x2', w1);
    fx1.selectAll('text').data(x1.ticks(3)).join('text').attr('x', v => x1(v)).attr('y', 16).attr('text-anchor', 'middle').text(v => d3.format('~g')(v));
    fx1.append('text').attr('class', 'xlabel').attr('x', w1 / 2).attr('y', 30).attr('text-anchor', 'middle').text('Area (km²)');

    if (showP) {
      const f2 = g.append('g').attr('transform', `translate(${w1 + gap},0)`);
      const ii = idx.filter(i => Number.isFinite(d.bmin[i]));
      const bext = d3.extent(ii.flatMap(i => [d.bmin[i], d.bmax[i]]).concat([0]));
      const x2 = d3.scaleLinear().domain(bext).nice(4).range([0, w2]);
      f2.append('rect').attr('class', 'facet-bg').attr('x', 0).attr('y', 0).attr('width', w2).attr('height', h);
      f2.append('line').attr('class', 'zero').attr('x1', x2(0)).attr('x2', x2(0)).attr('y1', 0).attr('y2', h);
      const area = d3.area().y(i => y(d.z[i])).x0(i => x2(d.bmin[i])).x1(i => x2(d.bmax[i])).curve(d3.curveMonotoneY);
      f2.append('path').attr('class', 'range-band').attr('d', area(ii));
      const jj = ii.filter(i => Number.isFinite(d.b[i]));
      f2.append('path').attr('class', 'series s1').attr('d', d3.line().y(i => y(d.z[i])).x(i => x2(d.b[i])).curve(d3.curveMonotoneY)(jj));
      f2.selectAll('circle').data(jj).join('circle').attr('class', 'pt s1').attr('cx', i => x2(d.b[i])).attr('cy', i => y(d.z[i])).attr('r', 2.6);
      if (Number.isFinite(d.ela) && d.ela >= y.domain()[0] && d.ela <= y.domain()[1]) {
        g.append('line').attr('class', 'ela').attr('x1', 0).attr('x2', w).attr('y1', y(d.ela)).attr('y2', y(d.ela));
        g.append('text').attr('class', 'ela-label').attr('x', w - 4).attr('y', y(d.ela) - 5).attr('text-anchor', 'end').text(`ELA ${Math.round(d.ela).toLocaleString()} m`);
      }
      const fx2 = f2.append('g').attr('class', 'axis x').attr('transform', `translate(0,${h})`);
      fx2.append('line').attr('class', 'base').attr('x1', 0).attr('x2', w2);
      fx2.selectAll('text').data(x2.ticks(4)).join('text').attr('x', v => x2(v)).attr('y', 16).attr('text-anchor', 'middle').text(v => d3.format('~g')(v).replace('-', '−'));
      fx2.append('text').attr('class', 'xlabel').attr('x', w2 / 2).attr('y', 30).attr('text-anchor', 'middle').text(`Balance ${d.year - 1}/${String(d.year).slice(2)} (m w.e.)`);

      g.append('rect').attr('class', 'hit').attr('width', w).attr('height', h)
        .on('mousemove', ev => {
          const [, my] = d3.pointer(ev);
          const zz = y.invert(my);
          let best = idx[0];
          idx.forEach(i => { if (Math.abs(d.z[i] - zz) < Math.abs(d.z[best] - zz)) best = i; });
          let html = `<div class="tip-h">${Math.round(d.z[best]).toLocaleString()} m band</div>`
            + `<div class="tip-r">Area now<b>${(d.a[best] / 1e6).toFixed(3)} km²</b></div>`
            + `<div class="tip-r sub">in 2000: ${(d.a0[best] / 1e6).toFixed(3)} km²</div>`;
          if (Number.isFinite(d.b[best])) html += `<div class="tip-r"><span class="sw s1"></span>Balance<b>${fmtS(d.b[best])} m w.e.</b></div>`;
          showTip(fr, html, w1, y(d.z[best]));
        })
        .on('mouseleave', () => hideTip(fr));
    } else {
      g.append('rect').attr('class', 'hit').attr('width', w).attr('height', h)
        .on('mousemove', ev => {
          const [, my] = d3.pointer(ev);
          const zz = y.invert(my);
          let best = idx[0];
          idx.forEach(i => { if (Math.abs(d.z[i] - zz) < Math.abs(d.z[best] - zz)) best = i; });
          const html = `<div class="tip-h">${Math.round(d.z[best]).toLocaleString()} m band</div>`
            + `<div class="tip-r">Area ${d.year}<b>${(d.a[best] / 1e6).toFixed(3)} km²</b></div>`
            + `<div class="tip-r sub">in 2000: ${(d.a0[best] / 1e6).toFixed(3)} km²</div>`;
          showTip(fr, html, x1(d.a[best] / 1e6), y(d.z[best]));
        })
        .on('mouseleave', () => hideTip(fr));
    }
  }

  /** Small climate chart: one variable, annual values, with a highlighted window. */
  function climateChart(el, d) {
    const fr = frame(el, 176, { left: 44, right: 12, top: 30, bottom: 26 });
    const { g, w, h } = fr;
    const x = d3.scaleLinear().domain([d.years[0] - 0.5, d.years[d.years.length - 1] + 0.5]).range([0, w]);
    const ext = d3.extent(d.values);
    const y = d.kind === 'bar'
      ? d3.scaleLinear().domain([0, ext[1] * 1.05]).nice().range([h, 0])
      : d3.scaleLinear().domain([ext[0] - 0.3, ext[1] + 0.3]).nice().range([h, 0]);
    if (d.window) {
      g.append('rect').attr('class', 'window').attr('x', x(d.window[0] - 0.5)).attr('width', x(d.window[1] + 0.5) - x(d.window[0] - 0.5)).attr('y', 0).attr('height', h);
      g.append('text').attr('class', 'window-label').attr('x', x(d.window[0] - 0.5) + 4).attr('y', 11).text(d.windowLabel || 'Calibration');
    }
    yAxis(g, y, w, 4);
    const ax = g.append('g').attr('class', 'axis x').attr('transform', `translate(0,${h})`);
    ax.append('line').attr('class', 'base').attr('x1', 0).attr('x2', w);
    ax.selectAll('text').data(x.ticks(6).filter(Number.isInteger)).join('text').attr('x', v => x(v)).attr('y', 17).attr('text-anchor', 'middle').text(v => v);
    yLabel(fr, d.label);
    if (d.kind === 'bar') {
      const bw = Math.max(1, (w / d.years.length) * 0.7);
      g.append('g').selectAll('path').data(d.years.map((yr, i) => [yr, d.values[i]])).join('path')
        .attr('class', 'bar ' + d.cls).attr('d', v => roundedBar(x(v[0]) - bw / 2, y(0), bw, y(v[1]) - y(0), 1.5));
    } else {
      g.append('path').attr('class', 'series thin ' + d.cls).attr('d', d3.line().x((v, i) => x(d.years[i])).y(v => y(v))(d.values));
      const sm = runningMean(d.values, 5);
      g.append('path').attr('class', 'series ' + d.cls).attr('d', d3.line().defined(Number.isFinite).x((v, i) => x(d.years[i])).y(v => y(v))(sm));
    }
    const cross = g.append('line').attr('class', 'cross-line').attr('y1', 0).attr('y2', h).style('opacity', 0);
    g.append('rect').attr('class', 'hit').attr('width', w).attr('height', h)
      .on('mousemove', ev => {
        const [mx] = d3.pointer(ev);
        const yr = Math.round(x.invert(mx));
        const i = d.years.indexOf(yr);
        if (i < 0) return;
        cross.style('opacity', 1).attr('x1', x(yr)).attr('x2', x(yr));
        showTip(fr, `<div class="tip-h">${yr}</div><div class="tip-r">${d.tipLabel}<b>${d.values[i].toFixed(d.digits)} ${d.unit}</b></div>`, x(yr), y(d.values[i]));
      })
      .on('mouseleave', () => { cross.style('opacity', 0); hideTip(fr); });
  }

  function runningMean(v, n) {
    const h = Math.floor(n / 2);
    return v.map((_, i) => {
      if (i < h || i >= v.length - h) return NaN;
      let s = 0; for (let j = i - h; j <= i + h; j++) s += v[j];
      return s / n;
    });
  }

  // ------------------------------------------------------------------ projections

  /**
   * Multi-series annual chart.
   * d: { series: [{ name, cls, years, values, smooth }], reference: {…} | null,
   *      label, unit, digits, histEnd, marker: year, onPick(year) }
   */
  function projChart(el, d) {
    const fr = frame(el, 380, { left: 56, right: 132, top: 28 });
    const { g, w, h } = fr;
    const all = d.series.concat(d.reference ? [d.reference] : []);
    if (!all.length) return;
    const x0 = d3.min(all, s => s.years[0]), x1 = d3.max(all, s => s.years[s.years.length - 1]);
    const x = d3.scaleLinear().domain([x0, x1]).range([0, w]);
    const vals = all.flatMap(s => Array.from(s.values).filter(Number.isFinite));
    if (d.zeroBased) vals.push(0);
    const ext = d3.extent(vals);
    const pad = (ext[1] - ext[0]) * 0.06 || 1;
    const y = d3.scaleLinear().domain(d.zeroBased ? [Math.min(0, ext[0]), ext[1] + pad] : [ext[0] - pad, ext[1] + pad]).nice().range([h, 0]);

    if (d.histEnd && d.histEnd > x0) {
      g.append('rect').attr('class', 'window').attr('x', 0).attr('width', x(Math.min(d.histEnd, x1)) - 0).attr('y', 0).attr('height', h);
      g.append('text').attr('class', 'window-label').attr('x', 6).attr('y', 12).text(d.histLabel || 'Historical forcing');
    }
    yAxis(g, y, w, 6, d.tickFmt);
    const ax = g.append('g').attr('class', 'axis x').attr('transform', `translate(0,${h})`);
    ax.append('line').attr('class', 'base').attr('x1', 0).attr('x2', w);
    ax.selectAll("text").data(x.ticks(Math.max(3, Math.floor(w / 70))).filter(Number.isInteger)).join('text').attr('x', v => x(v)).attr('y', 18).attr('text-anchor', 'middle').text(v => v);
    yLabel(fr, d.label);

    const line = d3.line().defined(v => Number.isFinite(v[1])).x(v => x(v[0])).y(v => y(v[1]));
    const labels = [];
    all.forEach(s => {
      const pts = Array.from(s.values, (v, i) => [s.years[i], v]);
      if (s.smooth) {
        g.append('path').attr('class', 'series faint ' + s.cls).attr('d', line(pts));
        const sm = runningMean(Array.from(s.values), 11);
        const sp = sm.map((v, i) => [s.years[i], v]);
        g.append('path').attr('class', 'series ' + s.cls + (s.ref ? ' ref' : '')).attr('d', line(sp));
        const last = sp.filter(p => Number.isFinite(p[1])).pop();
        if (last) labels.push({ y: y(last[1]), x: x(last[0]), name: s.name, cls: s.cls });
      } else {
        g.append('path').attr('class', 'series ' + s.cls + (s.ref ? ' ref' : '')).attr('d', line(pts));
        const last = pts.filter(p => Number.isFinite(p[1])).pop();
        if (last) labels.push({ y: y(last[1]), x: x(last[0]), name: s.name, cls: s.cls });
      }
    });

    // Direct end labels (<= 4 series), de-overlapped
    if (labels.length <= 5) {
      labels.sort((a, b) => a.y - b.y);
      for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 15) labels[i].y = labels[i - 1].y + 15;
      // keep the stack above the x axis
      const over = labels.length ? labels[labels.length - 1].y - (h - 6) : 0;
      if (over > 0) labels.forEach(l => { l.y -= over; });
      labels.forEach(l => {
        g.append('circle').attr('class', 'end-dot ' + l.cls).attr('cx', l.x).attr('cy', l.y).attr('r', 0);
        g.append('text').attr('class', 'dlabel end ' + l.cls).attr('x', l.x + 8).attr('y', l.y).attr('dy', '0.32em')
          .text(l.name.length > 18 ? l.name.slice(0, 17) + '…' : l.name);
      });
    }

    if (Number.isFinite(d.marker)) {
      g.append('line').attr('class', 'marker-line').attr('x1', x(d.marker)).attr('x2', x(d.marker)).attr('y1', 0).attr('y2', h);
    }

    const cross = g.append('g').attr('class', 'cross').style('opacity', 0);
    cross.append('line').attr('y1', 0).attr('y2', h);
    g.append('rect').attr('class', 'hit').attr('width', w).attr('height', h).style('cursor', d.onPick ? 'pointer' : null)
      .on('mousemove', ev => {
        const [mx] = d3.pointer(ev);
        const yr = Math.round(x.invert(mx));
        cross.style('opacity', 1).attr('transform', `translate(${x(yr)},0)`);
        cross.selectAll('circle').remove();
        let html = `<div class="tip-h">${yr}</div>`;
        let yy = h / 2;
        all.forEach(s => {
          const i = yr - s.years[0];
          const v = s.values[i];
          if (i < 0 || i >= s.values.length || !Number.isFinite(v)) return;
          cross.append('circle').attr('class', s.cls).attr('cx', 0).attr('cy', y(v)).attr('r', 3.5);
          yy = y(v);
          html += `<div class="tip-r"><span class="sw ${s.cls}"></span>${s.name}<b>${d.valueFmt ? d.valueFmt(v) : v.toFixed(d.digits)}${d.unit ? ' ' + d.unit : ''}</b></div>`;
        });
        showTip(fr, html, x(yr), yy);
      })
      .on('mouseleave', () => { cross.style('opacity', 0); hideTip(fr); })
      .on('click', ev => {
        if (!d.onPick) return;
        const [mx] = d3.pointer(ev);
        d.onPick(Math.round(x.invert(mx)));
      });
  }

  root.Charts = { massChart, annualChart, profileChart, climateChart, projChart, runningMean, fmt, fmtS };
})(typeof window !== 'undefined' ? window : globalThis);
