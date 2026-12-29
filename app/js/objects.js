// The moving sky and what goes with it: the legends (one per kind of object, each with a switch, and types
// that can be picked to show only those), the date
// and time shown and the place it is seen from, the "Find an object" box on the map, and the sentence about
// the chosen object under the form. It positions nothing itself: solar.js and satellites.js say where things
// are, skymap.js draws them, and main.js owns the form (through the callbacks).
import {
  loadSolar, loadMoons, loadExoplanets, loadFreshCraft, createSolarSky, toDegrees, separation, distanceText, lightText, unit,
} from './solar.js';
import { loadSatellites, createSatelliteSky, observerAt, zenithAt } from './satellites.js';
import { drawCraft, drawSmall, typeOf, SAT_STYLE } from './skymap.js';

const PHOTOS = 'data/sky/photos.json';
const IMAGE_NAMES = { webb: 'Webb image', rubin: 'Rubin image', eht: 'Event Horizon Telescope image' };
const IMAGE_WORDS = { webb: 'webb image', rubin: 'rubin image', eht: 'black hole image EHT Event Horizon Telescope' };
const STORAGE_LAYERS = 'samaa.layers'; // the legends switched off, comma-separated
const STORAGE_FROM = 'samaa.from'; // where the sky is seen from: 'centre', or { lat, lon } for a shared location
const LONDON = { lat: 51.5074, lon: -0.1278, name: 'London' };
const TICK_MS = 10000; // how often "now" is brought up to date
const MANY = 120; // a legend's list of more satellites than this keeps to those above the horizon
const DRAWN_AT_ONCE = 200; // the list under the search box draws a longer one a part at a time, around what is in sight
const SPARE_ROWS = 25; // drawn beyond that on either side
const LIST_WANTS = 420; // px of window the list likes to have: the page moves up to give it that
const COUNTED_FROM = 9; // a search that finds this many or more says how many
const PAGE_ROWS = 6; // Page Up and Page Down in that list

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
const SATS = {
  station: { many: 'Space stations and their ferries', one: 'Space station' },
  science: { many: 'Telescopes and science', one: 'Science satellite' },
  navigation: { many: 'Navigation (GPS, Galileo…)', one: 'Navigation satellite' },
  starlink: { many: 'Starlink', one: 'Starlink' },
  internet: { many: 'Other phone and internet networks', one: 'Phone and internet satellite' },
  geo: { many: 'Geostationary (TV, weather)', one: 'Geostationary satellite' },
  other: { many: 'Imaging, weather and the rest', one: 'Satellite' },
};
const COLOUR = { craft: '#ff9d7a', small: '#c6b18c', exo: '#a9e37c', moon: '#cfd6ea' };

// The field a pick frames, in degrees: enough for a planet's main moons.
const FIELD = {
  sun: 1, moon: 1, mars: 0.05, jupiter: 0.3, saturn: 0.15, uranus: 0.05, neptune: 0.05, pluto: 0.01,
};
const FIELD_BY_LAYER = { planets: 0.05, small: 0.5, craft: 0.5, exo: 0.1 };

/**
 * els: { search, results, legend, filter, filterText, filterList, filterClear, filterMap, filterChip, now, back, on, at, timeNote, from, up, hint }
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
  let sats = null; // createSatelliteSky(), once loaded and prepared
  let satsWanted = null; // the promise of them, once asked for
  let satNames = null; // lower-case, for the finder
  let satOrder = null; // each satellite's place among them by name, numbers in order
  let from = readFrom(); // { lat, lon, name }, or null for the centre of the Earth
  let pass = null; // of the chosen satellite: { item, rises, sets, … }
  let photos = {};
  let live = true;
  let shownAt = Date.now();
  let chosen = null; // { item, ra, dec, fov }: the object last picked and what the form was given for it
  let missing = ''; // why the object asked for cannot be shown
  let presets = [];
  let images = [];
  let index = null; // search entries, built when first needed
  let fromNote = '';
  let options = []; // entries now listed under the box
  let drawn = [0, 0]; // which of them have a line drawn, and how high a line is
  let rowHeight = 0;
  let lookAgain = 0;
  let settledAt = 0; // when the page has finished moving to make room for the list
  const above = spacer();
  const below = spacer();
  const onTop = 'popover' in HTMLElement.prototype; // else the list stays within the map
  let active = -1;

  const picked = new Map(); // legend type → its name: only these are shown; empty shows everything
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const touch = matchMedia('(hover: none) and (pointer: coarse)'); // phones and tablets
  const inOrder = new Intl.Collator('en', { numeric: true });
  const off = readLayers();
  for (const name of off) skymap?.setLayer(name, false);
  wireLegend();
  wireFilter();
  wireTime();
  wireFrom();
  wireSearch();
  const ready = load();

  return {
    ready,
    /** The object the form's values frame, or null. */
    inForm,
    /** The sentence about the framed object, in #body-hint. */
    describeForm(values) {
      const item = inForm(values);
      const text = item ? explain(item) : missing;
      missing = ''; // said once: the next thing chosen has its own sentence
      if (els.hint.textContent !== text) els.hint.textContent = text; // unchanged, it is not read out again
      els.hint.hidden = !text;
    },
    setPresets(list) {
      presets = list;
      index = null;
      countTypes(list, (p) => `targets:${p.category}`);
    },
    setImages(list) {
      images = list;
      index = null;
      countTypes(list, (im) => `telescopes:${im.telescope}`);
    },
    /** What the picture panel needs about an object: its photograph (or null) and a line of facts. */
    pictureOf(item) {
      const id = photoId(item);
      return { photo: id ? { ...photos[id], url: `img/bodies/${id}.jpg` } : null, name: item.layer === 'sats' ? theSat(item) : item.name, facts: facts(item), below: item.layer === 'sats' && !item.shown, when: whenText(), from: from ? from.name : 'the centre of the Earth' };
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
      loadFreshCraft().then((fresh) => {
        sky.renewCraft(fresh);
        moveTo(shownAt);
      }, () => {}); // the tracks already loaded stand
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
    if (off.has('sats') || navigator.connection?.saveData) {
      section('sats').querySelector('.legend-count').textContent = 'Loaded when switched on';
    } else await wantSatellites();
  }

  // The largest file, and the only one that needs a library: last, and not at all while its switch is off.
  function wantSatellites() {
    satsWanted ??= loadSatellites().then(async (doc) => {
      if (!doc.id.length) throw new Error('no orbits have been collected here yet');
      sats = await createSatelliteSky(doc);
      sats.setPlace(from);
      moveTo(live ? Date.now() : shownAt);
      skymap?.setSatellites(sats, whereItIs);
      renderSatLegend();
      pulse();
      setInterval(countSatellites, 5000);
      // A satellite's frame moves on every second, not every ten: the form keeps up with the map.
      setInterval(() => {
        if (live && !document.hidden && chosen?.item.layer === 'sats') follow();
      }, 1000);
    }).catch((err) => problem('sats', `Satellites are not shown: ${err.message}`));
    return satsWanted;
  }

  // Redraws often enough that the quickest satellite (about a degree a second) moves by a pixel or two.
  function pulse() {
    let wait = 1000;
    if (live && !document.hidden && !off.has('sats')) {
      shownAt = Date.now();
      sats.update(shownAt);
      skymap?.refresh();
      const { scale, moving } = skymap?.motion() ?? {};
      if (moving && !calm.matches) wait = Math.max(from ? 33 : 200, Math.min(250, 1000 / scale));
    }
    setTimeout(pulse, wait);
  }

  async function getPhotos() {
    const response = await fetch(PHOTOS);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function find(id) {
    return sky?.byId.get(id) ?? sats?.byId(id) ?? stars.find((s) => s.id === id) ?? null;
  }

  function photoId(item) {
    if (photos[item.id]) return item.id;
    return item.at && photos[item.at.id] ? item.at.id : null;
  }

  // ---- time ----

  function moveTo(ms) {
    shownAt = ms;
    sky.update(ms, from && observerAt(from, ms));
    sats?.update(ms);
    skymap?.setHorizon(from && zenithAt(from, ms), from?.name);
    skymap?.refresh();
    countSatellites();
    if (live || document.activeElement !== els.at) els.at.value = localText(ms);
    els.now.setAttribute('aria-pressed', String(live));
    const inside = ms >= sky.from && ms <= sky.to;
    els.timeNote.textContent = inside
      ? `${live ? 'Moving live, in your local time.' : 'Your local time. The sky stays at this moment until you press Now.'}${fromNote}`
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
    if (at.layer === 'sats') {
      if (pass && pass.up !== at.shown) pass = passOf(at); // it has risen or set
      if (!at.placed) return;
    } else if (!at.shown) return;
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

  // ---- where the sky is seen from ----

  function wireFrom() {
    els.from.value = from === null ? 'centre' : from.name === LONDON.name ? 'london' : 'here';
    els.from.addEventListener('change', () => {
      const { value } = els.from;
      if (value === 'london') setFrom(LONDON);
      else if (value === 'centre') setFrom(null);
      else locate();
    });
    els.up.addEventListener('click', () => {
      if (from) skymap?.lookAt(zenithAt(from, shownAt));
    });
    els.up.disabled = !from;
  }

  function setFrom(place, note = '') {
    from = place;
    fromNote = note;
    els.up.disabled = !place;
    try {
      localStorage.setItem(STORAGE_FROM, place === null ? 'centre' : place === LONDON ? '' : JSON.stringify({ lat: place.lat, lon: place.lon }));
    } catch {
      // not remembered
    }
    sats?.setPlace(place);
    const framed = chosen && callbacks.isFramed(chosen) ? chosen.item : null;
    if (sky) moveTo(shownAt);
    countSatellites();
    if (framed && framed.layer !== 'exo') go(framed, { keepField: true });
    else callbacks.onTimeChanged();
  }

  // The browser asks before sharing a location. It is rounded to about a kilometre and stays in this browser.
  function locate() {
    const refused = () => {
      els.from.value = from === null ? 'centre' : from.name === LONDON.name ? 'london' : 'here';
      fromNote = ' Your browser did not share a location, so nothing has changed.';
      if (sky) moveTo(shownAt);
    };
    if (!navigator.geolocation) {
      refused();
      return;
    }
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setFrom({ lat: Number(coords.latitude.toFixed(2)), lon: Number(coords.longitude.toFixed(2)), name: 'your location' },
        ' Your location stays in this browser.');
    }, refused, { maximumAge: 3600000, timeout: 15000 });
  }

  function readFrom() {
    try {
      const saved = localStorage.getItem(STORAGE_FROM);
      if (saved === 'centre') return null;
      const { lat, lon } = JSON.parse(saved || '{}');
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, name: 'your location' };
    } catch {
      // nothing usable stored
    }
    return LONDON;
  }

  function whenText() {
    return live ? 'now' : `on ${dateText(shownAt)} at ${timeText(shownAt)}`;
  }

  // ---- choosing an object ----

  function go(item, { keepField = false } = {}) {
    missing = '';
    const at = item.at ?? item;
    if (item.layer === 'sats') pass = passOf(item);
    // A satellite below the horizon is gone to all the same: the map shows its direction through the Earth.
    if (item.layer === 'sats' && !item.placed) {
      chosen = null;
      missing = sats.usable(shownAt) ? `${item.name}: its last known orbit no longer gives a position.`
        : `${item.name}: the orbits here are only good for about a week around ${dateText(sats.collected)}, so it cannot be placed ${live ? 'now' : 'on this date'}.`;
      skymap?.say(missing);
      callbacks.onTimeChanged(); // shows it under the form
      return;
    }
    if (item.layer !== 'exo' && item.layer !== 'sats' && !at.shown) {
      chosen = null;
      const until = item.until != null ? sky.from + item.until * 86400000 : null;
      missing = until && shownAt > until
        ? `${item.name}: JPL’s published positions end on ${dateText(until)}, so it cannot be placed ${live ? 'now' : 'on this date'}.`
        : `${item.name} has no position ${live ? 'now' : 'on this date'}.`;
      skymap?.say(missing);
      els.hint.textContent = missing;
      els.hint.hidden = false;
      return;
    }
    const field = keepField && chosen ? chosen.fov : fieldFor(item);
    if (off.has(item.layer)) setLayer(item.layer, true); // asked for by name: show its kind again
    callbacks.onPick(frame(item, field), { keepZoom: keepField });
  }

  // Asked for in a list or a legend, which may be where the map is only partly in sight: the object is at its middle.
  function goAndShow(item) {
    go(item);
    showMap();
  }

  function showMap() {
    const box = els.search.closest('.skymap').getBoundingClientRect();
    const room = window.innerHeight;
    let by = 0;
    if (box.height > room - 16) by = box.top + box.height / 2 - room / 2;
    else if (box.top < 0) by = box.top - 8;
    else if (box.bottom > room) by = box.bottom - room + 8;
    if (by) window.scrollBy({ top: by, behavior: calm.matches ? 'auto' : 'smooth' });
  }

  // The pass a satellite is making, or its next one; `up` is whether it was above the horizon when this was worked out.
  function passOf(item) {
    return { item, up: item.shown, ...(sats.pass(item, shownAt) ?? { never: true }) };
  }

  function frame(item, fov) {
    const { ra, dec } = item.layer === 'exo' ? item : toDegrees(item.at ?? item);
    missing = '';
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
    if (at.layer === 'sats') return at.turns > 3 ? 5 : 1; // wide enough to see the stars go by behind it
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
    if (item.layer === 'sats') return item.with ? `With the ${item.with.name}` : SATS[item.kind].one;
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
    if (at.layer === 'sats') return at.shown ? `${heightText(at)} up` : at.placed ? 'below the horizon' : 'no orbit for this date';
    return at.shown ? `${distanceText(at.dist)} away` : '';
  }

  function heightText(sat) {
    const km = sat.above < 2000 ? Math.round(sat.above / 10) * 10 : Math.round(sat.above / 100) * 100;
    return `${km.toLocaleString('en-US')} km`;
  }

  // 'at 17:42 in the west'; the day too when it is not that of `near`.
  function momentText(ms, azimuth, near = shownAt) {
    const day = new Date(ms).toDateString() === new Date(near).toDateString() ? '' : ` on ${dateText(ms)}`;
    const way = azimuth == null ? '' : ` in the ${COMPASS[Math.round(azimuth / 45) % 8]}`;
    return `at ${timeText(ms)}${day}${way}`;
  }

  function theSat(item) {
    return `${/^(International|Hubble|Tiangong|Chandra|Fermi|Solar)/.test(item.name) ? 'the ' : ''}${item.name}`;
  }

  // Under the chosen satellite's name on the map; nothing while it is in the sky.
  function whereItIs(item) {
    if (item.shown || !from) return [];
    const lines = [`below the horizon at ${from.name}`];
    if (pass?.item !== item || pass.up) return lines;
    if (pass.never) return [...lines, 'it does not rise there in the next two days'];
    const days = Math.round((new Date(pass.rises).setHours(0, 0, 0, 0) - new Date(shownAt).setHours(0, 0, 0, 0)) / 86400000);
    const day = days === 0 ? '' : days === 1 ? (live ? ' tomorrow' : ' the next day') : ` on ${dateText(pass.rises)}`;
    return [...lines, `it rises at ${timeText(pass.rises)}${day} in the ${COMPASS[Math.round(pass.from / 45) % 8]}`];
  }

  function notUp(item) {
    const start = `${capital(theSat(item))} is below the horizon at ${from.name} ${live ? 'now' : 'then'}. The map shows its direction, through the Earth.`;
    const anyway = ' To see where it is over the Earth, choose “the centre of the Earth” under the map.';
    if (pass.never) {
      return `${start} It does not come up there in the next two days${item.turns < 1.1 ? '' : ': its orbit does not reach that far north or south'}.${anyway}`;
    }
    const high = `reaches ${Math.round(pass.topHeight)}° ${momentText(pass.top, null, pass.rises)}`;
    return `${start} ${pass.topHeight < 10 ? 'It only skims the horizon in the next two days: it rises' : 'Next good pass: it rises'} ${momentText(pass.rises, pass.from)}, ${high}${pass.sets ? ` and sets ${momentText(pass.sets, pass.to, pass.rises)}` : ''}.${anyway}`;
  }

  function explainSat(item) {
    if (!item.shown) return notUp(item);
    const docked = item.with ? `${item.name} is docked at, or flying beside, the ${item.with.name}. ` : '';
    const who = capital(theSat(item));
    const year = item.launched ? `, launched in ${item.launched},` : '';
    const moving = item.turns > 3 ? ` It crosses the sky in minutes${live ? ', so the map moves with it' : ''}.` : '';
    let sets = '';
    if (from && pass?.item === item && item.turns > 1.1 && pass.sets) sets = ` It sets ${momentText(pass.sets, pass.to)}.`;
    else if (from && pass?.item === item && !pass.sets && item.turns < 1.1) sets = ' It stays in nearly the same place in your sky all day.';
    const seen = from ? ` as seen from ${from.name}` : ' as seen from the centre of the Earth';
    return `${docked}${who}${year} is here ${whenText()}${seen}, about ${heightText(item)} up.${sets}${moving} The survey pictures show only the sky behind it.`;
  }

  function describe(item) {
    return [item.name, kindText(item), farText(item)].filter(Boolean).join(' · ');
  }

  function facts(item) {
    if (item.layer === 'exo') return `${kindText(item)}${item.ly == null ? '' : ` · ${farText(item)}`}`;
    if (item.layer === 'sats') return `${kindText(item)} · ${heightText(item)} up · ${distanceText(item.dist)} from ${from ? from.name : 'the centre of the Earth'}`;
    const at = item.at ?? item;
    const parts = [kindText(item), farText(item), `its light takes ${lightText(at.dist)} to reach us`];
    if (at.radius && (at.radius / at.dist) * 206265 * 2 >= 0.1) {
      const arcsec = ((2 * at.radius) / at.dist) * 206265;
      parts.push(`${arcsec >= 60 ? `${(arcsec / 60).toFixed(1)}′` : `${arcsec.toFixed(1)}″`} across`);
    }
    return parts.join(' · ');
  }

  function explain(item) {
    if (item.layer === 'sats') return explainSat(item);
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
    const parallax = at.id === 'moon' ? ` That is as seen from ${from ? from.name : 'the centre of the Earth'}: from elsewhere it can be up to ${from ? 2 : 1}° from here.` : '';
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
    const count = section(layer).querySelector('.legend-count');
    if (count) count.textContent = '';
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
    else {
      off.add(layer);
      for (const type of [...picked.keys()]) if (type.startsWith(`${layer}:`)) picked.delete(type);
      applyFilter();
    }
    section(layer).querySelector('input').checked = on;
    skymap?.setLayer(layer, on);
    if (layer === 'sats' && on) wantSatellites();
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

  // ---- picking types ----

  function wireFilter() {
    // The deep-sky and telescope types are in the page itself; the other legends are filled in from the data.
    for (const li of els.legend.querySelectorAll('li[data-type]')) {
      const button = document.createElement('button');
      button.append(...li.childNodes);
      typeButton(button, li.dataset.type, button.textContent.trim());
      li.append(button);
    }
    for (const button of [els.filterClear, els.filterChip]) {
      button.addEventListener('click', () => {
        picked.clear();
        applyFilter();
      });
    }
    els.filterMap.addEventListener('click', () => {
      els.search.parentElement.parentElement.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' });
    });
    els.filterList.addEventListener('click', listPicked);
    setInterval(() => { if (picked.size && !document.hidden) sayFilter(); }, 1000);
  }

  // Numbers for the types whose names are in the page itself.
  function countTypes(list, typeFor) {
    const counts = new Map();
    for (const it of list) counts.set(typeFor(it), (counts.get(typeFor(it)) ?? 0) + 1);
    for (const [type, n] of counts) {
      const button = [...els.legend.querySelectorAll('button[data-type]')].find((b) => b.dataset.type === type);
      if (!button) continue;
      button.querySelector('.legend-n')?.remove();
      button.append(counter(n));
    }
  }

  function counter(n) {
    const span = document.createElement('span');
    span.className = 'legend-n';
    span.textContent = Number(n).toLocaleString('en-US');
    return span;
  }

  function typeButton(button, type, name) {
    button.type = 'button';
    button.className = 'legend-type';
    button.dataset.type = type;
    button.setAttribute('aria-pressed', String(picked.has(type)));
    button.addEventListener('click', () => {
      if (picked.has(type)) picked.delete(type);
      else picked.set(type, name);
      const [layer] = type.split(':');
      if (picked.has(type) && off.has(layer)) setLayer(layer, true);
      applyFilter();
    });
  }

  function applyFilter() {
    skymap?.setTypes(picked.size ? new Set(picked.keys()) : null);
    els.legend.dataset.filtered = String(picked.size > 0);
    for (const button of els.legend.querySelectorAll('[data-type]')) {
      if (button.tagName === 'BUTTON') button.setAttribute('aria-pressed', String(picked.has(button.dataset.type)));
    }
    els.filter.hidden = !picked.size;
    els.filterChip.hidden = !picked.size;
    els.filterChip.textContent = `Only ${pickedNames()} ✕`;
    els.filterChip.setAttribute('aria-label', `Showing only ${pickedNames()}. Show everything again`);
    if (picked.size) requestAnimationFrame(() => requestAnimationFrame(sayFilter)); // once the map has been redrawn
  }

  function pickedNames() {
    const names = [...picked.values()];
    if (names.length > 3) return `${names.length} types`;
    return names.length < 2 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  }

  function sayFilter() {
    const n = skymap?.inView() ?? 0;
    const text = `Showing only ${pickedNames()}: ${n ? `${n.toLocaleString('en-US')} in view` : 'none in this part of the sky'}.`;
    if (els.filterText.textContent !== text) els.filterText.textContent = text;
  }

  // Everything of the types picked, the nearest to the middle of the map first (satellites: the highest).
  function listPicked() {
    const kinds = [...picked.keys()].filter((t) => t.startsWith('sats:')).map((t) => t.slice(5));
    const names = [...picked.values()].join(', ');
    if (kinds.length === picked.size && sats) {
      listSatellites(kinds, names);
      return;
    }
    const middle = skymap.centre();
    const place = (e) => {
      const p = e.item ? (e.item.at ?? e.item) : e.where;
      return p.shown === false ? 999 : separation(p, middle);
    };
    listGroup((e) => picked.has(e.type) || (e.item?.at && picked.has(typeOf(e.item))), `${names}, nearest to the middle of the map first`,
      (a, b) => place(a) - place(b), kinds.length ? satelliteEntries(kinds) : []);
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
    const some = (kind) => planets.filter((p) => p.kind === kind);
    fill('planets', [
      entry(disc('#ffd76a', 5), 'Sun and planets', '', 'planets:planet'),
      entry(disc('#dcbd9f', 3.4), 'Dwarf planets', '', 'planets:dwarf'),
      goTo('Go to', [...some('planet'), ...some('dwarf')].map((p) => [p.name, () => goAndShow(p)])),
    ]);
    const moons = of('moons');
    const own = moons.find((m) => m.id === 'moon');
    const byPlanet = new Map();
    for (const m of moons) if (m.parent) byPlanet.set(m.parent, (byPlanet.get(m.parent) ?? 0) + 1);
    const types = [...byPlanet].filter(([p]) => typeOf({ layer: 'moons', parent: p }) !== 'moons:rest');
    const rest = [...byPlanet].filter(([p]) => typeOf({ layer: 'moons', parent: p }) === 'moons:rest');
    fill('moons', [
      ...(own ? [entry(disc(own.colour, 5), 'The Moon', '', 'moons:own')] : []),
      ...types.map(([p, n]) => entry(disc(COLOUR.moon, 2.8), p.name, n, `moons:${p.id}`, `Moons of ${p.name}`)),
      ...(rest.length ? [entry(disc(COLOUR.moon, 2.8), 'Smaller worlds', rest.reduce((sum, [, n]) => sum + n, 0), 'moons:rest', 'Moons of smaller worlds')] : []),
      ...(types.length ? [goTo('Go to the moons of', [...(own ? [['Earth', () => goAndShow(own)]] : []), ...types.map(([p]) => [p.name, () => goAndShow(p)])])] : []),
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
      return n ? entry(symbol((c) => draw(c, kind), colour), many, n, `${layer}:${kind}`) : null;
    }).filter(Boolean);
    const landed = items.filter((item) => item.at);
    if (landed.length) {
      rows.push(goTo('Not drawn', [[`${landed.length} on or orbiting another world`,
        () => listGroup((e) => Boolean(e.item?.at), 'On or orbiting another world')]]));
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
    const nearest = (title, test) => () => listGroup((e) => e.item?.layer === 'exo' && e.item.ly != null && test(e.item), title, (a, b) => a.item.ly - b.item.ly);
    fill('exo', [
      entry(ring(false), 'One known planet', stars.length - many, 'exo:star', 'Stars with one known planet'),
      entry(ring(true), 'Two or more', many, 'exo:system', 'Stars with two or more planets'),
      goTo('List', [['the nearest to us', nearest('The nearest first', () => true)]]),
    ]);
    section('exo').querySelector('.legend-count').textContent = `${doc.planets.toLocaleString('en-US')} planets`;
  }

  function renderSatLegend() {
    const kinds = sats.doc.kinds;
    const total = kinds.map(() => 0);
    for (const k of sats.doc.kind) total[k] += 1;
    fill('sats', Object.entries(SATS).map(([kind, { many }]) => {
      const { colour, size } = SAT_STYLE[kind];
      const dot = symbol((c) => {
        const r = Math.max(1.5, size * 0.75);
        if (SAT_STYLE[kind].trail) {
          c.globalAlpha = 0.55;
          c.beginPath();
          c.moveTo(0, 0);
          c.lineTo(-8, 3.5);
          c.stroke();
          c.globalAlpha = 1;
        }
        c.fillRect(-r, -r, r * 2, r * 2);
      }, colour);
      return entry(dot, many, total[kinds.indexOf(kind)], `sats:${kind}`);
    }).concat(goTo('List', [
      ['stations', () => listSatellites(['station'], SATS.station.many)],
      ['telescopes and science', () => listSatellites(['science'], SATS.science.many)],
      ['everything overhead', () => listSatellites(kinds, 'All satellites')],
    ])));
    countSatellites();
  }

  function countSatellites() {
    const count = section('sats').querySelector('.legend-count');
    if (!sats || off.has('sats')) return;
    const all = sats.count.toLocaleString('en-US');
    if (!sats.usable(shownAt)) count.textContent = `Not shown: these orbits are only good for about a week around ${dateText(sats.collected)}`;
    else if (from) count.textContent = `${sats.view.count.toLocaleString('en-US')} of ${all} above ${from.name === LONDON.name ? from.name : 'you'} ${live ? 'now' : 'then'}`;
    else count.textContent = `${all}, all round the Earth`;
  }

  // Members of these types now above the horizon, the highest in the sky first; for small types, the rest too.
  function satelliteEntries(kinds) {
    const wanted = new Set(kinds.map((kind) => sats.doc.kinds.indexOf(kind)));
    const list = [];
    for (let i = 0; i < sats.count; i += 1) if (wanted.has(sats.doc.kind[i])) list.push(i);
    let up = null;
    if (from && list.length > MANY) {
      up = new Set();
      for (let c = 0; c < sats.view.count; c += 1) if (wanted.has(sats.view.kind[c])) up.add(sats.view.index[c]);
    }
    return (up ? list.filter((i) => up.has(i)) : list).map((i) => sats.glance(i))
      .sort((a, b) => (b.shown - a.shown) || (from ? b.height - a.height : a.name.localeCompare(b.name)))
      .map((item) => ({ name: item.name, detail: [kindText(item), farText(item)].join(' · '), item, type: typeOf(item) }));
  }

  function listSatellites(kinds, title) {
    openList(satelliteEntries(kinds), `${title}${from ? ', highest in the sky first' : ''}`);
  }

  function fill(layer, rows, total) {
    section(layer).querySelector('ul').replaceChildren(...rows);
    const count = section(layer).querySelector('.legend-count');
    if (count && total) count.textContent = total.toLocaleString('en-US');
  }

  // A type: pressed, the map shows only it (and any others pressed).
  function entry(picture, name, count, type, fullName = name) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.append(picture, name);
    if (count !== '') button.append(' ', counter(count));
    typeButton(button, type, fullName);
    li.append(button);
    return li;
  }

  // A line of names under the types: each goes there, or lists something.
  function goTo(label, links) {
    const li = document.createElement('li');
    li.className = 'legend-go';
    li.append(`${label}: `);
    links.forEach(([name, onClick], i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.addEventListener('click', onClick);
      li.append(i ? ', ' : '', button);
    });
    return li;
  }

  // ---- finding an object by name ----

  function buildIndex() {
    const entries = [];
    const put = (name, more, detail, target, weight) => entries.push({
      type: target.item && typeOf(target.item),
      name, detail, weight, ...target, keys: [name, ...more].filter(Boolean).map(plain),
    });
    for (const item of sky?.items ?? []) {
      const weight = item.layer === 'planets' ? 5 : item.radius && item.layer === 'moons' ? 4 : item.layer === 'craft' ? 3.5 : item.layer === 'small' ? 3 : 1;
      put(item.name, [item.also], kindText(item), { item }, weight);
    }
    for (const p of presets) put(p.label, [p.main_id], p.category, { preset: p.id, type: `targets:${p.category}`, where: spot(p) }, 2.5);
    for (const im of images) {
      // Also found by "Webb", "Rubin" or "black hole" and by the titles of its pictures ("IRS 3 Field").
      put(im.name, [IMAGE_WORDS[im.telescope], ...im.pictures.map((p) => p.title)], IMAGE_NAMES[im.telescope],
        { image: im.id, type: `telescopes:${im.telescope}`, where: spot(im) }, im.named ? 2 : 0);
    }
    for (const s of stars) put(s.name, s.planets.map((p) => p.name), [kindText(s), farText(s)].filter(Boolean).join(' · '), { item: s }, 1.5);
    return entries;
  }

  // Everything whose name holds the text, the best match first.
  function search(text) {
    const q = plain(text);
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
      if (best) found.push({ score: best + e.weight, name: e.name, entry: e });
    }
    if (sats) {
      satNames ??= sats.doc.name.map((name, i) => `${plain(name)}|${plain(sats.doc.also[sats.doc.id[i]] ?? '')}|${sats.doc.id[i]}`);
      for (let i = 0; i < satNames.length; i += 1) {
        const at = satNames[i].indexOf(q);
        if (at < 0) continue;
        const kind = sats.doc.kinds[sats.doc.kind[i]];
        const starts = at === 0 || satNames[i][at - 1] === '|'; // the catalogue's own name counts as much: 'ISS (ZARYA)'
        const whole = starts && q.length > 1 && /[| (]/.test(satNames[i][at + q.length] ?? '|');
        const special = kind === 'station' || kind === 'science';
        const docked = kind === 'station' && sats.glance(i).with;
        const score = (whole ? 30 : starts ? 20 : /[ |]/.test(satNames[i][at - 1]) ? 12 : 4) + (special ? 3.4 : 0.5) - (docked ? 1 : 0);
        found.push({ score, sat: i });
      }
    }
    // Equally good: satellites after the rest, in the order of their numbers (F2 before F10); the rest shortest first.
    if (sats && !satOrder) {
      satOrder = new Int32Array(sats.count);
      [...sats.doc.name.keys()].sort((a, b) => inOrder.compare(sats.doc.name[a], sats.doc.name[b])).forEach((k, place) => { satOrder[k] = place; });
    }
    const isSat = (f) => (f.sat === undefined ? 0 : 1);
    return found.sort((a, b) => b.score - a.score || isSat(a) - isSat(b)
      || (isSat(a) ? satOrder[a.sat] - satOrder[b.sat] : a.name.length - b.name.length)).map((f) => f.entry ?? f);
  }

  // What a line of the list says. Satellites are only looked up when their line is drawn: there can be thousands.
  function lineOf(e) {
    if (e.sat === undefined) return e;
    const item = sats.glance(e.sat);
    return { name: item.name, detail: [kindText(item), farText(item)].join(' · ') };
  }

  function showSearch() {
    const entries = search(els.search.value);
    showResults(entries, entries.length >= COUNTED_FROM ? `${entries.length.toLocaleString('en-US')} found` : '');
  }

  function listGroup(test, title, order = (a, b) => a.name.localeCompare(b.name), more = []) {
    index ??= buildIndex();
    openList([...index.filter(test), ...more].sort(order), title);
  }

  function openList(entries, title) {
    els.search.value = '';
    showResults(entries, entries.length >= COUNTED_FROM ? `${title} (${entries.length.toLocaleString('en-US')})` : title);
    if (!touch.matches) els.search.focus({ preventScroll: true }); // on a phone the keyboard would cover the list
  }

  function spot({ ra, dec }) {
    return unit((ra * Math.PI) / 180, (dec * Math.PI) / 180);
  }

  function showResults(entries, title = '') {
    options = entries;
    active = -1;
    drawn = [0, 0];
    rowHeight = 0;
    settledAt = performance.now() + 900;
    els.search.removeAttribute('aria-activedescendant');
    const parts = [above, below];
    if (title || !entries.length) {
      const head = document.createElement('li');
      head.className = 'result-title';
      head.setAttribute('role', 'presentation');
      head.textContent = entries.length ? title : 'Nothing by that name';
      parts.unshift(head);
    }
    above.style.height = '0';
    below.style.height = '0';
    els.results.replaceChildren(...parts);
    els.results.hidden = false;
    if (onTop && !els.results.matches(':popover-open')) els.results.showPopover();
    els.results.scrollTop = 0;
    drawRows();
    placeList();
    // After the browser's own scrolling to the box being typed in, which would cancel this one.
    requestAnimationFrame(() => requestAnimationFrame(makeRoom));
    els.search.setAttribute('aria-expanded', 'true');
  }

  function hideResults() {
    if (els.results.hidden) return;
    options = [];
    active = -1;
    if (onTop && els.results.matches(':popover-open')) els.results.hidePopover();
    els.results.hidden = true;
    els.results.replaceChildren();
    els.search.setAttribute('aria-expanded', 'false');
    els.search.removeAttribute('aria-activedescendant');
  }

  // Draws the lines in sight and some either side; two empty lines stand for the rest, so the scrollbar is true.
  function drawRows() {
    if (els.results.hidden) return; // a last scroll event can come after the list has closed
    const n = options.length;
    let range = [0, n];
    if (n <= DRAWN_AT_ONCE) {
      if (drawn[1] === n) return;
    } else {
      if (!rowHeight) {
        fillRows(0, 1);
        rowHeight = els.results.querySelector('[role="option"]').getBoundingClientRect().height || 48;
        drawn = [0, 0];
      }
      const top = Math.floor(els.results.scrollTop / rowHeight);
      const bottom = Math.ceil((els.results.scrollTop + (els.results.clientHeight || 600)) / rowHeight);
      if (Math.max(0, top - 5) >= drawn[0] && Math.min(n, bottom + 5) <= drawn[1]) return;
      range = [Math.max(0, top - SPARE_ROWS), Math.min(n, bottom + SPARE_ROWS)];
    }
    fillRows(...range);
    above.style.height = `${range[0] * rowHeight}px`;
    below.style.height = `${(n - range[1]) * rowHeight}px`;
  }

  function fillRows(first, end) {
    while (above.nextSibling !== below) above.nextSibling.remove();
    const rows = [];
    for (let i = first; i < end; i += 1) {
      const { name: called, detail: about } = lineOf(options[i]);
      const li = document.createElement('li');
      li.id = `object-option-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      li.setAttribute('aria-posinset', String(i + 1));
      li.setAttribute('aria-setsize', String(options.length));
      li.title = called;
      const name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = called;
      const detail = document.createElement('span');
      detail.className = 'result-detail';
      detail.textContent = about;
      li.append(name, detail);
      li.addEventListener('click', () => choose(i));
      rows.push(li);
    }
    above.after(...rows);
    drawn = [first, end];
  }

  // The part of the window in sight: on a phone, what the keyboard leaves.
  function inSight() {
    const v = window.visualViewport;
    return v ? { top: v.offsetTop, bottom: v.offsetTop + v.height } : { top: 0, bottom: window.innerHeight };
  }

  // The list lies over the whole page, not only the map, from under the search box to the end of the window.
  function placeList() {
    if (!onTop || els.results.hidden) return;
    const box = els.search.getBoundingClientRect();
    const sight = inSight();
    const width = Math.max(box.width, Math.min(380, document.documentElement.clientWidth - box.left - 12));
    Object.assign(els.results.style, {
      left: `${box.left}px`,
      top: `${box.bottom + 4}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(120, sight.bottom - box.bottom - 14)}px`,
    });
    drawRows();
  }

  // Moves the page up when there is too little window under the search box for the list.
  function makeRoom() {
    if (!onTop || els.results.hidden) return;
    const box = els.search.getBoundingClientRect();
    const sight = inSight();
    const wanted = Math.min(els.results.scrollHeight + 20, Math.max(LIST_WANTS, (sight.bottom - sight.top) * 0.65));
    const by = Math.min(wanted - (sight.bottom - box.bottom), box.top - sight.top - 12);
    settledAt = performance.now() + 900;
    if (by > 1) window.scrollBy({ top: by, behavior: calm.matches ? 'auto' : 'smooth' });
  }

  // The list goes with the box as the page scrolls, and closes when that takes the box out of sight. Not while
  // the page is on its way to the box, or a phone's keyboard has only just covered it.
  function onPageScroll() {
    if (!onTop || els.results.hidden) return;
    const box = els.search.getBoundingClientRect();
    const sight = inSight();
    const away = box.bottom < sight.top || box.top > sight.bottom;
    const wait = settledAt - performance.now();
    if (away && wait <= 0) {
      hideResults();
      return;
    }
    placeList();
    clearTimeout(lookAgain);
    if (away) lookAgain = setTimeout(onPageScroll, wait + 20);
  }

  function choose(i) {
    const e = options[i];
    if (!e) return;
    hideResults();
    els.search.value = '';
    els.search.blur();
    if (e.sat !== undefined) go(sats.item(e.sat));
    else if (e.item) go(e.item.layer === 'sats' ? sats.item(e.item.index) : e.item);
    else if (e.preset) callbacks.onPickPreset(e.preset);
    else callbacks.onPickImage(e.image);
    showMap();
  }

  // Brings a line into sight and marks it as the one Enter picks.
  function toRow(i) {
    if (i < drawn[0] || i >= drawn[1]) {
      els.results.scrollTop = i * rowHeight - els.results.clientHeight / 2;
      drawRows();
    }
    for (const row of els.results.querySelectorAll('[aria-selected="true"]')) row.setAttribute('aria-selected', 'false');
    const row = document.getElementById(`object-option-${i}`);
    row.setAttribute('aria-selected', 'true');
    // Not scrollIntoView, which would move the page as well.
    const list = els.results.getBoundingClientRect();
    const top = els.results.querySelector('.result-title')?.getBoundingClientRect().bottom ?? list.top;
    const at = row.getBoundingClientRect();
    if (at.top < top) els.results.scrollTop -= Math.ceil(top - at.top);
    else if (at.bottom > list.bottom - 2) els.results.scrollTop += at.bottom - list.bottom + 2;
    els.search.setAttribute('aria-activedescendant', row.id);
  }

  function wireSearch() {
    if (onTop) els.results.popover = 'manual';
    els.results.addEventListener('scroll', drawRows, { passive: true });
    window.addEventListener('scroll', onPageScroll, { passive: true });
    window.addEventListener('resize', placeList);
    window.visualViewport?.addEventListener('scroll', onPageScroll);
    window.visualViewport?.addEventListener('resize', () => { // the keyboard comes or goes
      placeList();
      if (document.activeElement === els.search) makeRoom();
    });
    els.search.addEventListener('input', () => {
      if (plain(els.search.value)) showSearch();
      else hideResults();
    });
    // The list closes when something else is pressed or focused, not whenever the box loses the focus: its
    // scrollbar can be dragged, and on a phone scrolling it puts the keyboard away and leaves it open.
    const finder = els.search.parentElement;
    document.addEventListener('pointerdown', (ev) => {
      if (!finder.contains(ev.target)) hideResults();
    }, true);
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || els.results.hidden) return;
      ev.preventDefault();
      hideResults();
    });
    els.search.addEventListener('blur', (ev) => {
      if (ev.relatedTarget && !finder.contains(ev.relatedTarget)) hideResults();
    });
    els.results.addEventListener('mousedown', (ev) => ev.preventDefault()); // the focus stays in the box
    els.results.addEventListener('touchmove', () => els.search.blur(), { passive: true });
    els.search.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        choose(active < 0 ? 0 : active);
      } else if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(ev.key) && options.length) {
        ev.preventDefault();
        const last = options.length - 1;
        if (ev.key === 'ArrowDown') active = active < last ? active + 1 : 0;
        else if (ev.key === 'ArrowUp') active = active > 0 ? active - 1 : last;
        else active = Math.max(0, Math.min(last, active + (ev.key === 'PageDown' ? PAGE_ROWS : -PAGE_ROWS)));
        toRow(active);
      }
    });
  }
}

// ---- small helpers ----

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

function capital(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Stands in the list for the lines that are not drawn.
function spacer() {
  const li = document.createElement('li');
  li.className = 'result-spacer';
  li.setAttribute('role', 'presentation');
  return li;
}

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
