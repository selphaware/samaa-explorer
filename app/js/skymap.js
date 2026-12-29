// Sky map: the celestial sphere drawn on a canvas as seen from inside it, north up and east left,
// the same way round as the survey cutouts (an orthographic view of the sphere, so it reads as a
// globe). The view is always centred on the target: the user turns the sky under a fixed reticle,
// zooms, and sizes the field frame, which outlines exactly the area a cutout of that FoV covers.
// It reads only the page's own data files and never calls a service; it changes the form only when
// the user acts on the map (onPick / onPickPreset / onPickWebb), never when the form moves it (setTarget).
// Telescope images are drawn as their outlines, or where an outline would be too small to see, as a hexagon
// (Webb, like one of its mirror segments) or a circle (Rubin, like its single round mirror). The Event Horizon
// Telescope's black holes are points: always a glowing ring.
// Planets, moons, spacecraft and stars with planets are drawn where solar.js says they are at the moment
// shown. A planet's moons are counted beside its name until the map is zoomed in far enough to part them.
// Satellites round the Earth (satellites.js) are drawn as seen from one place, so only those above its
// horizon, which is drawn as a line; the one chosen stays in the centre while the sky turns behind it.

const DATA_URLS = {
  stars: 'data/sky/stars.json',
  constellations: 'data/sky/constellations.json',
  milkyWay: 'img/milkyway.png',
};

const DEG = Math.PI / 180;
const HALF_PI = Math.PI / 2;
const TAU = Math.PI * 2;
const OBLIQUITY = 23.4392911 * DEG; // J2000 mean obliquity of the ecliptic

// Frame sizes offered by the slider, in degrees. The form itself accepts 0.01–10.
export const FOV_STEPS = [0.05, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8,
  1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const FOV_MIN = FOV_STEPS[0];
const FOV_MAX = FOV_STEPS[FOV_STEPS.length - 1];

const GLOBE = 0.47; // globe radius at zoom 1, as a fraction of the canvas's shorter side
const ZOOM_MIN = 1;
const ZOOM_START = 1.25; // the globe a little larger than the canvas, its limb curving at the corners
const ZOOM_MAX = 20000; // close enough to part Pluto from Charon
const FRAME_SHARE = 0.17; // "zoom to the frame" makes the frame's half-width this share of the canvas
const MAX_DPR = 2;
const TAP_SLOP = 6; // px a pointer may move and still count as a tap

const STYLE = {
  sphereInner: '#18265c',
  sphereOuter: '#0b1232',
  limbShade: 'rgba(5, 9, 28, 0.62)',
  rim: 'rgba(216, 178, 95, 0.8)',
  rimGlow: 'rgba(216, 178, 95, 0.18)',
  milkyWay: [206, 214, 245],
  grid: 'rgba(122, 140, 205, 0.2)',
  gridStrong: 'rgba(150, 168, 232, 0.42)',
  gridLabel: 'rgba(163, 172, 201, 0.78)',
  ecliptic: 'rgba(216, 178, 95, 0.42)',
  figures: 'rgba(169, 205, 245, 0.3)',
  constellation: 'rgba(163, 172, 201, 0.7)',
  marker: 'rgba(216, 178, 95, 0.86)',
  markerFaded: 'rgba(216, 178, 95, 0.14)',
  selected: '#f0cf85',
  label: 'rgba(236, 230, 214, 0.94)',
  halo: 'rgba(8, 13, 36, 0.88)',
  frame: '#f0cf85',
  frameShade: 'rgba(240, 207, 133, 0.07)',
  webb: 'rgba(196, 172, 255, 0.92)',
  webbFill: 'rgba(196, 172, 255, 0.12)',
  webbSelected: '#e4d8ff',
  webbLabel: 'rgba(222, 210, 255, 0.95)',
  rubin: 'rgba(110, 222, 196, 0.92)',
  rubinFill: 'rgba(110, 222, 196, 0.07)',
  rubinSelected: '#c4fbe9',
  rubinLabel: 'rgba(196, 246, 230, 0.95)',
  eht: 'rgba(255, 158, 84, 0.95)',
  ehtSelected: '#ffd0a6',
  ehtLabel: 'rgba(255, 214, 178, 0.95)',
  planetLabel: '#fff4da',
  moon: '#cfd6ea',
  moonLabel: 'rgba(214, 221, 240, 0.95)',
  small: '#c6b18c',
  smallLabel: 'rgba(222, 207, 176, 0.95)',
  craft: '#ff9d7a',
  craftLabel: 'rgba(255, 196, 172, 0.96)',
  exo: '#a9e37c',
  exoLabel: 'rgba(205, 240, 178, 0.95)',
  bodySelected: '#ffffff',
  sat: '#7cc7ff',
  satLabel: 'rgba(178, 222, 255, 0.96)',
  satTrack: 'rgba(124, 199, 255, 0.55)',
  horizon: 'rgba(124, 199, 255, 0.42)',
  horizonLabel: 'rgba(160, 212, 255, 0.85)',
};
// How each type of satellite is drawn: colour, size (px) at the widest view, and how much of its trail.
export const SAT_STYLE = {
  station: { colour: '#ffffff', size: 4.2, trail: 1 },
  science: { colour: '#ffd28a', size: 2.5, trail: 0.9 },
  navigation: { colour: '#8ff0c8', size: 2.2, trail: 0 },
  internet: { colour: '#c9a8ff', size: 1.5, trail: 0.5 },
  starlink: { colour: '#7cc7ff', size: 1.4, trail: 0.42 },
  geo: { colour: '#ff9fb2', size: 1.9, trail: 0 },
  other: { colour: '#b9c6e4', size: 1.5, trail: 0.5 },
};
const SAT_KINDS = ['other', 'starlink', 'internet', 'geo', 'navigation', 'science', 'station']; // drawn in this order
// The colours of a telescope image's outline, symbol and label.
const TONE = {
  webb: { line: STYLE.webb, fill: STYLE.webbFill, selected: STYLE.webbSelected, label: STYLE.webbLabel, name: 'Webb image' },
  rubin: { line: STYLE.rubin, fill: STYLE.rubinFill, selected: STYLE.rubinSelected, label: STYLE.rubinLabel, name: 'Rubin image' },
  eht: { line: STYLE.eht, fill: 'transparent', selected: STYLE.ehtSelected, label: STYLE.ehtLabel, name: 'Event Horizon Telescope image' },
};
const FRAME_ROOM = 2.4; // from the zoom where the frame is a readable size, how much closer it still fits in the map
const WEBB_OUTLINE_MIN_PX = 12; // smaller outlines are drawn as a hexagon instead
const FONT_UI = '"Instrument Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_DISPLAY = 'Marcellus, "Iowan Old Style", Georgia, serif';
const FONT_MONO = 'ui-monospace, "SFMono-Regular", "Cascadia Mono", Consolas, monospace';

// Star colour by B−V index (blue-white … orange-red), softened toward the page's vellum.
const BV_EDGES = [-0.1, 0.15, 0.4, 0.65, 0.9, 1.2, 1.5];
const BV_COLOURS = ['#aac5ff', '#c9d8ff', '#e9edff', '#fbf6ea', '#ffeac6', '#ffd59e', '#ffbf82', '#ffa26c'];

// Grid spacings, degrees: RA in hour-friendly steps, Dec in round degrees and minutes.
const RA_STEPS = [30, 15, 7.5, 5, 2.5, 1.25, 0.5, 0.25, 0.125, 1 / 24, 1 / 48, 1 / 120, 1 / 240, 1 / 480, 1 / 1200, 1 / 2400];
const DEC_STEPS = [30, 15, 10, 5, 2, 1, 0.5, 0.25, 1 / 6, 1 / 12, 1 / 30, 1 / 60, 1 / 120, 1 / 360, 1 / 720, 1 / 1800, 1 / 3600];

// Symbol sizes (px radius) of the planets and other round bodies while their real disc is smaller than that.
const DISC_PX = { sun: 8, moon: 6.5, jupiter: 6, saturn: 5.2, venus: 5.4, mars: 4.8, mercury: 4.2, uranus: 4.6, neptune: 4.6 };
const DISC_PX_DWARF = 3.4;
// Saturn's rings: inner edge of C and outer edge of A (km), and the planet's pole, which they circle.
const RINGS = { inner: 74658, outer: 136780, pole: [40.589 * DEG, 83.537 * DEG] };

/**
 * Build the map inside the given elements and return its controller.
 *
 * els: { root, canvas, readout, live, tip, note, zoomIn, zoomOut, whole, fov, fovValue, explore }
 * callbacks:
 *   onPick({ ra, dec, fov })   the user chose a field on the map (degrees); it is a Custom position
 *   onPickPreset(id)           the user chose a preset by its symbol
 *   onPickWebb(id)             the user chose a Webb image by its outline or hexagon
 *   onPickBody(id)             the user chose a planet, moon, spacecraft or star with planets
 *   onExplore()                the user asked to explore the field (button, or Enter on the map)
 */
export function createSkyMap(els, callbacks) {
  const ctx = els.canvas.getContext('2d');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const view = { ra: 0, dec: 0, zoom: ZOOM_START }; // radians, radians, globe scale
  let fov = 1.5; // degrees, the frame's width
  let selectedId = null;
  let filterIds = null; // Set of preset ids that match the preset filter, or null for all
  let presets = []; // { id, label, category, fov, x, y, z }
  let webb = []; // { id, name, label, fov, x, y, z, rings: [[{ x, y, z }, …], …] }
  let selectedWebbId = null;
  let selectedBodyId = null;
  let bodies = []; // solar.js items; their positions change in place as time moves
  let exo = []; // stars with planets
  const layers = { targets: true, telescopes: true, planets: true, moons: true, small: true, craft: true, exo: true, sats: true };
  let hostsOfRest = new Set(); // the smaller worlds that have moons
  let types = null; // only these types are shown ('targets:Galaxies', 'moons:jupiter' …); null for all
  let inView = 0; // how many things of the types shown were drawn in the last frame
  let onScreenBodies = []; // { body, sx, sy, r } for hit-testing, refreshed every frame
  let onScreenExo = [];
  let sats = null; // satellites.js: { view, item(i), track(item), doc }
  let horizon = null; // { path, pole, name } of the place satellites are seen from
  let onScreenSats = { n: 0, i: new Int32Array(0), x: new Float32Array(0), y: new Float32Array(0) };
  let tracked = null; // the satellite kept in the centre as it moves
  let describeBody = (body) => body.name;
  let statusOf = () => [];
  let loadProblem = ''; // what of the chart itself could not be loaded, in the note over the map
  let saying = 0;
  let onScreenOutlines = []; // { webb, pts: [[sx, sy], …][] } for hit-testing inside an outline
  let size = { w: 0, h: 0, dpr: 1 };
  let active = false;
  let frameRequested = false;
  let flight = null;
  let filled = null; // { from, to }: the zoom before and after fill()
  let hovered = null;
  let onScreenMarkers = []; // { preset | webb, sx, sy, label } for hit-testing, refreshed every frame
  let lastReadout = '';
  let gesture = null; // the pointer gesture in progress: pan, resize or pinch
  const pointers = new Map();
  let pointerAt = { sx: 0, sy: 0 }; // last hover position, where an outline's tooltip goes

  // Loaded data (all optional: the map still works without them).
  let stars = null; // { x, y, z, radius, bucket } typed arrays
  let figures = []; // Float32Array of xyz per constellation line strip
  let names = []; // { name, rank, x, y, z }
  let milkyWay = null; // { w, h, data: Uint8Array }
  const mwCanvas = document.createElement('canvas');
  const mwCtx = mwCanvas.getContext('2d');
  let mwKey = '';
  let mwImage = null;

  // The readout under the map: RA and Dec each kept on one line.
  const readoutRa = document.createElement('span');
  const readoutDec = document.createElement('span');
  els.readout.replaceChildren(readoutRa, ' ', readoutDec);

  const eclipticPath = greatCircle([0, -Math.sin(OBLIQUITY), Math.cos(OBLIQUITY)], 720);

  // ---- public API ----

  const api = {
    /** Show the map (true) or stop drawing it (false). */
    setActive(on) {
      active = on;
      if (on) {
        resize();
        invalidate();
      }
    },
    /** The presets to draw as symbols (the library's entries, file order). */
    setPresets(list) {
      presets = list.map((p) => ({ id: p.id, label: p.label, category: p.category, fov: p.fov, ...vector(p.ra * DEG, p.dec * DEG) }));
      invalidate();
    },
    /**
     * The telescope images to draw: { telescope, id, name, named, ra, dec, fov, outline: rings of [ra, dec] }.
     * Larger ones are drawn first, so an image lying inside another stays on top and can be clicked.
     */
    setWebb(list) {
      webb = [...list].sort((a, b) => b.fov - a.fov).map((w) => ({
        tone: TONE[w.telescope] ?? TONE.webb,
        telescope: w.telescope,
        id: w.id,
        name: w.name,
        label: w.named ? w.name : (TONE[w.telescope] ?? TONE.webb).name,
        fov: w.fov,
        ...vector(w.ra * DEG, w.dec * DEG),
        rings: w.outline.map((ring) => ring.map(([ra, dec]) => vector(ra * DEG, dec * DEG))),
      }));
      invalidate();
    },
    /** The solar system's objects (solar.js items) and how to describe one in a tooltip. */
    setBodies(list, describe) {
      bodies = list;
      hostsOfRest = new Set(list.filter((b) => typeOf(b) === 'moons:rest').map((b) => b.parent));
      if (describe) describeBody = describe;
      invalidate();
    },
    /** The stars known to have planets. */
    setExo(list) {
      exo = list;
      invalidate();
    },
    /**
     * The satellites (satellites.js), whose `view` is read at every drawing; null for none. `status` gives the
     * lines to put under the chosen one's name.
     */
    setSatellites(source, status) {
      sats = source;
      if (status) statusOf = status;
      invalidate();
    },
    /** The horizon of the place satellites are seen from: the point overhead (unit vector) and its name, or null. */
    setHorizon(zenith, name = '') {
      horizon = zenith && { path: greatCircle(zenith, 360), pole: zenith, name };
    },
    /** Something to know about what was just asked for, over the map for a few seconds. */
    say(text) {
      clearTimeout(saying);
      els.note.textContent = text;
      els.note.hidden = false;
      saying = setTimeout(() => {
        els.note.textContent = loadProblem;
        els.note.hidden = !loadProblem;
      }, 10000);
    },
    /** Turn to a point (unit vector) and show the whole sky around it, e.g. straight up. */
    lookAt([x, y, z]) {
      const sky = toRaDec({ x, y, z });
      flyTo({ ...sky, zoom: ZOOM_MIN });
      commitTarget(sky);
    },
    /**
     * Zoom in, if need be, until the sky reaches every corner of a wide map, which otherwise shows a globe with
     * empty space on both sides. `fill(false)` goes back, unless the zoom has been changed since.
     */
    fill(on = true) {
      if (resize()) invalidate();
      const goal = flight ? flight.to : view;
      let { zoom } = goal;
      if (on && size.w && size.h) {
        zoom = clampZoom((Math.hypot(size.w, size.h) / 2 / (GLOBE * Math.min(size.w, size.h))) * 1.02);
        if (zoom <= goal.zoom) return;
        filled = { from: goal.zoom, to: zoom };
      } else if (!on && filled) {
        if (Math.abs(zoom - filled.to) < 1e-6) zoom = filled.from;
        filled = null;
      }
      if (zoom === goal.zoom) return;
      const { ra, dec } = goal;
      cancelFlight();
      Object.assign(view, { ra, dec, zoom });
      invalidate();
    },
    /** Pixels per degree at the centre, and whether satellites are on screen: how often to redraw. */
    motion() {
      return { scale: radiusPx() * DEG, moving: active && layers.sats && (onScreenSats.n > 0 || Boolean(tracked)) };
    },
    /** Show or hide a legend's objects: targets, telescopes, planets, moons, small, craft, exo or sats. */
    setLayer(name, on) {
      layers[name] = on;
      if (name === 'sats' && !on) tracked = null;
      invalidate();
    },
    /** Show only these types, a Set of 'layer:type' as typeOf() and the legends name them; null shows all. */
    setTypes(only) {
      types = only;
      invalidate();
    },
    /** How many objects are drawn at the moment, and the point at the centre (unit vector). */
    inView: () => inView,
    centre: () => vector(view.ra, view.dec),
    /** The objects have moved (or been renamed): draw them again. */
    refresh: invalidate,
    /** Only these preset ids stand out (the preset filter's matches); null shows them all. */
    setFilter(ids) {
      filterIds = ids;
      invalidate();
    },
    /**
     * Move the map to a target set by the form. Never calls back: the form already holds it.
     * { ra, dec, fov } in degrees; presetId highlights that preset (null for Custom), webbId that Webb image,
     * bodyId that planet, moon, spacecraft or star.
     */
    setTarget({ ra, dec, fov: newFov, presetId = null, webbId = null, bodyId = null }, { animate = false, fit = false, refit = false } = {}) {
      selectedId = presetId;
      selectedWebbId = webbId;
      selectedBodyId = bodyId;
      fov = clampFov(newFov);
      syncFovControl();
      const satellite = bodyId && sats ? sats.byId(bodyId) : null;
      if (satellite && satellite === tracked && !animate && !fit && !refit) {
        invalidate(); // already in the centre, and staying there
        return;
      }
      tracked = satellite;
      const dest = { ra: ra * DEG, dec: dec * DEG };
      const goal = flight ? flight.to : view;
      // `fit` leaves the zoom alone if the frame can be read and fits in the map; `refit` always sets it: from
      // close to Pluto back to the Moon.
      const zoom = refit ? zoomForFrame(fov) : fit ? zoomToFit(goal.zoom) : goal.zoom;
      if (angleBetween(goal, dest) < 1e-6 && Math.abs(zoom - goal.zoom) < 1e-9) {
        invalidate();
        return;
      }
      if (animate || fit || refit) flyTo({ ...dest, zoom, moving: satellite });
      else {
        cancelFlight();
        view.ra = dest.ra;
        view.dec = dest.dec;
        invalidate();
      }
    },
    /** Disable the map's own Explore button while a query runs. */
    setBusy(on) {
      els.explore.disabled = on;
    },
  };

  // ---- setup ----

  new ResizeObserver(() => {
    if (resize()) invalidate();
  }).observe(els.canvas);
  document.fonts?.ready.then(invalidate);
  loadData();
  wirePointer();
  wireKeys();
  wireControls();
  syncFovControl();

  return api;

  // ---- data ----

  async function loadData() {
    const failed = [];
    const results = await Promise.allSettled([
      getJson(DATA_URLS.stars).then(setStars),
      getJson(DATA_URLS.constellations).then(setConstellations),
      loadTexture(DATA_URLS.milkyWay).then((t) => { milkyWay = t; }),
    ]);
    results.forEach((r, i) => {
      if (r.status === 'rejected') failed.push(['stars', 'constellations', 'Milky Way'][i]);
    });
    if (failed.length) {
      loadProblem = `Part of the star chart could not be loaded (${failed.join(', ')}). `
        + 'Coordinates, presets and the field frame still work.';
      els.note.textContent = loadProblem;
      els.note.hidden = false;
    }
    mwKey = '';
    invalidate();
  }

  async function getJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function loadTexture(url) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const cctx = c.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(img, 0, 0);
    const rgba = cctx.getImageData(0, 0, c.width, c.height).data;
    const data = new Uint8Array(c.width * c.height);
    for (let i = 0; i < data.length; i += 1) data[i] = rgba[i * 4];
    return { w: c.width, h: c.height, data };
  }

  function setStars(doc) {
    const flat = doc.stars;
    const n = Math.floor(flat.length / 4);
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    const z = new Float32Array(n);
    const radius = new Float32Array(n);
    const bucket = new Uint8Array(n);
    const glow = [];
    for (let i = 0; i < n; i += 1) {
      const [ra, dec, mag, bv] = flat.slice(i * 4, i * 4 + 4);
      const v = vector(ra * DEG, dec * DEG);
      x[i] = v.x;
      y[i] = v.y;
      z[i] = v.z;
      radius[i] = 0.55 + Math.max(0, 6.2 - mag) * 0.42;
      let colour = BV_EDGES.findIndex((edge) => bv < edge);
      if (colour < 0) colour = BV_EDGES.length;
      bucket[i] = colour * 2 + (mag > 4.6 ? 1 : 0); // faint stars are drawn a little dimmer
      if (mag < 1.0) glow.push(i);
    }
    stars = { n, x, y, z, radius, bucket, glow };
  }

  function setConstellations(doc) {
    figures = doc.lines.map((strip) => {
      const pts = [];
      for (let i = 0; i + 1 < strip.length; i += 2) pts.push(vector(strip[i] * DEG, strip[i + 1] * DEG));
      return densify(pts, 1 * DEG);
    });
    names = doc.names.map((c) => ({ name: c.name, rank: c.rank, ...vector(c.ra * DEG, c.dec * DEG) }));
  }

  // ---- geometry ----

  function vector(ra, dec) {
    const cd = Math.cos(dec);
    return { x: cd * Math.cos(ra), y: cd * Math.sin(ra), z: Math.sin(dec) };
  }

  function toRaDec({ x, y, z }) {
    let ra = Math.atan2(y, x);
    if (ra < 0) ra += TAU;
    return { ra, dec: Math.asin(Math.max(-1, Math.min(1, z))) };
  }

  function angleBetween(a, b) {
    const va = vector(a.ra, a.dec);
    const vb = vector(b.ra, b.dec);
    const dot = va.x * vb.x + va.y * vb.y + va.z * vb.z;
    return Math.acos(Math.max(-1, Math.min(1, dot)));
  }

  // Points every `step` radians or closer along each great-circle segment, as a flat xyz array,
  // so long segments still curve correctly when the map is zoomed in.
  function densify(pts, step) {
    const out = [];
    pts.forEach((p, i) => {
      if (i === 0) {
        out.push(p.x, p.y, p.z);
        return;
      }
      const q = pts[i - 1];
      const dot = Math.max(-1, Math.min(1, q.x * p.x + q.y * p.y + q.z * p.z));
      const parts = Math.max(1, Math.ceil(Math.acos(dot) / step));
      for (let k = 1; k <= parts; k += 1) {
        const t = k / parts;
        const vx = q.x + (p.x - q.x) * t;
        const vy = q.y + (p.y - q.y) * t;
        const vz = q.z + (p.z - q.z) * t;
        const m = Math.hypot(vx, vy, vz) || 1;
        out.push(vx / m, vy / m, vz / m);
      }
    });
    return new Float32Array(out);
  }

  // The great circle whose pole is `pole`, as a closed xyz array.
  function greatCircle(pole, samples) {
    const [px, py, pz] = pole;
    let ux = -py;
    let uy = px;
    let uz = 0;
    if (Math.hypot(ux, uy) < 1e-9) [ux, uy, uz] = [1, 0, 0];
    const um = Math.hypot(ux, uy, uz);
    ux /= um; uy /= um; uz /= um;
    const wx = py * uz - pz * uy;
    const wy = pz * ux - px * uz;
    const wz = px * uy - py * ux;
    const out = new Float32Array((samples + 1) * 3);
    for (let i = 0; i <= samples; i += 1) {
      const a = (i / samples) * TAU;
      const c = Math.cos(a);
      const s = Math.sin(a);
      out[i * 3] = ux * c + wx * s;
      out[i * 3 + 1] = uy * c + wy * s;
      out[i * 3 + 2] = uz * c + wz * s;
    }
    return out;
  }

  // The view's frame: f points at the centre, e to the east, n to the north.
  function basis() {
    const ca = Math.cos(view.ra);
    const sa = Math.sin(view.ra);
    const cd = Math.cos(view.dec);
    const sd = Math.sin(view.dec);
    return { f: [cd * ca, cd * sa, sd], e: [-sa, ca, 0], n: [-sd * ca, -sd * sa, cd] };
  }

  function radiusPx(zoom = view.zoom) {
    return zoom * GLOBE * Math.min(size.w, size.h);
  }

  function project(p, B, R) {
    const d = p.x * B.f[0] + p.y * B.f[1] + p.z * B.f[2];
    const e = p.x * B.e[0] + p.y * B.e[1] + p.z * B.e[2];
    const n = p.x * B.n[0] + p.y * B.n[1] + p.z * B.n[2];
    return { sx: size.w / 2 - e * R, sy: size.h / 2 - n * R, front: d > 0 };
  }

  // The sky point under a canvas position, or null outside the globe.
  function unproject(sx, sy) {
    const R = radiusPx();
    const e = (size.w / 2 - sx) / R;
    const n = (size.h / 2 - sy) / R;
    const r2 = e * e + n * n;
    if (r2 >= 1) return null;
    const d = Math.sqrt(1 - r2);
    const B = basis();
    return toRaDec({
      x: d * B.f[0] + e * B.e[0] + n * B.n[0],
      y: d * B.f[1] + e * B.e[1] + n * B.n[1],
      z: d * B.f[2] + e * B.e[2] + n * B.n[2],
    });
  }

  // Angular radius of the visible area around the centre, and the RA/Dec box that holds it.
  function visibleExtent(R) {
    const half = Math.hypot(size.w, size.h) / 2;
    const rho = half >= R ? HALF_PI : Math.asin(half / R);
    const decMin = Math.max(-HALF_PI, view.dec - rho);
    const decMax = Math.min(HALF_PI, view.dec + rho);
    const poleInView = Math.abs(view.dec) + rho >= HALF_PI - 1e-9;
    const raHalf = poleInView ? Math.PI : Math.asin(Math.min(1, Math.sin(rho) / Math.cos(view.dec)));
    return { rho, decMin, decMax, raMin: view.ra - raHalf, raMax: view.ra + raHalf, allRa: poleInView };
  }

  // Half-width of the field frame on screen (TAN plane of half-width tan(fov/2), seen orthographically).
  function frameHalfPx(R = radiusPx(), f = fov) {
    return R * Math.sin((f / 2) * DEG);
  }

  function zoomForFrame(f) {
    const z = (FRAME_SHARE / GLOBE) / Math.sin((f / 2) * DEG);
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  }

  // The zoom given, unless the frame would be too small to read there or not fit in the map.
  function zoomToFit(zoom) {
    const readable = zoomForFrame(fov);
    return zoom >= readable && zoom <= readable * FRAME_ROOM ? zoom : readable;
  }

  function clampZoom(z) {
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  }

  function clampFov(f) {
    return Number.isFinite(f) ? Math.max(0.01, Math.min(FOV_MAX, f)) : fov;
  }

  // ---- drawing ----

  function resize() {
    const rect = els.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w === size.w && h === size.h && dpr === size.dpr) return false;
    size = { w, h, dpr };
    els.canvas.width = Math.max(1, Math.round(w * dpr));
    els.canvas.height = Math.max(1, Math.round(h * dpr));
    mwKey = '';
    return true;
  }

  function invalidate() {
    if (!active || frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      if (active) render();
    });
  }

  function render() {
    if (!size.w || !size.h) return;
    const { w, h, dpr } = size;
    const cx = w / 2;
    const cy = h / 2;
    if (tracked && !flight && !gesture) {
      if (tracked.placed) Object.assign(view, toRaDec(tracked)); // below the horizon too
      else tracked = null;
    }
    const R = radiusPx();
    const B = basis();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // The globe: a lapis sphere, the Milky Way, the grid, the figures and the stars, clipped to the disc.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.clip();
    const sphere = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.05, cx, cy, R);
    sphere.addColorStop(0, STYLE.sphereInner);
    sphere.addColorStop(1, STYLE.sphereOuter);
    ctx.fillStyle = sphere;
    ctx.fillRect(0, 0, w, h);
    drawMilkyWay(B, R);
    const extent = visibleExtent(R);
    drawGrid(B, R, extent);
    ctx.lineWidth = 1;
    ctx.strokeStyle = STYLE.ecliptic;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    tracePolyline(eclipticPath, B, R);
    ctx.stroke();
    ctx.setLineDash([]);
    if (horizon && sats && layers.sats) {
      ctx.strokeStyle = STYLE.horizon;
      ctx.setLineDash([2, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      tracePolyline(horizon.path, B, R);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
    }
    ctx.strokeStyle = STYLE.figures;
    ctx.beginPath();
    for (const strip of figures) tracePolyline(strip, B, R);
    ctx.stroke();
    drawStars(B, R);
    // Shade toward the limb so the disc reads as a sphere.
    const limb = ctx.createRadialGradient(cx, cy, R * 0.62, cx, cy, R);
    limb.addColorStop(0, 'rgba(5, 9, 28, 0)');
    limb.addColorStop(1, STYLE.limbShade);
    ctx.fillStyle = limb;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    if (R < Math.hypot(w, h) / 2) {
      ctx.save();
      ctx.shadowColor = STYLE.rimGlow;
      ctx.shadowBlur = 18;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = STYLE.rim;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // Label boxes already drawn, so later labels can avoid them; starts with the zoom buttons' corner and the finder.
    const placed = [{ x: w - 52, y: 0, w: 52, h: 134 }, { x: 0, y: 0, w: Math.min(268, w - 48), h: 50 }];
    const smallWebb = drawWebbOutlines(B, R);
    const frame = drawFrame(R, placed);
    inView = 0;
    drawExo(B, R);
    drawSatellites(B, R, placed, frame);
    drawBodies(B, R, placed, frame);
    drawMarkersAndLabels(B, R, placed, frame, smallWebb);
    drawExoLabels(placed);
    inView += onScreenMarkers.length + onScreenOutlines.length + onScreenExo.length;
    drawConstellationNames(B, R, placed);
    drawGridLabels(B, R, extent, placed);
    updateReadout();
  }

  // Milky Way: per-pixel lookup of the equirectangular texture, at a reduced resolution (the glow is
  // soft), and coarser still while the view is moving. Redrawn only when the view changes.
  function drawMilkyWay(B, R) {
    if (!milkyWay) return;
    const moving = Boolean(flight || gesture || tracked);
    const step = moving ? 4 : 2.5;
    const bw = Math.max(8, Math.round((size.w * size.dpr) / step));
    const bh = Math.max(8, Math.round((size.h * size.dpr) / step));
    const key = `${view.ra},${view.dec},${view.zoom},${bw},${bh}`;
    if (key !== mwKey) {
      mwKey = key;
      if (mwCanvas.width !== bw || mwCanvas.height !== bh || !mwImage) {
        mwCanvas.width = bw;
        mwCanvas.height = bh;
        mwImage = mwCtx.createImageData(bw, bh);
      }
      const out = mwImage.data;
      const { w: tw, h: th, data: tex } = milkyWay;
      const [f0, f1, f2] = B.f;
      const [e0, e1, e2] = B.e;
      const [n0, n1, n2] = B.n;
      const kx = size.w / bw;
      const ky = size.h / bh;
      const cx = size.w / 2;
      const cy = size.h / 2;
      const [mr, mg, mb] = STYLE.milkyWay;
      const uScale = tw / TAU;
      const vScale = th / Math.PI;
      let o = 0;
      for (let j = 0; j < bh; j += 1) {
        const ny = (cy - (j + 0.5) * ky) / R;
        for (let i = 0; i < bw; i += 1, o += 4) {
          const ex = (cx - (i + 0.5) * kx) / R;
          const r2 = ex * ex + ny * ny;
          if (r2 >= 1) {
            out[o + 3] = 0;
            continue;
          }
          const d = Math.sqrt(1 - r2);
          const px = d * f0 + ex * e0 + ny * n0;
          const py = d * f1 + ex * e1 + ny * n1;
          const pz = d * f2 + ex * e2 + ny * n2;
          let ra = Math.atan2(py, px);
          if (ra < 0) ra += TAU;
          const dec = Math.asin(pz > 1 ? 1 : pz < -1 ? -1 : pz);
          const u = ra * uScale;
          const v = Math.min(th - 1.001, (HALF_PI - dec) * vScale);
          const u0 = Math.floor(u);
          const v0 = Math.floor(v);
          const du = u - u0;
          const dv = v - v0;
          const a = u0 % tw;
          const b = (u0 + 1) % tw;
          const r0 = v0 * tw;
          const r1 = r0 + tw;
          const value = (tex[r0 + a] * (1 - du) + tex[r0 + b] * du) * (1 - dv)
            + (tex[r1 + a] * (1 - du) + tex[r1 + b] * du) * dv;
          out[o] = mr;
          out[o + 1] = mg;
          out[o + 2] = mb;
          out[o + 3] = value * 0.42;
        }
      }
      mwCtx.putImageData(mwImage, 0, 0);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(mwCanvas, 0, 0, size.w, size.h);
  }

  // Adds the visible parts of a polyline (flat xyz array) to the current path, cut at the limb.
  function tracePolyline(xyz, B, R) {
    const [f0, f1, f2] = B.f;
    const [e0, e1, e2] = B.e;
    const [n0, n1, n2] = B.n;
    const cx = size.w / 2;
    const cy = size.h / 2;
    let pd = 0;
    let pe = 0;
    let pn = 0;
    for (let i = 0; i < xyz.length; i += 3) {
      const x = xyz[i];
      const y = xyz[i + 1];
      const z = xyz[i + 2];
      const d = x * f0 + y * f1 + z * f2;
      const e = x * e0 + y * e1 + z * e2;
      const n = x * n0 + y * n1 + z * n2;
      if (i === 0) {
        if (d > 0) ctx.moveTo(cx - e * R, cy - n * R);
      } else if (d > 0 && pd > 0) {
        ctx.lineTo(cx - e * R, cy - n * R);
      } else if ((d > 0) !== (pd > 0)) {
        const t = pd / (pd - d);
        let le = pe + (e - pe) * t;
        let ln = pn + (n - pn) * t;
        const m = Math.hypot(le, ln) || 1;
        le /= m;
        ln /= m;
        if (d > 0) {
          ctx.moveTo(cx - le * R, cy - ln * R);
          ctx.lineTo(cx - e * R, cy - n * R);
        } else {
          ctx.lineTo(cx - le * R, cy - ln * R);
        }
      }
      pd = d;
      pe = e;
      pn = n;
    }
  }

  function gridSteps(extent) {
    const decSpan = (2 * extent.rho) / DEG;
    const raSpan = extent.allRa ? 360 : decSpan / Math.max(0.05, Math.cos(view.dec));
    const decStep = DEC_STEPS.find((s) => decSpan / s >= 3.5) ?? DEC_STEPS[DEC_STEPS.length - 1];
    const raStep = RA_STEPS.find((s) => raSpan / s >= 3.5) ?? RA_STEPS[RA_STEPS.length - 1];
    return { decStep, raStep };
  }

  function drawGrid(B, R, extent) {
    const { decStep, raStep } = gridSteps(extent);
    const lines = { normal: [], strong: [] };
    // Meridians (lines of constant RA).
    const raFrom = extent.allRa ? 0 : Math.ceil(extent.raMin / DEG / raStep) * raStep;
    const raTo = extent.allRa ? 360 - raStep / 2 : extent.raMax / DEG;
    const decA = extent.decMin;
    const decB = extent.decMax;
    for (let ra = raFrom; ra <= raTo + 1e-9; ra += raStep) {
      const pts = [];
      for (let k = 0; k <= 64; k += 1) pts.push(vector(ra * DEG, decA + ((decB - decA) * k) / 64));
      const raNorm = ((ra % 360) + 360) % 360;
      (Math.abs(raNorm) < 1e-6 ? lines.strong : lines.normal).push(flat(pts));
    }
    // Parallels (lines of constant Dec).
    const decFrom = Math.ceil(extent.decMin / DEG / decStep) * decStep;
    for (let dec = decFrom; dec <= extent.decMax / DEG + 1e-9; dec += decStep) {
      if (Math.abs(dec) >= 90 - 1e-9) continue;
      const pts = [];
      const raA = extent.allRa ? 0 : extent.raMin;
      const raB = extent.allRa ? TAU : extent.raMax;
      for (let k = 0; k <= 96; k += 1) pts.push(vector(raA + ((raB - raA) * k) / 96, dec * DEG));
      (Math.abs(dec) < 1e-9 ? lines.strong : lines.normal).push(flat(pts));
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = STYLE.grid;
    ctx.beginPath();
    for (const l of lines.normal) tracePolyline(l, B, R);
    ctx.stroke();
    ctx.strokeStyle = STYLE.gridStrong;
    ctx.beginPath();
    for (const l of lines.strong) tracePolyline(l, B, R);
    ctx.stroke();
  }

  function flat(pts) {
    const out = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => {
      out[i * 3] = p.x;
      out[i * 3 + 1] = p.y;
      out[i * 3 + 2] = p.z;
    });
    return out;
  }

  // RA labels along a parallel low in the view, Dec labels along a meridian to the left (east).
  function drawGridLabels(B, R, extent, placed) {
    const { decStep, raStep } = gridSteps(extent);
    ctx.font = `11px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    // Placed by the canvas's half-height and half-width (not its diagonal), so they stay on screen.
    const vHalf = Math.asin(Math.min(1, size.h / 2 / R));
    const hHalf = Math.asin(Math.min(1, size.w / 2 / R));
    const labelDec = Math.max(-80 * DEG, Math.min(80 * DEG, view.dec - vHalf * 0.8));
    const raFrom = extent.allRa ? 0 : Math.ceil(extent.raMin / DEG / raStep) * raStep;
    const raTo = extent.allRa ? 360 - raStep / 2 : extent.raMax / DEG;
    for (let ra = raFrom; ra <= raTo + 1e-9; ra += raStep) {
      const s = project(vector(ra * DEG, labelDec), B, R);
      if (s.front) drawText(formatRaLabel(((ra % 360) + 360) % 360, raStep), s.sx, s.sy - 9, STYLE.gridLabel, placed, 6);
    }
    // East of centre (left on screen), far enough out to keep clear of the frame.
    const labelRa = view.ra + Math.min(80 * DEG, (0.8 * hHalf) / Math.max(0.2, Math.cos(view.dec)));
    const decFrom = Math.ceil(extent.decMin / DEG / decStep) * decStep;
    for (let dec = decFrom; dec <= extent.decMax / DEG + 1e-9; dec += decStep) {
      if (Math.abs(dec) >= 90 - 1e-9) continue;
      const s = project(vector(labelRa, dec * DEG), B, R);
      if (s.front) drawText(formatDecLabel(dec, decStep), s.sx + 4, s.sy - 8, STYLE.gridLabel, placed, 6, 'left');
    }
  }

  function drawStars(B, R) {
    if (!stars) return;
    const { n, x, y, z, radius, bucket, glow } = stars;
    const [f0, f1, f2] = B.f;
    const [e0, e1, e2] = B.e;
    const [n0, n1, n2] = B.n;
    const cx = size.w / 2;
    const cy = size.h / 2;
    const boost = Math.min(1.9, 1 + 0.18 * Math.log2(view.zoom));
    const paths = BV_COLOURS.flatMap(() => [new Path2D(), new Path2D()]);
    const glows = [];
    for (let i = 0; i < n; i += 1) {
      const px = x[i];
      const py = y[i];
      const pz = z[i];
      if (px * f0 + py * f1 + pz * f2 <= 0) continue;
      const sx = cx - (px * e0 + py * e1 + pz * e2) * R;
      const sy = cy - (px * n0 + py * n1 + pz * n2) * R;
      if (sx < -8 || sy < -8 || sx > size.w + 8 || sy > size.h + 8) continue;
      const r = radius[i] * boost;
      const path = paths[bucket[i]];
      path.moveTo(sx + r, sy);
      path.arc(sx, sy, r, 0, TAU);
    }
    for (const i of glow) {
      if (x[i] * f0 + y[i] * f1 + z[i] * f2 <= 0) continue;
      glows.push({
        sx: cx - (x[i] * e0 + y[i] * e1 + z[i] * e2) * R,
        sy: cy - (x[i] * n0 + y[i] * n1 + z[i] * n2) * R,
        r: radius[i] * boost,
      });
    }
    for (const g of glows) {
      const halo = ctx.createRadialGradient(g.sx, g.sy, 0, g.sx, g.sy, g.r * 3.4);
      halo.addColorStop(0, 'rgba(236, 230, 214, 0.32)');
      halo.addColorStop(1, 'rgba(236, 230, 214, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(g.sx, g.sy, g.r * 3.4, 0, TAU);
      ctx.fill();
    }
    paths.forEach((path, k) => {
      ctx.globalAlpha = k % 2 ? 0.72 : 1;
      ctx.fillStyle = BV_COLOURS[k >> 1];
      ctx.fill(path);
    });
    ctx.globalAlpha = 1;
  }

  // The field frame: the cutout's TAN square, drawn on the sphere around the centre, with a reticle
  // and its size. Returns its half-width on screen and whether it can be resized by its corners.
  function drawFrame(R, placed) {
    const cx = size.w / 2;
    const cy = size.h / 2;
    const half = Math.tan((fov / 2) * DEG);
    const hf = frameHalfPx(R);
    const resizable = hf >= 22;
    ctx.save();
    if (hf >= 7) {
      // Edges sampled in the tangent plane, so a wide frame bows the way the cutout does.
      ctx.beginPath();
      const steps = 12;
      const corner = (xi, eta, first) => {
        const m = Math.sqrt(1 + xi * xi + eta * eta);
        const sx = cx - (xi / m) * R;
        const sy = cy - (eta / m) * R;
        if (first) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      };
      for (let k = 0; k <= steps; k += 1) corner(half - (2 * half * k) / steps, half, k === 0);
      for (let k = 1; k <= steps; k += 1) corner(-half, half - (2 * half * k) / steps, false);
      for (let k = 1; k <= steps; k += 1) corner(-half + (2 * half * k) / steps, -half, false);
      for (let k = 1; k <= steps; k += 1) corner(half, -half + (2 * half * k) / steps, false);
      ctx.closePath();
      ctx.fillStyle = STYLE.frameShade;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = STYLE.frame;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
      ctx.shadowBlur = 3;
      ctx.stroke();
    } else {
      // Too small to see: corner brackets of a fixed size mark where it is.
      const b = 9;
      const arm = 4;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = STYLE.frame;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
      ctx.shadowBlur = 3;
      ctx.beginPath();
      for (const [sxSign, sySign] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const x0 = cx + sxSign * b;
        const y0 = cy + sySign * b;
        ctx.moveTo(x0 - sxSign * arm, y0);
        ctx.lineTo(x0, y0);
        ctx.lineTo(x0, y0 - sySign * arm);
      }
      ctx.stroke();
    }
    // Reticle: inside a large frame, outside a small one.
    const inner = hf >= 34;
    const gap = inner ? 6 : Math.max(hf, 9) + 5;
    const arm = inner ? 10 : 12;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.moveTo(cx + dx * gap, cy + dy * gap);
      ctx.lineTo(cx + dx * (gap + arm), cy + dy * (gap + arm));
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (resizable) {
      ctx.fillStyle = STYLE.frame;
      for (const [sxSign, sySign] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const m = Math.sqrt(1 + 2 * half * half);
        const sx = cx + sxSign * (half / m) * R;
        const sy = cy + sySign * (half / m) * R;
        ctx.fillRect(sx - 3.5, sy - 3.5, 7, 7);
      }
    }
    ctx.restore();
    // `box` is how far the frame and its reticle reach from the centre; labels go outside it.
    const box = inner ? hf : gap + arm;
    const area = { x: cx - box - 2, y: cy - box - 2, w: 2 * box + 4, h: 2 * box + 4 };
    placed.push(area);
    ctx.font = `12px ${FONT_MONO}`;
    const text = formatFov(fov);
    const spots = inner
      ? [[cx + box + 6, cy - box - 6, 'left'], [cx - box - 6, cy - box - 6, 'right'], [cx + box + 6, cy + box + 16, 'left']]
      : [[cx + box + 6, cy + 4, 'left'], [cx - box - 6, cy + 4, 'right'], [cx, cy - box - 8, 'center']];
    if (!spots.some(([x, y, align]) => drawText(text, x, y, STYLE.frame, placed, 0, align))) {
      drawText(text, spots[0][0], spots[0][1], STYLE.frame, placed, 0, spots[0][2], true);
    }
    return { hf, resizable, box, area, inner };
  }

  // Webb images large enough on screen are drawn as their outlines (and can be clicked inside); the
  // others are returned, to be drawn as hexagons with the preset symbols.
  function drawWebbOutlines(B, R) {
    onScreenOutlines = [];
    const small = [];
    if (!layers.telescopes) return small;
    for (const item of webb) {
      if (types && !types.has(`telescopes:${item.telescope}`) && item.id !== selectedWebbId) continue;
      const c = project(item, B, R);
      if (!c.front) continue;
      const reachPx = R * Math.sin(item.fov * DEG) + 20;
      if (c.sx < -reachPx || c.sy < -reachPx || c.sx > size.w + reachPx || c.sy > size.h + reachPx) continue;
      const rings = [];
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      let behind = false;
      for (const ring of item.rings) {
        const pts = ring.map((v) => {
          const p = project(v, B, R);
          if (!p.front) behind = true;
          x0 = Math.min(x0, p.sx);
          y0 = Math.min(y0, p.sy);
          x1 = Math.max(x1, p.sx);
          y1 = Math.max(y1, p.sy);
          return [p.sx, p.sy];
        });
        rings.push(pts);
      }
      if (behind || Math.max(x1 - x0, y1 - y0) < WEBB_OUTLINE_MIN_PX) {
        small.push({ webb: item, sx: c.sx, sy: c.sy });
        continue;
      }
      const isSelected = item.id === selectedWebbId;
      ctx.beginPath();
      for (const pts of rings) {
        pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
      }
      ctx.fillStyle = item.tone.fill;
      ctx.fill();
      ctx.lineWidth = isSelected || item === hovered ? 1.8 : 1.2;
      ctx.strokeStyle = isSelected || item === hovered ? item.tone.selected : item.tone.line;
      ctx.stroke();
      onScreenOutlines.push({ webb: item, rings, sx: (x0 + x1) / 2, sy: y0, label: item.label, fov: item.fov });
    }
    return small;
  }

  function drawMarkersAndLabels(B, R, placed, frame, smallWebb) {
    const cx = size.w / 2;
    const cy = size.h / 2;
    const s = Math.min(6.5, 4 + 0.5 * Math.log2(view.zoom));
    onScreenMarkers = [];
    const visible = [];
    for (const preset of layers.targets ? presets : []) {
      if (types && !types.has(`targets:${preset.category}`) && preset.id !== selectedId) continue;
      const p = project(preset, B, R);
      if (!p.front || p.sx < -10 || p.sy < -10 || p.sx > size.w + 10 || p.sy > size.h + 10) continue;
      const matches = !filterIds || filterIds.has(preset.id);
      visible.push({ preset, sx: p.sx, sy: p.sy, matches, label: preset.label, fov: preset.fov });
    }
    // Faded symbols first, then the matching ones, then the selected one on top.
    const order = (m) => (m.preset.id === selectedId ? 2 : m.matches ? 1 : 0);
    visible.sort((a, b) => order(a) - order(b));
    for (const m of smallWebb) {
      if (m.sx < -10 || m.sy < -10 || m.sx > size.w + 10 || m.sy > size.h + 10) continue;
      const isSelected = m.webb.id === selectedWebbId;
      ctx.lineWidth = isSelected ? 1.8 : 1.2;
      ctx.strokeStyle = isSelected || m.webb === hovered ? m.webb.tone.selected : m.webb.tone.line;
      if (m.webb.tone === TONE.rubin) drawCircle(ctx, m.sx, m.sy, isSelected ? s + 1 : s);
      else if (m.webb.tone === TONE.eht) drawRing(ctx, m.sx, m.sy, isSelected ? s + 1 : s);
      else drawHexagon(ctx, m.sx, m.sy, isSelected ? s + 1 : s);
      onScreenMarkers.push({ ...m, label: m.webb.label, fov: m.webb.fov });
    }
    for (const m of visible) {
      const isSelected = m.preset.id === selectedId;
      ctx.lineWidth = isSelected ? 1.8 : 1.2;
      ctx.strokeStyle = isSelected || m.preset === hovered ? STYLE.selected : m.matches ? STYLE.marker : STYLE.markerFaded;
      drawSymbol(ctx, m.preset.category, m.sx, m.sy, isSelected ? s + 1 : s);
      if (m.matches || isSelected) onScreenMarkers.push(m);
    }

    // Labels: the selected preset or telescope image always; the others when few enough are on screen to read.
    ctx.font = `12px ${FONT_UI}`;
    const selected = visible.find((m) => m.preset.id === selectedId)
      ?? [...onScreenMarkers, ...onScreenOutlines].find((m) => m.webb && m.webb.id === selectedWebbId);
    if (selected) {
      const colour = selected.webb ? selected.webb.tone.selected : STYLE.selected;
      const atCentre = Math.hypot(selected.sx - cx, selected.sy - cy) < 3 || selected.rings;
      if (atCentre) {
        const below = drawText(selected.label, cx, cy + frame.box + 16, colour, placed, 2, 'center');
        if (!below) drawText(selected.label, cx, cy - frame.box - 8, colour, placed, 2, 'center', true);
      } else placeLabel(selected, s, placed, colour, true);
    }
    const candidates = [...onScreenMarkers, ...onScreenOutlines].filter((m) => m !== selected);
    if (candidates.length <= 40 || view.zoom >= 10) {
      candidates.sort((a, b) => b.fov - a.fov); // larger objects first
      for (const m of candidates.slice(0, 60)) {
        if (m.rings) drawText(m.label, m.sx, m.sy - 6, m.webb.tone.label, placed, 2, 'center');
        else placeLabel(m, s, placed, m.webb ? m.webb.tone.label : STYLE.label, false);
      }
    }
  }

  // ---- planets, moons, spacecraft and stars with planets ----

  function onCanvas(p, margin = 10) {
    return p.front && p.sx > -margin && p.sy > -margin && p.sx < size.w + margin && p.sy < size.h + margin;
  }

  // Half the width of a body's real disc on screen.
  function trueRadius(body, R) {
    return body.radius && body.dist ? Math.min(20000, (body.radius / body.dist) * R) : 0;
  }

  function symbolRadius(body, R) {
    const real = trueRadius(body, R);
    if (body.layer === 'planets' || body.id === 'moon') return Math.max(DISC_PX[body.id] ?? DISC_PX_DWARF, real);
    if (body.layer === 'moons') return Math.max(body.radius ? 2.6 : 1.7, real);
    return 3.4;
  }

  // Whether the legends' switches and the types picked in them let something of this kind be drawn.
  function shows(layer, kind) {
    return layers[layer] && (!types || types.has(`${layer}:${kind}`));
  }

  function drawBodies(B, R, placed, frame) {
    onScreenBodies = [];
    // Labels may stand inside a large frame (that is where a planet's moons are), not on its reticle.
    const cx = size.w / 2;
    const cy = size.h / 2;
    const avoid = placed.filter((b) => b !== frame.area);
    if (!frame.inner) avoid.push(frame.area);

    const at = new Map(); // body → its place on screen
    const collapsed = new Map(); // planet → how many of its moons are still too close to it to draw
    const drawn = { small: [], craft: [], moons: [], planets: [] };
    for (const body of bodies) {
      if (!body.shown || body.at) continue;
      if (!showsBody(body)) continue;
      const p = project(body, B, R);
      const spot = { body, sx: p.sx, sy: p.sy, front: p.front, r: symbolRadius(body, R) };
      at.set(body, spot);
      if (body.layer !== 'moons' && onCanvas(p, spot.r + 10)) drawn[body.layer].push(spot);
    }
    if (layers.moons) {
      for (const [body, spot] of at) {
        if (body.layer !== 'moons') continue;
        if (!body.parent) { // the Earth's own Moon
          if (onCanvas(spot, spot.r + 10)) drawn.moons.push(spot);
          continue;
        }
        if (!spot.front) continue;
        const host = at.get(body.parent) ?? { ...project(body.parent, B, R), r: layers.planets ? symbolRadius(body.parent, R) : 0 };
        const apart = Math.hypot(spot.sx - host.sx, spot.sy - host.sy);
        const disc = trueRadius(body.parent, R);
        const showsDisc = disc >= host.r - 1e-6;
        // Behind the planet's disc: really out of sight. Too close to tell apart at this zoom: counted instead.
        if (showsDisc && apart < disc && !body.nearer) continue;
        if (!showsDisc && apart < host.r + spot.r + 1.5) {
          collapsed.set(body.parent, (collapsed.get(body.parent) ?? 0) + 1);
          continue;
        }
        if (onCanvas(spot)) drawn.moons.push(spot);
      }
    }

    for (const spot of drawn.small) drawSmallBody(spot, B, R);
    for (const spot of drawn.craft) {
      ctx.strokeStyle = tint(spot.body, STYLE.craft);
      ctx.fillStyle = 'rgba(8, 13, 36, 0.85)';
      ctx.lineWidth = isChosen(spot.body) ? 2 : 1.4;
      drawCraft(ctx, spot.body.kind, spot.sx, spot.sy, isChosen(spot.body) ? 5.6 : 4.6);
    }
    const behind = drawn.moons.filter((m) => m.body.parent && !m.body.nearer);
    const before = drawn.moons.filter((m) => !behind.includes(m));
    for (const spot of behind) drawDisc(spot, STYLE.moon);
    // The larger the disc the further back, so Venus is not lost behind the Sun's symbol.
    drawn.planets.sort((a, b) => b.r - a.r);
    for (const spot of drawn.planets) {
      if (spot.body.id === 'saturn') drawSaturn(spot, B, R);
      else drawDisc(spot, spot.body.colour);
    }
    for (const spot of before) drawDisc(spot, spot.body.colour ?? STYLE.moon);

    onScreenBodies = [...drawn.small, ...drawn.craft, ...behind, ...before, ...drawn.planets];
    // Of the types picked: not a planet that is there only for its moons, but the moons still folded into it.
    inView += onScreenBodies.filter((m) => !types || types.has(typeOf(m.body))).length;
    for (const [planet, count] of collapsed) if (at.get(planet) && onCanvas(at.get(planet), 10)) inView += count;

    // Names, the most looked-for first, each where there is still room; none across a disc.
    for (const m of [...drawn.planets, ...drawn.moons.filter((x) => x.body.radius)]) {
      const wide = m.body.id === 'saturn' ? m.r * 2 : m.r;
      avoid.push({ x: m.sx - wide, y: m.sy - m.r, w: wide * 2, h: m.r * 2, disc: true });
    }
    ctx.font = `600 13px ${FONT_UI}`;
    const chosen = onScreenBodies.find((m) => isChosen(m.body));
    if (chosen) nameBody(chosen, collapsed, avoid, STYLE.bodySelected, true, cx, cy, frame);
    for (const m of [...drawn.planets].sort((a, b) => a.sy - b.sy)) {
      if (m !== chosen) nameBody(m, collapsed, avoid, STYLE.planetLabel, false);
    }
    const ownMoon = before.find((m) => m.body.id === 'moon');
    if (ownMoon && ownMoon !== chosen) nameBody(ownMoon, collapsed, avoid, STYLE.planetLabel, false);
    ctx.font = `12px ${FONT_UI}`;
    const moons = drawn.moons.filter((m) => m !== chosen && m !== ownMoon).sort((a, b) => importance(b.body) - importance(a.body));
    // The small moons far from their planet get names once zoomed in on it, not on the wide sky.
    const lone = moons.length <= 60 && view.zoom > 25 ? moons : moons.filter((m) => m.body.radius);
    for (const m of lone.slice(0, 70)) labelBeside(m, m.body.name, avoid, STYLE.moonLabel);
    const others = [...drawn.craft, ...drawn.small].filter((m) => m !== chosen);
    const roomy = view.zoom >= 2.6 || others.length <= 24;
    for (const m of others) {
      if (roomy || m.body.kind === 'leaving' || m.body.kind === 'telescope') {
        labelBeside(m, m.body.name, avoid, m.body.layer === 'craft' ? STYLE.craftLabel : STYLE.smallLabel);
      }
    }
    placed.push(...avoid.filter((b) => !b.disc && !placed.includes(b)));
  }

  // The chosen object is always drawn; so is a planet whose moons were picked, for them to be moons of something.
  function showsBody(body) {
    const type = typeOf(body);
    if (layers[body.layer] && (!types || types.has(type) || isChosen(body))) return true;
    if (!types || !layers.moons || body.layer === 'moons') return false;
    return types.has(`moons:${body.id}`) || (types.has('moons:rest') && hostsOfRest.has(body));
  }

  function importance(body) {
    return (body.radius ?? 0) + (body.name.startsWith('S/') ? 0 : 1);
  }

  function isChosen(body) {
    return body.id === selectedBodyId;
  }

  function tint(body, colour) {
    return isChosen(body) || body === hovered ? STYLE.bodySelected : colour;
  }

  // 'Jupiter', then in a quieter voice how many moons are still folded into it.
  function nameBody(m, collapsed, avoid, colour, force, cx, cy, frame) {
    const folded = collapsed.get(m.body) ?? 0;
    const more = folded ? `+${folded} ${folded === 1 ? 'moon' : 'moons'}` : '';
    const isCentred = force && Math.hypot(m.sx - cx, m.sy - cy) < 3;
    const w = ctx.measureText(m.body.name).width;
    if (isCentred) {
      const below = Math.max(frame.inner ? 26 : frame.box + 4, m.r + 6) + 12;
      const total = w + (more ? ctx.measureText(` ${more}`).width : 0);
      const y = cy + below < size.h - 6 ? cy + below : cy + (frame.inner ? 38 : frame.box + 16);
      drawText(m.body.name, cx - total / 2, y, colour, avoid, 1, 'left', true, w);
      if (more) drawText(more, cx - total / 2 + w + 4, y, STYLE.moonLabel, avoid, 1, 'left', true);
      return;
    }
    const side = labelBeside(m, m.body.name, avoid, colour, force);
    if (!side || !more) return;
    // Beside the name if that is free, under it if not.
    const font = ctx.font;
    ctx.font = `11.5px ${FONT_UI}`;
    const x = side.x + side.w;
    if (!drawText(more, x + 1, side.y, STYLE.moonLabel, avoid, 0, 'left')) drawText(more, side.x + 2, side.y + 15, STYLE.moonLabel, avoid, 0, 'left');
    ctx.font = font;
  }

  // Writes a name next to its symbol where there is room; returns the box it took, or null.
  function labelBeside(m, text, avoid, colour, force = false) {
    const w = ctx.measureText(text).width;
    const wide = m.body.id === 'saturn' ? m.r * 2.3 : m.r;
    if (m.r > Math.min(size.w, size.h) / 2) return null; // the disc fills the view
    const gap = wide + 5;
    const spots = [
      [m.sx + gap, m.sy + 4, 'left'], [m.sx - gap, m.sy + 4, 'right'],
      [m.sx, m.sy - m.r - 7, 'center'], [m.sx, m.sy + m.r + 15, 'center'],
    ];
    for (const [x, y, align] of spots) {
      if (drawText(text, x, y, colour, avoid, 1, align, false, w)) return avoid[avoid.length - 1] && { x: avoid[avoid.length - 1].x + 1, y, w: w + 2 };
    }
    if (!force) return null;
    drawText(text, spots[0][0], spots[0][1], colour, avoid, 1, 'left', true, w);
    return { x: spots[0][0], y: spots[0][1], w: w + 2 };
  }

  function drawDisc({ body, sx, sy, r }, colour) {
    ctx.save();
    if (body.id === 'sun') {
      const glow = ctx.createRadialGradient(sx, sy, r * 0.6, sx, sy, r * 2.6);
      glow.addColorStop(0, 'rgba(255, 215, 106, 0.5)');
      glow.addColorStop(1, 'rgba(255, 215, 106, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, r * 2.6, 0, TAU);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, TAU);
    ctx.fillStyle = colour;
    ctx.fill();
    if (r > 3.8) {
      const shade = ctx.createRadialGradient(sx - r * 0.3, sy - r * 0.35, 0, sx, sy, r);
      shade.addColorStop(0, 'rgba(255, 255, 255, 0.28)');
      shade.addColorStop(0.55, 'rgba(0, 0, 0, 0)');
      shade.addColorStop(1, 'rgba(8, 10, 30, 0.5)');
      ctx.fillStyle = shade;
      ctx.fill();
    }
    ctx.lineWidth = isChosen(body) || body === hovered ? 2 : 1;
    ctx.strokeStyle = isChosen(body) || body === hovered ? STYLE.bodySelected : 'rgba(8, 13, 36, 0.9)';
    ctx.stroke();
    ctx.restore();
  }

  // Saturn with its rings: a fixed small emblem from afar, the rings' true tilt and size close up.
  function drawSaturn(spot, B, R) {
    const { body, sx, sy, r } = spot;
    const real = trueRadius(body, R) >= r - 1e-6;
    const [ra, dec] = RINGS.pole;
    const u = { x: -Math.sin(ra), y: Math.cos(ra), z: 0 };
    const w = { x: -Math.sin(dec) * Math.cos(ra), y: -Math.sin(dec) * Math.sin(ra), z: Math.cos(dec) };
    const k = r / (body.radius ?? 60268);
    const ring = (km, from, to) => {
      const pts = [];
      for (let i = 0; i <= 48; i += 1) {
        const a = from + ((to - from) * i) / 48;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const d = { x: u.x * c + w.x * s, y: u.y * c + w.y * s, z: u.z * c + w.z * s };
        const e = d.x * B.e[0] + d.y * B.e[1] + d.z * B.e[2];
        const n = d.x * B.n[0] + d.y * B.n[1] + d.z * B.n[2];
        pts.push([sx - e * km * k, sy - n * km * k]);
      }
      return pts;
    };
    // Which half of the circle lies beyond the planet: where the direction points away from the Earth.
    const away = Math.atan2(w.x * body.x + w.y * body.y + w.z * body.z, u.x * body.x + u.y * body.y + u.z * body.z);
    const half = (from) => {
      if (real) {
        const outer = ring(RINGS.outer, from, from + Math.PI);
        const inner = ring(RINGS.inner, from, from + Math.PI).reverse();
        ctx.beginPath();
        [...outer, ...inner].forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.fillStyle = 'rgba(226, 205, 156, 0.72)';
        ctx.fill();
      } else {
        ctx.beginPath();
        ring((RINGS.outer + RINGS.inner) / 2, from, from + Math.PI).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.lineWidth = 1.7;
        ctx.strokeStyle = isChosen(body) || body === hovered ? STYLE.bodySelected : '#e7d3a1';
        ctx.stroke();
      }
    };
    half(away - Math.PI / 2);
    drawDisc(spot, body.colour);
    half(away + Math.PI / 2);
  }

  function drawSmallBody({ body, sx, sy }, B, R) {
    const colour = tint(body, STYLE.small);
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 1.3;
    let tail = null;
    if (body.tail) {
      const p = project(body.tail, B, R);
      tail = Math.atan2(p.sy - sy, p.sx - sx);
    }
    drawSmall(ctx, body.kind, sx, sy, isChosen(body) ? 4.4 : 3.4, tail ?? -0.6);
  }

  // Satellites: dots by type, each with a short trail pointing back the way it came, so they cannot be taken
  // for stars. Up to 17,000 (all of them, from the centre of the Earth), so one path per type.
  function drawSatellites(B, R, placed, frame) {
    onScreenSats.n = 0;
    if (!sats || !layers.sats) return;
    const v = sats.view;
    if (onScreenSats.i.length < v.count) {
      onScreenSats = { n: 0, i: new Int32Array(v.index.length), x: new Float32Array(v.index.length), y: new Float32Array(v.index.length) };
    }
    if (horizon) nameHorizon(B, R, placed);
    const kinds = sats.doc.kinds;
    const wanted = kinds.map((k) => shows('sats', k));
    const chosen = selectedBodyId ? sats.byId(selectedBodyId) : null;
    const grow = Math.min(2.2, 1 + 0.32 * Math.log2(view.zoom)) * (types ? 1.4 : 1); // picked out, they are what is looked for
    const crowded = v.count > 4000 && view.zoom < 3; // all of them on the wide sky: finer, and without trails
    const dots = kinds.map(() => new Path2D());
    const trails = kinds.map(() => new Path2D());
    const half = kinds.map((k) => (SAT_STYLE[k].size * grow * (crowded ? 0.62 : 1)) / 2);
    const [f0, f1, f2] = B.f;
    const [e0, e1, e2] = B.e;
    const [n0, n1, n2] = B.n;
    const cx = size.w / 2;
    const cy = size.h / 2;
    let n = 0;
    for (let c = 0; c < v.count; c += 1) {
      if (!wanted[v.kind[c]] && v.index[c] !== chosen?.index) continue;
      const x = v.x[c];
      const y = v.y[c];
      const z = v.z[c];
      if (x * f0 + y * f1 + z * f2 <= 0) continue;
      const sx = cx - (x * e0 + y * e1 + z * e2) * R;
      const sy = cy - (x * n0 + y * n1 + z * n2) * R;
      if (sx < -20 || sy < -20 || sx > size.w + 20 || sy > size.h + 20) continue;
      const k = v.kind[c];
      const h = half[k];
      dots[k].rect(sx - h, sy - h, h * 2, h * 2);
      onScreenSats.i[n] = v.index[c];
      onScreenSats.x[n] = sx;
      onScreenSats.y[n] = sy;
      n += 1;
      if (!crowded && SAT_STYLE[kinds[k]].trail) {
        const tx = cx - (v.tx[c] * e0 + v.ty[c] * e1 + v.tz[c] * e2) * R;
        const ty = cy - (v.tx[c] * n0 + v.ty[c] * n1 + v.tz[c] * n2) * R;
        const long = Math.hypot(tx - sx, ty - sy);
        if (long < 1) continue;
        const k2 = Math.min(1, 26 / long);
        trails[k].moveTo(sx, sy);
        trails[k].lineTo(sx + (tx - sx) * k2, sy + (ty - sy) * k2);
      }
    }
    onScreenSats.n = n;
    inView += n;
    if (chosen?.placed) drawTrack(chosen, B, R);
    ctx.lineWidth = Math.min(1.6, 0.8 * grow);
    for (const name of SAT_KINDS) {
      const k = kinds.indexOf(name);
      if (k < 0) continue;
      ctx.strokeStyle = SAT_STYLE[name].colour;
      ctx.globalAlpha = SAT_STYLE[name].trail * 0.6;
      ctx.stroke(trails[k]);
      ctx.globalAlpha = name === 'starlink' || name === 'other' ? 0.8 : 1;
      ctx.fillStyle = SAT_STYLE[name].colour;
      ctx.fill(dots[k]);
    }
    ctx.globalAlpha = 1;
    nameSatellites(chosen, kinds, placed, frame);
    if (chosen?.placed && !chosen.shown) drawBelow(chosen, B, R, placed, frame);
  }

  // The chosen satellite while it is below the horizon: hollow, in its direction through the Earth.
  function drawBelow(item, B, R, placed, frame) {
    const p = project(item, B, R);
    if (!p.front) return;
    ctx.strokeStyle = SAT_STYLE[item.kind].colour;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(p.sx - 3.5, p.sy - 3.5, 7, 7);
    ctx.strokeStyle = STYLE.bodySelected;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, 9, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    nameChosen(item, p, placed, frame);
  }

  // The chosen satellite's name and, under it, what there is to say about where it is.
  function nameChosen(item, { sx, sy }, avoid, frame) {
    const centred = Math.hypot(sx - size.w / 2, sy - size.h / 2) < 3;
    let y = sy + (centred ? (frame.inner ? 38 : frame.box + 16) : 24);
    ctx.font = `600 12.5px ${FONT_UI}`;
    drawText(item.name, sx, y, STYLE.bodySelected, avoid, 1, 'center', true);
    ctx.font = `12px ${FONT_UI}`;
    for (const text of statusOf(item)) {
      y += 16;
      drawText(text, sx, y, STYLE.satLabel, avoid, 1, 'center', true);
    }
  }

  function nameSatellites(chosen, kinds, placed, frame) {
    const cx = size.w / 2;
    const cy = size.h / 2;
    const avoid = placed.filter((b) => b !== frame.area);
    if (!frame.inner) avoid.push(frame.area);
    const ring = (sx, sy) => {
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = STYLE.bodySelected;
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, TAU);
      ctx.stroke();
    };
    const few = onScreenSats.n <= 45 && view.zoom > 4;
    for (let k = 0; k < onScreenSats.n; k += 1) {
      const i = onScreenSats.i[k];
      const kind = kinds[sats.doc.kind[i]];
      const isIt = chosen && chosen.index === i;
      if (!isIt && hovered?.index !== i && kind !== 'station' && !few) continue;
      const item = sats.item(i);
      const spot = { body: item, sx: onScreenSats.x[k], sy: onScreenSats.y[k], r: 4 };
      if (isIt || hovered === item) ring(spot.sx, spot.sy);
      if (isIt && Math.hypot(spot.sx - cx, spot.sy - cy) < 3) {
        nameChosen(item, spot, avoid, frame);
      } else if (isIt || ((few || kind === 'station') && !item.with)) {
        ctx.font = `${isIt || kind === 'station' ? '600 12.5px' : '12px'} ${FONT_UI}`;
        labelBeside(spot, item.name, avoid, isIt ? STYLE.bodySelected : kind === 'station' ? '#ffffff' : STYLE.satLabel, Boolean(isIt));
      }
    }
    placed.push(...avoid.filter((b) => !placed.includes(b)));
  }

  // The chosen satellite's way across the sky, before and after this moment.
  // The part below the horizon is dashed, and only drawn while the satellite is there.
  function drawTrack(item, B, R) {
    ctx.strokeStyle = STYLE.satTrack;
    ctx.lineWidth = 1.4;
    tracePath(sats.track(item), B, R);
    if (item.shown) return;
    ctx.setLineDash([3, 5]);
    tracePath(sats.track(item, false), B, R);
    ctx.setLineDash([]);
  }

  function tracePath(points, B, R) {
    ctx.beginPath();
    let run = [];
    const flush = () => {
      if (run.length > 6) tracePolyline(new Float32Array(run), B, R);
      run = [];
    };
    for (const p of points) {
      if (p) run.push(p.x, p.y, p.z);
      else flush();
    }
    flush();
    ctx.stroke();
  }

  // The horizon's name, where the line comes closest to the middle of the view.
  function nameHorizon(B, R, placed) {
    const [px, py, pz] = horizon.pole;
    const [x, y, z] = B.f;
    const d = x * px + y * py + z * pz;
    const m = Math.sqrt(Math.max(1e-9, 1 - d * d));
    const p = project({ x: (x - d * px) / m, y: (y - d * py) / m, z: (z - d * pz) / m }, B, R);
    if (!onCanvas(p, -30)) return;
    ctx.font = `12px ${FONT_UI}`;
    const below = d < 0;
    drawText(`Horizon at ${horizon.name}${below ? ' (you are looking below it)' : ''}`, p.sx, p.sy + (p.sy > size.h / 2 ? 16 : -7), STYLE.horizonLabel, placed, 2);
  }

  // Stars with planets: a ring with a dot in it, a double ring for two planets or more. There are thousands,
  // so each kind is one path, and only what is on screen is remembered for the pointer.
  function drawExo(B, R) {
    onScreenExo = [];
    const single = shows('exo', 'star');
    const several = shows('exo', 'system');
    const chosenOne = selectedBodyId?.[0] === 'x';
    if (!exo.length || !(single || several || chosenOne)) return;
    const near = Math.min(1, Math.log2(view.zoom + 1) / 5); // finer and fainter on the whole sky
    const r = 1.1 + 2.3 * near;
    const dots = new Path2D();
    const rings = new Path2D();
    for (const star of exo) {
      const d = star.x * B.f[0] + star.y * B.f[1] + star.z * B.f[2];
      if (d <= 0) continue;
      if (!(star.kind === 'system' ? several : single) && !isChosen(star)) continue;
      const p = project(star, B, R);
      if (!onCanvas(p, 6)) continue;
      onScreenExo.push({ body: star, sx: p.sx, sy: p.sy, r });
      dots.moveTo(p.sx + r * 0.55, p.sy);
      dots.arc(p.sx, p.sy, r * 0.55, 0, TAU);
      if (near > 0.45) {
        rings.moveTo(p.sx + r * 1.35, p.sy);
        rings.arc(p.sx, p.sy, r * 1.35, 0, TAU);
        if (star.kind === 'system') {
          rings.moveTo(p.sx + r * 2, p.sy);
          rings.arc(p.sx, p.sy, r * 2, 0, TAU);
        }
      }
    }
    ctx.globalAlpha = 0.45 + 0.5 * near;
    ctx.fillStyle = STYLE.exo;
    ctx.fill(dots);
    ctx.lineWidth = 1;
    ctx.strokeStyle = STYLE.exo;
    ctx.stroke(rings);
    ctx.globalAlpha = 1;
    const marked = onScreenExo.find((m) => isChosen(m.body) || m.body === hovered);
    if (marked) {
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = STYLE.bodySelected;
      ctx.beginPath();
      ctx.arc(marked.sx, marked.sy, r * 2 + 1, 0, TAU);
      ctx.stroke();
    }
  }

  function drawExoLabels(placed) {
    ctx.font = `12px ${FONT_UI}`;
    const chosen = onScreenExo.find((m) => isChosen(m.body));
    if (chosen) {
      const spot = { ...chosen, r: chosen.r * 2 };
      const cx = size.w / 2;
      const cy = size.h / 2;
      if (Math.hypot(spot.sx - cx, spot.sy - cy) < 3) drawText(chosen.body.name, cx, cy + 40, STYLE.bodySelected, placed, 1, 'center', true);
      else labelBeside(spot, chosen.body.name, placed, STYLE.bodySelected, true);
    }
    if (onScreenExo.length > 24 || view.zoom < 6) return;
    for (const m of onScreenExo) if (m !== chosen) labelBeside({ ...m, r: m.r * 2 }, m.body.name, placed, STYLE.exoLabel);
  }

  function placeLabel(m, s, placed, colour, force) {
    const text = m.label;
    const tw = ctx.measureText(text).width;
    const gap = s + 5;
    const options = [
      [m.sx + gap, m.sy + 4, 'left'],
      [m.sx - gap, m.sy + 4, 'right'],
      [m.sx, m.sy - gap - 4, 'center'],
      [m.sx, m.sy + gap + 11, 'center'],
    ];
    for (const [x, y, align] of options) {
      if (drawText(text, x, y, colour, placed, 2, align, false, tw)) return;
    }
    if (force) drawText(text, options[0][0], options[0][1], colour, placed, 2, 'left', true, tw);
  }

  function drawConstellationNames(B, R, placed) {
    if (!names.length || view.zoom > 30) return;
    const maxRank = view.zoom < 1.6 ? 1 : view.zoom < 3.2 ? 2 : 3;
    ctx.font = `${view.zoom < 1.6 ? 12 : 13}px ${FONT_DISPLAY}`;
    for (const c of names) {
      if (c.rank > maxRank) continue;
      const p = project(c, B, R);
      if (!p.front) continue;
      drawText(c.name, p.sx, p.sy, STYLE.constellation, placed, 4, 'center');
    }
  }

  // Draws text with a dark halo unless it would overlap an earlier label; returns whether it drew.
  function drawText(text, x, y, colour, placed, pad = 2, align = 'center', force = false, measured) {
    const tw = measured ?? ctx.measureText(text).width;
    const left = align === 'left' ? x : align === 'right' ? x - tw : x - tw / 2;
    const box = { x: left - pad, y: y - 9 - pad, w: tw + 2 * pad, h: 14 + 2 * pad };
    if (box.x < 2 || box.y < 2 || box.x + box.w > size.w - 2 || box.y + box.h > size.h - 2) {
      if (!force) return false;
    }
    if (!force && placed.some((b) => box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y)) {
      return false;
    }
    placed.push(box);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = STYLE.halo;
    ctx.strokeText(text, left, y);
    ctx.fillStyle = colour;
    ctx.fillText(text, left, y);
    return true;
  }

  function updateReadout() {
    const ra = view.ra / DEG;
    const dec = view.dec / DEG;
    const raText = `RA ${formatHms(ra)} (${ra.toFixed(4)}°)`;
    const decText = `Dec ${formatDms(dec)} (${signed(dec, 4)}°)`;
    if (raText + decText !== lastReadout) {
      lastReadout = raText + decText;
      readoutRa.textContent = raText;
      readoutDec.textContent = decText;
    }
  }

  // ---- interaction ----

  function wirePointer() {
    const c = els.canvas;
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      c.setPointerCapture(ev.pointerId);
      const pos = local(ev);
      pointers.set(ev.pointerId, pos);
      cancelFlight();
      hideTip();
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        gesture = { type: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: view.zoom, moved: true };
        return;
      }
      if (pointers.size > 2) return;
      const onHandle = handleAt(pos);
      gesture = {
        type: onHandle ? 'resize' : 'pan', x0: pos.x, y0: pos.y, x: pos.x, y: pos.y,
        t0: performance.now(), moved: false, pointerType: ev.pointerType,
      };
    });
    c.addEventListener('pointermove', (ev) => {
      const pos = local(ev);
      if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, pos);
      if (!gesture) {
        if (ev.pointerType === 'mouse') hover(pos);
        return;
      }
      if (gesture.type === 'pinch' && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        view.zoom = clampZoom(gesture.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / gesture.dist));
        invalidate();
        return;
      }
      if (gesture.type === 'pan') {
        if (!gesture.moved && Math.hypot(pos.x - gesture.x0, pos.y - gesture.y0) > TAP_SLOP) gesture.moved = true;
        if (gesture.moved) turn(pos.x - gesture.x, pos.y - gesture.y);
        gesture.x = pos.x;
        gesture.y = pos.y;
      } else if (gesture.type === 'resize') {
        gesture.moved = true;
        resizeTo(pos);
      }
    });
    const end = (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.delete(ev.pointerId);
      if (!gesture) return;
      const g = gesture;
      if (g.type === 'pinch') {
        // One finger left: carry on as a drag, without counting it as a tap.
        if (pointers.size === 1) {
          const [p] = [...pointers.values()];
          gesture = { type: 'pan', x0: p.x, y0: p.y, x: p.x, y: p.y, t0: 0, moved: true, pointerType: 'touch', zoomed: true };
        } else gesture = null;
        invalidate();
        return;
      }
      gesture = null;
      if (ev.type === 'pointercancel') {
        if (g.moved && !g.zoomed) commit();
        invalidate();
        return;
      }
      if (g.type === 'resize') commit();
      else if (g.moved) {
        if (!g.zoomed || Math.hypot(g.x - g.x0, g.y - g.y0) > TAP_SLOP) commit();
      } else if (performance.now() - g.t0 < 600) tap(local(ev), g.pointerType);
      invalidate();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', (ev) => {
      if (ev.pointerType === 'mouse' && !gesture) {
        hovered = null;
        hideTip();
        invalidate();
      }
    });
    c.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      cancelFlight();
      const delta = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
      view.zoom = clampZoom(view.zoom * Math.exp(-delta * 0.0016));
      invalidate();
    }, { passive: false });
    c.addEventListener('dblclick', (ev) => {
      const pos = local(ev);
      if (markerAt(pos, 'mouse')) {
        zoomBy(2.2); // the first click already went to the object
        return;
      }
      const sky = unproject(pos.x, pos.y);
      if (!sky) return;
      flyTo({ ...sky, zoom: clampZoom(view.zoom * 2.2) });
      commitTarget(sky);
    });
  }

  function local(ev) {
    const rect = els.canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  // Dragging carries the sky with the pointer: right shows what lies east (higher RA), down shows north.
  function turn(dx, dy) {
    const R = radiusPx();
    view.ra = (((view.ra + dx / (R * Math.max(0.08, Math.cos(view.dec)))) % TAU) + TAU) % TAU;
    view.dec = Math.max(-HALF_PI + 1e-6, Math.min(HALF_PI - 1e-6, view.dec + dy / R));
    clearSelection();
    invalidate();
  }

  function handleAt(pos) {
    const R = radiusPx();
    if (frameHalfPx(R) < 22) return false;
    const half = Math.tan((fov / 2) * DEG);
    const m = Math.sqrt(1 + 2 * half * half);
    const off = (half / m) * R;
    const cx = size.w / 2;
    const cy = size.h / 2;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      .some(([sx, sy]) => Math.hypot(pos.x - (cx + sx * off), pos.y - (cy + sy * off)) <= 12);
  }

  function clearSelection() {
    tracked = null;
    selectedId = null;
    selectedWebbId = null;
    selectedBodyId = null;
  }

  // A corner dragged to `pos`: its angular distance from the centre sets the frame's half-diagonal.
  function resizeTo(pos) {
    const R = radiusPx();
    const d = Math.min(R * 0.999, Math.hypot(pos.x - size.w / 2, pos.y - size.h / 2));
    const psi = Math.asin(d / R);
    const f = (2 * Math.atan(Math.tan(psi) / Math.SQRT2)) / DEG;
    fov = Math.max(FOV_MIN, Math.min(FOV_MAX, Number(f.toPrecision(2))));
    clearSelection();
    syncFovControl();
    invalidate();
  }

  // The symbol under the pointer; a preset wins over a Webb hexagon at (nearly) the same place, and
  // either wins over the inside of a Webb outline.
  function markerAt(pos, pointerType) {
    const reach = pointerType === 'mouse' ? 10 : 20;
    let best = null;
    let bestD = reach;
    for (const m of onScreenMarkers) {
      const d = Math.hypot(m.sx - pos.x, m.sy - pos.y) + (m.webb ? 3 : 0);
      if (d <= bestD) {
        best = m;
        bestD = d;
      }
    }
    // The solar system's objects win a near tie: they are drawn over the rest, and are what moved there.
    let body = null;
    let bodyD = reach;
    for (const m of onScreenBodies) {
      const d = Math.max(0, Math.hypot(m.sx - pos.x, m.sy - pos.y) - Math.max(0, m.r - 4)) - (m.body.layer === 'planets' ? 2 : 0);
      if (d <= bodyD) {
        body = m;
        bodyD = d;
      }
    }
    // Stations before all else; the other satellites after planets and presets, which they would bury.
    const sat = satelliteAt(pos, reach);
    if (sat?.body.kind === 'station') return sat;
    if (body && bodyD <= bestD + 3) return body;
    if (best) return best;
    if (sat) return sat;
    for (const m of onScreenExo) {
      const d = Math.hypot(m.sx - pos.x, m.sy - pos.y);
      if (d <= bodyD) {
        body = m;
        bodyD = d;
      }
    }
    // On the whole sky these are a fine dust; there a click must land on one to mean it.
    if (body && (onScreenExo.length < 400 || bodyD < 4)) return body;
    for (let k = onScreenOutlines.length - 1; k >= 0; k -= 1) {
      const o = onScreenOutlines[k];
      if (o.rings.some((pts) => inside(pts, pos.x, pos.y))) return o;
    }
    return null;
  }

  function satelliteAt(pos, reach) {
    let best = -1;
    let bestD = Math.min(reach, 12);
    for (let k = 0; k < onScreenSats.n; k += 1) {
      const d = Math.hypot(onScreenSats.x[k] - pos.x, onScreenSats.y[k] - pos.y)
        - (sats.doc.kinds[sats.doc.kind[onScreenSats.i[k]]] === 'station' ? 4 : 0);
      if (d < bestD) {
        best = k;
        bestD = d;
      }
    }
    return best < 0 ? null : { body: sats.item(onScreenSats.i[best]), sx: onScreenSats.x[best], sy: onScreenSats.y[best], r: 4 };
  }

  function tap(pos, pointerType) {
    const m = markerAt(pos, pointerType);
    if (m?.preset) {
      choosePreset(m.preset);
      return;
    }
    if (m?.webb) {
      chooseWebb(m.webb);
      return;
    }
    if (m?.body) {
      callbacks.onPickBody(m.body.id);
      return;
    }
    const sky = unproject(pos.x, pos.y);
    if (!sky) return;
    flyTo({ ...sky, zoom: view.zoom });
    commitTarget(sky);
  }

  function choosePreset(preset) {
    clearSelection();
    selectedId = preset.id;
    fov = clampFov(preset.fov);
    syncFovControl();
    const sky = toRaDec(preset);
    flyTo({ ...sky, zoom: zoomToFit(view.zoom) });
    callbacks.onPickPreset(preset.id);
    announce();
  }

  // The frame snaps to the Webb image, which becomes the Custom position.
  function chooseWebb(item) {
    clearSelection();
    selectedWebbId = item.id;
    fov = clampFov(item.fov);
    syncFovControl();
    const sky = toRaDec(item);
    flyTo({ ...sky, zoom: zoomToFit(view.zoom) });
    callbacks.onPickWebb(item.id);
    announce();
  }

  function hover(pos) {
    pointerAt = { sx: pos.x, sy: pos.y };
    if (handleAt(pos)) {
      els.canvas.style.cursor = (pos.x - size.w / 2) * (pos.y - size.h / 2) > 0 ? 'nwse-resize' : 'nesw-resize';
      setHovered(null);
      return;
    }
    const m = markerAt(pos, 'mouse');
    els.canvas.style.cursor = m ? 'pointer' : 'grab';
    setHovered(m);
  }

  function setHovered(m) {
    const next = m ? (m.preset ?? m.webb ?? m.body) : null;
    if (next === hovered) return;
    hovered = next;
    if (m) {
      if (m.body) els.tip.textContent = describeBody(m.body);
      else els.tip.textContent = m.preset ? `${m.preset.label} · ${m.preset.category}` : `${m.webb.name} · ${m.webb.tone.name}`;
      const at = m.rings ? pointerAt : m;
      els.tip.style.left = `${at.sx}px`;
      els.tip.style.top = `${at.sy}px`;
      els.tip.classList.toggle('flip', m.sx > size.w * 0.6);
      els.tip.hidden = false;
    } else hideTip();
    invalidate();
  }

  function hideTip() {
    els.tip.hidden = true;
  }

  // The current centre and frame become the form's Custom position.
  function commit() {
    clearSelection();
    commitTarget({ ra: view.ra, dec: view.dec });
  }

  function commitTarget({ ra, dec }) {
    clearSelection();
    callbacks.onPick({ ra: ra / DEG, dec: dec / DEG, fov });
    announce({ ra, dec });
  }

  function announce(target = flight ? flight.to : view) {
    els.live.textContent = `Map centred on RA ${formatHms(target.ra / DEG)}, Dec ${formatDms(target.dec / DEG)}, `
      + `field ${formatFov(fov)}.`;
  }

  function wireKeys() {
    let pendingCommit = 0;
    els.canvas.addEventListener('keydown', (ev) => {
      const stepPx = Math.min(size.w, size.h) * (ev.shiftKey ? 0.3 : 0.1);
      let handled = true;
      switch (ev.key) {
        case 'ArrowLeft': turn(stepPx, 0); break;
        case 'ArrowRight': turn(-stepPx, 0); break;
        case 'ArrowUp': turn(0, stepPx); break;
        case 'ArrowDown': turn(0, -stepPx); break;
        case '+': case '=': zoomBy(1.6); break;
        case '-': case '_': zoomBy(1 / 1.6); break;
        case '0': case 'Home': flyTo({ ra: view.ra, dec: view.dec, zoom: 1 }); break;
        case 'Enter':
          clearTimeout(pendingCommit);
          commit();
          callbacks.onExplore();
          break;
        default: handled = false;
      }
      if (!handled) return;
      ev.preventDefault();
      if (ev.key.startsWith('Arrow')) {
        clearTimeout(pendingCommit);
        pendingCommit = setTimeout(commit, 350);
      }
    });
  }

  function wireControls() {
    els.zoomIn.addEventListener('click', () => zoomBy(2));
    els.zoomOut.addEventListener('click', () => zoomBy(0.5));
    els.whole.addEventListener('click', () => flyTo({ ra: view.ra, dec: view.dec, zoom: 1 }));
    els.fov.min = '0';
    els.fov.max = String(FOV_STEPS.length - 1);
    els.fov.step = '1';
    els.fov.addEventListener('input', () => {
      fov = FOV_STEPS[Number(els.fov.value)];
      clearSelection();
      els.fovValue.textContent = formatFov(fov);
      invalidate();
    });
    els.fov.addEventListener('change', commit);
    els.explore.addEventListener('click', () => callbacks.onExplore());
  }

  function syncFovControl() {
    let best = 0;
    FOV_STEPS.forEach((s, i) => {
      if (Math.abs(Math.log(s / fov)) < Math.abs(Math.log(FOV_STEPS[best] / fov))) best = i;
    });
    els.fov.value = String(best);
    els.fovValue.textContent = formatFov(fov);
    els.fov.setAttribute('aria-valuetext', formatFov(fov));
  }

  function zoomBy(factor) {
    const target = clampZoom((flight ? flight.to.zoom : view.zoom) * factor);
    flyTo({ ra: view.ra, dec: view.dec, zoom: target }, 220);
  }

  // ---- motion ----

  // Turns along the great circle to `to` while zooming, pulling back mid-way on long journeys so
  // the user sees where they are going. Jumps straight there when reduced motion is preferred.
  function flyTo(to, fixedDuration) {
    cancelFlight();
    const from = { ra: view.ra, dec: view.dec, zoom: view.zoom };
    const dest = { ra: to.ra, dec: to.dec, zoom: clampZoom(to.zoom) };
    const theta = angleBetween(from, dest);
    if (reduceMotion.matches || (theta < 1e-9 && Math.abs(Math.log(dest.zoom / from.zoom)) < 1e-6)) {
      Object.assign(view, dest);
      invalidate();
      return;
    }
    const duration = fixedDuration ?? Math.min(1400, 450 + (theta / DEG) * 6 + Math.abs(Math.log(dest.zoom / from.zoom)) * 90);
    const pa = vector(from.ra, from.dec);
    const pb = vector(dest.ra, dest.dec);
    const target = to.moving; // a satellite: it will have moved on by the time the map gets there
    const sinT = Math.sin(theta);
    const lz0 = Math.log(from.zoom);
    const lz1 = Math.log(dest.zoom);
    const seeBoth = Math.log(Math.max(1, 1.06 / Math.sin(Math.min(theta, HALF_PI) || 1e-9)));
    const dip = Math.max(0, Math.min(lz0, lz1) - seeBoth);
    let start = 0; // the first frame's own time: performance.now() here can be later than that
    flight = { to: dest, raf: 0 };
    const step = (now) => {
      start ||= now;
      const t = Math.min(1, (now - start) / duration);
      const k = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      if (theta <= 1e-9) {
        view.ra = dest.ra;
        view.dec = dest.dec;
      } else if (sinT < 1e-3) {
        // Opposite sides of the sky: no single great circle, so sweep RA and Dec instead.
        let dRa = dest.ra - from.ra;
        if (dRa > Math.PI) dRa -= TAU;
        if (dRa < -Math.PI) dRa += TAU;
        view.ra = (((from.ra + dRa * k) % TAU) + TAU) % TAU;
        view.dec = from.dec + (dest.dec - from.dec) * k;
      } else {
        const a = Math.sin((1 - k) * theta) / sinT;
        const b = Math.sin(k * theta) / sinT;
        let p = { x: a * pa.x + b * pb.x, y: a * pa.y + b * pb.y, z: a * pa.z + b * pb.z };
        if (target?.placed) {
          p = { x: p.x + (target.x - pb.x) * k, y: p.y + (target.y - pb.y) * k, z: p.z + (target.z - pb.z) * k };
          const m = Math.hypot(p.x, p.y, p.z);
          p = { x: p.x / m, y: p.y / m, z: p.z / m };
        }
        const rd = toRaDec(p);
        view.ra = rd.ra;
        view.dec = rd.dec;
      }
      view.zoom = clampZoom(Math.exp(lz0 + (lz1 - lz0) * k - dip * 4 * k * (1 - k)));
      if (t < 1) {
        flight.raf = requestAnimationFrame(step);
      } else {
        Object.assign(view, dest, target?.placed ? toRaDec(target) : {});
        flight = null;
      }
      invalidate();
    };
    flight.raf = requestAnimationFrame(step);
  }

  function cancelFlight() {
    if (flight) {
      cancelAnimationFrame(flight.raf);
      flight = null;
    }
  }
}

/** The legend type of one of solar.js's or satellites.js's objects: 'planets:dwarf', 'moons:jupiter', 'sats:geo' … */
export function typeOf(item) {
  if (item.layer !== 'moons') return `${item.layer}:${item.kind}`;
  if (!item.parent) return 'moons:own';
  return MOON_HOSTS.has(item.parent.id) ? `moons:${item.parent.id}` : 'moons:rest';
}
const MOON_HOSTS = new Set(['mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);

// ---- symbols (shared with the legend) ----

/** Draws a preset's atlas symbol, centred on (x, y), about 2s across. */
export function drawSymbol(c, category, x, y, s) {
  c.beginPath();
  switch (category) {
    case 'Galaxies':
      c.ellipse(x, y, s * 1.2, s * 0.55, -0.5, 0, TAU);
      break;
    case 'Nebulae':
      c.rect(x - s * 0.85, y - s * 0.85, s * 1.7, s * 1.7);
      break;
    case 'Star clusters':
      c.setLineDash([1.6, 1.9]);
      c.arc(x, y, s, 0, TAU);
      break;
    case 'Stars':
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        c.moveTo(x + dx * s * 0.5, y + dy * s * 0.5);
        c.lineTo(x + dx * s * 1.35, y + dy * s * 1.35);
      }
      break;
    case 'Deep fields':
      c.setLineDash([2.2, 2]);
      c.rect(x - s * 0.95, y - s * 0.95, s * 1.9, s * 1.9);
      break;
    case 'Exotic & high-energy':
      c.moveTo(x, y - s * 1.25);
      c.lineTo(x + s * 1.25, y);
      c.lineTo(x, y + s * 1.25);
      c.lineTo(x - s * 1.25, y);
      c.closePath();
      break;
    default:
      c.arc(x, y, s, 0, TAU);
  }
  c.stroke();
  c.setLineDash([]);
}

/** A Rubin image too small to outline: a circle, like the telescope's single round mirror. */
export function drawCircle(c, x, y, s) {
  c.beginPath();
  c.arc(x, y, s * 1.05, 0, 2 * Math.PI);
  c.stroke();
}

/** One of the Event Horizon Telescope's black holes: a thick ring, brighter below, like its pictures of them. */
export function drawRing(c, x, y, s) {
  const width = c.lineWidth;
  c.lineWidth = width + 0.9;
  c.beginPath();
  c.arc(x, y, s * 0.8, 0, 2 * Math.PI);
  c.stroke();
  c.lineWidth = width + 2.6;
  c.beginPath();
  c.arc(x, y, s * 0.8, 0.12 * Math.PI, 0.88 * Math.PI);
  c.stroke();
  c.lineWidth = width;
}

/** A Webb image too small to outline: a hexagon, like one of the telescope's mirror segments. */
export function drawHexagon(c, x, y, s) {
  const r = s * 1.2;
  c.beginPath();
  for (let k = 0; k < 6; k += 1) {
    const a = (Math.PI / 3) * k;
    const px = x + r * Math.cos(a);
    const py = y + r * Math.sin(a);
    if (k) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
  c.stroke();
}

/** A spacecraft's symbol by what it is for. Set the stroke and fill first; about 2s across. */
export function drawCraft(c, kind, x, y, s) {
  c.beginPath();
  switch (kind) {
    case 'telescope': // a triangle, point up
      c.moveTo(x, y - s * 1.1);
      c.lineTo(x + s, y + s * 0.75);
      c.lineTo(x - s, y + s * 0.75);
      c.closePath();
      break;
    case 'leaving': // chevrons, on the way out
      c.moveTo(x - s, y - s * 0.9);
      c.lineTo(x - s * 0.1, y);
      c.lineTo(x - s, y + s * 0.9);
      c.moveTo(x + s * 0.1, y - s * 0.9);
      c.lineTo(x + s, y);
      c.lineTo(x + s * 0.1, y + s * 0.9);
      c.stroke();
      return;
    case 'sun': // a small disc with rays
      c.arc(x, y, s * 0.5, 0, TAU);
      for (let k = 0; k < 8; k += 1) {
        const a = (Math.PI / 4) * k;
        c.moveTo(x + Math.cos(a) * s * 0.85, y + Math.sin(a) * s * 0.85);
        c.lineTo(x + Math.cos(a) * s * 1.25, y + Math.sin(a) * s * 1.25);
      }
      break;
    case 'adrift': // a cross
      c.moveTo(x - s * 0.7, y - s * 0.7);
      c.lineTo(x + s * 0.7, y + s * 0.7);
      c.moveTo(x + s * 0.7, y - s * 0.7);
      c.lineTo(x - s * 0.7, y + s * 0.7);
      c.stroke();
      return;
    default: // explorers: a kite with solar wings
      c.moveTo(x - s * 1.25, y);
      c.lineTo(x + s * 1.25, y);
      c.rect(x - s * 0.5, y - s * 0.5, s, s);
  }
  c.fill();
  c.stroke();
}

/** An asteroid, comet, distant world or interstellar visitor. Set the stroke and fill to one colour first. */
export function drawSmall(c, kind, x, y, s, tail = -0.6) {
  c.beginPath();
  switch (kind) {
    case 'comet':
      c.arc(x, y, s * 0.62, 0, TAU);
      c.fill();
      c.beginPath();
      for (const spread of [-0.22, 0, 0.22]) {
        const long = spread ? 2.7 : 3.6;
        c.moveTo(x + Math.cos(tail) * s, y + Math.sin(tail) * s);
        c.lineTo(x + Math.cos(tail + spread) * s * long, y + Math.sin(tail + spread) * s * long);
      }
      c.lineWidth = 1;
      c.stroke();
      break;
    case 'distant':
      c.arc(x, y, s * 0.85, 0, TAU);
      c.stroke();
      break;
    case 'interstellar':
      for (let k = 0; k < 8; k += 1) {
        const a = (Math.PI / 4) * k - Math.PI / 2;
        const r = k % 2 ? s * 0.5 : s * 1.5;
        if (k) c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
        else c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
      c.closePath();
      c.fill();
      break;
    default: // asteroid
      c.moveTo(x, y - s * 0.95);
      c.lineTo(x + s * 0.8, y);
      c.lineTo(x, y + s * 0.95);
      c.lineTo(x - s * 0.8, y);
      c.closePath();
      c.fill();
  }
}

function inside(pts, x, y) {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// ---- formatting ----

export function formatFov(f) {
  if (f >= 1) return `${trim(f.toFixed(2))}°`;
  const arcmin = f * 60;
  return `${trim(f.toFixed(3))}° (${trim(arcmin.toFixed(arcmin < 10 ? 1 : 0))}′)`;
}

function formatHms(raDeg) {
  let totalSec = Math.round((((raDeg % 360) + 360) % 360) / 15 * 3600 * 10) / 10;
  if (totalSec >= 86400) totalSec -= 86400;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec - h * 3600) / 60);
  const s = totalSec - h * 3600 - m * 60;
  return `${h}h ${String(m).padStart(2, '0')}m ${s.toFixed(1).padStart(4, '0')}s`;
}

function formatDms(decDeg) {
  const sign = decDeg < 0 ? '−' : '+';
  let total = Math.round(Math.abs(decDeg) * 3600);
  const d = Math.floor(total / 3600);
  total -= d * 3600;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${sign}${d}° ${String(m).padStart(2, '0')}′ ${String(s).padStart(2, '0')}″`;
}

function formatRaLabel(raDeg, step) {
  const totalSec = Math.round((raDeg / 15) * 3600);
  const h = Math.floor(totalSec / 3600) % 24;
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (step < 1 / 240 - 1e-9) {
    const tenths = Math.round((raDeg / 15) * 36000);
    return `${Math.floor(tenths / 36000) % 24}h${String(Math.floor((tenths % 36000) / 600)).padStart(2, '0')}m${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}s`;
  }
  if (step >= 15) return `${h}h`;
  if (step >= 0.25) return `${h}h${String(m).padStart(2, '0')}m`;
  return `${h}h${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s`;
}

function formatDecLabel(decDeg, step) {
  const sign = decDeg < 0 ? '−' : decDeg > 0 ? '+' : '';
  const total = Math.round(Math.abs(decDeg) * 3600);
  const d = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (step >= 1) return `${sign}${d}°`;
  if (step >= 1 / 60) return `${sign}${d}°${String(m).padStart(2, '0')}′`;
  return `${sign}${d}°${String(m).padStart(2, '0')}′${String(s).padStart(2, '0')}″`;
}

function signed(value, digits) {
  return `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(digits)}`;
}

function trim(text) {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}
