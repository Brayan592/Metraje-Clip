import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Image as ImageIcon,
  ChevronLeft,
  ChevronRight,
  Play,
} from 'lucide-react';
import type { AnalyzedThumbnail } from '../types/studio';
import { formatTimecode } from '../utils/format';

type AspectPreset = '16:9' | '9:16' | '1:1';
type TextLayout = 'clean' | 'bottom' | 'left' | 'top';

interface ThumbnailStudioProps {
  videoId: string;
  durationSeconds: number;
  thumbnails: AnalyzedThumbnail[];
  onSeekTo: (seconds: number) => void;
  onUpdateThumbnailTimestamp: (thumbId: string, newTimestamp: number) => void;
}

const ASPECT_DIMENSIONS: Record<AspectPreset, { width: number; height: number; label: string }> = {
  '16:9': { width: 1280, height: 720, label: 'YouTube 16:9' },
  '9:16': { width: 1080, height: 1920, label: 'Vertical 9:16' },
  '1:1': { width: 1080, height: 1080, label: 'Cuadrado 1:1' },
};

const ACCENT_SWATCHES = ['#FFFFFF', '#F59E0B', '#3B82F6', '#EF4444', '#10B981'];

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines.slice(0, 4);
}

export const ThumbnailStudio: React.FC<ThumbnailStudioProps> = ({
  videoId,
  durationSeconds,
  thumbnails,
  onSeekTo,
  onUpdateThumbnailTimestamp,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(
    thumbnails[0]?.id || null
  );
  const [aspect, setAspect] = useState<AspectPreset>('16:9');
  const [layout, setLayout] = useState<TextLayout>('bottom');
  const [headline, setHeadline] = useState<string>(thumbnails[0]?.titleHook || '');
  const [accentColor, setAccentColor] = useState<string>(
    thumbnails[0]?.suggestedAccentColor || '#F59E0B'
  );
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
  const [loadedFrameImg, setLoadedFrameImg] = useState<HTMLImageElement | null>(null);
  const [isLoadingFrame, setIsLoadingFrame] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (thumbnails.length === 0) {
      setSelectedId(null);
      return;
    }
    const exists = thumbnails.some((t) => t.id === selectedId);
    if (!exists) {
      const first = thumbnails[0];
      setSelectedId(first.id);
      setHeadline(first.titleHook);
      setAccentColor(first.suggestedAccentColor || '#F59E0B');
    }
  }, [thumbnails, selectedId]);

  const activeThumb =
    thumbnails.find((t) => t.id === selectedId) || thumbnails[0] || null;

  const handleSelectThumb = (thumb: AnalyzedThumbnail) => {
    setSelectedId(thumb.id);
    setHeadline(thumb.titleHook);
    setAccentColor(thumb.suggestedAccentColor || '#F59E0B');
  };

  // Load high-res frame image whenever active timestamp changes
  useEffect(() => {
    if (!activeThumb) return;
    let cancelled = false;
    setIsLoadingFrame(true);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) {
        setLoadedFrameImg(img);
        setIsLoadingFrame(false);
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setLoadedFrameImg(null);
        setIsLoadingFrame(false);
      }
    };
    img.src = `/api/videos/${videoId}/frame?t=${activeThumb.timestampSeconds.toFixed(1)}&w=1280`;

    return () => {
      cancelled = true;
    };
  }, [videoId, activeThumb?.id, activeThumb?.timestampSeconds]);

  // Render composited thumbnail onto high-res canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dims = ASPECT_DIMENSIONS[aspect];
    canvas.width = dims.width;
    canvas.height = dims.height;

    ctx.fillStyle = '#0B0E14';
    ctx.fillRect(0, 0, dims.width, dims.height);

    if (loadedFrameImg && loadedFrameImg.naturalWidth > 0) {
      // Object-fit cover calculation
      const imgRatio = loadedFrameImg.naturalWidth / loadedFrameImg.naturalHeight;
      const canvasRatio = dims.width / dims.height;
      let drawW = dims.width;
      let drawH = dims.height;
      let offsetX = 0;
      let offsetY = 0;

      if (imgRatio > canvasRatio) {
        drawH = dims.height;
        drawW = drawH * imgRatio;
        offsetX = (dims.width - drawW) / 2;
      } else {
        drawW = dims.width;
        drawH = drawW / imgRatio;
        offsetY = (dims.height - drawH) / 2;
      }
      ctx.drawImage(loadedFrameImg, offsetX, offsetY, drawW, drawH);
    }

    const cleanHeadline = headline.trim();
    if (layout === 'clean' || !cleanHeadline) return;

    const baseFontSize =
      aspect === '9:16' ? 88 : aspect === '1:1' ? 76 : 74;

    ctx.font = `700 ${baseFontSize}px Outfit, "Plus Jakarta Sans", sans-serif`;
    ctx.textBaseline = 'top';

    if (layout === 'bottom') {
      const grad = ctx.createLinearGradient(0, dims.height * 0.42, 0, dims.height);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.55, 'rgba(0,0,0,0.55)');
      grad.addColorStop(1, 'rgba(0,0,0,0.9)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, dims.height * 0.42, dims.width, dims.height * 0.58);

      const padX = Math.round(dims.width * 0.06);
      const maxTextW = dims.width - padX * 2;
      const lines = wrapCanvasText(ctx, cleanHeadline, maxTextW);
      const lineHeight = Math.round(baseFontSize * 1.12);
      const totalH = lines.length * lineHeight;
      const startY = dims.height - Math.round(dims.height * 0.075) - totalH;

      // Subtle accent rule above text
      ctx.fillStyle = accentColor;
      ctx.fillRect(padX, startY - 22, 84, 7);

      ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#FFFFFF';
      lines.forEach((line, i) => {
        ctx.fillText(line, padX, startY + i * lineHeight);
      });
    } else if (layout === 'left') {
      const grad = ctx.createLinearGradient(0, 0, dims.width * 0.78, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0.88)');
      grad.addColorStop(0.55, 'rgba(0,0,0,0.5)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, dims.width * 0.78, dims.height);

      const padX = Math.round(dims.width * 0.06);
      const maxTextW = Math.round(dims.width * 0.54);
      const lines = wrapCanvasText(ctx, cleanHeadline, maxTextW);
      const lineHeight = Math.round(baseFontSize * 1.12);
      const totalH = lines.length * lineHeight;
      const startY = Math.round((dims.height - totalH) / 2);

      ctx.fillStyle = accentColor;
      ctx.fillRect(padX, startY - 26, 92, 8);

      ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#FFFFFF';
      lines.forEach((line, i) => {
        ctx.fillText(line, padX, startY + i * lineHeight);
      });
    } else if (layout === 'top') {
      const grad = ctx.createLinearGradient(0, 0, 0, dims.height * 0.55);
      grad.addColorStop(0, 'rgba(0,0,0,0.88)');
      grad.addColorStop(0.6, 'rgba(0,0,0,0.45)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, dims.width, dims.height * 0.55);

      const maxTextW = dims.width - Math.round(dims.width * 0.12);
      const lines = wrapCanvasText(ctx, cleanHeadline, maxTextW);
      const lineHeight = Math.round(baseFontSize * 1.12);
      const startY = Math.round(dims.height * 0.075);

      ctx.textAlign = 'center';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#FFFFFF';
      lines.forEach((line, i) => {
        ctx.fillText(line, dims.width / 2, startY + i * lineHeight);
      });
      ctx.textAlign = 'left';

      ctx.shadowColor = 'transparent';
      ctx.fillStyle = accentColor;
      ctx.fillRect(
        dims.width / 2 - 48,
        startY + lines.length * lineHeight + 14,
        96,
        7
      );
    }
  }, [aspect, layout, headline, accentColor, loadedFrameImg]);

  const handleDownload = (format: 'png' | 'jpeg') => {
    const canvas = canvasRef.current;
    if (!canvas || !activeThumb) return;
    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const dataUrl = canvas.toDataURL(mime, 0.94);
    const a = document.createElement('a');
    a.href = dataUrl;
    const safeTitle =
      (headline || activeThumb.titleHook || 'miniatura')
        .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_')
        .slice(0, 40) || 'miniatura';
    a.download = `${safeTitle}_${aspect.replace(':', 'x')}.${format === 'png' ? 'png' : 'jpg'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const nudgeTimestamp = (delta: number) => {
    if (!activeThumb) return;
    const next = Math.max(
      0,
      Math.min(durationSeconds, Number((activeThumb.timestampSeconds + delta).toFixed(1)))
    );
    onUpdateThumbnailTimestamp(activeThumb.id, next);
  };

  if (thumbnails.length === 0) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#11151D] p-10 text-center">
        <ImageIcon className="mx-auto h-8 w-8 text-slate-500" />
        <h3 className="mt-3 font-display text-base font-semibold text-white">
          Aún no hay miniaturas sugeridas
        </h3>
        <p className="mt-1.5 mx-auto max-w-md text-sm text-slate-400">
          Ejecuta el análisis o usa el botón «Capturar miniatura» en el reproductor para extraer fotogramas en alta resolución.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Live Canvas Composer */}
      {activeThumb && (
        <div className="grid grid-cols-1 gap-6 rounded-xl border border-white/[0.08] bg-[#11151D] p-5 lg:grid-cols-12">
          {/* Left: Canvas Preview */}
          <div className="lg:col-span-7 flex flex-col items-center justify-center rounded-lg bg-[#090B0F] p-4 border border-white/[0.06]">
            <div className="relative flex max-h-[440px] w-full items-center justify-center overflow-hidden">
              <canvas
                ref={canvasRef}
                className="max-h-[420px] w-auto max-w-full rounded-md object-contain shadow-lg"
              />
              {isLoadingFrame && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-xs text-slate-200">
                  Extrayendo fotograma HD...
                </div>
              )}
            </div>

            {/* Frame Fine-Tune Scrubber */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 w-full border-t border-white/[0.06] pt-3">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-400 mr-1">Ajustar instante</span>
                <button
                  type="button"
                  onClick={() => nudgeTimestamp(-2)}
                  className="rounded border border-white/10 bg-[#151A24] px-2 py-1 text-xs font-mono text-slate-300 hover:text-white"
                >
                  -2s
                </button>
                <button
                  type="button"
                  onClick={() => nudgeTimestamp(-0.5)}
                  aria-label="Retroceder 0.5 segundos"
                  className="inline-flex items-center rounded border border-white/10 bg-[#151A24] px-2 py-1 text-xs font-mono text-slate-300 hover:text-white"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  0.5s
                </button>
                <span className="px-2 font-mono text-xs text-white">
                  {formatTimecode(activeThumb.timestampSeconds)}
                </span>
                <button
                  type="button"
                  onClick={() => nudgeTimestamp(0.5)}
                  aria-label="Avanzar 0.5 segundos"
                  className="inline-flex items-center rounded border border-white/10 bg-[#151A24] px-2 py-1 text-xs font-mono text-slate-300 hover:text-white"
                >
                  0.5s
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => nudgeTimestamp(2)}
                  className="rounded border border-white/10 bg-[#151A24] px-2 py-1 text-xs font-mono text-slate-300 hover:text-white"
                >
                  +2s
                </button>
              </div>

              <button
                type="button"
                onClick={() => onSeekTo(activeThumb.timestampSeconds)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
              >
                <Play className="h-3 w-3" />
                <span>Ver en el video</span>
              </button>
            </div>
          </div>

          {/* Right: Editorial Controls */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div>
                <h3 className="font-display text-base font-semibold text-white">
                  Editor de miniatura
                </h3>
                {activeThumb.whyItWorks && (
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    {activeThumb.whyItWorks}
                  </p>
                )}
              </div>

              {/* Aspect Ratio */}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Relación de aspecto
                </label>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#090B0F] p-1 border border-white/[0.06]">
                  {(Object.keys(ASPECT_DIMENSIONS) as AspectPreset[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAspect(key)}
                      className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        aspect === key
                          ? 'bg-[#1D2534] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {ASPECT_DIMENSIONS[key].label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Layout Style */}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Composición tipográfica
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: 'clean', label: 'Sin texto (Limpia)' },
                      { id: 'bottom', label: 'Inferior editorial' },
                      { id: 'left', label: 'Impacto lateral' },
                      { id: 'top', label: 'Titular superior' },
                    ] as Array<{ id: TextLayout; label: string }>
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setLayout(item.id)}
                      className={`rounded-md border px-3 py-2 text-xs font-medium text-left transition-colors ${
                        layout === item.id
                          ? 'border-blue-500/60 bg-blue-500/15 text-white'
                          : 'border-white/10 bg-[#090B0F] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Headline Text */}
              {layout !== 'clean' && (
                <>
                  <div>
                    <label
                      htmlFor="thumb-headline"
                      className="mb-1.5 block text-xs font-medium text-slate-300"
                    >
                      Texto de portada (2 a 5 palabras)
                    </label>
                    <input
                      id="thumb-headline"
                      type="text"
                      value={headline}
                      onChange={(e) => setHeadline(e.target.value)}
                      placeholder="Escribe el gancho de la miniatura..."
                      className="w-full rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                    />
                  </div>

                  {/* Accent Color */}
                  <div>
                    <span className="mb-1.5 block text-xs font-medium text-slate-300">
                      Color de detalle
                    </span>
                    <div className="flex items-center gap-2">
                      {ACCENT_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setAccentColor(hex)}
                          aria-label={`Seleccionar color ${hex}`}
                          style={{ backgroundColor: hex }}
                          className={`h-7 w-7 rounded-md border transition-transform ${
                            accentColor.toUpperCase() === hex
                              ? 'scale-110 border-white ring-2 ring-blue-500/60'
                              : 'border-white/20 hover:scale-105'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Download Buttons */}
            <div className="grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-4">
              <button
                type="button"
                onClick={() => handleDownload('png')}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Descargar PNG</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownload('jpeg')}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-white/15 bg-[#171C26] px-4 text-xs font-medium text-white transition-colors hover:bg-[#1E2533] whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Descargar JPG</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Candidates Gallery */}
      <div>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-display text-base font-semibold text-white">
            Fotogramas candidatos ({thumbnails.length})
          </h3>
          <span className="text-xs text-slate-400">
            Selecciona cualquiera para editarlo o descargarlo
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {thumbnails.map((thumb) => {
            const isSelected = activeThumb?.id === thumb.id;
            const frameSrc = `/api/videos/${videoId}/frame?t=${thumb.timestampSeconds.toFixed(1)}&w=640`;

            return (
              <button
                key={thumb.id}
                type="button"
                onClick={() => handleSelectThumb(thumb)}
                className={`group overflow-hidden rounded-xl border text-left transition-colors bg-[#11151D] ${
                  isSelected
                    ? 'border-blue-500 ring-1 ring-blue-500/40'
                    : 'border-white/[0.08] hover:border-white/20'
                }`}
              >
                <div className="relative aspect-video w-full overflow-hidden bg-[#090B0F]">
                  {!failedThumbIds[thumb.id] ? (
                    <img
                      src={frameSrc}
                      alt={thumb.visualDescription || thumb.titleHook}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedThumbIds((prev) => ({ ...prev, [thumb.id]: true }))
                      }
                      className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-600">
                      <ImageIcon className="h-7 w-7" />
                    </div>
                  )}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 py-2.5">
                    <div className="font-display text-sm font-semibold text-white truncate">
                      {thumb.titleHook}
                    </div>
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="flex items-center gap-2 text-xs font-mono text-slate-400">
                    <span>{formatTimecode(thumb.timestampSeconds)}</span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className="font-sans text-slate-300 truncate">
                      {thumb.visualDescription || 'Fotograma capturado'}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
