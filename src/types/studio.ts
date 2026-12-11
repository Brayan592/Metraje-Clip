export type AnalysisMode = 'both' | 'clips' | 'thumbnails';
export type ClipFormat = 'original' | 'vertical';
export type ExportQuality = 'original' | '1080p' | '720p';
export type ThumbnailStyle =
  | 'clean'
  | 'editorial'
  | 'cinematic'
  | 'festive'
  | 'vibrant'
  | 'monochrome';

export type JobStage =
  | 'idle'
  | 'uploading'
  | 'preparing'
  | 'uploading_gemini'
  | 'processing_gemini'
  | 'analyzing'
  | 'rendering_clips'
  | 'completed'
  | 'error';

export interface VideoChapter {
  title: string;
  startSeconds: number;
  endSeconds: number;
  summary: string;
}

export interface AnalyzedClip {
  id: string;
  title: string;
  startSeconds: number;
  endSeconds: number;
  category: string;
  reason: string;
  hookLine: string;
  suggestedCaption: string;
  ready?: boolean;
  fileSizeBytes?: number;
  renderedFormat?: ClipFormat;
  renderedQuality?: ExportQuality;
}

export interface AnalyzedThumbnail {
  id: string;
  timestampSeconds: number;
  label: string;
}

export interface VideoAnalysisResult {
  summary: string;
  topics: string[];
  chapters: VideoChapter[];
  clips: AnalyzedClip[];
  thumbnails: AnalyzedThumbnail[];
}

export interface VideoMetadata {
  videoId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
  stage: JobStage;
  stageMessage: string;
  renderedClipsCount?: number;
  totalClipsToRender?: number;
  error?: string;
  analysis?: VideoAnalysisResult;
  createdAt: number;
}

export interface AnalyzeRequest {
  mode: AnalysisMode;
  clipFormat: ClipFormat;
  focusPrompt: string;
  clipCount: number;
  clipDurationSeconds: number;
  thumbnailCount: number;
  clipQuality: ExportQuality;
  thumbnailQuality: ExportQuality;
  thumbnailStyle: ThumbnailStyle;
}
