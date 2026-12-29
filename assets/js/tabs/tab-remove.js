/**
 * Tab 2: Remove Pages Logic
 * Interactive visual grid thumbnail browser, page selector, and PDF page remover.
 */

import { removeState } from '../core/state.js';
import { elements } from '../core/dom.js';
import {
  formatBytes,
  formatPageSet,
  parsePageInput,
  validatePageInput,
  isPasswordProtectedError,
  handleSharePdf,
  trackToolUsage,
  showToast
} from '../core/utils.js';
import { isValidPdfFile } from '../core/validators.js';
import { ensureAllPdfEngines, ensurePdfLibLoaded, ensureSortableLoaded } from '../core/engine-loader.js';
import { getDeviceProfile, getPdfDocumentOptions, safeCleanupPdfPage, yieldToMainThread } from '../core/device-profile.js';

const MAX_CONCURRENT_THUMBNAILS = 3;
export const MAX_ACTIVE_CANVASES = 18;
let gridRenderToken = 0;
let removeLoadToken = 0;
let removeProgressHideTimer = null;

export function getOptimalCanvasBudget() {
  return getDeviceProfile().canvasBudget;
}

export function evictAllCanvases() {
  if (typeof document === 'undefined') return 0;
  const canvases = document.querySelectorAll('.page-canvas');
  let count = 0;
  canvases.forEach((c) => {
    if (c.width > 0 || c.height > 0) {
      c.width = 0;
      c.height = 0;
      count++;
      const card = c.closest('.page-card');
      if (card) {
        const fallback = card.querySelector('.page-fallback-label');
        if (fallback) fallback.style.display = 'block';
      }
    }
  });
  if (removeState && removeState.renderedPages) {
    removeState.renderedPages.clear();
  }
  return count;
}

export function evictPageCanvas(pageNum) {
  const canvas = document.getElementById(`canvas_page_${pageNum}`);
  if (canvas && canvas.width > 0) {
    canvas.width = 0;
    canvas.height = 0;
    removeState.renderedPages.delete(pageNum);
    const card = canvas.closest('.page-card');
    if (card) {
      const fallback = card.querySelector('.page-fallback-label');
      if (fallback) fallback.style.display = 'block';
    }
  }
}

export function rehydratePageCanvas(pageNum) {
  if (!removeState.renderedPages.has(pageNum)) {
    queueThumbnailRender(pageNum);
  } else {
    // Refresh LRU position
    removeState.renderedPages.delete(pageNum);
    removeState.renderedPages.add(pageNum);
  }
}

export function releaseRemoveMemory() {
  gridRenderToken++;
  evictAllCanvases();
  if (removeState.observer) {
    removeState.observer.disconnect();
    removeState.observer = null;
  }
  removeState.thumbnailQueue = [];
  if (removeState.pdfDoc && typeof removeState.pdfDoc.destroy === 'function') {
    removeState.pdfDoc.destroy().catch(() => {});
  }
  removeState.pdfDoc = null;
}

export function restoreRemoveThumbnailsIfNeeded() {
  if (!removeState.arrayBuffer || removeState.totalPages <= 0) return;
  if (!removeState.pdfDoc && typeof window !== 'undefined' && window.pdfjsLib) {
    const token = removeLoadToken;
    pdfjsLib.getDocument(getPdfDocumentOptions(new Uint8Array(removeState.arrayBuffer.slice(0)))).promise
      .then((doc) => {
        if (token !== removeLoadToken || !removeState.arrayBuffer) {
          doc.destroy().catch(() => {});
          return;
        }
        removeState.pdfDoc = doc;
        // Re-use existing grid cards and custom DOM order if already built!
        if (elements.pagesGrid && elements.pagesGrid.children.length === removeState.totalPages) {
          reattachGridObserver();
        } else {
          renderPagesGrid();
        }
      })
      .catch(() => {});
  }
}

export async function handleRemoveFileSelected(file) {
  if (!file || (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))) {
    showToast('Please select a valid PDF file.', 'warning');
    return;
  }

  const isGenuinePdf = await isValidPdfFile(file);
  if (!isGenuinePdf) {
    showToast(`Security Warning: "${file.name}" is not a genuine PDF document. Upload rejected.`, 'error');
    return;
  }

  const token = ++removeLoadToken;
  if (removeState.pdfDoc) {
    removeState.pdfDoc.destroy().catch(() => {});
    removeState.pdfDoc = null;
  }
  removeState.file = file;
  removeState.selectedPages.clear();
  removeState.customOrder = null;
  if (elements.removeResultCard) elements.removeResultCard.classList.add('hidden');
  if (elements.removeProgressContainer) elements.removeProgressContainer.classList.add('hidden');

  if (elements.removeFileName) elements.removeFileName.textContent = file.name;
  if (elements.removeFileSubtext) elements.removeFileSubtext.textContent = `Loading pages • ${formatBytes(file.size)}...`;

  const baseName = file.name.replace(/\.pdf$/i, '');
  if (elements.removeOutputFilename) elements.removeOutputFilename.value = `${baseName}_pages_removed`;

  if (elements.removeDropzoneSection) elements.removeDropzoneSection.classList.add('hidden');
  if (elements.removeWorkspace) elements.removeWorkspace.classList.remove('hidden');

  try {
    const buf = await file.arrayBuffer();
    if (token !== removeLoadToken) return;
    removeState.arrayBuffer = buf;

    await ensureAllPdfEngines().catch(() => {});
    if (token !== removeLoadToken) return;
    if (!window.PDFLib) {
      throw new Error('PDF-Lib engine could not be loaded.');
    }
    const srcDoc = await PDFLib.PDFDocument.load(removeState.arrayBuffer, { ignoreEncryption: true });
    if (token !== removeLoadToken) return;
    removeState.totalPages = srcDoc.getPageCount();

    if (removeState.totalPages === 0) {
      throw new Error('Document contains no pages or could not be read.');
    }

    if (elements.removeFileSubtext) {
      elements.removeFileSubtext.textContent = `${removeState.totalPages} ${removeState.totalPages === 1 ? 'page' : 'pages'} total • ${formatBytes(file.size)}`;
    }

    renderPagesGrid();
    updateRemoveSummary();

    if (window.pdfjsLib) {
      pdfjsLib.getDocument(getPdfDocumentOptions(new Uint8Array(removeState.arrayBuffer.slice(0)))).promise
        .then((doc) => {
          if (token !== removeLoadToken) {
            doc.destroy().catch(() => {});
            return;
          }
          removeState.pdfDoc = doc;
          processThumbnailQueue();
        })
        .catch((e) => console.warn('PDF.js thumbnail loader:', e));
    }
  } catch (err) {
    if (isPasswordProtectedError(err)) {
      showToast('🔒 This PDF document is encrypted. Please remove password protection before uploading.', 'error');
      resetRemoveWorkspace();
      return;
    }
    console.error('Failed to load PDF for page removal:', err);
    showToast('Could not open this PDF: ' + (err.message || 'Unknown error'), 'error');
    resetRemoveWorkspace();
  }
}

export function resetRemoveWorkspace() {
  gridRenderToken++;
  removeLoadToken++;
  if (removeState.observer) {
    removeState.observer.disconnect();
    removeState.observer = null;
  }
  removeState.thumbnailQueue = [];
  removeState.renderedPages.clear();
  removeState.activeThumbnailWorkers = 0;

  if (elements.pagesGrid) {
    const existingCanvases = elements.pagesGrid.querySelectorAll('canvas');
    existingCanvases.forEach((c) => {
      c.width = 0;
      c.height = 0;
    });
    elements.pagesGrid.innerHTML = '';
  }

  if (removeState.sortableInstance) {
    try {
      removeState.sortableInstance.destroy();
    } catch (e) {}
    removeState.sortableInstance = null;
  }
  removeState.pageRotations.clear();
  removeState.customOrder = null;
  if (removeState.pdfDoc) {
    removeState.pdfDoc.destroy().catch(() => {});
  }
  removeState.file = null;
  removeState.arrayBuffer = null;
  removeState.pdfDoc = null;
  removeState.totalPages = 0;
  removeState.selectedPages.clear();
  removeState.isCancelled = false;

  if (removeState.outputUrl) {
    URL.revokeObjectURL(removeState.outputUrl);
    removeState.outputUrl = null;
    removeState.outputBlob = null;
  }

  if (elements.removeFileInput) elements.removeFileInput.value = '';
  if (elements.pagesToDeleteInput) elements.pagesToDeleteInput.value = '';
  if (elements.removeWorkspace) elements.removeWorkspace.classList.add('hidden');
  if (elements.removeDropzoneSection) elements.removeDropzoneSection.classList.remove('hidden');
  if (elements.removeResultCard) elements.removeResultCard.classList.add('hidden');
}

function queueThumbnailRender(pageNum) {
  if (removeState.renderedPages.has(pageNum)) {
    removeState.renderedPages.delete(pageNum);
    removeState.renderedPages.add(pageNum);
    return;
  }
  if (!removeState.thumbnailQueue.includes(pageNum)) {
    removeState.thumbnailQueue.push(pageNum);
  }
  processThumbnailQueue();
}

function processThumbnailQueue() {
  if (!removeState.pdfDoc) return;
  while (
    removeState.activeThumbnailWorkers < MAX_CONCURRENT_THUMBNAILS &&
    removeState.thumbnailQueue.length > 0
  ) {
    const pageNum = removeState.thumbnailQueue.shift();
    if (removeState.renderedPages.has(pageNum)) continue;

    removeState.activeThumbnailWorkers++;
    renderPageThumbnail(pageNum).finally(() => {
      removeState.activeThumbnailWorkers--;
      processThumbnailQueue();
    });
  }
}

export function rotatePage(pageNum, degreesDelta = 90, options = {}) {
  const current = removeState.pageRotations.get(pageNum) || 0;
  const next = ((current + degreesDelta) % 360 + 360) % 360;
  removeState.pageRotations.set(pageNum, next);
  if (!options.silent) {
    if (typeof window.playAudioCue === 'function') window.playAudioCue('toggle');
    if (typeof window.triggerHaptic === 'function') window.triggerHaptic('light');
  }
  const canvas = document.getElementById(`canvas_page_${pageNum}`);
  if (canvas) {
    canvas.style.transform = next !== 0 ? `rotate(${next}deg)` : '';
    canvas.style.transition = 'transform 0.2s ease';
  }
  const card = elements.pagesGrid ? elements.pagesGrid.querySelector(`.page-card[data-page-num="${pageNum}"]`) : null;
  if (card) {
    const rotBadge = card.querySelector('.page-rot-badge');
    if (rotBadge) {
      rotBadge.textContent = next !== 0 ? `${next}°` : '';
      rotBadge.classList.toggle('hidden', next === 0);
    }
    if (!options.skipSpinAnimation) {
      const rotateBtn = card.querySelector('.page-rotate-cw-btn');
      if (rotateBtn) {
        rotateBtn.classList.add('page-rotate-spin');
        setTimeout(() => rotateBtn.classList.remove('page-rotate-spin'), 220);
      }
      const dockRotateCw = card.querySelector('.page-dock-rotate-cw');
      if (dockRotateCw) {
        dockRotateCw.classList.add('page-rotate-spin');
        setTimeout(() => dockRotateCw.classList.remove('page-rotate-spin'), 220);
      }
    }
  }
}

export function rotateAllPages(degreesDelta = 90) {
  for (let p = 1; p <= removeState.totalPages; p++) {
    rotatePage(p, degreesDelta, { silent: true, skipSpinAnimation: true });
  }
  if (typeof window.playAudioCue === 'function') window.playAudioCue('toggle');
  if (typeof window.triggerHaptic === 'function') window.triggerHaptic('light');
}

function createGridObserver() {
  if (typeof window === 'undefined' || typeof window.IntersectionObserver === 'undefined') return null;
  return new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      const pageNum = parseInt(entry.target.dataset.pageNum, 10);
      if (!pageNum) return;

      if (entry.isIntersecting) {
        queueThumbnailRender(pageNum);
      } else {
        const budget = getOptimalCanvasBudget();
        if (removeState.totalPages > 12 && removeState.renderedPages.size > budget) {
          evictPageCanvas(pageNum);
        }
      }
    });
  }, {
    root: null,
    rootMargin: getDeviceProfile().observerRootMargin,
    threshold: 0.01,
  });
}

function reattachGridObserver() {
  if (!elements.pagesGrid) return;
  if (removeState.observer) {
    removeState.observer.disconnect();
    removeState.observer = null;
  }
  removeState.observer = createGridObserver();
  const cards = elements.pagesGrid.querySelectorAll('.page-card');
  cards.forEach((card) => {
    const p = parseInt(card.dataset.pageNum, 10);
    if (removeState.observer) {
      removeState.observer.observe(card);
    } else if (p) {
      queueThumbnailRender(p);
    }
  });
}

function buildPageCard(p) {
  const card = document.createElement('div');
  card.className = 'page-card';
  if (removeState.selectedPages.has(p)) {
    card.classList.add('marked-for-deletion');
  }
  card.dataset.pageNum = p;

  const rot = removeState.pageRotations.get(p) || 0;
  const isMarked = removeState.selectedPages.has(p);

  card.innerHTML = `
    <div class="page-card-header">
      <div class="page-header-meta">
        <span class="page-num-pill">
          <span class="page-num-dot"></span>
          <span>Page ${p}</span>
        </span>
        <span class="page-rot-badge ${rot === 0 ? 'hidden' : ''}">${rot ? rot + '°' : ''}</span>
      </div>
      <div class="page-card-actions">
        <button type="button" class="page-action-btn page-zoom-btn" title="Inspect Fullscreen (Zoom & Details)" aria-label="Zoom Page ${p}">
          <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-search"></use></svg>
        </button>
        <button type="button" class="page-action-btn page-rotate-cw-btn" title="Rotate 90° Clockwise" aria-label="Rotate Page ${p}">
          <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-rotate-cw"></use></svg>
        </button>
        <span class="page-status-badge">🗑️ Delete</span>
      </div>
    </div>
    <div class="page-canvas-wrapper">
      <canvas class="page-canvas" id="canvas_page_${p}" style="${rot !== 0 ? `transform: rotate(${rot}deg);` : ''}"></canvas>
      <div class="page-fallback-label">📄 Page ${p}</div>
      <div class="delete-watermark">
        <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-trash-2"></use></svg>
        <span>Marked to Delete</span>
      </div>
      <div class="page-hover-dock" role="toolbar" aria-label="Page ${p} quick actions">
        <button type="button" class="page-dock-btn page-dock-zoom" title="Inspect Fullscreen" aria-label="Inspect Page ${p}">
          <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-search"></use></svg>
        </button>
        <button type="button" class="page-dock-btn page-dock-rotate-cw" title="Rotate 90° Clockwise" aria-label="Rotate Page ${p} Clockwise">
          <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-rotate-cw"></use></svg>
        </button>
        <button type="button" class="page-dock-btn page-dock-rotate-ccw" title="Rotate 90° Counter-Clockwise" aria-label="Rotate Page ${p} Counter-Clockwise">
          <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-rotate-ccw"></use></svg>
        </button>
        <button type="button" class="page-dock-btn page-dock-toggle ${isMarked ? 'is-delete-active' : ''}" title="${isMarked ? 'Restore Page' : 'Mark to Delete'}" aria-label="Toggle Page ${p} Deletion">
          <svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="#lucide-${isMarked ? 'check' : 'trash-2'}"></use></svg>
        </button>
      </div>
    </div>
  `;

  const rotateBtn = card.querySelector('.page-rotate-cw-btn');
  if (rotateBtn) rotateBtn.addEventListener('click', (e) => { e.stopPropagation(); rotatePage(p, 90); });

  const dockRotateCw = card.querySelector('.page-dock-rotate-cw');
  if (dockRotateCw) dockRotateCw.addEventListener('click', (e) => { e.stopPropagation(); rotatePage(p, 90); });

  const dockRotateCcw = card.querySelector('.page-dock-rotate-ccw');
  if (dockRotateCcw) dockRotateCcw.addEventListener('click', (e) => { e.stopPropagation(); rotatePage(p, -90); });

  const zoomBtn = card.querySelector('.page-zoom-btn');
  if (zoomBtn) zoomBtn.addEventListener('click', (e) => { e.stopPropagation(); triggerPageLightbox(p); });

  const dockZoom = card.querySelector('.page-dock-zoom');
  if (dockZoom) dockZoom.addEventListener('click', (e) => { e.stopPropagation(); triggerPageLightbox(p); });

  const dockToggle = card.querySelector('.page-dock-toggle');
  if (dockToggle) dockToggle.addEventListener('click', (e) => { e.stopPropagation(); togglePageSelection(p); });

  card.addEventListener('dblclick', (e) => { e.stopPropagation(); triggerPageLightbox(p); });
  card.addEventListener('click', () => { togglePageSelection(p); });

  return card;
}

export function renderPagesGrid() {
  if (!elements.pagesGrid) return;
  const renderToken = ++gridRenderToken;

  if (removeState.observer) {
    removeState.observer.disconnect();
    removeState.observer = null;
  }
  removeState.renderedPages.clear();
  removeState.thumbnailQueue = [];
  removeState.activeThumbnailWorkers = 0;

  elements.pagesGrid.innerHTML = '';

  removeState.observer = createGridObserver();
  const hasObserver = Boolean(removeState.observer);

  const pageOrder = (Array.isArray(removeState.customOrder) && removeState.customOrder.length === removeState.totalPages)
    ? removeState.customOrder
    : Array.from({ length: removeState.totalPages }, (_, i) => i + 1);

  const INITIAL_SYNC_COUNT = 24;
  const CHUNK_SIZE = 32;

  const appendBatch = (startIdx, count) => {
    if (renderToken !== gridRenderToken || !elements.pagesGrid) return;
    const endIdx = Math.min(pageOrder.length, startIdx + count);
    const fragment = document.createDocumentFragment();
    const addedCards = [];

    for (let i = startIdx; i < endIdx; i++) {
      const p = pageOrder[i];
      const card = buildPageCard(p);
      fragment.appendChild(card);
      addedCards.push({ card, pageNum: p });
    }

    elements.pagesGrid.appendChild(fragment);

    addedCards.forEach(({ card, pageNum }) => {
      if (hasObserver && removeState.observer) {
        removeState.observer.observe(card);
      } else {
        queueThumbnailRender(pageNum);
      }
    });

    if (endIdx < pageOrder.length) {
      const scheduleNext = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb) => setTimeout(cb, 0);
      scheduleNext(() => appendBatch(endIdx, CHUNK_SIZE));
    }
  };

  appendBatch(0, INITIAL_SYNC_COUNT);

  if (elements.pagesGrid && !removeState.sortableInstance) {
    ensureSortableLoaded().then((SortableLib) => {
      if (!SortableLib || !elements.pagesGrid || removeState.sortableInstance || renderToken !== gridRenderToken) return;
      try {
        removeState.sortableInstance = new SortableLib(elements.pagesGrid, {
          animation: 150,
          ghostClass: 'sortable-ghost',
          chosenClass: 'sortable-chosen',
          dragClass: 'sortable-drag',
          delay: 50,
          delayOnTouchOnly: true,
          onEnd: () => {
            if (!elements.pagesGrid) return;
            removeState.customOrder = Array.from(elements.pagesGrid.querySelectorAll('.page-card'))
              .map((c) => parseInt(c.dataset.pageNum, 10))
              .filter((n) => !Number.isNaN(n));
          }
        });
      } catch (e) {}
    }).catch(() => {});
  }
}

async function renderPageThumbnail(pageNum) {
  if (!removeState.pdfDoc) return;
  let page = null;
  try {
    page = await removeState.pdfDoc.getPage(pageNum);
    const canvas = document.getElementById(`canvas_page_${pageNum}`);
    if (!canvas || !canvas.isConnected || !removeState.pdfDoc) return;

    const viewport = page.getViewport({ scale: 0.35 });
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    if (!canvas.isConnected || !removeState.pdfDoc) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }

    // Track in true LRU order (delete then re-add)
    removeState.renderedPages.delete(pageNum);
    removeState.renderedPages.add(pageNum);

    const rot = removeState.pageRotations.get(pageNum) || 0;
    if (rot !== 0) {
      canvas.style.transform = `rotate(${rot}deg)`;
    }

    const card = canvas.closest('.page-card');
    if (card) {
      const fallback = card.querySelector('.page-fallback-label');
      if (fallback) fallback.style.display = 'none';
    }

    const budget = getOptimalCanvasBudget();
    if (removeState.totalPages > 12 && removeState.renderedPages.size > budget) {
      for (const oldestPage of removeState.renderedPages) {
        if (removeState.renderedPages.size <= budget) break;
        if (oldestPage !== pageNum) {
          evictPageCanvas(oldestPage);
        }
      }
    }
  } catch (err) {
    console.warn(`Could not render thumbnail for page ${pageNum}:`, err);
  } finally {
    safeCleanupPdfPage(page);
  }
}

export function togglePageSelection(pageNum) {
  if (removeState.selectedPages.has(pageNum)) {
    removeState.selectedPages.delete(pageNum);
    if (typeof window.playAudioCue === 'function') window.playAudioCue('pop');
    if (typeof window.triggerHaptic === 'function') window.triggerHaptic('light');
  } else {
    removeState.selectedPages.add(pageNum);
    if (typeof window.playAudioCue === 'function') window.playAudioCue('delete');
    if (typeof window.triggerHaptic === 'function') window.triggerHaptic('warning');
  }
  syncSelectionToInput();
  updateGridCardStyles(pageNum);
  updateRemoveSummary();
}

function applyCardDeletionState(card, pageNum) {
  const isSelected = removeState.selectedPages.has(pageNum);
  card.classList.toggle('marked-for-deletion', isSelected);
  const dockToggle = card.querySelector('.page-dock-toggle');
  if (dockToggle) {
    dockToggle.title = isSelected ? 'Restore Page' : 'Mark to Delete';
    dockToggle.classList.toggle('is-delete-active', isSelected);
    const useEl = dockToggle.querySelector('use');
    const targetHref = `#lucide-${isSelected ? 'check' : 'trash-2'}`;
    if (useEl) {
      useEl.setAttribute('href', targetHref);
    } else {
      dockToggle.innerHTML = `<svg class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><use href="${targetHref}"></use></svg>`;
    }
  }
}

function updateGridCardStyles(targetPageNum = null) {
  if (!elements.pagesGrid) return;
  if (targetPageNum !== null) {
    const card = elements.pagesGrid.querySelector(`.page-card[data-page-num="${targetPageNum}"]`);
    if (card) applyCardDeletionState(card, targetPageNum);
    return;
  }
  const cards = elements.pagesGrid.querySelectorAll('.page-card');
  cards.forEach((card) => {
    const p = parseInt(card.dataset.pageNum, 10);
    if (!Number.isNaN(p)) applyCardDeletionState(card, p);
  });
}

function syncSelectionToInput() {
  if (elements.pagesToDeleteInput) {
    elements.pagesToDeleteInput.value = formatPageSet(removeState.selectedPages);
  }
}

export function updateRemoveSummary() {
  if (!elements.removeSummaryText) return;
  const total = removeState.totalPages;
  const delCount = removeState.selectedPages.size;
  const keepCount = total - delCount;

  if (delCount === 0) {
    elements.removeSummaryText.innerHTML = `No pages selected for deletion yet. Click any page card below or type page numbers (e.g. <code>1, 2, 7, 8</code>).`;
  } else if (keepCount === 0) {
    elements.removeSummaryText.innerHTML = `<span class="delete-tag">⚠️ All ${total} pages are selected for deletion! You must keep at least 1 page.</span>`;
  } else {
    const delListStr = formatPageSet(removeState.selectedPages);
    elements.removeSummaryText.innerHTML = `
      <span class="delete-tag">🗑️ ${delCount} ${delCount === 1 ? 'page' : 'pages'} to delete (${delListStr})</span>
      <span class="dot-separator">•</span>
      <span class="keep-tag">📄 ${keepCount} ${keepCount === 1 ? 'page' : 'pages'} will remain in output</span>
    `;
  }
}

export function handlePageInputChange() {
  if (!elements.pagesToDeleteInput) return;
  const inputVal = elements.pagesToDeleteInput.value;
  removeState.selectedPages = parsePageInput(inputVal, removeState.totalPages);
  const val = validatePageInput(inputVal, removeState.totalPages);
  if (val.outOfBounds.length > 0) {
    elements.pagesToDeleteInput.style.borderColor = 'var(--danger)';
    elements.pagesToDeleteInput.title = `Pages ${val.outOfBounds.join(', ')} exceed total pages (${removeState.totalPages})`;
  } else {
    elements.pagesToDeleteInput.style.borderColor = '';
    elements.pagesToDeleteInput.title = '';
  }
  updateGridCardStyles();
  updateRemoveSummary();
}

export function selectOddPages() {
  removeState.selectedPages.clear();
  for (let p = 1; p <= removeState.totalPages; p += 2) {
    removeState.selectedPages.add(p);
  }
  syncSelectionToInput();
  updateGridCardStyles();
  updateRemoveSummary();
}

export function selectEvenPages() {
  removeState.selectedPages.clear();
  for (let p = 2; p <= removeState.totalPages; p += 2) {
    removeState.selectedPages.add(p);
  }
  syncSelectionToInput();
  updateGridCardStyles();
  updateRemoveSummary();
}

export function invertSelection() {
  const newSet = new Set();
  for (let p = 1; p <= removeState.totalPages; p++) {
    if (!removeState.selectedPages.has(p)) {
      newSet.add(p);
    }
  }
  removeState.selectedPages = newSet;
  syncSelectionToInput();
  updateGridCardStyles();
  updateRemoveSummary();
}

export function clearPageSelection() {
  removeState.selectedPages.clear();
  syncSelectionToInput();
  updateGridCardStyles();
  updateRemoveSummary();
}

export async function executeRemovePages() {
  if (elements.executeRemoveBtn && elements.executeRemoveBtn.disabled) return;
  if (!removeState.file || removeState.totalPages === 0) {
    showToast('Please upload a PDF first.', 'warning');
    return;
  }

  const hasRotations = Array.from(removeState.pageRotations.values()).some((r) => r !== 0);
  const hasCustomOrder = Array.isArray(removeState.customOrder) && removeState.customOrder.length > 0;
  if (removeState.selectedPages.size === 0 && !hasRotations && !removeState.sortableInstance && !hasCustomOrder) {
    showToast('Please select at least 1 page to delete, or rotate/reorder pages.', 'warning');
    return;
  }

  const cardElements = elements.pagesGrid ? Array.from(elements.pagesGrid.querySelectorAll('.page-card')) : [];
  let orderedPageNums = cardElements.map((c) => parseInt(c.dataset.pageNum, 10)).filter(Boolean);
  if (orderedPageNums.length === 0) {
    orderedPageNums = hasCustomOrder
      ? [...removeState.customOrder]
      : Array.from({ length: removeState.totalPages }, (_, i) => i + 1);
  }

  const keptPages = orderedPageNums.filter((p) => !removeState.selectedPages.has(p));

  if (keptPages.length === 0) {
    showToast('Cannot delete all pages! You must keep at least 1 page.', 'warning');
    return;
  }

  await ensurePdfLibLoaded().catch(() => {});
  if (!window.PDFLib) {
    showToast('PDF-Lib engine could not be loaded.', 'error');
    return;
  }

  if (removeProgressHideTimer) {
    clearTimeout(removeProgressHideTimer);
    removeProgressHideTimer = null;
  }
  elements.executeRemoveBtn.disabled = true;
  removeState.isCancelled = false;
  if (elements.removeProgressContainer) elements.removeProgressContainer.classList.remove('hidden');
  if (elements.removeResultCard) elements.removeResultCard.classList.add('hidden');
  setRemoveProgress(10, 'Reading PDF document...');

  try {
    if (removeState.isCancelled) throw new Error('OPERATION_CANCELLED');

    const { PDFDocument, degrees } = window.PDFLib;
    setRemoveProgress(30, 'Extracting and organizing pages...');

    const srcDoc = await PDFDocument.load(removeState.arrayBuffer, { ignoreEncryption: true });
    if (removeState.isCancelled) throw new Error('OPERATION_CANCELLED');

    const newDoc = await PDFDocument.create();

    for (let i = 0; i < keptPages.length; i++) {
      if (removeState.isCancelled) throw new Error('OPERATION_CANCELLED');
      const pNum = keptPages[i];
      const [copiedPage] = await newDoc.copyPages(srcDoc, [pNum - 1]);
      const addedRot = removeState.pageRotations.get(pNum) || 0;
      if (addedRot !== 0 && degrees) {
        const curRot = copiedPage.getRotation().angle;
        copiedPage.setRotation(degrees((curRot + addedRot) % 360));
      }
      newDoc.addPage(copiedPage);
      if (i > 0 && i % 15 === 0) {
        await yieldToMainThread();
      }
    }

    setRemoveProgress(90, 'Saving new PDF...');
    const newPdfBytes = await newDoc.save();
    if (removeState.isCancelled) throw new Error('OPERATION_CANCELLED');

    if (removeState.outputUrl) {
      URL.revokeObjectURL(removeState.outputUrl);
    }

    removeState.outputBlob = new Blob([newPdfBytes], { type: 'application/pdf' });
    removeState.outputUrl = URL.createObjectURL(removeState.outputBlob);

    setRemoveProgress(100, 'Complete!');

    let rawFilename = (elements.removeOutputFilename ? elements.removeOutputFilename.value.trim() : '') || 'document_pages_removed';
    if (!rawFilename.toLowerCase().endsWith('.pdf')) {
      rawFilename += '.pdf';
    }
    if (elements.removeDownloadBtn) {
      elements.removeDownloadBtn.href = removeState.outputUrl;
      elements.removeDownloadBtn.download = rawFilename;
    }

    const deletedCount = removeState.selectedPages.size;
    const keptCount = keptPages.length;
    if (elements.removeResultSummary) {
      elements.removeResultSummary.textContent = `Deleted ${deletedCount} ${deletedCount === 1 ? 'page' : 'pages'}. New PDF contains ${keptCount} ${keptCount === 1 ? 'page' : 'pages'} (${formatBytes(removeState.outputBlob.size)}).`;
    }
    if (elements.removeShareBtn) {
      elements.removeShareBtn.classList.remove('hidden');
    }
    if (elements.removeResultCard) {
      elements.removeResultCard.classList.remove('hidden');
      elements.removeResultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    trackToolUsage('remove_pages');
  } catch (err) {
    if (err.message === 'OPERATION_CANCELLED') {
      setRemoveProgress(0, 'Page removal cancelled.');
      return;
    }
    console.error('Error removing pages:', err);
    showToast('Failed to delete pages: ' + (err.message || 'Unknown error occurred'), 'error');
  } finally {
    removeState.isCancelled = false;
    if (elements.executeRemoveBtn) elements.executeRemoveBtn.disabled = false;
    removeProgressHideTimer = setTimeout(() => {
      if (elements.removeProgressContainer) elements.removeProgressContainer.classList.add('hidden');
      removeProgressHideTimer = null;
    }, 800);
  }
}

function setRemoveProgress(percent, text) {
  if (elements.removeProgressBar) elements.removeProgressBar.style.width = `${percent}%`;
  if (elements.removeProgressPercent) elements.removeProgressPercent.textContent = `${percent}%`;
  if (elements.removeProgressText) elements.removeProgressText.textContent = text;
}

export function initRemoveTab(switchTab, handleCompressFileSelected, handleSplitFileSelected) {
  const {
    removeDropzone,
    removeFileInput,
    pagesToDeleteInput,
    btnSelectOdd,
    btnSelectEven,
    btnInvertSelect,
    btnClearSelect,
    btnRotateAllCw,
    btnRotateAllCcw,
    removeChangeFileBtn,
    executeRemoveBtn,
    removeCancelBtn,
    removeShareBtn,
    removePreviewBtn,
    removeDownloadBtn,
    removeSendToCompressBtn,
    removeSendToSplitBtn
  } = elements;

  if (removeDropzone && removeFileInput) {
    removeDropzone.addEventListener('mouseenter', () => ensureAllPdfEngines().catch(() => {}), { once: true, passive: true });
    removeDropzone.addEventListener('click', () => removeFileInput.click());
    removeDropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        removeFileInput.click();
      }
    });
    removeFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleRemoveFileSelected(e.target.files[0]);
      }
    });

    let removeDragCounter = 0;
    removeDropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      ensureAllPdfEngines().catch(() => {});
      removeDragCounter++;
      removeDropzone.classList.add('drag-active');
    });

    removeDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    removeDropzone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeDragCounter = Math.max(0, removeDragCounter - 1);
      if (removeDragCounter === 0) {
        removeDropzone.classList.remove('drag-active');
      }
    });

    removeDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeDragCounter = 0;
      removeDropzone.classList.remove('drag-active');
    });

    removeDropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleRemoveFileSelected(e.dataTransfer.files[0]);
      }
    });
  }

  if (pagesToDeleteInput) pagesToDeleteInput.addEventListener('input', handlePageInputChange);
  if (btnSelectOdd) btnSelectOdd.addEventListener('click', selectOddPages);
  if (btnSelectEven) btnSelectEven.addEventListener('click', selectEvenPages);
  if (btnInvertSelect) btnInvertSelect.addEventListener('click', invertSelection);
  if (btnClearSelect) btnClearSelect.addEventListener('click', clearPageSelection);
  if (btnRotateAllCw) btnRotateAllCw.addEventListener('click', () => rotateAllPages(90));
  if (btnRotateAllCcw) btnRotateAllCcw.addEventListener('click', () => rotateAllPages(-90));
  if (removeChangeFileBtn) removeChangeFileBtn.addEventListener('click', resetRemoveWorkspace);
  if (executeRemoveBtn) executeRemoveBtn.addEventListener('click', executeRemovePages);

  if (removeCancelBtn) {
    removeCancelBtn.addEventListener('click', () => {
      removeState.isCancelled = true;
      setRemoveProgress(0, 'Cancelling page removal...');
    });
  }

  if (removeShareBtn) {
    removeShareBtn.addEventListener('click', () => {
      handleSharePdf(removeState.outputBlob, (removeDownloadBtn && removeDownloadBtn.download) || 'document_pages_removed.pdf');
    });
  }

  if (removePreviewBtn) {
    removePreviewBtn.addEventListener('click', () => {
      if (removeState.outputUrl) {
        window.open(removeState.outputUrl, '_blank');
      }
    });
  }

  if (removeSendToCompressBtn) {
    removeSendToCompressBtn.addEventListener('click', () => {
      if (!removeState.outputBlob) return;
      const handoffFile = new File([removeState.outputBlob], (removeDownloadBtn && removeDownloadBtn.download) || 'cleaned_document.pdf', {
        type: 'application/pdf',
        lastModified: Date.now()
      });
      if (typeof switchTab === 'function') switchTab('compress');
      if (typeof handleCompressFileSelected === 'function') handleCompressFileSelected(handoffFile);
    });
  }

  if (removeSendToSplitBtn) {
    removeSendToSplitBtn.addEventListener('click', () => {
      if (!removeState.outputBlob) return;
      const handoffFile = new File([removeState.outputBlob], (removeDownloadBtn && removeDownloadBtn.download) || 'cleaned_document.pdf', {
        type: 'application/pdf',
        lastModified: Date.now()
      });
      if (typeof switchTab === 'function') switchTab('split');
      if (typeof handleSplitFileSelected === 'function') handleSplitFileSelected(handoffFile);
    });
  }
}


export async function triggerPageLightbox(pageNum) {
  if (!elements.pagesGrid) return;
  const card = elements.pagesGrid.querySelector(`.page-card[data-page-num="${pageNum}"]`);
  let canvas = card ? card.querySelector('.page-canvas') : null;

  if (canvas && (canvas.width === 0 || !removeState.renderedPages.has(pageNum))) {
    await renderPageThumbnail(pageNum);
    canvas = card.querySelector('.page-canvas');
  }
  const rot = removeState.pageRotations.get(pageNum) || 0;

  if (typeof window.openLightbox === 'function') {
    window.openLightbox({
      type: 'canvas',
      canvas: canvas,
      title: removeState.file ? removeState.file.name : `Page ${pageNum}`,
      pageNum: pageNum,
      totalPages: removeState.totalPages,
      rotation: rot,
      onPrev: pageNum > 1 ? () => triggerPageLightbox(pageNum - 1) : null,
      onNext: pageNum < removeState.totalPages ? () => triggerPageLightbox(pageNum + 1) : null,
      onRotate: () => {
        rotatePage(pageNum, 90);
      }
    });
  }
}

if (typeof window !== 'undefined') {
  window.triggerPageLightbox = triggerPageLightbox;
  window.evictPageCanvas = evictPageCanvas;
  window.evictAllCanvases = evictAllCanvases;
  window.getOptimalCanvasBudget = getOptimalCanvasBudget;
  window.rehydratePageCanvas = rehydratePageCanvas;
  window.renderPageThumbnail = renderPageThumbnail;
  window.MAX_ACTIVE_CANVASES = MAX_ACTIVE_CANVASES;
  window.rotatePage = rotatePage;
  window.togglePageSelection = togglePageSelection;
}
