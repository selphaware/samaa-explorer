"""Checks where each Webb image of tools/webb/images.csv falls on the sky, against star and galaxy catalogues.

  python tools/webb_check.py FOLDER OUT.json [IMAGE ...]          FOLDER holds the downloaded <image>.jpg files
  python tools/webb_check.py search FOLDER OUT.json IMAGE [...]   when the published scale or rotation is wrong
  python tools/webb_check.py keep OUT.json [...]                  writes tools/webb/measured.json from the findings

ESA/Webb publishes each image's astrometry with it (a reference pixel and its sky position, the scale and
the rotation; tools/webb/images.csv). For every image this finds the compact sources in the picture, turns
them into sky positions with that astrometry and compares them with each catalogue that covers the field:
Gaia DR3 (moved to the year Webb observed) and the Hubble Source Catalog, and where those do not settle it
Pan-STARRS DR2 and 2MASS. The offset is where the differences pile up; `score` says how far that pile stands above
chance (in standard deviations of the pile's surroundings). From the pairs there it fits the shift, turn and stretch
that would put the picture right.

`search` starts from less: it takes only the rough centre and scale as given, and tries every way to lay pairs of the
picture's brightest sources on pairs of catalogue stars, for any rotation and a scale up to 30 % off.

`keep` picks each image's best measurement for tools/webb/measured.json, which build_webb_data.py and webb_tiles.py
use. An image needs a catalogue that settles it on its own, or two that agree, or one with a few matches that
leaves it within SMALL arcseconds of where it was. tools/webb/unsettled.csv lists the ones accepted without.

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
from webb_tiles import MEASURED_FILE, corrected, published_wcs, rows  # noqa: E402

UNSETTLED_FILE = ROOT / 'tools' / 'webb' / 'unsettled.csv'

WORK_SCALE = 0.10    # arcseconds per pixel the sources are looked for at (coarser images are used as they are)
REACH = 15.0         # arcseconds: the largest offset looked for
EPOCH = 2024.0       # Webb's images were taken 2022-2026; Gaia's stars are moved to this year
MIN_SCORE, MIN_PAIRS, MAX_RMS = 15, 8, 0.25  # what a measurement needs to be kept
SMALL = 0.6          # arcseconds: see `keep` above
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


def search(row: dict, path: Path, stretch: float = 1.3) -> dict:
    """The picture's place found from its rough centre and scale alone, then checked the way check() does, with the
    findings in the same form (relative to the published astrometry)."""
    size = picture_size(path)
    w = published_wcs(row, size)
    scale = w.scale * 3600
    src = sources(path, scale)[:1500]
    pos = image_plane(rubin_wcs.ImageWcs(w.ra, w.dec, w.x, w.y, w.scale, 0.0), src[:, :2])  # as if north were up
    radius = math.hypot(*size) / 2 * w.scale * 1.15
    cra, cdec = rubin_wcs.pixel_to_sky(w, size[0] / 2, size[1] / 2)
    best = None
    for name in ('Gaia DR3', '2MASS', 'Pan-STARRS DR2'):
        try:
            known = CATALOGUES[name](cra, cdec, radius)
        except Exception as err:  # noqa: BLE001
            print(f'  {row["image"]}, {name}: {err}')
            continue
        if len(known) < 8:
            continue
        q = plane(known[:, 0], known[:, 1], w.ra, w.dec)
        tree = cKDTree(q)
        few, bright = pos[:60], q[:120]
        z, c = few[:, 0] + 1j * few[:, 1], bright[:, 0] + 1j * bright[:, 1]
        apart = np.abs(c[None] - c[:, None])
        tries = []
        for i in range(len(z)):
            for k in range(i + 1, len(z)):
                d = abs(z[k] - z[i])
                if d >= 8:
                    u, v = np.nonzero((apart > d / stretch) & (apart < d * stretch))
                    tries.append(np.column_stack([np.full(len(u), i), np.full(len(u), k), u, v]))
        tries = np.concatenate(tries)
        if len(tries) > 4_000_000:
            tries = tries[np.random.default_rng(0).choice(len(tries), 4_000_000, replace=False)]
        i, k, u, v = tries.T
        m = (c[v] - c[u]) / (z[k] - z[i])
        shift = c[u] - m * z[i]
        hits = np.empty(len(m), int)
        for at in range(0, len(m), 50_000):
            p = m[at:at + 50_000, None] * z[None] + shift[at:at + 50_000, None]
            near, _ = tree.query(np.stack([p.real, p.imag], -1).reshape(-1, 2), distance_upper_bound=0.7, workers=-1)
            hits[at:at + 50_000] = np.isfinite(near).reshape(p.shape).sum(axis=1)
        found = []
        for h in np.argsort(-hits)[:400]:
            M = np.array([m[h].real, m[h].imag, shift[h].real, shift[h].imag])
            for reach in (1.0, 0.7, PAIR):
                near, idx = tree.query(apply(M, pos), distance_upper_bound=reach)
                ok = np.isfinite(near)
                if ok.sum() < 6:
                    break
                M = similarity(pos[ok], q[idx[ok]])
            found.append((int(ok.sum()), float(np.median(near[ok])) if ok.any() else 9.0, M))
        n, rms, M = max(found, key=lambda f: (f[0], -f[1]))
        elsewhere = max((f[0] for f in found if math.dist(f[2][2:], M[2:]) > 3 or math.dist(f[2][:2], M[:2]) > 0.05), default=0)
        print(f'  {row["image"]}, {name}: {n} stars fit at best, {elsewhere} the next best way', flush=True)
        if best is None or n / max(elsewhere, 1) > best[0]:
            best = (n / max(elsewhere, 1), M)
    found_file = {'image': row['image'], 'size': list(size), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'catalogues': {}}
    if best is None:
        return found_file
    c, si, east, north = best[1]
    turn, grow = math.degrees(math.atan2(si, c)) - w.north_left, math.hypot(c, si)
    for name, r in compare_picture(path, corrected(w, east, north, turn, grow)).items():
        if 'fit' in r:  # put the two corrections together
            fit = r['fit']
            r['fit'] = {'east': round(east + fit['east'], 4), 'north': round(north + fit['north'], 4),
                        'turn': round((turn + fit['turn'] + 180) % 360 - 180, 4), 'stretch': round(grow * fit['stretch'], 6)}
            r['east'], r['north'] = round(east + r['east'], 3), round(north + r['north'], 3)
        found_file['catalogues'][name] = r
    return found_file


def settle(catalogues: dict) -> tuple[str, dict, bool] | None:
    """(catalogue, findings, whether the turn and stretch are worth using), or None when nothing settles it."""
    good = [(n, c) for n, c in catalogues.items() if c.get('score', 0) >= MIN_SCORE and c.get('pairs', 0) >= MIN_PAIRS and c['rms'] <= MAX_RMS]
    if good:  # Gaia when it has the stars (its positions are the best); else the catalogue with the most pairs
        return *max(good, key=lambda g: (g[0].startswith('Gaia') and g[1]['pairs'] >= 20, g[1]['pairs'])), True
    fair = [(n, c) for n, c in catalogues.items() if c.get('score', 0) >= 10 and c.get('pairs', 0) >= 3 and c['rms'] <= MAX_RMS]
    for n, c in sorted(fair, key=lambda g: (g[1]['pairs'] >= 4, g[1]['score']), reverse=True):
        agree = any(o is not c and math.dist((o['east'], o['north']), (c['east'], c['north'])) < 0.35 for _, o in fair)
        if agree or (c['pairs'] >= 4 and math.hypot(c['east'], c['north']) < SMALL):
            return n, c, c['pairs'] >= 6
    return None


def keep(files: list[Path]) -> int:
    """Writes tools/webb/measured.json from the findings; later files add to and replace earlier ones."""
    found = {}
    for f in files:
        for image, r in json.loads(f.read_text()).items():
            entry = found.setdefault(image, {'catalogues': {}})
            entry.update(size=r['size'], sha256=r['sha256'])
            entry['catalogues'].update(r['catalogues'])
    accepted = {r['image']: r['why'] for r in csv.DictReader(UNSETTLED_FILE.open(encoding='utf-8'))}
    done, open_ = {}, []
    for row in rows():
        r = found.get(row['image'])
        if not r:
            open_.append(f'{row["image"]}: not checked')
            continue
        entry = {'size': r['size'], 'sha256': r['sha256']}
        best = settle(r['catalogues'])
        if best:
            name, c, whole = best
            fit = c['fit'] if whole else {'east': c['east'], 'north': c['north'], 'turn': 0.0, 'stretch': 1.0}
            entry |= {'by': name, 'pairs': c['pairs'], 'scatter': c['rms'], **fit}
        elif row['image'] in accepted:
            entry |= {'by': accepted[row['image']], 'pairs': 0, 'scatter': None, 'east': 0.0, 'north': 0.0, 'turn': 0.0, 'stretch': 1.0}
        else:
            open_.append(f'{row["image"]}: unsettled: ' + '; '.join(f'{n}: {c.get("error") or (c.get("score"), c.get("pairs"))}' for n, c in r['catalogues'].items()))
            continue
        done[row['image']] = entry
    lines = ',\n'.join(f'  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}' for k, v in done.items())
    MEASURED_FILE.write_text(f'{{"tool": "tools/webb_check.py", "measured": "{time.strftime("%Y-%m-%d")}", "images": {{\n{lines}\n}}}}\n', encoding='utf-8')
    print('\n'.join([*open_, f'{len(done)} of {len(rows())} images settled']))
    return 1 if open_ else 0


def main(argv: list[str]) -> int:
    if argv[1] == 'keep':
        return keep([Path(a) for a in argv[2:]])
    look = check
    if argv[1] == 'search':
        look, argv = search, argv[1:]
    folder, out_file, only = Path(argv[1]), Path(argv[2]), set(argv[3:])
    results = {}
    for row in sorted(rows(), key=lambda r: argv[3:].index(r['image']) if r['image'] in only else 0):
        if only and row['image'] not in only:
            continue
        path = folder / f'{row["image"]}.jpg'
        if not path.exists():
            print(f'{row["image"]}: no file', flush=True)
            continue
        r = look(row, path)
        results[row['image']] = r
        print(json.dumps(r), flush=True)
        out_file.write_text(json.dumps(results, indent=1))
    return 0


if __name__ == '__main__':
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    sys.exit(main(sys.argv))
