"""Checks where each Webb image of tools/webb/images.csv falls on the sky, against star and galaxy catalogues.

  python tools/webb_check.py FOLDER OUT.json [IMAGE ...]     FOLDER holds the downloaded <image>.jpg files

ESA/Webb publishes each image's astrometry with it (a reference pixel and its sky position, the scale and
the rotation; tools/webb/images.csv). For every image this finds the compact sources in the picture, turns
them into sky positions with that astrometry and compares them with each catalogue that covers the field:
Gaia DR3 (moved to the year Webb observed) and the Hubble Source Catalog, and where those do not settle it
Pan-STARRS DR2 and 2MASS. The offset is where the differences pile up; `score` says how far that pile stands above
chance (in standard deviations of the pile's surroundings). From the pairs there it fits the shift, turn and stretch
that would put the picture right. Nothing is changed here: build_webb_data.py reads the measurements kept in
tools/webb/measured.json.

Needs pyvips (with its bundled libvips), numpy and scipy, and the internet.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import rubin_wcs  # noqa: E402

IMAGES_FILE = ROOT / 'tools' / 'webb' / 'images.csv'
WORK_SCALE = 0.10    # arcseconds per pixel the sources are looked for at (coarser images are used as they are)
REACH = 15.0         # arcseconds: the largest offset looked for
EPOCH = 2024.0       # Webb's images were taken 2022-2026; Gaia's stars are moved to this year
PAIR = 0.45          # arcseconds: how close a pair must be to the common offset


def rows() -> list[dict]:
    return list(csv.DictReader(IMAGES_FILE.open(encoding='utf-8')))


def published_wcs(row: dict, size: tuple[int, int] | None = None) -> rubin_wcs.ImageWcs:
    """The astrometry ESA/Webb publishes, for a copy `size` pixels large (the size it is given for, if None)."""
    k = size[0] / int(row['width']) if size else 1.0
    if size and abs(size[1] - k * int(row['height'])) > 1.5:
        raise SystemExit(f'{row["image"]}: the file is {size[0]} x {size[1]} px, not the shape of {row["width"]} x {row["height"]}')
    return rubin_wcs.ImageWcs(ra=float(row['ra']), dec=float(row['dec']), x=float(row['x']) * k, y=float(row['y']) * k,
                              scale=float(row['scale_arcsec']) / 3600 / k, north_left=float(row['north_left']))


# ---- the picture ----

def picture_size(path: Path) -> tuple[int, int]:
    import pyvips
    im = pyvips.Image.new_from_file(str(path))
    return im.width, im.height


def sources(path: Path, scale_arcsec: float) -> np.ndarray:
    """Compact sources as rows of (x, y, strength) in full-size pixels, strongest first."""
    import pyvips
    im = pyvips.Image.new_from_file(str(path), access='sequential')
    k = max(1, int(WORK_SCALE / scale_arcsec))
    if im.bands > 3:
        im = im[:3]
    if k > 1:
        im = im.shrink(k, k)
    im = im.bandmean().cast('uchar')
    a = np.ndarray(buffer=im.write_to_memory(), dtype=np.uint8, shape=(im.height, im.width)).astype(np.float32)
    px = scale_arcsec * k  # arcseconds per pixel of `a`
    core = max(0.8, 0.10 / px)
    band = ndimage.gaussian_filter(a, core) - ndimage.gaussian_filter(a, max(2.5, 0.45 / px))
    peak = ndimage.maximum_filter(band, size=max(3, int(round(0.5 / px)) | 1))
    noise = 1.4826 * np.median(np.abs(band - np.median(band))) or 0.5
    ys, xs = np.nonzero((band == peak) & (band > max(5 * noise, 2.0)))
    edge = max(3, int(0.4 / px))
    inside = (xs >= edge) & (ys >= edge) & (xs < a.shape[1] - edge) & (ys < a.shape[0] - edge)
    xs, ys = xs[inside], ys[inside]
    # Strength: the light in a wider spot, so a bright saturated star (flat 255) outranks a sharp faint one.
    wide = ndimage.gaussian_filter(a, max(1.5, 0.35 / px)) - ndimage.gaussian_filter(a, max(5.0, 1.6 / px))
    strength = wide[ys, xs] + band[ys, xs]
    order = np.argsort(-strength)
    xs, ys, strength = xs[order], ys[order], strength[order]
    # centroid in a small box
    r = max(1, int(round(0.15 / px)))
    fx, fy = np.empty(len(xs)), np.empty(len(xs))
    for i, (x, y) in enumerate(zip(xs, ys)):
        box = band[y - r:y + r + 1, x - r:x + r + 1].clip(0)
        s = box.sum() or 1
        yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
        fx[i], fy[i] = x + (box * xx).sum() / s, y + (box * yy).sum() / s
    return np.column_stack([(fx + 0.5) * k, (fy + 0.5) * k, strength])


# ---- catalogues: each answers rows of (ra, dec, brightness order: smaller is brighter) ----

def fetch(url: str, data: dict | None = None, timeout: int = 120) -> str:
    body = urllib.parse.urlencode(data).encode() if data else None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=body, headers={'User-Agent': 'samaa.selpha.com position check'}), timeout=timeout) as r:
                return r.read().decode('utf-8', 'replace')
        except Exception as err:  # noqa: BLE001
            last = err
            if getattr(err, 'code', 0) in (400, 404):
                break
            time.sleep(8 * (attempt + 1))
    raise RuntimeError(str(last))


def table(text: str) -> list[list[str]]:
    lines = [l for l in csv.reader(io.StringIO(text)) if l]
    return lines[1:]


def numbers(lines: list[list[str]], n: int) -> np.ndarray:
    out = []
    for l in lines:
        try:
            out.append([float(v) if v not in ('', 'null') else math.nan for v in l[:n]])
        except ValueError:
            continue
    return np.array(out, float).reshape(-1, n)


def gaia(ra, dec, radius):
    q = (f"SELECT TOP 40000 ra, dec, phot_g_mean_mag, pmra, pmdec FROM gaiadr3.gaia_source WHERE "
         f"1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.6f},{dec:.6f},{radius:.5f})) ORDER BY phot_g_mean_mag")
    t = numbers(table(fetch('https://gea.esac.esa.int/tap-server/tap/sync',
                            {'REQUEST': 'doQuery', 'LANG': 'ADQL', 'FORMAT': 'csv', 'QUERY': q})), 5)
    if not len(t):
        return t[:, :3]
    pm = np.nan_to_num(t[:, 3:5])
    t[:, 0] += pm[:, 0] * (EPOCH - 2016.0) / 3.6e6 / np.cos(np.radians(t[:, 1]))
    t[:, 1] += pm[:, 1] * (EPOCH - 2016.0) / 3.6e6
    return t[:, :3]


def twomass(ra, dec, radius):
    q = (f"SELECT ra, dec, k_m FROM fp_psc WHERE CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.6f},{dec:.6f},{radius:.5f}))=1 ORDER BY k_m")
    return numbers(table(fetch('https://irsa.ipac.caltech.edu/TAP/sync', {'QUERY': q, 'FORMAT': 'csv'})), 3)


def panstarrs(ra, dec, radius):
    if dec < -30:
        return np.empty((0, 3))
    t = numbers(table(fetch('https://catalogs.mast.stsci.edu/api/v0.1/panstarrs/dr2/mean.csv?' + urllib.parse.urlencode(
        {'ra': f'{ra:.6f}', 'dec': f'{dec:.6f}', 'radius': f'{min(radius, 0.3):.5f}', 'nDetections.gte': 3, 'pagesize': 30000,
         'columns': '[raMean,decMean,iMeanPSFMag]'}))), 3)
    t[t[:, 2] < 0, 2] = 99
    return t[np.argsort(t[:, 2])]


def hubble(ra, dec, radius):
    text = fetch('https://catalogs.mast.stsci.edu/api/v0.1/hsc/v3/summary/magaper2.csv?' + urllib.parse.urlencode(
        {'ra': f'{ra:.6f}', 'dec': f'{dec:.6f}', 'radius': f'{min(radius, 0.08):.5f}', 'numimages.gte': 1, 'pagesize': 30000,
         'columns': '[MatchRA,MatchDec,NumImages]'}))
    t = numbers(table(text), 3)
    if len(t):
        t[:, 2] = -t[:, 2]
    return t


CATALOGUES = {'Gaia DR3': gaia, 'Hubble Source Catalog': hubble, 'Pan-STARRS DR2': panstarrs, '2MASS': twomass}
ENOUGH = 20  # a score this high settles it: the later (slower) catalogues are not asked


# ---- comparison ----

def plane(ra, dec, ra0, dec0):
    a, d, a0, d0 = np.radians(ra), np.radians(dec), math.radians(ra0), math.radians(dec0)
    cosc = np.sin(d0) * np.sin(d) + np.cos(d0) * np.cos(d) * np.cos(a - a0)
    xi = np.cos(d) * np.sin(a - a0) / cosc
    eta = (np.cos(d0) * np.sin(d) - np.sin(d0) * np.cos(d) * np.cos(a - a0)) / cosc
    return np.degrees(np.column_stack([xi, eta])) * 3600


def image_plane(w: rubin_wcs.ImageWcs, xy: np.ndarray) -> np.ndarray:
    """(east, north) in arcseconds from the reference position, for pixels (x, y)."""
    t = math.radians(w.north_left)
    u, v = (xy[:, 0] - w.x) * w.scale * 3600, (w.y - xy[:, 1]) * w.scale * 3600
    return np.column_stack([-math.cos(t) * u - math.sin(t) * v, -math.sin(t) * u + math.cos(t) * v])


def compare(found: np.ndarray, known: np.ndarray, box) -> dict | None:
    """found, known: positions (east, north) in arcseconds, best first. box tests which are in the picture."""
    known = known[box(known, REACH)]
    here = known[box(known, 0)]
    if len(here) < 3 or len(found) < 3:
        return None
    best = None
    # The brightest sources of the picture and of the catalogue need not be the same: try several depths.
    for ratio in (0.7, 1.5, 4, 12):
        p = found[:max(12, int(len(here) * ratio))]
        tree = cKDTree(known)
        diffs = [known[near] - p[i] for i, near in enumerate(tree.query_ball_point(p, REACH)) if near]
        if not diffs:
            continue
        d = np.concatenate(diffs)
        step = 0.25
        n = int(2 * REACH / step)
        h, ex, ey = np.histogram2d(d[:, 0], d[:, 1], bins=n, range=[[-REACH, REACH]] * 2)
        s = ndimage.uniform_filter(h, 3, mode='constant') * 9
        yy, xx = np.meshgrid((ey[:-1] + ey[1:]) / 2, (ex[:-1] + ex[1:]) / 2)
        ring = np.hypot(xx, yy) < REACH - 0.5
        i, j = np.unravel_index(np.argmax(np.where(ring, s, -1)), s.shape)
        away = ring & (np.hypot(xx - xx[i, j], yy - yy[i, j]) > 1.5)
        mean, sd = s[away].mean(), max(s[away].std(), math.sqrt(max(s[away].mean(), 0.05)))
        score = (s[i, j] - mean) / sd
        if best is None or score > best['score']:
            best = {'score': float(score), 'at': np.array([xx[i, j], yy[i, j]]), 'p': p, 'chance': float(mean), 'peak': float(s[i, j])}
    if best is None:
        return None
    # Pairs around the pile, then the shift, turn and stretch that fit them (least squares, twice, dropping outliers).
    tree = cKDTree(known)
    shift = best['at']
    M, pairs = None, None
    for radius in (0.6, PAIR, PAIR):
        moved = best['p'] + shift if M is None else apply(M, best['p'])
        dist, idx = tree.query(moved, distance_upper_bound=radius)
        ok = np.isfinite(dist)
        if ok.sum() < 3:
            break
        a, b = best['p'][ok], known[idx[ok]]
        pairs = (a, b)
        shift = np.median(b - a, axis=0)
        M = similarity(a, b) if ok.sum() >= 6 and spread(a) > 5 else np.array([1, 0, *shift])
    if pairs is None:
        return {'score': round(best['score'], 1), 'pairs': 0}
    a, b = pairs
    rms = float(np.sqrt(np.median(((apply(M, a) - b) ** 2).sum(axis=1))))
    turn, stretch = math.degrees(math.atan2(M[1], M[0])), math.hypot(M[0], M[1])
    return {'score': round(best['score'], 1), 'pairs': int(len(a)), 'chance': round(best['chance'], 1), 'peak': round(best['peak'], 1),
            'east': round(float(shift[0]), 3), 'north': round(float(shift[1]), 3),
            'fit': {'east': round(float(M[2]), 4), 'north': round(float(M[3]), 4), 'turn': round(turn, 4), 'stretch': round(stretch, 6)},
            'rms': round(rms, 3), 'spread': round(spread(a), 1), 'known': int(len(here)), 'found': int(len(best['p']))}


def similarity(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """b = [c -s; s c] a + t: returns (c, s, tx, ty)."""
    A = np.zeros((2 * len(a), 4))
    A[0::2] = np.column_stack([a[:, 0], -a[:, 1], np.ones(len(a)), np.zeros(len(a))])
    A[1::2] = np.column_stack([a[:, 1], a[:, 0], np.zeros(len(a)), np.ones(len(a))])
    y = b.reshape(-1)
    keep = np.ones(len(y), bool)
    for _ in range(4):
        m = np.linalg.lstsq(A[keep], y[keep], rcond=None)[0]
        res = np.abs(A @ m - y).reshape(-1, 2).max(axis=1)
        good = res < max(3 * np.median(res), 0.05)
        keep = np.repeat(good, 2)
    return m


def apply(M: np.ndarray, p: np.ndarray) -> np.ndarray:
    return np.column_stack([M[0] * p[:, 0] - M[1] * p[:, 1] + M[2], M[1] * p[:, 0] + M[0] * p[:, 1] + M[3]])


def spread(a: np.ndarray) -> float:
    return float(np.sqrt(((a - a.mean(axis=0)) ** 2).sum(axis=1).mean()))


def check(row: dict, path: Path) -> dict:
    size = picture_size(path)
    w = published_wcs(row, size)
    src = sources(path, w.scale * 3600)
    out = {'image': row['image'], 'size': list(size), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'sources': len(src), 'catalogues': {}}
    pos = image_plane(w, src[:, :2])
    W, H = size
    cra, cdec = rubin_wcs.pixel_to_sky(w, W / 2, H / 2)
    radius = math.hypot(W, H) / 2 * w.scale + (REACH + 2) / 3600
    t = math.radians(w.north_left)

    def box(p, margin):
        # back from (east, north) to pixels
        u, v = -math.cos(t) * p[:, 0] - math.sin(t) * p[:, 1], -math.sin(t) * p[:, 0] + math.cos(t) * p[:, 1]
        s = w.scale * 3600
        x, y, m = w.x + u / s, w.y - v / s, margin / s
        return (x > -m) & (y > -m) & (x < W + m) & (y < H + m)

    for name, ask in CATALOGUES.items():
        if name in ('Pan-STARRS DR2', '2MASS') and any(c.get('score', 0) >= ENOUGH and c['pairs'] >= 8 for c in out['catalogues'].values()):
            continue
        try:
            t_ = time.time()
            known = ask(cra, cdec, radius)
            res = compare(pos, plane(known[:, 0], known[:, 1], w.ra, w.dec), box) if len(known) else None
            out['catalogues'][name] = res or {'known': int(len(known)), 'pairs': 0}
            out['catalogues'][name]['seconds'] = round(time.time() - t_, 1)
        except Exception as err:  # noqa: BLE001
            out['catalogues'][name] = {'error': str(err)[:160]}
    return out


def main(argv: list[str]) -> int:
    folder, out_file, only = Path(argv[1]), Path(argv[2]), set(argv[3:])
    results = {}
    for row in rows():
        if only and row['image'] not in only:
            continue
        path = folder / f'{row["image"]}.jpg'
        if not path.exists():
            print(f'{row["image"]}: no file', flush=True)
            continue
        r = check(row, path)
        results[row['image']] = r
        print(json.dumps(r), flush=True)
        out_file.write_text(json.dumps(results, indent=1))
    return 0


if __name__ == '__main__':
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    sys.exit(main(sys.argv))
