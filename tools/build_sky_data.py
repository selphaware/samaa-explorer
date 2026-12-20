"""Build the star-chart data for the sky map (app/js/skymap.js) from d3-celestial's data files.

    python tools/build_sky_data.py <path to d3-celestial's data folder>

The data folder comes with the d3-celestial package (BSD-3-Clause, Olaf Frohn):
`npm pack d3-celestial@0.7.35` and unpack it, or clone github.com/ofrohn/d3-celestial.
Writes, and overwrites:

  app/data/sky/stars.json           every star to magnitude 6 (Hipparcos via XHIP), faintest first
  app/data/sky/constellations.json  IAU constellation figures (line strips) and name positions
  app/img/milkyway.png              the Milky Way outline catalogue rasterised as a soft greyscale
                                    texture, equirectangular in ICRS: x = RA 0..360, y = Dec +90..-90

All positions are J2000 / ICRS degrees, rounded to 0.01 deg (36 arcsec), which is well under a pixel
at any zoom the map allows for stars and lines. The map only uses these files to draw the chart;
nothing in them reaches the catalogue panel or the cutout request.

Needs numpy and Pillow (pip install numpy pillow).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT_DATA = ROOT / "app" / "data" / "sky"
OUT_TEXTURE = ROOT / "app" / "img" / "milkyway.png"
TEXTURE_W, TEXTURE_H = 2048, 1024  # 0.176 deg per texel
SUPERSAMPLE = 2  # rasterise at twice the size, then downsample, for smooth edges


def ra_of(lon: float) -> float:
    """d3-celestial stores RA as longitude in -180..180 (12h..24h become -180..0)."""
    return lon % 360.0


def r2(value: float) -> float:
    return round(float(value), 2)


def build_stars(data: Path) -> dict:
    features = json.loads((data / "stars.6.json").read_text(encoding="utf-8"))["features"]
    rows = []
    for f in features:
        lon, lat = f["geometry"]["coordinates"]
        mag = float(f["properties"]["mag"])
        try:
            bv = float(f["properties"]["bv"])
        except (TypeError, ValueError):
            bv = 0.6  # a few stars have no colour index; a sun-like default draws them neutral
        rows.append((ra_of(lon), lat, mag, bv))
    rows.sort(key=lambda r: -r[2])  # faintest first, so bright stars are drawn on top
    flat = [v for ra, dec, mag, bv in rows for v in (r2(ra), r2(dec), r2(mag), r2(bv))]
    return {
        "source": "Hipparcos stars to V = 6 (XHIP, Anderson & Francis 2012) via d3-celestial 0.7.35 stars.6.json",
        "format": "flat array, 4 numbers per star: RA deg, Dec deg, V magnitude, B-V colour index; faintest first",
        "count": len(rows),
        "stars": flat,
    }


def build_constellations(data: Path) -> dict:
    lines = json.loads((data / "constellations.lines.json").read_text(encoding="utf-8"))["features"]
    names = json.loads((data / "constellations.json").read_text(encoding="utf-8"))["features"]
    strips = []
    for f in lines:
        for strip in f["geometry"]["coordinates"]:
            strips.append([v for lon, lat in strip for v in (r2(ra_of(lon)), r2(lat))])
    labels = []
    for f in names:
        lon, lat = f["geometry"]["coordinates"]
        p = f["properties"]
        labels.append({"name": p["name"], "abbr": p["desig"], "rank": int(p["rank"]),
                       "ra": r2(ra_of(lon)), "dec": r2(lat)})
    return {
        "source": "IAU constellation figures and name positions via d3-celestial 0.7.35 "
                  "(constellations.lines.json, constellations.json)",
        "format": "lines: one flat [RA, Dec, RA, Dec, ...] array per line strip, degrees; "
                  "names: rank 1 = shown at every zoom, 3 = only when zoomed in",
        "lines": strips,
        "names": labels,
    }


def unwrapped(ring: list[list[float]]) -> tuple[list[tuple[float, float]], float]:
    """The ring with RA made continuous (no jumps across 0/360), and its net change in RA."""
    pts = [(ra_of(ring[0][0]), ring[0][1])]
    net = 0.0
    for lon, lat in ring[1:]:
        prev = pts[-1][0]
        ra = ra_of(lon)
        d = (ra - prev + 180.0) % 360.0 - 180.0
        net += d
        pts.append((prev + d, lat))
    return pts, net


def ring_mask(ring: list[list[float]], w: int, h: int) -> np.ndarray:
    """Boolean mask of one ring, filled in an equirectangular image (x = RA, y = 90 - Dec).

    A ring that winds once round the pole (the two edges of the band) is closed through the
    north pole, so it fills everything north of its line; the even-odd combination of the
    rings in build_milky_way then leaves the band between them.
    """
    pts, net = unwrapped(ring)
    if abs(net) > 180.0:  # wraps all the way round in RA
        pts = pts + [(pts[-1][0], 90.0), (pts[0][0], 90.0)]
    img = Image.new("1", (w, h), 0)
    draw = ImageDraw.Draw(img)
    to_px = lambda ra, dec: (ra / 360.0 * w, (90.0 - dec) / 180.0 * h)
    for shift in (-360.0, 0.0, 360.0):  # pieces that leave 0..360 come back on the other side
        draw.polygon([to_px(ra + shift, dec) for ra, dec in pts], fill=1)
    return np.array(img, dtype=bool)


def build_milky_way(data: Path) -> Image.Image:
    features = json.loads((data / "mw.json").read_text(encoding="utf-8"))["features"]
    w, h = TEXTURE_W * SUPERSAMPLE, TEXTURE_H * SUPERSAMPLE
    total = np.zeros((h, w), dtype=np.float32)
    for f in features:  # ol1 (faint outer band) .. ol5 (brightest star clouds)
        level = np.zeros((h, w), dtype=bool)
        for polygon in f["geometry"]["coordinates"]:
            for ring in polygon:
                level ^= ring_mask(ring, w, h)  # even-odd: holes and band edges cancel
        total += level
    img = Image.fromarray(np.clip(total / len(features) * 255.0, 0, 255).astype(np.uint8), "L")
    img = img.resize((TEXTURE_W, TEXTURE_H), Image.LANCZOS)
    # A soft glow rather than hard outlines. The blur is done in pixels, so it is wider in RA near
    # the poles than in degrees on the sky; the band stays within |Dec| < 75 where that is mild.
    return img.filter(ImageFilter.GaussianBlur(radius=2.2))


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    data = Path(argv[1])
    OUT_DATA.mkdir(parents=True, exist_ok=True)
    stars = build_stars(data)
    (OUT_DATA / "stars.json").write_text(json.dumps(stars, separators=(",", ":")), encoding="utf-8")
    cons = build_constellations(data)
    (OUT_DATA / "constellations.json").write_text(json.dumps(cons, separators=(",", ":"), ensure_ascii=False),
                                                  encoding="utf-8")
    build_milky_way(data).save(OUT_TEXTURE, optimize=True)
    print(f"{stars['count']} stars, {len(cons['lines'])} constellation line strips, {len(cons['names'])} names; "
          f"Milky Way texture {TEXTURE_W}x{TEXTURE_H}")
    for path in (OUT_DATA / "stars.json", OUT_DATA / "constellations.json", OUT_TEXTURE):
        print(f"  {path.relative_to(ROOT)}  {path.stat().st_size:,} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
