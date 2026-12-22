import React, { useEffect, useRef, useState } from "react";
import type { SelectedTextObjectState } from "./TextObjectInspector";

interface Props {
  obj: SelectedTextObjectState;
  zoom: number;
  onUpdate: (next: SelectedTextObjectState) => void;
  onCommit: (next: SelectedTextObjectState) => void;
}

const HANDLE_POSITIONS: { key: string; left: string; top: string; cursor: string }[] = [
  { key: "nw", left: "-4px", top: "-4px", cursor: "nwse-resize" },
  { key: "n", left: "calc(50% - 3px)", top: "-4px", cursor: "ns-resize" },
  { key: "ne", left: "calc(100% - 3px)", top: "-4px", cursor: "nesw-resize" },
  { key: "e", left: "calc(100% - 3px)", top: "calc(50% - 3px)", cursor: "ew-resize" },
  { key: "se", left: "calc(100% - 3px)", top: "calc(100% - 3px)", cursor: "nwse-resize" },
  { key: "s", left: "calc(50% - 3px)", top: "calc(100% - 3px)", cursor: "ns-resize" },
  { key: "sw", left: "-4px", top: "calc(100% - 3px)", cursor: "nesw-resize" },
  { key: "w", left: "-4px", top: "calc(50% - 3px)", cursor: "ew-resize" },
];

export const InlineCanvasTextObject: React.FC<Props> = ({
  obj,
  zoom,
  onUpdate,
  onCommit,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  // Posición original (para tapar el texto viejo mientras se aplica el cambio)
  const home = useRef({ x: obj.x, y: obj.y, w: obj.width, h: obj.height });
  const [pendingMove, setPendingMove] = useState(false);

  useEffect(() => {
    if (obj.isEditingInline && inputRef.current) {
      inputRef.current.focus();
    }
  }, [obj.isEditingInline]);

  useEffect(() => {
    if (!pendingMove) return;
    const t = setTimeout(() => setPendingMove(false), 20000); // por si el guardado falla
    return () => clearTimeout(t);
  }, [pendingMove]);

  // Arrastre en tiempo real: se mueve el elemento directamente con transform (sin re-render de React)
  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (obj.isEditingInline || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const el = rootRef.current;
    if (!el) return;
    el.setPointerCapture?.(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = obj.x;
    const origY = obj.y;
    let dx = 0;
    let dy = 0;
    let moved = false;
    let raf = 0;

    const paint = () => {
      raf = 0;
      el.style.transform = `translate(${dx * zoom}px, ${dy * zoom}px)`;
    };

    const onMove = (ev: PointerEvent) => {
      dx = Math.max(-origX, (ev.clientX - startX) / zoom);
      dy = Math.max(-origY, (ev.clientY - startY) / zoom);
      if (!moved && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
        moved = true;
        if (ghostRef.current) ghostRef.current.style.display = "flex";
        el.style.willChange = "transform";
        el.style.cursor = "grabbing";
      }
      if (!raf) raf = requestAnimationFrame(paint);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (raf) cancelAnimationFrame(raf);
      el.style.willChange = "";
      el.style.cursor = "";
      if (!moved) {
        el.style.transform = "";
        return;
      }
      // Al soltar: el elemento ya aparece en su nueva posición al instante; el PDF se actualiza después.
      const next = { ...obj, x: origX + dx, y: origY + dy };
      el.style.transform = "";
      setPendingMove(true);
      onUpdate(next);
      onCommit(next);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const boxW = Math.max(obj.width * zoom + 8, (obj.currentText.length * obj.fontSize * 0.56 + 16) * zoom);
  const boxH = Math.max(obj.height * zoom + 4, obj.fontSize * 1.32 * zoom);

  return (
    <>
    {pendingMove && (
      <div
        style={{
          position: "absolute",
          left: home.current.x * zoom - 2,
          top: home.current.y * zoom - 2,
          width: home.current.w * zoom + 4,
          height: home.current.h * zoom + 4,
          background: "#ffffff",
          zIndex: 29,
          pointerEvents: "none",
        }}
      />
    )}
    <div
      ref={rootRef}
      style={{
        position: "absolute",
        touchAction: "none",
        left: obj.x * zoom - 2,
        top: obj.y * zoom - 2,
        width: boxW,
        height: boxH,
        border: "1.6px dotted #2563eb",
        background: obj.isEditingInline || pendingMove ? "rgba(255, 255, 255, 0.96)" : "rgba(37, 99, 235, 0.04)",
        boxSizing: "border-box",
        zIndex: 30,
        cursor: obj.isEditingInline ? "text" : "move",
      }}
      onPointerDown={handleDragStart}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onUpdate({ ...obj, isEditingInline: true });
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Copia fantasma del texto: se ve mientras arrastras y mientras se aplica el cambio */}
      <div
        ref={ghostRef}
        style={{
          display: pendingMove ? "flex" : "none",
          alignItems: "center",
          position: "absolute",
          inset: 0,
          padding: "0 2px",
          pointerEvents: "none",
          whiteSpace: "pre",
          overflow: "hidden",
          background: "rgba(255,255,255,0.96)",
          color: obj.fillColor,
          fontFamily: `"${obj.fontFamily}", Arial, sans-serif`,
          fontSize: `${obj.fontSize * zoom}px`,
          fontWeight: obj.bold ? 700 : 400,
          fontStyle: obj.italic ? "italic" : "normal",
        }}
      >
        {obj.currentText}
      </div>

      {/* 8 cuadritos azules de control de objeto idénticos a Master PDF Editor */}
      {HANDLE_POSITIONS.map((h) => (
        <div
          key={h.key}
          style={{
            position: "absolute",
            left: h.left,
            top: h.top,
            width: 6,
            height: 6,
            background: "#2563eb",
            border: "1px solid #ffffff",
            cursor: h.cursor,
            pointerEvents: "none",
          }}
        />
      ))}

      {/* Editor inline directo sobre el mismo documento (con cursor parpadeante, sin ventana emergente) */}
      {obj.isEditingInline && (
        <input
          ref={inputRef}
          value={obj.currentText}
          onChange={(e) => onUpdate({ ...obj, currentText: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onCommit({ ...obj, isEditingInline: false });
            } else if (e.key === "Escape") {
              e.preventDefault();
              onUpdate({ ...obj, currentText: obj.originalText, isEditingInline: false });
            }
          }}
          onBlur={() => {
            onCommit({ ...obj, isEditingInline: false });
          }}
          style={{
            width: "100%",
            height: "100%",
            border: "none",
            outline: "none",
            padding: "0 2px",
            margin: 0,
            background: "transparent",
            color: obj.fillColor,
            fontFamily: `"${obj.fontFamily}", Arial, sans-serif`,
            fontSize: `${obj.fontSize * zoom}px`,
            fontWeight: obj.bold ? 700 : 400,
            fontStyle: obj.italic ? "italic" : "normal",
            letterSpacing: `${obj.charSpacing * zoom}px`,
            wordSpacing: `${obj.wordSpacing * zoom}px`,
          }}
        />
      )}
    </div>
    </>
  );
};
