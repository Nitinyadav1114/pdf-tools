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

  const maxInvertScale = isConstrainedMobile ? 2.0 : 3.0;
  const maxPdfToImageScale = isLowEnd ? 1.5 : 2.0;
  const observerRootMargin = isMobile ? '150px 0px 150px 0px' : '400px 0px 400px 0px';
  const workerIdleMs = isMobile ? 15000 : 45000;
  const allowIdlePreload = !(isLowEnd || slowNetwork || saveData);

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
    maxPdfToImageScale,
    observerRootMargin,
    workerIdleMs,
    allowIdlePreload
  };
}

if (typeof window !== 'undefined') {
  window.getDeviceProfile = getDeviceProfile;
}
