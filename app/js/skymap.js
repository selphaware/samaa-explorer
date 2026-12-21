// Sky map: the celestial sphere drawn on a canvas as seen from inside it, north up and east left,
// the same way round as the survey cutouts (an orthographic view of the sphere, so it reads as a
// globe). The view is always centred on the target: the user turns the sky under a fixed reticle,
// zooms, and sizes the field frame, which outlines exactly the area a cutout of that FoV covers.
// It reads only the page's own data files and never calls a service; it changes the form only when
// the user acts on the map (onPick / onPickPreset / onPickWebb), never when the form moves it (setTarget).
// Telescope images are drawn as their outlines, or where an outline would be too small to see, as a hexagon
// (Webb, like one of its mirror segments) or a circle (Rubin, like its single round mirror).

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
const ZOOM_MAX = 600;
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
};
// The colours of a telescope image's outline, symbol and label.
const TONE = {
  webb: { line: STYLE.webb, fill: STYLE.webbFill, selected: STYLE.webbSelected, label: STYLE.webbLabel, name: 'Webb image' },
  rubin: { line: STYLE.rubin, fill: STYLE.rubinFill, selected: STYLE.rubinSelected, label: STYLE.rubinLabel, name: 'Rubin image' },
};
const WEBB_OUTLINE_MIN_PX = 12; // smaller outlines are drawn as a hexagon instead
const FONT_UI = '"Instrument Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_DISPLAY = 'Marcellus, "Iowan Old Style", Georgia, serif';
const FONT_MONO = 'ui-monospace, "SFMono-Regular", "Cascadia Mono", Consolas, monospace';

// Star colour by B−V index (blue-white … orange-red), softened toward the page's vellum.
const BV_EDGES = [-0.1, 0.15, 0.4, 0.65, 0.9, 1.2, 1.5];
const BV_COLOURS = ['#aac5ff', '#c9d8ff', '#e9edff', '#fbf6ea', '#ffeac6', '#ffd59e', '#ffbf82', '#ffa26c'];

// Grid spacings, degrees: RA in hour-friendly steps, Dec in round degrees and minutes.
const RA_STEPS = [30, 15, 7.5, 5, 2.5, 1.25, 0.5, 0.25, 0.125, 1 / 24, 1 / 48];
const DEC_STEPS = [30, 15, 10, 5, 2, 1, 0.5, 0.25, 1 / 6, 1 / 12, 1 / 30, 1 / 60];

/**
 * Build the map inside the given elements and return its controller.
 *
 * els: { root, canvas, readout, live, tip, note, zoomIn, zoomOut, whole, fov, fovValue, explore }
 * callbacks:
 *   onPick({ ra, dec, fov })   the user chose a field on the map (degrees); it is a Custom position
 *   onPickPreset(id)           the user chose a preset by its symbol
 *   onPickWebb(id)             the user chose a Webb image by its outline or hexagon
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
  let onScreenOutlines = []; // { webb, pts: [[sx, sy], …][] } for hit-testing inside an outline
  let size = { w: 0, h: 0, dpr: 1 };
  let active = false;
  let frameRequested = false;
  let flight = null;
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
        id: w.id,
        name: w.name,
        label: w.named ? w.name : (TONE[w.telescope] ?? TONE.webb).name,
        fov: w.fov,
        ...vector(w.ra * DEG, w.dec * DEG),
        rings: w.outline.map((ring) => ring.map(([ra, dec]) => vector(ra * DEG, dec * DEG))),
      }));
      invalidate();
    },
    /** Only these preset ids stand out (the preset filter's matches); null shows them all. */
    setFilter(ids) {
      filterIds = ids;
      invalidate();
    },
    /**
     * Move the map to a target set by the form. Never calls back: the form already holds it.
     * { ra, dec, fov } in degrees; presetId highlights that preset (null for Custom), webbId that Webb image.
     */
    setTarget({ ra, dec, fov: newFov, presetId = null, webbId = null }, { animate = false, fit = false } = {}) {
      selectedId = presetId;
      selectedWebbId = webbId;
      fov = clampFov(newFov);
      syncFovControl();
      const dest = { ra: ra * DEG, dec: dec * DEG };
      const goal = flight ? flight.to : view;
      // `fit` zooms in until the frame is a readable size (never out).
      const zoom = fit ? Math.max(goal.zoom, zoomForFrame(fov)) : goal.zoom;
      if (angleBetween(goal, dest) < 1e-6 && Math.abs(zoom - goal.zoom) < 1e-9) {
        invalidate();
        return;
      }
      if (animate || fit) flyTo({ ...dest, zoom });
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
      els.note.textContent = `Part of the star chart could not be loaded (${failed.join(', ')}). `
        + 'Coordinates, presets and the field frame still work.';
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

    // Label boxes already drawn, so later labels can avoid them; starts with the zoom buttons' corner.
    const placed = [{ x: w - 52, y: 0, w: 52, h: 134 }];
    const smallWebb = drawWebbOutlines(B, R);
    const frame = drawFrame(R, placed);
    drawMarkersAndLabels(B, R, placed, frame, smallWebb);
    drawConstellationNames(B, R, placed);
    drawGridLabels(B, R, extent, placed);
    updateReadout();
  }

  // Milky Way: per-pixel lookup of the equirectangular texture, at a reduced resolution (the glow is
  // soft), and coarser still while the view is moving. Redrawn only when the view changes.
  function drawMilkyWay(B, R) {
    if (!milkyWay) return;
    const moving = Boolean(flight || gesture);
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
    placed.push({ x: cx - box - 2, y: cy - box - 2, w: 2 * box + 4, h: 2 * box + 4 });
    ctx.font = `12px ${FONT_MONO}`;
    const text = formatFov(fov);
    const spots = inner
      ? [[cx + box + 6, cy - box - 6, 'left'], [cx - box - 6, cy - box - 6, 'right'], [cx + box + 6, cy + box + 16, 'left']]
      : [[cx + box + 6, cy + 4, 'left'], [cx - box - 6, cy + 4, 'right'], [cx, cy - box - 8, 'center']];
    if (!spots.some(([x, y, align]) => drawText(text, x, y, STYLE.frame, placed, 0, align))) {
      drawText(text, spots[0][0], spots[0][1], STYLE.frame, placed, 0, spots[0][2], true);
    }
    return { hf, resizable, box };
  }

  // Webb images large enough on screen are drawn as their outlines (and can be clicked inside); the
  // others are returned, to be drawn as hexagons with the preset symbols.
  function drawWebbOutlines(B, R) {
    onScreenOutlines = [];
    const small = [];
    for (const item of webb) {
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
    for (const preset of presets) {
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
    selectedId = null;
    selectedWebbId = null;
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

  // A corner dragged to `pos`: its angular distance from the centre sets the frame's half-diagonal.
  function resizeTo(pos) {
    const R = radiusPx();
    const d = Math.min(R * 0.999, Math.hypot(pos.x - size.w / 2, pos.y - size.h / 2));
    const psi = Math.asin(d / R);
    const f = (2 * Math.atan(Math.tan(psi) / Math.SQRT2)) / DEG;
    fov = Math.max(FOV_MIN, Math.min(FOV_MAX, Number(f.toPrecision(2))));
    selectedId = null;
    selectedWebbId = null;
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
    if (best) return best;
    for (let k = onScreenOutlines.length - 1; k >= 0; k -= 1) {
      const o = onScreenOutlines[k];
      if (o.rings.some((pts) => inside(pts, pos.x, pos.y))) return o;
    }
    return null;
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
    const sky = unproject(pos.x, pos.y);
    if (!sky) return;
    flyTo({ ...sky, zoom: view.zoom });
    commitTarget(sky);
  }

  function choosePreset(preset) {
    selectedId = preset.id;
    selectedWebbId = null;
    fov = clampFov(preset.fov);
    syncFovControl();
    const sky = toRaDec(preset);
    flyTo({ ...sky, zoom: Math.max(view.zoom, zoomForFrame(fov)) });
    callbacks.onPickPreset(preset.id);
    announce();
  }

  // The frame snaps to the Webb image, which becomes the Custom position.
  function chooseWebb(item) {
    selectedId = null;
    selectedWebbId = item.id;
    fov = clampFov(item.fov);
    syncFovControl();
    const sky = toRaDec(item);
    flyTo({ ...sky, zoom: Math.max(view.zoom, zoomForFrame(fov)) });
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
    const next = m ? (m.preset ?? m.webb) : null;
    if (next === hovered) return;
    hovered = next;
    if (m) {
      els.tip.textContent = m.preset ? `${m.preset.label} · ${m.preset.category}` : `${m.webb.name} · ${m.webb.tone.name}`;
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
    selectedId = null;
    selectedWebbId = null;
    commitTarget({ ra: view.ra, dec: view.dec });
  }

  function commitTarget({ ra, dec }) {
    selectedId = null;
    selectedWebbId = null;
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
      selectedId = null;
      selectedWebbId = null;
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
    const sinT = Math.sin(theta);
    const lz0 = Math.log(from.zoom);
    const lz1 = Math.log(dest.zoom);
    const seeBoth = Math.log(Math.max(1, 1.06 / Math.sin(Math.min(theta, HALF_PI) || 1e-9)));
    const dip = Math.max(0, Math.min(lz0, lz1) - seeBoth);
    const start = performance.now();
    flight = { to: dest, raf: 0 };
    const step = (now) => {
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
        const rd = toRaDec({ x: a * pa.x + b * pb.x, y: a * pa.y + b * pb.y, z: a * pa.z + b * pb.z });
        view.ra = rd.ra;
        view.dec = rd.dec;
      }
      view.zoom = clampZoom(Math.exp(lz0 + (lz1 - lz0) * k - dip * 4 * k * (1 - k)));
      if (t < 1) {
        flight.raf = requestAnimationFrame(step);
      } else {
        Object.assign(view, dest);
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
