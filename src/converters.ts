import { recognizeOffline } from "./ocr";
import {
  Document as DocxDocument,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type * as pdfjsLib from "pdfjs-dist";
import { rustLoadSystemFont } from "./rustBridge";
import type { PageTextItemInput } from "./types";

export interface OcrLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrPage {
  width: number;
  height: number;
  lines: OcrLine[];
  imageBytes?: Uint8Array;
  imageIsPng?: boolean;
}

export type ProgressFn = (msg: string) => void;

function sanitizeWinAnsi(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "");
}

async function runOcr(src: HTMLCanvasElement | Blob, label: string, onProgress: ProgressFn): Promise<any> {
  const result = await recognizeOffline(src as any, (m: any) => {
      if (m.status === "recognizing text") {
        onProgress(`${label}: reconociendo texto ${Math.round((m.progress || 0) * 100)}%`);
      } else if (m.status) {
        onProgress(`${label}: ${m.status}...`);
      }
  });
  return result.data;
}

function extractLines(data: any, scale: number): OcrLine[] {
  let rawLines: any[] = Array.isArray(data?.lines) ? data.lines : [];
  if (rawLines.length === 0 && Array.isArray(data?.blocks)) {
    for (const b of data.blocks) {
      for (const p of b.paragraphs || []) {
        rawLines.push(...(p.lines || []));
      }
    }
  }
  return rawLines
    .filter((l) => (l.text || "").trim().length > 0 && (l.confidence ?? 100) > 30)
    .map((l) => ({
      text: String(l.text).replace(/\s+/g, " ").trim(),
      x: l.bbox.x0 * scale,
      y: l.bbox.y0 * scale,
      width: Math.max(4, (l.bbox.x1 - l.bbox.x0) * scale),
      height: Math.max(4, (l.bbox.y1 - l.bbox.y0) * scale),
    }));
}

/** OCR de una imagen (PNG/JPG). La página resultante se ajusta a ancho carta/A4 (595 pt). */
export async function ocrImageToPage(
  bytes: Uint8Array,
  isPng: boolean,
  label: string,
  onProgress: ProgressFn
): Promise<OcrPage> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: isPng ? "image/png" : "image/jpeg" });
  const bmp = await createImageBitmap(blob);
  const imgW = bmp.width;
  const imgH = bmp.height;
  bmp.close();

  const data = await runOcr(blob, label, onProgress);
  const s = 595.28 / Math.max(1, imgW);
  return {
    width: 595.28,
    height: imgH * s,
    lines: extractLines(data, s),
    imageBytes: bytes,
    imageIsPng: isPng,
  };
}

/** OCR de todas las páginas de un PDF escaneado. */
export async function ocrPdfToPages(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  onProgress: ProgressFn
): Promise<OcrPage[]> {
  const out: OcrPage[] = [];
  const scale = 2;
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
    const data = await runOcr(canvas, `OCR pág. ${p}/${pdfDoc.numPages}`, onProgress);
    out.push({ width: vp1.width, height: vp1.height, lines: extractLines(data, 1 / scale) });
  }
  return out;
}

async function loadUnicodeFont(doc: PDFDocument) {
  doc.registerFontkit(fontkit);
  const ttf = await rustLoadSystemFont("Arial", false, false);
  if (ttf) {
    try {
      return { font: await doc.embedFont(ttf, { subset: true }), unicode: true };
    } catch {}
  }
  return { font: await doc.embedFont(StandardFonts.Helvetica), unicode: false };
}

/**
 * editable: reconstruye el texto como objetos de texto reales (se puede editar con "Editar Objeto / Texto").
 * searchable: conserva la imagen original y agrega una capa de texto invisible (buscable y copiable).
 */
export async function buildPdfFromOcrPages(
  pages: OcrPage[],
  mode: "editable" | "searchable"
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, unicode } = await loadUnicodeFont(doc);

  for (const pg of pages) {
    const page = doc.addPage([pg.width, pg.height]);
    if (mode === "searchable" && pg.imageBytes) {
      const img = pg.imageIsPng ? await doc.embedPng(pg.imageBytes) : await doc.embedJpg(pg.imageBytes);
      page.drawImage(img, { x: 0, y: 0, width: pg.width, height: pg.height });
    }

    for (const ln of pg.lines) {
      const text = unicode ? ln.text : sanitizeWinAnsi(ln.text);
      if (!text.trim()) continue;
      try {
        let size = Math.max(5, Math.min(48, ln.height * 0.78));
        const w = font.widthOfTextAtSize(text, size);
        if (w > ln.width * 1.08 && w > 0) {
          size = Math.max(4, size * (ln.width / w));
        }
        page.drawText(text, {
          x: ln.x,
          y: Math.max(1, pg.height - ln.y - ln.height * 0.8),
          size,
          font,
          color: rgb(0, 0, 0),
          opacity: mode === "searchable" ? 0.01 : 1,
        });
      } catch {
        // Carácter no soportado por la fuente: se omite la línea
      }
    }
  }

  doc.setCreator("LibrePDF Studio AI v2.0 (OCR)");
  return await doc.save();
}

// ------------------------------------------------------------------
// Exportación a Word (.docx)
// ------------------------------------------------------------------
interface DocCell {
  text: string;
  bold?: boolean;
  size?: number; // medios puntos
}
type DocRow = DocCell[];

function rowsToChildren(rows: DocRow[]): (Paragraph | Table)[] {
  const children: (Paragraph | Table)[] = [];
  let i = 0;

  while (i < rows.length) {
    // Filas consecutivas con varias columnas → tabla de Word
    if (rows[i].length >= 3) {
      let j = i;
      while (j < rows.length && rows[j].length >= 2) j++;
      if (j - i >= 2) {
        const block = rows.slice(i, j);
        const cols = Math.max(...block.map((r) => r.length));
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: block.map(
              (r) =>
                new TableRow({
                  children: Array.from({ length: cols }, (_, c) => {
                    const cell = r[c];
                    return new TableCell({
                      children: [
                        new Paragraph({
                          children: [
                            new TextRun({ text: cell?.text || "", bold: cell?.bold, size: cell?.size }),
                          ],
                        }),
                      ],
                    });
                  }),
                })
            ),
          })
        );
        children.push(new Paragraph({ text: "" }));
        i = j;
        continue;
      }
    }

    const r = rows[i];
    const runs: TextRun[] = [];
    r.forEach((c, idx) => {
      if (idx > 0) runs.push(new TextRun({ text: "\t" }));
      runs.push(new TextRun({ text: c.text, bold: c.bold, size: c.size }));
    });
    children.push(new Paragraph({ children: runs }));
    i++;
  }
  return children;
}

async function packDocx(children: (Paragraph | Table)[]): Promise<Uint8Array> {
  const doc = new DocxDocument({
    creator: "LibrePDF Studio AI",
    sections: [{ children }],
  });
  const blob = await Packer.toBlob(doc);
  return new Uint8Array(await blob.arrayBuffer());
}

const clampHalfPoints = (pt: number) => Math.max(16, Math.min(56, Math.round(pt * 2)));

/** PDF con texto seleccionable → Word, conservando filas, columnas (tablas), negritas y tamaños. */
export async function buildDocxFromTextItems(
  textItems: PageTextItemInput[],
  pageCount: number
): Promise<Uint8Array> {
  const children: (Paragraph | Table)[] = [];

  for (let p = 1; p <= pageCount; p++) {
    const items = textItems
      .filter((it) => it.page === p && it.text.trim())
      .sort((a, b) => (Math.abs(a.y - b.y) <= 4.5 ? a.x - b.x : a.y - b.y));

    const rows: { y: number; cells: PageTextItemInput[] }[] = [];
    for (const it of items) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(last.y - it.y) <= 4.5) last.cells.push(it);
      else rows.push({ y: it.y, cells: [it] });
    }

    const docRows: DocRow[] = rows.map((r) =>
      r.cells
        .sort((a, b) => a.x - b.x)
        .map((c) => ({ text: c.text, bold: c.bold, size: clampHalfPoints(c.fontSize || 11) }))
    );

    children.push(...rowsToChildren(docRows));
    if (p < pageCount) children.push(new Paragraph({ children: [new PageBreak()] }));
  }

  return packDocx(children);
}

/** Imagen o PDF escaneado (OCR) → Word. */
export async function buildDocxFromOcrPages(pages: OcrPage[]): Promise<Uint8Array> {
  const children: (Paragraph | Table)[] = [];
  pages.forEach((pg, idx) => {
    const rows: DocRow[] = pg.lines.map((ln) => [
      { text: ln.text, size: clampHalfPoints(ln.height * 0.75) },
    ]);
    children.push(...rowsToChildren(rows));
    if (idx < pages.length - 1) children.push(new Paragraph({ children: [new PageBreak()] }));
  });
  return packDocx(children);
}

// ------------------------------------------------------------------
// PDF → imágenes PNG
// ------------------------------------------------------------------
export async function renderPdfPageToPng(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNo: number,
  scale = 2
): Promise<Uint8Array> {
  const page = await pdfDoc.getPage(pageNo);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
  const blob: Blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo generar PNG"))), "image/png")
  );
  return new Uint8Array(await blob.arrayBuffer());
}
