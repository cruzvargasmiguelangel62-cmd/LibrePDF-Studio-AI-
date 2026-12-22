import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type * as pdfjsLib from "pdfjs-dist";
import type { AiConfig, PageTextItemInput } from "./types";
import { rustAiQuery, rustLoadSystemFont, rustSurgicalEraseMany } from "./rustBridge";

export interface TextEdit {
  item: PageTextItemInput;
  text: string;
  color?: string; // #RRGGBB (se muestrea de la página si falta)
}

const isTranslatable = (t: string) => /[A-Za-zÁÉÍÓÚÑáéíóúñÜü]{2,}/.test(t) && t.trim().length > 1;

function extractJson(text: string): any {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("La IA no devolvió un JSON válido");
  return JSON.parse(text.slice(a, b + 1));
}

/** Traduce bloques de texto por lotes. Devuelve texto traducido por id de bloque. */
export async function translateItems(
  items: PageTextItemInput[],
  language: string,
  cfg: AiConfig,
  onProgress: (done: number, total: number) => void,
  isCancelled: () => boolean
): Promise<Map<string, string>> {
  const todo = items.filter((i) => isTranslatable(i.text));
  const out = new Map<string, string>();
  const BATCH = 45;
  for (let s = 0; s < todo.length; s += BATCH) {
    if (isCancelled()) break;
    const chunk = todo.slice(s, s + BATCH);
    const prompt = `Traduce al ${language} cada uno de estos textos de un documento PDF. Conserva exactamente números, fechas, montos, siglas, códigos y nombres propios. Si un texto ya está en ${language} o no se debe traducir, devuélvelo igual. Mantén una longitud parecida (el texto debe caber en el mismo espacio). Responde SOLO este JSON: {"tr":["traducción 1","traducción 2",...]} con exactamente ${chunk.length} elementos en el mismo orden.\n\nTEXTOS:\n${JSON.stringify(chunk.map((c) => c.text.replace(/\s+/g, " ").trim()))}`;
    const resp = await rustAiQuery({ config: cfg, task: "agent", user_prompt: prompt, current_page: 1, pages_text: [] });
    const tr = extractJson(resp.answer).tr;
    if (!Array.isArray(tr)) throw new Error("Respuesta de traducción inesperada");
    chunk.forEach((c, i) => {
      if (typeof tr[i] === "string" && tr[i].trim()) out.set(c.id, tr[i]);
    });
    onProgress(Math.min(todo.length, s + BATCH), todo.length);
  }
  return out;
}

/** Muestrea el color real del texto de cada bloque a partir de la página renderizada. */
export async function sampleTextColors(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  items: PageTextItemInput[]
): Promise<Map<string, string>> {
  const colors = new Map<string, string>();
  const byPage = new Map<number, PageTextItemInput[]>();
  items.forEach((i) => byPage.set(i.page, [...(byPage.get(i.page) || []), i]));
  const SCALE = 2;
  for (const [pNo, list] of byPage) {
    try {
      const page = await pdfDoc.getPage(pNo);
      const vp = page.getViewport({ scale: SCALE });
      const c = document.createElement("canvas");
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      for (const it of list) {
        const x = Math.max(0, Math.floor(it.x * SCALE)), y = Math.max(0, Math.floor(it.y * SCALE));
        const w = Math.max(2, Math.min(c.width - x, Math.floor(it.width * SCALE)));
        const h = Math.max(2, Math.min(c.height - y, Math.floor(it.height * SCALE)));
        const d = ctx.getImageData(x, y, w, h).data;
        // fondo = promedio del borde; texto = píxel más lejano al fondo
        let br = 0, bg = 0, bb = 0, bn = 0;
        for (let i = 0; i < w; i++) for (const j of [0, h - 1]) { const k = (j * w + i) * 4; br += d[k]; bg += d[k + 1]; bb += d[k + 2]; bn++; }
        br /= bn; bg /= bn; bb /= bn;
        let best = 0, fr = 0, fg = 0, fb = 0;
        for (let k = 0; k < d.length; k += 4) {
          const dist = Math.abs(d[k] - br) + Math.abs(d[k + 1] - bg) + Math.abs(d[k + 2] - bb);
          if (dist > best) { best = dist; fr = d[k]; fg = d[k + 1]; fb = d[k + 2]; }
        }
        const lum = 0.299 * br + 0.587 * bg + 0.114 * bb;
        if (best < 90) { fr = fg = fb = lum < 120 ? 255 : 0; }
        colors.set(it.id, "#" + [fr, fg, fb].map((v) => Math.round(v).toString(16).padStart(2, "0")).join(""));
      }
    } catch {}
  }
  return colors;
}

const hex = (h: string) => {
  const c = h.replace("#", "");
  return { r: parseInt(c.slice(0, 2), 16) / 255, g: parseInt(c.slice(2, 4), 16) / 255, b: parseInt(c.slice(4, 6), 16) / 255 };
};

/**
 * Aplica muchos reemplazos de texto de una sola vez, sobre el PDF real:
 * Rust borra los glifos originales y se dibuja el texto nuevo con la misma fuente/posición,
 * reduciendo el tamaño si no cabe.
 */
export async function applyTextEdits(
  pdfBytes: Uint8Array,
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  edits: TextEdit[],
  onProgress?: (msg: string) => void
): Promise<{ bytes: Uint8Array; applied: number; coveredWhite: number }> {
  if (!edits.length) return { bytes: pdfBytes, applied: 0, coveredWhite: 0 };
  onProgress?.("Borrando texto original…");
  const erased = await rustSurgicalEraseMany(
    pdfBytes,
    edits.map((e) => ({
      page_number: e.item.page,
      orig_pdf_x: e.item.origPdfX ?? e.item.x,
      orig_pdf_y: e.item.origPdfY ?? 0,
      orig_width: e.item.width,
      orig_height: e.item.height,
    }))
  );
  onProgress?.("Detectando colores…");
  const colors = await sampleTextColors(pdfDoc, edits.filter((e) => !e.color).map((e) => e.item));

  const doc = await PDFDocument.load(erased.pdfBytes, { ignoreEncryption: true });
  doc.registerFontkit(fontkit);
  const fontCache = new Map<string, PDFFont>();
  const getFont = async (it: PageTextItemInput): Promise<PDFFont> => {
    const fam = it.fontFamily || "Helvetica";
    const key = `${fam}_${it.bold ? 1 : 0}_${it.italic ? 1 : 0}`;
    if (fontCache.has(key)) return fontCache.get(key)!;
    let f: PDFFont;
    try {
      const ttf = await rustLoadSystemFont(fam, !!it.bold, !!it.italic);
      f = ttf ? await doc.embedFont(ttf, { subset: true }) : await doc.embedFont(it.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
    } catch {
      f = await doc.embedFont(it.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
    }
    fontCache.set(key, f);
    return f;
  };

  let applied = 0;
  let coveredWhite = 0;
  const haveErasure = erased.erasedGlyphs > 0;
  onProgress?.("Escribiendo el texto nuevo…");
  for (const e of edits) {
    const it = e.item;
    const page = doc.getPage(it.page - 1);
    const { height: pageH } = page.getSize();
    const font = await getFont(it);
    const text = e.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!haveErasure) {
      // sin motor Rust: tapar el texto viejo (solo navegador)
      page.drawRectangle({ x: it.x, y: pageH - (it.y + it.height), width: it.width, height: it.height, color: rgb(1, 1, 1) });
      coveredWhite++;
    }
    let size = it.fontSize || 12;
    const maxW = Math.max(it.width * 1.12, 12);
    let w = font.widthOfTextAtSize(text, size);
    if (w > maxW) size = Math.max(size * 0.55, size * (maxW / w));
    const col = hex(e.color || colors.get(it.id) || "#000000");
    try {
      page.drawText(text, { x: it.x, y: Math.max(2, pageH - it.y - size * 0.86), size, font, color: rgb(col.r, col.g, col.b) });
      applied++;
    } catch {
      // carácter no soportado por la fuente: reintentar con Helvetica
      const h = await doc.embedFont(StandardFonts.Helvetica);
      page.drawText(text.replace(/[^\x20-\xFF]/g, "?"), { x: it.x, y: Math.max(2, pageH - it.y - size * 0.86), size, font: h, color: rgb(col.r, col.g, col.b) });
      applied++;
    }
  }
  return { bytes: await doc.save(), applied, coveredWhite };
}
