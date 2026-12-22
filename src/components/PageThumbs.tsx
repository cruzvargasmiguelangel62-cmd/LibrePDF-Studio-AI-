import React, { useEffect, useRef, useState } from "react";
import type * as pdfjsLib from "pdfjs-dist";

interface Props {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageCount: number;
  currentPage: number;
  version: number; // cambia cuando el PDF cambia → regenerar miniaturas
  onSelect: (p: number) => void;
  onMove: (from: number, to: number) => void;
}

const Thumb: React.FC<{ pdfDoc: pdfjsLib.PDFDocumentProxy; pageNo: number; version: number }> = ({ pdfDoc, pageNo, version }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNo);
        const base = page.getViewport({ scale: 1 });
        const scale = 150 / base.width;
        const vp = page.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
        const c = ref.current;
        if (!c || cancelled) return;
        c.width = Math.floor(vp.width);
        c.height = Math.floor(vp.height);
        c.style.width = "100%";
        await page.render({ canvasContext: c.getContext("2d")!, viewport: vp }).promise;
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [visible, pdfDoc, pageNo, version]);
  return <canvas ref={ref} style={{ width: "100%", background: "#fff", borderRadius: 3, display: "block", minHeight: 60 }} />;
};

/** Miniaturas reales de las páginas, con arrastrar y soltar para reordenar. */
export const PageThumbs: React.FC<Props> = ({ pdfDoc, pageCount, currentPage, version, onSelect, onMove }) => {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  return (
    <>
      {Array.from({ length: pageCount }, (_, i) => i + 1).map((pNo) => (
        <div
          key={pNo}
          draggable
          className={`thumb-card ${currentPage === pNo ? "active" : ""} ${overIdx === pNo && dragFrom !== pNo ? "drop-target" : ""}`}
          onClick={() => onSelect(pNo)}
          onDragStart={(e) => {
            setDragFrom(pNo);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", String(pNo));
          }}
          onDragOver={(e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            setOverIdx(pNo);
          }}
          onDragLeave={() => setOverIdx((o) => (o === pNo ? null : o))}
          onDrop={(e) => {
            e.preventDefault();
            const from = dragFrom;
            setDragFrom(null);
            setOverIdx(null);
            if (from && from !== pNo) onMove(from, pNo);
          }}
          onDragEnd={() => { setDragFrom(null); setOverIdx(null); }}
          style={{ opacity: dragFrom === pNo ? 0.45 : 1 }}
          title="Arrastra para reordenar"
        >
          <Thumb pdfDoc={pdfDoc} pageNo={pNo} version={version} />
          <div className="thumb-label"><b>Página {pNo}</b></div>
        </div>
      ))}
    </>
  );
};
