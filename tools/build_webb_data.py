"""Builds app/data/sky/jwst.json: every Webb image the page can show, by place on the sky.

    python tools/build_webb_data.py [--out PATH]

Two sources are put together here:

  tools/jwst/places.json     the images in the CDS HiPS "JWST Outreach images" (a snapshot of April 2025), which
                             hips2fits cuts; built by tools/build_jwst_data.py
  tools/webb/images.csv      ESA/Webb images that HiPS does not hold or does not show (newer ones, and other views
                             of a place it draws only one picture of), which the page draws from this site's
                             own tiles, cut by tools/webb_tiles.py

A place is a name on the sky with one or more pictures. An images.csv row belongs to the place in its first
column: one of places.json, or a new one that the row marked `first` names. `first` also makes that picture the
one its place shows to begin with. Each picture carries what it shows (`label`: the instruments), ESA/Webb's title,
its month of release and its credit line; for the pictures in the HiPS those are in tools/webb/cds_pictures.csv.
tools/webb/names.csv names places that places.json could only describe by their constellation, and
tools/webb/left_out.csv lists pictures in the HiPS left out here because a new one shows the same and more.
tools/webb/notes.csv says in a sentence or two what each picture shows (written for this site from ESA/Webb's
descriptions), and in `drawn_on` what its makers drew on it that is no part of the photograph. A picture without a
note is an error.

Where a tiled picture lies is ESA/Webb's published astrometry, corrected by the shift, turn and stretch that
tools/webb_check.py measured against catalogue stars (tools/webb/measured.json). An image that has not been
measured is an error.

A place's outline on the map is its first picture's; another picture adds its own when enough of it lies outside.

Needs numpy, healpy and shapely.
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
import sys
from collections import Counter
from pathlib import Path

from shapely.geometry import Polygon
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_jwst_data import ROOT, set_frame, to_plane, xyz  # noqa: E402
import rubin_wcs  # noqa: E402
from webb_tiles import FOLDER, OVERLAP, TILE_SIZE, image_wcs, measured, max_level, rows as image_rows  # noqa: E402

PLACES_FILE = ROOT / 'tools' / 'jwst' / 'places.json'
WEBB = ROOT / 'tools' / 'webb'
OUT_FILE = ROOT / 'app' / 'data' / 'sky' / 'jwst.json'
OUTSIDE_SHARE = 0.25  # a further picture is outlined too when this much of it lies outside the outlines before it


def table(name: str) -> list[dict]:
    return list(csv.DictReader((WEBB / name).open(encoding='utf-8')))


def polygon(corners, ra: float, dec: float) -> Polygon:
    return Polygon([tuple(to_plane(xyz(a, d), ra, dec)) for a, d in corners])


def outline(place: dict) -> list[int]:
    """Which of the place's pictures are outlined on the map."""
    shapes = [polygon(p['corners'], place['ra'], place['dec']) for p in place['pictures']]
    drawn = [0]
    for i, shape in enumerate(shapes[1:], 1):
        if shape.difference(unary_union([shapes[k] for k in drawn])).area >= OUTSIDE_SHARE * shape.area:
            drawn.append(i)
    return drawn


def tiled_picture(row: dict) -> dict:
    m = measured()[row['image']]
    w, (width, height) = image_wcs(row), m['size']
    return {
        'image': row['image'],
        'corners': [[round(a, 6), round(d, 6)] for a, d in rubin_wcs.corners(w, width, height)],
        'label': row['label'], 'title': row['title'], 'published': row['published'], 'credit': row['credit'],
        'tiles': {'path': f'{FOLDER}/{row["image"]}', 'width': width, 'height': height, 'tileSize': TILE_SIZE,
                  'overlap': OVERLAP, 'maxLevel': max_level(width, height), 'source': 'full-size JPEG',
                  'wcs': {k: round(v, 12 if k == 'scale' else 7) for k, v in w.as_json().items()}},
    }


def main() -> None:
    cds = json.loads(PLACES_FILE.read_text(encoding='utf-8'))
    about = {r['image']: r for r in table('cds_pictures.csv')}
    left_out = {r['image'] for r in table('left_out.csv')}
    names = {r['place']: r['name'] for r in table('names.csv')}
    places = {}
    for im in cds['images']:
        pictures = [{**p, **{k: about[p['image']][k] for k in ('label', 'title', 'published', 'credit')}}
                    for p in im['pictures'] if p['image'] not in left_out]
        places[im['id']] = {**im, 'pictures': pictures}
    unknown = [p for p in names if p not in places] + [i for i in left_out if not any(i == p['image'] for im in cds['images'] for p in im['pictures'])]
    if unknown:
        raise SystemExit(f'names.csv or left_out.csv lists what places.json does not hold: {unknown}')
    for pid, name in names.items():
        places[pid].update(name=name, basis='esa')

    missing = [r['image'] for r in image_rows() if r['image'] not in measured()]
    if missing:
        raise SystemExit(f'not measured yet (tools/webb_check.py): {missing}')
    for row in image_rows():
        pid = row['place']
        if row['name']:
            if pid in places:
                raise SystemExit(f'{row["image"]}: {pid} already has a name')
            places[pid] = {'id': pid, 'name': row['name'], 'basis': 'esa', 'pictures': [], 'ra': float(row['ra']), 'dec': float(row['dec'])}
        elif pid not in places:
            raise SystemExit(f'{row["image"]}: no place {pid} (the first image of a new place names it)')
        picture = tiled_picture(row)
        if row['first']:
            places[pid]['pictures'].insert(0, picture)
        else:
            places[pid]['pictures'].append(picture)

    out = []
    for place in places.values():
        pictures = place['pictures']
        if not pictures:
            continue
        pictures[1:] = sorted(pictures[1:], key=lambda p: p['published'], reverse=True)
        twice = [k for k, n in Counter((p['label'], p['published']) for p in pictures).items() if n > 1]
        if twice:
            raise SystemExit(f'{place["id"]}: pictures nothing tells apart: {twice}')
        shown = outline(place)
        frame = dict(place)
        set_frame(frame, [pictures[i]['corners'] for i in shown], [pictures[i]['image'] for i in shown])
        frame['pictures'] = pictures
        out.append(frame)
    out.sort(key=lambda im: (im['basis'] == 'constellation', im['name'].casefold()))
    if len({im['name'] for im in out}) != len(out):
        raise SystemExit('two places have the same name')

    every = [p for im in out for p in im['pictures']]
    notes = {r['image']: r for r in table('notes.csv')}
    odd = sorted({p['image'] for p in every} ^ set(notes)) + [i for i, r in notes.items() if not r['note']]
    if odd:
        raise SystemExit(f'notes.csv: no note for these pictures, or notes for pictures that are not shown: {odd}')
    for p in every:
        p['note'] = notes[p['image']]['note']
        if notes[p['image']]['drawn_on']:
            p['drawnOn'] = notes[p['image']]['drawn_on']
    doc = {
        'hips': cds['hips'], 'snapshot': cds['snapshot'],
        'credit': 'Images: ESA/Webb, NASA, CSA and STScI (each with its own credit line), CC BY 4.0. HiPS: CDS (ODbL 1.0).',
        'generated_at': dt.date.today().isoformat(), 'tool': 'tools/build_webb_data.py',
        'images': [{k: im[k] for k in ('id', 'name', 'basis', 'ra', 'dec', 'fov', 'w', 'h', 'area', 'outline', 'pictures')} for im in out],
    }
    path = Path(sys.argv[sys.argv.index('--out') + 1]) if '--out' in sys.argv else OUT_FILE
    path.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    tiled = sum('tiles' in p for p in every)
    print(f'{path}: {len(out)} places, {len(every)} pictures ({tiled} from this site\'s tiles, {len(every) - tiled} from the CDS HiPS), '
          f'{path.stat().st_size:,} bytes')


if __name__ == '__main__':
    main()
