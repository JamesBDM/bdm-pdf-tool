# Datum tests

These check the one thing in Datum that quietly ruins a job if it breaks: a saved PDF
has to show its markups in Adobe or Chrome **and** reopen in Datum with every markup
live, editable, and sitting on a clean background rather than doubled up on top of a
baked-in copy of itself.

Since v3.45 there are two more suites: the **measurement and take-off maths** a BOQ
rests on, and the **agent command API** (`window.datum`) with its guardrails.

v3.48 adds a **view** suite: sharpness at 100 / 150 / 200% display scaling, the detail
layer at high zoom, continuous view, snips, photos and print resolution.

The **offline** suite needs internet once: it opens the unmodified app, then restarts the
browser with the site and all internet names cut off and works on a PDF.

They all drive the real `BDM-PDF-Markup-Tool.html` in a real Chromium.

## Running them

You need Node 18+ and Chromium.

```bash
cd tests
npm install
npm test
```

Takes a few minutes. The last line says whether everything passed.

To run only some suites (`save`, `measure`, `agent`, `view`, `offline`):

```bash
npm test -- --only measure,agent
```

To also check that a set bigger than the old ceiling still saves:

```bash
npm test -- --large 150
```

That builds and saves a 150MB drawing set, so give it longer and a machine with
a few GB free.

On Windows the harness finds Chrome or Edge by itself. If Chromium is somewhere
unusual, point at it:

```bash
CHROMIUM_PATH=/path/to/chrome npm test
```

## What gets checked

**Round trip** — draw markups on every page, save, read the file back.

- The clean original comes back **byte-for-byte identical**.
- Every markup survives.
- The saved file opens as an ordinary PDF and the markups really are painted into the
  page, which is what an outside viewer shows.
- The saved file is smaller than the pre-v3.34 hex route would have made it, and the
  run prints both sizes so the gap is visible.
- The degraded path (too big to carry a clean copy) keeps markups editable and bakes
  nothing, so reopening can never show them twice.

**Reopen and backwards compatibility** — save, then reopen through the same code path
the user goes through.

- Reopening renders the clean original, not the baked copy.
- Saving again changes the file by a handful of bytes, not by a whole overlay. Nothing
  double-stacks and nothing grows round over round.
- Files written by older builds still open: both the compressed and uncompressed
  hex formats, with their clean source intact.

**Measurement and take-off maths** (`measure.test.mjs`): Datum's own geometry,
calibration and take-off functions, fed shapes whose answers are known by hand.

- Shoelace area on concave shapes; open runs vs closed perimeters.
- The 1:N formula, `guessScale`, and scale resolution: viewport, then page, then the
  scale borrowed from another page.
- Labels never show raw px; title-block scale reading, including a "1:100 @ A1" note
  on an A3 sheet (that sheet is 1:200).
- Every take-off type: length with markup, area with a deduction, assemblies,
  vertical with a per-shape height, volume through a second link, counts with a
  deduction, manual items, a viewport-scaled shape, an uncalibrated page.

**Agent command API** (`agent-api.test.mjs`): mostly about what the API refuses.

- No quantity on a page with no scale, a borrowed scale, a title-block scale, or an
  agent-set scale nobody has verified; a failed `scale_verify` withdraws trust.
- Crossed polygons, off-page points and shapes straddling a viewport edge are refused.
- A batch is all-or-nothing and one undo step; a failed batch even undoes a scale it set.
- Agent markups are tagged for review, and only a person can accept them.

## How it works, and the traps

The app loads pdf.js and pdf-lib from a CDN, which a test machine may not reach. The
harness copies a build of the app that points those two `<script>` tags at local files
at the **same pinned versions** and changes nothing else. If those URLs ever change in
the app, the harness throws rather than silently testing something else.

The tests call the app's own functions (`addAnnotation`, `_buildSavedPdf`,
`readBDMDataFromPdfBytes`, `loadPdf`) instead of simulating clicks. Faster, and far
less brittle when the toolbar moves.

One trap worth knowing: the app keeps its state in top-level `let` bindings, and those
are **not** properties of `window`. `page.waitForFunction(() => window.currentPdfBytes)`
waits forever. Use the bare identifier with a `typeof` guard.

The test drawings are generated, not committed: A1 sheets of linework, plus a block of
deliberately incompressible bytes standing in for embedded raster imagery. Incompressible
is the worst case for the embedded clean source, so the size figures the run prints are
a floor rather than a flattering best case. They are cached in `tests/.work/` after the
first run.
