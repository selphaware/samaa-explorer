# Samaa Explorer

A browser-only sky explorer: pick one of 345 named places (every Messier and Caldwell object, the
brightest stars, deep fields, high-energy landmarks) or type RA/Dec and a field of view, press
**Explore**, and the page shows a real survey image cutout from CDS hips2fits together with the
most-studied SIMBAD objects in that field and a census of everything SIMBAD catalogues there. A
typed position is remembered as **Custom**, and every view is a URL you can share. It is one static
page in HTML / CSS / vanilla JavaScript modules — no framework, no build step, no backend.

Live at <https://samaa.selpha.com/>. How it is hosted and published: [`deploy/README.md`](deploy/README.md).

## Run

```
E:\CODE\samaa-explorer\.venv\Scripts\python.exe serve.py
```

then open <http://localhost:8765/> (pass another port as the first argument). `serve.py` is a
standard-library static server for `app/` that pins `.js` to `text/javascript` and `.css` to
`text/css`; Python's stock server on Windows can serve modules as `text/plain`, which Chromium
refuses to run.

## Verify

```
E:\CODE\samaa-explorer\.venv\Scripts\python.exe verify\smoke_test.py app\index.html
```

exits 0 and prints `GATE PASS`. The gate serves `app/` itself, drives headless Chromium and checks
live responses from both services; the contract it enforces is in `CLAUDE.md`, the full spec in
`spec.md`.

## Shareable URLs

After Explore the address bar carries the view:

```
http://localhost:8765/index.html#ra=10.68470833&dec=41.26875&fov=1.5&hips=CDS%2FP%2FDSS2%2Fcolor&preset=m31
```

`ra`, `dec` (ICRS degrees), `fov` (degrees) and `hips` (the full HiPS id, URL-encoded) are required;
`preset` is present when a named preset was active and absent for a Custom position. Opening such a
link fills the form, selects the preset (or Custom) and runs Explore by itself; an invalid value shows
the usual validation message and fetches nothing.

## The preset library

`app/data/presets.json` is generated — never edit it by hand. The source of truth is
`tools/preset_catalogue.csv`, a list of **names** (`id,label,category,query_name,fov_override`) with
no coordinates in it; `tools/build_presets.py` resolves every name in SIMBAD TAP (table `ident`
joined to `basic`), falls back to CDS Sesame, derives a field of view from SIMBAD's angular size
(`clamp(1.5 × size/60, 0.1, 3.0)` degrees, or the category default, unless the CSV overrides it) and
writes the JSON with provenance (`main_id`, `resolved_by`, `resolved_at`). It refuses to write
anything if a name does not resolve or two entries land within 0.001° of each other.

To add a preset:

```
# 1. append a row to tools/preset_catalogue.csv, e.g.
#    ngc-7789,Caroline's Rose (NGC 7789),Star clusters,NGC 7789,
# 2. regenerate
E:\CODE\samaa-explorer\.venv\Scripts\python.exe tools\build_presets.py
# 3. commit tools/preset_catalogue.csv and app/data/presets.json together
```

`query_name` must be a name SIMBAD knows (`NGC 869`, `* alf Ori`, `NAME Sgr A*`); Caldwell numbers
(`C 14`) are not SIMBAD identifiers, so Caldwell rows carry their NGC/IC designation. Categories are
exactly `Galaxies`, `Nebulae`, `Star clusters`, `Stars`, `Deep fields`, `Exotic & high-energy`.
**No Solar System bodies** (they move) and **no proper-motion corrections**: positions are SIMBAD's
ICRS J2000 values on the day the tool ran. `--dry-run` resolves without writing, `--verbose` shows
every lookup.

## The sky map

The image panel opens on a **Sky map** tab (`app/js/skymap.js`). From 1100 px wide the viewer chooses the
layout with the two buttons at the right, and the browser remembers it (`localStorage['samaa.layout']`):

- **Side by side** (the default): the map in its own column, in one row with the picture.
- **Tabs**: the map and the picture take turns in one frame as wide as the page and nearly as high as the
  window. The map zooms in until the sky fills the frame, and the pictures are cut to the frame's shape:
  the chosen FoV is their height, and they take in more sky on both sides (the caption gives both sizes).
  When the layout or the window's shape changes, the pictures are fetched once in the new shape, and the
  ones on show stay until those arrive.

In both, the map's controls (FoV, **Explore this field**, centre, the Webb list) are on top of it and its
help and legends below. The SIMBAD table sits below at every width, so the plates can be as large as the
window's height allows, and the survey cutout is fetched at the size the picture is shown (a square of 800
to 1600 px, or a wide one with no more pixels than that). The map is the celestial sphere drawn on a
canvas as seen from inside, north up and east left like the cutouts, with Hipparcos stars to
magnitude 6, the IAU constellation figures, the Milky Way and every preset as an atlas symbol.
The centre is always the target and a gold frame outlines the exact field a square cutout of the
current FoV covers. Drag to turn the sky, scroll or pinch to zoom, click a symbol to go to that preset, drag
a frame corner or use the slider to change the FoV; **Explore this field** runs the query and
switches to the **Image** tab. The map and the RA / Dec / FoV inputs follow each other:
anything chosen on the map is written to the form as a Custom position (or selects the preset whose
symbol was clicked), and anything typed or picked in the form moves the map. The map sends no
request to CDS; it reads three files from the site itself:

```
app/data/sky/stars.json  app/data/sky/constellations.json  app/img/milkyway.png
```

They are generated, like the preset library, by `tools/build_sky_data.py` from the data folder of
the d3-celestial package (BSD-3-Clause, Olaf Frohn); `app/data/sky/SOURCES.txt` lists the original
catalogues and carries the licence.

## Webb images

The map shows 150 places that ESA/Webb has released pictures of and whose position on the sky is known: as
lilac outlines, or hexagons where an outline would be too small, and in the **Telescope images** list. Choosing
one frames the field on it. When the field being explored holds a Webb image, Explore fetches it as well as the
survey cutout and shows it first: the image that holds the field's centre, or else the one nearest to it. A
switch above the picture flips to the survey, and where the field holds more than one Webb picture (the same
nebula through NIRCam, MIRI or both, or several places), a **Picture** menu beside the switch lists them all, by
instrument and month of release. The caption gives the picture's title, its own credit line and a link to its
ESA/Webb page.

The 221 pictures come from two places:

- **The CDS HiPS `CDS/P/JWST/EPO`** (90 pictures), a snapshot of ESA/Webb's images of April 2025, cut by
  hips2fits. CDS built it from 190 images, and on 45 spots it stacked several of them at slightly different
  angles, keeping only the pixels of the one it drew last. The page therefore asks for one picture at a time, one
  that nothing different is drawn over, in a frame turned square with `rotation_angle`, and clears everything
  outside its corners. The cutout is a PNG (some images carry transparency that the JPEG output flattens onto
  white). If one comes back with no picture in it, the page shows the survey image and says so.
- **This site's own tiles** (131 pictures): the images released since, and the views that HiPS hides under
  another. The site keeps its own copy of ESA/Webb's full-size JPEG (CC BY 4.0), cut into 512 px tiles at every
  zoom level under `tiles/webb/` in the site bucket, and the page reprojects the ones it needs (`app/js/tiles.js`),
  as it does for Rubin's.

Left out are crops, zooms and rescaled copies of a picture that is here, pictures with labels or insets drawn on
them, and those ESA/Webb gives no position for (except M92's, which its stars place; the PEARLS deep field and the
guidance camera's test image of 2022 could not be placed that way).

`app/data/sky/jwst.json` holds all of it, and is generated:

```
python tools/build_jwst_data.py <d3-celestial data folder>    # tools/jwst/places.json: the images in the HiPS
python tools/build_webb_data.py                               # adds tools/webb/images.csv, writes jwst.json
```

(both need numpy, healpy and shapely). The first reads the HiPS's CDS coverage map, the image corners in its own index
(`tools/jwst/footprints.csv`), which image lies on top where they overlap (`tools/jwst/stacking.csv`) and the names
in `tools/jwst/names.csv`; `app/data/sky/SOURCES.txt` has the details.

### Where a tiled Webb image lies

ESA/Webb publishes the position, scale and rotation of each image, and mostly they are right to a fifth of an
arcsecond; but the Bullet Cluster's was 8″ off and Apep's scale 22 % too small. So every image's stars and galaxies
were compared with Gaia DR3, the Hubble Source Catalog, Pan-STARRS or 2MASS (`tools/webb_check.py`, on a GitHub
runner), and the shift, turn and stretch that fit them best are applied. `tools/webb/measured.json` keeps them, with
the catalogue, the number of matches and their scatter (typically 0.03″) for each image. Two images show no
catalogued star to check them by and are where ESA/Webb puts them (`tools/webb/unsettled.csv`): the L1527 protostar,
good to about 3″, and the centre of the Butterfly Nebula, 18″ across.

To add an image: add its row to `tools/webb/images.csv`; download its full-size JPEG as `<folder>/<image>.jpg` and
run `python tools/webb_check.py <folder> found.json <image>`, copy its measurement into `tools/webb/measured.json`
(`python tools/webb_check.py keep found.json ...` writes the whole file from findings for every image), and run
`python tools/build_webb_data.py`; merge; run **Cut Webb images into tiles** (`.github/workflows/webb-tiles.yml`) with
the image's name; and publish. The workflow refuses a file that is not the one that was measured.

## Rubin images

The NSF–DOE Vera C. Rubin Observatory's First Look images (June 2025) are shown the same way, from
the CDS HiPS `CDS/P/Rubin/FirstLook`: two large colour images, the Virgo Cluster ("The Cosmic Treasure
Chest", NOIRLab image noirlab2521a, about 5.4° × 2.9°) and the Trifid and Lagoon Nebulae
(noirlab2521b, about 4.7° × 2.9°). The map draws them as teal outlines (circles where too small), the
list has them under **Rubin**, and the switch above the picture gains a **Rubin image**
button. Presets that fall inside them include M8, M20, M21, M49 and M61. Where a field holds both a
Webb and a Rubin image (M61, for one), Explore shows the Webb image first; an image picked in the list
or on the map is always shown first.

Each image's corners come from its published astrometry (centre, size and orientation, as NOIRLab lists
them) in `tools/rubin/images.csv`; `tools/build_rubin_data.py` computes the corners and checks them
against the HiPS's CDS coverage map (`tools/rubin/moc_o7.json`) before it writes
`app/data/sky/rubin.json`:

```
python tools/build_rubin_data.py    # needs numpy, healpy, shapely (as the Webb tool)
```

### Rubin images with tiles of their own

Rubin has released more images since, which CDS has not (yet) made into a HiPS, so hips2fits cannot cut
them: *Ocean of Stars* in Lupus (noirlab2616a, June 2026), the COSMOS field (noirlab2618a, July 2026), the field of
supernova SN 2026gzf (noirlab2619a, August 2026), the head of the Seagull Nebula (noirlab2625a, October 2026) and the
star field of the dwarf planet candidate 2026 ED138 (noirlab2626d, October 2026). For these the site keeps its own copy: NOIRLab's
file (CC BY 4.0) cut into 512 px JPEG tiles at every zoom level, stored under `tiles/rubin/` in the site
bucket, about 100–250 MB per image. The page loads only the tiles that cover the field and reprojects them
in the browser (`app/js/tiles.js`), so the picture lines up with the map and the survey exactly as a
hips2fits cutout would; the caption says it is this site's copy and gives the image's own credit.

Each image's place on the sky comes from the astrometry NOIRLab publishes with it (the values in its
WorldWide Telescope link, in `tools/rubin/tiled.csv`; the arithmetic is `tools/rubin_wcs.py`, mirrored in
`tiles.js`). The tiles are made by `.github/workflows/rubin-tiles.yml`, run by hand on main: it downloads
each image, cuts it (`tools/rubin_tiles.py`), checks its placement against Gaia DR3 stars at nine spots
across the image (or, for a small image with few such stars, over all of it at once and against the Hubble and
Pan-STARRS catalogues too), and uploads the tiles only if they agree within 2″. A failed check uploads nothing and
says how to correct the CSV. `deploy/publish.py` never deletes anything under `tiles/`.

Not every image is one clean projection: Ocean of Stars bends by up to about 7″ across its width (most likely
because it is stitched from several sky patches), which no centre, scale and angle can describe. Such an
image gets a distortion correction measured against Gaia: run the workflow with mode `measure` and the
image's id (it pairs stars with Gaia over a 9 × 5 grid and keeps the pairs with the run), then fit a
polynomial with `python tools/rubin_fit_distortion.py pairs-<image>.json --write`. The fit is stored in
`tools/rubin/distortion.json` with its residuals, goes into `rubin.json`, and is applied by both the page and
the placement check, which must then pass before the tiles are uploaded.

To add another image: add a row to `tools/rubin/tiled.csv`, run `python tools/build_rubin_data.py`, merge,
run the workflow, then publish.

**Roman.** The Nancy Grace Roman Space Telescope's first images (December 2026) are not yet published
as a HiPS at CDS, so hips2fits cannot cut them. The only Roman sets in the CDS registry are IRSA's
*simulated* skies (OpenUniverse 2024, Roman data challenges), which this page will not show as real
images. Roman can be added the same way once CDS publishes a real Roman HiPS.

**What the pictures show.** Under every Webb and Rubin picture the page says in a sentence or two what it shows, and
explains what looks odd: spikes, black gaps, bent galaxies, more than one telescope's light in one picture. The texts
are in `tools/webb/notes.csv` and `tools/rubin/notes.csv`, written for this site from ESA/Webb's and NOIRLab's
descriptions; the two build scripts put them into the picture lists and stop when a picture has none. They say nothing
of left, right, up or down, because the page may turn a picture. `drawn_on` in the Webb file says what a picture's
makers drew on it (only Epsilon Indi Ab: a star symbol and a dashed circle), and the page sets that apart.

## Black holes (Event Horizon Telescope)

The Event Horizon Telescope (EHT) has pictured eight objects: the black holes M87* and Sagittarius A*, and the starts of
the jets of Centaurus A, 3C 279, 3C 84, J1924−2914, NRAO 530 and OJ 287. The map marks them with an orange ring, the
list has them under **Black holes**, and the switch above the picture gains an **EHT image** button. Explore shows
the picture first when the field is centred on the object and holds no Webb or Rubin image; in a field that merely
takes it in, the survey stays first.

They are less than a millionth of a degree across, so they are not placed on the sky: the page shows each picture as it
is, without scale or crosshair, and says in a sentence or two what it shows. Not all of them are pictures the
telescope took, and the page never leaves that open. The menu groups them, and the caption and the alt text say it:

| `kind` | Shown as |
|---|---|
| `seen` | What the telescope saw: made from its own data |
| `modelled` | A model fitted to the telescope's data, not a full picture (3C 84) |
| `simulated` | A computer simulation, not a photograph (the four GRMHD panels of M87*) |

The originals come from the papers and from ESO's image pages, all under CC BY 4.0. `tools/eht/pictures.csv` lists each
picture's source file with its SHA-256, the part cut out of it, its credit and its text; `tools/build_eht_data.py` cuts
the JPEGs in `app/img/eht/` (1.3 MB in all, published with the site) and writes `app/data/sky/eht.json`:

```
python tools/build_eht_data.py --cut FOLDER    # originals in FOLDER; needs Pillow and pdfimages (poppler)
python tools/build_eht_data.py                 # only the JSON, after a change of text
```

## Planets, moons, spacecraft and other stars' planets

The same sky map shows what moves. Each kind of object has its own legend under the map, with a switch that
shows or hides it (remembered per browser):

| Legend | What is in it |
|---|---|
| Planets | the Sun, the eight planets less the Earth, and the five dwarf planets |
| Moons | every moon JPL publishes positions for: the Moon, those of Mars, Jupiter, Saturn, Uranus, Neptune and Pluto, and five of smaller worlds |
| Spacecraft | space telescopes, planet and asteroid explorers, craft leaving the solar system, Sun and solar-wind watchers, spent rocket stages; landers and orbiters are found at their planet |
| Satellites | every active satellite CelesTrak lists, about 17,000 (see the next section) |
| Asteroids and comets | a chosen list (`tools/solar/bodies.csv`), not the million-odd known |
| Stars with planets | every host star in the NASA Exoplanet Archive |

A planet's moons sit on top of it on the wide sky, so they are counted beside its name (`Jupiter +115 moons`)
until the map is close enough to part them. **Find** on the map takes any name (a planet of another star, a
galaxy or a telescope image too). Under the map, **Now** follows the clock; a date can be chosen instead,
inside the span the data covers.

**Showing only some types.** Every type in a legend is a button. Press one and the map shows only that type;
press more and they are added, press again and one is taken out, across all the legends (Galaxies with Webb
images, say). While a filter is on, a line under the legends counts what is in view and can list it, and a
button on the map shows everything again. The object chosen stays on the map whatever is filtered. The filter
is not remembered; the switches are.

**Where positions come from.** `tools/solar/build.py` asks JPL Horizons, once, for everything between
1 December 2026 and 1 January 2030, and writes it as Chebyshev pieces (planets, spacecraft, far-out moons) or
fitted precessing ellipses (close-in moons): `app/data/sky/solar.json` and `moons.json`. `app/js/solar.js`
evaluates them in the browser, so the page never calls JPL. Directions are ICRF, with light time included,
seen from the place chosen under the map (below); for the Moon that matters by up to 1°.

**How it is checked.** Every fit is compared with JPL's own positions when it is made, and the run also collects
positions at random moments the fits never saw (`check.json`, in the run's artifact). Compared with what the
page computes for those moments, planets were within 0.5″, everything else typically within 1″ and at worst
about 3″. For a few minutes around a close flyby of the Earth a spacecraft can be up to 0.2° out (a fixed 40 km
of error looks larger from nearby); `miss` in the file gives each object's worst case.

**Limits worth knowing.** JPL publishes some spacecraft tracks only a few weeks or months ahead; past that the
craft leaves the map and the finder says when its track ended. A job collects those tracks again every Monday
(next section). JPL has no current position for Saturn's moon Daphnis, so it is missing.

To refresh the data, run the **Collect solar-system positions** workflow, download its `solar-data` artifact and
commit `solar.json`, `moons.json` and `exoplanets.json` in a pull request. To extend the span, change `T0` and
`SPAN` in `build.py` first.

**Photographs.** Exploring a planet, moon or asteroid that NASA has photographed shows the photograph first; the
survey picture of the sky behind it is one click away. The list is `tools/photos/photos.csv` (NASA image
numbers); the **Fetch planet and moon photographs** workflow downloads and crops them.

## Satellites

**Seen from.** A satellite's place among the stars depends on where you stand, so the map has a place: London
unless you choose otherwise, your own location (the browser asks first; it is rounded to about a kilometre and
stays in that browser), or the centre of the Earth, from where every satellite is in the sky at once. From a
place on the ground only what is above its horizon is drawn, with the horizon as a dashed line; **Look straight
up** turns the map to the point overhead. Planets and the Moon use the same place.

**Finding one.** The box on the map lists every match, with a count when there are nine or more: a single "s"
finds some 14,000. The list opens over the page, not only the map, and takes the window from under the box to its
end; when there is too little room there the page moves up first. Only the lines near the ones in sight are drawn
(`drawRows` in `app/js/objects.js`), so it scrolls at once however long it is, by wheel, scrollbar, finger, arrow
keys and Page Up / Page Down. It closes on Esc, a press anywhere else, or when the page is scrolled away from it.
After a pick the page brings the map back into the window, with the object at its middle.

**Following one.** Choosing a satellite always goes to it, and the map moves with it. Most are below the horizon
at any moment: such a one is drawn hollow, in its direction through the Earth, with the time it next rises under
its name; the page also says how high its next good pass gets. The survey pictures cannot show a satellite, only
the sky behind it, and the caption says so.

**Where orbits come from.** `.github/workflows/live-data.yml` runs every six hours: `tools/live/satellites.py`
makes one request to [CelesTrak](https://celestrak.org/) for the active satellites, and `tools/live/upload.py`
checks the result and puts it on the site as `data/sky/satellites.json`. Every Monday the same workflow collects
again the spacecraft tracks JPL publishes only a little way ahead (`data/sky/craft.json`). Neither changes this
repository: the two files here are **empty starting points**, so a local copy of the page says that no orbits
have been collected. For real ones locally, run

```
python tools/live/satellites.py app/data/sky/satellites.json    # at most once every two hours; do not commit it
```

GitHub stops scheduled workflows in a public repository after 60 days without activity; **Enable workflow** on
its page in the Actions tab starts it again.

**How positions are computed.** `app/js/satellites.js` runs SGP4, the model these orbits are made for, from an
unmodified copy of the needed parts of [satellite.js](https://github.com/shashwatak/satellite-js) 7.2.0
(`app/js/vendor/satellite/`, MIT licence). SGP4 for 17,000 satellites takes too long for every frame, so each one
is computed every so often and moved along its orbit in between, never more than 2″ from the exact answer.

**How it is checked.** `tools/live/satellites.py --check` also asks JPL Horizons, which follows about twenty
of these satellites independently, where they are over the next day. The page agreed to within 0.1 km in distance
and 0.007° in direction (0.015° for Chandra), most of that being JPL's correction for the Earth's motion.

**Limits worth knowing.** An orbit is good for about a week, so satellites are only shown within a week of the
last collection; the legend says when they are not. Dead satellites, rocket stages and debris are not included,
and classified satellites are not published. Whether you could see one with your own eyes (it has to be sunlit,
in a dark sky) is not worked out.

## Acknowledgements

- Satellite orbits: CelesTrak (Dr. T.S. Kelso), from the public catalogue of the US Space Force. Positions:
  satellite.js by Shashwat Kandadai and contributors (MIT licence).
- This research made use of hips2fits, a service provided by CDS.
- This research has made use of the SIMBAD database, operated at CDS, Strasbourg, France
  (Wenger et al. 2000, A&AS 143, 9).
- Webb images: ESA/Webb, NASA, CSA and STScI, each with its own credit (CC BY 4.0), from the CDS HiPS
  "JWST Outreach images" (ODbL) or this site's own copies.
- Rubin images: RubinObs/NOIRLab/SLAC/NSF/DOE/AURA (CC BY 4.0), from the CDS HiPS
  "NSF–DOE Vera C. Rubin Observatory First Look" (ODbL) or this site's own copies.
- Star chart: Hipparcos stars (XHIP, Anderson & Francis 2012), the IAU constellation figures and
  José R. Vieira's Milky Way Outline Catalog, as prepared by Olaf Frohn for d3-celestial.

## Architecture notes

- **Browser-only.** Both services answer with `Access-Control-Allow-Origin: *`, so the page calls
  them directly from `fetch()`; there is nothing to proxy and nothing to deploy.
- **Service adapters** live in `app/js/services/`: `hips2fits.js` builds cutout URLs and fetches
  the image bytes; `simbad.js` builds the ADQL and parses TAP JSON; `http.js` is the shared fetch
  plumbing (one 30 s timeout per request; every failure becomes an error naming the service and
  the HTTP status). None of them touches the DOM, so a new provider is a new module, not a UI change.
- **When hips2fits does not answer**, `cutouts.js` has the same picture drawn in the browser: `hips.js` works out
  which HEALPix tiles of the survey the field covers, fetches those plain files from the CDS image server and
  reprojects them pixel by pixel. hips2fits is always asked first; the tiles come in when it fails, or after 5 s of
  silence (1 s for ten minutes after a failure), and a note above the picture says so. All three surveys, that Webb HiPS and
  the two Rubin First Look images are covered. Compared with hips2fits's own cutouts for 15 fields (both poles,
  RA 0, the edges of the HEALPix caps, 0.05° to 10°, each survey), stars fall within a pixel of the same place,
  most of it a constant half pixel from how the two define the centre. hips2fits also stretches each picture's contrast; these
  keep the survey's own colours.
- **Failures at CDS are said to be CDS's.** An outage there (no answer, a timeout, HTTP 404, 429 or 5xx) is reported
  as CDS not sending pictures or SIMBAD being down, with what CDS answered and a link to its site; a request CDS
  refuses, or a device that is offline, has its own message.
- **Image via `fetch()` + blob URL** rather than a bare `<img src>`: an HTTP error can then be
  reported with its status instead of a silent broken image. The previous blob URL is revoked
  before a new one is assigned.
- **Text inputs with native validation off** (`novalidate`): RA `400` produces a visible message in
  a `role="alert"` element and no request, rather than a browser tooltip that automation cannot see.
- **`TOP` on every ADQL query** (200 rows, 500 census groups): without it SIMBAD silently truncates
  at 50,000 rows, and a 5° cone on the Galactic centre holds about 927,000 objects.
- **Two catalogue queries per Explore**, in parallel: the 200 most-referenced objects
  (`ORDER BY nbref DESC`) and a `GROUP BY` type census whose sum is the field total shown above
  the table. Sorting the table by separation is done in the browser, with no new request.
- **Presets are data.** `js/presets.js` fetches `data/presets.json` and fills the select (one
  `<optgroup>` per category behind a `Custom` first option); typing in RA/Dec/FoV switches to Custom
  and stores the values in `localStorage` (`samaa.custom`, `samaa.lastPreset`), so they survive a
  reload. The filter box hides and disables non-matching options client-side.
