// Webb images: where the James Webb Space Telescope outreach images lie on the sky, and the helpers
// that find the one inside a field, frame it, and clear its blank surround. The positions come from
// the page's own data/sky/jwst.json (built by tools/build_jwst_data.py from the CDS coverage of the
// "JWST Outreach images" HiPS); no service is called here. No DOM access except an offscreen canvas.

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
 * image (near zero: the field held no Webb image after all) and the pixel box around that image
 * ({ x0, y0, x1, y1 }, or null).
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
  for (let k = 0; k < n; k += 1) {
    const i = k * 4;
    if (cleared[k]) {
      px[i + 3] = 0;
      continue;
    }
    kept += 1;
    rows[(k / w) | 0] += 1;
    cols[k % w] += 1;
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
  return { blob: png, share: kept / n, box: imageBox(rows, cols) };
}

// The rows and columns holding more than a few image pixels (stray JPEG specks in the surround don't count).
function imageBox(rows, cols) {
  const first = (counts, min) => counts.findIndex((n) => n >= min);
  const last = (counts, min) => counts.length - 1 - [...counts].reverse().findIndex((n) => n >= min);
  const minRow = Math.max(3, cols.length * 0.004);
  const minCol = Math.max(3, rows.length * 0.004);
  const y0 = first(rows, minRow);
  const x0 = first(cols, minCol);
  if (y0 < 0 || x0 < 0) return null;
  return { x0, y0, x1: last(cols, minCol) + 1, y1: last(rows, minRow) + 1 };
}

/**
 * A tighter frame around the image found in a square cutout of `frame` ({ ra, dec, fov }) that is `size`
 * pixels wide, or null when the image already fills it. hips2fits draws north up and east left in the
 * TAN plane, so a pixel offset is a tangent-plane offset.
 */
export function tighterFrame(frame, box, size) {
  if (!box) return null;
  const spanPx = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  if (spanPx >= size * 0.8) return null;
  const perPx = (2 * Math.tan((frame.fov / 2) * DEG)) / size; // tangent-plane units per pixel
  const xi = -((box.x0 + box.x1) / 2 - size / 2) * perPx; // east is left
  const eta = -((box.y0 + box.y1) / 2 - size / 2) * perPx; // north is up
  const [ra, dec] = fromPlane(xi, eta, frame.ra, frame.dec);
  const fov = (2 * Math.atan((spanPx * 1.06 * perPx) / 2)) / DEG;
  return { ra: Number(ra.toFixed(6)), dec: Number(dec.toFixed(6)), fov: Number(fov.toPrecision(3)) };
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
