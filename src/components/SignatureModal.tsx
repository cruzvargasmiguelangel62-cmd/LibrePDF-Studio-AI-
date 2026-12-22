import React, { useEffect, useRef, useState } from "react";

interface Props {
  onClose: () => void;
  onConfirm: (pngBytes: Uint8Array) => void;
}

export const SignatureModal: React.FC<Props> = ({ onClose, onConfirm }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inkColor, setInkColor] = useState("#0d47a1");
  const [lineWidth, setLineWidth] = useState(3);
  const [hasStrokes, setHasStrokes] = useState(false);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, c.width, c.height);
    }
  }, []);

  const getPos = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handleDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    drawingRef.current = true;
    lastPtRef.current = getPos(e);
    setHasStrokes(true);
  };

  const handleMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext("2d");
    if (!ctx) return;
    const pt = getPos(e);
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPtRef.current = pt;
  };

  const handleUp = () => {
    drawingRef.current = false;
  };

  const clearCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    setHasStrokes(false);
  };

  const exportPng = () => {
    const c = canvasRef.current;
    if (!c || !hasStrokes) return;
    const dataUrl = c.toDataURL("image/png");
    const b64 = dataUrl.split(",")[1];
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    onConfirm(bytes);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0 }}>✍️ Dibujar firma manuscrita (fondo transparente)</h3>
        <div
          style={{
            background: "#ffffff",
            borderRadius: 8,
            border: "1px solid #cbd5e1",
            position: "relative",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 24,
              right: 24,
              bottom: 42,
              borderBottom: "1px dashed #94a3b8",
              pointerEvents: "none",
            }}
          />
          <canvas
            ref={canvasRef}
            width={498}
            height={190}
            style={{ display: "block", cursor: "crosshair" }}
            onMouseDown={handleDown}
            onMouseMove={handleMove}
            onMouseUp={handleUp}
            onMouseLeave={handleUp}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            className="secondary-btn"
            style={{ borderColor: inkColor === "#0d47a1" ? "#3b82f6" : undefined }}
            onClick={() => setInkColor("#0d47a1")}
          >
            🔵 Azul
          </button>
          <button
            className="secondary-btn"
            style={{ borderColor: inkColor === "#111827" ? "#ef4444" : undefined }}
            onClick={() => setInkColor("#111827")}
          >
            ⚫ Negra
          </button>
          <button
            className="secondary-btn"
            style={{ borderColor: inkColor === "#b91c1c" ? "#ef4444" : undefined }}
            onClick={() => setInkColor("#b91c1c")}
          >
            🔴 Roja
          </button>
          <span style={{ fontSize: 12, marginLeft: 6 }}>Grosor:</span>
          <input
            type="range"
            min={1.5}
            max={7}
            step={0.5}
            value={lineWidth}
            onChange={(e) => setLineWidth(parseFloat(e.target.value))}
            style={{ width: 85 }}
          />
          <button className="secondary-btn" style={{ marginLeft: "auto" }} onClick={clearCanvas}>
            Limpiar
          </button>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button className="secondary-btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="primary-btn" disabled={!hasStrokes} onClick={exportPng}>
            Insertar firma en PDF
          </button>
        </div>
      </div>
    </div>
  );
};
