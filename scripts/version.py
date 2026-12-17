#!/usr/bin/env python3
"""Check the release version or update all package and page versions together."""
import argparse
from pathlib import Path
import re
import tomllib

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--set", dest="new", metavar="VERSION")
parser.add_argument("--tag", help="Expected tag, including the v prefix")
args = parser.parse_args()
version = tomllib.loads((root / "Cargo.toml").read_text())["package"]["version"]
target = args.new or version
if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}(?:-rc\.[1-9][0-9]*)?", target):
    parser.error("Expected X.Y.Z or X.Y.Z-rc.N")
if args.tag and args.tag != "v" + target:
    parser.error(f"Expected tag v{target}, got {args.tag}")

updates = {}


def replace(path, marker, replacement):
    text = path.read_text(encoding="utf-8")
    if text.count(marker) != 1:
        parser.error(f"{path.relative_to(root)} does not match version {version}")
    updates[path] = text.replace(marker, replacement)


for directory in [root, root / "review", root / "web"]:
    manifest = directory / "Cargo.toml"
    package = tomllib.loads(manifest.read_text())["package"]
    if package["version"] != version:
        parser.error(f"{manifest} does not match version {version}")
    for path in [manifest, directory / "Cargo.lock"]:
        prefix = f'name = "{package["name"]}"\nversion = "'
        replace(path, prefix + version + '"', prefix + target + '"')
replace(root / "web/index.html", f'<span id="app-version">v{version}</span>',
        f'<span id="app-version">v{target}</span>')
if args.new:
    for path, text in updates.items():
        path.write_text(text, encoding="utf-8")
print(target)
