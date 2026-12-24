"""Stand-in hips2fits image and SIMBAD TAP responses for local browser tests."""
import io, json, random, re
from urllib.parse import urlparse, parse_qs
from PIL import Image, ImageDraw, ImageFilter

def fake_image():
    rnd = random.Random(7)
    im = Image.new("RGB", (800, 800), (6, 7, 12))
    glow = Image.new("RGB", (800, 800), (0, 0, 0)); g = ImageDraw.Draw(glow)
    g.ellipse((180, 290, 620, 510), fill=(120, 105, 90)); g.ellipse((330, 360, 470, 440), fill=(250, 235, 200))
    glow = glow.rotate(35).filter(ImageFilter.GaussianBlur(40))
    im = Image.blend(im, glow, 0.8); d = ImageDraw.Draw(im)
    for _ in range(900):
        x, y = rnd.randrange(800), rnd.randrange(800); r = rnd.choice([0, 0, 0, 1, 1, 2]); c = rnd.randrange(120, 255)
        d.ellipse((x - r, y - r, x + r, y + r), fill=(c, c, min(255, c + 20)))
    b = io.BytesIO(); im.save(b, "JPEG", quality=85); return b.getvalue()
IMG = fake_image()

TYPES = ["Star", "Red Supergiant Candidate", "Globular Cluster", "HII Region", "Classical Nova", "X-ray Source", "Planetary Nebula", "Long-Period Variable", "Cepheid", "Galaxy", "Supernova Remnant", "Radio Source"]
def tap(route, request):
    q = parse_qs(urlparse(request.url).query).get("QUERY", [""])[0]
    rnd = random.Random(3)
    if "GROUP BY" in q:
        data = [[t, n] for t, n in zip(TYPES + [None], [4728, 3871, 2540, 1997, 1203, 990, 870, 640, 500, 320, 120, 80, 40])]
        body = {"metadata": [{"name": "otype_desc"}, {"name": "n"}], "data": data}
    else:
        m = re.search(r"CIRCLE\('ICRS', ([\d.+-]+), ([\d.+-]+), ([\d.]+)\)", q); ra, dec, r = map(float, m.groups())
        refs = sorted([13839, 2254, 1378] + [rnd.randrange(30, 900) for _ in range(197)], reverse=True)
        ids = ["M  31", "M  32", "M 110"] + [f"[STANDIN] J00{rnd.randrange(3000,4800)}+41{rnd.randrange(1000,5999)}" for _ in range(197)]
        data = [[ids[i], "*", rnd.choice(TYPES), refs[i], ra + rnd.uniform(-r, r), dec + rnd.uniform(-r, r), rnd.uniform(0, r)] for i in range(200)]
        body = {"metadata": [{"name": n} for n in ["main_id", "otype", "otype_desc", "nbref", "ra", "dec", "sep_deg"]], "data": data}
    route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(body))

