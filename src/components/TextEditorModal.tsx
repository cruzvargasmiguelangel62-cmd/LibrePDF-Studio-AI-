import React, { useState } from "react";
import { rustAiQuery } from "../rustBridge";
import type { AiConfig } from "../types";

interface Props {
  isEditingExisting: boolean;
  initialText: string;
  initialFontSize: number;
  initialColor: string;
  currentPage: number;
  pagesText: string[];
  aiConfig: AiConfig;
  onClose: () => void;
  onApply: (result: {
    text: string;
    fontSize: number;
    colorHex: string;
    coverOriginal: boolean;
  }) => void;
}

export const TextEditorModal: React.FC<Props> = ({
  isEditingExisting,
  initialText,
  initialFontSize,
  initialColor,
  currentPage,
  pagesText,
  aiConfig,
  onClose,
  onApply,
}) => {
  const [text, setText] = useState(initialText);
  const [fontSize, setFontSize] = useState(Math.round(initialFontSize) || 13);
  const [colorHex, setColorHex] = useState(initialColor);
  const [coverOriginal, setCoverOriginal] = useState(isEditingExisting);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState("");

  const runAiRewrite = async (instruction: string) => {
    if (!text.trim()) return;
    setAiBusy(true);
    setAiNote("Procesando con IA en Rust...");
    try {
      const resp = await rustAiQuery({
        config: aiConfig,
        task: "rewrite_text",
        user_prompt: instruction,
        selected_text: text,
        current_page: currentPage,
        pages_text: pagesText,
      });
      setText(resp.answer.trim());
      setAiNote(`Listo (${resp.provider_used} · ${resp.elapsed_ms} ms)`);
    } catch (err: any) {
      setAiNote(`Aviso: ${String(err)}`);
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0 }}>
          {isEditingExisting ? "✏️ Editar texto existente del PDF" : "🔤 Agregar cuadro de texto"}
        </h3>

        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          {isEditingExisting
            ? "Modifica el texto detectado (o déjalo vacío para borrarlo de la página). También puedes mejorarlo o traducirlo con IA antes de aplicarlo:"
            : "Escribe el texto que se estampará en la posición seleccionada:"}
        </div>

        <textarea
          className="textarea-field"
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Escribe aquí (soporta acentos y ñ)..."
          autoFocus
        />

        {/* Acciones rápidas de IA integradas en el editor de texto */}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy || !text.trim()}
            onClick={() => runAiRewrite("Corrige ortografía y mejora la claridad manteniendo la longitud similar")}
          >
            ✨ Mejorar redacción
          </button>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy || !text.trim()}
            onClick={() => runAiRewrite("Reescribe en tono formal ejecutivo/legal en español")}
          >
            👔 Tono formal
          </button>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy || !text.trim()}
            onClick={() => runAiRewrite("Traduce fielmente este fragmento al inglés")}
          >
            🌐 Traducir EN
          </button>
          <button
            className="icon-btn ai-accent"
            disabled={aiBusy || !text.trim()}
            onClick={() => runAiRewrite("Traduce fielmente este fragmento al español")}
          >
            🌐 Traducir ES
          </button>
        </div>
        {aiNote && <div style={{ fontSize: 11.5, color: "var(--ai-purple)" }}>{aiNote}</div>}

        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <label style={{ fontSize: 12 }}>
            Tamaño (pt):{" "}
            <input
              type="number"
              className="input-field"
              style={{ width: 70, display: "inline-block" }}
              min={6}
              max={96}
              value={fontSize}
              onChange={(e) => setFontSize(parseInt(e.target.value, 10) || 12)}
            />
          </label>

          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            Color:
            <input
              type="color"
              value={colorHex}
              onChange={(e) => setColorHex(e.target.value)}
              style={{ width: 34, height: 28, border: "none", background: "transparent", cursor: "pointer" }}
            />
          </label>

          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 5 }}>
            <input
              type="checkbox"
              checked={coverOriginal}
              onChange={(e) => setCoverOriginal(e.target.checked)}
            />
            Cubrir fondo blanco
          </label>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button className="secondary-btn" onClick={onClose}>
            Cancelar
          </button>
          <button
            className="primary-btn"
            onClick={() =>
              onApply({
                text,
                fontSize,
                colorHex,
                coverOriginal,
              })
            }
          >
            Aplicar en el PDF
          </button>
        </div>
      </div>
    </div>
  );
};
