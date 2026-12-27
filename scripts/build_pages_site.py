#!/usr/bin/env python3
"""
Assemble the combined GitHub Pages _site directory:
- _site/        <- main branch (production)
- _site/preview <- dev branch (live HTTPS staging preview)
"""

import os
import shutil
import sys

EXCLUDE_NAMES = {
    ".git",
    ".github",
    ".gitignore",
    ".assetsignore",
    "wrangler.jsonc",
    "scripts",
    "scratch",
    "serverless",
    "test_suite.html",
}


def should_ignore(_dir: str, names: list[str]) -> set[str]:
    ignored = set()
    for name in names:
        if name in EXCLUDE_NAMES or name.endswith(".md") or name.endswith(".py"):
            ignored.add(name)
    return ignored


def copy_site(src: str, dst: str) -> None:
    if os.path.exists(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst, ignore=should_ignore)


def stamp_preview_html(preview_index: str) -> None:
    with open(preview_index, "r", encoding="utf-8") as f:
        html = f.read()

    if 'name="robots"' not in html:
        html = html.replace(
            "<head>",
            '<head>\n  <meta name="robots" content="noindex, nofollow">',
            1,
        )

    html = html.replace(
        'id="appVersionBadge"',
        'id="appVersionBadge" data-prefix="preview-v"',
        1,
    )
    html = html.replace(
        'title="Application build version">v',
        'title="Staging preview build (dev branch)">preview-v',
        1,
    )

    with open(preview_index, "w", encoding="utf-8") as f:
        f.write(html)


def main() -> int:
    main_dir = sys.argv[1] if len(sys.argv) > 1 else "site_main"
    dev_dir = sys.argv[2] if len(sys.argv) > 2 else "site_dev"
    out_dir = sys.argv[3] if len(sys.argv) > 3 else "_site"

    copy_site(main_dir, out_dir)
    preview_dir = os.path.join(out_dir, "preview")
    copy_site(dev_dir, preview_dir)
    stamp_preview_html(os.path.join(preview_dir, "index.html"))
    print(f"Built combined Pages site in {out_dir} (production + /preview/ staging)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
