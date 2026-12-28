/**
 * Adaptive Device & Mobile Hardware Profile
 * Computes safe concurrency, canvas budgets, DPI caps, and preload permissions
 * tailored for low/mid-tier mobile devices (2-4 GB RAM) and iOS Safari.
 */

export function getDeviceProfile() {
  const hasNavigator = typeof navigator !== 'undefined';
  const hasWindow = typeof window !== 'undefined';

  const ua = hasNavigator ? (navigator.userAgent || '') : '';
  const deviceMemory = hasNavigator && typeof navigator.deviceMemory === 'number'
    ? navigator.deviceMemory
    : 4;
  const hardwareConcurrency = hasNavigator && typeof navigator.hardwareConcurrency === 'number'
    ? navigator.hardwareConcurrency
    : 4;

  const conn = hasNavigator ? (navigator.connection || navigator.mozConnection || navigator.webkitConnection || null) : null;
  const saveData = Boolean(conn && conn.saveData);
  const effectiveType = conn && typeof conn.effectiveType === 'string' ? conn.effectiveType : '4g';
  const slowNetwork = effectiveType === 'slow-2g' || effectiveType === '2g';

  const isCoarsePointer = Boolean(
    hasWindow &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches
  );
  const isSmallViewport = Boolean(hasWindow && window.innerWidth <= 768);
  const isMobileUA = /Mobi|Android|iPhone|iPad|iPod/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (hasNavigator && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isCoarsePointer || isSmallViewport || isMobileUA;

  const isLowEnd = saveData || slowNetwork || deviceMemory <= 2;
  const isConstrainedMobile = isMobile && (isLowEnd || deviceMemory <= 4 || hardwareConcurrency <= 4 || isIOS);

  let maxWorkers;
  if (isLowEnd) {
    maxWorkers = 1;
  } else if (isMobile) {
    maxWorkers = Math.max(1, Math.min(hardwareConcurrency, 2));
  } else {
    maxWorkers = Math.max(1, Math.min(hardwareConcurrency, 4));
  }

  let canvasBudget;
  if (isLowEnd || isConstrainedMobile) {
    canvasBudget = 8;
  } else if (isMobile) {
    canvasBudget = 10;
  } else if (deviceMemory <= 4) {
    canvasBudget = 14;
  } else {
    canvasBudget = 20;
  }

  const maxInvertScale = isLowEnd ? 1.5 : (isConstrainedMobile ? 1.75 : (isMobile ? 2.0 : 3.0));
  const maxCompressScale = isConstrainedMobile ? 1.25 : (isMobile ? 1.45 : 1.8);
  const maxPdfToImageScale = isLowEnd ? 1.35 : (isMobile ? 1.6 : 2.0);
  const observerRootMargin = isMobile ? '150px 0px 150px 0px' : '400px 0px 400px 0px';
  const workerIdleMs = isMobile ? 15000 : 45000;
  // Never burn 1.9 MB of engine parse/compile on mobile home screen load
  const allowIdlePreload = !(isMobile || isLowEnd || slowNetwork || saveData);

  const maxImageSize = isMobile ? 16 * 1024 * 1024 : 48 * 1024 * 1024;
  const canvasMaxAreaInBytes = isMobile ? 64 * 1024 * 1024 : 192 * 1024 * 1024;
  const largeJobBytes = isMobile ? 30 * 1024 * 1024 : 120 * 1024 * 1024;
  const largeJobPages = isMobile ? 50 : 250;

  return {
    deviceMemory,
    hardwareConcurrency,
    saveData,
    effectiveType,
    slowNetwork,
    isMobile,
    isIOS,
    isLowEnd,
    isConstrainedMobile,
    maxWorkers,
    canvasBudget,
    maxInvertScale,
    maxCompressScale,
    maxPdfToImageScale,
    observerRootMargin,
    workerIdleMs,
    allowIdlePreload,
    maxImageSize,
    canvasMaxAreaInBytes,
    largeJobBytes,
    largeJobPages
  };
}

/**
 * Returns memory-bounded PDF.js getDocument() options tailored to the device.
 * Prevents single multi-megapixel embedded images from exhausting mobile tab RAM.
 * @param {ArrayBuffer|Uint8Array} data
 * @param {Object} [extra]
 */
export function getPdfDocumentOptions(data, extra = {}) {
  const profile = getDeviceProfile();
  return {
    data,
    maxImageSize: profile.maxImageSize,
    canvasMaxAreaInBytes: profile.canvasMaxAreaInBytes,
    isEvalSupported: false,
    ...extra
  };
}

/**
 * Frees PDF.js page caches cleanly after rendering thumbnails or rasterizing a page.
 * @param {any} page
 */
export function safeCleanupPdfPage(page) {
  if (!page || typeof page.cleanup !== 'function') return;
  try {
    page.cleanup();
  } catch (e) {
    // Ignore cleanup errors on already-destroyed proxies
  }
}

/**
 * Yields control back to the browser event loop/compositor so Android UI stays responsive.
 */
export function yieldToMainThread() {
  if (typeof window !== 'undefined' && window.scheduler && typeof window.scheduler.yield === 'function') {
    return window.scheduler.yield().catch(() => new Promise((r) => setTimeout(r, 0)));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Displays a mobile safety prompt before heavy rasterization on oversized PDFs (>30 MB or >50 pages).
 * Desktop or normal-sized files resolve immediately to 'safe' without interrupting the workflow.
 * @param {Object} opts
 * @param {number} [opts.fileSizeBytes=0]
 * @param {number} [opts.pageCount=0]
 * @param {string} [opts.safeCapLabel='Safe DPI Cap + Page Cleanup']
 * @returns {Promise<'safe'|'uncapped'|'cancel'>}
 */
export function promptMobileJobSafety({ fileSizeBytes = 0, pageCount = 0, safeCapLabel = 'Safe DPI Cap + Page Cleanup' } = {}) {
  const profile = getDeviceProfile();
  const isOversized = fileSizeBytes > profile.largeJobBytes || pageCount > profile.largeJobPages;
  if (!profile.isMobile || !isOversized || typeof document === 'undefined') {
    return Promise.resolve('safe');
  }

  const modal = document.getElementById('mobileSafetyWarningModal');
  if (!modal) {
    return Promise.resolve('safe');
  }

  const sizeEl = document.getElementById('safetyWarnSize');
  const pagesEl = document.getElementById('safetyWarnPages');
  const capEl = document.getElementById('safetyWarnCap');
  const safeBtn = document.getElementById('safetyProceedSafeBtn');
  const anywayBtn = document.getElementById('safetyProceedAnywayBtn');
  const cancelBtn = document.getElementById('safetyCancelBtn');
  const closeBar = document.getElementById('closeSafetyWarningBar');

  if (sizeEl) sizeEl.textContent = `${(fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  if (pagesEl) pagesEl.textContent = `${pageCount} ${pageCount === 1 ? 'page' : 'pages'}`;
  if (capEl) capEl.textContent = safeCapLabel;

  modal.classList.remove('hidden');

  return new Promise((resolve) => {
    const cleanup = (choice) => {
      modal.classList.add('hidden');
      if (safeBtn) safeBtn.removeEventListener('click', onSafe);
      if (anywayBtn) anywayBtn.removeEventListener('click', onAnyway);
      if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
      if (closeBar) closeBar.removeEventListener('click', onCancel);
      modal.removeEventListener('click', onBackdrop);
      resolve(choice);
    };
    const onSafe = () => cleanup('safe');
    const onAnyway = () => cleanup('uncapped');
    const onCancel = () => cleanup('cancel');
    const onBackdrop = (e) => { if (e.target === modal) cleanup('cancel'); };

    if (safeBtn) safeBtn.addEventListener('click', onSafe);
    if (anywayBtn) anywayBtn.addEventListener('click', onAnyway);
    if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
    if (closeBar) closeBar.addEventListener('click', onCancel);
    modal.addEventListener('click', onBackdrop);
  });
}

if (typeof window !== 'undefined') {
  window.getDeviceProfile = getDeviceProfile;
  window.getPdfDocumentOptions = getPdfDocumentOptions;
  window.safeCleanupPdfPage = safeCleanupPdfPage;
  window.yieldToMainThread = yieldToMainThread;
  window.promptMobileJobSafety = promptMobileJobSafety;
}
