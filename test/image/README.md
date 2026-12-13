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

This pipeline is fully deterministic (no fonts, no antialiasing, no
GPU-dependent rasterization - just a numeric decode and a fixed
colorscale written straight into an `ImageData` buffer), so unlike
`solarchvision_bim`'s own OpenGL-rendered baselines, a passing run is
expected to match its baseline **exactly**, pixel for pixel - the
default comparison asserts zero differing pixels, not a tolerance
threshold.

## Updating a baseline on purpose

When a change is expected to change these renders (a real decode fix,
like the scan-direction one above), review the new output in `actual/`
and `diff/` from a normal run first, then regenerate every baseline in
one go:

```sh
UPDATE_BASELINE=1 npm test
```

This writes straight to `baseline/<domain>.render.png` instead of
comparing against it (the test still passes either way - this mode is
for deliberately accepting new output, not for detecting a regression).
Review the diff with `git diff --stat test/image/baseline/` and the
images themselves before committing.
