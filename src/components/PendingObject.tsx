import React, { useRef } from "react";
import { Check, X } from "lucide-react";
import type { PendingObj } from "../types";

interface Props {
  obj: PendingObj;
  zoom: number;
  onChange: (next: PendingObj) => void;
  onApply: () => void;
  onCancel: () => void;
}

/** Imagen / firma / sello flotante: se mueve y se redimensiona antes de aplicarlo al PDF. */
export const PendingObject: React.FC<Props> = ({ obj, zoom, onChange, onApply, onCancel }) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const resizable = obj.kind !== "stamp";
  const aspect = obj.width / Math.max(1, obj.height);

  const startDrag = (e: React.PointerEvent, mode: "move" | "resize") => {
    e.stopPropagation();
    e.preventDefault();
    const el = rootRef.current;
    if (!el) return;
    const sx = e.clientX, sy = e.clientY;
    const o = { ...obj };
    let next = o;
    let raf = 0;
    const paint = () => {
      raf = 0;
      el.style.left = `${next.x * zoom}px`;
      el.style.top = `${next.y * zoom}px`;
      el.style.width = `${next.width * zoom}px`;
      el.style.height = `${next.height * zoom}px`;
    };
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / zoom, dy = (ev.clientY - sy) / zoom;
      if (mode === "move") next = { ...o, x: Math.max(0, o.x + dx), y: Math.max(0, o.y + dy) };
      else {
        const w = Math.max(24, o.width + dx);
        next = { ...o, width: w, height: ev.shiftKey ? Math.max(14, o.height + dy) : w / aspect };
      }
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (raf) cancelAnimationFrame(raf);
      onChange(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={rootRef}
      onPointerDown={(e) => startDrag(e, "move")}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: "absolute",
        left: obj.x * zoom,
        top: obj.y * zoom,
        width: obj.width * zoom,
        height: obj.height * zoom,
        border: "1.6px dashed #2563eb",
        background: "rgba(37,99,235,0.06)",
        cursor: "move",
        zIndex: 40,
        touchAction: "none",
        boxSizing: "border-box",
      }}
    >
      {obj.previewUrl ? (
        <img src={obj.previewUrl} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "contain", pointerEvents: "none", userSelect: "none" }} />
      ) : (
        <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: obj.color, border: `2px solid ${obj.color}`, fontWeight: 800, fontSize: 14 * zoom, letterSpacing: 1, transform: "rotate(-6deg)", pointerEvents: "none" }}>
          {obj.label}
        </div>
      )}
      {resizable && (
        <div
          onPointerDown={(e) => startDrag(e, "resize")}
          title="Arrastra para cambiar el tamaño (Shift = libre)"
          style={{ position: "absolute", right: -6, bottom: -6, width: 12, height: 12, background: "#2563eb", border: "2px solid #fff", borderRadius: 3, cursor: "nwse-resize" }}
        />
      )}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{ position: "absolute", left: 0, top: -34, display: "flex", gap: 4 }}
      >
        <button className="primary-btn" style={{ padding: "4px 9px", fontSize: 12 }} onClick={onApply}>
          <Check size={13} /> Aplicar
        </button>
        <button className="secondary-btn" style={{ padding: "4px 9px", fontSize: 12 }} onClick={onCancel}>
          <X size={13} /> Cancelar
        </button>
      </div>
    </div>
  );
};
