import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Repeat,
  Camera,
  Scissors,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AnalyzedClip, AnalyzedThumbnail } from '../types/studio';
import { formatTimecode } from '../utils/format';

interface StudioPlayerProps {
  videoUrl: string | null;
  videoId: string;
  durationSeconds: number;
  clips: AnalyzedClip[];
  thumbnails: AnalyzedThumbnail[];
  activeClip: AnalyzedClip | null;
  seekRequest: { time: number; autoplay?: boolean; nonce: number } | null;
  onSelectClip: (clip: AnalyzedClip) => void;
  onCaptureThumbnailAt: (timestampSeconds: number) => void;
  onCreateManualClip: (startSeconds: number, endSeconds: number) => void;
}

export const StudioPlayer: React.FC<StudioPlayerProps> = ({
  videoUrl,
  videoId,
  durationSeconds,
  clips,
  thumbnails,
  activeClip,
  seekRequest,
  onSelectClip,
  onCaptureThumbnailAt,
  onCreateManualClip,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loopActiveClip, setLoopActiveClip] = useState(true);
  const [videoPlaybackError, setVideoPlaybackError] = useState(false);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [markOut, setMarkOut] = useState<number | null>(null);

  const safeDuration = Math.max(durationSeconds, 1);

  useEffect(() => {
    setVideoPlaybackError(false);
  }, [videoUrl]);

  useEffect(() => {
    if (!seekRequest || !videoRef.current) return;
    const v = videoRef.current;
    const target = Math.max(0, Math.min(seekRequest.time, safeDuration));
    v.currentTime = target;
    setCurrentTime(target);
    if (seekRequest.autoplay) {
      v.play().catch(() => {});
    }
  }, [seekRequest, safeDuration]);

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    setCurrentTime(t);

    if (activeClip && loopActiveClip && !v.paused) {
      if (t >= activeClip.endSeconds) {
        v.currentTime = activeClip.startSeconds;
      }
    }
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (
        activeClip &&
        (v.currentTime < activeClip.startSeconds ||
          v.currentTime >= activeClip.endSeconds)
      ) {
        v.currentTime = activeClip.startSeconds;
      }
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetTime = ratio * safeDuration;
    if (videoRef.current) {
      videoRef.current.currentTime = targetTime;
    }
    setCurrentTime(targetTime);
  };

  const handleSaveManualClip = () => {
    if (markIn === null || markOut === null) return;
    const start = Math.min(markIn, markOut);
    const end = Math.max(markIn, markOut);
    if (end - start < 2) return;
    onCreateManualClip(Math.round(start), Math.round(end));
    setMarkIn(null);
    setMarkOut(null);
  };

  const progressPct = Math.min(100, (currentTime / safeDuration) * 100);

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#0F141B] overflow-hidden">
      {/* Video Viewport */}
      <div className="relative aspect-video w-full bg-black flex items-center justify-center">
        {videoUrl && !videoPlaybackError ? (
          <video
            ref={videoRef}
            src={videoUrl}
            onTimeUpdate={handleTimeUpdate}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onError={() => setVideoPlaybackError(true)}
            onClick={togglePlay}
            muted={isMuted}
            playsInline
            className="h-full w-full cursor-pointer object-contain"
          />
        ) : (
          <div className="relative h-full w-full flex flex-col items-center justify-center p-6 text-center">
            <img
              src={`/api/videos/${videoId}/frame?t=${Math.floor(currentTime)}&w=1280`}
              alt="Vista previa del fotograma"
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full object-contain opacity-85"
            />
            <div className="relative z-10 rounded-lg bg-black/75 px-4 py-2.5 text-xs text-slate-200 border border-white/10">
              Vista previa por fotogramas (el códec del archivo original no admite reproducción directa en navegador, pero el análisis y la exportación MP4 funcionan con normalidad).
            </div>
          </div>
        )}

        {/* Active clip subtle overlay indicator */}
        {activeClip && (
          <div className="pointer-events-none absolute left-4 top-4 rounded-md bg-black/75 px-3 py-1.5 text-xs text-slate-100 backdrop-blur-sm border border-amber-300/25">
            <span className="font-medium">{activeClip.title}</span>
            <span className="mx-2 text-slate-500">·</span>
            <span className="font-mono text-amber-200">
              {formatTimecode(activeClip.startSeconds)} – {formatTimecode(activeClip.endSeconds)}
            </span>
          </div>
        )}
      </div>

      {/* Interactive Timeline with Clip Segments & Thumbnail Markers */}
      <div className="border-t border-white/[0.08] bg-[#0A0E13] px-4 pt-4 pb-3">
        <div
          onClick={handleTimelineClick}
          role="slider"
          aria-label="Línea de tiempo del video"
          aria-valuemin={0}
          aria-valuemax={Math.round(safeDuration)}
          aria-valuenow={Math.round(currentTime)}
          tabIndex={0}
          className="relative h-7 cursor-pointer select-none rounded-md bg-[#161D27] border border-white/[0.06]"
        >
          {/* Detected Clip Segments */}
          {clips.map((clip) => {
            const leftPct = (clip.startSeconds / safeDuration) * 100;
            const widthPct = Math.max(
              0.8,
              ((clip.endSeconds - clip.startSeconds) / safeDuration) * 100
            );
            const isSelected = activeClip?.id === clip.id;
            return (
              <button
                key={clip.id}
                type="button"
                title={`${clip.title} (${formatTimecode(clip.startSeconds)})`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectClip(clip);
                }}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                className={`absolute top-1.5 bottom-1.5 rounded-sm transition-colors ${
                  isSelected
                    ? 'bg-red-600 ring-1 ring-amber-300'
                    : 'bg-red-600/40 hover:bg-red-600/70'
                }`}
              />
            );
          })}

          {/* Manual Mark Range */}
          {markIn !== null && (
            <div
              style={{ left: `${(markIn / safeDuration) * 100}%` }}
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-amber-300"
            />
          )}
          {markOut !== null && (
            <div
              style={{ left: `${(markOut / safeDuration) * 100}%` }}
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-emerald-400"
            />
          )}

          {/* Thumbnail Markers */}
          {thumbnails.map((thumb) => {
            const leftPct = (thumb.timestampSeconds / safeDuration) * 100;
            return (
              <div
                key={thumb.id}
                title={`Captura: ${thumb.label} (${formatTimecode(thumb.timestampSeconds)})`}
                style={{ left: `${leftPct}%` }}
                className="pointer-events-none absolute -top-1 h-2 w-2 -translate-x-1/2 rotate-45 bg-amber-300"
              />
            );
          })}

          {/* Playhead */}
          <div
            style={{ left: `${progressPct}%` }}
            className="pointer-events-none absolute -top-1 -bottom-1 w-0.5 bg-white shadow-sm"
          >
            <div className="absolute -top-1 -left-1 h-2.5 w-2.5 rounded-sm bg-white" />
          </div>
        </div>

        {/* Transport & Quick Studio Controls */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              disabled={!videoUrl || videoPlaybackError}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-slate-200 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{isPlaying ? 'Pausar' : 'Reproducir'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              aria-label={isMuted ? 'Activar sonido' : 'Silenciar'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#151B23] text-slate-300 transition-colors hover:text-white"
            >
              {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>

            <span className="ml-2 font-mono text-xs text-slate-300">
              {formatTimecode(currentTime)}{' '}
              <span className="text-slate-500">/ {formatTimecode(durationSeconds)}</span>
            </span>

            {activeClip && (
              <button
                type="button"
                onClick={() => setLoopActiveClip((v) => !v)}
                className={`ml-2 inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  loopActiveClip
                    ? 'border-amber-300/35 bg-amber-300/10 text-amber-200'
                    : 'border-white/10 bg-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Repeat className="h-3.5 w-3.5" />
                <span>Repetir clip</span>
              </button>
            )}
          </div>

          {/* Manual Clip & Frame Capture */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onCaptureThumbnailAt(Number(currentTime.toFixed(1)))}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 bg-[#151B23] px-3 text-xs font-medium text-slate-200 transition-colors hover:border-amber-300/35 hover:bg-[#1C2430] whitespace-nowrap shrink-0"
            >
              <Camera className="h-3.5 w-3.5 text-amber-300" />
              <span>Capturar fotograma</span>
            </button>

            <div className="flex items-center gap-1 rounded-md border border-white/10 bg-[#151B23] p-0.5">
              <button
                type="button"
                onClick={() => setMarkIn(currentTime)}
                className="rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/5 hover:text-white whitespace-nowrap shrink-0"
              >
                {markIn !== null ? `Inicio ${formatTimecode(markIn)}` : 'Marcar inicio'}
              </button>
              <button
                type="button"
                onClick={() => setMarkOut(currentTime)}
                className="rounded px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/5 hover:text-white whitespace-nowrap shrink-0"
              >
                {markOut !== null ? `Fin ${formatTimecode(markOut)}` : 'Marcar fin'}
              </button>
              {markIn !== null && markOut !== null && Math.abs(markOut - markIn) >= 2 && (
                <button
                  type="button"
                  onClick={handleSaveManualClip}
                  className="inline-flex items-center gap-1 rounded bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-600 whitespace-nowrap shrink-0"
                >
                  <Scissors className="h-3 w-3" />
                  <span>Añadir clip</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
