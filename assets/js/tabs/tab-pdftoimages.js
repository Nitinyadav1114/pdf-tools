/**
 * Tab 7: PDF to Images Core Engine
 * Renders high-resolution raster images (JPG/PNG) from PDF pages and packages as ZIP.
 */

import { pdfToImagesState } from '../core/state.js';
import { elements } from '../core/dom.js';
import { createZipArchive } from '../core/zip-builder.js';
import {
  formatBytes,
  escapeHtml,
  parsePageInput,
  isPasswordProtectedError,
  trackToolUsage,
  handleSharePdf,
  showToast
} from '../core/utils.js';
import { isValidPdfFile } from '../core/validators.js';
import { ensurePdfJsLoaded } from '../core/engine-loader.js';
import { appWorkerPool } from '../core/worker-pool.js';
import { getDeviceProfile, getPdfDocumentOptions, safeCleanupPdfPage, yieldToMainThread, promptMobileJobSafety } from '../core/device-profile.js';

function safeDestroyPdfProxy(doc) {
  if (doc && typeof doc.destroy === 'function') {
    doc.destroy().catch(() => {});
  }
}

export function releasePdfToImagesMemory() {
  safeDestroyPdfProxy(pdfToImagesState.pdfjsDoc);
  pdfToImagesState.pdfjsDoc = null;
  pdfToImagesState.zipBlob = null;
}

export async function handlePdfToImagesFileSelected(file) {
  if (!file) return;

  if (!file.type.includes('pdf') && !file.name.toLowerCase().endsWith('.pdf')) {
    showToast('Please upload a valid PDF file.', 'warning');
    return;
  }

  const isGenuinePdf = await isValidPdfFile(file);
  if (!isGenuinePdf) {
    showToast(`Security Warning: "${file.name}" is not a genuine PDF document. Upload rejected.`, 'error');
    return;
  }

  try {
    releasePdfToImagesMemory();
    cleanupGalleryMemory();

    const arrayBuffer = await file.arrayBuffer();

    await ensurePdfJsLoaded().catch(() => {});
    if (!window.pdfjsLib) {
      throw new Error('PDF.js engine could not be loaded.');
    }
    let pdfjsDoc;
    try {
      const bufferCopy = new Uint8Array(arrayBuffer.slice(0));
      pdfjsDoc = await pdfjsLib.getDocument(getPdfDocumentOptions(bufferCopy)).promise;
    } catch (loadErr) {
      if (isPasswordProtectedError(loadErr)) {
        showToast('🔒 Document is encrypted. Please remove password protection before converting.', 'error');
        return;
      }
      throw loadErr;
    }

    pdfToImagesState.file = file;
    pdfToImagesState.arrayBuffer = arrayBuffer;
    pdfToImagesState.pdfjsDoc = pdfjsDoc;
    pdfToImagesState.totalPages = pdfjsDoc.numPages;
    pdfToImagesState.images = [];
    pdfToImagesState.zipBlob = null;

    if (elements.pdfToImagesFileName) elements.pdfToImagesFileName.textContent = file.name;
    if (elements.pdfToImagesPageCountBadge) {
      elements.pdfToImagesPageCountBadge.textContent = `${pdfjsDoc.numPages} ${pdfjsDoc.numPages === 1 ? 'page' : 'pages'}`;
    }
    if (elements.pdfToImagesFileSizeBadge) {
      elements.pdfToImagesFileSizeBadge.textContent = formatBytes(file.size);
    }

    const basePrefix = file.name.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9_\-]/g, '_');
    if (elements.pdfToImagesOutputPrefix) {
      elements.pdfToImagesOutputPrefix.value = basePrefix || 'page';
    }

    if (elements.pdfToImagesDropzoneSection) elements.pdfToImagesDropzoneSection.classList.add('hidden');
    if (elements.pdfToImagesWorkspace) elements.pdfToImagesWorkspace.classList.remove('hidden');
    if (elements.pdfToImagesResultCard) elements.pdfToImagesResultCard.classList.add('hidden');
    if (elements.pdfToImagesProgressContainer) elements.pdfToImagesProgressContainer.classList.add('hidden');
  } catch (err) {
    console.error('Failed to load PDF for images conversion:', err);
    showToast('Failed to load PDF: ' + (err.message || 'Unknown error'), 'error');
  }
}

export async function convertPdfToImages() {
  if (elements.pdfToImagesExecuteBtn && elements.pdfToImagesExecuteBtn.disabled) return;
  if (!pdfToImagesState.pdfjsDoc && pdfToImagesState.arrayBuffer) {
    await ensurePdfJsLoaded().catch(() => {});
    if (window.pdfjsLib) {
      pdfToImagesState.pdfjsDoc = await pdfjsLib.getDocument(
        getPdfDocumentOptions(new Uint8Array(pdfToImagesState.arrayBuffer.slice(0)))
      ).promise;
    }
  }
  if (!pdfToImagesState.pdfjsDoc) {
    showToast('Please upload a PDF document first.', 'warning');
    return;
  }

  let targetPages = [];
  if (pdfToImagesState.pageMode === 'all') {
    for (let p = 1; p <= pdfToImagesState.totalPages; p++) targetPages.push(p);
  } else {
    const inputStr = elements.pdfToImagesPageRangeInput ? elements.pdfToImagesPageRangeInput.value.trim() : '';
    const pageSet = parsePageInput(inputStr, pdfToImagesState.totalPages);
    targetPages = Array.from(pageSet).sort((a, b) => a - b);
    if (targetPages.length === 0) {
      showToast('Please specify valid page numbers to convert (e.g. 1, 3, 5-8).', 'warning');
      return;
    }
  }

  if (elements.pdfToImagesExecuteBtn) {
    if (elements.pdfToImagesExecuteBtn.disabled) return;
    elements.pdfToImagesExecuteBtn.disabled = true;
  }

  const profile = getDeviceProfile();
  const safetyChoice = await promptMobileJobSafety({
    fileSizeBytes: pdfToImagesState.file ? pdfToImagesState.file.size : (pdfToImagesState.arrayBuffer ? pdfToImagesState.arrayBuffer.byteLength : 0),
    pageCount: targetPages.length,
    safeCapLabel: `Max ${profile.maxPdfToImageScale}x Scale + Page Cleanup`
  });
  if (safetyChoice === 'cancel') {
    if (elements.pdfToImagesExecuteBtn) elements.pdfToImagesExecuteBtn.disabled = false;
    return;
  }
  const allowUncapped = safetyChoice === 'uncapped';

  const mimeType = pdfToImagesState.format === 'png' ? 'image/png' : 'image/jpeg';
  const ext = pdfToImagesState.format === 'png' ? 'png' : 'jpg';
  let scale = pdfToImagesState.scale;
  if (!allowUncapped && scale > profile.maxPdfToImageScale) {
    scale = profile.maxPdfToImageScale;
    if (typeof showToast === 'function') {
      showToast(`Adjusted export scale to ${scale}x for low-RAM mobile stability.`, 'info');
    }
  }
  const prefix = (elements.pdfToImagesOutputPrefix ? elements.pdfToImagesOutputPrefix.value.trim() : '') || 'page';

  pdfToImagesState.isCancelled = false;
  pdfToImagesState.isConverting = true;
  if (elements.pdfToImagesProgressContainer) elements.pdfToImagesProgressContainer.classList.remove('hidden');
  if (elements.pdfToImagesResultCard) elements.pdfToImagesResultCard.classList.add('hidden');

  const total = targetPages.length;
  const generatedImages = [];

  try {
    await ensurePdfJsLoaded().catch(() => {});
    if (!window.pdfjsLib) {
      throw new Error('PDF.js engine could not be loaded.');
    }
    if (!pdfToImagesState.pdfjsDoc && pdfToImagesState.arrayBuffer) {
      pdfToImagesState.pdfjsDoc = await pdfjsLib.getDocument(
        getPdfDocumentOptions(new Uint8Array(pdfToImagesState.arrayBuffer.slice(0)))
      ).promise;
    }

    cleanupGalleryMemory();
    pdfToImagesState.zipBlob = null;

    const workerReady = appWorkerPool ? await appWorkerPool.init().catch(() => false) : false;

    for (let i = 0; i < total; i++) {
      if (pdfToImagesState.isCancelled) throw new Error('OPERATION_CANCELLED');

      const pageNum = targetPages[i];
      setPdfToImagesProgress(
        Math.round((i / total) * 100),
        `Rendering page ${pageNum} (${i + 1} of ${total})...`
      );

      let page = null;
      const canvas = document.createElement('canvas');
      let blob = null;
      let thumbUrl = null;
      let vpWidth = 0;
      let vpHeight = 0;

      try {
        page = await pdfToImagesState.pdfjsDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: scale });
        vpWidth = Math.floor(viewport.width);
        vpHeight = Math.floor(viewport.height);

        canvas.width = vpWidth;
        canvas.height = vpHeight;
        const ctx = canvas.getContext('2d');

        if (mimeType === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        await page.render({ canvasContext: ctx, viewport }).promise;

        if (pdfToImagesState.isCancelled) {
          throw new Error('OPERATION_CANCELLED');
        }

        const thumbMaxEdge = 240;
        const thumbScale = Math.min(1, thumbMaxEdge / Math.max(canvas.width, canvas.height));
        if (thumbScale < 0.85) {
          const thumbCanvas = document.createElement('canvas');
          thumbCanvas.width = Math.max(1, Math.round(canvas.width * thumbScale));
          thumbCanvas.height = Math.max(1, Math.round(canvas.height * thumbScale));
          const tCtx = thumbCanvas.getContext('2d');
          tCtx.fillStyle = '#ffffff';
          tCtx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
          tCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
          const thumbBlob = await new Promise((res) => thumbCanvas.toBlob(res, 'image/jpeg', 0.75));
          thumbCanvas.width = 0;
          thumbCanvas.height = 0;
          if (thumbBlob) thumbUrl = URL.createObjectURL(thumbBlob);
        }

        if (workerReady && appWorkerPool.isAvailable && appWorkerPool.hasOffscreenCanvas && typeof createImageBitmap === 'function') {
          try {
            const bitmap = await createImageBitmap(canvas);
            const workerRes = await appWorkerPool.encodeImageOffscreen({
              bitmap,
              mimeType,
              quality: mimeType === 'image/jpeg' ? 0.92 : undefined
            });
            if (workerRes && workerRes.buffer) {
              blob = new Blob([workerRes.buffer], { type: mimeType });
            }
          } catch (wErr) {
            console.warn('[WorkerPool] PDF-to-Images worker offload fallback:', wErr);
          }
        }

        if (!blob) {
          blob = await new Promise((resolve) => {
            canvas.toBlob(resolve, mimeType, mimeType === 'image/jpeg' ? 0.92 : undefined);
          });
        }
      } finally {
        safeCleanupPdfPage(page);
        canvas.width = 0;
        canvas.height = 0;
      }

      if (!blob) {
        if (thumbUrl) URL.revokeObjectURL(thumbUrl);
        throw new Error('Failed to encode image for page ' + pageNum);
      }

      const dataUrl = URL.createObjectURL(blob);
      const filename = `${prefix}_page_${String(pageNum).padStart(3, '0')}.${ext}`;

      generatedImages.push({
        pageNum,
        name: filename,
        blob,
        dataUrl,
        thumbUrl: thumbUrl || dataUrl,
        width: vpWidth,
        height: vpHeight,
        size: blob.size,
      });

      setPdfToImagesProgress(
        Math.round(((i + 1) / total) * 100),
        `Converted page ${pageNum} (${i + 1} of ${total})`
      );
      await yieldToMainThread();
    }

    // Reclaim PDF.js document cache after rasterizing all pages
    safeDestroyPdfProxy(pdfToImagesState.pdfjsDoc);
    pdfToImagesState.pdfjsDoc = null;

    pdfToImagesState.images = generatedImages;
    renderPdfToImagesGallery();

    if (elements.pdfToImagesProgressContainer) elements.pdfToImagesProgressContainer.classList.add('hidden');
    if (elements.pdfToImagesResultCard) elements.pdfToImagesResultCard.classList.remove('hidden');
    if (elements.pdfToImagesResultSummary) {
      elements.pdfToImagesResultSummary.textContent = `Successfully converted ${generatedImages.length} ${generatedImages.length === 1 ? 'page' : 'pages'} to high-resolution ${ext.toUpperCase()} images!`;
    }

    if (elements.pdfToImagesShareBtn) {
      elements.pdfToImagesShareBtn.classList.remove('hidden');
    }

    trackToolUsage('pdftoimages');
    if (elements.pdfToImagesResultCard) {
      elements.pdfToImagesResultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  } catch (err) {
    // Revoke any ObjectURLs already minted during a cancelled or failed batch
    generatedImages.forEach((img) => {
      if (img.dataUrl) URL.revokeObjectURL(img.dataUrl);
      if (img.thumbUrl && img.thumbUrl !== img.dataUrl) URL.revokeObjectURL(img.thumbUrl);
    });
    if (err.message === 'OPERATION_CANCELLED') {
      console.log('PDF to images conversion cancelled.');
      if (elements.pdfToImagesProgressContainer) elements.pdfToImagesProgressContainer.classList.add('hidden');
    } else {
      console.error('Error converting PDF to images:', err);
      showToast('Failed to convert PDF to images: ' + (err.message || 'Unknown error'), 'error');
      if (elements.pdfToImagesProgressContainer) elements.pdfToImagesProgressContainer.classList.add('hidden');
    }
  } finally {
    if (elements.pdfToImagesExecuteBtn) elements.pdfToImagesExecuteBtn.disabled = false;
    pdfToImagesState.isConverting = false;
  }
}

export function renderPdfToImagesGallery() {
  if (!elements.pdfToImagesGallery) return;
  elements.pdfToImagesGallery.innerHTML = '';

  const fragment = document.createDocumentFragment();
  const totalImgs = pdfToImagesState.images.length;

  pdfToImagesState.images.forEach((img, idx) => {
    const card = document.createElement('div');
    card.className = 'pdftoimages-card';

    card.innerHTML = `
      <div class="pdftoimages-thumb-wrapper" title="Click to preview full size">
        <div class="pdftoimages-page-badge">Page ${img.pageNum}</div>
        <img src="${img.thumbUrl || img.dataUrl}" class="pdftoimages-thumb" alt="${escapeHtml(img.name)}" loading="lazy">
      </div>
      <div class="pdftoimages-card-meta">
        <div class="pdftoimages-card-title" title="${escapeHtml(img.name)}">${escapeHtml(img.name)}</div>
        <div class="pdftoimages-card-details">${img.width} × ${img.height} px &bull; ${formatBytes(img.size)}</div>
      </div>
      <div class="pdftoimages-card-actions">
        <a href="${img.dataUrl}" download="${escapeHtml(img.name)}" class="btn btn-primary btn-sm">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          Download
        </a>
      </div>
    `;

    const thumbWrapper = card.querySelector('.pdftoimages-thumb-wrapper');
    if (thumbWrapper) {
      thumbWrapper.addEventListener('click', () => {
        showPdfImagePreviewModal(img, idx, totalImgs);
      });
    }

    fragment.appendChild(card);
  });

  elements.pdfToImagesGallery.appendChild(fragment);
}

export function showPdfImagePreviewModal(img, idx = 0, total = 0) {
  if (!img || !img.dataUrl) return;
  if (typeof window !== 'undefined' && typeof window.openLightbox === 'function') {
    const imgIdx = total > 0 ? idx : Math.max(0, pdfToImagesState.images.indexOf(img));
    const count = total > 0 ? total : Math.max(1, pdfToImagesState.images.length);
    window.openLightbox({
      type: 'image',
      src: img.dataUrl,
      title: `${img.name} (${img.width}×${img.height})`,
      pageNum: imgIdx + 1,
      totalPages: count,
      onPrev: imgIdx > 0 ? () => showPdfImagePreviewModal(pdfToImagesState.images[imgIdx - 1], imgIdx - 1, count) : null,
      onNext: imgIdx + 1 < count ? () => showPdfImagePreviewModal(pdfToImagesState.images[imgIdx + 1], imgIdx + 1, count) : null
    });
    return;
  }
  window.open(img.dataUrl, '_blank');
}

async function buildPdfImagesZipBlob() {
  if (pdfToImagesState.zipBlob) return pdfToImagesState.zipBlob;
  const zipFiles = [];
  for (const img of pdfToImagesState.images) {
    const arrayBuf = await img.blob.arrayBuffer();
    zipFiles.push({
      name: img.name,
      data: new Uint8Array(arrayBuf),
    });
  }
  const zipBlob = createZipArchive(zipFiles);
  pdfToImagesState.zipBlob = zipBlob;
  return zipBlob;
}

export async function downloadAllPdfImagesZip() {
  if (!pdfToImagesState.images || pdfToImagesState.images.length === 0) {
    showToast('No converted images available.', 'warning');
    return;
  }

  try {
    if (elements.pdfToImagesDownloadZipBtn) {
      elements.pdfToImagesDownloadZipBtn.disabled = true;
      elements.pdfToImagesDownloadZipBtn.textContent = 'Generating ZIP...';
    }

    const zipBlob = await buildPdfImagesZipBlob();

    const prefix = (elements.pdfToImagesOutputPrefix ? elements.pdfToImagesOutputPrefix.value.trim() : '') || 'converted_images';
    const zipFilename = `${prefix}_images.zip`;

    const downloadUrl = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = zipFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 10000);

    trackToolUsage('pdftoimages_zip_downloaded', 'zip_download');
  } catch (err) {
    console.error('Failed to create ZIP:', err);
    showToast('Failed to generate ZIP archive: ' + (err.message || 'Unknown error'), 'error');
  } finally {
    if (elements.pdfToImagesDownloadZipBtn) {
      elements.pdfToImagesDownloadZipBtn.disabled = false;
      elements.pdfToImagesDownloadZipBtn.innerHTML = `
        <svg class="w-[18px] h-[18px] shrink-0" aria-hidden="true"><use href="#lucide-folder-zip"></use></svg>
        <span>Download All as ZIP</span>
      `;
    }
  }
}

export async function sharePdfImages() {
  if (!pdfToImagesState.images || pdfToImagesState.images.length === 0) {
    showToast('No converted images to share.', 'warning');
    return;
  }

  const prefix = (elements.pdfToImagesOutputPrefix ? elements.pdfToImagesOutputPrefix.value.trim() : '') || 'converted_images';

  if (pdfToImagesState.images.length > 1 || pdfToImagesState.zipBlob) {
    const zipBlob = await buildPdfImagesZipBlob();
    handleSharePdf(zipBlob, `${prefix}_images.zip`, 'application/zip');
  } else {
    const firstImg = pdfToImagesState.images[0];
    handleSharePdf(firstImg.blob, firstImg.name, firstImg.blob.type || 'image/jpeg');
  }
}

export function cleanupGalleryMemory() {
  if (!pdfToImagesState || !pdfToImagesState.images) return 0;
  let count = 0;
  pdfToImagesState.images.forEach((img) => {
    if (img.dataUrl) {
      try {
        URL.revokeObjectURL(img.dataUrl);
        count++;
      } catch (e) {}
    }
    if (img.thumbUrl && img.thumbUrl !== img.dataUrl) {
      try {
        URL.revokeObjectURL(img.thumbUrl);
      } catch (e) {}
    }
  });
  pdfToImagesState.images = [];
  pdfToImagesState.zipBlob = null;
  return count;
}

export function resetPdfToImages() {
  if (pdfToImagesState.pdfjsDoc) {
    pdfToImagesState.pdfjsDoc.destroy().catch(() => {});
  }
  pdfToImagesState.file = null;
  pdfToImagesState.arrayBuffer = null;
  pdfToImagesState.pdfjsDoc = null;
  pdfToImagesState.totalPages = 0;
  cleanupGalleryMemory();
  pdfToImagesState.zipBlob = null;
  if (elements.pdfToImagesGallery) elements.pdfToImagesGallery.innerHTML = '';
  if (elements.pdfToImagesFileInput) elements.pdfToImagesFileInput.value = '';
  if (elements.pdfToImagesWorkspace) elements.pdfToImagesWorkspace.classList.add('hidden');
  if (elements.pdfToImagesResultCard) elements.pdfToImagesResultCard.classList.add('hidden');
  if (elements.pdfToImagesProgressContainer) elements.pdfToImagesProgressContainer.classList.add('hidden');
  if (elements.pdfToImagesDropzoneSection) elements.pdfToImagesDropzoneSection.classList.remove('hidden');
}

function setPdfToImagesProgress(percent, text) {
  if (elements.pdfToImagesProgressBar) elements.pdfToImagesProgressBar.style.width = `${percent}%`;
  if (elements.pdfToImagesProgressPercent) elements.pdfToImagesProgressPercent.textContent = `${percent}%`;
  if (elements.pdfToImagesProgressText) elements.pdfToImagesProgressText.textContent = text;
}

export function initPdfToImagesTab() {
  const {
    pdfToImagesDropzone,
    pdfToImagesFileInput,
    pdfToImagesChangeFileBtn,
    pdfToImagesPageModeAll,
    pdfToImagesPageModeCustom,
    pdfToImagesCustomRangeContainer,
    pdfToImagesPageRangeInput,
    pdfToImagesExecuteBtn,
    pdfToImagesCancelBtn,
    pdfToImagesDownloadZipBtn,
    pdfToImagesShareBtn,
    pdfToImagesResetBtn
  } = elements;

  if (pdfToImagesDropzone && pdfToImagesFileInput) {
    pdfToImagesDropzone.addEventListener('mouseenter', () => ensurePdfJsLoaded().catch(() => {}), { once: true, passive: true });
    pdfToImagesDropzone.addEventListener('click', () => pdfToImagesFileInput.click());
    pdfToImagesDropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pdfToImagesFileInput.click();
      }
    });
    pdfToImagesFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handlePdfToImagesFileSelected(e.target.files[0]);
      }
    });

    let pdftoimagesDragCounter = 0;
    pdfToImagesDropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      ensurePdfJsLoaded().catch(() => {});
      pdftoimagesDragCounter++;
      pdfToImagesDropzone.classList.add('drag-active');
    });

    pdfToImagesDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    pdfToImagesDropzone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pdftoimagesDragCounter = Math.max(0, pdftoimagesDragCounter - 1);
      if (pdftoimagesDragCounter === 0) {
        pdfToImagesDropzone.classList.remove('drag-active');
      }
    });

    pdfToImagesDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pdftoimagesDragCounter = 0;
      pdfToImagesDropzone.classList.remove('drag-active');
    });

    pdfToImagesDropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handlePdfToImagesFileSelected(e.dataTransfer.files[0]);
      }
    });
  }

  if (pdfToImagesChangeFileBtn) pdfToImagesChangeFileBtn.addEventListener('click', resetPdfToImages);

  const pdfToImagesFormatCards = document.querySelectorAll('#pdfToImagesWorkspace .preset-choice-card[data-format]');
  pdfToImagesFormatCards.forEach((card) => {
    card.addEventListener('click', () => {
      const format = card.dataset.format;
      if (!format) return;
      pdfToImagesState.format = format;
      pdfToImagesFormatCards.forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      const radio = card.querySelector('input[type="radio"]');
      if (radio) radio.checked = true;
    });
  });

  const pdfToImagesScaleCards = document.querySelectorAll('#pdfToImagesWorkspace .preset-choice-card[data-scale]');
  pdfToImagesScaleCards.forEach((card) => {
    card.addEventListener('click', () => {
      const scaleVal = parseFloat(card.dataset.scale);
      if (isNaN(scaleVal)) return;
      pdfToImagesState.scale = scaleVal;
      pdfToImagesScaleCards.forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      const radio = card.querySelector('input[type="radio"]');
      if (radio) radio.checked = true;
    });
  });

  if (pdfToImagesPageModeAll) {
    pdfToImagesPageModeAll.addEventListener('change', () => {
      if (pdfToImagesPageModeAll.checked) {
        pdfToImagesState.pageMode = 'all';
        if (pdfToImagesCustomRangeContainer) pdfToImagesCustomRangeContainer.classList.add('hidden');
      }
    });
  }

  if (pdfToImagesPageModeCustom) {
    pdfToImagesPageModeCustom.addEventListener('change', () => {
      if (pdfToImagesPageModeCustom.checked) {
        pdfToImagesState.pageMode = 'custom';
        if (pdfToImagesCustomRangeContainer) {
          pdfToImagesCustomRangeContainer.classList.remove('hidden');
          if (pdfToImagesPageRangeInput) pdfToImagesPageRangeInput.focus();
        }
      }
    });
  }

  if (pdfToImagesExecuteBtn) pdfToImagesExecuteBtn.addEventListener('click', convertPdfToImages);

  if (pdfToImagesCancelBtn) {
    pdfToImagesCancelBtn.addEventListener('click', () => {
      pdfToImagesState.isCancelled = true;
      setPdfToImagesProgress(0, 'Cancelling conversion...');
    });
  }

  if (pdfToImagesDownloadZipBtn) pdfToImagesDownloadZipBtn.addEventListener('click', downloadAllPdfImagesZip);
  if (pdfToImagesShareBtn) pdfToImagesShareBtn.addEventListener('click', sharePdfImages);
  if (pdfToImagesResetBtn) pdfToImagesResetBtn.addEventListener('click', resetPdfToImages);
}

if (typeof window !== 'undefined') {
  window.cleanupGalleryMemory = cleanupGalleryMemory;
}
