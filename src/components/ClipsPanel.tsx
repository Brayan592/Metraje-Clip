import React, { useState } from 'react';
import {
  Play,
  Download,
  Copy,
  Check,
  Minus,
  Plus,
  Loader2,
  Film,
} from 'lucide-react';
import type { AnalyzedClip, ClipFormat } from '../types/studio';
import { formatTimecode } from '../utils/format';

interface ClipsPanelProps {
  videoId: string;
  durationSeconds: number;
  clips: AnalyzedClip[];
  activeClipId: string | null;
  defaultFormat: ClipFormat;
  onPlayClip: (clip: AnalyzedClip) => void;
  onUpdateClipRange: (clipId: string, startSeconds: number, endSeconds: number) => void;
}

export const ClipsPanel: React.FC<ClipsPanelProps> = ({
  videoId,
  durationSeconds,
  clips,
  activeClipId,
  defaultFormat,
  onPlayClip,
  onUpdateClipRange,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('Todos');
  const [exportFormats, setExportFormats] = useState<Record<string, ClipFormat>>({});
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const categories = [
    'Todos',
    ...Array.from(new Set(clips.map((c) => c.category).filter(Boolean))),
  ];

  const visibleClips =
    selectedCategory === 'Todos'
      ? clips
      : clips.filter((c) => c.category === selectedCategory);

  const getClipFormat = (clipId: string): ClipFormat =>
    exportFormats[clipId] || defaultFormat;

  const handleExport = async (clip: AnalyzedClip) => {
    setExportingId(clip.id);
    setExportError(null);
    const format = getClipFormat(clip.id);

    try {
      const response = await fetch(`/api/videos/${videoId}/export-clip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startSeconds: clip.startSeconds,
          endSeconds: clip.endSeconds,
          format,
          title: clip.title,
        }),
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'No se pudo exportar el clip MP4.');
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName =
        clip.title.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_').slice(0, 48) || 'clip';
      a.download = `${safeName}_${format === 'vertical' ? '9x16' : '16x9'}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Error al generar la descarga.'
      );
    } finally {
      setExportingId(null);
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
      <div className="rounded-xl border border-white/[0.08] bg-[#11151D] p-10 text-center">
        <Film className="mx-auto h-8 w-8 text-slate-500" />
        <h3 className="mt-3 font-display text-base font-semibold text-white">
          Aún no hay clips en esta vista
        </h3>
        <p className="mt-1.5 mx-auto max-w-md text-sm text-slate-400">
          Ejecuta el análisis de video o marca inicio y fin directamente en el reproductor para guardar tus propios clips.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Category Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.06] bg-[#11151D] p-1">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedCategory === cat
                  ? 'bg-[#1D2534] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <span className="font-mono text-xs text-slate-400">
          {visibleClips.length} {visibleClips.length === 1 ? 'clip' : 'clips'}
        </span>
      </div>

      {exportError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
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
          const format = getClipFormat(clip.id);
          const isExporting = exportingId === clip.id;

          return (
            <div
              key={clip.id}
              className={`rounded-xl border transition-colors bg-[#11151D] ${
                isSelected ? 'border-blue-500/60' : 'border-white/[0.08]'
              }`}
            >
              <div className="flex flex-col gap-5 p-4 sm:flex-row sm:items-start">
                {/* Preview Frame */}
                <button
                  type="button"
                  onClick={() => onPlayClip(clip)}
                  className="group relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-[#090B0F] sm:w-52 border border-white/[0.06]"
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
                    <div className="flex h-full w-full items-center justify-center bg-[#141923] text-slate-500">
                      <Film className="h-6 w-6" />
                    </div>
                  )}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-950">
                      <Play className="h-4 w-4 fill-current" />
                    </span>
                  </div>
                </button>

                {/* Clip Content & Controls */}
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-start justify-between gap-2">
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
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onPlayClip(clip)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 bg-[#171C26] px-3 text-xs font-medium text-white transition-colors hover:bg-[#1E2533] whitespace-nowrap shrink-0"
                    >
                      <Play className="h-3 w-3" />
                      <span>Previsualizar</span>
                    </button>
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

                  {/* Precision Trimmer & Export Bar */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3.5">
                    {/* Start / End Nudges */}
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="text-slate-400">Inicio</span>
                        <button
                          type="button"
                          onClick={() => adjustTime(clip, 'start', -1)}
                          aria-label="Restar 1 segundo al inicio"
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0D1017] text-slate-300 hover:text-white"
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
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0D1017] text-slate-300 hover:text-white"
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
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0D1017] text-slate-300 hover:text-white"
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
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/10 bg-[#0D1017] text-slate-300 hover:text-white"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* Format + Copy + Export */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center rounded-md border border-white/10 bg-[#090B0F] p-0.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExportFormats((prev) => ({ ...prev, [clip.id]: 'original' }))
                          }
                          className={`rounded px-2 py-1 text-xs font-mono transition-colors ${
                            format === 'original'
                              ? 'bg-[#1D2534] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          16:9
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setExportFormats((prev) => ({ ...prev, [clip.id]: 'vertical' }))
                          }
                          className={`rounded px-2 py-1 text-xs font-mono transition-colors ${
                            format === 'vertical'
                              ? 'bg-[#1D2534] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          9:16
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleCopyCaption(clip)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 bg-[#151A24] px-2.5 text-xs font-medium text-slate-300 transition-colors hover:text-white whitespace-nowrap shrink-0"
                      >
                        {copiedId === clip.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Copiado</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Descripción</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleExport(clip)}
                        disabled={isExporting}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        {isExporting ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Exportando...</span>
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" />
                            <span>Descargar MP4</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
