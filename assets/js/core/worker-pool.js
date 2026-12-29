/**
 * Multithreaded Web Worker Pool Manager
 * Mobile-optimized with lazy spawning, idle termination, bounded batching,
 * and automatic worker replacement on errors or timeouts.
 */
import { getDeviceProfile } from './device-profile.js';

export class WorkerPoolManager {
  constructor(workerPath = 'assets/js/worker.js', maxWorkers = null) {
    this.workerPath = workerPath;
    const profile = getDeviceProfile();
    const limit = typeof maxWorkers === 'number' && maxWorkers > 0
      ? Math.min(profile.maxWorkers, maxWorkers)
      : profile.maxWorkers;
    this.poolSize = Math.max(1, limit);
    this.idleTimeoutMs = profile.workerIdleMs;
    this.idleTimer = null;
    this.workers = [];
    this.busyWorkers = new Set();
    this.workerTaskMap = new Map(); // worker -> taskId
    this.queue = [];
    this.isSupported = typeof Worker !== 'undefined';
    this.isAvailable = false;
    this.hasOffscreenCanvas = false;
    this.initPromise = null;
    this.taskIdCounter = 0;
    this.tasksProcessedCounter = 0;
    this.pendingCallbacks = new Map();
  }

  init() {
    if (this.initPromise) return this.initPromise;
    if (!this.isSupported) {
      console.warn('[WorkerPool] Web Workers not supported in this environment, using main thread fallback');
      this.isAvailable = false;
      this.initPromise = Promise.resolve(false);
      return this.initPromise;
    }

    this.initPromise = (async () => {
      try {
        for (let i = 0; i < this.poolSize; i++) {
          const worker = new Worker(this.workerPath);
          worker.onmessage = (e) => this._handleMessage(e, worker);
          worker.onerror = (err) => this._handleError(err, worker);
          this.workers.push(worker);
        }

        const pingResult = await this._pingWorker(this.workers[0]);
        if (pingResult && pingResult.pong) {
          this.isAvailable = true;
          this.hasOffscreenCanvas = !!pingResult.hasOffscreenCanvas;
          this._scheduleIdleCleanup();
        } else {
          console.warn('[WorkerPool] Ping failed, disabling workers');
          this.terminate();
          this.isAvailable = false;
        }
      } catch (err) {
        console.warn('[WorkerPool] Initialization failed (e.g. file:// or CSP policy), using main thread fallback:', err);
        this.terminate();
        this.isAvailable = false;
      }
      return this.isAvailable;
    })();

    return this.initPromise;
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _scheduleIdleCleanup() {
    this._clearIdleTimer();
    if (!this.idleTimeoutMs || this.workers.length === 0) return;
    if (this.busyWorkers.size > 0 || this.queue.length > 0) return;

    this.idleTimer = setTimeout(() => {
      if (this.busyWorkers.size === 0 && this.queue.length === 0 && this.workers.length > 0) {
        this.terminate();
      }
    }, this.idleTimeoutMs);
  }

  _pingWorker(worker) {
    return new Promise((resolve) => {
      const id = ++this.taskIdCounter;
      const timeout = setTimeout(() => {
        this.pendingCallbacks.delete(id);
        resolve(null);
      }, 3500);

      this.pendingCallbacks.set(id, {
        resolve: (val) => {
          clearTimeout(timeout);
          resolve(val);
        },
        reject: () => {
          clearTimeout(timeout);
          resolve(null);
        }
      });

      try {
        worker.postMessage({ id, type: 'ping' });
      } catch (e) {
        clearTimeout(timeout);
        resolve(null);
      }
    });
  }

  _handleMessage(e, worker) {
    const { id, success, error, fallback, ...rest } = e.data || {};
    this.busyWorkers.delete(worker);
    this.workerTaskMap.delete(worker);

    const cb = this.pendingCallbacks.get(id);
    if (cb) {
      this.pendingCallbacks.delete(id);
      if (success) {
        this.tasksProcessedCounter++;
        cb.resolve(rest);
      } else {
        cb.reject(new Error(error || (fallback ? 'WORKER_FALLBACK' : 'Worker task failed')));
      }
    }

    this._drainQueue();
    this._scheduleIdleCleanup();
  }

  _replaceWorker(deadWorker) {
    const idx = this.workers.indexOf(deadWorker);
    if (idx !== -1) {
      try { deadWorker.terminate(); } catch (e) {}
      try {
        const replacement = new Worker(this.workerPath);
        replacement.onmessage = (e) => this._handleMessage(e, replacement);
        replacement.onerror = (err) => this._handleError(err, replacement);
        this.workers[idx] = replacement;
      } catch (e) {
        this.workers.splice(idx, 1);
      }
    }
  }

  _handleError(err, worker) {
    console.warn('[WorkerPool] Worker error:', err);
    this.busyWorkers.delete(worker);
    const taskId = this.workerTaskMap.get(worker);
    if (taskId) {
      this.workerTaskMap.delete(worker);
      const cb = this.pendingCallbacks.get(taskId);
      if (cb) {
        this.pendingCallbacks.delete(taskId);
        cb.reject(new Error(err && err.message ? err.message : 'Worker execution error'));
      }
    }
    this._replaceWorker(worker);
    this._drainQueue();
    this._scheduleIdleCleanup();
  }

  getStats() {
    return {
      poolSize: this.poolSize,
      liveWorkers: this.workers.length,
      activeWorkers: this.busyWorkers.size,
      idleWorkers: Math.max(0, this.workers.length - this.busyWorkers.size),
      queueDepth: this.queue.length,
      isAvailable: this.isAvailable,
      hasOffscreenCanvas: this.hasOffscreenCanvas,
      tasksProcessed: this.tasksProcessedCounter
    };
  }

  async runBatch(tasks, onProgress = null) {
    if (!Array.isArray(tasks) || tasks.length === 0) return [];
    await this.init();
    const total = tasks.length;
    const results = new Array(total);
    let nextIdx = 0;
    let completed = 0;
    const workerConcurrency = Math.max(1, Math.min(this.poolSize, total));

    const runNext = async () => {
      while (nextIdx < total) {
        const idx = nextIdx++;
        const result = await this.encodeImageOffscreen(tasks[idx]);
        results[idx] = result;
        completed++;
        if (typeof onProgress === 'function') {
          try { onProgress(completed, total); } catch (e) {}
        }
      }
    };

    await Promise.all(Array.from({ length: workerConcurrency }, () => runNext()));
    return results;
  }

  _drainQueue() {
    while (this.queue.length > 0) {
      const idleWorker = this.workers.find((w) => !this.busyWorkers.has(w));
      if (!idleWorker) break;

      const task = this.queue.shift();
      this._executeOnWorker(idleWorker, task);
    }
  }

  _executeOnWorker(worker, task) {
    this._clearIdleTimer();
    this.busyWorkers.add(worker);
    this.workerTaskMap.set(worker, task.id);
    const { id, type, payload, transferables, resolve, reject, timeoutId } = task;
    this.pendingCallbacks.set(id, { resolve, reject, timeoutId, worker });
    try {
      worker.postMessage({ id, type, payload }, transferables || []);
    } catch (err) {
      if (timeoutId) clearTimeout(timeoutId);
      this.busyWorkers.delete(worker);
      this.workerTaskMap.delete(worker);
      this.pendingCallbacks.delete(id);
      reject(err);
      this._drainQueue();
      this._scheduleIdleCleanup();
    }
  }

  async runTask(type, payload, transferables = [], timeoutMs = 30000) {
    if (!this.isAvailable || this.workers.length === 0) {
      await this.init();
    }
    if (!this.isAvailable) {
      throw new Error('WORKER_UNAVAILABLE');
    }

    this._clearIdleTimer();

    return new Promise((resolve, reject) => {
      const id = ++this.taskIdCounter;
      let timeoutId = null;
      if (timeoutMs > 0) {
        timeoutId = setTimeout(() => {
          const cb = this.pendingCallbacks.get(id);
          if (cb) {
            this.pendingCallbacks.delete(id);
            if (cb.worker) {
              this.busyWorkers.delete(cb.worker);
              this.workerTaskMap.delete(cb.worker);
              this._replaceWorker(cb.worker);
            }
            cb.reject(new Error(`Worker task timed out after ${timeoutMs}ms`));
            this._drainQueue();
            this._scheduleIdleCleanup();
          }
        }, timeoutMs);
      }

      const task = {
        id,
        type,
        payload,
        transferables,
        timeoutId,
        resolve: (val) => {
          if (timeoutId) clearTimeout(timeoutId);
          resolve(val);
        },
        reject: (err) => {
          if (timeoutId) clearTimeout(timeoutId);
          reject(err);
        }
      };

      const idleWorker = this.workers.find((w) => !this.busyWorkers.has(w));
      if (idleWorker) {
        this._executeOnWorker(idleWorker, task);
      } else {
        this.queue.push(task);
      }
    });
  }

  async encodeImageOffscreen(options = {}, timeoutMs = 30000) {
    if (!this.isAvailable || this.workers.length === 0) {
      await this.init();
    }
    if (!this.isAvailable || !this.hasOffscreenCanvas) {
      throw new Error('WORKER_OFFSCREEN_UNAVAILABLE');
    }
    const transferables = [];
    if (options.bitmap) transferables.push(options.bitmap);
    if (options.imageBuffer) transferables.push(options.imageBuffer);
    if (options.buffer) transferables.push(options.buffer);
    return await this.runTask('encode-image', options, transferables, timeoutMs);
  }

  terminate() {
    this._clearIdleTimer();
    this.workers.forEach((w) => {
      try { w.terminate(); } catch (e) {}
    });
    this.workers = [];
    this.busyWorkers.clear();
    this.workerTaskMap.clear();
    this.queue.forEach((t) => {
      if (t.timeoutId) clearTimeout(t.timeoutId);
      t.reject(new Error('Worker terminated'));
    });
    this.queue = [];
    this.pendingCallbacks.forEach((cb) => {
      if (cb.timeoutId) clearTimeout(cb.timeoutId);
      cb.reject(new Error('Worker terminated'));
    });
    this.pendingCallbacks.clear();
    this.isAvailable = false;
    this.initPromise = null;
  }
}

// Lazy singleton: workers spawn only when first task runs, and auto-terminate when idle.
export const appWorkerPool = new WorkerPoolManager('assets/js/worker.js');

if (typeof window !== 'undefined') {
  window.PDF_TOOLS_WORKER_POOL = appWorkerPool;
  window.WorkerPoolManager = WorkerPoolManager;
}
