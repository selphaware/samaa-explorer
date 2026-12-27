"""Checks where each Webb image of tools/webb/images.csv falls on the sky, against star and galaxy catalogues.

  python tools/webb_check.py FOLDER OUT.json [IMAGE ...]     FOLDER holds the downloaded <image>.jpg files

ESA/Webb publishes each image's astrometry with it (a reference pixel and its sky position, the scale and
the rotation; tools/webb/images.csv). For every image this finds the compact sources in the picture, turns
them into sky positions with that astrometry and compares them with each catalogue that covers the field:
Gaia DR3 (moved to the year Webb observed) and the Hubble Source Catalog, and where those do not settle it
Pan-STARRS DR2 and 2MASS. The offset is where the differences pile up; `score` says how far that pile stands above
chance (in standard deviations of the pile's surroundings). From the pairs there it fits the shift, turn and stretch
that would put the picture right. The findings go to OUT.json; `python tools/webb_check.py keep OUT.json ...`
picks each image's best measurement and writes it to tools/webb/measured.json, which build_webb_data.py and
webb_tiles.py use.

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
from collections import Counter
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import rubin_wcs  # noqa: E402
from webb_tiles import MEASURED_FILE, published_wcs, rows  # noqa: E402

WORK_SCALE = 0.10    # arcseconds per pixel the sources are looked for at (coarser images are used as they are)
REACH = 15.0         # arcseconds: the largest offset looked for
EPOCH = 2024.0       # Webb's images were taken 2022-2026; Gaia's stars are moved to this year
MIN_SCORE, MIN_PAIRS, MAX_RMS = 15, 8, 0.25  # what a measurement needs to be kept
PAIR = 0.45          # arcseconds: how close a pair must be to the common offset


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

def fetch(url: str, data: dict | None = None, timeout: int = 60) -> str:
    body = urllib.parse.urlencode(data).encode() if data else None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=body, headers={'User-Agent': 'samaa.selpha.com position check'}), timeout=timeout) as r:
                return r.read().decode('utf-8', 'replace')
        except Exception as err:  # noqa: BLE001
            last = err
            if getattr(err, 'code', 0) in (400, 404):
                break
            time.sleep(10 * (attempt + 1))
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


def gaia_archive(query: str, columns: int) -> np.ndarray:
    return numbers(table(fetch('https://gea.esac.esa.int/tap-server/tap/sync',
                               {'REQUEST': 'doQuery', 'LANG': 'ADQL', 'FORMAT': 'csv', 'QUERY': query})), columns)


def gaia(ra, dec, radius):
    t = gaia_archive(f"SELECT TOP 40000 ra, dec, phot_g_mean_mag, pmra, pmdec FROM gaiadr3.gaia_source WHERE "
                     f"1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.6f},{dec:.6f},{radius:.5f})) ORDER BY phot_g_mean_mag", 5)
    if not len(t):
        return t[:, :3]
    pm = np.nan_to_num(t[:, 3:5])
    t[:, 0] += pm[:, 0] * (EPOCH - 2016.0) / 3.6e6 / np.cos(np.radians(t[:, 1]))
    t[:, 1] += pm[:, 1] * (EPOCH - 2016.0) / 3.6e6
    return t[:, :3]


def twomass(ra, dec, radius):
    """2MASS, from the copy in the Gaia archive (IRSA's own answers can take ten minutes)."""
    return gaia_archive(f"SELECT TOP 40000 ra, dec, ks_m FROM gaiadr1.tmass_original_valid WHERE "
                        f"1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.6f},{dec:.6f},{radius:.5f})) ORDER BY ks_m", 3)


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
failures = Counter()  # in a row, by catalogue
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
    return {'image': row['image'], 'size': list(size), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
            'catalogues': compare_picture(path, published_wcs(row, size))}


def compare_picture(path: Path, w: rubin_wcs.ImageWcs) -> dict:
    """What each catalogue says about a picture whose astrometry is supposed to be w: catalogue → its findings."""
    W, H = picture_size(path)
    src = sources(path, w.scale * 3600)
    pos = image_plane(w, src[:, :2])
    cra, cdec = rubin_wcs.pixel_to_sky(w, W / 2, H / 2)
    radius = math.hypot(W, H) / 2 * w.scale + (REACH + 2) / 3600
    t = math.radians(w.north_left)

    def box(p, margin):
        # back from (east, north) to pixels
        u, v = -math.cos(t) * p[:, 0] - math.sin(t) * p[:, 1], -math.sin(t) * p[:, 0] + math.cos(t) * p[:, 1]
        s = w.scale * 3600
        x, y, m = w.x + u / s, w.y - v / s, margin / s
        return (x > -m) & (y > -m) & (x < W + m) & (y < H + m)

    out = {}
    for name, ask in CATALOGUES.items():
        if failures[name] >= 3:
            out[name] = {'error': 'not asked: it failed three times running'}
            continue
        if name in ('Pan-STARRS DR2', '2MASS') and any(c.get('score', 0) >= ENOUGH and c['pairs'] >= 8 for c in out.values()):
            continue
        try:
            known = ask(cra, cdec, radius)
            failures[name] = 0
            res = compare(pos, plane(known[:, 0], known[:, 1], w.ra, w.dec), box) if len(known) else None
            out[name] = res or {'known': int(len(known)), 'pairs': 0}
        except Exception as err:  # noqa: BLE001
            failures[name] += 1
            out[name] = {'error': str(err)[:160]}
    return out


def keep(files: list[Path]) -> int:
    """Writes tools/webb/measured.json from the findings: for each image the catalogue that settles it best. An image
    no catalogue settles is left out and named, with why."""
    found = {}
    for f in files:
        found.update(json.loads(f.read_text()))
    done = {}
    for row in rows():
        r = found.get(row['image'])
        if not r:
            print(f'{row["image"]}: not checked')
            continue
        good = [(n, c) for n, c in r['catalogues'].items() if c.get('score', 0) >= MIN_SCORE and c.get('pairs', 0) >= MIN_PAIRS and c['rms'] <= MAX_RMS]
        if not good:
            print(f'{row["image"]}: unsettled: ' + '; '.join(f'{n}: {c.get("error") or (c.get("score"), c.get("pairs"), c.get("known"))}' for n, c in r['catalogues'].items()))
            continue
        # Gaia when it has the stars (its positions are the best); else the catalogue with the most pairs.
        name, c = max(good, key=lambda g: (g[0].startswith('Gaia') and g[1]['pairs'] >= 20, g[1]['pairs']))
        fit = c['fit']
        done[row['image']] = {'size': r['size'], 'sha256': r['sha256'], 'by': name, 'pairs': c['pairs'], 'score': c['score'], 'scatter': c['rms'],
                              'east': fit['east'], 'north': fit['north'], 'turn': fit['turn'], 'stretch': fit['stretch']}
    MEASURED_FILE.write_text(json.dumps({
        'tool': 'tools/webb_check.py', 'measured': time.strftime('%Y-%m-%d'),
        'images': done}, indent=1).replace('\n   ', ' ').replace('\n  }', ' }') + '\n')
    print(f'{len(done)} of {len(rows())} images settled')
    return 0


def main(argv: list[str]) -> int:
    if argv[1] == 'keep':
        return keep([Path(a) for a in argv[2:]])
    folder, out_file, only = Path(argv[1]), Path(argv[2]), set(argv[3:])
    results = {}
    for row in sorted(rows(), key=lambda r: argv[3:].index(r['image']) if r['image'] in only else 0):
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
