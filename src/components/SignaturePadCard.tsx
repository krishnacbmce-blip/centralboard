import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Eraser, RotateCcw } from 'lucide-react';

interface SignaturePadCardProps {
  title: string;
  subtitle: string;
  savedDataUrl: string | null;
  confirmed: boolean;
  accentColor: string;
  onSaveSignature: (dataUrl: string) => void;
  onClearSignature: () => void;
}

export function SignaturePadCard({
  title,
  subtitle,
  savedDataUrl,
  confirmed,
  accentColor,
  onSaveSignature,
  onClearSignature,
}: SignaturePadCardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [hasStroke, setHasStroke] = useState(Boolean(savedDataUrl));
  const [editing, setEditing] = useState(!savedDataUrl);

  useEffect(() => {
    setHasStroke(Boolean(savedDataUrl));
    if (savedDataUrl) {
      setEditing(false);
    }
  }, [savedDataUrl]);

  const getCoords = (
    e: React.PointerEvent<HTMLCanvasElement>,
    canvas: HTMLCanvasElement
  ): { x: number; y: number } => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getCoords(e, canvas);
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    setDrawing(true);
    setHasStroke(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getCoords(e, canvas);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handlePointerUp = () => {
    if (!drawing) return;
    setDrawing(false);
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasStroke(false);
    setEditing(true);
    onClearSignature();
  };

  const confirmCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasStroke) return;
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, 0, 0);
    onSaveSignature(out.toDataURL('image/png'));
    setEditing(false);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-slate-900">{title}</h4>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
        {confirmed && savedDataUrl && (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
            <CheckCircle2 className="w-4 h-4" />
            Confirmed
          </span>
        )}
      </div>

      {!editing && savedDataUrl ? (
        <div className="space-y-2">
          <div className="border border-slate-200 rounded-lg bg-slate-50 p-2 flex items-center justify-center h-32">
            <img
              src={savedDataUrl}
              alt={title}
              className="max-h-28 max-w-full object-contain"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={clearCanvas}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Redraw Signature
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="relative border border-dashed border-slate-300 rounded-lg bg-slate-50/70 overflow-hidden">
            <canvas
              ref={canvasRef}
              width={480}
              height={160}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              style={{ touchAction: 'none' }}
              className="w-full h-36 cursor-crosshair bg-white"
            />
            {!hasStroke && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                Sign here with finger, stylus, or mouse
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={clearCanvas}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5" />
              Clear
            </button>
            <button
              type="button"
              disabled={!hasStroke}
              onClick={confirmCanvas}
              style={{ backgroundColor: hasStroke ? accentColor : undefined }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white disabled:bg-slate-300 cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Confirm Signature
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
