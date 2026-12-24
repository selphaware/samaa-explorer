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
    seen = []
    p.on('requestfinished', lambda r: seen.append((r.url, round(r.timing['responseEnd'] / 1000, 1))) if 'unistra' in r.url else None)
    p.on('requestfailed', lambda r: seen.append((r.url, r.failure)) if 'unistra' in r.url else None)
    def go(tag, h, layout, blocked=False):
        block['on'] = blocked; seen.clear(); p.goto('about:blank'); p.goto(BASE + '/index.html'); p.evaluate(f"() => localStorage.setItem('samaa.layout', '{layout}')"); p.goto('about:blank'); p.goto(BASE + '/index.html#' + h + '&hips=CDS%2FP%2FDSS2%2Fcolor'); t = time.time()
        try: p.wait_for_selector('#image-panel[data-source]:not([aria-busy])', timeout=100000)
        except Exception as e: print(tag, 'timed out')
        p.wait_for_timeout(700)
        print(tag, layout, round(time.time() - t, 1), 's |', p.get_attribute('#image-panel', 'data-source'), '|', p.inner_text('#image-error').replace('\n', ' ')[-110:], flush=True)
        for u, d in seen:
            if 'hips2fits' in u and 'DSS2' not in u: print('     ', u.split('?')[1][:230], d)
        r = [d for u, d in seen if 'Norder' in u]; print('      tiles', len(r), 'slowest', max([x for x in r if not isinstance(x, str)], default=None), 'failed', len([x for x in r if isinstance(x, str)]), flush=True)
        p.evaluate("() => document.querySelector('#image-panel').scrollIntoView()"); p.wait_for_timeout(200); p.screenshot(path=OUT / f'{tag}_{layout}.png')
    R = 'ra=270.6&dec=-23.7&fov=2'
    for n in range(2):
        for layout in ('side-by-side', 'tabs'): go(f'rubin{n}', R, layout)
    for layout in ('side-by-side', 'tabs'): go('rubintiles', R, layout, True)
    b.close()
for f in sorted(OUT.glob('*.png')):
    i = Image.open(f).convert('RGB'); i.thumbnail((1100, 1100)); o = io.BytesIO(); i.save(o, 'JPEG', quality=72); t = base64.b64encode(gzip.compress(o.getvalue())).decode()
    for k in range(0, len(t), 30000): print(f'FILE|{f.stem}.jpg|{t[k:k+30000]}', flush=True)
