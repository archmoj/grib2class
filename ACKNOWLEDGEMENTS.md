# Acknowledgements

grib2class exists on top of other people's and organizations' work.
This is a short, human version of that list.

## Lewis Poulin, Canadian Meteorological Centre

The author would like to acknowledge the assistance from Mr. Lewis Poulin at
the Canadian Meteorological Center for his assistance between 2014 and 2016 in
learning more about deterministic and ensemble numerical weather forecast datasets,
summarized in part in his presentation,
["Weather Forecast Data an Important Input into Building Management Systems"](https://oaktrust.library.tamu.edu/server/api/core/bitstreams/7097814d-d58f-444b-a978-e1ae4dd6523e/content)
(ESL-IC-13-10-34), at the 2013 International Conference for Enhanced Building
Operations, Montreal, 2013 — archived by Texas A&M's Energy Systems
Laboratory, since the original `collaboration.cmc.ec.gc.ca` link (Environment
Canada's internal collaboration portal) is no longer reachable from outside
Environment Canada's own network.

## The meteo.io team

grib2class is a direct JavaScript port of
[`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)'s
own Processing/Java `GRIB2CLASS` decoder, made available by members of
the [Plotly.js](https://github.com/plotly/plotly.js) team under the
name [meteo.io](https://www.hackworks.com/en/meteohack/teams/meteoio)
during [METEOHACK](https://www.hackworks.com/en/meteohack), hosted by
the Meteorological Service of Canada (MSC), part of Environment and
Climate Change Canada (ECCC), 2019, Montréal, Québec, Canada -
including, among that team, former Plotly.js engineers
[Étienne Tétreault-Pinard](https://github.com/etpinard) and
[Antoine Roy-Gobeil](https://github.com/antoinerg).

## Other thanks

- **Environment and Climate Change Canada (ECCC)** and the
  **Meteorological Service of Canada (MSC)**, for publishing
  GDPS/GEPS, RDPS/REPS, HRDPS, GDWPS/RDWPS, and RDPA/HRDPA openly on
  MSC Datamart, free of charge.
- **NOAA/NCEP**, for publishing GFS, HRRR, RAP, GEFS, REFS, and GLWU
  openly on NOMADS, free of charge.
- **[OHIF](https://github.com/OHIF/image-JPEG2000)** and the
  **Mozilla Foundation**, whose pdf.js-derived JPX codec
  `vendor/jpeg2000/jpx.js` decodes this project's JPEG2000-packed
  (Template 5.40) grids - see `license.md` for its own license.
- **[`pngjs`](https://www.npmjs.com/package/pngjs)**, the pure-JavaScript
  PNG library this project's own test suite uses to exercise the
  PNG-packed (Template 5.41) decode path for real.
- **[libaec](https://github.com/MathisRosenhauer/libaec)** (Mathis
  Rosenhauer, Moritz Hanke, Joerg Behrens, Luis Kornblueh), the reference
  C implementation of the CCSDS 121.0-B-3 (adaptive entropy/Rice coding)
  algorithm this project's own `ccsdsDecoder.js` is an independent,
  from-scratch JavaScript port of - studied in detail to get the
  algorithm right, though no code was copied. `test/ccsds_vectors/`
  bundles a small subset of libaec's own official CCSDS 121B2 reference
  test data (`data/121B2TestData/`), used in `test/ccsdsDecoder.test.js`
  to verify `ccsdsDecoder.js` decodes bit-exact against the published
  reference vectors; libaec, test data included, is BSD-2-Clause
  licensed - see its own `LICENSE.txt`.
- **[Node.js](https://nodejs.org/)** and its built-in
  **[`node:test`](https://nodejs.org/api/test.html)** runner, and
  **[ESLint](https://eslint.org/)**, for the runtime and tooling this
  project is written, tested, and linted with.
- **[GitHub](https://github.com/)**, for hosting this repository free
  of charge.
- **[Claude](https://www.anthropic.com/claude)**, Anthropic's AI
  model, for assistance across this project's development - porting
  and fixing bugs, extending test coverage against real sample data,
  vendoring and wiring up the JPEG2000 decoder, and writing
  documentation.
- And everyone who files an issue, opens a pull request, or just uses
  this project and shares feedback. Thank you.

This list is kept by hand and likely incomplete somewhere. If your
name, project, or work should be here and isn't, please open an issue
or a pull request - it'll be added.
