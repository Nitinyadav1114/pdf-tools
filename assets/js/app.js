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
import { initCommandPalette } from './core/command-palette.js';
import { initPipelineProgress, updatePipelineProgress, resetPipelineProgress } from './core/pipeline-progress.js';
import { initTactileFeedback, playAudioCue, triggerHaptic, toggleSound, isSoundEnabled, setSoundEnabled, showDropzoneSuccessBadge } from './core/tactile-feedback.js';
import { initLightbox, openLightbox, closeLightbox, zoomBy, resetZoom, rotateCW } from './core/lightbox.js';
import { initConfetti, triggerSuccessBurst, triggerGlowPulse } from './core/confetti.js';
import { initSpotlightTracking } from './core/spotlight.js';
import { getDeviceProfile } from './core/device-profile.js';
export { initSpotlightTracking, getDeviceProfile };

import { initMergeTab, setDefaultOutputFilename, handleMergeFilesAdded } from './tabs/tab-merge.js';
import {
  initRemoveTab,
  handleRemoveFileSelected,
  evictPageCanvas,
  evictAllCanvases,
  getOptimalCanvasBudget,
  rehydratePageCanvas,
  releaseRemoveMemory,
  restoreRemoveThumbnailsIfNeeded,
  MAX_ACTIVE_CANVASES
} from './tabs/tab-remove.js';
import { initSlidesTab, handleSlidesFileSelected, releaseSlidesMemory } from './tabs/tab-slides.js';
import { initInvertTab, handleInvertFileSelected, releaseInvertMemory } from './tabs/tab-invert.js';
import { initCompressTab, handleCompressFileSelected, releaseCompressMemory } from './tabs/tab-compress.js';
import { initImagesTab, handleImageFilesAdded } from './tabs/tab-images.js';
import {
  initPdfToImagesTab,
  handlePdfToImagesFileSelected,
  cleanupGalleryMemory,
  releasePdfToImagesMemory
} from './tabs/tab-pdftoimages.js';
import { initSplitTab, handleSplitFileSelected, parseRangeGroups } from './tabs/tab-split.js';
import { initHomeTab } from './tabs/tab-home.js';
import {
  ensurePdfLibLoaded,
  ensurePdfJsLoaded,
  ensureAllPdfEngines,
  preloadEngineForTool,
  initEnginePreloader,
  injectPrefetchHint,
  prewarmPdfWorker,
  getEngineStatus
} from './core/engine-loader.js';

// Configure PDF.js worker
if (typeof window !== 'undefined' && window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/vendor/pdf.worker.min.js';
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
  window.parseRangeGroups = parseRangeGroups;
  window.handleMergeFilesAdded = handleMergeFilesAdded;
  window.handleCompressFileSelected = handleCompressFileSelected;
  window.handleRemoveFileSelected = handleRemoveFileSelected;
  window.handleSplitFileSelected = handleSplitFileSelected;
  window.handleSlidesFileSelected = handleSlidesFileSelected;
  window.handleInvertFileSelected = handleInvertFileSelected;
  window.handlePdfToImagesFileSelected = handlePdfToImagesFileSelected;
  window.handleImageFilesAdded = handleImageFilesAdded;
  window.switchTab = switchTab;
  window.trackToolUsage = trackToolUsage;
  window.incrementProcessedCounter = incrementProcessedCounter;
  window.getCounterStats = getCounterStats;
  window.openShareModal = openShareModal;
  window.closeShareModal = closeShareModal;
  window.ensurePdfLibLoaded = ensurePdfLibLoaded;
  window.ensurePdfJsLoaded = ensurePdfJsLoaded;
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
  window.evictPageCanvas = evictPageCanvas;
  window.evictAllCanvases = evictAllCanvases;
  window.getOptimalCanvasBudget = getOptimalCanvasBudget;
  window.cleanupGalleryMemory = cleanupGalleryMemory;
  window.rehydratePageCanvas = rehydratePageCanvas;
  window.MAX_ACTIVE_CANVASES = MAX_ACTIVE_CANVASES;
  window.checkOfflineReadiness = checkOfflineReadiness;
  window.initConnectivityMonitor = initConnectivityMonitor;
  window.openMobileDrawer = openMobileDrawer;
  window.closeMobileDrawer = closeMobileDrawer;
  window.getActiveTabPrimaryButton = getActiveTabPrimaryButton;
  window.triggerActiveTabExecution = triggerActiveTabExecution;
  window.initSpotlightTracking = initSpotlightTracking;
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
    setTimeout(() => btn.classList.remove('btn-keyboard-active'), 320);
    btn.click();
    return true;
  }
  return false;
}

export {
  ensurePdfLibLoaded,
  ensurePdfJsLoaded,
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
  if (tabName === 'remove') releaseRemoveMemory();
  else if (tabName === 'invert') releaseInvertMemory();
  else if (tabName === 'compress') releaseCompressMemory();
  else if (tabName === 'slides') releaseSlidesMemory();
  else if (tabName === 'pdftoimages') releasePdfToImagesMemory();
}

/**
 * Tab Navigation Controller
 * Switches visible views, reclaims outgoing tab memory, updates titles, and updates URL hash.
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
  const performDomUpdate = () => {
    [tabHomeBtn, tabMergeBtn, tabRemoveBtn, tabSlidesBtn, tabInvertBtn, tabCompressBtn, tabImagesBtn, tabPdfToImagesBtn, tabSplitBtn].forEach((btn) => {
      if (btn) btn.classList.remove('active');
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
      if (tabHomeBtn) tabHomeBtn.classList.add('active');
      if (homeTabView) homeTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = '100% In-Browser & Private PDF Tools • Zero Server Uploads';
    } else if (tab === 'merge') {
      activeBtn = tabMergeBtn;
      if (tabMergeBtn) tabMergeBtn.classList.add('active');
      if (mergeTabView) mergeTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Sort by timestamp or drag & drop to reorder';
    } else if (tab === 'remove') {
      activeBtn = tabRemoveBtn;
      if (tabRemoveBtn) tabRemoveBtn.classList.add('active');
      if (removeTabView) removeTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Select, rotate, and organize pages with live visual preview';
      if (prevTab && prevTab !== 'remove') {
        restoreRemoveThumbnailsIfNeeded();
      }
    } else if (tab === 'slides') {
      activeBtn = tabSlidesBtn;
      if (tabSlidesBtn) tabSlidesBtn.classList.add('active');
      if (slidesTabView) slidesTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Fit 3 presentation slides per A4 page for printing & notes';
    } else if (tab === 'invert') {
      activeBtn = tabInvertBtn;
      if (tabInvertBtn) tabInvertBtn.classList.add('active');
      if (invertTabView) invertTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Invert dark PDF pages to clean white paper for hardcopy printing';
    } else if (tab === 'compress') {
      activeBtn = tabCompressBtn;
      if (tabCompressBtn) tabCompressBtn.classList.add('active');
      if (compressTabView) compressTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Compress and shrink large PDF files with zero or visually-lossless quality';
    } else if (tab === 'images') {
      activeBtn = tabImagesBtn;
      if (tabImagesBtn) tabImagesBtn.classList.add('active');
      if (imagesTabView) imagesTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Convert JPG, PNG, and WebP images into a single clean PDF document';
    } else if (tab === 'pdftoimages') {
      activeBtn = tabPdfToImagesBtn;
      if (tabPdfToImagesBtn) tabPdfToImagesBtn.classList.add('active');
      if (pdfToImagesTabView) pdfToImagesTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Convert PDF pages into high-resolution JPG or PNG images & download as ZIP';
    } else if (tab === 'split') {
      activeBtn = tabSplitBtn;
      if (tabSplitBtn) tabSplitBtn.classList.add('active');
      if (splitTabView) splitTabView.classList.remove('hidden');
      if (appMainSubtitle) appMainSubtitle.textContent = 'Extract specific page ranges or split into multiple separate PDF documents';
    }

    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      try {
        activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      } catch (e) {
        // Fallback
      }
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
      mobileNavIcon.innerHTML = `<svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-${meta.icon}"></use></svg>`;
    }
  };

  const hasReducedMotion = typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let transitionPromise;
  if (typeof document !== 'undefined' && document.startViewTransition && !hasReducedMotion) {
    const vt = document.startViewTransition(() => {
      performDomUpdate();
    });
    transitionPromise = vt.ready.catch(() => {});
  } else {
    performDomUpdate();
    transitionPromise = Promise.resolve();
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
  return transitionPromise;
}


/**
 * Opens the mobile tool selector bottom drawer with fluid spring physics.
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
  }, 280);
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

/**
 * Main Application Bootloader
 */
export async function init() {
  if (!document.getElementById('mergeTabView')) {
    // DOM elements not present (e.g. running inside headless unit tests)
    return;
  }

  initTheme();
  initTactileFeedback();
  initLightbox();
  initConfetti();
  initSpotlightTracking();
  initVersionBadge();
  setDefaultOutputFilename();

  // Initialize individual tool tabs
  initMergeTab(switchTab, handleCompressFileSelected);
  initRemoveTab(switchTab, handleCompressFileSelected, handleSplitFileSelected);
  initSlidesTab(switchTab, handleInvertFileSelected);
  initInvertTab(switchTab);
  initCompressTab(switchTab);
  initImagesTab(switchTab, handleCompressFileSelected);
  initPdfToImagesTab();
  initSplitTab(switchTab, handleCompressFileSelected);
  initHomeTab(switchTab, {
    handleMergeFilesAdded,
    handleCompressFileSelected,
    handleRemoveFileSelected,
    handleSplitFileSelected,
    handleSlidesFileSelected,
    handleInvertFileSelected,
    handlePdfToImagesFileSelected,
    handleImageFilesAdded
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
  // Delegated click listener above handles all .nav-tab buttons

  initPWAInstallBanner();
  initConnectivityMonitor();
  initCounter();
  initPipelineProgress();
  initCommandPalette({
    switchTab,
    openShareModal
  });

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



  const mobileDrawerSearchBtn = document.getElementById('mobileDrawerSearchBtn');
  if (mobileDrawerSearchBtn) {
    mobileDrawerSearchBtn.addEventListener('click', () => {
      closeMobileDrawer();
      if (typeof window.openCommandPalette === 'function') {
        window.openCommandPalette();
      }
    });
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
  if (tabParam === 'slides') {
    await switchTab('slides').catch(() => {});
    if (urlParams.get('demo') === 'true') {
      fetch('test_samples/Sample_8_Pages.pdf')
        .then((res) => res.blob())
        .then((blob) => {
          const sampleFile = new File([blob], 'Quarterly_Presentation_Slides.pdf', {
            type: 'application/pdf',
            lastModified: Date.now(),
          });
          handleSlidesFileSelected(sampleFile);
        })
        .catch((err) => console.warn('Could not load demo sample:', err));
    }
  } else if (tabParam === 'remove') {
    await switchTab('remove').catch(() => {});
  } else if (tabParam === 'invert') {
    await switchTab('invert').catch(() => {});
    if (urlParams.get('demo') === 'true') {
      fetch('test_samples/Dark_Sample_Slides.pdf')
        .then((res) => res.blob())
        .then((blob) => {
          const sampleFile = new File([blob], 'Dark_Theme_Presentation.pdf', {
            type: 'application/pdf',
            lastModified: Date.now(),
          });
          handleInvertFileSelected(sampleFile);
        })
        .catch((err) => console.warn('Could not load demo sample:', err));
    }
  } else if (tabParam === 'compress') {
    await switchTab('compress').catch(() => {});
    if (urlParams.get('demo') === 'true') {
      fetch('test_samples/Sample_8_Pages.pdf')
        .then((res) => res.blob())
        .then((blob) => {
          const sampleFile = new File([blob], 'Large_Merged_Report.pdf', {
            type: 'application/pdf',
            lastModified: Date.now(),
          });
          handleCompressFileSelected(sampleFile);
        })
        .catch((err) => console.warn('Could not load demo sample:', err));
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

