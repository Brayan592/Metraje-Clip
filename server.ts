import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { spawn } from 'child_process';
import {
  GoogleGenAI,
  Type,
  ThinkingLevel,
  MediaResolution,
  FileState,
  createPartFromUri,
} from '@google/genai';
import type {
  AnalyzeRequest,
  AnalyzedClip,
  AnalyzedThumbnail,
  ClipFormat,
  ExportQuality,
  ThumbnailStyle,
  VideoAnalysisResult,
  VideoChapter,
  VideoMetadata,
} from './src/types/studio.ts';

const PORT = Number(process.env.PORT) || 3000;
const WORKSPACE_ROOT = path.join(os.tmpdir(), 'metraje-studio');
const MAX_DURATION_SECONDS = 3005; // 50 minutes + 5s rounding margin
const MAX_FILE_SIZE_BYTES = 4.5 * 1024 * 1024 * 1024; // 4.5 GB
const PROXY_SIZE_THRESHOLD_BYTES = 12 * 1024 * 1024; // 12 MB threshold for fast 360p proxy
const CLEANUP_MAX_AGE_MS = 3 * 60 * 60 * 1000; // 3 hours

fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Falta configurar GEMINI_API_KEY en el panel de Secrets para analizar videos.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getVideoDir(videoId: string): string {
  const sanitized = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(WORKSPACE_ROOT, sanitized);
}

function getMetaPath(videoId: string): string {
  return path.join(getVideoDir(videoId), 'meta.json');
}

async function readMeta(videoId: string): Promise<VideoMetadata | null> {
  try {
    const raw = await fsp.readFile(getMetaPath(videoId), 'utf-8');
    return JSON.parse(raw) as VideoMetadata;
  } catch {
    return null;
  }
}

async function writeMeta(meta: VideoMetadata): Promise<void> {
  const dir = getVideoDir(meta.videoId);
  await fsp.mkdir(dir, { recursive: true });
  const metaPath = getMetaPath(meta.videoId);
  const tmpPath = `${metaPath}.${crypto.randomUUID().slice(0, 6)}.tmp`;
  await fsp.writeFile(tmpPath, JSON.stringify(meta, null, 2));
  await fsp.rename(tmpPath, metaPath);
}

async function findSourceFile(videoId: string): Promise<string | null> {
  const dir = getVideoDir(videoId);
  try {
    const entries = await fsp.readdir(dir);
    const match = entries.find((f) => f.startsWith('source.'));
    return match ? path.join(dir, match) : null;
  } catch {
    return null;
  }
}

function runProcess(
  command: string,
  args: string[],
  timeoutMs = 15 * 60 * 1000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGKILL');
        reject(new Error(`Proceso ${command} excedió el tiempo límite.`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 16_384) stdout = stdout.slice(-16_384);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 16_384) stderr = stderr.slice(-16_384);
    });

    child.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.on('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve({ stdout, stderr });
        } else {
          reject(
            new Error(
              `${command} falló (código ${code}): ${stderr.slice(-500)}`
            )
          );
        }
      }
    });
  });
}

async function probeVideo(filePath: string): Promise<{
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string;
}> {
  const { stdout } = await runProcess(
    'ffprobe',
    [
      '-v',
      'error',
      '-probesize',
      '5000000',
      '-analyzeduration',
      '2000000',
      '-show_entries',
      'stream=codec_type,codec_name,width,height:format=duration',
      '-of',
      'json',
      filePath,
    ],
    20_000
  );
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
    }>;
    format?: { duration?: string };
  };
  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationSeconds = Number(parsed.format?.duration || 0);
  return {
    durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
    width: videoStream?.width || 1920,
    height: videoStream?.height || 1080,
    hasAudio: Boolean(audioStream),
    videoCodec: videoStream?.codec_name || '',
    audioCodec: audioStream?.codec_name || '',
  };
}

function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getSafeExtension(filename: string, mimeType: string): string {
  const extFromName = path
    .extname(filename)
    .toLowerCase()
    .replace(/[^a-z0-9.]/g, '');
  if (extFromName && extFromName.length <= 6) {
    return extFromName;
  }
  if (mimeType.includes('webm')) return '.webm';
  if (mimeType.includes('quicktime')) return '.mov';
  if (mimeType.includes('matroska')) return '.mkv';
  return '.mp4';
}

function sanitizeFilenameForHeader(name: string): string {
  return (
    name.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_').slice(0, 60) || 'clip'
  );
}

type AspectPreset = '16:9' | '9:16' | '1:1';

function normalizeQuality(value: unknown): ExportQuality {
  if (value === '720p' || value === '1080p' || value === 'original') {
    return value;
  }
  return 'original';
}

function normalizeThumbnailStyle(value: unknown): ThumbnailStyle {
  if (
    value === 'editorial' ||
    value === 'cinematic' ||
    value === 'festive' ||
    value === 'vibrant' ||
    value === 'monochrome' ||
    value === 'clean'
  ) {
    return value;
  }
  return 'clean';
}

function getQualityVideoConfig(quality: ExportQuality): {
  crf: string;
  audioBitrate: string;
  maxFrameWidth: number;
  jpegQ: string;
} {
  if (quality === '720p') {
    return { crf: '20', audioBitrate: '128k', maxFrameWidth: 1280, jpegQ: '2' };
  }
  if (quality === '1080p') {
    return { crf: '18', audioBitrate: '160k', maxFrameWidth: 1920, jpegQ: '1' };
  }
  return { crf: '16', audioBitrate: '192k', maxFrameWidth: 3840, jpegQ: '1' };
}

function getAspectDimensions(
  aspect: AspectPreset,
  quality: ExportQuality = 'original'
): { width: number; height: number } {
  if (quality === '720p') {
    if (aspect === '9:16') return { width: 720, height: 1280 };
    if (aspect === '1:1') return { width: 1080, height: 1080 };
    return { width: 1280, height: 720 };
  }
  if (quality === '1080p') {
    if (aspect === '9:16') return { width: 1080, height: 1920 };
    if (aspect === '1:1') return { width: 1440, height: 1440 };
    return { width: 1920, height: 1080 };
  }
  // 'original' maximum crisp resolution
  if (aspect === '9:16') return { width: 1080, height: 1920 };
  if (aspect === '1:1') return { width: 2160, height: 2160 };
  return { width: 2560, height: 1440 };
}

function getCollageDimensions(
  aspect: AspectPreset,
  quality: ExportQuality = 'original'
): { width: number; height: number } {
  if (quality === '720p') {
    if (aspect === '9:16') return { width: 720, height: 1280 };
    if (aspect === '1:1') return { width: 1080, height: 1080 };
    return { width: 1280, height: 720 };
  }
  if (quality === '1080p') {
    if (aspect === '9:16') return { width: 1080, height: 1920 };
    if (aspect === '1:1') return { width: 1440, height: 1440 };
    return { width: 1920, height: 1080 };
  }
  // 'original' ultra-sharp 4K collage
  if (aspect === '9:16') return { width: 2160, height: 3840 };
  if (aspect === '1:1') return { width: 2160, height: 2160 };
  return { width: 3840, height: 2160 };
}

function getThumbnailStyleFilter(style: ThumbnailStyle): string | null {
  switch (style) {
    case 'editorial':
      return 'eq=contrast=1.10:saturation=1.06:brightness=0.02,unsharp=5:5:0.7:5:5:0.0';
    case 'cinematic':
      return 'eq=contrast=1.14:saturation=0.94:brightness=-0.02,colorbalance=rs=0.04:gs=0.01:bs=-0.05:rh=0.03:bh=-0.03,unsharp=5:5:0.5:5:5:0.0';
    case 'festive':
      return 'eq=contrast=1.08:saturation=1.14:brightness=0.03,colorbalance=rs=0.06:gs=0.02:bs=-0.04:rm=0.03,drawbox=x=0:y=0:w=iw:h=ih:color=0xD4AF37@0.78:t=8,drawbox=x=12:y=12:w=iw-24:h=ih-24:color=0xB91C1C@0.55:t=3';
    case 'vibrant':
      return 'eq=contrast=1.14:saturation=1.28:brightness=0.03,unsharp=5:5:0.8:5:5:0.0';
    case 'monochrome':
      return 'hue=s=0,eq=contrast=1.20:brightness=0.01,unsharp=5:5:0.6:5:5:0.0';
    case 'clean':
    default:
      return null;
  }
}

async function renderClipToFile(
  sourcePath: string,
  outputPath: string,
  startSeconds: number,
  endSeconds: number,
  format: ClipFormat,
  options: { threads?: number; hasAudio?: boolean; quality?: ExportQuality } = {}
): Promise<number> {
  const start = Math.max(0, Number(startSeconds) || 0);
  const end = Math.max(start + 1, Number(endSeconds) || start + 5);
  const duration = Math.min(end - start, 300);
  const tmpPath = `${outputPath}.${crypto.randomUUID().slice(0, 6)}.part.mp4`;
  const threads = String(options.threads ?? 2);
  const quality = normalizeQuality(options.quality);
  const qCfg = getQualityVideoConfig(quality);

  let hasAudio = options.hasAudio;
  if (hasAudio === undefined) {
    const probed = await probeVideo(sourcePath).catch(() => ({ hasAudio: true }));
    hasAudio = probed.hasAudio;
  }

  const args = [
    '-y',
    '-ss',
    start.toFixed(2),
    '-i',
    sourcePath,
  ];

  if (!hasAudio) {
    args.push(
      '-f',
      'lavfi',
      '-t',
      duration.toFixed(2),
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=48000'
    );
  }

  args.push('-t', duration.toFixed(2), '-avoid_negative_ts', 'make_zero');

  if (format === 'vertical') {
    const vertDims = quality === '720p' ? '720:1280' : '1080:1920';
    const scaleFlag = quality === 'original' ? 'lanczos' : 'bicubic';
    args.push(
      '-vf',
      `crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':(iw-ow)/2:(ih-oh)/2,scale=${vertDims}:flags=${scaleFlag},setsar=1,format=yuv420p`
    );
  } else if (quality === 'original') {
    args.push(
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p'
    );
  } else {
    const maxW = quality === '720p' ? 1280 : 1920;
    const scaleFlag = quality === '720p' ? 'fast_bilinear' : 'bicubic';
    args.push(
      '-vf',
      `scale='min(${maxW},iw)':-2:flags=${scaleFlag},scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p`
    );
  }

  if (!hasAudio) {
    args.push('-map', '0:v:0', '-map', '1:a:0', '-shortest');
  } else {
    args.push('-map', '0:v:0', '-map', '0:a:0');
  }

  // Uniform H.264 + AAC parameters guarantee zero-corruption mpegts concatenation
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    '-crf',
    qCfg.crf,
    '-r',
    '30',
    '-g',
    '30',
    '-video_track_timescale',
    '90000',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    threads,
    '-max_muxing_queue_size',
    '1024',
    '-c:a',
    'aac',
    '-b:a',
    qCfg.audioBitrate,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    tmpPath
  );

  try {
    await runProcess('ffmpeg', args, 8 * 60 * 1000);
    await fsp.rename(tmpPath, outputPath);
    const stat = await fsp.stat(outputPath);
    return stat.size;
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function verifyMp4Playable(filePath: string): Promise<void> {
  const stat = await fsp.stat(filePath);
  if (stat.size < 1024) {
    throw new Error('El archivo MP4 generado está vacío.');
  }
  const probed = await probeVideo(filePath);
  if (!probed.videoCodec || probed.durationSeconds <= 0) {
    throw new Error('El archivo MP4 no contiene pistas de video válidas.');
  }
  const { stderr } = await runProcess(
    'ffmpeg',
    ['-v', 'error', '-i', filePath, '-f', 'null', '-'],
    120_000
  );
  if (stderr.trim().length > 0) {
    throw new Error(`Validación MP4 detectó errores: ${stderr.slice(0, 200)}`);
  }
}

async function renderImageToMp4(
  imagePath: string,
  outputMp4Path: string,
  aspect: AspectPreset,
  durationSeconds = 4,
  quality: ExportQuality = 'original',
  style: ThumbnailStyle = 'clean'
): Promise<number> {
  const { width, height } = getAspectDimensions(aspect, quality);
  const safeDuration = Math.min(Math.max(Number(durationSeconds) || 4, 2), 15);
  const crf = quality === '720p' ? '20' : quality === '1080p' ? '18' : '16';
  const styleFilter = getThumbnailStyleFilter(style);
  const vf = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${width}:${height}`,
    'setsar=1',
    ...(styleFilter ? [styleFilter] : []),
  ].join(',');

  const tmpMp4 = `${outputMp4Path}.${crypto.randomUUID().slice(0, 6)}.part.mp4`;
  try {
    await runProcess(
      'ffmpeg',
      [
        '-y',
        '-loop',
        '1',
        '-framerate',
        '30',
        '-i',
        imagePath,
        '-f',
        'lavfi',
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=48000',
        '-t',
        String(safeDuration),
        '-vf',
        vf,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'stillimage',
        '-crf',
        crf,
        '-pix_fmt',
        'yuv420p',
        '-threads',
        '2',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        '-movflags',
        '+faststart',
        tmpMp4,
      ],
      60_000
    );
    await fsp.rename(tmpMp4, outputMp4Path);
    const stat = await fsp.stat(outputMp4Path);
    return stat.size;
  } catch (err) {
    await fsp.rm(tmpMp4, { force: true }).catch(() => {});
    throw err;
  }
}

async function renderStyledFrameFile(
  sourceImagePath: string,
  outputPath: string,
  aspect: AspectPreset,
  quality: ExportQuality,
  style: ThumbnailStyle,
  isPng: boolean
): Promise<void> {
  const { width, height } = getAspectDimensions(aspect, quality);
  const styleFilter = getThumbnailStyleFilter(style);
  const vf = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${width}:${height}`,
    'setsar=1',
    ...(styleFilter ? [styleFilter] : []),
  ].join(',');

  const tmpOut = `${outputPath}.${crypto.randomUUID().slice(0, 6)}.tmp.${isPng ? 'png' : 'jpg'}`;
  try {
    await runProcess(
      'ffmpeg',
      [
        '-y',
        '-i',
        sourceImagePath,
        '-vf',
        vf,
        '-frames:v',
        '1',
        ...(isPng ? [] : ['-q:v', '1']),
        tmpOut,
      ],
      30_000
    );
    await fsp.rename(tmpOut, outputPath);
  } catch (err) {
    await fsp.rm(tmpOut, { force: true }).catch(() => {});
    throw err;
  }
}

async function renderCollageImages(
  framePaths: string[],
  collageJpgPath: string,
  collagePngPath: string,
  aspect: AspectPreset,
  quality: ExportQuality = 'original',
  style: ThumbnailStyle = 'clean'
): Promise<{ jpgBytes: number; pngBytes: number }> {
  const count = framePaths.length;
  const { width: W, height: H } = getCollageDimensions(aspect, quality);

  let cols = 2;
  let rows = 1;
  if (aspect === '9:16') {
    if (count <= 2) {
      cols = 1;
      rows = 2;
    } else if (count === 3) {
      cols = 1;
      rows = 3;
    } else if (count === 4) {
      cols = 2;
      rows = 2;
    } else if (count <= 6) {
      cols = 2;
      rows = 3;
    } else if (count <= 8) {
      cols = 2;
      rows = 4;
    } else {
      cols = 3;
      rows = 4;
    }
  } else {
    if (count <= 2) {
      cols = 2;
      rows = 1;
    } else if (count <= 4) {
      cols = 2;
      rows = 2;
    } else if (count <= 6) {
      cols = 3;
      rows = 2;
    } else if (count <= 9) {
      cols = 3;
      rows = 3;
    } else {
      cols = 4;
      rows = 3;
    }
  }

  const scaleFactor = W >= 3000 ? 2 : 1;
  const gap = 12 * scaleFactor;
  const outerPad = 24 * scaleFactor;
  const availW = W - outerPad * 2 - (cols - 1) * gap;
  const availH = H - outerPad * 2 - (rows - 1) * gap;
  const cellW = Math.max(64, Math.floor(availW / cols / 2) * 2);
  const cellH = Math.max(64, Math.floor(availH / rows / 2) * 2);

  const gridH = rows * cellH + (rows - 1) * gap;
  const gridStartY = Math.floor((H - gridH) / 2 / 2) * 2;
  const tileStyle = getThumbnailStyleFilter(style);
  const bgColor = style === 'festive' ? '0x0C1310' : '0x080B0E';

  const filterSteps: string[] = [
    `color=c=${bgColor}:s=${W}x${H}:d=1[bg0]`,
  ];

  for (let i = 0; i < count; i++) {
    const baseTile = `[${i}:v]scale=${cellW}:${cellH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${cellW}:${cellH},setsar=1`;
    filterSteps.push(
      tileStyle ? `${baseTile},${tileStyle}[v${i}]` : `${baseTile}[v${i}]`
    );
  }

  let prevLabel = 'bg0';
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const itemsInRow = row === rows - 1 ? count - row * cols : cols;
    const rowW = itemsInRow * cellW + (itemsInRow - 1) * gap;
    const rowStartX = Math.floor((W - rowW) / 2 / 2) * 2;
    const x = rowStartX + col * (cellW + gap);
    const y = gridStartY + row * (cellH + gap);
    const nextLabel = i === count - 1 ? 'outcollage' : `bg${i + 1}`;
    filterSteps.push(`[${prevLabel}][v${i}]overlay=${x}:${y}[${nextLabel}]`);
    prevLabel = nextLabel;
  }

  const inputArgs = framePaths.flatMap((p) => ['-i', p]);

  await runProcess(
    'ffmpeg',
    [
      '-y',
      ...inputArgs,
      '-filter_complex',
      filterSteps.join(';'),
      '-map',
      '[outcollage]',
      '-frames:v',
      '1',
      collagePngPath,
    ],
    60_000
  );

  await runProcess(
    'ffmpeg',
    ['-y', '-i', collagePngPath, '-q:v', '1', collageJpgPath],
    30_000
  );

  const [jpgStat, pngStat] = await Promise.all([
    fsp.stat(collageJpgPath),
    fsp.stat(collagePngPath),
  ]);

  return { jpgBytes: jpgStat.size, pngBytes: pngStat.size };
}

async function extractFrameToFile(
  sourcePath: string,
  framePath: string,
  timestampSeconds: number,
  width = 1920,
  jpegQ = '1'
): Promise<void> {
  try {
    await fsp.access(framePath);
  } catch {
    const tmpFrame = `${framePath}.${crypto.randomUUID().slice(0, 6)}.tmp.jpg`;
    try {
      await runProcess(
        'ffmpeg',
        [
          '-y',
          '-ss',
          Math.max(0, timestampSeconds).toFixed(2),
          '-i',
          sourcePath,
          '-frames:v',
          '1',
          '-vf',
          `scale='min(${width},iw)':-2:flags=lanczos`,
          '-q:v',
          jpegQ,
          '-threads',
          '2',
          tmpFrame,
        ],
        20_000
      );
      await fsp.rename(tmpFrame, framePath);
    } catch (err) {
      await fsp.rm(tmpFrame, { force: true }).catch(() => {});
      throw err;
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx], idx);
      }
    }
  );
  await Promise.all(workers);
}

async function cleanupOldWorkspaces(): Promise<void> {
  try {
    const entries = await fsp.readdir(WORKSPACE_ROOT, { withFileTypes: true });
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(WORKSPACE_ROOT, entry.name);
      const stat = await fsp.stat(dirPath);
      if (now - stat.mtimeMs > CLEANUP_MAX_AGE_MS) {
        await fsp.rm(dirPath, { recursive: true, force: true });
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

cleanupOldWorkspaces();
setInterval(cleanupOldWorkspaces, 30 * 60 * 1000);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorRawText(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function isTransientApiError(err: unknown): boolean {
  const msg = getErrorRawText(err).toUpperCase();
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('429') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('FETCH FAILED')
  );
}

function formatFriendlyAnalysisError(err: unknown): string {
  const raw = getErrorRawText(err);
  const upper = raw.toUpperCase();
  if (
    upper.includes('503') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('HIGH DEMAND')
  ) {
    return 'El motor de análisis tiene alta demanda temporalmente (error 503). Tu video sigue guardado en el servidor: espera unos segundos y pulsa "Reintentar" sin volver a subirlo.';
  }
  if (upper.includes('429') || upper.includes('RESOURCE_EXHAUSTED')) {
    return 'Se alcanzó temporalmente el límite de solicitudes del motor de análisis (429). Espera un momento y pulsa "Reintentar".';
  }
  if (upper.includes('API_KEY_INVALID') || upper.includes('PERMISSION_DENIED')) {
    return 'La clave del motor de análisis no es válida o no tiene permisos. Revisa la configuración en Settings > Secrets.';
  }
  return raw || 'Error inesperado al analizar el video.';
}

async function runVideoAnalysisPipeline(
  videoId: string,
  options: AnalyzeRequest
): Promise<void> {
  const dir = getVideoDir(videoId);
  const proxyPath = path.join(dir, 'analysis_proxy.mp4');
  const clipsDir = path.join(dir, 'clips');
  const framesDir = path.join(dir, 'frames');
  let geminiFileName: string | null = null;
  let ai: GoogleGenAI | null = null;

  const updateStage = async (
    stage: VideoMetadata['stage'],
    stageMessage: string,
    extra: Partial<VideoMetadata> = {}
  ) => {
    const current = await readMeta(videoId);
    if (!current) return;
    await writeMeta({
      ...current,
      stage,
      stageMessage,
      ...extra,
    });
  };

  try {
    ai = getAiClient();
    const meta = await readMeta(videoId);
    const sourcePath = await findSourceFile(videoId);
    if (!meta || !sourcePath) {
      throw new Error('No se encontró el archivo de video en el servidor.');
    }

    await fsp.mkdir(clipsDir, { recursive: true });
    await fsp.mkdir(framesDir, { recursive: true });

    const [stat, sourceProbe] = await Promise.all([
      fsp.stat(sourcePath),
      probeVideo(sourcePath).catch(() => ({
        durationSeconds: meta.durationSeconds,
        width: meta.width,
        height: meta.height,
        hasAudio: true,
        videoCodec: 'h264',
        audioCodec: 'aac',
      })),
    ]);
    let uploadPath = sourcePath;
    let uploadMimeType = meta.mimeType || 'video/mp4';

    const needsProxy =
      stat.size > PROXY_SIZE_THRESHOLD_BYTES ||
      !['video/mp4', 'video/webm', 'video/quicktime'].includes(uploadMimeType);

    if (needsProxy) {
      const existingProxy = fs.existsSync(proxyPath)
        ? await fsp.stat(proxyPath).catch(() => null)
        : null;
      if (existingProxy && existingProxy.size > 0) {
        await updateStage(
          'preparing',
          'Reutilizando copia ligera para análisis rápido...'
        );
      } else {
        await updateStage(
          'preparing',
          'Creando copia ultrarrápida para analizar todo el video...'
        );
        const targetFps = meta.durationSeconds > 600 ? '0.5' : '1';
        const tmpProxyPath = `${proxyPath}.part.mp4`;
        const commonProxyOutputArgs = [
          '-vf',
          `scale='min(360,iw)':-2:flags=fast_bilinear,fps=${targetFps}`,
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-tune',
          'zerolatency',
          '-crf',
          '35',
          '-threads',
          '2',
          ...(sourceProbe.hasAudio
            ? ['-c:a', 'aac', '-ac', '1', '-ar', '16000', '-b:a', '24k']
            : ['-an']),
          '-movflags',
          '+faststart',
          tmpProxyPath,
        ];
        try {
          await runProcess(
            'ffmpeg',
            ['-y', '-skip_frame:v', 'nokey', '-i', sourcePath, ...commonProxyOutputArgs],
            10 * 60 * 1000
          );
          await fsp.rename(tmpProxyPath, proxyPath);
        } catch {
          await fsp.rm(tmpProxyPath, { force: true }).catch(() => {});
          await runProcess(
            'ffmpeg',
            ['-y', '-i', sourcePath, ...commonProxyOutputArgs],
            15 * 60 * 1000
          );
          await fsp.rename(tmpProxyPath, proxyPath);
        }
      }
      uploadPath = proxyPath;
      uploadMimeType = 'video/mp4';
    } else {
      await updateStage(
        'preparing',
        'Preparando video para análisis rápido...'
      );
    }

    await updateStage(
      'uploading_gemini',
      'Transfiriendo video al motor de análisis multimodal...'
    );

    let uploadedFile: Awaited<ReturnType<typeof ai.files.upload>> | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        uploadedFile = await ai.files.upload({
          file: uploadPath,
          config: {
            mimeType: uploadMimeType,
            displayName: meta.filename,
          },
        });
        break;
      } catch (uploadErr) {
        if (!isTransientApiError(uploadErr) || attempt === 3) {
          throw uploadErr;
        }
        await updateStage(
          'uploading_gemini',
          `Servidor ocupado al transferir el video, reintentando (${attempt}/3)...`
        );
        await sleep(2500 * attempt);
      }
    }

    if (!uploadedFile?.name) {
      throw new Error('No se pudo registrar el archivo de video para análisis.');
    }
    geminiFileName = uploadedFile.name;

    await updateStage(
      'processing_gemini',
      'Indexando escenas, diálogos y audio en todo el metraje...'
    );

    let fileStatus = uploadedFile;
    const pollStart = Date.now();
    const maxPollMs = 12 * 60 * 1000;
    while (fileStatus.state === FileState.PROCESSING) {
      if (Date.now() - pollStart > maxPollMs) {
        throw new Error('El procesamiento del video tardó demasiado tiempo.');
      }
      await sleep(350);
      try {
        fileStatus = await ai.files.get({ name: geminiFileName });
      } catch (pollErr) {
        if (!isTransientApiError(pollErr)) throw pollErr;
        await sleep(800);
      }
    }

    if (fileStatus.state === FileState.FAILED || !fileStatus.uri) {
      throw new Error(
        'El motor de análisis no pudo procesar este formato de video.'
      );
    }

    const totalSec = Math.max(1, Math.round(meta.durationSeconds));
    const totalFormatted = formatTimecode(totalSec);
    const wantsClips = options.mode === 'both' || options.mode === 'clips';
    const wantsThumbs =
      options.mode === 'both' || options.mode === 'thumbnails';
    const clipCount = wantsClips
      ? Math.min(Math.max(Math.round(Number(options.clipCount) || 6), 1), 15)
      : 0;
    const targetClipDur = Math.min(
      Math.max(Math.round(Number(options.clipDurationSeconds) || 30), 5),
      Math.max(5, Math.min(180, totalSec))
    );
    const minClipDur = Math.max(4, Math.min(totalSec, Math.round(targetClipDur * 0.7)));
    const maxClipDur = Math.min(
      totalSec,
      Math.max(minClipDur + 2, Math.round(targetClipDur * 1.3))
    );
    const thumbCount = wantsThumbs
      ? Math.min(Math.max(Math.round(Number(options.thumbnailCount) || 6), 1), 12)
      : 0;

    await updateStage(
      'analyzing',
      wantsClips
        ? 'Detectando los mejores momentos y capítulos para tus clips...'
        : 'Detectando los instantes clave para tus miniaturas...'
    );

    const focusInstruction = options.focusPrompt?.trim()
      ? `Enfoque especial: "${options.focusPrompt.trim()}".`
      : 'Prioriza momentos con ganchos fuertes, ideas claras, emociones genuinas, humor, datos sorprendentes o cambios visuales atractivos.';

    const formatInstruction =
      options.clipFormat === 'vertical'
        ? 'Formato objetivo vertical (9:16 Reels/Shorts/TikTok); prioriza escenas con sujeto centrado.'
        : 'Formato objetivo horizontal (16:9).';

    const promptText = wantsClips
      ? `Eres un director editorial experto. Analiza el video completo (duración total: ${totalSec}s = ${totalFormatted}).
${focusInstruction}
${formatInstruction}

Reglas:
1. Todos los tiempos (startSeconds, endSeconds) deben estar dentro de [0, ${totalSec}].
2. Distribuye los hallazgos a lo largo de TODO el video (inicio, desarrollo y cierre).
3. Cada clip debe durar aproximadamente ${targetClipDur} segundos (entre ${minClipDur}s y ${maxClipDur}s, o proporcional si el video dura menos) sin cortar frases a la mitad.
4. Devuelve EXACTAMENTE ${clipCount} clips con título, gancho inicial, descripción breve y motivo de selección.${wantsThumbs ? `\n5. Incluye también ${thumbCount} instantes clave expresivos en moments si necesitas más variedad visual.` : ''}
Todo en español natural.`
      : `Eres un director editorial experto. Analiza el video completo (duración total: ${totalSec}s = ${totalFormatted}).
${focusInstruction}
${formatInstruction}

Reglas:
1. Devuelve EXACTAMENTE ${thumbCount} instantes visuales más representativos o expresivos (moments) distribuidos en TODO el video dentro de [0, ${totalSec}], con una etiqueta breve en español.
2. Incluye también un resumen breve, temas clave y capítulos del video.
3. Todo en español natural.`;

    const mediaResolution =
      totalSec > 120
        ? MediaResolution.MEDIA_RESOLUTION_LOW
        : MediaResolution.MEDIA_RESOLUTION_MEDIUM;

    const analysisSchema = wantsClips
      ? {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            topics: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            chapters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                  endSeconds: { type: Type.NUMBER },
                  summary: { type: Type.STRING },
                },
                required: ['title', 'startSeconds', 'endSeconds', 'summary'],
              },
            },
            clips: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                  endSeconds: { type: Type.NUMBER },
                  category: { type: Type.STRING },
                  reason: { type: Type.STRING },
                  hookLine: { type: Type.STRING },
                  suggestedCaption: { type: Type.STRING },
                },
                required: [
                  'title',
                  'startSeconds',
                  'endSeconds',
                  'category',
                  'reason',
                  'hookLine',
                  'suggestedCaption',
                ],
              },
            },
          },
          required: ['summary', 'topics', 'chapters', 'clips'],
        }
      : {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            topics: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            chapters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  startSeconds: { type: Type.NUMBER },
                  endSeconds: { type: Type.NUMBER },
                  summary: { type: Type.STRING },
                },
                required: ['title', 'startSeconds', 'endSeconds', 'summary'],
              },
            },
            moments: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  timestampSeconds: { type: Type.NUMBER },
                  label: { type: Type.STRING },
                },
                required: ['timestampSeconds', 'label'],
              },
            },
          },
          required: ['summary', 'topics', 'chapters', 'moments'],
        };

    const contents = [
      createPartFromUri(fileStatus.uri, fileStatus.mimeType || uploadMimeType),
      promptText,
    ];

    const attempts: Array<{ model: string; waitMs: number; label: string }> = [
      { model: 'gemini-4-hydrogen', waitMs: 0, label: '' },
      {
        model: 'gemini-4-hydrogen',
        waitMs: 1500,
        label: 'El motor tiene alta demanda; reintentando rápido (1/3)...',
      },
      {
        model: 'gemini-3.5-flash-lite',
        waitMs: 1500,
        label: 'Cambiando a motor ultrarrápido para completar el análisis (2/3)...',
      },
      {
        model: 'gemini-3.5-flash-lite',
        waitMs: 2500,
        label: 'Reintentando en motor alternativo (3/3)...',
      },
    ];

    let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null =
      null;
    let lastGenErr: unknown = null;

    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      if (attempt.waitMs > 0) {
        await updateStage('analyzing', attempt.label);
        await sleep(attempt.waitMs);
      }
      try {
        response = await ai.models.generateContent({
          model: attempt.model,
          contents,
          config: {
            ...(attempt.model === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            mediaResolution,
            responseMimeType: 'application/json',
            responseSchema: analysisSchema,
          },
        });
        break;
      } catch (genErr) {
        lastGenErr = genErr;
        if (!isTransientApiError(genErr) || i === attempts.length - 1) {
          throw genErr;
        }
      }
    }

    if (!response) {
      throw lastGenErr || new Error('No se recibió respuesta del análisis.');
    }

    const rawText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawText) as Partial<VideoAnalysisResult> & {
      moments?: Array<{ timestampSeconds: number; label: string }>;
    };

    const clamp = (n: number, min: number, max: number) =>
      Math.min(Math.max(Number.isFinite(n) ? n : min, min), max);

    const normalizedChapters: VideoChapter[] = (parsed.chapters || [])
      .map((ch) => {
        const start = Math.round(
          clamp(ch.startSeconds, 0, Math.max(0, totalSec - 1))
        );
        const end = Math.round(clamp(ch.endSeconds, start + 1, totalSec));
        return {
          title: ch.title || 'Capítulo',
          startSeconds: start,
          endSeconds: end,
          summary: ch.summary || '',
        };
      })
      .sort((a, b) => a.startSeconds - b.startSeconds);

    const clipQuality = normalizeQuality(options.clipQuality);
    const thumbQuality = normalizeQuality(options.thumbnailQuality);
    const qThumbCfg = getQualityVideoConfig(thumbQuality);

    const normalizedClips: AnalyzedClip[] = wantsClips
      ? (parsed.clips || []).slice(0, clipCount).map((c, idx) => {
          const start = Math.round(
            clamp(c.startSeconds, 0, Math.max(0, totalSec - 2))
          );
          const minEnd = Math.min(totalSec, start + Math.min(minClipDur, Math.max(3, totalSec - start)));
          let end = Math.round(clamp(c.endSeconds, minEnd, totalSec));
          if (end - start > maxClipDur) {
            end = Math.min(totalSec, start + targetClipDur);
          }
          return {
            id: `clip-${idx + 1}-${crypto.randomUUID().slice(0, 6)}`,
            title: c.title || `Clip ${idx + 1}`,
            startSeconds: start,
            endSeconds: end,
            category: c.category || 'Momento clave',
            reason: c.reason || '',
            hookLine: c.hookLine || '',
            suggestedCaption: c.suggestedCaption || '',
            ready: false,
            renderedFormat: options.clipFormat || 'original',
            renderedQuality: clipQuality,
          };
        })
      : [];

    const normalizedThumbnails: AnalyzedThumbnail[] = wantsThumbs
      ? !wantsClips && Array.isArray(parsed.moments) && parsed.moments.length > 0
        ? parsed.moments.slice(0, thumbCount).map((m, idx) => ({
            id: `frame-${idx + 1}-${crypto.randomUUID().slice(0, 6)}`,
            timestampSeconds: Number(
              clamp(m.timestampSeconds, 0, Math.max(0, totalSec - 0.5)).toFixed(1)
            ),
            label: m.label || `Captura ${idx + 1}`,
          }))
        : Array.from({ length: thumbCount }, (_, idx) => {
            const clipMatch = normalizedClips[idx];
            const ts = clipMatch
              ? Math.min(
                  Math.max(0, totalSec - 0.5),
                  clipMatch.startSeconds +
                    Math.min(4, (clipMatch.endSeconds - clipMatch.startSeconds) * 0.35)
                )
              : (totalSec * (idx + 1)) / (thumbCount + 1);
            return {
              id: `frame-${idx + 1}-${crypto.randomUUID().slice(0, 6)}`,
              timestampSeconds: Number(ts.toFixed(1)),
              label: clipMatch ? clipMatch.title : `Fotograma ${idx + 1}`,
            };
          })
      : [];

    const analysisResult: VideoAnalysisResult = {
      summary: parsed.summary || 'Análisis completado.',
      topics: (parsed.topics || []).slice(0, 8),
      chapters: normalizedChapters,
      clips: normalizedClips,
      thumbnails: normalizedThumbnails,
    };

    // Deduplicate frame extraction tasks and run with bounded concurrency (3)
    const uniqueFrames = new Map<string, { filePath: string; ts: number; width: number; jpegQ: string }>();
    for (const thumb of normalizedThumbnails) {
      const ts = thumb.timestampSeconds;
      const w = qThumbCfg.maxFrameWidth;
      const key = `${ts.toFixed(1)}_${w}`;
      if (!uniqueFrames.has(key)) {
        uniqueFrames.set(key, {
          filePath: path.join(framesDir, `${key}.jpg`),
          ts,
          width: w,
          jpegQ: qThumbCfg.jpegQ,
        });
      }
    }
    for (const clip of normalizedClips) {
      const clipPreviewTime = Math.min(
        totalSec,
        clip.startSeconds + Math.min(2, (clip.endSeconds - clip.startSeconds) / 2)
      );
      const key = `${clipPreviewTime.toFixed(1)}_480`;
      if (!uniqueFrames.has(key)) {
        uniqueFrames.set(key, {
          filePath: path.join(framesDir, `${key}.jpg`),
          ts: clipPreviewTime,
          width: 480,
          jpegQ: '2',
        });
      }
    }
    const frameJobs = Array.from(uniqueFrames.values());
    await runWithConcurrency(frameJobs, 3, async (job) => {
      await extractFrameToFile(sourcePath, job.filePath, job.ts, job.width, job.jpegQ).catch(() => {});
    });

    // Mark workspace completed immediately right after frames (<1s) so user has instant access!
    await updateStage(
      'completed',
      normalizedClips.length === 0
        ? 'Miniaturas listas para descargar.'
        : 'Listo: puedes reproducir, ajustar o descargar tus clips y miniaturas.',
      {
        analysis: analysisResult,
        renderedClipsCount: 0,
        totalClipsToRender: normalizedClips.length,
        error: undefined,
      }
    );
    await fsp.rm(proxyPath, { force: true }).catch(() => {});

    if (normalizedClips.length === 0) {
      return;
    }

    // Background pre-renderer prepares full-quality MP4 files cleanly with 2 single-thread workers
    const format = options.clipFormat || 'original';
    void (async () => {
      let completedCount = 0;
      await runWithConcurrency(normalizedClips, 2, async (clip, idx) => {
        const clipPath = path.join(clipsDir, `${clip.id}_${format}_${clipQuality}.mp4`);
        try {
          const fileSize = fs.existsSync(clipPath)
            ? (await fsp.stat(clipPath)).size
            : await renderClipToFile(
                sourcePath,
                clipPath,
                clip.startSeconds,
                clip.endSeconds,
                format,
                { threads: 1, hasAudio: sourceProbe.hasAudio, quality: clipQuality }
              );

          normalizedClips[idx] = {
            ...clip,
            ready: true,
            fileSizeBytes: fileSize,
            renderedFormat: format,
            renderedQuality: clipQuality,
          };
          completedCount++;

          const latest = await readMeta(videoId);
          if (!latest || !latest.analysis) return;
          await writeMeta({
            ...latest,
            renderedClipsCount: completedCount,
            totalClipsToRender: normalizedClips.length,
            analysis: {
              ...latest.analysis,
              clips: [...normalizedClips],
            },
          });
        } catch {
          // Ignore individual background failure; on-demand download renders on request
        }
      });
    })();
  } catch (err) {
    const message = formatFriendlyAnalysisError(err);
    await updateStage('error', 'No se pudo completar el procesamiento.', {
      error: message,
    });
  } finally {
    if (ai && geminiFileName) {
      await ai.files.delete({ name: geminiFileName }).catch(() => {});
    }
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '2mb' }));

  // 1. Initialize chunked video upload (pre-allocates sparse file for parallel random-offset writes)
  app.post('/api/videos/upload/init', async (req: Request, res: Response) => {
    try {
      const { filename, mimeType, sizeBytes, durationSeconds, width, height } =
        req.body as {
          filename: string;
          mimeType: string;
          sizeBytes: number;
          durationSeconds: number;
          width?: number;
          height?: number;
        };

      if (!filename || !sizeBytes) {
        res.status(400).json({ error: 'Datos de archivo inválidos.' });
        return;
      }

      if (sizeBytes > MAX_FILE_SIZE_BYTES) {
        res.status(400).json({
          error: 'El archivo excede el límite máximo de 4.5 GB.',
        });
        return;
      }

      if (durationSeconds && durationSeconds > MAX_DURATION_SECONDS) {
        res.status(400).json({
          error: 'El video supera el límite máximo de 50 minutos.',
        });
        return;
      }

      const videoId = crypto.randomUUID();
      const dir = getVideoDir(videoId);
      await fsp.mkdir(dir, { recursive: true });
      await fsp.mkdir(path.join(dir, 'frames'), { recursive: true });
      await fsp.mkdir(path.join(dir, 'clips'), { recursive: true });

      const ext = getSafeExtension(filename, mimeType || 'video/mp4');
      const sourcePath = path.join(dir, `source${ext}`);
      const fh = await fsp.open(sourcePath, 'w');
      await fh.truncate(sizeBytes);
      await fh.close();

      const meta: VideoMetadata = {
        videoId,
        filename,
        mimeType: mimeType || 'video/mp4',
        sizeBytes,
        durationSeconds: durationSeconds || 0,
        width: width || 1920,
        height: height || 1080,
        stage: 'uploading',
        stageMessage: 'Recibiendo archivo de video...',
        createdAt: Date.now(),
      };

      await writeMeta(meta);
      res.json({ videoId });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'No se pudo iniciar la subida.',
      });
    }
  });

  // 2. Receive binary chunk at exact byte offset (supports parallel concurrent chunks)
  app.post(
    '/api/videos/:videoId/upload/chunk',
    express.raw({ type: 'application/octet-stream', limit: '24mb' }),
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId);
        const sourcePath = await findSourceFile(videoId);
        if (!sourcePath) {
          res.status(404).json({ error: 'Sesión de subida no encontrada.' });
          return;
        }
        const body = req.body as Buffer;
        if (!Buffer.isBuffer(body)) {
          res.status(400).json({ error: 'Fragmento binario inválido.' });
          return;
        }

        const offsetHeader = req.headers['x-chunk-offset'];
        if (offsetHeader !== undefined) {
          const offset = Math.max(0, Number(offsetHeader) || 0);
          const fh = await fsp.open(sourcePath, 'r+');
          try {
            await fh.write(body, 0, body.length, offset);
          } finally {
            await fh.close();
          }
        } else {
          await fsp.appendFile(sourcePath, body);
        }

        res.json({ ok: true, receivedBytes: body.length });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Error guardando fragmento de video.',
        });
      }
    }
  );

  // 3. Complete upload & verify metadata with ffprobe
  app.post(
    '/api/videos/:videoId/upload/complete',
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId);
        const meta = await readMeta(videoId);
        const sourcePath = await findSourceFile(videoId);
        if (!meta || !sourcePath) {
          res.status(404).json({ error: 'Video no encontrado.' });
          return;
        }

        const probed = await probeVideo(sourcePath);
        const finalDuration = probed.durationSeconds || meta.durationSeconds;

        if (finalDuration > MAX_DURATION_SECONDS) {
          await fsp.rm(getVideoDir(videoId), { recursive: true, force: true });
          res.status(400).json({
            error:
              'El video supera la duración máxima permitida de 50 minutos.',
          });
          return;
        }

        const updated: VideoMetadata = {
          ...meta,
          durationSeconds: finalDuration,
          width: probed.width || meta.width,
          height: probed.height || meta.height,
          stage: 'idle',
          stageMessage: 'Video listo para procesar.',
        };
        await writeMeta(updated);
        res.json(updated);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo validar el video subido.',
        });
      }
    }
  );

  // 4. Start automatic Gemini analysis + parallel FFmpeg clip/thumbnail generation
  app.post(
    '/api/videos/:videoId/analyze',
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId);
        const meta = await readMeta(videoId);
        if (!meta) {
          res.status(404).json({ error: 'Video no encontrado.' });
          return;
        }

        if (
          [
            'preparing',
            'uploading_gemini',
            'processing_gemini',
            'analyzing',
            'rendering_clips',
          ].includes(meta.stage)
        ) {
          res.status(202).json(meta);
          return;
        }

        const options = req.body as AnalyzeRequest;
        const updated: VideoMetadata = {
          ...meta,
          stage: 'preparing',
          stageMessage: 'Iniciando procesamiento rápido...',
          error: undefined,
        };
        await writeMeta(updated);

        void runVideoAnalysisPipeline(videoId, options);
        res.status(202).json(updated);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo iniciar el procesamiento.',
        });
      }
    }
  );

  // 5. Poll job status
  app.get('/api/videos/:videoId/status', async (req: Request, res: Response) => {
    const videoId = String(req.params.videoId);
    const meta = await readMeta(videoId);
    if (!meta) {
      res.status(404).json({ error: 'Video no encontrado.' });
      return;
    }
    res.json(meta);
  });

  // 6. Extract crisp JPEG frame at exact timestamp (cached, supports optional width & style)
  app.get('/api/videos/:videoId/frame', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId);
      const sourcePath = await findSourceFile(videoId);
      if (!sourcePath) {
        res.status(404).json({ error: 'Video no encontrado.' });
        return;
      }

      const t = Math.max(0, Number(req.query.t) || 0);
      const w = Math.min(Math.max(Number(req.query.w) || 960, 240), 3840);
      const style = normalizeThumbnailStyle(req.query.style);
      const framesDir = path.join(getVideoDir(videoId), 'frames');
      await fsp.mkdir(framesDir, { recursive: true });

      const basePath = path.join(framesDir, `${t.toFixed(1)}_${w}.jpg`);
      await extractFrameToFile(sourcePath, basePath, t, w, w >= 1920 ? '1' : '2');

      let fileToServe = basePath;
      if (style !== 'clean') {
        const styledPath = path.join(framesDir, `${t.toFixed(1)}_${w}_${style}.jpg`);
        if (!fs.existsSync(styledPath)) {
          const styleFilter = getThumbnailStyleFilter(style);
          const tmpStyled = `${styledPath}.${crypto.randomUUID().slice(0, 6)}.tmp.jpg`;
          await runProcess(
            'ffmpeg',
            [
              '-y',
              '-i',
              basePath,
              ...(styleFilter ? ['-vf', styleFilter] : []),
              '-frames:v',
              '1',
              '-q:v',
              '1',
              tmpStyled,
            ],
            15_000
          );
          await fsp.rename(tmpStyled, styledPath);
        }
        fileToServe = styledPath;
      }

      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      fs.createReadStream(fileToServe).pipe(res);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo extraer el fotograma.',
      });
    }
  });

  // 7. Instant download for pre-rendered or on-demand clip MP4 with selectable quality
  app.get(
    '/api/videos/:videoId/clips/:clipId/download',
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId);
        const clipId = String(req.params.clipId).replace(/[^a-zA-Z0-9_-]/g, '');
        const format: ClipFormat =
          req.query.format === 'vertical' ? 'vertical' : 'original';
        const quality = normalizeQuality(req.query.quality);

        const meta = await readMeta(videoId);
        const sourcePath = await findSourceFile(videoId);
        if (!meta || !sourcePath) {
          res.status(404).json({ error: 'Clip no encontrado.' });
          return;
        }

        const clip = meta.analysis?.clips.find((c) => c.id === clipId);
        if (!clip) {
          res.status(404).json({ error: 'Clip no encontrado.' });
          return;
        }

        const start = Number(req.query.start ?? clip.startSeconds);
        const end = Number(req.query.end ?? clip.endSeconds);
        const isExactPreRendered =
          Math.abs(start - clip.startSeconds) < 0.2 &&
          Math.abs(end - clip.endSeconds) < 0.2;

        const clipsDir = path.join(getVideoDir(videoId), 'clips');
        await fsp.mkdir(clipsDir, { recursive: true });
        const cachedPath = path.join(clipsDir, `${clipId}_${format}_${quality}.mp4`);

        let fileToSend = cachedPath;
        if (!(isExactPreRendered && fs.existsSync(cachedPath))) {
          const customPath = isExactPreRendered
            ? cachedPath
            : path.join(
                clipsDir,
                `${clipId}_${format}_${quality}_${Math.round(start)}_${Math.round(end)}.mp4`
              );
          if (!fs.existsSync(customPath)) {
            await renderClipToFile(sourcePath, customPath, start, end, format, {
              threads: 2,
              quality,
            });
          }
          fileToSend = customPath;
        }

        const stat = await fsp.stat(fileToSend);
        const safeTitle = sanitizeFilenameForHeader(clip.title);
        const suffix = format === 'vertical' ? '9x16' : '16x9';
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeTitle}_${suffix}_${quality}.mp4"`
        );
        fs.createReadStream(fileToSend).pipe(res);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo descargar el clip MP4.',
        });
      }
    }
  );

  // 8. Export any custom/manual clip MP4 on demand
  app.post(
    '/api/videos/:videoId/export-clip',
    async (req: Request, res: Response) => {
      const videoId = String(req.params.videoId);
      const exportId = crypto.randomUUID().slice(0, 8);
      const outputPath = path.join(
        getVideoDir(videoId),
        `export_${exportId}.mp4`
      );

      try {
        const sourcePath = await findSourceFile(videoId);
        if (!sourcePath) {
          res.status(404).json({ error: 'Video no encontrado.' });
          return;
        }

        const { startSeconds, endSeconds, format, quality: rawQuality, title } = req.body as {
          startSeconds: number;
          endSeconds: number;
          format: ClipFormat;
          quality?: ExportQuality;
          title?: string;
        };
        const quality = normalizeQuality(rawQuality);

        await renderClipToFile(
          sourcePath,
          outputPath,
          startSeconds,
          endSeconds,
          format || 'original',
          { threads: 2, quality }
        );

        const stat = await fsp.stat(outputPath);
        const safeTitle = sanitizeFilenameForHeader(title || 'clip');
        const suffix = format === 'vertical' ? '9x16' : '16x9';
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeTitle}_${suffix}_${quality}.mp4"`
        );

        const stream = fs.createReadStream(outputPath);
        stream.on('close', () => {
          fsp.rm(outputPath, { force: true }).catch(() => {});
        });
        stream.pipe(res);
      } catch (err) {
        await fsp.rm(outputPath, { force: true }).catch(() => {});
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo exportar el clip MP4.',
        });
      }
    }
  );

  // 9b. Start asynchronous memory-safe merge job for all/selected rescued clips
  app.post(
    '/api/videos/:videoId/clips/merge',
    async (req: Request, res: Response) => {
      const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
      const mergeId = crypto.randomUUID().slice(0, 10);
      const mergesRoot = path.join(getVideoDir(videoId), 'merges');
      const mergeWorkDir = path.join(mergesRoot, mergeId);
      const statusPath = path.join(mergeWorkDir, 'status.json');

      try {
        const meta = await readMeta(videoId);
        const sourcePath = await findSourceFile(videoId);
        if (!meta || !sourcePath) {
          res.status(404).json({ error: 'Video no encontrado.' });
          return;
        }

        const body = req.body as {
          clips?: Array<{
            id?: string;
            startSeconds?: number;
            endSeconds?: number;
            title?: string;
          }>;
          format?: ClipFormat;
          quality?: ExportQuality;
          sortOrder?: 'chronological' | 'current';
        };

        const rawClips = Array.isArray(body?.clips) ? body.clips : [];
        if (rawClips.length < 2) {
          res.status(400).json({
            error: 'Se necesitan al menos 2 clips para unirlos en un solo video.',
          });
          return;
        }

        const format: ClipFormat =
          body?.format === 'vertical' ? 'vertical' : 'original';
        const quality = normalizeQuality(body?.quality);
        const maxDur = Math.max(meta.durationSeconds || 3005, 10);

        const sanitizedClips = rawClips
          .slice(0, 30)
          .map((item, idx) => {
            const rawStart = Math.max(0, Number(item.startSeconds) || 0);
            const safeStart = Math.min(rawStart, Math.max(0, maxDur - 1));
            const rawEnd = Number(item.endSeconds) || safeStart + 5;
            const safeEnd = Math.min(maxDur, Math.max(safeStart + 1, rawEnd));
            return {
              id: String(item.id || `seg_${idx}`).replace(/[^a-zA-Z0-9_-]/g, ''),
              startSeconds: safeStart,
              endSeconds: safeEnd,
              index: idx,
            };
          });

        const orderedClips =
          body?.sortOrder === 'current'
            ? sanitizedClips
            : [...sanitizedClips].sort(
                (a, b) =>
                  a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds
              );

        await fsp.rm(mergesRoot, { recursive: true, force: true }).catch(() => {});
        await fsp.mkdir(mergeWorkDir, { recursive: true });

        const initialStatus = {
          mergeId,
          status: 'processing',
          message: `Preparando ${orderedClips.length} clips para unir...`,
          completedSegments: 0,
          totalSegments: orderedClips.length,
        };
        const writeStatus = async (payload: Record<string, unknown>) => {
          const tmpStatus = `${statusPath}.${crypto.randomUUID().slice(0, 6)}.tmp`;
          await fsp
            .writeFile(tmpStatus, JSON.stringify(payload))
            .then(() => fsp.rename(tmpStatus, statusPath))
            .catch(() => fsp.rm(tmpStatus, { force: true }).catch(() => {}));
        };

        await writeStatus(initialStatus);

        // Run FFmpeg work asynchronously with concurrency = 1 to prevent memory spikes / server crashes
        void (async () => {

          try {
            const latestMeta = (await readMeta(videoId)) || meta;
            const sourceProbe = await probeVideo(sourcePath).catch(() => ({
              hasAudio: true,
              durationSeconds: latestMeta.durationSeconds,
              width: latestMeta.width,
              height: latestMeta.height,
              videoCodec: 'h264',
              audioCodec: 'aac',
            }));
            const clipsDir = path.join(getVideoDir(videoId), 'clips');
            const segmentPaths: string[] = [];

            for (let i = 0; i < orderedClips.length; i++) {
              const item = orderedClips[i];
              await writeStatus({
                mergeId,
                status: 'processing',
                message: `Preparando clip ${i + 1} de ${orderedClips.length}...`,
                completedSegments: i,
                totalSegments: orderedClips.length,
              });

              const storedClip = latestMeta.analysis?.clips.find(
                (c) => c.id === item.id
              );
              const matchesStored =
                storedClip &&
                storedClip.ready === true &&
                (storedClip.renderedQuality || 'original') === quality &&
                Math.abs(storedClip.startSeconds - item.startSeconds) < 0.25 &&
                Math.abs(storedClip.endSeconds - item.endSeconds) < 0.25;

              const preRenderedCandidate = path.join(
                clipsDir,
                `${item.id}_${format}_${quality}.mp4`
              );
              const customCachedCandidate = path.join(
                clipsDir,
                `${item.id}_${format}_${quality}_${Math.round(item.startSeconds)}_${Math.round(item.endSeconds)}.mp4`
              );

              if (matchesStored && fs.existsSync(preRenderedCandidate)) {
                segmentPaths.push(preRenderedCandidate);
                continue;
              }
              if (fs.existsSync(customCachedCandidate)) {
                segmentPaths.push(customCachedCandidate);
                continue;
              }

              const tempSegPath = path.join(
                mergeWorkDir,
                `seg_${String(i).padStart(2, '0')}.mp4`
              );
              await renderClipToFile(
                sourcePath,
                tempSegPath,
                item.startSeconds,
                item.endSeconds,
                format,
                { threads: 2, hasAudio: sourceProbe.hasAudio, quality }
              );
              segmentPaths.push(tempSegPath);
            }

            await writeStatus({
              mergeId,
              status: 'processing',
              message: 'Uniendo y verificando el archivo MP4...',
              completedSegments: orderedClips.length,
              totalSegments: orderedClips.length,
            });

            const tsFiles: string[] = [];
            const listPath = path.join(mergeWorkDir, 'concat_ts_list.txt');
            const tmpMergedPath = path.join(mergeWorkDir, 'merged.tmp.mp4');
            const mergedPath = path.join(mergeWorkDir, 'merged.mp4');
            let mergedOk = false;

            // Stage A: Ultra-fast lossless MPEG-TS bitstream concatenation + full decode integrity check
            try {
              for (let i = 0; i < segmentPaths.length; i++) {
                const segProbe = await probeVideo(segmentPaths[i]);
                if (!segProbe.hasAudio || segProbe.videoCodec !== 'h264') {
                  throw new Error('Incompatible segment stream for TS copy');
                }
                const tsPath = path.join(
                  mergeWorkDir,
                  `part_${String(i).padStart(2, '0')}.ts`
                );
                await runProcess(
                  'ffmpeg',
                  [
                    '-y',
                    '-i',
                    segmentPaths[i],
                    '-c',
                    'copy',
                    '-bsf:v',
                    'h264_mp4toannexb',
                    '-f',
                    'mpegts',
                    tsPath,
                  ],
                  120_000
                );
                tsFiles.push(tsPath);
              }

              const listBody = tsFiles
                .map((tsPath) => `file '${tsPath.replace(/'/g, "'\\''")}'`)
                .join('\n');
              await fsp.writeFile(listPath, `${listBody}\n`, 'utf-8');

              await runProcess(
                'ffmpeg',
                [
                  '-y',
                  '-f',
                  'concat',
                  '-safe',
                  '0',
                  '-i',
                  listPath,
                  '-c',
                  'copy',
                  '-bsf:a',
                  'aac_adtstoasc',
                  '-movflags',
                  '+faststart',
                  tmpMergedPath,
                ],
                5 * 60 * 1000
              );

              await verifyMp4Playable(tmpMergedPath);
              mergedOk = true;
            } catch {
              await fsp.rm(tmpMergedPath, { force: true }).catch(() => {});
            }

            // Stage B: Bulletproof filter_complex concat re-encode fallback (handles mixed FPS/res/audio at selected quality)
            if (!mergedOk) {
              const qCfg = getQualityVideoConfig(quality);
              const fallbackDims =
                format === 'vertical'
                  ? quality === '720p'
                    ? { w: 720, h: 1280 }
                    : { w: 1080, h: 1920 }
                  : quality === '720p'
                  ? { w: 1280, h: 720 }
                  : { w: 1920, h: 1080 };
              const filterParts: string[] = [];
              const concatInputs: string[] = [];

              for (let i = 0; i < segmentPaths.length; i++) {
                const segProbe = await probeVideo(segmentPaths[i]).catch(() => ({
                  hasAudio: true,
                  durationSeconds: 5,
                }));
                filterParts.push(
                  `[${i}:v]scale=${fallbackDims.w}:${fallbackDims.h}:force_original_aspect_ratio=decrease,pad=${fallbackDims.w}:${fallbackDims.h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`
                );
                if (segProbe.hasAudio) {
                  filterParts.push(
                    `[${i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a${i}]`
                  );
                } else {
                  const segDur = Math.max(1, segProbe.durationSeconds || 5).toFixed(2);
                  filterParts.push(
                    `anullsrc=channel_layout=stereo:sample_rate=48000:d=${segDur}[a${i}]`
                  );
                }
                concatInputs.push(`[v${i}][a${i}]`);
              }

              filterParts.push(
                `${concatInputs.join('')}concat=n=${segmentPaths.length}:v=1:a=1[outv][outa]`
              );

              await runProcess(
                'ffmpeg',
                [
                  '-y',
                  ...segmentPaths.flatMap((p) => ['-i', p]),
                  '-filter_complex',
                  filterParts.join(';'),
                  '-map',
                  '[outv]',
                  '-map',
                  '[outa]',
                  '-c:v',
                  'libx264',
                  '-preset',
                  'ultrafast',
                  '-tune',
                  'zerolatency',
                  '-crf',
                  qCfg.crf,
                  '-pix_fmt',
                  'yuv420p',
                  '-threads',
                  '2',
                  '-max_muxing_queue_size',
                  '1024',
                  '-c:a',
                  'aac',
                  '-b:a',
                  qCfg.audioBitrate,
                  '-ar',
                  '48000',
                  '-ac',
                  '2',
                  '-movflags',
                  '+faststart',
                  tmpMergedPath,
                ],
                10 * 60 * 1000
              );

              await verifyMp4Playable(tmpMergedPath);
            }

            await fsp.rename(tmpMergedPath, mergedPath);

            await Promise.all([
              fsp.rm(listPath, { force: true }).catch(() => {}),
              ...tsFiles.map((p) => fsp.rm(p, { force: true }).catch(() => {})),
              ...segmentPaths
                .filter((p) => p.startsWith(mergeWorkDir))
                .map((p) => fsp.rm(p, { force: true }).catch(() => {})),
            ]);

            const stat = await fsp.stat(mergedPath);
            const probedMerged = await probeVideo(mergedPath).catch(() => ({
              durationSeconds: orderedClips.reduce(
                (sum, c) => sum + (c.endSeconds - c.startSeconds),
                0
              ),
              width: 0,
              height: 0,
              hasAudio: true,
              videoCodec: 'h264',
              audioCodec: 'aac',
            }));

            const baseName = sanitizeFilenameForHeader(
              path.parse(meta.filename).name
            );
            const suffix = format === 'vertical' ? '9x16' : '16x9';
            const downloadFilename = `${baseName}_clips_unidos_${suffix}_${quality}.mp4`;

            await writeStatus({
              mergeId,
              status: 'completed',
              message: 'Video unido listo.',
              filename: downloadFilename,
              sizeBytes: stat.size,
              clipCount: orderedClips.length,
              totalDurationSeconds: probedMerged.durationSeconds,
              format,
              quality,
              previewUrl: `/api/videos/${videoId}/merges/${mergeId}`,
              downloadUrl: `/api/videos/${videoId}/merges/${mergeId}?download=1&name=${encodeURIComponent(downloadFilename)}`,
            });
          } catch (bgErr) {
            await writeStatus({
              mergeId,
              status: 'error',
              error:
                bgErr instanceof Error
                  ? bgErr.message
                  : 'No se pudieron unir los clips en un solo MP4.',
            });
          }
        })();

        res.status(202).json(initialStatus);
      } catch (err) {
        await fsp.rm(mergeWorkDir, { recursive: true, force: true }).catch(() => {});
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudieron unir los clips en un solo MP4.',
        });
      }
    }
  );

  // 9c. Poll merge job status
  app.get(
    '/api/videos/:videoId/merges/:mergeId/status',
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
        const mergeId = String(req.params.mergeId).replace(/[^a-zA-Z0-9_-]/g, '');
        const statusPath = path.join(
          getVideoDir(videoId),
          'merges',
          mergeId,
          'status.json'
        );
        if (!fs.existsSync(statusPath)) {
          res.status(404).json({ error: 'Proceso de unión no encontrado.' });
          return;
        }
        const raw = await fsp.readFile(statusPath, 'utf-8');
        res.json(JSON.parse(raw));
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Error consultando el estado de unión.',
        });
      }
    }
  );

  // 9d. Stream or download merged MP4 video (supports HTTP Range for preview scrubbing)
  app.get(
    '/api/videos/:videoId/merges/:mergeId',
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
        const mergeId = String(req.params.mergeId).replace(/[^a-zA-Z0-9_-]/g, '');
        const mergedPath = path.join(
          getVideoDir(videoId),
          'merges',
          mergeId,
          'merged.mp4'
        );

        if (!fs.existsSync(mergedPath)) {
          res.status(404).json({ error: 'Video unido no encontrado o expirado.' });
          return;
        }

        const stat = await fsp.stat(mergedPath);
        if (stat.size < 1024) {
          res.status(500).json({ error: 'El video unido está dañado o incompleto.' });
          return;
        }

        const isDownload = req.query.download === '1';
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');

        if (isDownload) {
          const requestedName =
            typeof req.query.name === 'string' && req.query.name
              ? sanitizeFilenameForHeader(path.parse(req.query.name).name) + '.mp4'
              : 'clips_unidos.mp4';
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${requestedName}"`
          );
          res.setHeader('Content-Length', String(stat.size));
          fs.createReadStream(mergedPath).pipe(res);
          return;
        }

        res.sendFile(mergedPath);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo cargar el video unido.',
        });
      }
    }
  );

  // 10. Download any single video capture/miniatura directly as MP4 with quality & style
  app.get('/api/videos/:videoId/frame-mp4', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
      const sourcePath = await findSourceFile(videoId);
      if (!sourcePath) {
        res.status(404).json({ error: 'Video no encontrado.' });
        return;
      }

      const t = Math.max(0, Number(req.query.t) || 0);
      const rawAspect = String(req.query.aspect || '16:9');
      const aspect: AspectPreset =
        rawAspect === '9:16' || rawAspect === '1:1' ? rawAspect : '16:9';
      const quality = normalizeQuality(req.query.quality);
      const style = normalizeThumbnailStyle(req.query.style);
      const aspectKey = aspect.replace(':', 'x');
      const qCfg = getQualityVideoConfig(quality);

      const framesDir = path.join(getVideoDir(videoId), 'frames');
      await fsp.mkdir(framesDir, { recursive: true });

      const framePath = path.join(framesDir, `${t.toFixed(1)}_${qCfg.maxFrameWidth}.jpg`);
      await extractFrameToFile(sourcePath, framePath, t, qCfg.maxFrameWidth, qCfg.jpegQ);

      const mp4Path = path.join(framesDir, `${t.toFixed(1)}_${aspectKey}_${quality}_${style}.mp4`);
      if (!fs.existsSync(mp4Path)) {
        await renderImageToMp4(framePath, mp4Path, aspect, 4, quality, style);
      }

      const stat = await fsp.stat(mp4Path);
      const safeName = sanitizeFilenameForHeader(
        typeof req.query.name === 'string' && req.query.name
          ? req.query.name
          : `captura_${formatTimecode(t).replace(/:/g, '-')}`
      );
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}_${aspectKey}_${quality}.mp4"`
      );
      fs.createReadStream(mp4Path).pipe(res);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo exportar la captura en MP4.',
      });
    }
  });

  // 10a. Download any single video capture/miniatura as PNG (lossless) or JPG (max quality) with style & quality
  app.get('/api/videos/:videoId/frame-image', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
      const sourcePath = await findSourceFile(videoId);
      if (!sourcePath) {
        res.status(404).json({ error: 'Video no encontrado.' });
        return;
      }

      const t = Math.max(0, Number(req.query.t) || 0);
      const rawAspect = String(req.query.aspect || '16:9');
      const aspect: AspectPreset =
        rawAspect === '9:16' || rawAspect === '1:1' ? rawAspect : '16:9';
      const quality = normalizeQuality(req.query.quality);
      const style = normalizeThumbnailStyle(req.query.style);
      const isPng = req.query.format === 'png';
      const ext = isPng ? 'png' : 'jpg';
      const aspectKey = aspect.replace(':', 'x');
      const qCfg = getQualityVideoConfig(quality);

      const framesDir = path.join(getVideoDir(videoId), 'frames');
      await fsp.mkdir(framesDir, { recursive: true });

      const baseFramePath = path.join(framesDir, `${t.toFixed(1)}_${qCfg.maxFrameWidth}.jpg`);
      await extractFrameToFile(sourcePath, baseFramePath, t, qCfg.maxFrameWidth, '1');

      const outImagePath = path.join(
        framesDir,
        `${t.toFixed(1)}_${aspectKey}_${quality}_${style}.${ext}`
      );
      if (!fs.existsSync(outImagePath)) {
        await renderStyledFrameFile(baseFramePath, outImagePath, aspect, quality, style, isPng);
      }

      const stat = await fsp.stat(outImagePath);
      const safeName = sanitizeFilenameForHeader(
        typeof req.query.name === 'string' && req.query.name
          ? req.query.name
          : `miniatura_${formatTimecode(t).replace(/:/g, '-')}`
      );
      res.setHeader('Content-Type', isPng ? 'image/png' : 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}_${aspectKey}_${quality}.${ext}"`
      );
      fs.createReadStream(outImagePath).pipe(res);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo exportar la miniatura.',
      });
    }
  });

  // 10b. Combine multiple miniaturas into a crisp collage image (PNG and JPG) with style & quality
  app.post(
    '/api/videos/:videoId/thumbnails/collage',
    async (req: Request, res: Response) => {
      const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
      const collageId = crypto.randomUUID().slice(0, 10);
      const collagesRoot = path.join(getVideoDir(videoId), 'collages');
      const collageWorkDir = path.join(collagesRoot, collageId);

      try {
        const meta = await readMeta(videoId);
        const sourcePath = await findSourceFile(videoId);
        if (!meta || !sourcePath) {
          res.status(404).json({ error: 'Video no encontrado.' });
          return;
        }

        const body = req.body as {
          thumbnails?: Array<{
            id?: string;
            timestampSeconds?: number;
            label?: string;
          }>;
          aspect?: AspectPreset;
          quality?: ExportQuality;
          style?: ThumbnailStyle;
        };

        const rawThumbs = Array.isArray(body?.thumbnails) ? body.thumbnails : [];
        if (rawThumbs.length < 2) {
          res.status(400).json({
            error: 'Se necesitan al menos 2 miniaturas para crear un collage.',
          });
          return;
        }

        const rawAspect = String(body?.aspect || '16:9');
        const aspect: AspectPreset =
          rawAspect === '9:16' || rawAspect === '1:1' ? rawAspect : '16:9';
        const quality = normalizeQuality(body?.quality);
        const style = normalizeThumbnailStyle(body?.style);
        const qCfg = getQualityVideoConfig(quality);
        const aspectKey = aspect.replace(':', 'x');
        const maxDur = Math.max(meta.durationSeconds || 3005, 1);

        const items = rawThumbs.slice(0, 12).map((t) => ({
          timestampSeconds: Math.min(
            maxDur,
            Math.max(0, Number(t.timestampSeconds) || 0)
          ),
        }));

        await fsp.rm(collagesRoot, { recursive: true, force: true }).catch(() => {});
        await fsp.mkdir(collageWorkDir, { recursive: true });
        const framesDir = path.join(getVideoDir(videoId), 'frames');
        await fsp.mkdir(framesDir, { recursive: true });

        const framePaths: string[] = new Array(items.length);
        await runWithConcurrency(
          items.map((item, idx) => ({ item, idx })),
          3,
          async ({ item, idx }) => {
            const framePath = path.join(
              framesDir,
              `${item.timestampSeconds.toFixed(1)}_${qCfg.maxFrameWidth}.jpg`
            );
            await extractFrameToFile(
              sourcePath,
              framePath,
              item.timestampSeconds,
              qCfg.maxFrameWidth,
              '1'
            );
            framePaths[idx] = framePath;
          }
        );

        const collageJpgPath = path.join(collageWorkDir, 'collage.jpg');
        const collagePngPath = path.join(collageWorkDir, 'collage.png');
        const { jpgBytes, pngBytes } = await renderCollageImages(
          framePaths,
          collageJpgPath,
          collagePngPath,
          aspect,
          quality,
          style
        );

        const baseName = sanitizeFilenameForHeader(
          path.parse(meta.filename).name
        );
        const jpgFilename = `${baseName}_collage_${aspectKey}_${quality}_${style}.jpg`;
        const pngFilename = `${baseName}_collage_${aspectKey}_${quality}_${style}.png`;

        res.json({
          collageId,
          thumbCount: items.length,
          aspect,
          quality,
          style,
          previewUrl: `/api/videos/${videoId}/collages/${collageId}?format=jpg`,
          jpg: {
            filename: jpgFilename,
            sizeBytes: jpgBytes,
            downloadUrl: `/api/videos/${videoId}/collages/${collageId}?format=jpg&download=1&name=${encodeURIComponent(jpgFilename)}`,
          },
          png: {
            filename: pngFilename,
            sizeBytes: pngBytes,
            downloadUrl: `/api/videos/${videoId}/collages/${collageId}?format=png&download=1&name=${encodeURIComponent(pngFilename)}`,
          },
        });
      } catch (err) {
        await fsp.rm(collageWorkDir, { recursive: true, force: true }).catch(() => {});
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo crear el collage de miniaturas.',
        });
      }
    }
  );

  // 10c. Serve or download generated thumbnail collage in PNG or JPG
  app.get(
    '/api/videos/:videoId/collages/:collageId',
    async (req: Request, res: Response) => {
      try {
        const videoId = String(req.params.videoId).replace(/[^a-zA-Z0-9_-]/g, '');
        const collageId = String(req.params.collageId).replace(/[^a-zA-Z0-9_-]/g, '');
        const isPng = req.query.format === 'png';
        const ext = isPng ? 'png' : 'jpg';
        const collagePath = path.join(
          getVideoDir(videoId),
          'collages',
          collageId,
          `collage.${ext}`
        );

        if (!fs.existsSync(collagePath)) {
          res.status(404).json({ error: 'Collage no encontrado o expirado.' });
          return;
        }

        if (req.query.download === '1') {
          const requestedName =
            typeof req.query.name === 'string' && req.query.name
              ? `${sanitizeFilenameForHeader(path.parse(req.query.name).name)}.${ext}`
              : `collage_miniaturas.${ext}`;
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${requestedName}"`
          );
        }

        res.setHeader('Content-Type', isPng ? 'image/png' : 'image/jpeg');
        res.sendFile(collagePath);
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'No se pudo cargar el collage.',
        });
      }
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    void Promise.allSettled([
      vite.transformRequest('/src/main.tsx'),
      vite.transformRequest('/src/App.tsx'),
      vite.transformRequest('/src/index.css'),
    ]);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Metraje studio server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
