// How far a Webb picture is turned, measured from its straight edges.
//
// hips2fits draws north up, and most Webb outreach pictures sit turned on the sky. Where CDS has
// stacked several copies of a target at different angles, the picture on top is the one to square:
// its edges show in full, partly as the outline of the drawn area and partly as seams where it lies
// over another copy. A seam can only be the edge of the picture on top, so seams count three times.
// Straight runs are found with a Hough transform on a 400-pixel copy; curved edges in the picture
// (nebulae, galaxies) do not line up and add little. A thin bright line, such as a diffraction spike,
// is not a step in brightness and is left out.

const TARGET = 400; // working size, pixels
const STEP = 0.5; // angle resolution, degrees
const WINDOW = 10; // vote this many steps either side of an edge pixel's own direction (±5°)
const SEAM_WEIGHT = 3;
const AGREE = 1.5; // lines within this many degrees (modulo 90) belong to one picture

/**
 * The turn, in degrees in (−45, 45], of the picture's straight edges from the image axes: positive
 * when they run clockwise (y grows downwards). `rgba` is the cutout after its blank surround was made
 * transparent. Null when no straight edges stand out.
 */
export function pictureAngle(rgba, width, height) {
  const s = Math.max(1, Math.round(Math.max(width, height) / TARGET));
  const W = Math.floor(width / s);
  const H = Math.floor(height / s);
  if (W < 40 || H < 40) return null;
  const n = W * H;

  // Shrink by block averages; a cell is drawn when at least half of its pixels are.
  const mask = new Uint8Array(n);
  const lum = new Float32Array(n);
  let drawn = 0;
  let total = 0;
  for (let Y = 0; Y < H; Y += 1) {
    for (let X = 0; X < W; X += 1) {
      let k = 0;
      let sum = 0;
      for (let dy = 0; dy < s; dy += 1) {
        let i = ((Y * s + dy) * width + X * s) * 4;
        for (let dx = 0; dx < s; dx += 1, i += 4) {
          if (rgba[i + 3] >= 128) {
            k += 1;
            sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
          }
        }
      }
      if (k * 2 >= s * s) {
        const c = Y * W + X;
        mask[c] = 1;
        lum[c] = sum / k;
        drawn += 1;
        total += lum[c];
      }
    }
  }
  if (drawn < n * 0.005) return null;
  const fill = total / drawn; // blank cells take the picture's mean, so the outline is no seam
  for (let c = 0; c < n; c += 1) if (!mask[c]) lum[c] = fill;

  const maskSoft = gaussian(Float32Array.from(mask), W, H, 2);
  const lumSoft = gaussian(lum, W, H, 2);
  const lumBox = box3(lum, W, H);
  const inner = erode(mask, W, H, 7);

  const outline = { x: [], y: [], phi: [] };
  const seams = { x: [], y: [], phi: [] };
  for (let y = 1; y < H - 1; y += 1) {
    for (let x = 1; x < W - 1; x += 1) {
      const c = y * W + x;
      if (!mask[c]) continue;
      if (!mask[c - 1] || !mask[c + 1] || !mask[c - W] || !mask[c + W]) {
        const [gx, gy] = sobel(maskSoft, W, c);
        if (Math.hypot(gx, gy) > 0.05) add(outline, x, y, Math.atan2(gy, gx));
        continue;
      }
      if (!inner[c]) continue;
      const [gx, gy] = sobel(lumSoft, W, c);
      const g = Math.hypot(gx, gy);
      if (g <= 12) continue;
      const nx = gx / g;
      const ny = gy / g;
      const a = sample(lumBox, W, H, x - 3 * nx, y - 3 * ny);
      const b = lumBox[c];
      const d = sample(lumBox, W, H, x + 3 * nx, y + 3 * ny);
      const step = d - a;
      // A step, not a line: the middle sits between the two sides.
      if (Math.abs(step) >= 10 && Math.abs(b - (a + d) / 2) <= 0.35 * Math.abs(step)) add(seams, x, y, Math.atan2(gy, gx));
    }
  }

  const lines = [
    ...straightLines(outline, W, H, 0.08 * TARGET).map(([a, v]) => [a, v]),
    ...straightLines(seams, W, H, 0.15 * TARGET).map(([a, v]) => [a, v * SEAM_WEIGHT]),
  ];
  if (!lines.length) return null;
  const off = (a, b) => mod(a - b + 45, 90) - 45;
  let best = null;
  for (const [a] of lines) {
    let score = 0;
    for (const [b, v] of lines) if (Math.abs(off(b, a)) <= AGREE) score += v;
    if (!best || score > best.score) best = { a, score };
  }
  let shift = 0;
  let weight = 0;
  for (const [b, v] of lines) {
    if (Math.abs(off(b, best.a)) <= AGREE) {
      shift += off(b, best.a) * v;
      weight += v;
    }
  }
  return mod(best.a + shift / weight + 45, 90) - 45;
}

function add(set, x, y, phi) {
  set.x.push(x);
  set.y.push(y);
  set.phi.push(phi);
}

// Peaks of a Hough transform over the edge pixels, as [angle modulo 90, votes]. Each pixel votes only
// near its own direction, so a line of n pixels collects about n votes in one cell.
function straightLines(set, W, H, minVotes) {
  const count = set.x.length;
  if (count < minVotes) return [];
  const nth = Math.round(180 / STEP);
  const diag = Math.ceil(Math.hypot(W, H));
  const span = 2 * diag + 1;
  const cos = new Float64Array(nth);
  const sin = new Float64Array(nth);
  for (let t = 0; t < nth; t += 1) {
    cos[t] = Math.cos(t * STEP * (Math.PI / 180));
    sin[t] = Math.sin(t * STEP * (Math.PI / 180));
  }
  const acc = new Int32Array(nth * span);
  for (let i = 0; i < count; i += 1) {
    const deg = mod(set.phi[i] * (180 / Math.PI), 180);
    const own = Math.round(deg / STEP);
    for (let d = -WINDOW; d <= WINDOW; d += 1) {
      const t = mod(own + d, nth);
      const rho = Math.round(set.x[i] * cos[t] + set.y[i] * sin[t]) + diag;
      acc[t * span + rho] += 1;
    }
  }
  const lines = [];
  for (let t = 0; t < nth; t += 1) {
    for (let r = 0; r < span; r += 1) {
      const v = acc[t * span + r];
      if (v < minVotes) continue;
      let peak = true;
      for (let dt = -2; dt <= 2 && peak; dt += 1) {
        const tt = mod(t + dt, nth);
        for (let dr = -3; dr <= 3; dr += 1) {
          const rr = r + dr;
          if ((dt === 0 && dr === 0) || rr < 0 || rr >= span) continue;
          const u = acc[tt * span + rr];
          // Equal neighbours: only the first in scan order counts, so a flat top is one line.
          if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) {
            peak = false;
            break;
          }
        }
      }
      if (peak) lines.push([mod(t * STEP, 90), v]);
    }
  }
  return lines;
}

function sobel(z, W, c) {
  const gx = z[c - W + 1] + 2 * z[c + 1] + z[c + W + 1] - z[c - W - 1] - 2 * z[c - 1] - z[c + W - 1];
  const gy = z[c + W - 1] + 2 * z[c + W] + z[c + W + 1] - z[c - W - 1] - 2 * z[c - W] - z[c - W + 1];
  return [gx, gy];
}

function sample(z, W, H, x, y) {
  const xi = Math.min(W - 1, Math.max(0, Math.round(x)));
  const yi = Math.min(H - 1, Math.max(0, Math.round(y)));
  return z[yi * W + xi];
}

// Separable Gaussian blur, edges reflected.
function gaussian(src, W, H, sigma) {
  const r = Math.ceil(3 * sigma);
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i += 1) sum += (k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)));
  for (let i = 0; i < k.length; i += 1) k[i] /= sum;
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let v = 0;
      for (let i = -r; i <= r; i += 1) v += k[i + r] * src[y * W + reflect(x + i, W)];
      tmp[y * W + x] = v;
    }
  }
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let v = 0;
      for (let i = -r; i <= r; i += 1) v += k[i + r] * tmp[reflect(y + i, H) * W + x];
      out[y * W + x] = v;
    }
  }
  return out;
}

function box3(src, W, H) {
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let v = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) v += src[reflect(y + dy, H) * W + reflect(x + dx, W)];
      out[y * W + x] = v / 9;
    }
  }
  return out;
}

// Cells at least `times` steps (4-neighbour) inside the drawn area; the image border counts as outside.
function erode(mask, W, H, times) {
  let cur = mask;
  for (let t = 0; t < times; t += 1) {
    const next = new Uint8Array(W * H);
    for (let y = 1; y < H - 1; y += 1) {
      for (let x = 1; x < W - 1; x += 1) {
        const c = y * W + x;
        next[c] = cur[c] & cur[c - 1] & cur[c + 1] & cur[c - W] & cur[c + W];
      }
    }
    cur = next;
  }
  return cur;
}

function reflect(i, n) {
  if (i < 0) return -i - 1;
  if (i >= n) return 2 * n - i - 1;
  return i;
}

function mod(a, m) {
  return ((a % m) + m) % m;
}
