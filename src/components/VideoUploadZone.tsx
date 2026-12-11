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
import type {
  AnalysisMode,
  AnalyzeRequest,
  ClipFormat,
  ExportQuality,
  ThumbnailStyle,
} from '../types/studio';

interface VideoUploadZoneProps {
  onFileSelected: (file: File, options: AnalyzeRequest) => void;
  errorMessage?: string | null;
  initialFormat: ClipFormat;
  initialMode?: AnalysisMode;
  initialClipCount?: number;
  initialClipDurationSeconds?: number;
  initialThumbnailCount?: number;
  initialQuality?: ExportQuality;
  initialThumbnailStyle?: ThumbnailStyle;
}

const DURATION_PRESETS = [15, 30, 45, 60];

const QUALITY_OPTIONS: Array<{ value: ExportQuality; label: string }> = [
  { value: 'original', label: 'Original (Máx.)' },
  { value: '1080p', label: '1080p Full HD' },
  { value: '720p', label: '720p Rápido' },
];

const STYLE_OPTIONS: Array<{ value: ThumbnailStyle; label: string }> = [
  { value: 'clean', label: 'Natural' },
  { value: 'editorial', label: 'Editorial' },
  { value: 'cinematic', label: 'Cine' },
  { value: 'festive', label: 'Navideño' },
  { value: 'vibrant', label: 'Vibrante' },
  { value: 'monochrome', label: 'B&N' },
];

export const VideoUploadZone: React.FC<VideoUploadZoneProps> = ({
  onFileSelected,
  errorMessage,
  initialFormat,
  initialMode = 'both',
  initialClipCount = 6,
  initialClipDurationSeconds = 30,
  initialThumbnailCount = 6,
  initialQuality = 'original',
  initialThumbnailStyle = 'clean',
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
  const [exportQuality, setExportQuality] =
    useState<ExportQuality>(initialQuality);
  const [thumbnailStyle, setThumbnailStyle] = useState<ThumbnailStyle>(
    initialThumbnailStyle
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
    clipQuality: exportQuality,
    thumbnailQuality: exportQuality,
    thumbnailStyle,
  });

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onFileSelected(files[0], buildAutomaticOptions());
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-6 py-10">
      <div className="mb-8 max-w-3xl">
        <div className="mb-2.5 flex items-center gap-2 font-mono text-xs uppercase tracking-[0.18em] text-amber-300/90">
          <span>Edición Navideña</span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span className="text-emerald-400/90">Máxima calidad sin pérdida</span>
        </div>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-white sm:text-4xl text-balance">
          Sube tu video y extrae clips MP4 o miniaturas en calidad original
        </h1>
        <p className="mt-3 text-base leading-relaxed text-slate-400">
          Elige la cantidad, duración, estilo visual y calidad exacta de exportación. Procesamos videos de hasta 50 minutos ultrarrápido sin sacrificar nitidez en tus clips ni collages.
        </p>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-200"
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
        className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-10 text-center transition-colors sm:px-8 ${
          isDragging
            ? 'border-amber-300 bg-amber-400/[0.07]'
            : 'border-amber-300/20 bg-[#0F141B] hover:border-amber-300/50 hover:bg-[#131922]'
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

        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-amber-300/25 bg-[#161D27] text-amber-300 transition-transform duration-150 group-hover:scale-105">
          <Upload className="h-5 w-5" />
        </div>

        <h2 className="font-display text-xl font-semibold text-white">
          Arrastra tu video aquí o selecciónalo para empezar
        </h2>
        <p className="mt-1.5 max-w-lg text-sm text-slate-400">
          Personaliza formato, calidad y estilo antes de subir, o ajusta cualquier parámetro luego en el estudio.
        </p>

        {/* Compact Mode, Format, Quality, Style & Quantity/Duration Switches */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-6 flex w-full max-w-3xl flex-col items-center gap-3.5"
        >
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <span className="text-xs text-slate-400">Qué deseas crear:</span>
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0A0E13] p-1">
              <button
                type="button"
                onClick={() => setMode('both')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'both'
                    ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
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
                    ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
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
                    ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Solo Miniaturas
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="text-xs text-slate-400">Formato:</span>
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0A0E13] p-1">
                <button
                  type="button"
                  onClick={() => setClipFormat('original')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    clipFormat === 'original'
                      ? 'bg-[#1C2531] text-white'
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
                      ? 'bg-[#1C2531] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Vertical 9:16
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="text-xs text-slate-400">Calidad:</span>
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0A0E13] p-1">
                {QUALITY_OPTIONS.map((q) => (
                  <button
                    key={q.value}
                    type="button"
                    onClick={() => setExportQuality(q.value)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      exportQuality === q.value
                        ? 'bg-[#1C2531] text-emerald-300 border border-emerald-400/25'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {mode !== 'clips' && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="text-xs text-slate-400">Estilo de miniaturas:</span>
              <div className="flex flex-wrap items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-[#0A0E13] p-1">
                {STYLE_OPTIONS.map((st) => (
                  <button
                    key={st.value}
                    type="button"
                    onClick={() => setThumbnailStyle(st.value)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      thumbnailStyle === st.value
                        ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Editable Counts & Clip Duration */}
          <div className="flex flex-wrap items-center justify-center gap-4 border-t border-white/[0.06] pt-3.5 w-full">
            {mode !== 'thumbnails' && (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-400 whitespace-nowrap">Clips:</span>
                  <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0A0E13] p-0.5">
                    <button
                      type="button"
                      onClick={() => setClipCount((c) => clampInt(c - 1, 1, 15))}
                      aria-label="Reducir cantidad de clips"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171E28] hover:text-white"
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
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171E28] hover:text-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span className="text-xs text-slate-400 whitespace-nowrap">
                    Duración clip:
                  </span>
                  <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-[#0A0E13] p-0.5">
                    {DURATION_PRESETS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setClipDurationSeconds(sec)}
                        className={`rounded-md px-2 py-1 text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                          clipDurationSeconds === sec
                            ? 'bg-[#1C2531] text-white'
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
                <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0A0E13] p-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setThumbnailCount((n) => clampInt(n - 1, 1, 12))
                    }
                    aria-label="Reducir cantidad de miniaturas"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171E28] hover:text-white"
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
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-[#171E28] hover:text-white"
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
          className="mt-7 inline-flex items-center gap-2 rounded-lg bg-red-700 px-6 py-2.5 text-sm font-medium text-white border border-red-500/35 transition-colors hover:bg-red-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300 whitespace-nowrap shrink-0"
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
            <Film className="h-4 w-4 text-amber-300" />
            <span>01. Subes tu grabación</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Acepta pódcast, directos, clases o vlogs de hasta 50 minutos con subida paralela ultrarrápida y acceso inmediato al estudio.
          </p>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <Scissors className="h-4 w-4 text-red-400" />
            <span>02. Eliges calidad y estilo</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Decide si exportar en calidad Original sin pérdida, 1080p o 720p, y aplica estilos visuales editorial, cine o navideño.
          </p>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <ImageIcon className="h-4 w-4 text-emerald-400" />
            <span>03. Listo para descargar</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Descarga clips MP4 individuales, únelos todos en 1 MP4 sin errores o exporta tus miniaturas y collages en PNG, JPG o MP4.
          </p>
        </div>
      </div>
    </div>
  );
};
