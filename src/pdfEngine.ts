import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { degrees, PDFDocument, PDFOperator, PDFName, PDFNumber, rgb, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { rustLoadSystemFont, rustSurgicalEraseText } from "./rustBridge";
import type { SelectedTextObjectState } from "./components/TextObjectInspector";
import type { PageTextItemInput } from "./types";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace("#", "");
  const num = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16) || 0;
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255,
  };
}

/** Limpia caracteres fuera de WinAnsi para StandardFonts de pdf-lib conservando todos los acentos y ñ del español. */
function sanitizeWinAnsi(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "");
}

export async function loadPdfJsDoc(bytes: Uint8Array): Promise<pdfjsLib.PDFDocumentProxy> {
  // Pasar copia de Uint8Array para evitar que el Worker transfiera/desconecte el ArrayBuffer principal
  const copy = new Uint8Array(bytes);
  const task = pdfjsLib.getDocument({ data: copy });
  return await task.promise;
}

function parsePdfFontDescriptor(rawName: string, styleFamily?: string) {
  const isEmbedded = /^[A-Z]{6}\+/.test(rawName);
  const stripped = rawName.replace(/^[A-Z]{6}\+/, "");
  const lower = `${stripped} ${styleFamily || ""}`.toLowerCase();

  const bold = /bold|black|heavy|semibold|demi|-bd|bdmt/i.test(stripped);
  const italic = /italic|oblique|-it|itmt/i.test(stripped);

  let fontFamily = "Helvetica";
  if (lower.includes("calibri")) fontFamily = "Calibri";
  else if (lower.includes("arial")) fontFamily = "Arial";
  else if (lower.includes("segoe")) fontFamily = "Segoe UI";
  else if (lower.includes("tahoma")) fontFamily = "Tahoma";
  else if (lower.includes("verdana")) fontFamily = "Verdana";
  else if (lower.includes("times")) fontFamily = "Times New Roman";
  else if (lower.includes("georgia")) fontFamily = "Georgia";
  else if (lower.includes("cambria")) fontFamily = "Cambria";
  else if (lower.includes("consol")) fontFamily = "Consolas";
  else if (lower.includes("cour") || lower.includes("mono")) fontFamily = "Courier New";
  else if (lower.includes("serif")) fontFamily = "Times New Roman";

  return {
    cleanName: stripped || "Helvetica",
    fontFamily,
    bold,
    italic,
    isEmbedded,
  };
}

export async function extractAllTextAndItems(pdfDoc: pdfjsLib.PDFDocumentProxy): Promise<{
  pagesText: string[];
  textItems: PageTextItemInput[];
}> {
  const pagesText: string[] = [];
  const textItems: PageTextItemInput[] = [];

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const viewport = page.getViewport({ scale: 1.0 });
    try {
      await page.getOperatorList();
    } catch {}
    const content = await page.getTextContent();
    const stylesMap: Record<string, any> = (content as any).styles || {};
    const stringsOnPage: string[] = [];
    const rawPageSpans: PageTextItemInput[] = [];

    content.items.forEach((rawItem: any, idx: number) => {
      const str: string = rawItem.str || "";
      if (!str.trim()) return;
      stringsOnPage.push(str);

      // Resolver descriptor real de fuente incrustada en el PDF (Type0 / CIDFont / TrueType)
      let realFontName = rawItem.fontName || "Helvetica";
      let fontType = "Type0";
      let hasEmbeddedObj = false;
      try {
        const fObj: any = (page as any).commonObjs?.get(rawItem.fontName);
        if (fObj) {
          realFontName = fObj.name || realFontName;
          fontType = fObj.type || (fObj.composite ? "Type0" : "TrueType");
          hasEmbeddedObj = Boolean(fObj.data || /^[A-Z]{6}\+/.test(realFontName) || fObj.composite);
        }
      } catch {}

      const parsedFont = parsePdfFontDescriptor(realFontName, stylesMap[rawItem.fontName]?.fontFamily);

      const tx = pdfjsLib.Util.transform(viewport.transform, rawItem.transform);
      const fontHeight = Math.max(7, Math.hypot(tx[2], tx[3]) || rawItem.height || 12);
      const baseX = Math.max(0, tx[4]);
      const baseY = Math.max(0, tx[5] - fontHeight * 0.86);
      const totalWidth = Math.max(8, rawItem.width || str.length * fontHeight * 0.52);
      const baseOrigPdfX: number = rawItem.transform[4];
      const baseOrigPdfY: number = rawItem.transform[5];

      // Si una fila fue escrita con 3+ espacios seguidos para cruzar columnas de una tabla (ej. CONTROL DE GASTOS.pdf),
      // dividirla automáticamente en celdas individuales con su posición X proporcional exacta
      if (/\s{3,}/.test(str) && str.length > 3) {
        const totalChars = Math.max(1, str.length);
        const reChunk = /\S+(?:\s{1,2}\S+)*/g;
        let match: RegExpExecArray | null;
        let subIdx = 0;
        while ((match = reChunk.exec(str)) !== null) {
          const segText = match[0];
          const startRatio = match.index / totalChars;
          const lenRatio = segText.length / totalChars;
          const segX = baseX + totalWidth * startRatio;
          const segOrigPdfX = baseOrigPdfX + totalWidth * startRatio;
          const segW = Math.max(8, totalWidth * lenRatio);

          rawPageSpans.push({
            id: `p${p}_i${idx}_c${subIdx++}`,
            page: p,
            text: segText,
            x: segX,
            y: baseY,
            width: segW,
            height: fontHeight * 1.15,
            fontSize: Math.round(fontHeight * 10) / 10,
            origPdfX: segOrigPdfX,
            origPdfY: baseOrigPdfY,
            rawFontName: parsedFont.cleanName,
            fontFamily: parsedFont.fontFamily,
            bold: parsedFont.bold,
            italic: parsedFont.italic,
            fontType,
            isEmbedded: parsedFont.isEmbedded || hasEmbeddedObj,
          });
        }
      } else {
        rawPageSpans.push({
          id: `p${p}_i${idx}`,
          page: p,
          text: str,
          x: baseX,
          y: baseY,
          width: totalWidth,
          height: fontHeight * 1.15,
          fontSize: Math.round(fontHeight * 10) / 10,
          origPdfX: baseOrigPdfX,
          origPdfY: baseOrigPdfY,
          rawFontName: parsedFont.cleanName,
          fontFamily: parsedFont.fontFamily,
          bold: parsedFont.bold,
          italic: parsedFont.italic,
          fontType,
          isEmbedded: parsedFont.isEmbedded || hasEmbeddedObj,
        });
      }
    });

    // Agrupar fragmentos contiguos de la MISMA celda/frase sin juntar columnas separadas de tablas
    const pageMergedItems: PageTextItemInput[] = [];
    for (const sp of rawPageSpans) {
      const prev = pageMergedItems.length > 0 ? pageMergedItems[pageMergedItems.length - 1] : null;
      if (
        prev &&
        prev.page === sp.page &&
        Math.abs(prev.y - sp.y) < 2.2 &&
        Math.abs((prev.fontSize || 12) - (sp.fontSize || 12)) < 1.5 &&
        sp.x >= prev.x &&
        sp.x - (prev.x + prev.width) <= (prev.fontSize || 12) * 0.75
      ) {
        const gap = sp.x - (prev.x + prev.width);
        const needSpace = gap > (prev.fontSize || 12) * 0.16 && !prev.text.endsWith(" ") && !sp.text.startsWith(" ");
        prev.text = `${prev.text}${needSpace ? " " : ""}${sp.text}`;
        prev.width = Math.max(prev.width, sp.x + sp.width - prev.x);
        prev.height = Math.max(prev.height, sp.height);
      } else {
        pageMergedItems.push({ ...sp, text: sp.text.trim() });
      }
    }

    textItems.push(...pageMergedItems);

    // Reconstruir el texto de la página ordenado visualmente de arriba hacia abajo (Y) y de izquierda a derecha (X)
    // separando filas con saltos de línea \n y columnas con " | " para que la IA lea tablas reales sin revolver filas
    const sortedVisual = [...pageMergedItems].sort((a, b) =>
      Math.abs(a.y - b.y) <= 4.5 ? a.x - b.x : a.y - b.y
    );
    const visualRows: { y: number; items: PageTextItemInput[] }[] = [];
    for (const it of sortedVisual) {
      const lastRow = visualRows.length > 0 ? visualRows[visualRows.length - 1] : null;
      if (lastRow && Math.abs(lastRow.y - it.y) <= 4.5) {
        lastRow.items.push(it);
      } else {
        visualRows.push({ y: it.y, items: [it] });
      }
    }
    const structuredPageText = visualRows
      .map((row) => {
        row.items.sort((a, b) => a.x - b.x);
        return row.items.map((c) => c.text).join(" | ");
      })
      .join("\n");

    pagesText.push(structuredPageText);
  }

  return { pagesText, textItems };
}

/**
 * Cirugía directa de objeto de texto estilo Master PDF Editor:
 * 1) Rust elimina los glifos originales del flujo /Contents (sin cuadros blancos, conservando bordes de tabla y fondos).
 * 2) Incrusta la fuente TrueType real de Windows (.ttf con soporte Unicode total) y dibuja el objeto con Tc, Tw, opacidad y relleno/contorno.
 */
export async function commitSurgicalTextObject(
  pdfBytes: Uint8Array,
  obj: SelectedTextObjectState,
  deleteOnly = false
): Promise<{ bytes: Uint8Array; erasedGlyphs: number; usedWhiteCover?: boolean }> {
  const { pdfBytes: cleanedBytes, erasedGlyphs } = await rustSurgicalEraseText(
    pdfBytes,
    obj.page,
    obj.origPdfX,
    obj.origPdfY,
    obj.origWidth,
    obj.origHeight
  );

  const finalText = deleteOnly ? "" : obj.currentText;
  if (!finalText.trim() && erasedGlyphs > 0) {
    return { bytes: cleanedBytes, erasedGlyphs };
  }

  const doc = await PDFDocument.load(cleanedBytes, { ignoreEncryption: true });
  doc.registerFontkit(fontkit);
  const page = doc.getPage(obj.page - 1);
  const { height: pageH } = page.getSize();

  // Solo si el PDF tenía el texto en un XObject anidado donde erasedGlyphs == 0, cubrir únicamente su caja exacta
  if (erasedGlyphs === 0) {
    page.drawRectangle({
      x: Math.max(0, obj.x),
      y: Math.max(0, pageH - (obj.y + obj.height)),
      width: obj.origWidth,
      height: obj.origHeight,
      color: rgb(1, 1, 1),
    });
    if (!finalText.trim()) {
      return { bytes: await doc.save(), erasedGlyphs: 0, usedWhiteCover: true };
    }
  }

  // Cargar fuente .ttf real del sistema desde Rust (Calibri, Arial, Segoe UI, Times, etc.)
  const ttfBytes = await rustLoadSystemFont(obj.fontFamily, obj.bold, obj.italic);
  let embeddedFont;
  let useUnicode = false;
  if (ttfBytes) {
    try {
      embeddedFont = await doc.embedFont(ttfBytes, { subset: true });
      useUnicode = true;
    } catch {
      embeddedFont = await doc.embedFont(
        obj.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica
      );
    }
  } else {
    embeddedFont = await doc.embedFont(
      obj.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica
    );
  }

  const fillC = hexToRgb01(obj.fillColor);
  const opacity01 = Math.max(0.05, Math.min(1, obj.opacity / 100));
  const textToDraw = useUnicode ? finalText : sanitizeWinAnsi(finalText);
  const lines = textToDraw.split("\n");

  // Operadores PDF de espaciado tipográfico Tc (Character spacing), Tw (Word spacing) y Tr (Render mode)
  const trMode = obj.renderMode === "stroke" ? 1 : obj.renderMode === "fill_stroke" ? 2 : 0;
  if (obj.charSpacing !== 0 || obj.wordSpacing !== 0 || trMode !== 0) {
    page.pushOperators(
      PDFOperator.of("q" as any),
      PDFOperator.of("Tc" as any, [PDFNumber.of(obj.charSpacing)]),
      PDFOperator.of("Tw" as any, [PDFNumber.of(obj.wordSpacing)]),
      PDFOperator.of("Tr" as any, [PDFNumber.of(trMode)])
    );
    if (trMode !== 0) {
      const sc = hexToRgb01(obj.strokeColor);
      page.pushOperators(
        PDFOperator.of("w" as any, [PDFNumber.of(obj.strokeWidth)]),
        PDFOperator.of("RG" as any, [PDFNumber.of(sc.r), PDFNumber.of(sc.g), PDFNumber.of(sc.b)])
      );
    }
  }

  lines.forEach((line, idx) => {
    if (!line) return;
    const baselineY = pageH - obj.y - obj.fontSize * 0.86 - idx * (obj.fontSize * obj.lineHeight);
    page.drawText(line, {
      x: obj.x,
      y: Math.max(2, baselineY),
      size: obj.fontSize,
      font: embeddedFont,
      color: rgb(fillC.r, fillC.g, fillC.b),
      opacity: opacity01,
    });
  });

  if (obj.charSpacing !== 0 || obj.wordSpacing !== 0 || trMode !== 0) {
    page.pushOperators(PDFOperator.of("Q" as any));
  }

  // Silenciar unused import warning de PDFName si aplica
  void PDFName;
  return { bytes: await doc.save(), erasedGlyphs, usedWhiteCover: erasedGlyphs === 0 };
}

export async function createBlankPdfBytes(pageCount = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < Math.max(1, pageCount); i++) {
    doc.addPage([595.28, 841.89]); // A4
  }
  return await doc.save();
}

export async function createPdfFromImageBuffers(
  images: { bytes: Uint8Array; isPng: boolean }[]
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const imgInfo of images) {
    const embedded = imgInfo.isPng
      ? await doc.embedPng(imgInfo.bytes)
      : await doc.embedJpg(imgInfo.bytes);
    const page = doc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height,
    });
  }
  return await doc.save();
}

/** Reemplaza un bloque de texto existente o inserta texto nuevo en coordenadas visuales (arriba-izquierda). */
export async function applyTextEditOnPdf(
  pdfBytes: Uint8Array,
  params: {
    pageNumber: number; // 1-based
    x: number;
    y: number;
    width: number;
    height: number;
    newText: string;
    fontSize: number;
    colorHex: string;
    coverOriginal: boolean;
  }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(params.pageNumber - 1);
  const { height: pageH } = page.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  if (params.coverOriginal) {
    const pad = 1.8;
    page.drawRectangle({
      x: Math.max(0, params.x - pad),
      y: Math.max(0, pageH - (params.y + params.height) - pad),
      width: params.width + pad * 2,
      height: params.height + pad * 2,
      color: rgb(1, 1, 1),
    });
  }

  const clean = sanitizeWinAnsi(params.newText);
  if (clean.trim().length > 0) {
    const c = hexToRgb01(params.colorHex);
    const lines = clean.split("\n");
    lines.forEach((line, idx) => {
      const baselineY = pageH - params.y - params.fontSize * 0.88 - idx * (params.fontSize * 1.24);
      page.drawText(line, {
        x: params.x,
        y: Math.max(4, baselineY),
        size: params.fontSize,
        font,
        color: rgb(c.r, c.g, c.b),
      });
    });
  }

  return await doc.save();
}

export async function applyHighlightOrRectOnPdf(
  pdfBytes: Uint8Array,
  params: {
    pageNumber: number;
    x: number;
    y: number;
    width: number;
    height: number;
    mode: "highlight" | "redact" | "rect";
    colorHex: string;
    strokeWidth: number;
  }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(params.pageNumber - 1);
  const { height: pageH } = page.getSize();
  const pdfY = Math.max(0, pageH - (params.y + params.height));
  const c = hexToRgb01(params.colorHex);

  if (params.mode === "highlight") {
    page.drawRectangle({
      x: params.x,
      y: pdfY,
      width: params.width,
      height: params.height,
      color: rgb(c.r, c.g, c.b),
      opacity: 0.38,
    });
  } else if (params.mode === "redact") {
    page.drawRectangle({
      x: params.x - 1,
      y: pdfY - 1,
      width: params.width + 2,
      height: params.height + 2,
      color: rgb(0.05, 0.05, 0.07),
      opacity: 1.0,
    });
  } else {
    page.drawRectangle({
      x: params.x,
      y: pdfY,
      width: params.width,
      height: params.height,
      borderColor: rgb(c.r, c.g, c.b),
      borderWidth: params.strokeWidth,
    });
  }
  return await doc.save();
}

export async function applyBatchRedactionsOnPdf(
  pdfBytes: Uint8Array,
  boxes: { page: number; x: number; y: number; width: number; height: number }[]
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  for (const b of boxes) {
    if (b.page < 1 || b.page > doc.getPageCount()) continue;
    const page = doc.getPage(b.page - 1);
    const { height: pageH } = page.getSize();
    page.drawRectangle({
      x: Math.max(0, b.x - 1.5),
      y: Math.max(0, pageH - (b.y + b.height) - 1.5),
      width: b.width + 3,
      height: b.height + 3,
      color: rgb(0.04, 0.04, 0.06),
      opacity: 1.0,
    });
  }
  return await doc.save();
}

export async function applyFreehandOnPdf(
  pdfBytes: Uint8Array,
  params: {
    pageNumber: number;
    points: { x: number; y: number }[];
    colorHex: string;
    strokeWidth: number;
  }
): Promise<Uint8Array> {
  if (params.points.length < 2) return pdfBytes;
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(params.pageNumber - 1);
  const { height: pageH } = page.getSize();
  const c = hexToRgb01(params.colorHex);

  for (let i = 0; i < params.points.length - 1; i++) {
    const p1 = params.points[i];
    const p2 = params.points[i + 1];
    page.drawLine({
      start: { x: p1.x, y: pageH - p1.y },
      end: { x: p2.x, y: pageH - p2.y },
      thickness: params.strokeWidth,
      color: rgb(c.r, c.g, c.b),
    });
  }
  return await doc.save();
}

export async function applyImageOrSignatureOnPdf(
  pdfBytes: Uint8Array,
  params: {
    pageNumber: number;
    x: number;
    y: number;
    width: number;
    height: number;
    imageBytes: Uint8Array;
    isPng: boolean;
  }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(params.pageNumber - 1);
  const { height: pageH } = page.getSize();
  const embedded = params.isPng
    ? await doc.embedPng(params.imageBytes)
    : await doc.embedJpg(params.imageBytes);

  const ratio = embedded.width / Math.max(1, embedded.height);
  let targetW = Math.max(50, params.width);
  let targetH = Math.max(25, params.height);
  if (targetW / targetH > ratio) {
    targetW = targetH * ratio;
  } else {
    targetH = targetW / ratio;
  }

  page.drawImage(embedded, {
    x: params.x,
    y: Math.max(0, pageH - (params.y + targetH)),
    width: targetW,
    height: targetH,
  });
  return await doc.save();
}

export async function applyProStampOnPdf(
  pdfBytes: Uint8Array,
  params: {
    pageNumber: number;
    x: number;
    y: number;
    label: string;
    colorHex: string;
  }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(params.pageNumber - 1);
  const { height: pageH } = page.getSize();
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const c = hexToRgb01(params.colorHex);

  const dateStr = new Date().toLocaleDateString("es-MX");
  const mainTxt = sanitizeWinAnsi(params.label.toUpperCase());
  const w = Math.max(135, mainTxt.length * 10.5 + 26);
  const h = 42;
  const pdfY = Math.max(8, pageH - params.y - h);

  page.drawRectangle({
    x: params.x,
    y: pdfY,
    width: w,
    height: h,
    borderColor: rgb(c.r, c.g, c.b),
    borderWidth: 2.2,
    color: rgb(c.r, c.g, c.b),
    opacity: 0.08,
  });
  page.drawText(mainTxt, {
    x: params.x + 12,
    y: pdfY + 19,
    size: 13,
    font: fontBold,
    color: rgb(c.r, c.g, c.b),
  });
  page.drawText(`LibrePDF Studio · ${dateStr}`, {
    x: params.x + 12,
    y: pdfY + 6,
    size: 7.5,
    font: fontBold,
    color: rgb(c.r, c.g, c.b),
  });

  return await doc.save();
}

export async function applyWatermarkOnPdf(
  pdfBytes: Uint8Array,
  text: string,
  opacity = 0.2,
  colorHex = "#8a94a6"
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const clean = sanitizeWinAnsi(text);
  const c = hexToRgb01(colorHex);

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.min(width, height) * 0.085;
    page.drawText(clean, {
      x: width * 0.18,
      y: height * 0.36,
      size,
      font,
      color: rgb(c.r, c.g, c.b),
      opacity,
      rotate: degrees(36),
    });
  }
  return await doc.save();
}

export async function embedInvisibleOcrLayerOnPage(
  pdfBytes: Uint8Array,
  pageNumber: number,
  words: { text: string; x: number; y: number; width: number; height: number }[]
): Promise<Uint8Array> {
  if (words.length === 0) return pdfBytes;
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(pageNumber - 1);
  const { height: pageH } = page.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (const w of words) {
    const clean = sanitizeWinAnsi(w.text).trim();
    if (!clean) continue;
    const sz = Math.max(6, Math.min(36, w.height * 0.85));
    page.drawText(clean, {
      x: Math.max(0, w.x),
      y: Math.max(0, pageH - (w.y + w.height)),
      size: sz,
      font,
      color: rgb(0, 0, 0),
      opacity: 0.01, // Capa seleccionable/buscable invisible sobre la imagen escaneada
    });
  }
  return await doc.save();
}

// ------------------------------------------------------------------
// Operaciones estructurales de páginas (Rotar, Reordenar, Insertar, Eliminar, Unir, Dividir)
// ------------------------------------------------------------------
export async function rotatePdfPage(
  pdfBytes: Uint8Array,
  pageNumber: number,
  deltaDeg: number
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const page = doc.getPage(pageNumber - 1);
  const current = page.getRotation().angle;
  page.setRotation(degrees((current + deltaDeg + 360) % 360));
  return await doc.save();
}

export async function insertBlankPageAt(
  pdfBytes: Uint8Array,
  afterPageNumber: number
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const ref = doc.getPage(Math.max(0, Math.min(doc.getPageCount() - 1, afterPageNumber - 1)));
  const { width, height } = ref.getSize();
  doc.insertPage(Math.min(doc.getPageCount(), afterPageNumber), [width, height]);
  return await doc.save();
}

export async function deletePdfPageAt(
  pdfBytes: Uint8Array,
  pageNumber: number
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  if (doc.getPageCount() <= 1) {
    throw new Error("El PDF debe conservar al menos 1 página.");
  }
  doc.removePage(pageNumber - 1);
  return await doc.save();
}

export async function movePdfPage(
  pdfBytes: Uint8Array,
  fromPage: number,
  toPage: number
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  if (fromPage < 1 || fromPage > total || toPage < 1 || toPage > total || fromPage === toPage) {
    return pdfBytes;
  }
  const order = Array.from({ length: total }, (_, i) => i);
  const [moved] = order.splice(fromPage - 1, 1);
  order.splice(toPage - 1, 0, moved);

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(srcDoc, order);
  copied.forEach((p) => outDoc.addPage(p));
  return await outDoc.save();
}

export async function mergePdfBuffers(buffers: Uint8Array[]): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const indices = src.getPageIndices();
    const pages = await outDoc.copyPages(src, indices);
    pages.forEach((p) => outDoc.addPage(p));
  }
  return await outDoc.save();
}

export async function extractPageRangeBuffer(
  pdfBytes: Uint8Array,
  rangeSpec: string
): Promise<Uint8Array> {
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  const indices: number[] = [];
  const seen = new Set<number>();

  for (const part of rangeSpec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes("-")) {
      const [aStr, bStr] = trimmed.split("-");
      const a = parseInt(aStr, 10);
      const b = parseInt(bStr, 10);
      if (!isNaN(a) && !isNaN(b)) {
        const step = b >= a ? 1 : -1;
        for (let p = a; step > 0 ? p <= b : p >= b; p += step) {
          if (p >= 1 && p <= total && !seen.has(p - 1)) {
            seen.add(p - 1);
            indices.push(p - 1);
          }
        }
      }
    } else {
      const p = parseInt(trimmed, 10);
      if (!isNaN(p) && p >= 1 && p <= total && !seen.has(p - 1)) {
        seen.add(p - 1);
        indices.push(p - 1);
      }
    }
  }

  if (indices.length === 0) {
    throw new Error("Rango de páginas inválido. Ejemplo válido: 1-3, 5");
  }

  const outDoc = await PDFDocument.create();
  const pages = await outDoc.copyPages(src, indices);
  pages.forEach((p) => outDoc.addPage(p));
  return await outDoc.save();
}

export async function updatePdfMetadata(
  pdfBytes: Uint8Array,
  meta: { title: string; author: string; subject: string; keywords: string }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  doc.setTitle(sanitizeWinAnsi(meta.title));
  doc.setAuthor(sanitizeWinAnsi(meta.author));
  doc.setSubject(sanitizeWinAnsi(meta.subject));
  doc.setKeywords(
    sanitizeWinAnsi(meta.keywords)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  doc.setCreator("LibrePDF Studio AI v2.0 (Motor Rust)");
  return await doc.save();
}

/** PDF limpio de texto (para mostrar resultados de OCR en una pestaña nueva). */
export async function buildTextPdf(title: string, text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const W = 612, H = 792, M = 54, maxW = W - M * 2;
  let page = doc.addPage([W, H]);
  let y = H - M;
  const newPage = () => {
    page = doc.addPage([W, H]);
    y = H - M;
  };
  const wrap = (t: string, f: typeof font, size: number): string[] => {
    const out: string[] = [];
    let line = "";
    for (const word of t.split(/\s+/)) {
      const test = line ? `${line} ${word}` : word;
      if (f.widthOfTextAtSize(test, size) > maxW && line) {
        out.push(line);
        line = word;
      } else line = test;
    }
    if (line) out.push(line);
    return out;
  };
  const draw = (t: string, f: typeof font, size: number, gap = 1.35) => {
    for (const l of wrap(t, f, size)) {
      if (y < M + size) newPage();
      page.drawText(l, { x: M, y, size, font: f });
      y -= size * gap;
    }
  };
  draw(sanitizeWinAnsi(title), bold, 15);
  y -= 8;
  for (const raw of sanitizeWinAnsi(text).split("\n")) {
    const l = raw.replace(/\*\*/g, "").replace(/`/g, "");
    if (!l.trim()) { y -= 6; continue; }
    if (/^#{1,3}\s/.test(l)) draw(l.replace(/^#{1,3}\s+/, ""), bold, 12.5);
    else if (l.includes(" | ")) draw(l, mono, 8.5, 1.3); // filas de tabla
    else draw(l, font, 10.5);
  }
  return await doc.save();
}
