import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Image as ImageIcon,
  ChevronLeft,
  ChevronRight,
  Play,
  SlidersHorizontal,
  LayoutGrid,
  Loader2,
  X,
} from 'lucide-react';
import type { AnalyzedThumbnail } from '../types/studio';
import { formatBytes, formatTimecode } from '../utils/format';

type AspectPreset = '16:9' | '9:16' | '1:1';
type CollageFormat = 'jpg' | 'png';

interface ThumbnailStudioProps {
  videoId: string;
  durationSeconds: number;
  thumbnails: AnalyzedThumbnail[];
  defaultAspect?: AspectPreset;
  onSeekTo: (seconds: number) => void;
  onUpdateThumbnailTimestamp: (thumbId: string, newTimestamp: number) => void;
}

const ASPECT_DIMENSIONS: Record<
  AspectPreset,
  { width: number; height: number; label: string }
> = {
  '16:9': { width: 1280, height: 720, label: 'Horizontal 16:9' },
  '9:16': { width: 1080, height: 1920, label: 'Vertical 9:16' },
  '1:1': { width: 1080, height: 1080, label: 'Cuadrado 1:1' },
};

function drawCleanFrameToCanvas(
  canvas: HTMLCanvasElement,
  frameImg: HTMLImageElement | null,
  aspect: AspectPreset
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dims = ASPECT_DIMENSIONS[aspect];
  canvas.width = dims.width;
  canvas.height = dims.height;

  ctx.fillStyle = '#090B0F';
  ctx.fillRect(0, 0, dims.width, dims.height);

  if (frameImg && frameImg.naturalWidth > 0) {
    const imgRatio = frameImg.naturalWidth / frameImg.naturalHeight;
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

    ctx.drawImage(frameImg, offsetX, offsetY, drawW, drawH);
  }
}

export const ThumbnailStudio: React.FC<ThumbnailStudioProps> = ({
  videoId,
  durationSeconds,
  thumbnails,
  defaultAspect = '16:9',
  onSeekTo,
  onUpdateThumbnailTimestamp,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [aspect, setAspect] = useState<AspectPreset>(defaultAspect);
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
  const [loadedFrameImg, setLoadedFrameImg] = useState<HTMLImageElement | null>(null);
  const [isLoadingFrame, setIsLoadingFrame] = useState(false);

  const [collageAspect, setCollageAspect] = useState<AspectPreset>(defaultAspect);
  const [collageFormat, setCollageFormat] = useState<CollageFormat>('jpg');
  const [isCreatingCollage, setIsCreatingCollage] = useState(false);
  const [collageError, setCollageError] = useState<string | null>(null);
  const [collageResult, setCollageResult] = useState<{
    collageId: string;
    thumbCount: number;
    aspect: AspectPreset;
    previewUrl: string;
    jpg: { filename: string; sizeBytes: number; downloadUrl: string };
    png: { filename: string; sizeBytes: number; downloadUrl: string };
    signature: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setCollageAspect(defaultAspect);
    setCollageResult(null);
  }, [defaultAspect, videoId]);

  const activeThumb = editingId
    ? thumbnails.find((t) => t.id === editingId) || null
    : null;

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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeThumb) return;
    drawCleanFrameToCanvas(canvas, loadedFrameImg, aspect);
  }, [activeThumb, aspect, loadedFrameImg]);

  const currentCollageSignature = `${collageAspect}:${thumbnails
    .map((t) => `${t.id}@${t.timestampSeconds}`)
    .join('|')}`;

  const activeCollageResult =
    collageResult && collageResult.signature === currentCollageSignature
      ? collageResult
      : null;

  const getFrameMp4DownloadUrl = (
    thumb: AnalyzedThumbnail,
    targetAspect: AspectPreset
  ) => {
    const safeTitle =
      (thumb.label || 'captura')
        .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_')
        .slice(0, 40) || 'captura';
    const params = new URLSearchParams({
      t: thumb.timestampSeconds.toFixed(1),
      aspect: targetAspect,
      name: `${safeTitle}_${formatTimecode(thumb.timestampSeconds).replace(/:/g, '-')}`,
    });
    return `/api/videos/${videoId}/frame-mp4?${params.toString()}`;
  };

  const handleCreateCollage = async () => {
    if (thumbnails.length < 2 || isCreatingCollage) return;
    setIsCreatingCollage(true);
    setCollageError(null);

    try {
      const response = await fetch(`/api/videos/${videoId}/thumbnails/collage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thumbnails: thumbnails.map((t) => ({
            id: t.id,
            timestampSeconds: t.timestampSeconds,
            label: t.label,
          })),
          aspect: collageAspect,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        collageId?: string;
        thumbCount?: number;
        aspect?: AspectPreset;
        previewUrl?: string;
        jpg?: { filename: string; sizeBytes: number; downloadUrl: string };
        png?: { filename: string; sizeBytes: number; downloadUrl: string };
        error?: string;
      };

      if (
        !response.ok ||
        !data.collageId ||
        !data.previewUrl ||
        !data.jpg?.downloadUrl ||
        !data.png?.downloadUrl
      ) {
        throw new Error(
          data.error || 'No se pudo generar el collage de miniaturas.'
        );
      }

      const result = {
        collageId: data.collageId,
        thumbCount: data.thumbCount || thumbnails.length,
        aspect: data.aspect || collageAspect,
        previewUrl: data.previewUrl,
        jpg: data.jpg,
        png: data.png,
        signature: currentCollageSignature,
      };
      setCollageResult(result);

      const chosen = result[collageFormat];
      const a = document.createElement('a');
      a.href = chosen.downloadUrl;
      a.download = chosen.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setCollageError(
        err instanceof Error
          ? err.message
          : 'No se pudo crear el collage de miniaturas.'
      );
    } finally {
      setIsCreatingCollage(false);
    }
  };

  const nudgeTimestamp = (delta: number) => {
    if (!activeThumb) return;
    const next = Math.max(
      0,
      Math.min(
        durationSeconds,
        Number((activeThumb.timestampSeconds + delta).toFixed(1))
      )
    );
    onUpdateThumbnailTimestamp(activeThumb.id, next);
  };

  if (thumbnails.length === 0) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#11151D] p-10 text-center">
        <ImageIcon className="mx-auto h-8 w-8 text-slate-500" />
        <h3 className="mt-3 font-display text-base font-semibold text-white">
          Aún no hay capturas del video
        </h3>
        <p className="mt-1.5 mx-auto max-w-md text-sm text-slate-400">
          Si elegiste solo clips, puedes capturar cualquier instante desde el reproductor o regenerar activando las miniaturas.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <span className="text-xs text-slate-400">
          Capturas HD limpias sacadas del video. Descarga cada captura en MP4 o únelas en un collage en PNG o JPG.
        </span>
        <span className="text-xs font-mono tabular-nums text-slate-400">
          {thumbnails.length} {thumbnails.length === 1 ? 'miniatura' : 'miniaturas'}
        </span>
      </div>

      {/* Collage PNG / JPG Builder Panel */}
      {thumbnails.length >= 2 && (
        <div className="rounded-xl border border-white/[0.08] bg-[#11151D] p-4 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="font-display text-sm font-semibold text-white">
                Unir miniaturas en un collage
              </h3>
              <p className="mt-0.5 text-xs text-slate-400 font-mono tabular-nums">
                {Math.min(thumbnails.length, 12)} capturas en cuadrícula · Descarga en PNG o JPG
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <div className="flex items-center rounded-lg border border-white/10 bg-[#090B0F] p-0.5">
                {(['16:9', '9:16', '1:1'] as AspectPreset[]).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCollageAspect(preset)}
                    disabled={isCreatingCollage}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-mono transition-colors whitespace-nowrap shrink-0 ${
                      collageAspect === preset
                        ? 'bg-[#1D2534] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div className="flex items-center rounded-lg border border-white/10 bg-[#090B0F] p-0.5">
                {(['jpg', 'png'] as CollageFormat[]).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setCollageFormat(fmt)}
                    disabled={isCreatingCollage}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-mono uppercase transition-colors whitespace-nowrap shrink-0 ${
                      collageFormat === fmt
                        ? 'bg-[#1D2534] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleCreateCollage}
                disabled={isCreatingCollage}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {isCreatingCollage ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Creando collage...</span>
                  </>
                ) : (
                  <>
                    <LayoutGrid className="h-3.5 w-3.5" />
                    <span>Crear collage ({collageFormat.toUpperCase()})</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {activeCollageResult && (
            <div className="mt-4 border-t border-white/[0.06] pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-300 font-mono tabular-nums">
                  <span className="font-sans font-medium text-emerald-400">
                    Collage listo
                  </span>{' '}
                  · {activeCollageResult.thumbCount} miniaturas ·{' '}
                  {activeCollageResult.aspect}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <a
                    href={activeCollageResult.jpg.downloadUrl}
                    download={activeCollageResult.jpg.filename}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      collageFormat === 'jpg'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                        : 'border border-white/10 bg-[#171C26] text-slate-200 hover:bg-[#1E2533]'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Descargar JPG ({formatBytes(activeCollageResult.jpg.sizeBytes)})</span>
                  </a>
                  <a
                    href={activeCollageResult.png.downloadUrl}
                    download={activeCollageResult.png.filename}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      collageFormat === 'png'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                        : 'border border-white/10 bg-[#171C26] text-slate-200 hover:bg-[#1E2533]'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Descargar PNG ({formatBytes(activeCollageResult.png.sizeBytes)})</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setCollageResult(null)}
                    aria-label="Cerrar vista previa del collage"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#171C26] text-slate-400 transition-colors hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <img
                key={activeCollageResult.collageId}
                src={activeCollageResult.previewUrl}
                alt="Vista previa del collage de miniaturas"
                referrerPolicy="no-referrer"
                className="w-full max-h-96 rounded-lg border border-white/[0.06] bg-[#090B0F] object-contain"
              />
            </div>
          )}
        </div>
      )}

      {collageError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
        >
          {collageError}
        </div>
      )}

      {activeThumb && (
        <div className="grid grid-cols-1 gap-6 rounded-xl border border-blue-500/40 bg-[#11151D] p-5 lg:grid-cols-12">
          <div className="lg:col-span-7 flex flex-col items-center justify-center rounded-lg bg-[#090B0F] p-4 border border-white/[0.06]">
            <div className="relative flex max-h-[420px] w-full items-center justify-center overflow-hidden">
              <canvas
                ref={canvasRef}
                className="max-h-[400px] w-auto max-w-full rounded-md object-contain shadow-lg"
              />
              {isLoadingFrame && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-xs text-slate-200">
                  Extrayendo fotograma HD...
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 w-full border-t border-white/[0.06] pt-3">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-400 mr-1">Instante</span>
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
                  className="inline-flex items-center rounded border border-white/10 bg-[#151A24] px-2 py-1 text-xs font-mono text-slate-300 hover:text-white"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  0.5s
                </button>
                <span className="px-2 font-mono text-xs text-white tabular-nums">
                  {formatTimecode(activeThumb.timestampSeconds)}
                </span>
                <button
                  type="button"
                  onClick={() => nudgeTimestamp(0.5)}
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

          <div className="lg:col-span-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-semibold text-white">
                    Ajustar captura para MP4
                  </h3>
                  <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
                    <span className="font-sans">{activeThumb.label}</span> ·{' '}
                    {formatTimecode(activeThumb.timestampSeconds)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  aria-label="Cerrar selector"
                  className="rounded-md p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Recorte de exportación MP4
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
            </div>

            <div className="border-t border-white/[0.06] pt-4">
              <a
                href={getFrameMp4DownloadUrl(activeThumb, aspect)}
                download
                className="w-full inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Descargar MP4 ({aspect})</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Clean Video Frame Cards */}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {thumbnails.map((thumb) => {
          const isEditing = editingId === thumb.id;
          const previewSrc = `/api/videos/${videoId}/frame?t=${thumb.timestampSeconds.toFixed(1)}&w=640`;
          const mp4Href = getFrameMp4DownloadUrl(thumb, defaultAspect);

          return (
            <div
              key={thumb.id}
              className={`flex flex-col overflow-hidden rounded-xl border bg-[#11151D] transition-colors ${
                isEditing ? 'border-blue-500' : 'border-white/[0.08]'
              }`}
            >
              <div className="relative aspect-video w-full overflow-hidden bg-[#090B0F]">
                {!failedThumbIds[thumb.id] ? (
                  <img
                    src={previewSrc}
                    alt={`${thumb.label} (${formatTimecode(thumb.timestampSeconds)})`}
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedThumbIds((prev) => ({ ...prev, [thumb.id]: true }))
                    }
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-slate-600">
                    <ImageIcon className="h-7 w-7" />
                  </div>
                )}
              </div>

              <div className="flex flex-1 flex-col justify-between p-4 gap-3.5">
                <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-400">
                  <span>{formatTimecode(thumb.timestampSeconds)}</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span className="font-sans text-slate-200 truncate">
                    {thumb.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={mp4Href}
                    download
                    className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Descargar MP4</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(thumb.id);
                      setAspect(defaultAspect);
                    }}
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-white/10 bg-[#171C26] px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#1E2533] whitespace-nowrap shrink-0"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Ajustar</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onSeekTo(thumb.timestampSeconds)}
                    aria-label="Ver en el video"
                    title="Ver en el video"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-[#171C26] text-slate-300 transition-colors hover:text-white shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
