#!/usr/bin/env python3
"""
CI Verification Suite for PDF Tools.
Runs static integrity checks (JSON, JS syntax, CalVer sync, SW precache manifest,
CSS bundle freshness) and executes the full headless browser test suite (test_suite.html).
"""

import argparse
import http.server
import json
import os
import re
import shutil
import socketserver
import subprocess
import sys
import threading

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CALVER_RE = re.compile(r"^\d{4}\.\d{2}\.\d{2}\.\d{5}$")


class QuietHTTPHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=REPO_ROOT, **kwargs)

    def log_message(self, format, *args):
        pass

    def handle(self):
        try:
            super().handle()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            pass


class RobustTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        pass


def check_json_and_version() -> str:
    print("[1/5] Validating JSON files and CalVer consistency...")
    for rel in ("manifest.json", "version.json"):
        path = os.path.join(REPO_ROOT, rel)
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if rel == "version.json":
            version = data.get("version", "")
            if not CALVER_RE.match(version):
                raise AssertionError(f"version.json version {version!r} does not match YYYY.MM.DD.NNNNN")

    with open(os.path.join(REPO_ROOT, "version.json"), "r", encoding="utf-8") as f:
        version = json.load(f)["version"]

    with open(os.path.join(REPO_ROOT, "sw.js"), "r", encoding="utf-8") as f:
        sw_content = f.read()
    expected_cache = f"const CACHE_NAME = 'pdf-tools-{version}';"
    if expected_cache not in sw_content:
        raise AssertionError(f"sw.js missing expected {expected_cache!r}")

    with open(os.path.join(REPO_ROOT, "index.html"), "r", encoding="utf-8") as f:
        html_content = f.read()
    if f">v{version}</span>" not in html_content:
        raise AssertionError(f"index.html footer badge does not match v{version}")

    print(f"      OK: CalVer {version} synced across version.json, sw.js, and index.html")
    return version


def check_sw_precache() -> None:
    print("[2/5] Verifying Service Worker ASSETS_TO_CACHE paths...")
    with open(os.path.join(REPO_ROOT, "sw.js"), "r", encoding="utf-8") as f:
        sw_content = f.read()

    match = re.search(r"const ASSETS_TO_CACHE = \[(.*?)\];", sw_content, re.S)
    if not match:
        raise AssertionError("Could not parse ASSETS_TO_CACHE from sw.js")

    entries = re.findall(r"'([^']+)'", match.group(1))
    missing = []
    for entry in entries:
        if entry == "./":
            continue
        rel = entry[2:] if entry.startswith("./") else entry
        full = os.path.join(REPO_ROOT, rel)
        if not os.path.isfile(full):
            missing.append(entry)

    if missing:
        raise AssertionError(f"sw.js ASSETS_TO_CACHE references missing files: {missing}")

    print(f"      OK: All {len(entries)} precached entries exist on disk")


def check_css_bundle() -> None:
    print("[3/5] Checking assets/css/bundle.min.css freshness...")
    sys.path.insert(0, os.path.join(REPO_ROOT, "scratch"))
    import build_production_css as css_builder

    material_symbols_css = """
.material-symbols-outlined {
  font-family: 'Material Symbols Outlined';
  font-weight: normal;
  font-style: normal;
  font-size: 24px;
  line-height: 1;
  letter-spacing: normal;
  text-transform: none;
  display: inline-block;
  white-space: nowrap;
  word-wrap: normal;
  direction: ltr;
  -webkit-font-feature-settings: 'liga';
  -webkit-font-smoothing: antialiased;
  width: 1em;
  height: 1em;
  overflow: hidden;
  vertical-align: middle;
  font-display: block;
}
"""
    parts = [material_symbols_css]
    for rel_path in css_builder.FILES:
        abs_path = os.path.join(REPO_ROOT, rel_path)
        if not os.path.exists(abs_path):
            raise AssertionError(f"Missing CSS source file: {rel_path}")
        with open(abs_path, "r", encoding="utf-8") as f:
            parts.append(f.read())

    expected = css_builder.minify_css("\n".join(parts))
    bundle_path = os.path.join(REPO_ROOT, "assets", "css", "bundle.min.css")
    with open(bundle_path, "r", encoding="utf-8") as f:
        actual = f.read()

    if expected != actual:
        raise AssertionError(
            "assets/css/bundle.min.css is out of date. Run: python3 scratch/build_production_css.py"
        )
    print(f"      OK: bundle.min.css matches compiled CSS ({len(actual)} bytes)")


def check_js_syntax() -> None:
    print("[4/5] Running Node syntax checks across assets/js/...")
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node binary not found in PATH")

    js_files = []
    js_root = os.path.join(REPO_ROOT, "assets", "js")
    for root, _, files in os.walk(js_root):
        for name in sorted(files):
            if name.endswith(".js"):
                js_files.append(os.path.join(root, name))

    for path in js_files:
        proc = subprocess.run([node, "--check", path], capture_output=True, text=True)
        if proc.returncode != 0:
            raise AssertionError(f"JS syntax error in {path}:\n{proc.stderr}")

    print(f"      OK: {len(js_files)} JS modules passed syntax check")


def find_browser_executable() -> str | None:
    for name in ("google-chrome", "chromium", "chromium-browser", "msedge"):
        found = shutil.which(name)
        if found:
            return found
    return None


def run_browser_tests() -> None:
    print("[5/5] Executing headless browser test suite (test_suite.html)...")
    from playwright.sync_api import sync_playwright

    srv = RobustTCPServer(("127.0.0.1", 0), QuietHTTPHandler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()

    try:
        browser_exe = find_browser_executable()
        launch_kwargs = {
            "headless": True,
            "args": ["--no-sandbox", "--disable-dev-shm-usage"],
        }
        if browser_exe:
            launch_kwargs["executable_path"] = browser_exe
            print(f"      Using system browser: {browser_exe}")

        with sync_playwright() as p:
            browser = p.chromium.launch(**launch_kwargs)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors = []
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            page.goto(f"http://127.0.0.1:{port}/test_suite.html", wait_until="domcontentloaded")
            page.wait_for_selector("#done", timeout=90000)

            done_text = page.locator("#done").inner_text()
            results = page.evaluate("window.__TEST_RESULTS__ || []")
            browser.close()

        passed = sum(1 for r in results if r.get("pass"))
        failed_items = [r for r in results if not r.get("pass")]

        if page_errors:
            raise AssertionError(f"Uncaught page errors: {page_errors}")
        if failed_items or passed < 300 or "ALL_TESTS_COMPLETED_SUCCESSFULLY" not in done_text:
            raise AssertionError(
                f"Browser test suite failed (passed={passed}, failed={len(failed_items)}, "
                f"done={done_text!r}, failures={failed_items})"
            )

        print(f"      OK: {done_text} ({passed}/{len(results)} assertions passed)")
    finally:
        srv.shutdown()
        srv.server_close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Run PDF Tools CI verification suite")
    parser.add_argument("--static-only", action="store_true", help="Skip browser test execution")
    args = parser.parse_args()

    check_json_and_version()
    check_sw_precache()
    check_css_bundle()
    check_js_syntax()
    if not args.static_only:
        run_browser_tests()

    print("\n[SUCCESS] All CI verification checks passed!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
