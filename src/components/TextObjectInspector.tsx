import React, { useState } from "react";
import { Bold, Italic, Sparkles, Trash2 } from "lucide-react";
import { rustAiQuery } from "../rustBridge";
import type { AiConfig } from "../types";

export interface SelectedTextObjectState {
  id: string;
  page: number;
  originalText: string;
  currentText: string;
  // Coordenadas visuales (arriba-izquierda en puntos PDF)
  x: number;
  y: number;
  width: number;
  height: number;
  // Coordenadas PDF nativas para cirugía del flujo /Contents en Rust
  origPdfX: number;
  origPdfY: number;
  origWidth: number;
  origHeight: number;
  // Metadatos reales de la fuente detectada en el PDF
  rawPdfFontName: string;
  detectedFontType: string;
  isEmbedded: boolean;
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  renderMode: "fill" | "stroke" | "fill_stroke";
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  opacity: number; // 0..100
  charSpacing: number;
  wordSpacing: number;
  lineHeight: number;
  isEditingInline: boolean;
}

interface Props {
  selected: SelectedTextObjectState;
  aiConfig: AiConfig;
  pagesText: string[];
  onChange: (updated: SelectedTextObjectState) => void;
  onCommit: (updated: SelectedTextObjectState) => void;
  onDeleteObject: (target: SelectedTextObjectState) => void;
}

export const SYSTEM_FONTS = [
  "Helvetica",
  "Arial",
  "Calibri",
  "Segoe UI",
  "Tahoma",
  "Verdana",
  "Times New Roman",
  "Georgia",
  "Cambria",
  "Consolas",
  "Courier New",
];

export const TextObjectInspector: React.FC<Props> = ({
  selected,
  aiConfig,
  pagesText,
  onChange,
  onCommit,
  onDeleteObject,
}) => {
  const [aiBusy, setAiBusy] = useState(false);

  const patch = (partial: Partial<SelectedTextObjectState>, autoCommit = false) => {
    const next = { ...selected, ...partial };
    onChange(next);
    if (autoCommit) {
      onCommit(next);
    }
  };

  const runInlineAi = async (instruction: string) => {
    if (!selected.currentText.trim() || aiBusy) return;
    setAiBusy(true);
    try {
      const res = await rustAiQuery({
        config: aiConfig,
        task: "rewrite_text",
        user_prompt: instruction,
        selected_text: selected.currentText,
        current_page: selected.page,
        pages_text: pagesText,
      });
      const next = { ...selected, currentText: res.answer.trim() };
      onChange(next);
      onCommit(next);
    } catch (err: any) {
      alert(String(err));
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="dock-content" style={{ gap: 10 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          borderBottom: "1px solid var(--border-subtle)",
          paddingBottom: 8,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 13 }}>Propiedades: Texto (Text)</div>
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            Fuente PDF: {selected.rawPdfFontName} ({selected.detectedFontType}
            {selected.isEmbedded ? " · Incrustada" : ""})
          </div>
        </div>
        <button
          className="icon-btn"
          style={{ color: "var(--accent)" }}
          title="Eliminar objeto de texto del flujo PDF sin borrar líneas de tabla (Supr)"
          onClick={() => onDeleteObject(selected)}
        >
          <Trash2 size={15} />
        </button>
      </div>

      {/* Sección Geometría (Geometry) */}
      <div className="card-box" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-secondary)" }}>
          ▾ Geometría (Geometry)
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
          <label style={{ fontSize: 11.5 }}>
            X (pt)
            <input
              type="number"
              className="input-field"
              style={{ marginTop: 2, padding: "4px 7px" }}
              value={Math.round(selected.x * 10) / 10}
              onChange={(e) => patch({ x: parseFloat(e.target.value) || 0 })}
              onBlur={() => onCommit(selected)}
            />
          </label>
          <label style={{ fontSize: 11.5 }}>
            Y (pt)
            <input
              type="number"
              className="input-field"
              style={{ marginTop: 2, padding: "4px 7px" }}
              value={Math.round(selected.y * 10) / 10}
              onChange={(e) => patch({ y: parseFloat(e.target.value) || 0 })}
              onBlur={() => onCommit(selected)}
            />
          </label>
        </div>
      </div>

      {/* Sección Fuente (Font) idéntica a Master PDF Editor + vitaminada */}
      <div className="card-box" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-secondary)" }}>
          ▾ Fuente (Font)
        </div>

        <label style={{ fontSize: 11.5 }}>
          Familia (Font Family)
          <select
            className="select-field"
            style={{ marginTop: 3 }}
            value={selected.fontFamily}
            onChange={(e) => patch({ fontFamily: e.target.value }, true)}
          >
            {SYSTEM_FONTS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>

        <div style={{ display: "flex", alignItems: "flex-end", gap: 6 }}>
          <label style={{ fontSize: 11.5, flex: 1 }}>
            Tamaño (Size)
            <input
              type="number"
              step={0.5}
              min={4}
              max={140}
              className="input-field"
              style={{ marginTop: 3 }}
              value={selected.fontSize}
              onChange={(e) => patch({ fontSize: parseFloat(e.target.value) || 12 })}
              onBlur={() => onCommit(selected)}
            />
          </label>

          <button
            className={`icon-btn ${selected.bold ? "active" : ""}`}
            style={{ height: 32 }}
            title="Negrita (Bold)"
            onClick={() => patch({ bold: !selected.bold }, true)}
          >
            <Bold size={14} />
          </button>
          <button
            className={`icon-btn ${selected.italic ? "active" : ""}`}
            style={{ height: 32 }}
            title="Cursiva (Italic)"
            onClick={() => patch({ italic: !selected.italic }, true)}
          >
            <Italic size={14} />
          </button>
        </div>

        <label style={{ fontSize: 11.5 }}>
          Tipo (Type)
          <select
            className="select-field"
            style={{ marginTop: 3 }}
            value={selected.renderMode}
            onChange={(e) =>
              patch({ renderMode: e.target.value as SelectedTextObjectState["renderMode"] }, true)
            }
          >
            <option value="fill">Fill text (Relleno)</option>
            <option value="stroke">Stroke text (Contorno)</option>
            <option value="fill_stroke">Fill &amp; Stroke (Relleno y contorno)</option>
          </select>
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label style={{ fontSize: 11.5 }}>
            Fill Color (Relleno)
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
              <input
                type="color"
                value={selected.fillColor}
                onChange={(e) => patch({ fillColor: e.target.value }, true)}
                style={{ width: 32, height: 26, border: "none", background: "none", cursor: "pointer" }}
              />
              <span style={{ fontSize: 11, fontFamily: "Consolas, monospace" }}>
                {selected.fillColor}
              </span>
            </div>
          </label>

          <label style={{ fontSize: 11.5 }}>
            Stroke Color (Trazo)
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
              <input
                type="color"
                value={selected.strokeColor}
                disabled={selected.renderMode === "fill"}
                onChange={(e) => patch({ strokeColor: e.target.value }, true)}
                style={{ width: 32, height: 26, border: "none", background: "none", cursor: "pointer" }}
              />
              <span style={{ fontSize: 11, fontFamily: "Consolas, monospace" }}>
                {selected.strokeColor}
              </span>
            </div>
          </label>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label style={{ fontSize: 11.5 }}>
            Line Width
            <input
              type="number"
              step={0.2}
              min={0.2}
              max={10}
              disabled={selected.renderMode === "fill"}
              className="input-field"
              style={{ marginTop: 3, padding: "4px 7px" }}
              value={selected.strokeWidth}
              onChange={(e) => patch({ strokeWidth: parseFloat(e.target.value) || 1 }, true)}
            />
          </label>

          <label style={{ fontSize: 11.5 }}>
            Opacity ({selected.opacity}%)
            <input
              type="range"
              min={10}
              max={100}
              value={selected.opacity}
              onChange={(e) => patch({ opacity: parseInt(e.target.value, 10) })}
              onMouseUp={() => onCommit(selected)}
              style={{ width: "100%", marginTop: 8 }}
            />
          </label>
        </div>
      </div>

      {/* Espaciado tipográfico avanzado (Character spacing Tc, Word spacing Tw, Line height) */}
      <div className="card-box" style={{ display: "flex", flexDirection: "column", gap: 7 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label style={{ fontSize: 11.5 }}>
            Character spacing
            <input
              type="number"
              step={0.25}
              min={-3}
              max={25}
              className="input-field"
              style={{ marginTop: 3, padding: "4px 7px" }}
              value={selected.charSpacing}
              onChange={(e) => patch({ charSpacing: parseFloat(e.target.value) || 0 })}
              onBlur={() => onCommit(selected)}
            />
          </label>
          <label style={{ fontSize: 11.5 }}>
            Word spacing
            <input
              type="number"
              step={0.5}
              min={-5}
              max={40}
              className="input-field"
              style={{ marginTop: 3, padding: "4px 7px" }}
              value={selected.wordSpacing}
              onChange={(e) => patch({ wordSpacing: parseFloat(e.target.value) || 0 })}
              onBlur={() => onCommit(selected)}
            />
          </label>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 11.5 }}>Line height ({selected.lineHeight.toFixed(2)}x)</span>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              className="secondary-btn"
              style={{ padding: "2px 9px" }}
              onClick={() =>
                patch({ lineHeight: Math.max(0.8, +(selected.lineHeight - 0.1).toFixed(2)) }, true)
              }
            >
              −
            </button>
            <button
              className="secondary-btn"
              style={{ padding: "2px 9px" }}
              onClick={() =>
                patch({ lineHeight: Math.min(3.0, +(selected.lineHeight + 0.1).toFixed(2)) }, true)
              }
            >
              +
            </button>
          </div>
        </div>
      </div>

      {/* Edición rápida + Súper poderes IA sobre el mismo objeto */}
      <div className="card-box" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--ai-purple)" }}>
          ✨ Contenido y Acciones IA In-Place
        </div>
        <textarea
          className="textarea-field"
          rows={2}
          value={selected.currentText}
          onChange={(e) => patch({ currentText: e.target.value })}
          onBlur={() => {
            if (selected.currentText !== selected.originalText) {
              onCommit(selected);
            }
          }}
        />
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy}
            onClick={() =>
              runInlineAi("Corrige ortografía y mejora redacción manteniendo longitud compacta")
            }
          >
            <Sparkles size={12} /> Mejorar
          </button>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy}
            onClick={() => runInlineAi("Traduce fielmente al inglés")}
          >
            🌐 EN
          </button>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy}
            onClick={() => runInlineAi("Traduce fielmente al español")}
          >
            🌐 ES
          </button>
          <button
            className="primary-btn"
            style={{ marginLeft: "auto", padding: "4px 10px", fontSize: 11.5 }}
            onClick={() => onCommit(selected)}
          >
            Aplicar
          </button>
        </div>
      </div>
    </div>
  );
};
