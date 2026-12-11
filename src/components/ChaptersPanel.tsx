import React, { useState } from 'react';
import { Copy, Check, Play } from 'lucide-react';
import type { VideoChapter } from '../types/studio';
import { formatTimecode } from '../utils/format';

interface ChaptersPanelProps {
  summary: string;
  topics: string[];
  chapters: VideoChapter[];
  onSeekTo: (seconds: number) => void;
}

export const ChaptersPanel: React.FC<ChaptersPanelProps> = ({
  summary,
  topics,
  chapters,
  onSeekTo,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopyYoutubeChapters = async () => {
    const lines = chapters
      .map((ch) => `${formatTimecode(ch.startSeconds)} ${ch.title}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(lines);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="space-y-6">
      {/* Executive Summary */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0F141B] p-5">
        <h3 className="font-display text-base font-semibold text-white">
          Resumen del metraje
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-slate-300">{summary}</p>
        {topics.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <span className="text-slate-500">Temas:</span>
            {topics.map((topic, i) => (
              <React.Fragment key={topic}>
                {i > 0 && <span aria-hidden="true" className="text-slate-600">·</span>}
                <span className="text-amber-200/90">{topic}</span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      {/* Chapters Table */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0F141B] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
          <div>
            <h3 className="font-display text-base font-semibold text-white">
              Capítulos detectados
            </h3>
            <p className="text-xs text-slate-400">
              Haz clic en cualquier capítulo para saltar directamente a ese punto del video.
            </p>
          </div>
          {chapters.length > 0 && (
            <button
              type="button"
              onClick={handleCopyYoutubeChapters}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 bg-[#151B23] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-[#1C2430] whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Marcas copiadas</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copiar para YouTube</span>
                </>
              )}
            </button>
          )}
        </div>

        <div className="divide-y divide-white/[0.06]">
          {chapters.map((chapter, idx) => (
            <button
              key={`${chapter.startSeconds}-${idx}`}
              type="button"
              onClick={() => onSeekTo(chapter.startSeconds)}
              className="flex w-full items-start gap-4 px-5 py-3.5 text-left transition-colors hover:bg-white/[0.03]"
            >
              <span className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-xs text-amber-300 shrink-0">
                <Play className="h-3 w-3" />
                {formatTimecode(chapter.startSeconds)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-medium text-white truncate">
                    {chapter.title}
                  </span>
                  <span className="font-mono text-xs text-slate-500 shrink-0">
                    {formatTimecode(chapter.startSeconds)} – {formatTimecode(chapter.endSeconds)}
                  </span>
                </div>
                {chapter.summary && (
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    {chapter.summary}
                  </p>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
