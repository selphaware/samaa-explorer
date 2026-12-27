"""Cuts the Rubin release images listed in tools/rubin/tiled.csv into the tiles the page draws, checks where
each image falls on the sky against Gaia stars, and uploads the tiles to the site bucket.

CDS has no HiPS of these images (as of December 2026), so hips2fits cannot cut them. Instead this site keeps
its own copy: NOIRLab's published file, cut into 512 px JPEG tiles at every zoom level (the Deep Zoom layout
that libvips writes), which the page reprojects in the browser. NOIRLab releases the images under CC BY 4.0.

Run by .github/workflows/rubin-tiles.yml, by hand, on a GitHub runner (it downloads gigabytes from
storage.noirlab.edu and asks VizieR for Gaia stars). Needs pyvips (with its bundled libvips), numpy and scipy.

  python tools/rubin_tiles.py cut OUT [ID ...]            download, cut and check (all images, or the IDs given)
       --source ID=PATH   use a local file instead of downloading (tests)
       --catalog ID=CSV   use a local star list (ra,dec per line) instead of asking for Gaia stars (tests)
  python tools/rubin_tiles.py upload OUT                   upload OUT/<tiles>/ to tiles/rubin/<tiles>/ in the bucket
  python tools/rubin_tiles.py measure OUT ID [COLSxROWS]   download and cut one image, then pair stars with Gaia over
       a grid of spots (default 9x5) and write OUT/pairs-<image>.json, for tools/rubin_fit_distortion.py

`cut` writes OUT/<tiles>_files/<level>/<col>_<row>.jpg and OUT/report.json, and exits 1 when any image's
placement check fails (the workflow then uploads nothing). `upload` refuses an image whose check failed, and
never prints the bucket name.

The placement check: nine spots over each image (a 3 x 3 grid reaching to 10 % from the edges); in each,
stars are found in the full-resolution tiles, turned into sky positions with the image's published
astrometry (tools/rubin_wcs.py, the same arithmetic as the page) and paired with Gaia DR3 stars. The
offset is the median over the pairs. A spot with at least MIN_PAIRS pairs must be within MAX_OFFSET
arcseconds, and at least MIN_SPOTS spots must have that many pairs. A small image far from the Milky Way has too
few Gaia stars for that; it is compared over its whole area instead, the way tools/webb_check.py checks the Webb
images.
"""
from __future__ import annotations

import csv
import json
import math
import os
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import rubin_wcs  # noqa: E402

TILED_FILE = Path(os.environ.get('RUBIN_TILED_CSV', ROOT / 'tools' / 'rubin' / 'tiled.csv'))  # tests point elsewhere
DISTORTION_FILE = Path(os.environ.get('RUBIN_DISTORTION_JSON', ROOT / 'tools' / 'rubin' / 'distortion.json'))
TILE_SIZE, OVERLAP, QUALITY = 512, 1, 82
STACK, REGION, PREFIX = 'samaa-selpha', 'eu-west-2', 'tiles/rubin'
CACHE = 'public, max-age=31536000, immutable'  # a tile never changes: a new cut gets a new folder name
SPOT_PX = 1600            # side of each checked square, in full-resolution pixels
MIN_PAIRS, MIN_SPOTS, MAX_OFFSET = 8, 6, 2.0  # pairs per spot, spots with pairs, arcseconds
SEARCH, PAIR_RADIUS = 30.0, 1.5  # arcseconds: offsets considered, and how close a pair must be to the best one


def rows() -> list[dict]:
    return list(csv.DictReader(TILED_FILE.open(encoding='utf-8')))


def distortion(image: str) -> dict | None:
    """The fitted distortion correction for an image (tools/rubin/distortion.json), or None."""
    if not DISTORTION_FILE.exists():
        return None
    entry = json.loads(DISTORTION_FILE.read_text(encoding='utf-8')).get(image)
    return entry['poly'] if entry else None


def wcs_of(row: dict, corrected: bool = True) -> rubin_wcs.ImageWcs:
    return rubin_wcs.from_wwt(float(row['wwt_ra']), float(row['wwt_dec']), float(row['wwt_x']), float(row['wwt_y']),
                              float(row['wwt_scale']), float(row['wwt_rotation']),
                              int(row['copy_width']), int(row['copy_height']),
                              distortion(row['image']) if corrected else None)


# ---- download and cut ----

def download(url: str, dest: Path) -> None:
    print(f'  downloading {url}', flush=True)
    t = time.time()
    subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error', '--retry', '5', '--retry-delay', '10',
                    '--output', str(dest), url], check=True)
    print(f'  {dest.stat().st_size / 1e9:.2f} GB in {time.time() - t:.0f} s', flush=True)


def eight_bit_srgb(path: Path):
    import pyvips
    im = pyvips.Image.new_from_file(str(path), access='sequential')
    steps = []
    if im.hasalpha():
        im = im.flatten(background=0)
        steps.append('alpha flattened')
    if 'icc-profile-data' in im.get_fields():
        im = im.icc_transform('srgb', embedded=True, intent='perceptual', depth=8)
        steps.append('embedded colour profile converted to sRGB')
    elif im.format != 'uchar':
        steps.append(f'{im.interpretation} ({im.format}) converted to 8-bit sRGB')
        im = im.colourspace('srgb')
    if im.bands == 1:
        im = im.colourspace('srgb')
    if im.format != 'uchar' or im.bands != 3:
        raise SystemExit(f'{path.name}: expected 8-bit RGB after conversion, got {im.format} with {im.bands} bands')
    return im, steps


def cut(row: dict, source: Path, out: Path) -> dict:
    im, steps = eight_bit_srgb(source)
    want = (int(row['copy_width']), int(row['copy_height']))
    if (im.width, im.height) != want:
        raise SystemExit(f'{row["image"]}: the downloaded file is {im.width} x {im.height} px, tools/rubin/tiled.csv '
                         f'says {want[0]} x {want[1]}; correct copy_width/copy_height (and check the source)')
    print(f'  {im.width} x {im.height} px; {"; ".join(steps) or "already 8-bit sRGB"}', flush=True)
    t = time.time()
    im.dzsave(str(out / row['tiles']), layout='dz', tile_size=TILE_SIZE, overlap=OVERLAP, depth='onepixel',
              suffix=f'.jpg[Q={QUALITY},strip]')
    files = list((out / f'{row["tiles"]}_files').rglob('*.jpg'))
    size = sum(f.stat().st_size for f in files)
    print(f'  {len(files)} tiles, {size / 1e6:.0f} MB, in {time.time() - t:.0f} s', flush=True)
    return {'tiles': len(files), 'megabytes': round(size / 1e6, 1), 'conversion': steps}


# ---- placement check ----

def max_level(width: int, height: int) -> int:
    return math.ceil(math.log2(max(width, height)))


def read_region(out: Path, row: dict, x0: int, y0: int, w: int, h: int):
    """The full-resolution pixels [x0, x0 + w) x [y0, y0 + h), put together from the tiles on disk."""
    import numpy as np
    import pyvips
    level = max_level(int(row['copy_width']), int(row['copy_height']))
    folder = out / f'{row["tiles"]}_files' / str(level)
    region = np.zeros((h, w, 3), np.uint8)
    for col in range(x0 // TILE_SIZE, (x0 + w - 1) // TILE_SIZE + 1):
        for r in range(y0 // TILE_SIZE, (y0 + h - 1) // TILE_SIZE + 1):
            tile = pyvips.Image.new_from_file(str(folder / f'{col}_{r}.jpg'))
            a = np.ndarray(buffer=tile.write_to_memory(), dtype=np.uint8, shape=(tile.height, tile.width, tile.bands))
            ox, oy = col * TILE_SIZE - (OVERLAP if col else 0), r * TILE_SIZE - (OVERLAP if r else 0)
            sx0, sy0 = max(x0, ox), max(y0, oy)
            sx1, sy1 = min(x0 + w, ox + tile.width), min(y0 + h, oy + tile.height)
            if sx1 > sx0 and sy1 > sy0:
                region[sy0 - y0:sy1 - y0, sx0 - x0:sx1 - x0] = a[sy0 - oy:sy1 - oy, sx0 - ox:sx1 - ox, :3]
    return region


def find_stars(rgb, limit: int = 250):
    """Centroids (x, y) of compact bright sources, brightest first."""
    import numpy as np
    from scipy import ndimage
    g = rgb.astype(np.float32).mean(axis=2)
    hp = g - ndimage.uniform_filter(g, 31)
    med = np.median(hp)
    sigma = 1.4826 * np.median(np.abs(hp - med)) or 1.0
    mask = hp > med + 6 * sigma
    lab, n = ndimage.label(mask)
    if not n:
        return []
    idx = np.arange(1, n + 1)
    area = ndimage.sum(mask, lab, idx)
    peak = ndimage.maximum(g, lab, idx)
    flux = ndimage.sum(np.clip(hp, 0, None), lab, idx)
    cy, cx = np.array(ndimage.center_of_mass(np.clip(hp, 0, None), lab, idx)).T
    keep = (area >= 4) & (area <= 400) & (peak < 250)
    order = np.argsort(-flux[keep])
    return list(zip(cx[keep][order][:limit], cy[keep][order][:limit]))


def gaia_stars(ra: float, dec: float, side_deg: float, height_deg: float | None = None,
               most: int = 5000) -> list[tuple[float, float]]:
    """Gaia DR3 stars (G < 19) in a box on the sky (side_deg square, or side_deg wide and height_deg tall):
    VizieR first, the ESA Gaia archive if VizieR fails."""
    height_deg = height_deg or side_deg
    tries = [
        ('VizieR', 'https://vizier.cds.unistra.fr/viz-bin/asu-tsv?' + urllib.parse.urlencode({
            '-source': 'I/355/gaiadr3', '-c': f'{ra:.6f} {dec:+.6f}', '-c.bd': f'{side_deg:.5f}x{height_deg:.5f}',
            '-out': 'RA_ICRS DE_ICRS', '-out.max': str(most), 'Gmag': '<19'}), '\t'),
        ('the ESA Gaia archive', 'https://gea.esac.esa.int/tap-server/tap/sync?' + urllib.parse.urlencode({
            'REQUEST': 'doQuery', 'LANG': 'ADQL', 'FORMAT': 'csv',
            'QUERY': f"SELECT TOP {most} ra, dec FROM gaiadr3.gaia_source WHERE phot_g_mean_mag < 19 AND "
                     f"1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', {ra:.6f}, {dec:.6f}, "
                     f"{math.hypot(side_deg, height_deg) / 2:.5f}))"}), ','),
    ]
    errors = []
    for name, url, sep in tries:
        for attempt in range(3):
            try:
                with urllib.request.urlopen(url, timeout=90) as r:
                    text = r.read().decode('utf-8', 'replace')
                stars = []
                for line in text.splitlines():
                    parts = line.strip().split(sep)
                    if len(parts) >= 2:
                        try:
                            stars.append((float(parts[0]), float(parts[1])))
                        except ValueError:
                            pass
                if stars:
                    return stars
                errors.append(f'{name}: no stars in the answer')
                break
            except Exception as err:  # noqa: BLE001  (any network failure: retry, then the next service)
                errors.append(f'{name}: {err}')
                if getattr(err, 'code', None) == 404:
                    break  # the service is down (CDS answers 404 when it is): go straight to the next one
                time.sleep(5 * (attempt + 1))
    raise RuntimeError('no Gaia stars: ' + '; '.join(errors))


def offsets(found_sky, catalogue, ra0, dec0, with_pairs=False):
    """Median offset (east, north, arcsec) from detected to catalogue positions, and the number of pairs
    (with with_pairs, also the pairs themselves as (detected index, catalogue index))."""
    import numpy as np
    from scipy.spatial import cKDTree

    def plane(points):
        a, d = np.radians(np.array(points, float)).T
        a0, d0 = math.radians(ra0), math.radians(dec0)
        cosc = np.sin(d0) * np.sin(d) + np.cos(d0) * np.cos(d) * np.cos(a - a0)
        xi = np.cos(d) * np.sin(a - a0) / cosc
        eta = (np.cos(d0) * np.sin(d) - np.sin(d0) * np.cos(d) * np.cos(a - a0)) / cosc
        return np.degrees(np.column_stack([xi, eta])) * 3600

    if not found_sky or not catalogue:
        return (None, 0, []) if with_pairs else (None, 0)
    p, q = plane(found_sky), plane(catalogue)
    tree = cKDTree(q)
    nearby = [(i, np.array(near)) for i, near in enumerate(tree.query_ball_point(p, SEARCH)) if near]
    candidates = [q[near] - p[i] for i, near in nearby]
    if not candidates:
        return (None, 0, []) if with_pairs else (None, 0)
    every = np.concatenate(candidates)
    h, ex, ey = np.histogram2d(every[:, 0], every[:, 1], bins=int(2 * SEARCH / 1.0), range=[[-SEARCH, SEARCH]] * 2)
    i, j = np.unravel_index(np.argmax(h), h.shape)
    best = np.array([(ex[i] + ex[i + 1]) / 2, (ey[j] + ey[j + 1]) / 2])
    pairs = np.empty((0, 2))
    matched = []
    for radius in (2.5, PAIR_RADIUS):
        # one pair per detected star: its catalogue star nearest the common offset
        chosen, matched = [], []
        for (i, near), c in zip(nearby, candidates):
            k = np.argmin(np.hypot(*(c - best).T))
            if math.hypot(*(c[k] - best)) < radius:
                chosen.append(c[k])
                matched.append((int(i), int(near[k])))
        if chosen:
            pairs = np.array(chosen)
            best = np.median(pairs, axis=0)
    result = (float(best[0]), float(best[1])), int(len(pairs))
    return (*result, matched) if with_pairs else result


def check_placement(row: dict, out: Path, catalogue_file: Path | None) -> dict:
    w = wcs_of(row)
    cw, ch = int(row['copy_width']), int(row['copy_height'])
    spot = min(SPOT_PX, cw // 4, ch // 4)
    side_deg = spot * w.scale * 1.5
    local = None
    if catalogue_file:
        local = [tuple(map(float, line.split(',')[:2])) for line in catalogue_file.read_text().splitlines() if line.strip()]
    spots = []
    for fy in (0.1, 0.5, 0.9):
        for fx in (0.1, 0.5, 0.9):
            x0 = int(min(max(fx * cw - spot / 2, 0), cw - spot))
            y0 = int(min(max(fy * ch - spot / 2, 0), ch - spot))
            stars = find_stars(read_region(out, row, x0, y0, spot, spot))
            sky = [rubin_wcs.pixel_to_sky(w, x0 + x + 0.5, y0 + y + 0.5) for x, y in stars]
            ra0, dec0 = rubin_wcs.pixel_to_sky(w, x0 + spot / 2, y0 + spot / 2)
            catalogue = local if local is not None else gaia_stars(ra0, dec0, side_deg)
            off, pairs = offsets(sky, catalogue, ra0, dec0)
            entry = {'at': [round(fx, 1), round(fy, 1)], 'stars_found': len(stars), 'pairs': pairs,
                     'east_arcsec': None if off is None else round(off[0], 2),
                     'north_arcsec': None if off is None else round(off[1], 2)}
            spots.append(entry)
            shown = '-' if off is None else f'{off[0]:+.2f}" E {off[1]:+.2f}" N'
            print(f'  spot {fx:.1f},{fy:.1f}: {len(stars):3d} stars, {pairs:3d} pairs, offset {shown}', flush=True)
    counted = [s for s in spots if s['pairs'] >= MIN_PAIRS]
    worst = max((math.hypot(s['east_arcsec'], s['north_arcsec']) for s in counted), default=None)
    passed = len(counted) >= MIN_SPOTS and worst is not None and worst <= MAX_OFFSET
    print(f'  placement {"PASSED" if passed else "FAILED"}: {len(counted)} spots with {MIN_PAIRS}+ pairs, '
          f'largest offset {"-" if worst is None else f"{worst:.2f}"}" (limit {MAX_OFFSET}")', flush=True)
    suggestion = None
    if not passed and len(counted) >= MIN_SPOTS:
        east = sorted(s['east_arcsec'] for s in counted)
        north = sorted(s['north_arcsec'] for s in counted)
        if east[-1] - east[0] < 1.0 and north[-1] - north[0] < 1.0:  # the same shift everywhere: fixable in the CSV
            e, n = east[len(east) // 2], north[len(north) // 2]
            suggestion = {'wwt_ra': round(float(row['wwt_ra']) + e / 3600 / math.cos(math.radians(float(row['wwt_dec']))), 9),
                          'wwt_dec': round(float(row['wwt_dec']) + n / 3600, 9)}
            print(f'  every spot is off by about {e:+.2f}" E {n:+.2f}" N; in tools/rubin/tiled.csv, '
                  f'wwt_ra {suggestion["wwt_ra"]} and wwt_dec {suggestion["wwt_dec"]} would correct it', flush=True)
    return {'passed': passed, 'spots': spots, 'largest_offset_arcsec': None if worst is None else round(worst, 2),
            'suggested_reference': suggestion}


def check_whole(row: dict, source: Path) -> dict:
    """The placement check for an image whose spots hold too few Gaia stars: all of it at once."""
    from webb_check import MAX_RMS, MIN_SCORE, compare_picture
    results = compare_picture(source, wcs_of(row))
    settled = {name: r for name, r in results.items()
               if r.get('score', 0) >= MIN_SCORE and r.get('pairs', 0) >= MIN_PAIRS and r['rms'] <= MAX_RMS}
    for name, r in results.items():
        print(f'  whole image against {name}: ' + (f'{r["pairs"]} pairs, offset {r["east"]:+.2f}" E {r["north"]:+.2f}" N, score {r["score"]}'
                                                   if 'score' in r and r['pairs'] else str(r)), flush=True)
    worst = max((math.hypot(r['east'], r['north']) for r in settled.values()), default=None)
    passed = worst is not None and worst <= MAX_OFFSET
    print(f'  placement {"PASSED" if passed else "FAILED"} over the whole image', flush=True)
    return {'passed': passed, 'spots': [], 'whole': results, 'largest_offset_arcsec': worst, 'suggested_reference': None}


# ---- commands ----

def parse_pairs(args: list[str], flag: str) -> dict[str, Path]:
    found = {}
    while flag in args:
        i = args.index(flag)
        key, _, value = args[i + 1].partition('=')
        found[key] = Path(value)
        del args[i:i + 2]
    return found


def cmd_cut(args: list[str]) -> int:
    sources, catalogues = parse_pairs(args, '--source'), parse_pairs(args, '--catalog')
    out, wanted = Path(args[0]), args[1:]
    out.mkdir(parents=True, exist_ok=True)
    table = rows()
    known = {r['id'] for r in table}
    unknown = [w for w in wanted if w not in known]
    if unknown:
        raise SystemExit(f'unknown image ids {unknown}; tools/rubin/tiled.csv has {sorted(known)}')
    report_file = out / 'report.json'
    report = json.loads(report_file.read_text()) if report_file.exists() else {}
    ok = True
    for row in table:
        if wanted and row['id'] not in wanted:
            continue
        print(f'{row["image"]} ({row["name"]}): {row["source"]}', flush=True)
        source = sources.get(row['id'])
        downloaded = None
        if source is None:
            downloaded = out / f'{row["image"]}-source{Path(urllib.parse.urlparse(row["url"]).path).suffix}'
            download(row['url'], downloaded)
            source = downloaded
        shutil.rmtree(out / f'{row["tiles"]}_files', ignore_errors=True)
        info = cut(row, source, out)
        info['placement'] = check_placement(row, out, catalogues.get(row['id']))
        if sum(s['pairs'] >= MIN_PAIRS for s in info['placement']['spots']) == 0 and row['id'] not in catalogues:
            info['placement'] = check_whole(row, Path(source))
        if downloaded:
            downloaded.unlink()  # the runner's disk holds one source at a time
        info['image'], info['tiles_folder'] = row['image'], row['tiles']
        report[row['id']] = info
        report_file.write_text(json.dumps(report, indent=1))
        ok = ok and info['placement']['passed']
    return 0 if ok else 1


def cmd_measure(args: list[str]) -> int:
    """Pairs of (detected pixel, Gaia position) over a grid of spots across one image, measured with the
    uncorrected astrometry, for fitting a distortion correction. A spot's search reaches SEARCH arcseconds,
    and its pairs share one offset there (the correction changes little across a spot)."""
    sources = parse_pairs(args, '--source')
    catalogues = parse_pairs(args, '--catalog')
    out, image_id = Path(args[0]), args[1]
    cols, rows_ = (int(v) for v in (args[2] if len(args) > 2 else '9x5').split('x'))
    row = next((r for r in rows() if r['id'] == image_id), None)
    if row is None:
        raise SystemExit(f'unknown image id {image_id!r}')
    out.mkdir(parents=True, exist_ok=True)
    source = sources.get(image_id)
    downloaded = None
    if source is None:
        downloaded = out / f'{row["image"]}-source{Path(urllib.parse.urlparse(row["url"]).path).suffix}'
        download(row['url'], downloaded)
        source = downloaded
    shutil.rmtree(out / f'{row["tiles"]}_files', ignore_errors=True)
    print(f'{row["image"]} ({row["name"]}): measuring over {cols} x {rows_} spots', flush=True)
    cut(row, source, out)
    if downloaded:
        downloaded.unlink()
    w = wcs_of(row, corrected=False)
    cw, ch = int(row['copy_width']), int(row['copy_height'])
    spot = min(SPOT_PX, cw // cols, ch // rows_)
    local = None
    if image_id in catalogues:
        local = [tuple(map(float, line.split(',')[:2])) for line in catalogues[image_id].read_text().splitlines() if line.strip()]
    pairs = []
    group_ok = local is None  # ask Gaia for three spots at a time until such a request fails, then spot by spot
    cache = {}

    def catalogue_for(i: int, j: int, ra0: float, dec0: float):
        nonlocal group_ok
        if local is not None:
            return local
        key = (i // 3, j)
        if group_ok and key not in cache:
            first, last = (i // 3) * 3, min(cols, (i // 3 + 1) * 3)
            bra, bdec = rubin_wcs.pixel_to_sky(w, (first + last) / 2 * cw / cols, (j + 0.5) * ch / rows_)
            try:
                found = gaia_stars(bra, bdec, (last - first) * cw / cols * w.scale * 1.15, spot * w.scale * 1.6, most=30000)
            except RuntimeError as err:
                group_ok = False
                print(f'  spots {first}-{last - 1}, row {j}: request failed ({err}); asking spot by spot from now on', flush=True)
            else:
                if len(found) >= 30000:  # a request answers at most about 32,000 stars: never use a cut-off answer
                    raise SystemExit(f'the Gaia request for spots {first}-{last - 1}, row {j} was cut off at {len(found)} stars')
                cache[key] = found
                print(f'  spots {first}-{last - 1}, row {j}: {len(found)} Gaia stars', flush=True)
        if key in cache:
            return cache[key]
        return gaia_stars(ra0, dec0, spot * w.scale * 1.5)

    for j in range(rows_):
        for i in range(cols):
            x0 = int((i + 0.5) * cw / cols - spot / 2)
            y0 = int((j + 0.5) * ch / rows_ - spot / 2)
            stars = find_stars(read_region(out, row, x0, y0, spot, spot), limit=400)
            pix = [(x0 + x + 0.5, y0 + y + 0.5) for x, y in stars]
            sky = [rubin_wcs.pixel_to_sky(w, x, y) for x, y in pix]
            ra0, dec0 = rubin_wcs.pixel_to_sky(w, x0 + spot / 2, y0 + spot / 2)
            catalogue = catalogue_for(i, j, ra0, dec0)
            off, n, matched = offsets(sky, catalogue, ra0, dec0, with_pairs=True)
            pairs.extend({'x': round(pix[a][0], 3), 'y': round(pix[a][1], 3),
                          'ra': catalogue[b][0], 'dec': catalogue[b][1]} for a, b in matched)
            shown = '-' if off is None else f'{off[0]:+.2f}" E {off[1]:+.2f}" N'
            print(f'  spot {i},{j}: {len(stars):3d} stars, {n:3d} pairs, offset {shown}', flush=True)
    doc = {'image': row['image'], 'id': image_id, 'copy': [cw, ch], 'measured': time.strftime('%Y-%m-%d'),
           'catalogue': 'local file' if local is not None else 'Gaia DR3 (G < 19)', 'grid': [cols, rows_],
           'spot_px': spot, 'pairs': pairs}
    (out / f'pairs-{row["image"]}.json').write_text(json.dumps(doc))
    print(f'  {len(pairs)} pairs written to pairs-{row["image"]}.json', flush=True)
    if os.environ.get('GITHUB_ACTIONS'):
        # The run's artifacts may not be reachable from where the fit is done; the log always is.
        print(f'PAIRS-BEGIN {json.dumps({k: v for k, v in doc.items() if k != "pairs"})}')
        for q in pairs:
            print(f'{q["x"]:.3f} {q["y"]:.3f} {q["ra"]:.8f} {q["dec"]:.8f}')
        print('PAIRS-END', flush=True)
    return 0


def aws(*args: str, capture: bool = False) -> str:
    done = subprocess.run(['aws', *args], check=True, text=True, capture_output=capture)
    return done.stdout if capture else ''


def cmd_upload(args: list[str]) -> int:
    out = Path(args[0])
    report = json.loads((out / 'report.json').read_text())
    outputs = json.loads(aws('cloudformation', 'describe-stacks', '--stack-name', STACK, '--region', REGION,
                             '--query', 'Stacks[0].Outputs', '--output', 'json', capture=True))
    bucket = {o['OutputKey']: o['OutputValue'] for o in outputs}['BucketName']
    if os.environ.get('GITHUB_ACTIONS'):
        print(f'::add-mask::{bucket}', flush=True)  # the bucket name holds the AWS account id
    status = 0
    for image_id, info in report.items():
        if not info['placement']['passed']:
            print(f'{info["image"]}: placement check failed; not uploaded')
            status = 1
            continue
        folder = out / f'{info["tiles_folder"]}_files'
        count = sum(1 for _ in folder.rglob('*.jpg'))
        aws('s3', 'sync', str(folder), f's3://{bucket}/{PREFIX}/{info["tiles_folder"]}/', '--content-type', 'image/jpeg',
            '--cache-control', CACHE, '--only-show-errors', '--no-progress')
        print(f'{info["image"]}: uploaded {count} tiles to {PREFIX}/{info["tiles_folder"]}/ '
              f'(e.g. https://samaa.selpha.com/{PREFIX}/{info["tiles_folder"]}/9/0_0.jpg)', flush=True)
    return status


def main(argv: list[str]) -> int:
    commands = {'cut': cmd_cut, 'upload': cmd_upload, 'measure': cmd_measure}
    if len(argv) < 3 or argv[1] not in commands:
        print(__doc__)
        return 2
    return commands[argv[1]](argv[2:])


if __name__ == '__main__':
    sys.exit(main(sys.argv))
