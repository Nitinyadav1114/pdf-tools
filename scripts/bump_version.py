#!/usr/bin/env python3
"""
Stamp a CalVer version (YYYY.MM.DD.NNNNN in IST / Asia/Kolkata) across:
- version.json
- sw.js (CACHE_NAME)
- index.html (#appVersionBadge)
"""

import argparse
import datetime
import json
import os
import re
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
CALVER_RE = re.compile(r"^\d{4}\.\d{2}\.\d{2}\.\d{5}$")


def compute_version(run_number: int) -> tuple[str, str]:
    now_ist = datetime.datetime.now(IST)
    version = f"{now_ist:%Y.%m.%d}.{int(run_number):05d}"
    return version, now_ist.isoformat(timespec="seconds")


def bump_files(version: str, released_at: str) -> None:
    if not CALVER_RE.match(version):
        raise ValueError(f"Invalid CalVer version format: {version!r}")

    # 1. version.json
    version_path = os.path.join(REPO_ROOT, "version.json")
    payload = {
        "version": version,
        "releasedAt": released_at,
        "channel": "production",
    }
    with open(version_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
        f.write("\n")

    # 2. sw.js
    sw_path = os.path.join(REPO_ROOT, "sw.js")
    with open(sw_path, "r", encoding="utf-8") as f:
        sw_content = f.read()
    new_sw, sw_count = re.subn(
        r"const CACHE_NAME = 'pdf-tools-[^']+';",
        f"const CACHE_NAME = 'pdf-tools-{version}';",
        sw_content,
        count=1,
    )
    if sw_count != 1:
        raise RuntimeError("Could not locate CACHE_NAME declaration in sw.js")
    with open(sw_path, "w", encoding="utf-8") as f:
        f.write(new_sw)

    # 3. index.html footer badge
    index_path = os.path.join(REPO_ROOT, "index.html")
    with open(index_path, "r", encoding="utf-8") as f:
        html_content = f.read()
    new_html, html_count = re.subn(
        r'(<span id="appVersionBadge"[^>]*>)v[^<]+(</span>)',
        rf"\g<1>v{version}\g<2>",
        html_content,
        count=1,
    )
    if html_count != 1:
        raise RuntimeError("Could not locate #appVersionBadge in index.html")
    with open(index_path, "w", encoding="utf-8") as f:
        f.write(new_html)


def main() -> int:
    parser = argparse.ArgumentParser(description="Bump PDF Tools CalVer version")
    parser.add_argument("--run-number", type=int, default=1, help="Monotonic build/run number")
    parser.add_argument("--version", type=str, default="", help="Explicit CalVer version override")
    parser.add_argument("--github-output", type=str, default="", help="Path to GITHUB_OUTPUT file")
    args = parser.parse_args()

    now_ist = datetime.datetime.now(IST)
    if args.version:
        version = args.version.strip()
        released_at = now_ist.isoformat(timespec="seconds")
    else:
        version, released_at = compute_version(args.run_number)

    bump_files(version, released_at)
    print(f"Stamped version: {version} (releasedAt={released_at})")

    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as out:
            out.write(f"version={version}\n")
            out.write(f"released_at={released_at}\n")

    return 0


if __name__ == "__main__":
    sys.exit(main())
