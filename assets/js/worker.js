/**
 * PDF Tools - High-Performance Dedicated Web Worker
 * Offloads heavy pixel manipulation, color inversion, and compression resampling
 * Keeps the main UI thread at 60 FPS
 * 100% Private, Client-Side, Zero Network Transmission
 */

self.onmessage = async function (e) {
  const { id, type, payload } = e.data || {};

  try {
    if (type === 'ping') {
      self.postMessage({
        id,
        success: true,
        pong: true,
        hasOffscreenCanvas: typeof OffscreenCanvas !== 'undefined'
      });
      return;
    }

    if (type === 'invert') {
      const { buffer, width, height, mode, returnJpeg, quality } = payload || {};
      if (!buffer) throw new Error('Missing buffer for invert task');
      const data = new Uint8ClampedArray(buffer);
      applyInvertAlgorithm(data, mode);

      if (returnJpeg && typeof OffscreenCanvas !== 'undefined') {
        const offscreen = new OffscreenCanvas(width, height);
        try {
          const ctx = offscreen.getContext('2d');
          const imgData = new ImageData(data, width, height);
          ctx.putImageData(imgData, 0, 0);

          const blob = await offscreen.convertToBlob({
            type: 'image/jpeg',
            quality: quality || 0.92
          });
          const jpegBuffer = await blob.arrayBuffer();
          self.postMessage({ id, success: true, jpegBuffer }, [jpegBuffer]);
        } finally {
          offscreen.width = 0;
          offscreen.height = 0;
        }
      } else {
        self.postMessage({ id, success: true, buffer: data.buffer, width, height }, [data.buffer]);
      }
      return;
    }

    if (type === 'compress-resample') {
      const { buffer, bitmap, width, height, quality, scale } = payload || {};
      if (!buffer && !bitmap) throw new Error('Missing buffer or bitmap for compress-resample task');
      if (typeof OffscreenCanvas !== 'undefined') {
        const srcW = bitmap ? bitmap.width : width;
        const srcH = bitmap ? bitmap.height : height;
        const targetW = scale && scale !== 1.0 ? Math.max(1, Math.round(srcW * scale)) : srcW;
        const targetH = scale && scale !== 1.0 ? Math.max(1, Math.round(srcH * scale)) : srcH;
        const targetCanvas = new OffscreenCanvas(targetW, targetH);
        let srcBitmap = bitmap || null;
        try {
          const targetCtx = targetCanvas.getContext('2d');
          targetCtx.fillStyle = '#ffffff';
          targetCtx.fillRect(0, 0, targetW, targetH);

          if (srcBitmap) {
            targetCtx.imageSmoothingEnabled = true;
            targetCtx.imageSmoothingQuality = 'high';
            targetCtx.drawImage(srcBitmap, 0, 0, targetW, targetH);
            try { srcBitmap.close(); } catch (e) {}
            srcBitmap = null;
          } else {
            const imgData = new ImageData(new Uint8ClampedArray(buffer), srcW, srcH);
            if (targetW === srcW && targetH === srcH) {
              targetCtx.putImageData(imgData, 0, 0);
            } else {
              const tmp = new OffscreenCanvas(srcW, srcH);
              try {
                tmp.getContext('2d').putImageData(imgData, 0, 0);
                targetCtx.imageSmoothingEnabled = true;
                targetCtx.imageSmoothingQuality = 'high';
                targetCtx.drawImage(tmp, 0, 0, targetW, targetH);
              } finally {
                tmp.width = 0;
                tmp.height = 0;
              }
            }
          }

          const blob = await targetCanvas.convertToBlob({
            type: 'image/jpeg',
            quality: quality || 0.80
          });
          const jpegBuffer = await blob.arrayBuffer();
          self.postMessage({ id, success: true, jpegBuffer }, [jpegBuffer]);
        } finally {
          if (srcBitmap && typeof srcBitmap.close === 'function') {
            try { srcBitmap.close(); } catch (e) {}
          }
          targetCanvas.width = 0;
          targetCanvas.height = 0;
        }
      } else {
        if (bitmap && typeof bitmap.close === 'function') {
          try { bitmap.close(); } catch (e) {}
        }
        self.postMessage({ id, success: false, fallback: true, error: 'OffscreenCanvas unsupported in worker' });
      }
      return;
    }

    if (type === 'encode-image') {
      const {
        buffer,
        imageBuffer,
        bitmap,
        width,
        height,
        rotation,
        mimeType,
        quality
      } = payload || {};

      if (typeof OffscreenCanvas === 'undefined') {
        if (bitmap && typeof bitmap.close === 'function') {
          try { bitmap.close(); } catch (e) {}
        }
        self.postMessage({ id, success: false, fallback: true, error: 'OffscreenCanvas unsupported in worker' });
        return;
      }

      const targetMime = mimeType || 'image/jpeg';
      const targetQuality = targetMime === 'image/png' ? undefined : (quality !== undefined ? quality : 0.92);
      const rot = ((rotation || 0) % 360 + 360) % 360;
      const isQuarterTurn = (rot === 90 || rot === 270);

      let source = null;
      let tempCanvas = null;
      let offscreen = null;
      let srcW = width;
      let srcH = height;

      try {
        if (bitmap) {
          source = bitmap;
          srcW = bitmap.width;
          srcH = bitmap.height;
        } else if (imageBuffer) {
          const blob = new Blob([imageBuffer]);
          source = await createImageBitmap(blob);
          srcW = source.width;
          srcH = source.height;
        } else if (buffer) {
          if (!width || !height) throw new Error('width and height required for pixel buffer encoding');
          tempCanvas = new OffscreenCanvas(width, height);
          const tempCtx = tempCanvas.getContext('2d');
          const imgData = new ImageData(new Uint8ClampedArray(buffer), width, height);
          tempCtx.putImageData(imgData, 0, 0);
          source = tempCanvas;
          srcW = width;
          srcH = height;
        } else {
          throw new Error('encode-image requires buffer, imageBuffer, or bitmap');
        }

        const outW = isQuarterTurn ? srcH : srcW;
        const outH = isQuarterTurn ? srcW : srcH;

        offscreen = new OffscreenCanvas(outW, outH);
        const ctx = offscreen.getContext('2d');

        if (targetMime === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outW, outH);
        }

        if (rot !== 0) {
          ctx.save();
          ctx.translate(outW / 2, outH / 2);
          ctx.rotate((rot * Math.PI) / 180);
          ctx.drawImage(source, -srcW / 2, -srcH / 2);
          ctx.restore();
        } else {
          ctx.drawImage(source, 0, 0);
        }

        if (source && source.close && typeof source.close === 'function') {
          try { source.close(); } catch (e) {}
          source = null;
        }

        const outBlob = await offscreen.convertToBlob({
          type: targetMime,
          quality: targetQuality
        });
        const outputBuffer = await outBlob.arrayBuffer();

        self.postMessage({
          id,
          success: true,
          buffer: outputBuffer,
          width: outW,
          height: outH,
          mimeType: targetMime
        }, [outputBuffer]);
      } finally {
        if (source && source.close && typeof source.close === 'function') {
          try { source.close(); } catch (e) {}
        }
        if (tempCanvas) {
          tempCanvas.width = 0;
          tempCanvas.height = 0;
        }
        if (offscreen) {
          offscreen.width = 0;
          offscreen.height = 0;
        }
      }
      return;
    }

    throw new Error(`Unknown task type: ${type}`);
  } catch (err) {
    self.postMessage({
      id,
      success: false,
      error: err && err.message ? err.message : String(err)
    });
  }
};

// ==========================================
// PIXEL INVERSION ALGORITHMS
// ==========================================

function invertPixelsNegative(data) {
  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    data[i] = 255 - data[i];
    data[i + 1] = 255 - data[i + 1];
    data[i + 2] = 255 - data[i + 2];
  }
}

function invertPixelsGrayscale(data) {
  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    const inv = 255 - gray;
    data[i] = inv;
    data[i + 1] = inv;
    data[i + 2] = inv;
  }
}

function isPageDark(data) {
  let totalLuma = 0;
  let samples = 0;
  const len = data.length;
  for (let i = 0; i < len; i += 16) {
    totalLuma += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    samples++;
  }
  return (totalLuma / (samples || 1)) < 128;
}

function hueToChannel(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function invertPixelsPreserveHue(data) {
  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;

    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const lInv = 1 - (max + min) * 0.5;

    if (max === min) {
      const val = Math.round(lInv * 255);
      data[i] = val;
      data[i + 1] = val;
      data[i + 2] = val;
      continue;
    }

    const d = max - min;
    const lOrig = (max + min) * 0.5;
    const s = lOrig > 0.5 ? d / (2 - max - min) : d / (max + min);

    let h;
    if (max === r) {
      h = (g - b) / d + (g < b ? 6 : 0);
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else {
      h = (r - g) / d + 4;
    }
    h /= 6;

    const q = lInv < 0.5 ? lInv * (1 + s) : lInv + s - lInv * s;
    const p = 2 * lInv - q;
    data[i] = Math.round(hueToChannel(p, q, h + 1 / 3) * 255);
    data[i + 1] = Math.round(hueToChannel(p, q, h) * 255);
    data[i + 2] = Math.round(hueToChannel(p, q, h - 1 / 3) * 255);
  }
}

function applyInvertAlgorithm(data, mode) {
  if (mode === 'grayscale-invert') {
    invertPixelsGrayscale(data);
  } else if (mode === 'preserve-hue') {
    invertPixelsPreserveHue(data);
  } else if (mode === 'dark-only') {
    if (isPageDark(data)) {
      invertPixelsNegative(data);
    }
  } else {
    invertPixelsNegative(data);
  }
}
