/**
 * PDF Tools - Main Orchestrator & Bootloader
 * 100% Client-Side, Secure, and Private ES Module Suite
 */

import { WorkerPoolManager, appWorkerPool } from './core/worker-pool.js';
import {
  mergeState,
  removeState,
  slidesState,
  invertState,
  compressState,
  imagesState,
  pdfToImagesState,
  splitState
} from './core/state.js';
import { elements } from './core/dom.js';
import {
  initTheme,
  trackToolUsage,
  formatBytes,
  formatTimestamp,
  escapeHtml,
  isPasswordProtectedError,
  handleSharePdf,
  initShareModal,
  openShareModal,
  closeShareModal,
  toggleThemeWithTransition,
  showToast
} from './core/utils.js';
import { isValidPdfFile, isValidImageFile } from './core/validators.js';
import { createZipArchive } from './core/zip-builder.js';
import { initPWAInstallBanner, checkOfflineReadiness, initConnectivityMonitor } from './core/pwa.js';
import { initCounter, incrementProcessedCounter, getCounterStats } from './core/counter.js';
import { initPipelineProgress, updatePipelineProgress, resetPipelineProgress } from './core/pipeline-progress.js';
import { initTactileFeedback, playAudioCue, triggerHaptic, toggleSound, isSoundEnabled, setSoundEnabled, showDropzoneSuccessBadge } from './core/tactile-feedback.js';
import { initLightbox, openLightbox, closeLightbox, zoomBy, resetZoom, rotateCW } from './core/lightbox.js';
import { initConfetti, triggerSuccessBurst, triggerGlowPulse } from './core/confetti.js';
import { getDeviceProfile } from './core/device-profile.js';
export { getDeviceProfile };

import { ensurePdfLibLoaded, ensurePdfJsLoaded, ensureSortableLoaded, ensureAllPdfEngines, preloadEngineForTool, initEnginePreloader, injectPrefetchHint, prewarmPdfWorker, getEngineStatus } from './core/engine-loader.js';
import { ensurePipelineProgress } from './core/pipeline-progress.js';
import { initHomeTab } from './tabs/tab-home.js';

const TAB_IMPORTERS = {
  merge: () => import('./tabs/tab-merge.js'),
  remove: () => import('./tabs/tab-remove.js'),
  slides: () => import('./tabs/tab-slides.js'),
  invert: () => import('./tabs/tab-invert.js'),
  compress: () => import('./tabs/tab-compress.js'),
  images: () => import('./tabs/tab-images.js'),
  pdftoimages: () => import('./tabs/tab-pdftoimages.js'),
  split: () => import('./tabs/tab-split.js')
};

const loadedTabModules = new Map();
const pendingTabLoads = new Map();
const initializedTabs = new Set();

const handleCompressBridge = async (file) => {
  const mod = await ensureTabLoaded('compress');
  return mod && typeof mod.handleCompressFileSelected === 'function' ? mod.handleCompressFileSelected(file) : undefined;
};
const handleSplitBridge = async (file) => {
  const mod = await ensureTabLoaded('split');
  return mod && typeof mod.handleSplitFileSelected === 'function' ? mod.handleSplitFileSelected(file) : undefined;
};
const handleInvertBridge = async (file) => {
  const mod = await ensureTabLoaded('invert');
  return mod && typeof mod.handleInvertFileSelected === 'function' ? mod.handleInvertFileSelected(file) : undefined;
};
const handleMergeBridge = async (files) => {
  const mod = await ensureTabLoaded('merge');
  return mod && typeof mod.handleMergeFilesAdded === 'function' ? mod.handleMergeFilesAdded(files) : undefined;
};
const handleRemoveBridge = async (file) => {
  const mod = await ensureTabLoaded('remove');
  return mod && typeof mod.handleRemoveFileSelected === 'function' ? mod.handleRemoveFileSelected(file) : undefined;
};
const handleSlidesBridge = async (file) => {
  const mod = await ensureTabLoaded('slides');
  return mod && typeof mod.handleSlidesFileSelected === 'function' ? mod.handleSlidesFileSelected(file) : undefined;
};
const handlePdfToImagesBridge = async (file) => {
  const mod = await ensureTabLoaded('pdftoimages');
  return mod && typeof mod.handlePdfToImagesFileSelected === 'function' ? mod.handlePdfToImagesFileSelected(file) : undefined;
};
const handleImagesBridge = async (files) => {
  const mod = await ensureTabLoaded('images');
  return mod && typeof mod.handleImageFilesAdded === 'function' ? mod.handleImageFilesAdded(files) : undefined;
};

/**
 * Dynamically imports and initializes a tool tab controller on first use.
 * Preserves window.* compatibility bindings cleanly without parsing 200+ KB JS on Home boot.
 */
export async function ensureTabLoaded(tabName) {
  if (!tabName || tabName === 'home' || !TAB_IMPORTERS[tabName]) return null;

  if (loadedTabModules.has(tabName)) {
    return loadedTabModules.get(tabName);
  }
  if (pendingTabLoads.has(tabName)) {
    return pendingTabLoads.get(tabName);
  }

  const loadPromise = (async () => {
    const mod = await TAB_IMPORTERS[tabName]();
    loadedTabModules.set(tabName, mod);

    const hasDom = typeof document !== 'undefined' && Boolean(document.getElementById('mergeTabView'));

    if (tabName === 'merge') {
      if (hasDom && !initializedTabs.has('merge')) {
        initializedTabs.add('merge');
        mod.initMergeTab(switchTab, handleCompressBridge);
        mod.setDefaultOutputFilename();
      }
    } else if (tabName === 'remove') {
      if (typeof window !== 'undefined') {
        window.evictPageCanvas = mod.evictPageCanvas;
        window.evictAllCanvases = mod.evictAllCanvases;
        window.getOptimalCanvasBudget = mod.getOptimalCanvasBudget;
        window.rehydratePageCanvas = mod.rehydratePageCanvas;
        window.MAX_ACTIVE_CANVASES = mod.MAX_ACTIVE_CANVASES;
      }
      if (hasDom && !initializedTabs.has('remove')) {
        initializedTabs.add('remove');
        mod.initRemoveTab(switchTab, handleCompressBridge, handleSplitBridge);
      }
    } else if (tabName === 'slides') {
      if (hasDom && !initializedTabs.has('slides')) {
        initializedTabs.add('slides');
        mod.initSlidesTab(switchTab, handleInvertBridge);
      }
    } else if (tabName === 'invert') {
      if (hasDom && !initializedTabs.has('invert')) {
        initializedTabs.add('invert');
        mod.initInvertTab(switchTab);
      }
    } else if (tabName === 'compress') {
      if (hasDom && !initializedTabs.has('compress')) {
        initializedTabs.add('compress');
        mod.initCompressTab(switchTab);
      }
    } else if (tabName === 'images') {
      if (hasDom && !initializedTabs.has('images')) {
        initializedTabs.add('images');
        mod.initImagesTab(switchTab, handleCompressBridge);
      }
    } else if (tabName === 'pdftoimages') {
      if (typeof window !== 'undefined') {
        window.cleanupGalleryMemory = mod.cleanupGalleryMemory;
      }
      if (hasDom && !initializedTabs.has('pdftoimages')) {
        initializedTabs.add('pdftoimages');
        mod.initPdfToImagesTab();
      }
    } else if (tabName === 'split') {
      if (typeof window !== 'undefined') {
        window.parseRangeGroups = mod.parseRangeGroups;
      }
      if (hasDom && !initializedTabs.has('split')) {
        initializedTabs.add('split');
        mod.initSplitTab(switchTab, handleCompressBridge);
      }
    }

    if (hasDom) {
      ensurePipelineProgress(tabName);
      const panelEl = document.getElementById(
        tabName === 'pdftoimages' ? 'pdfToImagesTabView' : `${tabName}TabView`
      );
      if (panelEl) panelEl.dataset.tabReady = 'true';
    }
    return mod;
  })();

  pendingTabLoads.set(tabName, loadPromise);
  try {
    return await loadPromise;
  } finally {
    pendingTabLoads.delete(tabName);
  }
}

export async function ensureAllTabsLoadedForTest() {
  return Promise.all(Object.keys(TAB_IMPORTERS).map((name) => ensureTabLoaded(name)));
}

// Global Backward-Compatibility Bindings for Unit Tests & Integrations
if (typeof window !== 'undefined') {
  window.WorkerPoolManager = WorkerPoolManager;
  window.PDF_TOOLS_WORKER_POOL = appWorkerPool;
  window.isValidPdfFile = isValidPdfFile;
  window.isValidImageFile = isValidImageFile;
  window.createZipArchive = createZipArchive;
  window.mergeState = mergeState;
  window.removeState = removeState;
  window.slidesState = slidesState;
  window.invertState = invertState;
  window.compressState = compressState;
  window.imagesState = imagesState;
  window.pdfToImagesState = pdfToImagesState;
  window.splitState = splitState;
  window.handleMergeFilesAdded = handleMergeBridge;
  window.handleCompressFileSelected = handleCompressBridge;
  window.handleRemoveFileSelected = handleRemoveBridge;
  window.handleSplitFileSelected = handleSplitBridge;
  window.handleSlidesFileSelected = handleSlidesBridge;
  window.handleInvertFileSelected = handleInvertBridge;
  window.handlePdfToImagesFileSelected = handlePdfToImagesBridge;
  window.handleImageFilesAdded = handleImagesBridge;
  window.ensureTabLoaded = ensureTabLoaded;
  window.ensureAllTabsLoadedForTest = ensureAllTabsLoadedForTest;
  window.switchTab = switchTab;
  window.trackToolUsage = trackToolUsage;
  window.incrementProcessedCounter = incrementProcessedCounter;
  window.getCounterStats = getCounterStats;
  window.openShareModal = openShareModal;
  window.closeShareModal = closeShareModal;
  window.ensurePdfLibLoaded = ensurePdfLibLoaded;
  window.ensurePdfJsLoaded = ensurePdfJsLoaded;
  window.ensureSortableLoaded = ensureSortableLoaded;
  window.ensureAllPdfEngines = ensureAllPdfEngines;
  window.preloadEngineForTool = preloadEngineForTool;
  window.injectPrefetchHint = injectPrefetchHint;
  window.prewarmPdfWorker = prewarmPdfWorker;
  window.getEngineStatus = getEngineStatus;
  window.toggleThemeWithTransition = toggleThemeWithTransition;
  window.showToast = showToast;
  window.updatePipelineProgress = updatePipelineProgress;
  window.resetPipelineProgress = resetPipelineProgress;
  window.playAudioCue = playAudioCue;
  window.triggerHaptic = triggerHaptic;
  window.toggleSound = toggleSound;
  window.isSoundEnabled = isSoundEnabled;
  window.setSoundEnabled = setSoundEnabled;
  window.showDropzoneSuccessBadge = showDropzoneSuccessBadge;
  window.openLightbox = openLightbox;
  window.closeLightbox = closeLightbox;
  window.zoomLightboxBy = zoomBy;
  window.resetLightboxZoom = resetZoom;
  window.rotateLightboxCW = rotateCW;
  window.triggerSuccessBurst = triggerSuccessBurst;
  window.triggerGlowPulse = triggerGlowPulse;
  window.checkOfflineReadiness = checkOfflineReadiness;
  window.initConnectivityMonitor = initConnectivityMonitor;
  window.openMobileDrawer = openMobileDrawer;
  window.closeMobileDrawer = closeMobileDrawer;
  window.getActiveTabPrimaryButton = getActiveTabPrimaryButton;
  window.triggerActiveTabExecution = triggerActiveTabExecution;
  window.initVersionBadge = initVersionBadge;
  window.getDeviceProfile = getDeviceProfile;
  window.releaseMemoryForTab = releaseMemoryForTab;
}

export function getActiveTabPrimaryButton() {
  const currentTab = window.currentTab || 'home';
  const buttonMap = {
    merge: 'mergeBtn',
    remove: 'executeRemoveBtn',
    slides: 'executeSlidesBtn',
    invert: 'executeInvertBtn',
    compress: 'executeCompressBtn',
    images: 'executeImagesBtn',
    pdftoimages: 'pdfToImagesExecuteBtn',
    split: 'executeSplitBtn'
  };
  const btnId = buttonMap[currentTab];
  if (!btnId) return null;
  const btn = document.getElementById(btnId);
  if (!btn) return null;
  const isHidden = btn.offsetParent === null || btn.disabled || btn.classList.contains('hidden');
  return isHidden ? null : btn;
}

export function triggerActiveTabExecution() {
  const btn = getActiveTabPrimaryButton();
  if (btn) {
    if (typeof window.playAudioCue === 'function') window.playAudioCue('button');
    if (typeof window.triggerHaptic === 'function') window.triggerHaptic('medium');
    btn.classList.add('btn-keyboard-active');
    setTimeout(() => btn.classList.remove('btn-keyboard-active'), 220);
    btn.click();
    return true;
  }
  return false;
}

export {
  ensurePdfLibLoaded,
  ensurePdfJsLoaded,
  ensureSortableLoaded,
  ensureAllPdfEngines,
  preloadEngineForTool,
  initEnginePreloader,
  injectPrefetchHint,
  prewarmPdfWorker,
  getEngineStatus
};

export function releaseMemoryForTab(tabName) {
  if (!tabName) return;
  closeLightbox();

  const mod = loadedTabModules.get(tabName);
  if (tabName === 'remove') {
    if (mod && typeof mod.releaseRemoveMemory === 'function') {
      mod.releaseRemoveMemory();
    } else if (typeof window !== 'undefined' && typeof window.evictAllCanvases === 'function') {
      window.evictAllCanvases();
    } else if (typeof document !== 'undefined') {
      document.querySelectorAll('.page-canvas').forEach((canvas) => {
        canvas.width = 0;
        canvas.height = 0;
      });
    }
  } else if (tabName === 'invert' && mod && typeof mod.releaseInvertMemory === 'function') {
    mod.releaseInvertMemory();
  } else if (tabName === 'compress' && mod && typeof mod.releaseCompressMemory === 'function') {
    mod.releaseCompressMemory();
  } else if (tabName === 'slides' && mod && typeof mod.releaseSlidesMemory === 'function') {
    mod.releaseSlidesMemory();
  } else if (tabName === 'pdftoimages' && mod && typeof mod.releasePdfToImagesMemory === 'function') {
    mod.releasePdfToImagesMemory();
  } else if (tabName === 'images' && mod && typeof mod.releaseImagesMemory === 'function') {
    mod.releaseImagesMemory();
  } else if (tabName === 'merge' && mod && typeof mod.releaseMergeMemory === 'function') {
    mod.releaseMergeMemory();
  } else if (tabName === 'split' && splitState) {
    splitState.srcDoc = null;
  }
}

/**
 * Instant Tab Navigation Controller
 * Switches views synchronously with zero view-transition stalls, reclaims outgoing tab RAM, and lazy-loads modules.
 */
export function switchTab(tab) {
  const prevTab = window.currentTab;
  if (prevTab && prevTab !== tab) {
    releaseMemoryForTab(prevTab);
  }

  const {
    tabHomeBtn,
    tabMergeBtn,
    tabRemoveBtn,
    tabSlidesBtn,
    tabInvertBtn,
    tabCompressBtn,
    tabImagesBtn,
    tabPdfToImagesBtn,
    tabSplitBtn,
    homeTabView,
    mergeTabView,
    removeTabView,
    slidesTabView,
    invertTabView,
    compressTabView,
    imagesTabView,
    pdfToImagesTabView,
    splitTabView,
    appMainSubtitle
  } = elements;

  window.currentTab = tab;

  [tabHomeBtn, tabMergeBtn, tabRemoveBtn, tabSlidesBtn, tabInvertBtn, tabCompressBtn, tabImagesBtn, tabPdfToImagesBtn, tabSplitBtn].forEach((btn) => {
    if (btn) {
      btn.classList.remove('active');
      btn.setAttribute('aria-selected', 'false');
    }
  });

  [homeTabView, mergeTabView, removeTabView, slidesTabView, invertTabView, compressTabView, imagesTabView, pdfToImagesTabView, splitTabView].forEach((view) => {
    if (view) view.classList.add('hidden');
  });

  let activeBtn = null;
  if (tab !== 'home') {
    preloadEngineForTool(tab).catch(() => {});
  }

  if (tab === 'home') {
    activeBtn = tabHomeBtn;
    if (tabHomeBtn) { tabHomeBtn.classList.add('active'); tabHomeBtn.setAttribute('aria-selected', 'true'); }
    if (homeTabView) homeTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = '100% In-Browser & Private PDF Tools • Zero Server Uploads';
  } else if (tab === 'merge') {
    activeBtn = tabMergeBtn;
    if (tabMergeBtn) { tabMergeBtn.classList.add('active'); tabMergeBtn.setAttribute('aria-selected', 'true'); }
    if (mergeTabView) mergeTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Sort by timestamp or drag & drop to reorder';
  } else if (tab === 'remove') {
    activeBtn = tabRemoveBtn;
    if (tabRemoveBtn) { tabRemoveBtn.classList.add('active'); tabRemoveBtn.setAttribute('aria-selected', 'true'); }
    if (removeTabView) removeTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Select, rotate, and organize pages with live visual preview';
  } else if (tab === 'slides') {
    activeBtn = tabSlidesBtn;
    if (tabSlidesBtn) { tabSlidesBtn.classList.add('active'); tabSlidesBtn.setAttribute('aria-selected', 'true'); }
    if (slidesTabView) slidesTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Fit 3 presentation slides per A4 page for printing & notes';
  } else if (tab === 'invert') {
    activeBtn = tabInvertBtn;
    if (tabInvertBtn) { tabInvertBtn.classList.add('active'); tabInvertBtn.setAttribute('aria-selected', 'true'); }
    if (invertTabView) invertTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Invert dark PDF pages to clean white paper for hardcopy printing';
  } else if (tab === 'compress') {
    activeBtn = tabCompressBtn;
    if (tabCompressBtn) { tabCompressBtn.classList.add('active'); tabCompressBtn.setAttribute('aria-selected', 'true'); }
    if (compressTabView) compressTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Compress and shrink large PDF files with zero or visually-lossless quality';
  } else if (tab === 'images') {
    activeBtn = tabImagesBtn;
    if (tabImagesBtn) { tabImagesBtn.classList.add('active'); tabImagesBtn.setAttribute('aria-selected', 'true'); }
    if (imagesTabView) imagesTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Convert JPG, PNG, and WebP images into a single clean PDF document';
  } else if (tab === 'pdftoimages') {
    activeBtn = tabPdfToImagesBtn;
    if (tabPdfToImagesBtn) { tabPdfToImagesBtn.classList.add('active'); tabPdfToImagesBtn.setAttribute('aria-selected', 'true'); }
    if (pdfToImagesTabView) pdfToImagesTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Convert PDF pages into high-resolution JPG or PNG images & download as ZIP';
  } else if (tab === 'split') {
    activeBtn = tabSplitBtn;
    if (tabSplitBtn) { tabSplitBtn.classList.add('active'); tabSplitBtn.setAttribute('aria-selected', 'true'); }
    if (splitTabView) splitTabView.classList.remove('hidden');
    if (appMainSubtitle) appMainSubtitle.textContent = 'Extract specific page ranges or split into multiple separate PDF documents';
  }

  // Defer scrollIntoView to post-paint rAF without smooth scroll stall
  if (activeBtn && typeof activeBtn.scrollIntoView === 'function' && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      try {
        activeBtn.scrollIntoView({ behavior: 'auto', inline: 'center', block: 'nearest' });
      } catch (e) {}
    });
  }

  // Update floating mobile navigation label & icon
  const mobileNavTitle = document.getElementById('mobileNavCurrentTitle');
  const mobileNavIcon = document.getElementById('mobileNavCurrentIcon');
  if (mobileNavTitle && mobileNavIcon) {
    const toolMeta = {
      home: { title: 'All Tools', icon: 'grid' },
      merge: { title: 'Merge PDFs', icon: 'merge' },
      split: { title: 'Split PDF', icon: 'split' },
      remove: { title: 'Remove Pages', icon: 'scissors' },
      slides: { title: 'Slides to A4', icon: 'layers' },
      invert: { title: 'Invert Colors', icon: 'sun-moon' },
      compress: { title: 'Compress PDF', icon: 'minimize-2' },
      images: { title: 'Image to PDF', icon: 'images' },
      pdftoimages: { title: 'PDF to Images', icon: 'file-image' }
    };
    const meta = toolMeta[tab] || { title: 'All Tools', icon: 'grid' };
    mobileNavTitle.textContent = meta.title;
    mobileNavIcon.innerHTML = `<svg class="w-4 h-4 shrink-0" aria-hidden="true"><use href="#lucide-${meta.icon}"></use></svg>`;
  }

  if (prevTab !== undefined && prevTab !== tab && typeof window !== 'undefined' && window.history && window.history.replaceState) {
    try {
      window.history.replaceState(null, '', '#' + tab);
    } catch (e) {}
  }
  if (prevTab && prevTab !== tab) {
    playAudioCue('toggle');
    triggerHaptic('light');
  }
  trackToolUsage(tab, 'viewed');

  const readyPromise = tab === 'home'
    ? Promise.resolve(null)
    : ensureTabLoaded(tab).then((mod) => {
        if (tab === 'remove' && prevTab && prevTab !== 'remove' && mod && typeof mod.restoreRemoveThumbnailsIfNeeded === 'function') {
          mod.restoreRemoveThumbnailsIfNeeded();
        }
        return mod;
      }).catch((err) => {
        console.warn(`[App] Lazy load error for tab "${tab}":`, err);
        return null;
      });

  return readyPromise;
}


/**
 * Opens the mobile tool selector bottom drawer cleanly.
 */
export function openMobileDrawer() {
  const mobileToolsDrawer = document.getElementById('mobileToolsDrawer');
  if (!mobileToolsDrawer) return;
  if (typeof window.playAudioCue === 'function') window.playAudioCue('toggle');
  if (typeof window.triggerHaptic === 'function') window.triggerHaptic('light');

  // Highlight active tool in mobile drawer
  const drawerItems = document.querySelectorAll('[data-drawer-tab]');
  const currentTab = window.currentTab || 'home';
  drawerItems.forEach((btn) => {
    const tabName = btn.dataset.drawerTab;
    if (tabName === currentTab) {
      btn.classList.add('is-active-tool');
    } else {
      btn.classList.remove('is-active-tool');
    }
  });

  mobileToolsDrawer.classList.remove('hidden');
  void mobileToolsDrawer.offsetHeight; // Force reflow
  mobileToolsDrawer.classList.remove('drawer-closing');
  mobileToolsDrawer.classList.add('drawer-open');
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = 'hidden';
  }
}

/**
 * Closes the mobile tool selector bottom drawer with a smooth slide-down exit animation.
 */
export function closeMobileDrawer() {
  const mobileToolsDrawer = document.getElementById('mobileToolsDrawer');
  if (!mobileToolsDrawer) return;
  if (typeof window.playAudioCue === 'function') window.playAudioCue('toggle');
  if (typeof window.triggerHaptic === 'function') window.triggerHaptic('light');

  mobileToolsDrawer.classList.remove('drawer-open');
  mobileToolsDrawer.classList.add('drawer-closing');
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = '';
  }

  setTimeout(() => {
    if (mobileToolsDrawer.classList.contains('drawer-closing')) {
      mobileToolsDrawer.classList.add('hidden');
      mobileToolsDrawer.classList.remove('drawer-closing');
    }
  }, 220);
}

/**
 * Syncs the subtle footer version badge from version.json when online.
 */
export async function initVersionBadge() {
  const badge = typeof document !== 'undefined' ? document.getElementById('appVersionBadge') : null;
  if (!badge || typeof fetch !== 'function') return null;
  try {
    const res = await fetch('./version.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && typeof data.version === 'string' && data.version.trim()) {
      const prefix = badge.dataset.prefix || 'v';
      badge.textContent = `${prefix}${data.version.trim()}`;
      return data.version.trim();
    }
  } catch (err) {
    // Offline fallback: preserve the stamped DOM badge text
  }
  return null;
}

async function createInMemorySamplePdf({ darkBg = false, pages = 4, filename = 'Sample.pdf' } = {}) {
  await ensurePdfLibLoaded();
  if (!window.PDFLib) return null;
  const { PDFDocument, rgb, StandardFonts } = window.PDFLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= pages; i++) {
    const page = doc.addPage([612, 396]);
    if (darkBg) {
      page.drawRectangle({ x: 0, y: 0, width: 612, height: 396, color: rgb(0.08, 0.1, 0.14) });
      page.drawText(`Dark Slide ${i} of ${pages}`, { x: 48, y: 210, size: 28, font, color: rgb(0.95, 0.96, 1) });
    } else {
      page.drawText(`Sample Document Page ${i} of ${pages}`, { x: 48, y: 210, size: 24, font, color: rgb(0.15, 0.18, 0.25) });
    }
  }
  const bytes = await doc.save();
  return new File([bytes], filename, { type: 'application/pdf', lastModified: Date.now() });
}

function registerServiceWorkerAndAnalytics() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  if (window.top !== window.self) {
    try {
      window.top.location = window.self.location;
    } catch (e) {
      document.documentElement.style.display = 'none';
    }
  }

  if ('serviceWorker' in navigator) {
    const registerSw = () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    };
    if (document.readyState === 'complete') {
      registerSw();
    } else {
      window.addEventListener('load', registerSw, { once: true });
    }

    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });
  }

  // Non-blocking Google Font loader (CSP-safe, zero render block)
  if (!document.getElementById('jakartaFontLink')) {
    const link = document.createElement('link');
    link.id = 'jakartaFontLink';
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap';
    document.head.appendChild(link);
  }

  // Cloudflare Web Analytics (Production Only)
  if (!['localhost', '127.0.0.1'].includes(window.location.hostname) && !document.querySelector('script[data-cf-beacon]')) {
    const s = document.createElement('script');
    s.defer = true;
    s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.setAttribute('data-cf-beacon', '{"token": "0ffab1040573429cadd41caeceb23db9"}');
    document.body.appendChild(s);
  }
}

/**
 * Main Application Bootloader (Loads only Home & shell upfront; tool tabs lazy-load on first visit)
 */
export async function init() {
  if (!document.getElementById('mergeTabView')) {
    // DOM elements not present (e.g. running inside headless unit tests)
    return;
  }

  registerServiceWorkerAndAnalytics();
  initTheme();
  initTactileFeedback();
  initLightbox();
  initConfetti();
  initVersionBadge();

  initHomeTab(switchTab, {
    handleMergeFilesAdded: handleMergeBridge,
    handleCompressFileSelected: handleCompressBridge,
    handleRemoveFileSelected: handleRemoveBridge,
    handleSplitFileSelected: handleSplitBridge,
    handleSlidesFileSelected: handleSlidesBridge,
    handleInvertFileSelected: handleInvertBridge,
    handlePdfToImagesFileSelected: handlePdfToImagesBridge,
    handleImageFilesAdded: handleImagesBridge
  });

  // Navigation tab bar click listener
  const navTabsContainer = document.querySelector('.nav-tabs');
  if (navTabsContainer) {
    navTabsContainer.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('.nav-tab');
      if (tabBtn && tabBtn.dataset.tab) {
        switchTab(tabBtn.dataset.tab);
      }
    });
  }

  // Modal grab-handle bindings (replaces inline HTML onclick handlers for strict CSP)
  [
    ['#homeUniversalModal .bottom-sheet-grab-handle', 'closeHomeModalBtn'],
    ['#appShareModal .bottom-sheet-grab-handle', 'closeShareModalBtn'],
    ['#pwaInstallModal .bottom-sheet-grab-handle', 'closeInstallModalBtn']
  ].forEach(([handleSelector, closeBtnId]) => {
    const handleEl = document.querySelector(handleSelector);
    if (handleEl) {
      handleEl.addEventListener('click', () => {
        const closeBtn = document.getElementById(closeBtnId);
        if (closeBtn) closeBtn.click();
      });
    }
  });

  initPWAInstallBanner();
  initConnectivityMonitor();
  initCounter();
  initPipelineProgress();
  initShareModal();
  initEnginePreloader();

  // Mobile Floating Navigation & Quick Action Drawer
  const mobileNavHomeBtn = document.getElementById('mobileNavHomeBtn');
  const mobileNavToolsBtn = document.getElementById('mobileNavToolsBtn');
  const mobileNavThemeBtn = document.getElementById('mobileNavThemeBtn');
  const mobileToolsDrawer = document.getElementById('mobileToolsDrawer');
  const closeMobileDrawerBtn = document.getElementById('closeMobileDrawerBtn');
  const closeMobileDrawerBar = document.getElementById('closeMobileDrawerBar');
  const drawerItems = document.querySelectorAll('[data-drawer-tab]');
  const sheetContent = mobileToolsDrawer ? mobileToolsDrawer.querySelector('.bottom-sheet-content') : null;

  if (mobileNavHomeBtn) {
    mobileNavHomeBtn.addEventListener('click', () => switchTab('home'));
  }

  if (mobileNavToolsBtn) {
    mobileNavToolsBtn.addEventListener('click', openMobileDrawer);
  }
  if (closeMobileDrawerBtn) {
    closeMobileDrawerBtn.addEventListener('click', closeMobileDrawer);
  }
  if (closeMobileDrawerBar) {
    closeMobileDrawerBar.addEventListener('click', closeMobileDrawer);
  }
  if (mobileToolsDrawer) {
    mobileToolsDrawer.addEventListener('click', (e) => {
      if (e.target === mobileToolsDrawer) closeMobileDrawer();
    });
  }

  const homeInstallTrigger = document.getElementById('homeInstallTrigger');
  if (homeInstallTrigger) {
    homeInstallTrigger.addEventListener('click', () => {
      document.getElementById('headerInstallBtn')?.click();
    });
  }

  // Keyboard accessibility: Escape closes drawer, Ctrl/Cmd+Enter executes active tool
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mobileToolsDrawer && !mobileToolsDrawer.classList.contains('hidden')) {
      closeMobileDrawer();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      const handled = triggerActiveTabExecution();
      if (handled) {
        e.preventDefault();
      }
    }
  });

  // Touch swipe-down to dismiss
  if (sheetContent) {
    let touchStartY = 0;
    let currentTranslateY = 0;
    let isDragging = false;
    let swipeRafId = null;

    sheetContent.addEventListener('touchstart', (e) => {
      if (sheetContent.scrollTop <= 0) {
        touchStartY = e.touches[0].clientY;
        isDragging = true;
      }
    }, { passive: true });

    sheetContent.addEventListener('touchmove', (e) => {
      if (!isDragging) return;
      const touchY = e.touches[0].clientY;
      const diff = touchY - touchStartY;
      if (diff > 0) {
        currentTranslateY = diff;
        if (!swipeRafId) {
          swipeRafId = requestAnimationFrame(() => {
            swipeRafId = null;
            sheetContent.style.transition = 'none';
            sheetContent.style.transform = `translateY(${currentTranslateY}px)`;
          });
        }
      }
    }, { passive: true });

    const endSwipe = () => {
      if (!isDragging) return;
      isDragging = false;
      if (swipeRafId) {
        cancelAnimationFrame(swipeRafId);
        swipeRafId = null;
      }
      sheetContent.style.transition = '';
      sheetContent.style.transform = '';
      if (currentTranslateY > 60) {
        closeMobileDrawer();
      }
      currentTranslateY = 0;
    };
    sheetContent.addEventListener('touchend', endSwipe, { passive: true });
    sheetContent.addEventListener('touchcancel', endSwipe, { passive: true });
  }

  drawerItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.drawerTab;
      closeMobileDrawer();
      if (target) switchTab(target);
    });
  });

  if (mobileNavThemeBtn) {
    mobileNavThemeBtn.addEventListener('click', (e) => {
      toggleThemeWithTransition(e);
    });
  }

  // Handle URL query parameters and direct deep linking
  const urlParams = new URLSearchParams(window.location.search);
  const tabParam = urlParams.get('tab') || window.location.hash.replace('#', '');
  const isDemo = urlParams.get('demo') === 'true';

  if (tabParam === 'slides') {
    await switchTab('slides').catch(() => {});
    if (isDemo) {
      createInMemorySamplePdf({ darkBg: false, pages: 6, filename: 'Quarterly_Presentation_Slides.pdf' })
        .then((file) => file && handleSlidesBridge(file))
        .catch((err) => console.warn('Could not generate demo sample:', err));
    }
  } else if (tabParam === 'remove') {
    await switchTab('remove').catch(() => {});
  } else if (tabParam === 'invert') {
    await switchTab('invert').catch(() => {});
    if (isDemo) {
      createInMemorySamplePdf({ darkBg: true, pages: 4, filename: 'Dark_Theme_Presentation.pdf' })
        .then((file) => file && handleInvertBridge(file))
        .catch((err) => console.warn('Could not generate demo sample:', err));
    }
  } else if (tabParam === 'compress') {
    await switchTab('compress').catch(() => {});
    if (isDemo) {
      createInMemorySamplePdf({ darkBg: false, pages: 4, filename: 'Sample_Report.pdf' })
        .then((file) => file && handleCompressBridge(file))
        .catch((err) => console.warn('Could not generate demo sample:', err));
    }
  } else if (tabParam === 'images') {
    await switchTab('images').catch(() => {});
  } else if (tabParam === 'pdftoimages') {
    await switchTab('pdftoimages').catch(() => {});
  } else if (tabParam === 'split') {
    await switchTab('split').catch(() => {});
  } else if (tabParam === 'merge') {
    await switchTab('merge').catch(() => {});
  } else {
    switchTab('home');
  }

  window.addEventListener('hashchange', async () => {
    const hash = window.location.hash.replace('#', '');
    if (['home', 'merge', 'remove', 'slides', 'invert', 'compress', 'images', 'pdftoimages', 'split'].includes(hash)) {
      await switchTab(hash).catch(() => {});
    } else if (!hash) {
      switchTab('home');
    }
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      init().catch((err) => console.error('PDF Tools boot error:', err));
    });
  } else {
    init().catch((err) => console.error('PDF Tools boot error:', err));
  }
}

