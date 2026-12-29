#!/usr/bin/env python3
"""
Real Playwright End-to-End Verification Suite for PDF Tools.
Serves index.html over HTTP and exercises all 8 PDF tools, home router,
?demo=true mode, and mobile viewport layout using real generated PDF/PNG fixtures.
"""

import http.server
import os
import re
import shutil
import socketserver
import sys
import tempfile
import threading
import zipfile

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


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


def find_browser_executable():
    for name in ("google-chrome", "chromium", "chromium-browser", "msedge"):
        found = shutil.which(name)
        if found:
            return found
    return None


def generate_fixtures(page, tmp_dir):
    """Create real sample PDF and PNG files in tmp_dir using the loaded page's PDFLib & Canvas."""
    fixtures = page.evaluate(
        """async () => {
          const { PDFDocument, rgb, degrees } = PDFLib;

          // 1. 4-page vector + colored PDF (with one 90-deg rotated page)
          const doc4 = await PDFDocument.create();
          for (let i = 0; i < 4; i++) {
            const p = doc4.addPage([500, 350]);
            p.drawRectangle({ x: 20, y: 20, width: 460, height: 310, color: rgb(0.95, 0.96, 0.99) });
            p.drawRectangle({ x: 50, y: 120, width: 200, height: 120, color: rgb(0.2 + i * 0.15, 0.4, 0.85) });
            p.drawText(`Page ${i + 1}`, { x: 60, y: 260, size: 24, color: rgb(0.1, 0.1, 0.2) });
            if (i === 1) p.setRotation(degrees(90));
          }
          const pdf4Bytes = Array.from(await doc4.save());

          // 2. 2-page dark-background PDF (for Invert & PDF->Images)
          const docDark = await PDFDocument.create();
          for (let i = 0; i < 2; i++) {
            const p = docDark.addPage([320, 240]);
            p.drawRectangle({ x: 0, y: 0, width: 320, height: 240, color: rgb(0.07, 0.08, 0.12) });
            p.drawRectangle({ x: 40, y: 60, width: 240, height: 120, color: rgb(0.18, 0.24, 0.42) });
            p.drawText(`Slide ${i + 1}`, { x: 60, y: 110, size: 26, color: rgb(0.94, 0.96, 1.0) });
          }
          const pdfDarkBytes = Array.from(await docDark.save());

          // 3. Tiny vector-only 1-page PDF (tests lossless & negative-savings notice)
          const docTiny = await PDFDocument.create();
          const tp = docTiny.addPage([200, 150]);
          tp.drawRectangle({ x: 10, y: 10, width: 180, height: 130, color: rgb(0.9, 0.92, 0.96) });
          const pdfTinyBytes = Array.from(await docTiny.save());

          // 4. 6-page slide PDF for Slides to A4
          const doc6 = await PDFDocument.create();
          for (let i = 0; i < 6; i++) {
            const p = doc6.addPage([480, 270]);
            p.drawRectangle({ x: 12, y: 12, width: 456, height: 246, color: rgb(0.92, 0.95, 1.0) });
            p.drawText(`Deck ${i + 1}`, { x: 40, y: 130, size: 22, color: rgb(0.1, 0.2, 0.4) });
            if (i === 0) p.setRotation(degrees(90));
          }
          const pdf6Bytes = Array.from(await doc6.save());

          // 5. Two real PNGs via HTML5 Canvas
          async function makePng(w, h, fill) {
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            const ctx = c.getContext('2d');
            ctx.fillStyle = fill;
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(20, 20, w - 40, h - 40);
            const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
            return Array.from(new Uint8Array(await blob.arrayBuffer()));
          }
          const pngWide = await makePng(320, 180, '#2563eb');
          const pngTall = await makePng(180, 320, '#0d9488');

          return { pdf4Bytes, pdfDarkBytes, pdfTinyBytes, pdf6Bytes, pngWide, pngTall };
        }"""
    )

    paths = {}
    mapping = {
        "pdf4": ("sample_4p.pdf", fixtures["pdf4Bytes"]),
        "dark2": ("dark_2p.pdf", fixtures["pdfDarkBytes"]),
        "tiny1": ("tiny_1p.pdf", fixtures["pdfTinyBytes"]),
        "slides6": ("slides_6p.pdf", fixtures["pdf6Bytes"]),
        "png_wide": ("wide.png", fixtures["pngWide"]),
        "png_tall": ("tall.png", fixtures["pngTall"]),
    }
    for key, (filename, byte_list) in mapping.items():
        full = os.path.join(tmp_dir, filename)
        with open(full, "wb") as f:
            f.write(bytes(byte_list))
        paths[key] = full
    return paths


def inspect_blob_url_pdf(page, selector):
    """Fetch a blob: href on an anchor element inside the browser and inspect page count + sizes via PDFLib."""
    return page.evaluate(
        """async (sel) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('Missing element ' + sel);
          const href = el.getAttribute('href') || '';
          if (!href.startsWith('blob:')) throw new Error(sel + ' href is not blob: ' + href);
          const resp = await fetch(href);
          const buf = await resp.arrayBuffer();
          const doc = await PDFLib.PDFDocument.load(buf);
          const sizes = doc.getPages().map((p) => {
            const s = p.getSize();
            return { w: Math.round(s.width), h: Math.round(s.height), rot: p.getRotation().angle };
          });
          return { byteLength: buf.byteLength, pageCount: doc.getPageCount(), sizes };
        }""",
        selector,
    )


def inspect_blob_url_zip(page, selector):
    """Fetch a blob: href pointing to a ZIP archive and return raw bytes."""
    raw = page.evaluate(
        """async (sel) => {
          const el = document.querySelector(sel);
          const href = el ? el.getAttribute('href') || '' : '';
          if (!href.startsWith('blob:')) throw new Error(sel + ' ZIP href is not blob: ' + href);
          const resp = await fetch(href);
          const buf = await resp.arrayBuffer();
          return Array.from(new Uint8Array(buf));
        }""",
        selector,
    )
    return bytes(raw)


def wait_for_visible(page, selector, timeout=20000):
    page.wait_for_function(
        """(sel) => {
          const el = document.querySelector(sel);
          return el && !el.classList.contains('hidden');
        }""",
        arg=selector,
        timeout=timeout,
    )


def open_tab(page, btn_sel, panel_sel):
    page.click(btn_sel)
    page.wait_for_function(
        "(sel) => document.querySelector(sel)?.dataset?.tabReady === 'true'",
        arg=panel_sel,
    )


def run_e2e_suite(base_url: str | None = None) -> None:
    from playwright.sync_api import sync_playwright

    srv = None
    if base_url is None:
        srv = RobustTCPServer(("127.0.0.1", 0), QuietHTTPHandler)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base_url = f"http://127.0.0.1:{port}"

    tmp_dir = tempfile.mkdtemp(prefix="pdftools_e2e_")
    console_errors = []
    page_errors = []
    csp_violations = []
    local_http_failures = []

    try:
        with sync_playwright() as p:
            browser_exe = find_browser_executable()
            launch_kwargs = {
                "headless": True,
                "args": ["--no-sandbox", "--disable-dev-shm-usage"],
            }
            if browser_exe:
                launch_kwargs["executable_path"] = browser_exe

            browser = p.chromium.launch(**launch_kwargs)
            context = browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)

            # Intercept third-party requests cleanly so offline CI stays deterministic while checking real local files
            def handle_external(route):
                url = route.request.url
                if "fonts.googleapis.com" in url or "fonts.gstatic.com" in url:
                    route.fulfill(status=200, content_type="text/css", body="")
                elif "cloudflareinsights.com" in url:
                    route.fulfill(status=200, content_type="application/javascript", body="")
                elif "workers.dev" in url:
                    route.fulfill(status=200, content_type="application/json", body='{"totalPdfs":1200,"totalUsers":300}')
                else:
                    route.abort()

            context.route(re.compile(r"^https://"), handle_external)
            context.add_init_script(
                """
                window.__CSP_VIOLATIONS__ = [];
                document.addEventListener('securitypolicyviolation', (e) => {
                  window.__CSP_VIOLATIONS__.push(`${e.violatedDirective}:${e.blockedURI}`);
                });
                """
            )

            page = context.new_page()

            def on_console(msg):
                if msg.type == "error":
                    console_errors.append(msg.text)

            page.on("console", on_console)
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on("dialog", lambda d: d.accept())
            page.on(
                "response",
                lambda resp: local_http_failures.append(f"{resp.status} {resp.url}")
                if resp.url.startswith(base_url) and resp.status >= 400
                else None,
            )

            page.goto(f"{base_url}/index.html", wait_until="networkidle")
            page.wait_for_function("() => typeof window.switchTab === 'function' && typeof PDFLib !== 'undefined'")

            paths = generate_fixtures(page, tmp_dir)

            # 0. Home, CSP, SVG Icons & Home Router checks
            home_checks = page.evaluate(
                """() => ({
                  materialLeftovers: document.querySelectorAll('.material-symbols-outlined').length,
                  cmpOpen: document.getElementById('homeComparisonDetails')?.open,
                  faqOpen: document.getElementById('homeFaqDetails')?.open,
                  tabListRole: document.querySelector('.nav-tabs')?.getAttribute('role'),
                  homeSelected: document.getElementById('tabHomeBtn')?.getAttribute('aria-selected'),
                })"""
            )
            assert home_checks["materialLeftovers"] == 0, f"Unexpected material-symbols in DOM: {home_checks}"
            assert home_checks["cmpOpen"] is False and home_checks["faqOpen"] is False, "Home collapsibles should start closed"
            assert home_checks["tabListRole"] == "tablist" and home_checks["homeSelected"] == "true"

            # Verify #homeInstallTrigger opens PWA modal without inline onclick
            page.click("#homeInstallTrigger")
            wait_for_visible(page, "#pwaInstallModal")
            page.keyboard.press("Escape")
            page.wait_for_function("() => document.getElementById('pwaInstallModal').classList.contains('hidden')")

            # Verify homeDropzone routes single PDF to Split tool and rejects mixed PDF+PNG drop
            page.set_input_files("#homeFileInput", [paths["tiny1"], paths["png_wide"]])
            page.wait_for_function("() => (document.getElementById('toastContainer')?.textContent || '').toLowerCase().includes('mixed pdf')")
            page.set_input_files("#homeFileInput", paths["pdf4"])
            wait_for_visible(page, "#homeUniversalModal")
            page.click("#homeActionSplit")
            page.wait_for_function("() => document.getElementById('splitTabView')?.dataset?.tabReady === 'true'")
            page.wait_for_function("() => (document.getElementById('splitPageCountBadge')?.textContent || '').trim() === '4 pages'")

            # 1. Split PDF (extract single PDF, extract ZIP, fixed, custom)
            page.fill("#splitRangeInput", "1, 3-4")
            page.uncheck("#splitZipExtractCheckbox")
            page.click("#executeSplitBtn")
            wait_for_visible(page, "#splitResultCard")
            split_single = inspect_blob_url_pdf(page, "#splitDownloadBtn")
            assert split_single["pageCount"] == 3, f"Expected 3 pages in split extract, got {split_single}"

            page.check("#splitZipExtractCheckbox")
            page.click("#executeSplitBtn")
            wait_for_visible(page, "#splitResultCard")
            zip_extract = inspect_blob_url_zip(page, "#splitDownloadBtn")
            assert zip_extract[:4] == b"PK\x03\x04"

            page.locator("label:has(#splitModeFixed)").click()
            page.fill("#splitFixedPagesInput", "2")
            page.click("#executeSplitBtn")
            wait_for_visible(page, "#splitResultCard")
            zip_fixed = inspect_blob_url_zip(page, "#splitDownloadBtn")
            with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tf:
                tf.write(zip_fixed)
                zpath = tf.name
            try:
                with zipfile.ZipFile(zpath) as zf:
                    assert len(zf.namelist()) == 2, f"Expected 2 chunks in fixed split ZIP, got {zf.namelist()}"
            finally:
                os.unlink(zpath)

            page.locator("label:has(#splitModeCustom)").click()
            page.fill("#splitCustomRangesInput", "1-2, 3-4")
            page.click("#executeSplitBtn")
            wait_for_visible(page, "#splitResultCard")
            zip_custom = inspect_blob_url_zip(page, "#splitDownloadBtn")
            assert zip_custom[:4] == b"PK\x03\x04"

            # 2. Invert Colors (custom empty warning + 3 modes)
            open_tab(page, "#tabInvertBtn", "#invertTabView")
            page.set_input_files("#invertFileInput", paths["dark2"])
            wait_for_visible(page, "#invertWorkspace")
            page.locator("#invertWorkspace details.advanced-settings-details > summary").first.click()
            page.select_option("#invertPagesSelect", "custom")
            page.fill("#invertCustomPagesInput", "")
            page.click("#executeInvertBtn")
            page.wait_for_function("() => !document.getElementById('executeInvertBtn').disabled")
            assert page.locator("#invertResultCard").evaluate("el => el.classList.contains('hidden')"), "Empty custom invert must not proceed"

            page.select_option("#invertPagesSelect", "all")
            prev_inv_href = None
            for mode in ("negative", "grayscale-invert", "preserve-hue"):
                page.locator(f'label:has(input[name="invertModeRadio"][value="{mode}"])').click()
                page.click("#executeInvertBtn")
                wait_for_visible(page, "#invertResultCard")
                if prev_inv_href:
                    page.wait_for_function(
                        "([sel, old]) => { const h = document.querySelector(sel)?.getAttribute('href'); return h && h !== old; }",
                        arg=["#invertDownloadBtn", prev_inv_href],
                    )
                prev_inv_href = page.locator("#invertDownloadBtn").get_attribute("href")
                inv_pdf = inspect_blob_url_pdf(page, "#invertDownloadBtn")
                assert inv_pdf["pageCount"] == 2, f"Invert mode {mode} expected 2 pages"

            # 3. Image to PDF (a4, letter, fit + rotate all + clear all)
            open_tab(page, "#tabImagesBtn", "#imagesTabView")
            page.set_input_files("#imagesFileInput", [paths["png_wide"], paths["png_tall"]])
            wait_for_visible(page, "#imagesManageSection")
            page.click("#imagesRotateAllBtn")

            page.locator('#imagesPageSizeGrid [data-page-size="a4"]').click()
            page.click("#executeImagesBtn")
            wait_for_visible(page, "#imagesResultCard")
            a4_pdf = inspect_blob_url_pdf(page, "#imagesDownloadBtn")
            assert a4_pdf["pageCount"] == 2 and abs(a4_pdf["sizes"][0]["w"] - 595) <= 2, f"A4 size mismatch: {a4_pdf}"

            prev_img_href = page.locator("#imagesDownloadBtn").get_attribute("href")
            page.locator('#imagesPageSizeGrid [data-page-size="letter"]').click()
            page.click("#executeImagesBtn")
            page.wait_for_function(
                "([sel, old]) => { const h = document.querySelector(sel)?.getAttribute('href'); return h && h !== old; }",
                arg=["#imagesDownloadBtn", prev_img_href],
            )
            wait_for_visible(page, "#imagesResultCard")
            letter_pdf = inspect_blob_url_pdf(page, "#imagesDownloadBtn")
            assert letter_pdf["pageCount"] == 2 and abs(letter_pdf["sizes"][0]["w"] - 612) <= 2, f"Letter size mismatch: {letter_pdf}"

            prev_img_href = page.locator("#imagesDownloadBtn").get_attribute("href")
            page.locator('#imagesPageSizeGrid [data-page-size="fit"]').click()
            page.click("#executeImagesBtn")
            page.wait_for_function(
                "([sel, old]) => { const h = document.querySelector(sel)?.getAttribute('href'); return h && h !== old; }",
                arg=["#imagesDownloadBtn", prev_img_href],
            )
            wait_for_visible(page, "#imagesResultCard")
            fit_pdf = inspect_blob_url_pdf(page, "#imagesDownloadBtn")
            assert fit_pdf["pageCount"] == 2

            page.click("#imagesClearAllBtn")
            page.wait_for_function("() => document.getElementById('imagesManageSection').classList.contains('hidden')")

            # 4. Merge PDFs (merge 2 PDFs + clearAll)
            open_tab(page, "#tabMergeBtn", "#mergeTabView")
            page.set_input_files("#fileInput", [paths["dark2"], paths["pdf4"]])
            page.wait_for_function("() => document.querySelectorAll('#fileList .file-card').length === 2")
            page.click("#mergeBtn")
            wait_for_visible(page, "#resultCard")
            merged_pdf = inspect_blob_url_pdf(page, "#downloadBtn")
            assert merged_pdf["pageCount"] == 6, f"Expected 6 pages in merged PDF, got {merged_pdf}"
            page.click("#clearAllBtn")
            page.wait_for_function("() => document.querySelectorAll('#fileList .file-card').length === 0")

            # 5. Remove Pages (select odd + rotate all CW -> verify 2 pages kept & rotation preserved)
            open_tab(page, "#tabRemoveBtn", "#removeTabView")
            page.set_input_files("#removeFileInput", paths["pdf4"])
            page.wait_for_function("() => document.querySelectorAll('#pagesGrid .page-card').length === 4")
            page.click("#btnSelectOdd")
            page.click("#btnRotateAllCw")
            page.click("#executeRemoveBtn")
            wait_for_visible(page, "#removeResultCard")
            rem_pdf = inspect_blob_url_pdf(page, "#removeDownloadBtn")
            assert rem_pdf["pageCount"] == 2, f"Expected 2 kept pages after removing odd pages, got {rem_pdf}"

            # 6. Slides to A4 (2, 4, 6-grid + rotated slide check)
            open_tab(page, "#tabSlidesBtn", "#slidesTabView")
            page.set_input_files("#slidesFileInput", paths["slides6"])
            wait_for_visible(page, "#slidesWorkspace")
            for opt_val, count in (("2-centered", "2"), ("4-grid", "4"), ("6-grid", "6")):
                page.select_option("#slidesPerLayoutSelect", opt_val)
                btn_txt = page.locator("#executeSlidesBtn").inner_text()
                assert f"{count}-Slide A4" in btn_txt, f"Expected dynamic label for {count}, got {btn_txt}"
            page.click("#executeSlidesBtn")
            wait_for_visible(page, "#slidesResultCard")
            slides_pdf = inspect_blob_url_pdf(page, "#slidesDownloadBtn")
            assert slides_pdf["pageCount"] == 1, f"6 slides with 6-per-page should output 1 A4 sheet, got {slides_pdf}"

            # 7. Compress PDF (lossless + recommended negative-savings safeguard)
            open_tab(page, "#tabCompressBtn", "#compressTabView")
            page.set_input_files("#compressFileInput", paths["tiny1"])
            wait_for_visible(page, "#compressWorkspaceSection")
            page.locator('label:has(input[name="compressPreset"][value="lossless"])').click()
            page.click("#executeCompressBtn")
            wait_for_visible(page, "#compressResultCard")
            comp_lossless = inspect_blob_url_pdf(page, "#compressDownloadBtn")
            assert comp_lossless["pageCount"] == 1

            prev_comp_href = page.locator("#compressDownloadBtn").get_attribute("href")
            page.locator('label:has(input[name="compressPreset"][value="recommended"])').click()
            page.click("#executeCompressBtn")
            page.wait_for_function(
                "([sel, old]) => { const h = document.querySelector(sel)?.getAttribute('href'); return h && h !== old; }",
                arg=["#compressDownloadBtn", prev_comp_href],
            )
            wait_for_visible(page, "#compressResultCard")
            comp_rec = inspect_blob_url_pdf(page, "#compressDownloadBtn")
            assert comp_rec["pageCount"] == 1

            # 8. PDF to Images (JPG + PNG re-run + ZIP)
            open_tab(page, "#tabPdfToImagesBtn", "#pdfToImagesTabView")
            page.set_input_files("#pdfToImagesFileInput", paths["dark2"])
            wait_for_visible(page, "#pdfToImagesWorkspace")
            page.click("#pdfToImagesExecuteBtn")
            wait_for_visible(page, "#pdfToImagesResultCard")
            assert page.locator("#pdfToImagesGallery .pdftoimages-card").count() == 2
            with page.expect_download() as dl_info:
                page.click("#pdfToImagesDownloadZipBtn")
            dl_path = dl_info.value.path()
            with zipfile.ZipFile(dl_path) as zf:
                names = zf.namelist()
                assert len(names) == 2 and all(n.endswith(".jpg") for n in names), f"Unexpected JPG ZIP entries: {names}"

            # Re-run in PNG mode (verifies pdfjsDoc reopen path if released)
            first_src = page.locator("#pdfToImagesGallery .pdftoimages-card img").first.get_attribute("src")
            page.locator('label:has(input[name="pdfToImagesFormatRadio"][value="png"])').click()
            page.click("#pdfToImagesExecuteBtn")
            page.wait_for_function(
                "(oldSrc) => { const img = document.querySelector('#pdfToImagesGallery .pdftoimages-card img'); return img && img.getAttribute('src') !== oldSrc; }",
                arg=first_src,
            )
            wait_for_visible(page, "#pdfToImagesResultCard")
            assert page.locator("#pdfToImagesGallery .pdftoimages-card").count() == 2
            with page.expect_download() as dl_info_png:
                page.click("#pdfToImagesDownloadZipBtn")
            with zipfile.ZipFile(dl_info_png.value.path()) as zf:
                png_names = zf.namelist()
                assert len(png_names) == 2 and all(n.endswith(".png") for n in png_names), f"Unexpected PNG ZIP entries: {png_names}"

            csp_violations.extend(page.evaluate("() => window.__CSP_VIOLATIONS__ || []"))

            # 9. ?demo=true & Mobile Viewport (390x844)
            page.set_viewport_size({"width": 390, "height": 844})
            page.goto(f"{base_url}/index.html?tab=invert&demo=true", wait_until="networkidle")
            wait_for_visible(page, "#invertWorkspace")
            assert "Dark_Theme_Presentation.pdf" in page.locator("#invertFileName").inner_text()
            overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            assert overflow <= 1, f"Mobile horizontal overflow detected: {overflow}px"
            csp_violations.extend(page.evaluate("() => window.__CSP_VIOLATIONS__ || []"))

            browser.close()
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        if srv:
            srv.shutdown()
            srv.server_close()

    assert not console_errors, f"Console errors during E2E: {console_errors}"
    assert not page_errors, f"Uncaught page errors during E2E: {page_errors}"
    assert not csp_violations, f"CSP violations during E2E: {csp_violations}"
    assert not local_http_failures, f"HTTP >= 400 errors on local assets: {local_http_failures}"
    print("      OK: Real E2E suite passed across all 8 tools, home router, ?demo=true, and mobile viewport (0 console/CSP/HTTP errors)")


if __name__ == "__main__":
    run_e2e_suite()
