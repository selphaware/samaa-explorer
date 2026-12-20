"""Build app/data/sky/jwst.json: the Webb images in the CDS "JWST Outreach images" HiPS.

    python tools/build_jwst_data.py <d3-celestial data folder>

Inputs (all checked in except the d3-celestial folder, the same one tools/build_sky_data.py reads):
  tools/jwst/epo_moc_o12.json   the HiPS's coverage from the CDS MocServer, at HEALPix order 12
  tools/jwst/names.csv          a name for each image, tied to a preset, a catalogue entry or a position
  tools/jwst/no_data.csv        pieces of the coverage that hips2fits cannot draw (checked by hand), left out
  app/data/presets.json         the preset library (positions resolved in SIMBAD)
  <d3-celestial>/dsos.20.json, constellations.bounds.json, constellations.json

The coverage is split into connected pieces, one per separate image. Each piece gets its outline (the
union of its cells, simplified), the box that holds it and the field of view that frames it. A row of
names.csv names the piece its anchor falls in (presets and catalogue entries give the anchor; a
`position` row gives it directly); every row must land in exactly one piece. Pieces no row names are
called "Webb image in <constellation>" with their position, rather than guessed.

Needs numpy, healpy and shapely.
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
import re
import sys
from pathlib import Path

import healpy as hp
import numpy as np
from shapely.geometry import MultiPolygon, Point, Polygon
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
MOC_FILE = ROOT / 'tools' / 'jwst' / 'epo_moc_o12.json'
NAMES_FILE = ROOT / 'tools' / 'jwst' / 'names.csv'
NO_DATA_FILE = ROOT / 'tools' / 'jwst' / 'no_data.csv'
PRESETS_FILE = ROOT / 'app' / 'data' / 'presets.json'
OUT_FILE = ROOT / 'app' / 'data' / 'sky' / 'jwst.json'

ORDER = 12
NSIDE = 2 ** ORDER
SIMPLIFY_DEG = 0.002  # outline tolerance
SHRINK_DEG = 0.005    # about a third of a cell (0.0143 deg): the cells reach past the image's edge
RECT_FILL = 0.9       # a hull filling this share of its rectangle is drawn as the rectangle
FRAME_MARGIN = 1.04   # the cutout frame is this much wider than the outline's box
MIN_FOV = 0.012       # the page's form accepts fields from 0.01 deg
MATCH_GROW = 1.3      # a name's anchor may lie this many half-diagonals from the box centre
MATCH_MIN_DEG = 0.02


def main(d3_folder: Path) -> None:
    moc = json.loads(MOC_FILE.read_text(encoding='utf-8'))
    cells = expand(moc['moc'])
    pieces = split(cells)
    images = drop_blank([describe(p) for p in pieces])
    name_images(images, d3_folder)
    images.sort(key=lambda im: (im['basis'] == 'constellation', im['name'].casefold()))
    taken = set()
    for im in images:
        im['id'] = unique_slug(im, taken)

    doc = {
        'hips': moc['hips'],
        'title': 'JWST Outreach images',
        'snapshot': '2025-04-24',
        'credit': 'Images: NASA, ESA, CSA, STScI, via ESA/Webb (CC BY 4.0). HiPS: CDS (ODbL 1.0).',
        'source': moc['source'],
        'coverage_fetched': moc['fetched'],
        'generated_at': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'tool': 'tools/build_jwst_data.py',
        'images': [{k: im[k] for k in ('id', 'name', 'basis', 'ra', 'dec', 'fov', 'w', 'h', 'area', 'outline')} for im in images],
    }
    OUT_FILE.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    named = sum(im['basis'] != 'constellation' for im in images)
    print(f'{OUT_FILE.relative_to(ROOT)}: {len(images)} images ({named} named), '
          f'{sum(im["area"] for im in images):.3f} deg2, {OUT_FILE.stat().st_size:,} bytes')


# ---- coverage ----

def expand(moc: dict) -> np.ndarray:
    out = []
    for order, ipix in moc.items():
        shift = 4 ** (ORDER - int(order))
        for c in ipix:
            out.extend(range(c * shift, (c + 1) * shift))
    cells = np.unique(np.array(out, dtype=np.int64))
    if len(cells) != len(out):
        raise SystemExit('coverage has overlapping cells')
    return cells


def split(cells: np.ndarray) -> list[np.ndarray]:
    """Connected pieces, joining cells that touch at an edge or a corner."""
    index = {int(c): i for i, c in enumerate(cells)}
    parent = list(range(len(cells)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, c in enumerate(cells):
        for nb in hp.get_all_neighbours(NSIDE, int(c), nest=True):
            j = index.get(int(nb)) if nb >= 0 else None
            if j is not None:
                parent[find(i)] = find(j)
    groups: dict[int, list[int]] = {}
    for i, c in enumerate(cells):
        groups.setdefault(find(i), []).append(int(c))
    return [np.array(g, dtype=np.int64) for g in groups.values()]


# ---- geometry (tangent plane, degrees; xi grows to the east, eta to the north) ----

def basis(ra: float, dec: float):
    a, d = math.radians(ra), math.radians(dec)
    f = np.array([math.cos(d) * math.cos(a), math.cos(d) * math.sin(a), math.sin(d)])
    e = np.array([-math.sin(a), math.cos(a), 0.0])
    n = np.array([-math.sin(d) * math.cos(a), -math.sin(d) * math.sin(a), math.cos(d)])
    return f, e, n


def to_plane(xyz: np.ndarray, ra: float, dec: float) -> np.ndarray:
    f, e, n = basis(ra, dec)
    w = xyz @ f
    return np.degrees(np.stack([(xyz @ e) / w, (xyz @ n) / w], axis=-1))


def from_plane(xi: float, eta: float, ra: float, dec: float) -> tuple[float, float]:
    f, e, n = basis(ra, dec)
    v = f + math.radians(xi) * e + math.radians(eta) * n
    v /= np.linalg.norm(v)
    return math.degrees(math.atan2(v[1], v[0])) % 360, math.degrees(math.asin(v[2]))


def outline_in_plane(cells: np.ndarray, ra: float, dec: float):
    corners = hp.boundaries(NSIDE, cells, step=1, nest=True)  # (n, 3, 4)
    if corners.ndim == 2:
        corners = corners[None]
    quads = [Polygon(to_plane(c.T, ra, dec)) for c in corners]
    return unary_union(quads)


def describe(cells: np.ndarray) -> dict:
    v = np.array(hp.pix2vec(NSIDE, cells, nest=True)).T.sum(axis=0)
    ra0, dec0 = math.degrees(math.atan2(v[1], v[0])) % 360, math.degrees(math.asin(v[2] / np.linalg.norm(v)))
    # Centre on the box that holds the piece (not its centroid), so a cutout there frames all of it.
    x0, y0, x1, y1 = outline_in_plane(cells, ra0, dec0).bounds
    ra, dec = from_plane((x0 + x1) / 2, (y0 + y1) / 2, ra0, dec0)
    outline = smooth_outline(outline_in_plane(cells, ra, dec))
    ring = [list(from_plane(x, y, ra, dec)) for x, y in list(outline.exterior.coords)[:-1]]
    # The frame is the outline's box with a little margin (the cells overstate the image; the outline less so).
    x0, y0, x1, y1 = outline.bounds
    ra, dec = from_plane((x0 + x1) / 2, (y0 + y1) / 2, ra, dec)
    w, h = (x1 - x0) * FRAME_MARGIN, (y1 - y0) * FRAME_MARGIN
    return {
        'ra': round(ra, 5), 'dec': round(dec, 5),
        'w': round(w, 4), 'h': round(h, 4),
        'fov': max(MIN_FOV, math.ceil(max(w, h) * 1000) / 1000),
        'area': round(outline.area, 5),
        'outline': [[[round(a, 5), round(d, 5)] for a, d in ring]],
    }


def smooth_outline(shape):
    """The union of order-12 cells has a saw-tooth edge and reaches past the image by up to a cell.
    Outreach images are mostly rotated rectangles, so the piece's smallest rotated rectangle is used when
    its convex hull fills that rectangle; otherwise the hull itself. Either is pulled in by a third of a
    cell. The result is an approximation, good to about a cell (under 1 arcminute)."""
    hull = shape.convex_hull
    rect = shape.minimum_rotated_rectangle
    outline = rect if hull.area >= RECT_FILL * rect.area else hull
    inner = outline.buffer(-SHRINK_DEG, join_style=2)
    if inner.is_empty or isinstance(inner, MultiPolygon):
        inner = outline
    return inner.simplify(SIMPLIFY_DEG, preserve_topology=True)


def separation(ra1, dec1, ra2, dec2) -> float:
    a1, d1, a2, d2 = map(math.radians, (ra1, dec1, ra2, dec2))
    c = math.sin(d1) * math.sin(d2) + math.cos(d1) * math.cos(d2) * math.cos(a1 - a2)
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


# ---- pieces with no pixels ----

def drop_blank(images: list[dict]) -> list[dict]:
    """Leaves out the pieces listed in no_data.csv; each row must match exactly one piece's centre."""
    keep = list(images)
    for row in csv.DictReader(NO_DATA_FILE.open(encoding='utf-8')):
        ra, dec = float(row['ra']), float(row['dec'])
        hits = [im for im in keep if separation(ra, dec, im['ra'], im['dec']) < 0.001]
        if len(hits) != 1:
            raise SystemExit(f'no_data.csv row {ra} {dec} matches {len(hits)} pieces (expected 1)')
        keep.remove(hits[0])
    return keep


# ---- names ----

def name_images(images: list[dict], d3_folder: Path) -> None:
    presets = {p['id']: p for p in json.loads(PRESETS_FILE.read_text(encoding='utf-8'))['presets']}
    dsos = {f['id']: f['geometry']['coordinates'] for f in
            json.loads((d3_folder / 'dsos.20.json').read_text(encoding='utf-8'))['features']}
    problems = []
    for row in csv.DictReader(NAMES_FILE.open(encoding='utf-8')):
        basis_ = row['basis'].strip()
        if basis_.startswith('preset:'):
            p = presets.get(basis_[7:])
            if not p:
                problems.append(f'{row["name"]}: no preset {basis_[7:]!r}')
                continue
            anchor = (p['ra'], p['dec'])
        elif basis_.startswith('catalogue:'):
            c = dsos.get(basis_[10:])
            if not c:
                problems.append(f'{row["name"]}: {basis_[10:]!r} is not in dsos.20.json')
                continue
            anchor = (c[0] % 360, c[1])
        elif basis_ == 'position':
            anchor = (float(row['ra']), float(row['dec']))
        else:
            problems.append(f'{row["name"]}: unknown basis {basis_!r}')
            continue
        best, best_d = None, None
        for im in images:
            reach = max(MATCH_GROW * math.hypot(im['w'], im['h']) / 2, MATCH_MIN_DEG)
            d = separation(anchor[0], anchor[1], im['ra'], im['dec'])
            if d <= reach and (best_d is None or d < best_d):
                best, best_d = im, d
        if best is None:
            problems.append(f'{row["name"]}: no image near its anchor {anchor[0]:.4f} {anchor[1]:+.4f}')
        elif 'name' in best:
            problems.append(f'{row["name"]}: lands on the image already named {best["name"]!r}')
        else:
            best['name'] = row['name'].strip()
            best['basis'] = basis_
    if problems:
        raise SystemExit('names.csv does not fit the coverage:\n  ' + '\n  '.join(problems))

    shapes = constellation_shapes(d3_folder)
    for im in images:
        if 'name' in im:
            continue
        where = next((name for name, shape in shapes if covers(shape, im['ra'], im['dec'])), None)
        if where is None:
            raise SystemExit(f'no constellation holds {im["ra"]} {im["dec"]}')
        im['name'] = f'Webb image in {where}, {hm(im["ra"])} {dm(im["dec"])}'
        im['basis'] = 'constellation'


def constellation_shapes(d3_folder: Path):
    names = {f['id']: f['properties']['name'] for f in
             json.loads((d3_folder / 'constellations.json').read_text(encoding='utf-8'))['features']}
    out = []
    for f in json.loads((d3_folder / 'constellations.bounds.json').read_text(encoding='utf-8'))['features']:
        g = f['geometry']
        polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
        out.append((names[f['id']], [boundary(p[0]) for p in polys]))
    return out


def boundary(ring):
    """(pole, Polygon). Longitudes are unwrapped across ±180; a ring that goes once round a pole
    (Octans, Ursa Minor) is kept in a polar projection, where it is an ordinary closed curve."""
    pts = [list(ring[0])]
    for lon, lat in ring[1:]:
        lon += 360 * round((pts[-1][0] - lon) / 360)
        pts.append([lon, lat])
    if abs(pts[-1][0] - pts[0][0]) < 180:
        return None, Polygon(pts)
    pole = 1 if sum(lat for _, lat in pts) > 0 else -1
    dense = []
    for (lon0, lat0), (lon1, lat1) in zip(pts, pts[1:]):  # edges follow parallels: sample them
        k = max(1, int(abs(lon1 - lon0)))
        dense += [(lon0 + (lon1 - lon0) * i / k, lat0 + (lat1 - lat0) * i / k) for i in range(k)]
    return pole, Polygon([polar(lon, lat, pole) for lon, lat in dense])


def polar(lon, lat, pole):
    r = 90 - pole * lat
    return r * math.cos(math.radians(lon)), r * math.sin(math.radians(lon))


def covers(shapes, ra, dec) -> bool:
    lon = ra - 360 if ra > 180 else ra  # the boundaries use -180..180
    for pole, poly in shapes:
        if pole is not None:
            if poly.covers(Point(polar(lon, dec, pole))):
                return True
        elif any(poly.covers(Point(lon + k, dec)) for k in (-360, 0, 360)):
            return True
    return False


def hm(ra: float) -> str:
    m = round(ra / 15 * 60)
    return f'{m // 60 % 24:02d}h{m % 60:02d}m'


def dm(dec: float) -> str:
    m = round(abs(dec) * 60)
    return f'{"−" if dec < 0 else "+"}{m // 60}°{m % 60:02d}′'


def unique_slug(im: dict, taken: set) -> str:
    if im['basis'] == 'constellation':
        base = f'webb-{im["ra"]:.2f}{im["dec"]:+.2f}'.replace('.', '')
    else:
        base = re.sub(r'[^a-z0-9]+', '-', im['name'].casefold().replace('–', '-')).strip('-')
    slug, k = base, 2
    while slug in taken:
        slug, k = f'{base}-{k}', k + 1
    taken.add(slug)
    return slug


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]))
