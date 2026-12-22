import React, { useState } from "react";
import { X } from "lucide-react";

export interface DialogField {
  key: string;
  label: string;
  type: "text" | "number" | "checkbox" | "select" | "textarea";
  value?: string | number | boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  hint?: string;
}

export interface DialogSpec {
  title: string;
  description?: string;
  fields: DialogField[];
  submitLabel?: string;
  onSubmit: (values: Record<string, any>) => void | Promise<void>;
}

export const FormDialog: React.FC<{ spec: DialogSpec; onClose: () => void }> = ({ spec, onClose }) => {
  const [vals, setVals] = useState<Record<string, any>>(() =>
    Object.fromEntries(spec.fields.map((f) => [f.key, f.value ?? (f.type === "checkbox" ? false : "")]))
  );
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setVals((p) => ({ ...p, [k]: v }));

  const submit = async () => {
    setBusy(true);
    try {
      await spec.onSubmit(vals);
      onClose();
    } catch (e: any) {
      alert(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 470 }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "TEXTAREA") submit();
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0 }}>{spec.title}</h3>
          <button className="doc-tab-close" onClick={onClose} title="Cerrar">
            <X size={16} />
          </button>
        </div>
        {spec.description && (
          <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5, whiteSpace: "pre-line" }}>{spec.description}</div>
        )}
        {spec.fields.map((f, i) => (
          <div key={f.key}>
            {f.type === "checkbox" ? (
              <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, cursor: "pointer" }}>
                <input type="checkbox" checked={!!vals[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
                {f.label}
              </label>
            ) : (
              <>
                <label style={{ fontSize: 12, fontWeight: 600 }}>{f.label}</label>
                {f.type === "select" ? (
                  <select className="select-field" style={{ marginTop: 4 }} value={vals[f.key]} onChange={(e) => set(f.key, e.target.value)}>
                    {f.options?.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                ) : f.type === "textarea" ? (
                  <textarea className="textarea-field" style={{ marginTop: 4, minHeight: 80 }} value={vals[f.key]} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} autoFocus={i === 0} />
                ) : (
                  <input
                    className="input-field"
                    style={{ marginTop: 4 }}
                    type={f.type === "number" ? "number" : "text"}
                    value={vals[f.key]}
                    placeholder={f.placeholder}
                    onChange={(e) => set(f.key, f.type === "number" ? e.target.value : e.target.value)}
                    autoFocus={i === 0}
                  />
                )}
              </>
            )}
            {f.hint && <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>{f.hint}</div>}
          </div>
        ))}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button className="secondary-btn" onClick={onClose}>Cancelar</button>
          <button className="primary-btn" onClick={submit} disabled={busy}>
            {busy ? "Aplicando…" : spec.submitLabel || "Aplicar"}
          </button>
        </div>
      </div>
    </div>
  );
};
