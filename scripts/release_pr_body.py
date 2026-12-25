#!/usr/bin/env python3
"""Generate markdown Release PR body for dev -> main."""

import subprocess
import sys


def main() -> int:
    if len(sys.argv) < 2:
        raise SystemExit("Usage: release_pr_body.py <version>")
    version = sys.argv[1].strip()
    log = subprocess.check_output(
        ["git", "log", "origin/main..origin/dev", "--oneline", "--no-merges"],
        text=True,
    ).strip()
    lines = [f"- {line}" for line in log.splitlines() if line.strip()]
    changelog = "\n".join(lines) if lines else "- Sync tested changes from dev"

    print(
        f"""## Release `v{version}`

Automated promotion PR from `dev` after all CI checks passed.

### Included Changes
{changelog}

### Release Metadata
- **CalVer (IST)**: `{version}`
- **Service Worker Cache**: `pdf-tools-{version}`
- **Target**: `main` (live GitHub Pages)"""
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
