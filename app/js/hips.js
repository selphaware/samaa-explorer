// Draws a cutout of a CDS sky survey (HiPS) in the browser, from the survey's own tiles, for when hips2fits,
// which normally cuts it, does not answer. The tiles are plain files on the CDS image server: 512-pixel pictures
// of the sky cut up by HEALPix (nested numbering), order K halving the size of a tile each time:
// <base>/Norder<K>/Dir<floor(n / 10000) * 10000>/Npix<n>.<jpg|png|webp>.
//
// The result is what hips2fits returns for the same frame: `width` × `height` pixels, gnomonic (TAN) around the
// frame's centre, north up, turned anticlockwise by frame.rotation degrees. Every pixel's place on the sky is
// computed exactly and its colour read between the four nearest pixels of the tiles. Two differences from hips2fits:
// it stretches each picture's contrast, these keep the survey's own colours; and it centres half a pixel off.

import { fetchFromService, ServiceError } from './services/http.js';

export const SERVICE = 'the CDS survey tiles';
const HOST = 'https://alasky.cds.unistra.fr';
// Where each HiPS the page uses keeps its tiles, its deepest order and its file type, from the CDS MocServer's
// record of it (December 2026). All five are cut in equatorial coordinates (ICRS), with 512-pixel tiles.
const TILES = {
  'CDS/P/DSS2/color': { path: 'DSS/DSSColor', order: 9, type: 'jpg', wholeSky: true },
  'CDS/P/PanSTARRS/DR1/color-z-zg-g': { path: 'Pan-STARRS/DR1/color-z-zg-g', order: 11, type: 'jpg' },
  'CDS/P/2MASS/color': { path: '2MASS/Color', order: 9, type: 'jpg', wholeSky: true },
  'CDS/P/JWST/EPO': { path: 'JWST-outreach/CDS_P_JWST_EPO', order: 14, type: 'png' },
  'CDS/P/Rubin/FirstLook': { path: 'Rubin/CDS_P_Rubin_FirstLook', order: 12, type: 'webp' },
};
const TILE = 512;
const TILE_BITS = 9;
const COARSER = 1.4; // a tile pixel may be this much larger than a pixel of the picture, to spare tiles
const MAX_TILES = 60;
const TILE_TIMEOUT_MS = 30_000;
const ROWS_AT_ONCE = 24; // between breaths, so the page stays responsive while a picture is drawn
const DEG = Math.PI / 180;
const FACE = Math.sqrt(4 * Math.PI / 12) / DEG; // degrees across a base face, by its area: 58.6

/** Whether this HiPS can be drawn from its tiles. */
export function hasTiles(hips) {
  return hips in TILES;
}

/**
 * HEALPix position of a direction (unit vector x, y, z): writes the base face (0-11) and the place on it,
 * u towards the north-east and v towards the north-west (each 0-1), into `out`.
 */
export function faceOf(x, y, z, out) {
  let tt = Math.atan2(y, x) / (Math.PI / 2);
  if (tt < 0) tt += 4;
  if (tt >= 4) tt -= 4;
  const za = Math.abs(z);
  if (za <= 2 / 3) {
    const jp = 0.5 + tt - 0.75 * z;
    const jm = 0.5 + tt + 0.75 * z;
    const ifp = Math.floor(jp);
    const ifm = Math.floor(jm);
    out.face = ifp === ifm ? (ifp & 3) + 4 : ifp < ifm ? ifp & 3 : (ifm & 3) + 8;
    out.u = jm - ifm;
    out.v = 1 - (jp - ifp);
    return out;
  }
  const quarter = Math.min(3, Math.floor(tt));
  const tp = tt - quarter;
  const s = Math.hypot(x, y) / Math.sqrt((1 + za) / 3); // sqrt(3 (1 - |z|)), exact near the poles too
  const jp = tp * s;
  const jm = (1 - tp) * s;
  if (z >= 0) {
    out.face = quarter;
    out.u = 1 - jm;
    out.v = 1 - jp;
  } else {
    out.face = quarter + 8;
    out.u = jp;
    out.v = jm;
  }
  return out;
}

// Spreads the low 16 bits of a number over the even bits.
function spread(n) {
  let v = n & 0xffff;
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  return (v | (v << 1)) & 0x55555555;
}

/** Nested number of the tile in column tu, row tv of a face at an order. */
export function tileNumber(face, tu, tv, order) {
  return face * 4 ** order + spread(tu) + 2 * spread(tv);
}

/** The order whose tile pixels are about the size of the picture's, within what the survey has. */
export function orderFor(fov, width, deepest) {
  const pixel = (2 * Math.tan((fov / 2) * DEG)) / DEG / width;
  const order = Math.ceil(Math.log2(FACE / TILE / (pixel * COARSER)) - 1e-9);
  return Math.max(3, Math.min(deepest, order));
}

// For the picture's pixel (px, py): the direction it shows, as a function that fills `d` = [x, y, z].
function pointer(frame, { width, height }) {
  const a = frame.ra * DEG;
  const b = frame.dec * DEG;
  const r = (frame.rotation ?? 0) * DEG;
  const per = (2 * Math.tan((frame.fov / 2) * DEG)) / width;
  const [c, e, n] = [
    [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)], // the centre
    [-Math.sin(a), Math.cos(a), 0], // east
    [-Math.sin(b) * Math.cos(a), -Math.sin(b) * Math.sin(a), Math.cos(b)], // north
  ];
  const cos = Math.cos(r) * per;
  const sin = Math.sin(r) * per;
  return (px, py, d) => {
    const X = px - width / 2;
    const Y = py - height / 2;
    const xi = -(X * cos - Y * sin); // east is left
    const eta = -(X * sin + Y * cos); // north is up
    const x = c[0] + xi * e[0] + eta * n[0];
    const y = c[1] + xi * e[1] + eta * n[1];
    const z = c[2] + xi * e[2] + eta * n[2];
    const k = 1 / Math.sqrt(x * x + y * y + z * z);
    d[0] = x * k;
    d[1] = y * k;
    d[2] = z * k;
  };
}

/** The tiles { face, tu, tv, n } a frame shows at an order. */
export function tilesFor(frame, size, order) {
  const point = pointer(frame, size);
  const side = 2 ** order;
  const step = TILE / 6; // well under a tile, so none is stepped over
  const found = new Map();
  const d = [0, 0, 0];
  const at = {};
  for (let i = 0; i <= Math.ceil(size.width / step); i += 1) {
    for (let j = 0; j <= Math.ceil(size.height / step); j += 1) {
      point(Math.min(size.width, i * step), Math.min(size.height, j * step), d);
      faceOf(d[0], d[1], d[2], at);
      // A little way round it too: the reading between pixels, and a corner just touched, need the neighbours.
      for (const du of [-0.02, 0.02]) {
        for (const dv of [-0.02, 0.02]) {
          const tu = Math.max(0, Math.min(side - 1, Math.floor(at.u * side + du)));
          const tv = Math.max(0, Math.min(side - 1, Math.floor(at.v * side + dv)));
          const number = tileNumber(at.face, tu, tv, order);
          if (!found.has(number)) found.set(number, { face: at.face, tu, tv, n: number });
        }
      }
    }
  }
  return [...found.values()];
}

export function tileUrl(hips, order, n) {
  const t = TILES[hips];
  return `${HOST}/${t.path}/Norder${order}/Dir${Math.floor(n / 10000) * 10000}/Npix${n}.${t.type}`;
}

// A tile's pixels, or null where the survey has none (the server answers 404 there).
async function loadTile(url) {
  let blob;
  try {
    blob = await fetchFromService(url, { service: SERVICE, readBody: (r) => r.blob(), timeoutMs: TILE_TIMEOUT_MS });
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
  const bitmap = await createImageBitmap(blob);
  const c = canvasOf(TILE, TILE).getContext('2d', { willReadFrequently: true });
  c.drawImage(bitmap, 0, 0, TILE, TILE);
  bitmap.close?.();
  return new Uint32Array(c.getImageData(0, 0, TILE, TILE).data.buffer);
}

function canvasOf(width, height) {
  return typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
}

/**
 * A Blob of `size` ({ width, height } pixels) showing `frame` ({ ra, dec, fov, rotation }) of a HiPS: a JPEG on black, or
 * a PNG with the empty sky transparent (format 'png'). Where the survey does not reach, the picture is empty, as
 * hips2fits's is. Rejects with a ServiceError if the tiles cannot be had.
 */
export async function drawFromHips(hips, frame, size, { format = 'jpg' } = {}) {
  const t = TILES[hips];
  const { width, height } = size;
  let order = orderFor(frame.fov, width, t.order);
  let wanted = tilesFor(frame, size, order);
  while (wanted.length > MAX_TILES && order > 3) {
    order -= 1;
    wanted = tilesFor(frame, size, order);
  }
  const side = 2 ** order;
  const store = new Map(); // (face, tu, tv) as one number → the tile's pixels
  const place = (face, tu, tv) => (face * side + tv) * side + tu;
  const loaded = await Promise.all(wanted.map(({ n }) => loadTile(tileUrl(hips, order, n))));
  wanted.forEach(({ face, tu, tv }, i) => store.set(place(face, tu, tv), loaded[i]));
  if (t.wholeSky && !loaded.some(Boolean)) throw new ServiceError(SERVICE, 'http', `${SERVICE} returned HTTP 404`, { status: 404 });

  const canvas = canvasOf(width, height);
  const c = canvas.getContext('2d');
  const out = c.createImageData(width, height);
  const px = out.data;
  const point = pointer(frame, size);
  const d = [0, 0, 0];
  const at = {};
  const full = side * TILE;
  let lastPlace = -1;
  let last = null;
  const read = (face, gu, gv) => { // one tile pixel, by its place on the whole face
    const u = gu < 0 ? 0 : gu >= full ? full - 1 : gu;
    const v = gv < 0 ? 0 : gv >= full ? full - 1 : gv;
    const p = place(face, u >> TILE_BITS, v >> TILE_BITS);
    if (p !== lastPlace) {
      lastPlace = p;
      last = store.get(p) ?? null;
    }
    return last ? last[pixelIn(u & (TILE - 1), v & (TILE - 1))] : 0;
  };
  for (let y = 0; y < height; y += 1) {
    if (y % ROWS_AT_ONCE === ROWS_AT_ONCE - 1) await new Promise((resolve) => { setTimeout(resolve); });
    for (let x = 0; x < width; x += 1) {
      point(x + 0.5, y + 0.5, d);
      faceOf(d[0], d[1], d[2], at);
      const gu = at.u * full - 0.5;
      const gv = at.v * full - 0.5;
      const u0 = Math.floor(gu);
      const v0 = Math.floor(gv);
      const fu = gu - u0;
      const fv = gv - v0;
      const p00 = read(at.face, u0, v0);
      const p10 = read(at.face, u0 + 1, v0);
      const p01 = read(at.face, u0, v0 + 1);
      const p11 = read(at.face, u0 + 1, v0 + 1);
      // Weighted by how opaque each is, so a transparent neighbour does not darken an edge.
      const w00 = (1 - fu) * (1 - fv) * (p00 >>> 24);
      const w10 = fu * (1 - fv) * (p10 >>> 24);
      const w01 = (1 - fu) * fv * (p01 >>> 24);
      const w11 = fu * fv * (p11 >>> 24);
      const w = w00 + w10 + w01 + w11;
      if (w <= 0) continue;
      const k = (y * width + x) * 4;
      px[k] = ((p00 & 255) * w00 + (p10 & 255) * w10 + (p01 & 255) * w01 + (p11 & 255) * w11) / w;
      px[k + 1] = (((p00 >> 8) & 255) * w00 + ((p10 >> 8) & 255) * w10 + ((p01 >> 8) & 255) * w01 + ((p11 >> 8) & 255) * w11) / w;
      px[k + 2] = (((p00 >> 16) & 255) * w00 + ((p10 >> 16) & 255) * w10 + ((p01 >> 16) & 255) * w01 + ((p11 >> 16) & 255) * w11) / w;
      px[k + 3] = w;
    }
  }
  c.putImageData(out, 0, 0);
  const type = format === 'png' ? 'image/png' : 'image/jpeg';
  if (type === 'image/jpeg') {
    c.globalCompositeOperation = 'destination-over';
    c.fillStyle = '#000';
    c.fillRect(0, 0, width, height);
  }
  return canvas.convertToBlob ? canvas.convertToBlob({ type, quality: 0.92 })
    : new Promise((resolve) => { canvas.toBlob(resolve, type, 0.92); });
}

// Where a tile keeps the pixel u to the north-east and v to the north-west of its southern corner: that corner
// comes first, and a row runs north-west. (Of the eight ways to lay a square out, the one that reproduces
// hips2fits's cutouts.)
function pixelIn(u, v) {
  return u * TILE + v;
}
