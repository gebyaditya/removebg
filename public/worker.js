import { processChromaKey } from './processor.js';

self.onmessage = (event) => {
  const { id, sourceBuffer, width, height, options, manualBuffer } = event.data;
  const sourceImageData = {
    width,
    height,
    data: new Uint8ClampedArray(sourceBuffer),
  };
  const manualData = manualBuffer ? new Uint8ClampedArray(manualBuffer) : null;

  const t0 = performance.now();
  const result = processChromaKey(sourceImageData, options, manualData);
  const elapsed = Math.round(performance.now() - t0);

  const outBuffer = result.data.buffer;
  self.postMessage(
    {
      id,
      width: result.width,
      height: result.height,
      outBuffer,
      elapsed,
    },
    [outBuffer]
  );
};
