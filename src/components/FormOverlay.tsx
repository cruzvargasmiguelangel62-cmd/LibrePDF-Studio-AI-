import React, { useRef, useState } from "react";
import type { FormFieldInfo } from "../proTools";

export type FormMode = "off" | "fill" | "design";

interface Props {
  fields: FormFieldInfo[];
  pageNumber: number;
  zoom: number;
  mode: FormMode;
  values: Record<string, string>;
  selected: string | null;
  interactive: boolean; // false mientras hay otra herramienta de dibujo activa
  onValue: (name: string, v: string) => void;
  onSelect: (name: string | null) => void;
  onRect: (name: string, widgetIndex: number, r: { x: number; y: number; width: number; height: number }) => void;
}

/** Capa sobre la página: campos escribibles en vivo (Rellenar) o cajas movibles (Diseñar). */
export const FormOverlay: React.FC<Props> = ({ fields, pageNumber, zoom, mode, values, selected, interactive, onValue, onSelect, onRect }) => {
  const [drag, setDrag] = useState<{ name: string; idx: number; x: number; y: number; width: number; height: number } | null>(null);
  const dragRef = useRef<{ kind: "move" | "resize"; sx: number; sy: number; r: { x: number; y: number; width: number; height: number } } | null>(null);
  if (mode === "off") return null;

  const items: { f: FormFieldInfo; idx: number; r: { x: number; y: number; width: number; height: number } }[] = [];
  for (const f of fields) (f.widgets || []).forEach((w, idx) => { if (w.page === pageNumber) items.push({ f, idx, r: w }); });

  const startDrag = (e: React.PointerEvent, f: FormFieldInfo, idx: number, r: any, kind: "move" | "resize") => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    onSelect(f.name);
    dragRef.current = { kind, sx: e.clientX, sy: e.clientY, r: { ...r } };
    setDrag({ name: f.name, idx, ...r });
  };
  const moveDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || !drag) return;
    const dx = (e.clientX - d.sx) / zoom, dy = (e.clientY - d.sy) / zoom;
    setDrag({ ...drag, ...(d.kind === "move" ? { x: d.r.x + dx, y: d.r.y + dy } : { width: Math.max(14, d.r.width + dx), height: Math.max(14, d.r.height + dy) }) });
  };
  const endDrag = () => {
    if (drag && dragRef.current) {
      const o = dragRef.current.r;
      if (Math.abs(drag.x - o.x) + Math.abs(drag.y - o.y) + Math.abs(drag.width - o.width) + Math.abs(drag.height - o.height) > 1)
        onRect(drag.name, drag.idx, { x: drag.x, y: drag.y, width: drag.width, height: drag.height });
    }
    dragRef.current = null;
    setDrag(null);
  };

  return (
    <div className="form-overlay" style={{ pointerEvents: "none" }}>
      {items.map(({ f, idx, r: r0 }) => {
        const r = drag && drag.name === f.name && drag.idx === idx ? drag : r0;
        const style: React.CSSProperties = { left: r.x * zoom, top: r.y * zoom, width: r.width * zoom, height: r.height * zoom, pointerEvents: interactive ? "auto" : "none" };
        const val = values[f.name] ?? f.value;
        const missing = !!f.required && (!val || val === "no");
        if (mode === "design") {
          const sel = selected === f.name;
          return (
            <div
              key={`${f.name}_${idx}`}
              className={`form-box design ${sel ? "selected" : ""}`}
              style={style}
              title={`${f.name} (${f.type})${f.required ? " · obligatorio" : ""} — arrastra para mover`}
              onPointerDown={(e) => startDrag(e, f, idx, r, "move")}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
            >
              <span className="form-tag">{f.name}{f.required ? " *" : ""}</span>
              {sel && <span className="form-resize" onPointerDown={(e) => startDrag(e, f, idx, r, "resize")} onPointerMove={moveDrag} onPointerUp={endDrag} />}
            </div>
          );
        }
        const fs = Math.max(9, Math.min(r.height * zoom * 0.62, 18 * zoom));
        const common = { style: { ...style, fontSize: fs }, className: `form-box fill ${missing ? "missing" : ""}`, title: f.tooltip || f.name, onFocus: () => onSelect(f.name) };
        if (f.type === "checkbox")
          return <label key={`${f.name}_${idx}`} {...common} className={`${common.className} check`}><input type="checkbox" checked={val === "sí"} onChange={(e) => onValue(f.name, e.target.checked ? "sí" : "no")} disabled={f.readOnly} /></label>;
        if (f.type === "radio") {
          const opt = f.options?.[idx] ?? String(idx);
          return <label key={`${f.name}_${idx}`} {...common} className={`${common.className} check`}><input type="radio" name={`${f.name}_p${pageNumber}`} checked={val === opt} onChange={() => onValue(f.name, opt)} disabled={f.readOnly} /></label>;
        }
        if (f.type === "dropdown" || f.type === "list")
          return (
            <select key={`${f.name}_${idx}`} {...common} value={val} onChange={(e) => onValue(f.name, e.target.value)} disabled={f.readOnly}>
              <option value="">—</option>
              {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          );
        if (f.type === "text")
          return f.multiline ? (
            <textarea key={`${f.name}_${idx}`} {...common} value={val} maxLength={f.maxLength} readOnly={f.readOnly} onChange={(e) => onValue(f.name, e.target.value)} />
          ) : (
            <input key={`${f.name}_${idx}`} {...common} value={val} maxLength={f.maxLength} readOnly={f.readOnly} onChange={(e) => onValue(f.name, e.target.value)} />
          );
        return <div key={`${f.name}_${idx}`} {...common} className="form-box fill static">{f.type === "signature" ? "✍ firma" : f.type === "button" ? "▭ botón" : ""}</div>;
      })}
    </div>
  );
};
