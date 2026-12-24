// Draws a telescope picture from this site's own image tiles, for images that CDS has no HiPS of (so hips2fits
// cannot cut them). The tiles are NOIRLab's published image, cut by tools/rubin_tiles.py into 512 px JPEGs at
// every zoom level (libvips' Deep Zoom layout: level L is full size, each level below it half the one above,
// tile col,row at <path>/<level>/<col>_<row>.jpg, overlapping its neighbours by `overlap` pixels).
//
// The result is the same as a hips2fits cutout of the frame would be: `width` × `height` pixels, gnomonic
// (TAN) around the frame's centre, north up and turned anticlockwise by frame.rotation degrees, with the image
// drawn where it lies and transparent elsewhere. Each tile is placed with its own affine transform, which is
// exact to far below a pixel at any zoom the page asks for.
//
// The image's astrometry (`wcs`) is the arithmetic of tools/rubin_wcs.py: pixels from the top-left corner of the
// tiled copy, a reference pixel (x, y) at sky position (ra, dec), `scale` degrees per pixel, north turned
// `north_left` degrees anticlockwise from up; gnomonic and not mirrored. An image that is not one clean
// projection also carries `poly`, a distortion correction measured against Gaia stars: pixel (x, y) shows the
// sky at the projection of (x + dx, y + dy), dx and dy being polynomials of u = (x - cx) / sx, v = (y - cy) / sy.

import { fetchFromService } from './services/http.js';
import { toPixel } from './webb.js';

const DEG = Math.PI / 180;
const TILE_SERVICE = 'The image tiles on samaa.selpha.com';
const MAX_TILES = 64; // a frame the page can ask for needs at most about 30
const TERMS = [[0, 0], [1, 0], [0, 1], [2, 0], [1, 1], [0, 2], [3, 0], [2, 1], [1, 2], [0, 3]]; // u^i v^j, as rubin_wcs.py

/** The distortion correction [dx, dy] in pixels at pixel (x, y); [0, 0] without one. */
export function delta(poly, x, y) {
  if (!poly) return [0, 0];
  const u = (x - poly.cx) / poly.sx;
  const v = (y - poly.cy) / poly.sy;
  let dx = 0;
  let dy = 0;
  TERMS.forEach(([i, j], k) => {
    const t = u ** i * v ** j;
    if (k < poly.dx.length) dx += poly.dx[k] * t;
    if (k < poly.dy.length) dy += poly.dy[k] * t;
  });
  return [dx, dy];
}

/** Sky position [ra, dec] of a pixel (x, y) of the tiled copy. */
export function pixelToSky(wcs, px, py) {
  const [ddx, ddy] = delta(wcs.poly, px, py);
  const x = px + ddx;
  const y = py + ddy;
  const c = Math.cos(wcs.north_left * DEG);
  const s = Math.sin(wcs.north_left * DEG);
  const u = (x - wcs.x) * wcs.scale;
  const v = (wcs.y - y) * wcs.scale;
  const xi = (-c * u - s * v) * DEG;
  const eta = (-s * u + c * v) * DEG;
  const a0 = wcs.ra * DEG;
  const d0 = wcs.dec * DEG;
  const rho = Math.hypot(xi, eta);
  if (rho === 0) return [wcs.ra, wcs.dec];
  const cc = Math.atan(rho);
  const dec = Math.asin(Math.cos(cc) * Math.sin(d0) + (eta * Math.sin(cc) * Math.cos(d0)) / rho);
  const ra = a0 + Math.atan2(xi * Math.sin(cc), rho * Math.cos(d0) * Math.cos(cc) - eta * Math.sin(d0) * Math.sin(cc));
  return [(((ra / DEG) % 360) + 360) % 360, dec / DEG];
}

/** Pixel [x, y] of the tiled copy at a sky position, or null on the far side of the image's sky. */
export function skyToPixel(wcs, ra, dec) {
  const a = ra * DEG;
  const d = dec * DEG;
  const a0 = wcs.ra * DEG;
  const d0 = wcs.dec * DEG;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
  if (cosc <= 0) return null;
  const xi = (Math.cos(d) * Math.sin(a - a0)) / cosc / DEG;
  const eta = ((Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cosc) / DEG;
  const c = Math.cos(wcs.north_left * DEG);
  const s = Math.sin(wcs.north_left * DEG);
  const qx = wcs.x + (-c * xi - s * eta) / wcs.scale;
  const qy = wcs.y - (-s * xi + c * eta) / wcs.scale;
  if (!wcs.poly) return [qx, qy];
  // Solve (x, y) + delta(x, y) = (qx, qy): the correction changes slowly, so this converges fast.
  let x = qx;
  let y = qy;
  for (let i = 0; i < 12; i += 1) {
    const [dx, dy] = delta(wcs.poly, x, y);
    x = qx - dx;
    y = qy - dy;
  }
  return [x, y];
}

// The sky position of a pixel of the cutout (the inverse of webb.js's toPixel).
function frameToSky(px, py, frame, { width, height }) {
  const perPx = (2 * Math.tan((frame.fov / 2) * DEG)) / width;
  const r = (frame.rotation ?? 0) * DEG;
  const X = px - width / 2;
  const Y = py - height / 2;
  const x = X * Math.cos(r) - Y * Math.sin(r);
  const y = X * Math.sin(r) + Y * Math.cos(r);
  const xi = -x * perPx;
  const eta = -y * perPx;
  const a0 = frame.ra * DEG;
  const d0 = frame.dec * DEG;
  const rho = Math.hypot(xi, eta);
  if (rho === 0) return [frame.ra, frame.dec];
  const cc = Math.atan(rho);
  const dec = Math.asin(Math.cos(cc) * Math.sin(d0) + (eta * Math.sin(cc) * Math.cos(d0)) / rho);
  const ra = a0 + Math.atan2(xi * Math.sin(cc), rho * Math.cos(d0) * Math.cos(cc) - eta * Math.sin(d0) * Math.sin(cc));
  return [(((ra / DEG) % 360) + 360) % 360, dec / DEG];
}

/** The zoom level whose pixels are no coarser than the cutout's, and how many full-size pixels one of its pixels spans. */
export function levelFor(tiles, frame, { width }) {
  const perOut = frame.fov / width; // degrees per cutout pixel
  const steps = Math.max(0, Math.floor(Math.log2(perOut / tiles.wcs.scale)));
  const level = Math.max(0, tiles.maxLevel - steps);
  return { level, factor: 2 ** (tiles.maxLevel - level) };
}

/** The tiles [col, row] of a level that the frame shows, or [] when the image does not reach into it. */
export function tilesFor(tiles, frame, size, level, factor) {
  const lw = Math.ceil(tiles.width / factor);
  const lh = Math.ceil(tiles.height / factor);
  const xs = [];
  const ys = [];
  for (let i = 0; i <= 8; i += 1) {
    for (let j = 0; j <= 8; j += 1) {
      const sky = frameToSky((i / 8) * size.width, (j / 8) * size.height, frame, size);
      const p = sky && skyToPixel(tiles.wcs, sky[0], sky[1]);
      if (!p) continue;
      xs.push(p[0] / factor);
      ys.push(p[1] / factor);
    }
  }
  if (!xs.length) return [];
  const clamp = (v, hi) => Math.min(Math.max(v, 0), hi);
  const x0 = clamp(Math.floor(Math.min(...xs)), lw);
  const x1 = clamp(Math.ceil(Math.max(...xs)), lw);
  const y0 = clamp(Math.floor(Math.min(...ys)), lh);
  const y1 = clamp(Math.ceil(Math.max(...ys)), lh);
  if (x1 <= x0 || y1 <= y0) return [];
  const T = tiles.tileSize;
  const out = [];
  for (let col = Math.floor(x0 / T); col <= Math.floor((x1 - 1) / T); col += 1) {
    for (let row = Math.floor(y0 / T); row <= Math.floor((y1 - 1) / T); row += 1) out.push([col, row]);
  }
  return out;
}

async function loadTile(url) {
  const blob = await fetchFromService(url, { service: TILE_SERVICE, readBody: (r) => r.blob() });
  return createImageBitmap(blob);
}

/**
 * A PNG Blob of `size` ({ width, height } pixels) showing `frame` ({ ra, dec, fov, rotation }) drawn from the image's
 * tiles, or null when the image does not reach into the frame. A tile that cannot be loaded is an error
 * that names the tile store and the HTTP status.
 */
export async function drawFromTiles(tiles, frame, size, { base = '' } = {}) {
  const { level, factor } = levelFor(tiles, frame, size);
  const wanted = tilesFor(tiles, frame, size, level, factor);
  if (!wanted.length) return null;
  if (wanted.length > MAX_TILES) throw new Error(`${wanted.length} tiles needed for one picture (at most ${MAX_TILES})`);
  const bitmaps = await Promise.all(wanted.map(([col, row]) => loadTile(`${base}${tiles.path}/${level}/${col}_${row}.jpg`)));
  const canvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(size.width, size.height)
    : Object.assign(document.createElement('canvas'), size);
  const c = canvas.getContext('2d');
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  // A point of the level (x, y), in level pixels, on the cutout.
  const place = (x, y) => toPixel(...pixelToSky(tiles.wcs, x * factor, y * factor), frame, size.width, size.height);
  const T = tiles.tileSize;
  const ov = tiles.overlap;
  wanted.forEach(([col, row], i) => {
    const bitmap = bitmaps[i];
    const ox = col * T - (col ? ov : 0);
    const oy = row * T - (row ? ov : 0);
    const [ax, ay] = place(ox, oy);
    const [bx, by] = place(ox + bitmap.width, oy);
    const [cx, cy] = place(ox, oy + bitmap.height);
    c.setTransform((bx - ax) / bitmap.width, (by - ay) / bitmap.width, (cx - ax) / bitmap.height, (cy - ay) / bitmap.height, ax, ay);
    c.drawImage(bitmap, 0, 0);
    bitmap.close?.();
  });
  c.setTransform(1, 0, 0, 1, 0, 0);
  return canvas.convertToBlob ? canvas.convertToBlob({ type: 'image/png' })
    : new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
