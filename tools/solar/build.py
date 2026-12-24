"""Collects the positions of the solar system's planets, moons and spacecraft, and the stars known to
have planets, and writes them small enough for the sky map to compute any moment in the browser.

    python tools/solar/build.py OUT [planets] [moons] [spacecraft] [exoplanets] [check]

Sources: JPL Horizons (positions, ICRF, as seen from the centre of the Earth) and the NASA Exoplanet
Archive (table pscomppars). Nothing here is hand-typed except the lists of what to include
(bodies.csv, spacecraft.csv), the colours, and radii used only to draw discs.

Every fitted position is compared with JPL's; the largest miss of each object is kept in the files as
`miss` (arcseconds as seen from the Earth) and printed. `check` writes positions JPL gives for moments
the fits never saw, for testing the page itself.

    python tools/solar/build.py OUT craft

collects again only the spacecraft whose published tracks end inside the span, into craft.json: missions
publish them a few weeks or months ahead. .github/workflows/live-data.yml runs it every week.
"""
import base64
import csv
import datetime
import gzip
import io
import json
import math
import pathlib
import random
import re
import sys
import urllib.parse
import urllib.request

import numpy as np

import fit
from horizons import AGENT, NoEphemeris, major_bodies, query, table, vectors

HERE = pathlib.Path(__file__).resolve().parent
T0 = 2461375.5          # 2026-12-01 00:00 TDB
SPAN = 1127.0           # days, to 2030-01-01
AU = 149597870.7
ARCSEC = math.pi / 648000
EARTH = '500@399'

# Nearest each planet comes to the Earth in the span (AU, rounded down): a miss in km becomes an angle.
PLANETS = {4: ('mars', 499, 0.6), 5: ('jupiter', 599, 4.2), 6: ('saturn', 699, 8.0), 7: ('uranus', 799, 18.0),
           8: ('neptune', 899, 28.7), 9: ('pluto', 999, 33.5)}
# Moons of smaller worlds that Horizons follows: (moon, primary, the primary's id here, AU)
OUTER_MOONS = [(120136199, 920136199, 'eris', 94, 'Dysnomia'), (120050000, 920050000, 'quaoar', 41, 'Weywot'),
               (120090482, 920090482, 'orcus', 46, 'Vanth'), (120065803, 920065803, 'didymos', 0.5, 'Dimorphos'),
               (120000617, 920000617, 'patroclus', 4, 'Menoetius')]


def rows_of(name):
    with open(HERE / name, encoding='utf-8') as f:
        return list(csv.DictReader(f))


def julian(text):
    """'2027-MAR-01 00:01:09.1854' as a Julian date."""
    date, clock = text.split()
    y, m, d = date.split('-')
    month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split().index(m.upper()) + 1
    h, mi, s = (clock.split(':') + ['0', '0'])[:3]
    days = datetime.date(int(y), month, int(d)).toordinal() + 1721424.5
    return days + (int(h) + (int(mi) + float(s) / 60) / 60) / 24


def coverage(command):
    """The part of the span Horizons has positions for, in days from T0."""
    start, stop = 0.0, SPAN
    for _ in range(4):
        try:
            vectors(command, EARTH, T0 + start, T0 + stop, 1)
            return start, stop
        except NoEphemeris as err:
            if err.after:
                stop = min(stop, math.floor((julian(err.after) - T0) * 24 - 0.1) / 24)
            elif err.before:
                start = max(start, math.ceil((julian(err.before) - T0) * 24 + 0.1) / 24)
            else:
                raise
            if stop - start < 2:
                raise
    raise RuntimeError(f'no agreed span for {command}')


def seen_from_earth(command, tol_arcsec, floor_km, first_steps_per_day):
    """Pieces for a body's direction and distance from the Earth's centre (light time included)."""
    start, stop = coverage(command)
    per_day = first_steps_per_day
    while True:
        steps = min(88000, max(40, round((stop - start) * per_day)))
        data = np.array(vectors(command, EARTH, T0 + start, T0 + stop, steps, light_time=True))
        t = data[:, 0] - T0
        xyz = data[:, 1:4]
        dist = np.linalg.norm(xyz, axis=1)
        tol = np.maximum(tol_arcsec * ARCSEC * dist, floor_km)
        try:
            pieces = fit.chebyshev(t, xyz, tol, accept_jumps=per_day >= 60)
            break
        except ValueError as err:
            print(f'    {err}; sampling more closely', flush=True)
            per_day *= 4
    # Close flybys of the Earth turn faster than even that sampling follows: those hours are asked for again,
    # minute by minute, and fitted on their own.
    miss = np.linalg.norm(fit.chebyshev_at(pieces, t) - xyz, axis=1)
    refined, checked = [], []
    for piece in pieces:
        inside = (t >= piece[0] - 1e-9) & (t <= piece[1] + 1e-9)
        if (miss[inside] <= 2 * tol[inside]).all():
            refined.append(piece)
            checked.append(miss[inside] / dist[inside] / ARCSEC)
            continue
        near = np.array(vectors(command, EARTH, T0 + piece[0], T0 + piece[1], 1500, light_time=True))
        when, where = near[:, 0] - T0, near[:, 1:4]
        away = np.linalg.norm(where, axis=1)
        finer = fit.chebyshev(when, where, np.maximum(tol_arcsec * ARCSEC * away, floor_km), accept_jumps=True)
        finer[0][0], finer[-1][1] = piece[0], piece[1]
        refined += finer
        checked.append(np.linalg.norm(fit.chebyshev_at(finer, when) - where, axis=1) / away / ARCSEC)
    every = np.concatenate(checked)
    if len(refined) > len(pieces):
        print(f'    {len(pieces)} pieces became {len(refined)}; closest {dist.min():.0f} km', flush=True)
    return refined, float(every.max()), float(np.median(every)), stop


def collect_bodies():
    out = []
    for row in rows_of('bodies.csv'):
        fine = 8 if row['kind'] == 'moon' else 1
        tol = {'planet': 0.5, 'dwarf': 0.5, 'moon': 2}.get(row['kind'], 2)
        floor = 0 if row['kind'] in ('planet', 'dwarf', 'moon') else 20
        try:
            pieces, worst, typical, stop = seen_from_earth(row['command'], tol, floor, fine)
        except Exception as err:  # noqa: BLE001 - one object JPL refuses must not lose the rest
            print(f"BODY {row['id']}: FAILED {err!r}"[:300], flush=True)
            continue
        body = {'id': row['id'], 'name': row['name'], 'kind': row['kind'], 'pieces': pieces, 'miss': round(worst, 2)}
        if row['radius_km']:
            body['radius'] = float(row['radius_km'])
        for key in ('colour', 'also'):
            if row[key]:
                body[key] = row[key]
        if stop < SPAN:
            body['until'] = stop
        out.append(body)
        size = len(json.dumps(pieces, separators=(',', ':')))
        print(f"BODY {row['id']}: {len(pieces)} pieces, {size} bytes, miss max {worst:.2f}\" median {typical:.2f}\"", flush=True)
    return out


def collect_spacecraft(only=None):
    out = []
    for row in rows_of('spacecraft.csv'):
        if only is not None and row['id'] not in only:
            continue
        craft = {'id': row['id'], 'name': row['name'], 'kind': row['kind'], 'launched': int(row['launched'])}
        if row['also']:
            craft['also'] = row['also']
        if row['at']:
            craft['at'] = row['at']
            out.append(craft)
            continue
        try:
            pieces, worst, typical, stop = seen_from_earth(row['command'], 3, 40, 1)
        except Exception as err:  # noqa: BLE001
            print(f"CRAFT {row['id']}: FAILED {err!r}"[:300], flush=True)
            continue
        craft.update(pieces=pieces, miss=round(worst, 2))
        if stop < SPAN:
            craft['until'] = stop
        out.append(craft)
        size = len(json.dumps(pieces, separators=(',', ':')))
        print(f"CRAFT {row['id']}: {len(pieces)} pieces, {size} bytes, miss max {worst:.2f}\" median {typical:.2f}\", to day {stop}", flush=True)
    return out


def moon_name(body, name, designation):
    """'Io'; 'S/2003 J 18' for moons that have no name yet."""
    tries = (re.match(r'S(\d{4})_([A-Z])_?0*(\d+)$', text) for text in (designation, name))
    m = next((x for x in tries if x), None)
    formal = f'S/{m.group(1)} {m.group(2)} {m.group(3)}' if m else ''
    if name and not re.match(r'S\d{4}_', name):
        return name, formal
    return formal or name or str(body), ''


def one_moon(body, centre, au, span=SPAN):
    """A moon's position relative to its planet: a precessing ellipse if one is good enough, else pieces."""
    per_arcsec = au * AU * ARCSEC
    probe = np.array(vectors(body, centre, T0, T0 + 1, 24, velocity=True))
    r, v = probe[0, 1:4], probe[0, 4:7]
    turn = np.linalg.norm(np.cross(r, v)) / (r @ r)          # rad/s now
    period = fit.TAU / turn / 86400
    note = ''
    if period < 40:
        near = np.array(vectors(body, centre, T0, T0 + 3 * period, 60, velocity=True))
        far = np.array(vectors(body, centre, T0, T0 + span, 1200, velocity=True))
        near[:, 0] -= T0
        far[:, 0] -= T0
        try:
            p, _ = fit.ellipse(near, far, span, good_enough=0.7 * per_arcsec)
            held = np.array(vectors(body, centre, T0 + 0.37, T0 + span - 0.5, 997))
            miss = np.linalg.norm(fit.ellipse_at(p, held[:, 0] - T0) - held[:, 1:4], axis=1) / per_arcsec
            if miss.max() <= 2 or period < 4:
                return {'e': [float(f'{x:.12g}') for x in p]}, float(miss.max()), period, 'ellipse'
            note = f' (ellipse missed by {miss.max():.1f}")'
        except Exception as err:  # noqa: BLE001
            note = f' (ellipse: {err!r})'[:80]
    per_day = max(1, 40 / period)
    while True:
        steps = min(88000, round(span * per_day))
        data = np.array(vectors(body, centre, T0, T0 + span, steps))
        t = data[:, 0] - T0
        try:
            pieces = fit.chebyshev(t, data[:, 1:4], 1.2 * per_arcsec)
            break
        except ValueError:
            if steps == 88000:
                raise
            per_day *= 3
    miss = np.linalg.norm(fit.chebyshev_at(pieces, t) - data[:, 1:4], axis=1) / per_arcsec
    return {'c': pieces}, float(miss.max()), period, 'pieces' + note


def collect_moons():
    radii = {int(r['id']): float(r['radius_km']) for r in rows_of('moon_radii.csv')}
    listed = major_bodies()
    todo = []
    for body, name, designation, _alias in listed:
        planet = body // 100 if 400 < body < 1000 else body // 10000 if 40000 < body < 100000 else 0
        number = body % 100 if body < 1000 else 1
        # 5-digit ids are PP5NN / PP0NN style: the first digit(s) are the planet (55 Jupiter, 65 Saturn …).
        if 40000 < body < 100000:
            planet = body // 10000 % 10
        if planet in PLANETS and number != 99 and body not in (3011, 3012, 3014, 3015):
            parent, centre, au = PLANETS[planet]
            todo.append((body, name, designation, parent, f'500@{centre}', au))
    todo += [(b, name, '', parent, f'500@{primary}', au) for b, primary, parent, au, name in OUTER_MOONS]
    print(f'{len(todo)} moons to collect', flush=True)
    out = []
    for body, raw, designation, parent, centre, au in todo:
        name, formal = moon_name(body, raw, designation)
        until = None
        try:
            try:
                shape, miss, period, how = one_moon(body, centre, au)
            except NoEphemeris as err:
                if not err.after or julian(err.after) < T0 + 60:
                    raise
                until = math.floor(julian(err.after) - T0 - 1)
                shape, miss, period, how = one_moon(body, centre, au, until)
        except Exception as err:  # noqa: BLE001
            print(f'MOON {body} {name}: FAILED {err!r}'[:300], flush=True)
            continue
        moon = {'id': f'm{body}', 'name': name, 'parent': parent, **shape, 'miss': round(miss, 2)}
        if formal:
            moon['also'] = formal
        if body in radii:
            moon['radius'] = radii[body]
        if until:
            moon['until'] = until
        out.append(moon)
        size = len(json.dumps(shape, separators=(',', ':')))
        print(f'MOON {body} {name} ({parent}): period {period:.2f} d, {how}, {size} bytes, miss {miss:.2f}"', flush=True)
    return out


def collect_exoplanets():
    sql = ('select pl_name,hostname,ra,dec,sy_dist,pl_orbper,pl_rade,pl_bmasse,disc_year,sy_vmag '
           'from pscomppars order by hostname,pl_name')
    url = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync?' + urllib.parse.urlencode({'query': sql, 'format': 'csv'})
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': AGENT}), timeout=300) as response:
        rows = list(csv.DictReader(io.StringIO(response.read().decode('utf-8'))))

    def number(text, digits):
        return None if text in ('', None) else float(f'{float(text):.{digits}g}')

    hosts = {}
    for r in rows:
        host = hosts.setdefault(r['hostname'], [r['hostname'], round(float(r['ra']), 5), round(float(r['dec']), 5),
                                                None if r['sy_dist'] == '' else float(f"{float(r['sy_dist']) * 3.261564:.4g}"),
                                                None if r['sy_vmag'] == '' else round(float(r['sy_vmag']), 1), []])
        short = r['pl_name'][len(r['hostname']):].strip() if r['pl_name'].startswith(r['hostname']) else r['pl_name']
        host[5].append([short, number(r['pl_orbper'], 4), number(r['pl_rade'], 3), number(r['pl_bmasse'], 3),
                        int(r['disc_year']) if r['disc_year'] else None])
    print(f'EXOPLANETS {len(rows)} planets of {len(hosts)} stars', flush=True)
    return {'planets': len(rows), 'stars': list(hosts.values())}


def collect_check(bodies, craft, moons):
    """Positions from Horizons' observer tables (UT, apparent in no way: astrometric RA/Dec) at random moments."""
    rng = random.Random(20261224)
    commands = {r['id']: r['command'] for r in rows_of('bodies.csv') + rows_of('spacecraft.csv')}
    picks = [(b['id'], commands[b['id']], b.get('until', SPAN)) for b in bodies + craft if b.get('pieces')]
    inner = [m for m in moons if 'e' in m]
    outer = [m for m in moons if 'c' in m]
    for m in inner + rng.sample(outer, min(45, len(outer))):
        picks.append((m['id'], m['id'][1:], m.get('until', SPAN)))
    out = []
    for name, command, until in picks:
        times = sorted(round(rng.uniform(1, until - 1), 4) for _ in range(6 if name.startswith('m') else 4))
        tlist = ' '.join(f"'{T0 + t:.4f}'" for t in times)
        try:
            text = query({'COMMAND': f"'{command}'", 'OBJ_DATA': "'NO'", 'MAKE_EPHEM': "'YES'", 'EPHEM_TYPE': "'OBSERVER'",
                          'CENTER': f"'{EARTH}'", 'TLIST': tlist, 'TLIST_TYPE': "'JD'", 'TIME_TYPE': "'UT'", 'QUANTITIES': "'1,20'",
                          'ANG_FORMAT': "'DEG'", 'CSV_FORMAT': "'YES'", 'EXTRA_PREC': "'YES'"})
            for t, line in zip(times, table(text)):
                cells = [c.strip() for c in line.split(',')]
                numbers = [c for c in cells[1:] if re.match(r'^-?\d+\.\d+$', c)]
                out.append([name, T0 + t, float(numbers[0]), float(numbers[1]), float(numbers[2])])
        except Exception as err:  # noqa: BLE001
            print(f'CHECK {name}: FAILED {err!r}'[:200], flush=True)
    return out


def main():
    out = pathlib.Path(sys.argv[1])
    parts = set(sys.argv[2:]) or {'planets', 'moons', 'spacecraft', 'exoplanets', 'check'}
    out.mkdir(parents=True, exist_ok=True)
    today = datetime.date.today().isoformat()
    head = {'collected': today, 'source': 'NASA/JPL Horizons', 'epoch': T0, 'span': SPAN}

    if parts == {'craft'}:
        with open(HERE.parents[1] / 'app/data/sky/solar.json', encoding='utf-8') as f:
            short = {c['id'] for c in json.load(f)['spacecraft'] if c.get('until')}
        found = collect_spacecraft(short)
        keep = [{k: c[k] for k in ('id', 'pieces', 'until', 'miss') if k in c} for c in found]
        (out / 'craft.json').write_text(json.dumps({**head, 'spacecraft': keep}, separators=(',', ':')) + '\n', encoding='utf-8')
        print(f'{len(keep)} of {len(short)} spacecraft collected again')
        return

    def write(name, doc):
        text = json.dumps(doc, separators=(',', ':'), ensure_ascii=False)
        (out / name).write_text(text + '\n', encoding='utf-8')
        packed = base64.b64encode(gzip.compress(text.encode('utf-8'), 9, mtime=0)).decode()
        print(f'WROTE {name}: {len(text)} bytes, {len(packed) * 3 // 4} compressed', flush=True)
        for i in range(0, len(packed), 4000):
            print(f'FILE|{name}|{packed[i:i + 4000]}')
        sys.stdout.flush()

    bodies = collect_bodies() if 'planets' in parts else []
    craft = collect_spacecraft() if 'spacecraft' in parts else []
    if bodies or craft:
        write('solar.json', {**head, 'bodies': bodies, 'spacecraft': craft})
    if 'exoplanets' in parts:
        write('exoplanets.json', {'collected': today, 'source': 'NASA Exoplanet Archive, pscomppars', **collect_exoplanets()})
    moons = collect_moons() if 'moons' in parts else []
    if moons:
        write('moons.json', {**head, 'moons': moons})
    if 'check' in parts:
        write('check.json', collect_check(bodies, craft, moons))


main()
