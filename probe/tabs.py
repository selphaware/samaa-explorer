import io, sys, time, base64, gzip, threading, urllib.request, urllib.parse, math
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import numpy as np
from PIL import Image
sys.path.insert(0, str(Path(__file__).parent)); import stand
from playwright.sync_api import sync_playwright
APP, OUT = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
def cut(**k):
    q = dict(projection='TAN', coordsys='icrs', format='jpg'); q.update(k)
    for i in range(3):
        try: return np.asarray(Image.open(io.BytesIO(urllib.request.urlopen('https://alasky.cds.unistra.fr/hips-image-services/hips2fits?' + urllib.parse.urlencode(q), timeout=90).read())).convert('L')).astype(float)
        except Exception as e: err = e; print('   retry', e, flush=True)
    raise err
wide = lambda f, a: 2 * math.degrees(math.atan(math.tan(math.radians(f / 2)) * a))
for name, ra, dec, f, rot in [('m31', 10.68470833, 41.26875, 1.5, 0), ('m42 turned', 83.8201, -5.3876, 1.0, 27), ('10 degrees', 56.6, 24.1, 10, 0)]:
    try:
        w, h = 1200, 600
        A = cut(hips='CDS/P/DSS2/color', ra=ra, dec=dec, fov=round(wide(f, 2), 5), width=w, height=h, rotation_angle=rot)
        B = cut(hips='CDS/P/DSS2/color', ra=ra, dec=dec, fov=f, width=h, height=h, rotation_angle=rot)
        C = A[:, 300:900]; c = lambda a, b: np.corrcoef(a.ravel(), b.ravel())[0, 1]
        print(name, A.shape, 'middle of the wide one against the square one: r =', round(c(C, B), 4), '| shifted 2 px', round(c(C[:, 2:], B[:, :-2]), 4), flush=True)
    except Exception as e: print(name, 'failed', e)
class H(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png"}
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(H, directory=str(APP))); threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://localhost:{srv.server_address[1]}"
block = {'on': False}
with sync_playwright() as pw:
    b = pw.chromium.launch(); ctx = b.new_context(viewport={'width': 1920, 'height': 1080}, reduced_motion='reduce'); p = ctx.new_page()
    p.on('pageerror', lambda e: print('PAGE ERROR', e))
    p.route('**/simbad/sim-tap/sync*', stand.tap)
    p.route('**/hips-image-services/hips2fits*', lambda r: r.fulfill(status=500, headers={'access-control-allow-origin': '*'}, body='') if block['on'] else r.continue_())
    p.goto(BASE + '/index.html'); p.wait_for_timeout(800); p.click('#layout-tabs'); p.wait_for_timeout(500)
    def go(tag, h, blocked=False):
        block['on'] = blocked; p.goto('about:blank'); p.goto(BASE + '/index.html#' + h + '&hips=CDS%2FP%2FDSS2%2Fcolor'); t = time.time()
        try: p.wait_for_selector('#image-panel[data-source]:not([aria-busy])', timeout=100000)
        except Exception as e: print(tag, 'timed out')
        p.wait_for_timeout(700); p.evaluate("() => document.querySelector('#image-panel').scrollIntoView()"); p.wait_for_timeout(200)
        print(tag, round(time.time() - t, 1), 's |', p.inner_text('#image-error')[:120].replace('\n', ' '), '|', [l for l in p.inner_text('#image-caption').splitlines() if 'FoV' in l or 'bar' in l], p.evaluate("() => [document.querySelector('#sky-image').naturalWidth, document.querySelector('#sky-image').naturalHeight]"), flush=True)
        p.screenshot(path=OUT / f'{tag}.png')
    go('m31', 'ra=10.68470833&dec=41.26875&fov=1.5&preset=m31')
    p.click('#layout-side'); p.wait_for_timeout(9000); print('side', p.evaluate("() => [document.querySelector('#sky-image').naturalWidth, document.querySelector('#sky-image').naturalHeight]")); p.screenshot(path=OUT / 'm31side.png')
    p.click('#layout-tabs'); p.wait_for_timeout(9000); print('tabs', p.evaluate("() => [document.querySelector('#sky-image').naturalWidth, document.querySelector('#sky-image').naturalHeight]"))
    go('m31tiles', 'ra=10.68470833&dec=41.26875&fov=1.5&preset=m31', True)
    go('webb', 'ra=187.0463&dec=44.0936&fov=0.1')
    go('webbwide', 'ra=274.7&dec=-13.85&fov=0.2')
    go('webbtiles', 'ra=187.0463&dec=44.0936&fov=0.1', True)
    go('rubin', 'ra=270.6&dec=-23.7&fov=2')
    b.close()
for f in sorted(OUT.glob('*.png')):
    i = Image.open(f).convert('RGB'); i.thumbnail((1100, 1100)); o = io.BytesIO(); i.save(o, 'JPEG', quality=72); t = base64.b64encode(gzip.compress(o.getvalue())).decode()
    for k in range(0, len(t), 30000): print(f'FILE|{f.stem}.jpg|{t[k:k+30000]}', flush=True)
