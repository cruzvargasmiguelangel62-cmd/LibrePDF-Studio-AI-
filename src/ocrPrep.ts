// Preprocesado de imagen para OCR (función pura sobre RGBA, sin depender del DOM).
// 1) escala de grises  2) normalización de contraste  3) binarización adaptativa
// 4) eliminación de líneas de tabla/bordes (largas, horizontales/verticales), que Tesseract confunde con letras.

export interface RawImage { data: Uint8ClampedArray; width: number; height: number }

function integral(gray: Uint8Array, w: number, h: number): Float64Array {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  return I;
}

export interface PrepResult extends RawImage { isTable: boolean }

/** Devuelve la imagen lista para OCR y si parece una tabla (usar PSM 6 en ese caso). */
export function preprocessForOcr(img: RawImage, opts: { removeLines?: boolean; binarize?: boolean } = {}): PrepResult {
  const { width: w, height: h, data } = img;
  const gray = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    const g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    gray[p] = g;
    hist[g]++;
  }
  // normalización por percentiles 1% / 99%
  const total = w * h;
  let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.01) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.01) { hi = v; break; } }
  const span = Math.max(30, hi - lo);
  for (let p = 0; p < total; p++) gray[p] = Math.max(0, Math.min(255, ((gray[p] - lo) * 255) / span));

  let bin: Uint8Array | null = null;
  let isTable = false;
  let grayOut: Uint8Array | null = null;
  {
    // umbral adaptativo (media local, ventana ≈ 1/16 del ancho) – robusto a fondos sucios y sombras
    const I = integral(gray, w, h);
    const r = Math.max(15, Math.round(w / 32));
    bin = new Uint8Array(total);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        const area = (x1 - x0) * (y1 - y0);
        const sum = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
        const mean = sum / area;
        bin[y * w + x] = gray[y * w + x] < mean * 0.86 && gray[y * w + x] < 200 ? 0 : 255;
      }
    }
    const lines = removeLongLines(bin, w, h);
    isTable = lines.h >= 3 && lines.v >= 2 && lines.h <= 80 && lines.v <= 60;
    (globalThis as any).__lines = lines;
    if (!isTable || opts.removeLines === false) { grayOut = gray; }
    if (opts.binarize === false) { grayOut = gray; }
  }
  const out = new Uint8ClampedArray(w * h * 4);
  const src = grayOut ?? bin ?? gray;
  for (let p = 0, i = 0; p < total; p++, i += 4) { out[i] = out[i + 1] = out[i + 2] = src[p]; out[i + 3] = 255; }
  return { data: out, width: w, height: h, isTable: isTable && grayOut === null };
}

// Borra tramos negros muy largos y finos (bordes de tabla, subrayados, marcos)
function removeLongLines(bin: Uint8Array, w: number, h: number): { h: number; v: number } {
  const minLen = Math.max(60, Math.round(Math.min(w, h) / 14));
  const maxThick = Math.max(4, Math.round(w / 220));
  const mark = new Uint8Array(w * h);
  // horizontales
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (bin[y * w + x] === 0) {
        let e = x; while (e < w && bin[y * w + e] === 0) e++;
        if (e - x >= minLen) for (let k = x; k < e; k++) mark[y * w + k] |= 1;
        x = e;
      } else x++;
    }
  }
  // verticales
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (bin[y * w + x] === 0) {
        let e = y; while (e < h && bin[e * w + x] === 0) e++;
        if (e - y >= minLen) for (let k = y; k < e; k++) mark[k * w + x] |= 2;
        y = e;
      } else y++;
    }
  }
  // cuenta de líneas distintas (inicio de cada trazo)
  let hLines = 0, vLines = 0;
  const thinMax = maxThick * 2;
  for (let y = 1; y < h; y++) {
    let hit = false;
    for (let x = 0; x < w; x += 3) {
      if ((mark[y * w + x] & 1) && !(mark[(y - 1) * w + x] & 1)) {
        let t = 0; for (let k = y; k < h && mark[k * w + x] & 1; k++) t++;
        if (t <= thinMax) { hit = true; break; }
      }
    }
    if (hit) hLines++;
  }
  for (let x = 1; x < w; x++) {
    let hit = false;
    for (let y = 0; y < h; y += 3) {
      if ((mark[y * w + x] & 2) && !(mark[y * w + x - 1] & 2)) {
        let t = 0; for (let k = x; k < w && mark[y * w + k] & 2; k++) t++;
        if (t <= thinMax) { hit = true; break; }
      }
    }
    if (hit) vLines++;
  }
  if (hLines < 3 || vLines < 2) return { h: hLines, v: vLines };
  // sólo se borra si la línea es fina (no bloques de texto enormes)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const m = mark[y * w + x];
      if (!m) continue;
      if (m & 1) { let t = 0; for (let k = y; k < h && mark[k * w + x] & 1; k++) t++; if (t <= maxThick * 2) { bin[y * w + x] = 255; } }
      if (m & 2) { let t = 0; for (let k = x; k < w && mark[y * w + k] & 2; k++) t++; if (t <= maxThick * 2) { bin[y * w + x] = 255; } }
    }
  }
  return { h: hLines, v: vLines };
}
