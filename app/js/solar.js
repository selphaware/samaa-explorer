// Where the planets, moons and spacecraft are at any moment, and the stars known to have planets.
// The positions come from NASA/JPL Horizons, collected ahead of time by tools/solar/build.py into two
// small files: this module only evaluates them, and never calls JPL. Directions are ICRF, as seen from the
// centre of the Earth or from a place on it, with the light's travel time included, so they match the map
// and the survey images.
// No DOM.

const FILES = {
  solar: 'data/sky/solar.json',
  moons: 'data/sky/moons.json',
  exoplanets: 'data/sky/exoplanets.json',
  craft: 'data/sky/craft.json',
};
export const KM_PER_AU = 149597870.7;
const KM_PER_LIGHT_DAY = 299792.458 * 86400;
const TDB_AHEAD_DAYS = 69.184 / 86400; // the files' time scale runs this far ahead of UTC (since 2017)
const UNIX_EPOCH_JD = 2440587.5;
const DEG = Math.PI / 180;

/** The four layers this module fills, in the order the map draws them. */
export const LAYERS = ['small', 'craft', 'moons', 'planets'];
const LAYER_OF_KIND = {
  planet: 'planets', dwarf: 'planets', moon: 'moons', asteroid: 'small', distant: 'small', comet: 'small', interstellar: 'small',
};

export async function loadSolar() {
  return getJson(FILES.solar);
}

export async function loadMoons() {
  return getJson(FILES.moons);
}

/** Spacecraft tracks collected again since solar.json was made (weekly, on the live site), or none. */
export async function loadFreshCraft() {
  return getJson(FILES.craft);
}

/** [{ id, name, ra, dec, ly, mag, planets: [{ name, days, earthRadii, earthMasses, year }] }], degrees. */
export async function loadExoplanets() {
  const doc = await getJson(FILES.exoplanets);
  const stars = doc.stars.map(([name, ra, dec, ly, mag, planets], i) => ({
    id: `x${i}`,
    layer: 'exo',
    kind: planets.length > 1 ? 'system' : 'star',
    name,
    ra,
    dec,
    ly,
    mag,
    ...unit(ra * DEG, dec * DEG),
    planets: planets.map(([short, days, earthRadii, earthMasses, year]) => ({
      name: short.length <= 2 ? `${name} ${short}` : short, days, earthRadii, earthMasses, year,
    })),
  }));
  return { stars, planets: doc.planets, collected: doc.collected };
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

/**
 * The solar system's objects. Each item keeps its identity while time moves:
 * { id, layer, kind, name, also, radius (km), colour, parent, at, launched, until,
 *   shown, x, y, z (unit vector), dist (km), nearer (a moon this side of its planet), tail (a comet's) }
 */
export function createSolarSky(doc) {
  const { epoch, span } = doc;
  const items = [];
  const byId = new Map();
  let collected = doc.collected;

  for (const body of doc.bodies) add({ ...body, layer: LAYER_OF_KIND[body.kind] ?? 'small' });
  for (const craft of doc.spacecraft) add({ ...craft, layer: 'craft', at: craft.at ? byId.get(craft.at) : null });
  const moon = byId.get('moon');
  if (moon) moon.parentName = 'Earth';

  function add(item) {
    const full = { shown: false, x: 0, y: 0, z: 1, dist: 0, parent: null, at: null, ...item };
    items.push(full);
    byId.set(full.id, full);
  }

  return {
    items,
    byId,
    /** First and last moments there are positions for, as Unix milliseconds. */
    from: toMs(epoch),
    to: toMs(epoch + span),
    get collected() { return collected; },
    addMoons(more) {
      for (const m of more.moons) {
        const parent = byId.get(m.parent);
        if (parent) add({ ...m, layer: 'moons', kind: 'moon', parent });
      }
      if (more.collected < collected) collected = more.collected;
    },
    /** Later tracks for spacecraft already here: JPL publishes some only weeks ahead. */
    renewCraft(fresh) {
      if (fresh.epoch !== epoch) return;
      for (const { id, pieces, until } of fresh.spacecraft ?? []) {
        const craft = byId.get(id);
        if (craft?.pieces && pieces) Object.assign(craft, { pieces, until });
      }
    },
    /**
     * Move everything to where it is at `ms` (Unix milliseconds), seen from `observer`: a place's position
     * from the Earth's centre (km, J2000), or null for the centre itself. It moves the Moon by up to 1°.
     */
    update(ms, observer = null) {
      const t = ms / 86400000 + UNIX_EPOCH_JD + TDB_AHEAD_DAYS - epoch;
      for (const item of items) if (item.pieces) place(item, piecewise(item.pieces, t));
      for (const item of items) {
        if (item.parent) placeMoon(item, t);
        else if (item.at) place(item, item.at.shown ? km(item.at) : null);
      }
      if (observer) for (const item of items) if (item.shown) place(item, km(item).map((v, k) => v - observer[k]));
      const sun = byId.get('sun');
      if (sun?.shown) for (const item of items) if (item.kind === 'comet' && item.shown) item.tail = tailPoint(item, sun);
    },
  };

  function toMs(jd) {
    return (jd - UNIX_EPOCH_JD - TDB_AHEAD_DAYS) * 86400000;
  }
}

function place(item, position) {
  if (!position) {
    item.shown = false;
    return;
  }
  const [x, y, z] = position;
  const dist = Math.hypot(x, y, z);
  item.shown = true;
  item.dist = dist;
  item.x = x / dist;
  item.y = y / dist;
  item.z = z / dist;
}

function km(item) {
  return [item.x * item.dist, item.y * item.dist, item.z * item.dist];
}

// A moon is where its planet is, plus its own offset at the moment the light left.
function placeMoon(moon, t) {
  const { parent } = moon;
  if (!parent.shown) {
    moon.shown = false;
    return;
  }
  const left = t - parent.dist / KM_PER_LIGHT_DAY;
  const offset = moon.e ? ellipse(moon.e, left) : piecewise(moon.c, left);
  if (!offset) {
    moon.shown = false;
    return;
  }
  const [px, py, pz] = km(parent);
  place(moon, [px + offset[0], py + offset[1], pz + offset[2]]);
  moon.nearer = moon.dist < parent.dist;
}

// A point a little down the comet's tail, which streams away from the Sun.
function tailPoint(comet, sun) {
  const c = km(comet);
  const s = km(sun);
  const d = [c[0] - s[0], c[1] - s[1], c[2] - s[2]];
  const m = Math.hypot(...d) || 1;
  const reach = comet.dist * 0.02;
  const p = c.map((v, i) => v + (d[i] / m) * reach);
  const n = Math.hypot(...p);
  return { x: p[0] / n, y: p[1] / n, z: p[2] / n };
}

/** Pieces [t0, t1, quantum, xs, ys, zs]: a Chebyshev series per axis, in whole quanta. Null outside them. */
export function piecewise(pieces, t) {
  const slack = 0.01; // days, so the light-time shift at the very start does not blink an object out
  if (!pieces.length || t < pieces[0][0] - 1 || t > pieces[pieces.length - 1][1] + slack) return null;
  let lo = 0;
  let hi = pieces.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pieces[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  const [t0, t1, quantum, ...axes] = pieces[lo];
  const x = Math.max(-1.01, (2 * (t - t0)) / (t1 - t0) - 1);
  return axes.map((c) => {
    let b1 = 0;
    let b2 = 0;
    for (let k = c.length - 1; k > 0; k -= 1) [b1, b2] = [2 * x * b1 - b2 + c[k], b1];
    return (x * b1 - b2 + c[0]) * quantum;
  });
}

/**
 * A precessing ellipse, with a slow swing for the moons that have one (tools/solar/fit.py says what the
 * numbers are); km from the planet, ICRF axes.
 */
export function ellipse([a, e, w0, w1, g, n0, n1, l0, l1, l2, ra, dec, swing = 0, s0 = 0, s1 = 0], t) {
  const lam = l0 + l1 * t + l2 * t * t + swing * Math.sin(s0 + s1 * t);
  const h = e * Math.sin(w0 + w1 * t);
  const k = e * Math.cos(w0 + w1 * t);
  const P = g * Math.sin(n0 + n1 * t);
  const Q = g * Math.cos(n0 + n1 * t);
  let F = lam;
  for (let i = 0; i < 8; i += 1) {
    F -= (F + h * Math.cos(F) - k * Math.sin(F) - lam) / (1 - h * Math.sin(F) - k * Math.cos(F));
  }
  const beta = 1 / (1 + Math.sqrt(Math.max(1e-12, 1 - h * h - k * k)));
  const cf = Math.cos(F);
  const sf = Math.sin(F);
  const X = a * ((1 - beta * h * h) * cf + beta * h * k * sf - k);
  const Y = a * ((1 - beta * k * k) * sf + beta * h * k * cf - h);
  const s2 = 1 + P * P + Q * Q;
  const u = ((1 - P * P + Q * Q) * X + 2 * P * Q * Y) / s2;
  const v = (2 * P * Q * X + (1 + P * P - Q * Q) * Y) / s2;
  const w = (-2 * P * X + 2 * Q * Y) / s2;
  // The plane's axes: x towards its node on the equator, z its pole.
  const [cr, sr, cd, sd] = [Math.cos(ra), Math.sin(ra), Math.cos(dec), Math.sin(dec)];
  return [
    -sr * u - sd * cr * v + cd * cr * w,
    cr * u - sd * sr * v + cd * sr * w,
    cd * v + sd * w,
  ];
}

export function unit(ra, dec) {
  const cd = Math.cos(dec);
  return { x: cd * Math.cos(ra), y: cd * Math.sin(ra), z: Math.sin(dec) };
}

/** { ra, dec } in degrees of a unit vector. */
export function toDegrees({ x, y, z }) {
  const ra = Math.atan2(y, x) / DEG;
  return { ra: ra < 0 ? ra + 360 : ra, dec: Math.asin(Math.max(-1, Math.min(1, z))) / DEG };
}

/** Degrees between two items on the sky. */
export function separation(a, b) {
  return (2 * Math.asin(Math.min(1, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / 2))) / DEG;
}

/** '384,400 km', '4.70 AU'. */
export function distanceText(distKm) {
  const au = distKm / KM_PER_AU;
  if (au < 0.02) return `${(Math.round(distKm / 100) * 100).toLocaleString('en-US')} km`;
  return `${au < 100 ? au.toFixed(2) : au.toFixed(1)} AU`;
}

/** How long its light takes to reach the Earth: '1.3 seconds', '39 minutes', '24 hours'. */
export function lightText(distKm) {
  const s = distKm / 299792.458;
  if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)} seconds`;
  if (s < 5400) return `${Math.round(s / 60)} minutes`;
  return `${(s / 3600).toFixed(s < 36000 ? 1 : 0)} hours`;
}
