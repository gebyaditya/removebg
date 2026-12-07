import {
  processChromaKey,
  detectBackgroundColor,
  findOpaqueBounds,
  rgbToHex,
} from './processor.js';

const DEFAULT_OPTIONS = {
  primaryColor: '#00b140',
  extraColors: [],
  similarity: 26,
  smoothness: 22,
  despeckle: 40,
  choke: 1,
  despill: 55,
  matchMode: 'chroma',
  scope: 'global',
  autoTrim: false,
  exportBgMode: 'transparent',
  exportBgColor: '#ffffff',
};

const PRESETS = {
  greenscreen: {
    similarity: 26,
    smoothness: 24,
    despeckle: 42,
    choke: 1,
    despill: 60,
    matchMode: 'chroma',
    scope: 'global',
  },
  solid: {
    similarity: 18,
    smoothness: 18,
    despeckle: 30,
    choke: 0,
    despill: 0,
    matchMode: 'rgb',
    scope: 'outer',
  },
  antibercak: {
    similarity: 34,
    smoothness: 32,
    despeckle: 85,
    choke: 2,
    despill: 70,
    matchMode: 'chroma',
    scope: 'global',
  },
  crisp: {
    similarity: 16,
    smoothness: 0,
    despeckle: 20,
    choke: 0,
    despill: 15,
    matchMode: 'rgb',
    scope: 'global',
  },
};

const state = {
  ...structuredClone(DEFAULT_OPTIONS),
  hasImage: false,
  fileName: 'transparent-image',
  fullWidth: 0,
  fullHeight: 0,
  fullImageData: null,
  previewImageData: null,
  previewScale: 1,
  viewMode: 'result',
  splitRatio: 0.5,
  zoom: 1,
  fitZoom: 1,
  panX: 0,
  panY: 0,
  eyedropperMode: null, // null | 'primary' | 'extra'
  brushMode: null, // null | 'erase' | 'restore'
  brushSize: 24,
  brushUndoStack: [],
  renderScheduled: false,
  latestWorkerReqId: 0,
};

// Offscreen canvases for manual brush mask (stored at full resolution, scaled for preview)
const manualFullCanvas = document.createElement('canvas');
const manualFullCtx = manualFullCanvas.getContext('2d', { willReadFrequently: true });
const manualPreviewCanvas = document.createElement('canvas');
const manualPreviewCtx = manualPreviewCanvas.getContext('2d', { willReadFrequently: true });

// Web Worker for non-blocking pixel processing
let worker = null;
const pendingWorkerJobs = new Map();
try {
  worker = new Worker('./worker.js', { type: 'module' });
  worker.onmessage = (e) => {
    const { id, width, height, outBuffer, elapsed } = e.data;
    const resolver = pendingWorkerJobs.get(id);
    if (resolver) {
      pendingWorkerJobs.delete(id);
      resolver({
        imageData: new ImageData(new Uint8ClampedArray(outBuffer), width, height),
        elapsed,
      });
    }
  };
  worker.onerror = () => {
    worker = null;
  };
} catch {
  worker = null;
}

function runProcessingAsync(sourceImageData, options, manualBrushData) {
  if (!worker) {
    const t0 = performance.now();
    const imageData = processChromaKey(sourceImageData, options, manualBrushData);
    return Promise.resolve({
      imageData,
      elapsed: Math.round(performance.now() - t0),
    });
  }

  const id = ++state.latestWorkerReqId;
  const sourceCopy = sourceImageData.data.slice().buffer;
  const transfer = [sourceCopy];
  let manualCopy = null;
  if (manualBrushData) {
    manualCopy = manualBrushData.slice().buffer;
    transfer.push(manualCopy);
  }

  return new Promise((resolve) => {
    pendingWorkerJobs.set(id, resolve);
    worker.postMessage(
      {
        id,
        sourceBuffer: sourceCopy,
        width: sourceImageData.width,
        height: sourceImageData.height,
        options,
        manualBuffer: manualCopy,
      },
      transfer
    );
  });
}

// DOM Elements
const els = {
  fileInput: document.getElementById('fileInput'),
  emptyUploadBtn: document.getElementById('emptyUploadBtn'),
  emptySampleBtn: document.getElementById('emptySampleBtn'),
  copyBtn: document.getElementById('copyBtn'),
  downloadBtn: document.getElementById('downloadBtn'),
  dropOverlay: document.getElementById('dropOverlay'),
  canvasStage: document.getElementById('canvasStage'),
  canvasTransform: document.getElementById('canvasTransform'),
  outputCanvas: document.getElementById('outputCanvas'),
  originalCanvas: document.getElementById('originalCanvas'),
  splitDivider: document.getElementById('splitDivider'),
  brushCursor: document.getElementById('brushCursor'),
  loupe: document.getElementById('loupe'),
  loupeCanvas: document.getElementById('loupeCanvas'),
  loupeInfo: document.getElementById('loupeInfo'),
  statusDimensions: document.getElementById('statusDimensions'),
  statusTiming: document.getElementById('statusTiming'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomResetBtn: document.getElementById('zoomResetBtn'),
  customPreviewBg: document.getElementById('customPreviewBg'),
  primaryColorInput: document.getElementById('primaryColorInput'),
  hexColorInput: document.getElementById('hexColorInput'),
  eyedropperBtn: document.getElementById('eyedropperBtn'),
  autoDetectBtn: document.getElementById('autoDetectBtn'),
  addColorBtn: document.getElementById('addColorBtn'),
  colorChips: document.getElementById('colorChips'),
  similarityRange: document.getElementById('similarityRange'),
  similarityNumber: document.getElementById('similarityNumber'),
  smoothnessRange: document.getElementById('smoothnessRange'),
  smoothnessNumber: document.getElementById('smoothnessNumber'),
  despeckleRange: document.getElementById('despeckleRange'),
  despeckleNumber: document.getElementById('despeckleNumber'),
  brushEraseBtn: document.getElementById('brushEraseBtn'),
  brushRestoreBtn: document.getElementById('brushRestoreBtn'),
  brushSizeRange: document.getElementById('brushSizeRange'),
  brushSizeLabel: document.getElementById('brushSizeLabel'),
  undoBrushBtn: document.getElementById('undoBrushBtn'),
  clearBrushBtn: document.getElementById('clearBrushBtn'),
  chokeRange: document.getElementById('chokeRange'),
  chokeNumber: document.getElementById('chokeNumber'),
  despillRange: document.getElementById('despillRange'),
  despillNumber: document.getElementById('despillNumber'),
  matchModeSelect: document.getElementById('matchModeSelect'),
  scopeSelect: document.getElementById('scopeSelect'),
  autoTrimCheck: document.getElementById('autoTrimCheck'),
  exportBgSelect: document.getElementById('exportBgSelect'),
  exportBgColor: document.getElementById('exportBgColor'),
  resetBtn: document.getElementById('resetBtn'),
  toast: document.getElementById('toast'),
};

const outputCtx = els.outputCanvas.getContext('2d', { willReadFrequently: true });
const originalCtx = els.originalCanvas.getContext('2d', { willReadFrequently: true });
const loupeCtx = els.loupeCanvas.getContext('2d');
loupeCtx.imageSmoothingEnabled = false;

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2600);
}

function normalizeHex(val) {
  let clean = val.trim();
  if (!clean.startsWith('#')) clean = `#${clean}`;
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    const c = clean.slice(1);
    return `#${c[0]}${c[0]}${c[1]}${c[1]}${c[2]}${c[2]}`.toLowerCase();
  }
  return null;
}

function getCurrentOptions() {
  return {
    colors: [state.primaryColor, ...state.extraColors],
    similarity: state.similarity,
    smoothness: state.smoothness,
    despeckle: state.despeckle,
    choke: state.choke,
    despill: state.despill,
    matchMode: state.matchMode,
    scope: state.scope,
  };
}

function syncControlsFromState() {
  els.primaryColorInput.value = state.primaryColor;
  els.hexColorInput.value = state.primaryColor.toUpperCase();

  els.similarityRange.value = state.similarity;
  els.similarityNumber.value = state.similarity;

  els.smoothnessRange.value = state.smoothness;
  els.smoothnessNumber.value = state.smoothness;

  els.despeckleRange.value = state.despeckle;
  els.despeckleNumber.value = state.despeckle;

  els.chokeRange.value = state.choke;
  els.chokeNumber.value = state.choke;

  els.despillRange.value = state.despill;
  els.despillNumber.value = state.despill;

  els.matchModeSelect.value = state.matchMode;
  els.scopeSelect.value = state.scope;

  els.autoTrimCheck.checked = state.autoTrim;
  els.exportBgSelect.value = state.exportBgMode;
  els.exportBgColor.value = state.exportBgColor;
  els.exportBgColor.classList.toggle('hidden', state.exportBgMode !== 'solid');

  renderExtraColorChips();
}

function renderExtraColorChips() {
  els.colorChips.innerHTML = '';
  if (state.extraColors.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'mini-label';
    empty.textContent = 'Belum ada warna tambahan';
    els.colorChips.appendChild(empty);
    return;
  }

  state.extraColors.forEach((hex, idx) => {
    const chip = document.createElement('span');
    chip.className = 'color-chip';

    const dot = document.createElement('span');
    dot.className = 'chip-swatch';
    dot.style.background = hex;

    const label = document.createElement('span');
    label.textContent = hex.toUpperCase();

    const removeBtn = document.createElement('button');
    removeBtn.className = 'chip-remove';
    removeBtn.title = 'Hapus warna ini';
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      state.extraColors.splice(idx, 1);
      renderExtraColorChips();
      scheduleRender();
    });

    chip.append(dot, label, removeBtn);
    els.colorChips.appendChild(chip);
  });
}

function setEyedropperMode(mode) {
  if (!state.hasImage && mode !== null) {
    showToast('Muat gambar terlebih dahulu untuk menggunakan pipet warna.');
    return;
  }
  if (mode !== null) setBrushMode(null);

  state.eyedropperMode = state.eyedropperMode === mode ? null : mode;
  const active = state.eyedropperMode !== null;
  els.canvasStage.classList.toggle('eyedropper-mode', active);
  els.eyedropperBtn.classList.toggle('active', state.eyedropperMode === 'primary');
  els.addColorBtn.textContent = state.eyedropperMode === 'extra' ? 'Klik Gambar...' : '+ Tambah';

  if (!active) {
    els.loupe.classList.add('hidden');
  } else {
    showToast(
      state.eyedropperMode === 'extra'
        ? 'Klik area bercak/bayangan pada gambar untuk menambah warna target'
        : 'Klik warna background pada gambar untuk memilih warna'
    );
  }
}

function setBrushMode(mode) {
  if (!state.hasImage && mode !== null) {
    showToast('Muat gambar terlebih dahulu untuk memakai kuas manual.');
    return;
  }
  if (mode !== null && state.eyedropperMode) {
    setEyedropperMode(null);
  }

  state.brushMode = state.brushMode === mode ? null : mode;
  const active = state.brushMode !== null;
  els.canvasStage.classList.toggle('brush-mode', active);
  els.brushEraseBtn.classList.toggle('active', state.brushMode === 'erase');
  els.brushRestoreBtn.classList.toggle('active', state.brushMode === 'restore');
  if (!active) {
    els.brushCursor.classList.add('hidden');
  } else {
    showToast(
      state.brushMode === 'erase'
        ? 'Mode Kuas Hapus aktif: sapukan ke bercak yang ingin dihapus'
        : 'Mode Kuas Pulihkan aktif: sapukan ke objek yang ingin dikembalikan'
    );
  }
}

function updateBrushButtonsState() {
  const hasHistory = state.brushUndoStack.length > 0;
  els.undoBrushBtn.disabled = !hasHistory;
  els.clearBrushBtn.disabled = !hasHistory;
}

function syncManualPreviewFromFull() {
  if (!state.hasImage) return;
  manualPreviewCtx.clearRect(0, 0, manualPreviewCanvas.width, manualPreviewCanvas.height);
  manualPreviewCtx.drawImage(
    manualFullCanvas,
    0,
    0,
    manualPreviewCanvas.width,
    manualPreviewCanvas.height
  );
}

function pushBrushUndoSnapshot() {
  const snapshot = manualFullCtx.getImageData(
    0,
    0,
    manualFullCanvas.width,
    manualFullCanvas.height
  );
  state.brushUndoStack.push(snapshot);
  if (state.brushUndoStack.length > 15) state.brushUndoStack.shift();
  updateBrushButtonsState();
}

function undoBrush() {
  if (state.brushUndoStack.length === 0) return;
  const prev = state.brushUndoStack.pop();
  manualFullCtx.putImageData(prev, 0, 0);
  syncManualPreviewFromFull();
  updateBrushButtonsState();
  scheduleRender();
}

function clearBrushEdits() {
  if (!state.hasImage) return;
  manualFullCtx.clearRect(0, 0, manualFullCanvas.width, manualFullCanvas.height);
  manualPreviewCtx.clearRect(0, 0, manualPreviewCanvas.width, manualPreviewCanvas.height);
  state.brushUndoStack = [];
  updateBrushButtonsState();
  scheduleRender();
}

function loadSourceCanvas(sourceCanvas, fileName = 'image', autoPickColor = true) {
  const fullW = sourceCanvas.width;
  const fullH = sourceCanvas.height;

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = fullW;
  fullCanvas.height = fullH;
  const fCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
  fCtx.drawImage(sourceCanvas, 0, 0);
  state.fullImageData = fCtx.getImageData(0, 0, fullW, fullH);
  state.fullWidth = fullW;
  state.fullHeight = fullH;

  const maxPreviewDim = 1100;
  const scale = Math.min(1, maxPreviewDim / Math.max(fullW, fullH));
  const prevW = Math.max(1, Math.round(fullW * scale));
  const prevH = Math.max(1, Math.round(fullH * scale));

  state.previewScale = scale;
  els.outputCanvas.width = prevW;
  els.outputCanvas.height = prevH;
  els.originalCanvas.width = prevW;
  els.originalCanvas.height = prevH;

  manualFullCanvas.width = fullW;
  manualFullCanvas.height = fullH;
  manualPreviewCanvas.width = prevW;
  manualPreviewCanvas.height = prevH;
  state.brushUndoStack = [];
  updateBrushButtonsState();

  originalCtx.clearRect(0, 0, prevW, prevH);
  originalCtx.drawImage(sourceCanvas, 0, 0, prevW, prevH);
  state.previewImageData = originalCtx.getImageData(0, 0, prevW, prevH);

  state.hasImage = true;
  state.fileName = fileName.replace(/\.[^.]+$/, '') || 'transparent-image';
  els.dropOverlay.classList.add('hidden');
  els.copyBtn.disabled = false;
  els.downloadBtn.disabled = false;

  if (autoPickColor) {
    state.primaryColor = detectBackgroundColor(state.previewImageData);
    state.extraColors = [];
    syncControlsFromState();
  }

  els.statusDimensions.textContent =
    scale < 1
      ? `${fullW} × ${fullH} px (Preview: ${prevW} × ${prevH})`
      : `${fullW} × ${fullH} px`;

  fitCanvasToStage();
  updateViewModeUI();
  scheduleRender();
}

function loadImageFromFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    showToast('Pilih file gambar (PNG, JPG, WebP, SVG).');
    return;
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const temp = document.createElement('canvas');
    temp.width = img.naturalWidth || img.width;
    temp.height = img.naturalHeight || img.height;
    temp.getContext('2d').drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    loadSourceCanvas(temp, file.name, true);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showToast('Gagal memuat gambar.');
  };
  img.src = url;
}

function loadSampleImage(type) {
  const w = 760;
  const h = 540;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');

  if (type === 'greenscreen' || type === 'bluescreen') {
    const isBlue = type === 'bluescreen';
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.42, 40, w * 0.5, h * 0.5, w * 0.7);
    if (isBlue) {
      grad.addColorStop(0, '#1462dd');
      grad.addColorStop(0.65, '#0b47b0');
      grad.addColorStop(1, '#072f7a');
    } else {
      grad.addColorStop(0, '#16cc52');
      grad.addColorStop(0.65, '#00a83e');
      grad.addColorStop(1, '#06752b');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 14 - 7;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
    ctx.putImageData(imgData, 0, 0);

    ctx.fillStyle = '#1f2937';
    ctx.beginPath();
    ctx.ellipse(w / 2, h + 20, 175, 195, 0, Math.PI, 0);
    ctx.fill();

    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.moveTo(w / 2 - 48, 365);
    ctx.lineTo(w / 2, 430);
    ctx.lineTo(w / 2 + 48, 365);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#f1c29b';
    ctx.fillRect(w / 2 - 28, 315, 56, 65);
    ctx.beginPath();
    ctx.ellipse(w / 2, 235, 76, 94, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#291d18';
    ctx.beginPath();
    ctx.ellipse(w / 2, 185, 84, 72, 0, Math.PI, 0);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(w / 2 - 66, 200, 26, 0, Math.PI * 2);
    ctx.arc(w / 2 + 66, 200, 26, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 6;
    ctx.strokeRect(w / 2 - 58, 214, 48, 32);
    ctx.strokeRect(w / 2 + 10, 214, 48, 32);
    ctx.beginPath();
    ctx.moveTo(w / 2 - 10, 228);
    ctx.lineTo(w / 2 + 10, 228);
    ctx.stroke();

    ctx.strokeStyle = '#9a4f3f';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(w / 2, 272, 22, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(w / 2 + 125, 165, 130, 56, 12);
    ctx.fill();
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 17px Inter, sans-serif';
    ctx.fillText('LIVE STUDIO', w / 2 + 140, 199);

    Object.assign(state, PRESETS.greenscreen);
    state.primaryColor = isBlue ? '#0b47b0' : '#00a83e';
    state.extraColors = [];
    syncControlsFromState();
    loadSourceCanvas(c, isBlue ? 'sample-bluescreen' : 'sample-greenscreen', false);
  } else {
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, '#f1f2ec');
    grad.addColorStop(1, '#e2e5db');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#d5d8ce';
    for (let i = 0; i < 160; i++) {
      const rx = (i * 97) % w;
      const ry = (i * 53) % h;
      ctx.fillRect(rx, ry, 2, 2);
    }

    ctx.fillStyle = '#e11d48';
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 135, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 78, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 42px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PNG', w / 2, h / 2 + 2);

    Object.assign(state, PRESETS.solid);
    state.primaryColor = '#f4f5f0';
    state.extraColors = [];
    syncControlsFromState();
    loadSourceCanvas(c, 'sample-noisy-white', false);
  }
}

function scheduleRender() {
  if (!state.hasImage || state.renderScheduled) return;
  state.renderScheduled = true;
  requestAnimationFrame(() => {
    state.renderScheduled = false;
    renderPreview();
  });
}

async function renderPreview() {
  if (!state.previewImageData) return;

  const manualData =
    state.brushUndoStack.length > 0
      ? manualPreviewCtx.getImageData(
          0,
          0,
          manualPreviewCanvas.width,
          manualPreviewCanvas.height
        ).data
      : null;

  const reqTicket = state.latestWorkerReqId + 1;
  const { imageData, elapsed } = await runProcessingAsync(
    state.previewImageData,
    getCurrentOptions(),
    manualData
  );

  // Drop stale out-of-order renders
  if (worker && reqTicket < state.latestWorkerReqId) return;

  if (state.exportBgMode === 'solid') {
    const comp = document.createElement('canvas');
    comp.width = imageData.width;
    comp.height = imageData.height;
    comp.getContext('2d').putImageData(imageData, 0, 0);

    outputCtx.fillStyle = state.exportBgColor;
    outputCtx.fillRect(0, 0, els.outputCanvas.width, els.outputCanvas.height);
    outputCtx.drawImage(comp, 0, 0);
  } else {
    outputCtx.putImageData(imageData, 0, 0);
  }

  els.statusTiming.textContent = `Proses: ${elapsed} ms`;
}

function updateTransform() {
  els.canvasTransform.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  const pct = Math.round(state.zoom * 100);
  els.zoomResetBtn.textContent = `${pct}%`;
  updateSplitOverlayPosition();
}

function fitCanvasToStage() {
  if (!state.hasImage) return;
  const stageRect = els.canvasStage.getBoundingClientRect();
  const cw = els.outputCanvas.width;
  const ch = els.outputCanvas.height;
  const pad = 44;
  const scaleX = (stageRect.width - pad) / cw;
  const scaleY = (stageRect.height - pad) / ch;
  state.fitZoom = Math.max(0.1, Math.min(2.5, Math.min(scaleX, scaleY)));
  state.zoom = state.fitZoom;
  state.panX = 0;
  state.panY = 0;
  updateTransform();
}

function updateViewModeUI() {
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.viewMode);
  });

  if (state.viewMode === 'original') {
    els.originalCanvas.style.opacity = '1';
    els.originalCanvas.style.clipPath = 'none';
    els.splitDivider.classList.add('hidden');
  } else if (state.viewMode === 'split' && state.hasImage) {
    els.originalCanvas.style.opacity = '1';
    els.splitDivider.classList.remove('hidden');
    updateSplitOverlayPosition();
  } else {
    els.originalCanvas.style.opacity = '0';
    els.originalCanvas.style.clipPath = 'none';
    els.splitDivider.classList.add('hidden');
  }
}

function updateSplitOverlayPosition() {
  if (state.viewMode !== 'split' || !state.hasImage) return;
  const stageRect = els.canvasStage.getBoundingClientRect();
  const dividerX = stageRect.width * state.splitRatio;
  els.splitDivider.style.left = `${dividerX}px`;

  const canvasRect = els.outputCanvas.getBoundingClientRect();
  const localRatio = Math.max(
    0,
    Math.min(1, (stageRect.left + dividerX - canvasRect.left) / Math.max(1, canvasRect.width))
  );
  const rightCut = ((1 - localRatio) * 100).toFixed(2);
  els.originalCanvas.style.clipPath = `inset(0 ${rightCut}% 0 0)`;
}

function getCanvasCoords(clientX, clientY, targetWidth, targetHeight) {
  const rect = els.outputCanvas.getBoundingClientRect();
  if (
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  ) {
    return null;
  }
  const x = Math.max(
    0,
    Math.min(targetWidth - 1, ((clientX - rect.left) / rect.width) * targetWidth)
  );
  const y = Math.max(
    0,
    Math.min(targetHeight - 1, ((clientY - rect.top) / rect.height) * targetHeight)
  );
  return { x, y };
}

function sampleOriginalPixelAtClient(clientX, clientY) {
  if (!state.hasImage) return null;
  const coords = getCanvasCoords(
    clientX,
    clientY,
    els.originalCanvas.width,
    els.originalCanvas.height
  );
  if (!coords) return null;

  const px = Math.floor(coords.x);
  const py = Math.floor(coords.y);
  const idx = (py * state.previewImageData.width + px) * 4;
  const d = state.previewImageData.data;
  const hex = rgbToHex(d[idx], d[idx + 1], d[idx + 2]);

  loupeCtx.fillStyle = '#0d1117';
  loupeCtx.fillRect(0, 0, 108, 108);
  loupeCtx.save();
  loupeCtx.scale(108 / 11, 108 / 11);
  loupeCtx.drawImage(els.originalCanvas, 5 - px, 5 - py);
  loupeCtx.restore();

  els.loupeInfo.textContent = hex.toUpperCase();
  els.loupe.style.left = `${clientX}px`;
  els.loupe.style.top = `${clientY}px`;
  els.loupe.classList.remove('hidden');

  return hex;
}

function paintBrushSegment(fromPt, toPt) {
  const color = state.brushMode === 'erase' ? '#ff0000' : '#00ff00';
  const radiusFull = (state.brushSize / state.previewScale) * 0.5;

  manualFullCtx.save();
  manualFullCtx.strokeStyle = color;
  manualFullCtx.fillStyle = color;
  manualFullCtx.lineWidth = radiusFull * 2;
  manualFullCtx.lineCap = 'round';
  manualFullCtx.lineJoin = 'round';
  manualFullCtx.shadowColor = color;
  manualFullCtx.shadowBlur = Math.max(2, radiusFull * 0.25);

  manualFullCtx.beginPath();
  manualFullCtx.moveTo(fromPt.x, fromPt.y);
  manualFullCtx.lineTo(toPt.x, toPt.y);
  manualFullCtx.stroke();
  manualFullCtx.restore();

  syncManualPreviewFromFull();
  scheduleRender();
}

async function renderFullResolutionCanvas() {
  const manualData =
    state.brushUndoStack.length > 0
      ? manualFullCtx.getImageData(0, 0, state.fullWidth, state.fullHeight).data
      : null;

  const { imageData } = await runProcessingAsync(
    state.fullImageData,
    getCurrentOptions(),
    manualData
  );

  const bounds = state.autoTrim
    ? findOpaqueBounds(imageData)
    : { x: 0, y: 0, width: state.fullWidth, height: state.fullHeight, empty: false };

  const fullOut = document.createElement('canvas');
  fullOut.width = state.fullWidth;
  fullOut.height = state.fullHeight;
  fullOut.getContext('2d').putImageData(imageData, 0, 0);

  const finalW = bounds.empty ? state.fullWidth : bounds.width;
  const finalH = bounds.empty ? state.fullHeight : bounds.height;
  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = finalW;
  finalCanvas.height = finalH;
  const fCtx = finalCanvas.getContext('2d');

  if (state.exportBgMode === 'solid') {
    fCtx.fillStyle = state.exportBgColor;
    fCtx.fillRect(0, 0, finalW, finalH);
  }

  fCtx.drawImage(
    fullOut,
    bounds.x,
    bounds.y,
    finalW,
    finalH,
    0,
    0,
    finalW,
    finalH
  );
  return finalCanvas;
}

async function downloadPng() {
  if (!state.hasImage) return;
  els.downloadBtn.disabled = true;
  try {
    const exportCanvas = await renderFullResolutionCanvas();
    const blob = await new Promise((resolve) => exportCanvas.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.fileName}-transparent.png`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`PNG (${exportCanvas.width}×${exportCanvas.height}) berhasil diunduh!`);
  } finally {
    els.downloadBtn.disabled = false;
  }
}

async function copyPngToClipboard() {
  if (!state.hasImage) return;
  els.copyBtn.disabled = true;
  try {
    const exportCanvas = await renderFullResolutionCanvas();
    const blob = await new Promise((resolve) => exportCanvas.toBlob(resolve, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('Gambar berhasil disalin ke clipboard!');
  } catch {
    showToast('Clipboard gambar tidak didukung di browser ini — gunakan Download PNG.');
  } finally {
    els.copyBtn.disabled = false;
  }
}

function bindRangeAndNumber(rangeEl, numEl, key, min, max) {
  const update = (val) => {
    const num = Math.max(min, Math.min(max, Number(val) || 0));
    state[key] = num;
    rangeEl.value = num;
    numEl.value = num;
    scheduleRender();
  };
  rangeEl.addEventListener('input', (e) => update(e.target.value));
  numEl.addEventListener('input', (e) => update(e.target.value));
}

function initEventListeners() {
  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) loadImageFromFile(e.target.files[0]);
    e.target.value = '';
  });
  els.emptyUploadBtn.addEventListener('click', () => els.fileInput.click());
  els.emptySampleBtn.addEventListener('click', () => loadSampleImage('greenscreen'));

  document.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.addEventListener('click', () => loadSampleImage(btn.dataset.sample));
  });

  ['dragenter', 'dragover'].forEach((ev) => {
    els.canvasStage.addEventListener(ev, (e) => {
      e.preventDefault();
      els.canvasStage.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    els.canvasStage.addEventListener(ev, (e) => {
      e.preventDefault();
      els.canvasStage.classList.remove('drag-over');
    });
  });
  els.canvasStage.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) loadImageFromFile(file);
  });

  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) loadImageFromFile(file);
        break;
      }
    }
  });

  els.downloadBtn.addEventListener('click', downloadPng);
  els.copyBtn.addEventListener('click', copyPngToClipboard);

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.view;
      updateViewModeUI();
    });
  });

  document.querySelectorAll('.bg-swatch[data-bg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.bg-swatch').forEach((s) => s.classList.remove('active'));
      btn.classList.add('active');
      const bg = btn.dataset.bg;
      els.canvasStage.classList.remove('bg-checker-dark', 'bg-checker-light');
      els.canvasStage.style.backgroundColor = '';
      if (bg === 'checker-dark' || bg === 'checker-light') {
        els.canvasStage.classList.add(`bg-${bg}`);
      } else {
        els.canvasStage.style.backgroundColor = bg;
      }
    });
  });

  els.customPreviewBg.addEventListener('input', (e) => {
    document.querySelectorAll('.bg-swatch').forEach((s) => s.classList.remove('active'));
    e.target.closest('.bg-swatch').classList.add('active');
    els.canvasStage.classList.remove('bg-checker-dark', 'bg-checker-light');
    els.canvasStage.style.backgroundColor = e.target.value;
  });

  els.zoomInBtn.addEventListener('click', () => {
    state.zoom = Math.min(8, state.zoom * 1.25);
    updateTransform();
  });
  els.zoomOutBtn.addEventListener('click', () => {
    state.zoom = Math.max(0.1, state.zoom / 1.25);
    updateTransform();
  });
  els.zoomResetBtn.addEventListener('click', fitCanvasToStage);

  els.canvasStage.addEventListener(
    'wheel',
    (e) => {
      if (!state.hasImage) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      state.zoom = Math.max(0.1, Math.min(8, state.zoom * factor));
      updateTransform();
    },
    { passive: false }
  );

  // Unified Pointer Events (Mouse + Touch)
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  let isPainting = false;
  let lastBrushPt = null;
  let isDraggingSplit = false;

  els.splitDivider.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    isDraggingSplit = true;
    els.splitDivider.setPointerCapture?.(e.pointerId);
  });

  els.canvasStage.addEventListener('pointerdown', (e) => {
    if (!state.hasImage) return;
    if (e.target.closest('.split-divider')) return;

    if (state.eyedropperMode) {
      const picked = sampleOriginalPixelAtClient(e.clientX, e.clientY);
      if (picked) {
        if (state.eyedropperMode === 'primary') {
          state.primaryColor = picked;
          els.primaryColorInput.value = picked;
          els.hexColorInput.value = picked.toUpperCase();
        } else if (state.eyedropperMode === 'extra') {
          if (!state.extraColors.includes(picked) && picked !== state.primaryColor) {
            state.extraColors.push(picked);
            renderExtraColorChips();
          }
        }
        setEyedropperMode(null);
        scheduleRender();
      }
      return;
    }

    if (state.brushMode) {
      const pt = getCanvasCoords(e.clientX, e.clientY, state.fullWidth, state.fullHeight);
      if (!pt) return;
      pushBrushUndoSnapshot();
      isPainting = true;
      lastBrushPt = pt;
      paintBrushSegment(pt, pt);
      return;
    }

    isPanning = true;
    panStartX = e.clientX - state.panX;
    panStartY = e.clientY - state.panY;
  });

  window.addEventListener('pointermove', (e) => {
    if (isDraggingSplit) {
      const rect = els.canvasStage.getBoundingClientRect();
      state.splitRatio = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
      updateSplitOverlayPosition();
      return;
    }

    if (state.eyedropperMode && state.hasImage) {
      const hex = sampleOriginalPixelAtClient(e.clientX, e.clientY);
      if (!hex) els.loupe.classList.add('hidden');
      return;
    }

    if (state.brushMode && state.hasImage) {
      const rect = els.outputCanvas.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (inside) {
        const displayDia = Math.max(6, state.brushSize * state.zoom);
        els.brushCursor.style.width = `${displayDia}px`;
        els.brushCursor.style.height = `${displayDia}px`;
        els.brushCursor.style.left = `${e.clientX}px`;
        els.brushCursor.style.top = `${e.clientY}px`;
        els.brushCursor.classList.remove('hidden');
      } else {
        els.brushCursor.classList.add('hidden');
      }

      if (isPainting) {
        const pt = getCanvasCoords(e.clientX, e.clientY, state.fullWidth, state.fullHeight);
        if (pt && lastBrushPt) {
          paintBrushSegment(lastBrushPt, pt);
          lastBrushPt = pt;
        }
      }
      return;
    }

    if (isPanning) {
      state.panX = e.clientX - panStartX;
      state.panY = e.clientY - panStartY;
      updateTransform();
    }
  });

  window.addEventListener('pointerup', () => {
    isPanning = false;
    isPainting = false;
    lastBrushPt = null;
    isDraggingSplit = false;
  });

  // Color controls
  els.primaryColorInput.addEventListener('input', (e) => {
    state.primaryColor = e.target.value.toLowerCase();
    els.hexColorInput.value = state.primaryColor.toUpperCase();
    scheduleRender();
  });

  els.hexColorInput.addEventListener('change', (e) => {
    const valid = normalizeHex(e.target.value);
    if (valid) {
      state.primaryColor = valid;
      els.primaryColorInput.value = valid;
      els.hexColorInput.value = valid.toUpperCase();
      scheduleRender();
    } else {
      els.hexColorInput.value = state.primaryColor.toUpperCase();
    }
  });

  document.querySelectorAll('.color-dot[data-color]').forEach((dot) => {
    dot.addEventListener('click', () => {
      state.primaryColor = dot.dataset.color.toLowerCase();
      els.primaryColorInput.value = state.primaryColor;
      els.hexColorInput.value = state.primaryColor.toUpperCase();
      scheduleRender();
    });
  });

  els.eyedropperBtn.addEventListener('click', () => setEyedropperMode('primary'));
  els.addColorBtn.addEventListener('click', () => setEyedropperMode('extra'));

  els.autoDetectBtn.addEventListener('click', () => {
    if (!state.hasImage) return;
    const detected = detectBackgroundColor(state.previewImageData);
    state.primaryColor = detected;
    els.primaryColorInput.value = detected;
    els.hexColorInput.value = detected.toUpperCase();
    scheduleRender();
    showToast(`Warna sudut terdeteksi: ${detected.toUpperCase()}`);
  });

  // Sliders
  bindRangeAndNumber(els.similarityRange, els.similarityNumber, 'similarity', 0, 100);
  bindRangeAndNumber(els.smoothnessRange, els.smoothnessNumber, 'smoothness', 0, 100);
  bindRangeAndNumber(els.despeckleRange, els.despeckleNumber, 'despeckle', 0, 100);
  bindRangeAndNumber(els.chokeRange, els.chokeNumber, 'choke', -5, 5);
  bindRangeAndNumber(els.despillRange, els.despillNumber, 'despill', 0, 100);

  // Brush controls
  els.brushEraseBtn.addEventListener('click', () => setBrushMode('erase'));
  els.brushRestoreBtn.addEventListener('click', () => setBrushMode('restore'));
  els.brushSizeRange.addEventListener('input', (e) => {
    state.brushSize = Number(e.target.value) || 24;
    els.brushSizeLabel.textContent = `${state.brushSize} px`;
  });
  els.undoBrushBtn.addEventListener('click', undoBrush);
  els.clearBrushBtn.addEventListener('click', clearBrushEdits);

  // Advanced & Export controls
  els.matchModeSelect.addEventListener('change', (e) => {
    state.matchMode = e.target.value;
    scheduleRender();
  });
  els.scopeSelect.addEventListener('change', (e) => {
    state.scope = e.target.value;
    scheduleRender();
  });
  els.autoTrimCheck.addEventListener('change', (e) => {
    state.autoTrim = e.target.checked;
  });
  els.exportBgSelect.addEventListener('change', (e) => {
    state.exportBgMode = e.target.value;
    els.exportBgColor.classList.toggle('hidden', state.exportBgMode !== 'solid');
    scheduleRender();
  });
  els.exportBgColor.addEventListener('input', (e) => {
    state.exportBgColor = e.target.value;
    scheduleRender();
  });

  // Presets & Reset
  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      Object.assign(state, preset);
      syncControlsFromState();
      scheduleRender();
      showToast(`Preset "${btn.textContent}" diterapkan`);
    });
  });

  els.resetBtn.addEventListener('click', () => {
    Object.assign(state, structuredClone(DEFAULT_OPTIONS));
    clearBrushEdits();
    syncControlsFromState();
    scheduleRender();
    showToast('Pengaturan dikembalikan ke default');
  });

  window.addEventListener('resize', () => {
    if (state.hasImage) updateSplitOverlayPosition();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.eyedropperMode) setEyedropperMode(null);
      if (state.brushMode) setBrushMode(null);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && state.brushUndoStack.length > 0) {
      e.preventDefault();
      undoBrush();
    }
  });
}

initEventListeners();
syncControlsFromState();
