"""Fits a distortion correction for one tiled Rubin image from star pairs measured against Gaia.

  python tools/rubin_fit_distortion.py PAIRS.json [--degree N] [--write]

PAIRS.json comes from `python tools/rubin_tiles.py measure` (run by .github/workflows/rubin-tiles.yml with
mode "measure", kept with the run as an artifact): stars found in the image's full-size tiles, each with the
Gaia DR3 star it was paired with. For each pair, the uncorrected astrometry (tools/rubin/tiled.csv) gives the
pixel q where the Gaia star should be; the correction is the polynomial (dx, dy) of the pixel p such that
p + (dx, dy) = q (see tools/rubin_wcs.py). It is fitted by least squares, dropping pairs more than three
robust standard deviations (and at least 1 arcsec) from the fit, three times over.

Prints, for degrees 1 to 3, the residual RMS on all pairs and on held-out pairs (fit on even-numbered pairs,
test on odd-numbered ones and the other way round), and the residuals by region of the image. --write stores
the chosen degree's correction (default 3) in tools/rubin/distortion.json, which tools/build_rubin_data.py
puts into app/data/sky/rubin.json and tools/rubin_tiles.py applies in its placement check.

Needs numpy.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rubin_wcs  # noqa: E402
from rubin_tiles import DISTORTION_FILE, rows, wcs_of  # noqa: E402

N_TERMS = {1: 3, 2: 6, 3: 10}


def design(u: np.ndarray, v: np.ndarray, degree: int) -> np.ndarray:
    return np.column_stack([u ** i * v ** j for i, j in rubin_wcs.TERMS[:N_TERMS[degree]]])


def fit(p: np.ndarray, d: np.ndarray, norm: tuple[float, float, float, float], degree: int, scale_arcsec: float):
    """Coefficients (dx, dy) and the mask of pairs kept."""
    cx, cy, sx, sy = norm
    A = design((p[:, 0] - cx) / sx, (p[:, 1] - cy) / sy, degree)
    keep = np.ones(len(p), bool)
    for _ in range(4):
        cdx, *_ = np.linalg.lstsq(A[keep], d[keep, 0], rcond=None)
        cdy, *_ = np.linalg.lstsq(A[keep], d[keep, 1], rcond=None)
        r = np.hypot(d[:, 0] - A @ cdx, d[:, 1] - A @ cdy) * scale_arcsec
        sigma = 1.4826 * np.median(r[keep])
        keep = r < max(3 * sigma, 1.0)
    return cdx, cdy, keep


def residuals(p, d, norm, cdx, cdy, degree, scale_arcsec):
    cx, cy, sx, sy = norm
    A = design((p[:, 0] - cx) / sx, (p[:, 1] - cy) / sy, degree)
    return np.hypot(d[:, 0] - A @ cdx, d[:, 1] - A @ cdy) * scale_arcsec


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    doc = json.loads(Path(argv[1]).read_text())
    degree = int(argv[argv.index('--degree') + 1]) if '--degree' in argv else 3
    row = next(r for r in rows() if r['image'] == doc['image'])
    base = wcs_of(row, corrected=False)
    cw, ch = int(row['copy_width']), int(row['copy_height'])
    if list(doc['copy']) != [cw, ch]:
        raise SystemExit(f'the pairs were measured on a {doc["copy"]} copy, tools/rubin/tiled.csv has {cw} x {ch}')
    scale = base.scale * 3600  # arcsec per pixel
    p = np.array([[q['x'], q['y']] for q in doc['pairs']])
    target = np.array([rubin_wcs.sky_to_pixel(base, q['ra'], q['dec']) for q in doc['pairs']])
    d = target - p
    norm = (cw / 2, ch / 2, cw / 2, ch / 2)
    raw = np.hypot(*d.T) * scale
    print(f'{doc["image"]}: {len(p)} pairs; uncorrected offsets median {np.median(raw):.2f}", 95th percentile '
          f'{np.percentile(raw, 95):.2f}"')
    even, odd = np.arange(len(p)) % 2 == 0, np.arange(len(p)) % 2 == 1
    results = {}
    for deg in (1, 2, 3):
        cdx, cdy, keep = fit(p, d, norm, deg, scale)
        r = residuals(p, d, norm, cdx, cdy, deg, scale)
        held = []
        for a, b in ((even, odd), (odd, even)):
            hx, hy, hk = fit(p[a], d[a], norm, deg, scale)
            rr = residuals(p[b], d[b], norm, hx, hy, deg, scale)
            held.append(rr[rr < 2.0])  # pairs a correct fit leaves within 2 arcsec
        held = np.concatenate(held)
        results[deg] = (cdx, cdy, keep, r)
        print(f'  degree {deg}: kept {keep.sum()} pairs; RMS {math.sqrt(np.mean(r[keep] ** 2)):.3f}"; '
              f'held-out RMS {math.sqrt(np.mean(held ** 2)):.3f}" ({len(held)} pairs)')
    cdx, cdy, keep, r = results[degree]
    print(f'  degree {degree}, median residual by region (columns east to west of the picture, rows top to bottom):')
    for j in range(3):
        cells = []
        for i in range(3):
            m = keep & (p[:, 0] >= i * cw / 3) & (p[:, 0] < (i + 1) * cw / 3) & (p[:, 1] >= j * ch / 3) & (p[:, 1] < (j + 1) * ch / 3)
            cells.append(f'{np.median(r[m]):.2f}" ({m.sum()})' if m.any() else '-')
        print('    ' + '   '.join(cells))
    poly = {'cx': norm[0], 'cy': norm[1], 'sx': norm[2], 'sy': norm[3],
            'dx': [float(c) for c in cdx], 'dy': [float(c) for c in cdy]}
    corner = max(math.hypot(*rubin_wcs.delta(poly, x, y)) for x in (0, cw) for y in (0, ch))
    print(f'  the correction moves pixels by up to {corner:.1f} px ({corner * scale:.1f}") at the corners')
    if '--write' in argv:
        table = json.loads(DISTORTION_FILE.read_text(encoding='utf-8')) if DISTORTION_FILE.exists() else {}
        table[doc['image']] = {
            'poly': poly, 'degree': degree, 'pairs_used': int(keep.sum()),
            'rms_arcsec': round(math.sqrt(float(np.mean(r[keep] ** 2))), 3),
            'measured': doc['measured'], 'catalogue': doc['catalogue'],
            'note': 'fitted by tools/rubin_fit_distortion.py from pairs measured by tools/rubin_tiles.py measure',
        }
        DISTORTION_FILE.write_text(json.dumps(table, indent=1) + '\n', encoding='utf-8')
        print(f'  written to {DISTORTION_FILE}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
