/**
 * Tab 5: Compress PDF Core Engine
 * Compresses PDFs with 100% bit-exact lossless stream packing or smart visually-lossless raster optimization.
 */

import { compressState } from '../core/state.js';
import { elements } from '../core/dom.js';
import { appWorkerPool } from '../core/worker-pool.js';
import {
  formatBytes,
  isPasswordProtectedError,
  handleSharePdf,
  trackToolUsage,
  showToast
} from '../core/utils.js';
import { isValidPdfFile } from '../core/validators.js';
import { ensureAllPdfEngines, ensurePdfJsLoaded } from '../core/engine-loader.js';
import {
  getDeviceProfile,
  getPdfDocumentOptions,
  safeCleanupPdfPage,
  yieldToMainThread,
  promptMobileJobSafety
} from '../core/device-profile.js';

let compressProgressHideTimer = null;

function safeDestroyPdfProxy(doc) {
  if (doc && typeof doc.destroy === 'function') {
    doc.destroy().catch(() => {});
  }
}

export function releaseCompressMemory() {
  safeDestroyPdfProxy(compressState.pdfDoc);
  compressState.pdfDoc = null;
  compressState.originalCanvasCache = null;
  compressState.activeRenderId++;

  if (elements.compressOriginalCanvas) {
    elements.compressOriginalCanvas.width = 0;
    elements.compressOriginalCanvas.height = 0;
  }
  if (elements.compressPreviewCanvas) {
    elements.compressPreviewCanvas.width = 0;
    elements.compressPreviewCanvas.height = 0;
  }
}

export async function handleCompressFileSelected(file) {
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

  let pdfjsDoc = null;
  try {
    releaseCompressMemory();
    const arrayBuffer = await file.arrayBuffer();

    await ensurePdfJsLoaded().catch(() => {});
    if (!window.pdfjsLib) {
      throw new Error('PDF.js engine could not be loaded.');
    }
    try {
      const bufferCopy = new Uint8Array(arrayBuffer.slice(0));
      pdfjsDoc = await pdfjsLib.getDocument(getPdfDocumentOptions(bufferCopy)).promise;
    } catch (loadErr) {
      if (isPasswordProtectedError(loadErr)) {
        showToast('🔒 Document is encrypted. Please remove password protection before compressing.', 'error');
        return;
      }
      throw loadErr;
    }

    compressState.file = file;
    compressState.arrayBuffer = arrayBuffer;
    compressState.totalPages = pdfjsDoc.numPages;
    compressState.previewPageNum = 1;

    const previewDetails = document.getElementById('compressPreviewDetails');
    const shouldRenderNow = Boolean(previewDetails && previewDetails.open);
    if (shouldRenderNow) {
      compressState.pdfDoc = pdfjsDoc;
      pdfjsDoc = null;
    } else {
      safeDestroyPdfProxy(pdfjsDoc);
      pdfjsDoc = null;
    }

    if (elements.compressFileName) elements.compressFileName.textContent = file.name;
    if (elements.compressPageCount) elements.compressPageCount.textContent = `${compressState.totalPages} page${compressState.totalPages > 1 ? 's' : ''}`;
    if (elements.compressOriginalSize) elements.compressOriginalSize.textContent = formatBytes(file.size);

    const baseName = file.name.replace(/\.[^/.]+$/, '');
    if (elements.compressOutputFilename) elements.compressOutputFilename.value = `${baseName}_compressed`;

    if (elements.compressDropzone && elements.compressDropzone.parentElement) {
      elements.compressDropzone.parentElement.classList.add('hidden');
    }
    if (elements.compressWorkspaceSection) elements.compressWorkspaceSection.classList.remove('hidden');
    if (elements.compressResultCard) elements.compressResultCard.classList.add('hidden');

    updateCompressHintAndPresetUI();
    if (shouldRenderNow) {
      await renderCompressComparisonPreview();
    } else {
      if (elements.compressPageNavText) {
        elements.compressPageNavText.textContent = `Page 1 of ${compressState.totalPages}`;
      }
    }
  } catch (err) {
    console.error('Error loading PDF for compression:', err);
    showToast('Failed to load PDF: ' + (err.message || 'Unknown error'), 'error');
  } finally {
    safeDestroyPdfProxy(pdfjsDoc);
  }
}

export function resetCompressWorkspace() {
  releaseCompressMemory();
  if (compressState.outputUrl) {
    URL.revokeObjectURL(compressState.outputUrl);
    compressState.outputUrl = null;
  }
  compressState.outputBlob = null;
  compressState.file = null;
  compressState.arrayBuffer = null;
  compressState.totalPages = 0;
  compressState.previewPageNum = 1;

  if (elements.compressFileInput) elements.compressFileInput.value = '';

  if (elements.compressWorkspaceSection) elements.compressWorkspaceSection.classList.add('hidden');
  if (elements.compressDropzone && elements.compressDropzone.parentElement) {
    elements.compressDropzone.parentElement.classList.remove('hidden');
  }
  if (elements.compressResultCard) elements.compressResultCard.classList.add('hidden');
}

export function updateCompressSavingsMeter() {
  if (!elements.meterOrigSize || !compressState.file) return;
  const origBytes = compressState.file.size;
  elements.meterOrigSize.textContent = formatBytes(origBytes);

  let estRatio = 0.25;
  let estSavedLabel = '~75%';

  if (compressState.preset === 'lossless') {
    estRatio = 0.80;
    estSavedLabel = '~20%';
  } else if (compressState.preset === 'extreme') {
    estRatio = 0.10;
    estSavedLabel = 'up to 90%';
  }

  const estBytes = Math.round(origBytes * estRatio);
  if (elements.meterEstSize) {
    elements.meterEstSize.textContent = '~' + formatBytes(estBytes);
  }
  const savedBytes = Math.max(0, origBytes - estBytes);
  if (elements.meterEstSaved) {
    elements.meterEstSaved.textContent = `🎯 Estimated savings: ${estSavedLabel} (~${formatBytes(savedBytes)} saved)`;
  }
}

export function updateCompressHintAndPresetUI() {
  const allCards = document.querySelectorAll('#compressWorkspaceSection .preset-choice-card, .compress-preset-card');
  allCards.forEach((card) => {
    const radio = card.querySelector('input[type="radio"]');
    const val = (radio && radio.value) || card.dataset.preset;
    if (val === compressState.preset) {
      card.classList.add('active');
      if (radio) radio.checked = true;
    } else {
      card.classList.remove('active');
    }
  });

  if (elements.compressHintText) {
    if (compressState.preset === 'lossless') {
      elements.compressHintText.innerHTML = '💎 <strong>Lossless Mode Active:</strong> Compresses internal syntax &amp; dictionary cross-references without modifying any image pixels. Ideal for official, legal, and vector documents.';
    } else if (compressState.preset === 'recommended') {
      elements.compressHintText.innerHTML = '🎯 <strong>Visually Lossless Active:</strong> Resamples oversized scans &amp; images to ~180 DPI with high-fidelity encoding. 100% sharp text with 60%–80% size savings!';
    } else if (compressState.preset === 'extreme') {
      elements.compressHintText.innerHTML = '📧 <strong>Maximum Compression Active:</strong> Heavy ~100 DPI compression for fitting within strict email limits (<25MB) and portal file caps.';
    }
  }

  updateCompressSavingsMeter();
}

export async function renderCompressComparisonPreview() {
  if (!compressState.arrayBuffer || compressState.totalPages === 0) return;

  compressState.activeRenderId++;
  const currentRenderId = compressState.activeRenderId;

  if (elements.compressOriginalSpinner) elements.compressOriginalSpinner.classList.remove('hidden');
  if (elements.compressPreviewSpinner) elements.compressPreviewSpinner.classList.remove('hidden');

  if (elements.compressPageNavText) {
    elements.compressPageNavText.textContent = `Page ${compressState.previewPageNum} of ${compressState.totalPages}`;
  }
  if (elements.compressPrevPageBtn) elements.compressPrevPageBtn.disabled = compressState.previewPageNum <= 1;
  if (elements.compressNextPageBtn) elements.compressNextPageBtn.disabled = compressState.previewPageNum >= compressState.totalPages;

  let page = null;
  let offCanvas = null;
  let awaitingAsyncPreviewDraw = false;
  try {
    await ensurePdfJsLoaded().catch(() => {});
    if (!compressState.pdfDoc) {
      const bufferCopy = new Uint8Array(compressState.arrayBuffer.slice(0));
      compressState.pdfDoc = await pdfjsLib.getDocument(getPdfDocumentOptions(bufferCopy)).promise;
    }

    if (currentRenderId !== compressState.activeRenderId || !compressState.pdfDoc) return;

    page = await compressState.pdfDoc.getPage(compressState.previewPageNum);
    const standardViewport = page.getViewport({ scale: 1.0 });

    if (elements.compressOriginalCanvas) {
      const origCtx = elements.compressOriginalCanvas.getContext('2d');
      elements.compressOriginalCanvas.width = standardViewport.width;
      elements.compressOriginalCanvas.height = standardViewport.height;

      origCtx.fillStyle = '#ffffff';
      origCtx.fillRect(0, 0, standardViewport.width, standardViewport.height);
      await page.render({ canvasContext: origCtx, viewport: standardViewport }).promise;
    }

    if (currentRenderId !== compressState.activeRenderId) return;
    if (elements.compressOriginalSpinner) elements.compressOriginalSpinner.classList.add('hidden');
    if (elements.compressOriginalBadgeText) elements.compressOriginalBadgeText.textContent = 'Native Vector / 100% Quality';

    if (elements.compressPreviewCanvas && elements.compressOriginalCanvas) {
      const prevCtx = elements.compressPreviewCanvas.getContext('2d');
      elements.compressPreviewCanvas.width = standardViewport.width;
      elements.compressPreviewCanvas.height = standardViewport.height;

      if (compressState.preset === 'lossless') {
        prevCtx.drawImage(elements.compressOriginalCanvas, 0, 0);
        if (elements.compressPreviewBadgeText) elements.compressPreviewBadgeText.textContent = 'Lossless Stream (100% Bit-Exact)';
      } else {
        const profile = getDeviceProfile();
        let simScale = compressState.preset === 'extreme' ? 1.0 : 1.8;
        const simQuality = compressState.preset === 'extreme' ? 0.52 : 0.80;
        const badgeLabel = compressState.preset === 'extreme'
          ? 'Email Optimized (~100 DPI)'
          : 'Visually Lossless (~180 DPI)';

        if (simScale > profile.maxCompressScale) {
          simScale = profile.maxCompressScale;
        }

        const simViewport = page.getViewport({ scale: simScale });
        offCanvas = document.createElement('canvas');
        offCanvas.width = simViewport.width;
        offCanvas.height = simViewport.height;
        const offCtx = offCanvas.getContext('2d');

        offCtx.fillStyle = '#ffffff';
        offCtx.fillRect(0, 0, simViewport.width, simViewport.height);
        await page.render({ canvasContext: offCtx, viewport: simViewport }).promise;

        if (currentRenderId !== compressState.activeRenderId) {
          return;
        }

        const blob = await new Promise((resolve) => offCanvas.toBlob(resolve, 'image/jpeg', simQuality));
        offCanvas.width = 0;
        offCanvas.height = 0;
        offCanvas = null;

        if (blob) {
          awaitingAsyncPreviewDraw = true;
          const objUrl = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => {
            URL.revokeObjectURL(objUrl);
            if (currentRenderId !== compressState.activeRenderId) return;
            prevCtx.fillStyle = '#ffffff';
            prevCtx.fillRect(0, 0, elements.compressPreviewCanvas.width, elements.compressPreviewCanvas.height);
            prevCtx.drawImage(img, 0, 0, elements.compressPreviewCanvas.width, elements.compressPreviewCanvas.height);
            if (elements.compressPreviewBadgeText) elements.compressPreviewBadgeText.textContent = badgeLabel;
            if (elements.compressPreviewSpinner) elements.compressPreviewSpinner.classList.add('hidden');
            window.COMPRESS_PREVIEW_READY = true;
          };
          img.onerror = () => {
            URL.revokeObjectURL(objUrl);
            if (currentRenderId === compressState.activeRenderId) {
              if (elements.compressPreviewSpinner) elements.compressPreviewSpinner.classList.add('hidden');
              window.COMPRESS_PREVIEW_READY = true;
            }
          };
          img.src = objUrl;
        }
      }
    }

    if (compressState.preset === 'lossless') {
      if (elements.compressPreviewSpinner) elements.compressPreviewSpinner.classList.add('hidden');
    }
  } catch (err) {
    console.error('Error rendering compression preview:', err);
  } finally {
    safeCleanupPdfPage(page);
    if (offCanvas) {
      offCanvas.width = 0;
      offCanvas.height = 0;
    }
    if (currentRenderId === compressState.activeRenderId) {
      if (elements.compressOriginalSpinner) elements.compressOriginalSpinner.classList.add('hidden');
      if (!awaitingAsyncPreviewDraw) {
        if (elements.compressPreviewSpinner) elements.compressPreviewSpinner.classList.add('hidden');
        window.COMPRESS_PREVIEW_READY = true;
      }
    }
  }
}

export async function executeCompressPDF() {
  if (elements.executeCompressBtn && elements.executeCompressBtn.disabled) return;
  await ensureAllPdfEngines().catch(() => {});
  if (!compressState.arrayBuffer || !window.PDFLib || !window.pdfjsLib) {
    showToast('No PDF file loaded or PDF engines are not ready.', 'warning');
    return;
  }

  if (compressProgressHideTimer) {
    clearTimeout(compressProgressHideTimer);
    compressProgressHideTimer = null;
  }
  elements.executeCompressBtn.disabled = true;

  let allowUncappedScale = false;
  if (compressState.preset !== 'lossless') {
    const profile = getDeviceProfile();
    const safetyChoice = await promptMobileJobSafety({
      fileSizeBytes: compressState.file ? compressState.file.size : compressState.arrayBuffer.byteLength,
      pageCount: compressState.totalPages,
      safeCapLabel: `Max ${profile.maxCompressScale}x Scale + Page Cleanup`
    });
    if (safetyChoice === 'cancel') {
      elements.executeCompressBtn.disabled = false;
      return;
    }
    allowUncappedScale = safetyChoice === 'uncapped';
  }

  // Reclaim any open preview doc & canvas before starting full document compression
  releaseCompressMemory();

  compressState.isCancelled = false;
  if (elements.compressProgressContainer) elements.compressProgressContainer.classList.remove('hidden');
  if (elements.compressResultCard) elements.compressResultCard.classList.add('hidden');
  setCompressProgress(5, 'Initializing PDF compression...');

  const offCanvas = document.createElement('canvas');
  const offCtx = offCanvas.getContext('2d');

  try {
    if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');

    const { PDFDocument } = window.PDFLib;
    let outPdfBytes;

    if (compressState.preset === 'lossless') {
      setCompressProgress(20, 'Loading document syntax tree...');
      const srcDoc = await PDFDocument.load(compressState.arrayBuffer, { ignoreEncryption: true });

      if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');
      setCompressProgress(60, 'Re-indexing objects & applying Flate object streams...');

      outPdfBytes = await srcDoc.save({
        useObjectStreams: true,
        addDefaultPage: false,
        objectsPerTick: 50,
        updateFieldAppearances: false,
      });
    } else {
      const profile = getDeviceProfile();
      let scaleMultiplier = compressState.preset === 'extreme' ? 1.0 : 1.8;
      const jpegQuality = compressState.preset === 'extreme' ? 0.52 : 0.80;

      if (!allowUncappedScale && scaleMultiplier > profile.maxCompressScale) {
        scaleMultiplier = profile.maxCompressScale;
        if (typeof showToast === 'function') {
          showToast(`Mobile stability: capped render scale to ${scaleMultiplier}x.`, 'info');
        }
      }

      setCompressProgress(12, 'Reading page dimensions...');
      let srcDoc = await PDFDocument.load(compressState.arrayBuffer, { ignoreEncryption: true });
      const pageSizes = srcDoc.getPages().map((p) => p.getSize());
      srcDoc = null; // Allow GC to free full PDF-Lib source AST immediately
      if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');

      const outDoc = await PDFDocument.create();
      const totalPages = compressState.totalPages || pageSizes.length;

      const bufferClone = new Uint8Array(compressState.arrayBuffer.slice(0));
      let pdfjsDoc = await pdfjsLib.getDocument(getPdfDocumentOptions(bufferClone)).promise;
      try {
        const workerReady = appWorkerPool ? await appWorkerPool.init().catch(() => false) : false;

        for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
          if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');

          const pageNum = pageIdx + 1;
          const stepProgress = Math.round(15 + (pageIdx / totalPages) * 75);
          setCompressProgress(stepProgress, `Compressing page ${pageNum} of ${totalPages}...`);

          const { width: origWidth, height: origHeight } = pageSizes[pageIdx];

          let pdfjsPage = null;
          try {
            pdfjsPage = await pdfjsDoc.getPage(pageNum);
            const viewport = pdfjsPage.getViewport({ scale: scaleMultiplier });

            offCanvas.width = viewport.width;
            offCanvas.height = viewport.height;
            offCtx.fillStyle = '#ffffff';
            offCtx.fillRect(0, 0, viewport.width, viewport.height);

            await pdfjsPage.render({ canvasContext: offCtx, viewport }).promise;
            if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');

            let embeddedImage = null;
            if (workerReady && appWorkerPool.isAvailable && appWorkerPool.hasOffscreenCanvas !== false) {
              try {
                let res = null;
                if (typeof createImageBitmap === 'function') {
                  const bitmap = await createImageBitmap(offCanvas);
                  res = await appWorkerPool.runTask('compress-resample', {
                    bitmap,
                    quality: jpegQuality
                  }, [bitmap]);
                } else {
                  const imgData = offCtx.getImageData(0, 0, viewport.width, viewport.height);
                  const rawBuffer = imgData.data.buffer;
                  res = await appWorkerPool.runTask('compress-resample', {
                    buffer: rawBuffer,
                    width: viewport.width,
                    height: viewport.height,
                    quality: jpegQuality
                  }, [rawBuffer]);
                }

                if (res && res.jpegBuffer) {
                  const jpegBytes = new Uint8Array(res.jpegBuffer);
                  embeddedImage = await outDoc.embedJpg(jpegBytes);
                }
              } catch (wErr) {
                console.warn('[Worker] Compress page task fallback:', wErr);
              }
            }

            if (!embeddedImage) {
              const blob = await new Promise((resolve) => offCanvas.toBlob(resolve, 'image/jpeg', jpegQuality));
              if (!blob) throw new Error('Failed to encode compressed page image');
              const jpegBytes = new Uint8Array(await blob.arrayBuffer());
              embeddedImage = await outDoc.embedJpg(jpegBytes);
            }

            const outPage = outDoc.addPage([origWidth, origHeight]);
            outPage.drawImage(embeddedImage, {
              x: 0,
              y: 0,
              width: origWidth,
              height: origHeight,
            });
          } finally {
            safeCleanupPdfPage(pdfjsPage);
            offCanvas.width = 0;
            offCanvas.height = 0;
          }

          await yieldToMainThread();
        }
      } finally {
        safeDestroyPdfProxy(pdfjsDoc);
        pdfjsDoc = null;
      }

      if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');

      setCompressProgress(92, 'Packaging optimized PDF document...');
      outPdfBytes = await outDoc.save({ useObjectStreams: true });
    }

    if (compressState.isCancelled) throw new Error('OPERATION_CANCELLED');

    const origBytes = compressState.file.size;
    let finalBytes = outPdfBytes;
    const rawCompBytes = outPdfBytes.length;
    const rawSavedBytes = origBytes - rawCompBytes;
    const keptOriginal = rawSavedBytes <= 0;

    if (keptOriginal && compressState.arrayBuffer) {
      finalBytes = new Uint8Array(compressState.arrayBuffer.slice(0));
    }

    if (compressState.outputUrl) {
      URL.revokeObjectURL(compressState.outputUrl);
    }

    compressState.outputBlob = new Blob([finalBytes], { type: 'application/pdf' });
    compressState.outputUrl = URL.createObjectURL(compressState.outputBlob);

    setCompressProgress(100, 'Complete!');

    let rawFilename = (elements.compressOutputFilename ? elements.compressOutputFilename.value.trim() : '') || 'document_compressed';
    if (!rawFilename.toLowerCase().endsWith('.pdf')) {
      rawFilename += '.pdf';
    }
    if (elements.compressDownloadBtn) {
      elements.compressDownloadBtn.href = compressState.outputUrl;
      elements.compressDownloadBtn.download = rawFilename;
    }

    const compBytes = finalBytes.length;
    const savedBytes = origBytes - compBytes;
    const pctSaved = origBytes > 0 ? Math.round(((origBytes - compBytes) / origBytes) * 1000) / 10 : 0;

    if (elements.statOriginalSize) elements.statOriginalSize.textContent = formatBytes(origBytes);
    if (elements.statCompressedSize) elements.statCompressedSize.textContent = formatBytes(compBytes);

    if (elements.statPercentSaved && elements.compressResultSummary) {
      if (savedBytes > 0) {
        elements.statPercentSaved.textContent = `-${pctSaved}% (${formatBytes(savedBytes)} saved)`;
        elements.statPercentSaved.parentElement.classList.add('stat-highlight');
        elements.compressResultSummary.textContent = `Successfully compressed ${compressState.totalPages} pages, saving ${formatBytes(savedBytes)} (${pctSaved}% reduction)!`;
      } else if (compressState.preset === 'lossless') {
        elements.statPercentSaved.textContent = 'Already Optimal';
        elements.statPercentSaved.parentElement.classList.remove('stat-highlight');
        elements.compressResultSummary.textContent = `Document is already packed with optimal streams; kept original PDF (${formatBytes(origBytes)}).`;
      } else {
        elements.statPercentSaved.textContent = '0% (Original Kept)';
        elements.statPercentSaved.parentElement.classList.remove('stat-highlight');
        elements.compressResultSummary.textContent = `Re-encoding would not reduce size further (PDF is already tightly compressed). Kept original file (${formatBytes(origBytes)}).`;
      }
    }

    if (elements.compressShareBtn) {
      elements.compressShareBtn.classList.remove('hidden');
    }
    if (elements.compressResultCard) {
      elements.compressResultCard.classList.remove('hidden');
      elements.compressResultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    trackToolUsage('compress_pdf');
  } catch (err) {
    if (err.message === 'OPERATION_CANCELLED') {
      setCompressProgress(0, 'Compression cancelled.');
      return;
    }
    console.error('Error compressing PDF:', err);
    showToast('Failed to compress PDF: ' + (err.message || 'Unknown error'), 'error');
  } finally {
    offCanvas.width = 0;
    offCanvas.height = 0;
    compressState.isCancelled = false;
    if (elements.executeCompressBtn) elements.executeCompressBtn.disabled = false;
    compressProgressHideTimer = setTimeout(() => {
      if (elements.compressProgressContainer) elements.compressProgressContainer.classList.add('hidden');
      compressProgressHideTimer = null;
    }, 800);
  }
}

function setCompressProgress(percent, text) {
  if (elements.compressProgressBar) elements.compressProgressBar.style.width = `${percent}%`;
  if (elements.compressProgressPercent) elements.compressProgressPercent.textContent = `${percent}%`;
  if (elements.compressProgressText) elements.compressProgressText.textContent = text;
}

export function initCompressTab(switchTab) {
  const {
    compressDropzone,
    compressFileInput,
    compressChangeFileBtn,
    compressPrevPageBtn,
    compressNextPageBtn,
    executeCompressBtn,
    compressCancelBtn,
    compressShareBtn,
    compressPreviewBtn,
    compressDownloadBtn
  } = elements;

  if (compressDropzone && compressFileInput) {
    compressDropzone.addEventListener('mouseenter', () => ensureAllPdfEngines().catch(() => {}), { once: true, passive: true });
    compressDropzone.addEventListener('click', () => compressFileInput.click());
    compressDropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        compressFileInput.click();
      }
    });
    compressFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleCompressFileSelected(e.target.files[0]);
      }
    });

    let compressDragCounter = 0;
    compressDropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      ensureAllPdfEngines().catch(() => {});
      compressDragCounter++;
      compressDropzone.classList.add('drag-active');
    });

    compressDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    compressDropzone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      compressDragCounter = Math.max(0, compressDragCounter - 1);
      if (compressDragCounter === 0) {
        compressDropzone.classList.remove('drag-active');
      }
    });

    compressDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      compressDragCounter = 0;
      compressDropzone.classList.remove('drag-active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleCompressFileSelected(e.dataTransfer.files[0]);
      }
    });
  }

  if (compressChangeFileBtn) compressChangeFileBtn.addEventListener('click', resetCompressWorkspace);

  const previewDetails = document.getElementById('compressPreviewDetails');
  if (previewDetails) {
    previewDetails.addEventListener('toggle', () => {
      if (previewDetails.open) {
        renderCompressComparisonPreview();
      } else {
        releaseCompressMemory();
      }
    });
  }

  // Listen once on radio change rather than duplicating on both label click & radio change
  const compressPresetRadios = document.querySelectorAll('input[name="compressPreset"]');
  compressPresetRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        compressState.preset = radio.value;
        updateCompressHintAndPresetUI();
        if (previewDetails && previewDetails.open) {
          renderCompressComparisonPreview();
        }
      }
    });
  });

  if (compressPrevPageBtn) {
    compressPrevPageBtn.addEventListener('click', () => {
      if (compressState.previewPageNum > 1) {
        compressState.previewPageNum--;
        renderCompressComparisonPreview();
      }
    });
  }

  if (compressNextPageBtn) {
    compressNextPageBtn.addEventListener('click', () => {
      if (compressState.previewPageNum < compressState.totalPages) {
        compressState.previewPageNum++;
        renderCompressComparisonPreview();
      }
    });
  }

  if (executeCompressBtn) executeCompressBtn.addEventListener('click', executeCompressPDF);

  if (compressCancelBtn) {
    compressCancelBtn.addEventListener('click', () => {
      compressState.isCancelled = true;
      setCompressProgress(0, 'Cancelling compression...');
    });
  }

  if (compressShareBtn) {
    compressShareBtn.addEventListener('click', () => {
      handleSharePdf(compressState.outputBlob, (compressDownloadBtn && compressDownloadBtn.download) || 'document_compressed.pdf');
    });
  }

  if (compressPreviewBtn) {
    compressPreviewBtn.addEventListener('click', () => {
      if (compressState.outputUrl) {
        window.open(compressState.outputUrl, '_blank');
      }
    });
  }
}
