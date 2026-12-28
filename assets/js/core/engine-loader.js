/**
 * PDF Tools - Dynamic Engine Lazy Loader
 * Promise-cached, non-blocking asynchronous script loader for PDFLib and PDF.js engines.
 */

import { getDeviceProfile } from './device-profile.js';

let pdfLibPromise = null;
let pdfJsPromise = null;
const preloadedTools = new Set();

function getVendorPath(relativePath) {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      return new URL(relativePath, import.meta.url).href;
    }
  } catch (e) {}
  return relativePath.replace(/^(\.\.\/)+/, 'assets/');
}

export const PDF_LIB_PATH = getVendorPath('../../vendor/pdf-lib.min.js');
export const PDF_JS_PATH = getVendorPath('../../vendor/pdf.min.js');
export const PDF_WORKER_PATH = getVendorPath('../../vendor/pdf.worker.min.js');

/**
 * Dynamically injects a <link rel="prefetch"> hint into <head> for low-priority background caching.
 *
 * @param {string} url
 * @param {string} [asType='script']
 * @returns {HTMLLinkElement|null}
 */
export function injectPrefetchHint(url, asType = 'script') {
  if (typeof document === 'undefined' || !url) return null;
  const existing = document.querySelector(`link[rel="prefetch"][href*="${url}"], link[rel="preload"][href*="${url}"]`);
  if (existing) return existing;

  const link = document.createElement('link');
  link.rel = 'prefetch';
  link.href = url;
  link.as = asType;
  link.crossOrigin = 'anonymous';
  (document.head || document.documentElement).appendChild(link);
  return link;
}

/**
 * Pre-warms the PDF.js Web Worker background environment.
 * Ensures GlobalWorkerOptions.workerSrc is configured with zero latency for first document parse.
 *
 * @returns {Promise<boolean>}
 */
export async function prewarmPdfWorker() {
  if (typeof window === 'undefined') return false;
  try {
    const pdfjs = await ensurePdfJsLoaded();
    if (pdfjs && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
      pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_PATH;
    }
    return true;
  } catch (err) {
    console.warn('[EngineLoader] Worker prewarm notice:', err);
    return false;
  }
}

/**
 * Returns structured real-time telemetry on PDF engines status and preloaded tools.
 *
 * @returns {{ pdfLib: string, pdfJs: string, pdfWorker: string, preloadedTools: string[] }}
 */
export function getEngineStatus() {
  const hasPdfLib = typeof window !== 'undefined' && Boolean(window.PDFLib);
  const hasPdfJs = typeof window !== 'undefined' && Boolean(window.pdfjsLib);
  const hasWorker = hasPdfJs && Boolean(window.pdfjsLib?.GlobalWorkerOptions?.workerSrc);

  return {
    pdfLib: hasPdfLib ? 'ready' : (pdfLibPromise ? 'loading' : 'idle'),
    pdfJs: hasPdfJs ? 'ready' : (pdfJsPromise ? 'loading' : 'idle'),
    pdfWorker: hasWorker ? 'ready' : 'idle',
    preloadedTools: Array.from(preloadedTools)
  };
}

/**
 * Dynamically loads and returns the PDFLib global object.
 * If already loaded (e.g. in test suite), resolves immediately.
 * Cached so concurrent or repeated calls share the same promise.
 *
 * @param {Object} [options]
 * @param {'high'|'low'|'auto'} [options.priority='auto']
 * @returns {Promise<any>}
 */
export function ensurePdfLibLoaded(options = {}) {
  if (typeof window === 'undefined') {
    return Promise.resolve(null);
  }

  if (window.PDFLib) {
    return Promise.resolve(window.PDFLib);
  }

  if (pdfLibPromise) {
    return pdfLibPromise;
  }

  if (typeof performance !== 'undefined' && performance.mark) {
    performance.mark('pdf-lib-load-start');
  }

  // Pre-inject resource hint
  injectPrefetchHint(PDF_LIB_PATH, 'script');

  pdfLibPromise = new Promise((resolve, reject) => {
    if (window.PDFLib) {
      return resolve(window.PDFLib);
    }

    const existingScript = document.querySelector('script[src*="pdf-lib.min.js"]');
    if (existingScript) {
      if (window.PDFLib) {
        return resolve(window.PDFLib);
      }
      existingScript.addEventListener('load', () => {
        if (window.PDFLib) {
          if (typeof performance !== 'undefined' && performance.mark) {
            performance.mark('pdf-lib-load-end');
          }
          resolve(window.PDFLib);
        } else {
          pdfLibPromise = null;
          existingScript.remove();
          reject(new Error('PDF-Lib script loaded but window.PDFLib is not defined.'));
        }
      }, { once: true });
      existingScript.addEventListener('error', (err) => {
        pdfLibPromise = null;
        existingScript.remove();
        reject(new Error('Failed to load PDF-Lib engine: ' + (err?.message || 'Network error')));
      }, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = 'pdf-lib-engine';
    script.src = PDF_LIB_PATH;
    script.async = true;
    script.crossOrigin = 'anonymous';
    if (options.priority) {
      script.fetchPriority = options.priority;
    }

    script.onload = () => {
      if (window.PDFLib) {
        if (typeof performance !== 'undefined' && performance.mark) {
          performance.mark('pdf-lib-load-end');
        }
        resolve(window.PDFLib);
      } else {
        pdfLibPromise = null;
        script.remove();
        reject(new Error('PDF-Lib script loaded but window.PDFLib is not defined.'));
      }
    };

    script.onerror = (err) => {
      pdfLibPromise = null;
      script.remove();
      reject(new Error('Failed to load PDF-Lib engine: ' + (err?.message || 'Network error')));
    };

    (document.head || document.body || document.documentElement).appendChild(script);
  });

  return pdfLibPromise;
}

/**
 * Dynamically loads and returns the pdfjsLib global object.
 * Initializes GlobalWorkerOptions.workerSrc immediately on load.
 * Cached so concurrent or repeated calls share the same promise.
 *
 * @param {Object} [options]
 * @param {'high'|'low'|'auto'} [options.priority='auto']
 * @returns {Promise<any>}
 */
export function ensurePdfJsLoaded(options = {}) {
  if (typeof window === 'undefined') {
    return Promise.resolve(null);
  }

  if (window.pdfjsLib) {
    if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_PATH;
    }
    return Promise.resolve(window.pdfjsLib);
  }

  if (pdfJsPromise) {
    return pdfJsPromise;
  }

  if (typeof performance !== 'undefined' && performance.mark) {
    performance.mark('pdf-js-load-start');
  }

  // Pre-inject resource hints for both library and worker
  injectPrefetchHint(PDF_JS_PATH, 'script');
  injectPrefetchHint(PDF_WORKER_PATH, 'script');

  pdfJsPromise = new Promise((resolve, reject) => {
    if (window.pdfjsLib) {
      if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_PATH;
      }
      return resolve(window.pdfjsLib);
    }

    const existingScript = document.querySelector('script#pdf-js-engine, script[src*="vendor/pdf.min.js"], script[src*="vendor/pdf.js"]');
    if (existingScript) {
      if (window.pdfjsLib) {
        if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_PATH;
        }
        return resolve(window.pdfjsLib);
      }
      existingScript.addEventListener('load', () => {
        if (window.pdfjsLib) {
          if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_PATH;
          }
          if (typeof performance !== 'undefined' && performance.mark) {
            performance.mark('pdf-js-load-end');
          }
          resolve(window.pdfjsLib);
        } else {
          pdfJsPromise = null;
          existingScript.remove();
          reject(new Error('PDF.js script loaded but window.pdfjsLib is not defined.'));
        }
      }, { once: true });
      existingScript.addEventListener('error', (err) => {
        pdfJsPromise = null;
        existingScript.remove();
        reject(new Error('Failed to load PDF.js engine: ' + (err?.message || 'Network error')));
      }, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = 'pdf-js-engine';
    script.src = PDF_JS_PATH;
    script.async = true;
    script.crossOrigin = 'anonymous';
    if (options.priority) {
      script.fetchPriority = options.priority;
    }

    script.onload = () => {
      if (window.pdfjsLib) {
        if (window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_PATH;
        }
        if (typeof performance !== 'undefined' && performance.mark) {
          performance.mark('pdf-js-load-end');
        }
        resolve(window.pdfjsLib);
      } else {
        pdfJsPromise = null;
        script.remove();
        reject(new Error('PDF.js script loaded but window.pdfjsLib is not defined.'));
      }
    };

    script.onerror = (err) => {
      pdfJsPromise = null;
      script.remove();
      reject(new Error('Failed to load PDF.js engine: ' + (err?.message || 'Network error')));
    };

    (document.head || document.body || document.documentElement).appendChild(script);
  });

  return pdfJsPromise;
}

let sortablePromise = null;
export const SORTABLE_PATH = getVendorPath('../../vendor/sortable.min.js');

/**
 * Dynamically loads SortableJS only when a drag-reorder tab (merge/remove/images) needs it.
 * @returns {Promise<any>}
 */
export function ensureSortableLoaded() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.Sortable) return Promise.resolve(window.Sortable);
  if (sortablePromise) return sortablePromise;

  sortablePromise = new Promise((resolve, reject) => {
    const existing = document.getElementById('sortable-js-engine') || document.querySelector('script[src*="sortable.min.js"]');
    if (existing) {
      if (window.Sortable) {
        resolve(window.Sortable);
        return;
      }
      existing.addEventListener('load', () => resolve(window.Sortable), { once: true });
      existing.addEventListener('error', (err) => {
        sortablePromise = null;
        reject(err);
      }, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = 'sortable-js-engine';
    script.src = SORTABLE_PATH;
    script.async = true;
    script.integrity = 'sha384-BSxuMLxX+FCbTdYec3TbXlnMGEEM2QXTFdtDaveen71o+jswm2J36+xFqp8k4VHM';
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (window.Sortable) resolve(window.Sortable);
      else {
        sortablePromise = null;
        reject(new Error('Sortable loaded without global window.Sortable'));
      }
    };
    script.onerror = (err) => {
      sortablePromise = null;
      script.remove();
      reject(err);
    };
    (document.head || document.body || document.documentElement).appendChild(script);
  });

  return sortablePromise;
}

/**
 * Ensures both PDF-Lib and PDF.js engines are fully loaded and ready.
 *
 * @param {Object} [options]
 * @returns {Promise<[any, any]>}
 */
export function ensureAllPdfEngines(options = {}) {
  return Promise.all([ensurePdfLibLoaded(options), ensurePdfJsLoaded(options)]);
}

/**
 * Preload the appropriate engine for a given tool/tab and returns the load Promise.
 *
 * @param {string} toolName
 * @returns {Promise<any>}
 */
export function preloadEngineForTool(toolName) {
  if (toolName) {
    preloadedTools.add(toolName);
  }

  switch (toolName) {
    case 'merge':
    case 'remove':
      return Promise.all([ensureAllPdfEngines(), ensureSortableLoaded().catch(() => null)]);
    case 'slides':
    case 'invert':
    case 'compress':
      return ensureAllPdfEngines();
    case 'images':
      return Promise.all([ensurePdfLibLoaded(), ensureSortableLoaded().catch(() => null)]);
    case 'split':
      return ensurePdfLibLoaded();
    case 'pdftoimages':
      return ensurePdfJsLoaded();
    default:
      return Promise.resolve();
  }
}

/**
 * Setup single delegated hover/focus preloading listener across the page (zero per-card listener overhead).
 */
export function initEnginePreloader() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const scheduleIdlePreload = () => {
    const profile = getDeviceProfile();
    if (!profile.allowIdlePreload) return;

    const runIdle = () => {
      injectPrefetchHint(PDF_LIB_PATH);
      injectPrefetchHint(PDF_JS_PATH);
      injectPrefetchHint(PDF_WORKER_PATH);
      ensureAllPdfEngines().catch(() => {});
    };

    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(runIdle, { timeout: 3500 });
    } else {
      setTimeout(runIdle, 1500);
    }
  };

  if (document.readyState === 'complete') {
    scheduleIdlePreload();
  } else {
    window.addEventListener('load', scheduleIdlePreload, { once: true });
  }

  if (!document._engineDelegatedPreloadBound) {
    document._engineDelegatedPreloadBound = true;
    const handlePrefetchIntent = (e) => {
      if (e.pointerType === 'touch') return;
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;

      const tabTrigger = target.closest('[data-tab], [data-launch-tab]');
      if (tabTrigger) {
        const tabName = tabTrigger.dataset.tab || tabTrigger.dataset.launchTab;
        if (tabName && tabName !== 'home' && !preloadedTools.has(tabName)) {
          preloadEngineForTool(tabName).catch(() => {});
        }
        return;
      }

      if (target.closest('.dropzone, .universal-dropzone')) {
        ensureAllPdfEngines().catch(() => {});
      }
    };

    document.addEventListener('pointerover', handlePrefetchIntent, { passive: true });
    document.addEventListener('focusin', handlePrefetchIntent, { passive: true });
  }
}

// Global exposure for debugging, testing, and legacy callers
if (typeof window !== 'undefined') {
  window.ensurePdfLibLoaded = ensurePdfLibLoaded;
  window.ensurePdfJsLoaded = ensurePdfJsLoaded;
  window.ensureSortableLoaded = ensureSortableLoaded;
  window.ensureAllPdfEngines = ensureAllPdfEngines;
  window.preloadEngineForTool = preloadEngineForTool;
  window.initEnginePreloader = initEnginePreloader;
  window.injectPrefetchHint = injectPrefetchHint;
  window.prewarmPdfWorker = prewarmPdfWorker;
  window.getEngineStatus = getEngineStatus;
}
