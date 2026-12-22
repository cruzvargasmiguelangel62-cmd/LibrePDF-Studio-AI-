import { PDFDocument, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFTextField } from "pdf-lib";
import type { ChatAttachment, PageTextItemInput } from "./types";
import { embeddableImage } from "./attachments";
import type { SelectedTextObjectState } from "./components/TextObjectInspector";
import {
  applyBatchRedactionsOnPdf,
  applyHighlightOrRectOnPdf,
  applyImageOrSignatureOnPdf,
  applyProStampOnPdf,
  applyTextEditOnPdf,
  applyWatermarkOnPdf,
  commitSurgicalTextObject,
  deletePdfPageAt,
  extractAllTextAndItems,
  extractPageRangeBuffer,
  insertBlankPageAt,
  loadPdfJsDoc,
  movePdfPage,
  rotatePdfPage,
  updatePdfMetadata,
} from "./pdfEngine";
import {
  rustBatchProcess,
  rustComparePdfs,
  rustExtractTablesCsv,
  rustOptimizePdf,
  rustReadPdfPath,
  rustScanPii,
  rustWriteBinaryFile,
  rustWriteTextFile,
} from "./rustBridge";
import { buildDocxFromTextItems, renderPdfPageToPng } from "./converters";
import { applyFreehandOnPdf, createBlankPdfBytes, mergePdfBuffers } from "./pdfEngine";
import * as Pro from "./proTools";

/** Puente entre el agente y la interfaz real del editor. */
export interface AgentUi {
  getBytes(): Uint8Array;
  getName(): string;
  getCurrentPage(): number;
  commit(bytes: Uint8Array, label: string): Promise<void>;
  gotoPage(n: number): void;
  setZoom(z: number): void;
  save(): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  runOcr(): Promise<void>;
  openCopy(name: string, bytes: Uint8Array): Promise<void>;
  setTool(tool: string): void;
  setTheme(theme: "dark" | "light"): void;
  setPanel(panel: "left" | "right", show: boolean): void;
  setSearch(q: string): void;
  openPath(path: string): Promise<void>;
  switchTab(nameOrIndex: string): boolean;
  duplicateTab(): Promise<void>;
  closeTab(): void;
  addBookmark(title: string, page: number): void;
  tabNames(): string[];
  getAttachments(): ChatAttachment[];
  translate(language: string, scope: "page" | "all", dest: "copy" | "here"): Promise<string>;
}

export interface AgentAction {
  type: string;
  [k: string]: any;
}
export interface AgentReply {
  reply: string;
  actions: AgentAction[];
  continue: boolean;
}

export interface DocDescription {
  items: PageTextItemInput[];
  pageSizes: { w: number; h: number }[];
  pagesText: string[];
  formFields: { name: string; type: string; value: string }[];
}

export async function describeDoc(bytes: Uint8Array): Promise<DocDescription> {
  const doc = await loadPdfJsDoc(bytes);
  const { pagesText, textItems } = await extractAllTextAndItems(doc);
  const pageSizes: { w: number; h: number }[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const vp = (await doc.getPage(p)).getViewport({ scale: 1 });
    pageSizes.push({ w: Math.round(vp.width), h: Math.round(vp.height) });
  }
  const formFields: DocDescription["formFields"] = [];
  try {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    for (const f of pdf.getForm().getFields()) {
      let value = "";
      if (f instanceof PDFTextField) value = f.getText() || "";
      else if (f instanceof PDFCheckBox) value = f.isChecked() ? "sí" : "no";
      else if (f instanceof PDFDropdown) value = (f.getSelected() || []).join(",");
      else if (f instanceof PDFRadioGroup) value = f.getSelected() || "";
      formFields.push({ name: f.getName(), type: f.constructor.name.replace("PDF", ""), value });
    }
  } catch {}
  return { items: textItems, pageSizes, pagesText, formFields };
}

const ACTIONS_DOC = `ACCIONES (objetos {"type":"...",...}). Coordenadas en puntos, origen ARRIBA-IZQUIERDA (y crece hacia abajo). Páginas desde 1. "item" = id de la lista de BLOQUES.
LEER: read_text{page?} (texto completo, llega en el resultado; usa continue:true) · scan_sensitive{} (informa datos sensibles sin tocar) · compare_with{path} · list_tabs{}
TEXTO: edit_text{item,new_text} · delete_text{item} · replace_text{find,replace,page?} · add_text{page,x,y,width,height,text,font_size?,color?}
MARCAR: highlight_text{find,page?,color?} · redact_text{find,page?} · highlight_box|redact_box|rect_box{page,x,y,width,height,color?} · freehand{page,points:[{x,y}],color?,width?} · stamp{page,x,y,label,color?} · watermark{text,opacity?} · redact_sensitive{}
PÁGINAS: rotate_page{page,degrees} · insert_blank_page{after_page} · delete_page{page} · move_page{from,to} · extract_pages{range,name?} · merge_pdfs{paths:[...]} · set_metadata{title?,author?,subject?,keywords?} · add_bookmark{title,page}
ARCHIVO: open_pdf{path} · create_blank{pages?} · save{} · save_as{path} · export_word{path} · export_png{page,path} · export_tables_csv{path,page?} · batch{paths,mode:"compress"|"audit",output_dir?} · optimize{} · run_ocr{}
ADJUNTOS: insert_image{page,x,y,width,height,attachment} (inserta la imagen adjunta N en esa zona) · import_pages{attachment,range?,after_page?} (copia páginas de un PDF adjunto al documento) · open_attachment{attachment} (abre el PDF adjunto en una pestaña)
FORMULARIO: set_form_field{name,value} (campos AcroForm listados abajo; checkbox: "sí"/"no") · fill_form{values:{campo:valor,...}} · create_form_field{page,x,y,width,height,kind:text|multiline|checkbox|radio|dropdown|list|signature|button_reset|button_print,name?,label?,tooltip?,required?,validation?:number|integer|percent|date|email,options?} (x,y arriba-izquierda en puntos; para radio repite con el mismo name y distinto label) · flatten_form{}
PRO: add_header_footer{header?,footer?,page_number_format?("Página {n} de {total}"),number_position?(footer-center|footer-right|footer-left|header-right),start_at?,pages?} · crop_pages{top,right,bottom,left,pages?} · sanitize{metadata?,javascript?,attachments?,annotations?,bookmarks?} · add_note{page,x,y,text} · add_link{page,x,y,width,height,url? | to_page?} · add_shape{page,kind:line|arrow|ellipse,x1,y1,x2,y2,color?,width?} · underline_text|strike_text{find,page?,color?} · split_document{every} (abre las partes en pestañas) · document_properties{} · translate_document{language,scope?:page|all,destination?:copy|here} (traduce el texto SOBRE el PDF; por defecto en una copia nueva)
RELLENAR TABLAS/CELDAS VACÍAS: usa add_text con x,y,width,height deducidos de los encabezados y filas existentes (x del encabezado = inicio de la columna; y de la fila anterior + alto de fila). Una acción add_text por celda.
VISTA: goto_page{page} · set_zoom{zoom 0.35-3.5} · set_tool{tool: pan|edit_text|add_text|highlight|redact|draw|rect|signature|image|stamp} · set_theme{theme:dark|light} · show_panel{panel:left|right,show} · search{q} · switch_tab{name} · duplicate_tab{} · close_tab{} · undo{} · redo{}`;

export function buildAgentPrompt(
  name: string,
  currentPage: number,
  desc: DocDescription,
  userRequest: string,
  observations: string[],
  history: string,
  extra = ""
): string {
  // Ids cortos: el índice del bloque. Página actual completa; las demás solo si el documento es chico.
  const total = desc.items.length;
  const showAll = total <= 260;
  const perPage = new Map<number, number>();
  const lines: string[] = [];
  desc.items.forEach((i, idx) => {
    perPage.set(i.page, (perPage.get(i.page) || 0) + 1);
    if (!showAll && i.page !== currentPage) return;
    lines.push(
      `${idx}|${i.page}|${Math.round(i.x)},${Math.round(i.y)},${Math.round(i.width)},${Math.round(i.height)}|${i.text
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 70)}`
    );
  });
  const others = showAll
    ? ""
    : `\nOtras páginas (solo conteo; usa goto_page + continue:true, o read_text{page}): ${[...perPage.entries()]
        .filter(([p]) => p !== currentPage)
        .map(([p, n]) => `p${p}=${n}`)
        .join(" ")}`;
  return `Eres el agente que CONTROLA el editor de PDF LibrePDF Studio. Lees el documento y ejecutas acciones reales.
Responde SOLO un JSON: {"reply":"mensaje breve en español","actions":[...],"continue":false}
Reglas: TODO resultado debe quedar en el PDF mediante acciones (traducir, corregir, rellenar, reescribir…); el chat solo sirve para confirmar y explicar. Si algo no se puede (p. ej. el texto es parte de una imagen) dilo en reply y ofrece alternativa. Sin texto fuera del JSON; sin acciones si solo conversas; continue:true solo si necesitas ver el resultado para seguir; cambios de estructura de páginas en una ronda aparte, después de editar texto; usa solo ids existentes; haz exactamente lo pedido.
${ACTIONS_DOC}

DOC "${name}" ${desc.pageSizes.length}pág, actual=${currentPage}, tamaños: ${desc.pageSizes.map((s, i) => `p${i + 1}=${s.w}x${s.h}`).join(" ")}
BLOQUES item|pág|x,y,w,h|texto${total > lines.length ? ` (${lines.length}/${total})` : ""}:
${lines.join("\n")}${others}${desc.formFields.length ? `\nCAMPOS DE FORMULARIO (nombre|tipo|valor): ${desc.formFields.slice(0, 80).map((f) => `${f.name}|${f.type}|${f.value}`).join("; ")}` : ""}${extra}${history ? `\nCHAT PREVIO:\n${history}` : ""}${observations.length ? `\nRESULTADOS PREVIOS:\n${observations.join("\n").slice(0, 3500)}` : ""}
PEDIDO: ${userRequest}`;
}

export function parseAgentJson(text: string): AgentReply {
  const t = text.trim();
  const fenced = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const a = fenced.indexOf("{");
  const b = fenced.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try {
      const o = JSON.parse(fenced.slice(a, b + 1));
      return {
        reply: typeof o.reply === "string" ? o.reply : "",
        actions: Array.isArray(o.actions) ? o.actions : [],
        continue: Boolean(o.continue),
      };
    } catch {}
  }
  return { reply: text, actions: [], continue: false };
}

const num = (v: any, d = 0) => (typeof v === "number" && isFinite(v) ? v : Number(v) || d);

function toObj(item: PageTextItemInput, newText: string): SelectedTextObjectState {
  return {
    id: item.id,
    page: item.page,
    originalText: item.text,
    currentText: newText,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    origPdfX: item.origPdfX ?? item.x,
    origPdfY: item.origPdfY ?? 0,
    origWidth: item.width,
    origHeight: item.height,
    rawPdfFontName: item.rawFontName || "Helvetica",
    detectedFontType: item.fontType || "Type0",
    isEmbedded: item.isEmbedded ?? true,
    fontFamily: item.fontFamily || "Helvetica",
    fontSize: item.fontSize || 12,
    bold: Boolean(item.bold),
    italic: Boolean(item.italic),
    renderMode: "fill",
    fillColor: "#000000",
    strokeColor: "#000000",
    strokeWidth: 1,
    opacity: 100,
    charSpacing: 0,
    wordSpacing: 0,
    lineHeight: 1.2,
    isEditingInline: false,
  } as SelectedTextObjectState;
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const settle = () => new Promise((r) => setTimeout(r, 120));

/**
 * Ejecuta las acciones en orden. Los cambios al PDF se acumulan y se confirman
 * en una sola operación (un único Ctrl+Z deshace todo lo que hizo la IA en la ronda).
 */
export async function executeAgentActions(
  actions: AgentAction[],
  items: PageTextItemInput[],
  ui: AgentUi
): Promise<{ log: string[]; changed: boolean; needsRefresh: boolean }> {
  const log: string[] = [];
  let cur = ui.getBytes();
  let dirty = false;
  let changed = false;
  let needsRefresh = false;
  const labels: string[] = [];
  const byId = new Map<string, PageTextItemInput>();
  items.forEach((i, idx) => { byId.set(i.id, i); byId.set(String(idx), i); });
  const atts = ui.getAttachments();
  const findAtt = (ref: any) => {
    if (typeof ref === "number" || /^\d+$/.test(String(ref))) return atts[Number(ref) - 1];
    return atts.find((x) => x.name.toLowerCase().includes(String(ref).toLowerCase()));
  };
  const pick = (a: AgentAction) => byId.get(String(a.item ?? a.item_id));
  const pageCount = () => Math.max(1, new Set(items.map((i) => i.page)).size);

  const flush = async () => {
    if (!dirty) return;
    await ui.commit(cur, `IA: ${labels.join(", ")}`);
    await settle();
    dirty = false;
    labels.length = 0;
    cur = ui.getBytes();
  };
  const mark = (label: string) => {
    dirty = true;
    changed = true;
    labels.push(label);
  };
  const matches = (find: string, page?: number) => {
    const f = String(find || "").toLowerCase();
    if (!f) return [];
    return items.filter((i) => (!page || i.page === page) && i.text.toLowerCase().includes(f));
  };

  for (const a of actions.slice(0, 80)) {
    try {
      switch (a.type) {
        case "fill_form": {
          const v: Record<string, string> = {};
          for (const [k, val] of Object.entries(a.values || {})) v[k] = String(val);
          cur = await Pro.fillFormFields(cur, v);
          mark("rellenar formulario");
          log.push(`✔ fill_form: ${Object.keys(v).length} campo(s)`);
          break;
        }
        case "create_form_field":
          cur = await Pro.createFormField(cur, {
            page: num(a.page, 1), x: num(a.x), y: num(a.y), width: num(a.width, 120), height: num(a.height, 22),
            kind: (["text", "multiline", "checkbox", "radio", "dropdown", "list", "signature", "button_reset", "button_print"].includes(a.kind) ? a.kind : "text") as Pro.FormFieldKind,
            name: a.name ? String(a.name) : undefined, options: Array.isArray(a.options) ? a.options.map(String) : undefined,
            label: a.label ? String(a.label) : undefined, tooltip: a.tooltip ? String(a.tooltip) : undefined, required: !!a.required,
            validation: (["number", "integer", "percent", "date", "email"].includes(a.validation) ? a.validation : "none") as Pro.FieldValidation,
          });
          mark("crear campo");
          log.push(`✔ create_form_field ${a.name ?? ""} p${a.page}`);
          break;
        case "flatten_form":
          cur = await Pro.flattenForm(cur);
          mark("aplanar formulario");
          log.push("✔ flatten_form");
          break;
        case "add_header_footer":
          cur = await Pro.addHeaderFooter(cur, {
            header: a.header, footer: a.footer, pageNumberFormat: a.page_number_format, numberPosition: a.number_position,
            startAt: a.start_at ? num(a.start_at, 1) : 1, pages: a.pages, fileName: ui.getName().replace(/\.pdf$/i, ""),
          });
          mark("encabezado/pie");
          log.push("✔ add_header_footer");
          break;
        case "crop_pages":
          cur = await Pro.cropPages(cur, { top: num(a.top), right: num(a.right), bottom: num(a.bottom), left: num(a.left), pages: a.pages });
          mark("recortar");
          log.push("✔ crop_pages");
          break;
        case "sanitize": {
          const r = await Pro.sanitizePdf(cur, { metadata: a.metadata !== false, javascript: a.javascript !== false, attachments: a.attachments !== false, annotations: !!a.annotations, bookmarks: !!a.bookmarks });
          cur = r.bytes;
          mark("sanitizar");
          log.push(`✔ sanitize: ${r.removed.join(", ")}`);
          break;
        }
        case "add_note":
          cur = await Pro.addNoteAnnotation(cur, { page: num(a.page, 1), x: num(a.x), y: num(a.y), text: String(a.text ?? "") });
          mark("nota");
          log.push(`✔ add_note p${a.page}`);
          break;
        case "add_link":
          cur = await Pro.addLinkAnnotation(cur, {
            page: num(a.page, 1), x: num(a.x), y: num(a.y), width: num(a.width, 100), height: num(a.height, 20),
            url: a.url ? String(a.url) : undefined, toPage: a.to_page ? num(a.to_page) : undefined,
          });
          mark("enlace");
          log.push("✔ add_link");
          break;
        case "add_shape":
          cur = await Pro.addShape(cur, {
            page: num(a.page, 1), kind: a.kind === "ellipse" ? "ellipse" : a.kind === "arrow" ? "arrow" : "line",
            x1: num(a.x1), y1: num(a.y1), x2: num(a.x2), y2: num(a.y2), colorHex: a.color ? String(a.color) : undefined, width: a.width ? num(a.width, 2) : undefined,
          });
          mark("forma");
          log.push(`✔ add_shape ${a.kind}`);
          break;
        case "underline_text":
        case "strike_text": {
          const hits = matches(a.find, a.page ? num(a.page) : undefined);
          for (const it of hits) {
            cur = await Pro.addMarkupAnnotation(cur, { page: it.page, x: it.x, y: it.y, width: it.width, height: it.height, kind: a.type === "underline_text" ? "Underline" : "StrikeOut", colorHex: a.color ? String(a.color) : undefined });
          }
          if (hits.length) mark(a.type === "underline_text" ? "subrayar" : "tachar");
          log.push(hits.length ? `✔ ${a.type}: ${hits.length} bloque(s)` : `❌ ${a.type}: no se encontró "${a.find}"`);
          break;
        }
        case "split_document": {
          const parts = await Pro.splitEveryN(cur, Math.max(1, num(a.every, 1)));
          for (const p of parts.slice(0, 12)) await ui.openCopy(p.name, p.bytes);
          log.push(`✔ split_document: ${parts.length} parte(s) abiertas en pestañas`);
          needsRefresh = true;
          break;
        }
        case "document_properties":
          log.push("propiedades: " + JSON.stringify(await Pro.documentProperties(cur)));
          break;
        case "translate_document": {
          await flush();
          const msg = await ui.translate(String(a.language || "Inglés"), a.scope === "page" ? "page" : "all", a.destination === "here" ? "here" : "copy");
          log.push(`✔ translate_document: ${msg}`);
          needsRefresh = true;
          break;
        }
        case "insert_image": {
          const att = findAtt(a.attachment);
          if (!att || att.kind !== "image") { log.push(`❌ insert_image: el adjunto ${a.attachment} no es una imagen`); break; }
          const { bytes: ib, isPng } = await embeddableImage(att);
          cur = await applyImageOrSignatureOnPdf(cur, {
            pageNumber: num(a.page, 1), x: num(a.x), y: num(a.y),
            width: num(a.width, 150), height: num(a.height, 100), imageBytes: ib, isPng,
          });
          mark("insertar imagen");
          log.push(`✔ insert_image "${att.name}" en p${a.page}`);
          break;
        }
        case "import_pages": {
          const att = findAtt(a.attachment);
          if (!att || att.kind !== "pdf") { log.push(`❌ import_pages: el adjunto ${a.attachment} no es un PDF`); break; }
          const srcBytes = a.range ? await extractPageRangeBuffer(att.bytes, String(a.range)) : att.bytes;
          const dst = await PDFDocument.load(cur, { ignoreEncryption: true });
          const src = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
          const copied = await dst.copyPages(src, src.getPageIndices());
          let at = a.after_page === undefined ? dst.getPageCount() : Math.max(0, Math.min(dst.getPageCount(), num(a.after_page)));
          copied.forEach((pg) => dst.insertPage(at++, pg));
          cur = await dst.save();
          mark("importar páginas");
          log.push(`✔ import_pages: ${copied.length} página(s) de "${att.name}"`);
          break;
        }
        case "open_attachment": {
          const att = findAtt(a.attachment);
          if (!att || att.kind !== "pdf") { log.push(`❌ open_attachment: el adjunto ${a.attachment} no es un PDF`); break; }
          await ui.openCopy(att.name, att.bytes);
          log.push(`✔ open_attachment "${att.name}" (pestaña nueva)`);
          needsRefresh = true;
          break;
        }
        case "set_form_field": {
          const pdf = await PDFDocument.load(cur, { ignoreEncryption: true });
          const f = pdf.getForm().getFields().find((x) => x.getName() === String(a.name));
          if (!f) { log.push(`❌ set_form_field: no existe el campo "${a.name}"`); break; }
          const v = String(a.value ?? "");
          if (f instanceof PDFTextField) f.setText(v);
          else if (f instanceof PDFCheckBox) (/^(s[ií]|true|1|x|yes)$/i.test(v) ? f.check() : f.uncheck());
          else if (f instanceof PDFDropdown) f.select(v);
          else if (f instanceof PDFRadioGroup) f.select(v);
          else { log.push(`❌ set_form_field: tipo no soportado en "${a.name}"`); break; }
          cur = await pdf.save();
          mark("rellenar formulario");
          log.push(`✔ set_form_field ${a.name} = ${v}`);
          break;
        }
        case "read_text": {
          const pg = a.page ? num(a.page) : 0;
          const parts = items.filter((i) => !pg || i.page === pg).map((i) => i.text.trim()).filter(Boolean);
          log.push(`TEXTO${pg ? ` p${pg}` : ""}: ${parts.join(" | ").slice(0, 6000)}`);
          break;
        }
        case "scan_sensitive": {
          const f = await rustScanPii(items);
          log.push(`datos sensibles (${f.length}): ` + f.slice(0, 40).map((x) => `${x.category}@p${x.page}:${x.masked_preview}`).join(", "));
          break;
        }
        case "list_tabs":
          log.push(`pestañas: ${ui.tabNames().join(" | ")}`);
          break;
        case "compare_with": {
          const other = await rustReadPdfPath(String(a.path));
          const d2 = await loadPdfJsDoc(other.bytes);
          const { pagesText: pb } = await extractAllTextAndItems(d2);
          const cur2 = await loadPdfJsDoc(cur);
          const { pagesText: pa } = await extractAllTextAndItems(cur2);
          const diff = await rustComparePdfs(pa, pb);
          log.push(`✔ compare_with: similitud ${diff.overall_similarity_percent}%, +${diff.total_added} −${diff.total_removed} líneas; por página: ${diff.page_summaries.map((p) => `p${p.page}=${p.similarity_percent}%`).join(" ")}`);
          break;
        }
        case "freehand":
          cur = await applyFreehandOnPdf(cur, {
            pageNumber: num(a.page, 1),
            points: (Array.isArray(a.points) ? a.points : []).map((p: any) => ({ x: num(p.x), y: num(p.y) })),
            colorHex: String(a.color || "#ef4444"),
            strokeWidth: num(a.width, 2),
          });
          mark("trazo");
          log.push(`✔ freehand p${a.page}`);
          break;
        case "merge_pdfs": {
          const bufs: Uint8Array[] = [cur];
          for (const p of Array.isArray(a.paths) ? a.paths : []) bufs.push((await rustReadPdfPath(String(p))).bytes);
          cur = await mergePdfBuffers(bufs);
          mark("unir PDFs");
          log.push(`✔ merge_pdfs: ${bufs.length - 1} archivo(s) unido(s)`);
          break;
        }
        case "add_bookmark":
          ui.addBookmark(String(a.title || "Marcador"), num(a.page, 1));
          log.push(`✔ add_bookmark "${a.title}" p${a.page}`);
          break;
        case "open_pdf":
          await ui.openPath(String(a.path));
          log.push(`✔ open_pdf ${a.path}`);
          break;
        case "create_blank": {
          const b = await createBlankPdfBytes(Math.max(1, num(a.pages, 1)));
          await ui.openCopy("Nuevo.pdf", b);
          log.push("✔ create_blank (pestaña nueva)");
          break;
        }
        case "save_as":
          await flush();
          await rustWriteBinaryFile(String(a.path), ui.getBytes());
          log.push(`✔ save_as ${a.path}`);
          break;
        case "export_word": {
          const docx = await buildDocxFromTextItems(items, Math.max(...items.map((i) => i.page), 1));
          await rustWriteBinaryFile(String(a.path), docx);
          log.push(`✔ export_word ${a.path}`);
          break;
        }
        case "export_png": {
          const d = await loadPdfJsDoc(cur);
          await rustWriteBinaryFile(String(a.path), await renderPdfPageToPng(d, num(a.page, 1), 2));
          log.push(`✔ export_png p${a.page} → ${a.path}`);
          break;
        }
        case "export_tables_csv": {
          const csv = await rustExtractTablesCsv(items, a.page ? num(a.page) : null);
          await rustWriteTextFile(String(a.path), csv);
          log.push(`✔ export_tables_csv ${a.path} (${csv.split("\n").length} filas)`);
          break;
        }
        case "batch": {
          const r = await rustBatchProcess(Array.isArray(a.paths) ? a.paths.map(String) : [], a.mode === "audit" ? "audit" : "compress", a.output_dir ? String(a.output_dir) : null);
          log.push(`✔ batch: ${r.succeeded}/${r.total_files} archivos en ${r.elapsed_ms} ms`);
          break;
        }
        case "set_tool":
          ui.setTool(String(a.tool));
          log.push(`✔ set_tool ${a.tool}`);
          break;
        case "set_theme":
          ui.setTheme(a.theme === "light" ? "light" : "dark");
          log.push(`✔ set_theme ${a.theme}`);
          break;
        case "show_panel":
          ui.setPanel(a.panel === "left" ? "left" : "right", a.show !== false);
          log.push(`✔ show_panel ${a.panel}`);
          break;
        case "search":
          ui.setSearch(String(a.q ?? ""));
          log.push(`✔ search "${a.q}"`);
          break;
        case "switch_tab":
          await flush();
          log.push(ui.switchTab(String(a.name)) ? `✔ switch_tab ${a.name}` : `❌ no hay pestaña "${a.name}"`);
          needsRefresh = true;
          break;
        case "duplicate_tab":
          await flush();
          await ui.duplicateTab();
          log.push("✔ duplicate_tab");
          needsRefresh = true;
          break;
        case "close_tab":
          await flush();
          ui.closeTab();
          log.push("✔ close_tab");
          needsRefresh = true;
          break;
        case "goto_page":
          ui.gotoPage(num(a.page, 1));
          log.push(`✔ goto_page ${a.page}`);
          break;
        case "set_zoom":
          ui.setZoom(num(a.zoom, 1.15));
          log.push(`✔ set_zoom ${a.zoom}`);
          break;
        case "edit_text": {
          const it = pick(a);
          if (!it) { log.push(`❌ edit_text: no existe el bloque ${a.item ?? a.item_id}`); break; }
          const r = await commitSurgicalTextObject(cur, toObj(it, String(a.new_text ?? "")), false);
          cur = r.bytes;
          mark("editar texto");
          log.push(`✔ edit_text ${a.item ?? a.item_id} "${it.text.slice(0, 30)}" → "${String(a.new_text).slice(0, 30)}"${r.usedWhiteCover ? " (se tapó con recuadro blanco)" : ""}`);
          break;
        }
        case "delete_text": {
          const it = pick(a);
          if (!it) { log.push(`❌ delete_text: no existe el bloque ${a.item ?? a.item_id}`); break; }
          const r = await commitSurgicalTextObject(cur, toObj(it, ""), true);
          cur = r.bytes;
          mark("borrar texto");
          log.push(`✔ delete_text ${a.item ?? a.item_id}`);
          break;
        }
        case "replace_text": {
          const hits = matches(a.find, a.page ? num(a.page) : undefined);
          const re = new RegExp(escRe(String(a.find)), "gi");
          for (const it of hits) {
            const r = await commitSurgicalTextObject(cur, toObj(it, it.text.replace(re, String(a.replace ?? ""))), false);
            cur = r.bytes;
          }
          if (hits.length) mark("reemplazar texto");
          log.push(hits.length ? `✔ replace_text: ${hits.length} bloque(s)` : `❌ replace_text: no se encontró "${a.find}"`);
          break;
        }
        case "add_text":
          cur = await applyTextEditOnPdf(cur, {
            pageNumber: num(a.page, 1),
            x: num(a.x), y: num(a.y),
            width: Math.max(20, num(a.width, 200)), height: Math.max(10, num(a.height, 20)),
            newText: String(a.text ?? ""),
            fontSize: num(a.font_size, 12),
            colorHex: String(a.color || "#000000"),
            coverOriginal: false,
          });
          mark("agregar texto");
          log.push(`✔ add_text p${a.page}`);
          break;
        case "highlight_text":
        case "redact_text": {
          const hits = matches(a.find, a.page ? num(a.page) : undefined);
          const mode = a.type === "highlight_text" ? "highlight" : "redact";
          for (const it of hits) {
            cur = await applyHighlightOrRectOnPdf(cur, {
              pageNumber: it.page, x: it.x, y: it.y, width: it.width, height: it.height,
              mode, colorHex: String(a.color || "#facc15"), strokeWidth: 1,
            });
          }
          if (hits.length) mark(mode === "highlight" ? "resaltar" : "censurar");
          log.push(hits.length ? `✔ ${a.type}: ${hits.length} bloque(s)` : `❌ ${a.type}: no se encontró "${a.find}"`);
          break;
        }
        case "highlight_box":
        case "redact_box":
        case "rect_box": {
          const mode = a.type === "highlight_box" ? "highlight" : a.type === "redact_box" ? "redact" : "rect";
          cur = await applyHighlightOrRectOnPdf(cur, {
            pageNumber: num(a.page, 1), x: num(a.x), y: num(a.y), width: num(a.width, 50), height: num(a.height, 20),
            mode, colorHex: String(a.color || (mode === "highlight" ? "#facc15" : "#ef4444")), strokeWidth: 1.5,
          });
          mark(mode);
          log.push(`✔ ${a.type} p${a.page}`);
          break;
        }
        case "redact_sensitive": {
          const f = await rustScanPii(items);
          if (f.length) { cur = await applyBatchRedactionsOnPdf(cur, f); mark("censura de datos sensibles"); }
          log.push(`✔ redact_sensitive: ${f.length} dato(s) censurado(s)`);
          break;
        }
        case "stamp":
          cur = await applyProStampOnPdf(cur, {
            pageNumber: num(a.page, 1), x: num(a.x, 50), y: num(a.y, 50),
            label: String(a.label || "SELLO"), colorHex: String(a.color || "#16a34a"),
          });
          mark("sello");
          log.push(`✔ stamp "${a.label}"`);
          break;
        case "watermark":
          cur = await applyWatermarkOnPdf(cur, String(a.text || "CONFIDENCIAL"), a.opacity ? num(a.opacity, 0.2) : 0.2);
          mark("marca de agua");
          log.push(`✔ watermark "${a.text}"`);
          break;
        case "rotate_page":
          cur = await rotatePdfPage(cur, num(a.page, 1), num(a.degrees, 90));
          mark("girar página");
          log.push(`✔ rotate_page ${a.page}`);
          break;
        case "insert_blank_page":
          cur = await insertBlankPageAt(cur, num(a.after_page, 0));
          mark("insertar página");
          log.push(`✔ insert_blank_page tras ${a.after_page}`);
          break;
        case "delete_page":
          cur = await deletePdfPageAt(cur, num(a.page, 1));
          mark("eliminar página");
          log.push(`✔ delete_page ${a.page}`);
          break;
        case "move_page":
          cur = await movePdfPage(cur, num(a.from, 1), num(a.to, 1));
          mark("mover página");
          log.push(`✔ move_page ${a.from}→${a.to}`);
          break;
        case "extract_pages": {
          const out = await extractPageRangeBuffer(cur, String(a.range));
          await ui.openCopy(String(a.name || "Paginas_extraidas.pdf"), out);
          log.push(`✔ extract_pages ${a.range} (abierto en pestaña nueva)`);
          break;
        }
        case "set_metadata":
          cur = await updatePdfMetadata(cur, {
            title: String(a.title ?? ""), author: String(a.author ?? ""),
            subject: String(a.subject ?? ""), keywords: String(a.keywords ?? ""),
          });
          mark("metadatos");
          log.push("✔ set_metadata");
          break;
        case "optimize": {
          const r = await rustOptimizePdf(cur);
          cur = r.optimizedBytes;
          mark("optimizar");
          log.push(`✔ optimize: -${r.saved_percent.toFixed(1)}%`);
          break;
        }
        case "run_ocr":
          await flush();
          await ui.runOcr();
          await settle();
          cur = ui.getBytes();
          changed = true;
          needsRefresh = true;
          log.push("✔ run_ocr");
          break;
        case "undo":
        case "redo":
          await flush();
          await (a.type === "undo" ? ui.undo() : ui.redo());
          await settle();
          cur = ui.getBytes();
          changed = true;
          needsRefresh = true;
          log.push(`✔ ${a.type}`);
          break;
        case "save":
          await flush();
          await ui.save();
          log.push("✔ save");
          break;
        default:
          log.push(`❌ acción desconocida: ${a.type}`);
      }
    } catch (e: any) {
      log.push(`❌ ${a.type}: ${String(e?.message || e)}`);
    }
  }
  await flush();
  void pageCount;
  return { log, changed, needsRefresh };
}
