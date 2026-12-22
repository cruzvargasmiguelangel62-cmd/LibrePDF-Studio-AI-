import React from "react";
import type { AiConfig } from "../types";

type Row = { what: string; local: boolean | "parcial"; ollama: boolean | "parcial"; cloud: boolean | "parcial" };

const ROWS: Row[] = [
  { what: "Buscar texto y responder con fragmentos del documento", local: true, ollama: true, cloud: true },
  { what: "Resumen (extractivo: elige las frases clave, no las redacta)", local: "parcial", ollama: true, cloud: true },
  { what: "Sumar importes, extraer tablas y detectar datos sensibles", local: true, ollama: true, cloud: true },
  { what: "Comprender preguntas complejas y razonar", local: false, ollama: "parcial", cloud: true },
  { what: "Editar el PDF a partir de instrucciones (modo agente)", local: false, ollama: "parcial", cloud: true },
  { what: "Traducir el documento sobre el PDF", local: false, ollama: "parcial", cloud: true },
  { what: "Entender fotos y PDFs escaneados (OCR con IA, rellenar con foto)", local: false, ollama: "parcial", cloud: true },
  { what: "Funciona sin internet", local: true, ollama: true, cloud: false },
];

const mark = (v: boolean | "parcial") => (v === true ? "✅" : v === "parcial" ? "🟡" : "❌");

export const AiCapabilities: React.FC<{ provider: AiConfig["provider"]; compact?: boolean; onConfigure?: () => void }> = ({ provider, compact, onConfigure }) => {
  const isLocal = provider === "local_rust";
  if (compact) {
    if (!isLocal) return null;
    return (
      <div className="ai-basic-banner">
        <strong>Modo básico sin IA generativa (offline)</strong>
        <div>
          Puedo: buscar en el texto, resumir con frases clave, sumar importes, sacar tablas y detectar datos sensibles.
        </div>
        <div>
          No puedo: razonar, traducir, editar el PDF con instrucciones, ni entender imágenes. Para eso conecta{" "}
          <b>Claude Code</b>, Gemini u <b>Ollama</b> (local y gratis).
        </div>
        {onConfigure && (
          <button className="secondary-btn" style={{ marginTop: 6 }} onClick={onConfigure}>
            Conectar una IA…
          </button>
        )}
      </div>
    );
  }
  const col = isLocal ? "local" : provider === "ollama" ? "ollama" : "cloud";
  return (
    <div className="ai-matrix">
      <div className="ai-matrix-title">Qué puede hacer cada motor</div>
      <table>
        <thead>
          <tr>
            <th>Capacidad</th>
            <th className={col === "local" ? "on" : ""}>Local Rust</th>
            <th className={col === "ollama" ? "on" : ""}>Ollama</th>
            <th className={col === "cloud" ? "on" : ""}>Claude / Gemini</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td className={col === "local" ? "on" : ""}>{mark(r.local)}</td>
              <td className={col === "ollama" ? "on" : ""}>{mark(r.ollama)}</td>
              <td className={col === "cloud" ? "on" : ""}>{mark(r.cloud)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="ai-matrix-note">
        ✅ sí · 🟡 depende del modelo (los modelos pequeños fallan más; para imágenes necesita un modelo con visión, p. ej. llava) · ❌ no.
        El motor local Rust no es una IA generativa: es búsqueda y reglas, y no inventa nada.
        {isLocal && " Para IA local real instala Ollama (ollama.com) y un modelo como qwen2.5 o llama3.2."}
      </div>
    </div>
  );
};
