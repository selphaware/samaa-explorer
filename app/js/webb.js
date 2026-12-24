// Telescope pictures: where the James Webb Space Telescope outreach images and the Vera C. Rubin
// Observatory First Look images lie on the sky, and the helpers that find the one inside a field, frame it
// square and cut it to its own corners. The positions come from the page's own data/sky/jwst.json and
// data/sky/rubin.json (built by tools/build_jwst_data.py and tools/build_rubin_data.py from the CDS
// HiPS "JWST Outreach images" and "Rubin First Look"); no service is called here. No DOM access except an
// offscreen canvas.
//
// Where CDS stacked several original images on one spot, the HiPS keeps only the pixels of the one it drew
// last, so a cutout can show parts of two or three pictures at different angles. Each place lists its
// "pictures": images nothing different is drawn over. The page shows one of them, cut to its corners.

/**
 * The telescopes whose pictures the page can show, in the order Explore offers them: where their list is,
 * which HiPS hips2fits cuts them from, and how they are named and credited. `page(picture)` is the URL of
 * the original image's own page (which carries its full credit), or null.
 */
export const TELESCOPES = [
  {
    kind: 'webb',
    name: 'Webb',
    fullName: 'James Webb Space Telescope',
    label: 'Webb (JWST outreach)',
    hips: 'CDS/P/JWST/EPO',
    data: 'data/sky/jwst.json',
    credit: 'NASA, ESA, CSA, STScI, via ESA/Webb (CC BY 4.0). Taken from the CDS HiPS “JWST Outreach images” (ODbL), '
      + 'reprojected by hips2fits and cut to this image’s own corners, so no other image stacked there shows.',
    pageName: 'ESA/Webb',
    page: (p) => (/^(weic|potm)\d{4}[a-z]$/.test(p.image) ? `https://esawebb.org/images/${p.image}/` : null),
    elsewhere: 'Each image’s full credit is on esawebb.org.',
  },
  {
    kind: 'rubin',
    name: 'Rubin',
    fullName: 'NSF–DOE Vera C. Rubin Observatory',
    label: 'Rubin',
    hipsLabel: 'Rubin (First Look)', // the caption's name for the CDS HiPS; images with tiles of their own say so instead
    hips: 'CDS/P/Rubin/FirstLook',
    data: 'data/sky/rubin.json',
    credit: 'RubinObs/NOIRLab/SLAC/NSF/DOE/AURA (CC BY 4.0). Taken from the CDS HiPS “NSF–DOE Vera C. Rubin Observatory '
      + 'First Look” (ODbL), reprojected by hips2fits and cut to this image’s own corners.',
    pageName: 'NOIRLab',
    page: (p) => (/^noirlab\d{4}[a-z]$/.test(p.image) ? `https://noirlab.edu/public/images/${p.image}/` : null),
    elsewhere: 'The full credit is on noirlab.edu.',
  },
];
export const PICTURE_SIZE_PX = 1200;
const DEG = Math.PI / 180;
// An image counts as "in the field" when this share of the smaller of the two overlaps.
const MIN_SHARE = 0.25;
const MIN_FOV = 0.01; // degrees, as the form allows

/** Load a telescope's image list; resolves with { images, byId } or rejects with an Error. */
export async function loadPictures(telescope) {
  const response = await fetch(telescope.data);
  if (!response.ok) throw new Error(`${telescope.name} image list could not be loaded: HTTP ${response.status}`);
  const doc = await response.json();
  if (!Array.isArray(doc?.images) || doc.images.length === 0) throw new Error(`${telescope.name} image list is empty`);
  const images = doc.images.map((im) => ({
    telescope: telescope.kind,
    id: im.id,
    name: im.name,
    named: im.basis !== 'constellation',
    ra: im.ra,
    dec: im.dec,
    fov: im.fov,
    radius: Math.hypot(im.w, im.h) / 2, // degrees from the centre to the box's corner
    outline: im.outline, // rings of [ra, dec]: the pictures' corners
    pictures: im.pictures, // [{ image, corners: [[ra, dec] × 4] }], the default first
    tiles: im.tiles ?? null, // this site's own tiles (images CDS has no HiPS of): see tiles.js
    credit: im.credit ?? null, // the image's own credit line, where it differs from the telescope's
  }));
  return { images, byId: new Map(images.map((im) => [im.id, im])) };
}

/**
 * The images inside a field ({ ra, dec, fov } in degrees), best first: by the area they share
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
 * The picture to show for a field: an image the survey draws whole (nothing different on top of it).
 * The one that holds the field's centre, the piece's default first; when none does, the default for a field
 * that takes in the whole piece, else the picture that shares most of the field.
 */
export function choosePicture(image, field) {
  const [first] = image.pictures;
  const half = Math.tan((field.fov / 2) * DEG) / DEG;
  const inPlane = image.pictures.map((p) => p.corners.map(([ra, dec]) => toPlane(ra, dec, field.ra, field.dec)));
  const holding = image.pictures.find((p, i) => inPlane[i].every(Boolean) && contains(inPlane[i], [0, 0]));
  if (holding) return holding;
  if (field.fov >= image.fov) return first;
  let best = first;
  let bestArea = -1;
  image.pictures.forEach((p, i) => {
    if (!inPlane[i].every(Boolean)) return;
    const area = Math.abs(polygonArea(clipToBox(inPlane[i], half)));
    if (area > bestArea) [best, bestArea] = [p, area];
  });
  return best;
}

/**
 * The cutout that shows a picture: when the picture fits in the field, a frame on the picture turned so its
 * edges sit square ({ ra, dec, fov, rotation }); otherwise the field itself, north up. `rotation` is
 * hips2fits's rotation_angle: a positive angle turns the cutout anticlockwise, which squares a picture whose
 * edges run clockwise by that angle. hips2fits draws north up and east left in the TAN plane.
 * `aspect` is the cutout's width over its height (1 or more); `fov` is always across the width.
 */
export function pictureFrame(picture, field, aspect = 1) {
  const [ra0, dec0] = centreOf(picture.corners);
  const pts = picture.corners.map(([ra, dec]) => toPlane(ra, dec, ra0, dec0));
  // Sides in north-up picture terms (x right = west, y down = south), degrees of the tangent plane.
  const side = (i) => [-(pts[i + 1][0] - pts[i][0]), -(pts[i + 1][1] - pts[i][1])];
  const [a, b] = [side(0), side(1)];
  const longest = Math.max(Math.hypot(...a), Math.hypot(...b));
  if (longest > field.fov) return { ra: field.ra, dec: field.dec, fov: widened(field.fov, aspect), rotation: 0 };
  const slope = Math.atan2(a[1], a[0]) / DEG;
  let angle = slope; // positive: the side runs clockwise from the picture's x axis
  angle -= 90 * Math.round(angle / 90);
  if (angle <= -45) angle += 90;
  // Once turned, one side lies across and the other upright: the width that takes in both.
  const flat = Math.abs(Math.cos((slope - angle) * DEG)) > 0.5;
  const across = Math.hypot(...(flat ? a : b));
  const upright = Math.hypot(...(flat ? b : a));
  const width = aspect === 1 ? longest : Math.max(across, upright * aspect);
  // Not below the form's smallest field: the HiPS holds only a hundred pixels or so across a tiny picture.
  const fov = Math.max(MIN_FOV, (2 * Math.atan((Math.tan(width * DEG) * 1.04) / 2)) / DEG);
  return {
    ra: Number(ra0.toFixed(6)),
    dec: Number(dec0.toFixed(6)),
    fov: Number(fov.toPrecision(3)),
    rotation: Math.abs(angle) >= 0.2 ? Number(angle.toFixed(2)) : 0, // under 0.2° the tilt is a pixel or two
  };
}

/** The field across the width of a cutout `aspect` times as wide as high that shows `fov` degrees up its height. */
export function widened(fov, aspect) {
  return aspect === 1 ? fov : Number(((2 * Math.atan(Math.tan((fov / 2) * DEG) * aspect)) / DEG).toPrecision(6));
}

/**
 * Cuts a hips2fits PNG cutout of `frame` to the picture's own corners, so no other image the survey stacks
 * there shows, and clears blank sky (pixels that are transparent, or that have the flat colour all four
 * corners share) reached from outside the picture. Returns a PNG Blob and the share of the cutout that holds
 * picture (near zero: hips2fits drew nothing here after all).
 */
export async function maskPicture(blob, picture, frame) {
  const bitmap = await createImageBitmap(blob);
  const { width: w, height: h } = bitmap;
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const n = w * h;

  // The blank colour, read before the cut: when the four corners agree on one (hips2fits paints no-data flat).
  const before = c.getImageData(0, 0, w, h).data;
  const corners = [0, w - 1, (h - 1) * w, n - 1];
  const ref = [before[0], before[1], before[2]];
  const nearRef = (data, k, tol) => {
    const i = k * 4;
    return Math.abs(data[i] - ref[0]) <= tol && Math.abs(data[i + 1] - ref[1]) <= tol && Math.abs(data[i + 2] - ref[2]) <= tol;
  };
  const flat = corners.every((k) => before[k * 4 + 3] > 250 && nearRef(before, k, 6));

  // Keep only the inside of the picture's corners, pulled in by about a pixel (the edge blends with what lies
  // outside it).
  const pts = picture.corners.map(([ra, dec]) => toPixel(ra, dec, frame, w, h));
  const cx = pts.reduce((t, p) => t + p[0], 0) / pts.length;
  const cy = pts.reduce((t, p) => t + p[1], 0) / pts.length;
  c.globalCompositeOperation = 'destination-in';
  c.beginPath();
  pts.forEach(([x, y], i) => {
    const d = Math.hypot(x - cx, y - cy) || 1;
    const k = Math.max(0, (d - 1) / d);
    c[i ? 'lineTo' : 'moveTo'](cx + (x - cx) * k, cy + (y - cy) * k);
  });
  c.closePath();
  c.fill();
  c.globalCompositeOperation = 'source-over';

  const frameData = c.getImageData(0, 0, w, h);
  const px = frameData.data;
  const blank = (k) => px[k * 4 + 3] < 8 || (flat && nearRef(px, k, 6));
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
  for (let k = 0; k < n; k += 1) {
    const i = k * 4;
    if (cleared[k]) {
      px[i + 3] = 0;
      continue;
    }
    kept += 1;
    // Resampling blends the blank colour into the picture's edge: clear that one-pixel seam too.
    const x = k % w;
    const touches = (x > 0 && cleared[k - 1] === 1) || (x < w - 1 && cleared[k + 1] === 1)
      || (k >= w && cleared[k - w] === 1) || (k < n - w && cleared[k + w] === 1);
    if (touches && flat && nearRef(px, k, 48)) px[i + 3] = 0;
  }
  c.putImageData(frameData, 0, 0);
  const png = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'));
  return { blob: png, share: kept / n };
}

// Sky → pixel in a hips2fits cutout of `frame` ({ ra, dec, fov, rotation }), `width` × `height` pixels.
export function toPixel(ra, dec, frame, width, height = width) {
  const [xi, eta] = toPlane(ra, dec, frame.ra, frame.dec) ?? [Infinity, Infinity];
  const perPx = (2 * Math.tan((frame.fov / 2) * DEG)) / width; // tangent-plane units per pixel
  const x = -(xi * DEG) / perPx; // east is left
  const y = -(eta * DEG) / perPx; // north is up
  const r = (frame.rotation ?? 0) * DEG;
  return [width / 2 + x * Math.cos(r) + y * Math.sin(r), height / 2 - x * Math.sin(r) + y * Math.cos(r)];
}

// The direction halfway between points on the sky (the mean of their unit vectors), as [ra, dec] in degrees.
function centreOf(points) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [ra, dec] of points) {
    x += Math.cos(dec * DEG) * Math.cos(ra * DEG);
    y += Math.cos(dec * DEG) * Math.sin(ra * DEG);
    z += Math.sin(dec * DEG);
  }
  return [(((Math.atan2(y, x) / DEG) % 360) + 360) % 360, Math.atan2(z, Math.hypot(x, y)) / DEG];
}

// Even-odd point-in-polygon test in a plane.
function contains(pts, [px, py]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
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
