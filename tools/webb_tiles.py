"""Cuts the Webb images of tools/webb/images.csv into the tiles the page draws, and uploads them to the site bucket.

The page takes most of its Webb pictures from the CDS HiPS "JWST Outreach images", but that is a snapshot of April
2025 and shows only one picture of each spot. The images in tools/webb/images.csv are the ones it lacks. This site
keeps its own copy of them: ESA/Webb's full-size JPEG, cut into 512 px JPEG tiles at every zoom level (the Deep
Zoom layout that libvips writes). ESA/Webb releases its images under CC BY 4.0.

Run by .github/workflows/webb-tiles.yml, by hand, on a GitHub runner. Needs pyvips (with its bundled libvips).

  python tools/webb_tiles.py cut OUT [IMAGE ...]     download and cut (all images, or those given)
  python tools/webb_tiles.py upload OUT              upload OUT/<image>_files/ to tiles/webb/<image>/ in the bucket

Where each image lies was measured against catalogue stars beforehand (tools/webb_check.py, kept in
tools/webb/measured.json, which build_webb_data.py turns into the page's list). A download that is not the very
file that was measured is refused, so a tile can never belong to another version of an image than its position does.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import os
import shutil
import sys
import time
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import rubin_wcs  # noqa: E402
from rubin_tiles import CACHE, OVERLAP, QUALITY, REGION, STACK, TILE_SIZE, aws, download, eight_bit_srgb, max_level  # noqa: E402,F401

IMAGES_FILE = ROOT / 'tools' / 'webb' / 'images.csv'
MEASURED_FILE = ROOT / 'tools' / 'webb' / 'measured.json'
FOLDER = 'tiles/webb'


def rows() -> list[dict]:
    return list(csv.DictReader(IMAGES_FILE.open(encoding='utf-8')))


@lru_cache
def measured() -> dict:
    """image → { size: [w, h] and sha256 of the file measured, by: the catalogue, pairs, scatter, and the correction:
    east and north (arcseconds), turn (degrees anticlockwise, north up and east left), stretch }."""
    return json.loads(MEASURED_FILE.read_text(encoding='utf-8'))['images']


def published_wcs(row: dict, size: tuple[int, int]) -> rubin_wcs.ImageWcs:
    """The astrometry ESA/Webb publishes, for a copy `size` pixels large (images.csv gives it for width x height)."""
    k = size[0] / int(row['width'])
    if abs(size[1] - k * int(row['height'])) > 1.5:
        raise SystemExit(f'{row["image"]}: the file is {size[0]} x {size[1]} px, not the shape of {row["width"]} x {row["height"]}')
    return rubin_wcs.ImageWcs(ra=float(row['ra']), dec=float(row['dec']), x=float(row['x']) * k, y=float(row['y']) * k,
                              scale=float(row['scale_arcsec']) / 3600 / k, north_left=float(row['north_left']))


def corrected(w: rubin_wcs.ImageWcs, east: float, north: float, turn: float, stretch: float) -> rubin_wcs.ImageWcs:
    here = rubin_wcs.ImageWcs(ra=w.ra, dec=w.dec, x=0, y=0, scale=1 / 3600, north_left=0)
    ra, dec = rubin_wcs.pixel_to_sky(here, -east, -north)  # arcseconds east and north of the reference position
    return rubin_wcs.ImageWcs(ra=ra, dec=dec, x=w.x, y=w.y, scale=w.scale * stretch, north_left=w.north_left + turn)


def image_wcs(row: dict) -> rubin_wcs.ImageWcs:
    """The published astrometry with the measured correction."""
    m = measured()[row['image']]
    return corrected(published_wcs(row, tuple(m['size'])), m['east'], m['north'], m['turn'], m['stretch'])


def cut(row: dict, source: Path, out: Path) -> dict:
    m = measured()[row['image']]
    if hashlib.sha256(source.read_bytes()).hexdigest() != m['sha256']:
        raise SystemExit(f'{row["image"]}: {row["url"]} is not the file whose position was measured; '
                         'run tools/webb_check.py on it and update tools/webb/measured.json')
    im, steps = eight_bit_srgb(source)
    if [im.width, im.height] != m['size']:
        raise SystemExit(f'{row["image"]}: {im.width} x {im.height} px, measured.json says {m["size"]}')
    im.dzsave(str(out / row['image']), layout='dz', tile_size=TILE_SIZE, overlap=OVERLAP, depth='onepixel',
              suffix=f'.jpg[Q={QUALITY},strip]')
    files = list((out / f'{row["image"]}_files').rglob('*.jpg'))
    return {'tiles': len(files), 'megabytes': round(sum(f.stat().st_size for f in files) / 1e6, 1), 'conversion': steps}


def cmd_cut(args: list[str]) -> int:
    out, wanted = Path(args[0]), args[1:]
    out.mkdir(parents=True, exist_ok=True)
    table = rows()
    unknown = [w for w in wanted if w not in {r['image'] for r in table}]
    if unknown:
        raise SystemExit(f'unknown images {unknown}: see tools/webb/images.csv')
    report_file, report = out / 'report.json', {}
    for row in table:
        if wanted and row['image'] not in wanted:
            continue
        source = out / f'{row["image"]}-source.jpg'
        download(row['url'], source)
        shutil.rmtree(out / f'{row["image"]}_files', ignore_errors=True)
        report[row['image']] = info = cut(row, source, out)
        source.unlink()
        report_file.write_text(json.dumps(report, indent=1))
        print(f'{row["image"]}: {info["tiles"]} tiles, {info["megabytes"]} MB', flush=True)
        time.sleep(1)  # one request at a time, and not too fast: it is someone else's server
    print(f'{len(report)} images, {sum(r["tiles"] for r in report.values())} tiles, {sum(r["megabytes"] for r in report.values()):.0f} MB')
    return 0


def cmd_upload(args: list[str]) -> int:
    out = Path(args[0])
    report = json.loads((out / 'report.json').read_text())
    outputs = json.loads(aws('cloudformation', 'describe-stacks', '--stack-name', STACK, '--region', REGION,
                             '--query', 'Stacks[0].Outputs', '--output', 'json', capture=True))
    bucket = {o['OutputKey']: o['OutputValue'] for o in outputs}['BucketName']
    if os.environ.get('GITHUB_ACTIONS'):
        print(f'::add-mask::{bucket}', flush=True)  # the bucket name holds the AWS account id
    for image in report:
        aws('s3', 'sync', str(out / f'{image}_files'), f's3://{bucket}/{FOLDER}/{image}/', '--content-type', 'image/jpeg',
            '--cache-control', CACHE, '--only-show-errors', '--no-progress')
        print(f'{image}: uploaded {report[image]["tiles"]} tiles', flush=True)
    return 0


def main(argv: list[str]) -> int:
    commands = {'cut': cmd_cut, 'upload': cmd_upload}
    if len(argv) < 3 or argv[1] not in commands:
        print(__doc__)
        return 2
    return commands[argv[1]](argv[2:])


if __name__ == '__main__':
    sys.exit(main(sys.argv))
