import React, { useEffect, useState } from "react";
import { FileCheck2 } from "lucide-react";
import type { FieldPatch, FieldValidation, FormFieldInfo, FormFieldKind } from "../proTools";
import type { FormMode } from "./FormOverlay";

export interface NewFieldSpec {
  kind: FormFieldKind;
  name: string;
  label: string;
  optionsText: string;
  tooltip: string;
  required: boolean;
  validation: FieldValidation;
  bg: string;
  border: string;
  fontSize: number;
  maxLength: number;
}

export const defaultNewField: NewFieldSpec = { kind: "text", name: "", label: "", optionsText: "", tooltip: "", required: false, validation: "none", bg: "#ffffff", border: "#2d5ccc", fontSize: 0, maxLength: 0 };

const KINDS: { v: FormFieldKind; l: string }[] = [
  { v: "text", l: "Texto de una línea" },
  { v: "multiline", l: "Texto largo (varias líneas)" },
  { v: "checkbox", l: "Casilla de verificación" },
  { v: "radio", l: "Opción única (radio)" },
  { v: "dropdown", l: "Lista desplegable" },
  { v: "list", l: "Lista de selección" },
  { v: "signature", l: "Campo de firma" },
  { v: "button_reset", l: "Botón «Borrar formulario»" },
  { v: "button_print", l: "Botón «Imprimir»" },
];

interface Props {
  fields: FormFieldInfo[];
  mode: FormMode;
  setMode: (m: FormMode) => void;
  values: Record<string, string>;
  setValues: (v: Record<string, string>) => void;
  selected: string | null;
  setSelected: (n: string | null) => void;
  newField: NewFieldSpec;
  setNewField: (n: NewFieldSpec) => void;
  drawing: boolean;
  onStartDraw: () => void;
  onApply: () => void | Promise<void>;
  onFlatten: () => void | Promise<void>;
  onAiFill: () => void;
  canAiFill: boolean;
  onUpdateField: (name: string, patch: FieldPatch) => void | Promise<void>;
  onDeleteField: (name: string) => void | Promise<void>;
  onExport: (fmt: "json" | "csv") => void;
  onImport: () => void;
  onCheckRequired: () => void;
  onSaveFillable: () => void;
}

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div style={{ marginBottom: 7 }}>
    <label style={{ fontSize: 11.5, fontWeight: 600, display: "block", marginBottom: 3 }}>{label}</label>
    {children}
  </div>
);

export const FormPanel: React.FC<Props> = (p) => {
  const { fields, mode, values } = p;
  const dirty = fields.some((f) => (values[f.name] ?? "") !== f.value);
  const sel = fields.find((f) => f.name === p.selected) || null;
  const [edit, setEdit] = useState<{ name: string; tooltip: string; required: boolean; readOnly: boolean; optionsText: string; x: number; y: number; w: number; h: number; maxLength: number; validation: FieldValidation } | null>(null);
  useEffect(() => {
    if (!sel) return setEdit(null);
    setEdit({ name: sel.name, tooltip: sel.tooltip || "", required: !!sel.required, readOnly: !!sel.readOnly, optionsText: (sel.options || []).join("\n"), x: Math.round(sel.rect?.x ?? 0), y: Math.round(sel.rect?.y ?? 0), w: Math.round(sel.rect?.width ?? 0), h: Math.round(sel.rect?.height ?? 0), maxLength: sel.maxLength || 0, validation: "none" });
  }, [p.selected, fields]);
  const nf = p.newField;
  const set = (patch: Partial<NewFieldSpec>) => p.setNewField({ ...nf, ...patch });
  const needsOptions = ["radio", "dropdown", "list"].includes(nf.kind);
  const isText = nf.kind === "text" || nf.kind === "multiline";

  return (
    <div className="dock-content">
      <div className="form-mode-switch">
        <button className={mode === "fill" ? "active" : ""} onClick={() => p.setMode("fill")}>✍ Rellenar</button>
        <button className={mode === "design" ? "active" : ""} onClick={() => p.setMode("design")}>🛠 Diseñar formulario</button>
        <button className={mode === "off" ? "active" : ""} onClick={() => p.setMode("off")} title="Ocultar los campos sobre la página">👁</button>
      </div>

      {mode !== "design" && (
        <>
          <div className="card-box" style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
            {fields.length === 0
              ? "Este PDF aún no tiene campos. Cambia a «Diseñar formulario» para crear uno, o abre un PDF con campos."
              : "Escribe directamente sobre la página (los campos obligatorios sin llenar salen en rojo) o aquí abajo. Pulsa «Aplicar» para guardarlos en el PDF."}
          </div>
          {fields.filter((f) => f.type !== "button" && f.type !== "signature" && f.type !== "other").map((f) => (
            <Row key={f.name} label={`${f.name}${f.required ? " *" : ""}`}>
              {f.type === "checkbox" ? (
                <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 12.5 }}>
                  <input type="checkbox" checked={(values[f.name] ?? f.value) === "sí"} onChange={(e) => p.setValues({ ...values, [f.name]: e.target.checked ? "sí" : "no" })} /> Marcada
                </label>
              ) : f.options ? (
                <select className="select-field" value={values[f.name] ?? ""} onChange={(e) => p.setValues({ ...values, [f.name]: e.target.value })}>
                  <option value="">(vacío)</option>
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : f.multiline ? (
                <textarea className="input-field" rows={3} value={values[f.name] ?? ""} onChange={(e) => p.setValues({ ...values, [f.name]: e.target.value })} />
              ) : (
                <input className="input-field" value={values[f.name] ?? ""} maxLength={f.maxLength || undefined} onChange={(e) => p.setValues({ ...values, [f.name]: e.target.value })} />
              )}
            </Row>
          ))}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button className="primary-btn" style={{ flex: 1 }} disabled={!dirty} onClick={p.onApply}><FileCheck2 size={14} /> Aplicar valores</button>
            <button className="secondary-btn" onClick={p.onFlatten} title="Convierte los campos en contenido fijo">Aplanar</button>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button className="secondary-btn ai-accent" disabled={!p.canAiFill} onClick={p.onAiFill}>✦ Rellenar con IA</button>
            <button className="secondary-btn" onClick={p.onCheckRequired}>Comprobar obligatorios</button>
            <button className="secondary-btn" onClick={() => p.onExport("json")}>Exportar respuestas (JSON)</button>
            <button className="secondary-btn" onClick={() => p.onExport("csv")}>Exportar (CSV)</button>
            <button className="secondary-btn" onClick={p.onImport}>Importar respuestas…</button>
          </div>
        </>
      )}

      {mode === "design" && (
        <>
          <div className="card-box" style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
            <b style={{ color: "var(--text-primary)" }}>Diseñador.</b> 1) Elige el tipo y sus propiedades. 2) Pulsa «Dibujar en la página» y arrastra un recuadro. 3) Mueve o redimensiona los campos con el ratón. 4) Guarda: el PDF queda rellenable para quien lo reciba.
          </div>

          <div className="card-box">
            <b style={{ fontSize: 12 }}>Nuevo campo</b>
            <Row label="Tipo">
              <select className="select-field" value={nf.kind} onChange={(e) => set({ kind: e.target.value as FormFieldKind })}>
                {KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}
              </select>
            </Row>
            <Row label={nf.kind === "radio" ? "Nombre del grupo (todas las opciones del grupo usan el mismo)" : "Nombre interno (vacío = automático)"}>
              <input className="input-field" value={nf.name} placeholder="p. ej. nombre_completo" onChange={(e) => set({ name: e.target.value.replace(/[^\w.\-áéíóúñÁÉÍÓÚÑ]/g, "_") })} />
            </Row>
            {(nf.kind === "radio" || nf.kind.startsWith("button")) && (
              <Row label={nf.kind === "radio" ? "Texto de esta opción" : "Texto del botón"}>
                <input className="input-field" value={nf.label} onChange={(e) => set({ label: e.target.value })} />
              </Row>
            )}
            {(nf.kind === "dropdown" || nf.kind === "list") && (
              <Row label="Opciones (una por línea)">
                <textarea className="input-field" rows={3} value={nf.optionsText} onChange={(e) => set({ optionsText: e.target.value })} />
              </Row>
            )}
            <Row label="Ayuda al pasar el cursor (opcional)">
              <input className="input-field" value={nf.tooltip} onChange={(e) => set({ tooltip: e.target.value })} />
            </Row>
            {isText && (
              <Row label="Validación">
                <select className="select-field" value={nf.validation} onChange={(e) => set({ validation: e.target.value as FieldValidation })}>
                  <option value="none">Ninguna</option>
                  <option value="number">Número con 2 decimales</option>
                  <option value="integer">Número entero</option>
                  <option value="percent">Porcentaje</option>
                  <option value="date">Fecha (dd/mm/aaaa)</option>
                  <option value="email">Correo electrónico</option>
                </select>
              </Row>
            )}
            {isText && (
              <div style={{ display: "flex", gap: 8 }}>
                <Row label="Máx. caracteres (0 = sin límite)"><input className="input-field" type="number" min={0} value={nf.maxLength} onChange={(e) => set({ maxLength: +e.target.value })} /></Row>
                <Row label="Tamaño letra (0 = auto)"><input className="input-field" type="number" min={0} max={48} value={nf.fontSize} onChange={(e) => set({ fontSize: +e.target.value })} /></Row>
              </div>
            )}
            <div style={{ display: "flex", gap: 14, alignItems: "center", margin: "4px 0 8px", fontSize: 12 }}>
              <label style={{ display: "flex", gap: 5, alignItems: "center" }}><input type="checkbox" checked={nf.required} onChange={(e) => set({ required: e.target.checked })} /> Obligatorio</label>
              <label style={{ display: "flex", gap: 5, alignItems: "center" }}>Fondo <input type="color" value={nf.bg} onChange={(e) => set({ bg: e.target.value })} /></label>
              <label style={{ display: "flex", gap: 5, alignItems: "center" }}>Borde <input type="color" value={nf.border} onChange={(e) => set({ border: e.target.value })} /></label>
            </div>
            <button className={p.drawing ? "primary-btn" : "secondary-btn ai-accent"} style={{ width: "100%" }} onClick={p.onStartDraw}>
              {p.drawing ? "Arrastra un recuadro en la página… (clic para repetir)" : "＋ Dibujar en la página"}
            </button>
            {needsOptions && nf.kind !== "radio" && !nf.optionsText.trim() && <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>Sin opciones se crean «Opción 1» y «Opción 2».</div>}
          </div>

          <div className="card-box">
            <b style={{ fontSize: 12 }}>Campos del documento ({fields.length})</b>
            {fields.length === 0 && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>Aún no hay campos.</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 6, maxHeight: 160, overflowY: "auto" }}>
              {fields.map((f) => (
                <button key={f.name} className={`form-list-item ${p.selected === f.name ? "active" : ""}`} onClick={() => p.setSelected(f.name)}>
                  <span>{f.name}{f.required ? " *" : ""}</span>
                  <span style={{ color: "var(--text-muted)" }}>{f.type} · pág. {f.page ?? "?"}</span>
                </button>
              ))}
            </div>
          </div>

          {sel && edit && (
            <div className="card-box">
              <b style={{ fontSize: 12 }}>Propiedades de «{sel.name}»</b>
              <Row label="Nombre"><input className="input-field" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Row>
              <Row label="Ayuda"><input className="input-field" value={edit.tooltip} onChange={(e) => setEdit({ ...edit, tooltip: e.target.value })} /></Row>
              {(sel.type === "dropdown" || sel.type === "list") && (
                <Row label="Opciones (una por línea)"><textarea className="input-field" rows={3} value={edit.optionsText} onChange={(e) => setEdit({ ...edit, optionsText: e.target.value })} /></Row>
              )}
              {sel.type === "text" && (
                <Row label="Validación (reemplaza la actual)">
                  <select className="select-field" value={edit.validation} onChange={(e) => setEdit({ ...edit, validation: e.target.value as FieldValidation })}>
                    <option value="none">No cambiar</option><option value="number">Número</option><option value="integer">Entero</option><option value="percent">Porcentaje</option><option value="date">Fecha</option><option value="email">Correo</option>
                  </select>
                </Row>
              )}
              <div style={{ display: "flex", gap: 14, fontSize: 12, marginBottom: 8 }}>
                <label style={{ display: "flex", gap: 5 }}><input type="checkbox" checked={edit.required} onChange={(e) => setEdit({ ...edit, required: e.target.checked })} /> Obligatorio</label>
                <label style={{ display: "flex", gap: 5 }}><input type="checkbox" checked={edit.readOnly} onChange={(e) => setEdit({ ...edit, readOnly: e.target.checked })} /> Solo lectura</label>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 6 }}>
                {(["x", "y", "w", "h"] as const).map((k) => (
                  <div key={k}><label style={{ fontSize: 10.5 }}>{k.toUpperCase()} (pt)</label><input className="input-field" type="number" value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: +e.target.value })} /></div>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                <button className="primary-btn" style={{ flex: 1 }} onClick={() => p.onUpdateField(sel.name, {
                  rename: edit.name !== sel.name ? edit.name : undefined, tooltip: edit.tooltip, required: edit.required, readOnly: edit.readOnly,
                  options: edit.optionsText.trim() ? edit.optionsText.split("\n").map((s) => s.trim()).filter(Boolean) : undefined,
                  validation: edit.validation === "none" ? undefined : edit.validation,
                  rect: { x: edit.x, y: edit.y, width: edit.w, height: edit.h },
                })}>Guardar cambios</button>
                <button className="secondary-btn" style={{ color: "#ef4444" }} onClick={() => p.onDeleteField(sel.name)}>Eliminar</button>
              </div>
            </div>
          )}

          <div className="card-box" style={{ fontSize: 12, lineHeight: 1.5 }}>
            <b>Enviar al usuario.</b> Guarda el PDF y compártelo: se rellena en Acrobat, Chrome, Firefox, Okular/Evince o aquí. Las validaciones (número, fecha, correo) y el botón «Imprimir» funcionan en Acrobat y Chrome; otros lectores las ignoran pero siguen aceptando el texto. Cuando te lo devuelvan, usa «Exportar respuestas» para obtener los datos.
            <button className="primary-btn" style={{ width: "100%", marginTop: 8 }} onClick={p.onSaveFillable}>Guardar formulario rellenable…</button>
          </div>
        </>
      )}
    </div>
  );
};
