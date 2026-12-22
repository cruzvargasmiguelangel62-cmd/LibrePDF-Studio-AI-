import React, { useState } from "react";
import { ChevronDown, X } from "lucide-react";

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
}

/** Menú desplegable (tipo "select" con acciones) para agrupar opciones. */
export const DropMenu: React.FC<{
  label: string;
  icon?: React.ReactNode;
  items: MenuItem[];
  accent?: boolean;
  active?: boolean;
  up?: boolean;
  title?: string;
}> = ({ label, icon, items, accent, title, active, up }) => {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <button
        className={`icon-btn ${accent ? "ai-accent" : ""} ${open || active ? "active" : ""}`}
        onClick={() => setOpen(!open)}
        title={title}
      >
        {icon} {label} <ChevronDown size={13} />
      </button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} />
          <div className="drop-menu" style={up ? { top: "auto", bottom: 34, left: "auto", right: 0 } : undefined}>
            {items.map((it, i) => (
              <React.Fragment key={i}>
                {it.separatorBefore && <div className="drop-menu-sep" />}
                <button
                  className={`drop-menu-item ${it.danger ? "danger" : ""}`}
                  disabled={it.disabled}
                  onClick={() => {
                    setOpen(false);
                    it.onClick();
                  }}
                >
                  {it.icon} {it.label}
                </button>
              </React.Fragment>
            ))}
          </div>
        </>
      )}
    </div>
  );
};

/** Menú contextual flotante en coordenadas de pantalla. */
export const ContextMenu: React.FC<{
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}> = ({ x, y, items, onClose }) => (
  <>
    <div
      className="menu-backdrop"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    />
    <div
      className="drop-menu"
      style={{ position: "fixed", left: Math.min(x, window.innerWidth - 230), top: y + 4 }}
    >
      {items.map((it, i) => (
        <React.Fragment key={i}>
          {it.separatorBefore && <div className="drop-menu-sep" />}
          <button
            className={`drop-menu-item ${it.danger ? "danger" : ""}`}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick();
            }}
          >
            {it.icon} {it.label}
          </button>
        </React.Fragment>
      ))}
    </div>
  </>
);

export const AboutModal: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div className="modal-backdrop" onClick={onClose}>
    <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0 }}>Acerca de LibrePDF Studio</h3>
        <button className="doc-tab-close" onClick={onClose} title="Cerrar">
          <X size={16} />
        </button>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div className="brand-logo" style={{ width: 46, height: 46, fontSize: 14 }}>PDF</div>
        <div>
          <div style={{ fontWeight: 700, fontSize: 15 }}>LibrePDF Studio AI</div>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Versión 2.0 · Gratuito y sin marcas de agua</div>
        </div>
      </div>
      <div style={{ fontSize: 12.5, lineHeight: 1.6, color: "var(--text-secondary)" }}>
        Editor de PDF multiplataforma (Linux, Windows y macOS) con motor nativo en <b>Rust</b>
        (Tauri v2, lopdf, rayon), edición directa de texto, OCR offline, censura de datos
        sensibles, comparador de PDFs, procesamiento por lotes y copiloto de IA con control total
        de la herramienta (Claude Code, Gemini CLI, Ollama o API).
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button className="primary-btn" onClick={onClose}>Cerrar</button>
      </div>
    </div>
  </div>
);
