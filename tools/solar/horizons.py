"""Small client for JPL's Horizons API: one request at a time, as JPL asks, with retries.

Documentation: https://ssd-api.jpl.nasa.gov/doc/horizons.html
Vectors come back in the ICRF frame, in kilometres (and km/s), at TDB times.
"""
import re
import time
import urllib.error
import urllib.parse
import urllib.request

API = 'https://ssd.jpl.nasa.gov/api/horizons.api'
AGENT = 'samaa-explorer data builder (https://github.com/selphaware/samaa-explorer)'


class NoEphemeris(Exception):
    """Horizons has no positions for (all of) the span asked for. `after` / `before`: its limits, as text."""

    def __init__(self, message, after=None, before=None):
        super().__init__(message)
        self.after = after
        self.before = before


def query(params, tries=4):
    url = API + '?' + urllib.parse.urlencode({'format': 'text', **params}, quote_via=urllib.parse.quote)
    for attempt in range(tries):
        try:
            request = urllib.request.Request(url, headers={'User-Agent': AGENT})
            with urllib.request.urlopen(request, timeout=120) as response:
                return response.read().decode('utf-8', 'replace')
        except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
            if attempt == tries - 1:
                raise
            print(f'  Horizons: {err}; trying again', flush=True)
            time.sleep(10 * (attempt + 1))


def table(text):
    """The rows between $$SOE and $$EOE, or the reason there are none."""
    if '$$SOE' in text:
        return text.split('$$SOE')[1].split('$$EOE')[0].strip().splitlines()
    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not set(ln.strip()) <= {'*'}]
    message = ' '.join(ln for ln in lines if not ln.startswith('API '))[:400]
    after = re.search(r'after A\.D\. (\S+ \S+)', message)
    before = re.search(r'prior to A\.D\. (\S+ \S+)', message)
    raise NoEphemeris(message, after and after.group(1), before and before.group(1))


def vectors(body, center, start, stop, steps, light_time=False, velocity=False):
    """[(jd_tdb, x, y, z[, vx, vy, vz])], km and km/s, `steps` equal intervals from start to stop (JD, TDB)."""
    text = query({
        'COMMAND': f"'{body}'", 'OBJ_DATA': "'NO'", 'MAKE_EPHEM': "'YES'", 'EPHEM_TYPE': "'VECTORS'",
        'CENTER': f"'{center}'", 'START_TIME': f"'JD{start:.6f}'", 'STOP_TIME': f"'JD{stop:.6f}'",
        'STEP_SIZE': f"'{steps}'", 'VEC_TABLE': "'2'" if velocity else "'1'",
        'VEC_CORR': "'LT'" if light_time else "'NONE'", 'REF_PLANE': "'FRAME'", 'REF_SYSTEM': "'ICRF'",
        'OUT_UNITS': "'KM-S'", 'CSV_FORMAT': "'YES'",
    })
    rows = []
    for line in table(text):
        cells = [c.strip() for c in line.split(',')]
        rows.append((float(cells[0]), *(float(c) for c in cells[2:8 if velocity else 5])))
    return rows


def major_bodies():
    """Horizons' own list of planets, moons, spacecraft and points: [(id, name, designation, aliases)]."""
    text = query({'COMMAND': "'MB'"})
    out = []
    started = False
    for line in text.splitlines():
        if re.match(r'\s*-{5,}\s+-{5,}', line):
            started = True
            continue
        if not started:
            continue
        m = re.match(r'\s{0,9}(-?\d+)\s\s?(.{34,35})\s?(.{0,12})(.*)$', line.ljust(70))
        if m:
            out.append((int(m.group(1)), m.group(2).strip(), m.group(3).strip(), m.group(4).strip()))
        elif 'Number of matches' in line:
            break
    return out
