/**
 * Chroma Key & Background Removal Engine
 * Pure Uint8ClampedArray / Float32Array pixel processing for fast real-time preview
 * and full-resolution transparent PNG export.
 */

export function hexToRgb(hex) {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16) || 0,
      g: parseInt(clean[1] + clean[1], 16) || 0,
      b: parseInt(clean[2] + clean[2], 16) || 0,
    };
  }
  const num = parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(num)) return { r: 0, g: 177, b: 64 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHex(r, g, b) {
  const toHex = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToYCbCr(r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return [y, cb, cr];
}

function computeColorDistance(r, g, b, target, mode) {
  if (mode === 'rgb') {
    const dr = r - target.r;
    const dg = g - target.g;
    const db = b - target.b;
    return Math.sqrt(dr * dr + dg * dg + db * db) / 441.6729559;
  }

  if (mode === 'chroma') {
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

    const dcb = cb - target.cb;
    const dcr = cr - target.cr;
    const dy = y - target.y;

    const chromaMag = Math.hypot(target.cb - 128, target.cr - 128);
    const pxChromaMag = Math.hypot(cb - 128, cr - 128);
    const chromaDist = Math.hypot(dcb, dcr);

    if (chromaMag >= 22) {
      const combined = Math.hypot(chromaDist, dy * 0.14);
      const neutralPenalty = pxChromaMag < 14 ? ((14 - pxChromaMag) / 14) * 0.22 : 0;
      return Math.min(1, combined / 135 + neutralPenalty);
    }

    const combined = Math.hypot(chromaDist, dy * 0.55);
    return Math.min(1, combined / 160);
  }

  // 'perceptual' (Redmean)
  const rMean = (r + target.r) * 0.5;
  const dr = r - target.r;
  const dg = g - target.g;
  const db = b - target.b;
  const dist = Math.sqrt(
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db
  );
  return Math.min(1, dist / 765);
}

function singleBoxBlurPass(mask, width, height, radius) {
  const r = Math.max(1, Math.round(radius));
  const temp = new Float32Array(width * height);
  const out = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(r, width - 1); x++) {
      sum += mask[rowOffset + x];
      count++;
    }
    for (let x = 0; x < width; x++) {
      out[rowOffset + x] = sum / count;
      const addIdx = x + r + 1;
      const remIdx = x - r;
      if (addIdx < width) {
        sum += mask[rowOffset + addIdx];
        count++;
      }
      if (remIdx >= 0) {
        sum -= mask[rowOffset + remIdx];
        count--;
      }
    }
  }

  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(r, height - 1); y++) {
      sum += out[y * width + x];
      count++;
    }
    for (let y = 0; y < height; y++) {
      temp[y * width + x] = sum / count;
      const addY = y + r + 1;
      const remY = y - r;
      if (addY < height) {
        sum += out[addY * width + x];
        count++;
      }
      if (remY >= 0) {
        sum -= out[remY * width + x];
        count--;
      }
    }
  }

  return temp;
}

/**
 * Multi-pass separable blur approximating Gaussian falloff for silky edges.
 */
function blurAlphaMask(mask, width, height, radius, passes = 2) {
  if (radius <= 0) return mask;
  let current = mask;
  for (let p = 0; p < passes; p++) {
    current = singleBoxBlurPass(current, width, height, radius);
  }
  return current;
}

function chokeAlphaMask(mask, width, height, chokeAmount) {
  const steps = Math.min(8, Math.round(Math.abs(chokeAmount)));
  if (steps === 0) return mask;

  const isErode = chokeAmount > 0;
  let current = new Float32Array(mask);
  let next = new Float32Array(width * height);

  for (let s = 0; s < steps; s++) {
    for (let y = 0; y < height; y++) {
      const y0 = Math.max(0, y - 1);
      const y1 = Math.min(height - 1, y + 1);
      for (let x = 0; x < width; x++) {
        const x0 = Math.max(0, x - 1);
        const x1 = Math.min(width - 1, x + 1);
        let extremum = isErode ? 1 : 0;

        for (let ny = y0; ny <= y1; ny++) {
          const row = ny * width;
          for (let nx = x0; nx <= x1; nx++) {
            const val = current[row + nx];
            if (isErode) {
              if (val < extremum) extremum = val;
            } else {
              if (val > extremum) extremum = val;
            }
          }
        }
        next[y * width + x] = extremum;
      }
    }
    const swap = current;
    current = next;
    next = swap;
  }

  return current;
}

function despeckleAlphaMask(mask, width, height, strength) {
  if (strength <= 0) return mask;

  const total = width * height;
  const out = new Float32Array(mask);

  const neighborMinRatio = 0.25 + (strength / 100) * 0.2;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const val = mask[idx];
      let fgNeighbors = 0;
      let bgNeighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nv = mask[nRow + x + dx];
          if (nv > 0.5) fgNeighbors++;
          else if (nv < 0.2) bgNeighbors++;
        }
      }
      if (val > 0.05 && fgNeighbors <= (strength >= 40 ? 2 : 1) && bgNeighbors >= 5) {
        out[idx] = 0;
      } else if (val < 0.5 && fgNeighbors >= 7 && strength >= 20) {
        out[idx] = 1;
      } else if (val > 0 && val < neighborMinRatio && fgNeighbors <= 2) {
        out[idx] = 0;
      }
    }
  }

  const scaleFactor = Math.max(0.25, Math.sqrt(total) / 500);
  const ratio = Math.pow(strength / 100, 1.8);
  const maxIslandPixels = Math.min(
    Math.floor(total * 0.03),
    Math.max(1, Math.round((3 + ratio * 380) * scaleFactor))
  );
  const maxHolePixels = Math.min(
    Math.floor(total * 0.015),
    Math.max(1, Math.round((2 + Math.pow(strength / 100, 1.6) * 120) * scaleFactor))
  );

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  for (let i = 0; i < total; i++) {
    if (visited[i] || out[i] <= 0.15) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    let touchesEdge = false;

    while (head < tail) {
      const curr = queue[head++];
      const cx = curr % width;
      const cy = (curr - cx) / width;

      if (cx === 0 || cx === width - 1 || cy === 0 || cy === height - 1) {
        touchesEdge = true;
      }

      if (cx > 0) {
        const n = curr - 1;
        if (!visited[n] && out[n] > 0.15) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (cx < width - 1) {
        const n = curr + 1;
        if (!visited[n] && out[n] > 0.15) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (cy > 0) {
        const n = curr - width;
        if (!visited[n] && out[n] > 0.15) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (cy < height - 1) {
        const n = curr + width;
        if (!visited[n] && out[n] > 0.15) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    if (tail <= maxIslandPixels && (!touchesEdge || tail <= 12)) {
      for (let k = 0; k < tail; k++) {
        out[queue[k]] = 0;
      }
    }
  }

  if (strength >= 15) {
    visited.fill(0);
    for (let i = 0; i < total; i++) {
      if (visited[i] || out[i] > 0.15) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      visited[i] = 1;
      let touchesEdge = false;

      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % width;
        const cy = (curr - cx) / width;
        if (cx === 0 || cx === width - 1 || cy === 0 || cy === height - 1) {
          touchesEdge = true;
        }

        if (cx > 0) {
          const n = curr - 1;
          if (!visited[n] && out[n] <= 0.15) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cx < width - 1) {
          const n = curr + 1;
          if (!visited[n] && out[n] <= 0.15) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy > 0) {
          const n = curr - width;
          if (!visited[n] && out[n] <= 0.15) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy < height - 1) {
          const n = curr + width;
          if (!visited[n] && out[n] <= 0.15) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      if (!touchesEdge && tail <= maxHolePixels) {
        for (let k = 0; k < tail; k++) {
          out[queue[k]] = 1;
        }
      }
    }
  }

  return out;
}

function restrictToOuterFloodFill(alphaMask, width, height) {
  const total = width * height;
  const reachable = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryPush = (idx) => {
    if (!reachable[idx] && alphaMask[idx] < 0.99) {
      reachable[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    tryPush(x);
    tryPush((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    tryPush(y * width);
    tryPush(y * width + (width - 1));
  }

  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % width;
    const cy = (curr - cx) / width;

    if (cx > 0) tryPush(curr - 1);
    if (cx < width - 1) tryPush(curr + 1);
    if (cy > 0) tryPush(curr - width);
    if (cy < height - 1) tryPush(curr + width);
  }

  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    out[i] = reachable[i] ? alphaMask[i] : 1;
  }
  return out;
}

function applySpillSuppression(r, g, b, target, spillAmount, alpha) {
  if (spillAmount <= 0) return [r, g, b];

  const strength = spillAmount / 100;
  const maxKey = Math.max(target.r, target.g, target.b);
  const minKey = Math.min(target.r, target.g, target.b);
  if (maxKey - minKey < 25) return [r, g, b];

  let nr = r;
  let ng = g;
  let nb = b;

  const edgeBoost = alpha < 0.98 ? 1.0 : 0.45 * strength;
  const factor = Math.min(1, strength * (alpha < 0.98 ? 1.0 : 0.65));

  if (target.g >= target.r && target.g >= target.b) {
    const limit = (r + b) * 0.52;
    if (g > limit) {
      const excess = (g - limit) * factor;
      ng = g - excess;
      nr = Math.min(255, r + excess * 0.15 * edgeBoost);
      nb = Math.min(255, b + excess * 0.15 * edgeBoost);
    }
  } else if (target.b >= target.r && target.b >= target.g) {
    const limit = (r + g) * 0.52;
    if (b > limit) {
      const excess = (b - limit) * factor;
      nb = b - excess;
      nr = Math.min(255, r + excess * 0.15 * edgeBoost);
      ng = Math.min(255, g + excess * 0.15 * edgeBoost);
    }
  } else if (target.r >= target.g && target.r >= target.b) {
    const limit = (g + b) * 0.52;
    if (r > limit) {
      const excess = (r - limit) * factor;
      nr = r - excess;
      ng = Math.min(255, g + excess * 0.15 * edgeBoost);
      nb = Math.min(255, b + excess * 0.15 * edgeBoost);
    }
  }

  return [nr, ng, nb];
}

/**
 * Main Chroma Key / Background Removal pipeline.
 * Supports optional manualBrushData (RGBA where Red > Green forces erase, Green > Red forces restore).
 */
export function processChromaKey(sourceImageData, options, manualBrushData = null) {
  const { width, height, data } = sourceImageData;
  const total = width * height;
  const {
    colors = ['#00b140'],
    similarity = 25,
    smoothness = 20,
    despeckle = 35,
    choke = 0,
    despill = 45,
    matchMode = 'chroma',
    scope = 'global',
  } = options;

  const targets = (colors.length ? colors : ['#00b140']).map((hex) => {
    const { r, g, b } = hexToRgb(hex);
    const [y, cb, cr] = rgbToYCbCr(r, g, b);
    return { r, g, b, y, cb, cr };
  });

  const simNorm = Math.max(0, Math.min(100, similarity)) / 100;
  const rampWidth = (Math.max(0, Math.min(100, smoothness)) / 100) * 0.28;
  const lowThresh = simNorm;
  const highThresh = Math.min(1.2, simNorm + rampWidth);

  let alphaMask = new Float32Array(total);
  const nearestTargetIdx = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const origAlpha = data[p + 3] / 255;
    if (origAlpha === 0) {
      alphaMask[i] = 0;
      continue;
    }

    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];

    let minDist = 2;
    let bestIdx = 0;
    for (let t = 0; t < targets.length; t++) {
      const d = computeColorDistance(r, g, b, targets[t], matchMode);
      if (d < minDist) {
        minDist = d;
        bestIdx = t;
      }
    }
    nearestTargetIdx[i] = bestIdx;

    let a;
    if (minDist <= lowThresh) {
      a = 0;
    } else if (rampWidth > 0.0001 && minDist < highThresh) {
      const t = (minDist - lowThresh) / (highThresh - lowThresh);
      a = t * t * (3 - 2 * t);
    } else {
      a = 1;
    }

    alphaMask[i] = a * origAlpha;
  }

  if (scope === 'outer') {
    alphaMask = restrictToOuterFloodFill(alphaMask, width, height);
  }

  if (despeckle > 0) {
    alphaMask = despeckleAlphaMask(alphaMask, width, height, despeckle);
  }

  if (choke !== 0) {
    alphaMask = chokeAlphaMask(alphaMask, width, height, choke);
  }

  if (smoothness > 0) {
    const blurRadius = Math.max(1, Math.round((smoothness / 100) * 2.5));
    const passes = smoothness > 15 ? 2 : 1;
    const blurred = blurAlphaMask(alphaMask, width, height, blurRadius, passes);
    const blend = Math.min(0.95, 0.25 + (smoothness / 100) * 0.7);

    for (let i = 0; i < total; i++) {
      const a = alphaMask[i];
      const ba = blurred[i];
      if (Math.abs(a - ba) > 0.01) {
        const mixed = a * (1 - blend) + ba * blend;
        alphaMask[i] = mixed < 0.02 ? 0 : mixed > 0.98 ? 1 : mixed;
      }
    }
  }

  const outData = new Uint8ClampedArray(total * 4);
  const primaryTarget = targets[0];

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    let a = alphaMask[i];
    let forcedRestore = false;

    // Apply optional manual brush override (Red = erase, Green = restore)
    if (manualBrushData) {
      const mAlpha = manualBrushData[p + 3] / 255;
      if (mAlpha > 0.02) {
        const mr = manualBrushData[p];
        const mg = manualBrushData[p + 1];
        if (mr > mg) {
          a = a * (1 - mAlpha);
        } else if (mg > mr) {
          const origA = data[p + 3] / 255;
          a = Math.min(origA, a + (origA - a) * mAlpha);
          forcedRestore = true;
        }
      }
    }

    if (a <= 0.004) {
      outData[p] = 0;
      outData[p + 1] = 0;
      outData[p + 2] = 0;
      outData[p + 3] = 0;
      continue;
    }

    let r = data[p];
    let g = data[p + 1];
    let b = data[p + 2];

    if (despill > 0 && !forcedRestore) {
      const target = targets[nearestTargetIdx[i]] || primaryTarget;
      [r, g, b] = applySpillSuppression(r, g, b, target, despill, a);
    }

    outData[p] = r;
    outData[p + 1] = g;
    outData[p + 2] = b;
    outData[p + 3] = Math.round(a * 255);
  }

  return typeof ImageData !== 'undefined'
    ? new ImageData(outData, width, height)
    : { data: outData, width, height };
}

/**
 * Find non-transparent bounding box for Auto-Trim export.
 */
export function findOpaqueBounds(imageData, alphaThreshold = 8) {
  const { width, height, data } = imageData;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (data[(row + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width, height, empty: true };
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    empty: false,
  };
}

export function detectBackgroundColor(imageData) {
  const { width, height, data } = imageData;
  const samplePoints = [
    [2, 2],
    [width - 3, 2],
    [2, height - 3],
    [width - 3, height - 3],
    [Math.floor(width / 2), 2],
    [2, Math.floor(height / 2)],
    [width - 3, Math.floor(height / 2)],
  ];

  const samples = [];
  for (const [sx, sy] of samplePoints) {
    const x = Math.max(0, Math.min(width - 1, sx));
    const y = Math.max(0, Math.min(height - 1, sy));
    const idx = (y * width + x) * 4;
    if (data[idx + 3] > 20) {
      samples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  }

  if (samples.length === 0) return '#00b140';

  const rs = samples.map((s) => s[0]).sort((a, b) => a - b);
  const gs = samples.map((s) => s[1]).sort((a, b) => a - b);
  const bs = samples.map((s) => s[2]).sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);

  return rgbToHex(rs[mid], gs[mid], bs[mid]);
}
