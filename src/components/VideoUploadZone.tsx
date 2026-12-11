import React, { useRef, useState } from 'react';
import {
  Upload,
  Film,
  Scissors,
  Image as ImageIcon,
  AlertCircle,
  Minus,
  Plus,
} from 'lucide-react';
import type { AnalysisMode, AnalyzeRequest, ClipFormat } from '../types/studio';

interface VideoUploadZoneProps {
  onFileSelected: (file: File, options: AnalyzeRequest) => void;
  errorMessage?: string | null;
  initialFormat: ClipFormat;
  initialMode?: AnalysisMode;
  initialClipCount?: number;
  initialClipDurationSeconds?: number;
  initialThumbnailCount?: number;
}

const DURATION_PRESETS = [15, 30, 45, 60];

export const VideoUploadZone: React.FC<VideoUploadZoneProps> = ({
  onFileSelected,
  errorMessage,
  initialFormat,
  initialMode = 'both',
  initialClipCount = 6,
  initialClipDurationSeconds = 30,
  initialThumbnailCount = 6,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [clipFormat, setClipFormat] = useState<ClipFormat>(initialFormat);
  const [mode, setMode] = useState<AnalysisMode>(initialMode);
  const [clipCount, setClipCount] = useState<number>(initialClipCount);
  const [clipDurationSeconds, setClipDurationSeconds] = useState<number>(
    initialClipDurationSeconds
  );
  const [thumbnailCount, setThumbnailCount] = useState<number>(
    initialThumbnailCount
  );

  const clampInt = (val: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(Number.isFinite(val) ? val : min)));

  const buildAutomaticOptions = (): AnalyzeRequest => ({
    mode,
    clipFormat,
    focusPrompt: '',
    clipCount: clampInt(clipCount, 1, 15),
    clipDurationSeconds: clampInt(clipDurationSeconds, 5, 180),
    thumbnailCount: clampInt(thumbnailCount, 1, 12),
  });

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onFileSelected(files[0], buildAutomaticOptions());
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      <div className="mb-8 max-w-2xl">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-white sm:text-4xl text-balance">
          Sube tu video y descarga clips o miniaturas listos en MP4
        </h1>
        <p className="mt-3 text-base leading-relaxed text-slate-400">
          Elige cuántos clips, de qué duración y cuántas miniaturas deseas extraer. Analizamos videos de hasta 50 minutos para descargar clips en MP4, unirlos en un solo video o crear collages en PNG o JPG.
        </p>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Single Dominant Automatic Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-8 py-10 text-center transition-colors ${
          isDragging
            ? 'border-blue-400 bg-blue-500/10'
            : 'border-white/15 bg-[#11151D] hover:border-blue-400/60 hover:bg-[#141923]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-matroska,video/*"
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-white/10 bg-[#181E29] text-blue-400 transition-transform duration-150 group-hover:scale-105">
          <Upload className="h-5 w-5" />
        </div>

        <h2 className="font-display text-xl font-semibold text-white">
          Arrastra tu video aquí o selecciónalo para empezar
        </h2>
        <p className="mt-1.5 max-w-lg text-sm text-slate-400">
          Ajusta cantidad y duración antes de subir o deja los valores recomendados.
        </p>

        {/* Compact Mode, Format & Quantity/Duration Switches */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-6 flex w-full max-w-2xl flex-col items-center gap-3.5"
        >
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <span className="text-xs text-slate-400">Qué deseas crear:</span>
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090B0F] p-1">
              <button
                type="button"
                onClick={() => setMode('both')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'both'
                    ? 'bg-[#1D2534] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Clips y Miniaturas
              </button>
              <button
                type="button"
                onClick={() => setMode('clips')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'clips'
                    ? 'bg-[#1D2534] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Solo Clips
              </button>
              <button
                type="button"
                onClick={() => setMode('thumbnails')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'thumbnails'
                    ? 'bg-[#1D2534] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Solo Miniaturas
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <span className="text-xs text-slate-400">
              {mode === 'thumbnails' ? 'Formato inicial:' : 'Formato de clips:'}
            </span>
            <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090B0F] p-1">
              <button
                type="button"
                onClick={() => setClipFormat('original')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  clipFormat === 'original'
                    ? 'bg-[#1D2534] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Horizontal 16:9
              </button>
              <button
                type="button"
                onClick={() => setClipFormat('vertical')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  clipFormat === 'vertical'
                    ? 'bg-[#1D2534] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Vertical 9:16 (Reels / Shorts)
              </button>
            </div>
          </div>

          {/* Editable Counts & Clip Duration */}
          <div className="flex flex-wrap items-center justify-center gap-4 border-t border-white/[0.06] pt-3.5 w-full">
            {mode !== 'thumbnails' && (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400 whitespace-nowrap">Clips:</span>
                  <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#090B0F] p-0.5">
                    <button
                      type="button"
                      onClick={() => setClipCount((c) => clampInt(c - 1, 1, 15))}
                      aria-label="Reducir cantidad de clips"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171C26] hover:text-white"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={15}
                      value={clipCount}
                      onChange={(e) =>
                        setClipCount(clampInt(Number(e.target.value), 1, 15))
                      }
                      aria-label="Cantidad de clips"
                      className="w-10 bg-transparent text-center font-mono text-xs text-white tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                    />
                    <button
                      type="button"
                      onClick={() => setClipCount((c) => clampInt(c + 1, 1, 15))}
                      aria-label="Aumentar cantidad de clips"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171C26] hover:text-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span className="text-xs text-slate-400 whitespace-nowrap">
                    Duración clip:
                  </span>
                  <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-[#090B0F] p-0.5">
                    {DURATION_PRESETS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setClipDurationSeconds(sec)}
                        className={`rounded-md px-2 py-1 text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                          clipDurationSeconds === sec
                            ? 'bg-[#1D2534] text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                    <div className="ml-1 flex items-center border-l border-white/10 pl-1.5 pr-1">
                      <input
                        type="number"
                        min={5}
                        max={180}
                        value={clipDurationSeconds}
                        onChange={(e) =>
                          setClipDurationSeconds(
                            clampInt(Number(e.target.value), 5, 180)
                          )
                        }
                        aria-label="Duración personalizada en segundos"
                        className="w-10 bg-transparent text-center font-mono text-xs text-white tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                      <span className="text-[11px] font-mono text-slate-500">s</span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {mode !== 'clips' && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 whitespace-nowrap">
                  Miniaturas:
                </span>
                <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#090B0F] p-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setThumbnailCount((n) => clampInt(n - 1, 1, 12))
                    }
                    aria-label="Reducir cantidad de miniaturas"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171C26] hover:text-white"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={thumbnailCount}
                    onChange={(e) =>
                      setThumbnailCount(clampInt(Number(e.target.value), 1, 12))
                    }
                    aria-label="Cantidad de miniaturas"
                    className="w-10 bg-transparent text-center font-mono text-xs text-white tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setThumbnailCount((n) => clampInt(n + 1, 1, 12))
                    }
                    aria-label="Aumentar cantidad de miniaturas"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171C26] hover:text-white"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            fileInputRef.current?.click();
          }}
          className="mt-7 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 whitespace-nowrap shrink-0"
        >
          Seleccionar video
        </button>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-slate-500 font-mono">
          <span>MP4 · MOV · WebM · MKV</span>
          <span aria-hidden="true">·</span>
          <span>Hasta 50 minutos</span>
          <span aria-hidden="true">·</span>
          <span>Máx. 4.5 GB</span>
        </div>
      </div>

      {/* Automatic 3-step explanation */}
      <div className="mt-10 grid grid-cols-1 gap-6 border-t border-white/[0.08] pt-8 md:grid-cols-3">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <Film className="h-4 w-4 text-blue-400" />
            <span>01. Subes tu grabación</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Acepta pódcast, directos, clases o vlogs de hasta 50 minutos con subida paralela ultrarrápida y reintento automático.
          </p>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <Scissors className="h-4 w-4 text-blue-400" />
            <span>02. Eliges qué generar</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Extrae solo clips MP4, solo miniaturas del video o ambos a la vez según lo que necesites en ese momento.
          </p>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <ImageIcon className="h-4 w-4 text-blue-400" />
            <span>03. Listo para descargar</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Descarga clips sueltos, únelos todos en un único MP4 o combina tus miniaturas en un collage en PNG o JPG.
          </p>
        </div>
      </div>
    </div>
  );
};
