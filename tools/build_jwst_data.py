"""Build tools/jwst/places.json: the Webb images in the CDS "JWST Outreach images" HiPS. tools/build_webb_data.py
adds the images this site has tiles of and writes the list the page reads (app/data/sky/jwst.json).

    python tools/build_jwst_data.py <d3-celestial data folder>

Inputs (all checked in except the d3-celestial folder, the same one tools/build_sky_data.py reads):
  tools/jwst/epo_moc_o12.json   the HiPS's coverage from the CDS MocServer, at HEALPix order 12
  tools/jwst/names.csv          a name for each image, tied to a preset, a catalogue entry or a position
  tools/jwst/no_data.csv        pieces of the coverage that hips2fits cannot draw (checked by hand), left out
  tools/jwst/footprints.csv     the corners of every original image in the HiPS, from its own index
  tools/jwst/stacking.csv       where two images overlap, which one the HiPS draws on top (when it shows)
  app/data/presets.json         the preset library (positions resolved in SIMBAD)
  <d3-celestial>/dsos.20.json, constellations.bounds.json, constellations.json

The coverage is split into connected pieces, one per separate place on the sky. A row of names.csv
names the piece its anchor falls in (presets and catalogue entries give the anchor; a `position` row
gives it directly); every row must land in exactly one piece. Pieces no row names are called "Webb
image in <constellation>" with their position, rather than guessed.

A piece can hold several of the original outreach images (versions of one picture, a zoom on part of
it, a different instrument's view), and the HiPS keeps only the pixels of the one it drew last. So the
page shows one image at a time, cut to that image's corners: a "picture" is an image that nothing
different is drawn over (stacking.csv). A piece's pictures, its default first (the one that holds the
name's anchor, else the largest), set its outline, its area and the frame that shows it.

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
FOOTPRINTS_FILE = ROOT / 'tools' / 'jwst' / 'footprints.csv'
STACKING_FILE = ROOT / 'tools' / 'jwst' / 'stacking.csv'
PRESETS_FILE = ROOT / 'app' / 'data' / 'presets.json'
OUT_FILE = ROOT / 'tools' / 'jwst' / 'places.json'

ORDER = 12
NSIDE = 2 ** ORDER
SIMPLIFY_DEG = 0.002  # outline tolerance
SHRINK_DEG = 0.005    # about a third of a cell (0.0143 deg): the cells reach past the image's edge
RECT_FILL = 0.9       # a hull filling this share of its rectangle is drawn as the rectangle
FRAME_MARGIN = 1.04   # the cutout frame is this much wider than the outline's box
MIN_FOV = 0.012       # the page's form accepts fields from 0.01 deg
MATCH_GROW = 1.3      # a name's anchor may lie this many half-diagonals from the box centre
MATCH_MIN_DEG = 0.02
SAME_DEG = 0.0006     # footprints whose corners all agree this closely are versions of one image
OVERLAP_SHARE = 0.02  # a stacking row's two images must share this much of the smaller one
INSIDE_SHARE = 0.9    # a picture this much inside a larger one adds nothing of its own


def main(d3_folder: Path) -> None:
    moc = json.loads(MOC_FILE.read_text(encoding='utf-8'))
    cells = expand(moc['moc'])
    pieces = split(cells)
    images = drop_blank([describe(p) for p in pieces])
    name_images(images, d3_folder)
    images.sort(key=lambda im: (im['basis'] == 'constellation', im['name'].casefold()))
    taken = set()
    for im in images:
        im['id'] = unique_slug(im, taken)  # from the coverage's position, so ids stay as they were
    add_pictures(images)

    doc = {
        'hips': moc['hips'],
        'title': 'JWST Outreach images',
        'snapshot': '2025-04-24',
        'credit': 'Images: NASA, ESA, CSA, STScI, via ESA/Webb (CC BY 4.0). HiPS: CDS (ODbL 1.0).',
        'source': moc['source'],
        'coverage_fetched': moc['fetched'],
        'generated_at': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'tool': 'tools/build_jwst_data.py',
        'pictures_from': 'footprints: the HiPS index (HpxFinder), read 2026-12-21; stacking: seams in hips2fits cutouts, 2026-12-21',
        'images': [{k: im[k] for k in ('id', 'name', 'basis', 'ra', 'dec', 'fov', 'w', 'h', 'area', 'outline', 'pictures')}
                   for im in images],
    }
    OUT_FILE.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    named = sum(im['basis'] != 'constellation' for im in images)
    print(f'{OUT_FILE.relative_to(ROOT)}: {len(images)} images ({named} named), '
          f'{sum(im["area"] for im in images):.3f} deg2, {OUT_FILE.stat().st_size:,} bytes')
    stacks = [im for im in images if len(im['all_images']) > 1]
    print(f'{sum(len(im["all_images"]) for im in images)} original images; {len(stacks)} places hold more than one:')
    for im in stacks:
        shown = [p['image'] for p in im['pictures']]
        print(f'  {im["name"]}: shows {shown[0]}{" (also " + ", ".join(shown[1:]) + ")" if shown[1:] else ""}'
              f' of {", ".join(im["all_images"])}')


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


# ---- pictures: the original images, and which of them show whole ----

def read_footprints() -> dict[str, dict]:
    """image → { ra, dec, corners }: the four corners of each original image, as the HiPS index gives them."""
    out = {}
    for row in csv.DictReader(FOOTPRINTS_FILE.open(encoding='utf-8')):
        name = row['image'].strip()
        if name in out:
            raise SystemExit(f'footprints.csv lists {name} twice')
        out[name] = {'ra': float(row['ra']), 'dec': float(row['dec']),
                     'corners': [(float(row[f'ra{k}']), float(row[f'dec{k}'])) for k in range(1, 5)]}
    return out


def check_rectangle(name: str, fp: dict) -> None:
    """Each footprint is an image's rectangle: equal opposite sides and diagonals, centred on its position.
    A typing slip in a corner breaks that, so this guards the hand-copied file."""
    p = [tuple(to_plane(xyz(ra, dec), fp['ra'], fp['dec'])) for ra, dec in fp['corners']]
    side = [math.dist(p[i], p[(i + 1) % 4]) for i in range(4)]
    worst = max(abs(side[0] - side[2]), abs(side[1] - side[3]), abs(math.dist(p[0], p[2]) - math.dist(p[1], p[3])),
                math.hypot(sum(q[0] for q in p) / 4, sum(q[1] for q in p) / 4))
    if worst > 2e-3 * max(side):
        raise SystemExit(f'footprints.csv: {name} is not a rectangle centred on its position (off by {worst:.6f} deg)')


def xyz(ra: float, dec: float) -> np.ndarray:
    a, d = math.radians(ra), math.radians(dec)
    return np.array([math.cos(d) * math.cos(a), math.cos(d) * math.sin(a), math.sin(d)])


def add_pictures(images: list[dict]) -> None:
    prints = read_footprints()
    for name, fp in prints.items():
        check_rectangle(name, fp)
    # Each footprint belongs to the piece of coverage its centre lies in.
    members: dict[int, list[str]] = {id(im): [] for im in images}
    for name, fp in prints.items():
        hits = []
        for im in images:
            q = to_plane(xyz(fp['ra'], fp['dec']), im['ra'], im['dec'])
            if abs(q[0]) <= im['w'] / 2 + 0.01 and abs(q[1]) <= im['h'] / 2 + 0.01:
                hits.append((math.hypot(*q), im))
        if not hits:
            raise SystemExit(f'footprints.csv: {name} lies in no piece of the coverage')
        members[id(min(hits, key=lambda h: h[0])[1])].append(name)
    stacked = [(r['upper'].strip(), r['lower'].strip()) for r in csv.DictReader(STACKING_FILE.open(encoding='utf-8'))]
    for upper, lower in stacked:
        for n in (upper, lower):
            if n not in prints:
                raise SystemExit(f'stacking.csv names {n}, which footprints.csv does not list')
    placed = {n: id(im) for im in images for n in members[id(im)]}
    for im in images:
        names = sorted(members[id(im)], key=str.casefold)
        if not names:
            raise SystemExit(f'no footprint lies in the piece at {im["ra"]} {im["dec"]} ({im["name"]})')
        plane = {n: Polygon([tuple(to_plane(xyz(ra, dec), im['ra'], im['dec'])) for ra, dec in prints[n]['corners']])
                 for n in names}
        # Versions of one image (the same corners) make one layer.
        layers: list[list[str]] = []
        for n in names:
            for layer in layers:
                a = prints[layer[0]]['corners']
                if all(separation(*p, *q) < SAME_DEG for p, q in zip(a, prints[n]['corners'])):
                    layer.append(n)
                    break
            else:
                layers.append([n])
        layer_of = {n: i for i, layer in enumerate(layers) for n in layer}
        covered = set()
        for upper, lower in stacked:
            if placed.get(upper) != id(im) and placed.get(lower) != id(im):
                continue
            if placed.get(upper) != placed.get(lower):
                raise SystemExit(f'stacking.csv: {upper} and {lower} lie in different pieces')
            a, b = plane[upper], plane[lower]
            if a.intersection(b).area < OVERLAP_SHARE * min(a.area, b.area):
                raise SystemExit(f'stacking.csv: {upper} and {lower} do not overlap')
            if layer_of[upper] == layer_of[lower]:
                raise SystemExit(f'stacking.csv: {upper} and {lower} are versions of one image')
            covered.add(layer_of[lower])
        whole = [i for i in range(len(layers)) if i not in covered]
        if not whole:
            raise SystemExit(f'every image in {im["name"]} has another drawn over it: check stacking.csv')
        whole.sort(key=lambda i: -plane[layers[i][0]].area)
        kept: list[int] = []
        for i in whole:
            p = plane[layers[i][0]]
            if all(p.intersection(plane[layers[k][0]]).area < INSIDE_SHARE * p.area for k in kept):
                kept.append(i)
        anchor = im.get('anchor')
        holds = [i for i in kept if anchor and plane[layers[i][0]].covers(Point(*to_plane(xyz(*anchor), im['ra'], im['dec'])))]
        default = holds[0] if holds else kept[0]
        order = [default] + [i for i in kept if i != default]
        set_frame(im, [prints[credit_name(layers[i])]['corners'] for i in order], [credit_name(layers[i]) for i in order])
        im['all_images'] = names


def credit_name(layer: list[str]) -> str:
    """The version whose name is an ESA/Webb image ID, when one is (its page carries the full credit); a
    press-release image (weic…) before a picture of the month (potm…)."""
    rank = {'weic': 0, 'potm': 1}
    return min(layer, key=lambda n: (rank.get(n[:4], 2) if re.fullmatch(r'(weic|potm)\d{4}[a-z]', n) else 2, n.casefold()))


def set_frame(im: dict, rects: list[list[tuple[float, float]]], names: list[str]) -> None:
    """The piece's frame shows its default picture (the first); its outline and area are its pictures'."""
    first = Polygon([tuple(to_plane(xyz(ra, dec), im['ra'], im['dec'])) for ra, dec in rects[0]])
    ra, dec = from_plane(first.centroid.x, first.centroid.y, im['ra'], im['dec'])
    pts = [tuple(to_plane(xyz(a, d), ra, dec)) for a, d in rects[0]]
    x0, x1 = min(p[0] for p in pts), max(p[0] for p in pts)
    y0, y1 = min(p[1] for p in pts), max(p[1] for p in pts)
    ra, dec = from_plane((x0 + x1) / 2, (y0 + y1) / 2, ra, dec)
    # Wide enough for the box north up and for the picture turned square (a long strip at 45° needs more).
    longest = max(math.dist(pts[i], pts[(i + 1) % 4]) for i in range(4))
    fov = max(MIN_FOV, math.ceil(max(x1 - x0, y1 - y0, longest) * FRAME_MARGIN * 1000) / 1000)
    polys = [Polygon([tuple(to_plane(xyz(a, d), ra, dec)) for a, d in r]) for r in rects]
    xs = [abs(x) for p in polys for x, _ in p.exterior.coords]
    ys = [abs(y) for p in polys for _, y in p.exterior.coords]
    im.update({
        'ra': round(ra, 5), 'dec': round(dec, 5), 'fov': fov,
        'w': round(2 * max(xs), 4), 'h': round(2 * max(ys), 4),
        'area': round(unary_union(polys).area, 5),
        'outline': [[[round(a, 6), round(d, 6)] for a, d in r] for r in rects],
        'pictures': [{'image': n, 'corners': [[round(a, 6), round(d, 6)] for a, d in r]} for n, r in zip(names, rects)],
    })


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
            best['anchor'] = anchor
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
