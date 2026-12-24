import sys, re, time, os, io
from PIL import Image, ImageDraw
exec(open('probe/solarshots.py').read().split('if __name__')[0])
REAL = os.environ.get('REAL') == '1'
ok = True
def chk(c, m):
    global ok; print(('PASS  ' if c else 'FAIL  ') + m, flush=True); ok = ok and bool(c)
mode = {'service': 'ok', 'tiles': 'ok'}; log = []
def cut(route, request):
    u = request.url; svc = 'hips2fits' in u; log.append(('service' if svc else 'tiles' if 'Norder' in u else 'other', u))
    m = mode['service' if svc else 'tiles'] if (svc or 'Norder' in u) else 'ok'
    if m == 'hang': return
    if m != 'ok': return route.fulfill(status=int(m), headers={'access-control-allow-origin': '*'}, body='{}')
    if REAL and not svc: return route.continue_()
    if 'Norder' in u:
        im = Image.new('RGB', (512, 512), (20, 24, 60)); ImageDraw.Draw(im).ellipse((200, 100, 380, 280), fill=(240, 200, 150)); o = io.BytesIO(); im.save(o, 'PNG' if u.endswith('png') else 'JPEG'); return route.fulfill(status=200, content_type='image/png' if u.endswith('png') else 'image/jpeg', headers={'access-control-allow-origin': '*'}, body=o.getvalue())
    cds(route, request) if cds.__code__.co_argcount == 2 else cds(route)
def go(p, h): p.goto('about:blank'); p.goto(BASE + '/index.html#' + h)
def done(p, t=45000): t0 = time.time(); p.wait_for_selector('#image-panel:not([aria-busy])', timeout=t); p.wait_for_timeout(300); return time.time() - t0
M42 = 'ra=83.8201&dec=-5.3876&fov=1&hips=CDS%2FP%2FDSS2%2Fcolor'
with sync_playwright() as pw:
    b = pw.chromium.launch(); ctx = b.new_context(viewport={"width": 1536, "height": 900}, locale='en-GB', timezone_id='Europe/London'); p = ctx.new_page(); p.route('**/*.unistra.fr/**', cut)
    alert = lambda: p.inner_text('#image-error'); shown = lambda: p.eval_on_selector('#sky-image', 'i => !i.hidden && i.naturalWidth')
    if not REAL:
        go(p, M42); done(p); chk(shown() and not alert() and not [1 for k, _ in log if k == 'tiles'], 'service fine: its picture, no tiles asked for'); chk('hips2fits' in p.inner_text('#image-caption'), 'credited')
    mode['service'] = '500'; log.clear(); go(p, M42); t = done(p); a = alert(); print('   ', round(t, 1), 's |', a); chk(shown(), 'service says 500: a picture all the same'); chk(re.search('hips2fits', a) and re.search(r'\b500\b', a), 'and an alert naming service and status'); chk(p.get_attribute('#image-error', 'data-tone') == 'note', 'in the calm tone'); chk('HiPS tiles provided by CDS' in p.inner_text('#image-caption'), 'credit is the tiles’'); print('    tiles', len([1 for k, _ in log if k == 'tiles'])); p.screenshot(path=OUT / 'c500.png')
    mode['service'] = 'hang'; go(p, M42); p.evaluate('1'); t = done(p); print('   ', round(t, 1), 's |', alert()); chk(shown() and 'has not answered' in alert() and 4 < t < (28 if REAL else 14), 'service silent: drawn here after 5 s'); p.fill('#ra', '84.5'); p.click('#explore'); t = done(p); print('    second', round(t, 1), 's'); chk(shown() and t < (9 if REAL else 3.5), 'the next one sooner')
    for name, h in [('yamal', 'ra=14.0001&dec=-7.25353&fov=1'), ('voyager1', 'ra=258.45&dec=12.4&fov=0.5'), ('ngc4449', 'ra=187.0463&dec=44.0936&fov=0.1'), ('m8rubin', 'ra=270.6&dec=-23.7&fov=2'), ('crab_ps', 'ra=83.633&dec=22.0145&fov=0.15')]:
        go(p, h + '&hips=CDS%2FP%2FDSS2%2Fcolor'); t = done(p); print('   ', name, round(t, 1), 's |', alert()[:150], '|', p.inner_text('#image-caption')[-190:].replace('\n', ' ')); chk(shown(), f'{name}: a picture'); p.wait_for_timeout(200); p.screenshot(path=OUT / f'c_{name}.png')
    mode['tiles'] = '503'; go(p, M42); mode['service'] = '500'; go(p, M42); done(p); print('   ', alert()); chk('No picture from CDS' in p.inner_text('#image-panel') and 'survey tiles returned HTTP 503' in alert() and '500' in alert() and 'This site is working normally' in alert(), 'both fail: says it is CDS, not this site, and names both')
    p.screenshot(path=OUT / 'c_none.png'); chk(p.get_attribute('#image-error', 'data-tone') == '', 'as an error')
    ctx.set_offline(True); p.click('#explore'); done(p); print('   ', alert()); chk('offline' in alert() and 'CDS is not sending' not in alert(), 'offline: does not blame CDS'); ctx.set_offline(False)
    mode.update(service='ok', tiles='ok')
    if not REAL: log.clear(); p.click('#explore'); done(p); chk(shown() and not alert(), 'service back: used again')
    b.close()
print('CUTOUT CHECK', 'OK' if ok else 'FAILED')
import base64, gzip
for f in sorted(OUT.glob('c*.png')):
    i = Image.open(f).convert('RGB').crop((770, 280, 1536, 900)); o = io.BytesIO(); i.save(o, 'JPEG', quality=72); t = base64.b64encode(gzip.compress(o.getvalue())).decode()
    for k in range(0, len(t), 30000): print(f"FILE|{f.stem}.jpg|{t[k:k+30000]}", flush=True)
