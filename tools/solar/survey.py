"""Asks Horizons which spacecraft have positions today, how far away they are and until when."""
import sys

from horizons import NoEphemeris, major_bodies, query, vectors

START, END = 2461375.5 + 23, 2462502.5  # 2026-12-24, 2030-01-01

bodies = major_bodies()
print('major bodies', len(bodies))
for b in bodies[:14] + bodies[60:64] + bodies[400:404]:
    print('  sample', b)
for body, name, designation, alias in bodies:
    if body >= 0 or 'simulation' in name.lower():
        continue
    try:
        rows = vectors(body, '500@399', START, START + 1, 1)
        km = sum(v * v for v in rows[0][1:4]) ** 0.5
        until = 'to 2030'
        try:
            vectors(body, '500@399', START, END, 1)
        except NoEphemeris as err:
            until = f'until {err.after}'
        print(f'HAS|{body}|{name}|{designation}|{alias}|{km / 149597870.7:.5f} au|{km:.0f} km|{until}', flush=True)
    except NoEphemeris as err:
        print(f'NONE|{body}|{name}|{err.after or err.before or str(err)[:120]}', flush=True)
    except Exception as err:  # noqa: BLE001 - a survey reports and goes on
        print(f'ERR|{body}|{name}|{err!r}', flush=True)
if len(sys.argv) > 1:
    for small in ["DES=20000001;", "DES=2099942;", "DES=1000012;", "90000030;", "C/2025 N1;", "DES=1I;", "DES=2I;", "DES=3I;"]:
        text = query({'COMMAND': f"'{small}'", 'OBJ_DATA': "'NO'", 'MAKE_EPHEM': "'NO'"})
        print('SMALL', small, ' '.join(text.split())[:300], flush=True)
