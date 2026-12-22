// Funciones "Pro" (estilo Acrobat Pro) sobre pdf-lib: anotaciones reales, formularios,
// encabezados/pies, recorte, sanitizado, aplanado, protección de contenido, etc.
import {
  PDFArray,
  PDFBool,
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFRadioGroup,
  PDFString,
  PDFTextField,
  PDFButton,
  TextAlignment,
  StandardFonts,
  degrees,
  rgb,
} from "pdf-lib";
import { hexToRgb01 } from "./pdfEngine";

const load = (b: Uint8Array) => PDFDocument.load(b, { ignoreEncryption: true });

/** Convierte "1-3,5" en índices 0-based (o todas las páginas si no hay rango). */
export function parsePageRange(spec: string | undefined, total: number): number[] {
  if (!spec || !spec.trim() || spec.trim().toLowerCase() === "all" || spec.trim() === "*") {
    return Array.from({ length: total }, (_, i) => i);
  }
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/);
    if (!m) continue;
    const a = Math.max(1, parseInt(m[1], 10));
    const b = Math.min(total, m[2] ? parseInt(m[2], 10) : a);
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}

// ---------------------------------------------------------------------------
// Encabezado, pie de página y numeración (Bates / "Página X de Y")
// ---------------------------------------------------------------------------
export interface HeaderFooterOptions {
  header?: string;
  footer?: string;
  /** Plantilla con {n} número de página, {total} total, {fecha}, {archivo} */
  pageNumberFormat?: string; // p. ej. "Página {n} de {total}"
  numberPosition?: "footer-center" | "footer-right" | "footer-left" | "header-right";
  startAt?: number;
  fontSize?: number;
  colorHex?: string;
  pages?: string;
  fileName?: string;
  margin?: number;
}

export async function addHeaderFooter(bytes: Uint8Array, o: HeaderFooterOptions): Promise<Uint8Array> {
  const doc = await load(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = o.fontSize ?? 10;
  const c = hexToRgb01(o.colorHex || "#444444");
  const total = doc.getPageCount();
  const margin = o.margin ?? 28;
  const idxs = parsePageRange(o.pages, total);
  const fecha = new Date().toLocaleDateString("es-MX");
  const fill = (t: string, n: number) =>
    t
      .replace(/\{n\}/g, String(n))
      .replace(/\{total\}/g, String(total))
      .replace(/\{fecha\}/g, fecha)
      .replace(/\{archivo\}/g, o.fileName || "");
  const clean = (t: string) => t.replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "");
  for (const i of idxs) {
    const page = doc.getPage(i);
    const { width, height } = page.getSize();
    const n = (o.startAt ?? 1) + i;
    const put = (text: string, where: "left" | "center" | "right", top: boolean) => {
      const t = clean(fill(text, n));
      if (!t) return;
      const w = font.widthOfTextAtSize(t, size);
      const x = where === "left" ? margin : where === "right" ? width - margin - w : (width - w) / 2;
      page.drawText(t, { x, y: top ? height - margin : margin - size / 2, size, font, color: rgb(c.r, c.g, c.b) });
    };
    if (o.header) put(o.header, "center", true);
    if (o.footer) put(o.footer, "left", false);
    if (o.pageNumberFormat) {
      const pos = o.numberPosition || "footer-center";
      put(
        o.pageNumberFormat,
        pos.endsWith("right") ? "right" : pos.endsWith("left") ? "left" : "center",
        pos.startsWith("header")
      );
    }
  }
  return await doc.save();
}

// ---------------------------------------------------------------------------
// Recortar páginas (CropBox) en puntos desde cada borde
// ---------------------------------------------------------------------------
export async function cropPages(
  bytes: Uint8Array,
  m: { top: number; right: number; bottom: number; left: number; pages?: string }
): Promise<Uint8Array> {
  const doc = await load(bytes);
  for (const i of parsePageRange(m.pages, doc.getPageCount())) {
    const page = doc.getPage(i);
    const { x, y, width, height } = page.getMediaBox();
    const nw = Math.max(36, width - m.left - m.right);
    const nh = Math.max(36, height - m.top - m.bottom);
    page.setCropBox(x + m.left, y + m.bottom, nw, nh);
  }
  return await doc.save();
}

// ---------------------------------------------------------------------------
// Sanitizar: quitar metadatos, JavaScript, archivos incrustados, marcadores y anotaciones
// ---------------------------------------------------------------------------
export interface SanitizeOptions {
  metadata?: boolean;
  javascript?: boolean;
  attachments?: boolean;
  annotations?: boolean;
  bookmarks?: boolean;
}

export async function sanitizePdf(bytes: Uint8Array, o: SanitizeOptions = {}): Promise<{ bytes: Uint8Array; removed: string[] }> {
  const opt = { metadata: true, javascript: true, attachments: true, annotations: false, bookmarks: false, ...o };
  const doc = await load(bytes);
  const removed: string[] = [];
  const catalog = doc.catalog;

  if (opt.metadata) {
    doc.setTitle("");
    doc.setAuthor("");
    doc.setSubject("");
    doc.setKeywords([]);
    doc.setProducer("");
    doc.setCreator("");
    catalog.delete(PDFName.of("Metadata"));
    const info = doc.context.trailerInfo.Info;
    if (info) doc.context.trailerInfo.Info = undefined as any;
    removed.push("metadatos");
  }
  if (opt.javascript) {
    catalog.delete(PDFName.of("OpenAction"));
    catalog.delete(PDFName.of("AA"));
    const names = catalog.lookup(PDFName.of("Names"));
    if (names instanceof PDFDict) names.delete(PDFName.of("JavaScript"));
    removed.push("JavaScript");
  }
  if (opt.attachments) {
    const names = catalog.lookup(PDFName.of("Names"));
    if (names instanceof PDFDict) names.delete(PDFName.of("EmbeddedFiles"));
    removed.push("archivos incrustados");
  }
  if (opt.bookmarks) {
    catalog.delete(PDFName.of("Outlines"));
    removed.push("marcadores");
  }
  if (opt.annotations) {
    for (const p of doc.getPages()) p.node.delete(PDFName.of("Annots"));
    removed.push("anotaciones");
  } else if (opt.javascript) {
    // quitar acciones JavaScript de widgets/enlaces
    for (const p of doc.getPages()) {
      const annots = p.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      annots?.asArray().forEach((ref) => {
        const a = doc.context.lookupMaybe(ref, PDFDict);
        const act = a?.lookupMaybe(PDFName.of("A"), PDFDict);
        if (act && act.get(PDFName.of("S")) === PDFName.of("JavaScript")) a!.delete(PDFName.of("A"));
        a?.delete(PDFName.of("AA"));
      });
    }
  }
  return { bytes: await doc.save(), removed };
}

// ---------------------------------------------------------------------------
// Formularios (AcroForm)
// ---------------------------------------------------------------------------
export interface FormFieldInfo {
  name: string;
  type: "text" | "checkbox" | "dropdown" | "radio" | "list" | "button" | "signature" | "other";
  value: string;
  options?: string[];
  /** Posición del (primer) widget en puntos, origen arriba-izquierda */
  page?: number;
  rect?: { x: number; y: number; width: number; height: number };
  /** Todos los widgets (radio tiene uno por opción) */
  widgets?: { page: number; x: number; y: number; width: number; height: number }[];
  required?: boolean;
  readOnly?: boolean;
  multiline?: boolean;
  maxLength?: number;
  tooltip?: string;
}

export async function listFormFields(bytes: Uint8Array): Promise<FormFieldInfo[]> {
  try {
    const doc = await load(bytes);
    const form = doc.getForm();
    const pages = doc.getPages();
    const pageOf = (w: any): number => {
      const ref = w.P?.();
      let idx = ref ? pages.findIndex((pg) => pg.ref === ref) : -1;
      if (idx < 0) {
        idx = pages.findIndex((pg) => {
          const an = pg.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
          return !!an && an.asArray().some((r) => doc.context.lookup(r) === w.dict);
        });
      }
      return idx + 1;
    };
    const out: FormFieldInfo[] = [];
    for (const f of form.getFields()) {
      const widgets = f.acroField.getWidgets().map((w) => {
        const r = w.getRectangle();
        const pn = pageOf(w);
        const ph = pn > 0 ? pages[pn - 1].getSize().height : 0;
        return { page: pn, x: r.x, y: ph - (r.y + r.height), width: r.width, height: r.height };
      });
      const tu = f.acroField.dict.lookupMaybe(PDFName.of("TU"), PDFHexString) || f.acroField.dict.lookupMaybe(PDFName.of("TU"), PDFString);
      const base: Partial<FormFieldInfo> = {
        name: f.getName(),
        widgets,
        page: widgets[0]?.page,
        rect: widgets[0] ? { x: widgets[0].x, y: widgets[0].y, width: widgets[0].width, height: widgets[0].height } : undefined,
        required: f.isRequired(),
        readOnly: f.isReadOnly(),
        tooltip: (tu as any)?.decodeText?.() ?? undefined,
      };
      if (f instanceof PDFTextField) out.push({ ...base, type: "text", value: f.getText() || "", multiline: f.isMultiline(), maxLength: f.getMaxLength() } as FormFieldInfo);
      else if (f instanceof PDFCheckBox) out.push({ ...base, type: "checkbox", value: f.isChecked() ? "sí" : "no" } as FormFieldInfo);
      else if (f instanceof PDFDropdown) out.push({ ...base, type: "dropdown", value: (f.getSelected() || []).join(","), options: f.getOptions() } as FormFieldInfo);
      else if (f instanceof PDFRadioGroup) out.push({ ...base, type: "radio", value: f.getSelected() || "", options: f.getOptions() } as FormFieldInfo);
      else if (f instanceof PDFOptionList) out.push({ ...base, type: "list", value: (f.getSelected() || []).join(","), options: f.getOptions() } as FormFieldInfo);
      else if (f instanceof PDFButton) out.push({ ...base, type: "button", value: "" } as FormFieldInfo);
      else if (f.acroField.dict.lookupMaybe(PDFName.of("FT"), PDFName)?.toString() === "/Sig") out.push({ ...base, type: "signature", value: "" } as FormFieldInfo);
      else out.push({ ...base, type: "other", value: "" } as FormFieldInfo);
    }
    return out;
  } catch {
    return [];
  }
}

export async function fillFormFields(bytes: Uint8Array, values: Record<string, string>): Promise<Uint8Array> {
  const doc = await load(bytes);
  const form = doc.getForm();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const f of form.getFields()) {
    const v = values[f.getName()];
    if (v === undefined) continue;
    if (f instanceof PDFTextField) f.setText(v);
    else if (f instanceof PDFCheckBox) (/^(s[ií]|true|1|x|yes)$/i.test(v) ? f.check() : f.uncheck());
    else if (f instanceof PDFDropdown || f instanceof PDFRadioGroup || f instanceof PDFOptionList) {
      if (v) f.select(v);
    }
  }
  form.updateFieldAppearances(font);
  return await doc.save();
}

export async function flattenForm(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await load(bytes);
  const form = doc.getForm();
  form.updateFieldAppearances(await doc.embedFont(StandardFonts.Helvetica));
  form.flatten();
  return await doc.save();
}

export type FormFieldKind = "text" | "multiline" | "checkbox" | "radio" | "dropdown" | "list" | "button_reset" | "button_print" | "signature";
export type FieldValidation = "none" | "number" | "integer" | "percent" | "date" | "email";

export interface FormFieldSpec {
  kind: FormFieldKind;
  page: number;
  x: number;
  y: number; // arriba-izquierda, en puntos
  width: number;
  height: number;
  name?: string;
  tooltip?: string;
  required?: boolean;
  readOnly?: boolean;
  maxLength?: number;
  fontSize?: number;
  defaultValue?: string;
  options?: string[];
  validation?: FieldValidation;
  bg?: string;
  border?: string;
  textColor?: string;
  align?: "left" | "center" | "right";
  /** Texto del botón o de la opción de radio */
  label?: string;
}

const jsAction = (doc: PDFDocument, js: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(js) });

function applyValidation(doc: PDFDocument, field: any, v: FieldValidation) {
  if (v === "none") return;
  let fmt = "", key = "";
  if (v === "number") { fmt = 'AFNumber_Format(2, 0, 0, 0, "", true);'; key = 'AFNumber_Keystroke(2, 0, 0, 0, "", true);'; }
  else if (v === "integer") { fmt = 'AFNumber_Format(0, 0, 0, 0, "", true);'; key = 'AFNumber_Keystroke(0, 0, 0, 0, "", true);'; }
  else if (v === "percent") { fmt = "AFPercent_Format(2, 0);"; key = "AFPercent_Keystroke(2, 0);"; }
  else if (v === "date") { fmt = 'AFDate_FormatEx("dd/mm/yyyy");'; key = 'AFDate_KeystrokeEx("dd/mm/yyyy");'; }
  else if (v === "email") { key = 'if (!event.willCommit) {} else if (event.value && !/^\\S+@\\S+\\.\\S+$/.test(event.value)) { app.alert("Escribe un correo válido"); event.rc = false; }'; }
  const aa: Record<string, any> = {};
  if (fmt) aa.F = jsAction(doc, fmt);
  if (key) aa.K = jsAction(doc, key);
  for (const w of field.acroField.getWidgets()) w.dict.set(PDFName.of("AA"), doc.context.obj(aa));
}

function commonProps(doc: PDFDocument, field: any, p: FormFieldSpec) {
  if (p.tooltip) field.acroField.dict.set(PDFName.of("TU"), PDFHexString.fromText(p.tooltip));
  if (p.required) field.enableRequired();
  if (p.readOnly) field.enableReadOnly();
}

export async function createFormField(bytes: Uint8Array, p: FormFieldSpec): Promise<Uint8Array> {
  const doc = await load(bytes);
  const form = doc.getForm();
  const page = doc.getPage(p.page - 1);
  const { height: ph } = page.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const prefix: Record<string, string> = { text: "texto", multiline: "texto_largo", checkbox: "casilla", radio: "opcion", dropdown: "lista", list: "lista_multiple", button_reset: "borrar", button_print: "imprimir", signature: "firma" };
  const taken = new Set(form.getFields().map((f) => f.getName()));
  let name = (p.name || "").trim();
  if (!name) { let i = 1; while (taken.has(`${prefix[p.kind]}_${i}`)) i++; name = `${prefix[p.kind]}_${i}`; }
  const w = Math.max(14, p.width), h = Math.max(14, p.height);
  const y = Math.max(0, ph - (p.y + h));
  const col = (hex?: string, d?: [number, number, number]) => { if (!hex) return d ? rgb(...d) : undefined; const c = hexToRgb01(hex); return rgb(c.r, c.g, c.b); };
  const common: any = { x: p.x, y, width: w, height: h, borderColor: col(p.border, [0.15, 0.35, 0.8]), borderWidth: 1, backgroundColor: col(p.bg), textColor: col(p.textColor, [0, 0, 0]) };
  if (taken.has(name) && p.kind !== "radio") throw new Error(`Ya existe un campo llamado "${name}"`);

  if (p.kind === "checkbox") {
    const cb = form.createCheckBox(name);
    cb.addToPage(page, { ...common, width: Math.min(w, 24), height: Math.min(h, 24) });
    if (p.defaultValue === "sí") cb.check();
    commonProps(doc, cb, p);
  } else if (p.kind === "radio") {
    const rg = taken.has(name) ? form.getRadioGroup(name) : form.createRadioGroup(name);
    const opt = (p.label || p.options?.[0] || `Opción ${rg.getOptions().length + 1}`).trim();
    rg.addOptionToPage(opt, page, { ...common, width: Math.min(w, 24), height: Math.min(h, 24) });
    if (p.defaultValue && p.defaultValue === opt) rg.select(opt);
    commonProps(doc, rg, p);
  } else if (p.kind === "dropdown" || p.kind === "list") {
    const f: any = p.kind === "dropdown" ? form.createDropdown(name) : form.createOptionList(name);
    f.addOptions(p.options && p.options.length ? p.options : ["Opción 1", "Opción 2"]);
    f.addToPage(page, { ...common, font });
    if (p.defaultValue) f.select(p.defaultValue);
    if (p.fontSize) f.setFontSize(p.fontSize);
    commonProps(doc, f, p);
  } else if (p.kind === "button_reset" || p.kind === "button_print") {
    const b = form.createButton(name);
    b.addToPage(p.label || (p.kind === "button_reset" ? "Borrar formulario" : "Imprimir"), page, { ...common, font, backgroundColor: col(p.bg, [0.9, 0.93, 1]) });
    const action = p.kind === "button_reset" ? doc.context.obj({ S: "ResetForm" }) : jsAction(doc, "this.print({bUI:true,bSilent:false,bShrinkToFit:true});");
    for (const wd of b.acroField.getWidgets()) wd.dict.set(PDFName.of("A"), action);
    commonProps(doc, b, p);
  } else if (p.kind === "signature") {
    const dict = doc.context.obj({
      Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFHexString.fromText(name),
      Rect: [p.x, y, p.x + w, y + h], F: 4, P: page.ref,
      MK: { BC: [0.15, 0.35, 0.8], BG: [0.96, 0.97, 1] },
      ...(p.tooltip ? { TU: PDFHexString.fromText(p.tooltip) } : {}),
    });
    const ref = doc.context.register(dict);
    const cur = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (cur) cur.push(ref); else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
    form.acroForm.addField(ref);
  } else {
    const tf = form.createTextField(name);
    if (p.kind === "multiline") tf.enableMultiline();
    if (p.maxLength) tf.setMaxLength(p.maxLength);
    if (p.align) tf.setAlignment(p.align === "center" ? TextAlignment.Center : p.align === "right" ? TextAlignment.Right : TextAlignment.Left);
    tf.addToPage(page, { ...common, font });
    if (p.defaultValue) tf.setText(p.defaultValue);
    tf.setFontSize(p.fontSize || (p.kind === "multiline" ? 11 : 0));
    commonProps(doc, tf, p);
    applyValidation(doc, tf, p.validation || "none");
  }
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  return await doc.save();
}

export interface FieldPatch {
  rename?: string;
  tooltip?: string;
  required?: boolean;
  readOnly?: boolean;
  options?: string[];
  rect?: { x: number; y: number; width: number; height: number; widgetIndex?: number };
  validation?: FieldValidation;
  maxLength?: number;
}

export async function updateFormField(bytes: Uint8Array, name: string, patch: FieldPatch): Promise<Uint8Array> {
  const doc = await load(bytes);
  const form = doc.getForm();
  const f: any = form.getFields().find((x) => x.getName() === name);
  if (!f) throw new Error(`No existe el campo "${name}"`);
  if (patch.tooltip !== undefined) {
    if (patch.tooltip) f.acroField.dict.set(PDFName.of("TU"), PDFHexString.fromText(patch.tooltip));
    else f.acroField.dict.delete(PDFName.of("TU"));
  }
  if (patch.required !== undefined) patch.required ? f.enableRequired() : f.disableRequired();
  if (patch.readOnly !== undefined) patch.readOnly ? f.enableReadOnly() : f.disableReadOnly();
  if (patch.maxLength !== undefined && f instanceof PDFTextField) f.setMaxLength(patch.maxLength || undefined);
  if (patch.options && (f instanceof PDFDropdown || f instanceof PDFOptionList)) {
    f.setOptions(patch.options);
  }
  if (patch.validation && f instanceof PDFTextField) applyValidation(doc, f, patch.validation);
  if (patch.rect) {
    const widgets = f.acroField.getWidgets();
    const w = widgets[patch.rect.widgetIndex ?? 0];
    if (w) {
      const pages = doc.getPages();
      const pi = pages.findIndex((pg) => {
        const an = pg.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
        return !!an && an.asArray().some((r) => doc.context.lookup(r) === w.dict);
      });
      const ph = pages[Math.max(0, pi)].getSize().height;
      w.setRectangle({ x: patch.rect.x, y: ph - (patch.rect.y + patch.rect.height), width: patch.rect.width, height: patch.rect.height });
    }
  }
  if (patch.rename && patch.rename !== name) f.acroField.setPartialName(patch.rename);
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  return await doc.save();
}

export async function deleteFormField(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const doc = await load(bytes);
  const form = doc.getForm();
  const f = form.getFields().find((x) => x.getName() === name);
  if (!f) throw new Error(`No existe el campo "${name}"`);
  form.removeField(f);
  return await doc.save();
}

/** Valores del formulario como objeto (para exportar respuestas) */
export async function exportFormValues(bytes: Uint8Array): Promise<Record<string, string>> {
  const fields = await listFormFields(bytes);
  return Object.fromEntries(fields.filter((f) => f.type !== "button" && f.type !== "signature" && f.type !== "other").map((f) => [f.name, f.value]));
}

/** Campos requeridos que siguen vacíos */
export async function missingRequired(bytes: Uint8Array): Promise<string[]> {
  const fields = await listFormFields(bytes);
  return fields.filter((f) => f.required && (!f.value || f.value === "no")).map((f) => f.name);
}

// ---------------------------------------------------------------------------
// Anotaciones REALES (se ven y se editan en Acrobat/Okular/Evince)
// ---------------------------------------------------------------------------
function rectArr(doc: PDFDocument, x1: number, y1: number, x2: number, y2: number) {
  return doc.context.obj([x1, y1, x2, y2]);
}

/** Nota adhesiva (comentario) con texto. */
export async function addNoteAnnotation(
  bytes: Uint8Array,
  p: { page: number; x: number; y: number; text: string; author?: string; colorHex?: string }
): Promise<Uint8Array> {
  const doc = await load(bytes);
  const page = doc.getPage(p.page - 1);
  const { height: ph } = page.getSize();
  const y = ph - p.y;
  const c = hexToRgb01(p.colorHex || "#facc15");
  const annot = doc.context.obj({
    Type: "Annot",
    Subtype: "Text",
    Rect: rectArr(doc, p.x, y - 22, p.x + 22, y),
    Contents: PDFHexString.fromText(p.text),
    T: PDFHexString.fromText(p.author || "LibrePDF"),
    Name: "Comment",
    C: [c.r, c.g, c.b],
    Open: false,
    F: 4,
  });
  const ref = doc.context.register(annot);
  const cur = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (cur) cur.push(ref);
  else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  return await doc.save();
}

/** Texto marcado: subrayado, tachado, resaltado u ondulado (anotación nativa con QuadPoints). */
export async function addMarkupAnnotation(
  bytes: Uint8Array,
  p: { page: number; x: number; y: number; width: number; height: number; kind: "Underline" | "StrikeOut" | "Highlight" | "Squiggly"; colorHex?: string }
): Promise<Uint8Array> {
  const doc = await load(bytes);
  const page = doc.getPage(p.page - 1);
  const { height: ph } = page.getSize();
  const x1 = p.x, x2 = p.x + p.width;
  const yTop = ph - p.y, yBot = ph - (p.y + p.height);
  const c = hexToRgb01(p.colorHex || (p.kind === "Highlight" ? "#facc15" : p.kind === "Underline" ? "#2563eb" : "#ef4444"));
  const annot = doc.context.obj({
    Type: "Annot",
    Subtype: p.kind,
    Rect: rectArr(doc, x1, yBot, x2, yTop),
    QuadPoints: [x1, yTop, x2, yTop, x1, yBot, x2, yBot],
    C: [c.r, c.g, c.b],
    CA: p.kind === "Highlight" ? 0.4 : 1,
    F: 4,
  });
  const ref = doc.context.register(annot);
  const cur = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (cur) cur.push(ref);
  else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  // Apariencia visible también en visores sin soporte de anotaciones
  const { drawRectangle, drawLine } = page;
  void drawRectangle; void drawLine;
  if (p.kind === "Underline" || p.kind === "Squiggly") {
    page.drawLine({ start: { x: x1, y: yBot + 1 }, end: { x: x2, y: yBot + 1 }, thickness: 1, color: rgb(c.r, c.g, c.b) });
  } else if (p.kind === "StrikeOut") {
    const ym = (yTop + yBot) / 2;
    page.drawLine({ start: { x: x1, y: ym }, end: { x: x2, y: ym }, thickness: 1, color: rgb(c.r, c.g, c.b) });
  } else {
    page.drawRectangle({ x: x1, y: yBot, width: p.width, height: p.height, color: rgb(c.r, c.g, c.b), opacity: 0.38 });
  }
  return await doc.save();
}

/** Enlace clicable a una URL o a otra página del documento. */
export async function addLinkAnnotation(
  bytes: Uint8Array,
  p: { page: number; x: number; y: number; width: number; height: number; url?: string; toPage?: number }
): Promise<Uint8Array> {
  const doc = await load(bytes);
  const page = doc.getPage(p.page - 1);
  const { height: ph } = page.getSize();
  const x1 = p.x, x2 = p.x + p.width;
  const yTop = ph - p.y, yBot = ph - (p.y + p.height);
  const base: Record<string, any> = {
    Type: "Annot",
    Subtype: "Link",
    Rect: rectArr(doc, x1, yBot, x2, yTop),
    Border: [0, 0, 0],
    F: 4,
  };
  if (p.url) {
    base.A = doc.context.obj({ Type: "Action", S: "URI", URI: PDFString.of(p.url) });
  } else if (p.toPage) {
    const target = doc.getPage(Math.max(0, Math.min(doc.getPageCount() - 1, p.toPage - 1)));
    base.Dest = doc.context.obj([target.ref, "Fit"]);
  }
  const ref = doc.context.register(doc.context.obj(base));
  const cur = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (cur) cur.push(ref);
  else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  // guía visual discreta
  page.drawRectangle({ x: x1, y: yBot, width: p.width, height: p.height, borderColor: rgb(0.15, 0.4, 0.9), borderWidth: 0.6, opacity: 0.0, borderOpacity: 0.5 });
  return await doc.save();
}

// ---------------------------------------------------------------------------
// Formas: línea, flecha, elipse
// ---------------------------------------------------------------------------
export async function addShape(
  bytes: Uint8Array,
  p: { page: number; kind: "line" | "arrow" | "ellipse"; x1: number; y1: number; x2: number; y2: number; colorHex?: string; width?: number; fill?: boolean }
): Promise<Uint8Array> {
  const doc = await load(bytes);
  const page = doc.getPage(p.page - 1);
  const { height: ph } = page.getSize();
  const c = hexToRgb01(p.colorHex || "#ef4444");
  const color = rgb(c.r, c.g, c.b);
  const th = p.width ?? 2;
  if (p.kind === "ellipse") {
    const x = Math.min(p.x1, p.x2), w = Math.abs(p.x2 - p.x1);
    const yTop = Math.min(p.y1, p.y2), h = Math.abs(p.y2 - p.y1);
    page.drawEllipse({
      x: x + w / 2, y: ph - (yTop + h / 2), xScale: Math.max(1, w / 2), yScale: Math.max(1, h / 2),
      borderColor: color, borderWidth: th, ...(p.fill ? { color, opacity: 0.25 } : {}),
    });
  } else {
    const a = { x: p.x1, y: ph - p.y1 }, b = { x: p.x2, y: ph - p.y2 };
    page.drawLine({ start: a, end: b, thickness: th, color });
    if (p.kind === "arrow") {
      const ang = Math.atan2(a.y - b.y, a.x - b.x);
      const L = 10 + th * 2;
      for (const s of [-1, 1]) {
        page.drawLine({
          start: b,
          end: { x: b.x + L * Math.cos(ang + s * 0.45), y: b.y + L * Math.sin(ang + s * 0.45) },
          thickness: th, color,
        });
      }
    }
  }
  return await doc.save();
}

// ---------------------------------------------------------------------------
// Utilidades de documento
// ---------------------------------------------------------------------------
/** Divide el documento en partes de N páginas. Devuelve [{name, bytes}]. */
export async function splitEveryN(bytes: Uint8Array, n: number): Promise<{ name: string; bytes: Uint8Array }[]> {
  const src = await load(bytes);
  const total = src.getPageCount();
  const out: { name: string; bytes: Uint8Array }[] = [];
  for (let s = 0; s < total; s += n) {
    const d = await PDFDocument.create();
    const idx = Array.from({ length: Math.min(n, total - s) }, (_, i) => s + i);
    (await d.copyPages(src, idx)).forEach((p) => d.addPage(p));
    out.push({ name: `parte_${out.length + 1}_pags_${s + 1}-${s + idx.length}.pdf`, bytes: await d.save() });
  }
  return out;
}

/** Establece el tamaño visual de página (A4, Carta, etc.) escalando el contenido. */
export async function setPageRotationAll(bytes: Uint8Array, deg: number, pages?: string): Promise<Uint8Array> {
  const doc = await load(bytes);
  for (const i of parsePageRange(pages, doc.getPageCount())) {
    const p = doc.getPage(i);
    p.setRotation(degrees(((p.getRotation().angle + deg) % 360 + 360) % 360));
  }
  return await doc.save();
}

/** Adjunta un archivo dentro del PDF (visible en el panel de adjuntos de Acrobat). */
export async function embedFileInPdf(bytes: Uint8Array, file: { name: string; data: Uint8Array; mime?: string; description?: string }): Promise<Uint8Array> {
  const doc = await load(bytes);
  await doc.attach(file.data, file.name, { mimeType: file.mime || "application/octet-stream", description: file.description || "", creationDate: new Date(), modificationDate: new Date() });
  return await doc.save();
}

/** Información de seguridad/estructura para el panel de propiedades. */
export async function documentProperties(bytes: Uint8Array): Promise<Record<string, string>> {
  const doc = await load(bytes);
  const pages = doc.getPages();
  const first = pages[0]?.getSize();
  const names = doc.catalog.lookup(PDFName.of("Names"));
  const hasJs = names instanceof PDFDict && !!names.get(PDFName.of("JavaScript"));
  const hasAtt = names instanceof PDFDict && !!names.get(PDFName.of("EmbeddedFiles"));
  let annots = 0;
  pages.forEach((p) => (annots += p.node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.size() ?? 0));
  void PDFBool; void PDFNumber;
  return {
    Páginas: String(pages.length),
    "Tamaño de página": first ? `${Math.round(first.width)} × ${Math.round(first.height)} pt` : "-",
    Título: doc.getTitle() || "-",
    Autor: doc.getAuthor() || "-",
    Productor: doc.getProducer() || "-",
    "Campos de formulario": String(doc.getForm().getFields().length),
    Anotaciones: String(annots),
    "Contiene JavaScript": hasJs ? "sí" : "no",
    "Archivos adjuntos": hasAtt ? "sí" : "no",
  };
}
