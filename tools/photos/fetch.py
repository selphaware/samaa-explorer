"""Downloads candidate photographs of planets and moons from NASA's image library (images.nasa.gov).

    python tools/photos/fetch.py OUT [sheet|final]

`sheet` prints one contact sheet of every candidate in photos.csv, to be looked at before choosing.
`final` prints each photograph at the size the page uses, with NASA's own title, date and credit.
Only images whose NASA record names no outside copyright are to be listed in photos.csv.
"""
import base64
import csv
import io
import json
import pathlib
import sys
import urllib.parse
import urllib.request

from PIL import Image, ImageDraw

HERE = pathlib.Path(__file__).resolve().parent
AGENT = {'User-Agent': 'samaa-explorer (https://github.com/selphaware/samaa-explorer)'}
SIZE = 800
Image.MAX_IMAGE_PIXELS = None


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=120) as response:
        return response.read()


def record(nasa_id):
    found = json.loads(get('https://images-api.nasa.gov/search?' + urllib.parse.urlencode({'nasa_id': nasa_id})))
    data = found['collection']['items'][0]['data'][0]
    files = json.loads(get('https://images-api.nasa.gov/asset/' + urllib.parse.quote(nasa_id)))['collection']['items']
    hrefs = [f['href'].replace('http://', 'https://') for f in files]
    order = ['~large.jpg', '~orig.jpg', '~medium.jpg', '~orig.png', '~orig.tif', '~small.jpg']
    href = next(h for end in order for h in hrefs if h.lower().endswith(end))
    return data, href


def framed(image, margin=0.06):
    """The picture cut to the body in it (whatever is not black), with a little space around."""
    small = image.convert('L')
    small.thumbnail((160, 160))
    box = small.point(lambda v: 255 if v > 26 else 0).getbbox()
    if not box:
        return image
    k = image.width / small.width
    left, top, right, bottom = (v * k for v in box)
    pad = margin * max(right - left, bottom - top)
    return image.crop((max(0, round(left - pad)), max(0, round(top - pad)),
                       min(image.width, round(right + pad)), min(image.height, round(bottom + pad))))


def emit(name, blob):
    text = base64.b64encode(blob).decode()
    for i in range(0, len(text), 4000):
        print(f'FILE|{name}|{text[i:i + 4000]}')


def main():
    out = pathlib.Path(sys.argv[1])
    mode = sys.argv[2] if len(sys.argv) > 2 else 'sheet'
    out.mkdir(parents=True, exist_ok=True)
    rows = list(csv.DictReader(open(HERE / 'photos.csv', encoding='utf-8')))
    tiles, meta = [], {}
    for row in rows:
        try:
            data, href = record(row['nasa_id'])
            image = Image.open(io.BytesIO(get(href)))
            image = image.convert('RGB')
        except Exception as err:  # noqa: BLE001 - a missing candidate is reported and skipped
            print(f"PHOTO {row['body']} {row['nasa_id']}: FAILED {err!r}"[:200], flush=True)
            continue
        credit = data.get('secondary_creator') or data.get('photographer') or data.get('center')
        print(f"PHOTO {row['body']} {row['nasa_id']}: {image.size} {data.get('date_created', '')[:10]} | {data.get('title')} | {credit}", flush=True)
        if mode == 'sheet':
            image.thumbnail((190, 190))
            tiles.append((f"{row['body']} {row['nasa_id']}", image))
            continue
        box = [int(v) for v in row['crop'].split()] if row.get('crop') else None
        if box:  # left top right bottom, per mille of the picture
            w, h = image.size
            image = image.crop([box[0] * w // 1000, box[1] * h // 1000, box[2] * w // 1000, box[3] * h // 1000])
        if row.get('fit') != 'no':
            image = framed(image)
        # A square with the picture whole inside it, on the black it was taken against.
        scale = SIZE / max(image.size)
        image = image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
        square = Image.new('RGB', (SIZE, SIZE))
        square.paste(image, ((SIZE - image.width) // 2, (SIZE - image.height) // 2))
        image = square
        buffer = io.BytesIO()
        image.save(buffer, 'JPEG', quality=80, optimize=True, progressive=True)
        emit(f"{row['body']}.jpg", buffer.getvalue())
        meta[row['body']] = {'nasa_id': row['nasa_id'], 'title': data.get('title'), 'date': data.get('date_created', '')[:10],
                             'credit': credit,
                             'description': (data.get('description') or '')[:600]}
    if mode == 'sheet':
        across = 9
        sheet = Image.new('RGB', (across * 200, (len(tiles) + across - 1) // across * 214), '#202020')
        draw = ImageDraw.Draw(sheet)
        for i, (label, image) in enumerate(tiles):
            x, y = i % across * 200, i // across * 214
            sheet.paste(image, (x + 5 + (190 - image.width) // 2, y + 18 + (190 - image.height) // 2))
            draw.text((x + 6, y + 4), label, fill='#ffd070')
        buffer = io.BytesIO()
        sheet.save(buffer, 'JPEG', quality=70)
        emit('sheet.jpg', buffer.getvalue())
    else:
        emit('photos.json', json.dumps(meta, ensure_ascii=False).encode())


main()
