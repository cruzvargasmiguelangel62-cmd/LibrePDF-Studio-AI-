import type { ChatAttachment } from "./types";
import { extractAllTextAndItems, loadPdfJsDoc } from "./pdfEngine";
import { renderPdfPageToPng } from "./converters";

const MAX_DIM = 1600;
const MAX_TEXT = 6000;

export type ModelImage = { media_type: string; data: string };

function toB64(bytes: Uint8Array): string {
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(bin);
}

async function decodeImage(bytes: Uint8Array, mime: string): Promise<ImageBitmap> {
  return await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
}

/** Reduce una imagen (máx. 1600 px) para gastar menos tokens y la devuelve en base64. */
export async function shrinkImage(bytes: Uint8Array, mime: string): Promise<ModelImage> {
  const supported = ["image/png", "image/jpeg", "image/webp"];
  try {
    const bmp = await decodeImage(bytes, mime);
    const scale = Math.min(1, MAX_DIM / Math.max(bmp.width, bmp.height));
    if (scale === 1 && bytes.length < 500_000 && supported.includes(mime)) {
      return { media_type: mime, data: toB64(bytes) };
    }
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const blob: Blob = await new Promise((res, rej) =>
      c.toBlob((b) => (b ? res(b) : rej(new Error("No se pudo reducir la imagen"))), "image/jpeg", 0.85)
    );
    return { media_type: "image/jpeg", data: toB64(new Uint8Array(await blob.arrayBuffer())) };
  } catch {
    return { media_type: supported.includes(mime) ? mime : "image/png", data: toB64(bytes) };
  }
}

/** PNG o JPG listo para incrustar en el PDF (convierte webp/gif/etc.). */
export async function embeddableImage(att: ChatAttachment): Promise<{ bytes: Uint8Array; isPng: boolean }> {
  if (att.mime === "image/png") return { bytes: att.bytes, isPng: true };
  if (att.mime === "image/jpeg") return { bytes: att.bytes, isPng: false };
  const bmp = await decodeImage(att.bytes, att.mime);
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  const blob: Blob = await new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error("No se pudo convertir la imagen"))), "image/png")
  );
  return { bytes: new Uint8Array(await blob.arrayBuffer()), isPng: true };
}

export async function fileToAttachment(file: File): Promise<ChatAttachment | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = file.name || "adjunto";
  const lower = name.toLowerCase();
  const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/.test(lower)) {
    const mime = file.type || (lower.endsWith(".png") ? "image/png" : "image/jpeg");
    let width: number | undefined;
    let height: number | undefined;
    try {
      const bmp = await decodeImage(bytes, mime);
      width = bmp.width;
      height = bmp.height;
    } catch {}
    return { id, name, kind: "image", mime, bytes, width, height, previewUrl: URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime })) };
  }

  if (file.type === "application/pdf" || lower.endsWith(".pdf")) {
    const doc = await loadPdfJsDoc(bytes);
    const { pagesText } = await extractAllTextAndItems(doc);
    const text = pagesText.map((t, i) => `--- p${i + 1} ---\n${t.replace(/\s+/g, " ").trim()}`).join("\n");
    return { id, name, kind: "pdf", mime: "application/pdf", bytes, pageCount: doc.numPages, text };
  }

  if (/\.(txt|csv|md|json|tsv)$/.test(lower) || file.type.startsWith("text/")) {
    return { id, name, kind: "text", mime: file.type || "text/plain", bytes, text: new TextDecoder().decode(bytes) };
  }
  return null;
}

/** Imágenes que se mandan al modelo por cada adjunto (PDF escaneado → primeras páginas). */
export async function attachmentImagesForModel(att: ChatAttachment): Promise<ModelImage[]> {
  if (att.kind === "image") return [await shrinkImage(att.bytes, att.mime)];
  if (att.kind === "pdf" && (att.text || "").replace(/--- p\d+ ---/g, "").trim().length < 80) {
    const doc = await loadPdfJsDoc(att.bytes);
    const out: ModelImage[] = [];
    for (let p = 1; p <= Math.min(3, doc.numPages); p++) {
      out.push(await shrinkImage(await renderPdfPageToPng(doc, p, 1.4), "image/png"));
    }
    return out;
  }
  return [];
}

/** Sección de texto con los adjuntos para el prompt del modelo. */
export function describeAttachments(atts: ChatAttachment[]): string {
  if (!atts.length) return "";
  const parts = atts.map((a, i) => {
    const n = i + 1;
    if (a.kind === "image") return `[${n}] imagen "${a.name}" ${a.width ?? "?"}x${a.height ?? "?"}px (la ves adjunta)`;
    if (a.kind === "pdf") {
      const txt = (a.text || "").length < 80 ? "(PDF escaneado; ves sus primeras páginas adjuntas)" : `\n${(a.text || "").slice(0, MAX_TEXT)}${(a.text || "").length > MAX_TEXT ? "\n…(recortado; usa read_text tras open_attachment para más)" : ""}`;
      return `[${n}] pdf "${a.name}" ${a.pageCount} pág. ${txt}`;
    }
    return `[${n}] texto "${a.name}":\n${(a.text || "").slice(0, MAX_TEXT)}${(a.text || "").length > MAX_TEXT ? "\n…(recortado)" : ""}`;
  });
  return `\nADJUNTOS DEL USUARIO (refiérelos por su número en las acciones):\n${parts.join("\n")}`;
}
