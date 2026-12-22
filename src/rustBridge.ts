import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AiConfig,
  AiResponse,
  BatchSummary,
  PageTextItemInput,
  PdfDiffResult,
  PdfInspection,
  SensitiveFinding,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function pickOpenPdfPaths(multiple = false): Promise<string[] | null> {
  if (!isTauriRuntime()) return null;
  const res = await open({
    multiple,
    filters: [{ name: "Documentos PDF", extensions: ["pdf"] }],
  });
  if (!res) return null;
  return Array.isArray(res) ? res : [res];
}

export async function pickOpenImagePaths(multiple = true): Promise<string[] | null> {
  if (!isTauriRuntime()) return null;
  const res = await open({
    multiple,
    filters: [{ name: "Imágenes", extensions: ["png", "jpg", "jpeg"] }],
  });
  if (!res) return null;
  return Array.isArray(res) ? res : [res];
}

export async function pickOutputFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const res = await open({ directory: true, multiple: false });
  if (!res || Array.isArray(res)) return null;
  return res;
}

const SAVE_FILTERS: Record<string, { name: string; extensions: string[] }> = {
  pdf: { name: "Documento PDF", extensions: ["pdf"] },
  csv: { name: "Archivo Excel CSV", extensions: ["csv"] },
  docx: { name: "Documento de Word", extensions: ["docx"] },
  txt: { name: "Archivo de texto", extensions: ["txt"] },
  json: { name: "Datos JSON", extensions: ["json"] },
};

export async function pickSavePath(defaultName: string, ext = "pdf"): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return await save({
    defaultPath: defaultName,
    filters: [SAVE_FILTERS[ext] || SAVE_FILTERS.pdf],
  });
}

export async function rustReadPdfPath(path: string): Promise<{
  path: string;
  file_name: string;
  bytes: Uint8Array;
  inspection: PdfInspection;
}> {
  const payload = await invoke<{
    path: string;
    file_name: string;
    base64_data: string;
    inspection: PdfInspection;
  }>("rust_read_pdf_path", { path });
  return {
    path: payload.path,
    file_name: payload.file_name,
    bytes: base64ToUint8(payload.base64_data),
    inspection: payload.inspection,
  };
}

export async function rustInspectPdfBytes(bytes: Uint8Array): Promise<PdfInspection | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<PdfInspection>("rust_inspect_pdf_base64", {
    base64Pdf: uint8ToBase64(bytes),
  });
}

export async function rustWriteBinaryFile(path: string, bytes: Uint8Array): Promise<number> {
  return await invoke<number>("rust_write_binary_file", {
    path,
    base64Data: uint8ToBase64(bytes),
  });
}

export async function rustWriteTextFile(path: string, content: string): Promise<void> {
  await invoke("rust_write_text_file", { path, content });
}

export async function rustOptimizePdf(bytes: Uint8Array): Promise<{
  old_size: number;
  new_size: number;
  saved_percent: number;
  optimizedBytes: Uint8Array;
  elapsed_ms: number;
}> {
  const res = await invoke<{
    old_size: number;
    new_size: number;
    saved_percent: number;
    base64_pdf: string;
    elapsed_ms: number;
  }>("rust_optimize_pdf", { base64Pdf: uint8ToBase64(bytes) });
  return {
    old_size: res.old_size,
    new_size: res.new_size,
    saved_percent: res.saved_percent,
    optimizedBytes: base64ToUint8(res.base64_pdf),
    elapsed_ms: res.elapsed_ms,
  };
}

export async function rustScanPii(items: PageTextItemInput[]): Promise<SensitiveFinding[]> {
  if (!isTauriRuntime()) return [];
  return await invoke<SensitiveFinding[]>("rust_scan_pii", { items });
}

export async function rustComparePdfs(pagesA: string[], pagesB: string[]): Promise<PdfDiffResult> {
  return await invoke<PdfDiffResult>("rust_compare_pdfs", {
    pagesA,
    pagesB,
  });
}

export async function rustExtractTablesCsv(
  items: PageTextItemInput[],
  targetPage: number | null
): Promise<string> {
  return await invoke<string>("rust_extract_tables_csv", {
    items,
    targetPage,
  });
}

export async function rustAiQuery(params: {
  config: AiConfig;
  task: "chat" | "summarize" | "translate" | "extract_tables" | "rewrite_text" | "agent" | "ocr";
  user_prompt: string;
  target_language?: string;
  selected_text?: string;
  current_page: number;
  pages_text: string[];
  images?: { media_type: string; data: string }[];
}): Promise<AiResponse> {
  return await invoke<AiResponse>("rust_ai_query", { request: params });
}

export async function rustDetectOllama(baseUrl: string): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return await invoke<string[]>("rust_detect_ollama", { baseUrl });
}

export async function rustDetectCli(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return await invoke<string[]>("rust_detect_cli");
}

export async function rustBatchProcess(
  paths: string[],
  mode: "compress" | "audit",
  outputDir: string | null
): Promise<BatchSummary> {
  return await invoke<BatchSummary>("rust_batch_process", {
    paths,
    mode,
    outputDir,
  });
}

export async function rustSurgicalEraseText(
  pdfBytes: Uint8Array,
  pageNumber: number,
  origPdfX: number,
  origPdfY: number,
  origWidth: number,
  origHeight: number
): Promise<{ pdfBytes: Uint8Array; erasedGlyphs: number }> {
  if (!isTauriRuntime()) {
    return { pdfBytes, erasedGlyphs: 0 };
  }
  const res = await invoke<{ base64_pdf: string; erased_glyphs: number }>(
    "rust_surgical_erase_text",
    {
      base64Pdf: uint8ToBase64(pdfBytes),
      pageNumber,
      origPdfX,
      origPdfY,
      origWidth,
      origHeight,
    }
  );
  return {
    pdfBytes: base64ToUint8(res.base64_pdf),
    erasedGlyphs: res.erased_glyphs,
  };
}

const ttfCache = new Map<string, Uint8Array | null>();

export async function rustLoadSystemFont(
  family: string,
  bold: boolean,
  italic: boolean
): Promise<Uint8Array | null> {
  if (!isTauriRuntime()) return null;
  const key = `${family.toLowerCase()}_${bold ? "b" : "r"}_${italic ? "i" : "n"}`;
  if (ttfCache.has(key)) {
    return ttfCache.get(key) || null;
  }
  const b64 = await invoke<string | null>("rust_load_system_font", {
    family,
    bold,
    italic,
  });
  const bytes = b64 ? base64ToUint8(b64) : null;
  ttfCache.set(key, bytes);
  return bytes;
}

export async function rustSurgicalEraseMany(
  pdfBytes: Uint8Array,
  boxes: { page_number: number; orig_pdf_x: number; orig_pdf_y: number; orig_width: number; orig_height: number }[]
): Promise<{ pdfBytes: Uint8Array; erasedGlyphs: number }> {
  if (!isTauriRuntime()) return { pdfBytes, erasedGlyphs: 0 };
  const res = await invoke<{ base64_pdf: string; erased_glyphs: number }>("rust_surgical_erase_many", {
    base64Pdf: uint8ToBase64(pdfBytes),
    boxes,
  });
  return { pdfBytes: base64ToUint8(res.base64_pdf), erasedGlyphs: res.erased_glyphs };
}

export interface OptimizeProResult {
  bytes: Uint8Array;
  before: number;
  after: number;
  imagesTotal: number;
  imagesRecompressed: number;
}

export async function rustOptimizePro(bytes: Uint8Array, quality: number, maxPx: number): Promise<OptimizeProResult> {
  const r = await invoke<{ base64_pdf: string; before: number; after: number; images_total: number; images_recompressed: number }>(
    "rust_optimize_pdf_pro",
    { base64Pdf: uint8ToBase64(bytes), quality, maxPx }
  );
  return { bytes: base64ToUint8(r.base64_pdf), before: r.before, after: r.after, imagesTotal: r.images_total, imagesRecompressed: r.images_recompressed };
}

export async function rustProtectPdf(
  bytes: Uint8Array,
  o: { userPassword: string; ownerPassword?: string; allowPrint: boolean; allowCopy: boolean; allowModify: boolean }
): Promise<Uint8Array> {
  const b64 = await invoke<string>("rust_protect_pdf", {
    base64Pdf: uint8ToBase64(bytes),
    userPassword: o.userPassword,
    ownerPassword: o.ownerPassword || "",
    allowPrint: o.allowPrint,
    allowCopy: o.allowCopy,
    allowModify: o.allowModify,
  });
  return base64ToUint8(b64);
}

export async function rustUnlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  return base64ToUint8(await invoke<string>("rust_unlock_pdf", { base64Pdf: uint8ToBase64(bytes), password }));
}

export async function rustGeneratePassword(length = 20): Promise<string> {
  return await invoke<string>("rust_generate_password", { length });
}
