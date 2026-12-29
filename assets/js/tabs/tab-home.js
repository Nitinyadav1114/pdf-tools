/**
 * Home / Tool Hub Landing Page Logic
 * Orchestrates the all-tools visual grid, universal dropzone,
 * and smart tool router modal.
 */

import { elements } from '../core/dom.js';
import { formatBytes, trackToolUsage, showToast } from '../core/utils.js';
import { isValidPdfFile, isValidImageFile } from '../core/validators.js';
import { ensureAllPdfEngines, preloadEngineForTool } from '../core/engine-loader.js';

let pendingFile = null;

export function initHomeTab(switchTab, handlers = {}) {
  const {
    handleMergeFilesAdded,
    handleCompressFileSelected,
    handleRemoveFileSelected,
    handleSplitFileSelected,
    handleSlidesFileSelected,
    handleInvertFileSelected,
    handlePdfToImagesFileSelected,
    handleImageFilesAdded
  } = handlers;

  const homeDropzone = elements.homeDropzone;
  const homeFileInput = elements.homeFileInput;
  const modal = document.getElementById('homeUniversalModal');
  const modalCloseBtn = document.getElementById('closeHomeModalBtn');
  const modalFileName = document.getElementById('homeModalFileName');
  const modalFileSize = document.getElementById('homeModalFileSize');

  function openUniversalModal(file) {
    pendingFile = file;
    ensureAllPdfEngines().catch(() => {});
    if (modalFileName) modalFileName.textContent = file.name;
    if (modalFileSize) modalFileSize.textContent = formatBytes(file.size);
    if (modal) modal.classList.remove('hidden');
  }

  function closeUniversalModal() {
    pendingFile = null;
    if (modal) modal.classList.add('hidden');
  }

  if (modalCloseBtn) {
    modalCloseBtn.addEventListener('click', closeUniversalModal);
  }

  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeUniversalModal();
    });
  }

  async function routeDroppedFiles(fileList) {
    const files = Array.from(fileList);
    if (!files.length) return;

    // Check if image files
    const imageFiles = files.filter(f => /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name) || f.type.startsWith('image/'));
    const pdfFiles = files.filter(f => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');

    if (imageFiles.length === 0 && pdfFiles.length === 0) {
      showToast('Please upload valid PDF documents or images (JPG, PNG, WebP).', 'warning');
      return;
    }

    if (imageFiles.length > 0 && pdfFiles.length > 0) {
      showToast('Mixed PDF and image files detected. Please drop PDFs or images separately.', 'warning');
      return;
    }

    try {
      if (imageFiles.length > 0 && pdfFiles.length === 0) {
        if (typeof handleImageFilesAdded === 'function') {
          await handleImageFilesAdded(imageFiles);
        }
        if (typeof switchTab === 'function') await switchTab('images');
        return;
      }

      if (pdfFiles.length >= 2) {
        // Multiple PDFs -> default to Merge
        if (typeof handleMergeFilesAdded === 'function') {
          await handleMergeFilesAdded(pdfFiles);
        }
        if (typeof switchTab === 'function') await switchTab('merge');
        return;
      }

      if (pdfFiles.length === 1) {
        const file = pdfFiles[0];
        const isGenuine = await isValidPdfFile(file);
        if (!isGenuine) {
          showToast(`Security Warning: "${file.name}" is not a genuine PDF document. Upload rejected.`, 'error');
          return;
        }
        openUniversalModal(file);
      }
    } catch (err) {
      console.error('Failed to route dropped files:', err);
      showToast('Could not open tool workspace offline or due to a loading error.', 'error');
    }
  }

  // Setup Home Universal Dropzone
  if (homeDropzone && homeFileInput) {
    homeDropzone.addEventListener('mouseenter', () => ensureAllPdfEngines().catch(() => {}), { once: true, passive: true });
    homeDropzone.addEventListener('click', (e) => {
      if (e.target.closest('.browse-link') || e.target === homeDropzone || homeDropzone.contains(e.target)) {
        homeFileInput.click();
      }
    });
    homeDropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        homeFileInput.click();
      }
    });

    homeFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        routeDroppedFiles(e.target.files);
        homeFileInput.value = '';
      }
    });

    let homeDragCounter = 0;
    homeDropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      ensureAllPdfEngines().catch(() => {});
      homeDragCounter++;
      homeDropzone.classList.add('drag-active');
    });

    homeDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    homeDropzone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      homeDragCounter = Math.max(0, homeDragCounter - 1);
      if (homeDragCounter === 0) {
        homeDropzone.classList.remove('drag-active');
      }
    });

    homeDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      homeDragCounter = 0;
      homeDropzone.classList.remove('drag-active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        routeDroppedFiles(e.dataTransfer.files);
      }
    });
  }

  // Universal Modal Action Buttons
  const actionConfigs = [
    { id: 'homeActionMerge', tab: 'merge', handler: (f) => handleMergeFilesAdded && handleMergeFilesAdded([f]) },
    { id: 'homeActionCompress', tab: 'compress', handler: (f) => handleCompressFileSelected && handleCompressFileSelected(f) },
    { id: 'homeActionRemove', tab: 'remove', handler: (f) => handleRemoveFileSelected && handleRemoveFileSelected(f) },
    { id: 'homeActionSplit', tab: 'split', handler: (f) => handleSplitFileSelected && handleSplitFileSelected(f) },
    { id: 'homeActionPdfToImages', tab: 'pdftoimages', handler: (f) => handlePdfToImagesFileSelected && handlePdfToImagesFileSelected(f) },
    { id: 'homeActionInvert', tab: 'invert', handler: (f) => handleInvertFileSelected && handleInvertFileSelected(f) },
    { id: 'homeActionSlides', tab: 'slides', handler: (f) => handleSlidesFileSelected && handleSlidesFileSelected(f) },
  ];

  actionConfigs.forEach(({ id, tab, handler }) => {
    const btn = document.getElementById(id);
    if (btn) {
      ['mouseenter', 'focus'].forEach(evt => {
        btn.addEventListener(evt, () => preloadEngineForTool(tab), { once: true, passive: true });
      });

      btn.addEventListener('click', async () => {
        const fileToProcess = pendingFile;
        closeUniversalModal();
        try {
          if (fileToProcess && typeof handler === 'function') {
            await handler(fileToProcess);
          }
          if (typeof switchTab === 'function') {
            await switchTab(tab);
          }
        } catch (err) {
          console.error('Universal modal action error:', err);
          showToast('Failed to open selected tool.', 'error');
        }
      });
    }
  });

  // Delegated launcher listener for all [data-launch-tab] buttons and cards
  document.addEventListener('mouseover', (e) => {
    const launcher = e.target.closest('[data-launch-tab]');
    if (launcher && launcher.dataset.launchTab) {
      preloadEngineForTool(launcher.dataset.launchTab);
    }
  }, { passive: true });

  document.addEventListener('click', (e) => {
    const launcher = e.target.closest('[data-launch-tab]');
    if (launcher && launcher.dataset.launchTab) {
      e.preventDefault();
      const targetTab = launcher.dataset.launchTab;
      if (typeof switchTab === 'function') {
        switchTab(targetTab).catch(() => {});
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const launcher = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-launch-tab]') : null;
    if (launcher && launcher.dataset.launchTab && launcher.tagName !== 'BUTTON' && launcher.tagName !== 'A') {
      e.preventDefault();
      if (typeof switchTab === 'function') {
        switchTab(launcher.dataset.launchTab).catch(() => {});
      }
    }
  });

}
