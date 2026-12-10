export type AnalysisMode = 'both' | 'clips' | 'thumbnails';
export type ClipFormat = 'original' | 'vertical';

export type JobStage =
  | 'idle'
  | 'uploading'
  | 'preparing'
  | 'uploading_gemini'
  | 'processing_gemini'
  | 'analyzing'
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
}

export interface AnalyzedThumbnail {
  id: string;
  timestampSeconds: number;
  titleHook: string;
  visualDescription: string;
  whyItWorks: string;
  suggestedAccentColor: string;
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
  error?: string;
  analysis?: VideoAnalysisResult;
  createdAt: number;
}

export interface AnalyzeRequest {
  mode: AnalysisMode;
  clipFormat: ClipFormat;
  focusPrompt: string;
  clipCount: number;
  thumbnailCount: number;
}
