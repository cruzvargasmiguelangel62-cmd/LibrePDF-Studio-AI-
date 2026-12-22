import { AiCapabilities } from "./AiCapabilities";
import React, { useState } from "react";
import { rustDetectOllama, rustDetectCli } from "../rustBridge";
import type { AiConfig } from "../types";

interface Props {
  config: AiConfig;
  onSave: (cfg: AiConfig) => void;
  onClose: () => void;
}

const DEFAULT_MODELS: Record<AiConfig["provider"], string> = {
  local_rust: "bm25-textrank-rust",
  ollama: "llama3.2",
  gemini: "gemini-2.0-flash",
  groq: "llama-3.3-70b-versatile",
  openai: "gpt-4o-mini",
  anthropic: "claude-haiku-5-5",
  claude_cli: "default",
  gemini_cli: "default",
};

export const AiSettingsModal: React.FC<Props> = ({ config, onSave, onClose }) => {
  const [draft, setDraft] = useState<AiConfig>({ ...config });
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [detectMsg, setDetectMsg] = useState<string>("");

  const handleProviderChange = (provider: AiConfig["provider"]) => {
    setDraft((prev) => ({
      ...prev,
      provider,
      model: DEFAULT_MODELS[provider],
      base_url:
        provider === "ollama"
          ? "http://localhost:11434"
          : provider === "groq"
          ? "https://api.groq.com/openai/v1"
          : provider === "openai"
          ? "https://api.openai.com/v1"
          : "",
    }));
    setDetectMsg("");
  };

  const detectOllama = async () => {
    setDetectMsg("Buscando modelos en Ollama local...");
    const models = await rustDetectOllama(draft.base_url || "http://localhost:11434");
    setOllamaModels(models);
    if (models.length > 0) {
      setDraft((d) => ({ ...d, model: models[0] }));
      setDetectMsg(`Conectado: ${models.length} modelo(s) detectado(s).`);
    } else {
      setDetectMsg("No se detectó Ollama activo en ese puerto (¿ejecutaste 'ollama serve'?).");
    }
  };

  const isCli = draft.provider === "claude_cli" || draft.provider === "gemini_cli";
  const detectCli = async () => {
    setDetectMsg("Buscando Claude Code / Gemini CLI en tu equipo...");
    const found = await rustDetectCli();
    const want = draft.provider === "claude_cli" ? "claude=" : "gemini=";
    const hit = found.find((f) => f.startsWith(want));
    if (hit) {
      setDraft((d) => ({ ...d, base_url: hit.slice(want.length) }));
      setDetectMsg(`Encontrado: ${hit.slice(want.length)}`);
    } else {
      setDetectMsg("No se encontró. Instálalo e inicia sesión una vez en una terminal, o escribe la ruta a mano.");
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0 }}>⚙️ Configuración Dual de Inteligencia Artificial</h3>
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          Todas las peticiones se ejecutan desde el backend nativo en <b>Rust</b> (sin exponer claves ni bloqueos CORS), combinadas con el índice RAG BM25.
        </div>

        <div>
          <label style={{ fontSize: 12, fontWeight: 600 }}>Motor / Proveedor IA:</label>
          <select
            className="select-field"
            style={{ marginTop: 4 }}
            value={draft.provider}
            onChange={(e) => handleProviderChange(e.target.value as AiConfig["provider"])}
          >
            <option value="local_rust">Motor Nativo Rust (100 % Offline, sin clave API ni internet)</option>
            <option value="ollama">Ollama Local (100 % Offline con LLM en tu PC)</option>
            <option value="gemini">Google Gemini API (Rápido, tier gratuito disponible)</option>
            <option value="claude_cli">Claude Code con tu suscripción (sin API key) — Recomendado</option>
            <option value="gemini_cli">Gemini CLI con tu cuenta Google (sin API key)</option>
            <option value="anthropic">Anthropic Claude API (clave de console.anthropic.com)</option>
            <option value="groq">Groq Cloud API (Llama 3.3 70B ultrarrápido)</option>
            <option value="openai">OpenAI / Compatible (OpenRouter, DeepSeek, LM Studio)</option>
          </select>
        </div>

        <AiCapabilities provider={draft.provider} />

        {isCli && (
          <div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, lineHeight: 1.5 }}>
              Usa tu suscripción: la app ejecuta el comando oficial ({draft.provider === "claude_cli" ? "claude" : "gemini"}) con la
              sesión que ya iniciaste. No necesitas dejar la terminal abierta, solo haber iniciado sesión una vez.
            </div>
            <label style={{ fontSize: 12, fontWeight: 600 }}>Ruta del programa (vacío = detectar automático):</label>
            <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
              <input
                className="input-field"
                value={draft.base_url}
                onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                placeholder="/usr/local/bin/claude"
              />
              <button className="secondary-btn" onClick={detectCli}>Detectar</button>
            </div>
          </div>
        )}

        {draft.provider !== "local_rust" && (
          <>
            {draft.provider !== "ollama" && !isCli && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 600 }}>Clave API (API Key):</label>
                <input
                  type="password"
                  className="input-field"
                  style={{ marginTop: 4 }}
                  placeholder="Pega tu API Key aquí (se guarda localmente en tu equipo)"
                  value={draft.api_key}
                  onChange={(e) => setDraft({ ...draft, api_key: e.target.value })}
                />
              </div>
            )}

            <div>
              <label style={{ fontSize: 12, fontWeight: 600 }}>Modelo:</label>
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                <input
                  className="input-field"
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  placeholder="Ej. llama3.2, gemini-2.0-flash, llama-3.3-70b-versatile"
                />
                {draft.provider === "ollama" && (
                  <button className="secondary-btn" onClick={detectOllama}>
                    Detectar
                  </button>
                )}
              </div>
              {ollamaModels.length > 0 && (
                <div style={{ marginTop: 6, display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {ollamaModels.map((m) => (
                    <span
                      key={m}
                      className="cite-chip"
                      onClick={() => setDraft({ ...draft, model: m })}
                    >
                      {m}
                    </span>
                  ))}
                </div>
              )}
              {detectMsg && (
                <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 4 }}>
                  {detectMsg}
                </div>
              )}
            </div>

            {draft.provider !== "gemini" && draft.provider !== "anthropic" && !isCli && (
              <div>
                <label style={{ fontSize: 12, fontWeight: 600 }}>URL Base (Endpoint):</label>
                <input
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={draft.base_url}
                  onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                />
              </div>
            )}
          </>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
          <button className="secondary-btn" onClick={onClose}>
            Cancelar
          </button>
          <button
            className="primary-btn"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Guardar configuración IA
          </button>
        </div>
      </div>
    </div>
  );
};
