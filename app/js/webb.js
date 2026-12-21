// Webb images: where the James Webb Space Telescope outreach images lie on the sky, and the helpers
// that find the one inside a field, frame it, and clear its blank surround. The positions come from
// the page's own data/sky/jwst.json (built by tools/build_jwst_data.py from the CDS coverage of the
// "JWST Outreach images" HiPS); no service is called here. No DOM access except an offscreen canvas.

import { pictureAngle } from './straighten.js';

export const WEBB_HIPS = 'CDS/P/JWST/EPO';
export const WEBB_LABEL = 'Webb (JWST outreach)';
export const WEBB_CREDIT = 'Image: NASA, ESA, CSA, STScI, via ESA/Webb (CC BY 4.0); each image’s full credit is on esawebb.org. '
  + 'Taken from the CDS HiPS “JWST Outreach images” (ODbL), reprojected by hips2fits, with the blank surround made transparent.';
export const WEBB_SIZE_PX = 1200;
const DATA_URL = 'data/sky/jwst.json';
const DEG = Math.PI / 180;
// An image counts as "in the field" when this share of the smaller of the two overlaps.
const MIN_SHARE = 0.25;

/** Load the image list; resolves with { images, byId, snapshot } or rejects with an Error. */
export async function loadWebb() {
  const response = await fetch(DATA_URL);
  if (!response.ok) throw new Error(`Webb image list could not be loaded: HTTP ${response.status}`);
  const doc = await response.json();
  if (!Array.isArray(doc?.images) || doc.images.length === 0) throw new Error('Webb image list is empty');
  const images = doc.images.map((im) => ({
    id: im.id,
    name: im.name,
    named: im.basis !== 'constellation',
    ra: im.ra,
    dec: im.dec,
    fov: im.fov,
    radius: Math.hypot(im.w, im.h) / 2, // degrees from the centre to the box's corner
    outline: im.outline, // rings of [ra, dec]
  }));
  return { images, byId: new Map(images.map((im) => [im.id, im])), snapshot: doc.snapshot };
}

/**
 * The Webb images inside a field ({ ra, dec, fov } in degrees), best first: by the area they share
 * with the field. Each entry is { image, overlap } with overlap in square degrees of the field's plane.
 */
export function imagesInField(images, field) {
  const half = Math.tan((field.fov / 2) * DEG) / DEG; // the cutout's half-width in its tangent plane
  const fieldArea = 4 * half * half;
  const reach = field.fov * 0.71 + 0.01;
  const found = [];
  for (const image of images) {
    if (separation(image.ra, image.dec, field.ra, field.dec) > reach + image.radius) continue;
    let overlap = 0;
    let area = 0;
    for (const ring of image.outline) {
      const pts = ring.map(([ra, dec]) => toPlane(ra, dec, field.ra, field.dec));
      if (pts.some((p) => !p)) continue; // behind the plane: far outside any field allowed here
      area += Math.abs(polygonArea(pts));
      overlap += Math.abs(polygonArea(clipToBox(pts, half)));
    }
    if (overlap > 0 && overlap >= MIN_SHARE * Math.min(area, fieldArea)) found.push({ image, overlap });
  }
  return found.sort((a, b) => b.overlap - a.overlap);
}

/**
 * The cutout to fetch for a Webb image seen from a field: the image's own frame when it fits inside the
 * field (so a small image fills the picture), otherwise the field itself (the image is larger).
 */
export function webbFrame(image, field) {
  if (image.fov <= field.fov) return { ra: image.ra, dec: image.dec, fov: image.fov };
  return { ra: field.ra, dec: field.dec, fov: field.fov };
}

/**
 * Clears the blank sky around a Webb image in a hips2fits PNG cutout: pixels that are transparent, or
 * that have the flat colour all four corners share, flood-filled from the edges (so stars and nebulae
 * inside the image, white or grey, are kept). Returns a PNG Blob, the share of the picture that holds
 * image (near zero: the field held no Webb image after all) and the rectangle around that image, square
 * with its own edges ({ angle, cx, cy, w, h } in pixels and degrees, or null; see squareRect).
 */
export async function clearSurround(blob) {
  const bitmap = await createImageBitmap(blob);
  const { width: w, height: h } = bitmap;
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const frame = c.getImageData(0, 0, w, h);
  const px = frame.data;
  const n = w * h;

  // The blank colour, when the four corners agree on one (hips2fits paints no-data pixels flat).
  const corners = [0, w - 1, (h - 1) * w, n - 1];
  const ref = [px[0], px[1], px[2]];
  const near = (k, tol) => {
    const i = k * 4;
    return Math.abs(px[i] - ref[0]) <= tol && Math.abs(px[i + 1] - ref[1]) <= tol && Math.abs(px[i + 2] - ref[2]) <= tol;
  };
  const flat = corners.every((k) => px[k * 4 + 3] > 250 && near(k, 6));
  const blank = (k) => px[k * 4 + 3] < 8 || (flat && near(k, 6));

  const cleared = new Uint8Array(n);
  const stack = new Int32Array(n);
  let top = 0;
  const push = (k) => {
    if (!cleared[k] && blank(k)) {
      cleared[k] = 1;
      stack[top++] = k;
    }
  };
  for (let x = 0; x < w; x += 1) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y += 1) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (top > 0) {
    const k = stack[--top];
    const x = k % w;
    if (x > 0) push(k - 1);
    if (x < w - 1) push(k + 1);
    if (k >= w) push(k - w);
    if (k < n - w) push(k + w);
  }

  let kept = 0;
  const rows = new Uint32Array(h);
  const cols = new Uint32Array(w);
  const rowMin = new Int32Array(h).fill(w);
  const rowMax = new Int32Array(h).fill(-1);
  const colMin = new Int32Array(w).fill(h);
  const colMax = new Int32Array(w).fill(-1);
  for (let k = 0; k < n; k += 1) {
    const i = k * 4;
    if (cleared[k]) {
      px[i + 3] = 0;
      continue;
    }
    kept += 1;
    const row = (k / w) | 0;
    const col = k % w;
    rows[row] += 1;
    cols[col] += 1;
    if (col < rowMin[row]) rowMin[row] = col;
    if (col > rowMax[row]) rowMax[row] = col;
    if (row < colMin[col]) colMin[col] = row;
    if (row > colMax[col]) colMax[col] = row;
    // Resampling blends the blank colour into the image's edge: clear that one-pixel seam too.
    const x = k % w;
    const touches = (x > 0 && cleared[k - 1] === 1) || (x < w - 1 && cleared[k + 1] === 1)
      || (k >= w && cleared[k - w] === 1) || (k < n - w && cleared[k + w] === 1);
    if (touches && flat && near(k, 48)) px[i + 3] = 0;
  }
  c.putImageData(frame, 0, 0);
  const png = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'));
  // The image's outline: where each well-filled row and column starts and ends (stray pixels don't count).
  const outline = [];
  const minRow = Math.max(3, w * 0.004);
  const minCol = Math.max(3, h * 0.004);
  for (let y = 0; y < h; y += 1) {
    if (rows[y] >= minRow) outline.push([rowMin[y], y + 0.5], [rowMax[y] + 1, y + 0.5]);
  }
  for (let x = 0; x < w; x += 1) {
    if (cols[x] >= minCol) outline.push([x + 0.5, colMin[x]], [x + 0.5, colMax[x] + 1]);
  }
  // How far the picture is turned: from its straight edges and seams (the picture on top of any stack).
  const turn = kept < n ? pictureAngle(px, w, h) : null;
  return { blob: png, share: kept / n, shape: kept < n ? squareRect(outline, turn) : null };
}

/**
 * The rectangle around a set of pixel points that is square with the picture's own edges, as
 * { angle, cx, cy, w, h }: its centre, its sides, and how far it is turned, in degrees in (−45, 45],
 * positive when its edges run clockwise from the picture's (y grows downwards). The angle is `turn`,
 * measured from the picture's straight edges and seams (straighten.js). When that found none, it is
 * the one the longest stretch of the convex hull's edges agrees on (modulo 90°), or 0.
 */
function squareRect(points, turn = null) {
  const hull = convexHull(points);
  if (hull.length < 3) return null;
  const edges = hull.map(([x1, y1], i) => {
    const [x2, y2] = hull[(i + 1) % hull.length];
    let a = Math.atan2(y2 - y1, x2 - x1) / DEG;
    a -= 90 * Math.round(a / 90);
    return { a, len: Math.hypot(x2 - x1, y2 - y1) };
  });
  const perimeter = edges.reduce((t, e) => t + e.len, 0);
  const near = (a, b) => Math.abs(((a - b + 45) % 90 + 90) % 90 - 45) <= 1.5;
  let best = null;
  for (const e of edges) {
    const agreeing = edges.filter((f) => near(f.a, e.a));
    const score = agreeing.reduce((t, f) => t + f.len, 0);
    if (!best || score > best.score) best = { score, agreeing, around: e.a };
  }
  let angle = 0;
  if (typeof turn === 'number' && Number.isFinite(turn)) {
    angle = turn;
  } else if (best.score >= 0.3 * perimeter) {
    // Length-weighted mean of the agreeing directions, taken relative to the first (they may straddle ±45°).
    const d = best.agreeing.reduce((t, f) => t + f.len * (((f.a - best.around + 45) % 90 + 90) % 90 - 45), 0) / best.score;
    angle = best.around + d;
    angle -= 90 * Math.round(angle / 90);
  }
  const c = Math.cos(angle * DEG);
  const s = Math.sin(angle * DEG);
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const [x, y] of hull) {
    const u = x * c + y * s;
    const v = -x * s + y * c;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  const uc = (u0 + u1) / 2;
  const vc = (v0 + v1) / 2;
  return { angle, cx: uc * c - vc * s, cy: uc * s + vc * c, w: u1 - u0, h: v1 - v0 };
}

// Andrew's monotone chain.
function convexHull(points) {
  const pts = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * The frame that shows a Webb image square and filling the picture, from the rectangle found in a
 * north-up square cutout of `frame` ({ ra, dec, fov }) `size` pixels wide; null when it already does.
 * `rotation` is hips2fits's rotation_angle: a positive angle turns the picture anticlockwise, which
 * squares an image whose edges run clockwise by that angle. hips2fits draws north up and east left in
 * the TAN plane, so a pixel offset is a tangent-plane offset.
 */
export function squaredFrame(frame, shape, size) {
  if (!shape) return null;
  const rotation = Math.abs(shape.angle) >= 0.5 ? Number(shape.angle.toFixed(2)) : 0;
  const spanPx = Math.max(shape.w, shape.h);
  if (!rotation && spanPx >= size * 0.8) return null;
  const perPx = (2 * Math.tan((frame.fov / 2) * DEG)) / size; // tangent-plane units per pixel
  const xi = -(shape.cx - size / 2) * perPx; // east is left
  const eta = -(shape.cy - size / 2) * perPx; // north is up
  const [ra, dec] = fromPlane(xi, eta, frame.ra, frame.dec);
  const fov = (2 * Math.atan((spanPx * 1.04 * perPx) / 2)) / DEG;
  return { ra: Number(ra.toFixed(6)), dec: Number(dec.toFixed(6)), fov: Number(fov.toPrecision(3)), rotation };
}

// Inverse gnomonic projection: tangent-plane (xi east, eta north, radians) around (ra0, dec0) → degrees.
function fromPlane(xi, eta, ra0, dec0) {
  const a0 = ra0 * DEG;
  const d0 = dec0 * DEG;
  const rho = Math.hypot(xi, eta);
  if (rho === 0) return [ra0, dec0];
  const c = Math.atan(rho);
  const dec = Math.asin(Math.cos(c) * Math.sin(d0) + (eta * Math.sin(c) * Math.cos(d0)) / rho);
  const ra = a0 + Math.atan2(xi * Math.sin(c), rho * Math.cos(d0) * Math.cos(c) - eta * Math.sin(d0) * Math.sin(c));
  return [(((ra / DEG) % 360) + 360) % 360, dec / DEG];
}

// ---- small spherical geometry, degrees ----

export function separation(ra1, dec1, ra2, dec2) {
  const a = Math.sin(((dec2 - dec1) * DEG) / 2) ** 2
    + Math.cos(dec1 * DEG) * Math.cos(dec2 * DEG) * Math.sin(((ra2 - ra1) * DEG) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(a)))) / DEG;
}

// Gnomonic (TAN) projection around (ra0, dec0): xi east, eta north, in degrees; null behind the plane.
function toPlane(ra, dec, ra0, dec0) {
  const a = ra * DEG;
  const d = dec * DEG;
  const a0 = ra0 * DEG;
  const d0 = dec0 * DEG;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
  if (cosc <= 0.05) return null;
  const xi = (Math.cos(d) * Math.sin(a - a0)) / cosc;
  const eta = (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cosc;
  return [xi / DEG, eta / DEG];
}

function polygonArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

// Sutherland–Hodgman against the square |x|, |y| <= half (the clip region is convex, so any outline works).
function clipToBox(pts, half) {
  const edges = [
    (p) => p[0] >= -half, (p) => p[0] <= half, (p) => p[1] >= -half, (p) => p[1] <= half,
  ];
  const cut = [
    (a, b) => along(a, b, (-half - a[0]) / (b[0] - a[0])),
    (a, b) => along(a, b, (half - a[0]) / (b[0] - a[0])),
    (a, b) => along(a, b, (-half - a[1]) / (b[1] - a[1])),
    (a, b) => along(a, b, (half - a[1]) / (b[1] - a[1])),
  ];
  let out = pts;
  for (let e = 0; e < 4 && out.length; e += 1) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i += 1) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const inCur = edges[e](cur);
      const inPrev = edges[e](prev);
      if (inCur) {
        if (!inPrev) out.push(cut[e](prev, cur));
        out.push(cur);
      } else if (inPrev) out.push(cut[e](prev, cur));
    }
  }
  return out;
}

function along(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
