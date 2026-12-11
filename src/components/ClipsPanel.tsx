import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Download,
  Copy,
  Check,
  Minus,
  Plus,
  Loader2,
  Film,
  SlidersHorizontal,
  Layers,
  X,
} from 'lucide-react';
import type { AnalyzedClip, ClipFormat, ExportQuality } from '../types/studio';
import { formatBytes, formatTimecode } from '../utils/format';

interface ClipsPanelProps {
  videoId: string;
  durationSeconds: number;
  clips: AnalyzedClip[];
  activeClipId: string | null;
  defaultFormat: ClipFormat;
  defaultQuality: ExportQuality;
  isRenderingClips: boolean;
  onPlayClip: (clip: AnalyzedClip) => void;
  onUpdateClipRange: (clipId: string, startSeconds: number, endSeconds: number) => void;
}

const QUALITY_LABELS: Array<{ value: ExportQuality; label: string }> = [
  { value: 'original', label: 'Original' },
  { value: '1080p', label: '1080p' },
  { value: '720p', label: '720p' },
];

export const ClipsPanel: React.FC<ClipsPanelProps> = ({
  videoId,
  durationSeconds,
  clips,
  activeClipId,
  defaultFormat,
  defaultQuality,
  isRenderingClips,
  onPlayClip,
  onUpdateClipRange,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('Todos');
  const [exportFormats, setExportFormats] = useState<Record<string, ClipFormat>>({});
  const [exportQualities, setExportQualities] = useState<Record<string, ExportQuality>>({});
  const [expandedEditorIds, setExpandedEditorIds] = useState<Record<string, boolean>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [mergeFormat, setMergeFormat] = useState<ClipFormat>(defaultFormat);
  const [mergeQuality, setMergeQuality] = useState<ExportQuality>(defaultQuality);
  const [isMerging, setIsMerging] = useState(false);
  const [isDownloadingMerged, setIsDownloadingMerged] = useState(false);
  const [mergeProgressMessage, setMergeProgressMessage] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setMergeFormat(defaultFormat);
    setMergeQuality(defaultQuality);
    setMergedResult(null);
    setMergeProgressMessage(null);
  }, [defaultFormat, defaultQuality, videoId]);

  const [mergedResult, setMergedResult] = useState<{
    mergeId: string;
    filename: string;
    sizeBytes: number;
    clipCount: number;
    totalDurationSeconds: number;
    format: ClipFormat;
    quality: ExportQuality;
    previewUrl: string;
    downloadUrl: string;
    signature: string;
  } | null>(null);

  const categories = [
    'Todos',
    ...Array.from(new Set(clips.map((c) => c.category).filter(Boolean))),
  ];

  const visibleClips =
    selectedCategory === 'Todos'
      ? clips
      : clips.filter((c) => c.category === selectedCategory);

  const totalVisibleSeconds = visibleClips.reduce(
    (sum, c) => sum + Math.max(1, Math.round(c.endSeconds - c.startSeconds)),
    0
  );

  const currentMergeSignature = `${selectedCategory}:${mergeFormat}:${mergeQuality}:${visibleClips
    .map((c) => `${c.id}@${c.startSeconds}-${c.endSeconds}`)
    .join('|')}`;

  const activeMergedResult =
    mergedResult && mergedResult.signature === currentMergeSignature
      ? mergedResult
      : null;

  const getClipFormat = (clip: AnalyzedClip): ClipFormat =>
    exportFormats[clip.id] || clip.renderedFormat || defaultFormat;

  const getClipQuality = (clip: AnalyzedClip): ExportQuality =>
    exportQualities[clip.id] || clip.renderedQuality || defaultQuality;

  const downloadVerifiedMp4 = async (url: string, filename: string) => {
    if (isMountedRef.current) setIsDownloadingMerged(true);
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(
          errData.error || 'No se pudo descargar el archivo MP4 unido.'
        );
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('video/')) {
        throw new Error('La respuesta recibida no es un archivo MP4 válido.');
      }

      const blob = await response.blob();
      if (blob.size < 1024) {
        throw new Error('El video MP4 recibido está vacío o incompleto.');
      }

      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    } finally {
      if (isMountedRef.current) setIsDownloadingMerged(false);
    }
  };

  const handleMergeClips = async () => {
    if (visibleClips.length < 2 || isMerging) return;
    setIsMerging(true);
    setExportError(null);
    setMergeProgressMessage(`Preparando ${visibleClips.length} clips para unir...`);

    try {
      const response = await fetch(`/api/videos/${videoId}/clips/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clips: visibleClips.map((c) => ({
            id: c.id,
            startSeconds: c.startSeconds,
            endSeconds: c.endSeconds,
            title: c.title,
          })),
          format: mergeFormat,
          quality: mergeQuality,
          sortOrder: 'chronological',
        }),
      });

      type MergeStatusPayload = {
        mergeId?: string;
        status?: 'processing' | 'completed' | 'error';
        message?: string;
        filename?: string;
        sizeBytes?: number;
        clipCount?: number;
        totalDurationSeconds?: number;
        format?: ClipFormat;
        quality?: ExportQuality;
        previewUrl?: string;
        downloadUrl?: string;
        error?: string;
      };

      const initialData = (await response.json().catch(() => ({}))) as MergeStatusPayload;

      if (!response.ok || !initialData.mergeId) {
        throw new Error(
          initialData.error || 'No se pudieron unir los clips en un solo MP4.'
        );
      }

      if (initialData.message && isMountedRef.current) {
        setMergeProgressMessage(initialData.message);
      }

      let finalData: MergeStatusPayload = initialData;
      const mergeId = initialData.mergeId;
      const startedAt = Date.now();
      const maxWaitMs = 15 * 60 * 1000;

      while (finalData.status !== 'completed') {
        if (!isMountedRef.current) return;
        if (finalData.status === 'error') {
          throw new Error(
            finalData.error || 'No se pudieron unir los clips en un solo MP4.'
          );
        }
        if (Date.now() - startedAt > maxWaitMs) {
          throw new Error(
            'El proceso de unión tardó demasiado. Intenta nuevamente.'
          );
        }

        await new Promise((resolve) => setTimeout(resolve, 350));
        if (!isMountedRef.current) return;

        const pollRes = await fetch(
          `/api/videos/${videoId}/merges/${mergeId}/status`
        );
        const pollData = (await pollRes.json().catch(() => ({}))) as MergeStatusPayload;

        if (!pollRes.ok) {
          throw new Error(
            pollData.error || 'Se perdió el seguimiento de la unión de clips.'
          );
        }

        if (pollData.message && isMountedRef.current) {
          setMergeProgressMessage(pollData.message);
        }
        finalData = pollData;

        if (finalData.status === 'error') {
          throw new Error(
            finalData.error || 'No se pudieron unir los clips en un solo MP4.'
          );
        }
      }

      if (!finalData.downloadUrl || !finalData.previewUrl || !finalData.mergeId) {
        throw new Error('No se recibió el video unido final.');
      }

      const result = {
        mergeId: finalData.mergeId,
        filename: finalData.filename || 'clips_unidos.mp4',
        sizeBytes: finalData.sizeBytes || 0,
        clipCount: finalData.clipCount || visibleClips.length,
        totalDurationSeconds: finalData.totalDurationSeconds || totalVisibleSeconds,
        format: finalData.format || mergeFormat,
        quality: finalData.quality || mergeQuality,
        previewUrl: finalData.previewUrl,
        downloadUrl: finalData.downloadUrl,
        signature: currentMergeSignature,
      };
      if (!isMountedRef.current) return;
      setMergedResult(result);
      await downloadVerifiedMp4(result.downloadUrl, result.filename);
    } catch (err) {
      if (isMountedRef.current) {
        setExportError(
          err instanceof Error
            ? err.message
            : 'No se pudieron unir los clips rescatados.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsMerging(false);
        setMergeProgressMessage(null);
      }
    }
  };

  const handleDownloadClip = async (clip: AnalyzedClip) => {
    setDownloadingId(clip.id);
    setExportError(null);
    const format = getClipFormat(clip);
    const quality = getClipQuality(clip);

    try {
      const isManual = clip.id.startsWith('manual-');
      let response: Response;

      if (isManual) {
        response = await fetch(`/api/videos/${videoId}/export-clip`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startSeconds: clip.startSeconds,
            endSeconds: clip.endSeconds,
            format,
            quality,
            title: clip.title,
          }),
        });
      } else {
        const params = new URLSearchParams({
          format,
          quality,
          start: String(clip.startSeconds),
          end: String(clip.endSeconds),
        });
        response = await fetch(
          `/api/videos/${videoId}/clips/${clip.id}/download?${params.toString()}`
        );
      }

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'No se pudo descargar el clip MP4.');
      }

      const blob = await response.blob();
      if (blob.size < 1024) {
        throw new Error('El clip MP4 recibido está incompleto.');
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName =
        clip.title.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_').slice(0, 48) || 'clip';
      a.download = `${safeName}_${format === 'vertical' ? '9x16' : '16x9'}_${quality}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Error al descargar el clip.'
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCopyCaption = async (clip: AnalyzedClip) => {
    const text = `${clip.title}\n\n${clip.suggestedCaption || clip.hookLine}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(clip.id);
      setTimeout(() => setCopiedId((prev) => (prev === clip.id ? null : prev)), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  const adjustTime = (
    clip: AnalyzedClip,
    edge: 'start' | 'end',
    delta: number
  ) => {
    const safeMax = Math.max(durationSeconds, 1);
    if (edge === 'start') {
      const nextStart = Math.max(
        0,
        Math.min(clip.startSeconds + delta, clip.endSeconds - 3)
      );
      onUpdateClipRange(clip.id, Math.round(nextStart), clip.endSeconds);
    } else {
      const nextEnd = Math.min(
        safeMax,
        Math.max(clip.endSeconds + delta, clip.startSeconds + 3)
      );
      onUpdateClipRange(clip.id, clip.startSeconds, Math.round(nextEnd));
    }
  };

  if (clips.length === 0) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#0F141B] p-10 text-center">
        <Film className="mx-auto h-8 w-8 text-amber-300/70" />
        <h3 className="mt-3 font-display text-base font-semibold text-white">
          Aún no hay clips generados
        </h3>
        <p className="mt-1.5 mx-auto max-w-md text-sm text-slate-400">
          Estamos analizando el video automáticamente. En cuanto detectemos los mejores momentos aparecerán aquí listos para descargar.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Action & Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0F141B] p-1">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedCategory === cat
                  ? 'bg-[#1C2531] text-amber-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-400">
          {visibleClips.length} {visibleClips.length === 1 ? 'clip MP4' : 'clips MP4'}
        </div>
      </div>

      {visibleClips.length >= 2 && (
        <div className="rounded-xl border border-amber-300/20 bg-[#0F141B] p-4 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="font-display text-sm font-semibold text-white">
                Unir clips rescatados en un solo video
              </h3>
              <p className="mt-0.5 text-xs text-slate-400 font-mono tabular-nums">
                {visibleClips.length} clips en orden cronológico · Duración combinada{' '}
                {formatTimecode(totalVisibleSeconds)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <div className="flex items-center rounded-lg border border-white/10 bg-[#0A0E13] p-0.5">
                <button
                  type="button"
                  onClick={() => setMergeFormat('original')}
                  disabled={isMerging}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-mono transition-colors whitespace-nowrap shrink-0 ${
                    mergeFormat === 'original'
                      ? 'bg-[#1C2531] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  16:9
                </button>
                <button
                  type="button"
                  onClick={() => setMergeFormat('vertical')}
                  disabled={isMerging}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-mono transition-colors whitespace-nowrap shrink-0 ${
                    mergeFormat === 'vertical'
                      ? 'bg-[#1C2531] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  9:16
                </button>
              </div>

              <div className="flex items-center rounded-lg border border-white/10 bg-[#0A0E13] p-0.5">
                {QUALITY_LABELS.map((q) => (
                  <button
                    key={q.value}
                    type="button"
                    onClick={() => setMergeQuality(q.value)}
                    disabled={isMerging}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-mono transition-colors whitespace-nowrap shrink-0 ${
                      mergeQuality === q.value
                        ? 'bg-[#1C2531] text-emerald-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleMergeClips}
                disabled={isMerging}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-red-700 px-4 text-xs font-medium text-white border border-red-500/30 transition-colors hover:bg-red-600 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {isMerging ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    <span className="truncate max-w-[260px]">
                      {mergeProgressMessage || `Uniendo ${visibleClips.length} clips...`}
                    </span>
                  </>
                ) : (
                  <>
                    <Layers className="h-3.5 w-3.5" />
                    <span>
                      {selectedCategory === 'Todos'
                        ? 'Unir todos en 1 MP4'
                        : `Unir ${visibleClips.length} en 1 MP4`}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {activeMergedResult && (
            <div className="mt-4 border-t border-white/[0.06] pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-300 font-mono tabular-nums">
                  <span className="font-sans font-medium text-emerald-400">
                    Video unido listo
                  </span>{' '}
                  · {activeMergedResult.clipCount} clips ·{' '}
                  {formatTimecode(activeMergedResult.totalDurationSeconds)} ·{' '}
                  {activeMergedResult.quality === 'original'
                    ? 'Calidad Original'
                    : activeMergedResult.quality}{' '}
                  · {formatBytes(activeMergedResult.sizeBytes)}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isDownloadingMerged}
                    onClick={() => {
                      setExportError(null);
                      void downloadVerifiedMp4(
                        activeMergedResult.downloadUrl,
                        activeMergedResult.filename
                      ).catch((err) => {
                        if (isMountedRef.current) {
                          setExportError(
                            err instanceof Error
                              ? err.message
                              : 'No se pudo descargar el MP4 unido.'
                          );
                        }
                      });
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-xs font-medium text-white transition-colors hover:bg-emerald-600 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {isDownloadingMerged ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Guardando MP4...</span>
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        <span>Descargar MP4 unido</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMergedResult(null)}
                    aria-label="Cerrar vista previa del video unido"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#151B23] text-slate-400 transition-colors hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <video
                key={activeMergedResult.mergeId}
                controls
                preload="metadata"
                src={activeMergedResult.previewUrl}
                className="w-full max-h-80 rounded-lg border border-white/[0.06] bg-black"
              />
            </div>
          )}
        </div>
      )}

      {exportError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
        >
          {exportError}
        </div>
      )}

      {/* Clips List */}
      <div className="grid grid-cols-1 gap-4">
        {visibleClips.map((clip) => {
          const isSelected = clip.id === activeClipId;
          const clipDuration = Math.max(1, Math.round(clip.endSeconds - clip.startSeconds));
          const previewTimestamp = Math.min(
            durationSeconds,
            clip.startSeconds + Math.min(2, clipDuration / 2)
          );
          const frameUrl = `/api/videos/${videoId}/frame?t=${previewTimestamp.toFixed(1)}&w=480`;
          const format = getClipFormat(clip);
          const quality = getClipQuality(clip);
          const isDownloading = downloadingId === clip.id;
          const isEditorOpen = Boolean(expandedEditorIds[clip.id]);
          const isPreRendered =
            Boolean(clip.ready) &&
            format === (clip.renderedFormat || defaultFormat) &&
            quality === (clip.renderedQuality || defaultQuality);

          return (
            <div
              key={clip.id}
              className={`rounded-xl border transition-colors bg-[#0F141B] ${
                isSelected ? 'border-amber-300/50' : 'border-white/[0.08]'
              }`}
            >
              <div className="flex flex-col gap-5 p-4 sm:flex-row sm:items-start">
                {/* Preview Frame */}
                <button
                  type="button"
                  onClick={() => onPlayClip(clip)}
                  className="group relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-[#080B0E] sm:w-52 border border-white/[0.08]"
                >
                  {!failedImages[clip.id] ? (
                    <img
                      src={frameUrl}
                      alt={`Fotograma de ${clip.title}`}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedImages((prev) => ({ ...prev, [clip.id]: true }))
                      }
                      className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[#141A22] text-slate-500">
                      <Film className="h-6 w-6" />
                    </div>
                  )}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-white text-slate-950">
                      <Play className="h-4 w-4 fill-current" />
                    </span>
                  </div>
                </button>

                {/* Clip Content & Instant Actions */}
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="font-display text-base font-semibold text-white truncate">
                        {clip.title}
                      </h3>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono">
                        <span>
                          {formatTimecode(clip.startSeconds)} – {formatTimecode(clip.endSeconds)}
                        </span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span>{clipDuration}s</span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="font-sans text-slate-300">{clip.category}</span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="text-amber-200/90">
                          {quality === 'original' ? 'Original' : quality}
                        </span>
                        {isPreRendered && clip.fileSizeBytes ? (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="text-emerald-400">
                              MP4 listo ({formatBytes(clip.fileSizeBytes)})
                            </span>
                          </>
                        ) : !clip.id.startsWith('manual-') && isRenderingClips ? (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="font-sans text-amber-300/80">
                              Pre-generando MP4...
                            </span>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {/* Primary One-Click Download + Play */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onPlayClip(clip)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#151B23] px-3 text-xs font-medium text-white transition-colors hover:bg-[#1C2430] whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3 w-3" />
                        <span>Ver</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownloadClip(clip)}
                        disabled={isDownloading}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-700 px-4 text-xs font-medium text-white border border-red-500/30 transition-colors hover:bg-red-600 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        {isDownloading ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Preparando...</span>
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" />
                            <span>
                              {isPreRendered
                                ? `Descargar MP4 (${quality === 'original' ? 'Máx.' : quality})`
                                : `Descargar ${format === 'vertical' ? '9:16' : '16:9'} (${quality === 'original' ? 'Máx.' : quality})`}
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {clip.hookLine && (
                    <p className="mt-2.5 text-sm text-slate-200 leading-relaxed">
                      “{clip.hookLine}”
                    </p>
                  )}

                  {clip.reason && (
                    <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">
                      {clip.reason}
                    </p>
                  )}

                  {/* Subtle Secondary Row */}
                  <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
                    <button
                      type="button"
                      onClick={() => handleCopyCaption(clip)}
                      className="inline-flex items-center gap-1.5 text-slate-400 hover:text-white transition-colors"
                    >
                      {copiedId === clip.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-400">Descripción copiada</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>Copiar descripción</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEditorIds((prev) => ({
                          ...prev,
                          [clip.id]: !prev[clip.id],
                        }))
                      }
                      className="inline-flex items-center gap-1.5 text-slate-400 hover:text-amber-200 transition-colors"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>
                        {isEditorOpen
                          ? 'Ocultar ajustes'
                          : 'Ajustar corte, formato o calidad'}
                      </span>
                    </button>
                  </div>

                  {/* Optional Trimmer, Format & Quality Override */}
                  {isEditorOpen && (
                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3.5">
                      <div className="flex flex-wrap items-center gap-4 text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-400">Inicio</span>
                          <button
                            type="button"
                            onClick={() => adjustTime(clip, 'start', -1)}
                            aria-label="Restar 1 segundo al inicio"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0A0E13] text-slate-300 hover:text-white"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="w-12 text-center font-mono text-slate-200">
                            {formatTimecode(clip.startSeconds)}
                          </span>
                          <button
                            type="button"
                            onClick={() => adjustTime(clip, 'start', 1)}
                            aria-label="Sumar 1 segundo al inicio"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0A0E13] text-slate-300 hover:text-white"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-400">Fin</span>
                          <button
                            type="button"
                            onClick={() => adjustTime(clip, 'end', -1)}
                            aria-label="Restar 1 segundo al fin"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0A0E13] text-slate-300 hover:text-white"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="w-12 text-center font-mono text-slate-200">
                            {formatTimecode(clip.endSeconds)}
                          </span>
                          <button
                            type="button"
                            onClick={() => adjustTime(clip, 'end', 1)}
                            aria-label="Sumar 1 segundo al fin"
                            className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0A0E13] text-slate-300 hover:text-white"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center rounded-md border border-white/10 bg-[#0A0E13] p-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExportFormats((prev) => ({
                                ...prev,
                                [clip.id]: 'original',
                              }))
                            }
                            className={`rounded px-2.5 py-1 text-xs font-mono transition-colors ${
                              format === 'original'
                                ? 'bg-[#1C2531] text-white'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            16:9
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExportFormats((prev) => ({
                                ...prev,
                                [clip.id]: 'vertical',
                              }))
                            }
                            className={`rounded px-2.5 py-1 text-xs font-mono transition-colors ${
                              format === 'vertical'
                                ? 'bg-[#1C2531] text-white'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            9:16
                          </button>
                        </div>

                        <div className="flex items-center rounded-md border border-white/10 bg-[#0A0E13] p-0.5">
                          {QUALITY_LABELS.map((q) => (
                            <button
                              key={q.value}
                              type="button"
                              onClick={() =>
                                setExportQualities((prev) => ({
                                  ...prev,
                                  [clip.id]: q.value,
                                }))
                              }
                              className={`rounded px-2.5 py-1 text-xs font-mono transition-colors ${
                                quality === q.value
                                  ? 'bg-[#1C2531] text-emerald-300'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {q.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
