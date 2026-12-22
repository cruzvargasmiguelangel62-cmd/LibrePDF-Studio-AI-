import React, { useEffect, useMemo, useRef, useState } from "react";
import { FormOverlay, type FormMode } from "./FormOverlay";
import type { FormFieldInfo } from "../proTools";
import type * as pdfjsLib from "pdfjs-dist";
import { InlineCanvasTextObject } from "./InlineCanvasTextObject";
import type { SelectedTextObjectState } from "./TextObjectInspector";
import { PendingObject } from "./PendingObject";
import type { EditorTool, PageTextItemInput, PendingObj, SensitiveFinding } from "../types";

interface Props {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  isCurrent: boolean;
  activeTool: EditorTool;
  toolColor: string;
  strokeWidth: number;
  pageTextItems: PageTextItemInput[];
  selectedTextObj: SelectedTextObjectState | null;
  piiFindingsOnPage: SensitiveFinding[];
  showPiiOverlay: boolean;
  searchQuery: string;
  onSelectPage: (pageNumber: number) => void;
  onSelectExistingItem: (item: PageTextItemInput, startInlineEdit: boolean) => void;
  onUpdateSelectedObj: (next: SelectedTextObjectState) => void;
  onCommitSelectedObj: (next: SelectedTextObjectState) => void;
  onClearSelection: () => void;
  onBoxAction: (
    pageNumber: number,
    box: { x: number; y: number; width: number; height: number },
    pts?: { start: { x: number; y: number }; end: { x: number; y: number } }
  ) => void;
  pendingObject?: PendingObj | null;
  onPendingChange?: (next: PendingObj) => void;
  onPendingApply?: () => void;
  onPendingCancel?: () => void;
  onFreehandAction: (pageNumber: number, pts: { x: number; y: number }[]) => void;
  form?: {
    fields: FormFieldInfo[];
    mode: FormMode;
    values: Record<string, string>;
    selected: string | null;
    onValue: (name: string, v: string) => void;
    onSelect: (name: string | null) => void;
    onRect: (name: string, idx: number, r: { x: number; y: number; width: number; height: number }) => void;
  };
}

export const PdfPageView: React.FC<Props> = ({
  pdfDoc,
  pageNumber,
  zoom,
  isCurrent,
  activeTool,
  toolColor,
  strokeWidth,
  pageTextItems,
  selectedTextObj,
  piiFindingsOnPage,
  showPiiOverlay,
  searchQuery,
  onSelectPage,
  onSelectExistingItem,
  onUpdateSelectedObj,
  onCommitSelectedObj,
  onClearSelection,
  onBoxAction,
  onFreehandAction,
  form,
  pendingObject,
  onPendingChange,
  onPendingApply,
  onPendingCancel,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pageSize, setPageSize] = useState<{ w: number; h: number }>({ w: 595, h: 842 });
  const [dragging, setDragging] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [currPt, setCurrPt] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [freePts, setFreePts] = useState<{ x: number; y: number }[]>([]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: any = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        setPageSize({ w: baseVp.width, h: baseVp.height });

        const dpr = window.devicePixelRatio || 1;
        const scaledVp = page.getViewport({ scale: zoom * dpr });

        // Doble búfer: se dibuja en un lienzo oculto y se copia de golpe al visible,
        // así la página anterior permanece en pantalla hasta que la nueva está lista (sin parpadeo)
        const off = document.createElement("canvas");
        off.width = Math.floor(scaledVp.width);
        off.height = Math.floor(scaledVp.height);
        const offCtx = off.getContext("2d");
        if (!offCtx) return;
        renderTask = page.render({ canvasContext: offCtx, viewport: scaledVp });
        await renderTask.promise;
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) return;
        if (canvas.width !== off.width || canvas.height !== off.height) {
          canvas.width = off.width;
          canvas.height = off.height;
        }
        canvas.style.width = `${Math.floor(baseVp.width * zoom)}px`;
        canvas.style.height = `${Math.floor(baseVp.height * zoom)}px`;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(off, 0, 0);
      } catch {
        // Render cancelado al cambiar zoom rápido
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask && renderTask.cancel) {
        try {
          renderTask.cancel();
        } catch {}
      }
    };
  }, [pdfDoc, pageNumber, zoom]);

  const toPdfCoords = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(pageSize.w, (e.clientX - rect.left) / zoom)),
      y: Math.max(0, Math.min(pageSize.h, (e.clientY - rect.top) / zoom)),
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    onSelectPage(pageNumber);
    if (selectedTextObj) {
      onClearSelection();
    }
    if (activeTool === "pan" || activeTool === "edit_text") return;

    const pt = toPdfCoords(e);
    setDragging(true);
    setStartPt(pt);
    setCurrPt(pt);
    latestPtRef.current = pt;
    freePtsRef.current = [pt];
    setFreePts([pt]);
  };

  const freePtsRef = useRef<{ x: number; y: number }[]>([]);
  const latestPtRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const rafRef = useRef<number>(0);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const pt = toPdfCoords(e);
    latestPtRef.current = pt;
    if (activeTool === "draw") freePtsRef.current.push(pt);
    // Un solo repintado por fotograma (antes era uno por cada evento del mouse)
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        setCurrPt(latestPtRef.current);
        if (activeTool === "draw") setFreePts(freePtsRef.current.slice());
      });
    }
  };

  const handleMouseUp = () => {
    if (!dragging) return;
    setDragging(false);
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }

    if (activeTool === "draw") {
      const pts = freePtsRef.current;
      if (pts.length >= 2) {
        onFreehandAction(pageNumber, pts);
      }
      freePtsRef.current = [];
      setFreePts([]);
      return;
    }

    const end = latestPtRef.current;
    const x = Math.min(startPt.x, end.x);
    const y = Math.min(startPt.y, end.y);
    const width = Math.abs(end.x - startPt.x);
    const height = Math.abs(end.y - startPt.y);
    onBoxAction(pageNumber, { x, y, width, height }, { start: startPt, end });
  };

  const qLower = searchQuery.trim().toLowerCase();
  const matchingSearchItems = qLower
    ? pageTextItems.filter((it) => it.text.toLowerCase().includes(qLower))
    : [];

  const cursorByTool: Record<EditorTool, string> = {
    pan: "grab",
    edit_text: "text",
    add_text: "crosshair",
    highlight: "crosshair",
    redact: "crosshair",
    draw: "crosshair",
    rect: "crosshair",
    signature: "crosshair",
    image: "crosshair",
    stamp: "copy",
    underline: "crosshair",
    strike: "crosshair",
    line: "crosshair",
    arrow: "crosshair",
    ellipse: "crosshair",
    note: "copy",
    link: "crosshair",
    form_field: "crosshair",
  };

  const isLineTool = activeTool === "line" || activeTool === "arrow";
  const previewBox = dragging && activeTool !== "draw" && !isLineTool && {
    left: Math.min(startPt.x, currPt.x) * zoom,
    top: Math.min(startPt.y, currPt.y) * zoom,
    width: Math.max(4, Math.abs(currPt.x - startPt.x) * zoom),
    height: Math.max(4, Math.abs(currPt.y - startPt.y) * zoom),
  };

  return (
    <div
      id={`pdf-page-${pageNumber}`}
      className={`pdf-page-wrapper ${isCurrent ? "current-page" : ""}`}
      style={{
        width: Math.floor(pageSize.w * zoom),
        height: Math.floor(pageSize.h * zoom),
        cursor: cursorByTool[activeTool],
      }}
    >
      <canvas ref={canvasRef} style={{ display: "block" }} />
      {form && (
        <FormOverlay fields={form.fields} pageNumber={pageNumber} zoom={zoom} mode={form.mode} values={form.values} selected={form.selected} interactive={activeTool === "pan"} onValue={form.onValue} onSelect={form.onSelect} onRect={form.onRect} />
      )}

      <div
        className="pdf-interactive-layer"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
      >
        {/* Resaltados de búsqueda en tiempo real */}
        {matchingSearchItems.map((it) => (
          <div
            key={`s_${it.id}`}
            className="search-hotspot"
            style={{
              left: it.x * zoom,
              top: it.y * zoom,
              width: it.width * zoom,
              height: it.height * zoom,
            }}
          />
        ))}

        {/* Overlay de hallazgos de datos sensibles (RFC, CURP, correos, montos) */}
        {showPiiOverlay &&
          piiFindingsOnPage.map((f) => (
            <div
              key={f.finding_id}
              className="pii-hotspot"
              title={`${f.category}: ${f.masked_preview}`}
              style={{
                left: f.x * zoom,
                top: f.y * zoom,
                width: f.width * zoom,
                height: f.height * zoom,
              }}
            />
          ))}

        {/* Hotspots de objetos de texto del PDF: 1 clic selecciona con caja azul punteada + panel Text; doble clic edita inline sobre la hoja */}
        {activeTool === "edit_text" &&
          pageTextItems.map((it) => {
            if (selectedTextObj && selectedTextObj.id === it.id) return null;
            return (
              <div
                key={it.id}
                className="editable-text-hotspot"
                style={{
                  left: it.x * zoom,
                  top: it.y * zoom,
                  width: it.width * zoom,
                  height: it.height * zoom,
                  borderColor: "transparent",
                  background: "transparent",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.borderColor = "rgba(37, 99, 235, 0.55)";
                  e.currentTarget.style.background = "rgba(37, 99, 235, 0.06)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.borderColor = "transparent";
                  e.currentTarget.style.background = "transparent";
                }}
                title={`${it.rawFontName || "Font"} (${it.fontSize}pt) — Clic para seleccionar · Doble clic para editar sobre la hoja`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectPage(pageNumber);
                  onSelectExistingItem(it, false);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onSelectPage(pageNumber);
                  onSelectExistingItem(it, true);
                }}
              />
            );
          })}

        {/* Objeto de texto actualmente seleccionado (marco azul punteado + 8 nodos azules + cursor inline) */}
        {selectedTextObj && selectedTextObj.page === pageNumber && (
          <InlineCanvasTextObject
            obj={selectedTextObj}
            zoom={zoom}
            onUpdate={onUpdateSelectedObj}
            onCommit={onCommitSelectedObj}
          />
        )}

        {/* Vista previa SVG/CSS al arrastrar una herramienta */}
        {previewBox && (
          <div
            style={{
              position: "absolute",
              left: previewBox.left,
              top: previewBox.top,
              width: previewBox.width,
              height: previewBox.height,
              border:
                activeTool === "redact"
                  ? "2px solid #111"
                  : `1.8px dashed ${toolColor}`,
              background:
                activeTool === "highlight"
                  ? "rgba(250, 204, 21, 0.35)"
                  : activeTool === "redact"
                  ? "rgba(15, 17, 23, 0.85)"
                  : activeTool === "edit_text"
                  ? "rgba(255, 255, 255, 0.88)"
                  : "rgba(239, 68, 68, 0.1)",
              pointerEvents: "none",
            }}
          />
        )}

        {dragging && isLineTool && (
          <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
            <line x1={startPt.x * zoom} y1={startPt.y * zoom} x2={currPt.x * zoom} y2={currPt.y * zoom} stroke={toolColor} strokeWidth={Math.max(1.5, strokeWidth * zoom)} strokeLinecap="round" />
          </svg>
        )}

        {pendingObject && pendingObject.page === pageNumber && onPendingChange && onPendingApply && onPendingCancel && (
          <PendingObject obj={pendingObject} zoom={zoom} onChange={onPendingChange} onApply={onPendingApply} onCancel={onPendingCancel} />
        )}

        {dragging && activeTool === "draw" && freePts.length > 1 && (
          <svg
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              pointerEvents: "none",
            }}
          >
            <polyline
              fill="none"
              stroke={toolColor}
              strokeWidth={strokeWidth * zoom}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={freePts.map((p) => `${p.x * zoom},${p.y * zoom}`).join(" ")}
            />
          </svg>
        )}
      </div>
    </div>
  );
};
