"""Collects the orbits of every active satellite from CelesTrak and writes them small enough for the sky map.

    python tools/live/satellites.py OUT.json [--check CHECK.json]

One request, for the `active` group, as CSV: CelesTrak asks for no more than one download of a group per
update (every two hours), and for software to stop at the first answer that is not 200 rather than try
again (https://celestrak.org/usage-policy.php). So does this: it asks once. If refused it writes nothing,
and says so: with a warning while the copy on the site is under two days old, as a failure (which GitHub
sends the owner an e-mail about) once it is not.

`--check` also asks JPL Horizons where some of the satellites are over the coming hours as seen from London,
to compare with what the page computes from the same orbits.
"""
import collections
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
import urllib.error
import urllib.request

LIVE = 'https://samaa.selpha.com/data/sky/satellites.json'
URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=csv'
AGENT = 'samaa-explorer (https://github.com/selphaware/samaa-explorer)'
KINDS = ['station', 'science', 'navigation', 'internet', 'starlink', 'geo', 'other']

STATIONS = {25544: 'International Space Station', 48274: 'Tiangong space station'}
MODULES = {25575, 26400, 26700, 36086, 49044, 53239, 54216}  # parts of the two stations that are listed on their own
VISITING = re.compile(r'^(SOYUZ|PROGRESS|CREW DRAGON|CARGO DRAGON|DRAGON|CYGNUS|TIANZHOU|SHENZHOU|HTV-X|STARLINER)')
SCIENCE = {
    'HST': 'Hubble Space Telescope', 'CXO': 'Chandra X-ray Observatory', 'XMM-NEWTON': 'XMM-Newton', 'INTEGRAL': 'INTEGRAL',
    'SWIFT': 'Swift', 'FGRST (GLAST)': 'Fermi Gamma-ray Space Telescope', 'NUSTAR': 'NuSTAR', 'TESS': 'TESS', 'IXPE': 'IXPE',
    'XRISM': 'XRISM', 'EINSTEIN PROBE': 'Einstein Probe', 'SVOM': 'SVOM', 'SPHEREX (MIDEX 9)': 'SPHEREx', 'ASTROSAT': 'AstroSat',
    'CHEOPS': 'CHEOPS', 'HINODE (SOLAR-B)': 'Hinode', 'SDO': 'Solar Dynamics Observatory', 'IRIS': 'IRIS', 'HXMT (HUIYAN)': 'Insight-HXMT',
    'MMS 1': 'MMS 1', 'MMS 2': 'MMS 2', 'MMS 3': 'MMS 3', 'MMS 4': 'MMS 4', 'AGILE': 'AGILE', 'NEOSSAT': 'NEOSSat',
    'SMILE': 'SMILE', 'PUNCH-NFI (SMEX 15A)': 'PUNCH-NFI', 'PUNCH-WFI 1 (SMEX 15B)': 'PUNCH-WFI 1',
    'PUNCH-WFI 2 (SMEX 15C)': 'PUNCH-WFI 2', 'PUNCH-WFI 3 (SMEX 15D)': 'PUNCH-WFI 3', 'PANDORA': 'Pandora', 'BLACKCAT': 'BlackCAT',
    'ASO-S': 'ASO-S', 'PROBA-2': 'PROBA-2', 'PROBA-3 CSC': 'PROBA-3 Coronagraph', 'PROBA-3 OSC': 'PROBA-3 Occulter', 'XPOSAT': 'XPoSat',
}
INTERNET = re.compile(r'^(ONEWEB|KUIPER|AMAZON LEO|AMAZON-LEO|QIANFAN|RASSVET|HULIANWANG|GUOWANG|SPACEMOBILE|BLUEBIRD|BLUEWALKER|O3B|IRIDIUM|GLOBALSTAR|ORBCOMM|LYNK|TIANQI|KINEIS|GEESAT)')
NAVIGATION = re.compile(r'^(BEIDOU|GPS |NAVSTAR|GALILEO|QZS|IRNSS|NVS-|GLONASS)|GALILEO|\(PRN ')


def kind_of(row):
    name, number = row['OBJECT_NAME'], int(row['NORAD_CAT_ID'])
    turns, ecc, inc = float(row['MEAN_MOTION']), float(row['ECCENTRICITY']), float(row['INCLINATION'])
    if number in STATIONS or (VISITING.match(name) and turns > 15 and (abs(inc - 51.63) < 0.3 or abs(inc - 41.47) < 0.3)):
        return 'station'
    if name in SCIENCE:
        return 'science'
    if name.startswith('STARLINK'):
        return 'starlink'
    if NAVIGATION.search(name) or ('ETALON' not in name and 1.6 < turns < 2.2 and ecc < 0.05 and 50 < inc < 70):
        return 'navigation'
    if INTERNET.match(name):
        return 'internet'
    if 0.98 < turns < 1.02 and ecc < 0.05 and inc < 20:
        return 'geo'
    return 'other'


def fetch():
    request = urllib.request.Request(URL, headers={'User-Agent': AGENT, 'Accept-Encoding': 'gzip'})
    with urllib.request.urlopen(request, timeout=180) as response:  # raises on any answer but 2xx: no second try
        body = response.read()
        if response.headers.get('Content-Encoding') == 'gzip':
            body = gzip.decompress(body)
    rows = list(csv.DictReader(io.StringIO(body.decode('utf-8'))))
    if len(rows) < 5000 or 'MEAN_MOTION' not in rows[0]:
        sys.exit(f'CelesTrak answered with {len(rows)} rows, not the active satellites: {body[:200]!r}')
    return rows


def compact(rows, now):
    # An orbit published more than two weeks ago no longer says where a satellite is.
    oldest = (now - datetime.timedelta(days=14)).isoformat()[:19]
    rows = [r for r in rows if int(r['NORAD_CAT_ID']) not in MODULES and r['EPOCH'] >= oldest]
    rows.sort(key=lambda r: (KINDS.index(kind_of(r)), int(r['NORAD_CAT_ID'])))
    base = datetime.datetime(now.year, now.month, now.day, tzinfo=datetime.timezone.utc) - datetime.timedelta(days=30)

    def days(text):
        when = datetime.datetime.fromisoformat(text).replace(tzinfo=datetime.timezone.utc)
        return round((when - base).total_seconds() / 86400, 8)

    def column(key, digits):
        return [round(float(r[key]), digits) for r in rows]

    names, also = [], {}
    for r in rows:
        number, name = int(r['NORAD_CAT_ID']), re.sub(r'\s+', ' ', r['OBJECT_NAME']).strip()
        friendly = STATIONS.get(number) or SCIENCE.get(name)
        if friendly and friendly != name:
            also[number] = name
        names.append(friendly or name)
    return {
        'collected': now.isoformat(timespec='seconds').replace('+00:00', 'Z'),
        'source': 'CelesTrak, active satellites (GP data of the US Space Force)',
        'base': base.isoformat(timespec='seconds').replace('+00:00', 'Z'),
        'kinds': KINDS,
        'kind': [KINDS.index(kind_of(r)) for r in rows],
        'name': names,
        'also': also,
        'id': [int(r['NORAD_CAT_ID']) for r in rows],
        'year': [int(r['OBJECT_ID'][:4]) if r['OBJECT_ID'][:4].isdigit() else 0 for r in rows],
        'epoch': [days(r['EPOCH']) for r in rows],  # days after `base`
        'n': column('MEAN_MOTION', 8),              # turns a day
        'e': column('ECCENTRICITY', 7),
        'i': column('INCLINATION', 4),              # degrees, as are the next three
        'node': column('RA_OF_ASC_NODE', 4),
        'peri': column('ARG_OF_PERICENTER', 4),
        'm': column('MEAN_ANOMALY', 4),
        'drag': [float(f"{float(r['BSTAR']):.4g}") for r in rows],
    }


def check(doc, path):
    """RA and Dec from JPL Horizons for a site in London, for satellites it follows independently."""
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'solar'))
    from horizons import query, table
    followed = {25544: -125544, 48274: -148274, 20580: -48, 63182: -163182, 25994: -125994, 27424: -127424, 40376: -140376,
                41240: -141240, 8820: -108820, 22195: -122195, 39166: -139166, 38833: -138833, 60133: -160133, 41866: -141866,
                40732: -140732, 25867: -151, 43435: -95, 25989: -125989, 38250: -138250, 40059: -140059, 38358: -138358}
    start = datetime.datetime.fromisoformat(doc['collected'].replace('Z', '+00:00'))
    rng = random.Random(5)
    out = []
    for number, command in followed.items():
        if number not in doc['id']:
            print(f'CHECK {number}: not in the list')
            continue
        moments = sorted(start + datetime.timedelta(seconds=rng.randrange(0, 86400)) for _ in range(6))
        tlist = ' '.join("'{:.8f}'".format(m.timestamp() / 86400 + 2440587.5) for m in moments)
        for site in ("'coord@399'", "'500@399'"):
            try:
                text = query({'COMMAND': f"'{command}'", 'OBJ_DATA': "'NO'", 'MAKE_EPHEM': "'YES'", 'EPHEM_TYPE': "'OBSERVER'",
                              'CENTER': site, 'COORD_TYPE': "'GEODETIC'", 'SITE_COORD': "'-0.1278,51.5074,0'", 'TLIST': tlist,
                              'TLIST_TYPE': "'JD'", 'TIME_TYPE': "'UT'", 'QUANTITIES': "'1,20'", 'ANG_FORMAT': "'DEG'",
                              'CSV_FORMAT': "'YES'", 'EXTRA_PREC': "'YES'", 'RANGE_UNITS': "'KM'"})
                for m, line in zip(moments, table(text)):
                    numbers = [c.strip() for c in line.split(',')[1:] if re.match(r'^\s*-?\d+\.\d+\s*$', c)]
                    out.append([number, 'London' if 'coord' in site else 'centre', m.timestamp(), *(float(v) for v in numbers[:3])])
            except Exception as err:  # noqa: BLE001 - one object without an answer does not spoil the check
                print(f'CHECK {number}: {err!r}'[:160])
    pathlib.Path(path).write_text(json.dumps(out) + '\n')
    print(f'CHECK {len(out)} positions from JPL')


def hours_since_live(now):
    """Age of the copy the site serves, or infinity if there is none."""
    try:
        with urllib.request.urlopen(urllib.request.Request(LIVE, headers={'User-Agent': AGENT}), timeout=60) as response:
            collected = json.load(response)['collected']
        return (now - datetime.datetime.fromisoformat(collected.replace('Z', '+00:00'))).total_seconds() / 3600
    except (urllib.error.URLError, OSError, ValueError, KeyError):
        return math.inf


def main():
    now = datetime.datetime.now(datetime.timezone.utc)
    try:
        rows = fetch()
    except (urllib.error.URLError, OSError) as err:
        age = hours_since_live(now)
        word = 'warning' if age < 48 else 'error'
        held = 'the site has none yet' if age == math.inf else f'the copy on the site is {age:.0f} hours old'
        print(f'::{word}::CelesTrak did not give the orbits ({err}). Nothing was replaced; {held}. Not asked again until the next run.')
        sys.exit(0 if age < 48 else 1)
    doc = compact(rows, now)
    text = json.dumps(doc, separators=(',', ':'), ensure_ascii=False)
    pathlib.Path(sys.argv[1]).write_text(text + '\n', encoding='utf-8')
    counts = collections.Counter(KINDS[k] for k in doc['kind'])
    print(f"{len(doc['id'])} satellites, {len(text) // 1024} KB, {len(gzip.compress(text.encode())) // 1024} KB compressed: {dict(counts)}")
    if '--check' in sys.argv:
        for kind in ('station', 'science'):
            print(kind, [n for n, k in zip(doc['name'], doc['kind']) if KINDS[k] == kind])
        for kind in ('navigation', 'geo', 'internet', 'other'):
            some = [n for n, k in zip(doc['name'], doc['kind']) if KINDS[k] == kind]
            print(kind, random.Random(1).sample(some, 40))
        check(doc, sys.argv[sys.argv.index('--check') + 1])


if __name__ == '__main__':
    main()
