import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  RefreshCw,
  CheckCircle2,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  AnalysisMode,
  AnalyzeRequest,
  AnalyzedClip,
  AnalyzedThumbnail,
  ExportQuality,
  JobStage,
  ThumbnailStyle,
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
const UPLOAD_CONCURRENCY = 8; // 8 parallel streams for faster uploads
const MAX_DURATION_SECONDS = 3005; // 50 min + small rounding margin

const DEFAULT_OPTIONS: AnalyzeRequest = {
  mode: 'both',
  clipFormat: 'original',
  focusPrompt: '',
  clipCount: 6,
  clipDurationSeconds: 30,
  thumbnailCount: 6,
  clipQuality: 'original',
  thumbnailQuality: 'original',
  thumbnailStyle: 'clean',
};

const STAGE_ORDER: Array<{ key: JobStage; label: string }> = [
  { key: 'uploading', label: 'Subiendo video' },
  { key: 'preparing', label: 'Preparando metraje' },
  { key: 'processing_gemini', label: 'Procesando audio e imagen' },
  { key: 'analyzing', label: 'Eligiendo momentos' },
  { key: 'rendering_clips', label: 'Extrayendo vistas previas' },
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

  useEffect(() => {
    return () => {
      if (localVideoUrl) {
        URL.revokeObjectURL(localVideoUrl);
      }
    };
  }, [localVideoUrl]);

  // Poll backend status rapidly while automatic pipeline is running
  useEffect(() => {
    if (!videoMeta) return;
    const isRunning = [
      'preparing',
      'uploading_gemini',
      'processing_gemini',
      'analyzing',
      'rendering_clips',
    ].includes(videoMeta.stage);

    if (!isRunning) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/videos/${videoMeta.videoId}/status`);
        if (!res.ok) return;
        const latest = (await res.json()) as VideoMetadata;
        setVideoMeta(latest);

        if (latest.analysis) {
          setClips((prev) => {
            const manual = prev.filter((c) => c.id.startsWith('manual-'));
            return [...manual, ...latest.analysis!.clips];
          });
          setThumbnails((prev) => {
            const manual = prev.filter((t) => t.id.startsWith('manual-thumb-'));
            return [...manual, ...latest.analysis!.thumbnails];
          });
        }

        if (latest.stage === 'completed' && latest.analysis) {
          if (latest.analysis.clips.length > 0 && !activeClip) {
            setActiveClip(latest.analysis.clips[0]);
          } else if (
            latest.analysis.clips.length === 0 &&
            latest.analysis.thumbnails.length > 0
          ) {
            setActiveTab('thumbnails');
          }
        }
      } catch {
        // Ignore transient polling blip
      }
    }, 350);

    return () => window.clearInterval(timer);
  }, [videoMeta, activeClip]);

  // Quiet background sync while MP4 clips finish pre-rendering in background
  const hasPendingBackgroundClips =
    videoMeta?.stage === 'completed' &&
    clips.some((c) => !c.ready && !c.id.startsWith('manual-'));

  useEffect(() => {
    if (!videoMeta || !hasPendingBackgroundClips) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/videos/${videoMeta.videoId}/status`);
        if (!res.ok) return;
        const latest = (await res.json()) as VideoMetadata;
        setVideoMeta(latest);

        if (latest.analysis) {
          setClips((prev) => {
            const manual = prev.filter((c) => c.id.startsWith('manual-'));
            const prevById = new Map(prev.map((c) => [c.id, c]));
            const merged = latest.analysis!.clips.map((serverClip) => {
              const localClip = prevById.get(serverClip.id);
              return localClip
                ? {
                    ...serverClip,
                    startSeconds: localClip.startSeconds,
                    endSeconds: localClip.endSeconds,
                  }
                : serverClip;
            });
            return [...manual, ...merged];
          });
        }
      } catch {
        // Ignore transient polling blip
      }
    }, 1200);

    return () => window.clearInterval(timer);
  }, [videoMeta?.videoId, hasPendingBackgroundClips]);

  const startAnalysis = useCallback(
    async (videoId: string, options: AnalyzeRequest) => {
      setGlobalError(null);
      if (options.mode === 'thumbnails') {
        setActiveTab('thumbnails');
      } else {
        setActiveTab('clips');
      }
      const res = await fetch(`/api/videos/${videoId}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
      });
      const data = (await res.json()) as VideoMetadata & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo iniciar el procesamiento.');
      }
      setVideoMeta(data);
    },
    []
  );

  const handleFileSelected = async (file: File, options: AnalyzeRequest) => {
    setGlobalError(null);
    setAnalysisOptions(options);
    setShowReanalyzeDrawer(false);

    if (
      !file.type.startsWith('video/') &&
      !/\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(file.name)
    ) {
      setGlobalError(
        'Por favor selecciona un archivo de video válido (MP4, MOV, WebM o MKV).'
      );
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
        stageMessage: 'Subiendo video en paralelo...',
        createdAt: Date.now(),
      });

      const chunkRanges: Array<{ start: number; end: number }> = [];
      for (let pos = 0; pos < file.size; pos += CHUNK_SIZE_BYTES) {
        chunkRanges.push({
          start: pos,
          end: Math.min(pos + CHUNK_SIZE_BYTES, file.size),
        });
      }

      let cursor = 0;
      let totalTransferred = 0;

      const workers = Array.from(
        { length: Math.min(UPLOAD_CONCURRENCY, Math.max(1, chunkRanges.length)) },
        async () => {
          while (cursor < chunkRanges.length) {
            const range = chunkRanges[cursor++];
            const chunk = file.slice(range.start, range.end);

            let chunkOk = false;
            let lastErrMsg = 'Error durante la transferencia del archivo.';
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const chunkRes = await fetch(`/api/videos/${videoId}/upload/chunk`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/octet-stream',
                    'x-chunk-offset': String(range.start),
                  },
                  body: chunk,
                });

                if (chunkRes.ok) {
                  chunkOk = true;
                  break;
                }
                const errJson = (await chunkRes.json().catch(() => ({}))) as {
                  error?: string;
                };
                lastErrMsg = errJson.error || lastErrMsg;
              } catch (netErr) {
                lastErrMsg =
                  netErr instanceof Error ? netErr.message : lastErrMsg;
              }
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }

            if (!chunkOk) {
              throw new Error(lastErrMsg);
            }

            totalTransferred += range.end - range.start;
            setUploadedBytes(totalTransferred);
            setUploadPercent(
              Math.min(100, Math.round((totalTransferred / Math.max(file.size, 1)) * 100))
            );
          }
        }
      );

      await Promise.all(workers);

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
        err instanceof Error
          ? err.message
          : 'Error inesperado al subir el video.';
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
      label: `Captura manual (${formatTimecode(timestampSeconds)})`,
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
    [
      'uploading',
      'preparing',
      'uploading_gemini',
      'processing_gemini',
      'analyzing',
      'rendering_clips',
    ].includes(videoMeta.stage);

  const normalizedStageForBar =
    videoMeta?.stage === 'uploading_gemini'
      ? 'preparing'
      : videoMeta?.stage;

  const currentStageIndex = normalizedStageForBar
    ? STAGE_ORDER.findIndex((s) => s.key === normalizedStageForBar)
    : -1;

  return (
    <div className="relative min-h-screen bg-[#080B0E] text-slate-100 flex flex-col overflow-x-hidden">
      {/* Warm seasonal atmospheric backdrop & subtle snowfall */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(ellipse_at_top,_rgba(185,28,28,0.12),transparent_55%),radial-gradient(ellipse_at_82%_0%,_rgba(212,175,55,0.08),transparent_42%),radial-gradient(ellipse_at_15%_100%,_rgba(21,128,61,0.06),transparent_45%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <span className="metraje-flake metraje-flake-1" />
        <span className="metraje-flake metraje-flake-2" />
        <span className="metraje-flake metraje-flake-3" />
        <span className="metraje-flake metraje-flake-4" />
        <span className="metraje-flake metraje-flake-5" />
        <span className="metraje-flake metraje-flake-6" />
        <span className="metraje-flake metraje-flake-7" />
        <span className="metraje-flake metraje-flake-8" />
        <span className="metraje-flake metraje-flake-9" />
        <span className="metraje-flake metraje-flake-10" />
        <span className="metraje-flake metraje-flake-11" />
        <span className="metraje-flake metraje-flake-12" />
      </div>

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

      {/* Top Bar Contract (3 zones) */}
      <header className="sticky top-0 z-30 border-b border-amber-300/15 bg-[#080B0E]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-4">
          <a
            href="#estudio"
            onClick={(e) => {
              e.preventDefault();
              handleNavClick('studio');
            }}
            className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="text-amber-300 shrink-0"
            >
              <path
                d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"
                fill="currentColor"
              />
            </svg>
            <span>Metraje</span>
            <span className="hidden sm:inline font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-amber-300/80 border-l border-white/15 pl-2.5">
              Navidad
            </span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <button
              type="button"
              onClick={() => handleNavClick('studio')}
              className="hover:text-amber-200 transition-colors whitespace-nowrap shrink-0"
            >
              Estudio
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('clips')}
              className="hover:text-amber-200 transition-colors whitespace-nowrap shrink-0"
            >
              Clips
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('thumbnails')}
              className="hover:text-amber-200 transition-colors whitespace-nowrap shrink-0"
            >
              Capturas
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('chapters')}
              className="hover:text-amber-200 transition-colors whitespace-nowrap shrink-0"
            >
              Capítulos
            </button>
          </nav>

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
              className="rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-red-600 border border-red-500/30 whitespace-nowrap shrink-0"
            >
              {videoMeta ? 'Nuevo video' : 'Subir video'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1" ref={workspaceSectionRef}>
        {!videoMeta ? (
          <VideoUploadZone
            onFileSelected={handleFileSelected}
            errorMessage={globalError}
            initialFormat={analysisOptions.clipFormat}
            initialMode={analysisOptions.mode}
            initialClipCount={analysisOptions.clipCount}
            initialClipDurationSeconds={analysisOptions.clipDurationSeconds}
            initialThumbnailCount={analysisOptions.thumbnailCount}
            initialQuality={analysisOptions.clipQuality}
            initialThumbnailStyle={analysisOptions.thumbnailStyle}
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
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-amber-300/20 bg-[#0F141B] px-3.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-300/40 hover:bg-[#161D27] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-amber-300" />
                  <span>Regenerar con otro enfoque</span>
                </button>
              </div>
            </div>

            {/* Optional Re-analyze Config Panel */}
            {showReanalyzeDrawer && (
              <div className="rounded-xl border border-amber-300/20 bg-[#0F141B] p-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
                  <div className="lg:col-span-3">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Enfoque de búsqueda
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
                      placeholder="Ej. Momentos graciosos, claves..."
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Qué generar
                    </label>
                    <select
                      value={analysisOptions.mode}
                      onChange={(e) =>
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          mode: e.target.value as AnalysisMode,
                        }))
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white focus:border-amber-400/60 focus:outline-none"
                    >
                      <option value="both">Ambas</option>
                      <option value="clips">Solo Clips</option>
                      <option value="thumbnails">Solo Miniaturas</option>
                    </select>
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Formato
                    </label>
                    <select
                      value={analysisOptions.clipFormat}
                      onChange={(e) =>
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          clipFormat: e.target.value as 'original' | 'vertical',
                        }))
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white focus:border-amber-400/60 focus:outline-none"
                    >
                      <option value="original">16:9 Horizontal</option>
                      <option value="vertical">9:16 Vertical</option>
                    </select>
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Calidad
                    </label>
                    <select
                      value={analysisOptions.clipQuality}
                      onChange={(e) => {
                        const q = e.target.value as ExportQuality;
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          clipQuality: q,
                          thumbnailQuality: q,
                        }));
                      }}
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white focus:border-amber-400/60 focus:outline-none"
                    >
                      <option value="original">Original (Máx.)</option>
                      <option value="1080p">1080p Full HD</option>
                      <option value="720p">720p Rápido</option>
                    </select>
                  </div>
                  <div className="lg:col-span-3">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Estilo de miniaturas
                    </label>
                    <select
                      value={analysisOptions.thumbnailStyle}
                      onChange={(e) =>
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          thumbnailStyle: e.target.value as ThumbnailStyle,
                        }))
                      }
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white focus:border-amber-400/60 focus:outline-none"
                    >
                      <option value="clean">Natural (Sin filtro)</option>
                      <option value="editorial">Editorial nítido</option>
                      <option value="cinematic">Cine cálido</option>
                      <option value="festive">Navideño dorado</option>
                      <option value="vibrant">Vibrante saturado</option>
                      <option value="monochrome">Blanco y negro</option>
                    </select>
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Clips
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={15}
                      disabled={analysisOptions.mode === 'thumbnails'}
                      value={analysisOptions.clipCount}
                      onChange={(e) => {
                        const val = Math.min(
                          15,
                          Math.max(1, Math.round(Number(e.target.value) || 1))
                        );
                        setAnalysisOptions((prev) => ({ ...prev, clipCount: val }));
                      }}
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white font-mono tabular-nums disabled:opacity-40 focus:border-amber-400/60 focus:outline-none"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300 whitespace-nowrap">
                      Duración clip (s)
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={180}
                      disabled={analysisOptions.mode === 'thumbnails'}
                      value={analysisOptions.clipDurationSeconds}
                      onChange={(e) => {
                        const val = Math.min(
                          180,
                          Math.max(5, Math.round(Number(e.target.value) || 30))
                        );
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          clipDurationSeconds: val,
                        }));
                      }}
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white font-mono tabular-nums disabled:opacity-40 focus:border-amber-400/60 focus:outline-none"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1.5 block text-xs font-medium text-slate-300 whitespace-nowrap">
                      Miniaturas
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      disabled={analysisOptions.mode === 'clips'}
                      value={analysisOptions.thumbnailCount}
                      onChange={(e) => {
                        const val = Math.min(
                          12,
                          Math.max(1, Math.round(Number(e.target.value) || 1))
                        );
                        setAnalysisOptions((prev) => ({
                          ...prev,
                          thumbnailCount: val,
                        }));
                      }}
                      className="w-full rounded-lg border border-white/10 bg-[#0A0E13] px-3 py-2 text-sm text-white font-mono tabular-nums disabled:opacity-40 focus:border-amber-400/60 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-6 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setShowReanalyzeDrawer(false);
                        void startAnalysis(videoMeta.videoId, analysisOptions);
                      }}
                      className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-red-700 px-6 text-xs font-medium text-white transition-colors hover:bg-red-600 border border-red-500/30 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Regenerar ahora</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Automatic Pipeline Status Banner */}
            {isProcessing && (
              <div className="rounded-xl border border-amber-300/25 bg-[#0F141B] p-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Loader2 className="h-5 w-5 animate-spin text-amber-300 shrink-0" />
                    <div>
                      <div className="text-sm font-medium text-white">
                        {videoMeta.stageMessage}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400">
                        {videoMeta.stage === 'uploading'
                          ? `${formatBytes(uploadedBytes)} de ${formatBytes(videoMeta.sizeBytes)} (${uploadPercent}%)`
                          : 'Modo ultrarrápido activo: entrarás al estudio sin perder calidad original.'}
                      </div>
                    </div>
                  </div>
                </div>

                {videoMeta.stage === 'uploading' && (
                  <div className="mt-4 h-1.5 w-full overflow-hidden rounded-md bg-[#1A212B]">
                    <div
                      style={{ width: `${uploadPercent}%` }}
                      className="h-full bg-gradient-to-r from-red-600 to-amber-300 transition-all duration-150"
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
                            ? 'bg-red-600/15 text-amber-200 font-medium border border-red-500/25'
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

            {/* Ready Banner */}
            {videoMeta.stage === 'completed' && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-5 py-3.5">
                <div className="flex items-center gap-2.5 text-sm text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>
                    {clips.length > 0 && thumbnails.length > 0
                      ? `Listo: extrajimos ${clips.length} clips MP4 y ${thumbnails.length} miniaturas en máxima calidad.`
                      : clips.length > 0
                      ? `Listo: extrajimos ${clips.length} clips listos para descargar o unir en 1 MP4.`
                      : `Listo: extrajimos ${thumbnails.length} miniaturas listas en PNG, JPG, MP4 o collage.`}
                  </span>
                </div>
                <span className="font-mono text-xs text-amber-200/80">
                  {hasPendingBackgroundClips
                    ? 'Preparando MP4 en segundo plano...'
                    : 'Calidad sin pérdida lista'}
                </span>
              </div>
            )}

            {/* Error State */}
            {(videoMeta.stage === 'error' || globalError) && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-sm text-red-200"
              >
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <span>{videoMeta.error || globalError}</span>
                </div>
                {videoMeta.stage === 'error' && (
                  <button
                    type="button"
                    onClick={() => startAnalysis(videoMeta.videoId, analysisOptions)}
                    className="rounded-lg border border-red-400/35 bg-red-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-600 whitespace-nowrap shrink-0"
                  >
                    Reintentar
                  </button>
                )}
              </div>
            )}

            {/* Results Tabs */}
            <div ref={resultsSectionRef} className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-3">
                <div className="flex items-center gap-1 rounded-lg bg-[#0F141B] p-1 border border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => setActiveTab('clips')}
                    className={`rounded-md px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === 'clips'
                        ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Clips MP4 ({clips.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('thumbnails')}
                    className={`rounded-md px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === 'thumbnails'
                        ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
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
                        ? 'bg-[#1C2531] text-amber-200 border border-amber-300/25'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Capítulos y resumen
                  </button>
                </div>

                {videoMeta.stage === 'completed' && (
                  <span className="font-mono text-xs text-slate-400">
                    {formatTimecode(videoMeta.durationSeconds)} analizados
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
                  defaultQuality={analysisOptions.clipQuality}
                  isRenderingClips={
                    videoMeta.stage === 'rendering_clips' ||
                    Boolean(hasPendingBackgroundClips)
                  }
                  onPlayClip={handlePlayClip}
                  onUpdateClipRange={handleUpdateClipRange}
                />
              )}

              {activeTab === 'thumbnails' && (
                <ThumbnailStudio
                  videoId={videoMeta.videoId}
                  durationSeconds={videoMeta.durationSeconds}
                  thumbnails={thumbnails}
                  defaultAspect={
                    analysisOptions.clipFormat === 'vertical' ? '9:16' : '16:9'
                  }
                  defaultQuality={analysisOptions.thumbnailQuality}
                  defaultStyle={analysisOptions.thumbnailStyle}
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
          </div>
        )}
      </main>

      <footer className="relative z-10 border-t border-white/[0.06] py-6 text-center text-xs text-slate-500">
        Metraje · Edición Navideña · Clips y miniaturas sin pérdida de calidad hasta 50 minutos
      </footer>
    </div>
  );
}
