import React, { useEffect, useState } from "react";
import { Loader2, ScanText, Sparkles, Wand2, X } from "lucide-react";

// Tareas largas (OCR, IA, optimizar…) con tarjeta animada que NO bloquea la interfaz.
export interface TaskInfo {
  id: number;
  label: string;
  detail?: string;
  progress?: number; // 0-1; undefined = indeterminado
  icon?: "ocr" | "ai" | "work";
  startedAt: number;
}

let setter: React.Dispatch<React.SetStateAction<TaskInfo[]>> | null = null;
let counter = 0;

export interface TaskHandle {
  update(p: { detail?: string; progress?: number; label?: string }): void;
  done(): void;
  cancelled: boolean;
}

export function startTask(label: string, icon: TaskInfo["icon"] = "work", onCancel?: () => void): TaskHandle {
  const id = ++counter;
  const h: TaskHandle = {
    cancelled: false,
    update: (p) => setter?.((prev) => prev.map((t) => (t.id === id ? { ...t, ...p } : t))),
    done: () => setter?.((prev) => prev.filter((t) => t.id !== id)),
  };
  cancelHandlers.set(id, () => {
    h.cancelled = true;
    onCancel?.();
    h.done();
  });
  setter?.((prev) => [...prev, { id, label, icon, startedAt: Date.now() }]);
  return h;
}
const cancelHandlers = new Map<number, () => void>();

/** Ejecuta fn mostrando una tarjeta de progreso; siempre la cierra al terminar. */
export async function withTask<T>(label: string, icon: TaskInfo["icon"], fn: (t: TaskHandle) => Promise<T>): Promise<T> {
  const t = startTask(label, icon);
  try {
    return await fn(t);
  } finally {
    t.done();
  }
}

const Icon: React.FC<{ kind?: TaskInfo["icon"] }> = ({ kind }) =>
  kind === "ocr" ? <ScanText size={18} /> : kind === "ai" ? <Sparkles size={18} /> : <Wand2 size={18} />;

export const TaskTray: React.FC = () => {
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [, tick] = useState(0);
  useEffect(() => {
    setter = setTasks;
    const iv = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      setter = null;
      clearInterval(iv);
    };
  }, []);
  if (!tasks.length) return null;
  return (
    <div className="task-tray">
      {tasks.map((t) => (
        <div key={t.id} className="task-card">
          <div className="task-icon">
            <span className="task-ring" />
            <Icon kind={t.icon} />
          </div>
          <div className="task-body">
            <div className="task-title">
              {t.label} <span className="task-time">{Math.floor((Date.now() - t.startedAt) / 1000)}s</span>
            </div>
            {t.detail && <div className="task-detail">{t.detail}</div>}
            <div className={`task-bar ${t.progress === undefined ? "indeterminate" : ""}`}>
              <i style={t.progress !== undefined ? { width: `${Math.round(t.progress * 100)}%` } : undefined} />
            </div>
          </div>
          <button title="Cancelar" onClick={() => cancelHandlers.get(t.id)?.()}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
};
void Loader2;
