"""Build the static data files for GO Glacier Lab.

Source data are read from the Glacier-attribution project (SRC below); output goes to
glacier-lab/data/. For every glacier in SRC/glaciers.csv this writes data/glaciers/<RGIId>.json with

  meta       RGI 6 attributes, display name, country, region
  geometry   elevation bins from data/geometry/<Name>_<RGIId>_geometry.csv (OGGM elevation
             bands, Farinotti et al. 2019 consensus thickness), lowest bin first
  era5       monthly ERA5 2 m temperature (lapse-rate adjusted to the glacier Zmed, 6.5 K/km)
             and total precipitation (mm per month) at the nearest ERA5 cell, 1940-2025.
             Same method as scripts/get_glacier_reanalysis.m (OGGM flattened ERA5).
  hugonnet   Hugonnet et al. (2021) specific mass-balance rates (m w.e. a-1) and errors
             for 2000-2010, 2010-2020 and 2000-2020
  wgms       WGMS glaciological annual / winter / summer balances (m w.e.) from mb_data/
  grid       OGGM glacier-directory grid: DEM (int16 m), RGI glacier mask, Hugonnet dh/dt
             (int16 cm a-1), base64 encoded, plus the RGI 6 outline in pixel coordinates

and data/glaciers.json (an index for the glacier picker), plus one example projection
forcing file, example_forcing.csv, showing students the upload format: Hintereisferner,
CMIP6 MIROC6 r1i1p1f1 SSP2-4.5 at the nearest grid cell, bias-corrected to ERA5 at Zmed over
1995-2014 (monthly temperature offsets and precipitation ratios), 2015-2100.

Run with the 'go' conda environment:

    /opt/miniconda3/envs/go/bin/python tools/build_data.py
"""

import base64
import io
import json
import struct
import tarfile
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr

SITE = Path(__file__).resolve().parents[1]
ROOT = SITE.parent / 'Glacier-attribution'      # source data (SRC)
OUT = SITE / 'data'
LAPSE = 6.5          # K per km, as get_glacier_reanalysis
G = 9.80665
ERA5_VERSION = 'v2026.01.14'
BC_PERIOD = (1995, 2014)

DISPLAY = {
    'hintereisferner': 'Hintereisferner', 'saintsorlin': 'Saint-Sorlin', 'storbreen': 'Storbreen',
    'storglaciaren': 'Storglaciären', 'kesselwandferner': 'Kesselwandferner',
    'tuyuksuyskiy': 'Tsentralniy Tuyuksuyskiy', 'djankuat': 'Djankuat', 'silvretta': 'Silvretta',
    'vernagtferner': 'Vernagtferner', 'hellstugubreen': 'Hellstugubreen', 'gietro': 'Giétro',
    'engabreen': 'Engabreen', 'jamtalferner': 'Jamtalferner', 'basodino': 'Basòdino',
    'ciardoney': 'Ciardoney', 'allalin': 'Allalin', 'argentiere': 'Argentière', 'wolverine': 'Wolverine',
    'gulkana': 'Gulkana', 'columbia2057': 'Columbia (2057)', 'easton': 'Easton', 'lemoncreek': 'Lemon Creek',
    'rainbow': 'Rainbow', 'southcascade': 'South Cascade', 'helm': 'Helm', 'peyto': 'Peyto', 'place': 'Place',
    'white': 'White', 'bruarjokull': 'Brúarjökull', 'eyjabakkajokull': 'Eyjabakkajökull',
    'hofsjokull_e': 'Hofsjökull E', 'hofsjokull_n': 'Hofsjökull N', 'hofsjokull_sw': 'Hofsjökull SW',
    'tungnaarjokull': 'Tungnaárjökull', 'austre_broggerbreen': 'Austre Brøggerbreen',
    'midtre_lovenbreen': 'Midtre Lovénbreen', 'alfotbreen': 'Ålfotbreen', 'grasubreen': 'Gråsubreen',
    'langfjordjokelen': 'Langfjordjøkelen', 'nigardsbreen': 'Nigardsbreen', 'rembesdalskaka': 'Rembesdalskåka',
    'marmaglaciaren': 'Mårmaglaciären', 'rabots': 'Rabots glaciär', 'riukojietna': 'Riukojietna',
    'pasterze': 'Pasterze', 'gries': 'Gries', 'maladeta': 'Maladeta', 'careser': 'Careser',
    'garabashi': 'Garabashi', 'leviy_aktru': 'Leviy Aktru', 'abramov': 'Abramov', 'golubin': 'Golubin',
    'kara_batkak': 'Kara-Batkak', 'urumqi_e': 'Urumqi No. 1 (east branch)', 'zongo': 'Zongo',
    'echaurren_norte': 'Echaurren Norte', 'meighen': 'Meighen Ice Cap',
}

COUNTRY = {
    'AT': 'Austria', 'FR': 'France', 'NO': 'Norway', 'SE': 'Sweden', 'KZ': 'Kazakhstan', 'RU': 'Russia',
    'CH': 'Switzerland', 'IT': 'Italy', 'US': 'United States', 'CA': 'Canada', 'IS': 'Iceland',
    'SJ': 'Svalbard (Norway)', 'ES': 'Spain', 'KG': 'Kyrgyzstan', 'CN': 'China', 'BO': 'Bolivia',
    'CL': 'Chile', 'GE': 'Georgia',
}

REGION = {
    1: 'Alaska', 2: 'Western Canada & US', 3: 'Arctic Canada North', 4: 'Arctic Canada South',
    5: 'Greenland Periphery', 6: 'Iceland', 7: 'Svalbard & Jan Mayen', 8: 'Scandinavia',
    9: 'Russian Arctic', 10: 'North Asia', 11: 'Central Europe', 12: 'Caucasus & Middle East',
    13: 'Central Asia', 14: 'South Asia West', 15: 'South Asia East', 16: 'Low Latitudes',
    17: 'Southern Andes', 18: 'New Zealand', 19: 'Antarctic & Subantarctic',
}

GCMS = [('MIROC6', 'r1i1p1f1')]
EXAMPLE_GLACIER = 'RGI60-11.00897'


def b64(arr):
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode('ascii')


def read_shp_polygons(shp_bytes):
    """Rings (lists of (x, y)) of every polygon record in an ESRI shapefile (type 5)."""
    rings = []
    pos = 100
    while pos + 8 <= len(shp_bytes):
        _, length = struct.unpack('>ii', shp_bytes[pos:pos + 8])
        content = shp_bytes[pos + 8:pos + 8 + 2 * length]
        pos += 8 + 2 * length
        (stype,) = struct.unpack('<i', content[:4])
        if stype not in (5, 15, 25):
            continue
        nparts, npoints = struct.unpack('<ii', content[36:44])
        parts = list(struct.unpack('<%di' % nparts, content[44:44 + 4 * nparts]))
        pts = np.frombuffer(content[44 + 4 * nparts:44 + 4 * nparts + 16 * npoints], dtype='<f8').reshape(-1, 2)
        parts.append(npoints)
        for i in range(nparts):
            rings.append(pts[parts[i]:parts[i + 1]])
    return rings


def douglas_peucker(pts, tol):
    if len(pts) < 4:
        return pts
    keep = np.zeros(len(pts), bool)
    keep[[0, -1]] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        a, b = pts[i], pts[j]
        seg = b - a
        n = np.hypot(*seg)
        sub = pts[i + 1:j]
        if n == 0:
            d = np.hypot(*(sub - a).T)
        else:
            d = np.abs(seg[0] * (sub[:, 1] - a[1]) - seg[1] * (sub[:, 0] - a[0])) / n
        k = int(np.argmax(d))
        if d[k] > tol:
            keep[i + 1 + k] = True
            stack += [(i, i + 1 + k), (i + 1 + k, j)]
    return pts[keep]


def read_wgms(path):
    if not isinstance(path, str) or not (ROOT / path).exists():
        return None, None
    df = pd.read_csv(ROOT / path, comment='#')
    country = df['country'].dropna().iloc[0] if 'country' in df and len(df) else None
    df = df[['year', 'winter_balance', 'summer_balance', 'annual_balance']].dropna(subset=['annual_balance'])
    df = df.groupby('year', as_index=False).first().sort_values('year')

    def col(c):
        return [None if pd.isna(v) else round(float(v), 3) for v in df[c]]
    return {'year': df['year'].astype(int).tolist(), 'annual': col('annual_balance'),
            'winter': col('winter_balance'), 'summer': col('summer_balance')}, country


def nearest_cmip_cell(ds, lat, lon):
    lons = ds['lon'].values
    lats = ds['lat'].values
    j = int(np.argmin(np.abs(lats - lat)))
    dl = (lons - lon % 360 + 180) % 360 - 180
    i = int(np.argmin(np.abs(dl)))
    return j, i


def open_cmip(model, member, exp, var):
    d = ROOT / 'data' / 'cmip6' / model / member / exp
    files = sorted(d.glob(f'{var}_Amon_{model}_{exp}_{member}_*.nc'))
    coder = xr.coders.CFDatetimeCoder(use_cftime=True)
    return [xr.open_dataset(f, decode_times=coder) for f in files]


def index_row(rid, name, meta, wgms, hugonnet):
    return {'rgiid': rid, 'name': name, 'country': meta['country'], 'region': meta['region'],
            'lat': meta['lat'], 'lon': meta['lon'], 'area_km2': meta['area_km2'], 'zmin': meta['zmin'],
            'zmax': meta['zmax'], 'has_wgms': wgms is not None,
            'hugonnet': hugonnet.get('2000-2020', {}).get('rate')}


def print_row(name, rid, nx, ny, geometry, z_cell, hugonnet):
    print(f'  {name:28s} {rid}  {nx}x{ny} px, {len(geometry["z"])} bins, ERA5 cell {z_cell:.0f} m, '
          f'Hugonnet {hugonnet.get("2000-2020", {}).get("rate")}')


def main():
    (OUT / 'glaciers').mkdir(parents=True, exist_ok=True)

    cfg = pd.read_csv(ROOT / 'glaciers.csv', comment='#')
    rgi = pd.read_csv(ROOT / 'data' / 'rgi' / 'rgi62_stats.csv', dtype={'RGIId': str, 'BgnDate': str, 'O1Region': str},
                      usecols=['RGIId', 'BgnDate', 'CenLon', 'CenLat', 'O1Region', 'Area', 'Zmin', 'Zmax', 'Zmed',
                               'Slope', 'Aspect', 'Lmax', 'Name', 'TerminusType'])
    rgi = rgi[rgi.RGIId.isin(cfg.rgiid)].set_index('RGIId')

    print('Reading Hugonnet et al. (2021) ...')
    hug = pd.read_csv(ROOT / 'data' / 'hugonnet' / 'hugonnet_2021_ds_rgi60_pergla_rates_10_20_worldwide.csv')
    hug = hug[hug.rgiid.isin(cfg.rgiid)]

    print('Reading ERA5 ...')
    era5_dir = ROOT / 'data' / 'era5'
    inv = xr.open_dataset(era5_dir / f'era5_glacier_invariant_flat_{ERA5_VERSION}.nc')
    t2m = xr.open_dataset(era5_dir / f'era5_t2m_global_monthly_1940_2025_flat_glaciers_{ERA5_VERSION}.nc')
    tp = xr.open_dataset(era5_dir / f'era5_tp_global_monthly_1940_2025_flat_glaciers_{ERA5_VERSION}.nc')
    plat = inv.latitude.values
    plon = inv.longitude.values
    months = pd.DatetimeIndex(t2m.time.values).to_period('M')
    assert (months == pd.DatetimeIndex(tp.time.values).to_period('M')).all()
    days_in_month = np.array([m.days_in_month for m in months])

    print('Opening CMIP6 ...')
    cmip = {}
    for model, member in GCMS:
        cmip[model] = {var: (open_cmip(model, member, 'historical', var), open_cmip(model, member, 'ssp245', var))
                       for var in ('tas', 'pr')}

    index = []
    for _, c in cfg.iterrows():
        rid = c.rgiid
        r = rgi.loc[rid]
        lat, lon, zmed = float(r.CenLat), float(r.CenLon), float(r.Zmed)

        # --- geometry (lowest bin first)
        gfile = next((ROOT / 'data' / 'geometry').glob(f'*_{rid}_geometry.csv'), None)
        oggm = ROOT / 'data' / 'oggm' / rid / rid
        if gfile is None or not (oggm / 'gridded_data.nc').exists():
            print(f'  skip {rid}: no geometry or OGGM directory')
            continue
        geo = pd.read_csv(gfile).sort_values('elevation')
        geometry = {
            'z': geo.elevation.round(3).tolist(),
            'a': geo.area.round(2).tolist(),
            'h': geo.thickness.round(4).tolist(),
            'dx': geo.dx.round(1).tolist(),
            'w': geo.width.round(1).tolist(),
        }
        V0 = float((geo.area * geo.thickness).sum())

        # --- ERA5 (as get_glacier_reanalysis.m)
        dlon = (plon - lon % 360 + 180) % 360 - 180
        i = int(np.argmin((plat - lat) ** 2 + (dlon * np.cos(np.deg2rad(lat))) ** 2))
        z_cell = float(inv.z.values[i]) / G
        dT = -LAPSE / 1000 * (zmed - z_cell)
        t_c = t2m.t2m.values[:, i].astype(float) - 273.15 + dT
        p_mm = tp.tp.values[:, i].astype(float) * days_in_month * 1000
        era5 = {
            'start': str(months[0]), 'z_ref': zmed,
            'cell_lat': round(float(plat[i]), 3), 'cell_lon': round(float((plon[i] + 180) % 360 - 180), 3),
            'cell_z': round(z_cell, 1), 'shift_K': round(dT, 3),
            't': np.round(t_c, 2).tolist(), 'p': np.round(p_mm, 1).tolist(),
        }

        # --- Hugonnet
        h = hug[hug.rgiid == rid].set_index('period')
        hugonnet = {}
        for key, per in (('2000-2010', '2000-01-01_2010-01-01'), ('2010-2020', '2010-01-01_2020-01-01'),
                         ('2000-2020', '2000-01-01_2020-01-01')):
            if per in h.index:
                hugonnet[key] = {'rate': round(float(h.loc[per, 'dmdtda']), 4),
                                 'err': round(float(h.loc[per, 'err_dmdtda']), 4)}
        hug_area = float(h['area'].iloc[0]) if len(h) else None
        if '2000-2020' not in hugonnet:
            # Hugonnet's RGI 6 table has no region 12 (Caucasus) rows; nothing to calibrate against
            print(f'  skip {rid}: no Hugonnet et al. (2021) rate')
            continue

        # --- WGMS
        wgms, ccode = read_wgms(c.mb_csv)

        # --- grid, outline
        ds = xr.open_dataset(oggm / 'gridded_data.nc')
        grid_json = json.loads((oggm / 'glacier_grid.json').read_text())
        x0, y0 = grid_json['x0y0']
        dxg, dyg = grid_json['dxdy']
        ny, nx = ds.topo.shape
        topo = np.round(ds.topo.values).astype('<i2')
        mask = ds.glacier_mask.values.astype('u1')
        dhdt = ds.hugonnet_dhdt.values if 'hugonnet_dhdt' in ds else np.full((ny, nx), np.nan)
        dhdt_i = np.where(np.isfinite(dhdt), np.round(dhdt * 100), -32768).astype('<i2')
        with tarfile.open(oggm / 'outlines.tar.gz') as tf:
            shp = tf.extractfile('outlines.shp').read()
        rings = []
        for ring in read_shp_polygons(shp):
            u = (ring[:, 0] - x0) / dxg + 0.5
            v = (ring[:, 1] - y0) / dyg + 0.5
            pts = douglas_peucker(np.column_stack([u, v]), 0.15)
            rings.append(np.round(pts, 2).ravel().tolist())
        grid = {'nx': nx, 'ny': ny, 'dx': abs(dxg), 'proj': grid_json['proj'],
                'topo': b64(topo), 'mask': b64(mask), 'dhdt': b64(dhdt_i), 'outline': rings}

        name = DISPLAY.get(c.glacier, r.Name if isinstance(r.Name, str) else rid)
        o1 = int(r.O1Region)
        bgn = str(r.BgnDate)
        meta = {
            'rgiid': rid, 'key': c.glacier, 'name': name, 'rgi_name': r.Name if isinstance(r.Name, str) else '',
            'country': COUNTRY.get(ccode, ccode or ''), 'region': REGION.get(o1, str(o1)), 'o1': o1,
            'lat': lat, 'lon': lon, 'area_km2': float(r.Area), 'zmin': float(r.Zmin), 'zmax': float(r.Zmax),
            'zmed': zmed, 'slope': float(r.Slope), 'aspect': float(r.Aspect), 'lmax': float(r.Lmax),
            'terminus': r.TerminusType, 'rgi_year': int(bgn[:4]) if bgn[:4].isdigit() and bgn[:4] != '-999' else None,
            'volume_km3': round(V0 / 1e9, 4), 'hugonnet_area_km2': hug_area / 1e6 if hug_area else None,
        }

        rec = {'meta': meta, 'geometry': geometry, 'era5': era5, 'hugonnet': hugonnet, 'wgms': wgms, 'grid': grid}
        (OUT / 'glaciers' / f'{rid}.json').write_text(json.dumps(rec, separators=(',', ':'), allow_nan=False))

        # --- example scenarios: CMIP6 SSP2-4.5 bias-corrected to ERA5 at Zmed
        if rid != EXAMPLE_GLACIER:
            index.append(index_row(rid, name, meta, wgms, hugonnet))
            print_row(name, rid, nx, ny, geometry, z_cell, hugonnet)
            continue
        bc = (months.year >= BC_PERIOD[0]) & (months.year <= BC_PERIOD[1])
        era_t_clim = np.array([t_c[bc & (months.month == m)].mean() for m in range(1, 13)])
        era_p_clim = np.array([p_mm[bc & (months.month == m)].mean() for m in range(1, 13)])
        for model, member in GCMS:
            series = {}
            for var in ('tas', 'pr'):
                hist, ssp = cmip[model][var]
                j, ii = nearest_cmip_cell(hist[0], lat, lon)
                vals, mons = [], []
                for d in hist + ssp:
                    v = d[var].isel(lat=j, lon=ii).values.astype(float)
                    tt = d['time'].values
                    vals.append(v)
                    mons.append(np.array([(t.year, t.month) for t in tt]))
                v = np.concatenate(vals)
                ym = np.concatenate(mons)
                series[var] = (v, ym)
                cell = (float(hist[0].lat[j]), float((hist[0].lon[ii] + 180) % 360 - 180))
            v_t, ym = series['tas']
            v_p, ym_p = series['pr']
            assert (ym == ym_p).all()
            yrs, mos = ym[:, 0], ym[:, 1]
            dim = np.array([pd.Period(f'{y}-{m:02d}').days_in_month for y, m in ym])
            t_g = v_t - 273.15
            p_g = v_p * 86400 * dim
            gb = (yrs >= BC_PERIOD[0]) & (yrs <= BC_PERIOD[1])
            dt_m = np.array([era_t_clim[m - 1] - t_g[gb & (mos == m)].mean() for m in range(1, 13)])
            pr_m = np.array([era_p_clim[m - 1] / max(p_g[gb & (mos == m)].mean(), 1e-6) for m in range(1, 13)])
            pr_m = np.clip(pr_m, 0.1, 10)
            fut = yrs >= 2015
            t_bc = t_g[fut] + dt_m[mos[fut] - 1]
            p_bc = p_g[fut] * pr_m[mos[fut] - 1]
            lines = [
                '# GO Glacier Lab - monthly climate forcing',
                f'# Glacier: {name} ({rid}); temperatures are at the glacier median elevation, {zmed:.0f} m',
                f'# Source: CMIP6 {model} {member}, SSP2-4.5, nearest grid cell ({cell[0]:.2f}, {cell[1]:.2f})',
                f'# Bias-corrected to ERA5 over {BC_PERIOD[0]}-{BC_PERIOD[1]}: monthly temperature offsets and precipitation ratios',
                '# temperature_C: monthly mean 2 m air temperature (deg C)',
                '# precipitation_mm: monthly total precipitation (mm water equivalent)',
                'year,month,temperature_C,precipitation_mm',
            ]
            lines += [f'{y},{m},{t:.2f},{p:.1f}' for y, m, t, p in zip(yrs[fut], mos[fut], t_bc, p_bc)]
            (SITE / 'example_forcing.csv').write_text('\n'.join(lines) + '\n')
        index.append(index_row(rid, name, meta, wgms, hugonnet))
        print_row(name, rid, nx, ny, geometry, z_cell, hugonnet)

    index.sort(key=lambda g: g['name'])
    (OUT / 'glaciers.json').write_text(json.dumps(index, separators=(',', ':'), ensure_ascii=False))
    print(f'Wrote {len(index)} glaciers to {OUT}')


if __name__ == '__main__':
    main()
