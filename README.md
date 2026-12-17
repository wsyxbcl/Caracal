<p align="center">
  <img src="docs/logo.png" alt="Caracal" width="120">
</p>

<h1 align="center">Caracal</h1>

<p align="center">
  Camera-trap media <strong>timestamp</strong> visualizer — activity over time,
  time-of-day patterns, and a downloadable <code>trap_info</code> template.
  Parsing, aggregation, and rendering all run in your browser.
</p>

## Overview

Caracal is a companion to the [Serval](https://github.com/wsyxbcl/Serval)
workflow for reviewing camera-trap media timestamps and deployments. It reads a
CSV, then shows an overview heatmap across deployments, a per-deployment detail
scatter, an hour-of-day heatmap, and a deployments inventory, and it can export
a `trap_info` template.

The **Review** tab (`/#review`) is for a Serval `tags.csv`: filter its files by
media type (photo or video), species, individual, rating, deployment, folder and date, correct ratings,
species and individuals, and export a table that `serval xmp write` applies to
the XMP files. A changed file is exported with all of its rows, and an edit
`xmp write` cannot express (removing a file's last species) is refused. Edits
are kept in the browser until exported or explicitly applied via Waxbill.
You can import a maze_taglist or digiKam species list as suggestions while
labelling. Select several files to add, replace or remove a species in one
operation. Replacement keeps associated individuals. Undo rolls back the batch.

The viewer saves a file's note when you apply it, move to another file or
close the viewer. Notes stay in browser storage and in the CSV `description`
column. Editing a note updates every row for that file. Waxbill receives only
the supported XMP fields. Videos start on opening when the browser allows it.
The viewer remembers the playback speed for the current table.

Expand **Observation attributes** in the viewer to edit `count`, `sex`,
`life_stage` and `behavior` on each species row. Count is the total for that row.
Select all sexes and life stages present, then add behaviors in order of
dominance. The CSV uses `|` between values, e.g. `adult|juvenile`. Multiple
sex or stage values are a Caracal extension to Camtrap DP. Rows with the
same species and individual remain separate. These fields stay local and
export to CSV only. See the [annotation design](docs/media-annotation.md).

When a Serval table contains damaged files or missing timestamps, the import
summary lists the affected paths. Files with missing or malformed timestamps
remain available in Media. Time-based charts use the rows with valid times.

Link the folder that holds the table's photos and videos to see them in a
thumbnail grid and a viewer. Any folder above them works: the table's paths are
matched to it in the browser, and nothing is uploaded. Chrome and Edge read the
folder on demand; other browsers read it whole when it is picked.

It is built in Rust with [`polars`](https://pola.rs) and
[`charton`](https://crates.io/crates/charton), compiled to WebAssembly via
`wasm-bindgen`. The same browser bundle ships two ways:

- **Online** — a static site at <https://caracal.hinature.cn>. Nothing to
  install.
- **Offline** — the `caracal` binary serves the identical bundle from a
  local server.

The analysis runs locally. If you open a table from Waxbill, its local bridge
also supplies the media while Waxbill is open. On a write-enabled session,
choose **Export results → Write XMP** to send pending XMP changes to Waxbill.
The selection, filters and CSV download scope do not limit this operation.
Check the file and field counts before confirming the preview in Waxbill.

Only the submitted fields are replaced. Species and individual edits replace
the entire respective list for a file. Check for omitted labels if your table
is a subset, and avoid concurrent edits in other software. A rating of zero
removes the rating. Writing XMP leaves the original CSV unchanged. If a result
is unverified, download a backup of your edits and reread the sidecars before
deciding whether to submit again.

## Screenshot

![Caracal](docs/screenshot.png)

## Run

> First-time setup: the binary embeds the browser bundle from `web/pkg/` and
> `web/pkg-review/` at compile time, so build both once with `wasm-pack` (see
> [Build](#build)) before running `cargo run` on a fresh checkout.

Start the local WASM server:

```bash
cargo run
```

Or explicitly:

```bash
cargo run -- serve-wasm --bind 127.0.0.1:8787
```

## Build

See the [release checklist](docs/releases.md) and [changelog](CHANGELOG.md).

Rebuild the browser bundle (the charts, then the review model):

```bash
cd web
wasm-pack build --release --target web --out-dir pkg -- --locked
cd ../review
wasm-pack build --release --target web --out-dir ../web/pkg-review -- --locked
```

Build the native binary:

```bash
cd ..
cargo build --release --locked
```

The review model has its own tests, and a round-trip test against Serval that
needs a table whose paths exist on your machine:

```bash
cd review
cargo test
CARACAL_ROUNDTRIP_TABLE=/path/to/tags.csv SERVAL_BIN=serval \
  cargo test --test roundtrip -- --ignored
```

How a picked folder is aligned to the table's paths is tested in Node, against
the shipped worker:

```bash
node web/test/folder-alignment.mjs
```
