// One cutout of a CDS HiPS, from whichever answers: hips2fits, the CDS service made for it, or, when it fails
// or keeps silent, this browser, which then draws the same field from the same survey's tiles (hips.js). The
// tiles are plain files on the CDS image server and have stayed up when the service stalled.
import { ServiceError } from './services/http.js';
import { SERVICE, fetchCutout } from './services/hips2fits.js';
import { drawFromHips, hasTiles } from './hips.js';

const PATIENCE_MS = 5_000; // it normally answers in 1 to 3 s
const SHORT_PATIENCE_MS = 1_000; // for a while after it has let us down
const REMEMBER_MS = 10 * 60_000;
let stalledAt = -Infinity;

/**
 * Resolves with { blob, instead }: the picture, and why it was not cut by hips2fits ('' if it was, else e.g.
 * 'hips2fits returned HTTP 500'). hips2fits is always asked, and its answer taken if it comes first. Rejects
 * only when neither way works, with a ServiceError naming both.
 */
export async function getCutout({ hips, ra, dec, fov, rotation = 0, width, height, format = 'jpg' }) {
  const service = fetchCutout({ hips, ra, dec, fov, rotation, width, height, format });
  const patience = performance.now() - stalledAt < REMEMBER_MS ? SHORT_PATIENCE_MS : PATIENCE_MS;
  service.then(() => { stalledAt = -Infinity; }, () => { stalledAt = performance.now(); });
  if (!hasTiles(hips)) return { blob: await service, instead: '' };

  let timer;
  const silent = new Promise((resolve) => { timer = setTimeout(resolve, patience, 'silent'); });
  let reason;
  try {
    const first = await Promise.race([service, silent]);
    if (first !== 'silent') return { blob: first, instead: '' };
    stalledAt = performance.now();
    reason = `${SERVICE} has not answered`;
  } catch (err) {
    reason = err.message;
  } finally {
    clearTimeout(timer);
  }
  try {
    return await Promise.any([
      service.then((blob) => ({ blob, instead: '' })),
      drawFromHips(hips, { ra, dec, fov, rotation }, { width, height }, { format }).then((blob) => ({ blob, instead: reason })),
    ]);
  } catch (err) {
    const [ofService, ofTiles] = err.errors;
    throw new ServiceError(SERVICE, ofService.kind ?? 'response',
      `${ofService.message}; ${ofTiles.message}`, { status: ofService.status });
  }
}
