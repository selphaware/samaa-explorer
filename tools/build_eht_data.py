"""Builds app/data/sky/eht.json: the pictures published from the Event Horizon Telescope (EHT), and what they show.

tools/eht/places.csv lists the eight objects the EHT has pictured and tools/eht/pictures.csv their pictures, each with
its credit, where the original is published (all under CC BY 4.0) and how it was cut out of it. `kind` says what a
picture is, and the page says so beside it:

  seen       made from the telescope's data
  modelled   simple shapes fitted to the telescope's data, where it was too little for a picture
  simulated  a computer simulation: no telescope took it

`title` is the title the original was published under, where it has one (a paper's figure has none).

The pictures are less than a millionth of a degree across, far below anything the map or the surveys can show, so the
pictures are not placed on the sky like Webb's: the page shows them as they are, for the object at that position.

Usage:  python tools/build_eht_data.py                 # writes eht.json from the CSVs and app/img/eht
        python tools/build_eht_data.py --cut FOLDER    # first cuts app/img/eht/*.jpg from the originals in FOLDER

--cut needs Pillow, and pdfimages (poppler) for the originals inside a paper's PDF. FOLDER holds each picture's
original under the name in `file` (for an arXiv paper, the file inside its source package). `item` is the number of
the image inside a PDF, `crop` the part kept (left, top, right, bottom in pixels), `turn` how far a picture is stored
turned from the way the paper prints it, and `black` the red, green and blue that the paper's printing turned pure
black into, set back to black. Nothing else is changed but the size.
"""
from __future__ import annotations

import csv
import datetime as dt
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLACES = ROOT / 'tools' / 'eht' / 'places.csv'
PICTURES = ROOT / 'tools' / 'eht' / 'pictures.csv'
IMG = ROOT / 'app' / 'img' / 'eht'
OUT_FILE = ROOT / 'app' / 'data' / 'sky' / 'eht.json'
KINDS = ('seen', 'modelled', 'simulated')
SIDE = 1400  # px: larger pictures are reduced to this, smaller ones enlarged to at least MIN_SIDE (they are blurs)
MIN_SIDE = 1000
DOT = 5e-6  # degrees: half the side of the box that stands for an object on the map, which draws it as a symbol


def rows(path: Path) -> list[dict]:
    with open(path, encoding='utf-8', newline='') as f:
        return list(csv.DictReader(f))


def cut(row: dict, folder: Path) -> str:
    """Writes the picture's JPEG and returns the SHA-256 of the original it came from."""
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    original = folder / row['file']
    digest = hashlib.sha256(original.read_bytes()).hexdigest()
    if row['sha256'] and row['sha256'] != digest:
        sys.exit(f"{row['picture']}: {row['file']} is not the original that was checked (its SHA-256 differs)")
    if row['item']:
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(['pdfimages', '-all', str(original), f'{tmp}/i'], check=True)
            im = Image.open(sorted(Path(tmp).glob(f"i-{int(row['item']):03d}.*"))[0])
            im.load()
    else:
        im = Image.open(original)
    im = im.convert('RGB')
    if row['crop']:
        im = im.crop(tuple(int(v) for v in row['crop'].split(',')))
    if row['turn']:
        im = im.rotate(int(row['turn']), expand=True)
    if row['black']:
        low = [int(v) for v in row['black'].split(',')]
        im = im.point([max(0, round((v - b) * 255 / (255 - b))) for b in low for v in range(256)])
    side = max(im.size)
    if side > SIDE or side < MIN_SIDE:
        k = (SIDE if side > SIDE else MIN_SIDE) / side
        im = im.resize((round(im.width * k), round(im.height * k)), Image.Resampling.LANCZOS)
    IMG.mkdir(parents=True, exist_ok=True)
    im.save(IMG / f"{row['picture']}.jpg", quality=90, optimize=True, progressive=True)
    print(f"{row['picture']:28} {im.width} x {im.height}")
    return digest


def jpeg_size(path: Path) -> tuple[int, int]:
    """Width and height from a JPEG's own header."""
    data = path.read_bytes()
    i = 2
    while i < len(data):
        marker, length = data[i + 1], int.from_bytes(data[i + 2:i + 4], 'big')
        if marker in (0xC0, 0xC1, 0xC2):
            return int.from_bytes(data[i + 7:i + 9], 'big'), int.from_bytes(data[i + 5:i + 7], 'big')
        i += 2 + length
    sys.exit(f'{path}: not a JPEG')


def main(argv: list[str]) -> int:
    places, pictures = rows(PLACES), rows(PICTURES)
    if argv[1:2] == ['--cut']:
        folder = Path(argv[2])
        for row in pictures:
            row['sha256'] = cut(row, folder)
        with open(PICTURES, 'w', encoding='utf-8', newline='') as f:
            w = csv.DictWriter(f, pictures[0].keys(), lineterminator='\n')
            w.writeheader()
            w.writerows(pictures)
    ids = [r['picture'] for r in pictures]
    if len(set(ids)) != len(ids):
        sys.exit('a picture is listed twice')
    unused = sorted({p.stem for p in IMG.glob('*')} - set(ids))
    if unused:
        sys.exit(f'app/img/eht holds pictures that are not in the list: {unused}')
    images = []
    for place in places:
        ra, dec = float(place['ra']), float(place['dec'])
        box = [[round(ra + x * DOT, 7), round(dec + y * DOT, 7)] for x, y in ((1, 1), (-1, 1), (-1, -1), (1, -1))]
        own = []
        for row in (r for r in pictures if r['place'] == place['id']):
            missing = [k for k in ('label', 'published', 'credit', 'page', 'note', 'sha256') if not row[k]]
            if missing or row['kind'] not in KINDS:
                sys.exit(f"{row['picture']}: missing {missing} or unknown kind '{row['kind']}'")
            width, height = jpeg_size(IMG / f"{row['picture']}.jpg")
            own.append({'image': row['picture'], 'file': f"img/eht/{row['picture']}.jpg", 'width': width, 'height': height,
                        **{k: row[k] for k in ('kind', 'label', 'title', 'published', 'credit', 'page', 'note')}, 'corners': box})
        if not own:
            sys.exit(f"{place['id']}: no pictures")
        images.append({'id': place['id'], 'name': place['name'], 'basis': 'object', 'ra': ra, 'dec': dec, 'fov': float(place['fov']),
                       'w': 2 * DOT, 'h': 2 * DOT, 'outline': [box], 'pictures': own})
    if sum(len(i['pictures']) for i in images) != len(pictures):
        sys.exit('a picture is for a place that is not listed')
    doc = {'source': 'Event Horizon Telescope papers and press releases, CC BY 4.0; see tools/eht/pictures.csv',
           'built': dt.date.today().isoformat(), 'images': images}
    OUT_FILE.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f"{OUT_FILE.relative_to(ROOT)}: {len(images)} objects, {len(pictures)} pictures, "
          f"{sum(p.stat().st_size for p in IMG.glob('*.jpg')) / 1e6:.1f} MB of JPEGs")
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
