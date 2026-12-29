// UI wiring: preset library → form → validation → image + catalogue panels, with loading, error and
// empty states. A Custom position is remembered in localStorage; every view is mirrored in the URL hash.
// All network access goes through the service adapters; this module never builds a service URL itself.
// When a Webb (JWST) or Rubin image lies in the field, Explore fetches it as well and shows it first; so it does
// with the Event Horizon Telescope's picture of a black hole the field is centred on. When the
// field is framed on a planet, moon or other body NASA has photographed, its photograph comes before those.
import { loadPresets, DEFAULT_PRESET_ID } from './presets.js';
import { SURVEYS, DEFAULT_SURVEY, CREDIT as HIPS2FITS_CREDIT } from './services/hips2fits.js';
import { getCutout } from './cutouts.js';
import { coneSearch, fieldCensus } from './services/simbad.js';
import { createSkyMap } from './skymap.js';
import {
  loadPictures, imagesInField, choosePicture, pictureFrame, widened, maskPicture, separation, TELESCOPES, PICTURE_SIZE_PX,
} from './webb.js';
import { drawFromTiles } from './tiles.js';
import { createObjects } from './objects.js';

const IMAGE_SIZE_PX = 800; // survey cutouts: at least this, more when the picture is shown larger
const IMAGE_SIZE_MAX_PX = 1600; // a side of a square one; a wide one has at most as many pixels
const WIDEST = 2.6; // the widest picture, as a multiple of its height
// Layout (CSS uses the same query). From 1100 px there is a choice, kept for the next visit: the sky map and
// the picture side by side, the map's controls (Explore this field) above the map, or behind tabs, each
// filling the window. Narrower, they share one square frame behind tabs. The SIMBAD table is below them at
// every width.
const WIDE = window.matchMedia('(min-width: 1100px) and (min-height: 600px)');
const TABLE_LIMIT = 200;
const CENSUS_INLINE = 8; // census groups shown before the "+ k more types" tail
const SIMBAD_OBJECT_PAGE = 'https://simbad.cds.unistra.fr/simbad/sim-id?Ident=';
// The kinds of picture the Event Horizon Telescope's list holds: how the menu groups them, and what the page says.
const PICTURE_KINDS = {
  seen: { group: 'What the telescope saw', alt: 'Event Horizon Telescope image of', plain: true, says: 'Made from the Event Horizon Telescope’s own data.' },
  modelled: { group: 'Models fitted to its data', alt: 'Model fitted to Event Horizon Telescope data of', says: 'A model fitted to the telescope’s data, not a full picture.' },
  simulated: { group: 'Computer simulations', alt: 'Computer simulation of', says: 'A computer simulation, not a photograph.' },
};
const CUSTOM = 'custom'; // value of select#preset's first option
const STORAGE_CUSTOM = 'samaa.custom'; // {ra, dec, fov}: the raw strings as typed
const STORAGE_LAST = 'samaa.lastPreset'; // 'custom' or a preset id; only 'custom' is restored on load
const STORAGE_LAYOUT = 'samaa.layout'; // 'tabs' or 'side-by-side', for wide screens
const STORAGE_MARKS = 'samaa.marks'; // 'off' when the viewer hid the marks drawn over the picture
const LINK_KEYS = ['ra', 'dec', 'fov', 'hips'];
const TILES_CREDIT = 'HiPS tiles provided by CDS, drawn in your browser.';
const MIN_PICTURE_SHARE = 0.005; // a telescope cutout with less of its area drawn holds no picture
// Lengths the scale bar may take, in arcseconds (1″ … 5°); the longest one within a quarter of the field is used.
const SCALE_STEPS_ARCSEC = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18000];

const $ = (selector) => document.querySelector(selector);
const ui = {
  form: $('#controls'),
  presetFilter: $('#preset-filter'),
  preset: $('#preset'),
  ra: $('#ra'),
  dec: $('#dec'),
  fov: $('#fov'),
  survey: $('#survey'),
  explore: $('#explore'),
  formError: $('#form-error'),
  webb: $('#webb'),
  webbHint: $('#webb-hint'),
  webbHintText: $('#webb-hint-text'),
  imagePanel: $('#image-panel'),
  imageSources: $('#image-sources'),
  sourceWebb: $('#source-webb'),
  sourceRubin: $('#source-rubin'),
  sourceEht: $('#source-eht'),
  sourceSurvey: $('#source-survey'),
  sourcePhoto: $('#source-photo'),
  pictureChoice: $('#picture-choice'),
  picture: $('#picture-select'),
  skyTime: $('#sky-time'),
  viewMap: $('#view-map'),
  viewImage: $('#view-image'),
  layoutChoice: $('#layout-choice'),
  layoutSide: $('#layout-side'),
  layoutTabs: $('#layout-tabs'),
  image: $('#sky-image'),
  imageStatus: $('#image-status'),
  overlay: $('#sky-overlay'),
  scaleBar: $('#scale-bar'),
  scaleLabel: $('#scale-label'),
  compass: $('#sky-overlay .compass'),
  marksToggle: $('#marks-toggle'),
  fullOpen: $('#full-view-open'),
  fullView: $('#full-view'),
  fullStage: $('#full-stage'),
  fullImage: $('#full-image'),
  fullTitle: $('#full-title'),
  fullCredit: $('#full-credit'),
  fullClose: $('#full-view-close'),
  mapPanel: $('#map-panel'),
  mapNotes: $('#map-notes'),
  imageTools: $('#image-panel .image-tools'),
  skymapHelp: $('#skymap-tools .skymap-help'),
  skymapLegend: $('#skymap-legend'),
  mapKey: $('#map-key'),
  skymapLive: $('#skymap-live'),
  mapFigure: $('#map-figure'),
  mapFrame: $('#map-frame'),
  imageFigure: $('#image-panel .image-figure'),
  imageFrame: $('#image-panel .image-frame'),
  skymapBox: $('#skymap'),
  skymapTools: $('#skymap-tools'),
  marksToggleLabel: $('#marks-toggle-label'),
  caption: $('#image-caption'),
  imageError: $('#image-error'),
  tablePanel: $('#table-panel'),
  rowCount: $('#row-count'),
  sort: $('#sort'),
  census: $('#field-census'),
  tableError: $('#table-error'),
  tableStatus: $('#table-status'),
  refsHeader: $('#col-refs'),
  sepHeader: $('#col-sep'),
  tbody: $('#objects-table tbody'),
};

// Client-side limits, checked before any URL is built (typed values and link values alike).
const FIELDS = [
  { key: 'ra', name: 'RA', valid: (v) => v >= 0 && v < 360, rule: 'RA must be a number of degrees with 0 ≤ RA < 360' },
  { key: 'dec', name: 'Dec', valid: (v) => v >= -90 && v <= 90, rule: 'Dec must be a number of degrees between −90 and +90' },
  { key: 'fov', name: 'FoV', valid: (v) => v >= 0.01 && v <= 10, rule: 'Field of view must be between 0.01 and 10 degrees' },
];
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

// Row orders offered by #sort; both work on the loaded rows and never send a request.
// `refs` is the server's own order (nbref DESC, sep_deg ASC), so it is rendered as received.
const SORTS = {
  refs: { header: 'refsHeader', direction: 'descending', order: (objects) => objects },
  sep: { header: 'sepHeader', direction: 'ascending', order: (objects) => [...objects].sort(bySeparation) },
};
const DEFAULT_SORT = 'refs';

let busy = false;
let imageUrls = []; // blob URLs of the current Explore's pictures, revoked by the next Explore
let picturesByShape = []; // the current Explore's pictures once loaded, a state (see findImages) for each shape they were cut to
let layout = 'narrow'; // 'narrow', 'side-by-side' or 'tabs': see placeLayout
let mapToolsHeight = 0; // of the map's controls when last on show, for levelPlates
let shown = null; // the pictures on show: see findImages
const pictureData = {}; // telescope kind → { images, byId }, once its list has loaded
let loadedObjects = []; // rows of the last successful catalogue query, in server order
let library = { presets: [], byId: new Map(), categories: [] };
let libraryProblem = ''; // stays in #form-error next to any validation message
let presetSearchText = new Map(); // preset id → "label\nmain_id", lower-cased, for the filter
let customSet = readStoredCustom();
const skymap = startSkyMap(); // null if the map could not start; the form works without it
const objects = startObjects(); // planets, moons, spacecraft, stars with planets; null without the map

// ---- setup ----

for (const survey of SURVEYS) ui.survey.append(new Option(survey.label, survey.id));
ui.survey.value = DEFAULT_SURVEY;
ui.sort.value = DEFAULT_SORT;
markSortedColumn(currentSort());
ui.presetFilter.disabled = true; // until the library has loaded

ui.preset.addEventListener('change', applySelection);
ui.presetFilter.addEventListener('input', applyFilter);
// Enter in the filter box must not submit the form (Explore is for the coordinate inputs).
ui.presetFilter.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') event.preventDefault();
});
// Enter in any coordinate input submits the form; the disabled submit button blocks it while busy.
ui.form.addEventListener('submit', (event) => {
  event.preventDefault();
  explore();
});
for (const { key } of FIELDS) {
  ui[key].addEventListener('input', () => {
    ui[key].removeAttribute('aria-invalid');
    rememberCustom();
    syncMap();
  });
}
ui.sort.addEventListener('change', renderObjects);
ui.viewMap.addEventListener('click', () => setView('map'));
ui.viewImage.addEventListener('click', () => setView('image'));
ui.webb.addEventListener('change', () => {
  if (ui.webb.value) pickWebb(ui.webb.value);
});
ui.sourceWebb.addEventListener('click', () => showSource('webb'));
ui.sourceRubin.addEventListener('click', () => showSource('rubin'));
ui.sourceEht.addEventListener('click', () => showSource('eht'));
ui.sourceSurvey.addEventListener('click', () => showSource('survey'));
ui.sourcePhoto.addEventListener('click', () => showSource('photo'));
ui.picture.addEventListener('change', () => pickPicture(shown.active, ui.picture.value));
ui.marksToggle.addEventListener('click', () => {
  const show = ui.imagePanel.dataset.marks === 'off';
  setMarks(show);
  store(STORAGE_MARKS, show ? 'on' : 'off');
});
setMarks(readStored(STORAGE_MARKS) !== 'off');
ui.fullOpen.addEventListener('click', openFullView);
ui.image.addEventListener('click', openFullView);
ui.fullClose.addEventListener('click', () => ui.fullView.close());
// A click beside the picture (on the dark surround, not the picture or its caption) closes the view.
ui.fullView.addEventListener('click', (event) => {
  const beside = event.target === ui.fullView || event.target === ui.fullStage;
  if (beside || (event.target === ui.fullImage && !onPicture(ui.fullImage, event))) ui.fullView.close();
});
ui.fullView.addEventListener('close', () => {
  if (document.fullscreenElement === ui.fullStage) document.exitFullscreen?.().catch(() => {});
  ui.fullImage.removeAttribute('src');
  requestAnimationFrame(returnFocus);
});
// Leaving the browser's full screen (Esc) leaves the full view too, so one Esc is enough.
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) return;
  if (ui.fullView.open && ui.fullView.dataset.screen === 'full') ui.fullView.close();
  else if (!ui.fullView.open) returnFocus();
});

// After the full view closes, focus goes back to its button, not left in the closed view or on the page
// (leaving the screen's full screen drops it there).
function returnFocus() {
  const at = document.activeElement;
  if (ui.fullView.open || ui.fullOpen.disabled) return;
  if (!at || at === document.body || ui.fullView.contains(at)) ui.fullOpen.focus({ preventScroll: true });
}
setView(skymap ? 'map' : 'image');
placeLayout();
WIDE.addEventListener('change', placeLayout);
ui.layoutSide.addEventListener('click', () => chooseLayout('side-by-side'));
ui.layoutTabs.addEventListener('click', () => chooseLayout('tabs'));
// The map's controls above the map and the picture's buttons above the picture take the same height, so
// the two plates start level however the controls wrap.
new ResizeObserver(levelPlates).observe(ui.skymapTools);
new ResizeObserver(reshapePictures).observe(ui.imageFrame);

start();

// Load the library (and the telescope image lists, which only add to the page), then decide the initial
// state: URL hash → stored Custom set → the default preset.
async function start() {
  const pictureLoad = Promise.allSettled(TELESCOPES.map((t) => loadPictures(t).then((data) => {
    pictureData[t.kind] = data;
  }))).then(() => {
    const images = pictureImages();
    // Without the lists the page simply has no telescope layer; nothing else depends on it.
    if (!images.length) {
      ui.webb.closest('.webb-control').hidden = true;
      return;
    }
    renderPictureOptions();
    skymap?.setWebb(images);
    objects?.setImages(images);
  });
  try {
    library = await loadPresets();
    renderPresetOptions(library);
    ui.presetFilter.disabled = false;
  } catch (err) {
    // Never a built-in fallback list: the select keeps only Custom and the problem is shown.
    libraryProblem = err.message;
    setFormError('');
  }
  await pictureLoad;

  const link = readLink();
  if (link?.view) {
    applyLink(link.view);
    explore();
    return;
  }
  applyDefaultSelection();
  if (link?.problems) setFormError(link.problems.join(' '));
}

// ---- presets, Custom and the filter ----

function renderPresetOptions({ presets, categories }) {
  const groups = new Map(categories.map((category) => {
    const group = document.createElement('optgroup');
    group.label = category;
    return [category, group];
  }));
  for (const preset of presets) groups.get(preset.category).append(new Option(preset.label, preset.id));
  presetSearchText = new Map(presets.map((p) => [p.id, `${p.label}\n${p.main_id}`.toLowerCase()]));
  ui.preset.append(...groups.values());
  skymap?.setPresets(presets);
  objects?.setPresets(presets);
}

function applyDefaultSelection() {
  if (readStored(STORAGE_LAST) === CUSTOM && customSet) {
    ui.preset.value = CUSTOM;
  } else if (library.byId.has(DEFAULT_PRESET_ID)) {
    ui.preset.value = DEFAULT_PRESET_ID;
  } else {
    return;
  }
  applySelection();
}

// #preset change handler, also used on load. Idempotent: Playwright's select_option fires `change`
// even for the option already selected. Fills the inputs only; the survey is left alone.
// The map flies to a preset the user picks from the list, and jumps there otherwise.
function applySelection(event) {
  const value = ui.preset.value;
  if (value === CUSTOM) {
    if (customSet) fillInputs(customSet);
  } else {
    const preset = library.byId.get(value);
    if (!preset) return;
    fillInputs({ ra: String(preset.ra), dec: String(preset.dec), fov: String(preset.fov) });
  }
  store(STORAGE_LAST, value);
  syncMap({ animate: Boolean(event) });
}

// ---- telescope images (Webb, Rubin, Event Horizon Telescope) ----

// Every loaded telescope image, Webb first.
function pictureImages() {
  return TELESCOPES.flatMap((t) => pictureData[t.kind]?.images ?? []);
}

function telescopeOf(kind) {
  return TELESCOPES.find((t) => t.kind === kind);
}

function renderPictureOptions() {
  const groups = [];
  for (const t of TELESCOPES) {
    const data = pictureData[t.kind];
    if (!data) continue;
    const named = data.images.filter((im) => im.named);
    const unnamed = data.images.filter((im) => !im.named);
    for (const [list, how] of [[named, 'by object'], [unnamed, 'by position']]) {
      if (!list.length) continue;
      const group = document.createElement('optgroup');
      group.label = unnamed.length ? `${t.name} · ${how}` : t.label;
      for (const image of list) group.append(new Option(image.name, image.id));
      groups.push(group);
    }
  }
  ui.webb.append(...groups);
  ui.webb.options[0].textContent = `Go to a telescope image (${pictureImages().length})…`;
  ui.webb.disabled = false;
  syncWebb();
}

// A telescope image chosen in the list or on the map frames the field on it, as a Custom position.
function pickWebb(id, { fromMap = false } = {}) {
  const image = pictureImages().find((im) => im.id === id);
  if (!image) return;
  fillInputs({ ra: trimNumber(image.ra, 5), dec: trimNumber(image.dec, 5), fov: trimNumber(image.fov, 3) });
  rememberCustom();
  setFormError('');
  if (!fromMap) syncMap({ animate: true, fit: true }); // zoom to show the outline
  else syncWebb();
}

// The telescope image whose frame the form holds (selected in the list), or null.
function framedWebb(values) {
  if (!values) return null;
  return pictureImages().find((im) => Math.abs(im.ra - values.ra) < 1e-4 && Math.abs(im.dec - values.dec) < 1e-4
    && Math.abs(im.fov - values.fov) < 1e-4) ?? null;
}

// The telescope images in a field, per telescope: [{ t, found: [{ image, overlap }] }], in the order Explore
// shows them. Webb comes first, then Rubin, then the Event Horizon Telescope, unless the field is framed on an
// image picked in the list or on the map: that image's telescope comes first, and that image first within it.
function telescopeImages(values) {
  if (!values) return [];
  const framed = framedWebb(values);
  const all = TELESCOPES.map((t) => {
    const found = pictureData[t.kind] ? imagesInField(pictureData[t.kind].images, values) : [];
    if (framed && framed.telescope === t.kind) {
      const i = found.findIndex((f) => f.image === framed);
      if (i > 0) found.unshift(...found.splice(i, 1));
    }
    return { t, found };
  }).filter((x) => x.found.length);
  if (framed) all.sort((a, b) => (b.t.kind === framed.telescope) - (a.t.kind === framed.telescope));
  return all;
}

// Whether Explore shows a telescope image before the survey's: any that lies in the field, except a black hole's
// when the field is not centred on it. That one shows a point somewhere in the field, not the field.
function comesFirst(found, field) {
  const [first] = found;
  if (!first) return false;
  return first.t.kind !== 'eht' || separation(first.found[0].image.ra, first.found[0].image.dec, field.ra, field.dec) < 0.1 * field.fov;
}

// Keeps the image list and the hint under the form in step with the field the form describes.
function syncWebb(values = formValues()) {
  objects?.describeForm(values);
  if (!pictureImages().length) return;
  const framed = framedWebb(values);
  ui.webb.value = framed ? framed.id : '';
  const found = telescopeImages(values);
  if (!found.length) {
    ui.webbHint.hidden = true;
    return;
  }
  const [first] = found;
  const top = first.found[0].image;
  const count = (x) => x.found.reduce((n, f) => n + f.image.pictures.length, 0);
  const one = (t) => `${t.article ?? 'a'} ${t.name} image`;
  const what = (x) => (count(x) > 1 ? `${count(x)} ${x.t.name} images` : one(x.t));
  const n = count(first);
  const others = ' You can switch between them above the picture.';
  let text;
  if (!comesFirst(found, values)) {
    text = `${capitalise(what(first))} of ${top.name} ${n > 1 ? 'lie' : 'lies'} in this field. You can switch to ${n > 1 ? 'them' : 'it'} above the picture.`;
  } else if (found.length > 1) {
    text = `${capitalise(found.map(what).join(' and '))} lie in this field. Explore shows the ${first.t.name} image first.${n > 1 ? others : ''}`;
  } else if (first.found.length > 1) {
    text = `${n} ${first.t.name} images lie in this field. Explore shows ${top.named ? top.name : 'the nearest'} first.${others}`;
  } else if (n > 1) {
    text = `${n} ${first.t.name} images${top.named ? ` of ${top.name}` : ''} lie in this field.${others}`;
  } else {
    text = `${capitalise(one(first.t))} lies in this field${top.named ? `: ${top.name}` : ''}. Explore shows it first.`;
  }
  ui.webbHintText.textContent = text;
  ui.webbHint.dataset.telescope = first.t.kind;
  ui.webbHint.hidden = false;
}

function capitalise(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Typing in a coordinate input makes the current values the Custom set.
function rememberCustom() {
  ui.preset.value = CUSTOM;
  customSet = { ra: ui.ra.value, dec: ui.dec.value, fov: ui.fov.value };
  store(STORAGE_CUSTOM, JSON.stringify(customSet));
  store(STORAGE_LAST, CUSTOM);
}

function fillInputs({ ra, dec, fov }) {
  ui.ra.value = ra;
  ui.dec.value = dec;
  ui.fov.value = fov;
  for (const { key } of FIELDS) ui[key].removeAttribute('aria-invalid');
}

// Non-matching named options get both `hidden` and `disabled`; an optgroup left without a match is
// hidden. The Custom option and the current selection are never touched.
function applyFilter() {
  const query = ui.presetFilter.value.trim().toLowerCase();
  const matching = new Set();
  for (const group of ui.preset.querySelectorAll('optgroup')) {
    let matches = 0;
    for (const option of group.querySelectorAll('option')) {
      const match = !query || (presetSearchText.get(option.value) ?? '').includes(query);
      option.hidden = !match;
      option.disabled = !match;
      if (match) {
        matches += 1;
        matching.add(option.value);
      }
    }
    group.hidden = matches === 0;
  }
  skymap?.setFilter(query ? matching : null);
}

function readStoredCustom() {
  try {
    const set = JSON.parse(readStored(STORAGE_CUSTOM));
    if (set && FIELDS.every(({ key }) => typeof set[key] === 'string')) return { ra: set.ra, dec: set.dec, fov: set.fov };
  } catch {
    // not JSON: treat as nothing stored
  }
  return null;
}

// Storage can be unavailable (privacy settings); Custom is then simply not remembered across reloads.
function readStored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // see readStored
  }
}

// ---- shareable URL: #ra=<deg>&dec=<deg>&fov=<deg>&hips=<HiPS id>[&preset=<id>] ----

// Parsed once on load; the page does not listen to `hashchange`.
function readLink() {
  const raw = location.hash.slice(1);
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const values = Object.fromEntries(LINK_KEYS.map((key) => [key, (params.get(key) ?? '').trim()]));
  const missing = LINK_KEYS.filter((key) => !values[key]);
  if (missing.length) {
    return { problems: [`Link is incomplete: it needs ra, dec, fov and hips (missing ${missing.join(', ')}).`] };
  }
  const problems = FIELDS
    .filter((field) => Number.isNaN(parseField(field, values[field.key])))
    .map((field) => `Link has an invalid ${field.name}: ${values[field.key]} (${field.rule}).`);
  if (![...ui.survey.options].some((option) => option.value === values.hips)) {
    problems.push(`Link names a survey this page does not offer: ${values.hips}.`);
  }
  if (problems.length) return { problems };
  return { view: { ...values, preset: params.get('preset') } };
}

// Only `preset=<id>` selects a named preset; matching coordinates alone open as Custom, and a shared
// Custom view becomes the user's current Custom set.
function applyLink({ ra, dec, fov, hips, preset }) {
  fillInputs({ ra, dec, fov });
  ui.survey.value = hips;
  if (preset && library.byId.has(preset)) {
    ui.preset.value = preset;
    store(STORAGE_LAST, preset);
  } else {
    rememberCustom();
  }
  syncMap();
}

// replaceState, never `location.hash =` (that would fire hashchange and add history entries).
function writeLink({ ra, dec, fov, survey, target }) {
  const params = new URLSearchParams({ ra: String(ra), dec: String(dec), fov: String(fov), hips: survey.id });
  if (target) params.set('preset', target.id);
  history.replaceState(null, '', `#${params}`);
}

// ---- explore ----

async function explore() {
  if (busy) return;
  const { values, problems } = readForm();
  if (problems.length) {
    setFormError(problems.map((p) => p.message).join(' '));
    problems[0].input.focus();
    return;
  }
  setFormError('');
  setView('image');

  const survey = SURVEYS.find((s) => s.id === ui.survey.value) ?? { id: ui.survey.value, label: ui.survey.value };
  const view = { ...values, radius: values.fov / 2, survey, target: activeTarget(), body: objects?.inForm(values) ?? null };
  // Written as the requests go out, so a failing service still leaves a URL to retry.
  writeLink(view);

  setBusy(true);
  try {
    await Promise.allSettled([showImages(view), showObjects(view)]);
  } finally {
    setBusy(false);
  }
}

function readForm() {
  const values = {};
  const problems = [];
  for (const field of FIELDS) {
    const input = ui[field.key];
    const raw = input.value.trim();
    const value = parseField(field, raw);
    if (Number.isNaN(value)) {
      input.setAttribute('aria-invalid', 'true');
      problems.push({ input, message: `${field.rule} (got “${raw || 'nothing'}”).` });
    } else {
      input.removeAttribute('aria-invalid');
      values[field.key] = value;
    }
  }
  return { values, problems };
}

// The value in degrees, or NaN when the text is not a plain decimal inside the field's limits.
function parseField(field, raw) {
  const text = raw.trim().replace(/^−/, '-'); // accept a typographic minus sign
  const value = DECIMAL.test(text) ? Number(text) : NaN;
  return Number.isFinite(value) && field.valid(value) ? value : NaN;
}

function setFormError(message) {
  ui.formError.textContent = [libraryProblem, message].filter(Boolean).join(' ');
}

function setBusy(on) {
  busy = on;
  ui.explore.disabled = on;
  ui.explore.textContent = on ? 'Loading…' : 'Explore';
  skymap?.setBusy(on);
}

// The named preset selected at Explore time, or null for a Custom position.
function activeTarget() {
  const preset = library.byId.get(ui.preset.value);
  return preset ? { id: preset.id, label: preset.label, mainId: preset.main_id } : null;
}

// ---- sky map ----

// The map is an aid: if it cannot start (no canvas support), the page carries on without it.
function startSkyMap() {
  try {
    return createSkyMap({
      canvas: $('#skymap-canvas'),
      readout: $('#skymap-readout'),
      live: $('#skymap-live'),
      tip: $('#skymap-tip'),
      note: $('#skymap-note'),
      zoomIn: $('#skymap-zoom-in'),
      zoomOut: $('#skymap-zoom-out'),
      whole: $('#skymap-whole'),
      fov: $('#skymap-fov'),
      fovValue: $('#skymap-fov-value'),
      explore: $('#skymap-explore'),
    }, {
      onPick: pickFromMap,
      onPickPreset: pickPresetFromMap,
      onPickWebb: (id) => pickWebb(id, { fromMap: true }),
      onPickBody: (id) => objects?.pick(id),
      onExplore: () => explore(),
    });
  } catch {
    ui.viewMap.hidden = true;
    return null;
  }
}

// The solar system's objects and the stars with planets: legends, date and time, and the finder on the map.
function startObjects() {
  if (!skymap) {
    ui.skyTime.hidden = true;
    return null;
  }
  return createObjects({
    search: $('#object-search'),
    results: $('#object-results'),
    legend: $('#skymap-legend'),
    filter: $('#legend-filter'),
    filterText: $('#legend-filter-text'),
    filterList: $('#legend-filter-list'),
    filterClear: $('#legend-filter-clear'),
    filterMap: $('#legend-filter-map'),
    filterChip: $('#skymap-filter'),
    now: $('#time-now'),
    back: $('#time-back'),
    on: $('#time-on'),
    at: $('#time-at'),
    timeNote: $('#sky-time-note'),
    from: $('#sky-from'),
    up: $('#look-up'),
    hint: $('#body-hint'),
  }, skymap, {
    onPick: (values, { keepZoom }) => frameObject(values, { animate: true, refit: !keepZoom }),
    onMoved: (values) => frameObject(values),
    onPickPreset: (id) => {
      ui.preset.value = id;
      applySelection(true);
      setFormError('');
    },
    onPickImage: (id) => pickWebb(id),
    onTimeChanged: () => syncWebb(),
    isFramed: ({ ra, dec, fov }) => {
      const now = formValues();
      return Boolean(now) && Math.abs(now.ra - ra) < 2e-5 && Math.abs(now.dec - dec) < 2e-5 && Math.abs(now.fov - fov) < 1e-6;
    },
    mayFollow: () => !busy && !ui.form.contains(document.activeElement),
  });
}

// An object chosen on the map, in its legend or by name is framed as a Custom position.
function frameObject(values, motion) {
  fillInputs(values);
  rememberCustom();
  setFormError('');
  syncMap(motion);
}

// Which view the image panel shows: 'map' (pick a field) or 'image' (the cutout and its caption).
function setView(mode) {
  const sideBySide = layout === 'side-by-side';
  const view = sideBySide ? 'image' : mode;
  ui.imagePanel.dataset.view = view;
  ui.viewMap.setAttribute('aria-pressed', String(view === 'map'));
  ui.viewImage.setAttribute('aria-pressed', String(view === 'image'));
  ui.mapKey.hidden = layout === 'tabs' && view === 'image'; // the legend belongs to the map
  skymap?.setActive(sideBySide || view === 'map');
}

function chooseLayout(choice) {
  store(STORAGE_LAYOUT, choice);
  placeLayout();
  // The plate behind the tabs is as high as the window allows: bring all of it into view.
  if (layout !== 'tabs' || ui.imageFrame.getBoundingClientRect().bottom <= window.innerHeight) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  ui.imagePanel.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
}

// Where the map and its controls live. On a wide screen the viewer chooses: side by side, where the sky map
// has its own column and choosing a field and seeing it need no switching, or tabs, where the map and the
// picture take turns in one frame as wide as the page and nearly as high as the window. In both, the map's
// controls (field of view, Explore this field, the Webb list) are on top of it and its help and legend below.
// Narrower, the two share a square frame behind the same tabs, with everything below it. The elements move;
// nothing is rebuilt.
function placeLayout() {
  const wide = readStored(STORAGE_LAYOUT) === 'tabs' ? 'tabs' : 'side-by-side';
  const next = skymap && WIDE.matches ? wide : 'narrow';
  ui.layoutChoice.hidden = next === 'narrow';
  ui.layoutSide.setAttribute('aria-pressed', String(next === 'side-by-side'));
  ui.layoutTabs.setAttribute('aria-pressed', String(next === 'tabs'));
  if (next === layout) return;
  layout = next;
  const sideBySide = layout === 'side-by-side';
  const at = document.activeElement; // moving an element takes the focus off it
  if (layout === 'narrow') {
    for (const el of [ui.skymapHelp, ui.skyTime, ui.skymapLegend]) ui.skymapTools.insertBefore(el, ui.skymapLive);
    ui.imageFigure.insertBefore(ui.skymapTools, ui.caption);
    delete document.body.dataset.layout;
  } else {
    (sideBySide ? ui.mapFigure : ui.imageFigure).prepend(ui.skymapTools);
    ui.mapNotes.append(ui.skyTime, ui.skymapHelp);
    ui.mapKey.append(ui.skymapLegend);
    document.body.dataset.layout = layout;
  }
  if (layout === 'tabs') ui.imageFigure.insertBefore(ui.mapNotes, ui.caption);
  else ui.mapFigure.append(ui.mapNotes);
  (sideBySide ? ui.mapFrame : ui.imageFrame).append(ui.skymapBox);
  ui.mapPanel.hidden = !sideBySide;
  setView('map'); // on show, so that it can be measured
  levelPlates();
  skymap.fill(layout === 'tabs');
  if (shown) setView('image');
  if (at && at !== document.activeElement && at !== document.body) at.focus({ preventScroll: true });
}

// The map's controls and the picture's buttons take the same height, so the two plates are level side by
// side, and the frame stays put when the tabs are switched.
function levelPlates() {
  mapToolsHeight = ui.skymapTools.offsetHeight || mapToolsHeight;
  ui.imageTools.style.minHeight = layout === 'narrow' ? '' : `${mapToolsHeight}px`;
}

// The width of the pictures to ask for as a multiple of their height: 1, or behind the tabs of a wide screen
// whatever fills the frame there.
function pictureShape() {
  if (layout !== 'tabs') return 1;
  const style = getComputedStyle(ui.imageFrame);
  const width = ui.imageFrame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = ui.imageFrame.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return height > 0 ? Math.max(1, Math.min(WIDEST, width / height)) : 1;
}

// Survey cutouts are fetched at the size the picture is shown (CSS pixels): a square between 800 and 1600,
// or a wide one 800 or more high with no more pixels than the largest square. So the larger plates of wide
// screens are not an 800-pixel cutout stretched.
function surveySize(shape) {
  const shownPx = ui.imageFrame.getBoundingClientRect().width;
  if (shape === 1) {
    const side = Math.min(IMAGE_SIZE_MAX_PX, Math.max(IMAGE_SIZE_PX, Math.ceil(shownPx / 100) * 100));
    return { width: side, height: side };
  }
  const height = Math.min(IMAGE_SIZE_MAX_PX / Math.sqrt(shape), Math.max(IMAGE_SIZE_PX, shownPx / shape));
  return { width: Math.round(height * shape), height: Math.round(height) };
}

// Telescope pictures: about as many pixels whatever their shape.
function telescopeSize(shape) {
  const height = shape === 1 ? PICTURE_SIZE_PX : Math.round(PICTURE_SIZE_PX / Math.sqrt(shape) / 0.9);
  return { width: Math.round(height * shape), height };
}

// The pictures were cut to fill their frame. When its shape changes (the other layout, or a wide window made
// taller), the same field is fetched again in the new one; shapes already fetched are kept. The picture on
// show stays, whole, within the frame until then, and for good if CDS does not answer. Waits for the
// resizing to end, so as not to ask CDS at every step.
let reshaping = 0;
function reshapePictures() {
  clearTimeout(reshaping);
  if (!shown || sameShape(shown.shape, pictureShape())) return;
  reshaping = setTimeout(async () => {
    const old = shown;
    const shape = pictureShape();
    if (!old || sameShape(old.shape, shape)) return;
    let state = picturesByShape.find((s) => sameShape(s.shape, shape));
    if (!state) {
      state = findImages(old.view, shape);
      await loadImages(state);
    }
    if (shown !== old || !sameShape(shape, pictureShape())) return;
    const kind = state.sources[old.active] ? old.active : state.active;
    if (state.sources[kind].status !== 'ok') return;
    shown = state;
    ui.imagePanel.removeAttribute('aria-busy');
    showSource(kind);
  }, layout === shown.layout ? 600 : 0);
}

function sameShape(a, b) {
  return Math.abs(a / b - 1) < 0.03;
}

// Form → map (and the Webb list and hint). Moves the map only when all three values are valid; never
// writes to the coordinate inputs.
function syncMap({ animate = false, fit = false, refit = false } = {}) {
  const values = formValues();
  syncWebb(values);
  if (!skymap || !values) return;
  const presetId = ui.preset.value === CUSTOM ? null : ui.preset.value;
  const bodyId = presetId ? null : objects?.inForm(values)?.id ?? null;
  skymap.setTarget({ ...values, presetId, webbId: framedWebb(values)?.id ?? null, bodyId }, { animate, fit, refit });
}

// The form's three values in degrees, or null while any of them is not valid.
function formValues() {
  const values = {};
  for (const field of FIELDS) {
    const value = parseField(field, ui[field.key].value);
    if (Number.isNaN(value)) return null;
    values[field.key] = value;
  }
  return values;
}

// Map → form: a field chosen on the map becomes the Custom position, as if it had been typed.
function pickFromMap({ ra, dec, fov }) {
  let raText = trimNumber(ra, 5);
  if (Number(raText) >= 360) raText = '0';
  fillInputs({ ra: raText, dec: trimNumber(dec, 5), fov: trimNumber(fov, 3) });
  rememberCustom();
  setFormError('');
  syncWebb();
}

// Map → form: a preset chosen by its symbol is selected in the list, as if picked there.
function pickPresetFromMap(id) {
  if (!library.byId.has(id)) return;
  ui.preset.value = id;
  applySelection();
  setFormError('');
}

// ---- image panel ----

// Every Explore fetches the survey cutout of the field. When a Webb or Rubin image lies in the field it is
// fetched too, framed on that image, and shown first (Webb before Rubin); the switch above the frame flips
// between them.
async function showImages(view) {
  for (const url of imageUrls) URL.revokeObjectURL(url);
  imageUrls = [];
  picturesByShape = [];
  const state = findImages(view, pictureShape());
  shown = state;
  ui.sourceSurvey.textContent = view.survey.label;
  ui.imagePanel.setAttribute('aria-busy', 'true');
  showSource(state.active);
  await loadImages(state);
  if (shown === state) ui.imagePanel.removeAttribute('aria-busy');
}

// The pictures there are of a field, `shape` times as wide as high, before any is fetched. In each source,
// `view` is the cutout's own frame: its `fov` is across the width, while the field chosen is up the height.
function findImages(view, shape) {
  const across = { ...view, fov: widened(view.fov, shape) };
  const sources = { survey: { kind: 'survey', status: 'loading', view: across, size: surveySize(shape) } };
  const found = telescopeImages(view);
  for (const x of found) {
    const { image } = x.found[0];
    sources[x.t.kind] = pictureSource(view, shape, x, { image, picture: choosePicture(image, view) });
  }
  // A photograph of the object itself, if the field is framed on one that has been photographed.
  const about = view.body ? objects.pictureOf(view.body) : null;
  if (about?.photo) sources.photo = { kind: 'photo', status: 'ok', url: about.photo.url, photo: about.photo, body: view.body, about, view };
  // A telescope image the field happens to take in comes first, but not when the field was put around
  // something passing in front of it.
  const passing = Boolean(view.body) && view.body.layer !== 'exo';
  const active = sources.photo ? 'photo' : !passing && comesFirst(found, view) ? found[0].t.kind : 'survey';
  const note = about && !about.photo ? skyBehind(view.body, about) : '';
  return { view, shape, layout, sources, active, notice: '', note };
}

// One telescope's picture in a field. `choices` are all it has there ({ image, picture }), the best place first;
// `best` is the one to show unless the viewer picked another (view.picked), which is then shown whole.
function pictureSource(view, shape, { t, found }, best) {
  const choices = found.flatMap(({ image }) => image.pictures.map((picture) => ({ image, picture })));
  const picked = choices.find((c) => c.picture.image === view.picked?.[t.kind]);
  const { image, picture } = picked ?? best;
  if (picture.file) return { kind: t.kind, telescope: t, status: 'ok', url: picture.file, image, picture, choices, found, view };
  const frame = { ...view, ...pictureFrame(picture, picked ? { ...view, fov: Infinity } : view, shape) };
  return { kind: t.kind, telescope: t, status: 'loading', image, picture, choices, found, view: frame, size: telescopeSize(shape) };
}

// Another of the telescope's pictures in this field, chosen in the menu above the picture. Pictures already
// fetched are kept until the next Explore.
function pickPicture(kind, id) {
  const state = shown;
  const now = state?.sources[kind];
  if (!now?.choices || now.picture.image === id) return;
  state.view.picked = { ...state.view.picked, [kind]: id };
  picturesByShape = []; // these hold the picture shown until now, cut to other shapes
  state.fetched ??= new Map();
  if (now.status === 'ok') state.fetched.set(now.picture.image, now);
  const source = state.fetched.get(id)
    ?? pictureSource(state.view, state.shape, { t: now.telescope, found: now.found }, now.choices[0]);
  state.sources[kind] = source;
  state.notice = '';
  if (source.status !== 'ok') loadPictureImage(state, kind);
  showSource(kind);
}

async function loadImages(state) {
  const loads = [loadSurvey(state)];
  for (const t of TELESCOPES) if (state.sources[t.kind]?.status === 'loading') loads.push(loadPictureImage(state, t.kind));
  await Promise.allSettled(loads);
  const complete = Object.values(state.sources).every((source) => source.status === 'ok');
  if (complete && state.view === shown?.view) picturesByShape.push(state);
}

// Said under the survey picture when the field is framed on something it cannot show.
function skyBehind(body, about) {
  if (about.below) return `${about.name[0].toUpperCase()}${about.name.slice(1)} was below the horizon at ${about.from} when you pressed Explore. This is the sky in its direction, on the far side of the Earth. The survey took this picture years ago.`;
  if (body.layer === 'sats') return `The sky behind ${about.name}, as seen from ${about.from}, at the moment you pressed Explore. It moves on within seconds, and the survey took this picture years ago.`;
  if (body.layer === 'exo') return `The sky around ${body.name}. Its planets are too faint and too close to it to be seen in a picture like this.`;
  return `The sky where ${body.name} was when you pressed Explore. The survey took this picture years ago, so ${body.name} is not in it.`;
}

async function loadSurvey(state) {
  const source = state.sources.survey;
  const { ra, dec, fov, survey } = source.view;
  try {
    const { blob, instead } = await getCutout({ hips: survey.id, ra, dec, fov, ...source.size });
    source.url = keepUrl(blob);
    source.instead = instead;
    source.status = 'ok';
  } catch (err) {
    source.status = 'error';
    source.error = pictureFailure(err);
  }
  if (shown === state && state.active === 'survey') showSource('survey');
}

// A telescope picture is cut from its HiPS with one request, framed (and turned square) on the picture,
// and cut to the picture's own corners in the browser. A cutout with (almost) no picture in it is not an
// error: the coverage map can list a spot hips2fits cannot draw, so that picture is withdrawn quietly and
// the survey shown with a note. A failed request is an error, reported with the service's words, and the
// survey picture is shown in its place.
async function loadPictureImage(state, kind) {
  const source = state.sources[kind];
  const t = source.telescope;
  try {
    // Images CDS has no HiPS of are drawn from this site's own tiles; the rest are cut by hips2fits.
    const { blob, instead } = source.picture.tiles
      ? { blob: await drawFromTiles(source.picture.tiles, source.view, source.size), instead: '' }
      : await fetchPicture(t, source.view, source.size);
    source.instead = instead;
    const result = blob ? await maskPicture(blob, source.picture, source.view) : { share: 0 };
    if (result.share < MIN_PICTURE_SHARE) {
      source.status = 'empty';
    } else {
      source.url = keepUrl(result.blob);
      source.status = 'ok';
    }
  } catch (err) {
    source.status = 'error';
    source.error = source.picture.tiles ? `${t.name} image error: ${err.message}` : pictureFailure(err, `the ${t.name} picture`);
  }
  if (state.sources[kind] !== source) return; // the viewer has picked another since
  // A state still loading in the background (see reshapePictures) only takes note of what to show.
  const show = (k) => {
    if (shown === state) showSource(k);
    else state.active = k;
  };
  if (source.status === 'empty') {
    delete state.sources[kind];
    const what = source.image.named ? source.image.name : `a ${t.name} image`;
    state.note = source.picture.tiles
      ? `No ${t.name} picture here: ${what} only touches the edge of this field.`
      : `No ${t.name} picture here: the CDS coverage map lists ${what} in this field, but hips2fits returned no picture for it.`;
    if (state.active === kind) show('survey');
    else if (shown === state) renderSourceSwitch(state);
    return;
  }
  if (source.status === 'error' && state.active === kind) {
    const instead = `Showing the ${state.view.survey.label} survey picture instead.`;
    state.notice = typeof source.error === 'string' ? `${source.error}. ${instead}`
      : { ...source.error, text: `${instead} ${source.error.text}` };
    show('survey');
  } else if (state.active === kind) show(kind);
  else if (shown === state) renderSourceSwitch(state);
}

// PNG, not JPEG: some pictures carry transparency, which hips2fits's JPEG flattens onto white.
function fetchPicture(telescope, { ra, dec, fov, rotation = 0 }, size) {
  return getCutout({ hips: telescope.hips, ra, dec, fov, rotation, ...size, format: 'png' });
}

function keepUrl(blob) {
  const url = URL.createObjectURL(blob);
  imageUrls.push(url);
  return url;
}

// Shows one of the current Explore's pictures ('webb', 'rubin', 'eht', 'photo' or 'survey') with its caption and marks.
function showSource(kind) {
  const state = shown;
  const source = state?.sources[kind];
  if (!source) return;
  state.active = kind;
  renderSourceSwitch(state);
  // A picture drawn here because hips2fits failed says so; it is there all the same, so in a calmer tone.
  if (state.notice || !source.instead) say(ui.imageError, state.notice);
  else {
    say(ui.imageError, {
      title: 'The picture service at CDS is not working properly, so this site drew the picture itself.',
      text: 'It shows the same sky, from CDS’s own survey tiles; only the contrast differs a little.',
      detail: `From CDS: ${source.instead}.`,
    }, 'note');
  }
  ui.caption.replaceChildren();
  ui.imagePanel.dataset.source = kind;
  clearImage();
  if (source.status === 'loading') {
    setImageStatus(source.telescope ? `Loading the ${source.telescope.name} image…` : `Loading ${source.view.survey.label} cutout…`);
    return;
  }
  if (source.status === 'error') {
    setImageStatus(typeof source.error === 'string' ? 'No image' : 'No picture from CDS');
    say(ui.imageError, source.error);
    return;
  }
  const { view } = source;
  const alt = source.photo ? `NASA photograph of ${photographed(source.body)}` : source.telescope ? pictureAltText(source) : altText(state.view);
  const own = source.photo || source.picture?.file; // a file of this site's, not a cutout of the sky
  displayImage(source.url, alt, own ? 'this site’s copy of the picture could not be loaded' : undefined).then(() => {
    if (shown !== state || state.active !== kind) return;
    setImageStatus('');
    ui.fullOpen.disabled = false;
    if (source.photo) {
      renderPhotoCaption(source); // no scale, crosshair or compass: it is not a map of the sky
      return;
    }
    if (source.picture?.file) {
      renderFileCaption(source); // nor is this
      return;
    }
    const scale = scaleFor(view.fov, source.size);
    showOverlay(scale, view.rotation ?? 0, source.size);
    if (source.telescope) renderPictureCaption(source, scale);
    else renderCaption(source, scale, state);
  }, (err) => {
    if (shown !== state || state.active !== kind) return;
    clearImage();
    setImageStatus('No image');
    say(ui.imageError, `Image error: ${err.message}`);
  });
}

// The switch appears only when the Explore found a telescope image; a failed one stays selectable, so its
// error can be read again.
function renderSourceSwitch(state) {
  ui.imageSources.hidden = !state.sources.photo && !TELESCOPES.some((t) => state.sources[t.kind]);
  ui.sourcePhoto.hidden = !state.sources.photo;
  ui.sourcePhoto.setAttribute('aria-pressed', String(state.active === 'photo'));
  for (const [button, kind] of [[ui.sourceWebb, 'webb'], [ui.sourceRubin, 'rubin'], [ui.sourceEht, 'eht']]) {
    button.hidden = !state.sources[kind];
    button.setAttribute('aria-pressed', String(state.active === kind));
  }
  ui.sourceSurvey.setAttribute('aria-pressed', String(state.active === 'survey'));
  renderPictureChoice(state.sources[state.active]);
}

// The menu of the telescope's pictures in this field, by place when they show more than one. It appears
// when there is a choice.
function renderPictureChoice(source) {
  const choices = source?.choices ?? [];
  ui.pictureChoice.hidden = choices.length < 2;
  if (choices.length < 2 || ui.picture.dataset.of === choices.map((c) => c.picture.image).join()) {
    if (source?.picture) ui.picture.value = source.picture.image;
    return;
  }
  ui.picture.dataset.of = choices.map((c) => c.picture.image).join();
  const several = source.found.length > 1;
  const grouped = (label, pictures, option) => {
    const group = document.createElement('optgroup');
    group.label = label;
    group.append(...pictures.map(option));
    return group;
  };
  ui.picture.replaceChildren(...source.found.flatMap(({ image }) => {
    // The Event Horizon Telescope's by what they are, so that a simulation is never taken for a picture.
    if (source.telescope.kind === 'eht') {
      return Object.entries(PICTURE_KINDS).filter(([kind]) => image.pictures.some((p) => p.kind === kind))
        .map(([kind, { group }]) => grouped(several ? `${image.name}: ${group.toLowerCase()}` : group,
          image.pictures.filter((p) => p.kind === kind), (p) => new Option(p.label, p.image)));
    }
    const option = (p) => new Option([p.label, monthOf(p.published)].filter(Boolean).join(', ') || p.image, p.image);
    return several ? grouped(image.name, image.pictures, option) : image.pictures.map(option);
  }));
  ui.picture.value = source.picture.image;
}

// '2026-08' → 'August 2026'
function monthOf(published) {
  const [year, month] = published.split('-').map(Number);
  return month ? new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
}

function displayImage(src, alt, failure = 'hips2fits returned an image the browser could not decode') {
  const img = ui.image;
  return new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error(failure));
    img.alt = alt;
    img.src = src;
  }).then(() => {
    img.hidden = false;
  });
}

// Blob URLs are kept for the switch and revoked when the next Explore starts (see showImages).
function clearImage() {
  const img = ui.image;
  img.onload = null;
  img.onerror = null;
  img.hidden = true;
  img.removeAttribute('src');
  ui.overlay.hidden = true;
  ui.fullOpen.disabled = true;
}

// ---- full view: the picture shown, alone, filling the window (and the screen where the browser allows) ----

function openFullView() {
  if (ui.image.hidden || !ui.image.getAttribute('src') || ui.fullView.open) return;
  ui.fullImage.src = ui.image.src;
  ui.fullImage.alt = ui.image.alt;
  ui.fullTitle.textContent = ui.caption.querySelector('.caption-target')?.textContent ?? '';
  ui.fullCredit.textContent = ui.caption.querySelector('.caption-credit')?.textContent ?? '';
  ui.fullView.showModal();
  delete ui.fullView.dataset.screen;
  // Real full screen where the browser offers it for an element (not on iPhone); the window otherwise.
  // Browsers refuse full screen for a <dialog> itself, so the stage inside it goes full screen.
  ui.fullStage.requestFullscreen?.().then(() => {
    if (ui.fullView.open) ui.fullView.dataset.screen = 'full';
    else document.exitFullscreen?.().catch(() => {});
  }, () => {});
}

// Whether a click falls on the picture itself, not on the letterbox around it (object-fit: contain).
function onPicture(img, event) {
  const box = img.getBoundingClientRect();
  const scale = Math.min(box.width / (img.naturalWidth || 1), box.height / (img.naturalHeight || 1));
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  const x = event.clientX - box.left - (box.width - w) / 2;
  const y = event.clientY - box.top - (box.height - h) / 2;
  return x >= 0 && y >= 0 && x <= w && y <= h;
}

function setImageStatus(text) {
  ui.imageStatus.textContent = text;
  ui.imageStatus.hidden = !text;
}

function altText({ ra, dec, fov, survey, target }) {
  const where = target ? `${target.label}, centred on` : 'Custom position, centred on';
  return `${survey.label} survey image: ${where} RA ${deg(ra, 4)}°, Dec ${signedDeg(dec, 4)}°, ${fov}° field of view`;
}

function pictureAltText({ telescope, image, picture, view }) {
  const what = image.named ? image.name : 'an unnamed field';
  if (picture.file) return `${PICTURE_KINDS[picture.kind].alt} ${what} (${picture.label})`;
  return `${telescope.fullName} image of ${what}${picture.label ? ` (${picture.label})` : ''}, centred on RA ${deg(view.ra, 4)}°, Dec ${signedDeg(view.dec, 4)}°, `
    + `${view.fov}° field of view`;
}

function scaleFor(fovDeg, { width, height }) {
  const fovArcsec = fovDeg * 3600; // across the width; the bar is at most a quarter of the height
  const length = SCALE_STEPS_ARCSEC.findLast((step) => step <= (fovArcsec * height) / width / 4) ?? SCALE_STEPS_ARCSEC[0];
  let label = `${length}″`;
  if (length >= 3600) label = `${length / 3600}°`;
  else if (length >= 60) label = `${length / 60}′`;
  return { fraction: length / fovArcsec, label };
}

// Marks over the image: centre reticle, scale bar and the N/E arrows (hips2fits draws north up, east left;
// a picture turned anticlockwise by `rotation` degrees turns the arrows with it).
// The crosshair, scale bar, compass and the frame's graduations can be hidden to see the picture alone.
function setMarks(show) {
  ui.imagePanel.dataset.marks = show ? 'on' : 'off';
  ui.marksToggleLabel.textContent = show ? 'Hide marks' : 'Show marks';
}

function showOverlay({ fraction, label }, rotation, { width, height }) {
  ui.overlay.style.setProperty('--shape', String(width / height)); // the marks keep to the picture
  ui.scaleBar.style.width = `${(fraction * 100).toFixed(3)}%`;
  ui.scaleLabel.textContent = label;
  ui.compass.style.transform = rotation ? `rotate(${-rotation}deg)` : '';
  ui.overlay.hidden = false;
}

function orientation(rotation, scale) {
  if (!rotation) return `North is up, east is left. The scale bar is ${scale.label} long.`;
  const turn = `${Math.abs(rotation).toFixed(1)}° ${rotation > 0 ? 'anticlockwise' : 'clockwise'}`;
  return `Turned ${turn} from north-up so the picture sits square; the arrows show north and east. `
    + `The scale bar is ${scale.label} long.`;
}

// "FoV 1.5° · 800 × 800 px, TAN", or both ways for a wide picture; `up` is its height in degrees when known.
function extent(across, { width, height }, up = widened(across, height / width)) {
  const sides = width === height ? `${across}°` : `${Number(across.toPrecision(3))}° × ${Number(up.toPrecision(3))}°`;
  return `FoV ${sides} · ${width} × ${height} px, TAN`;
}

function renderPictureCaption({ telescope, image, picture, view, size, instead }, scale) {
  const { ra, dec, fov, target, rotation = 0 } = view;
  // First what tells this picture from the others here (ESA/Webb's title, the instruments, when it was released)
  // and what it shows; then where it came from.
  const about = [picture.label, picture.published && `released ${monthOf(picture.published)}`].filter(Boolean).join(', ');
  const titleLine = picture.title ? line('caption-view', `“${picture.title}”${about ? ` · ${about}` : ''}`) : null;
  // Where the pixels come from: the CDS HiPS (cut by hips2fits), or this site's own tiles of the image.
  const sourceLine = line('caption-survey', picture.tiles
    ? `${telescope.name} · this site's copy of ${telescope.pageName}'s ${picture.tiles.source}, reprojected in your browser `
    : `${telescope.hipsLabel} `);
  const sourceId = document.createElement('code');
  sourceId.textContent = picture.tiles ? picture.tiles.path : telescope.hips;
  sourceLine.append(sourceId);
  // The preset whose field the image lies in, when the field is a preset's (a Custom field is the image's own).
  const fieldLine = target ? line('caption-field', `In the field of ${target.label} · `) : null;
  if (target) {
    const mainId = document.createElement('code');
    mainId.className = 'simbad-id';
    mainId.textContent = target.mainId;
    fieldLine.append(mainId);
  }
  ui.caption.replaceChildren(...[
    line('caption-target', image.name),
    titleLine,
    picture.note ? line('caption-about', picture.note) : null,
    picture.drawnOn ? line('caption-note', picture.drawnOn) : null,
    telescope.look ? line('caption-look', telescope.look) : null,
    fieldLine,
    sourceLine,
    line('caption-coords',
      `Centre RA ${deg(ra, 6)}°, Dec ${signedDeg(dec, 6)}° (ICRS) · ${extent(fov, size)}`),
    line('caption-orient', orientation(rotation, scale)),
    pictureCreditLine(telescope, picture, instead),
  ].filter(Boolean));
}

// The body in the photograph: the object itself, or the world a lander or orbiter is at.
function photographed(body) {
  const world = body.at ?? body;
  return world.id === 'moon' || world.id === 'sun' ? `the ${world.name}` : world.name;
}

function renderPhotoCaption({ body, photo, about, view }) {
  const credit = line('caption-credit', '');
  const link = document.createElement('a');
  link.href = `https://images.nasa.gov/details/${photo.nasa}`;
  link.rel = 'noopener';
  link.textContent = photo.nasa;
  credit.append('Image ', link, `: ${photo.credit}`);
  ui.caption.replaceChildren(
    line('caption-target', body.name),
    line('caption-field', about.facts),
    line('caption-survey', `A NASA photograph of ${photographed(body)}, not a view of it ${about.when}.`),
    line('caption-coords', `On the sky at RA ${deg(view.ra, 5)}°, Dec ${signedDeg(view.dec, 5)}° (ICRS), as seen from ${about.from}${about.below ? ', through the Earth: it is below the horizon' : ''}`),
    credit,
  );
}

// A picture of the Event Horizon Telescope's: first what kind of picture it is, then what it shows.
function renderFileCaption({ telescope, image, picture, view }) {
  const { plain, says } = PICTURE_KINDS[picture.kind];
  const credit = line('caption-credit', '');
  const link = document.createElement('a');
  link.href = telescope.page(picture);
  link.rel = 'noopener';
  link.textContent = picture.title ? `“${picture.title}”` : picture.credit;
  credit.append('Original: ', link, `${picture.title ? `, ${picture.credit}` : ''} (CC BY 4.0). Cropped and resized here.`);
  ui.caption.replaceChildren(
    line('caption-target', image.name),
    line('caption-view', `${picture.label} · published ${monthOf(picture.published)}`),
    line(plain ? 'caption-survey' : 'caption-note', says),
    line('caption-about', picture.note),
    line('caption-coords', `On the sky at RA ${deg(image.ra, 5)}°, Dec ${signedDeg(image.dec, 5)}° (ICRS), a point far too small to see in this ${view.fov}° field`),
    credit,
  );
}

// "Image weic2219a: NASA, … (CC BY 4.0)." with the ID linked to the original's own page (ESA/Webb, NOIRLab).
function pictureCreditLine(telescope, picture, instead) {
  const credit = line('caption-credit', '');
  const link = document.createElement('a');
  link.href = telescope.page(picture);
  link.rel = 'noopener';
  link.textContent = picture.image;
  const via = telescope.kind === 'webb' && !/ESA\/Webb/.test(picture.credit) ? ', via ESA/Webb' : '';
  credit.append('Image ', link, `: ${picture.credit.replace(/\.$/, '')}${via} (CC BY 4.0).`);
  if (!picture.tiles) {
    // From the CDS HiPS: hips2fits cut it, or this browser did when hips2fits failed.
    const taken = instead ? telescope.taken.replace('reprojected by hips2fits', 'reprojected in your browser') : telescope.taken;
    credit.append(` ${taken} ${instead ? TILES_CREDIT : HIPS2FITS_CREDIT}`);
  }
  return credit;
}

function renderCaption({ view, size, instead }, scale, { note, view: field }) {
  const { ra, dec, fov, survey, target } = view;
  const targetLine = line('caption-target', target ? `${target.label} · ` : 'Custom position');
  if (target) {
    const mainId = document.createElement('code');
    mainId.className = 'simbad-id';
    mainId.textContent = target.mainId; // verbatim, runs of spaces included ("M  31")
    targetLine.append(mainId);
  }
  const surveyLine = line('caption-survey', `${survey.label} `);
  const hipsId = document.createElement('code');
  hipsId.textContent = survey.id;
  surveyLine.append(hipsId);
  ui.caption.replaceChildren(
    targetLine,
    surveyLine,
    line('caption-coords',
      `Centre RA ${deg(ra, 6)}°, Dec ${signedDeg(dec, 6)}° (ICRS) · ${extent(fov, size, field.fov)}`),
    line('caption-orient', `North is up, east is left. The scale bar is ${scale.label} long.`),
    line('caption-credit', instead ? TILES_CREDIT : HIPS2FITS_CREDIT),
  );
  if (note) ui.caption.prepend(line('caption-note', note));
}

function line(className, text) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

// ---- catalogue panel ----

// Only the table needs SIMBAD.
function catalogueError(err) {
  if (!isOutage(err)) return `Catalogue error: ${err?.message ?? err}`;
  if (navigator.onLine === false) return OFFLINE;
  return {
    title: 'SIMBAD is down at CDS. This site is working normally.',
    text: 'SIMBAD is the CDS catalogue that the object table comes from, so there is no table for now. The pictures do '
      + 'not depend on it. Explore again later to retry.',
    detail: `From CDS: ${err.message}.`,
  };
}

// ---- failures that are not this site's ----

const OFFLINE = {
  title: 'This device is offline.',
  text: 'The pictures and the object table come from CDS over the internet. Explore again once you are connected.',
};

// CDS not answering, timing out or failing on its side is an outage there, and says so plainly. A request it
// refuses (HTTP 400, with its reason) is not: that stays a plain error.
function isOutage(err) {
  return err?.kind === 'network' || err?.kind === 'timeout'
    || (err?.kind === 'http' && (err.status === 404 || err.status === 429 || err.status >= 500));
}

function pictureFailure(err, what = 'pictures') {
  if (!isOutage(err)) return `Image error: ${err.message}`;
  if (navigator.onLine === false) return OFFLINE;
  return {
    title: `CDS is not sending ${what} right now. This site is working normally.`,
    text: 'The sky pictures come from CDS, the astronomical data centre in Strasbourg, and its image servers are not '
      + 'answering. Try again in a few minutes.',
    detail: `From CDS: ${err.message}.`,
  };
}

/** Writes a message into an alert: a plain sentence, or { title, text, detail } about CDS, with a link to its site. */
function say(alert, message, tone = '') {
  alert.dataset.tone = tone;
  if (!message || typeof message === 'string') {
    alert.textContent = message;
    return;
  }
  const title = document.createElement('strong');
  title.textContent = message.title;
  alert.replaceChildren(title, ` ${message.text}`);
  if (!message.detail) return;
  const detail = line('alert-detail', `${message.detail} `);
  const link = document.createElement('a');
  link.href = 'https://cds.unistra.fr/';
  link.rel = 'noopener';
  link.textContent = 'News from CDS';
  detail.append(link);
  alert.append(' ', detail);
}

async function showObjects({ ra, dec, radius }) {
  ui.tablePanel.setAttribute('aria-busy', 'true');
  loadedObjects = [];
  renderObjects();
  clearCensus();
  ui.rowCount.textContent = '';
  say(ui.tableError, '');
  setTableStatus('Loading SIMBAD objects and field census…');

  const cone = { ra, dec, radiusDeg: radius };
  // allSettled, not all: a failed census must not throw away 200 good rows.
  const [rows, census] = await Promise.allSettled([coneSearch({ ...cone, limit: TABLE_LIMIT }), fieldCensus(cone)]);
  ui.tablePanel.removeAttribute('aria-busy');

  if (rows.status === 'rejected') {
    // An upstream failure is an error, never the empty state.
    setTableStatus('');
    say(ui.tableError, catalogueError(rows.reason));
    return;
  }

  loadedObjects = rows.value;
  renderObjects();
  if (census.status === 'fulfilled') {
    renderCensus(census.value);
  } else {
    ui.tableError.textContent = `Catalogue error: the field census query failed: ${census.reason.message}`;
  }

  const within = `within ${trimNumber(radius)}°`;
  if (loadedObjects.length === 0) {
    setTableStatus('No catalogued objects in this field');
  } else {
    setTableStatus('');
    ui.rowCount.textContent = census.status === 'fulfilled'
      ? `Showing ${loadedObjects.length} of ${census.value.total.toLocaleString('en-US')} objects ${within}`
      : `Showing ${loadedObjects.length} objects ${within} (total unavailable)`;
  }
}

function currentSort() {
  return SORTS[ui.sort.value] ?? SORTS[DEFAULT_SORT];
}

// Render the loaded rows in the order #sort asks for (also the #sort change handler).
function renderObjects() {
  const sort = currentSort();
  markSortedColumn(sort);
  const fragment = document.createDocumentFragment();
  for (const object of sort.order(loadedObjects)) fragment.append(objectRow(object));
  ui.tbody.replaceChildren(fragment);
}

function markSortedColumn(sort) {
  for (const { header } of Object.values(SORTS)) ui[header].removeAttribute('aria-sort');
  ui[sort.header].setAttribute('aria-sort', sort.direction);
}

// Numeric, never on the formatted text. Array#sort is stable, so equal separations keep Refs order.
function bySeparation(a, b) {
  return (a.sepDeg ?? Infinity) - (b.sepDeg ?? Infinity);
}

function objectRow(object) {
  const tr = document.createElement('tr');

  const idCell = document.createElement('td');
  idCell.className = 'col-id';
  const link = document.createElement('a');
  link.href = SIMBAD_OBJECT_PAGE + encodeURIComponent(object.mainId);
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = object.mainId; // verbatim: SIMBAD ids keep runs of spaces ("M  31")
  idCell.append(link);

  const typeCell = cell(object.otypeDesc ?? object.otype ?? '—', 'col-type');
  if (object.otype) typeCell.title = object.otype;

  tr.append(
    idCell,
    typeCell,
    cell(object.nbref == null ? '—' : object.nbref.toLocaleString('en-US'), 'num'),
    cell(object.ra == null ? '—' : deg(object.ra, 5), 'num col-coord'),
    cell(object.dec == null ? '—' : signedDeg(object.dec, 5), 'num col-coord'),
    cell(object.sepDeg == null ? '—' : (object.sepDeg * 60).toFixed(2), 'num'),
  );
  return tr;
}

function cell(text, className) {
  const td = document.createElement('td');
  td.className = className;
  td.textContent = text;
  return td;
}

// Every group gets a [data-count] child (the gate and the total depend on all of them); only the
// top CENSUS_INLINE are visible, the rest are summarised by the "+ k more types" tail.
function renderCensus({ groups, total }) {
  const items = groups.map((group, i) => {
    const li = document.createElement('li');
    li.dataset.count = String(group.n);
    li.hidden = i >= CENSUS_INLINE;
    const type = document.createElement('span');
    type.className = 'census-type';
    type.textContent = group.otypeDesc ?? 'Unclassified';
    const count = document.createElement('span');
    count.className = 'census-count';
    count.textContent = group.n.toLocaleString('en-US');
    li.append(type, ' ', count);
    return li;
  });
  if (groups.length > CENSUS_INLINE) {
    const more = document.createElement('li');
    more.className = 'census-more';
    more.textContent = `+ ${groups.length - CENSUS_INLINE} more types`;
    items.push(more);
  }
  ui.census.dataset.total = String(total);
  ui.census.dataset.groups = String(groups.length);
  ui.census.replaceChildren(...items);
}

function clearCensus() {
  ui.census.replaceChildren();
  delete ui.census.dataset.total;
  delete ui.census.dataset.groups;
}

function setTableStatus(text) {
  ui.tableStatus.textContent = text;
  ui.tableStatus.hidden = !text;
}

// ---- formatting ----

function deg(value, digits) {
  return value.toFixed(digits);
}

function signedDeg(value, digits) {
  return `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(digits)}`;
}

function trimNumber(value, digits = 4) {
  return String(Number(value.toFixed(digits)));
}
