"""Builds app/data/sky/rubin.json: where the Vera C. Rubin Observatory First Look images lie on the sky.

CDS publishes two of the images released at Rubin's First Look on 23 June 2025 as the HiPS
CDS/P/Rubin/FirstLook (NOIRLab's noirlab2521a, "The Cosmic Treasure Chest" in the Virgo Cluster, and
noirlab2521b, the Trifid and Lagoon Nebulae). That HiPS has no per-image index, so each image's corners
come from the coordinates NOIRLab publishes with it (centre, field of view and orientation, in
tools/rubin/images.csv) and are checked against the CDS coverage map (tools/rubin/moc_o7.json): every
covered cell must touch the image and every cell well inside it must be covered.

The output has the same shape as jwst.json, so the page treats each image as a place with one picture.

Usage:  python tools/build_rubin_data.py
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
import sys
from pathlib import Path

import healpy as hp
import numpy as np
from shapely.geometry import Point, Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_jwst_data import ROOT, set_frame, to_plane, xyz  # noqa: E402  (same frame rules as the Webb images)

IMAGES_FILE = ROOT / 'tools' / 'rubin' / 'images.csv'
MOC_FILE = ROOT / 'tools' / 'rubin' / 'moc_o7.json'
OUT_FILE = ROOT / 'app' / 'data' / 'sky' / 'rubin.json'
HIPS = 'CDS/P/Rubin/FirstLook'
CELL_REACH = 0.35  # degrees: an order-7 cell's centre can lie this far outside the image it touches


def sexagesimal(text: str, hours: bool) -> float:
    sign = -1 if text.strip().startswith('-') else 1
    a, b, c = (abs(float(x)) for x in text.replace('+', '').replace('-', '').split())
    value = a + b / 60 + c / 3600
    return sign * value * (15 if hours else 1)


def corners(ra: float, dec: float, width: float, height: float, north_left: float) -> list[tuple[float, float]]:
    """The image's corners on the sky (top-left, top-right, bottom-right, bottom-left as published). NOIRLab
    gives the field of view across × down the picture and how far north turns from straight up; the
    pictures are not mirrored (east is anticlockwise from north, as on the sky)."""
    t = math.radians(north_left)
    north = (-math.sin(t), math.cos(t))  # in the picture: x right, y up
    east = (-math.cos(t), -math.sin(t))
    out = []
    for su, sv in ((-1, 1), (1, 1), (1, -1), (-1, -1)):
        u, v = su * width / 2, sv * height / 2
        xi = math.tan(math.radians(u * east[0] + v * east[1]))
        eta = math.tan(math.radians(u * north[0] + v * north[1]))
        out.append(from_tangent(xi, eta, ra, dec))
    return out


def from_tangent(xi: float, eta: float, ra0: float, dec0: float) -> tuple[float, float]:
    a0, d0 = math.radians(ra0), math.radians(dec0)
    rho = math.hypot(xi, eta)
    c = math.atan(rho)
    dec = math.asin(math.cos(c) * math.sin(d0) + eta * math.sin(c) * math.cos(d0) / rho)
    ra = a0 + math.atan2(xi * math.sin(c), rho * math.cos(d0) * math.cos(c) - eta * math.sin(d0) * math.sin(c))
    return math.degrees(ra) % 360, math.degrees(dec)


def check_coverage(name: str, rect: list[tuple[float, float]], cells: set[int], order: int) -> None:
    """Every covered cell near the image touches it, and every cell well inside it is covered."""
    ra0, dec0 = sum(r for r, _ in rect) / 4, sum(d for _, d in rect) / 4
    poly = Polygon([tuple(to_plane(xyz(r, d), ra0, dec0)) for r, d in rect])
    reach = math.dist(*poly.exterior.coords[:3:2]) / 2 + 1
    near = hp.query_disc(2 ** order, xyz(ra0, dec0), math.radians(reach), nest=True, inclusive=True)
    lon, lat = hp.pix2ang(2 ** order, near, nest=True, lonlat=True)
    outside_hits, inside_gaps = [], []
    for cell, ra, dec in zip(near, lon, lat):
        p = Point(*to_plane(xyz(ra, dec), ra0, dec0))
        if cell in cells and not poly.buffer(CELL_REACH).contains(p):
            outside_hits.append(int(cell))
        if cell not in cells and poly.buffer(-CELL_REACH).contains(p):
            inside_gaps.append(int(cell))
    if outside_hits or inside_gaps:
        raise SystemExit(f'{name}: the corners disagree with the CDS coverage map (covered cells outside the image: '
                         f'{outside_hits}; uncovered cells inside it: {inside_gaps})')


def main() -> None:
    moc = json.loads(MOC_FILE.read_text())['moc']
    order = max(int(o) for o in moc)
    cells = set()
    for o, lst in moc.items():
        s = 4 ** (order - int(o))
        for c in lst:
            cells.update(range(c * s, (c + 1) * s))
    images = []
    for row in csv.DictReader(IMAGES_FILE.open(encoding='utf-8')):
        ra, dec = sexagesimal(row['ra'], True), sexagesimal(row['dec'], False)
        rect = corners(ra, dec, float(row['width_arcmin']) / 60, float(row['height_arcmin']) / 60, float(row['north_left_deg']))
        check_coverage(row['image'], rect, cells, order)
        im = {'id': row['id'], 'name': row['name'], 'basis': 'noirlab', 'ra': ra, 'dec': dec}
        set_frame(im, [rect], [row['image']])
        images.append(im)
    doc = {
        'generated_by': 'tools/build_rubin_data.py',
        'generated_at': dt.date.today().isoformat(),
        'hips': HIPS,
        'source': 'corners from the NOIRLab image pages (position, field of view, orientation), checked against the '
                  f'CDS coverage map fetched {json.loads(MOC_FILE.read_text())["fetched"]}',
        'images': [{k: im[k] for k in ('id', 'name', 'basis', 'ra', 'dec', 'fov', 'w', 'h', 'area', 'outline', 'pictures')}
                   for im in images],
    }
    OUT_FILE.write_text(json.dumps(doc, separators=(',', ':')) + '\n')
    print(f'{OUT_FILE.relative_to(ROOT)}: {len(images)} images, {sum(im["area"] for im in images):.1f} deg2')
    for im in images:
        print(f'  {im["name"]}: frame {im["ra"]} {im["dec"]} fov {im["fov"]}')


if __name__ == '__main__':
    main()
