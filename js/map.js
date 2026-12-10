/* GO Glacier Lab — glacier map.
 *
 * Shaded relief from the OGGM glacier-directory DEM (Copernicus GLO-30 resampled), the
 * RGI 6 outline, and the modelled ice. Volume-area scaling gives an area per elevation
 * band; within each band the ice is drawn on the highest pixels of the RGI glacier mask,
 * so the glacier shrinks (or regrows) from its terminus upwards.
 */
(function (root) {
  'use strict';

  function decode(b64, Type) {
    const bin = atob(b64);
    const buf = new ArrayBuffer(bin.length);
    const u8 = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Type(buf);
  }

  // Diverging brown (loss) <-> teal (gain) through a neutral grey, as [r,g,b] stops
  const DIV_LIGHT = [[110, 62, 20], [160, 98, 38], [212, 168, 112], [240, 239, 236], [128, 192, 176], [40, 138, 120], [12, 90, 78]];

  function lerpStops(stops, f) {
    f = Math.min(Math.max(f, 0), 1) * (stops.length - 1);
    const i = Math.min(Math.floor(f), stops.length - 2), u = f - i;
    const a = stops[i], b = stops[i + 1];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  }

  /** Colour for a balance value b (m w.e.), symmetric range +-lim. */
  function divColor(b, lim) { return lerpStops(DIV_LIGHT, 0.5 + 0.5 * b / lim); }

  class GlacierMap {
    constructor(container) {
      this.el = container;
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'map-canvas';
      this.el.appendChild(this.canvas);
      this.overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      this.overlay.setAttribute('class', 'map-overlay');
      this.el.appendChild(this.overlay);
      this.tip = document.createElement('div');
      this.tip.className = 'map-tip';
      this.el.appendChild(this.tip);
      this.ro = new ResizeObserver(() => this.draw());
      this.ro.observe(this.el);
      this.canvas.addEventListener('mousemove', e => this.hover(e));
      this.canvas.addEventListener('mouseleave', () => { this.tip.style.opacity = 0; });
    }

    /** grid from the glacier JSON; geom from GO.makeGeometry (z of each model bin). */
    setGlacier(grid, geom, dark) {
      const nx = grid.nx, ny = grid.ny;
      this.grid = grid;
      this.geom = geom;
      this.topo = decode(grid.topo, Int16Array);
      this.mask = decode(grid.mask, Uint8Array);
      const dh = decode(grid.dhdt, Int16Array);
      this.dhdt = new Float32Array(dh.length);
      for (let i = 0; i < dh.length; i++) this.dhdt[i] = dh[i] === -32768 ? NaN : dh[i] / 100;

      // Hillshade (sun from the north-west, 45 deg), slightly exaggerated
      const shade = new Float32Array(nx * ny);
      const azm = (450 - 315) * Math.PI / 180, alt = 45 * Math.PI / 180, ex = 1.6;
      const T = (x, y) => this.topo[Math.min(Math.max(y, 0), ny - 1) * nx + Math.min(Math.max(x, 0), nx - 1)];
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const dzdx = ((T(x + 1, y - 1) + 2 * T(x + 1, y) + T(x + 1, y + 1)) - (T(x - 1, y - 1) + 2 * T(x - 1, y) + T(x - 1, y + 1))) / (8 * grid.dx);
          const dzdy = ((T(x - 1, y + 1) + 2 * T(x, y + 1) + T(x + 1, y + 1)) - (T(x - 1, y - 1) + 2 * T(x, y - 1) + T(x + 1, y - 1))) / (8 * grid.dx);
          const slope = Math.atan(ex * Math.hypot(dzdx, dzdy));
          const aspect = Math.atan2(dzdy, -dzdx);
          const hs = Math.sin(alt) * Math.cos(slope) + Math.cos(alt) * Math.sin(slope) * Math.cos(azm - aspect);
          shade[y * nx + x] = Math.max(0, hs);
        }
      }
      this.shade = shade;
      let zmin = Infinity, zmax = -Infinity;
      for (let i = 0; i < this.topo.length; i++) { if (this.topo[i] < zmin) zmin = this.topo[i]; if (this.topo[i] > zmax) zmax = this.topo[i]; }
      this.zrange = [zmin, zmax];

      // Glacier pixels -> model bin, ranked by elevation within each bin
      const z = geom.z, nb = z.length;
      const edges = new Float64Array(nb + 1);
      for (let i = 1; i < nb; i++) edges[i] = (z[i - 1] + z[i]) / 2;
      edges[0] = -Infinity; edges[nb] = Infinity;
      const pix = [];
      for (let i = 0; i < nx * ny; i++) if (this.mask[i]) pix.push(i);
      const binOf = new Int16Array(nx * ny).fill(-1);
      const groups = Array.from({ length: nb }, () => []);
      pix.forEach(i => {
        const h = this.topo[i];
        let b = 0;
        while (b < nb - 1 && h >= edges[b + 1]) b++;
        binOf[i] = b;
        groups[b].push(i);
      });
      const rank = new Float32Array(nx * ny);   // 0 = lowest in its bin, 1 = highest
      groups.forEach(g => {
        g.sort((p, q) => this.topo[p] - this.topo[q]);
        g.forEach((p, k) => { rank[p] = g.length > 1 ? (k + 0.5) / g.length : 0.5; });
      });
      this.binOf = binOf;
      this.rank = rank;
      this.pix = pix;
      this.dark = dark;
      this.baseCanvas = null;
      this.state = null;
    }

    setTheme(dark) { this.dark = dark; this.baseCanvas = null; this.draw(); }

    /** state: { a0, a (area per bin now), mb (per-bin balance or null), ela, mode, lim, label } */
    update(state) { this.state = state; this.draw(); }

    _base() {
      if (this.baseCanvas) return this.baseCanvas;
      const { nx, ny } = this.grid;
      const c = document.createElement('canvas');
      c.width = nx; c.height = ny;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(nx, ny);
      const [z0, z1] = this.zrange;
      for (let i = 0; i < nx * ny; i++) {
        const s = this.shade[i];
        const f = (this.topo[i] - z0) / Math.max(z1 - z0, 1);
        let r, g, b;
        if (this.dark) {
          const v = 26 + 120 * Math.pow(s, 1.1) + 18 * f;
          r = v * 0.97; g = v * 0.98; b = v * 1.03;
        } else {
          // warm valley floors -> cool rock up high, modulated by the shade
          const v = 120 + 130 * Math.pow(s, 0.9);
          r = v * (1.0 - 0.06 * f); g = v * (0.985 - 0.03 * f); b = v * (0.94 + 0.04 * f);
        }
        img.data[4 * i] = r; img.data[4 * i + 1] = g; img.data[4 * i + 2] = b; img.data[4 * i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      this.baseCanvas = c;
      return c;
    }

    _ice() {
      const { nx, ny } = this.grid;
      const st = this.state;
      const c = this._iceCanvas || (this._iceCanvas = document.createElement('canvas'));
      c.width = nx; c.height = ny;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(nx, ny);
      const nb = this.geom.z.length;
      const frac = new Float64Array(nb);
      for (let b = 0; b < nb; b++) frac[b] = st && st.a0[b] > 0 ? Math.min(st.a[b] / st.a0[b], 1) : 1;
      this.visible = new Uint8Array(nx * ny);
      for (const i of this.pix) {
        const b = this.binOf[i];
        const on = !st || this.rank[i] >= 1 - frac[b] - 1e-9;
        const s = this.shade[i];
        let col, alpha = 255;
        if (!on) {
          // ice lost since 2000: a faint cool wash over the terrain
          col = this.dark ? [128, 148, 140] : [226, 232, 228];
          alpha = this.dark ? 70 : 110;
        } else {
          this.visible[i] = 1;
          if (st && st.mode === 'mb' && st.mb) {
            const v = st.mb[b];
            col = Number.isFinite(v) ? divColor(v, st.lim) : [240, 239, 236];
          } else if (st && st.mode === 'dhdt') {
            const v = this.dhdt[i];
            col = Number.isFinite(v) ? divColor(v, st.lim) : [240, 239, 236];
          } else {
            col = this.dark ? [205, 220, 226] : [238, 243, 245];
          }
          const k = 0.72 + 0.34 * s;
          col = [col[0] * k, col[1] * k, col[2] * k];
        }
        img.data[4 * i] = col[0]; img.data[4 * i + 1] = col[1]; img.data[4 * i + 2] = col[2]; img.data[4 * i + 3] = alpha;
      }
      ctx.putImageData(img, 0, 0);
      return c;
    }

    draw() {
      if (!this.grid) return;
      const { nx, ny } = this.grid;
      const W = this.el.clientWidth;
      if (!W) return;
      const H = Math.round(Math.min(W * ny / nx, W * 1.25, 560));
      const scale = Math.min(W / nx, H / ny);
      const w = nx * scale, h = ny * scale;
      const ox = (W - w) / 2, oy = (H - h) / 2;
      this.el.style.height = H + 'px';
      const dpr = window.devicePixelRatio || 1;
      this.canvas.width = Math.round(W * dpr); this.canvas.height = Math.round(H * dpr);
      this.canvas.style.width = W + 'px'; this.canvas.style.height = H + 'px';
      const ctx = this.canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = this.dark ? '#1a1a19' : '#efeee9';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(this._base(), ox, oy, w, h);
      ctx.drawImage(this._ice(), ox, oy, w, h);
      this.view = { ox, oy, scale, W, H };

      // SVG overlay: outline, ELA contour, scale bar, north arrow
      const svg = this.overlay;
      svg.setAttribute('width', W); svg.setAttribute('height', H);
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      const P = (u, v) => [(ox + u * scale).toFixed(1), (oy + v * scale).toFixed(1)];
      let path = '';
      for (const ring of this.grid.outline) {
        for (let k = 0; k < ring.length; k += 2) path += (k ? 'L' : 'M') + P(ring[k], ring[k + 1]).join(',');
        path += 'Z';
      }
      let html = `<defs><clipPath id="clip-${this._id || (this._id = Math.random().toString(36).slice(2))}"><path d="${path}" clip-rule="evenodd"/></clipPath></defs>`;
      html += `<path class="outline" d="${path}" fill="none"/>`;

      const st = this.state;
      if (st && Number.isFinite(st.ela) && root.d3 && st.mode !== 'dhdt') {
        const cont = d3.contours().size([nx, ny]).thresholds([st.ela]).smooth(true)(Array.from(this.topo, (v, i) => this.visible[i] ? v : -9999));
        let d = '';
        cont[0].coordinates.forEach(poly => poly.forEach(ring => {
          ring.forEach((pt, k) => { d += (k ? 'L' : 'M') + P(pt[0], pt[1]).join(','); });
        }));
        if (d) html += `<path class="ela-line" d="${d}" clip-path="url(#clip-${this._id})"/>`;
      }

      // Scale bar
      const mpp = this.grid.dx / scale;                     // metres per screen px
      const target = W * 0.22 * mpp;
      const nice = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000].reduce((b, v) => (v <= target ? v : b), 100);
      const L = nice / mpp;
      const sx = 14, sy = H - 18;
      html += `<g class="scalebar"><rect x="${sx - 6}" y="${sy - 18}" width="${L + 12 + 4}" height="28" rx="6"/>`
        + `<line x1="${sx}" x2="${sx + L}" y1="${sy}" y2="${sy}"/><line x1="${sx}" x2="${sx}" y1="${sy - 4}" y2="${sy + 4}"/><line x1="${sx + L}" x2="${sx + L}" y1="${sy - 4}" y2="${sy + 4}"/>`
        + `<text x="${sx + L / 2}" y="${sy - 6}">${nice >= 1000 ? nice / 1000 + ' km' : nice + ' m'}</text></g>`;
      html += `<g class="north" transform="translate(${W - 22},26)"><circle r="13"/><path d="M0,-8 L4,4 L0,1.5 L-4,4 Z"/><text y="-16">N</text></g>`;
      if (st && st.label) html += `<g class="map-year"><text x="${W - 14}" y="${H - 14}">${st.label}</text></g>`;
      svg.innerHTML = html;
    }

    hover(e) {
      if (!this.view || !this.grid) return;
      const r = this.canvas.getBoundingClientRect();
      const u = (e.clientX - r.left - this.view.ox) / this.view.scale;
      const v = (e.clientY - r.top - this.view.oy) / this.view.scale;
      const x = Math.floor(u), y = Math.floor(v);
      const { nx, ny } = this.grid;
      if (x < 0 || y < 0 || x >= nx || y >= ny) { this.tip.style.opacity = 0; return; }
      const i = y * nx + x;
      const z = this.topo[i];
      let txt = `<b>${z.toLocaleString()} m</b>`;
      const st = this.state;
      if (this.mask[i]) {
        if (st && st.mode === 'dhdt') {
          const v = this.dhdt[i];
          txt += `<br>Observed dh/dt: ${Number.isFinite(v) ? v.toFixed(2) + ' m a⁻¹' : 'n/a'}`;
        } else if (this.visible && this.visible[i]) {
          const b = this.binOf[i];
          if (st && st.mb && Number.isFinite(st.mb[b])) txt += `<br>Balance: ${st.mb[b] >= 0 ? '+' : ''}${st.mb[b].toFixed(2)} m w.e.`;
          else txt += '<br>Ice';
        } else txt += '<br>Ice lost since 2000';
      } else txt += '<br>Outside the RGI outline';
      this.tip.innerHTML = txt;
      const px = e.clientX - r.left, py = e.clientY - r.top;
      this.tip.style.left = Math.min(px + 14, this.view.W - 150) + 'px';
      this.tip.style.top = (py + 14) + 'px';
      this.tip.style.opacity = 1;
    }
  }

  root.GlacierMap = GlacierMap;
  root.MapColors = { divColor, DIV_LIGHT };
})(typeof window !== 'undefined' ? window : globalThis);
