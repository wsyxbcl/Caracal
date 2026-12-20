# Checks of the Caracal page

```bash
npm --prefix web/test ci          # from the repository root
node web/test/run.mjs             # everything
node web/test/run.mjs opener map  # some of it
node web/test/run.mjs --list      # what there is, and what each suite needs
```

`run.mjs` is the one entry point. It runs `cargo test` for the two crates, the
checks that need no browser (`unit/`, `folder-alignment.mjs`), and then the
browser suites (`e2e/`). For those it serves `web/` on a free port, starts a
headless Chromium on port 9223, and builds and starts a stand-in for Waxbill's
local source on port 8799; all three stop when the run ends. A Chromium already
listening on 9223 is used as it is.

Build both WebAssembly packages first ("Build" in the top-level README): the
run serves `web/pkg` and `web/pkg-review` as they are on disk.

A suite prints `ok` and `FAIL` lines. It passes when there is no `FAIL`, it
ends without an error, and it prints as many `ok` lines as `run.mjs` expects of
it. A failed suite's whole output is kept in `out/<name>.log`.

## Data that is not in the repository

Most suites open real tables and real media, which are not committed. Their
paths are read from `web/test/local.json` (copy `local.example.json`); git
ignores it. `fixtures.py` then writes what the suites read (`e2e/as-tags.csv`,
`e2e/events.csv`, `e2e/bridge-table.csv`, `unit/big-extra-sheet.xlsx`), also
ignored. The runner prepares only the files used by selected suites with available input paths. It reports a missing input as `skip`. If the stand-in has its inputs but fails to build or start, its suites fail and the runner exits with a nonzero status. Unknown suite names also produce a nonzero exit.

| key | what it is | used by |
| --- | --- | --- |
| `table`, `media` | a tags table whose paths lie under `media`, with the photos, videos and XMP sidecars there (two collections, 地青 and 娘拉乡; the suites name files in them) | opener, fail, level, recall, review, media, media-fail, copy-folder, subset, and every suite that needs the stand-in |
| `asTags` | a large tags table (20 MB), of which the rows with a species are kept | summary, activity, info, card, species-reopen, link-prompt, side |
| `asEvents` | its `events_species_30m_LR_complete.csv`: events with taxonomy, coordinates and camera days | activity, card, empty, map, facet |
| `taglist`, `taglistOld` | the taglist of 2026-10-22 (with protection levels) and the one of 2026-07-02 | summary, activity, side-tables; info, side |
| `trapInfo`, `trapInfo2` | two filled-in trap_info workbooks | info, sheet, side-tables, side |
| `waxbillSrc` | a checkout of Waxbill: its `src/bridge.rs` is compiled, unchanged, into the stand-in | bridge, copy, highlight, mfilter, nav, save, select, viewer-side, link-prompt |

The synthetic quality and writeback-ui browser suites run from the repository
alone. The writeback suite starts a temporary HTTP endpoint and checks the
actual requests for legacy and batch sessions, including a 156-file submission,
partial failure, edits during a request, retry, disconnect and undo. It also checks
batch species edits, restored notes, per-row attributes, CSV-only export,
keyword and note filters, filmstrip navigation and annotation paste with undo. It does
not write real XMP files. Run `node web/test/run.mjs --no-native writeback writeback-ui`
to check both the receipt parser and the browser workflow.
The expected counts for data-dependent tests are for the tables named in the
maintainer's `local.json`; other tables will give other numbers. `map` also
needs the internet, for map tiles.

Two suites lean on another: `recall` and `copy-folder` read the folder that
`media` copies into the browser's private storage, so when running them alone,
name `media` too (`node run.mjs media recall`).

## Provenance

These suites were written between 2026-10-12 and 2026-10-26, in a session's
temporary folder, and run before every commit of that period. They were never
committed, and the folder was emptied. On 2026-11-11 they were rebuilt from the
session's transcript: every command that had created or changed one of them
was run again, in order, in a sandbox that could write nowhere else. Nothing
was retyped from memory.

What that gives, and how it was checked:

- **The 29 browser suites, the four unit checks and the fixtures are
  recovered**, as the last version the transcript holds. For 28 suites the
  transcript also holds the count of `ok` lines of the last run, and each
  recovered file contains that many checks; `run.mjs` expects those counts.
  `copy-folder` had no recorded count, and `map` was last counted against the
  live site (15); from a local address it runs three more checks (18). The three fixtures built from real
  tables came out byte for byte the same as before.
- **Changed by hand afterwards, and only this:** paths on the author's machine.
  Nine suites named one (a taglist, a workbook, the media folder, the
  temporary folder itself); those 17 lines now read the path from the
  environment `run.mjs` sets, or import the page's modules by a relative path.
  The stand-in's `main.rs` included Waxbill's `bridge.rs` by absolute path; it
  is now a link `run.mjs` makes.
- **Reconstructed, not recovered:** `run.mjs`, `fixtures.py` and this file.
  Before, the server, the browser and the stand-in were started by hand, and
  the suites were run by shell loops typed into the session. `fixtures.py`
  repeats the commands that first built each fixture.
- **Not brought over:** one-off probes and screenshot scripts, and the suites
  of the `experiment/rde` branch.

First run from the repository, 2026-11-11 at `f1b7d73`: all 36 passed (two
native, five without a browser, 29 suites). One thing to know: in one run of
four, `map` failed its check that a refused 天地图 gives way to 高德 (the tiles
loaded instead). It has not been looked into.

## Writing a suite

A suite is a plain script: it opens a tab through the browser's debugging port,
drives the page, and prints `ok  <name>` or `FAIL  <name>  — <what it saw>`
for each check. Copy the head of a neighbour. Then add it to `SUITES` in
`run.mjs` with what it needs and, once it passes, its count.

Things that cost time before:

- A check compares against what the suite itself put on the page, or a number
  read from the table it opened; never a number remembered from another run.
- `Network.setCacheDisabled` does nothing before `Network.enable`.
- A `window.confirm` (adding a new species asks) blocks every later
  `Runtime.evaluate` until it is answered through `Page.javascriptDialogOpening`.
- The file chooser cannot be opened headlessly: set files with
  `DOM.setFileInputFiles`, and stub `click()` on the input where the page
  calls it.
- A folder the page "picks" is the browser's private storage
  (`navigator.storage.getDirectory()`), with `showDirectoryPicker` stubbed to
  return it.
- 天地图 refuses tiles to addresses other than the live site; `map` adds the
  live site's `Referer` to those requests through the `Fetch` domain.
- Chrome writes a download to an absolute path only; a relative one lands in
  the directory the browser was started from.

### Media model performance

After rebuilding the release review WASM, run `node web/test/review-perf.mjs`
from the repository root. This optional benchmark uses synthetic rows only.
It reports model timings, history size and WASM memory, without DOM rendering
or browser storage. See [the reference measurements](../../docs/media-annotation.md).

### Viewer interaction benchmark

Run `node web/test/run.mjs --no-native viewer-perf writeback-ui` with the
review WASM built. No private dataset is needed. The browser test creates
50,000 records, attaches 48 in-memory files using the same 1280 × 720 JPEG,
and edits 30 consecutive photos. The timings include real click handlers,
WASM edits and synchronous browser storage. The checks require in-place
ratings, a stable background filter panel and 30 correct ratings and notes
in the table after closing. The timing values have no pass/fail thresholds.

- `rate` and `saveAndNext` measure synchronous work in milliseconds.
- `toDecode` starts at the same click as `saveAndNext` and waits for the next
  image using animation-frame polling and `decode()`. It includes frame
  scheduling. Do not add the two times together.
- `close` measures one synchronous close, including the deferred refresh.
- The output pairs are median and p95. Compare on the same browser and
  hardware. These timings do not measure real disk, network or video latency.

The writeback UI suite also delays a full-size photo read across navigation
and another across close. It verifies request reuse and object URL cleanup.
