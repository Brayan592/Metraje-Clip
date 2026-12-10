import React, { useRef, useState } from 'react';
import { Upload, Film, Scissors, Image as ImageIcon, AlertCircle } from 'lucide-react';
import type { AnalysisMode, AnalyzeRequest, ClipFormat } from '../types/studio';

interface VideoUploadZoneProps {
  onFileSelected: (file: File, options: AnalyzeRequest) => void;
  errorMessage?: string | null;
  initialOptions: AnalyzeRequest;
}

export const VideoUploadZone: React.FC<VideoUploadZoneProps> = ({
  onFileSelected,
  errorMessage,
  initialOptions,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [mode, setMode] = useState<AnalysisMode>(initialOptions.mode);
  const [clipFormat, setClipFormat] = useState<ClipFormat>(initialOptions.clipFormat);
  const [focusPrompt, setFocusPrompt] = useState(initialOptions.focusPrompt);
  const [clipCount, setClipCount] = useState(initialOptions.clipCount);
  const [thumbnailCount, setThumbnailCount] = useState(initialOptions.thumbnailCount);

  const buildOptions = (): AnalyzeRequest => ({
    mode,
    clipFormat,
    focusPrompt,
    clipCount,
    thumbnailCount,
  });

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    onFileSelected(file, buildOptions());
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-6 py-10">
      <div className="mb-10 max-w-2xl">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-white sm:text-4xl text-balance">
          Convierte videos largos en clips listos y miniaturas de alto impacto
        </h1>
        <p className="mt-3 text-base leading-relaxed text-slate-400">
          Sube grabaciones, pódcast, tutoriales o transmisiones de hasta 50 minutos. Analizamos audio e imagen completos para detectar los mejores segmentos y fotogramas clave.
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

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
        {/* Left: Dropzone */}
        <div className="lg:col-span-7 flex flex-col">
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
            className={`group flex flex-1 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-8 py-14 text-center transition-colors ${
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

            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-xl border border-white/10 bg-[#181E29] text-blue-400 transition-transform duration-150 group-hover:scale-105">
              <Upload className="h-6 w-6" />
            </div>

            <h2 className="font-display text-xl font-semibold text-white">
              Arrastra tu video aquí o haz clic para seleccionarlo
            </h2>
            <p className="mt-2 max-w-md text-sm text-slate-400">
              Procesamos el metraje original en alta definición para exportar clips MP4 y capturas limpias sin marcas de agua.
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-slate-400 font-mono">
              <span>MP4 · MOV · WebM · MKV</span>
              <span aria-hidden="true">·</span>
              <span>Hasta 50 minutos</span>
              <span aria-hidden="true">·</span>
              <span>Máx. 4.5 GB</span>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              className="mt-7 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 whitespace-nowrap shrink-0"
            >
              Seleccionar archivo de video
            </button>
          </div>
        </div>

        {/* Right: Analysis Preferences */}
        <div className="lg:col-span-5 rounded-xl border border-white/[0.08] bg-[#11151D] p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div>
              <h3 className="font-display text-base font-semibold text-white">
                Configuración de extracción
              </h3>
              <p className="mt-1 text-xs text-slate-400">
                Ajusta qué deseas obtener antes de subir el video. También podrás reanalizar después.
              </p>
            </div>

            {/* Extraction Mode */}
            <div>
              <label className="mb-2 block text-xs font-medium text-slate-300">
                Resultado deseado
              </label>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#090B0F] p-1 border border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setMode('both')}
                  className={`rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'both'
                      ? 'bg-[#1C2331] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Clips y portadas
                </button>
                <button
                  type="button"
                  onClick={() => setMode('clips')}
                  className={`rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'clips'
                      ? 'bg-[#1C2331] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Solo clips
                </button>
                <button
                  type="button"
                  onClick={() => setMode('thumbnails')}
                  className={`rounded-md px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'thumbnails'
                      ? 'bg-[#1C2331] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Solo miniaturas
                </button>
              </div>
            </div>

            {/* Clip Format */}
            {mode !== 'thumbnails' && (
              <div>
                <label className="mb-2 block text-xs font-medium text-slate-300">
                  Formato preferido para clips
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#090B0F] p-1 border border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => setClipFormat('original')}
                    className={`rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      clipFormat === 'original'
                        ? 'bg-[#1C2331] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Horizontal 16:9
                  </button>
                  <button
                    type="button"
                    onClick={() => setClipFormat('vertical')}
                    className={`rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      clipFormat === 'vertical'
                        ? 'bg-[#1C2331] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Vertical 9:16
                  </button>
                </div>
              </div>
            )}

            {/* Counts */}
            <div className="grid grid-cols-2 gap-4">
              {mode !== 'thumbnails' && (
                <div>
                  <label
                    htmlFor="clip-count"
                    className="mb-1.5 block text-xs font-medium text-slate-300"
                  >
                    Cantidad de clips
                  </label>
                  <select
                    id="clip-count"
                    value={clipCount}
                    onChange={(e) => setClipCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2 text-sm text-white font-mono focus:border-blue-500 focus:outline-none"
                  >
                    <option value={4}>4 clips</option>
                    <option value={6}>6 clips</option>
                    <option value={8}>8 clips</option>
                    <option value={10}>10 clips</option>
                    <option value={12}>12 clips</option>
                  </select>
                </div>
              )}

              {mode !== 'clips' && (
                <div>
                  <label
                    htmlFor="thumb-count"
                    className="mb-1.5 block text-xs font-medium text-slate-300"
                  >
                    Opciones de miniatura
                  </label>
                  <select
                    id="thumb-count"
                    value={thumbnailCount}
                    onChange={(e) => setThumbnailCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2 text-sm text-white font-mono focus:border-blue-500 focus:outline-none"
                  >
                    <option value={4}>4 miniaturas</option>
                    <option value={6}>6 miniaturas</option>
                    <option value={8}>8 miniaturas</option>
                    <option value={10}>10 miniaturas</option>
                  </select>
                </div>
              )}
            </div>

            {/* Focus prompt */}
            <div>
              <label
                htmlFor="focus-prompt"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Enfoque del análisis (opcional)
              </label>
              <textarea
                id="focus-prompt"
                rows={3}
                value={focusPrompt}
                onChange={(e) => setFocusPrompt(e.target.value)}
                placeholder="Ej. Busca debates intensos, explicaciones paso a paso, chistes o frases clave para Reels..."
                className="w-full resize-none rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="border-t border-white/[0.06] pt-4 text-xs text-slate-400 leading-relaxed">
            Para videos largos (30–50 min), optimizamos una copia ligera de análisis mientras conservamos el archivo original intacto para cortar clips y miniaturas en máxima calidad.
          </div>
        </div>
      </div>

      {/* Concise 3-column capabilities strip */}
      <div className="mt-10 grid grid-cols-1 gap-6 border-t border-white/[0.08] pt-8 md:grid-cols-3">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <Film className="h-4 w-4 text-blue-400" />
            <span>Metraje completo de hasta 50 min</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Subida por fragmentos resistente a cortes y análisis multimodal continuo de principio a fin, con capítulos cronológicos automáticos.
          </p>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <Scissors className="h-4 w-4 text-blue-400" />
            <span>Recorte preciso y exportación MP4</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Previsualiza cada clip en la línea de tiempo, ajusta inicio y fin segundo a segundo y descarga el archivo MP4 en 16:9 o 9:16 vertical.
          </p>
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-white">
            <ImageIcon className="h-4 w-4 text-blue-400" />
            <span>Estudio de miniaturas en alta resolución</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Extrae fotogramas nítidos, afina el instante exacto de la expresión y añade titulares listos para YouTube, Shorts o redes sociales.
          </p>
        </div>
      </div>
    </div>
  );
};
