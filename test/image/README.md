# Image regression tests

`test/imageRenderSamples.test.js` (run as part of `npm test`) renders
all 21 real sample domains in `test/grib2_samples/` and pixel-compares
each one against its committed baseline here, to catch an unintended
regression in the decoder or the renderer (a scan-direction flip like
the one `test-support/basicPlotRender.js` was fixed for, a projection
or packing bug that silently changes the output, etc) - the same idea
as `solarchvision_bim`'s own `test/image/` pipeline, using
[`pixelmatch`](https://www.npmjs.com/package/pixelmatch) (the same
library [plotly.js](https://github.com/plotly/plotly.js)'s own
`test/image/compare_pixels_test.mjs` uses) in place of that project's
Python/Pillow/numpy script, since this is a plain Node/`canvas`
pipeline with no GPU/Xvfb/sharding concerns to work around.

`test/postprocessImage.test.js` (also run as part of `npm test`) shares
this exact same pipeline, baseline/actual/diff/new-baseline directories
and `UPDATE_BASELINE=1` convention included, but for `postprocess.js`'s
own flat, globe and local-view renderers instead of the plain flat/grid
render above (that one is native-resolution with no overlay at all; this
one is a fixed 600x600 composite, data layer plus overlay), on real ECCC
domains (see that file's own header comment):

- `postprocess-flat-<domain>.render.png` - GEPS, GDPS, RDPS, HRDPS,
  GDWPS, each composited at a fixed 600x600 (the grid's own native
  aspect ratio letterboxed into that square, matching the demo's own
  `object-fit: contain` CSS) with its own contour line
  (`drawFlatContour`) drawn on top.
- `postprocess-globe-<domain>.render.png` - the same five domains, each
  composited at a fixed 600x600 with its own contour line
  (`drawGlobeContour`) AND lat/lon graticule (`drawGlobeGraticule`) drawn on
  top.
- `postprocess-local-range-<domain>.render.png` - GEPS, GDPS, RDPS,
  HRDPS, each a 600x600 "Local-Range" (fit-mode)
  `renderGridToLocalCanvas` render, a 200km radius centered on Toronto,
  with `drawLocalCrosshair` marking that center point.
- `postprocess-base-range-<domain>.render.png` - the same four domains'
  local view's OTHER panel, "Base-Range" (windowed mode: a fixed half of
  the file's own overall scale, no per-window stretch), same 200km
  radius and center, with its own `drawLocalContour` (threshold = the
  window's own real mean value) and the same crosshair composited on top.
- `postprocess-local-range-Lakes.render.png` /
  `postprocess-base-range-Lakes.render.png` - the same two panels again,
  same 200km/Toronto view, but composited from THREE separately-gridded
  Great Lakes wave domains (Lake-Erie, Lake-Huron-Michigan, Lake-Ontario
  - Lake-Superior doesn't reach this far north of Toronto) instead of
  one of the five named model domains above, since no single
  `Lake-*.grib2` file has more than one lake's own water in it (see
  `test/postprocessImage.test.js`'s own `LAKE_DOMAINS` comment). Colored
  against one shared physical scale (pooled across all three lakes'
  local windows), not each lake's own independent range, so a given
  color means the same wave height everywhere in the image. The
  base-range+contour version's contour line only actually shows up on
  Lake-Huron-Michigan for the bundled sample data - see that file's own
  `renderLakesBaseRangeWithContour` comment for why that's a real
  property of this particular view/date, not a bug.

These prefixes keep these from ever colliding with this file's own plain
`<domain>.render.png` names. Every one of the baselines above also has a
colorbar composited below the render itself - the gradient
(`renderColorbar`) stretched across the full width, with min/mid/max
value labels drawn via `ctx.fillText()` using a font vendored at
`test/fonts/` (see `test/postprocessImage.test.js`'s own header comment
on why a specific bundled font file, not the host's own fontconfig
default, is needed to keep these labels close to pixel-identical across
machines). The font file alone doesn't pin the rasterizer underneath it
though - different machines' own `canvas` native builds (cairo/
freetype/fontconfig) can still antialias the same glyph a pixel or two
differently - so `compareAgainstBaseline` allows a small, fixed number
of differing pixels (`ALLOWED_DIFF_PIXELS`, see that same comment) on
top of the exact match below, rather than requiring literally zero.

- **`baseline/`** - the committed reference PNG per domain, full native
  resolution (one pixel per grid point). Also what
  [`README.md`'s own "Example renders" gallery](../../README.md#example-renders)
  links to.
- **`actual/`** - not committed (see `.gitignore`). Written only when a
  domain's fresh render doesn't match its baseline, so there's a real
  file to look at; deleted again on a passing run.
- **`diff/`** - not committed either. A `pixelmatch`-drawn image
  highlighting exactly which pixels differed, written alongside
  `actual/` on the same mismatch.
- **`new-baseline/`** - not committed either. The review-ready candidate
  set: exactly the domains that failed (a real pixel mismatch *or* no
  baseline existing yet), each written under the same
  `<domain>.render.png` name `baseline/` itself uses, so the ones worth
  a look drop straight in - same convention as `solarchvision_bim`'s own
  `test/image/new-baseline/`. See "Reviewing a failure" below.

This pipeline is fully deterministic (no fonts, no antialiasing, no
GPU-dependent rasterization - just a numeric decode and a fixed
colorscale written straight into an `ImageData` buffer), so unlike
`solarchvision_bim`'s own OpenGL-rendered baselines, a passing run is
expected to match its baseline **exactly**, pixel for pixel - the
default comparison asserts zero differing pixels, not a tolerance
threshold.

## Reviewing a failure

There's no separate "update baselines" job in CI - a missing baseline
(a brand new domain) and a notable diff (a real regression, *or* a
rendering change that's actually fine) both make
`imageRenderSamples.test.js` fail, which is exactly when there's
something worth a human looking at. When that happens, the same test
also writes that domain's fresh render into
`test/image/new-baseline/<domain>.render.png` - named to drop straight
into `test/image/baseline/` once reviewed, so you're not hunting
through every domain's image to find the handful that actually failed.
In CI, the `image-tests.yml` workflow uploads `new-baseline/` + `actual/`
+ `diff/` together as the `new-baselines` artifact only `if: failure()`:
download it, start with `new-baseline/`, look at the images (and their
diffs against whatever baseline did exist, if any - `actual/`/`diff/`
are still there for that context), and commit the ones that are
actually correct into `test/image/baseline/` - a bug would otherwise get
silently baked in as "correct" if this weren't reviewed by eye first.
Same convention, same artifact name, as `solarchvision_bim`'s own
`test/image/` pipeline.

## Updating a baseline on purpose

When a change is expected to change every (or most) render - a real
decode fix, like the scan-direction one above - reviewing one
`new-baseline/` candidate at a time is more friction than this
pipeline's full determinism calls for. Review the new output in
`actual/`/`diff/`/`new-baseline/` from a normal run first, then
regenerate every baseline in one go instead:

```sh
UPDATE_BASELINE=1 npm test
```

This writes straight to `baseline/<domain>.render.png` instead of
comparing against it (the test still passes either way - this mode is
for deliberately accepting new output, not for detecting a regression).
Review the diff with `git diff --stat test/image/baseline/` and the
images themselves before committing.
