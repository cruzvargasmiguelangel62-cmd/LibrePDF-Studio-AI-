import React from "react";

export type ConvertAction =
  | "img_to_pdf_editable"
  | "img_to_pdf_searchable"
  | "img_to_word"
  | "pdf_to_word"
  | "pdf_scan_to_editable"
  | "pdf_to_excel"
  | "pdf_to_png"
  | "pdf_to_txt";

interface Props {
  hasDoc: boolean;
  docName?: string;
  onPick: (action: ConvertAction) => void;
  onClose: () => void;
}

const OPTIONS: {
  group: string;
  items: { action: ConvertAction; icon: string; title: string; desc: string; needsDoc: boolean }[];
}[] = [
  {
    group: "Desde imágenes (fotos, escaneos PNG/JPG)",
    items: [
      {
        action: "img_to_pdf_editable",
        icon: "📝",
        title: "Imagen → PDF editable",
        desc: "Reconoce el texto (OCR) y lo convierte en texto real que puedes editar con Editar Objeto / Texto.",
        needsDoc: false,
      },
      {
        action: "img_to_pdf_searchable",
        icon: "🔍",
        title: "Imagen → PDF buscable",
        desc: "Conserva la imagen tal cual y le agrega una capa de texto invisible para buscar y copiar.",
        needsDoc: false,
      },
      {
        action: "img_to_word",
        icon: "📄",
        title: "Imagen → Word (.docx)",
        desc: "Extrae el texto de la foto o escaneo directo a un documento de Word.",
        needsDoc: false,
      },
    ],
  },
  {
    group: "Desde el PDF abierto",
    items: [
      {
        action: "pdf_to_word",
        icon: "📘",
        title: "PDF → Word (.docx)",
        desc: "Conserva filas, columnas como tablas, negritas y tamaños. Si es escaneado aplica OCR automáticamente.",
        needsDoc: true,
      },
      {
        action: "pdf_scan_to_editable",
        icon: "✏️",
        title: "PDF escaneado → PDF editable",
        desc: "Aplica OCR a todas las páginas y genera un PDF nuevo con texto real editable.",
        needsDoc: true,
      },
      {
        action: "pdf_to_excel",
        icon: "📊",
        title: "PDF → Excel (.csv)",
        desc: "Extrae las tablas por columnas para abrirlas en Excel.",
        needsDoc: true,
      },
      {
        action: "pdf_to_png",
        icon: "🖼️",
        title: "PDF → Imágenes PNG",
        desc: "Guarda cada página como imagen PNG de alta resolución.",
        needsDoc: true,
      },
      {
        action: "pdf_to_txt",
        icon: "🔤",
        title: "PDF → Texto (.txt)",
        desc: "Exporta todo el texto ordenado por filas.",
        needsDoc: true,
      },
    ],
  },
];

export const ConvertModal: React.FC<Props> = ({ hasDoc, docName, onPick, onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 640, maxHeight: "88vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0 }}>🔄 Convertir documentos</h3>
          <button className="doc-tab-close" style={{ fontSize: 16 }} onClick={onClose}>
            ✕
          </button>
        </div>

        {OPTIONS.map((grp) => (
          <div key={grp.group} style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-secondary)", marginTop: 4 }}>
              {grp.group}
              {grp.items[0].needsDoc && (
                <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>
                  {hasDoc ? ` — ${docName}` : " — abre un PDF primero"}
                </span>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 }}>
              {grp.items.map((opt) => {
                const disabled = opt.needsDoc && !hasDoc;
                return (
                  <button
                    key={opt.action}
                    className="card-box"
                    disabled={disabled}
                    onClick={() => onPick(opt.action)}
                    style={{
                      textAlign: "left",
                      cursor: disabled ? "not-allowed" : "pointer",
                      opacity: disabled ? 0.45 : 1,
                      color: "var(--text-primary)",
                      font: "inherit",
                      display: "flex",
                      gap: 9,
                      alignItems: "flex-start",
                    }}
                  >
                    <span style={{ fontSize: 20, lineHeight: 1 }}>{opt.icon}</span>
                    <span>
                      <div style={{ fontWeight: 700, fontSize: 12.5 }}>{opt.title}</div>
                      <div style={{ fontSize: 11.5, color: "var(--text-secondary)", marginTop: 2, lineHeight: 1.4 }}>
                        {opt.desc}
                      </div>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
          El OCR reconoce español e inglés. La primera vez descarga el idioma (requiere internet); después queda guardado.
        </div>
      </div>
    </div>
  );
};
