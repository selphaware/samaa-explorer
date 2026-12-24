// Satellites round the Earth: where each one is now, seen from a place on the ground (or from the centre
// of the Earth), and when it next passes. The orbits come from CelesTrak, saved to this site every few
// hours (tools/live/satellites.py); the page never calls CelesTrak. Positions use SGP4, the model those
// orbits are published for, from the satellite.js library in vendor/satellite. Directions are J2000/ICRF,
// like the rest of the map. No DOM.

const FILE = 'data/sky/satellites.json';
const DAY = 86400000;
const DEG = Math.PI / 180;
const GM = 398600.4418; // km³/s², the Earth's
const EARTH = { a: 6378.137, f: 1 / 298.257223563 };
const GOOD_FOR = 7 * DAY; // how long after they were collected the orbits still place satellites usefully
const RENEW_MS = 25000; // SGP4 again for each satellite this often; in between its motion is carried forward
const CHUNK = 1200; // satellites prepared at a time, so the page stays responsive while they load

export async function loadSatellites() {
  const response = await fetch(FILE);
  if (!response.ok) throw new Error(`${FILE} returned HTTP ${response.status}`);
  return response.json();
}

/** Prepares every satellite in the file. Resolves once all can be placed. */
export async function createSatelliteSky(doc) {
  const [{ json2satrec }, { sgp4 }] = await Promise.all([
    import('./vendor/satellite/io.js'),
    import('./vendor/satellite/propagation/sgp4.js'),
  ]);
  const n = doc.id.length;
  const base = Date.parse(doc.base);
  const collected = Date.parse(doc.collected);
  const epoch = new Float64Array(n);
  const recs = new Array(n);
  for (let i = 0; i < n; i += 1) {
    epoch[i] = base + doc.epoch[i] * DAY;
    recs[i] = json2satrec({
      NORAD_CAT_ID: doc.id[i], EPOCH: new Date(epoch[i]).toISOString(), MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0,
      BSTAR: doc.drag[i], INCLINATION: doc.i[i], RA_OF_ASC_NODE: doc.node[i], ECCENTRICITY: doc.e[i],
      ARG_OF_PERICENTER: doc.peri[i], MEAN_ANOMALY: doc.m[i], MEAN_MOTION: doc.n[i],
    });
    epoch[i] = Math.round(epoch[i]); // json2satrec keeps whole milliseconds here
    if (i % CHUNK === CHUNK - 1) await new Promise((done) => { setTimeout(done, 0); });
  }

  // The last state worked out for each: km and km/s in SGP4's own frame (TEME), and when.
  const state = new Float64Array(n * 6);
  const stateAt = new Float64Array(n).fill(-Infinity);
  const lost = new Uint8Array(n); // SGP4 says it has come down, or cannot follow it
  let turn = 0;

  // What is in view, refreshed by update(): the first `count` places of each array.
  const view = {
    count: 0, index: new Int32Array(n), kind: new Uint8Array(n), x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
    dist: new Float32Array(n), tx: new Float32Array(n), ty: new Float32Array(n), tz: new Float32Array(n),
  };
  let place = null; // { lat, lon, name } or null for the centre of the Earth
  let at = 0;
  let frame = null; // turn from TEME to J2000, the observer and the zenith, for the moment `at`
  const items = new Map(); // index → the object the map and the finder pass around
  const indexOf = new Map(doc.id.map((id, i) => [id, i]));

  function renew(i, ms) {
    const r = lost[i] ? null : sgp4(recs[i], (ms - epoch[i]) / 60000);
    if (!r || !r.position || Number.isNaN(r.position.x)) {
      lost[i] = 1;
      return false;
    }
    const k = i * 6;
    state[k] = r.position.x;
    state[k + 1] = r.position.y;
    state[k + 2] = r.position.z;
    state[k + 3] = r.velocity.x;
    state[k + 4] = r.velocity.y;
    state[k + 5] = r.velocity.z;
    stateAt[i] = ms;
    return true;
  }

  // Position (TEME, km) at `ms` for one satellite, straight from SGP4, without touching its running state.
  function exact(i, ms) {
    const r = sgp4(recs[i], (ms - epoch[i]) / 60000);
    return r?.position && !Number.isNaN(r.position.x) ? r.position : null;
  }

  function usable(ms) {
    return Math.abs(ms - collected) <= GOOD_FOR;
  }

  function frameAt(ms) {
    const m = temeToJ2000(ms);
    return place ? { m, ...ground(place, sidereal(ms)) } : { m, o: [0, 0, 0], up: null };
  }

  function update(ms) {
    at = ms;
    frame = frameAt(ms);
    view.count = 0;
    if (!usable(ms)) {
      for (const item of items.values()) refresh(item); // no longer where they were
      return view;
    }
    // A share of the satellites gets a fresh SGP4 position each time; any that are too far off, at once.
    const share = Math.ceil(n / 60);
    for (let k = 0; k < share; k += 1) {
      turn = (turn + 1) % n;
      if (Math.abs(ms - stateAt[turn]) > RENEW_MS / 4) renew(turn, ms);
    }
    const { m, o, up } = frame;
    let c = 0;
    for (let i = 0; i < n; i += 1) {
      if (lost[i]) continue;
      if (Math.abs(ms - stateAt[i]) > RENEW_MS && !renew(i, ms)) continue;
      const k = i * 6;
      const dt = (ms - stateAt[i]) / 1000;
      const px = state[k];
      const py = state[k + 1];
      const pz = state[k + 2];
      const r2 = px * px + py * py + pz * pz;
      const pull = (-GM / (r2 * Math.sqrt(r2))) * 0.5 * dt * dt;
      const x = px * (1 + pull) + state[k + 3] * dt - o[0];
      const y = py * (1 + pull) + state[k + 4] * dt - o[1];
      const z = pz * (1 + pull) + state[k + 5] * dt - o[2];
      if (up && x * up[0] + y * up[1] + z * up[2] <= 0) continue; // below the horizon
      const d = Math.sqrt(x * x + y * y + z * z);
      view.index[c] = i;
      view.kind[c] = doc.kind[i];
      view.dist[c] = d;
      view.x[c] = (m[0] * x + m[1] * y + m[2] * z) / d;
      view.y[c] = (m[3] * x + m[4] * y + m[5] * z) / d;
      view.z[c] = (m[6] * x + m[7] * y + m[8] * z) / d;
      // Where it was a few seconds ago, for the short trail that shows which way it is going.
      const back = 3;
      const bx = x - state[k + 3] * back;
      const by = y - state[k + 4] * back;
      const bz = z - state[k + 5] * back;
      const b = Math.sqrt(bx * bx + by * by + bz * bz);
      view.tx[c] = (m[0] * bx + m[1] * by + m[2] * bz) / b;
      view.ty[c] = (m[3] * bx + m[4] * by + m[5] * bz) / b;
      view.tz[c] = (m[6] * bx + m[7] * by + m[8] * bz) / b;
      c += 1;
    }
    view.count = c;
    for (const item of items.values()) refresh(item);
    return view;
  }

  // Direction, distance and height above the horizon of satellite i at any moment.
  function look(i, ms, f = frameAt(ms)) {
    const p = exact(i, ms);
    if (!p) return null;
    const v = [p.x - f.o[0], p.y - f.o[1], p.z - f.o[2]];
    const d = Math.hypot(...v);
    const { m } = f;
    return {
      x: (m[0] * v[0] + m[1] * v[1] + m[2] * v[2]) / d,
      y: (m[3] * v[0] + m[4] * v[1] + m[5] * v[2]) / d,
      z: (m[6] * v[0] + m[7] * v[1] + m[8] * v[2]) / d,
      dist: d,
      above: Math.hypot(p.x, p.y, p.z) - 6371,
      height: f.up ? Math.asin((v[0] * f.up[0] + v[1] * f.up[1] + v[2] * f.up[2]) / d) / DEG : 90,
      azimuth: f.up ? ((Math.atan2(dot(v, f.east), dot(v, f.north)) / DEG) + 360) % 360 : 0,
    };
  }

  function item(i) {
    if (!items.has(i)) items.set(i, glance(i));
    return items.get(i);
  }

  // The same for a moment's use, such as a line in a list: not kept, so not kept up to date.
  function glance(i) {
    if (items.has(i)) return items.get(i);
    const it = {
      id: `s${doc.id[i]}`, layer: 'sats', kind: doc.kinds[doc.kind[i]], name: doc.name[i], also: doc.also[doc.id[i]] ?? '',
      number: doc.id[i], launched: doc.year[i], turns: doc.n[i], index: i, placed: false, shown: false, x: 0, y: 0, z: 1, dist: 0,
    };
    refresh(it);
    return it;
  }

  // Ships docked at a station are listed with its own orbit: each knows which station it is with.
  const stations = [25544, 48274].filter((id) => indexOf.has(id)).map((id) => indexOf.get(id));
  for (let i = 0; i < n && doc.kinds[doc.kind[i]] === 'station'; i += 1) {
    const here = exact(i, collected);
    const host = stations.find((k) => {
      const there = k === i || !here ? null : exact(k, collected);
      return there && Math.hypot(there.x - here.x, there.y - here.y, there.z - here.z) < 60;
    });
    if (host !== undefined) item(i).with = item(host);
  }

  function refresh(it) {
    const seen = usable(at) && !lost[it.index] ? look(it.index, at, frame) : null;
    it.placed = Boolean(seen); // its direction is known, if only through the Earth
    it.shown = it.placed && seen.height > 0;
    if (seen) Object.assign(it, seen);
  }

  // The first pass of satellite i above the horizon from `ms` on, looking no further than `until`.
  function passFrom(i, ms, until) {
    const step = Math.max(20, Math.min(600, 86400 / doc.n[i] / 240)) * 1000;
    const heightAt = (t) => look(i, t)?.height ?? -90;
    const crossing = (lo, hi) => { // between two moments either side of the horizon
      const rising = heightAt(hi) > 0;
      for (let k = 0; k < 14; k += 1) {
        const mid = (lo + hi) / 2;
        if ((heightAt(mid) > 0) === rising) hi = mid;
        else lo = mid;
      }
      return hi;
    };
    let t = ms;
    let up = heightAt(t) > 0;
    let rises = null;
    if (!up) {
      while (t < until && !up) {
        t += step;
        up = heightAt(t) > 0;
      }
      if (!up) return null;
      rises = crossing(t - step, t);
      t = rises;
    }
    let top = t;
    let topHeight = heightAt(t);
    const end = t + 1.2 * DAY;
    let sets = null;
    for (let u = t; u < end; u += step) {
      const h = heightAt(u);
      if (h > topHeight) {
        topHeight = h;
        top = u;
      }
      if (h <= 0 && u > t) {
        sets = crossing(u - step, u);
        break;
      }
    }
    return { rises, sets, top, topHeight, from: look(i, rises ?? t)?.azimuth, to: sets ? look(i, sets)?.azimuth : null };
  }

  return {
    doc,
    count: n,
    collected,
    view,
    item,
    glance,
    usable,
    byId: (id) => (/^s\d+$/.test(id) && indexOf.has(Number(id.slice(1))) ? item(indexOf.get(Number(id.slice(1)))) : null),
    update,
    /** Where the observer stands, or null for the centre of the Earth. */
    setPlace(next) {
      place = next;
    },
    /**
     * The pass under way at `ms`, or the next one worth looking for (10° up or more; failing that, the
     * highest): { rises, sets, top, topHeight, from, to } (Unix ms, degrees). rises is null if it is up
     * already, sets null if it stays up; null if it does not rise in two days.
     */
    pass(it, ms) {
      if (!place) return null;
      let best = null;
      let t = ms;
      while (t < ms + 2 * DAY) {
        const next = passFrom(it.index, t, ms + 2 * DAY);
        if (!next) break;
        if (!best || next.topHeight > best.topHeight) best = next;
        if (next.rises === null || next.sets === null || next.topHeight >= 10) return next;
        t = next.sets + 1000;
      }
      return best;
    },
    /** Its way across the sky from a while before `at` to a while after: unit vectors while it is up (or down), else null. */
    track(it, up = true) {
      const span = Math.min(6 * 3600, (86400 / it.turns) * 0.25) * 1000;
      const pts = [];
      for (let k = -40; k <= 40; k += 1) {
        const p = look(it.index, at + (span * k) / 40);
        pts.push(p && p.height > 0 === up ? p : null);
      }
      return pts;
    },
  };
}

/** A place's position from the Earth's centre (km, J2000): what shifts the Moon and planets for someone there. */
export function observerAt(place, ms) {
  return rotated(temeToJ2000(ms), ground(place, sidereal(ms)).o);
}

/** The point straight up from a place (unit vector, J2000). */
export function zenithAt(place, ms) {
  return rotated(temeToJ2000(ms), ground(place, sidereal(ms)).up);
}

// ---- frames ----

// Greenwich mean sidereal time in radians (IAU 1982).
function sidereal(ms) {
  const d = ms / DAY + 2440587.5 - 2451545;
  const T = d / 36525;
  return (((280.46061837 + 360.98564736629 * d + 0.000387933 * T * T) % 360) * DEG);
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function rotated(m, v) {
  const [x, y, z] = v;
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

// A place on the ground: its position (km), and its up, north and east, in TEME; theta is sidereal time.
function ground({ lat, lon }, theta) {
  const p = lat * DEG;
  const l = theta + lon * DEG;
  const e2 = EARTH.f * (2 - EARTH.f);
  const r = EARTH.a / Math.sqrt(1 - e2 * Math.sin(p) ** 2);
  const [sp, cp, sl, cl] = [Math.sin(p), Math.cos(p), Math.sin(l), Math.cos(l)];
  return {
    o: [r * cp * cl, r * cp * sl, r * (1 - e2) * sp],
    up: [cp * cl, cp * sl, sp],
    north: [-sp * cl, -sp * sl, cp],
    east: [-sl, cl, 0],
  };
}

// SGP4's frame follows the Earth's axis and equinox of the date; the map is J2000. The axis has moved about
// a third of a degree since 2000 (precession, IAU 1976) and nods by up to 17″ (the largest terms of nutation).
function temeToJ2000(ms) {
  const T = (ms / DAY + 2440587.5 + 69.184 / 86400 - 2451545) / 36525;
  const arcsec = DEG / 3600;
  const zeta = (2306.2181 * T + 0.30188 * T * T) * arcsec;
  const theta = (2004.3109 * T - 0.42665 * T * T) * arcsec;
  const z = (2306.2181 * T + 1.09468 * T * T) * arcsec;
  const node = (125.04452 - 1934.136261 * T) * DEG;
  const sun = (280.4665 + 36000.7698 * T) * DEG;
  const moon = (218.3165 + 481267.8813 * T) * DEG;
  const psi = (-17.2 * Math.sin(node) - 1.32 * Math.sin(2 * sun) - 0.23 * Math.sin(2 * moon) + 0.21 * Math.sin(2 * node)) * arcsec;
  const deps = (9.2 * Math.cos(node) + 0.57 * Math.cos(2 * sun) + 0.1 * Math.cos(2 * moon) - 0.09 * Math.cos(2 * node)) * arcsec;
  const eps = (23.439291 - 0.0130042 * T) * DEG;
  return [turnZ(zeta), turnY(-theta), turnZ(z), turnX(-eps), turnZ(psi), turnX(eps + deps), turnZ(-psi * Math.cos(eps))]
    .reduce(times);
}

function turnX(a) {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [1, 0, 0, 0, c, s, 0, -s, c];
}

function turnY(a) {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [c, 0, -s, 0, 1, 0, s, 0, c];
}

function turnZ(a) {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [c, s, 0, -s, c, 0, 0, 0, 1];
}

function times(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6];
  }
  return out;
}
