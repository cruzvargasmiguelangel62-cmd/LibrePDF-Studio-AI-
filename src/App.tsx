import React, { useEffect, useRef, useState } from "react";
import type * as pdfjsLib from "pdfjs-dist";
import { recognizeOffline } from "./ocr";
import { AboutModal, ContextMenu, DropMenu } from "./components/Menus";
import { FormDialog, type DialogSpec } from "./components/FormDialog";
import { FormPanel, defaultNewField, type NewFieldSpec } from "./components/FormPanel";
import type { FormMode } from "./components/FormOverlay";
import { PageThumbs } from "./components/PageThumbs";
import * as Pro from "./proTools";
import { askConfirm, askForm, DialogHost, toast } from "./dialogs";
import { AiCapabilities } from "./components/AiCapabilities";
import { TaskTray, withTask } from "./tasks";
import { applyTextEdits, translateItems } from "./translate";
import { buildAgentPrompt, describeDoc, executeAgentActions, parseAgentJson, type AgentUi } from "./agent";
import { attachmentImagesForModel, describeAttachments, fileToAttachment, shrinkImage, type ModelImage } from "./attachments";
import {
  ArrowRightLeft,
  Bot,
  History,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileCheck2,
  FileDiff,
  FilePlus2,
  FileSpreadsheet,
  FolderOpen,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Languages,
  Maximize2,
  Moon,
  MousePointer,
  PenTool,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Info,
  Paperclip,
  X as XIcon,
  FileText,
  Copy,
  Pencil,
  Scale,
  Zap,
  Loader2,
  Check,
  ScanText,
  Scissors,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Stamp,
  Sun,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { AiSettingsModal } from "./components/AiSettingsModal";
import { ConvertModal, type ConvertAction } from "./components/ConvertModal";
import {
  buildDocxFromOcrPages,
  buildDocxFromTextItems,
  buildPdfFromOcrPages,
  ocrImageToPage,
  ocrPdfToPages,
  renderPdfPageToPng,
  type OcrPage,
} from "./converters";
import {
  addRecentFile,
  clearRecentFiles,
  formatRelativeTime,
  getRecentFiles,
  removeRecentFile,
  type RecentFile,
} from "./recentFiles";
import { FormattedMarkdown } from "./components/FormattedMarkdown";
import { PdfPageView } from "./components/PdfPageView";
import { SignatureModal } from "./components/SignatureModal";
import { TextEditorModal } from "./components/TextEditorModal";
import {
  TextObjectInspector,
  type SelectedTextObjectState,
} from "./components/TextObjectInspector";
import {
  applyBatchRedactionsOnPdf,
  applyFreehandOnPdf,
  applyHighlightOrRectOnPdf,
  applyImageOrSignatureOnPdf,
  applyProStampOnPdf,
  applyTextEditOnPdf,
  applyWatermarkOnPdf,
  buildTextPdf,
  commitSurgicalTextObject,
  createBlankPdfBytes,
  createPdfFromImageBuffers,
  deletePdfPageAt,
  embedInvisibleOcrLayerOnPage,
  extractAllTextAndItems,
  extractPageRangeBuffer,
  insertBlankPageAt,
  loadPdfJsDoc,
  mergePdfBuffers,
  movePdfPage,
  rotatePdfPage,
  updatePdfMetadata,
} from "./pdfEngine";
import {
  isTauriRuntime,
  pickOpenImagePaths,
  pickOpenPdfPaths,
  pickOutputFolder,
  pickSavePath,
  rustAiQuery,
  rustDetectCli,
  rustBatchProcess,
  rustComparePdfs,
  rustExtractTablesCsv,
  rustInspectPdfBytes,
  rustOptimizePdf,
  rustOptimizePro,
  rustProtectPdf,
  rustUnlockPdf,
  rustGeneratePassword,
  rustReadPdfPath,
  rustScanPii,
  rustWriteBinaryFile,
  rustWriteTextFile,
} from "./rustBridge";
import type {
  AiConfig,
  BatchSummary,
  ChatAttachment,
  PendingObj,
  DocTab,
  EditorTool,
  PageTextItemInput,
  PdfDiffResult,
} from "./types";

const SAVED_AI_KEY = "librepdf_ai_config_v2";

const WHITE_COVER_WARNING =
  " ⚠ No se pudo localizar el texto original en el flujo del PDF; se cubrió con un recuadro blanco (puede tapar líneas o fondos). Usa Deshacer si no te convence.";

function loadInitialAiConfig(): AiConfig {
  try {
    const raw = localStorage.getItem(SAVED_AI_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {
    provider: "local_rust",
    api_key: "",
    model: "bm25-textrank-rust",
    base_url: "",
  };
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [tabs, setTabs] = useState<DocTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const pdfJsCacheRef = useRef<Record<string, pdfjsLib.PDFDocumentProxy>>({});
  const [, forceRender] = useState(0);

  const [activeTool, setActiveTool] = useState<EditorTool>("edit_text");
  const [toolColor, setToolColor] = useState("#ef4444");
  const [strokeWidth, setStrokeWidth] = useState(2.5);
  const [stampLabel, setStampLabel] = useState("APROBADO");
  const [selectedTextObj, setSelectedTextObj] = useState<SelectedTextObjectState | null>(null);

  const [leftTab, setLeftTab] = useState<"pages" | "bookmarks" | "rust">("pages");
  const [rightTab, setRightTab] = useState<"text" | "ai" | "pii" | "diff" | "batch" | "forms">("ai");
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusMsg, setStatusMsg] = useState("Motor Nativo Rust + MuPDF/PDF.js listo");
  const [ocrStatus, setOcrStatus] = useState<string | null>(null);

  // IA y Modales
  const [aiConfig, setAiConfig] = useState<AiConfig>(loadInitialAiConfig);
  const [showAiSettings, setShowAiSettings] = useState(false);
  const [showConvert, setShowConvert] = useState(false);
  const [showRecentMenu, setShowRecentMenu] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  const [templates, setTemplates] = useState<{ name: string; text: string }[]>(() => {
    try { return JSON.parse(localStorage.getItem("librepdf_prompt_templates") || "[]"); } catch { return []; }
  });
  const [pending, setPending] = useState<PendingObj | null>(null);
  const [formFields, setFormFields] = useState<Pro.FormFieldInfo[]>([]);
  const [formMode, setFormMode] = useState<FormMode>("fill");
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [selectedField, setSelectedField] = useState<string | null>(null);
  const [newField, setNewField] = useState<NewFieldSpec>(defaultNewField);
  const formImportRef = useRef<HTMLInputElement>(null);
  const [agentMode, setAgentMode] = useState<boolean>(() => {
    try { return localStorage.getItem("librepdf_agent_mode") !== "0"; } catch { return true; }
  });
  const tabsRef = useRef<DocTab[]>([]);
  const activeTabIdRef = useRef<string | null>(null);
  const latestRef = useRef<any>({});
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>(getRecentFiles);
  const [chatInput, setChatInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [dragOverChat, setDragOverChat] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [aiElapsed, setAiElapsed] = useState(0);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [translateLang, setTranslateLang] = useState("Inglés");

  // Modal de edición de texto
  const [textModalState, setTextModalState] = useState<{
    open: boolean;
    isExisting: boolean;
    pageNumber: number;
    box: { x: number; y: number; width: number; height: number };
    initialText: string;
    initialFontSize: number;
  } | null>(null);

  // Modal de firma
  const [sigTarget, setSigTarget] = useState<{
    pageNumber: number;
    box: { x: number; y: number; width: number; height: number };
  } | null>(null);

  // Selección de hallazgos PII
  const [selectedPiiIds, setSelectedPiiIds] = useState<Set<string>>(new Set());

  // Estado Diff 2 PDFs
  const [diffResult, setDiffResult] = useState<PdfDiffResult | null>(null);
  const [diffSecondName, setDiffSecondName] = useState<string>("");
  const [diffBusy, setDiffBusy] = useState(false);

  // Estado Batch Multihilo Rust
  const [batchFiles, setBatchFiles] = useState<string[]>([]);
  const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  // Inputs ocultos de respaldo para modo navegador
  const fallbackPdfInputRef = useRef<HTMLInputElement | null>(null);
  const fallbackImgInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImageBoxRef = useRef<{
    pageNumber: number;
    box: { x: number; y: number; width: number; height: number };
  } | null>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId) || null;
  const activePdfDoc = activeTab ? pdfJsCacheRef.current[activeTab.id] || null : null;

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const saveAiConfig = (cfg: AiConfig) => {
    setAiConfig(cfg);
    try {
      localStorage.setItem(SAVED_AI_KEY, JSON.stringify(cfg));
    } catch {}
  };

  // Atajos globales de teclado
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleOpenPdf();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (e.shiftKey) handleSavePdf(true);
        else handleSavePdf(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA") return;
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA") return;
        e.preventDefault();
        handleRedo();
      } else if (e.key === "Delete" && selectedTextObj && !selectedTextObj.isEditingInline) {
        if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA") return;
        e.preventDefault();
        handleDeleteSelectedTextObject(selectedTextObj);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  // Hidrata un Uint8Array de PDF en PDF.js + extrae texto/coordenadas + inspecciona AST en Rust
  const hydrateAndCreateTab = async (
    name: string,
    filePath: string | null,
    bytes: Uint8Array,
    preInspection?: DocTab["inspection"],
    modified = false
  ) => {
    setStatusMsg(`Cargando ${name}...`);
    const id = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let pdfDoc!: Awaited<ReturnType<typeof loadPdfJsDoc>>;
    try {
      pdfDoc = await loadPdfJsDoc(bytes);
    } catch (e: any) {
      if (String(e?.name || e).includes("Password")) {
        // PDF protegido: pedir contraseña y abrir una copia descifrada en memoria
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          const r = await askForm({
            title: "Documento protegido",
            description: `"${name}" tiene contraseña. Se abrirá una copia descifrada en memoria; al guardar quedará SIN contraseña (usa Herramientas → Proteger con contraseña para volver a cifrarla).`,
            submitLabel: "Abrir",
            fields: [{ key: "pw", label: attempt ? "Contraseña incorrecta, intenta de nuevo" : "Contraseña", type: "text", placeholder: "Contraseña del PDF" }],
          });
          if (!r) { setStatusMsg("Apertura cancelada"); return; }
          try {
            bytes = await rustUnlockPdf(bytes, String(r.pw));
            pdfDoc = await loadPdfJsDoc(bytes);
            ok = true;
          } catch { /* reintentar */ }
        }
        if (!ok) { toast("No se pudo abrir: contraseña incorrecta.", "error"); return; }
        modified = true;
      } else throw e;
    }
    const { pagesText, textItems } = await extractAllTextAndItems(pdfDoc);
    const inspection = preInspection || (await rustInspectPdfBytes(bytes));

    pdfJsCacheRef.current[id] = pdfDoc;

    const newTab: DocTab = {
      id,
      name,
      filePath,
      pdfBytes: bytes,
      undoStack: [],
      redoStack: [],
      modified,
      pageCount: pdfDoc.numPages,
      currentPage: 1,
      zoom: 1.15,
      pagesText,
      textItems,
      ocrPagesDone: [],
      customBookmarks: inspection?.bookmarks ? [...inspection.bookmarks] : [],
      inspection,
      piiFindings: [],
      chatHistory: [
        {
          id: "welcome_ai",
          role: "assistant",
          content: `Documento "${name}" cargado (${pdfDoc.numPages} pág.). Pregúntame lo que quieras sobre su contenido, pide un resumen ejecutivo, traduce una página o extrae sus tablas a Excel.`,
        },
      ],
    };

    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(id);
    setStatusMsg(
      `Listo: ${name} · ${pdfDoc.numPages} pág.${
        inspection ? ` · Parseado en Rust en ${inspection.parse_time_ms} ms` : ""
      }`
    );
  };

  // Actualiza el PDF de la pestaña activa guardando instantánea en la pila de Deshacer
  const commitPdfMutation = async (newBytes: Uint8Array, actionLabel: string) => {
    if (!activeTab) return;
    const tabId = activeTab.id;
    const prevBytes = activeTab.pdfBytes;
    const pdfDoc = await loadPdfJsDoc(newBytes);
    const { pagesText, textItems } = await extractAllTextAndItems(pdfDoc);
    const inspection = await rustInspectPdfBytes(newBytes);
    pdfJsCacheRef.current[tabId] = pdfDoc;

    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const undoStack = [...t.undoStack, prevBytes].slice(-25);
        return {
          ...t,
          pdfBytes: newBytes,
          undoStack,
          redoStack: [],
          modified: true,
          pageCount: pdfDoc.numPages,
          currentPage: Math.min(t.currentPage, pdfDoc.numPages),
          pagesText,
          textItems,
          inspection: inspection || t.inspection,
        };
      })
    );
    forceRender((n) => n + 1);
    setStatusMsg(`${actionLabel} aplicado (Ctrl+Z para deshacer)`);
  };

  const handleUndo = async () => {
    if (!activeTab || activeTab.undoStack.length === 0) return;
    const tabId = activeTab.id;
    const prevBytes = activeTab.undoStack[activeTab.undoStack.length - 1];
    const pdfDoc = await loadPdfJsDoc(prevBytes);
    const { pagesText, textItems } = await extractAllTextAndItems(pdfDoc);
    pdfJsCacheRef.current[tabId] = pdfDoc;

    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        return {
          ...t,
          pdfBytes: prevBytes,
          undoStack: t.undoStack.slice(0, -1),
          redoStack: [...t.redoStack, t.pdfBytes],
          modified: true,
          pageCount: pdfDoc.numPages,
          currentPage: Math.min(t.currentPage, pdfDoc.numPages),
          pagesText,
          textItems,
        };
      })
    );
    forceRender((n) => n + 1);
    setStatusMsg("Cambio deshecho");
  };

  const handleRedo = async () => {
    if (!activeTab || activeTab.redoStack.length === 0) return;
    const tabId = activeTab.id;
    const nextBytes = activeTab.redoStack[activeTab.redoStack.length - 1];
    const pdfDoc = await loadPdfJsDoc(nextBytes);
    const { pagesText, textItems } = await extractAllTextAndItems(pdfDoc);
    pdfJsCacheRef.current[tabId] = pdfDoc;

    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        return {
          ...t,
          pdfBytes: nextBytes,
          undoStack: [...t.undoStack, t.pdfBytes],
          redoStack: t.redoStack.slice(0, -1),
          modified: true,
          pageCount: pdfDoc.numPages,
          currentPage: Math.min(t.currentPage, pdfDoc.numPages),
          pagesText,
          textItems,
        };
      })
    );
    forceRender((n) => n + 1);
    setStatusMsg("Cambio rehecho");
  };

  // ------------------------------------------------------------------
  // Abrir, Crear, Guardar
  // ------------------------------------------------------------------
  // Abre un archivo por ruta (diálogo o historial de recientes) y lo registra en el historial
  const openPathInTab = async (p: string) => {
    setShowRecentMenu(false);
    const already = tabs.find((t) => t.filePath && t.filePath.toLowerCase() === p.toLowerCase());
    if (already) {
      setActiveTabId(already.id);
      return;
    }
    try {
      const loaded = await rustReadPdfPath(p);
      await hydrateAndCreateTab(loaded.file_name, loaded.path, loaded.bytes, loaded.inspection, false);
      setRecentFiles(
        addRecentFile({ path: loaded.path, name: loaded.file_name, pages: loaded.inspection?.page_count })
      );
    } catch (err: any) {
      if (await askConfirm(`No se pudo abrir:\n${p}\n\n${String(err)}\n\n¿Quitarlo del historial de recientes?`, { okLabel: "Quitar" })) {
        setRecentFiles(removeRecentFile(p));
      }
    }
  };

  // ------------------------------------------------------------------
  // Conversiones: Imagen → PDF editable/buscable/Word, PDF → Word/Excel/PNG/TXT
  // ------------------------------------------------------------------
  const readImagesFromDisk = async (): Promise<{ name: string; bytes: Uint8Array; isPng: boolean }[]> => {
    if (!isTauriRuntime()) {
      alert("Disponible en la aplicación de escritorio.");
      return [];
    }
    const paths = await pickOpenImagePaths(true);
    if (!paths) return [];
    const out: { name: string; bytes: Uint8Array; isPng: boolean }[] = [];
    for (const p of paths) {
      const l = await rustReadPdfPath(p);
      out.push({ name: l.file_name, bytes: l.bytes, isPng: p.toLowerCase().endsWith(".png") });
    }
    return out;
  };

  const runConversion = async (action: ConvertAction) => {
    setShowConvert(false);
    const progress = (m: string) => setOcrStatus(m);

    try {
      if (action.startsWith("img_")) {
        const imgs = await readImagesFromDisk();
        if (imgs.length === 0) return;

        const pages: OcrPage[] = [];
        for (let i = 0; i < imgs.length; i++) {
          pages.push(
            await ocrImageToPage(imgs[i].bytes, imgs[i].isPng, `Imagen ${i + 1}/${imgs.length}`, progress)
          );
        }
        const baseName = imgs[0].name.replace(/\.[^.]+$/, "");
        const totalLines = pages.reduce((s, pg) => s + pg.lines.length, 0);

        if (totalLines === 0 && action !== "img_to_pdf_searchable") {
          alert("No se reconoció texto en la(s) imagen(es). Prueba con una foto más nítida y derecha.");
          return;
        }

        if (action === "img_to_word") {
          progress("Generando documento Word...");
          const bytes = await buildDocxFromOcrPages(pages);
          const out = await pickSavePath(`${baseName}.docx`, "docx");
          if (!out) return;
          await rustWriteBinaryFile(out, bytes);
          setStatusMsg(`Word creado: ${out} (${totalLines} líneas reconocidas)`);
        } else {
          const mode = action === "img_to_pdf_editable" ? "editable" : "searchable";
          progress("Generando PDF...");
          const bytes = await buildPdfFromOcrPages(pages, mode);
          await hydrateAndCreateTab(
            `${baseName}_${mode === "editable" ? "editable" : "buscable"}.pdf`,
            null,
            bytes,
            undefined,
            true
          );
          setStatusMsg(
            `PDF ${mode === "editable" ? "editable" : "buscable"} creado (${totalLines} líneas reconocidas). Guárdalo con Ctrl+S.`
          );
        }
        return;
      }

      if (!activeTab || !activePdfDoc) return;
      const base = activeTab.name.replace(/\.pdf$/i, "");
      const isScanned = activeTab.textItems.length < 5;

      switch (action) {
        case "pdf_to_word": {
          let bytes: Uint8Array;
          if (isScanned) {
            const pages = await ocrPdfToPages(activePdfDoc, progress);
            progress("Generando documento Word...");
            bytes = await buildDocxFromOcrPages(pages);
          } else {
            progress("Generando documento Word...");
            bytes = await buildDocxFromTextItems(activeTab.textItems, activeTab.pageCount);
          }
          const out = await pickSavePath(`${base}.docx`, "docx");
          if (!out) return;
          await rustWriteBinaryFile(out, bytes);
          setStatusMsg(`Word guardado en: ${out}`);
          break;
        }
        case "pdf_scan_to_editable": {
          const pages = await ocrPdfToPages(activePdfDoc, progress);
          const totalLines = pages.reduce((s, pg) => s + pg.lines.length, 0);
          if (totalLines === 0) {
            alert("No se reconoció texto en el documento.");
            return;
          }
          progress("Generando PDF editable...");
          const bytes = await buildPdfFromOcrPages(pages, "editable");
          await hydrateAndCreateTab(`${base}_editable.pdf`, null, bytes, undefined, true);
          setStatusMsg(`PDF editable creado (${totalLines} líneas reconocidas). Guárdalo con Ctrl+S.`);
          break;
        }
        case "pdf_to_excel":
          await handleExtractTablesToCsv(false);
          break;
        case "pdf_to_png": {
          const folder = await pickOutputFolder();
          if (!folder) return;
          for (let p = 1; p <= activeTab.pageCount; p++) {
            progress(`Exportando página ${p} de ${activeTab.pageCount}...`);
            const png = await renderPdfPageToPng(activePdfDoc, p, 2);
            await rustWriteBinaryFile(`${folder}\\${base}_pag_${String(p).padStart(2, "0")}.png`, png);
          }
          setStatusMsg(`${activeTab.pageCount} imagen(es) PNG guardadas en: ${folder}`);
          break;
        }
        case "pdf_to_txt": {
          const txt = activeTab.pagesText
            .map((t, i) => `--- Página ${i + 1} ---\n${t.replace(/ \| /g, "\t")}`)
            .join("\n\n");
          const out = await pickSavePath(`${base}.txt`, "txt");
          if (!out) return;
          await rustWriteTextFile(out, txt);
          setStatusMsg(`Texto guardado en: ${out}`);
          break;
        }
      }
    } catch (err: any) {
      alert(`Error en la conversión:\n${String(err)}`);
    } finally {
      setOcrStatus(null);
    }
  };

  const handleOpenPdf = async () => {
    if (isTauriRuntime()) {
      const paths = await pickOpenPdfPaths(true);
      if (!paths) return;
      for (const p of paths) {
        await openPathInTab(p);
      }
    } else {
      fallbackPdfInputRef.current?.click();
    }
  };

  const handleCreateBlank = async () => {
    const r = await askForm({ title: "Nuevo PDF en blanco", fields: [{ key: "n", label: "¿Cuántas páginas en blanco (A4)?", type: "number", value: 1 }], submitLabel: "Crear" });
    if (!r) return;
    const count = Math.max(1, Math.min(100, parseInt(r.n, 10) || 1));
    const bytes = await createBlankPdfBytes(count);
    await hydrateAndCreateTab("Nuevo_Documento.pdf", null, bytes, undefined, true);
  };

  const handleCreateFromImages = async () => {
    if (isTauriRuntime()) {
      const paths = await pickOpenImagePaths(true);
      if (!paths || paths.length === 0) return;
      const imgs: { bytes: Uint8Array; isPng: boolean }[] = [];
      for (const p of paths) {
        const loaded = await rustReadPdfPath(p);
        imgs.push({
          bytes: loaded.bytes,
          isPng: p.toLowerCase().endsWith(".png"),
        });
      }
      const pdfBytes = await createPdfFromImageBuffers(imgs);
      await hydrateAndCreateTab("Imagenes_Convertidas.pdf", null, pdfBytes, undefined, true);
    } else {
      pendingImageBoxRef.current = null;
      fallbackImgInputRef.current?.click();
    }
  };

  const handleSavePdf = async (saveAs = false) => {
    if (!activeTab) return;
    if (isTauriRuntime()) {
      let targetPath = activeTab.filePath;
      if (saveAs || !targetPath) {
        targetPath = await pickSavePath(activeTab.name || "documento_editado.pdf", "pdf");
        if (!targetPath) return;
      }
      try {
        const written = await rustWriteBinaryFile(targetPath, activeTab.pdfBytes);
        const newName = targetPath.split(/[\\/]/).pop() || activeTab.name;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === activeTab.id
              ? { ...t, filePath: targetPath, name: newName, modified: false }
              : t
          )
        );
        setRecentFiles(addRecentFile({ path: targetPath, name: newName, pages: activeTab.pageCount }));
        setStatusMsg(`Guardado en disco por Rust: ${targetPath} (${(written / 1024).toFixed(1)} KB)`);
      } catch (err: any) {
        alert(`Error al guardar:\n${String(err)}`);
      }
    } else {
      const blob = new Blob([activeTab.pdfBytes as unknown as BlobPart], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = activeTab.name;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const scrollToPage = (pageNo: number) => {
    if (!activeTab) return;
    const clamped = Math.max(1, Math.min(activeTab.pageCount, pageNo));
    setTabs((prev) =>
      prev.map((t) => (t.id === activeTab.id ? { ...t, currentPage: clamped } : t))
    );
    const el = document.getElementById(`pdf-page-${clamped}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const fitZoom = async (mode: "width" | "page") => {
    if (!activeTab || !activePdfDoc) return;
    const stage = document.querySelector(".canvas-stage") as HTMLElement | null;
    if (!stage) return;
    const vp = (await activePdfDoc.getPage(activeTab.currentPage)).getViewport({ scale: 1 });
    const availW = stage.clientWidth - 56;
    const availH = stage.clientHeight - 56;
    setZoom(mode === "width" ? availW / vp.width : Math.min(availW / vp.width, availH / vp.height));
  };

  const setZoom = (newZoom: number) => {
    if (!activeTab) return;
    const z = Math.max(0.35, Math.min(3.5, Math.round(newZoom * 100) / 100));
    setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, zoom: z } : t)));
  };

  // ------------------------------------------------------------------
  // Acciones interactivas sobre la página del PDF (Selector estilo Master PDF Editor)
  // ------------------------------------------------------------------
  const handleSelectExistingItem = (item: PageTextItemInput, startInlineEdit: boolean) => {
    const objState: SelectedTextObjectState = {
      id: item.id,
      page: item.page,
      originalText: item.text,
      currentText: item.text,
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
      isEditingInline: startInlineEdit,
    };
    setSelectedTextObj(objState);
    setShowRight(true);
    setRightTab("text");
    setStatusMsg(
      `Text | Characters: ${item.text.length} | Font: ${objState.rawPdfFontName} (${objState.fontSize}pt) | Font type: ${objState.detectedFontType} | ${
        objState.isEmbedded ? "Font Embedded" : "System Font"
      }`
    );
  };

  const handleCommitSelectedTextObject = async (obj: SelectedTextObjectState) => {
    if (!activeTab) return;
    // Evitar mutación innecesaria si nada cambió
    const nothingChanged =
      obj.currentText === obj.originalText &&
      Math.abs(obj.x - obj.origPdfX) < 0.4 &&
      obj.charSpacing === 0 &&
      obj.wordSpacing === 0 &&
      obj.opacity === 100 &&
      obj.fillColor === "#000000" &&
      obj.renderMode === "fill";
    if (nothingChanged) {
      setSelectedTextObj({ ...obj, isEditingInline: false });
      return;
    }

    try {
      const { bytes, erasedGlyphs, usedWhiteCover } = await commitSurgicalTextObject(activeTab.pdfBytes, obj, false);
      setSelectedTextObj(null);
      await commitPdfMutation(
        bytes,
        `Objeto de texto actualizado (${obj.fontFamily} ${obj.fontSize}pt · ${erasedGlyphs} glifos editados en flujo /Contents)` + (usedWhiteCover ? WHITE_COVER_WARNING : "")
      );
    } catch (err: any) {
      alert(`Error al actualizar objeto de texto:\n${String(err)}`);
    }
  };

  const handleDeleteSelectedTextObject = async (obj: SelectedTextObjectState) => {
    if (!activeTab) return;
    try {
      const { bytes, erasedGlyphs, usedWhiteCover } = await commitSurgicalTextObject(activeTab.pdfBytes, obj, true);
      setSelectedTextObj(null);
      await commitPdfMutation(
        bytes,
        `Objeto de texto eliminado del flujo PDF (${erasedGlyphs} glifos removidos conservando bordes de tabla)` + (usedWhiteCover ? WHITE_COVER_WARNING : "")
      );
    } catch (err: any) {
      alert(String(err));
    }
  };

  const handleBoxAction = async (
    pageNumber: number,
    box: { x: number; y: number; width: number; height: number },
    pts?: { start: { x: number; y: number }; end: { x: number; y: number } }
  ) => {
    if (!activeTab) return;

    // ---- Herramientas Pro de anotación ----
    if (activeTool === "underline" || activeTool === "strike") {
      if (box.width < 4) return;
      await runPro(activeTool === "underline" ? "Subrayado" : "Tachado", (b) =>
        Pro.addMarkupAnnotation(b, { page: pageNumber, ...box, height: Math.max(box.height, 12), kind: activeTool === "underline" ? "Underline" : "StrikeOut", colorHex: toolColor })
      );
      return;
    }
    if (activeTool === "line" || activeTool === "arrow") {
      if (!pts || Math.hypot(pts.end.x - pts.start.x, pts.end.y - pts.start.y) < 6) return;
      await runPro(activeTool === "line" ? "Línea" : "Flecha", (b) =>
        Pro.addShape(b, { page: pageNumber, kind: activeTool as "line" | "arrow", x1: pts.start.x, y1: pts.start.y, x2: pts.end.x, y2: pts.end.y, colorHex: toolColor, width: strokeWidth })
      );
      return;
    }
    if (activeTool === "ellipse") {
      if (box.width < 6 || box.height < 6) return;
      await runPro("Elipse", (b) =>
        Pro.addShape(b, { page: pageNumber, kind: "ellipse", x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height, colorHex: toolColor, width: strokeWidth })
      );
      return;
    }
    if (activeTool === "note") {
      setDialog({
        title: "Nota adhesiva (comentario)",
        description: "Se guarda como comentario real del PDF: aparece en Acrobat y otros visores.",
        fields: [{ key: "text", label: "Texto del comentario", type: "textarea" }],
        onSubmit: async (v) => {
          if (!String(v.text).trim()) return;
          await runPro("Nota", (b) => Pro.addNoteAnnotation(b, { page: pageNumber, x: box.x, y: box.y, text: String(v.text) }));
        },
      });
      return;
    }
    if (activeTool === "link") {
      if (box.width < 6 || box.height < 6) return;
      setDialog({
        title: "Insertar enlace",
        description: "Escribe una dirección web, o un número de página para saltar dentro del documento.",
        fields: [{ key: "dest", label: "URL o número de página", type: "text", placeholder: "https://… o 3" }],
        onSubmit: async (v) => {
          const d = String(v.dest).trim();
          if (!d) return;
          const isPage = /^\d+$/.test(d);
          await runPro("Enlace", (b) =>
            Pro.addLinkAnnotation(b, { page: pageNumber, ...box, url: isPage ? undefined : /^[a-z]+:/i.test(d) ? d : `https://${d}`, toPage: isPage ? +d : undefined })
          );
        },
      });
      return;
    }
    if (activeTool === "form_field") {
      try {
        await commitPdfMutation(await Pro.createFormField(activeTab!.pdfBytes, fieldSpecFromDraft(newField, box, pageNumber)), "Campo de formulario creado");
        setShowRight(true);
        setRightTab("forms");
        setFormMode("design");
        // radio: se mantiene la herramienta para añadir más opciones al grupo
        if (newField.kind !== "radio") setActiveTool("pan");
        else setNewField((n) => ({ ...n, label: "" }));
      } catch (e: any) {
        toast(String(e?.message || e), "error");
      }
      return;
    }

    if (activeTool === "add_text" || activeTool === "edit_text") {
      setTextModalState({
        open: true,
        isExisting: activeTool === "edit_text",
        pageNumber,
        box: {
          x: box.x,
          y: box.y,
          width: Math.max(box.width, 120),
          height: Math.max(box.height, 18),
        },
        initialText: "",
        initialFontSize: 13,
      });
      return;
    }

    if (activeTool === "highlight" || activeTool === "redact" || activeTool === "rect") {
      if (box.width < 4 || box.height < 4) return;
      const updated = await applyHighlightOrRectOnPdf(activeTab.pdfBytes, {
        pageNumber,
        ...box,
        mode: activeTool,
        colorHex: activeTool === "highlight" ? "#facc15" : toolColor,
        strokeWidth,
      });
      await commitPdfMutation(
        updated,
        activeTool === "highlight" ? "Resaltado" : activeTool === "redact" ? "Censura" : "Recuadro"
      );
      return;
    }

    if (activeTool === "signature") {
      setSigTarget({
        pageNumber,
        box: {
          x: box.x,
          y: box.y,
          width: Math.max(box.width, 175),
          height: Math.max(box.height, 75),
        },
      });
      return;
    }

    if (activeTool === "stamp") {
      const stampColors: Record<string, string> = {
        APROBADO: "#059669",
        PAGADO: "#0284c7",
        CONFIDENCIAL: "#dc2626",
        URGENTE: "#d97706",
        REVISADO: "#7c3aed",
      };
      setPending({ kind: "stamp", page: pageNumber, x: box.x, y: box.y, width: 140, height: 44, label: stampLabel, color: stampColors[stampLabel] || "#dc2626" });
      setStatusMsg("Arrastra el sello a su lugar y pulsa Aplicar");
      return;
    }

    if (activeTool === "image") {
      const targetBox = {
        x: box.x,
        y: box.y,
        width: Math.max(box.width, 160),
        height: Math.max(box.height, 120),
      };
      if (isTauriRuntime()) {
        const paths = await pickOpenImagePaths(false);
        if (!paths || !paths[0]) return;
        const loaded = await rustReadPdfPath(paths[0]);
        await startPendingImage(loaded.bytes, paths[0].toLowerCase().endsWith(".png"), pageNumber, targetBox, "image");
      } else {
        pendingImageBoxRef.current = { pageNumber, box: targetBox };
        fallbackImgInputRef.current?.click();
      }
    }
  };

  // ------------------------------------------------------------------
  // Objetos flotantes (imagen / firma / sello): se colocan, se mueven y luego se aplican
  // ------------------------------------------------------------------
  const startPendingImage = async (bytes: Uint8Array, isPng: boolean, page: number, box: { x: number; y: number; width: number; height: number }, kind: "image" | "signature") => {
    const mime = isPng ? "image/png" : "image/jpeg";
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    let w = Math.max(box.width, 120);
    let h = Math.max(box.height, 60);
    try {
      const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
      const ratio = bmp.width / bmp.height;
      w = Math.max(box.width, 140);
      h = w / ratio;
    } catch {}
    setPending({ kind, page, x: box.x, y: box.y, width: w, height: h, imageBytes: bytes, isPng, previewUrl: url });
    setStatusMsg("Arrastra para mover, usa la esquina azul para cambiar el tamaño y pulsa Aplicar");
  };

  const applyPending = async () => {
    if (!pending || !activeTab) return;
    const pd = pending;
    setPending(null);
    try {
      if (pd.kind === "stamp") {
        const updated = await applyProStampOnPdf(activeTab.pdfBytes, { pageNumber: pd.page, x: pd.x, y: pd.y, label: pd.label || "SELLO", colorHex: pd.color || "#dc2626" });
        await commitPdfMutation(updated, `Sello ${pd.label}`);
      } else {
        const updated = await applyImageOrSignatureOnPdf(activeTab.pdfBytes, {
          pageNumber: pd.page, x: pd.x, y: pd.y, width: pd.width, height: pd.height,
          imageBytes: pd.imageBytes!, isPng: !!pd.isPng,
        });
        await commitPdfMutation(updated, pd.kind === "signature" ? "Firma insertada" : "Imagen insertada");
      }
    } catch (err: any) {
      alert(String(err));
    }
  };

  // ------------------------------------------------------------------
  // Herramientas Pro (estilo Acrobat Pro): diálogos y acciones
  // ------------------------------------------------------------------
  const runPro = async (label: string, fn: (bytes: Uint8Array) => Promise<Uint8Array>) => {
    if (!activeTab) return;
    try {
      await commitPdfMutation(await fn(activeTab.pdfBytes), label);
    } catch (err: any) {
      alert(`${label}: ${String(err?.message || err)}`);
    }
  };

  const openHeaderFooterDialog = () => {
    if (!activeTab) return;
    setDialog({
      title: "Encabezado, pie de página y numeración",
      description: "Variables: {n} número de página, {total} total, {fecha} fecha de hoy, {archivo} nombre del archivo.",
      submitLabel: "Aplicar a las páginas",
      fields: [
        { key: "header", label: "Encabezado (centrado arriba)", type: "text", placeholder: "Ej. CONFIDENCIAL" },
        { key: "footer", label: "Pie de página (izquierda abajo)", type: "text", placeholder: "Ej. {archivo} · {fecha}" },
        { key: "num", label: "Numeración", type: "select", value: "Página {n} de {total}", options: [
          { value: "", label: "Sin numeración" },
          { value: "Página {n} de {total}", label: "Página 1 de 10" },
          { value: "{n}", label: "1" },
          { value: "{n} / {total}", label: "1 / 10" },
          { value: "- {n} -", label: "- 1 -" },
        ] },
        { key: "pos", label: "Posición del número", type: "select", value: "footer-center", options: [
          { value: "footer-center", label: "Pie, centro" },
          { value: "footer-right", label: "Pie, derecha" },
          { value: "footer-left", label: "Pie, izquierda" },
          { value: "header-right", label: "Encabezado, derecha" },
        ] },
        { key: "start", label: "Empezar a numerar en", type: "number", value: 1 },
        { key: "pages", label: "Páginas (vacío = todas)", type: "text", placeholder: "Ej. 2-10" },
      ],
      onSubmit: async (v) => {
        await runPro("Encabezado/pie/numeración", (b) =>
          Pro.addHeaderFooter(b, {
            header: v.header, footer: v.footer, pageNumberFormat: v.num || undefined,
            numberPosition: v.pos, startAt: Number(v.start) || 1, pages: v.pages, fileName: activeTab.name.replace(/\.pdf$/i, ""),
          })
        );
      },
    });
  };

  const openCropDialog = () => {
    if (!activeTab) return;
    setDialog({
      title: "Recortar páginas",
      description: "Quita margen en puntos (72 pt = 1 pulgada ≈ 2.54 cm) desde cada borde. No borra el contenido: ajusta el área visible.",
      fields: [
        { key: "top", label: "Arriba", type: "number", value: 20 },
        { key: "bottom", label: "Abajo", type: "number", value: 20 },
        { key: "left", label: "Izquierda", type: "number", value: 20 },
        { key: "right", label: "Derecha", type: "number", value: 20 },
        { key: "pages", label: "Páginas (vacío = todas)", type: "text" },
      ],
      onSubmit: async (v) =>
        runPro("Recorte de páginas", (b) =>
          Pro.cropPages(b, { top: +v.top || 0, bottom: +v.bottom || 0, left: +v.left || 0, right: +v.right || 0, pages: v.pages })
        ),
    });
  };

  const openSanitizeDialog = () => {
    if (!activeTab) return;
    setDialog({
      title: "Sanitizar documento",
      description: "Elimina información oculta antes de compartir el PDF.",
      submitLabel: "Sanitizar",
      fields: [
        { key: "metadata", label: "Metadatos (título, autor, productor, XMP)", type: "checkbox", value: true },
        { key: "javascript", label: "JavaScript y acciones automáticas", type: "checkbox", value: true },
        { key: "attachments", label: "Archivos incrustados", type: "checkbox", value: true },
        { key: "annotations", label: "Anotaciones y comentarios", type: "checkbox", value: false },
        { key: "bookmarks", label: "Marcadores", type: "checkbox", value: false },
      ],
      onSubmit: async (v) => {
        let removed: string[] = [];
        await runPro("Sanitizar", async (b) => {
          const r = await Pro.sanitizePdf(b, v);
          removed = r.removed;
          return r.bytes;
        });
        setStatusMsg(`Sanitizado: se eliminó ${removed.join(", ")}`);
      },
    });
  };

  const openSplitDialog = () => {
    if (!activeTab) return;
    setDialog({
      title: "Dividir documento",
      description: "Crea varios PDF con N páginas cada uno y los abre en pestañas nuevas.",
      fields: [{ key: "n", label: "Páginas por archivo", type: "number", value: 1 }],
      onSubmit: async (v) => {
        const parts = await Pro.splitEveryN(activeTab.pdfBytes, Math.max(1, Math.floor(+v.n || 1)));
        const base = activeTab.name.replace(/\.pdf$/i, "");
        for (const p of parts.slice(0, 12)) await hydrateAndCreateTab(`${base}_${p.name}`, null, p.bytes, undefined, true);
        setStatusMsg(`Dividido en ${parts.length} archivo(s)${parts.length > 12 ? " (se abrieron los primeros 12)" : ""}`);
      },
    });
  };

  const openPropertiesDialog = async () => {
    if (!activeTab) return;
    const props = await Pro.documentProperties(activeTab.pdfBytes);
    setDialog({
      title: "Propiedades del documento",
      description: Object.entries(props).map(([k, v]) => `${k}: ${v}`).join("\n"),
      submitLabel: "Cerrar",
      fields: [],
      onSubmit: () => {},
    });
  };

  const handleAttachFileToPdf = async () => {
    if (!activeTab) return;
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const data = new Uint8Array(await f.arrayBuffer());
      await runPro("Archivo adjuntado al PDF", (b) => Pro.embedFileInPdf(b, { name: f.name, data, mime: f.type }));
    };
    input.click();
  };

  const refreshFormFields = async (bytes: Uint8Array) => {
    const f = await Pro.listFormFields(bytes);
    setFormFields(f);
    setFormValues(Object.fromEntries(f.map((x) => [x.name, x.value])));
  };

  const openFormPanel = (mode: FormMode) => {
    setShowRight(true);
    setRightTab("forms");
    setFormMode(mode);
    if (activeTab) refreshFormFields(activeTab.pdfBytes);
    else toast("Abre un PDF para usar los formularios.", "info");
  };

  const startDrawField = (kind?: NewFieldSpec["kind"]) => {
    if (kind) setNewField((n) => ({ ...n, kind }));
    openFormPanel("design");
    setActiveTool("form_field");
    setStatusMsg("Arrastra sobre la página para dibujar el campo");
  };

  const fieldSpecFromDraft = (n: NewFieldSpec, box: { x: number; y: number; width: number; height: number }, page: number): Pro.FormFieldSpec => ({
    kind: n.kind, page, x: box.x, y: box.y,
    width: Math.max(box.width, n.kind === "checkbox" || n.kind === "radio" ? 16 : 60),
    height: Math.max(box.height, n.kind === "multiline" ? 50 : 20),
    name: n.name || undefined, label: n.label || undefined, tooltip: n.tooltip || undefined, required: n.required,
    validation: n.validation, bg: n.bg === "#ffffff" ? undefined : n.bg, border: n.border,
    fontSize: n.fontSize || undefined, maxLength: n.maxLength || undefined,
    options: n.optionsText.trim() ? n.optionsText.split("\n").map((x) => x.trim()).filter(Boolean) : undefined,
  });

  const exportFormAnswers = async (fmt: "json" | "csv") => {
    if (!activeTab) return;
    const vals = { ...(await Pro.exportFormValues(activeTab.pdfBytes)), ...formValues };
    const text = fmt === "json" ? JSON.stringify(vals, null, 2) : "campo,valor\n" + Object.entries(vals).map(([k, v]) => `"${k.replace(/"/g, '""')}","${String(v).replace(/"/g, '""')}"`).join("\n");
    const base = activeTab.name.replace(/\.pdf$/i, "");
    if (isTauriRuntime()) {
      const path = await pickSavePath(`${base}_respuestas.${fmt}`, fmt === "json" ? "json" : "csv");
      if (!path) return;
      await rustWriteTextFile(path, text);
      toast(`Respuestas guardadas en ${path}`, "success");
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      a.download = `${base}_respuestas.${fmt}`;
      a.click();
    }
  };

  const importFormAnswers = async (file: File) => {
    try {
      const vals = JSON.parse(await file.text()) as Record<string, string>;
      await runPro("Respuestas importadas", (b) => Pro.fillFormFields(b, vals));
      toast("Respuestas importadas en el formulario.", "success");
    } catch (e: any) {
      toast(`No se pudo importar (se espera un JSON exportado por la app): ${String(e?.message || e)}`, "error");
    }
  };

  const handleFreehandAction = async (pageNumber: number, pts: { x: number; y: number }[]) => {
    if (!activeTab) return;
    const updated = await applyFreehandOnPdf(activeTab.pdfBytes, {
      pageNumber,
      points: pts,
      colorHex: toolColor,
      strokeWidth,
    });
    await commitPdfMutation(updated, "Trazo a mano alzada");
  };

  // ------------------------------------------------------------------
  // OCR Integrado (Tesseract.js WebAssembly spa+eng)
  // ------------------------------------------------------------------
  const handleRunOcrCurrentPage = async () => {
    if (!activeTab || !activePdfDoc) return;
    const tab = activeTab;
    const doc = activePdfDoc;
    const pNo = tab.currentPage;
    const existing = tab.textItems.filter((i) => i.page === pNo);
    if (existing.length > 8) {
      const r = await askForm({
        title: "Esta página ya tiene texto real",
        description: `Se detectaron ${existing.length} bloques de texto seleccionable en la página ${pNo}. El OCR solo sirve para páginas escaneadas o imágenes; con texto real, extraerlo directo es perfecto (100 % exacto) y el OCR puede empeorarlo.`,
        submitLabel: "Continuar",
        fields: [{ key: "mode", label: "¿Qué quieres hacer?", type: "select", value: "direct", options: [
          { value: "direct", label: "Extraer el texto directo (recomendado)" },
          { value: "ocr", label: "Forzar OCR de todos modos" },
        ] }],
      });
      if (!r) return;
      if (r.mode === "direct") {
        const text = existing.map((i) => i.text).join("\n");
        const textPdf = await buildTextPdf(`Texto extraído - ${tab.name} - Página ${pNo}`, text);
        await hydrateAndCreateTab(`${tab.name.replace(/\.pdf$/i, "")} - texto pág ${pNo}.pdf`, null, textPdf, undefined, true);
        toast("Texto extraído directamente del PDF (sin OCR).", "success");
        return;
      }
    }
    try {
      const done = await withTask(`Extrayendo texto (OCR) · pág. ${pNo}`, "ocr", async (t) => {
        t.update({ detail: "Preparando imagen…", progress: 0.05 });
        const page = await doc.getPage(pNo);
        const scale = 2.5;
        const vp = page.getViewport({ scale });
        const offCanvas = document.createElement("canvas");
        offCanvas.width = Math.floor(vp.width);
        offCanvas.height = Math.floor(vp.height);
        const ctx = offCanvas.getContext("2d", { willReadFrequently: true })!;
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, offCanvas.width, offCanvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        t.update({ detail: "Mejorando contraste y detectando tablas…", progress: 0.15 });
        const result = await recognizeOffline(offCanvas, (m) => {
          if (m.status === "recognizing text") t.update({ detail: `Reconociendo texto ${Math.round((m.progress || 0) * 100)}%`, progress: 0.2 + (m.progress || 0) * 0.7 });
        });
        if (t.cancelled) return null;
        const words = (result.data.words || [])
          .filter((w) => /[\p{L}\p{N}]/u.test(w.text) && w.confidence > 45)
          .map((w) => ({
            text: w.text.trim(),
            x: w.bbox.x0 / scale,
            y: w.bbox.y0 / scale,
            width: Math.max(8, (w.bbox.x1 - w.bbox.x0) / scale),
            height: Math.max(8, (w.bbox.y1 - w.bbox.y0) / scale),
          }));
        return { words, text: result.data.text.trim(), conf: result.data.confidence };
      });
      if (!done) return;
      if (!done.text) {
        toast("OCR finalizado, pero no se detectaron caracteres legibles en esta página.", "info");
        return;
      }
      const updatedBytes = await embedInvisibleOcrLayerOnPage(tab.pdfBytes, pNo, done.words);
      await commitPdfMutation(updatedBytes, `Capa OCR incrustada en Pág. ${pNo} (${done.words.length} palabras)`);
      const base = tab.name.replace(/\.pdf$/i, "");
      const textPdf = await buildTextPdf(`Texto extraído (OCR) - ${tab.name} - Página ${pNo}`, done.text);
      await hydrateAndCreateTab(`${base} - OCR pág ${pNo}.pdf`, null, textPdf, undefined, true);
      toast(`OCR listo: ${done.words.length} palabras (confianza ${Math.round(done.conf)}%). ${done.conf < 70 ? "La confianza es baja: para mejor resultado usa «OCR con IA». " : ""}Texto abierto en una pestaña nueva.`, done.conf < 70 ? "info" : "success");
    } catch (err: any) {
      toast(`Error durante el OCR: ${String(err?.message || err)}`, "error");
    }
  };

  // ------------------------------------------------------------------
  // Copiloto IA Dual + Tablas CSV + Escáner PII Rust + Diff + Batch
  // ------------------------------------------------------------------
  const sendAiTask = async (
    task: "chat" | "summarize" | "translate" | "extract_tables",
    promptText: string,
    displayUserBubble: string,
    atts: ChatAttachment[] = []
  ) => {
    if (!activeTab || aiBusy) return;
    const tabId = activeTab.id;

    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? {
              ...t,
              chatHistory: [
                ...t.chatHistory,
                {
                  id: `u_${Date.now()}`,
                  role: "user",
                  content: displayUserBubble,
                  attachments: atts.length ? atts.map((a) => ({ name: a.name, kind: a.kind, previewUrl: a.previewUrl })) : undefined,
                },
              ],
            }
          : t
      )
    );
    setAiBusy(true);

    try {
      const chatImages: ModelImage[] = [];
      for (const a of atts) chatImages.push(...(await attachmentImagesForModel(a)));
      const resp = await rustAiQuery({
        config: aiConfig,
        task,
        user_prompt: promptText + describeAttachments(atts),
        target_language: translateLang,
        current_page: activeTab.currentPage,
        pages_text: activeTab.pagesText,
        images: chatImages,
      });

      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                chatHistory: [
                  ...t.chatHistory,
                  {
                    id: `a_${Date.now()}`,
                    role: "assistant",
                    content: resp.answer,
                    citedPages: resp.cited_pages,
                    meta: `${resp.provider_used} · ${resp.elapsed_ms} ms`,
                  },
                ],
              }
            : t
        )
      );
    } catch (err: any) {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                chatHistory: [
                  ...t.chatHistory,
                  {
                    id: `err_${Date.now()}`,
                    role: "assistant",
                    content: `⚠️ ${String(err)}`,
                  },
                ],
              }
            : t
        )
      );
    } finally {
      setAiBusy(false);
    }
  };

  // OCR con IA (suscripción Claude Code, Gemini CLI, API…): transcribe la(s) página(s) como imagen
  const handleRunOcrAi = async (allPages: boolean) => {
    if (!activeTab || !activePdfDoc) return;
    if (aiConfig.provider === "local_rust") {
      toast("El OCR con IA necesita un proveedor de IA. Elige uno en ⚙️ (por ejemplo Claude Code con tu suscripción).", "error");
      setShowAiSettings(true);
      return;
    }
    const tab = activeTab;
    const doc = activePdfDoc;
    const pages = allPages ? Array.from({ length: Math.min(tab.pageCount, 30) }, (_, i) => i + 1) : [tab.currentPage];
    try {
      const parts = await withTask(`OCR con IA · ${allPages ? "documento" : "pág. " + pages[0]}`, "ai", async (t) => {
        const acc: string[] = [];
        for (let k = 0; k < pages.length; k++) {
          if (t.cancelled) break;
          const pNo = pages[k];
          t.update({ detail: `Leyendo página ${pNo} (${k + 1}/${pages.length})`, progress: k / pages.length });
          const img = await shrinkImage(await renderPdfPageToPng(doc, pNo, 2.2), "image/png");
          const resp = await rustAiQuery({
            config: aiConfig,
            task: "ocr",
            user_prompt: `Transcribe todo el texto de esta página (página ${pNo} del documento "${tab.name}").`,
            current_page: pNo,
            pages_text: [],
            images: [img],
          });
          acc.push(allPages ? `## Página ${pNo}\n${resp.answer}` : resp.answer);
        }
        return acc;
      });
      if (parts.length === 0) return;
      const base = tab.name.replace(/\.pdf$/i, "");
      const label = allPages ? "todas las páginas" : `Página ${pages[0]}`;
      const textPdf = await buildTextPdf(`Texto extraído con IA - ${tab.name} - ${label}`, parts.join("\n\n"));
      await hydrateAndCreateTab(`${base} - OCR IA${allPages ? "" : " pág " + pages[0]}.pdf`, null, textPdf, undefined, true);
      toast(`OCR con IA listo (${parts.length} pág.). Texto abierto en una pestaña nueva.`, "success");
    } catch (err: any) {
      toast(`Error en OCR con IA: ${String(err?.message || err)}`, "error");
    }
  };

  // Traducir el documento SOBRE el PDF (no en el chat): conserva fuente, tamaño, color y posición
  const translateCore = async (language: string, scope: "page" | "all", dest: "copy" | "here") => {
    const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    const doc = tab ? pdfJsCacheRef.current[tab.id] : null;
    if (!tab || !doc) return "No hay documento abierto";
    if (aiConfig.provider === "local_rust") {
      setShowAiSettings(true);
      return "Traducir necesita una IA conectada (Claude Code, Gemini, Ollama…)";
    }
    const items = tab.textItems.filter((i) => scope === "all" || i.page === tab.currentPage);
    let summary = "";
    await withTask(`Traduciendo a ${language}`, "ai", async (t) => {
      const tr = await translateItems(items, language, aiConfig, (d, n) => t.update({ detail: `Traduciendo ${d}/${n} bloques`, progress: (d / n) * 0.7 }), () => t.cancelled);
      if (t.cancelled) { summary = "Cancelado"; return; }
      const edits = items.filter((i) => tr.has(i.id) && tr.get(i.id) !== i.text).map((i) => ({ item: i, text: tr.get(i.id)! }));
      t.update({ detail: "Aplicando sobre el PDF…", progress: 0.75 });
      const res = await applyTextEdits(tab.pdfBytes, doc, edits, (m) => t.update({ detail: m }));
      const base = tab.name.replace(/\.pdf$/i, "");
      if (dest === "copy") await hydrateAndCreateTab(`${base} (${language}).pdf`, null, res.bytes, undefined, true);
      else await commitPdfMutation(res.bytes, `Traducido a ${language}`);
      const skipped = items.length - edits.length;
      summary = `Traducción aplicada en el PDF: ${res.applied} bloque(s)${skipped > 0 ? `, ${skipped} sin cambio (números, códigos o ya en ${language})` : ""}.${res.coveredWhite ? " Se tapó con blanco el texto original (modo navegador)." : ""}`;
    });
    return summary;
  };

  const handleTranslateDocument = async () => {
    if (!activeTab) return;
    if (aiConfig.provider === "local_rust") {
      toast("Traducir necesita una IA conectada. Elige Claude Code, Gemini u Ollama en ⚙️.", "error");
      setShowAiSettings(true);
      return;
    }
    const r = await askForm({
      title: "Traducir documento",
      description: "La traducción se escribe sobre el PDF, conservando fuente, tamaño, color y posición. El texto que forme parte de una imagen no se puede traducir (usa OCR con IA para eso).",
      submitLabel: "Traducir",
      fields: [
        { key: "lang", label: "Idioma destino", type: "select", value: translateLang, options: ["Inglés", "Español", "Francés", "Portugués", "Alemán", "Italiano"].map((x) => ({ value: x, label: x })) },
        { key: "scope", label: "Qué traducir", type: "select", value: "all", options: [{ value: "page", label: `Solo la página ${activeTab.currentPage}` }, { value: "all", label: "Todo el documento" }] },
        { key: "dest", label: "Dónde aplicar", type: "select", value: "copy", options: [{ value: "copy", label: "En una copia nueva (recomendado, el original no cambia)" }, { value: "here", label: "En este mismo documento (se puede deshacer)" }] },
      ],
    });
    if (!r) return;
    setTranslateLang(String(r.lang));
    const msg = await translateCore(String(r.lang), r.scope, r.dest);
    toast(msg, msg.startsWith("Traducción") ? "success" : "info");
  };

  // Pasa el texto de una respuesta de la IA al PDF como página nueva al final
  const appendTextPageToPdf = async (text: string, title: string) => {
    if (!activeTab) return;
    const page = await buildTextPdf(title, text);
    await commitPdfMutation(await mergePdfBuffers([activeTab.pdfBytes, page]), "Página de texto agregada al PDF");
    toast("Se agregó el texto como una página nueva al final del PDF.", "success");
  };

  // ------------------------------------------------------------------
  // Modo agente: la IA controla el editor (lee el documento y ejecuta acciones reales)
  // ------------------------------------------------------------------
  const pushChat = (tabId: string, role: "user" | "assistant", content: string, meta?: string, atts?: ChatAttachment[]) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? { ...t, chatHistory: [...t.chatHistory, { id: `${role[0]}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, role, content, meta, attachments: atts && atts.length ? atts.map((a) => ({ name: a.name, kind: a.kind, previewUrl: a.previewUrl })) : undefined }] }
          : t
      )
    );
  };

  const runAgent = async (userText: string, atts: ChatAttachment[] = []) => {
    const tab0 = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    if (!tab0 || aiBusy) return;
    let tabId = tab0.id;
    pushChat(tabId, "user", userText, undefined, atts);
    setAiBusy(true);
    const L = () => latestRef.current;
    const getTab = () => tabsRef.current.find((t) => t.id === tabId)!;
    const ui: AgentUi = {
      getBytes: () => getTab().pdfBytes,
      getName: () => getTab().name,
      getCurrentPage: () => getTab().currentPage,
      commit: (b, label) => L().commitPdfMutation(b, label),
      gotoPage: (n) => L().scrollToPage(n),
      setZoom: (z) => L().setZoom(z),
      save: () => L().handleSavePdf(false),
      undo: () => L().handleUndo(),
      redo: () => L().handleRedo(),
      runOcr: () => L().handleRunOcrCurrentPage(),
      openCopy: (name, b) => L().hydrateAndCreateTab(name.endsWith(".pdf") ? name : name + ".pdf", null, b, undefined, true),
      setTool: (t) => setActiveTool(t as EditorTool),
      setTheme: (t) => setTheme(t),
      setPanel: (p, show) => (p === "left" ? setShowLeft(show) : setShowRight(show)),
      setSearch: (q) => setSearchQuery(q),
      openPath: (path) => L().openPathInTab(path),
      switchTab: (q) => {
        const list = tabsRef.current;
        const byIdx = /^\d+$/.test(q) ? list[Number(q) - 1] : undefined;
        const hit = byIdx || list.find((t) => t.name.toLowerCase().includes(q.toLowerCase()));
        if (!hit) return false;
        setActiveTabId(hit.id);
        return true;
      },
      duplicateTab: async () => {
        const t = getTab();
        await L().hydrateAndCreateTab(t.name.replace(/\.pdf$/i, "") + " (copia).pdf", null, t.pdfBytes.slice(), t.inspection || undefined, true);
      },
      closeTab: () => {
        const id = activeTabIdRef.current;
        if (!id) return;
        delete pdfJsCacheRef.current[id];
        const remaining = tabsRef.current.filter((x) => x.id !== id);
        setTabs(remaining);
        setActiveTabId(remaining.length ? remaining[remaining.length - 1].id : null);
      },
      addBookmark: (title, page) =>
        setTabs((prev) => prev.map((t) => (t.id === getTab().id ? { ...t, customBookmarks: [...t.customBookmarks, { title, page }] } : t))),
      tabNames: () => tabsRef.current.map((t, i) => `${i + 1}:${t.name}`),
      getAttachments: () => atts,
      translate: (lang, scope, dest) => translateCore(lang, scope, dest),
    };
    try {
      const attImgCache: Record<string, Promise<ModelImage[]>> = {};
      let observations: string[] = [];
      const history = getTab()
        .chatHistory.slice(-5, -1)
        .map((m) => `${m.role === "user" ? "U" : "A"}: ${m.content.split("\n\n- ")[0].slice(0, 220)}`)
        .join("\n");
      for (let round = 1; round <= 4; round++) {
        setStatusMsg(`🤖 Agente IA pensando (ronda ${round})...`);
        if (activeTabIdRef.current && activeTabIdRef.current !== tabId && tabsRef.current.some((x) => x.id === activeTabIdRef.current)) tabId = activeTabIdRef.current;
        const tab = getTab();
        if (!tab) break;
        const desc = await describeDoc(tab.pdfBytes);
        // Con adjuntos: la IA también "ve" la página actual del editor para ubicar columnas y celdas
        const images: ModelImage[] = [];
        let imageNote = "";
        if (atts.length) {
          try {
            const pageDoc = await loadPdfJsDoc(tab.pdfBytes);
            images.push(await shrinkImage(await renderPdfPageToPng(pageDoc, tab.currentPage, 1.3), "image/png"));
            imageNote = `\nIMÁGENES ADJUNTAS A ESTE MENSAJE, EN ORDEN: 1) captura de la página ${tab.currentPage} del documento abierto`;
          } catch {}
          for (let i = 0; i < atts.length; i++) {
            const ims = await (attImgCache[atts[i].id] ??= attachmentImagesForModel(atts[i]));
            if (ims.length) {
              imageNote += `; ${images.length + 1}${ims.length > 1 ? `-${images.length + ims.length}` : ""}) adjunto [${i + 1}] "${atts[i].name}"`;
              images.push(...ims);
            }
          }
          imageNote += ".";
        }
        const prompt = buildAgentPrompt(tab.name, tab.currentPage, desc, userText, observations, history, describeAttachments(atts) + imageNote);
        const resp = await rustAiQuery({
          config: aiConfig,
          task: "agent",
          user_prompt: prompt,
          target_language: translateLang,
          current_page: tab.currentPage,
          pages_text: [],
          images,
        });
        const parsed = parseAgentJson(resp.answer);
        if (parsed.actions.length === 0) {
          pushChat(tabId, "assistant", parsed.reply || "(sin respuesta)", `${resp.provider_used} · ${resp.elapsed_ms} ms`);
          break;
        }
        setStatusMsg(`🤖 Ejecutando ${parsed.actions.length} acción(es) del agente...`);
        const res = await executeAgentActions(parsed.actions, desc.items, ui);
        pushChat(
          tabId,
          "assistant",
          `${parsed.reply}\n\n${res.log.map((l) => `- ${l}`).join("\n")}`,
          `${resp.provider_used} · ${resp.elapsed_ms} ms · Ctrl+Z deshace la ronda`
        );
        observations = res.log;
        if (!(parsed.continue || res.needsRefresh) || round === 4) break;
      }
      setStatusMsg("🤖 Agente IA terminó");
    } catch (err: any) {
      pushChat(tabId, "assistant", `⚠️ ${String(err)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const sendChat = (q: string) => {
    const atts = attachments;
    setAttachments([]);
    if (agentMode && aiConfig.provider !== "local_rust") runAgent(q, atts);
    else sendAiTask("chat", q, q, atts);
  };

  const handleExtractTablesToCsv = async (onlyCurrentPage: boolean) => {
    if (!activeTab) return;
    try {
      const csv = await rustExtractTablesCsv(
        activeTab.textItems,
        onlyCurrentPage ? activeTab.currentPage : null
      );
      if (isTauriRuntime()) {
        const outPath = await pickSavePath(
          `${activeTab.name.replace(/\.pdf$/i, "")}_tablas.csv`,
          "csv"
        );
        if (!outPath) return;
        await rustWriteTextFile(outPath, csv);
        setStatusMsg(`Tabla exportada para Excel en: ${outPath}`);
      } else {
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "tablas_extraidas.csv";
        a.click();
      }
    } catch (err: any) {
      alert(String(err));
    }
  };

  const handleRunRustPiiScan = async () => {
    if (!activeTab) return;
    setStatusMsg("Escaneando datos sensibles con motor paralelo Rust...");
    const findings = await rustScanPii(activeTab.textItems);
    setTabs((prev) =>
      prev.map((t) => (t.id === activeTab.id ? { ...t, piiFindings: findings } : t))
    );
    setSelectedPiiIds(new Set(findings.map((f) => f.finding_id)));
    setStatusMsg(`Escáner Rust completado: ${findings.length} dato(s) sensible(s) detectado(s)`);
  };

  const handleRedactSelectedPii = async () => {
    if (!activeTab) return;
    const toCensor = activeTab.piiFindings.filter((f) => selectedPiiIds.has(f.finding_id));
    if (toCensor.length === 0) return;
    const updated = await applyBatchRedactionsOnPdf(activeTab.pdfBytes, toCensor);
    await commitPdfMutation(updated, `Censurados ${toCensor.length} dato(s) sensible(s)`);
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              piiFindings: t.piiFindings.filter((f) => !selectedPiiIds.has(f.finding_id)),
            }
          : t
      )
    );
    setSelectedPiiIds(new Set());
  };

  const handleRunPdfDiff = async () => {
    if (!activeTab) return;
    const paths = await pickOpenPdfPaths(false);
    if (!paths || !paths[0]) return;
    setDiffBusy(true);
    try {
      const second = await rustReadPdfPath(paths[0]);
      setDiffSecondName(second.file_name);
      const doc2 = await loadPdfJsDoc(second.bytes);
      const { pagesText: pagesB } = await extractAllTextAndItems(doc2);
      const diff = await rustComparePdfs(activeTab.pagesText, pagesB);
      setDiffResult(diff);
      setStatusMsg(
        `Comparación Rust completada en ${diff.elapsed_ms} ms (${diff.overall_similarity_percent}% similitud)`
      );
    } catch (err: any) {
      alert(`Error al comparar PDFs:\n${String(err)}`);
    } finally {
      setDiffBusy(false);
    }
  };

  const handleOptimizePro = async () => {
    if (!activeTab) return;
    const r = await askForm({
      title: "Optimizar / comprimir PDF",
      description: `Tamaño actual: ${(activeTab.pdfBytes.length / 1048576).toFixed(2)} MB. Recomprime las imágenes y limpia el documento. El texto y los vectores NO se tocan. Nunca devuelve un archivo más grande que el original.`,
      submitLabel: "Optimizar",
      fields: [
        { key: "preset", label: "Nivel", type: "select", value: "high", options: [
          { value: "high", label: "Sin pérdida visible (calidad 85, recomendado)" },
          { value: "balanced", label: "Equilibrado (calidad 72, máx. 1800 px)" },
          { value: "max", label: "Máxima compresión (calidad 55, máx. 1400 px)" },
        ] },
        { key: "dest", label: "Resultado", type: "select", value: "copy", options: [
          { value: "copy", label: "En una pestaña nueva (conserva el original)" },
          { value: "here", label: "Reemplazar en este documento (se puede deshacer)" },
        ] },
      ],
    });
    if (!r) return;
    const [q, px] = r.preset === "max" ? [55, 1400] : r.preset === "balanced" ? [72, 1800] : [85, 0];
    try {
      const res = await withTask("Optimizando PDF", "work", async (t) => {
        t.update({ detail: "Recomprimiendo imágenes…" });
        return await rustOptimizePro(activeTab.pdfBytes, q, px);
      });
      const saved = res.before > 0 ? ((1 - res.after / res.before) * 100) : 0;
      const msg = `${(res.before / 1048576).toFixed(2)} MB → ${(res.after / 1048576).toFixed(2)} MB (−${saved.toFixed(1)}%) · ${res.imagesRecompressed}/${res.imagesTotal} imágenes recomprimidas`;
      if (res.after >= res.before) { toast("Este PDF ya está optimizado: no se pudo reducir más sin perder calidad.", "info"); return; }
      if (r.dest === "here") await commitPdfMutation(res.bytes, `Optimizado: ${msg}`);
      else await hydrateAndCreateTab(activeTab.name.replace(/\.pdf$/i, "") + " (optimizado).pdf", null, res.bytes, undefined, true);
      toast(`Optimizado: ${msg}`, "success");
    } catch (e: any) {
      toast(`No se pudo optimizar: ${String(e?.message || e)}`, "error");
    }
  };

  const handleProtect = async () => {
    if (!activeTab) return;
    const suggestion = await rustGeneratePassword(20).catch(() => "");
    const r = await askForm({
      title: "Proteger con contraseña (AES-256)",
      description: "Cifrado AES de 256 bits (el mismo que usa Adobe Acrobat). Sin la contraseña NO hay forma de recuperar el contenido: guárdala en un gestor de contraseñas. Una contraseña de 20 caracteres aleatorios es prácticamente imposible de romper.",
      submitLabel: "Proteger",
      fields: [
        { key: "pw", label: "Contraseña para abrir (se sugiere una aleatoria fuerte)", type: "text", value: suggestion, hint: "Mínimo 6; recomendado 16+ caracteres mezclados" },
        { key: "owner", label: "Contraseña de propietario (opcional, para cambiar permisos)", type: "text", value: "" },
        { key: "print", label: "Permitir imprimir", type: "checkbox", value: true },
        { key: "copy", label: "Permitir copiar texto", type: "checkbox", value: false },
        { key: "modify", label: "Permitir editar / anotar / rellenar", type: "checkbox", value: false },
        { key: "dest", label: "Resultado", type: "select", value: "copy", options: [
          { value: "copy", label: "En una pestaña nueva (conserva el original)" },
          { value: "here", label: "Reemplazar en este documento" },
        ] },
      ],
    });
    if (!r) return;
    try {
      const enc = await withTask("Cifrando PDF", "work", async () => rustProtectPdf(activeTab.pdfBytes, { userPassword: String(r.pw), ownerPassword: String(r.owner || ""), allowPrint: !!r.print, allowCopy: !!r.copy, allowModify: !!r.modify }));
      try { await navigator.clipboard.writeText(String(r.pw)); } catch { /* sin portapapeles */ }
      const base = activeTab.name.replace(/\.pdf$/i, "");
      if (r.dest === "here") await commitPdfMutation(enc, "Protegido con contraseña AES-256");
      else {
        // la pestaña nueva se muestra descifrada para poder verla; lo importante es el archivo guardado
        const path = await pickSavePath(`${base} (protegido).pdf`);
        if (path) { await rustWriteBinaryFile(path, enc); toast(`Guardado protegido en ${path}. La contraseña se copió al portapapeles.`, "success"); }
        else toast("Cancelado: no se guardó el PDF protegido.", "info");
        return;
      }
      toast("PDF protegido. La contraseña se copió al portapapeles. Guarda el documento para conservar el cifrado.", "success");
    } catch (e: any) {
      toast(`No se pudo proteger: ${String(e?.message || e)}`, "error");
    }
  };

  const handleRunRustOptimize = async () => {
    if (!activeTab) return;
    try {
      const res = await rustOptimizePdf(activeTab.pdfBytes);
      await commitPdfMutation(
        res.optimizedBytes,
        `Optimizado en Rust (${(res.old_size / 1024).toFixed(1)} KB → ${(
          res.new_size / 1024
        ).toFixed(1)} KB, -${res.saved_percent.toFixed(1)}% en ${res.elapsed_ms} ms)`
      );
    } catch (err: any) {
      alert(String(err));
    }
  };

  const handlePickBatchFiles = async () => {
    const paths = await pickOpenPdfPaths(true);
    if (paths && paths.length > 0) {
      setBatchFiles(paths);
      setBatchSummary(null);
    }
  };

  const handleExecuteBatch = async (mode: "compress" | "audit") => {
    if (batchFiles.length === 0) return;
    let outDir: string | null = null;
    if (mode === "compress") {
      outDir = await pickOutputFolder();
      if (!outDir) return;
    }
    setBatchBusy(true);
    try {
      const summary = await rustBatchProcess(batchFiles, mode, outDir);
      setBatchSummary(summary);
      setStatusMsg(
        `Lote Rust Rayon (${summary.threads_used} hilos): ${summary.succeeded}/${summary.total_files} archivos en ${summary.elapsed_ms} ms`
      );
    } catch (err: any) {
      alert(String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  // ------------------------------------------------------------------
  // Gestión de páginas (Unir, Dividir, Rotar, Insertar, Eliminar, Reordenar)
  // ------------------------------------------------------------------
  const handleMergeIntoCurrent = async () => {
    if (!activeTab) return;
    const paths = await pickOpenPdfPaths(true);
    if (!paths || paths.length === 0) return;
    const bufs: Uint8Array[] = [activeTab.pdfBytes];
    for (const p of paths) {
      const loaded = await rustReadPdfPath(p);
      bufs.push(loaded.bytes);
    }
    const merged = await mergePdfBuffers(bufs);
    await commitPdfMutation(merged, `Unidos ${paths.length} PDF(s)`);
  };

  const handleSplitRange = async () => {
    if (!activeTab) return;
    const r = await askForm({
      title: "Extraer páginas",
      description: `El documento tiene ${activeTab.pageCount} página(s). Ejemplo: 1-3, 5`,
      fields: [{ key: "spec", label: "Páginas a extraer", type: "text", value: `${activeTab.currentPage}` }],
      submitLabel: "Extraer",
    });
    const spec = r && String(r.spec).trim();
    if (!spec) return;
    try {
      const extracted = await extractPageRangeBuffer(activeTab.pdfBytes, spec);
      if (isTauriRuntime()) {
        const out = await pickSavePath("paginas_extraidas.pdf", "pdf");
        if (!out) return;
        await rustWriteBinaryFile(out, extracted);
        setStatusMsg(`Páginas extraídas guardadas en: ${out}`);
      } else {
        await hydrateAndCreateTab("Paginas_Extraidas.pdf", null, extracted, undefined, true);
      }
    } catch (err: any) {
      alert(String(err));
    }
  };

  const handleWatermark = async () => {
    if (!activeTab) return;
    const r = await askForm({
      title: "Marca de agua",
      fields: [
        { key: "txt", label: "Texto diagonal", type: "text", value: "CONFIDENCIAL" },
        { key: "op", label: "Opacidad (5-80 %)", type: "number", value: 20 },
        { key: "color", label: "Color", type: "select", value: "#8a94a6", options: [
          { value: "#8a94a6", label: "Gris" }, { value: "#dc2626", label: "Rojo" }, { value: "#2563eb", label: "Azul" }, { value: "#16a34a", label: "Verde" },
        ] },
      ],
    });
    const txt = r && String(r.txt).trim();
    if (!txt) return;
    const updated = await applyWatermarkOnPdf(activeTab.pdfBytes, txt, Math.max(0.05, Math.min(0.8, (+r!.op || 20) / 100)), String(r!.color));
    await commitPdfMutation(updated, `Marca de agua "${txt}"`);
  };

  // Primera vez: si hay Claude Code instalado, usarlo (suscripción, sin API key)
  useEffect(() => {
    (async () => {
      try {
        if (localStorage.getItem("librepdf_ai_autodetected")) return;
        localStorage.setItem("librepdf_ai_autodetected", "1");
        if (aiConfig.provider !== "local_rust") return;
        const found = await rustDetectCli();
        if (found.some((f) => f.startsWith("claude="))) {
          saveAiConfig({ provider: "claude_cli", api_key: "", model: "default", base_url: "" });
          setStatusMsg("Claude Code detectado: IA configurada con tu suscripción (cámbialo en ⚙️)");
        }
      } catch {}
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!aiBusy) { setAiElapsed(0); return; }
    const t0 = Date.now();
    const iv = setInterval(() => setAiElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(iv);
  }, [aiBusy]);

  const chatLen = activeTab ? activeTab.chatHistory.length : 0;
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [chatLen, aiBusy, activeTabId]);

  const addAttachmentFiles = async (files: File[]) => {
    const added: ChatAttachment[] = [];
    for (const f of files.slice(0, 8)) {
      try {
        const a = await fileToAttachment(f);
        if (a) added.push(a);
        else alert(`No puedo adjuntar "${f.name}". Formatos: imágenes, PDF, txt, csv, md, json.`);
      } catch (err: any) {
        alert(`No se pudo leer "${f.name}": ${String(err)}`);
      }
    }
    if (added.length) setAttachments((prev) => [...prev, ...added].slice(0, 10));
  };

  const saveTemplates = (list: { name: string; text: string }[]) => {
    setTemplates(list);
    try { localStorage.setItem("librepdf_prompt_templates", JSON.stringify(list)); } catch {}
  };

  const BUILTIN_TEMPLATES = [
    { name: "Resumir en 5 puntos", text: "Resume el documento en 5 puntos clave con sus montos y fechas." },
    { name: "Censurar datos sensibles", text: "Censura todos los datos sensibles del documento (RFC, CURP, CLABE, tarjetas, correos y teléfonos) y dime cuántos censuraste." },
    { name: "Revisar alineación y formato", text: "Revisa que todo esté alineado y con formato consistente (columnas, decimales, mayúsculas) y corrige lo que encuentres." },
    { name: "Numerar páginas y pie", text: "Agrega numeración 'Página X de Y' abajo al centro y el nombre del archivo en el pie." },
    { name: "Llenar con datos adjuntos", text: "Con los datos del adjunto, rellena las celdas vacías del documento en su columna correspondiente." },
  ];

  const editChatMessage = (msgId: string) => {
    if (!activeTab || aiBusy) return;
    const idx = activeTab.chatHistory.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    const text = activeTab.chatHistory[idx].content;
    setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, chatHistory: t.chatHistory.slice(0, idx) } : t)));
    setChatInput(text);
    setTimeout(() => chatInputRef.current?.focus(), 50);
  };

  const copyChatMessage = async (msgId: string, text: string) => {
    try { await navigator.clipboard.writeText(text); } catch {}
    setCopiedMsgId(msgId);
    setTimeout(() => setCopiedMsgId(null), 1400);
  };

  useEffect(() => {
    setPending(null);
  }, [activeTabId]);

  useEffect(() => {
    if (activeTab && rightTab === "forms" && showRight) refreshFormFields(activeTab.pdfBytes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.pdfBytes, rightTab, showRight, activeTabId]);

  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;
  latestRef.current = {
    commitPdfMutation, scrollToPage, setZoom, handleSavePdf, handleUndo, handleRedo,
    handleRunOcrCurrentPage, hydrateAndCreateTab, openPathInTab,
  };

  return (
    <div
      className="studio-shell"
      onDragOver={(e) => e.preventDefault()}
      onDrop={async (e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files || []);
        for (const f of files) {
          if (f.name.toLowerCase().endsWith(".pdf")) {
            const buf = new Uint8Array(await f.arrayBuffer());
            await hydrateAndCreateTab(f.name, null, buf, undefined, false);
          }
        }
      }}
    >
      {/* Inputs de respaldo navegador */}
      <input
        ref={fallbackPdfInputRef}
        type="file"
        accept=".pdf"
        multiple
        style={{ display: "none" }}
        onChange={async (e) => {
          const files = Array.from(e.target.files || []);
          for (const f of files) {
            const buf = new Uint8Array(await f.arrayBuffer());
            await hydrateAndCreateTab(f.name, null, buf);
          }
          e.target.value = "";
        }}
      />
      <input
        ref={fallbackImgInputRef}
        type="file"
        accept="image/png,image/jpeg"
        multiple
        style={{ display: "none" }}
        onChange={async (e) => {
          const files = Array.from(e.target.files || []);
          if (files.length === 0) return;
          if (pendingImageBoxRef.current && activeTab) {
            const f = files[0];
            const bytes = new Uint8Array(await f.arrayBuffer());
            await startPendingImage(bytes, f.type.includes("png"), pendingImageBoxRef.current.pageNumber, pendingImageBoxRef.current.box, "image");
          } else {
            const imgs = await Promise.all(
              files.map(async (f) => ({
                bytes: new Uint8Array(await f.arrayBuffer()),
                isPng: f.type.includes("png"),
              }))
            );
            const pdfBytes = await createPdfFromImageBuffers(imgs);
            await hydrateAndCreateTab("Imagenes.pdf", null, pdfBytes, undefined, true);
          }
          e.target.value = "";
        }}
      />

      {/* BARRA SUPERIOR PRINCIPAL */}
      <header className="topbar">
        <div className="brand-badge">
          <div className="brand-logo">PDF</div>
          <span>LibrePDF Studio</span>
        </div>

        <div className="toolbar-group">
          <button className="icon-btn" onClick={handleOpenPdf} title="Abrir PDF (Ctrl+O)">
            <FolderOpen size={15} /> Abrir
          </button>
          <div style={{ position: "relative" }}>
            <button
              className={`icon-btn ${showRecentMenu ? "active" : ""}`}
              onClick={() => setShowRecentMenu(!showRecentMenu)}
              title="Archivos recientes"
            >
              <History size={15} /> Recientes
            </button>
            {showRecentMenu && (
              <>
                <div
                  style={{ position: "fixed", inset: 0, zIndex: 900 }}
                  onClick={() => setShowRecentMenu(false)}
                />
                <div className="recent-menu">
                  <div className="recent-menu-header">
                    <span>Archivos recientes</span>
                    {recentFiles.length > 0 && (
                      <button
                        className="doc-tab-close"
                        style={{ fontSize: 11 }}
                        onClick={() => setRecentFiles(clearRecentFiles())}
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                  {recentFiles.length === 0 ? (
                    <div style={{ padding: "10px 12px", fontSize: 12, color: "var(--text-muted)" }}>
                      Todavía no hay archivos recientes.
                    </div>
                  ) : (
                    recentFiles.map((rf) => (
                      <div key={rf.path} className="recent-item" onClick={() => openPathInTab(rf.path)} title={rf.path}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="recent-item-name">📄 {rf.name}</div>
                          <div className="recent-item-path">{rf.path}</div>
                        </div>
                        <span className="recent-item-time">{formatRelativeTime(rf.openedAt)}</span>
                        <button
                          className="doc-tab-close"
                          title="Quitar del historial"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRecentFiles(removeRecentFile(rf.path));
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
          <button className="icon-btn" onClick={handleCreateBlank} title="Nuevo PDF en blanco">
            <FilePlus2 size={15} /> Nuevo
          </button>
          <button
            className="icon-btn"
            disabled={!activeTab}
            onClick={() => handleSavePdf(false)}
            title="Guardar (Ctrl+S)"
          >
            <Save size={15} /> Guardar
          </button>
          <button
            className="icon-btn"
            disabled={!activeTab}
            onClick={() => handleSavePdf(true)}
            title="Guardar como (Ctrl+Shift+S)"
          >
            <Download size={15} />
          </button>
        </div>

        <div className="toolbar-group">
          <button
            className="icon-btn"
            disabled={!activeTab || activeTab.undoStack.length === 0}
            onClick={handleUndo}
            title="Deshacer (Ctrl+Z)"
          >
            <Undo2 size={15} />
          </button>
          <button
            className="icon-btn"
            disabled={!activeTab || activeTab.redoStack.length === 0}
            onClick={handleRedo}
            title="Rehacer (Ctrl+Y)"
          >
            <Redo2 size={15} />
          </button>
        </div>

        <div className="toolbar-group">
          <button
            className="icon-btn"
            disabled={!activeTab}
            onClick={() => activeTab && setZoom(activeTab.zoom - 0.15)}
          >
            <ZoomOut size={15} />
          </button>
          <span style={{ fontSize: 12, minWidth: 44, textAlign: "center", fontWeight: 600 }}>
            {activeTab ? `${Math.round(activeTab.zoom * 100)}%` : "--"}
          </span>
          <button
            className="icon-btn"
            disabled={!activeTab}
            onClick={() => activeTab && setZoom(activeTab.zoom + 0.15)}
          >
            <ZoomIn size={15} />
          </button>
          <button
            className="icon-btn"
            disabled={!activeTab}
            onClick={() => setZoom(1.15)}
            title="Restablecer zoom"
          >
            <Maximize2 size={14} />
          </button>
          <button className="icon-btn" disabled={!activeTab} onClick={() => fitZoom("width")} title="Ajustar al ancho de la ventana">
            ↔
          </button>
          <button className="icon-btn" disabled={!activeTab} onClick={() => fitZoom("page")} title="Ver la página completa">
            ⤢
          </button>
        </div>

        <div className="toolbar-group">
          <DropMenu
            label="Herramientas"
            icon={<Layers size={15} />}
            title="Convertir, unir, extraer, OCR, marca de agua y optimizar"
            items={[
              { label: "Convertir (imagen/Word/Excel/PNG)", icon: <ArrowRightLeft size={14} />, onClick: () => setShowConvert(true) },
              { label: "Unir otros PDFs a este", icon: <Layers size={14} />, disabled: !activeTab, onClick: handleMergeIntoCurrent },
              { label: "Extraer / dividir páginas", icon: <Scissors size={14} />, disabled: !activeTab, onClick: handleSplitRange },
              { label: "OCR offline de esta página", icon: <ScanText size={14} />, disabled: !activeTab || !!ocrStatus, onClick: handleRunOcrCurrentPage, separatorBefore: true },
              { label: "OCR con IA de esta página", icon: <Sparkles size={14} />, disabled: !activeTab || !!ocrStatus || aiBusy, onClick: () => handleRunOcrAi(false) },
              { label: "OCR con IA de todo el documento", icon: <Sparkles size={14} />, disabled: !activeTab || !!ocrStatus || aiBusy, onClick: () => handleRunOcrAi(true) },
              { label: "Traducir el PDF con IA…", icon: <Languages size={14} />, disabled: !activeTab || aiBusy, onClick: handleTranslateDocument },
              { label: "Marca de agua…", disabled: !activeTab, onClick: handleWatermark, separatorBefore: true },
              { label: "Encabezado, pie y numeración…", disabled: !activeTab, onClick: openHeaderFooterDialog },
              { label: "Recortar páginas…", disabled: !activeTab, onClick: openCropDialog },
              { label: "Dividir en varios PDF…", disabled: !activeTab, onClick: openSplitDialog },
              { label: "Adjuntar archivo dentro del PDF…", disabled: !activeTab, onClick: handleAttachFileToPdf },
              { label: "Sanitizar (quitar info oculta)…", disabled: !activeTab, onClick: openSanitizeDialog },
              { label: "Propiedades del documento", disabled: !activeTab, onClick: openPropertiesDialog },
              { label: "Optimizar / comprimir sin perder calidad…", disabled: !activeTab, onClick: handleOptimizePro },
              { label: "Proteger con contraseña (AES-256)…", disabled: !activeTab, onClick: handleProtect },
            ]}
          />
        </div>

        {/* Buscador rápido en tiempo real */}
        <div className="topbar-right">
          <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
            <Search
              size={13}
              style={{ position: "absolute", left: 8, color: "var(--text-muted)" }}
            />
            <input
              className="input-field"
              style={{ paddingLeft: 26, width: 175, height: 30 }}
              placeholder="Buscar texto..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <button
            className="icon-btn ai-accent"
            onClick={() => setShowAiSettings(true)}
            title="Configurar proveedor IA (Rust Offline, Ollama, Gemini, Groq, OpenAI)"
          >
            <Settings size={14} /> IA: {aiConfig.provider.toUpperCase()}
          </button>

          <button
            className="icon-btn"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            title="Alternar Tema Oscuro / Claro"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            className="icon-btn"
            onClick={() => setShowRight(!showRight)}
            title="Mostrar/Ocultar Panel Copiloto IA y Herramientas Pro"
          >
            <Sparkles size={15} />
          </button>

          <button className="icon-btn" onClick={() => setShowAbout(true)} title="Acerca de LibrePDF Studio">
            <Info size={15} />
          </button>
        </div>
      </header>

      {/* SEGUNDA BARRA: HERRAMIENTAS DE EDICIÓN DIRECTA SOBRE EL PDF */}
      <div className="subtoolbar">
        <button
          className="icon-btn"
          onClick={() => setShowLeft(!showLeft)}
          title="Mostrar/Ocultar panel izquierdo"
        >
          <Eye size={14} /> Panel
        </button>

        <div className="toolbar-group">
          <button
            className={`icon-btn ${activeTool === "edit_text" ? "active" : ""}`}
            onClick={() => setActiveTool("edit_text")}
            title="1 clic selecciona objeto con caja azul + Inspector Text · Doble clic edita directo sobre la hoja sin cuadros blancos"
          >
            <MousePointer size={14} /> Editar Objeto / Texto
          </button>
          <button
            className={`icon-btn ${activeTool === "pan" ? "active" : ""}`}
            onClick={() => {
              setSelectedTextObj(null);
              setActiveTool("pan");
            }}
          >
            ✋ Mano
          </button>
          <button
            className={`icon-btn ${activeTool === "add_text" ? "active" : ""}`}
            onClick={() => setActiveTool("add_text")}
          >
            <Type size={14} /> Agregar Texto
          </button>
          <button
            className={`icon-btn ${activeTool === "highlight" ? "active" : ""}`}
            onClick={() => setActiveTool("highlight")}
          >
            <Highlighter size={14} /> Resaltar
          </button>
          <button
            className={`icon-btn ${activeTool === "redact" ? "active" : ""}`}
            onClick={() => setActiveTool("redact")}
            title="Arrastra sobre información confidencial para censurarla en negro"
          >
            <ShieldAlert size={14} /> Censurar
          </button>
          <button
            className={`icon-btn ${activeTool === "draw" ? "active" : ""}`}
            onClick={() => setActiveTool("draw")}
          >
            <PenTool size={14} /> Lápiz
          </button>
          <button
            className={`icon-btn ${activeTool === "rect" ? "active" : ""}`}
            onClick={() => setActiveTool("rect")}
          >
            <Square size={14} /> Recuadro
          </button>
          <button
            className={`icon-btn ${activeTool === "signature" ? "active" : ""}`}
            onClick={() => setActiveTool("signature")}
          >
            ✍️ Firmar
          </button>
          <button
            className={`icon-btn ${activeTool === "image" ? "active" : ""}`}
            onClick={() => setActiveTool("image")}
          >
            <ImageIcon size={14} /> Imagen
          </button>
          <button
            className={`icon-btn ${activeTool === "stamp" ? "active" : ""}`}
            onClick={() => setActiveTool("stamp")}
          >
            <Stamp size={14} /> Sello
          </button>
          {activeTool === "stamp" && (
            <select
              className="select-field"
              style={{ width: 132, height: 29, padding: "2px 6px" }}
              value={stampLabel}
              onChange={(e) => setStampLabel(e.target.value)}
            >
              <option value="APROBADO">APROBADO</option>
              <option value="CONFIDENCIAL">CONFIDENCIAL</option>
              <option value="PAGADO">PAGADO</option>
              <option value="URGENTE">URGENTE</option>
              <option value="REVISADO">REVISADO</option>
            </select>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <DropMenu
            label="Anotar"
            icon={<Highlighter size={14} />}
            active={["underline", "strike", "note", "link"].includes(activeTool)}
            items={[
              { label: "Subrayar texto", onClick: () => setActiveTool("underline") },
              { label: "Tachar texto", onClick: () => setActiveTool("strike") },
              { label: "Nota adhesiva (comentario)", onClick: () => setActiveTool("note") },
              { label: "Enlace (URL o página)", onClick: () => setActiveTool("link") },
            ]}
          />
          <DropMenu
            label="Formas"
            icon={<Square size={14} />}
            active={["line", "arrow", "ellipse"].includes(activeTool)}
            items={[
              { label: "Línea", onClick: () => setActiveTool("line") },
              { label: "Flecha", onClick: () => setActiveTool("arrow") },
              { label: "Elipse", onClick: () => setActiveTool("ellipse") },
            ]}
          />
          <DropMenu
            label="Formulario"
            icon={<FileCheck2 size={14} />}
            active={activeTool === "form_field" || (rightTab === "forms" && showRight)}
            items={[
              { label: "Rellenar formulario (escribir sobre la página)", onClick: () => openFormPanel("fill") },
              { label: "Diseñar formulario (crear campos)", onClick: () => openFormPanel("design") },
              { label: "＋ Campo de texto", separatorBefore: true, onClick: () => startDrawField("text") },
              { label: "＋ Texto largo", onClick: () => startDrawField("multiline") },
              { label: "＋ Casilla de verificación", onClick: () => startDrawField("checkbox") },
              { label: "＋ Opción única (radio)", onClick: () => startDrawField("radio") },
              { label: "＋ Lista desplegable", onClick: () => startDrawField("dropdown") },
              { label: "＋ Campo de firma", onClick: () => startDrawField("signature") },
              { label: "＋ Botón borrar / imprimir", onClick: () => startDrawField("button_reset") },
            ]}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, paddingLeft: 6 }}>
          <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>Color:</span>
          <input
            type="color"
            value={toolColor}
            onChange={(e) => setToolColor(e.target.value)}
            style={{ width: 26, height: 24, border: "none", background: "transparent", cursor: "pointer" }}
          />
          <span style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>Grosor:</span>
          <input
            type="range"
            min={1}
            max={10}
            step={0.5}
            value={strokeWidth}
            onChange={(e) => setStrokeWidth(parseFloat(e.target.value))}
            style={{ width: 70 }}
          />
        </div>

        {ocrStatus && (
          <div
            className="rust-pill"
            style={{ marginLeft: "auto", padding: "4px 10px", fontSize: 11.5 }}
          >
            🔍 {ocrStatus}
          </div>
        )}
      </div>

      {/* PESTAÑAS DE DOCUMENTOS ABIERTOS */}
      {tabs.length > 0 && (
        <div className="doc-tabs-bar">
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`doc-tab ${t.id === activeTabId ? "active" : ""}`}
              onClick={(e) => {
                if (t.id === activeTabId) {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setTabMenu({ id: t.id, x: r.left, y: r.bottom });
                } else setActiveTabId(t.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setActiveTabId(t.id);
                setTabMenu({ id: t.id, x: e.clientX, y: e.clientY });
              }}
              title="Clic en la pestaña activa o clic derecho: duplicar, cerrar…"
            >
              <span>
                {t.modified ? "● " : ""}
                {t.name}
              </span>
              <button
                className="doc-tab-close"
                onClick={async (e) => {
                  e.stopPropagation();
                  if (t.modified && !(await askConfirm(`¿Cerrar "${t.name}" sin guardar cambios?`, { okLabel: "Cerrar sin guardar", danger: true }))) return;
                  delete pdfJsCacheRef.current[t.id];
                  const remaining = tabs.filter((x) => x.id !== t.id);
                  setTabs(remaining);
                  if (activeTabId === t.id) {
                    setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
                  }
                }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {/* CUERPO CENTRAL DE 3 COLUMNAS */}
      <div className="workspace-body">
        {/* COLUMNA IZQUIERDA */}
        {activeTab && showLeft && (
          <aside className="left-sidebar">
            <div className="panel-tabs">
              <button
                className={`panel-tab-btn ${leftTab === "pages" ? "active" : ""}`}
                onClick={() => setLeftTab("pages")}
              >
                Páginas ({activeTab.pageCount})
              </button>
              <button
                className={`panel-tab-btn ${leftTab === "bookmarks" ? "active" : ""}`}
                onClick={() => setLeftTab("bookmarks")}
              >
                Índice
              </button>
              <button
                className={`panel-tab-btn ${leftTab === "rust" ? "active" : ""}`}
                onClick={() => setLeftTab("rust")}
              >
                Rust AST
              </button>
            </div>

            <div className="sidebar-scroll">
              {leftTab === "pages" && (
                <>
                  <div style={{ display: "flex", gap: 4, marginBottom: 10, flexWrap: "wrap" }}>
                    <button
                      className="secondary-btn"
                      style={{ flex: 1, padding: "5px 6px" }}
                      title="Rotar página actual -90°"
                      onClick={async () => {
                        const b = await rotatePdfPage(activeTab.pdfBytes, activeTab.currentPage, -90);
                        await commitPdfMutation(b, "Rotada -90°");
                      }}
                    >
                      <RotateCcw size={13} />
                    </button>
                    <button
                      className="secondary-btn"
                      style={{ flex: 1, padding: "5px 6px" }}
                      title="Rotar página actual +90°"
                      onClick={async () => {
                        const b = await rotatePdfPage(activeTab.pdfBytes, activeTab.currentPage, 90);
                        await commitPdfMutation(b, "Rotada +90°");
                      }}
                    >
                      <RotateCw size={13} />
                    </button>
                    <button
                      className="secondary-btn"
                      style={{ flex: 1, padding: "5px 6px" }}
                      title="Insertar página en blanco después de la actual"
                      onClick={async () => {
                        const b = await insertBlankPageAt(activeTab.pdfBytes, activeTab.currentPage);
                        await commitPdfMutation(b, "Página en blanco insertada");
                      }}
                    >
                      <Plus size={13} />
                    </button>
                    <button
                      className="secondary-btn"
                      style={{ flex: 1, padding: "5px 6px" }}
                      title="Eliminar página actual"
                      onClick={async () => {
                        try {
                          const b = await deletePdfPageAt(activeTab.pdfBytes, activeTab.currentPage);
                          await commitPdfMutation(b, `Página ${activeTab.currentPage} eliminada`);
                        } catch (err: any) {
                          alert(err.message || String(err));
                        }
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  {activePdfDoc && (
                    <PageThumbs
                      pdfDoc={activePdfDoc}
                      pageCount={activeTab.pageCount}
                      currentPage={activeTab.currentPage}
                      version={activeTab.undoStack.length * 1000 + activeTab.redoStack.length}
                      onSelect={scrollToPage}
                      onMove={async (from, to) => {
                        const bts = await movePdfPage(activeTab.pdfBytes, from, to);
                        await commitPdfMutation(bts, `Página ${from} movida a la posición ${to}`);
                      }}
                    />
                  )}
                </>
              )}

              {leftTab === "bookmarks" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <button
                    className="secondary-btn"
                    onClick={async () => {
                      const rr = await askForm({
                        title: "Nuevo marcador",
                        fields: [{ key: "t", label: `Título para la Página ${activeTab.currentPage}`, type: "text", value: `Sección Pág. ${activeTab.currentPage}` }],
                      });
                      const title = rr && String(rr.t).trim();
                      if (!title) return;
                      setTabs((prev) =>
                        prev.map((t) =>
                          t.id === activeTab.id
                            ? {
                                ...t,
                                customBookmarks: [
                                  ...t.customBookmarks,
                                  { title, page: activeTab.currentPage },
                                ],
                              }
                            : t
                        )
                      );
                    }}
                  >
                    + Marcar página actual ({activeTab.currentPage})
                  </button>

                  {activeTab.customBookmarks.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 8 }}>
                      Este PDF no trae tabla de contenido interna. Agrega marcadores arriba para navegar rápido.
                    </div>
                  ) : (
                    activeTab.customBookmarks.map((bm, idx) => (
                      <div
                        key={idx}
                        className="card-box"
                        style={{ cursor: "pointer", display: "flex", justifyContent: "space-between" }}
                        onClick={() => scrollToPage(bm.page)}
                      >
                        <span style={{ fontWeight: 500 }}>{bm.title}</span>
                        <span className="cite-chip">Pág. {bm.page}</span>
                      </div>
                    ))
                  )}
                </div>
              )}

              {leftTab === "rust" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="card-box" style={{ fontSize: 12, lineHeight: 1.6 }}>
                    <div style={{ fontWeight: 700, marginBottom: 4, color: "var(--ai-purple)" }}>
                      🦀 Inspector Bajo Nivel (lopdf Rust)
                    </div>
                    <div>
                      Versión PDF: <b>{activeTab.inspection?.version || "1.7"}</b>
                    </div>
                    <div>
                      Objetos AST: <b>{activeTab.inspection?.object_count ?? "--"}</b>
                    </div>
                    <div>
                      Peso actual: <b>{(activeTab.pdfBytes.length / 1024).toFixed(1)} KB</b>
                    </div>
                    <div style={{ wordBreak: "break-all", fontSize: 10.5, marginTop: 6 }}>
                      <b>SHA-256:</b> {activeTab.inspection?.sha256 || "--"}
                    </div>
                  </div>

                  <button className="primary-btn" onClick={handleOptimizePro}>
                    ⚡ Optimizar / Comprimir en Rust
                  </button>

                  <button className="secondary-btn" onClick={handleWatermark}>
                    💧 Estampar Marca de Agua
                  </button>

                  <button
                    className="secondary-btn"
                    onClick={async () => {
                      const cur = activeTab.inspection?.metadata || {};
                      const mm = await askForm({
                        title: "Metadatos del PDF",
                        fields: [
                          { key: "title", label: "Título", type: "text", value: cur.Title || activeTab.name },
                          { key: "author", label: "Autor", type: "text", value: cur.Author || "" },
                          { key: "subject", label: "Asunto", type: "text", value: cur.Subject || "" },
                        ],
                      });
                      if (!mm) return;
                      const title = String(mm.title), author = String(mm.author), subject = String(mm.subject);
                      const updated = await updatePdfMetadata(activeTab.pdfBytes, {
                        title,
                        author,
                        subject,
                        keywords: cur.Keywords || "",
                      });
                      await commitPdfMutation(updated, "Metadatos PDF actualizados");
                    }}
                  >
                    📝 Editar Metadatos del PDF
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}

        {/* ESCENARIO CENTRAL: PÁGINAS DEL PDF O PANTALLA DE BIENVENIDA */}
        {!activeTab || !activePdfDoc ? (
          <main className="welcome-hero">
            <div className="welcome-card">
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                <div className="brand-logo" style={{ width: 38, height: 38, fontSize: 13 }}>
                  PDF
                </div>
                <div>
                  <h2 style={{ margin: 0 }}>LibrePDF Studio AI v2.0</h2>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    Motor Nativo en <b>Rust (Tauri v2 + lopdf + Rayon)</b> · Copiloto IA Dual · OCR · 100 % Gratuito para la Comunidad
                  </div>
                </div>
              </div>

              <p style={{ color: "var(--text-secondary)", lineHeight: 1.55, fontSize: 13 }}>
                Diseñado para superar a los editores clásicos sin marcas de agua comerciales: edita texto directo sobre el PDF con reescritura IA, detecta y censura datos sensibles (RFC/CURP/CLABE/montos) en milisegundos con Rust, compara versiones de contratos, ejecuta OCR en escaneos y procesa lotes en paralelo con todos los núcleos de tu CPU.
              </p>

              <div className="quick-actions-grid" style={{ marginTop: 18 }}>
                <button className="primary-btn" style={{ height: 44 }} onClick={handleOpenPdf}>
                  <FolderOpen size={17} /> Abrir documento PDF
                </button>
                <button className="secondary-btn" style={{ height: 44 }} onClick={handleCreateBlank}>
                  <FilePlus2 size={17} /> Crear PDF en blanco
                </button>
                <button
                  className="secondary-btn"
                  style={{ height: 42 }}
                  onClick={handleCreateFromImages}
                >
                  <ImageIcon size={16} /> Convertir imágenes a PDF
                </button>
                <button
                  className="secondary-btn"
                  style={{ height: 42 }}
                  onClick={() => {
                    setShowRight(true);
                    setRightTab("batch");
                  }}
                >
                  <Layers size={16} /> Procesamiento por Lotes Rust
                </button>
                <button
                  className="secondary-btn ai-accent"
                  style={{ height: 42, color: "var(--ai-purple)" }}
                  onClick={() => runConversion("img_to_pdf_editable")}
                >
                  📝 Imagen → PDF editable (OCR)
                </button>
                <button
                  className="secondary-btn"
                  style={{ height: 42 }}
                  onClick={() => setShowConvert(true)}
                >
                  <ArrowRightLeft size={16} /> PDF → Word / Excel / PNG
                </button>
              </div>

              {recentFiles.length > 0 && (
                <div style={{ marginTop: 20 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 12,
                      fontWeight: 700,
                      color: "var(--text-secondary)",
                      marginBottom: 6,
                    }}
                  >
                    <span>
                      <History size={13} style={{ verticalAlign: -2 }} /> Abiertos recientemente
                    </span>
                  </div>
                  <div className="recent-welcome-list">
                    {recentFiles.slice(0, 6).map((rf) => (
                      <div key={rf.path} className="recent-item" onClick={() => openPathInTab(rf.path)} title={rf.path}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="recent-item-name">📄 {rf.name}</div>
                          <div className="recent-item-path">{rf.path}</div>
                        </div>
                        <span className="recent-item-time">
                          {rf.pages ? `${rf.pages} pág. · ` : ""}
                          {formatRelativeTime(rf.openedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </main>
        ) : (
          <main
            className="canvas-stage"
            onWheel={(e) => {
              if (e.ctrlKey) {
                e.preventDefault();
                setZoom(activeTab.zoom + (e.deltaY < 0 ? 0.12 : -0.12));
              }
            }}
          >
            {Array.from({ length: activeTab.pageCount }, (_, i) => i + 1).map((pNo) => (
              <PdfPageView
                key={`${activeTab.id}_p${pNo}`}
                pdfDoc={activePdfDoc}
                pageNumber={pNo}
                zoom={activeTab.zoom}
                isCurrent={activeTab.currentPage === pNo}
                activeTool={activeTool}
                toolColor={toolColor}
                strokeWidth={strokeWidth}
                pageTextItems={activeTab.textItems.filter((it) => it.page === pNo)}
                selectedTextObj={selectedTextObj}
                piiFindingsOnPage={activeTab.piiFindings.filter((f) => f.page === pNo)}
                showPiiOverlay={rightTab === "pii" && showRight}
                searchQuery={searchQuery}
                onSelectPage={(p) =>
                  setTabs((prev) =>
                    prev.map((t) => (t.id === activeTab.id ? { ...t, currentPage: p } : t))
                  )
                }
                onSelectExistingItem={handleSelectExistingItem}
                onUpdateSelectedObj={(next) => setSelectedTextObj(next)}
                onCommitSelectedObj={handleCommitSelectedTextObject}
                onClearSelection={() => setSelectedTextObj(null)}
                onBoxAction={handleBoxAction}
                onFreehandAction={handleFreehandAction}
                form={
                  rightTab === "forms" && showRight && formMode !== "off"
                    ? {
                        fields: formFields,
                        mode: formMode,
                        values: formValues,
                        selected: selectedField,
                        onValue: (n, v) => setFormValues((p) => ({ ...p, [n]: v })),
                        onSelect: setSelectedField,
                        onRect: async (name, idx, r) => {
                          try {
                            await commitPdfMutation(await Pro.updateFormField(activeTab.pdfBytes, name, { rect: { ...r, widgetIndex: idx } }), `Campo «${name}» movido`);
                          } catch (e: any) { toast(String(e?.message || e), "error"); }
                        },
                      }
                    : undefined
                }
                pendingObject={pending}
                onPendingChange={setPending}
                onPendingApply={applyPending}
                onPendingCancel={() => setPending(null)}
              />
            ))}
          </main>
        )}

        {/* PANEL DERECHO: INSPECTOR TEXT + COPILOTO IA + CENSURA PII + DIFF 2 PDFs + BATCH MULTIHILO RUST */}
        {showRight && (
          <aside className="right-dock">
            <div className="panel-tabs">
              <button
                className={`panel-tab-btn ${rightTab === "text" ? "active" : ""}`}
                onClick={() => setRightTab("text")}
              >
                <Type size={13} /> Texto
              </button>
              <button
                className={`panel-tab-btn ${rightTab === "ai" ? "active" : ""}`}
                onClick={() => setRightTab("ai")}
              >
                <Sparkles size={13} /> IA
              </button>
              <button
                className={`panel-tab-btn ${rightTab === "pii" ? "active" : ""}`}
                onClick={() => setRightTab("pii")}
              >
                <ShieldAlert size={13} /> Censura
              </button>
              <button
                className={`panel-tab-btn ${rightTab === "diff" ? "active" : ""}`}
                onClick={() => setRightTab("diff")}
              >
                <Scale size={13} /> Diff
              </button>
              <button
                className={`panel-tab-btn ${rightTab === "forms" ? "active" : ""}`}
                onClick={() => setRightTab("forms")}
              >
                <FileCheck2 size={13} /> Formulario
              </button>
              <button
                className={`panel-tab-btn ${rightTab === "batch" ? "active" : ""}`}
                onClick={() => setRightTab("batch")}
              >
                <Zap size={13} /> Lotes
              </button>
            </div>

            {/* TAB 0: INSPECTOR DE PROPIEDADES TEXT (ESTILO MASTER PDF EDITOR) */}
            {rightTab === "text" && (
              selectedTextObj && activeTab ? (
                <TextObjectInspector
                  selected={selectedTextObj}
                  aiConfig={aiConfig}
                  pagesText={activeTab.pagesText}
                  onChange={(next) => setSelectedTextObj(next)}
                  onCommit={handleCommitSelectedTextObject}
                  onDeleteObject={handleDeleteSelectedTextObject}
                />
              ) : (
                <div className="dock-content">
                  <div className="card-box" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                    <b>🔤 Inspector de Objeto Text</b>
                    <p style={{ color: "var(--text-secondary)", margin: "6px 0 0" }}>
                      Con la herramienta <b>Editar Objeto / Texto</b> activa:
                      <br />• <b>1 clic</b> sobre cualquier texto del PDF lo selecciona con el marco azul punteado y carga aquí su fuente real, tamaño, color, opacidad y espaciado.
                      <br />• <b>Doble clic</b> coloca el cursor directamente sobre el documento para editarlo <i>in-place</i> sin cuadros blancos que borren líneas de tablas.
                    </p>
                  </div>
                </div>
              )
            )}

            {/* TAB 1: COPILOTO IA */}
            {rightTab === "ai" && (
              <div className="dock-ai-layout">
                <label
                  style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}
                  title="La IA lee el documento y ejecuta acciones reales: editar texto, censurar, páginas, guardar…"
                >
                  <input
                    type="checkbox"
                    checked={agentMode}
                    onChange={(e) => {
                      setAgentMode(e.target.checked);
                      try { localStorage.setItem("librepdf_agent_mode", e.target.checked ? "1" : "0"); } catch {}
                    }}
                  />
                  🤖 Modo agente: la IA controla el editor
                  {aiConfig.provider === "local_rust" && (
                    <span style={{ fontWeight: 400, color: "var(--text-muted)" }}> (elige un proveedor IA en ⚙️)</span>
                  )}
                </label>
                <div className="quick-actions-grid" style={{ flexShrink: 0 }}>
                  <button
                    className="secondary-btn"
                    disabled={!activeTab || aiBusy}
                    onClick={() =>
                      sendAiTask(
                        "summarize",
                        "Resumen ejecutivo del documento",
                        "📝 Generar resumen ejecutivo del PDF"
                      )
                    }
                  >
                    <Sparkles size={13} /> Resumir PDF
                  </button>
                  <button
                    className="secondary-btn"
                    disabled={!activeTab}
                    onClick={() => handleExtractTablesToCsv(false)}
                    title="Extractor nativo en Rust por coordenadas X/Y a archivo Excel .CSV"
                  >
                    <FileSpreadsheet size={13} /> Tablas → CSV
                  </button>
                </div>

                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <select
                    className="select-field"
                    value={translateLang}
                    onChange={(e) => setTranslateLang(e.target.value)}
                  >
                    <option value="Inglés">Traducir a Inglés</option>
                    <option value="Español">Traducir a Español</option>
                    <option value="Francés">Traducir a Francés</option>
                    <option value="Portugués">Traducir a Portugués</option>
                    <option value="Alemán">Traducir a Alemán</option>
                  </select>
                  <button
                    className="secondary-btn"
                    disabled={!activeTab || aiBusy}
                    onClick={handleTranslateDocument}
                    title="Traduce el texto directamente sobre el PDF"
                  >
                    <Languages size={14} /> Traducir PDF
                  </button>
                </div>

                <AiCapabilities provider={aiConfig.provider} compact onConfigure={() => setShowAiSettings(true)} />
                <div className="chat-messages">
                  {!activeTab ? (
                    <div className="card-box" style={{ color: "var(--text-secondary)" }}>
                      Abre cualquier PDF para conversar con él, sumar importes, resumirlo, extraer sus tablas a Excel o traducir páginas.
                    </div>
                  ) : (
                    activeTab.chatHistory.map((msg) => (
                      <div key={msg.id} className={`chat-bubble ${msg.role}`}>
                        {msg.role === "assistant" ? (
                          <FormattedMarkdown content={msg.content} />
                        ) : (
                          <div style={{ whiteSpace: "pre-wrap" }}>{msg.content}</div>
                        )}
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="bubble-atts">
                            {msg.attachments.map((a, i) =>
                              a.previewUrl ? (
                                <img key={i} src={a.previewUrl} alt={a.name} title={a.name} />
                              ) : (
                                <span key={i} className="att-chip"><FileText size={12} /> {a.name}</span>
                              )
                            )}
                          </div>
                        )}
                        <div className="bubble-actions">
                          {msg.role === "user" && (
                            <button title="Editar y reenviar este mensaje" disabled={aiBusy} onClick={() => editChatMessage(msg.id)}>
                              <Pencil size={12} /> Editar
                            </button>
                          )}
                          {msg.role === "assistant" && !msg.content.startsWith("⚠️") && msg.content.length > 40 && (
                            <button title="Agregar este texto al PDF como una página nueva" onClick={() => appendTextPageToPdf(msg.content.split("\n\n- ")[0], "Respuesta de la IA")}>
                              <FileText size={12} /> Pasar al PDF
                            </button>
                          )}
                          <button title="Copiar" onClick={() => copyChatMessage(msg.id, msg.content)}>
                            {copiedMsgId === msg.id ? <><Check size={12} /> Copiado</> : <><Copy size={12} /> Copiar</>}
                          </button>
                        </div>
                        {msg.citedPages && msg.citedPages.length > 0 && (
                          <div style={{ marginTop: 6 }}>
                            {msg.citedPages.map((p) => (
                              <span
                                key={p}
                                className="cite-chip"
                                onClick={() => scrollToPage(p)}
                              >
                                Ir a Pág. {p}
                              </span>
                            ))}
                          </div>
                        )}
                        {msg.meta && (
                          <div
                            style={{
                              fontSize: 10.5,
                              color: "var(--text-muted)",
                              marginTop: 5,
                            }}
                          >
                            {msg.meta}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                  {aiBusy && (
                    <div className="chat-bubble assistant thinking">
                      <Loader2 size={15} className="spin" />
                      <span>
                        {statusMsg.startsWith("🤖") ? statusMsg.replace("🤖 ", "") : `Pensando con ${aiConfig.provider === "claude_cli" ? "Claude Code" : aiConfig.provider}`}
                        {" · "}{aiElapsed}s
                      </span>
                      <span className="dots"><i /><i /><i /></span>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form
                  className={`chat-composer-card ${dragOverChat ? "drag-over" : ""}`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("Files")) {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverChat(true);
                    }
                  }}
                  onDragLeave={() => setDragOverChat(false)}
                  onDrop={(e) => {
                    if (!e.dataTransfer.files.length) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverChat(false);
                    addAttachmentFiles(Array.from(e.dataTransfer.files));
                  }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!chatInput.trim() || !activeTab || aiBusy) return;
                    const q = chatInput.trim();
                    setChatInput("");
                    sendChat(q);
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--ai-purple)",
                    }}
                  >
                    <span>💬 Pregúntale a la IA ({aiConfig.provider.toUpperCase()})</span>
                    <DropMenu
                      up
                      label="Plantillas"
                      items={[
                        ...BUILTIN_TEMPLATES.map((t) => ({ label: t.name, onClick: () => { setChatInput(t.text); setTimeout(() => chatInputRef.current?.focus(), 40); } })),
                        ...templates.map((t, i) => ({
                          label: `★ ${t.name}`,
                          separatorBefore: i === 0,
                          onClick: () => { setChatInput(t.text); setTimeout(() => chatInputRef.current?.focus(), 40); },
                        })),
                        {
                          label: "Guardar el texto actual como plantilla…",
                          separatorBefore: true,
                          disabled: !chatInput.trim(),
                          onClick: () =>
                            setDialog({
                              title: "Guardar plantilla",
                              fields: [{ key: "name", label: "Nombre de la plantilla", type: "text", value: chatInput.trim().slice(0, 30) }],
                              onSubmit: (v) => { if (String(v.name).trim()) saveTemplates([...templates, { name: String(v.name).trim(), text: chatInput.trim() }]); },
                            }),
                        },
                        ...(templates.length
                          ? [{
                              label: "Borrar mis plantillas",
                              danger: true,
                              onClick: async () => { if (await askConfirm("¿Borrar todas tus plantillas guardadas?", { okLabel: "Borrar", danger: true })) saveTemplates([]); },
                            }]
                          : []),
                      ]}
                    />
                  </div>
                  {attachments.length > 0 && (
                    <div className="att-row">
                      {attachments.map((a) => (
                        <div key={a.id} className="att-card" title={a.name}>
                          {a.kind === "image" && a.previewUrl ? <img src={a.previewUrl} alt={a.name} /> : <FileText size={18} />}
                          <span>{a.name}</span>
                          <button type="button" onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} title="Quitar adjunto">
                            <XIcon size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    accept="image/*,.pdf,.txt,.csv,.md,.json,.tsv"
                    onChange={(e) => {
                      if (e.target.files) addAttachmentFiles(Array.from(e.target.files));
                      e.target.value = "";
                    }}
                  />
                  <div style={{ display: "flex", gap: 6, alignItems: "flex-end" }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ height: 42, padding: "0 10px", flexShrink: 0 }}
                      disabled={!activeTab || aiBusy}
                      onClick={() => fileInputRef.current?.click()}
                      title="Adjuntar imágenes, PDF o archivos de texto (también puedes arrastrarlos o pegarlos)"
                    >
                      <Paperclip size={16} />
                    </button>
                    <textarea
                      ref={chatInputRef}
                      onPaste={(e) => {
                        const files = Array.from(e.clipboardData.files || []);
                        if (files.length) {
                          e.preventDefault();
                          addAttachmentFiles(files);
                        }
                      }}
                      rows={2}
                      className="chat-composer-input"
                      placeholder={
                        activeTab
                          ? "Ej: ¿Cuánto suman todas las cantidades? o ¿Qué gastos son de septiembre?"
                          : "Abre un PDF primero..."
                      }
                      disabled={!activeTab || aiBusy}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          if (!chatInput.trim() || !activeTab || aiBusy) return;
                          const q = chatInput.trim();
                          setChatInput("");
                          sendChat(q);
                        }
                      }}
                    />
                    <button
                      type="submit"
                      className="primary-btn"
                      style={{ height: 42, padding: "0 13px", flexShrink: 0 }}
                      disabled={!activeTab || aiBusy || !chatInput.trim()}
                      title="Enviar consulta"
                    >
                      <Bot size={16} /> Enviar
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* TAB 2: ESCÁNER Y CENSURA INTELIGENTE DE DATOS SENSIBLES EN RUST */}
            {rightTab === "forms" && !activeTab && (
              <div className="dock-content"><div className="card-box">Abre un PDF para rellenar o diseñar formularios.</div></div>
            )}
            {rightTab === "forms" && activeTab && (
              <FormPanel
                fields={formFields}
                mode={formMode}
                setMode={(m) => { setFormMode(m); if (m !== "design" && activeTool === "form_field") setActiveTool("pan"); }}
                values={formValues}
                setValues={setFormValues}
                selected={selectedField}
                setSelected={setSelectedField}
                newField={newField}
                setNewField={setNewField}
                drawing={activeTool === "form_field"}
                onStartDraw={() => startDrawField()}
                onApply={async () => {
                  await runPro("Formulario rellenado", (b) => Pro.fillFormFields(b, formValues));
                }}
                onFlatten={async () => {
                  if (await askConfirm("Aplanar convierte los campos en contenido fijo (ya no se podrán editar). ¿Continuar?", { okLabel: "Aplanar" }))
                    await runPro("Formulario aplanado", (b) => Pro.flattenForm(b));
                }}
                canAiFill={aiConfig.provider !== "local_rust"}
                onAiFill={() => {
                  setRightTab("ai");
                  setChatInput("Rellena los campos del formulario con estos datos: ");
                  setTimeout(() => chatInputRef.current?.focus(), 60);
                }}
                onUpdateField={async (name, patch) => {
                  try {
                    await commitPdfMutation(await Pro.updateFormField(activeTab.pdfBytes, name, patch), `Campo «${name}» actualizado`);
                    if (patch.rename) setSelectedField(patch.rename);
                  } catch (e: any) { toast(String(e?.message || e), "error"); }
                }}
                onDeleteField={async (name) => {
                  if (!(await askConfirm(`¿Eliminar el campo «${name}»?`, { okLabel: "Eliminar", danger: true }))) return;
                  setSelectedField(null);
                  await runPro(`Campo «${name}» eliminado`, (b) => Pro.deleteFormField(b, name));
                }}
                onExport={exportFormAnswers}
                onImport={() => formImportRef.current?.click()}
                onCheckRequired={async () => {
                  const bytes = await Pro.fillFormFields(activeTab.pdfBytes, formValues);
                  const miss = await Pro.missingRequired(bytes);
                  toast(miss.length ? `Faltan campos obligatorios: ${miss.join(", ")}` : "Todos los campos obligatorios están completos.", miss.length ? "error" : "success");
                }}
                onSaveFillable={() => handleSavePdf(true)}
              />
            )}
            <input ref={formImportRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; if (f) importFormAnswers(f); e.target.value = ""; }} />

            {rightTab === "pii" && (
              <div className="dock-content">
                <div className="card-box" style={{ fontSize: 12 }}>
                  <b>🛡️ Detector Forense en Rust (Rayon + Luhn)</b>
                  <p style={{ margin: "5px 0 0", color: "var(--text-secondary)" }}>
                    Detecta automáticamente RFC, CURP, CLABE interbancaria, tarjetas válidas, correos, teléfonos y montos en todo el PDF para censurarlos en 1 clic.
                  </p>
                </div>

                <button
                  className="primary-btn"
                  disabled={!activeTab}
                  onClick={handleRunRustPiiScan}
                >
                  <ShieldAlert size={15} /> Escanear datos sensibles ahora
                </button>

                {activeTab && activeTab.piiFindings.length > 0 && (
                  <>
                    <button
                      className="secondary-btn"
                      style={{ borderColor: "var(--accent)", color: "var(--accent)" }}
                      disabled={selectedPiiIds.size === 0}
                      onClick={handleRedactSelectedPii}
                    >
                      ██ Censurar {selectedPiiIds.size} elemento(s) seleccionado(s)
                    </button>

                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {activeTab.piiFindings.map((f) => {
                        const checked = selectedPiiIds.has(f.finding_id);
                        return (
                          <div
                            key={f.finding_id}
                            className="card-box"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              padding: "7px 10px",
                              cursor: "pointer",
                            }}
                            onClick={() => scrollToPage(f.page)}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const next = new Set(selectedPiiIds);
                                if (e.target.checked) next.add(f.finding_id);
                                else next.delete(f.finding_id);
                                setSelectedPiiIds(next);
                              }}
                            />
                            <div style={{ flex: 1, fontSize: 12 }}>
                              <b>{f.category}</b>:{" "}
                              <span style={{ fontFamily: "Consolas, monospace" }}>
                                {f.matched_value}
                              </span>
                            </div>
                            <span className="cite-chip">Pág. {f.page}</span>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 3: COMPARADOR VISUAL / LEGAL DE 2 PDFs EN RUST */}
            {rightTab === "diff" && (
              <div className="dock-content">
                <div className="card-box" style={{ fontSize: 12 }}>
                  <b>⚖️ Comparador Myers Diff en Rust</b>
                  <p style={{ margin: "5px 0 0", color: "var(--text-secondary)" }}>
                    Compara el PDF abierto contra otra versión para detectar cláusulas añadidas, párrafos eliminados o cifras modificadas.
                  </p>
                </div>

                <button
                  className="primary-btn"
                  disabled={!activeTab || diffBusy}
                  onClick={handleRunPdfDiff}
                >
                  <FileDiff size={15} /> Elegir 2° PDF y comparar con actual
                </button>

                {diffResult && (
                  <>
                    <div className="card-box" style={{ fontSize: 12 }}>
                      <div>
                        Comparado contra: <b>{diffSecondName}</b>
                      </div>
                      <div style={{ marginTop: 4 }}>
                        Similitud global:{" "}
                        <b style={{ color: "var(--ai-purple)" }}>
                          {diffResult.overall_similarity_percent}%
                        </b>{" "}
                        ({diffResult.elapsed_ms} ms en Rust)
                      </div>
                      <div style={{ marginTop: 4, display: "flex", gap: 10 }}>
                        <span style={{ color: "#10b981" }}>
                          +{diffResult.total_added} añadidas
                        </span>
                        <span style={{ color: "#ef4444" }}>
                          -{diffResult.total_removed} eliminadas
                        </span>
                      </div>
                    </div>

                    <div style={{ overflowY: "auto" }}>
                      {diffResult.chunks.map((c, idx) => (
                        <div key={idx} className={`diff-line ${c.tag}`}>
                          {c.tag === "insert" ? "+ " : c.tag === "delete" ? "- " : "  "}
                          {c.text}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 4: PROCESAMIENTO POR LOTES MULTIHILO EN RUST (RAYON) */}
            {rightTab === "batch" && (
              <div className="dock-content">
                <div className="card-box" style={{ fontSize: 12 }}>
                  <b>⚡ Lotes Multihilo en Rust (Rayon)</b>
                  <p style={{ margin: "5px 0 0", color: "var(--text-secondary)" }}>
                    Procesa decenas de archivos PDF simultáneamente usando todos los núcleos de tu procesador en código máquina nativo Rust.
                  </p>
                </div>

                <button className="secondary-btn" onClick={handlePickBatchFiles}>
                  <FolderOpen size={14} /> Seleccionar varios archivos PDF ({batchFiles.length})
                </button>

                <div className="quick-actions-grid">
                  <button
                    className="primary-btn"
                    disabled={batchFiles.length === 0 || batchBusy}
                    onClick={() => handleExecuteBatch("compress")}
                  >
                    ⚡ Optimizar Lote
                  </button>
                  <button
                    className="secondary-btn"
                    disabled={batchFiles.length === 0 || batchBusy}
                    onClick={() => handleExecuteBatch("audit")}
                  >
                    <FileCheck2 size={14} /> Auditar SHA-256
                  </button>
                </div>

                {batchSummary && (
                  <div className="card-box" style={{ fontSize: 12 }}>
                    <div style={{ fontWeight: 700, color: "var(--success)" }}>
                      ✓ Completado en {batchSummary.elapsed_ms} ms ({batchSummary.threads_used} hilos CPU)
                    </div>
                    <div style={{ marginTop: 4 }}>
                      Archivos OK: {batchSummary.succeeded} / {batchSummary.total_files}
                    </div>
                    <div>
                      Peso total: {(batchSummary.total_old_bytes / 1024).toFixed(1)} KB →{" "}
                      {(batchSummary.total_new_bytes / 1024).toFixed(1)} KB
                    </div>
                    <div style={{ marginTop: 8, maxHeight: 260, overflowY: "auto" }}>
                      {batchSummary.items.map((it, idx) => (
                        <div
                          key={idx}
                          style={{
                            borderTop: "1px solid var(--border-subtle)",
                            padding: "6px 0",
                            fontSize: 11.5,
                          }}
                        >
                          <b>{it.file_name}</b> — {it.pages} pág. · {it.objects} obj.
                          <div style={{ color: "var(--text-secondary)" }}>
                            {it.status} ({(it.new_bytes / 1024).toFixed(1)} KB)
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* BARRA DE ESTADO INFERIOR */}
      <footer className="statusbar">
        <span>{statusMsg}</span>
        <span>
          {activeTab
            ? `Página ${activeTab.currentPage} de ${activeTab.pageCount} · ${activeTab.textItems.length} bloques indexados`
            : "LibrePDF Studio AI · 100 % Gratuito para la Comunidad"}
        </span>
      </footer>

      {/* MODALES */}
      {showConvert && (
        <ConvertModal
          hasDoc={!!activeTab}
          docName={activeTab?.name}
          onPick={runConversion}
          onClose={() => setShowConvert(false)}
        />
      )}

      {showAbout && <AboutModal onClose={() => setShowAbout(false)} />}
      {dialog && <FormDialog spec={dialog} onClose={() => setDialog(null)} />}
      <DialogHost />
      <TaskTray />

      {tabMenu && (() => {
        const mt = tabs.find((x) => x.id === tabMenu.id);
        if (!mt) return null;
        const closeTab = (id: string) => {
          delete pdfJsCacheRef.current[id];
          const remaining = tabs.filter((x) => x.id !== id);
          setTabs(remaining);
          if (activeTabId === id) setActiveTabId(remaining.length ? remaining[remaining.length - 1].id : null);
        };
        return (
          <ContextMenu
            x={tabMenu.x}
            y={tabMenu.y}
            onClose={() => setTabMenu(null)}
            items={[
              {
                label: "Duplicar pestaña (seguir editando otra versión)",
                icon: <Copy size={14} />,
                onClick: () =>
                  hydrateAndCreateTab(
                    mt.name.replace(/\.pdf$/i, "") + " (copia).pdf",
                    null,
                    mt.pdfBytes.slice(),
                    mt.inspection || undefined,
                    true
                  ),
              },
              {
                label: "Guardar una copia como…",
                icon: <Save size={14} />,
                onClick: async () => {
                  const out = await pickSavePath(mt.name.replace(/\.pdf$/i, "") + "_copia.pdf", "pdf");
                  if (out) {
                    await rustWriteBinaryFile(out, mt.pdfBytes);
                    setStatusMsg(`Copia guardada en: ${out}`);
                  }
                },
              },
              {
                label: "Cerrar pestaña",
                separatorBefore: true,
                onClick: async () => {
                  if (mt.modified && !(await askConfirm(`¿Cerrar "${mt.name}" sin guardar cambios?`, { okLabel: "Cerrar sin guardar", danger: true }))) return;
                  closeTab(mt.id);
                },
              },
              {
                label: "Cerrar las demás",
                disabled: tabs.length < 2,
                onClick: async () => {
                  if (tabs.some((x) => x.id !== mt.id && x.modified) && !(await askConfirm("Hay pestañas con cambios sin guardar. ¿Cerrarlas?", { okLabel: "Cerrar", danger: true }))) return;
                  tabs.filter((x) => x.id !== mt.id).forEach((x) => delete pdfJsCacheRef.current[x.id]);
                  setTabs([mt]);
                  setActiveTabId(mt.id);
                },
              },
            ]}
          />
        );
      })()}

      {showAiSettings && (
        <AiSettingsModal
          config={aiConfig}
          onSave={saveAiConfig}
          onClose={() => setShowAiSettings(false)}
        />
      )}

      {textModalState && activeTab && (
        <TextEditorModal
          isEditingExisting={textModalState.isExisting}
          initialText={textModalState.initialText}
          initialFontSize={textModalState.initialFontSize}
          initialColor={textModalState.isExisting ? "#111827" : toolColor}
          currentPage={textModalState.pageNumber}
          pagesText={activeTab.pagesText}
          aiConfig={aiConfig}
          onClose={() => setTextModalState(null)}
          onApply={async ({ text, fontSize, colorHex, coverOriginal }) => {
            const target = textModalState;
            setTextModalState(null);
            const updated = await applyTextEditOnPdf(activeTab.pdfBytes, {
              pageNumber: target.pageNumber,
              ...target.box,
              newText: text,
              fontSize,
              colorHex,
              coverOriginal,
            });
            await commitPdfMutation(
              updated,
              target.isExisting ? "Texto del PDF editado" : "Texto agregado"
            );
          }}
        />
      )}

      {sigTarget && activeTab && (
        <SignatureModal
          onClose={() => setSigTarget(null)}
          onConfirm={async (pngBytes) => {
            const target = sigTarget;
            setSigTarget(null);
            await startPendingImage(pngBytes, true, target.pageNumber, target.box, "signature");
          }}
        />
      )}
    </div>
  );
};
