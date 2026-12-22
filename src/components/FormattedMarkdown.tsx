import React from "react";

function renderInline(text: string): React.ReactNode[] {
  // Soporta **negrita**, `código` y *cursiva*
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code
          key={i}
          style={{
            background: "rgba(139, 92, 246, 0.16)",
            color: "var(--ai-purple)",
            padding: "1px 5px",
            borderRadius: 4,
            fontFamily: "Consolas, monospace",
            fontSize: "0.94em",
          }}
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return (
        <em key={i} style={{ color: "var(--text-secondary)" }}>
          {tok.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

export const FormattedMarkdown: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Tablas Markdown (| Col1 | Col2 |)
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableLines.push(lines[i].trim());
        i++;
      }
      const parseCells = (row: string) =>
        row
          .slice(1, row.endsWith("|") ? -1 : undefined)
          .split("|")
          .map((c) => c.trim());

      const headers = parseCells(tableLines[0]);
      const dataRows = tableLines
        .slice(1)
        .filter((r) => r.replace(/[|\s:-]/g, "").length > 0)
        .map(parseCells);

      blocks.push(
        <div key={`tbl_${i}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dataRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => {
                    const isCurrency = /^\$?\s*[\d,]+(\.\d{2})?$/.test(cell.replace(/\*\*/g, ""));
                    return (
                      <td key={ci} style={isCurrency ? { textAlign: "right", fontFamily: "Consolas, monospace", whiteSpace: "nowrap" } : undefined}>
                        {renderInline(cell)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Encabezados ### / ## / #
    if (trimmed.startsWith("### ")) {
      blocks.push(
        <div key={`h3_${i}`} className="md-h3">
          {renderInline(trimmed.slice(4))}
        </div>
      );
      i++;
      continue;
    }
    if (trimmed.startsWith("## ")) {
      blocks.push(
        <div key={`h2_${i}`} className="md-h3" style={{ fontSize: 13.5 }}>
          {renderInline(trimmed.slice(3))}
        </div>
      );
      i++;
      continue;
    }

    // Listas con viñeta (- o *)
    if (trimmed.startsWith("- ") || trimmed.startsWith("• ")) {
      const items: string[] = [];
      while (i < lines.length && (lines[i].trim().startsWith("- ") || lines[i].trim().startsWith("• "))) {
        items.push(lines[i].trim().slice(2));
        i++;
      }
      blocks.push(
        <ul key={`ul_${i}`} className="md-list">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Citas (> )
    if (trimmed.startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={`bq_${i}`} className="md-quote">
          {quoteLines.map((ql, idx) => (
            <div key={idx}>{renderInline(ql)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    // Párrafo normal
    blocks.push(
      <p key={`p_${i}`} className="md-p">
        {renderInline(trimmed)}
      </p>
    );
    i++;
  }

  return <div className="md-root">{blocks}</div>;
};
