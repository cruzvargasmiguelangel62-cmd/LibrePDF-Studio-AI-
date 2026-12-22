import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info as InfoIcon, X } from "lucide-react";
import { FormDialog, type DialogSpec } from "./components/FormDialog";

// Diálogos propios (confirmar / formulario / avisos) que reemplazan a alert, confirm y prompt
// del navegador, que se ven como "JavaScript - localhost" y bloquean la ventana.

type ConfirmReq = { message: string; title?: string; okLabel?: string; danger?: boolean; resolve: (v: boolean) => void };
type FormReq = { spec: Omit<DialogSpec, "onSubmit">; resolve: (v: Record<string, any> | null) => void };
type Toast = { id: number; msg: string; kind: "info" | "error" | "success" };

let pushConfirm: ((r: ConfirmReq) => void) | null = null;
let pushForm: ((r: FormReq) => void) | null = null;
let pushToast: ((t: Omit<Toast, "id">) => void) | null = null;

export function askConfirm(message: string, opts: { title?: string; okLabel?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!pushConfirm) return resolve(window.confirm(message));
    pushConfirm({ message, ...opts, resolve });
  });
}

export function askForm(spec: Omit<DialogSpec, "onSubmit">): Promise<Record<string, any> | null> {
  return new Promise((resolve) => {
    if (!pushForm) return resolve(null);
    pushForm({ spec, resolve });
  });
}

export function toast(msg: string, kind: "info" | "error" | "success" = "info") {
  pushToast?.({ msg, kind });
}

export const DialogHost: React.FC = () => {
  const [confirmReq, setConfirmReq] = useState<ConfirmReq | null>(null);
  const [formReq, setFormReq] = useState<FormReq | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const formDone = useRef(false);

  useEffect(() => {
    pushConfirm = setConfirmReq;
    pushForm = (r) => {
      formDone.current = false;
      setFormReq(r);
    };
    pushToast = (t) => {
      const id = ++seq.current;
      setToasts((p) => [...p.slice(-3), { ...t, id }]);
      setTimeout(() => setToasts((p) => p.filter((x) => x.id !== id)), t.kind === "error" ? 9000 : 4500);
    };
    return () => {
      pushConfirm = pushForm = pushToast = null;
    };
  }, []);

  const closeConfirm = (v: boolean) => {
    confirmReq?.resolve(v);
    setConfirmReq(null);
  };

  return (
    <>
      {confirmReq && (
        <div className="modal-backdrop" style={{ zIndex: 2000 }} onClick={() => closeConfirm(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 440 }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === "Escape" && closeConfirm(false)}
          >
            <h3 style={{ margin: 0 }}>{confirmReq.title || "Confirmar"}</h3>
            <div style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: "pre-line", color: "var(--text-secondary)" }}>{confirmReq.message}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="secondary-btn" onClick={() => closeConfirm(false)}>Cancelar</button>
              <button
                className="primary-btn"
                autoFocus
                style={confirmReq.danger ? { background: "#dc2626" } : undefined}
                onClick={() => closeConfirm(true)}
              >
                {confirmReq.okLabel || "Aceptar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {formReq && (
        <div style={{ position: "relative", zIndex: 2000 }}>
          <FormDialog
            spec={{
              ...formReq.spec,
              onSubmit: (v) => {
                formDone.current = true;
                formReq.resolve(v);
              },
            }}
            onClose={() => {
              if (!formDone.current) formReq.resolve(null);
              setFormReq(null);
            }}
          />
        </div>
      )}

      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.kind === "error" ? <AlertTriangle size={16} /> : t.kind === "success" ? <CheckCircle2 size={16} /> : <InfoIcon size={16} />}
            <span style={{ whiteSpace: "pre-line" }}>{t.msg}</span>
            <button onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))}><X size={13} /></button>
          </div>
        ))}
      </div>
    </>
  );
};
