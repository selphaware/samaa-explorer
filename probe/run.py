import base64, functools, gzip, http.server, io, pathlib, shutil, threading
import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright
root = pathlib.Path('app'); shutil.copy('probe/page.html', root / 'probe.html')
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8799), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
D, P, M, W, R = 'CDS/P/DSS2/color', 'CDS/P/PanSTARRS/DR1/color-z-zg-g', 'CDS/P/2MASS/color', 'CDS/P/JWST/EPO', 'CDS/P/Rubin/FirstLook'
CASES = [
  ('m31', D, 10.68470833, 41.26875, 1, 0, 800, 'jpg'), ('yamal', D, 14.0001, -7.25353, 1, 0, 800, 'jpg'), ('voyager1', D, 258.4, 12.4, 0.5, 0, 800, 'jpg'),
  ('pole_n', D, 37.95, 89.26, 3, 0, 800, 'jpg'), ('pole_s', D, 120, -89.6, 2, 0, 800, 'jpg'), ('cap_edge', D, 90.0, 41.81, 5, 0, 800, 'jpg'), ('cap_edge_s', D, 180.0, -41.9, 2, 0, 800, 'jpg'),
  ('zero', D, 0.02, 0.01, 1.5, 0, 800, 'jpg'), ('wide', D, 83.8, -5.39, 10, 0, 1000, 'jpg'), ('small', D, 83.8201, -5.3876, 0.05, 0, 800, 'jpg'),
  ('ps', P, 202.47, 47.195, 0.25, 0, 800, 'jpg'), ('2mass', M, 266.4, -29.0, 1, 0, 800, 'jpg'), ('crux', D, 186.6, -63.1, 1.0, 0, 1600, 'jpg'),
  ('ngc4449', W, 187.0463, 44.0936, 0.05, 20, 1200, 'png'), ('trifid', R, 270.6, -23.7, 2, 0, 1200, 'png'),
]
def im(b): return np.asarray(Image.open(io.BytesIO(base64.b64decode(b))).convert('RGBA')).astype(float)
def shift(a, b):  # b against a, by phase correlation with sub-pixel peak
    a = a - a.mean(); b = b - b.mean(); w = np.outer(np.hanning(a.shape[0]), np.hanning(a.shape[1])); F = np.fft.fft2(a * w) * np.conj(np.fft.fft2(b * w)); c = np.fft.ifft2(F / (np.abs(F) + 1e-3 * np.abs(F).max())).real
    y, x = np.unravel_index(c.argmax(), c.shape); n, m = c.shape
    def peak(l, k, r): d = l - 2 * k + r; return 0 if d == 0 else (l - r) / (2 * d)
    dy = peak(c[y - 1, x], c[y, x], c[(y + 1) % n, x]); dx = peak(c[y, x - 1], c[y, x], c[y, (x + 1) % m])
    return ((x + dx + m / 2) % m - m / 2, (y + dy + n / 2) % n - n / 2)
LAYOUTS = {'uv': 'v * TILE + u', 'vu': 'u * TILE + v', 'Uv': 'v * TILE + (TILE - 1 - u)', 'uV': '(TILE - 1 - v) * TILE + u', 'UV': '(TILE - 1 - v) * TILE + (TILE - 1 - u)', 'Vu': 'u * TILE + (TILE - 1 - v)', 'vU': '(TILE - 1 - u) * TILE + v', 'VU': '(TILE - 1 - u) * TILE + (TILE - 1 - v)'}
js = root / 'js/hips.js'; src = js.read_text(); line = '  return (TILE - 1 - u) * TILE + v;'; assert line in src
best = {}
with sync_playwright() as pw:
    b = pw.chromium.launch()
    for key, expr in LAYOUTS.items():
        js.write_text(src.replace(line, f'  return {expr};')); p = b.new_context().new_page(); p.goto('http://127.0.0.1:8799/probe.html'); p.wait_for_function('window.ready')
        r = p.evaluate('([h, f, s, t]) => window.both(h, f, s, t)', [D, {'ra': 10.68470833, 'dec': 41.26875, 'fov': 1, 'rotation': 0}, 800, 'jpg'])
        g = lambda k: np.asarray(Image.open(io.BytesIO(base64.b64decode(r[k]))).convert('L')).astype(float).ravel(); best[key] = np.corrcoef(g('theirs'), g('mine'))[0, 1]; p.close()
    b.close()
print('RESULT layouts', {k: round(v, 4) for k, v in best.items()}); key = max(best, key=best.get); js.write_text(src.replace(line, f'  return {LAYOUTS[key]};')); print('RESULT using', key)
with sync_playwright() as pw:
    b = pw.chromium.launch(); p = b.new_page(); p.on('console', lambda m: print('console', m.text[:200])); p.goto('http://127.0.0.1:8799/probe.html'); p.wait_for_function('window.ready')
    for name, hips, ra, dec, fov, rot, size, fmt in CASES:
        r = p.evaluate('([h, f, s, t]) => window.both(h, f, s, t)', [hips, {'ra': ra, 'dec': dec, 'fov': fov, 'rotation': rot}, size, fmt])
        line = f"{name}: order {r['order']}, {r['tiles']} tiles, mine {r['mineMs']} ms {r.get('mineError','')}, hips2fits {r['theirsMs']} ms {r.get('theirsError','')}"
        if 'mine' in r and 'theirs' in r:
            A, B = im(r['theirs']), im(r['mine']); g = lambda I: I[..., :3].mean(2) * I[..., 3] / 255
            a, c = g(A), g(B); h = size // 2
            parts = [shift(a[y:y + h, x:x + h], c[y:y + h, x:x + h]) for y in (0, h) for x in (0, h)]
            line += f" | shape {A.shape} {B.shape} corr {np.corrcoef(a.ravel(), c.ravel())[0,1]:.4f} | shift per quarter px " + ' '.join(f'({x:+.2f},{y:+.2f})' for x, y in parts) + f' | brightness {a.mean():.1f} {c.mean():.1f}'
        print('RESULT', line, flush=True)
        for k in ('mine', 'theirs'):
            if k in r and name in ('m31', 'ngc4449', 'trifid', 'pole_n', 'crux', 'zero'):
                i = Image.open(io.BytesIO(base64.b64decode(r[k]))); bg = Image.new('RGBA', i.size, (60, 0, 60, 255)); i = Image.alpha_composite(bg, i.convert('RGBA')).convert('RGB').resize((400, 400)); o = io.BytesIO(); i.save(o, 'JPEG', quality=80)
                print(f"FILE|{name}_{k}.jpg|{base64.b64encode(gzip.compress(o.getvalue())).decode()}")
    b.close()
