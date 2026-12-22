export type EditorTool =
  | "pan"
  | "edit_text"
  | "add_text"
  | "highlight"
  | "redact"
  | "draw"
  | "rect"
  | "signature"
  | "image"
  | "stamp"
  | "underline"
  | "strike"
  | "line"
  | "arrow"
  | "ellipse"
  | "note"
  | "link"
  | "form_field";

export interface PdfBookmark {
  title: string;
  page: number;
}

export interface PdfInspection {
  version: string;
  page_count: number;
  object_count: number;
  encrypted: boolean;
  file_size_bytes: number;
  sha256: string;
  metadata: Record<string, string>;
  bookmarks: PdfBookmark[];
  parse_time_ms: number;
}

export interface PageTextItemInput {
  id: string;
  page: number; // 1-based
  text: string;
  x: number; // top-left points
  y: number;
  width: number;
  height: number;
  fontSize?: number;
  origPdfX?: number;
  origPdfY?: number;
  rawFontName?: string;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  fontType?: string;
  isEmbedded?: boolean;
}

export interface SensitiveFinding {
  finding_id: string;
  item_id: string;
  page: number;
  category: string;
  matched_value: string;
  masked_preview: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiffChunk {
  tag: "equal" | "insert" | "delete";
  text: string;
}

export interface PageDiffSummary {
  page: number;
  similarity_percent: number;
  added_lines: number;
  removed_lines: number;
}

export interface PdfDiffResult {
  overall_similarity_percent: number;
  total_added: number;
  total_removed: number;
  total_unchanged: number;
  elapsed_ms: number;
  page_summaries: PageDiffSummary[];
  chunks: DiffChunk[];
}

export interface BatchItemReport {
  file_name: string;
  input_path: string;
  output_path: string | null;
  status: string;
  pages: number;
  objects: number;
  old_bytes: number;
  new_bytes: number;
  saved_percent: number;
  sha256: string;
}

export interface BatchSummary {
  total_files: number;
  succeeded: number;
  total_old_bytes: number;
  total_new_bytes: number;
  elapsed_ms: number;
  threads_used: number;
  items: BatchItemReport[];
}

export interface AiConfig {
  provider: "local_rust" | "ollama" | "gemini" | "groq" | "openai" | "anthropic" | "claude_cli" | "gemini_cli";
  api_key: string;
  model: string;
  base_url: string;
}

export interface AiResponse {
  answer: string;
  cited_pages: number[];
  provider_used: string;
  elapsed_ms: number;
}

export interface ChatAttachment {
  id: string;
  name: string;
  kind: "image" | "pdf" | "text";
  mime: string;
  bytes: Uint8Array;
  previewUrl?: string;
  width?: number;
  height?: number;
  pageCount?: number;
  text?: string; // texto extraído (PDF) o contenido (txt/csv)
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: { name: string; kind: string; previewUrl?: string }[];
  citedPages?: number[];
  meta?: string;
}

export interface DocTab {
  id: string;
  name: string;
  filePath: string | null;
  pdfBytes: Uint8Array;
  undoStack: Uint8Array[];
  redoStack: Uint8Array[];
  modified: boolean;
  pageCount: number;
  currentPage: number; // 1-based
  zoom: number;
  pagesText: string[];
  textItems: PageTextItemInput[];
  ocrPagesDone: number[];
  customBookmarks: PdfBookmark[];
  inspection: PdfInspection | null;
  piiFindings: SensitiveFinding[];
  chatHistory: ChatMessage[];
}

/** Imagen, firma o sello flotante: se coloca, se mueve/redimensiona y luego se aplica al PDF. */
export interface PendingObj {
  kind: "image" | "signature" | "stamp";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  imageBytes?: Uint8Array;
  isPng?: boolean;
  previewUrl?: string;
  label?: string;
  color?: string;
}
