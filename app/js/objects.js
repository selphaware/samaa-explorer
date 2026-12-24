// The moving sky and what goes with it: the legends (one per kind of object, each with a switch), the date
// and time shown, the "Find an object" box on the map, and the sentence about the chosen object under the
// form. It positions nothing itself: solar.js says where things are, skymap.js draws them, and main.js
// owns the form (through the callbacks).
import {
  loadSolar, loadMoons, loadExoplanets, createSolarSky, toDegrees, separation, distanceText, lightText,
} from './solar.js';
import { drawCraft, drawSmall } from './skymap.js';

const PHOTOS = 'data/sky/photos.json';
const STORAGE_LAYERS = 'samaa.layers'; // the legends switched off, comma-separated
const TICK_MS = 10000; // how often "now" is brought up to date
const MAX_RESULTS = 8;
const MAX_LISTED = 80; // when a whole group is asked for from its legend

const CRAFT = {
  telescope: { many: 'Space telescopes', one: 'Space telescope' },
  explorer: { many: 'Visiting planets and asteroids', one: 'Planet and asteroid explorer' },
  leaving: { many: 'Leaving the solar system', one: 'Leaving the solar system' },
  sun: { many: 'Watching the Sun and solar wind', one: 'Sun and solar wind watcher' },
  adrift: { many: 'Spent rockets and lost craft', one: 'Adrift' },
};
const SMALL = {
  asteroid: { many: 'Asteroids', one: 'Asteroid' },
  comet: { many: 'Comets', one: 'Comet' },
  distant: { many: 'Distant icy worlds', one: 'Distant icy world' },
  interstellar: { many: 'Visitors from other stars', one: 'Visitor from another star' },
};
const COLOUR = { craft: '#ff9d7a', small: '#c6b18c', exo: '#a9e37c', moon: '#cfd6ea' };

// The field a pick frames, in degrees: enough for a planet's main moons.
const FIELD = {
  sun: 1, moon: 1, mars: 0.05, jupiter: 0.3, saturn: 0.15, uranus: 0.05, neptune: 0.05, pluto: 0.01,
};
const FIELD_BY_LAYER = { planets: 0.05, small: 0.5, craft: 0.5, exo: 0.1 };

/**
 * els: { search, results, legend, now, back, on, at, timeNote, hint }
 * callbacks:
 *   onPick({ ra, dec, fov }, { keepZoom })  an object was chosen: frame it (degrees, as text for the form)
 *   onMoved({ ra, dec, fov })    the framed object has moved on: follow it quietly
 *   onPickPreset(id), onPickImage(id)   a preset or telescope image was found by name
 *   onTimeChanged()              another moment is shown
 *   isFramed({ ra, dec, fov })   whether the form still holds these values
 *   mayFollow()                  whether the form may be changed now without the user asking
 */
export function createObjects(els, skymap, callbacks) {
  let sky = null; // createSolarSky(), once loaded
  let stars = []; // with planets
  let photos = {};
  let live = true;
  let shownAt = Date.now();
  let chosen = null; // { item, ra, dec, fov }: the object last picked and what the form was given for it
  let missing = ''; // why the object asked for cannot be shown
  let presets = [];
  let images = [];
  let index = null; // search entries, built when first needed
  let options = []; // entries now listed under the box
  let active = -1;

  const off = readLayers();
  for (const name of off) skymap?.setLayer(name, false);
  wireLegend();
  wireTime();
  wireSearch();
  const ready = load();

  return {
    ready,
    /** The object the form's values frame, or null. */
    inForm,
    /** The sentence about the framed object, in #body-hint. */
    describeForm(values) {
      const item = inForm(values);
      const text = missing || (item ? explain(item) : '');
      els.hint.textContent = text;
      els.hint.hidden = !text;
    },
    setPresets(list) {
      presets = list;
      index = null;
    },
    setImages(list) {
      images = list;
      index = null;
    },
    /** What the picture panel needs about an object: its photograph (or null) and a line of facts. */
    pictureOf(item) {
      const id = photoId(item);
      return { photo: id ? { ...photos[id], url: `img/bodies/${id}.jpg` } : null, facts: facts(item), when: whenText() };
    },
    pick(id) {
      const item = find(id);
      if (item) go(item);
    },
  };

  // ---- loading ----

  async function load() {
    const [solar, pictures] = await Promise.allSettled([loadSolar(), getPhotos()]);
    if (pictures.status === 'fulfilled') photos = pictures.value;
    if (solar.status === 'rejected') {
      problem('planets', `Positions of the planets could not be loaded: ${solar.reason.message}`);
      for (const layer of ['moons', 'small', 'craft']) section(layer).hidden = true;
      els.at.closest('.sky-time').hidden = true;
    } else {
      sky = createSolarSky(solar.value);
      els.at.min = localText(sky.from + 3600000);
      els.at.max = localText(sky.to - 3600000);
      moveTo(Date.now());
      skymap?.setBodies(sky.items, describe);
      renderLegends();
      setInterval(tick, TICK_MS);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    }
    // The moons and the stars with planets are larger files: the planets do not wait for them.
    await Promise.allSettled([
      sky && loadMoons().then((doc) => {
        sky.addMoons(doc);
        moveTo(shownAt);
        skymap?.setBodies(sky.items, describe);
        index = null;
        renderLegends();
      }).catch((err) => problem('moons', `The moons could not be loaded: ${err.message}`)),
      loadExoplanets().then((doc) => {
        stars = doc.stars;
        skymap?.setExo(stars);
        index = null;
        renderExoLegend(doc);
      }).catch((err) => problem('exo', `The stars with planets could not be loaded: ${err.message}`)),
    ]);
  }

  async function getPhotos() {
    const response = await fetch(PHOTOS);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function find(id) {
    return sky?.byId.get(id) ?? stars.find((s) => s.id === id) ?? null;
  }

  function photoId(item) {
    if (photos[item.id]) return item.id;
    return item.at && photos[item.at.id] ? item.at.id : null;
  }

  // ---- time ----

  function moveTo(ms) {
    shownAt = ms;
    sky.update(ms);
    skymap?.refresh();
    if (live || document.activeElement !== els.at) els.at.value = localText(ms);
    els.now.setAttribute('aria-pressed', String(live));
    const inside = ms >= sky.from && ms <= sky.to;
    els.timeNote.textContent = inside
      ? (live ? 'Moving live, in your local time.' : 'Your local time. The sky stays at this moment until you press Now.')
      : `JPL positions here run from ${dateText(sky.from)} to ${dateText(sky.to)}, so the planets and moons are hidden for this date.`;
    els.timeNote.dataset.outside = String(!inside);
  }

  function tick() {
    if (!live || !sky || document.hidden) return;
    moveTo(Date.now());
    follow();
  }

  // Keeps the framed object in the frame as it moves, once it has drifted by a hundredth of the field.
  function follow() {
    if (!chosen || chosen.item.layer === 'exo' || !callbacks.mayFollow()) return;
    const at = chosen.item.at ?? chosen.item;
    if (!at.shown) return;
    const { ra, dec } = toDegrees(at);
    const turn = Math.hypot((((ra - chosen.ra + 540) % 360) - 180) * Math.cos((dec * Math.PI) / 180), dec - chosen.dec);
    if (turn < chosen.fov / 100) return;
    if (!callbacks.isFramed(chosen)) return;
    callbacks.onMoved(frame(chosen.item, chosen.fov));
  }

  function wireTime() {
    const set = (ms, nowLive) => {
      if (!sky || !Number.isFinite(ms)) return;
      const framed = chosen && callbacks.isFramed(chosen) ? chosen.item : null;
      live = nowLive;
      moveTo(ms);
      if (framed && framed.layer !== 'exo') go(framed, { keepField: true });
      else callbacks.onTimeChanged();
    };
    els.now.addEventListener('click', () => set(Date.now(), true));
    els.back.addEventListener('click', () => set(shownAt - 86400000, false));
    els.on.addEventListener('click', () => set(shownAt + 86400000, false));
    els.at.addEventListener('change', () => {
      if (els.at.value) set(new Date(els.at.value).getTime(), false);
      else set(Date.now(), true);
    });
  }

  function whenText() {
    return live ? 'now' : `on ${dateText(shownAt)} at ${timeText(shownAt)}`;
  }

  // ---- choosing an object ----

  function go(item, { keepField = false } = {}) {
    missing = '';
    const at = item.at ?? item;
    if (item.layer !== 'exo' && !at.shown) {
      chosen = null;
      const until = item.until != null ? sky.from + item.until * 86400000 : null;
      missing = until && shownAt > until
        ? `${item.name}: JPL’s published positions end on ${dateText(until)}, so it cannot be placed ${live ? 'now' : 'on this date'}.`
        : `${item.name} has no position ${live ? 'now' : 'on this date'}.`;
      els.hint.textContent = missing;
      els.hint.hidden = false;
      return;
    }
    const field = keepField && chosen ? chosen.fov : fieldFor(item);
    if (off.has(item.layer)) setLayer(item.layer, true); // asked for by name: show its kind again
    callbacks.onPick(frame(item, field), { keepZoom: keepField });
  }

  function frame(item, fov) {
    const { ra, dec } = item.layer === 'exo' ? item : toDegrees(item.at ?? item);
    chosen = { item, ra: Number(ra.toFixed(5)) % 360, dec: Number(dec.toFixed(5)), fov };
    return { ra: String(chosen.ra), dec: String(chosen.dec), fov: String(fov) };
  }

  function fieldFor(item) {
    const at = item.at ?? item;
    if (at.layer === 'moons' && at.parent) {
      // Its planet comes into the frame too when it is near enough.
      const apart = separation(at, at.parent) * 2.4;
      return Number(Math.max(0.01, Math.min(apart > 1.5 ? 0.3 : 1.5, apart)).toPrecision(2));
    }
    return FIELD[at.id] ?? FIELD_BY_LAYER[at.layer] ?? 0.5;
  }

  function inForm(values) {
    if (!values || !chosen) return null;
    const same = Math.abs(values.ra - chosen.ra) < 2e-5 && Math.abs(values.dec - chosen.dec) < 2e-5
      && Math.abs(values.fov - chosen.fov) < 1e-6;
    return same ? chosen.item : null;
  }

  // ---- words ----

  function kindText(item) {
    if (item.layer === 'exo') return `${item.planets.length} known ${item.planets.length === 1 ? 'planet' : 'planets'}`;
    if (item.kind === 'surface') return `On ${item.at.name === 'Moon' ? 'the Moon' : item.at.name}`;
    if (item.kind === 'orbiter') return `Orbiting ${item.at.name === 'Moon' ? 'the Moon' : item.at.name}`;
    if (item.id === 'sun') return 'Our star';
    if (item.kind === 'moon') return `Moon of ${item.parent?.name ?? 'the Earth'}`;
    if (item.kind === 'planet') return 'Planet';
    if (item.kind === 'dwarf') return 'Dwarf planet';
    return (CRAFT[item.kind] ?? SMALL[item.kind])?.one ?? '';
  }

  function farText(item) {
    if (item.layer === 'exo') return item.ly == null ? '' : `${item.ly >= 100 ? Math.round(item.ly).toLocaleString('en-US') : item.ly.toFixed(1)} light-years away`;
    const at = item.at ?? item;
    return at.shown ? `${distanceText(at.dist)} away` : '';
  }

  function describe(item) {
    return [item.name, kindText(item), farText(item)].filter(Boolean).join(' · ');
  }

  function facts(item) {
    if (item.layer === 'exo') return `${kindText(item)}${item.ly == null ? '' : ` · ${farText(item)}`}`;
    const at = item.at ?? item;
    const parts = [kindText(item), farText(item), `its light takes ${lightText(at.dist)} to reach us`];
    if (at.radius && (at.radius / at.dist) * 206265 * 2 >= 0.1) {
      const arcsec = ((2 * at.radius) / at.dist) * 206265;
      parts.push(`${arcsec >= 60 ? `${(arcsec / 60).toFixed(1)}′` : `${arcsec.toFixed(1)}″`} across`);
    }
    return parts.join(' · ');
  }

  function explain(item) {
    if (item.layer === 'exo') {
      const n = item.planets.length;
      const names = n <= 8 ? ` (${item.planets.map((p) => p.name.replace(`${item.name} `, '')).join(', ')})` : '';
      return `${item.name} has ${n} known ${n === 1 ? 'planet' : 'planets'}${names}${item.ly == null ? '' : ` and is ${farText(item)}`}. `
        + 'A sky picture can show the star at best: its planets are too faint and too close to it.';
    }
    const at = item.at ?? item;
    const name = at.name === 'Moon' || at.name === 'Sun' ? `The ${at.name}` : at.name;
    const what = item.at ? `${item.name}, launched in ${item.launched}, is ${item.kind === 'surface' ? 'on' : 'in orbit around'} ${name.replace('The', 'the')}. ` : '';
    const who = item.kind === 'moon' && item.parent ? `${name}, a moon of ${item.parent.name},` : name;
    const place = `${who} is here ${whenText()}, ${distanceText(at.dist)} away.`;
    const parallax = at.id === 'moon' ? ' That is as seen from the centre of the Earth: from where you stand it can be up to 1° from here.' : '';
    const picture = photoId(item)
      ? ' Explore shows a NASA photo of it. The survey pictures were taken years ago, so it is not in them.'
      : ' The survey pictures were taken years ago, so they show only the sky behind it.';
    return what + place + parallax + picture;
  }

  // ---- legends ----

  function section(layer) {
    return els.legend.querySelector(`[data-layer="${layer}"]`);
  }

  function problem(layer, text) {
    const list = section(layer).querySelector('ul');
    const li = document.createElement('li');
    li.className = 'legend-problem';
    li.textContent = text;
    list.replaceChildren(li);
  }

  function wireLegend() {
    for (const input of els.legend.querySelectorAll('input[type="checkbox"]')) {
      const { layer } = input.closest('[data-layer]').dataset;
      input.checked = !off.has(layer);
      input.addEventListener('change', () => setLayer(layer, input.checked));
    }
    markOff();
  }

  function setLayer(layer, on) {
    if (on) off.delete(layer);
    else off.add(layer);
    section(layer).querySelector('input').checked = on;
    skymap?.setLayer(layer, on);
    markOff();
    try {
      localStorage.setItem(STORAGE_LAYERS, [...off].join(','));
    } catch {
      // not remembered; the switch still works
    }
  }

  function markOff() {
    for (const el of els.legend.querySelectorAll('[data-layer]')) el.dataset.off = String(off.has(el.dataset.layer));
  }

  function readLayers() {
    try {
      const known = new Set([...els.legend.querySelectorAll('[data-layer]')].map((el) => el.dataset.layer));
      return new Set((localStorage.getItem(STORAGE_LAYERS) ?? '').split(',').filter((name) => known.has(name)));
    } catch {
      return new Set();
    }
  }

  function renderLegends() {
    const of = (layer) => sky.items.filter((item) => item.layer === layer);
    const planets = of('planets');
    fill('planets', [
      ...planets.filter((p) => p.kind === 'planet').map((p) => entry(disc(p.colour, p.id === 'sun' ? 6 : 5, p.id === 'saturn'), p.name, '', () => go(p))),
      ...planets.filter((p) => p.kind === 'dwarf').map((p, i) => entry(disc(p.colour, 3.4), p.name, '', () => go(p), i ? '' : 'Dwarf planets')),
    ]);
    const moons = of('moons');
    const own = moons.find((m) => m.id === 'moon');
    const byPlanet = new Map();
    for (const m of moons) if (m.parent) byPlanet.set(m.parent, (byPlanet.get(m.parent) ?? 0) + 1);
    const main = [...byPlanet].filter(([p]) => p.kind === 'planet' || p.id === 'pluto');
    const rest = [...byPlanet].filter(([p]) => !(p.kind === 'planet' || p.id === 'pluto'));
    fill('moons', [
      ...(own ? [entry(disc(own.colour, 5), 'The Moon', '', () => go(own))] : []),
      ...main.map(([p, n]) => entry(disc(COLOUR.moon, 2.8), p.name, n, () => go(p))),
      ...(rest.length ? [entry(disc(COLOUR.moon, 2.8), 'Smaller worlds', rest.reduce((sum, [, n]) => sum + n, 0),
        () => listGroup((e) => rest.some(([p]) => e.item?.parent === p), 'Moons of smaller worlds'))] : []),
    ], moons.length);
    fillKinds('small', of('small'), SMALL, (c, kind) => drawSmall(c, kind, 0, 0, 4, -0.5), COLOUR.small);
    fillKinds('craft', of('craft'), CRAFT, (c, kind) => {
      c.fillStyle = 'transparent';
      drawCraft(c, kind, 0, 0, 4.6);
    }, COLOUR.craft);
  }

  function fillKinds(layer, items, kinds, draw, colour) {
    const rows = Object.entries(kinds).map(([kind, { many }]) => {
      const n = items.filter((item) => item.kind === kind && item.shown).length;
      return n ? entry(symbol((c) => draw(c, kind), colour), many, n, () => listGroup((e) => e.item?.layer === layer && e.item.kind === kind, many)) : null;
    }).filter(Boolean);
    const landed = items.filter((item) => item.at);
    if (landed.length) {
      rows.push(entry(symbol(() => {}, colour), 'On or orbiting another world', landed.length,
        () => listGroup((e) => Boolean(e.item?.at), 'On or orbiting another world')));
    }
    fill(layer, rows);
  }

  function renderExoLegend(doc) {
    const many = stars.filter((s) => s.kind === 'system').length;
    const ring = (double) => symbol((c) => {
      c.beginPath();
      c.arc(0, 0, 1.6, 0, 2 * Math.PI);
      c.fill();
      c.beginPath();
      c.arc(0, 0, 4, 0, 2 * Math.PI);
      if (double) {
        c.moveTo(6.4, 0);
        c.arc(0, 0, 6.4, 0, 2 * Math.PI);
      }
      c.lineWidth = 1;
      c.stroke();
    }, COLOUR.exo);
    const nearest = (kind) => () => listGroup((e) => e.item?.layer === 'exo' && e.item.kind === kind && e.item.ly != null,
      'Nearest first', (a, b) => a.item.ly - b.item.ly);
    fill('exo', [
      entry(ring(false), 'One known planet', stars.length - many, nearest('star')),
      entry(ring(true), 'Two or more', many, nearest('system')),
    ]);
    section('exo').querySelector('.legend-count').textContent = `${doc.planets.toLocaleString('en-US')} planets`;
  }

  function fill(layer, rows, total) {
    section(layer).querySelector('ul').replaceChildren(...rows);
    const count = section(layer).querySelector('.legend-count');
    if (count && total) count.textContent = total.toLocaleString('en-US');
  }

  function entry(picture, name, count, onClick, before = '') {
    const li = document.createElement('li');
    if (before) {
      const label = document.createElement('span');
      label.className = 'legend-sub';
      label.textContent = before;
      li.append(label);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.append(picture, name);
    if (count !== '') {
      const n = document.createElement('span');
      n.className = 'legend-n';
      n.textContent = Number(count).toLocaleString('en-US');
      button.append(' ', n);
    }
    button.addEventListener('click', onClick);
    li.append(button);
    return li;
  }

  // ---- finding an object by name ----

  function buildIndex() {
    const entries = [];
    const put = (name, more, detail, target, weight) => entries.push({
      name, detail, weight, ...target, keys: [name, ...more].filter(Boolean).map(plain),
    });
    for (const item of sky?.items ?? []) {
      const weight = item.layer === 'planets' ? 5 : item.radius && item.layer === 'moons' ? 4 : item.layer === 'craft' ? 3.5 : item.layer === 'small' ? 3 : 1;
      put(item.name, [item.also], kindText(item), { item }, weight);
    }
    for (const p of presets) put(p.label, [p.main_id], p.category, { preset: p.id }, 2.5);
    for (const im of images) if (im.named) put(im.name, [], im.telescope === 'webb' ? 'Webb image' : 'Rubin image', { image: im.id }, 2);
    for (const s of stars) put(s.name, s.planets.map((p) => p.name), [kindText(s), farText(s)].filter(Boolean).join(' · '), { item: s }, 1.5);
    return entries;
  }

  function search(text) {
    const q = plain(text);
    if (!q) return [];
    index ??= buildIndex();
    const found = [];
    for (const e of index) {
      let best = 0;
      e.keys.forEach((key, i) => {
        const at = key.indexOf(q);
        if (at < 0) return;
        const score = (key === q ? 30 : at === 0 ? 20 : key[at - 1] === ' ' ? 12 : 4) - (i ? 3 : 0);
        best = Math.max(best, score);
      });
      if (best) found.push([best + e.weight, e]);
    }
    return found.sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length).slice(0, MAX_RESULTS).map(([, e]) => e);
  }

  function listGroup(test, title, order = (a, b) => a.name.localeCompare(b.name)) {
    index ??= buildIndex();
    els.search.value = '';
    showResults(index.filter(test).sort(order).slice(0, MAX_LISTED), title);
    els.search.focus({ preventScroll: true });
    els.search.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function showResults(entries, title = '') {
    options = entries;
    active = -1;
    els.search.removeAttribute('aria-activedescendant');
    const rows = entries.map((e, i) => {
      const li = document.createElement('li');
      li.id = `object-option-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      const name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = e.name;
      const detail = document.createElement('span');
      detail.className = 'result-detail';
      detail.textContent = e.detail;
      li.append(name, detail);
      li.addEventListener('pointerdown', (ev) => ev.preventDefault()); // keep the focus, so blur does not close first
      li.addEventListener('click', () => choose(i));
      return li;
    });
    if (title || !entries.length) {
      const head = document.createElement('li');
      head.className = 'result-title';
      head.setAttribute('role', 'presentation');
      head.textContent = entries.length ? title : 'Nothing by that name';
      rows.unshift(head);
    }
    els.results.replaceChildren(...rows);
    els.results.scrollTop = 0;
    els.results.hidden = false;
    els.search.setAttribute('aria-expanded', 'true');
  }

  function hideResults() {
    options = [];
    active = -1;
    els.results.hidden = true;
    els.search.setAttribute('aria-expanded', 'false');
    els.search.removeAttribute('aria-activedescendant');
  }

  function choose(i) {
    const e = options[i];
    if (!e) return;
    hideResults();
    els.search.value = '';
    els.search.blur();
    if (e.item) go(e.item);
    else if (e.preset) callbacks.onPickPreset(e.preset);
    else callbacks.onPickImage(e.image);
  }

  function wireSearch() {
    els.search.addEventListener('input', () => {
      if (els.search.value.trim()) showResults(search(els.search.value));
      else hideResults();
    });
    els.search.addEventListener('blur', hideResults);
    els.search.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        if (!els.results.hidden) ev.preventDefault();
        hideResults();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        choose(active < 0 ? 0 : active);
      } else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && options.length) {
        ev.preventDefault();
        active = (active + (ev.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        const rows = els.results.querySelectorAll('[role="option"]');
        rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === active)));
        rows[active].scrollIntoView({ block: 'nearest' });
        els.search.setAttribute('aria-activedescendant', rows[active].id);
      }
    });
  }
}

// ---- small helpers ----

// Letters and digits only, lower case, accents and ʻokina dropped: what a name is compared by.
function plain(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f\u02bb\u2018\u2019']/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();
}

// The map's own symbol, on a small canvas for the legend.
function symbol(draw, colour) {
  const c = document.createElement('canvas');
  c.width = 44;
  c.height = 32;
  c.className = 'legend-symbol';
  c.setAttribute('aria-hidden', 'true');
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.scale(2, 2);
    ctx.translate(11, 8);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    draw(ctx);
  }
  return c;
}

function disc(colour, r, ringed = false) {
  return symbol((c) => {
    if (ringed) {
      c.beginPath();
      c.ellipse(0, 0, r * 1.95, r * 0.6, -0.25, 0, 2 * Math.PI);
      c.stroke();
    }
    c.beginPath();
    c.arc(0, 0, ringed ? r * 0.85 : r, 0, 2 * Math.PI);
    c.fill();
  }, colour);
}

function localText(ms) {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function dateText(ms) {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function timeText(ms) {
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
