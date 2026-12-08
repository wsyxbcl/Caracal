#!/usr/bin/env python3
"""Fixtures made from tables that are not in the repository.

    python3 fixtures.py <local.json> <fixture filename> ...

Each is written as the session that first built the suites wrote it (the
commands are in web/test/README.md under "Provenance"). They land beside the
suites that read them and are ignored by git.
"""
import csv
import json
import pathlib
import shutil
import sys
import zipfile

here = pathlib.Path(__file__).resolve().parent
cfg = json.loads(pathlib.Path(sys.argv[1]).read_text())
e2e, unit = here / "e2e", here / "unit"


requested = set(sys.argv[2:])


def needed(target, *keys):
    """Build a requested fixture only when its source paths are available."""
    if target.name not in requested or any(not cfg.get(key) or not pathlib.Path(cfg[key]).exists() for key in keys):
        return False
    sources = [cfg[key] for key in keys]
    return not target.exists() or any(pathlib.Path(s).stat().st_mtime > target.stat().st_mtime for s in sources)


# as-tags.csv: the rows of a tags table that name a species.
if needed(e2e / "as-tags.csv", "asTags"):
    with open(cfg["asTags"], encoding="utf-8-sig") as src, open(e2e / "as-tags.csv", "w", encoding="utf-8", newline="") as out:
        rows = csv.reader(src)
        writer = csv.writer(out)
        writer.writerow(next(rows))
        for row in rows:
            if row[6]:
                writer.writerow(row)

# events.csv: an events table with taxonomy, coordinates and camera days, as it is.
if needed(e2e / "events.csv", "asEvents"):
    shutil.copyfile(cfg["asEvents"], e2e / "events.csv")

# bridge-table.csv: the tags table with real media, plus one row whose file is gone.
if needed(e2e / "bridge-table.csv", "table", "media"):
    gone = cfg["media"].rstrip("/") + '/地青/DQ6061/Gone 9999.JPG.xmp,Gone 9999.JPG.xmp,image/jpeg,2023-02-09 10:00:00,"","",Fox,"","","","","","","",""\n'
    (e2e / "bridge-table.csv").write_bytes(pathlib.Path(cfg["table"]).read_bytes() + gone.encode())

# big-extra-sheet.xlsx: a trap_info workbook with a 15 MB second sheet added.
if needed(unit / "big-extra-sheet.xlsx", "trapInfo"):
    with zipfile.ZipFile(cfg["trapInfo"]) as zin, zipfile.ZipFile(unit / "big-extra-sheet.xlsx", "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            zout.writestr(item, zin.read(item.filename))
        big = "<worksheet><sheetData>" + "".join(
            f'<row r="{i}"><c r="A{i}" t="inlineStr"><is><t>x{i}</t></is></c></row>' for i in range(1, 200000)
        ) + "</sheetData></worksheet>"
        zout.writestr("xl/worksheets/sheet2.xml", big)
