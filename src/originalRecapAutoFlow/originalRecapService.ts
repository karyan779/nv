import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { Modality, type GoogleGenAI } from '@google/genai';
import {
  formatVoiceLineProgressLabel,
  isApiKeyQuotaOrLimitError,
  resolveBrandGridCoords
} from '../utils/recapEngine.ts';
import {
  executeOriginalRecapWithGeminiKeyPool,
  isModelFallbackEligibleError,
  parseGeminiApiKeyList
} from './geminiKeyPoolRotator.ts';
import {
  ORIGINAL_RECAP_FLOW_STAGES,
  INVALID_JSON_RETRY_PROMPT,
  resolveOriginalRecapModelChain,
  buildStage1SceneObserverPrompt,
  buildStage2MasterArchitectPrompt,
  buildStage4LeadScriptwriterPrompt,
  planStage4ScriptChunks,
  buildStage4ChunkScriptwriterPrompt,
  mergeStage4ChunkSentences,
  buildStage5SentenceEditorPrompt,
  buildStage6SceneMatchPrompt,
  buildStage11SubtitleTranslatePrompt,
  resolveSentenceBounds,
  splitSourceVideoIntoWindows,
  parseStrictJsonResponse,
  convertWindowBeatsToAbsolute,
  mergeChronologicalBeatLogs,
  formatObservedBeatLogsText,
  sanitizeSpokenSentenceText,
  sanitizeSeriesContinuityContext,
  validateGeneratedSentences,
  validateSceneMatchCandidate,
  normalizeAiSceneMatchCandidate,
  findNonOverlappingFallbackVisualRange,
  isLowImportanceOrFillerBeat,
  createSceneMatchFallback,
  computeVoiceoverTempoMatch,
  computeTargetDurationPaceFactor,
  enforceTargetSentenceBudget,
  computeVisualClipSyncPlan,
  buildAtempoFilterChain,
  estimateSpeechDurationSec,
  isOriginalTargetLength,
  buildOriginalFullDurationPlan,
  buildOriginalClipTimingFilter,
  buildOriginalContiguousSceneMatches,
  buildAudioMixFilterGraph,
  buildSubtitleTimeline,
  buildSubtitleAssText,
  resolveOriginalRecapVoiceSpec,
  sanitizeTextForTtsRetry,
  extractBase64AudioFromGeminiResponse,
  parseFfmpegSilenceIntervals,
  computeBatchSentenceSplitPoints,
  buildOriginalRecapVideoEditFilters,
  resolveVideoEditContentRect,
  resolveSafeRenderOutputFps,
  resolveSafeWorkingDimensions,
  resolveFfmpegRenderSpeedProfile,
  buildDirectContiguousVideoFilter,
  isContiguousFullSourceTimeline,
  type OriginalRecapInput,
  type OriginalRecapEditSettings,
  type OriginalRecapResult,
  type AnalysisWindow,
  type AbsoluteSceneBeat,
  type SceneObserverOutput,
  type MasterStoryBlueprint,
  type Stage4ScriptChunkPlan,
  type GeneratedSentenceItem,
  type SceneMatchResult,
  type SceneMatchItem,
  type TimeRange,
  type VoiceoverTimelineItem,
  type AudioMixSummary,
  type SubtitleTimelineItem,
  type FlowStageStatus
} from './promptsAndRules.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ORIGINAL_RECAP_WORK_DIR = '/tmp/sw_recap_jobs';
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const FONTS_DIR = path.join(PROJECT_ROOT, 'public', 'fonts');

const originalRecapPangoMeasureCache = new Map<string, { w: number; h: number }>();

/**
 * Batch-measures exact pixel bounding boxes for Burmese/multilingual cues using PangoCairo
 * so Pro Director Flow ASS rounded pill boxes hug every subtitle cleanly without wide square wings.
 */
export function measureOriginalRecapCueBoxesWithPango(
  texts: string[],
  pangoPx: number,
  maxTextWidthPx: number,
  pangoFontDesc = 'Padauk Bold'
): Array<{ w: number; h: number }> {
  if (!texts.length) return [];
  const safeMaxW = Math.max(120, Math.round(maxTextWidthPx));
  const safePx = Math.max(12, Math.round(pangoPx));
  const results: Array<{ w: number; h: number } | null> = new Array(texts.length).fill(null);
  const uncachedIndices: number[] = [];
  const uncachedTexts: string[] = [];

  for (let i = 0; i < texts.length; i++) {
    const key = `${pangoFontDesc}|${safePx}|${safeMaxW}|${texts[i]}`;
    const cached = originalRecapPangoMeasureCache.get(key);
    if (cached) {
      results[i] = cached;
    } else {
      uncachedIndices.push(i);
      uncachedTexts.push(texts[i]);
    }
  }

  if (uncachedTexts.length === 0) {
    return results as Array<{ w: number; h: number }>;
  }

  try {
    const pyCode = `
import ctypes, json, os, sys
data = json.loads(sys.stdin.read())
texts = data["texts"]
font_px = max(12, int(data["fontPx"]))
max_w = max(120, int(data["maxW"]))
font_desc = data.get("fontDesc") or "Padauk Bold"
fonts_dir = data.get("fontsDir") or ""
if fonts_dir and os.path.isdir(fonts_dir):
  fc = ctypes.CDLL("libfontconfig.so.1")
  fc.FcConfigGetCurrent.restype = ctypes.c_void_p
  fc.FcConfigAppFontAddDir.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
  fc.FcConfigAppFontAddDir(fc.FcConfigGetCurrent(), fonts_dir.encode("utf-8"))
cairo = ctypes.CDLL("libcairo.so.2")
pango = ctypes.CDLL("libpango-1.0.so.0")
pangocairo = ctypes.CDLL("libpangocairo-1.0.so.0")
cairo.cairo_image_surface_create.restype = ctypes.c_void_p
cairo.cairo_create.restype = ctypes.c_void_p
cairo.cairo_create.argtypes = [ctypes.c_void_p]
pangocairo.pango_cairo_create_layout.restype = ctypes.c_void_p
pangocairo.pango_cairo_create_layout.argtypes = [ctypes.c_void_p]
pango.pango_font_description_from_string.restype = ctypes.c_void_p
pango.pango_font_description_from_string.argtypes = [ctypes.c_char_p]
pango.pango_layout_set_font_description.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
pango.pango_layout_set_text.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
pango.pango_layout_set_width.argtypes = [ctypes.c_void_p, ctypes.c_int]
pango.pango_layout_set_alignment.argtypes = [ctypes.c_void_p, ctypes.c_int]
pango.pango_layout_get_pixel_size.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
surf = cairo.cairo_image_surface_create(0, 10, 10)
cr = cairo.cairo_create(surf)
layout = pangocairo.pango_cairo_create_layout(cr)
desc = pango.pango_font_description_from_string(f"{font_desc} {font_px}px".encode("utf-8"))
pango.pango_layout_set_font_description(layout, desc)
pango.pango_layout_set_width(layout, max_w * 1024)
pango.pango_layout_set_alignment(layout, 1)
out = []
w = ctypes.c_int()
h = ctypes.c_int()
for t in texts:
  b = t.encode("utf-8")
  pango.pango_layout_set_text(layout, b, len(b))
  pango.pango_layout_get_pixel_size(layout, ctypes.byref(w), ctypes.byref(h))
  out.append({"w": max(24, int(w.value)), "h": max(font_px + 6, int(h.value))})
sys.stdout.write(json.dumps(out))
`;
    const raw = execFileSync('python3', ['-c', pyCode], {
      input: JSON.stringify({
        texts: uncachedTexts,
        fontPx: safePx,
        maxW: safeMaxW,
        fontDesc: pangoFontDesc,
        fontsDir: FONTS_DIR
      }),
      timeout: 3000,
      maxBuffer: 2 * 1024 * 1024
    }).toString();
    const parsed = JSON.parse(raw) as Array<{ w: number; h: number }>;
    if (Array.isArray(parsed) && parsed.length === uncachedTexts.length) {
      for (let j = 0; j < uncachedIndices.length; j++) {
        const origIdx = uncachedIndices[j];
        const box = parsed[j];
        results[origIdx] = box;
        if (originalRecapPangoMeasureCache.size > 4000) {
          originalRecapPangoMeasureCache.clear();
        }
        originalRecapPangoMeasureCache.set(
          `${pangoFontDesc}|${safePx}|${safeMaxW}|${texts[origIdx]}`,
          box
        );
      }
      return results as Array<{ w: number; h: number }>;
    }
  } catch {
    // Fallback below when python3/PangoCairo is unavailable
  }

  return texts.map((t, idx) => {
    if (results[idx]) return results[idx]!;
    const estW = Math.min(safeMaxW, Math.max(56, Math.round(t.length * safePx * 0.52)));
    const lines = Math.max(1, Math.ceil((t.length * safePx * 0.52) / safeMaxW));
    return { w: estW, h: Math.round(lines * safePx * 1.42) };
  });
}

const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const GEMINI_TTS_FALLBACK_MODEL = 'gemini-3.8-flash-tts';
const GEMINI_TTS_SECONDARY_FALLBACK_MODEL = 'gemini-2.5-flash-preview-tts';
const GEMINI_TTS_PRO_FALLBACK_MODEL = 'gemini-2.5-pro-preview-tts';
const GEMINI_TTS_MODEL_CHAIN = [
  GEMINI_TTS_MODEL,
  GEMINI_TTS_FALLBACK_MODEL,
  GEMINI_TTS_SECONDARY_FALLBACK_MODEL,
  GEMINI_TTS_PRO_FALLBACK_MODEL
];
const DEFAULT_AI_TIMEOUT_MS = 120_000;
const VALID_PREBUILT_VOICES = new Set([
  'Kore',
  'Aoede',
  'Charon',
  'Leda',
  'Fenrir',
  'Puck',
  'Orus',
  'Zephyr',
  'Achernar',
  'Algenib',
  'Algieba',
  'Callirrhoe',
  'Despina',
  'Enceladus',
  'Erinome',
  'Gacrux',
  'Iapetus',
  'Sulafat',
  'Umbriel',
  'Zubenelgenubi'
]);

export interface VideoProbeInfo {
  width: number;
  height: number;
  durationSec: number;
  fps: number;
  hasAudio: boolean;
}

export interface OriginalRecapAdapters {
  resolveVideoPath?: (videoInput: string) => Promise<string>;
  resolveOptionalAudioPath?: (audioInput?: string) => Promise<string | null>;
  probeVideo?: (videoPath: string) => Promise<VideoProbeInfo>;
  extractVideoWindow?: (
    sourcePath: string,
    window: AnalysisWindow,
    destPath: string
  ) => Promise<string>;
  detectShotCuts?: (
    sourcePath: string,
    window: AnalysisWindow
  ) => Promise<number[]>;
  generateJsonWithVideo?: (
    prompt: string,
    videoWindowPath: string,
    timeoutMs: number
  ) => Promise<string>;
  generateJsonText?: (prompt: string, timeoutMs: number) => Promise<string>;
  synthesizeSentenceVoiceover?: (params: {
    text: string;
    voiceId: string;
    targetLanguage: string;
    narrationTone: string;
    destWavPath: string;
  }) => Promise<{ wavPath: string; durationSec: number }>;
  synthesizeGeminiSentenceBatch?: (params: {
    items: Array<{ sentenceIndex: number; text: string; destWavPath: string }>;
    voiceId: string;
    targetLanguage: string;
    narrationTone: string;
  }) => Promise<Array<{ sentenceIndex: number; wavPath: string; durationSec: number }>>;
  applyTempoToAudio?: (
    inWavPath: string,
    outWavPath: string,
    atempoFilter: string
  ) => Promise<{ wavPath: string; durationSec: number }>;
  assembleVoiceoverMaster?: (
    clipWavPaths: string[],
    destWavPath: string
  ) => Promise<{ wavPath: string; durationSec: number }>;
  renderFinalVideo?: (params: {
    jobId: string;
    sourcePath: string;
    probe: VideoProbeInfo;
    matchedItems: Array<{ match: SceneMatchItem; voiceItem: VoiceoverTimelineItem }>;
    masterVoicePath: string;
    bgmPath: string | null;
    sfxPath: string | null;
    audioMix: AudioMixSummary;
    assFilePath: string | null;
    watermarkImagePath?: string | null;
    editSettings?: OriginalRecapEditSettings;
    outputVideoPath: string;
  }) => Promise<string>;
}

export interface OriginalRecapRuntimeOptions {
  jobId?: string;
  aiTimeoutMs?: number;
  windowDurationSec?: number;
  windowOverlapSec?: number;
  userGeminiApiKey?: string;
  allowAdminPool?: boolean;
  aiModel?: string;
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
  onProgress?: (stages: FlowStageStatus[], logMessage?: string) => void;
  adapters?: OriginalRecapAdapters;
}

// ============================================================================
// ADMIN PANEL GEMINI API KEY POOL & AUTO-ROTATE (SERVER-SIDE ONLY)
// ============================================================================
// Uses executeOriginalRecapWithGeminiKeyPool() from ./geminiKeyPoolRotator.ts
// so all Gemini calls automatically draw from Admin Panel keys and rotate on 429/401/503.

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`AI timeout after ${Math.round(timeoutMs / 1000)}s during ${label}`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callJsonWithRetry<T>(params: {
  label: string;
  initialPrompt: string;
  invoke: (prompt: string) => Promise<string>;
  validate?: (parsed: T) => T;
  warnings: string[];
  maxRetries?: number;
}): Promise<T> {
  const maxRetries = params.maxRetries ?? 2;
  let lastError: Error | null = null;
  let promptToUse = params.initialPrompt;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const raw = await params.invoke(promptToUse);
      const parsed = parseStrictJsonResponse<T>(raw);
      return params.validate ? params.validate(parsed) : parsed;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Do not retry exhausted API key pool / quota / auth errors as "invalid JSON"
      if (
        lastError.message.includes('Admin Panel pool') ||
        isApiKeyQuotaOrLimitError(lastError).shouldRotate
      ) {
        throw lastError;
      }
      if (attempt < maxRetries) {
        params.warnings.push(
          `${params.label} attempt #${attempt + 1} returned invalid JSON (${lastError.message}); retrying strictly.`
        );
        promptToUse = `${params.initialPrompt}\n\n${INVALID_JSON_RETRY_PROMPT}`;
      }
    }
  }

  throw new Error(`${params.label} failed after ${maxRetries + 1} attempts: ${lastError?.message || 'Invalid JSON'}`);
}

// ============================================================================
// DEFAULT MEDIA & FFMPEG ADAPTERS (ISOLATED, NON-INVASIVE)
// ============================================================================

async function defaultResolveVideoPath(videoInput: string): Promise<string> {
  const input = (videoInput || '').trim();
  if (!input) {
    throw new Error('Empty video input: please upload or provide a source video file.');
  }

  // Direct local filesystem path
  if (fs.existsSync(input) && fs.statSync(input).isFile()) {
    if (fs.statSync(input).size <= 0) {
      throw new Error('Empty video file: source video has 0 bytes.');
    }
    return input;
  }

  // Uploaded localUploadId stored in /tmp/sw_recap_jobs/<id>_upload.mp4
  const safeId = input.replace(/[^a-zA-Z0-9._-]/g, '');
  const candidatePaths = [
    path.join(ORIGINAL_RECAP_WORK_DIR, `${safeId}_upload.mp4`),
    path.join(ORIGINAL_RECAP_WORK_DIR, safeId)
  ];
  for (const candidate of candidatePaths) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      if (fs.statSync(candidate).size <= 0) {
        throw new Error('Empty video file: uploaded video has 0 bytes.');
      }
      return candidate;
    }
  }

  throw new Error(`Source video not found for videoInput "${input}".`);
}

async function defaultResolveOptionalAudioPath(audioInput?: string): Promise<string | null> {
  const input = (audioInput || '').trim();
  if (!input) return null;
  if (fs.existsSync(input) && fs.statSync(input).isFile() && fs.statSync(input).size > 0) {
    return input;
  }
  const safeName = path.basename(input).replace(/[^a-zA-Z0-9._-]/g, '');
  const candidate = path.join(ORIGINAL_RECAP_WORK_DIR, safeName);
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 0) {
    return candidate;
  }
  return null;
}

async function defaultProbeVideo(videoPath: string): Promise<VideoProbeInfo> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,width,height,r_frame_rate,duration:format=duration',
        '-of',
        'json',
        videoPath
      ],
      { timeout: 30_000 }
    );
    const parsed = JSON.parse(stdout.trim());
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const videoStream = streams.find((s: any) => s?.codec_type === 'video');
    if (!videoStream) {
      throw new Error('Source file contains no valid video stream.');
    }
    const audioStream = streams.find((s: any) => s?.codec_type === 'audio');
    const width = Math.max(64, Number(videoStream.width || 1280) - (Number(videoStream.width || 1280) % 2));
    const height = Math.max(64, Number(videoStream.height || 720) - (Number(videoStream.height || 720) % 2));
    const durationSec = Number(
      parsed?.format?.duration || videoStream?.duration || audioStream?.duration || 0
    );
    if (!Number.isFinite(durationSec) || durationSec <= 0.2) {
      throw new Error('Source video is empty or has unreadable duration.');
    }
    let fps = 30;
    if (typeof videoStream.r_frame_rate === 'string' && videoStream.r_frame_rate.includes('/')) {
      const [num, den] = videoStream.r_frame_rate.split('/').map(Number);
      if (num > 0 && den > 0) {
        fps = Math.max(15, Math.min(60, Math.round(num / den)));
      }
    }
    return {
      width,
      height,
      durationSec: Number(durationSec.toFixed(3)),
      fps,
      hasAudio: Boolean(audioStream)
    };
  } catch (err) {
    throw new Error(
      `FFprobe failed to inspect source video: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function defaultProbeAudioDuration(audioPath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        audioPath
      ],
      { timeout: 15_000 }
    );
    const dur = Number(stdout.trim());
    if (Number.isFinite(dur) && dur > 0.05) {
      return Number(dur.toFixed(3));
    }
  } catch {
    // Fallback to WAV header calculation below
  }
  try {
    const buf = fs.readFileSync(audioPath);
    if (buf.length > 44 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
      const byteRate = buf.readUInt32LE(28);
      if (byteRate > 0) {
        return Number(Math.max(0.2, (buf.length - 44) / byteRate).toFixed(3));
      }
    }
  } catch {}
  return 0;
}

async function defaultExtractVideoWindow(
  sourcePath: string,
  window: AnalysisWindow,
  destPath: string
): Promise<string> {
  // Compact 360p 1-2fps MP4 window so multimodal Gemini calls stay fast and well under inline payload limits
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-ss',
      window.startSec.toFixed(3),
      '-t',
      window.clipDurationSec.toFixed(3),
      '-i',
      sourcePath,
      '-vf',
      "scale='min(480,iw)':-2,fps=2",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '32',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-movflags',
      '+faststart',
      destPath
    ],
    { timeout: 120_000 }
  );
  if (!fs.existsSync(destPath) || fs.statSync(destPath).size <= 0) {
    throw new Error(`FFmpeg failed to extract analysis window #${window.agentNumber}.`);
  }
  return destPath;
}

async function defaultDetectShotCuts(
  sourcePath: string,
  window: AnalysisWindow
): Promise<number[]> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-ss',
        window.startSec.toFixed(3),
        '-t',
        window.clipDurationSec.toFixed(3),
        '-i',
        sourcePath,
        '-vf',
        "select='gt(scene,0.32)',showinfo",
        '-f',
        'null',
        '-'
      ],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
    );
    const cuts = new Set<number>([0.0, Number(window.clipDurationSec.toFixed(2))]);
    const regex = /pts_time:(\d+(?:\.\d+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(stderr)) !== null) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t >= 0 && t <= window.clipDurationSec) {
        cuts.add(Number(t.toFixed(2)));
      }
    }
    return Array.from(cuts).sort((a, b) => a - b);
  } catch {
    return [0.0, Number(window.clipDurationSec.toFixed(2))];
  }
}

async function executeAcrossModelChain<T>(params: {
  modelChain: string[];
  label: string;
  userGeminiApiKeys?: string[];
  allowAdminPool?: boolean;
  apiVersion?: string;
  skipPoolCooldownOnQuota?: boolean;
  waitForShortRpmCooldownMs?: number;
  invokeForModel: (ai: GoogleGenAI, model: string) => Promise<T>;
}): Promise<T> {
  const models = params.modelChain.length > 0 ? params.modelChain : resolveOriginalRecapModelChain();
  let lastError: unknown = null;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const hasNextModel = i < models.length - 1;
    try {
      const { result } = await executeOriginalRecapWithGeminiKeyPool(
        (ai) => params.invokeForModel(ai, model),
        {
          userGeminiApiKeys: params.userGeminiApiKeys,
          allowAdminPool: params.allowAdminPool,
          apiVersion: params.apiVersion,
          modelName: model,
          skipPoolCooldownOnQuota: params.skipPoolCooldownOnQuota ?? hasNextModel,
          waitForShortRpmCooldownMs: params.waitForShortRpmCooldownMs,
          fastFallbackOnTransientOverload: hasNextModel,
          maxTransientRetriesPerKey: hasNextModel ? 0 : 2
        }
      );
      return result;
    } catch (err) {
      lastError = err;
      if (hasNextModel && isModelFallbackEligibleError(err)) {
        const nextModel = models[i + 1];
        console.info(
          `[OriginalRecap ModelFallback] ${params.label}: ${model} hit quota/overload/availability limit; switching to ${nextModel}...`
        );
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'All AI models failed'));
}

async function defaultGenerateJsonWithVideo(
  prompt: string,
  videoWindowPath: string,
  timeoutMs: number,
  userGeminiApiKeys?: string[],
  modelChain?: string[],
  allowAdminPool?: boolean
): Promise<string> {
  const videoBytes = fs.readFileSync(videoWindowPath);
  const videoBase64 = videoBytes.toString('base64');

  const response = await executeAcrossModelChain({
    modelChain: modelChain || resolveOriginalRecapModelChain(),
    label: 'Stage 1 Scene Observer',
    userGeminiApiKeys,
    allowAdminPool,
    invokeForModel: (ai, model) =>
      withTimeout(
        ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'video/mp4',
                  data: videoBase64
                }
              },
              { text: prompt }
            ]
          },
          config: {
            responseMimeType: 'application/json'
          }
        }),
        timeoutMs,
        `Stage 1 Scene Observer (${model})`
      )
  });
  return (response.text || '').trim();
}

async function defaultGenerateJsonText(
  prompt: string,
  timeoutMs: number,
  userGeminiApiKeys?: string[],
  modelChain?: string[],
  allowAdminPool?: boolean
): Promise<string> {
  const response = await executeAcrossModelChain({
    modelChain: modelChain || resolveOriginalRecapModelChain(),
    label: 'Gemini JSON Agent',
    userGeminiApiKeys,
    allowAdminPool,
    invokeForModel: (ai, model) =>
      withTimeout(
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json'
          }
        }),
        timeoutMs,
        `Gemini JSON Agent (${model})`
      )
  });
  return (response.text || '').trim();
}

function pcm16ToWav(pcmBuffer: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const header = Buffer.alloc(44);
  const dataSize = pcmBuffer.length;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

async function synthesizeEdgeNeuralToWav(params: {
  text: string;
  edgeVoiceName: string;
  edgeRate?: string;
  edgePitch?: string;
  edgeFfmpegFilter?: string;
  destWavPath: string;
  synthesizeEdgeNeuralMp3: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
}): Promise<{ wavPath: string; durationSec: number } | null> {
  const mp3Buf = await params.synthesizeEdgeNeuralMp3(
    params.text,
    params.edgeVoiceName,
    params.edgeRate,
    params.edgePitch
  );
  if (!mp3Buf || mp3Buf.length <= 256) return null;

  const tmpMp3Path = `${params.destWavPath}.edge.mp3`;
  fs.writeFileSync(tmpMp3Path, mp3Buf);
  const baseTrimFilter =
    'silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,areverse';
  const fullAf = params.edgeFfmpegFilter
    ? `${baseTrimFilter},${params.edgeFfmpegFilter}`
    : baseTrimFilter;
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        tmpMp3Path,
        '-af',
        fullAf,
        '-ar',
        '44100',
        '-ac',
        '2',
        '-c:a',
        'pcm_s16le',
        params.destWavPath
      ],
      { timeout: 45_000 }
    );
    const edgeDur = await defaultProbeAudioDuration(params.destWavPath);
    if (edgeDur > 0.1) {
      return { wavPath: params.destWavPath, durationSec: edgeDur };
    }
  } catch {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', tmpMp3Path, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', params.destWavPath],
      { timeout: 45_000 }
    );
    const fallbackEdgeDur = await defaultProbeAudioDuration(params.destWavPath);
    if (fallbackEdgeDur > 0.1) {
      return { wavPath: params.destWavPath, durationSec: fallbackEdgeDur };
    }
  } finally {
    try {
      if (fs.existsSync(tmpMp3Path)) fs.unlinkSync(tmpMp3Path);
    } catch {}
  }
  return null;
}

async function defaultSynthesizeSentenceVoiceover(params: {
  text: string;
  voiceId: string;
  targetLanguage: string;
  narrationTone: string;
  destWavPath: string;
  userGeminiApiKeys?: string[];
  allowAdminPool?: boolean;
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
}): Promise<{ wavPath: string; durationSec: number }> {
  const voiceSpec = resolveOriginalRecapVoiceSpec(params.voiceId, params.targetLanguage);

  // If any Free No-API-Key Edge Neural voice is selected and server callback is provided,
  // synthesize via Microsoft Edge Neural TTS with voice-specific prosody & vocal shaping.
  if (
    voiceSpec.engine === 'edge-neural' &&
    voiceSpec.edgeVoiceName &&
    typeof params.synthesizeEdgeNeuralMp3 === 'function'
  ) {
    try {
      const edgeRes = await synthesizeEdgeNeuralToWav({
        text: params.text,
        edgeVoiceName: voiceSpec.edgeVoiceName,
        edgeRate: voiceSpec.edgeRate,
        edgePitch: voiceSpec.edgePitch,
        edgeFfmpegFilter: voiceSpec.edgeFfmpegFilter,
        destWavPath: params.destWavPath,
        synthesizeEdgeNeuralMp3: params.synthesizeEdgeNeuralMp3
      });
      if (edgeRes) {
        return edgeRes;
      }
    } catch (edgeErr) {
      console.warn(
        `[DirectorFlow] Edge Neural TTS (${voiceSpec.edgeVoiceName}) fallback to Gemini TTS:`,
        edgeErr instanceof Error ? edgeErr.message : String(edgeErr)
      );
    }
  }

  const voiceName = VALID_PREBUILT_VOICES.has(voiceSpec.geminiVoiceName)
    ? voiceSpec.geminiVoiceName
    : 'Kore';

  let base64Audio: string | null = null;
  let geminiTtsError: unknown = null;
  try {
    base64Audio = await executeAcrossModelChain({
      modelChain: GEMINI_TTS_MODEL_CHAIN,
      label: 'Stage 8 TTS Voiceover',
      userGeminiApiKeys: params.userGeminiApiKeys,
      allowAdminPool: params.allowAdminPool,
      apiVersion: 'v1beta',
      skipPoolCooldownOnQuota: true,
      waitForShortRpmCooldownMs: 25_000,
      invokeForModel: async (ai, model) => {
        const callTts = (textToSpeak: string, includeSpeechMetadata: boolean) => {
          const part = includeSpeechMetadata
            ? {
                text: textToSpeak,
                speechMetadata: {
                  style: `${params.narrationTone} ${params.targetLanguage} video recap narrator`
                }
              }
            : { text: textToSpeak };

          return withTimeout(
            ai.models.generateContent({
              model,
              contents: [
                {
                  role: 'user',
                  parts: [part]
                }
              ],
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName }
                  }
                }
              }
            }),
            60_000,
            `Gemini TTS sentence voiceover (${model})`
          );
        };

        const supportsSpeechMetadata = model.startsWith('gemini-3.8-');
        const cleanedText = sanitizeTextForTtsRetry(params.text);
        const attempts: Array<{ text: string; includeMeta: boolean }> = [
          { text: params.text, includeMeta: supportsSpeechMetadata }
        ];
        if (supportsSpeechMetadata || cleanedText !== params.text) {
          attempts.push({ text: cleanedText, includeMeta: false });
        }
        attempts.push({
          text: `Read the following narration aloud naturally: ${cleanedText}`,
          includeMeta: false
        });

        let lastFinishReason: string | null = null;
        for (let idx = 0; idx < attempts.length; idx++) {
          const attempt = attempts[idx];
          try {
            const res = await callTts(attempt.text, attempt.includeMeta);
            const extracted = extractBase64AudioFromGeminiResponse(res);
            if (extracted.base64Audio) {
              return extracted.base64Audio;
            }
            lastFinishReason = extracted.finishReason || lastFinishReason;
            console.warn(
              `[DirectorFlow TTS] Empty audio candidate from ${model} (attempt ${idx + 1}/${attempts.length}, finishReason=${extracted.finishReason || 'none'}); retrying...`
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err || '');
            if (attempt.includeMeta && msg.toLowerCase().includes('speechmetadata')) {
              continue;
            }
            throw err;
          }
        }

        throw new Error(
          `TTS returned no audio data (model=${model}, finishReason=${lastFinishReason || 'empty'}).`
        );
      }
    });
  } catch (err) {
    geminiTtsError = err;
  }

  // Final safety net: if ALL Gemini TTS models/keys returned empty audio OR exhausted their
  // Free Tier TTS daily quota (e.g. 10 requests/day on gemini-2.5-flash-tts), synthesize the
  // sentence via unlimited gender-matched Edge Neural TTS instead of crashing the whole job!
  if (!base64Audio) {
    const errMsg = geminiTtsError instanceof Error ? geminiTtsError.message : String(geminiTtsError || '');
    const errLower = errMsg.toLowerCase();
    const isInvalidOrMissingKey =
      errLower.includes('api_key_invalid') ||
      errLower.includes('invalid api key') ||
      errLower.includes('no enabled gemini api keys') ||
      errLower.includes('ကိုယ်ပိုင် gemini api key');
    const isFallbackableTtsFailure =
      !isInvalidOrMissingKey &&
      (!geminiTtsError ||
        errLower.includes('no audio data') ||
        errLower.includes('invalid or zero duration') ||
        errLower.includes('quota') ||
        errLower.includes('resource_exhausted') ||
        errLower.includes('requests per day') ||
        errLower.includes('rate limit') ||
        errLower.includes('429'));

    if (
      isFallbackableTtsFailure &&
      voiceSpec.edgeVoiceName &&
      typeof params.synthesizeEdgeNeuralMp3 === 'function'
    ) {
      try {
        console.warn(
          `[DirectorFlow TTS] Gemini TTS unavailable/quota-exhausted across all models & keys; falling back to Edge Neural (${voiceSpec.edgeVoiceName}) so the job completes cleanly.`
        );
        const edgeFallback = await synthesizeEdgeNeuralToWav({
          text: sanitizeTextForTtsRetry(params.text),
          edgeVoiceName: voiceSpec.edgeVoiceName,
          destWavPath: params.destWavPath,
          synthesizeEdgeNeuralMp3: params.synthesizeEdgeNeuralMp3
        });
        if (edgeFallback) {
          return edgeFallback;
        }
      } catch (edgeFallbackErr) {
        console.warn(
          `[DirectorFlow TTS] Edge Neural safety fallback failed:`,
          edgeFallbackErr instanceof Error ? edgeFallbackErr.message : String(edgeFallbackErr)
        );
      }
    }

    if (geminiTtsError instanceof Error) {
      throw geminiTtsError;
    }
    throw new Error('TTS returned no audio data.');
  }
  const decoded = Buffer.from(base64Audio, 'base64');
  // Gemini 3.8 unary TTS returns complete WAV (RIFF header); wrap only if headerless PCM
  const wavBuf =
    decoded.length >= 4 && decoded.subarray(0, 4).toString('ascii') === 'RIFF'
      ? decoded
      : pcm16ToWav(decoded, 24000, 1);

  const rawTmpWav = `${params.destWavPath}.raw.wav`;
  fs.writeFileSync(rawTmpWav, wavBuf);
  try {
    // Give Gemini voices the same crisp +8% recap pace & clean dead-silence trim as earlier Recap Studio
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        rawTmpWav,
        '-af',
        'silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,areverse,atempo=1.0800',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-c:a',
        'pcm_s16le',
        params.destWavPath
      ],
      { timeout: 45_000 }
    );
    const trimmedDur = await defaultProbeAudioDuration(params.destWavPath);
    if (trimmedDur <= 0.1) {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', rawTmpWav, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', params.destWavPath],
        { timeout: 45_000 }
      );
    }
  } catch {
    fs.writeFileSync(params.destWavPath, wavBuf);
  } finally {
    try {
      if (fs.existsSync(rawTmpWav)) fs.unlinkSync(rawTmpWav);
    } catch {}
  }

  const durationSec = await defaultProbeAudioDuration(params.destWavPath);
  if (durationSec <= 0.1) {
    throw new Error('Synthesized voiceover WAV has invalid or zero duration.');
  }
  return { wavPath: params.destWavPath, durationSec };
}

/**
 * Detects natural inter-sentence silence valleys inside a multi-sentence Gemini Pro WAV
 * using FFmpeg `silencedetect` and slices it cleanly into per-sentence WAVs (+8% recap pace).
 * Returns null if silence boundaries are ambiguous so caller safely falls back per sentence.
 */
export async function sliceGeminiBatchWavBySilence(params: {
  rawBatchWavPath: string;
  items: Array<{ sentenceIndex: number; text: string; destWavPath: string }>;
  applyRecapPace?: boolean;
}): Promise<Array<{ sentenceIndex: number; wavPath: string; durationSec: number }> | null> {
  if (params.items.length === 0) return [];
  const totalRawDur = await defaultProbeAudioDuration(params.rawBatchWavPath);
  if (totalRawDur <= 0.2) return null;

  let splitPoints: number[] | null = [];
  if (params.items.length > 1) {
    let detectStderr = '';
    try {
      const { stderr } = await execFileAsync(
        'ffmpeg',
        [
          '-i',
          params.rawBatchWavPath,
          '-af',
          'silencedetect=noise=-32dB:d=0.16',
          '-f',
          'null',
          '-'
        ],
        { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }
      );
      detectStderr = stderr || '';
    } catch (err: unknown) {
      detectStderr =
        err && typeof err === 'object' && 'stderr' in err
          ? String((err as { stderr?: unknown }).stderr || '')
          : '';
    }
    const silences = parseFfmpegSilenceIntervals(detectStderr);
    splitPoints = computeBatchSentenceSplitPoints(
      params.items.map((i) => i.text),
      totalRawDur,
      silences
    );
    if (!splitPoints || splitPoints.length !== params.items.length - 1) {
      return null;
    }
  }

  const boundaries = [0, ...splitPoints, totalRawDur];
  const paceSuffix = params.applyRecapPace !== false ? ',atempo=1.0800' : '';
  const results: Array<{ sentenceIndex: number; wavPath: string; durationSec: number }> = [];

  for (let i = 0; i < params.items.length; i++) {
    const item = params.items[i];
    const startSec = Math.max(0, boundaries[i]);
    const endSec = Math.min(totalRawDur, boundaries[i + 1]);
    const sliceDur = endSec - startSec;
    if (sliceDur <= 0.2) {
      return null;
    }
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          startSec.toFixed(3),
          '-t',
          sliceDur.toFixed(3),
          '-i',
          params.rawBatchWavPath,
          '-af',
          `silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,areverse${paceSuffix}`,
          '-ar',
          '44100',
          '-ac',
          '2',
          '-c:a',
          'pcm_s16le',
          item.destWavPath
        ],
        { timeout: 45_000 }
      );
      let dur = await defaultProbeAudioDuration(item.destWavPath);
      if (dur <= 0.12) {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            startSec.toFixed(3),
            '-t',
            sliceDur.toFixed(3),
            '-i',
            params.rawBatchWavPath,
            '-ar',
            '44100',
            '-ac',
            '2',
            '-c:a',
            'pcm_s16le',
            item.destWavPath
          ],
          { timeout: 45_000 }
        );
        dur = await defaultProbeAudioDuration(item.destWavPath);
      }
      if (dur <= 0.12) {
        return null;
      }
      results.push({
        sentenceIndex: item.sentenceIndex,
        wavPath: item.destWavPath,
        durationSec: dur
      });
    } catch {
      return null;
    }
  }

  return results;
}

/**
 * Synthesizes a compact batch of 2-5 consecutive sentences in ONE single Gemini Pro TTS API call
 * (cutting Gemini Pro quota usage by ~5x so Free Tier & Admin keys run full 6-minute videos
 * completely in Gemini Pro Voice!) and splits cleanly on natural silence valleys.
 * Falls back safely to per-sentence Gemini Pro synthesis if silence splitting is ambiguous.
 */
async function defaultSynthesizeGeminiSentenceBatch(params: {
  items: Array<{ sentenceIndex: number; text: string; destWavPath: string }>;
  voiceId: string;
  targetLanguage: string;
  narrationTone: string;
  userGeminiApiKeys?: string[];
  allowAdminPool?: boolean;
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
}): Promise<Array<{ sentenceIndex: number; wavPath: string; durationSec: number }>> {
  const voiceSpec = resolveOriginalRecapVoiceSpec(params.voiceId, params.targetLanguage);
  if (params.items.length <= 1 || voiceSpec.engine === 'edge-neural') {
    const out: Array<{ sentenceIndex: number; wavPath: string; durationSec: number }> = [];
    for (const item of params.items) {
      const res = await defaultSynthesizeSentenceVoiceover({
        text: item.text,
        voiceId: params.voiceId,
        targetLanguage: params.targetLanguage,
        narrationTone: params.narrationTone,
        destWavPath: item.destWavPath,
        userGeminiApiKeys: params.userGeminiApiKeys,
        allowAdminPool: params.allowAdminPool,
        synthesizeEdgeNeuralMp3: params.synthesizeEdgeNeuralMp3
      });
      out.push({ sentenceIndex: item.sentenceIndex, wavPath: res.wavPath, durationSec: res.durationSec });
    }
    return out;
  }

  const voiceName = VALID_PREBUILT_VOICES.has(voiceSpec.geminiVoiceName)
    ? voiceSpec.geminiVoiceName
    : 'Kore';
  const joinedBatchText = params.items
    .map((item) => sanitizeTextForTtsRetry(item.text))
    .join('\n\n');

  const batchRawWav = `${params.items[0].destWavPath}.batch_raw.wav`;
  try {
    const base64Audio = await executeAcrossModelChain({
      modelChain: GEMINI_TTS_MODEL_CHAIN,
      label: `Stage 8 Gemini Pro Batch TTS (${params.items.length} sentences)`,
      userGeminiApiKeys: params.userGeminiApiKeys,
      allowAdminPool: params.allowAdminPool,
      apiVersion: 'v1beta',
      skipPoolCooldownOnQuota: true,
      waitForShortRpmCooldownMs: 25_000,
      invokeForModel: async (ai, model) => {
        const supportsSpeechMetadata = model.startsWith('gemini-3.8-');
        const part = supportsSpeechMetadata
          ? {
              text: joinedBatchText,
              speechMetadata: {
                style: `${params.narrationTone} ${params.targetLanguage} video recap narrator. Pause briefly between paragraphs.`
              }
            }
          : {
              text: joinedBatchText
            };

        const res = await withTimeout(
          ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts: [part] }],
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName }
                }
              }
            }
          }),
          90_000,
          `Gemini Pro Batch TTS (${model})`
        );
        const extracted = extractBase64AudioFromGeminiResponse(res);
        if (extracted.base64Audio) {
          return extracted.base64Audio;
        }
        throw new Error(
          `TTS returned no audio data (model=${model}, finishReason=${extracted.finishReason || 'empty'}).`
        );
      }
    });

    const decoded = Buffer.from(base64Audio, 'base64');
    const wavBuf =
      decoded.length >= 4 && decoded.subarray(0, 4).toString('ascii') === 'RIFF'
        ? decoded
        : pcm16ToWav(decoded, 24000, 1);
    fs.writeFileSync(batchRawWav, wavBuf);

    const sliced = await sliceGeminiBatchWavBySilence({
      rawBatchWavPath: batchRawWav,
      items: params.items,
      applyRecapPace: true
    });
    if (sliced && sliced.length === params.items.length) {
      return sliced;
    }
    console.info(
      `[DirectorFlow TTS] Batch silence split ambiguous for sentences #${params.items[0].sentenceIndex}-${params.items[params.items.length - 1].sentenceIndex}; synthesizing individually with Gemini Pro...`
    );
  } catch (batchErr) {
    console.warn(
      `[DirectorFlow TTS] Gemini Pro batch (${params.items.length} sentences) falling back to per-sentence synthesis:`,
      batchErr instanceof Error ? batchErr.message : String(batchErr)
    );
  } finally {
    try {
      if (fs.existsSync(batchRawWav)) fs.unlinkSync(batchRawWav);
    } catch {}
  }

  // Fallback per-sentence (still tries Gemini Pro first, then Edge safety net if truly out of quota)
  const fallbackOut: Array<{ sentenceIndex: number; wavPath: string; durationSec: number }> = [];
  for (const item of params.items) {
    const res = await defaultSynthesizeSentenceVoiceover({
      text: item.text,
      voiceId: params.voiceId,
      targetLanguage: params.targetLanguage,
      narrationTone: params.narrationTone,
      destWavPath: item.destWavPath,
      userGeminiApiKeys: params.userGeminiApiKeys,
      allowAdminPool: params.allowAdminPool,
      synthesizeEdgeNeuralMp3: params.synthesizeEdgeNeuralMp3
    });
    fallbackOut.push({
      sentenceIndex: item.sentenceIndex,
      wavPath: res.wavPath,
      durationSec: res.durationSec
    });
  }
  return fallbackOut;
}

export async function synthesizeOriginalRecapTtsPreviewBuffer(params: {
  text: string;
  voiceId: string;
  targetLanguage: string;
  userGeminiApiKey?: string;
  allowAdminPool?: boolean;
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
}): Promise<{ wavBuffer: Buffer; voiceEngine: string }> {
  if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
    fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
  }
  const tmpWavPath = path.join(
    ORIGINAL_RECAP_WORK_DIR,
    `orig_preview_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.wav`
  );
  const spec = resolveOriginalRecapVoiceSpec(params.voiceId, params.targetLanguage);
  try {
    await defaultSynthesizeSentenceVoiceover({
      text: params.text,
      voiceId: params.voiceId,
      targetLanguage: params.targetLanguage,
      narrationTone: 'Natural',
      destWavPath: tmpWavPath,
      userGeminiApiKeys: parseGeminiApiKeyList(params.userGeminiApiKey),
      allowAdminPool: params.allowAdminPool,
      synthesizeEdgeNeuralMp3: params.synthesizeEdgeNeuralMp3
    });
    const wavBuffer = fs.readFileSync(tmpWavPath);
    return {
      wavBuffer,
      voiceEngine:
        spec.engine === 'edge-neural'
          ? spec.edgeVoiceName || 'edge-neural'
          : `gemini-tts:${spec.geminiVoiceName}`
    };
  } finally {
    try {
      if (fs.existsSync(tmpWavPath)) fs.unlinkSync(tmpWavPath);
    } catch {}
  }
}

async function defaultApplyTempoToAudio(
  inWavPath: string,
  outWavPath: string,
  atempoFilter: string
): Promise<{ wavPath: string; durationSec: number }> {
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      inWavPath,
      '-af',
      atempoFilter,
      '-ar',
      '44100',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      outWavPath
    ],
    { timeout: 60_000 }
  );
  const durationSec = await defaultProbeAudioDuration(outWavPath);
  return { wavPath: outWavPath, durationSec };
}

async function defaultAssembleVoiceoverMaster(
  clipWavPaths: string[],
  destWavPath: string
): Promise<{ wavPath: string; durationSec: number }> {
  if (clipWavPaths.length === 0) {
    throw new Error('No sentence voiceover clips to assemble.');
  }
  const concatListPath = `${destWavPath}.concat.txt`;
  const lines = clipWavPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`);
  fs.writeFileSync(concatListPath, lines.join('\n'), 'utf-8');

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-ar',
        '44100',
        '-ac',
        '2',
        '-c:a',
        'pcm_s16le',
        destWavPath
      ],
      { timeout: 120_000 }
    );
  } finally {
    try {
      fs.unlinkSync(concatListPath);
    } catch {}
  }

  const durationSec = await defaultProbeAudioDuration(destWavPath);
  return { wavPath: destWavPath, durationSec };
}

async function defaultRenderFinalVideo(params: {
  jobId: string;
  sourcePath: string;
  probe: VideoProbeInfo;
  matchedItems: Array<{ match: SceneMatchItem; voiceItem: VoiceoverTimelineItem }>;
  masterVoicePath: string;
  bgmPath: string | null;
  sfxPath: string | null;
  audioMix: AudioMixSummary;
  assFilePath: string | null;
  watermarkImagePath?: string | null;
  editSettings?: OriginalRecapEditSettings;
  outputVideoPath: string;
}): Promise<string> {
  const {
    sourcePath,
    probe,
    matchedItems,
    masterVoicePath,
    bgmPath,
    sfxPath,
    audioMix,
    assFilePath,
    watermarkImagePath,
    editSettings,
    outputVideoPath
  } = params;

  if (matchedItems.length === 0) {
    throw new Error('No matched scene intervals available for final video render.');
  }

  const safeFps = resolveSafeRenderOutputFps(probe.fps);
  const workDims = resolveSafeWorkingDimensions(probe.width, probe.height, editSettings);
  const contiguousCheck = isContiguousFullSourceTimeline(matchedItems, probe.durationSec);

  // Build inputs:
  // 0: source video
  // 1: master voiceover wav
  // optional: bgm (looped)
  // optional: sfx
  // optional: watermark image overlay
  const renderSpeed = resolveFfmpegRenderSpeedProfile({
    mode: 'single_pass',
    cpuCount: os.cpus().length,
    outputHD: editSettings?.outputHD
  });
  const ffmpegArgs: string[] = [
    '-y',
    '-threads',
    String(renderSpeed.threads),
    '-filter_complex_threads',
    String(renderSpeed.filterThreads)
  ];
  if (contiguousCheck.contiguous && contiguousCheck.startSec > 0.01) {
    ffmpegArgs.push('-ss', contiguousCheck.startSec.toFixed(3));
  }
  ffmpegArgs.push('-i', sourcePath, '-i', masterVoicePath);
  let nextInputIdx = 2;
  let bgmIdx: number | null = null;
  let sfxIdx: number | null = null;
  let watermarkIdx: number | null = null;

  if (bgmPath && audioMix.hasBgm) {
    ffmpegArgs.push('-stream_loop', '-1', '-i', bgmPath);
    bgmIdx = nextInputIdx++;
  }
  if (sfxPath && audioMix.hasSfx) {
    ffmpegArgs.push('-i', sfxPath);
    sfxIdx = nextInputIdx++;
  }
  if (watermarkImagePath && fs.existsSync(watermarkImagePath)) {
    ffmpegArgs.push('-i', watermarkImagePath);
    watermarkIdx = nextInputIdx++;
  }

  const filterParts: string[] = [];
  const videoSegLabels: string[] = [];
  const origAudioSegLabels: string[] = [];
  let origAudioLabel: string | undefined;

  if (contiguousCheck.contiguous) {
    // Fast single-pass linear stream for contiguous Original mode (avoids 80-way implicit split!)
    const targetDurStr = contiguousCheck.targetDurationSec.toFixed(3);
    filterParts.push(
      buildDirectContiguousVideoFilter({
        safeFps,
        targetDurationSec: contiguousCheck.targetDurationSec,
        probeWidth: probe.width,
        probeHeight: probe.height,
        workWidth: workDims.width,
        workHeight: workDims.height,
        outputLabel: '[vconcat]'
      })
    );
    if (audioMix.useOriginalAudio && probe.hasAudio) {
      filterParts.push(
        `[0:a]asetpts=PTS-STARTPTS,apad=pad_dur=1.5,atrim=0:${targetDurStr},asetpts=PTS-STARTPTS[origconcat]`
      );
      origAudioLabel = 'origconcat';
    }
  } else {
    // Trim, gentle setpts, pad buffer, fps, and exact duration trim for every matched scene interval
    // so every visual clip locks frame-exact to the voiceover timeline with zero cumulative A/V drift
    matchedItems.forEach(({ match, voiceItem }, i) => {
      const syncPlan = computeVisualClipSyncPlan(
        match.absStartSec,
        match.absEndSec,
        voiceItem.voiceDurationSec
      );
      const segStart = syncPlan.effectiveStartSec.toFixed(3);
      const segEnd = syncPlan.effectiveEndSec.toFixed(3);
      const targetDurStr = voiceItem.voiceDurationSec.toFixed(3);
      const safePadSec = Math.max(syncPlan.tailPadSec + 1.0, 1.0).toFixed(3);

      filterParts.push(
        `[0:v]setpts=PTS-STARTPTS,trim=start=${segStart}:end=${segEnd},setpts=(PTS-STARTPTS)*${syncPlan.ptsScale.toFixed(4)},tpad=stop_mode=clone:stop_duration=${safePadSec},fps=${safeFps},trim=duration=${targetDurStr},setpts=PTS-STARTPTS,scale=${workDims.width}:${workDims.height}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${workDims.width}:${workDims.height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p[v${i}]`
      );
      videoSegLabels.push(`[v${i}]`);

      if (audioMix.useOriginalAudio && probe.hasAudio) {
        // Lock original audio segment duration frame-exact to the synced visual & narration clip
        const origAudioTempo = buildAtempoFilterChain(1 / syncPlan.ptsScale);
        filterParts.push(
          `[0:a]asetpts=PTS-STARTPTS,atrim=start=${segStart}:end=${segEnd},asetpts=PTS-STARTPTS,${origAudioTempo},apad=pad_dur=${safePadSec},atrim=0:${targetDurStr},asetpts=PTS-STARTPTS[oa${i}]`
        );
        origAudioSegLabels.push(`[oa${i}]`);
      }
    });

    // Concat visual segments
    filterParts.push(
      `${videoSegLabels.join('')}concat=n=${videoSegLabels.length}:v=1:a=0[vconcat]`
    );
  }

  let finalVideoLabel = '[vconcat]';

  // Write uploaded circular brandLogo PNG if enabled
  let tempBrandLogoPath: string | null = null;
  const brandLogoCfg = editSettings?.brandLogo;
  if (
    !watermarkImagePath &&
    brandLogoCfg?.enabled &&
    typeof brandLogoCfg.dataUrl === 'string' &&
    brandLogoCfg.dataUrl.startsWith('data:image/')
  ) {
    try {
      const base64Part = brandLogoCfg.dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
      if (base64Part.length > 32) {
        if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
          fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
        }
        const candidateLogo = path.join(ORIGINAL_RECAP_WORK_DIR, `${params.jobId}_brand_logo.png`);
        fs.writeFileSync(candidateLogo, Buffer.from(base64Part, 'base64'));
        if (fs.existsSync(candidateLogo) && fs.statSync(candidateLogo).size > 32) {
          tempBrandLogoPath = candidateLogo;
        }
      }
    } catch {}
  }

  let brandLogoIdx: number | null = null;
  if (tempBrandLogoPath) {
    ffmpegArgs.push('-i', tempBrandLogoPath);
    brandLogoIdx = nextInputIdx++;
  }

  // Apply Aspect Ratio framing, Anti-Copyright effects, Color Shift, Watermark Blur & Timed Blurs BEFORE logos/subtitles
  const editPlan = buildOriginalRecapVideoEditFilters(
    workDims.width,
    workDims.height,
    editSettings,
    finalVideoLabel
  );
  if (editPlan.filterGraphParts.length > 0) {
    filterParts.push(...editPlan.filterGraphParts);
    finalVideoLabel = editPlan.outputLabel;
  }

  if (brandLogoIdx !== null && brandLogoCfg?.enabled) {
    const rawLogoSize = Math.round((brandLogoCfg.sizePx || 52) * (editPlan.outW / 540));
    const logoSize = Math.max(24, Math.min(Math.round(editPlan.outW * 0.25), rawLogoSize - (rawLogoSize % 2)));
    const opacityFloat = Math.max(0.1, Math.min(1.0, (brandLogoCfg.opacity ?? 90) / 100)).toFixed(2);
    const marginPx = Math.max(12, Math.round(editPlan.outW * 0.035));
    const { x, y } = resolveBrandGridCoords(
      brandLogoCfg.pos || 'tl',
      editPlan.outW,
      editPlan.outH,
      logoSize,
      logoSize,
      marginPx
    );
    filterParts.push(
      `[${brandLogoIdx}:v]scale=${logoSize}:${logoSize},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),min(W,H)/2),alpha(X,Y)*${opacityFloat},0)'[vblogo_rgba]`
    );
    filterParts.push(`${finalVideoLabel}[vblogo_rgba]overlay=${x}:${y}:repeatlast=1:shortest=0[vblogo]`);
    finalVideoLabel = '[vblogo]';
  }

  if (watermarkIdx !== null) {
    const wmW = Math.max(64, Math.round(editPlan.outW * 0.14));
    filterParts.push(`[${watermarkIdx}:v]scale=${wmW}:-1[wm_scaled]`);
    filterParts.push(`${finalVideoLabel}[wm_scaled]overlay=W-w-24:24[vwm]`);
    finalVideoLabel = '[vwm]';
  }

  if (assFilePath && fs.existsSync(assFilePath)) {
    const escapedAss = assFilePath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    const fontsDirOpt = fs.existsSync(FONTS_DIR)
      ? `:fontsdir='${FONTS_DIR.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`
      : '';
    filterParts.push(`${finalVideoLabel}ass='${escapedAss}'${fontsDirOpt}[vout]`);
    finalVideoLabel = '[vout]';
  }

  // Concat original audio segments if preserved (non-contiguous mode)
  if (!origAudioLabel && audioMix.useOriginalAudio && probe.hasAudio && origAudioSegLabels.length > 0) {
    filterParts.push(
      `${origAudioSegLabels.join('')}concat=n=${origAudioSegLabels.length}:v=0:a=1[origconcat]`
    );
    origAudioLabel = 'origconcat';
  }

  // Exact audio mix filtergraph
  const finalAudioMix = buildAudioMixFilterGraph({
    useOriginalAudio: Boolean(origAudioLabel),
    hasSourceAudio: probe.hasAudio,
    originalAudioVolume: audioMix.originalAudioVolume,
    hasBgm: bgmIdx !== null,
    backgroundMusicVolume: audioMix.backgroundMusicVolume,
    hasSfx: sfxIdx !== null,
    sfxVolume: audioMix.sfxVolume,
    sfxDelayMs: audioMix.sfxDelayMs,
    originalInputLabel: origAudioLabel || 'original',
    voiceInputLabel: '1:a',
    bgmInputLabel: bgmIdx !== null ? `${bgmIdx}:a` : 'bgm',
    sfxInputLabel: sfxIdx !== null ? `${sfxIdx}:a` : 'sfx'
  });

  filterParts.push(finalAudioMix.filterComplex);

  ffmpegArgs.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    finalVideoLabel,
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    renderSpeed.preset,
    '-crf',
    renderSpeed.crf,
    '-maxrate',
    renderSpeed.maxrate,
    '-bufsize',
    renderSpeed.bufsize,
    '-pix_fmt',
    'yuv420p',
    '-threads',
    String(renderSpeed.threads),
    '-max_muxing_queue_size',
    '1024',
    '-c:a',
    'aac',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    '-shortest',
    outputVideoPath
  );

  try {
    await execFileAsync('ffmpeg', ffmpegArgs, {
      timeout: 900_000,
      maxBuffer: 24 * 1024 * 1024
    });
  } catch (err) {
    throw new Error(
      `FFmpeg final render failed: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    if (tempBrandLogoPath) {
      try {
        if (fs.existsSync(tempBrandLogoPath)) fs.unlinkSync(tempBrandLogoPath);
      } catch {}
    }
  }

  if (!fs.existsSync(outputVideoPath) || fs.statSync(outputVideoPath).size <= 0) {
    throw new Error('FFmpeg completed but output MP4 file is missing or empty.');
  }

  return outputVideoPath;
}

// ============================================================================
// MAIN ISOLATED ENTRY POINT: generateOriginalRecap(...)
// ============================================================================

export async function generateOriginalRecap(
  input: OriginalRecapInput,
  runtimeOptions: OriginalRecapRuntimeOptions = {}
): Promise<OriginalRecapResult> {
  if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
    fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
  }

  const jobId =
    runtimeOptions.jobId || `orig_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const aiTimeoutMs = runtimeOptions.aiTimeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const warnings: string[] = [];

  const stages: FlowStageStatus[] = ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({
    ...s,
    status: 'pending'
  }));

  const updateStage = (
    stepNumber: number,
    status: FlowStageStatus['status'],
    detail?: string
  ) => {
    const idx = stepNumber - 1;
    if (stages[idx]) {
      stages[idx] = { ...stages[idx], status, detail };
    }
    runtimeOptions.onProgress?.(stages.map((s) => ({ ...s })), detail);
  };

  const adapters = runtimeOptions.adapters || {};
  const resolveVideoPath = adapters.resolveVideoPath || defaultResolveVideoPath;
  const resolveOptionalAudioPath =
    adapters.resolveOptionalAudioPath || defaultResolveOptionalAudioPath;
  const probeVideo = adapters.probeVideo || defaultProbeVideo;
  const extractVideoWindow = adapters.extractVideoWindow || defaultExtractVideoWindow;
  const detectShotCuts = adapters.detectShotCuts || defaultDetectShotCuts;
  const userGeminiApiKeys = parseGeminiApiKeyList(runtimeOptions.userGeminiApiKey);
  const allowAdminPool = runtimeOptions.allowAdminPool;
  const modelChain = resolveOriginalRecapModelChain(runtimeOptions.aiModel || input.aiModel);
  const generateJsonWithVideo =
    adapters.generateJsonWithVideo ||
    ((prompt, videoWindowPath, timeoutMs) =>
      defaultGenerateJsonWithVideo(
        prompt,
        videoWindowPath,
        timeoutMs,
        userGeminiApiKeys,
        modelChain,
        allowAdminPool
      ));
  const generateJsonText =
    adapters.generateJsonText ||
    ((prompt, timeoutMs) =>
      defaultGenerateJsonText(prompt, timeoutMs, userGeminiApiKeys, modelChain, allowAdminPool));
  const synthesizeSentenceVoiceover =
    adapters.synthesizeSentenceVoiceover ||
    ((p) =>
      defaultSynthesizeSentenceVoiceover({
        ...p,
        userGeminiApiKeys,
        allowAdminPool,
        synthesizeEdgeNeuralMp3: runtimeOptions.synthesizeEdgeNeuralMp3
      }));
  const applyTempoToAudio = adapters.applyTempoToAudio || defaultApplyTempoToAudio;
  const assembleVoiceoverMaster =
    adapters.assembleVoiceoverMaster || defaultAssembleVoiceoverMaster;
  const renderFinalVideo = adapters.renderFinalVideo || defaultRenderFinalVideo;

  const tempFilesToCleanup: string[] = [];

  const result: OriginalRecapResult = {
    success: false,
    title: '',
    masterSummary: '',
    sentences: [],
    sceneMatches: [],
    voiceoverTimeline: [],
    audioMix: {},
    subtitleTimeline: [],
    outputVideo: '',
    warnings
  };

  try {
    // ------------------------------------------------------------------------
    // STEP 1: Split the source video into analysis windows
    // ------------------------------------------------------------------------
    updateStage(1, 'running', 'Inspecting source video and splitting analysis windows...');
    const sourcePath = await resolveVideoPath(input.videoInput);
    const probe = await probeVideo(sourcePath);

    if (!probe.hasAudio) {
      warnings.push('Source video has no audio stream; original audio track will be muted.');
    }

    const windowDur = runtimeOptions.windowDurationSec ?? 90;
    const windowOverlap = runtimeOptions.windowOverlapSec ?? 5;
    const windows = splitSourceVideoIntoWindows(probe.durationSec, windowDur, windowOverlap);
    if (probe.durationSec < windowDur) {
      warnings.push(
        `Source video (${probe.durationSec.toFixed(1)}s) is shorter than one ${windowDur}s analysis window; analyzing as 1 full window.`
      );
    }

    const windowClipPaths: string[] = [];
    for (const w of windows) {
      const clipPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_win_${w.agentNumber}.mp4`);
      const extracted = await extractVideoWindow(sourcePath, w, clipPath);
      windowClipPaths.push(extracted);
      if (extracted.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
        tempFilesToCleanup.push(extracted);
      }
    }
    updateStage(
      1,
      'completed',
      `Split ${probe.durationSec.toFixed(1)}s source into ${windows.length} analysis window(s).`
    );

    // ------------------------------------------------------------------------
    // STEP 2: Analyze every window with the Scene Observer Agent
    // ------------------------------------------------------------------------
    updateStage(2, 'running', `Running Scene Observer Agent across ${windows.length} window(s)...`);
    const allWindowBeats: AbsoluteSceneBeat[][] = [];

    for (let i = 0; i < windows.length; i++) {
      const w = windows[i];
      const clipPath = windowClipPaths[i];
      const stage1Prompt = buildStage1SceneObserverPrompt({
        agentNumber: w.agentNumber,
        totalAgents: w.totalAgents,
        category: input.category,
        customCategory: input.customCategory,
        clipDurationSec: w.clipDurationSec
      });

      const obs = await callJsonWithRetry<SceneObserverOutput>({
        label: `Stage 1 Scene Observer #${w.agentNumber}`,
        initialPrompt: stage1Prompt,
        invoke: (p) => generateJsonWithVideo(p, clipPath, aiTimeoutMs),
        validate: (parsed) => {
          if (!Array.isArray(parsed?.beats)) {
            throw new Error('Missing beats array in Scene Observer response.');
          }
          return parsed;
        },
        warnings
      });

      const converted = convertWindowBeatsToAbsolute(w, obs);
      warnings.push(...converted.warnings);
      allWindowBeats.push(converted.beats);
    }
    updateStage(
      2,
      'completed',
      `Observed ${allWindowBeats.reduce((acc, list) => acc + list.length, 0)} raw scene beats.`
    );

    // ------------------------------------------------------------------------
    // STEP 3: Merge all chronological beat logs
    // ------------------------------------------------------------------------
    updateStage(3, 'running', 'Merging chronological beat logs...');
    const mergedBeats = mergeChronologicalBeatLogs(allWindowBeats);
    if (mergedBeats.length === 0) {
      throw new Error('No valid visual beats were observed from the source video.');
    }
    const observedBeatLogsText = formatObservedBeatLogsText(mergedBeats);
    const lowImportanceAbsRanges: TimeRange[] = mergedBeats
      .filter((b) => isLowImportanceOrFillerBeat(b))
      .map((b) => ({ startSec: b.absStartSec, endSec: b.absEndSec }));
    updateStage(3, 'completed', `Merged ${mergedBeats.length} chronological beats.`);

    // ------------------------------------------------------------------------
    // STEP 4: Generate a Master Story Blueprint
    // ------------------------------------------------------------------------
    updateStage(4, 'running', 'Synthesizing Master Story Blueprint...');
    const effectiveSeriesContinuity = sanitizeSeriesContinuityContext(input.seriesContinuity);
    const stage2Prompt = buildStage2MasterArchitectPrompt({
      category: input.category,
      customCategory: input.customCategory,
      sourceDurationSec: probe.durationSec,
      targetLanguage: input.targetLanguage,
      observedBeatLogs: observedBeatLogsText,
      seriesContinuity: effectiveSeriesContinuity
    });

    const blueprint = await callJsonWithRetry<MasterStoryBlueprint>({
      label: 'Stage 2 Master Story Architect',
      initialPrompt: stage2Prompt,
      invoke: (p) => generateJsonText(p, aiTimeoutMs),
      validate: (parsed) => {
        if (typeof parsed?.masterSummary !== 'string' || !parsed.masterSummary.trim()) {
          throw new Error('Master Story Architect returned empty masterSummary.');
        }
        return {
          suggestedTitle:
            typeof parsed.suggestedTitle === 'string' && parsed.suggestedTitle.trim()
              ? parsed.suggestedTitle.trim()
              : 'Original Video Recap',
          masterSummary: parsed.masterSummary.trim()
        };
      },
      warnings
    });

    result.title = blueprint.suggestedTitle;
    result.masterSummary = blueprint.masterSummary;
    updateStage(4, 'completed', `Blueprint ready: "${blueprint.suggestedTitle}"`);

    // ------------------------------------------------------------------------
    // STEP 5: Generate the main spoken recap script
    // ------------------------------------------------------------------------
    updateStage(5, 'running', 'Writing chronological spoken recap script...');
    const bounds = resolveSentenceBounds({
      targetLength: input.targetLength,
      targetDurationSec: input.targetDurationSec,
      sourceDurationSec: probe.durationSec,
      minSentences: input.minSentences,
      maxSentences: input.maxSentences
    });

    const scriptChunks = planStage4ScriptChunks({
      sourceDurationSec: probe.durationSec,
      targetDurationSec: bounds.targetDurationSec,
      minSentences: bounds.minSentences,
      maxSentences: bounds.maxSentences,
      beats: mergedBeats
    });

    let sentences: GeneratedSentenceItem[] | null = null;
    let usedChunkedStage4 = false;

    if (scriptChunks.length >= 2) {
      const chunkOutputs: Array<{
        chunk: Stage4ScriptChunkPlan;
        sentences: GeneratedSentenceItem[];
      }> = [];
      let previousChunkTailSentences: string[] = [];
      let chunkedFailed = false;

      for (const chunk of scriptChunks) {
        updateStage(
          5,
          'running',
          `Writing script chunk ${chunk.chunkIndex}/${chunk.totalChunks} (${Math.floor(chunk.startSec / 60)}:${String(Math.floor(chunk.startSec % 60)).padStart(2, '0')}–${Math.floor(chunk.endSec / 60)}:${String(Math.floor(chunk.endSec % 60)).padStart(2, '0')})...`
        );
        const chunkPrompt = buildStage4ChunkScriptwriterPrompt({
          category: input.category,
          customCategory: input.customCategory,
          narrationTone: input.narrationTone,
          scriptStyle: input.scriptStyle,
          targetLength: input.targetLength,
          targetLanguage: input.targetLanguage,
          sourceDurationSec: probe.durationSec,
          masterSummary: blueprint.masterSummary,
          chunk,
          previousChunkTailSentences,
          seriesContinuity: effectiveSeriesContinuity
        });

        try {
          const rawChunk = await callJsonWithRetry<{ sentences: unknown[] }>({
            label: `Stage 4 Chunked Scriptwriter #${chunk.chunkIndex}/${chunk.totalChunks}`,
            initialPrompt: chunkPrompt,
            invoke: (p) => generateJsonText(p, aiTimeoutMs),
            validate: (parsed) => {
              if (!Array.isArray(parsed?.sentences) || parsed.sentences.length === 0) {
                throw new Error(
                  `Chunked Scriptwriter #${chunk.chunkIndex}/${chunk.totalChunks} returned missing sentences.`
                );
              }
              return parsed;
            },
            warnings
          });

          let validatedChunk = validateGeneratedSentences(
            rawChunk,
            probe.durationSec,
            input.targetLanguage
          );
          warnings.push(...validatedChunk.warnings);

          const chunkExpandThreshold = Math.max(3, Math.floor(chunk.minSentences * 0.65));
          if (
            input.minSentences === undefined &&
            validatedChunk.sentences.length < chunkExpandThreshold
          ) {
            try {
              const expandChunkPrompt = `${chunkPrompt}

CRITICAL CHUNK EXPANSION REVISION (Chunk ${chunk.chunkIndex}/${chunk.totalChunks}):
Your draft only had ${validatedChunk.sentences.length} sentences for ${chunk.startSec.toFixed(1)}s–${chunk.endSec.toFixed(1)}s, which skips important dialogue/scenes.
Rewrite THIS chunk only with strictly ${chunk.minSentences} to ${chunk.maxSentences} concise spoken sentences covering every visual and spoken dialogue beat inside ${chunk.startSec.toFixed(1)}s–${chunk.endSec.toFixed(1)}s.`;
              const expRaw = await generateJsonText(expandChunkPrompt, aiTimeoutMs);
              const expParsed = parseStrictJsonResponse<{ sentences: unknown[] }>(expRaw);
              if (
                Array.isArray(expParsed?.sentences) &&
                expParsed.sentences.length > validatedChunk.sentences.length
              ) {
                const expVal = validateGeneratedSentences(
                  expParsed,
                  probe.durationSec,
                  input.targetLanguage
                );
                if (expVal.sentences.length > validatedChunk.sentences.length) {
                  validatedChunk = expVal;
                  warnings.push(...expVal.warnings);
                }
              }
            } catch {
              // Keep initial chunk sentences if expansion fails
            }
          }

          chunkOutputs.push({ chunk, sentences: validatedChunk.sentences });
          previousChunkTailSentences = validatedChunk.sentences.slice(-3).map((s) => s.text);
        } catch (chunkErr) {
          warnings.push(
            `Chunked Scriptwriter #${chunk.chunkIndex}/${chunk.totalChunks} failed (${chunkErr instanceof Error ? chunkErr.message : String(chunkErr)}); falling back to single-pass scriptwriter.`
          );
          chunkedFailed = true;
          break;
        }
      }

      if (!chunkedFailed && chunkOutputs.length === scriptChunks.length) {
        const mergedChunkSentences = mergeStage4ChunkSentences(chunkOutputs, probe.durationSec);
        if (mergedChunkSentences.length > 0) {
          const budgeted = enforceTargetSentenceBudget(
            mergedChunkSentences,
            bounds,
            input.targetLanguage
          );
          if (budgeted.trimmed) {
            warnings.push(
              `Target Length (${Math.round(bounds.targetDurationSec)}s) guard condensed chunked script from ${mergedChunkSentences.length} sentences (~${Math.round(budgeted.estimatedSecBefore)}s) to ${budgeted.sentences.length} sentences (~${Math.round(budgeted.estimatedSecAfter)}s).`
            );
          }
          sentences = budgeted.sentences;
          usedChunkedStage4 = true;
        }
      }
    }

    const isOriginalMode = isOriginalTargetLength(input.targetLength);

    if (!sentences) {
      const stage4Prompt = buildStage4LeadScriptwriterPrompt({
        category: input.category,
        customCategory: input.customCategory,
        narrationTone: input.narrationTone,
        scriptStyle: input.scriptStyle,
        targetLength: input.targetLength,
        minSentences: bounds.minSentences,
        maxSentences: bounds.maxSentences,
        targetDurationSec: bounds.targetDurationSec,
        targetLanguage: input.targetLanguage,
        sourceDurationSec: probe.durationSec,
        masterSummary: blueprint.masterSummary,
        chronologicalVisualBeats: observedBeatLogsText,
        seriesContinuity: effectiveSeriesContinuity
      });

      const rawScript = await callJsonWithRetry<{ sentences: unknown[] }>({
        label: 'Stage 4 Lead Recap Scriptwriter',
        initialPrompt: stage4Prompt,
        invoke: (p) => generateJsonText(p, aiTimeoutMs),
        validate: (parsed) => {
          if (!Array.isArray(parsed?.sentences) || parsed.sentences.length === 0) {
            throw new Error('Lead Recap Scriptwriter returned missing sentences.');
          }
          return parsed;
        },
        warnings
      });

      let validatedScript = validateGeneratedSentences(
        rawScript,
        probe.durationSec,
        input.targetLanguage
      );
      warnings.push(...validatedScript.warnings);

      // If AI over-generated beyond Target Length budget, run one focused AI Condense Revision.
      // In Original mode, if AI under-generated (<80% of full original video duration), run one focused Expansion Revision.
      const initialEstSec = validatedScript.sentences.reduce(
        (sum, s) => sum + estimateSpeechDurationSec(s.text, input.targetLanguage),
        0
      );
      if (
        validatedScript.sentences.length > bounds.maxSentences ||
        initialEstSec > bounds.targetDurationSec * 1.15
      ) {
        try {
          const condensePrompt = `${stage4Prompt}

CRITICAL TARGET LENGTH CONDENSE REVISION:
Your previous draft had ${validatedScript.sentences.length} sentences (~${Math.round(initialEstSec)}s), which is TOO LONG for the strict Target Length of ${Math.round(bounds.targetDurationSec)}s.
Rewrite a tighter, punchier chronological recap covering the full beginning-to-end story in strictly ${bounds.minSentences} to ${bounds.maxSentences} concise sentences (~${Math.round(bounds.targetDurationSec)}s total spoken duration).`;
          const condensedRaw = await generateJsonText(condensePrompt, aiTimeoutMs);
          const condensedParsed = parseStrictJsonResponse<{ sentences: unknown[] }>(condensedRaw);
          if (Array.isArray(condensedParsed?.sentences) && condensedParsed.sentences.length > 0) {
            const condensedVal = validateGeneratedSentences(
              condensedParsed,
              probe.durationSec,
              input.targetLanguage
            );
            const condensedEst = condensedVal.sentences.reduce(
              (sum, s) => sum + estimateSpeechDurationSec(s.text, input.targetLanguage),
              0
            );
            if (condensedVal.sentences.length >= 2 && condensedEst < initialEstSec) {
              validatedScript = condensedVal;
              warnings.push(...condensedVal.warnings);
            }
          }
        } catch {
          // Fall through to deterministic budget guard below
        }
      } else if (
        isOriginalMode &&
        input.minSentences === undefined &&
        (validatedScript.sentences.length < Math.floor(bounds.minSentences * 0.88) ||
          initialEstSec < bounds.targetDurationSec * 0.8)
      ) {
        try {
          const expandPrompt = `${stage4Prompt}

CRITICAL ORIGINAL FULL-DURATION EXPANSION REVISION:
Your previous draft only had ${validatedScript.sentences.length} sentences (~${Math.round(initialEstSec)}s), which is TOO SHORT for Original full-length mode (${probe.durationSec.toFixed(1)}s).
Expand the chronological narration to cover the ENTIRE ${probe.durationSec.toFixed(1)}s video from 0.0s to the final second in strictly ${bounds.minSentences} to ${bounds.maxSentences} natural spoken sentences (~${Math.round(bounds.targetDurationSec)}s total spoken duration).`;
          const expandedRaw = await generateJsonText(expandPrompt, aiTimeoutMs);
          const expandedParsed = parseStrictJsonResponse<{ sentences: unknown[] }>(expandedRaw);
          if (
            Array.isArray(expandedParsed?.sentences) &&
            expandedParsed.sentences.length > validatedScript.sentences.length
          ) {
            const expandedVal = validateGeneratedSentences(
              expandedParsed,
              probe.durationSec,
              input.targetLanguage
            );
            if (expandedVal.sentences.length > validatedScript.sentences.length) {
              validatedScript = expandedVal;
              warnings.push(...expandedVal.warnings);
            }
          }
        } catch {
          // Keep initial validated sentences if expansion pass fails
        }
      }

      // Hard deterministic Target Length guard (always preserves opening & ending across full story arc)
      const budgeted = enforceTargetSentenceBudget(
        validatedScript.sentences,
        bounds,
        input.targetLanguage
      );
      if (budgeted.trimmed) {
        warnings.push(
          `Target Length (${Math.round(bounds.targetDurationSec)}s) guard condensed script from ${validatedScript.sentences.length} sentences (~${Math.round(budgeted.estimatedSecBefore)}s) to ${budgeted.sentences.length} sentences (~${Math.round(budgeted.estimatedSecAfter)}s).`
        );
      }
      sentences = budgeted.sentences;
    }

    updateStage(
      5,
      'completed',
      usedChunkedStage4
        ? `Generated ${sentences.length} chronological sentences across ${scriptChunks.length} focused chunks (Target: ${Math.round(bounds.targetDurationSec)}s).`
        : `Generated ${sentences.length} chronological sentences (Target: ${Math.round(bounds.targetDurationSec)}s).`
    );

    // ------------------------------------------------------------------------
    // STEP 6: Rewrite and polish every sentence individually
    // ------------------------------------------------------------------------
    updateStage(6, 'running', `Polishing ${sentences.length} sentences individually...`);
    const polishedSentences: GeneratedSentenceItem[] = [];
    for (const s of sentences) {
      const stage5Prompt = buildStage5SentenceEditorPrompt({
        category: input.category,
        customCategory: input.customCategory,
        narrationTone: input.narrationTone,
        scriptStyle: input.scriptStyle,
        targetLanguage: input.targetLanguage,
        masterSummary: blueprint.masterSummary,
        visualHint: s.visualHint,
        currentSentence: s.text,
        seriesContinuity: effectiveSeriesContinuity
      });

      try {
        const edited = await callJsonWithRetry<{ text: string }>({
          label: `Stage 5 Sentence Editor #${s.index}`,
          initialPrompt: stage5Prompt,
          invoke: (p) => generateJsonText(p, aiTimeoutMs),
          validate: (parsed) => {
            if (typeof parsed?.text !== 'string' || !parsed.text.trim()) {
              throw new Error('Sentence editor returned empty text.');
            }
            return parsed;
          },
          warnings
        });
        const cleanEdited = sanitizeSpokenSentenceText(edited.text, input.targetLanguage);
        const isBloated =
          Boolean(cleanEdited) && cleanEdited.length > Math.round(s.text.length * 1.25) + 12;
        polishedSentences.push({
          ...s,
          originalText: s.text,
          text: !cleanEdited || isBloated ? s.text : cleanEdited
        });
      } catch (editErr) {
        warnings.push(
          `Sentence #${s.index} polish failed (${editErr instanceof Error ? editErr.message : String(editErr)}); kept Stage 4 sentence.`
        );
        polishedSentences.push({ ...s });
      }
    }
    result.sentences = polishedSentences;
    updateStage(6, 'completed', `Individually polished ${polishedSentences.length} sentences.`);

    // ------------------------------------------------------------------------
    // STEP 8 (Pre-measure) or STEP 7: Match every sentence with a non-repeating video interval
    // Note: Keep exact 12-step flow order! Stage 6 uses estimated/required duration per sentence,
    // then Step 8 generates real voiceover and Step 9 matches voice duration with visual duration via atempo.
    // ------------------------------------------------------------------------
    updateStage(7, 'running', 'Detecting shot-cut boundaries & matching non-repeating scenes...');
    const alreadyUsedAbsRanges: TimeRange[] = [];
    const matchBySentenceIndex = new Map<number, SceneMatchResult>();
    const stage6MatchErrors: string[] = [];

    if (isOriginalMode) {
      // Original full-duration mode preserves 100% of sentences and covers [0, probe.durationSec] seamlessly
      const origMatches = buildOriginalContiguousSceneMatches(polishedSentences, probe.durationSec);
      for (const m of origMatches) {
        matchBySentenceIndex.set(m.sentenceIndex, m);
      }
    } else {
      // Assign each sentence to the analysis window containing its refSec
      const windowSentencesMap = new Map<number, GeneratedSentenceItem[]>();
      for (const s of polishedSentences) {
        let targetWin = windows.find((w) => s.refSec >= w.startSec && s.refSec <= w.endSec);
        if (!targetWin) {
          targetWin = windows[windows.length - 1];
        }
        const list = windowSentencesMap.get(targetWin.agentNumber) || [];
        list.push(s);
        windowSentencesMap.set(targetWin.agentNumber, list);
      }

      for (let winIdx = 0; winIdx < windows.length; winIdx++) {
        const w = windows[winIdx];
        const windowClipPath = windowClipPaths[winIdx];
        const batch = windowSentencesMap.get(w.agentNumber);
        if (!batch || batch.length === 0) continue;

        const shotCuts = await detectShotCuts(sourcePath, w);
        const shotCutsAbsSec = shotCuts.map((c) => Number((w.startSec + c).toFixed(3)));
        const usedInWindowRel: TimeRange[] = alreadyUsedAbsRanges
          .filter((r) => r.endSec > w.startSec && r.startSec < w.endSec)
          .map((r) => ({
            startSec: Math.max(0, Number((r.startSec - w.startSec).toFixed(3))),
            endSec: Math.min(w.clipDurationSec, Number((r.endSec - w.startSec).toFixed(3)))
          }));

        const requiredDurMap = new Map<number, number>();
        const sentencesToMatch = batch.map((s) => {
          const reqDur = estimateSpeechDurationSec(s.text, input.targetLanguage);
          requiredDurMap.set(s.index, reqDur);
          return {
            index: s.index,
            sentenceText: s.text,
            requiredDurationSec: reqDur,
            refSec: Number(Math.max(0, Math.min(w.clipDurationSec, s.refSec - w.startSec)).toFixed(2)),
            visualHint: s.visualHint
          };
        });

        const stage6Prompt = buildStage6SceneMatchPrompt({
          category: input.category,
          customCategory: input.customCategory,
          clipDurationSec: w.clipDurationSec,
          shotCutBoundaries: shotCuts,
          alreadyUsedRanges: usedInWindowRel,
          sentencesToMatch
        });

        let aiMatches: Array<{
          sentenceIndex: number;
          relStartSec: number;
          relEndSec: number;
          reason?: string;
        }> = [];

        const invokeStage6 = (p: string) =>
          windowClipPath && fs.existsSync(windowClipPath)
            ? generateJsonWithVideo(p, windowClipPath, aiTimeoutMs)
            : generateJsonText(p, aiTimeoutMs);

        try {
          const parsedMatches = await callJsonWithRetry<{ matches: Array<Record<string, unknown>> }>({
            label: `Stage 6 Scene Match (Window #${w.agentNumber})`,
            initialPrompt: stage6Prompt,
            invoke: invokeStage6,
            validate: (parsed) => {
              if (!Array.isArray(parsed?.matches)) {
                throw new Error('Scene Match agent returned missing matches array.');
              }
              return parsed;
            },
            warnings
          });
          aiMatches = parsedMatches.matches
            .map((item) => normalizeAiSceneMatchCandidate(item, w.startSec, w.clipDurationSec))
            .filter((item): item is NonNullable<typeof item> => item !== null);
        } catch (matchErr) {
          const errMsg = matchErr instanceof Error ? matchErr.message : String(matchErr);
          stage6MatchErrors.push(`Window #${w.agentNumber}: ${errMsg}`);
          warnings.push(
            `Scene Match AI fallback triggered for window #${w.agentNumber} (${errMsg}); using deterministic non-overlapping shot alignment.`
          );
        }

        const batchUsedAbsRanges: TimeRange[] = [];
        let lastAcceptedAbsStartSec: number | undefined;
        for (const s of batch) {
          const reqDur = requiredDurMap.get(s.index) || 4.5;
          const candidate = aiMatches.find((m) => Number(m?.sentenceIndex) === s.index);

          if (candidate) {
            const validation = validateSceneMatchCandidate({
              sentenceIndex: s.index,
              relStartSec: Number(candidate.relStartSec),
              relEndSec: Number(candidate.relEndSec),
              reason: candidate.reason,
              requiredDurationSec: reqDur,
              refSec: s.refSec,
              minChronologicalAbsStartSec: lastAcceptedAbsStartSec,
              windowStartSec: w.startSec,
              clipDurationSec: w.clipDurationSec,
              alreadyUsedAbsRanges,
              batchUsedAbsRanges,
              lowImportanceAbsRanges
            });
            if (validation.valid) {
              if (validation.durationWarning) {
                warnings.push(validation.durationWarning);
              }
              batchUsedAbsRanges.push({
                startSec: validation.match.absStartSec,
                endSec: validation.match.absEndSec
              });
              alreadyUsedAbsRanges.push({
                startSec: validation.match.absStartSec,
                endSec: validation.match.absEndSec
              });
              lastAcceptedAbsStartSec = validation.match.absStartSec;
              matchBySentenceIndex.set(s.index, validation.match);
              continue;
            }
            warnings.push(
              `Sentence #${s.index} AI visual match rejected (${validation.reason}); auto-aligning to nearest non-overlapping shot.`
            );
          } else {
            warnings.push(
              `Sentence #${s.index}: no AI visual match returned; auto-aligning to nearest non-overlapping shot near ${s.refSec.toFixed(1)}s.`
            );
          }

          // Smart deterministic non-overlapping fallback anchored near refSec & shot-cut boundaries
          const fallbackMatch = findNonOverlappingFallbackVisualRange({
            sentenceIndex: s.index,
            refSec: s.refSec,
            requiredDurationSec: reqDur,
            sourceDurationSec: probe.durationSec,
            windowStartSec: w.startSec,
            clipDurationSec: w.clipDurationSec,
            shotCutsAbsSec,
            alreadyUsedAbsRanges,
            lowImportanceAbsRanges
          });
          if (fallbackMatch) {
            batchUsedAbsRanges.push({
              startSec: fallbackMatch.absStartSec,
              endSec: fallbackMatch.absEndSec
            });
            alreadyUsedAbsRanges.push({
              startSec: fallbackMatch.absStartSec,
              endSec: fallbackMatch.absEndSec
            });
            matchBySentenceIndex.set(s.index, fallbackMatch);
          } else {
            matchBySentenceIndex.set(s.index, createSceneMatchFallback(s.index));
          }
        }
      }
    }

    const orderedMatches: SceneMatchResult[] = polishedSentences.map(
      (s) => matchBySentenceIndex.get(s.index) || createSceneMatchFallback(s.index)
    );
    result.sceneMatches = orderedMatches;

    const validMatchedPairs = polishedSentences
      .map((sentence) => {
        const match = matchBySentenceIndex.get(sentence.index);
        if (!match || match.needsFallback) return null;
        return { sentence, match };
      })
      .filter((x): x is { sentence: GeneratedSentenceItem; match: SceneMatchItem } => x !== null);

    if (validMatchedPairs.length === 0) {
      const detailSuffix =
        stage6MatchErrors.length > 0 ? ` Details: ${stage6MatchErrors.join(' | ')}` : '';
      throw new Error(`No suitable non-overlapping visual ranges found for any sentence.${detailSuffix}`);
    }
    updateStage(
      7,
      'completed',
      isOriginalMode
        ? `Locked ${validMatchedPairs.length}/${polishedSentences.length} sentences across full original ${probe.durationSec.toFixed(1)}s timeline.`
        : `Matched ${validMatchedPairs.length}/${polishedSentences.length} sentences to non-repeating video intervals.`
    );

    // ------------------------------------------------------------------------
    // STEP 8: Generate sentence-by-sentence voiceover
    // ------------------------------------------------------------------------
    let voiceDoneCount = 0;
    const voiceTotalCount = validMatchedPairs.length;
    updateStage(8, 'running', formatVoiceLineProgressLabel(0, voiceTotalCount));
    const rawVoiceClips: Array<{
      sentence: GeneratedSentenceItem;
      match: SceneMatchItem;
      rawWavPath: string;
      rawDurationSec: number;
    }> = [];

    for (const pair of validMatchedPairs) {
      const rawWavPath = path.join(
        ORIGINAL_RECAP_WORK_DIR,
        `${jobId}_vo_raw_${pair.sentence.index}.wav`
      );
      try {
        const ttsOut = await synthesizeSentenceVoiceover({
          text: pair.sentence.text,
          voiceId: input.voiceId || 'Kore',
          targetLanguage: input.targetLanguage,
          narrationTone: input.narrationTone,
          destWavPath: rawWavPath
        });
        if (ttsOut.wavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
          tempFilesToCleanup.push(ttsOut.wavPath);
        }
        rawVoiceClips.push({
          sentence: pair.sentence,
          match: pair.match,
          rawWavPath: ttsOut.wavPath,
          rawDurationSec: ttsOut.durationSec
        });
        voiceDoneCount += 1;
        updateStage(8, 'running', formatVoiceLineProgressLabel(voiceDoneCount, voiceTotalCount));
      } catch (ttsErr) {
        throw new Error(
          `TTS failure on sentence #${pair.sentence.index}: ${ttsErr instanceof Error ? ttsErr.message : String(ttsErr)}`
        );
      }
    }
    updateStage(8, 'completed', `Synthesized ${rawVoiceClips.length} sentence voiceover clips.`);

    // ------------------------------------------------------------------------
    // STEP 9: Match voice duration with visual duration (atempo={{tempoRatio}})
    // ------------------------------------------------------------------------
    updateStage(9, 'running', 'Matching voiceover durations with visual durations via atempo...');
    const finalClipPaths: string[] = [];
    const voiceoverTimeline: VoiceoverTimelineItem[] = [];
    const renderPairs: Array<{ match: SceneMatchItem; voiceItem: VoiceoverTimelineItem }> = [];
    let runningTimelineSec = 0;

    if (isOriginalMode) {
      const origPlan = buildOriginalFullDurationPlan({
        sentences: rawVoiceClips.map((c) => c.sentence),
        rawVoiceDurationsSec: rawVoiceClips.map((c) => c.rawDurationSec),
        sourceDurationSec: probe.durationSec
      });
      if (origPlan.uniformTempoRatio > 1.02) {
        warnings.push(
          `Applied smooth ${origPlan.uniformTempoRatio.toFixed(2)}x voiceover pace to align ${origPlan.totalRawVoiceSec.toFixed(1)}s narration with exact Original duration (${probe.durationSec.toFixed(1)}s).`
        );
      }

      const updatedMatches: SceneMatchItem[] = [];
      for (let i = 0; i < rawVoiceClips.length; i++) {
        const clip = rawVoiceClips[i];
        const slot = origPlan.slots[i];
        const timingFilter = buildOriginalClipTimingFilter(slot);

        let finalWavPath = clip.rawWavPath;
        if (timingFilter) {
          const adjPath = path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_vo_orig_${clip.sentence.index}.wav`
          );
          const adjusted = await applyTempoToAudio(clip.rawWavPath, adjPath, timingFilter);
          finalWavPath = adjusted.wavPath;
          if (finalWavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
            tempFilesToCleanup.push(finalWavPath);
          }
        }

        const updatedMatch: SceneMatchItem = {
          ...clip.match,
          relStartSec: slot.visualStartSec,
          relEndSec: slot.visualEndSec,
          absStartSec: slot.visualStartSec,
          absEndSec: slot.visualEndSec,
          needsFallback: false
        };
        updatedMatches.push(updatedMatch);

        const item: VoiceoverTimelineItem = {
          sentenceIndex: clip.sentence.index,
          text: clip.sentence.text,
          voiceStartSec: slot.voiceStartSec,
          voiceEndSec: slot.voiceEndSec,
          voiceDurationSec: slot.slotDurationSec,
          visualStartSec: slot.visualStartSec,
          visualEndSec: slot.visualEndSec,
          visualDurationSec: slot.slotDurationSec,
          tempoRatio: slot.tempoRatio,
          rawVoiceDurationSec: slot.rawVoiceDurationSec
        };

        finalClipPaths.push(finalWavPath);
        voiceoverTimeline.push(item);
        renderPairs.push({ match: updatedMatch, voiceItem: item });
      }
      result.sceneMatches = updatedMatches;
    } else {
      const rawTotalVoiceSec = rawVoiceClips.reduce((sum, c) => sum + c.rawDurationSec, 0);
      const targetPaceFactor = computeTargetDurationPaceFactor(
        rawTotalVoiceSec,
        bounds.targetDurationSec
      );
      if (targetPaceFactor > 1.02) {
        warnings.push(
          `Applied smooth ${targetPaceFactor.toFixed(2)}x voiceover pace to align ${rawTotalVoiceSec.toFixed(1)}s narration with Target Length (${Math.round(bounds.targetDurationSec)}s).`
        );
      }

      for (const clip of rawVoiceClips) {
        const visualDur = Number(
          Math.max(0.2, clip.match.absEndSec - clip.match.absStartSec).toFixed(3)
        );
        const tempoPlan = computeVoiceoverTempoMatch(clip.rawDurationSec, visualDur);
        if (tempoPlan.warning) {
          warnings.push(`Sentence #${clip.sentence.index}: ${tempoPlan.warning}`);
        }

        const combinedTempo = Number(
          Math.max(0.95, Math.min(1.25, tempoPlan.tempoRatio * targetPaceFactor)).toFixed(4)
        );
        const needsCombinedTempo = Math.abs(combinedTempo - 1.0) >= 0.025;

        let finalWavPath = clip.rawWavPath;
        let actualVoiceDur = clip.rawDurationSec;

        if (needsCombinedTempo) {
          const adjPath = path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_vo_tempo_${clip.sentence.index}.wav`
          );
          const adjusted = await applyTempoToAudio(
            clip.rawWavPath,
            adjPath,
            buildAtempoFilterChain(combinedTempo)
          );
          finalWavPath = adjusted.wavPath;
          actualVoiceDur = adjusted.durationSec;
          if (finalWavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
            tempFilesToCleanup.push(finalWavPath);
          }
        }

        const voiceStartSec = Number(runningTimelineSec.toFixed(3));
        const voiceEndSec = Number((runningTimelineSec + actualVoiceDur).toFixed(3));
        runningTimelineSec = voiceEndSec;

        const item: VoiceoverTimelineItem = {
          sentenceIndex: clip.sentence.index,
          text: clip.sentence.text,
          voiceStartSec,
          voiceEndSec,
          voiceDurationSec: Number(actualVoiceDur.toFixed(3)),
          visualStartSec: clip.match.absStartSec,
          visualEndSec: clip.match.absEndSec,
          visualDurationSec: visualDur,
          tempoRatio: needsCombinedTempo ? combinedTempo : 1.0,
          rawVoiceDurationSec: Number(clip.rawDurationSec.toFixed(3))
        };

        finalClipPaths.push(finalWavPath);
        voiceoverTimeline.push(item);
        renderPairs.push({ match: clip.match, voiceItem: item });
      }
    }

    const masterVoicePath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_master_voice.wav`);
    const assembled = await assembleVoiceoverMaster(finalClipPaths, masterVoicePath);
    if (assembled.wavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
      tempFilesToCleanup.push(assembled.wavPath);
    }
    result.voiceoverTimeline = voiceoverTimeline;
    updateStage(
      9,
      'completed',
      `Assembled master voiceover timeline (${assembled.durationSec.toFixed(1)}s).`
    );

    // ------------------------------------------------------------------------
    // STEP 10: Mix voiceover, original audio, BGM, and SFX
    // ------------------------------------------------------------------------
    updateStage(10, 'running', 'Configuring 44.1kHz stereo audio mix graph...');
    const bgmPath = await resolveOptionalAudioPath(input.bgmInput);
    const sfxPath = await resolveOptionalAudioPath(input.sfxInput);

    const audioMix = buildAudioMixFilterGraph({
      useOriginalAudio: Boolean(input.useOriginalAudio),
      hasSourceAudio: probe.hasAudio,
      originalAudioVolume: input.originalAudioVolume,
      hasBgm: Boolean(bgmPath),
      backgroundMusicVolume: input.backgroundMusicVolume,
      hasSfx: Boolean(sfxPath),
      sfxVolume: input.sfxVolume,
      sfxDelayMs: input.sfxDelayMs
    });
    result.audioMix = audioMix;
    updateStage(
      10,
      'completed',
      `Audio mix configured (44100Hz stereo AAC 192k, orig=${audioMix.useOriginalAudio ? audioMix.originalAudioVolume : 'muted'}, bgm=${audioMix.hasBgm ? audioMix.backgroundMusicVolume : 'off'}, sfx=${audioMix.hasSfx ? audioMix.sfxVolume : 'off'}).`
    );

    // ------------------------------------------------------------------------
    // STEP 11: Generate subtitles (with optional separate Subtitle Language translation + Watermark/TimedText ASS)
    // ------------------------------------------------------------------------
    updateStage(11, 'running', 'Generating timed subtitles from final edited sentences...');
    let subtitleTimeline: SubtitleTimelineItem[] = buildSubtitleTimeline(voiceoverTimeline);
    const effectiveSubtitleLanguage = (input.subtitleLanguage || input.targetLanguage || 'Burmese').trim();
    const needsSubTranslation =
      input.subtitlesEnabled !== false &&
      subtitleTimeline.length > 0 &&
      effectiveSubtitleLanguage.toLowerCase() !== String(input.targetLanguage || 'Burmese').trim().toLowerCase();

    if (needsSubTranslation) {
      try {
        const subTransPrompt = buildStage11SubtitleTranslatePrompt({
          sourceLanguage: input.targetLanguage,
          subtitleLanguage: effectiveSubtitleLanguage,
          lines: subtitleTimeline.map((s) => ({
            sentenceIndex: s.sentenceIndex,
            text: s.text
          }))
        });
        const translatedRes = await callJsonWithRetry<{
          lines: Array<{ sentenceIndex: number; text: string }>;
        }>({
          label: `Stage 11 Subtitle Translator (${effectiveSubtitleLanguage})`,
          initialPrompt: subTransPrompt,
          invoke: (p) => generateJsonText(p, aiTimeoutMs),
          validate: (parsed) => {
            if (!Array.isArray(parsed?.lines) || parsed.lines.length === 0) {
              throw new Error('Subtitle translator returned empty lines.');
            }
            return parsed;
          },
          warnings
        });
        const lineMap = new Map<number, string>();
        for (const item of translatedRes.lines) {
          const idx = Number(item?.sentenceIndex);
          const txt = typeof item?.text === 'string' ? item.text.trim() : '';
          if (Number.isFinite(idx) && txt) {
            lineMap.set(idx, txt);
          }
        }
        subtitleTimeline = subtitleTimeline.map((item) => ({
          ...item,
          text: lineMap.get(item.sentenceIndex) || item.text
        }));
      } catch (transErr) {
        warnings.push(
          `Subtitle translation to ${effectiveSubtitleLanguage} failed (${transErr instanceof Error ? transErr.message : String(transErr)}); kept ${input.targetLanguage} subtitles.`
        );
      }
    }

    result.subtitleTimeline = subtitleTimeline;

    let assFilePath: string | null = null;
    const outputEditPlan = buildOriginalRecapVideoEditFilters(
      probe.width,
      probe.height,
      input.editSettings
    );
    const hasWatermarkText = Boolean(
      input.editSettings?.watermarkText?.enabled &&
        input.editSettings.watermarkText.text?.trim()
    );
    const hasTimedTexts = Boolean(
      Array.isArray(input.editSettings?.timedTexts) &&
        input.editSettings.timedTexts.some(
          (tt) => tt && tt.endSec > tt.startSec && tt.text?.trim()
        )
    );
    const shouldWriteAss =
      (input.subtitlesEnabled !== false && subtitleTimeline.length > 0) ||
      hasWatermarkText ||
      hasTimedTexts;

    if (shouldWriteAss) {
      try {
        const subContentRect = resolveVideoEditContentRect(
          probe.width,
          probe.height,
          input.editSettings,
          outputEditPlan.outW,
          outputEditPlan.outH
        );
        const assContent = buildSubtitleAssText(
          subtitleTimeline,
          outputEditPlan.outW,
          outputEditPlan.outH,
          effectiveSubtitleLanguage,
          {
            subtitlesEnabled: input.subtitlesEnabled !== false,
            fontStyle: input.editSettings?.subtitleFontStyle,
            style: input.editSettings?.subtitleStyle,
            fontSize: input.editSettings?.subtitleFontSize,
            positionY: input.editSettings?.subtitlePositionY,
            boxColor: input.editSettings?.subtitleBoxColor,
            textColor: input.editSettings?.subtitleTextColor,
            watermarkText: input.editSettings?.watermarkText,
            timedTexts: input.editSettings?.timedTexts,
            totalDurationSec: isOriginalMode
              ? Math.max(assembled.durationSec, probe.durationSec)
              : assembled.durationSec,
            contentRect: subContentRect,
            measureBoxes: measureOriginalRecapCueBoxesWithPango
          }
        );
        assFilePath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_subtitles.ass`);
        fs.writeFileSync(assFilePath, assContent, 'utf-8');
        tempFilesToCleanup.push(assFilePath);
      } catch (subErr) {
        warnings.push(
          `Subtitle file generation failed (${subErr instanceof Error ? subErr.message : String(subErr)}); continuing render without burn-in.`
        );
        assFilePath = null;
      }
    }
    updateStage(
      11,
      'completed',
      `Generated ${subtitleTimeline.length} ${effectiveSubtitleLanguage} subtitle cues${assFilePath ? ' (ASS burn-in ready)' : ' (burn-in disabled)'}.`
    );

    // ------------------------------------------------------------------------
    // STEP 12: Render the final recap video
    // ------------------------------------------------------------------------
    updateStage(12, 'running', 'Rendering final H.264 / AAC recap video...');
    const outputFilename = `${jobId}_final.mp4`;
    const outputVideoPath = path.join(ORIGINAL_RECAP_WORK_DIR, outputFilename);

    const renderedPath = await renderFinalVideo({
      jobId,
      sourcePath,
      probe,
      matchedItems: renderPairs,
      masterVoicePath: assembled.wavPath,
      bgmPath,
      sfxPath,
      audioMix,
      assFilePath,
      watermarkImagePath: input.watermarkImagePath || null,
      editSettings: input.editSettings,
      outputVideoPath
    });

    result.outputVideo = renderedPath;
    result.success = true;
    updateStage(12, 'completed', `Final recap video rendered: ${path.basename(renderedPath)}`);

    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const activeIdx = stages.findIndex((s) => s.status === 'running');
    if (activeIdx >= 0) {
      updateStage(activeIdx + 1, 'error', msg);
    }
    result.success = false;
    result.error = msg;
    warnings.push(msg);
    return result;
  } finally {
    for (const f of tempFilesToCleanup) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
  }
}

export function createDefaultOriginalRecapAdapters(options: {
  userGeminiApiKeys?: string[];
  allowAdminPool?: boolean;
  modelChain?: string[];
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
} = {}): Required<OriginalRecapAdapters> & {
  probeAudioDuration: (audioPath: string) => Promise<number>;
} {
  return {
    resolveVideoPath: defaultResolveVideoPath,
    resolveOptionalAudioPath: defaultResolveOptionalAudioPath,
    probeVideo: defaultProbeVideo,
    probeAudioDuration: defaultProbeAudioDuration,
    extractVideoWindow: defaultExtractVideoWindow,
    detectShotCuts: defaultDetectShotCuts,
    generateJsonWithVideo: (prompt, videoWindowPath, timeoutMs) =>
      defaultGenerateJsonWithVideo(
        prompt,
        videoWindowPath,
        timeoutMs,
        options.userGeminiApiKeys,
        options.modelChain,
        options.allowAdminPool
      ),
    generateJsonText: (prompt, timeoutMs) =>
      defaultGenerateJsonText(
        prompt,
        timeoutMs,
        options.userGeminiApiKeys,
        options.modelChain,
        options.allowAdminPool
      ),
    synthesizeSentenceVoiceover: (params) =>
      defaultSynthesizeSentenceVoiceover({
        ...params,
        userGeminiApiKeys: options.userGeminiApiKeys,
        allowAdminPool: options.allowAdminPool,
        synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3
      }),
    synthesizeGeminiSentenceBatch: (params) =>
      defaultSynthesizeGeminiSentenceBatch({
        ...params,
        userGeminiApiKeys: options.userGeminiApiKeys,
        allowAdminPool: options.allowAdminPool,
        synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3
      }),
    applyTempoToAudio: defaultApplyTempoToAudio,
    assembleVoiceoverMaster: defaultAssembleVoiceoverMaster,
    renderFinalVideo: defaultRenderFinalVideo
  };
}

