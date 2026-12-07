import assert from 'node:assert/strict';
import {
  processChromaKey,
  detectBackgroundColor,
  findOpaqueBounds,
  hexToRgb,
  rgbToHex,
} from './public/processor.js';

function makeImage(width, height, fillRgba) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    data[p] = fillRgba[0];
    data[p + 1] = fillRgba[1];
    data[p + 2] = fillRgba[2];
    data[p + 3] = fillRgba[3] ?? 255;
  }
  return { width, height, data };
}

function setPixel(img, x, y, rgba) {
  const p = (y * img.width + x) * 4;
  img.data[p] = rgba[0];
  img.data[p + 1] = rgba[1];
  img.data[p + 2] = rgba[2];
  img.data[p + 3] = rgba[3] ?? 255;
}

function getAlpha(img, x, y) {
  return img.data[(y * img.width + x) * 4 + 3];
}

// 1. Color helpers
assert.deepEqual(hexToRgb('#00b140'), { r: 0, g: 177, b: 64 });
assert.equal(rgbToHex(0, 177, 64), '#00b140');

// 2. Auto-detect background color
{
  const img = makeImage(40, 40, [0, 177, 64, 255]);
  for (let y = 12; y < 28; y++) {
    for (let x = 12; x < 28; x++) {
      setPixel(img, x, y, [220, 40, 40, 255]);
    }
  }
  assert.equal(detectBackgroundColor(img), '#00b140');
}

// 3. Greenscreen chroma removal with uneven green brightness
{
  const img = makeImage(30, 30, [0, 180, 60, 255]);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 30; x++) {
      setPixel(img, x, y, [0, 110, 35, 255]);
    }
  }
  for (let y = 10; y < 20; y++) {
    for (let x = 10; x < 20; x++) {
      setPixel(img, x, y, [210, 50, 50, 255]);
    }
  }

  const out = processChromaKey(img, {
    colors: ['#00b43c'],
    similarity: 25,
    smoothness: 0,
    despeckle: 0,
    choke: 0,
    despill: 0,
    matchMode: 'chroma',
    scope: 'global',
  });

  assert.equal(getAlpha(out, 2, 2), 0, 'Shadowed green background should become transparent');
  assert.equal(getAlpha(out, 25, 25), 0, 'Main green background should become transparent');
  assert.equal(getAlpha(out, 15, 15), 255, 'Red subject center should remain opaque');
}

// 3b. Neutral white/black subject protection even at similarity = 45% in chroma mode
{
  const img = makeImage(30, 30, [0, 168, 62, 255]);
  for (let y = 8; y < 22; y++) {
    for (let x = 6; x < 15; x++) setPixel(img, x, y, [255, 255, 255, 255]);
    for (let x = 15; x < 24; x++) setPixel(img, x, y, [31, 41, 55, 255]);
  }
  const out = processChromaKey(img, {
    colors: ['#00a83e'],
    similarity: 45,
    smoothness: 20,
    despeckle: 40,
    choke: 1,
    despill: 50,
    matchMode: 'chroma',
    scope: 'global',
  });
  assert.equal(getAlpha(out, 1, 1), 0, 'Green background removed');
  assert.equal(getAlpha(out, 10, 15), 255, 'Neutral white badge preserved at 45% similarity');
  assert.equal(getAlpha(out, 19, 15), 255, 'Neutral dark shirt/hair preserved at 45% similarity');
}

// 4. Despeckle removes isolated stray pixels/islands ("bercak") while preserving main subject
{
  const img = makeImage(40, 40, [0, 200, 0, 255]);
  for (let y = 14; y < 28; y++) {
    for (let x = 14; x < 28; x++) {
      setPixel(img, x, y, [40, 40, 200, 255]);
    }
  }
  setPixel(img, 4, 4, [180, 180, 180, 255]);
  setPixel(img, 5, 4, [180, 180, 180, 255]);
  setPixel(img, 4, 5, [180, 180, 180, 255]);
  setPixel(img, 5, 5, [180, 180, 180, 255]);

  const outDespeckled = processChromaKey(img, {
    colors: ['#00c800'],
    similarity: 20,
    smoothness: 0,
    despeckle: 60,
    choke: 0,
    despill: 0,
    matchMode: 'rgb',
    scope: 'global',
  });
  assert.equal(getAlpha(outDespeckled, 4, 4), 0, 'Despeckle should remove stray 2x2 island');
  assert.equal(getAlpha(outDespeckled, 20, 20), 255, 'Main subject remains intact');
}

// 5. Smooth edges produces soft intermediate alpha values on boundary
{
  const img = makeImage(30, 30, [255, 255, 255, 255]);
  for (let y = 10; y < 20; y++) {
    for (let x = 10; x < 20; x++) {
      setPixel(img, x, y, [20, 20, 20, 255]);
    }
  }
  const outSmooth = processChromaKey(img, {
    colors: ['#ffffff'],
    similarity: 15,
    smoothness: 50,
    despeckle: 0,
    choke: 0,
    despill: 0,
    matchMode: 'rgb',
    scope: 'global',
  });
  const borderAlpha = getAlpha(outSmooth, 10, 15);
  assert.ok(borderAlpha > 0 && borderAlpha < 255, `Expected semi-transparent edge, got ${borderAlpha}`);
}

// 6. Outer flood-fill protects interior matching pixels
{
  const img = makeImage(30, 30, [255, 255, 255, 255]);
  for (let y = 6; y < 24; y++) {
    for (let x = 6; x < 24; x++) {
      setPixel(img, x, y, [30, 30, 30, 255]);
    }
  }
  for (let y = 11; y < 19; y++) {
    for (let x = 11; x < 19; x++) {
      setPixel(img, x, y, [255, 255, 255, 255]);
    }
  }

  const outOuter = processChromaKey(img, {
    colors: ['#ffffff'],
    similarity: 15,
    smoothness: 0,
    despeckle: 0,
    choke: 0,
    despill: 0,
    matchMode: 'rgb',
    scope: 'outer',
  });

  assert.equal(getAlpha(outOuter, 1, 1), 0, 'Outer white background removed');
  assert.equal(getAlpha(outOuter, 15, 15), 255, 'Inner white area preserved by outer flood-fill');
}

// 7. Despill reduces excess green tint
{
  const img = makeImage(10, 10, [0, 220, 0, 255]);
  setPixel(img, 5, 5, [70, 180, 70, 255]);
  const out = processChromaKey(img, {
    colors: ['#00dc00'],
    similarity: 10,
    smoothness: 40,
    despeckle: 0,
    choke: 0,
    despill: 100,
    matchMode: 'rgb',
    scope: 'global',
  });
  const p = (5 * 10 + 5) * 4;
  assert.ok(out.data[p + 1] < 180, `Expected green channel despill < 180, got ${out.data[p + 1]}`);
}

// 8. Manual brush override (Red = erase, Green = restore) & findOpaqueBounds
{
  const img = makeImage(20, 20, [0, 200, 0, 255]);
  for (let y = 5; y < 15; y++) {
    for (let x = 5; x < 15; x++) {
      setPixel(img, x, y, [200, 40, 40, 255]);
    }
  }
  const brush = makeImage(20, 20, [0, 0, 0, 0]);
  setPixel(brush, 10, 10, [255, 0, 0, 255]); // Erase center pixel
  setPixel(brush, 2, 2, [0, 255, 0, 255]);   // Restore corner pixel

  const out = processChromaKey(
    img,
    {
      colors: ['#00c800'],
      similarity: 20,
      smoothness: 0,
      despeckle: 0,
      choke: 0,
      despill: 0,
      matchMode: 'rgb',
      scope: 'global',
    },
    brush.data
  );
  assert.equal(getAlpha(out, 10, 10), 0, 'Manual erase brush clears pixel');
  assert.equal(getAlpha(out, 2, 2), 255, 'Manual restore brush recovers pixel');

  // Auto-trim bounds check
  const cleanOut = processChromaKey(img, {
    colors: ['#00c800'],
    similarity: 20,
    smoothness: 0,
    despeckle: 0,
    choke: 0,
    despill: 0,
    matchMode: 'rgb',
    scope: 'global',
  });
  const bounds = findOpaqueBounds(cleanOut);
  assert.deepEqual(bounds, { x: 5, y: 5, width: 10, height: 10, empty: false });
}

console.log('All ChromaKey processor tests passed!');
