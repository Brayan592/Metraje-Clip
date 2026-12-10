import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  RefreshCw,
  CheckCircle2,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  AnalyzeRequest,
  AnalyzedClip,
  AnalyzedThumbnail,
  JobStage,
  VideoMetadata,
} from './types/studio';
import {
  formatBytes,
  formatTimecode,
  readLocalVideoMetadata,
} from './utils/format';
import { VideoUploadZone } from './components/VideoUploadZone';
import { StudioPlayer } from './components/StudioPlayer';
import { ClipsPanel } from './components/ClipsPanel';
import { ThumbnailStudio } from './components/ThumbnailStudio';
import { ChaptersPanel } from './components/ChaptersPanel';

type WorkspaceTab = 'clips' | 'thumbnails' | 'chapters';

const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB chunks
const MAX_DURATION_SECONDS = 3005; // 50 min + small rounding margin

const DEFAULT_OPTIONS: AnalyzeRequest = {
  mode: 'both',
  clipFormat: 'original',
  focusPrompt: '',
  clipCount: 6,
  thumbnailCount: 6,
};

const STAGE_ORDER: Array<{ key: JobStage; label: string }> = [
  { key: 'uploading', label: 'Subiendo archivo' },
  { key: 'preparing', label: 'Preparando metraje' },
  { key: 'uploading_gemini', label: 'Enviando a análisis' },
  { key: 'processing_gemini', label: 'Procesando audio e imagen' },
  { key: 'analyzing', label: 'Detectando clips y portadas' },
];

export default function App() {
  const [videoMeta, setVideoMeta] = useState<VideoMetadata | null>(null);
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [uploadedBytes, setUploadedBytes] = useState<number>(0);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [analysisOptions, setAnalysisOptions] =
    useState<AnalyzeRequest>(DEFAULT_OPTIONS);
  const [showReanalyzeDrawer, setShowReanalyzeDrawer] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('clips');
  const [activeClip, setActiveClip] = useState<AnalyzedClip | null>(null);
  const [seekRequest, setSeekRequest] = useState<{
    time: number;
    autoplay?: boolean;
    nonce: number;
  } | null>(null);

  const [clips, setClips] = useState<AnalyzedClip[]>([]);
  const [thumbnails, setThumbnails] = useState<AnalyzedThumbnail[]>([]);

  const headerFileInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceSectionRef = useRef<HTMLDivElement | null>(null);
  const resultsSectionRef = useRef<HTMLDivElement | null>(null);

  // Clean up object URL on replacement/unmount
  useEffect(() => {
    return () => {
      if (localVideoUrl) {
        URL.revokeObjectURL(localVideoUrl);
      }
    };
  }, [localVideoUrl]);

  // Poll backend status while job is running
  useEffect(() => {
    if (!videoMeta) return;
    const isRunning =
      videoMeta.stage === 'preparing' ||
      videoMeta.stage === 'uploading_gemini' ||
      videoMeta.stage === 'processing_gemini' ||
      videoMeta.stage === 'analyzing';

    if (!isRunning) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/videos/${videoMeta.videoId}/status`);
        if (!res.ok) return;
        const latest = (await res.json()) as VideoMetadata;
        setVideoMeta(latest);

        if (latest.stage === 'completed' && latest.analysis) {
          setClips(latest.analysis.clips);
          setThumbnails(latest.analysis.thumbnails);
          if (latest.analysis.clips.length > 0) {
            setActiveClip(latest.analysis.clips[0]);
            setActiveTab('clips');
          } else if (latest.analysis.thumbnails.length > 0) {
            setActiveTab('thumbnails');
          }
        }
      } catch {
        // Ignore transient network hiccup while polling
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [videoMeta]);

  const startAnalysis = useCallback(
    async (videoId: string, options: AnalyzeRequest) => {
      setGlobalError(null);
      const res = await fetch(`/api/videos/${videoId}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
      });
      const data = (await res.json()) as VideoMetadata & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo iniciar el análisis.');
      }
      setVideoMeta(data);
    },
    []
  );

  const handleFileSelected = async (file: File, options: AnalyzeRequest) => {
    setGlobalError(null);
    setAnalysisOptions(options);
    setShowReanalyzeDrawer(false);

    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(file.name)) {
      setGlobalError('Por favor selecciona un archivo de video válido (MP4, MOV, WebM o MKV).');
      return;
    }

    const localMeta = await readLocalVideoMetadata(file);
    if (localMeta.durationSeconds > MAX_DURATION_SECONDS) {
      URL.revokeObjectURL(localMeta.objectUrl);
      setGlobalError(
        `El video dura ${formatTimecode(localMeta.durationSeconds)} y supera el límite máximo de 50 minutos.`
      );
      return;
    }

    if (localVideoUrl) {
      URL.revokeObjectURL(localVideoUrl);
    }
    setLocalVideoUrl(localMeta.objectUrl);
    setClips([]);
    setThumbnails([]);
    setActiveClip(null);
    setUploadPercent(0);
    setUploadedBytes(0);

    try {
      const initRes = await fetch('/api/videos/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type || 'video/mp4',
          sizeBytes: file.size,
          durationSeconds: localMeta.durationSeconds,
          width: localMeta.width,
          height: localMeta.height,
        }),
      });
      const initData = (await initRes.json()) as {
        videoId?: string;
        error?: string;
      };
      if (!initRes.ok || !initData.videoId) {
        throw new Error(initData.error || 'No se pudo iniciar la subida.');
      }

      const videoId = initData.videoId;
      setVideoMeta({
        videoId,
        filename: file.name,
        mimeType: file.type || 'video/mp4',
        sizeBytes: file.size,
        durationSeconds: localMeta.durationSeconds,
        width: localMeta.width,
        height: localMeta.height,
        stage: 'uploading',
        stageMessage: 'Subiendo video al estudio...',
        createdAt: Date.now(),
      });

      let offset = 0;
      while (offset < file.size) {
        const end = Math.min(offset + CHUNK_SIZE_BYTES, file.size);
        const chunk = file.slice(offset, end);

        const chunkRes = await fetch(`/api/videos/${videoId}/upload/chunk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunk,
        });

        if (!chunkRes.ok) {
          const errJson = (await chunkRes.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(errJson.error || 'Error durante la transferencia del archivo.');
        }

        offset = end;
        setUploadedBytes(offset);
        setUploadPercent(Math.round((offset / Math.max(file.size, 1)) * 100));
      }

      const completeRes = await fetch(`/api/videos/${videoId}/upload/complete`, {
        method: 'POST',
      });
      const completedMeta = (await completeRes.json()) as VideoMetadata & {
        error?: string;
      };
      if (!completeRes.ok) {
        throw new Error(completedMeta.error || 'El video no pasó la validación.');
      }

      setVideoMeta(completedMeta);
      await startAnalysis(videoId, options);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Error inesperado al subir el video.';
      setGlobalError(msg);
      setVideoMeta((prev) =>
        prev
          ? {
              ...prev,
              stage: 'error',
              stageMessage: 'Subida interrumpida.',
              error: msg,
            }
          : null
      );
    }
  };

  const handleResetStudio = () => {
    if (localVideoUrl) {
      URL.revokeObjectURL(localVideoUrl);
    }
    setLocalVideoUrl(null);
    setVideoMeta(null);
    setClips([]);
    setThumbnails([]);
    setActiveClip(null);
    setGlobalError(null);
    setUploadPercent(0);
    setUploadedBytes(0);
    setShowReanalyzeDrawer(false);
  };

  const handleNavClick = (section: 'studio' | WorkspaceTab) => {
    if (section === 'studio') {
      workspaceSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    setActiveTab(section);
    resultsSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handlePlayClip = (clip: AnalyzedClip) => {
    setActiveClip(clip);
    setSeekRequest({
      time: clip.startSeconds,
      autoplay: true,
      nonce: Date.now(),
    });
  };

  const handleSeekTo = (seconds: number) => {
    setActiveClip(null);
    setSeekRequest({
      time: seconds,
      autoplay: true,
      nonce: Date.now(),
    });
  };

  const handleUpdateClipRange = (
    clipId: string,
    startSeconds: number,
    endSeconds: number
  ) => {
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId ? { ...c, startSeconds, endSeconds } : c
      )
    );
    if (activeClip?.id === clipId) {
      setActiveClip((prev) =>
        prev ? { ...prev, startSeconds, endSeconds } : null
      );
    }
  };

  const handleCreateManualClip = (startSeconds: number, endSeconds: number) => {
    const newClip: AnalyzedClip = {
      id: `manual-${Date.now()}`,
      title: `Clip manual (${formatTimecode(startSeconds)})`,
      startSeconds,
      endSeconds,
      category: 'Manual',
      reason: 'Segmento seleccionado manualmente desde el reproductor.',
      hookLine: '',
      suggestedCaption: '',
    };
    setClips((prev) => [newClip, ...prev]);
    setActiveClip(newClip);
    setActiveTab('clips');
  };

  const handleCaptureThumbnailAt = (timestampSeconds: number) => {
    const newThumb: AnalyzedThumbnail = {
      id: `manual-thumb-${Date.now()}`,
      timestampSeconds,
      titleHook: 'Momento destacado',
      visualDescription: `Captura en ${formatTimecode(timestampSeconds)}`,
      whyItWorks: 'Fotograma capturado manualmente desde la línea de tiempo.',
      suggestedAccentColor: '#F59E0B',
    };
    setThumbnails((prev) => [newThumb, ...prev]);
    setActiveTab('thumbnails');
  };

  const handleUpdateThumbnailTimestamp = (
    thumbId: string,
    newTimestamp: number
  ) => {
    setThumbnails((prev) =>
      prev.map((t) =>
        t.id === thumbId ? { ...t, timestampSeconds: newTimestamp } : t
      )
    );
  };

  const isProcessing =
    videoMeta &&
    ['uploading', 'preparing', 'uploading_gemini', 'processing_gemini', 'analyzing'].includes(
      videoMeta.stage
    );

  const currentStageIndex = videoMeta
    ? STAGE_ORDER.findIndex((s) => s.key === videoMeta.stage)
    : -1;

  return (
    <div className="min-h-screen bg-[#090B0F] text-slate-100 flex flex-col">
      {/* Hidden global file input for Top Bar action */}
      <input
        ref={headerFileInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,video/x-matroska,video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFileSelected(f, analysisOptions);
          e.target.value = '';
        }}
      />

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#090B0F]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-4">
          {/* Zone 1: Brand Wordmark */}
          <a
            href="#estudio"
            onClick={(e) => {
              e.preventDefault();
              handleNavClick('studio');
            }}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Metraje
          </a>

          {/* Zone 2: 4 Single-line Nav Links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <button
              type="button"
              onClick={() => handleNavClick('studio')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Estudio
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('clips')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Clips
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('thumbnails')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Miniaturas
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('chapters')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Capítulos
            </button>
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => {
                if (videoMeta) {
                  handleResetStudio();
                } else {
                  headerFileInputRef.current?.click();
                }
              }}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0"
            >
              {videoMeta ? 'Nuevo video' : 'Subir video'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1" ref={workspaceSectionRef}>
        {!videoMeta ? (
          <VideoUploadZone
            onFileSelected={handleFileSelected}
            errorMessage={globalError}
            initialOptions={analysisOptions}
          />
        ) : (
          <div className="mx-auto max-w-7xl px-6 py-8 space-y-8">
            {/* Project Context Header */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
              <div className="min-w-0">
                <h1 className="font-display text-xl font-semibold text-white truncate">
                  {videoMeta.filename}
                </h1>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono text-slate-400">
                  <span>Duración {formatTimecode(videoMeta.durationSeconds)}</span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    {videoMeta.width}×{videoMeta.height}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>{formatBytes(videoMeta.sizeBytes)}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowReanalyzeDrawer((v) => !v)}
                  disabled={Boolean(isProcessing)}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-[#11151D] px-3.5 text-xs font-medium text-slate-200 transition-colors hover:bg-[#181E29] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Reanalizar con otro enfoque</span>
                </button>
              </div>
            </div>

            {/* Optional Re-analyze Config Panel */}
            {showReanalyzeDrawer && (
              <div className="rounded-xl border border-white/[0.08] bg-[#11151D] p-5">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-12 md:items-end">
                  <div className="md:col-span-5">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Nuevo enfoque de búsqueda
                    </label>
                    <input
                      type="text"
                      value={analysisOptions.focusPrompt}
                      onChange={(e) =>
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          focusPrompt: e.target.value,
                        }))
                      }
                      placeholder="Ej. Encuentra momentos técnicos o historias personales..."
                      className="w-full rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Clips
                    </label>
                    <select
                      value={analysisOptions.clipCount}
                      onChange={(e) =>
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          clipCount: Number(e.target.value),
                        }))
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2 text-sm text-white font-mono focus:border-blue-500 focus:outline-none"
                    >
                      <option value={4}>4</option>
                      <option value={6}>6</option>
                      <option value={8}>8</option>
                      <option value={10}>10</option>
                      <option value={12}>12</option>
                    </select>
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Miniaturas
                    </label>
                    <select
                      value={analysisOptions.thumbnailCount}
                      onChange={(e) =>
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          thumbnailCount: Number(e.target.value),
                        }))
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#090B0F] px-3 py-2 text-sm text-white font-mono focus:border-blue-500 focus:outline-none"
                    >
                      <option value={4}>4</option>
                      <option value={6}>6</option>
                      <option value={8}>8</option>
                      <option value={10}>10</option>
                    </select>
                  </div>
                  <div className="md:col-span-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowReanalyzeDrawer(false);
                        void startAnalysis(videoMeta.videoId, analysisOptions);
                      }}
                      className="flex-1 inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-500 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Ejecutar análisis</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Live Pipeline Status Banner (when uploading or analyzing) */}
            {isProcessing && (
              <div className="rounded-xl border border-blue-500/30 bg-[#11151D] p-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Loader2 className="h-5 w-5 animate-spin text-blue-400 shrink-0" />
                    <div>
                      <div className="text-sm font-medium text-white">
                        {videoMeta.stageMessage}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400">
                        {videoMeta.stage === 'uploading'
                          ? `${formatBytes(uploadedBytes)} de ${formatBytes(videoMeta.sizeBytes)} (${uploadPercent}%)`
                          : 'Puedes reproducir el video y capturar fotogramas mientras analizamos todo el metraje.'}
                      </div>
                    </div>
                  </div>
                </div>

                {videoMeta.stage === 'uploading' && (
                  <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[#1C2331]">
                    <div
                      style={{ width: `${uploadPercent}%` }}
                      className="h-full bg-blue-500 transition-all duration-150"
                    />
                  </div>
                )}

                <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {STAGE_ORDER.map((st, idx) => {
                    const done = currentStageIndex > idx;
                    const active = currentStageIndex === idx;
                    return (
                      <div
                        key={st.key}
                        className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs ${
                          active
                            ? 'bg-blue-500/15 text-blue-200 font-medium'
                            : done
                            ? 'text-emerald-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {done ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <span className="font-mono text-[11px]">{idx + 1}.</span>
                        )}
                        <span className="truncate">{st.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Error State */}
            {(videoMeta.stage === 'error' || globalError) && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200"
              >
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <span>{videoMeta.error || globalError}</span>
                </div>
                {videoMeta.stage === 'error' && (
                  <button
                    type="button"
                    onClick={() => startAnalysis(videoMeta.videoId, analysisOptions)}
                    className="rounded-lg border border-red-400/30 bg-red-500/20 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500/30 whitespace-nowrap shrink-0"
                  >
                    Reintentar análisis
                  </button>
                )}
              </div>
            )}

            {/* Studio Video Player */}
            <StudioPlayer
              videoUrl={localVideoUrl}
              videoId={videoMeta.videoId}
              durationSeconds={videoMeta.durationSeconds}
              clips={clips}
              thumbnails={thumbnails}
              activeClip={activeClip}
              seekRequest={seekRequest}
              onSelectClip={handlePlayClip}
              onCaptureThumbnailAt={handleCaptureThumbnailAt}
              onCreateManualClip={handleCreateManualClip}
            />

            {/* Results Tabs */}
            <div ref={resultsSectionRef} className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-3">
                <div className="flex items-center gap-1 rounded-lg bg-[#11151D] p-1 border border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => setActiveTab('clips')}
                    className={`rounded-md px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === 'clips'
                        ? 'bg-[#1D2534] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Clips ({clips.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('thumbnails')}
                    className={`rounded-md px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === 'thumbnails'
                        ? 'bg-[#1D2534] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Miniaturas ({thumbnails.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('chapters')}
                    className={`rounded-md px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === 'chapters'
                        ? 'bg-[#1D2534] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Capítulos y resumen
                  </button>
                </div>

                {videoMeta.stage === 'completed' && (
                  <span className="text-xs text-slate-400">
                    Análisis completado sobre {formatTimecode(videoMeta.durationSeconds)} de video
                  </span>
                )}
              </div>

              {activeTab === 'clips' && (
                <ClipsPanel
                  videoId={videoMeta.videoId}
                  durationSeconds={videoMeta.durationSeconds}
                  clips={clips}
                  activeClipId={activeClip?.id || null}
                  defaultFormat={analysisOptions.clipFormat}
                  onPlayClip={handlePlayClip}
                  onUpdateClipRange={handleUpdateClipRange}
                />
              )}

              {activeTab === 'thumbnails' && (
                <ThumbnailStudio
                  videoId={videoMeta.videoId}
                  durationSeconds={videoMeta.durationSeconds}
                  thumbnails={thumbnails}
                  onSeekTo={handleSeekTo}
                  onUpdateThumbnailTimestamp={handleUpdateThumbnailTimestamp}
                />
              )}

              {activeTab === 'chapters' && (
                <ChaptersPanel
                  summary={
                    videoMeta.analysis?.summary ||
                    'El resumen y los capítulos aparecerán aquí al terminar el análisis.'
                  }
                  topics={videoMeta.analysis?.topics || []}
                  chapters={videoMeta.analysis?.chapters || []}
                  onSeekTo={handleSeekTo}
                />
              )}
            </div>
          </div>
        )}
      </main>

      {/* Quiet Studio Footer */}
      <footer className="border-t border-white/[0.06] py-6 text-center text-xs text-slate-500">
        Metraje · Extracción de clips MP4 y miniaturas hasta 50 minutos
      </footer>
    </div>
  );
}
