import io, json, sys, threading, datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from playwright.sync_api import sync_playwright
import stand
APP = Path(sys.argv[1]).resolve(); OUT = Path(sys.argv[2]).resolve(); OUT.mkdir(parents=True, exist_ok=True)
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; "
       "connect-src 'self' https://alasky.cds.unistra.fr https://alaskybis.cds.unistra.fr https://simbad.cds.unistra.fr; "
       "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
class H(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png"}
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP); super().end_headers()
srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(H, directory=str(APP))); threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://localhost:{srv.server_address[1]}"
def cds(route, request):
    u = request.url
    if "simbad" in u: return stand.tap(route, request)
    if "hips2fits" in u: return route.fulfill(status=200, content_type="image/jpeg", headers={"access-control-allow-origin": "*"}, body=stand.IMG)
    return route.abort()
def open_page(b, vp, mobile=False, when="2026-12-24T12:00:00Z", reduce=True, tz="Europe/London"):
    ctx = b.new_context(viewport=vp, device_scale_factor=2 if mobile else 1, is_mobile=mobile, has_touch=mobile, reduced_motion="reduce" if reduce else "no-preference", timezone_id=tz, locale="en-GB")
    p = ctx.new_page(); p.errs = []; p.reqs = []
    p.on("console", lambda m: p.errs.append(m.text) if m.type == "error" else None); p.on("pageerror", lambda e: p.errs.append(str(e)))
    p.on("request", lambda r: p.reqs.append(r.url))
    p.route("**/*.unistra.fr/**", cds)
    p.clock.set_fixed_time(datetime.datetime.fromisoformat(when.replace("Z", "+00:00")))
    p.goto(BASE + "/index.html"); p.wait_for_selector('[data-layer=exo] ul li', state='attached'); p.wait_for_timeout(500)
    return p
def find(p, name, wait=600):
    p.fill('#object-search', name); p.wait_for_timeout(80); p.press('#object-search', 'Enter'); p.wait_for_timeout(wait)
if __name__ == "__main__":
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        p = open_page(b, {"width": 1536, "height": 900})
        m = p.locator('#skymap')
        find(p, "sun"); p.click('#skymap-whole'); p.wait_for_timeout(300); m.screenshot(path=OUT / "1.png")
        find(p, "jupiter"); [ (p.click('#skymap-zoom-out'), p.wait_for_timeout(60)) for _ in range(3)]; p.wait_for_timeout(200); m.screenshot(path=OUT / "2.png")
        find(p, "saturn"); [ (p.click('#skymap-zoom-in'), p.wait_for_timeout(60)) for _ in range(3)]; p.wait_for_timeout(200); m.screenshot(path=OUT / "3.png")
        print(p.errs)
        b.close()
