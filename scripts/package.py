#!/usr/bin/env python3
"""Build the per-platform plugin archives from the plugin source.

The plugin program is a single Node.js script (`main.js`), identical on
every platform. Each archive contains it at the root; Winc extracts the
archive for the current system into `<plugin folder>/.winc-bin` and runs
`node ${plugin:dir}/.winc-bin/main.js`.

Archives are written deterministically (fixed timestamps, sorted entries,
fixed modes), so the sizes and SHA-256 digests declared in `plugin.json`
under `main.binaries` can be computed locally and reproduced byte-for-byte
by GitHub Actions from the same source.

Modes:
  (default)          build the six archives into the output directory
  --verify           build them and check them against plugin.json main.binaries
  --update-manifest  build them and rewrite main.binaries in plugin.json
"""

import argparse
import hashlib
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLUGIN_DIR = ROOT / "plugins" / "send-to-terminal"
MANIFEST = PLUGIN_DIR / "plugin.json"
REPOSITORY = "issakk/winc-send-to-terminal"
TARGETS = (
    "macos-arm64",
    "macos-x64",
    "linux-arm64",
    "linux-x64",
    "windows-arm64",
    "windows-x64",
)
TIMESTAMP = (1980, 1, 1, 0, 0, 0)


def build(target, output):
    archive = output / ("send-to-terminal-%s.zip" % target)
    info = zipfile.ZipInfo("main.js", TIMESTAMP)
    info.create_system = 3
    info.external_attr = (0o100000 | 0o644) << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
        bundle.writestr(info, (PLUGIN_DIR / "main.js").read_bytes())
    return archive


def expected_url(version, name):
    return "https://github.com/%s/releases/download/v%s/%s" % (
        REPOSITORY,
        version,
        name,
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", "-o", default="dist", help="output directory")
    parser.add_argument("--json", action="store_true", help="print sizes and digests as JSON")
    action = parser.add_mutually_exclusive_group()
    action.add_argument(
        "--verify",
        action="store_true",
        help="check built archives against plugin.json main.binaries",
    )
    action.add_argument(
        "--update-manifest",
        action="store_true",
        help="rewrite plugin.json main.binaries from the built archives",
    )
    args = parser.parse_args(argv)

    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    results = []
    for target in TARGETS:
        archive = build(target, output)
        data = archive.read_bytes()
        results.append(
            {
                "target": target,
                "name": archive.name,
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
        )

    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    version = manifest["version"]

    if args.update_manifest:
        manifest["main"]["binaries"] = {
            item["target"]: {
                "url": expected_url(version, item["name"]),
                "sha256": item["sha256"],
                "size": item["size"],
            }
            for item in results
        }
        MANIFEST.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print("Updated %s main.binaries (version %s)" % (MANIFEST.relative_to(ROOT), version))

    if args.verify:
        declared = manifest.get("main", {}).get("binaries", {})
        problems = []
        for item in results:
            entry = declared.get(item["target"])
            if entry is None:
                problems.append("missing %s in plugin.json" % item["target"])
                continue
            if entry.get("sha256") != item["sha256"] or entry.get("size") != item["size"]:
                problems.append(
                    "%s differs: manifest %s/%s, built %s/%s"
                    % (item["target"], entry.get("sha256"), entry.get("size"),
                       item["sha256"], item["size"])
                )
            if entry.get("url") != expected_url(version, item["name"]):
                problems.append("%s url differs: %s" % (item["target"], entry.get("url")))
        for target in sorted(set(declared) - {item["target"] for item in results}):
            problems.append("unexpected %s in plugin.json" % target)
        if problems:
            for problem in problems:
                print("verify: " + problem, file=sys.stderr)
            return 1
        print("Verified plugin.json main.binaries against %d archives" % len(results))

    if args.json:
        print(json.dumps(results, indent=2))
    elif not args.verify and not args.update_manifest:
        for item in results:
            print("%s  %d  %s" % (item["name"], item["size"], item["sha256"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
