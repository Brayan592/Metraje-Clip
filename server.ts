import 'dotenv/config';
import express, { Request, Response } from 'express';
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
  MediaResolution,
  FileState,
  createPartFromUri,
} from '@google/genai';
import type {
  AnalyzeRequest,
  AnalyzedClip,
  AnalyzedThumbnail,
  VideoAnalysisResult,
  VideoChapter,
  VideoMetadata,
} from './src/types/studio.ts';

const PORT = Number(process.env.PORT) || 3000;
const WORKSPACE_ROOT = path.join(os.tmpdir(), 'metraje-studio');
const MAX_DURATION_SECONDS = 3005; // 50 minutes + 5s rounding margin
const MAX_FILE_SIZE_BYTES = 4.5 * 1024 * 1024 * 1024; // 4.5 GB
const PROXY_SIZE_THRESHOLD_BYTES = 75 * 1024 * 1024; // 75 MB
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
  await fsp.writeFile(getMetaPath(meta.videoId), JSON.stringify(meta, null, 2));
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
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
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
}> {
  const { stdout } = await runProcess(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height:format=duration',
      '-of',
      'json',
      filePath,
    ],
    30_000
  );
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{ width?: number; height?: number }>;
    format?: { duration?: string };
  };
  const stream = parsed.streams?.[0];
  const durationSeconds = Number(parsed.format?.duration || 0);
  return {
    durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
    width: stream?.width || 1920,
    height: stream?.height || 1080,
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
  const extFromName = path.extname(filename).toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (extFromName && extFromName.length <= 6) {
    return extFromName;
  }
  if (mimeType.includes('webm')) return '.webm';
  if (mimeType.includes('quicktime')) return '.mov';
  if (mimeType.includes('matroska')) return '.mkv';
  return '.mp4';
}

function sanitizeFilenameForHeader(name: string): string {
  return name.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_').slice(0, 60) || 'clip';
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

async function runVideoAnalysisPipeline(
  videoId: string,
  options: AnalyzeRequest
): Promise<void> {
  const dir = getVideoDir(videoId);
  const proxyPath = path.join(dir, 'analysis_proxy.mp4');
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

    const stat = await fsp.stat(sourcePath);
    let uploadPath = sourcePath;
    let uploadMimeType = meta.mimeType || 'video/mp4';

    const needsProxy =
      stat.size > PROXY_SIZE_THRESHOLD_BYTES ||
      !['video/mp4', 'video/webm', 'video/quicktime'].includes(uploadMimeType);

    if (needsProxy) {
      await updateStage(
        'preparing',
        'Optimizando copia ligera para analizar audio e imagen completos...'
      );
      const targetFps = meta.durationSeconds > 1500 ? '1' : '2';
      await runProcess(
        'ffmpeg',
        [
          '-y',
          '-i',
          sourcePath,
          '-vf',
          `scale='min(854,iw)':-2,fps=${targetFps}`,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '31',
          '-c:a',
          'aac',
          '-b:a',
          '64k',
          '-movflags',
          '+faststart',
          proxyPath,
        ],
        20 * 60 * 1000
      );
      uploadPath = proxyPath;
      uploadMimeType = 'video/mp4';
    } else {
      await updateStage('preparing', 'Preparando archivo de video para análisis...');
    }

    await updateStage(
      'uploading_gemini',
      'Transfiriendo video al motor de análisis multimodal...'
    );

    const uploadedFile = await ai.files.upload({
      file: uploadPath,
      config: {
        mimeType: uploadMimeType,
        displayName: meta.filename,
      },
    });

    if (!uploadedFile.name) {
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
      await new Promise((r) => setTimeout(r, 3000));
      fileStatus = await ai.files.get({ name: geminiFileName });
    }

    if (fileStatus.state === FileState.FAILED || !fileStatus.uri) {
      throw new Error(
        'El motor de análisis no pudo procesar este formato de video.'
      );
    }

    await updateStage(
      'analyzing',
      'Detectando los mejores clips, ganchos y momentos para miniaturas...'
    );

    const totalSec = Math.max(1, Math.round(meta.durationSeconds));
    const totalFormatted = formatTimecode(totalSec);
    const wantsClips = options.mode === 'both' || options.mode === 'clips';
    const wantsThumbs =
      options.mode === 'both' || options.mode === 'thumbnails';
    const clipCount = wantsClips ? Math.min(Math.max(options.clipCount || 6, 2), 14) : 0;
    const thumbCount = wantsThumbs
      ? Math.min(Math.max(options.thumbnailCount || 6, 2), 12)
      : 0;

    const focusInstruction = options.focusPrompt?.trim()
      ? `Enfoque especial solicitado por el creador: "${options.focusPrompt.trim()}". Prioriza este criterio al elegir clips y miniaturas.`
      : 'Prioriza momentos con ganchos fuertes, ideas claras, emociones genuinas, humor, datos sorprendentes o cambios visuales atractivos.';

    const formatInstruction =
      options.clipFormat === 'vertical'
        ? 'Los clips se exportarán en formato vertical (9:16 para Reels/Shorts/TikTok), así que prioriza momentos donde el sujeto o acción principal funcione bien centrado.'
        : 'Los clips se exportarán en su formato original (16:9 / horizontal).';

    const promptText = `Eres un director editorial y editor de video experto. Analiza el video completo (duración total: ${totalSec} segundos, es decir ${totalFormatted}) de principio a fin.
${focusInstruction}
${formatInstruction}

Reglas estrictas:
1. Todos los tiempos (startSeconds, endSeconds, timestampSeconds) deben ser números en segundos dentro del rango [0, ${totalSec}].
2. Distribuye los hallazgos a lo largo de TODO el video (inicio, desarrollo y cierre), no solo en los primeros minutos.
3. Cada clip debe tener una duración útil entre 15 y 75 segundos (o proporcional si el video dura menos de 60 segundos), con inicio y fin limpios sin cortar frases a la mitad.
4. Devuelve exactamente ${clipCount} clips (si es > 0) y exactamente ${thumbCount} miniaturas (si es > 0), además de un resumen breve, temas principales y capítulos cronológicos.
5. Todo el texto debe estar en español natural y claro. Los títulos de miniatura (titleHook) deben ser cortos y potentes (2 a 5 palabras máximo).`;

    const mediaResolution =
      totalSec > 900
        ? MediaResolution.MEDIA_RESOLUTION_LOW
        : MediaResolution.MEDIA_RESOLUTION_MEDIUM;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [
        createPartFromUri(
          fileStatus.uri,
          fileStatus.mimeType || uploadMimeType
        ),
        promptText,
      ],
      config: {
        mediaResolution,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: 'Resumen general del video en 2 o 3 oraciones en español.',
            },
            topics: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Lista de 3 a 6 temas clave tratados en el video.',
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
            thumbnails: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  timestampSeconds: { type: Type.NUMBER },
                  titleHook: { type: Type.STRING },
                  visualDescription: { type: Type.STRING },
                  whyItWorks: { type: Type.STRING },
                  suggestedAccentColor: { type: Type.STRING },
                },
                required: [
                  'timestampSeconds',
                  'titleHook',
                  'visualDescription',
                  'whyItWorks',
                  'suggestedAccentColor',
                ],
              },
            },
          },
          required: ['summary', 'topics', 'chapters', 'clips', 'thumbnails'],
        },
      },
    });

    const rawText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawText) as Partial<VideoAnalysisResult>;

    const clamp = (n: number, min: number, max: number) =>
      Math.min(Math.max(Number.isFinite(n) ? n : min, min), max);

    const normalizedChapters: VideoChapter[] = (parsed.chapters || [])
      .map((ch) => {
        const start = Math.round(clamp(ch.startSeconds, 0, Math.max(0, totalSec - 1)));
        const end = Math.round(clamp(ch.endSeconds, start + 1, totalSec));
        return {
          title: ch.title || 'Capítulo',
          startSeconds: start,
          endSeconds: end,
          summary: ch.summary || '',
        };
      })
      .sort((a, b) => a.startSeconds - b.startSeconds);

    const normalizedClips: AnalyzedClip[] = wantsClips
      ? (parsed.clips || []).map((c, idx) => {
          const start = Math.round(clamp(c.startSeconds, 0, Math.max(0, totalSec - 2)));
          const minEnd = Math.min(totalSec, start + 3);
          const end = Math.round(clamp(c.endSeconds, minEnd, totalSec));
          return {
            id: `clip-${idx + 1}-${crypto.randomUUID().slice(0, 6)}`,
            title: c.title || `Clip ${idx + 1}`,
            startSeconds: start,
            endSeconds: end,
            category: c.category || 'Momento clave',
            reason: c.reason || '',
            hookLine: c.hookLine || '',
            suggestedCaption: c.suggestedCaption || '',
          };
        })
      : [];

    const normalizedThumbnails: AnalyzedThumbnail[] = wantsThumbs
      ? (parsed.thumbnails || []).map((t, idx) => ({
          id: `thumb-${idx + 1}-${crypto.randomUUID().slice(0, 6)}`,
          timestampSeconds: Number(clamp(t.timestampSeconds, 0, Math.max(0, totalSec - 0.5)).toFixed(1)),
          titleHook: t.titleHook || 'Momento clave',
          visualDescription: t.visualDescription || '',
          whyItWorks: t.whyItWorks || '',
          suggestedAccentColor: /^#[0-9a-fA-F]{6}$/.test(t.suggestedAccentColor || '')
            ? t.suggestedAccentColor
            : '#3B82F6',
        }))
      : [];

    const finalAnalysis: VideoAnalysisResult = {
      summary: parsed.summary || 'Análisis completado.',
      topics: (parsed.topics || []).slice(0, 8),
      chapters: normalizedChapters,
      clips: normalizedClips,
      thumbnails: normalizedThumbnails,
    };

    await updateStage('completed', 'Análisis listo.', {
      analysis: finalAnalysis,
      error: undefined,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Error inesperado al analizar el video.';
    await updateStage('error', 'No se pudo completar el análisis.', {
      error: message,
    });
  } finally {
    await fsp.rm(proxyPath, { force: true }).catch(() => {});
    if (ai && geminiFileName) {
      await ai.files.delete({ name: geminiFileName }).catch(() => {});
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // 1. Initialize chunked video upload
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

      const ext = getSafeExtension(filename, mimeType || 'video/mp4');
      const sourcePath = path.join(dir, `source${ext}`);
      await fsp.writeFile(sourcePath, Buffer.alloc(0));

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
          err instanceof Error
            ? err.message
            : 'No se pudo iniciar la subida.',
      });
    }
  });

  // 2. Receive binary chunk (up to 16 MB per chunk to bypass proxy limits)
  app.post(
    '/api/videos/:videoId/upload/chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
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
        await fsp.appendFile(sourcePath, body);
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
  app.post('/api/videos/:videoId/upload/complete', async (req: Request, res: Response) => {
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
          error: 'El video supera la duración máxima permitida de 50 minutos.',
        });
        return;
      }

      const updated: VideoMetadata = {
        ...meta,
        durationSeconds: finalDuration,
        width: probed.width || meta.width,
        height: probed.height || meta.height,
        stage: 'idle',
        stageMessage: 'Video listo para analizar.',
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
  });

  // 4. Start asynchronous Gemini video analysis
  app.post('/api/videos/:videoId/analyze', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId);
      const meta = await readMeta(videoId);
      if (!meta) {
        res.status(404).json({ error: 'Video no encontrado.' });
        return;
      }

      if (
        meta.stage === 'preparing' ||
        meta.stage === 'uploading_gemini' ||
        meta.stage === 'processing_gemini' ||
        meta.stage === 'analyzing'
      ) {
        res.status(202).json(meta);
        return;
      }

      const options = req.body as AnalyzeRequest;
      const updated: VideoMetadata = {
        ...meta,
        stage: 'preparing',
        stageMessage: 'Iniciando análisis del video...',
        error: undefined,
      };
      await writeMeta(updated);

      // Run in background without blocking HTTP response
      void runVideoAnalysisPipeline(videoId, options);
      res.status(202).json(updated);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo iniciar el análisis.',
      });
    }
  });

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

  // 6. Extract crisp JPEG frame at exact timestamp (cached)
  app.get('/api/videos/:videoId/frame', async (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId);
      const sourcePath = await findSourceFile(videoId);
      if (!sourcePath) {
        res.status(404).json({ error: 'Video no encontrado.' });
        return;
      }

      const t = Math.max(0, Number(req.query.t) || 0);
      const w = Math.min(Math.max(Number(req.query.w) || 960, 240), 1920);
      const cacheKey = `${t.toFixed(1)}_${w}.jpg`;
      const framePath = path.join(getVideoDir(videoId), 'frames', cacheKey);

      try {
        await fsp.access(framePath);
      } catch {
        await runProcess(
          'ffmpeg',
          [
            '-y',
            '-ss',
            t.toFixed(2),
            '-i',
            sourcePath,
            '-frames:v',
            '1',
            '-vf',
            `scale='min(${w},iw)':-2`,
            '-q:v',
            '2',
            framePath,
          ],
          20_000
        );
      }

      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      fs.createReadStream(framePath).pipe(res);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo extraer el fotograma.',
      });
    }
  });

  // 7. Export trimmed MP4 clip from original HD source
  app.post('/api/videos/:videoId/export-clip', async (req: Request, res: Response) => {
    const videoId = String(req.params.videoId);
    const exportId = crypto.randomUUID().slice(0, 8);
    const outputPath = path.join(getVideoDir(videoId), `export_${exportId}.mp4`);

    try {
      const sourcePath = await findSourceFile(videoId);
      if (!sourcePath) {
        res.status(404).json({ error: 'Video no encontrado.' });
        return;
      }

      const { startSeconds, endSeconds, format, title } = req.body as {
        startSeconds: number;
        endSeconds: number;
        format: 'original' | 'vertical';
        title?: string;
      };

      const start = Math.max(0, Number(startSeconds) || 0);
      const end = Math.max(start + 1, Number(endSeconds) || start + 5);
      const duration = Math.min(end - start, 300); // max 5-min clip export

      const args = [
        '-y',
        '-ss',
        start.toFixed(2),
        '-i',
        sourcePath,
        '-t',
        duration.toFixed(2),
      ];

      if (format === 'vertical') {
        args.push(
          '-vf',
          "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)':(iw-ow)/2:(ih-oh)/2,scale=1080:1920:flags=lanczos"
        );
      } else {
        args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
      }

      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '20',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        outputPath
      );

      await runProcess('ffmpeg', args, 5 * 60 * 1000);

      const safeTitle = sanitizeFilenameForHeader(title || 'clip');
      const suffix = format === 'vertical' ? '9x16' : '16x9';
      const downloadName = `${safeTitle}_${suffix}.mp4`;

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${downloadName}"`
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
  });

  // Frontend serving (Vite middleware in dev, static dist in production)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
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
