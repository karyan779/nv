import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import {
  formatVoiceLineProgressLabel,
  resolveBrandGridCoords
} from '../utils/recapEngine.ts';
import { parseGeminiApiKeyList } from './geminiKeyPoolRotator.ts';
import {
  ORIGINAL_RECAP_FLOW_STAGES,
  PRO_DIRECTOR_VOICE_OPTIONS,
  INVALID_JSON_RETRY_PROMPT,
  resolveOriginalRecapModelChain,
  resolveOriginalRecapVoiceSpec,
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
  batchSentencesForGeminiTts,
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
  computeMaxVisualCharsForFrame,
  buildSubtitleTimeline,
  splitSubtitleTimelineItems,
  buildSubtitleAssText,
  buildOriginalRecapVideoEditFilters,
  resolveVideoEditContentRect,
  resolveSafeRenderOutputFps,
  resolveSafeWorkingDimensions,
  resolveFfmpegRenderSpeedProfile,
  buildDirectContiguousVideoFilter,
  isContiguousFullSourceTimeline,
  type OriginalRecapCategory,
  type ScriptStyle,
  type NarrationTone,
  type TargetLength,
  type OriginalRecapEditSettings,
  type SeriesContinuityContext,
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
import {
  ORIGINAL_RECAP_WORK_DIR,
  createDefaultOriginalRecapAdapters,
  measureOriginalRecapCueBoxesWithPango,
  type VideoProbeInfo,
  type OriginalRecapAdapters
} from './originalRecapService.ts';
import {
  WorkerManager,
  WorkerNonRetryableError,
  resolveWorkerConfig,
  type WorkerConfig,
  type ProviderDeviceLimits,
  type WorkerProgressSnapshot,
  type WorkerStageStats
} from './workerManager.ts';

const execFileAsync = promisify(execFile);

export type WorkerTtsEngine = 'EDGE_TTS' | 'GEMINI_STANDARD_TTS' | 'GEMINI_LIVE_TTS';

export interface WorkerVoiceConfig {
  voiceId: string;
  voiceName?: string;
  ttsEngine?: WorkerTtsEngine;
  voiceSpeed?: number;
}

export interface WorkerAudioConfig {
  useOriginalAudio?: boolean;
  originalAudioVolume?: number;
  backgroundMusicVolume?: number;
  sfxVolume?: number;
  bgmInput?: string;
  sfxInput?: string;
  sfxDelayMs?: number;
}

export interface WorkerRenderConfig {
  autoRenderWorkers?: number;
  subtitlesEnabled?: boolean;
  subtitleLanguage?: string;
  watermarkImagePath?: string;
  editSettings?: OriginalRecapEditSettings;
}

export interface WorkerAnalysisWindowInput {
  chunkIndex: number;
  windowStartSec: number;
  windowEndSec: number;
  videoPath?: string;
}

export interface OriginalRecapWorkerAdapters extends OriginalRecapAdapters {
  probeAudioDuration?: (audioPath: string) => Promise<number>;
  renderSegment?: (params: {
    jobId: string;
    sentenceIndex: number;
    sourcePath: string;
    probe: VideoProbeInfo;
    visualStartSec: number;
    visualEndSec: number;
    voiceoverDurationSec: number;
    voiceoverAudioPath: string;
    subtitleText: string;
    destSegmentPath: string;
    signal?: AbortSignal;
  }) => Promise<string>;
  concatRenderedSegments?: (params: {
    jobId: string;
    segmentPaths: string[];
    probe: VideoProbeInfo;
    masterVoicePath: string;
    bgmPath: string | null;
    sfxPath: string | null;
    audioMix: AudioMixSummary;
    assFilePath: string | null;
    watermarkImagePath?: string | null;
    editSettings?: OriginalRecapEditSettings;
    outputVideoPath: string;
    signal?: AbortSignal;
  }) => Promise<string>;
}

export interface OriginalRecapWorkerController {
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  isPaused: () => boolean;
  isCancelled: () => boolean;
  getProgress: () => WorkerProgressSnapshot | null;
  getActiveManager: () => WorkerManager | null;
}

export function createOriginalRecapWorkerController(): OriginalRecapWorkerController & {
  _attachManager: (manager: WorkerManager | null) => void;
  _setLastProgress: (snap: WorkerProgressSnapshot) => void;
  _waitIfPaused: () => Promise<void>;
} {
  let paused = false;
  let cancelled = false;
  let activeManager: WorkerManager | null = null;
  let lastProgress: WorkerProgressSnapshot | null = null;
  const resumeResolvers: Array<() => void> = [];

  const flushResumeWaiters = () => {
    while (resumeResolvers.length > 0) {
      const r = resumeResolvers.shift();
      try {
        r?.();
      } catch {}
    }
  };

  return {
    pause: () => {
      paused = true;
      activeManager?.pause();
    },
    resume: () => {
      if (cancelled) return;
      paused = false;
      activeManager?.resume();
      flushResumeWaiters();
    },
    cancel: () => {
      cancelled = true;
      paused = false;
      activeManager?.cancel();
      flushResumeWaiters();
    },
    isPaused: () => paused,
    isCancelled: () => cancelled,
    getProgress: () => (activeManager ? activeManager.getProgress() : lastProgress),
    getActiveManager: () => activeManager,
    _attachManager: (manager: WorkerManager | null) => {
      activeManager = manager;
      if (manager) {
        if (cancelled) manager.cancel();
        else if (paused) manager.pause();
      }
    },
    _setLastProgress: (snap: WorkerProgressSnapshot) => {
      lastProgress = snap;
    },
    _waitIfPaused: async () => {
      while (paused && !cancelled) {
        await new Promise<void>((resolve) => {
          resumeResolvers.push(resolve);
        });
      }
    }
  };
}

export interface RunOriginalRecapWorkersInput {
  videoInput: string;
  analysisWindows?: Array<AnalysisWindow | WorkerAnalysisWindowInput>;
  category: OriginalRecapCategory;
  customCategory?: string;
  targetLanguage: string;
  scriptStyle: ScriptStyle;
  narrationTone: NarrationTone;
  targetLength: TargetLength;
  targetDurationSec?: number;
  minSentences?: number;
  maxSentences?: number;
  voiceConfig: WorkerVoiceConfig;
  audioConfig?: WorkerAudioConfig;
  renderConfig?: WorkerRenderConfig;
  seriesContinuity?: SeriesContinuityContext;
  // Optional isolated orchestration controls
  jobId?: string;
  aiModel?: string;
  userGeminiApiKey?: string;
  allowAdminPool?: boolean;
  workerConfig?: Partial<WorkerConfig>;
  providerDeviceLimits?: ProviderDeviceLimits;
  sceneMatchStrategy?: 'sequential' | 'batched';
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
  onProgress?: (snapshot: WorkerProgressSnapshot) => void;
  onStagesProgress?: (stages: FlowStageStatus[], logMessage?: string) => void;
  adapters?: OriginalRecapWorkerAdapters;
  controller?: ReturnType<typeof createOriginalRecapWorkerController>;
}

export interface AudioAssemblyItem {
  sentenceIndex: number;
  audioPath: string;
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface AudioAssemblyResult {
  masterVoiceoverPath: string;
  items: AudioAssemblyItem[];
  totalDurationSec: number;
}

export interface RunOriginalRecapWorkersResult {
  success: boolean;
  workerStats: {
    sceneObserver: WorkerStageStats;
    sentenceEditor: WorkerStageStats;
    sceneMatch: WorkerStageStats;
    tts: WorkerStageStats;
    render: WorkerStageStats;
  };
  beatLogs: AbsoluteSceneBeat[];
  masterSummary: string;
  sentences: GeneratedSentenceItem[];
  sceneMatches: SceneMatchResult[];
  voiceoverTimeline: VoiceoverTimelineItem[];
  outputVideo: string;
  warnings: string[];
  errors: string[];
  // Optional metadata for callers & router
  title?: string;
  audioMix?: AudioMixSummary;
  audioAssembly?: AudioAssemblyResult;
  subtitleTimeline?: SubtitleTimelineItem[];
}

const KNOWN_EDGE_VOICE_IDS = new Set([
  'male',
  'female',
  'thiha',
  'nilar',
  'my-mm-thihaneural',
  'my-mm-nilarneural',
  ...PRO_DIRECTOR_VOICE_OPTIONS.filter((v) => v.tier === 'free').map((v) => v.id.toLowerCase())
]);

const KNOWN_GEMINI_VOICE_IDS = new Set(
  PRO_DIRECTOR_VOICE_OPTIONS.filter((v) => v.tier !== 'free').map((v) => v.id.toLowerCase())
);

function isEdgeNeuralPattern(voiceId: string): boolean {
  return /^[a-z]{2}-[a-z]{2}-[a-z0-9-]+neural$/i.test(voiceId.trim());
}

/**
 * Validates that voiceId exists and belongs to the selected ttsEngine (preventing cross-engine mistakes
 * and rejecting unsupported voice IDs without retrying).
 */
export function validateVoiceConfigForWorker(
  voiceConfig: WorkerVoiceConfig,
  targetLanguage: string
): {
  voiceId: string;
  voiceName: string;
  ttsEngine: WorkerTtsEngine;
  voiceSpeed: number;
} {
  const rawVoiceId = String(voiceConfig?.voiceId || '').trim();
  if (!rawVoiceId) {
    throw new WorkerNonRetryableError('UNSUPPORTED_VOICE', 'Unsupported voice ID: voiceId is empty.');
  }

  const norm = rawVoiceId.toLowerCase();
  const isEdgeVoice = KNOWN_EDGE_VOICE_IDS.has(norm) || isEdgeNeuralPattern(rawVoiceId);
  const isGeminiVoice = KNOWN_GEMINI_VOICE_IDS.has(norm);

  if (!isEdgeVoice && !isGeminiVoice) {
    throw new WorkerNonRetryableError(
      'UNSUPPORTED_VOICE',
      `Unsupported voice ID "${rawVoiceId}". Voice is not registered in Edge Neural or Gemini TTS pools.`
    );
  }

  const engine: WorkerTtsEngine =
    voiceConfig.ttsEngine || (isEdgeVoice ? 'EDGE_TTS' : 'GEMINI_STANDARD_TTS');

  if (engine === 'EDGE_TTS' && !isEdgeVoice) {
    throw new WorkerNonRetryableError(
      'UNSUPPORTED_VOICE',
      `Unsupported voice ID "${rawVoiceId}" for EDGE_TTS: do not use a voice ID from another engine.`
    );
  }
  if ((engine === 'GEMINI_STANDARD_TTS' || engine === 'GEMINI_LIVE_TTS') && !isGeminiVoice) {
    throw new WorkerNonRetryableError(
      'UNSUPPORTED_VOICE',
      `Unsupported voice ID "${rawVoiceId}" for ${engine}: do not use a voice ID from another engine.`
    );
  }

  const spec = resolveOriginalRecapVoiceSpec(rawVoiceId, targetLanguage);
  const voiceName =
    voiceConfig.voiceName?.trim() ||
    (engine === 'EDGE_TTS' ? spec.edgeVoiceName || rawVoiceId : spec.geminiVoiceName);

  const rawSpeed = Number(voiceConfig.voiceSpeed);
  const voiceSpeed =
    Number.isFinite(rawSpeed) && rawSpeed > 0
      ? Math.max(0.75, Math.min(1.5, rawSpeed))
      : 1.0;

  return {
    voiceId: rawVoiceId,
    voiceName,
    ttsEngine: engine,
    voiceSpeed
  };
}

function emptyStageStats(stage: string, concurrencyLimit: number): WorkerStageStats {
  return {
    stage,
    concurrencyLimit,
    peakActiveWorkers: 0,
    total: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    skipped: 0,
    retries: 0,
    totalDurationMs: 0
  };
}

function normalizeInputWindows(
  rawWindows: Array<AnalysisWindow | WorkerAnalysisWindowInput> | undefined,
  durationSec: number
): Array<{ window: AnalysisWindow; chunkIndex: number; providedVideoPath?: string }> {
  if (!Array.isArray(rawWindows) || rawWindows.length === 0) {
    const auto = splitSourceVideoIntoWindows(durationSec, 90, 5);
    return auto.map((w, idx) => ({
      window: w,
      chunkIndex: idx
    }));
  }

  const totalAgents = rawWindows.length;
  return rawWindows
    .map((item, idx) => {
      if ('agentNumber' in item) {
        return {
          window: {
            ...item,
            totalAgents
          },
          chunkIndex: Math.max(0, item.agentNumber - 1)
        };
      }
      const chunkIndex =
        typeof item.chunkIndex === 'number' && Number.isFinite(item.chunkIndex)
          ? Math.max(0, Math.floor(item.chunkIndex))
          : idx;
      const startSec = Math.max(0, Number(item.windowStartSec) || 0);
      const endSec = Math.max(startSec + 0.5, Math.min(durationSec, Number(item.windowEndSec) || durationSec));
      return {
        window: {
          agentNumber: chunkIndex + 1,
          totalAgents,
          startSec: Number(startSec.toFixed(3)),
          endSec: Number(endSec.toFixed(3)),
          clipDurationSec: Number((endSec - startSec).toFixed(3))
        },
        chunkIndex,
        providedVideoPath: item.videoPath
      };
    })
    .sort((a, b) => a.chunkIndex - b.chunkIndex);
}

function rangesOverlap(a: TimeRange, b: TimeRange, minGapSec = 0.01): boolean {
  return Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec) > minGapSec;
}

async function defaultRenderSingleSegment(params: {
  sourcePath: string;
  probe: VideoProbeInfo;
  visualStartSec: number;
  visualEndSec: number;
  voiceoverDurationSec: number;
  includeOriginalAudio?: boolean;
  editSettings?: OriginalRecapEditSettings;
  destSegmentPath: string;
}): Promise<string> {
  const syncPlan = computeVisualClipSyncPlan(
    params.visualStartSec,
    params.visualEndSec,
    params.voiceoverDurationSec
  );
  const segStartNum = Math.max(0, syncPlan.effectiveStartSec);
  const clipSpanSec = Math.max(0.15, syncPlan.effectiveEndSec - segStartNum);
  const readWindowSec = (clipSpanSec + 0.6).toFixed(3);
  const clipSpanStr = clipSpanSec.toFixed(3);
  const targetDurStr = Math.max(0.2, params.voiceoverDurationSec).toFixed(3);
  const safePadSec = Math.max(syncPlan.tailPadSec + 1.0, 1.0).toFixed(3);
  const safeFps = resolveSafeRenderOutputFps(params.probe.fps);
  const workDims = resolveSafeWorkingDimensions(
    params.probe.width,
    params.probe.height,
    params.editSettings
  );

  // Fast accurate input seeking (-accurate_seek -ss BEFORE -i) + leading setpts=PTS-STARTPTS
  // normalizes any non-zero source start_time or B-frame PTS before trim so segments never drift or drop frames.
  const needsSegScale =
    Math.round(params.probe.width || 0) !== workDims.width ||
    Math.round(params.probe.height || 0) !== workDims.height;
  const segScalePart = needsSegScale
    ? `,scale=${workDims.width}:${workDims.height}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${workDims.width}:${workDims.height}:(ow-iw)/2:(oh-ih)/2`
    : '';
  const vf = `setpts=PTS-STARTPTS,trim=start=0:end=${clipSpanStr},setpts=(PTS-STARTPTS)*${syncPlan.ptsScale.toFixed(4)},tpad=stop_mode=clone:stop_duration=${safePadSec},fps=${safeFps},trim=duration=${targetDurStr},setpts=PTS-STARTPTS${segScalePart},format=yuv420p`;

  const preserveOrigAudio = Boolean(params.includeOriginalAudio && params.probe.hasAudio);
  const audioArgs: string[] = preserveOrigAudio
    ? [
        '-af',
        `asetpts=PTS-STARTPTS,atrim=start=0:end=${clipSpanStr},asetpts=PTS-STARTPTS,${buildAtempoFilterChain(1 / syncPlan.ptsScale)},apad=pad_dur=${safePadSec},atrim=0:${targetDurStr},asetpts=PTS-STARTPTS`,
        '-c:a',
        'aac',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-b:a',
        '160k'
      ]
    : ['-an'];

  const segSpeed = resolveFfmpegRenderSpeedProfile({
    mode: 'parallel_segment',
    cpuCount: os.cpus().length,
    outputHD: params.editSettings?.outputHD
  });
  const inputArgs: string[] = [
    '-y',
    '-threads',
    String(segSpeed.threads),
    '-filter_threads',
    String(segSpeed.filterThreads)
  ];
  if (segStartNum > 0.01) {
    inputArgs.push('-accurate_seek', '-ss', segStartNum.toFixed(3));
  }
  inputArgs.push('-i', params.sourcePath, '-t', readWindowSec);

  await execFileAsync(
    'ffmpeg',
    [
      ...inputArgs,
      '-vf',
      vf,
      ...audioArgs,
      '-c:v',
      'libx264',
      '-preset',
      segSpeed.preset,
      '-crf',
      segSpeed.crf,
      '-pix_fmt',
      'yuv420p',
      '-video_track_timescale',
      '90000',
      '-threads',
      String(segSpeed.threads),
      '-max_muxing_queue_size',
      '1024',
      params.destSegmentPath
    ],
    { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 }
  );

  if (!fs.existsSync(params.destSegmentPath) || fs.statSync(params.destSegmentPath).size <= 0) {
    throw new Error(`Temporary segment ${path.basename(params.destSegmentPath)} failed to render.`);
  }
  return params.destSegmentPath;
}

export interface FfmpegLiveProgressInfo {
  currentSec: number;
  totalSec: number;
  percent: number;
  speed?: string;
}

export function formatRenderClockMmSs(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Parses FFmpeg stderr status chunks (e.g. `frame= 412 ... time=00:01:23.45 ... speed=1.42x`)
 * into a structured progress reading. Returns null when no valid timestamp is present.
 */
export function parseFfmpegProgressLine(
  chunk: string,
  totalDurationSec: number
): FfmpegLiveProgressInfo | null {
  if (!chunk || typeof chunk !== 'string') return null;
  // Find the LAST `time=HH:MM:SS.xx` match in the chunk so batched buffers report the latest frame
  const timeMatches = [...chunk.matchAll(/time=(\d{1,3}):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  if (timeMatches.length === 0) return null;
  const last = timeMatches[timeMatches.length - 1];
  const hours = Number(last[1]);
  const mins = Number(last[2]);
  const secs = Number(last[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || !Number.isFinite(secs)) return null;
  const currentSec = Math.max(0, hours * 3600 + mins * 60 + secs);
  const totalSec = Number.isFinite(totalDurationSec) && totalDurationSec > 0 ? totalDurationSec : 0;
  const rawPct = totalSec > 0 ? Math.round((currentSec / totalSec) * 100) : 0;
  const percent = Math.max(0, Math.min(99, rawPct));
  const speedMatches = [...chunk.matchAll(/speed=\s*([0-9.]+x)/g)];
  const speed = speedMatches.length > 0 ? speedMatches[speedMatches.length - 1][1] : undefined;
  return { currentSec, totalSec, percent, speed };
}

export async function runFfmpegWithProgress(
  args: string[],
  options: {
    totalDurationSec: number;
    timeoutMs?: number;
    isCancelled?: () => boolean;
    onProgress?: (info: FfmpegLiveProgressInfo) => void;
    throttleMs?: number;
  }
): Promise<void> {
  const timeoutMs = Math.max(5_000, options.timeoutMs ?? 900_000);
  const throttleMs = Math.max(100, options.throttleMs ?? 1200);

  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let settled = false;
    let stderrTail = '';
    let lastEmitAt = 0;
    let lastPercent = -1;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      if (cancelInterval) clearInterval(cancelInterval);
      if (err) reject(err);
      else resolve();
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
        setTimeout(() => {
          try {
            if (!child.killed) child.kill('SIGKILL');
          } catch {}
        }, 2000).unref();
      } catch {}
    };

    const timeoutHandle = setTimeout(() => {
      killChild();
      finish(new Error(`FFmpeg render timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    const cancelInterval = options.isCancelled
      ? setInterval(() => {
          if (options.isCancelled?.()) {
            killChild();
            finish(new WorkerNonRetryableError('CANCELLED', 'Cancelled during Video Render stage.'));
          }
        }, 500)
      : null;

    child.stderr?.on('data', (buf: Buffer) => {
      const text = buf.toString('utf-8');
      stderrTail = (stderrTail + text).slice(-4096);
      if (!options.onProgress) return;
      const parsed = parseFfmpegProgressLine(text, options.totalDurationSec);
      if (!parsed) return;
      const now = Date.now();
      if (parsed.percent !== lastPercent || now - lastEmitAt >= throttleMs) {
        if (now - lastEmitAt >= throttleMs || parsed.percent - lastPercent >= 2 || lastEmitAt === 0) {
          lastEmitAt = now;
          lastPercent = parsed.percent;
          try {
            options.onProgress(parsed);
          } catch {}
        }
      }
    });

    child.on('error', (err) => {
      finish(err instanceof Error ? err : new Error(String(err)));
    });

    child.on('close', (code, signal) => {
      if (code === 0) {
        finish();
      } else {
        const tailLines = stderrTail
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-6)
          .join(' | ');
        finish(
          new Error(
            `FFmpeg exited with ${code !== null ? `code ${code}` : `signal ${signal || 'unknown'}`}${tailLines ? `: ${tailLines}` : ''}`
          )
        );
      }
    });
  });
}

async function defaultConcatSegmentsAndFinalize(params: {
  jobId: string;
  segmentPaths: string[];
  directSourcePath?: string;
  directTrimRange?: { startSec: number; endSec: number; targetDurationSec: number };
  probe: VideoProbeInfo;
  masterVoicePath: string;
  bgmPath: string | null;
  sfxPath: string | null;
  audioMix: AudioMixSummary;
  assFilePath: string | null;
  watermarkImagePath?: string | null;
  editSettings?: OriginalRecapEditSettings;
  outputVideoPath: string;
  expectedDurationSec?: number;
  isCancelled?: () => boolean;
  onRenderProgress?: (info: FfmpegLiveProgressInfo) => void;
}): Promise<string> {
  const isDirectContiguous = Boolean(params.directSourcePath && params.directTrimRange);
  if (!isDirectContiguous && params.segmentPaths.length === 0) {
    throw new Error('No rendered video segments available to concatenate.');
  }

  const concatListPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${params.jobId}_vid_concat.txt`);
  const preConcatPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${params.jobId}_vconcat.mp4`);
  let tempBrandLogoPath: string | null = null;

  try {
    let primaryVideoInputPath = params.directSourcePath || preConcatPath;
    if (!isDirectContiguous) {
      fs.writeFileSync(
        concatListPath,
        params.segmentPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
        'utf-8'
      );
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
          '-c',
          'copy',
          preConcatPath
        ],
        { timeout: 180_000 }
      );
      primaryVideoInputPath = preConcatPath;
    }

    const finalSpeed = resolveFfmpegRenderSpeedProfile({
      mode: 'single_pass',
      cpuCount: os.cpus().length,
      outputHD: params.editSettings?.outputHD
    });
    const ffmpegArgs: string[] = [
      '-y',
      '-threads',
      String(finalSpeed.threads),
      '-filter_complex_threads',
      String(finalSpeed.filterThreads)
    ];
    if (isDirectContiguous && params.directTrimRange && params.directTrimRange.startSec > 0.01) {
      ffmpegArgs.push('-ss', params.directTrimRange.startSec.toFixed(3));
    }
    ffmpegArgs.push('-i', primaryVideoInputPath, '-i', params.masterVoicePath);
    let nextInputIdx = 2;
    let bgmIdx: number | null = null;
    let sfxIdx: number | null = null;
    let watermarkIdx: number | null = null;

    if (params.bgmPath && params.audioMix.hasBgm) {
      ffmpegArgs.push('-stream_loop', '-1', '-i', params.bgmPath);
      bgmIdx = nextInputIdx++;
    }
    if (params.sfxPath && params.audioMix.hasSfx) {
      ffmpegArgs.push('-i', params.sfxPath);
      sfxIdx = nextInputIdx++;
    }
    if (params.watermarkImagePath && fs.existsSync(params.watermarkImagePath)) {
      ffmpegArgs.push('-i', params.watermarkImagePath);
      watermarkIdx = nextInputIdx++;
    }

    const filterParts: string[] = [];
    const safeFps = resolveSafeRenderOutputFps(params.probe.fps);
    const workDims = resolveSafeWorkingDimensions(
      params.probe.width,
      params.probe.height,
      params.editSettings
    );
    let finalVideoLabel = '[0:v]';
    let origAudioInputLabel = '0:a';

    if (isDirectContiguous && params.directTrimRange) {
      const targetDur = Math.max(0.2, params.directTrimRange.targetDurationSec).toFixed(3);
      filterParts.push(
        buildDirectContiguousVideoFilter({
          safeFps,
          targetDurationSec: params.directTrimRange.targetDurationSec,
          probeWidth: params.probe.width,
          probeHeight: params.probe.height,
          workWidth: workDims.width,
          workHeight: workDims.height,
          outputLabel: '[vdirect]'
        })
      );
      finalVideoLabel = '[vdirect]';
      if (params.audioMix.useOriginalAudio && params.probe.hasAudio) {
        filterParts.push(
          `[0:a]asetpts=PTS-STARTPTS,apad=pad_dur=1.5,atrim=0:${targetDur},asetpts=PTS-STARTPTS[oadirect]`
        );
        origAudioInputLabel = 'oadirect';
      }
    }

    const brandLogoCfg = params.editSettings?.brandLogo;
    if (
      !params.watermarkImagePath &&
      brandLogoCfg?.enabled &&
      typeof brandLogoCfg.dataUrl === 'string' &&
      brandLogoCfg.dataUrl.startsWith('data:image/')
    ) {
      try {
        const base64Part = brandLogoCfg.dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
        if (base64Part.length > 32) {
          const candidateLogo = path.join(ORIGINAL_RECAP_WORK_DIR, `${params.jobId}_w_logo.png`);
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

    const editPlan = buildOriginalRecapVideoEditFilters(
      workDims.width,
      workDims.height,
      params.editSettings,
      finalVideoLabel
    );
    if (editPlan.filterGraphParts.length > 0) {
      filterParts.push(...editPlan.filterGraphParts);
      finalVideoLabel = editPlan.outputLabel;
    }

    if (brandLogoIdx !== null && brandLogoCfg?.enabled) {
      const rawLogoSize = Math.round((brandLogoCfg.sizePx || 52) * (editPlan.outW / 540));
      const logoSize = Math.max(
        24,
        Math.min(Math.round(editPlan.outW * 0.25), rawLogoSize - (rawLogoSize % 2))
      );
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

    if (params.assFilePath && fs.existsSync(params.assFilePath)) {
      const escapedAss = params.assFilePath
        .replace(/\\/g, '/')
        .replace(/:/g, '\\:')
        .replace(/'/g, "\\'");
      const fontsDirPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'public', 'fonts');
      const fontsDirOpt = fs.existsSync(fontsDirPath)
        ? `:fontsdir='${fontsDirPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`
        : '';
      filterParts.push(`${finalVideoLabel}ass='${escapedAss}'${fontsDirOpt}[vout]`);
      finalVideoLabel = '[vout]';
    }

    const finalAudioMix = buildAudioMixFilterGraph({
      useOriginalAudio: Boolean(params.audioMix.useOriginalAudio && params.probe.hasAudio),
      hasSourceAudio: params.probe.hasAudio,
      originalAudioVolume: params.audioMix.originalAudioVolume,
      hasBgm: bgmIdx !== null,
      backgroundMusicVolume: params.audioMix.backgroundMusicVolume,
      hasSfx: sfxIdx !== null,
      sfxVolume: params.audioMix.sfxVolume,
      sfxDelayMs: params.audioMix.sfxDelayMs,
      originalInputLabel: origAudioInputLabel,
      voiceInputLabel: '1:a',
      bgmInputLabel: bgmIdx !== null ? `${bgmIdx}:a` : 'bgm',
      sfxInputLabel: sfxIdx !== null ? `${sfxIdx}:a` : 'sfx'
    });
    filterParts.push(finalAudioMix.filterComplex);

    const safeVideoMap = finalVideoLabel === '[0:v]' ? '0:v' : finalVideoLabel;

    ffmpegArgs.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      safeVideoMap,
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-preset',
      finalSpeed.preset,
      '-crf',
      finalSpeed.crf,
      '-maxrate',
      finalSpeed.maxrate,
      '-bufsize',
      finalSpeed.bufsize,
      '-pix_fmt',
      'yuv420p',
      '-threads',
      String(finalSpeed.threads),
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
      params.outputVideoPath
    );

    const expectedDurSec =
      params.directTrimRange?.targetDurationSec ||
      params.expectedDurationSec ||
      params.probe.durationSec ||
      0;

    await runFfmpegWithProgress(ffmpegArgs, {
      totalDurationSec: expectedDurSec,
      timeoutMs: 900_000,
      isCancelled: params.isCancelled,
      onProgress: params.onRenderProgress
    });

    if (!fs.existsSync(params.outputVideoPath) || fs.statSync(params.outputVideoPath).size <= 0) {
      throw new Error('FFmpeg completed but output MP4 file is missing or empty.');
    }
    return params.outputVideoPath;
  } finally {
    for (const f of [concatListPath, preConcatPath, tempBrandLogoPath]) {
      if (f) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch {}
      }
    }
  }
}

/**
 * Isolated multi-stage worker pipeline for the Original Recap Auto Flow.
 * Preserves all existing functions, TTS engines, and FFmpeg renderers via adapters
 * while adding bounded concurrency, pause/resume/cancel, exponential backoff retry,
 * and strict sentence/window index ordering.
 */
export async function runOriginalRecapWorkers(
  params: RunOriginalRecapWorkersInput
): Promise<RunOriginalRecapWorkersResult> {
  if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
    fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
  }

  const jobId =
    params.jobId || `orig_wk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const warnings: string[] = [];
  const errors: string[] = [];
  const tempFilesToCleanup: string[] = [];

  const limits: ProviderDeviceLimits = {
    ...(params.providerDeviceLimits || {}),
    autoRenderWorkers:
      params.renderConfig?.autoRenderWorkers ?? params.providerDeviceLimits?.autoRenderWorkers
  };
  const cfg = resolveWorkerConfig(params.workerConfig, limits);

  const workerStats = {
    sceneObserver: emptyStageStats('SCENE_OBSERVER', cfg.analysisWorkers),
    sentenceEditor: emptyStageStats('SENTENCE_EDITOR', cfg.sentenceEditorWorkers),
    sceneMatch: emptyStageStats('SCENE_MATCH', cfg.sceneMatchWorkers),
    tts: emptyStageStats('TTS', cfg.geminiTtsWorkers),
    render: emptyStageStats('VIDEO_RENDER', cfg.renderWorkers)
  };

  const stages: FlowStageStatus[] = ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({
    ...s,
    status: 'pending'
  }));

  const updateFlowStage = (
    stepNumber: number,
    status: FlowStageStatus['status'],
    detail?: string
  ) => {
    const idx = stepNumber - 1;
    if (stages[idx]) {
      stages[idx] = { ...stages[idx], status, detail };
    }
    try {
      params.onStagesProgress?.(
        stages.map((s) => ({ ...s })),
        detail
      );
    } catch {}
  };

  const emitProgress = (snap: WorkerProgressSnapshot) => {
    params.controller?._setLastProgress(snap);
    try {
      params.onProgress?.(snap);
    } catch {}
  };

  const checkPauseOrCancel = async () => {
    await params.controller?._waitIfPaused();
    if (params.controller?.isCancelled()) {
      throw new WorkerNonRetryableError('CANCELLED', 'Recap worker pipeline cancelled by user.');
    }
  };

  const userGeminiApiKeys = parseGeminiApiKeyList(params.userGeminiApiKey);
  const modelChain = resolveOriginalRecapModelChain(params.aiModel);
  const defaultAdapters = createDefaultOriginalRecapAdapters({
    userGeminiApiKeys,
    allowAdminPool: params.allowAdminPool,
    modelChain,
    synthesizeEdgeNeuralMp3: params.synthesizeEdgeNeuralMp3
  });
  const adapters = {
    ...defaultAdapters,
    ...(params.adapters || {})
  };

  let beatLogs: AbsoluteSceneBeat[] = [];
  let masterSummary = '';
  let title = '';
  let sentences: GeneratedSentenceItem[] = [];
  let sceneMatches: SceneMatchResult[] = [];
  let voiceoverTimeline: VoiceoverTimelineItem[] = [];
  let subtitleTimeline: SubtitleTimelineItem[] = [];
  let audioAssembly: AudioAssemblyResult | undefined;
  let outputVideo = '';

  const safeUnlinkTemp = (filePath: string) => {
    try {
      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {}
  };

  try {
    // Up-front validation for non-retryable config constraints
    if (!params.targetLanguage || !params.targetLanguage.trim()) {
      throw new WorkerNonRetryableError('INVALID_SCHEMA', 'targetLanguage is required.');
    }
    if (!params.category) {
      throw new WorkerNonRetryableError('INVALID_SCHEMA', 'category is required.');
    }
    if (!params.narrationTone) {
      throw new WorkerNonRetryableError('INVALID_SCHEMA', 'narrationTone is required.');
    }
    const validatedVoice = validateVoiceConfigForWorker(params.voiceConfig, params.targetLanguage);
    const ttsWorkerLimit =
      validatedVoice.ttsEngine === 'EDGE_TTS' ? cfg.edgeTtsWorkers : cfg.geminiTtsWorkers;
    workerStats.tts = emptyStageStats('TTS', ttsWorkerLimit);

    await checkPauseOrCancel();

    // ------------------------------------------------------------------------
    // Resolve source video & build analysis windows
    // ------------------------------------------------------------------------
    updateFlowStage(1, 'running', 'Inspecting source video and preparing analysis windows...');
    const sourcePath = await adapters.resolveVideoPath(params.videoInput);
    const probe = await adapters.probeVideo(sourcePath);
    if (!probe.hasAudio) {
      warnings.push('Source video has no audio stream; original audio track will be muted.');
    }

    const normalizedWindows = normalizeInputWindows(params.analysisWindows, probe.durationSec);
    const windowClipPaths: string[] = [];

    for (const item of normalizedWindows) {
      await checkPauseOrCancel();
      if (item.providedVideoPath && fs.existsSync(item.providedVideoPath)) {
        windowClipPaths.push(item.providedVideoPath);
      } else {
        const clipPath = path.join(
          ORIGINAL_RECAP_WORK_DIR,
          `${jobId}_win_${item.chunkIndex}.mp4`
        );
        const extracted = await adapters.extractVideoWindow(sourcePath, item.window, clipPath);
        windowClipPaths.push(extracted);
        if (extracted.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
          tempFilesToCleanup.push(extracted);
        }
      }
    }
    updateFlowStage(
      1,
      'completed',
      `Prepared ${normalizedWindows.length} analysis window(s) for parallel Scene Observer workers.`
    );

    // ------------------------------------------------------------------------
    // STAGE 1 — SCENE ANALYSIS WORKERS (SCENE_OBSERVER)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(
      2,
      'running',
      `Running Scene Observer workers (limit=${cfg.analysisWorkers}) across ${normalizedWindows.length} window(s)...`
    );

    const observerManager = new WorkerManager({
      concurrencyLimit: cfg.analysisWorkers,
      stage: 'SCENE_OBSERVER',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: cfg.requestTimeoutMs,
      stopOnFatalError: cfg.stopOnFatalError,
      onProgress: emitProgress
    });
    params.controller?._attachManager(observerManager);

    const observerTasks = normalizedWindows.map((item, pos) => {
      const clipPath = windowClipPaths[pos];
      const w = item.window;
      const chunkIndex = item.chunkIndex;

      return {
        taskId: `scene-window-${chunkIndex}`,
        stage: 'SCENE_OBSERVER' as const,
        index: chunkIndex,
        dedupeKey: `scene-window-${chunkIndex}`,
        payload: {
          taskId: `scene-window-${chunkIndex}`,
          stage: 'SCENE_OBSERVER',
          index: chunkIndex,
          windowStartSec: w.startSec,
          windowEndSec: w.endSec,
          videoPath: clipPath
        },
        execute: async () => {
          const prompt = buildStage1SceneObserverPrompt({
            agentNumber: w.agentNumber,
            totalAgents: w.totalAgents,
            category: params.category,
            customCategory: params.customCategory,
            clipDurationSec: w.clipDurationSec
          });

          const raw = await adapters.generateJsonWithVideo(prompt, clipPath, cfg.requestTimeoutMs);
          let parsed: SceneObserverOutput;
          try {
            parsed = parseStrictJsonResponse<SceneObserverOutput>(raw);
          } catch (jsonErr) {
            // One strict-JSON repair retry without creating an infinite loop
            const repairRaw = await adapters.generateJsonWithVideo(
              `${prompt}\n\n${INVALID_JSON_RETRY_PROMPT}`,
              clipPath,
              cfg.requestTimeoutMs
            );
            try {
              parsed = parseStrictJsonResponse<SceneObserverOutput>(repairRaw);
            } catch {
              throw new WorkerNonRetryableError(
                'INVALID_JSON',
                `Invalid JSON from Scene Observer #${chunkIndex}: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`
              );
            }
          }

          if (!Array.isArray(parsed?.beats)) {
            throw new WorkerNonRetryableError(
              'INVALID_SCHEMA',
              `Scene Observer #${chunkIndex} returned missing beats array.`
            );
          }

          const converted = convertWindowBeatsToAbsolute(w, parsed);
          return {
            chunkIndex,
            windowStartSec: w.startSec,
            windowEndSec: w.endSec,
            summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
            beats: converted.beats,
            warnings: converted.warnings
          };
        }
      };
    });

    const settledObserver = await observerManager.submitAll(observerTasks);
    workerStats.sceneObserver = observerManager.getStageStats();
    params.controller?._attachManager(null);

    if (params.controller?.isCancelled()) {
      throw new WorkerNonRetryableError('CANCELLED', 'Cancelled during Scene Observer stage.');
    }

    // Sort results strictly by chunkIndex ascending regardless of parallel finish order
    settledObserver.sort((a, b) => a.index - b.index);

    const perWindowBeatLists: AbsoluteSceneBeat[][] = [];
    let incompleteWindows = 0;

    for (const t of settledObserver) {
      if (t.status === 'SUCCESS' && t.result) {
        const res = t.result as {
          chunkIndex: number;
          beats: AbsoluteSceneBeat[];
          warnings?: string[];
        };
        if (Array.isArray(res.warnings) && res.warnings.length > 0) {
          warnings.push(...res.warnings);
        }
        perWindowBeatLists.push(res.beats);
      } else {
        incompleteWindows += 1;
        warnings.push(
          `Scene analysis window #${t.index} marked incomplete (${t.error || t.status}); missing events were NOT invented.`
        );
      }
    }

    updateFlowStage(
      2,
      incompleteWindows > 0 ? 'warning' : 'completed',
      `Scene Observer finished (${settledObserver.length - incompleteWindows}/${settledObserver.length} windows valid).`
    );

    // ------------------------------------------------------------------------
    // STAGE 2 — MASTER STORY DEPENDENCY (Barrier: merge beats -> Master Story)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(3, 'running', 'Merging chronological beat logs...');
    const mergedBeats = mergeChronologicalBeatLogs(perWindowBeatLists);
    beatLogs = mergedBeats;

    if (mergedBeats.length === 0) {
      throw new Error(
        'Cannot proceed to Master Story: zero valid visual beats remained after Scene Observer.'
      );
    }

    const observedBeatLogsText = formatObservedBeatLogsText(mergedBeats);
    const lowImportanceAbsRanges: TimeRange[] = mergedBeats
      .filter((b) => isLowImportanceOrFillerBeat(b))
      .map((b) => ({ startSec: b.absStartSec, endSec: b.absEndSec }));
    updateFlowStage(3, 'completed', `Merged ${mergedBeats.length} chronological beats.`);

    await checkPauseOrCancel();
    updateFlowStage(4, 'running', 'Synthesizing Master Story Blueprint...');

    const masterManager = new WorkerManager({
      concurrencyLimit: Math.min(1, cfg.aiWorkers),
      stage: 'MASTER_STORY',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: cfg.requestTimeoutMs,
      onProgress: emitProgress
    });
    params.controller?._attachManager(masterManager);

    const masterTask = await masterManager.submit({
      taskId: 'master-story-1',
      stage: 'MASTER_STORY',
      index: 1,
      priority: 'high',
      dedupeKey: 'master-story',
      payload: {
        category: params.category,
        targetLanguage: params.targetLanguage,
        sourceDurationSec: probe.durationSec,
        beatCount: mergedBeats.length
      },
      execute: async () => {
        const effectiveSeriesContinuity = sanitizeSeriesContinuityContext(params.seriesContinuity);
        const stage2Prompt = buildStage2MasterArchitectPrompt({
          category: params.category,
          customCategory: params.customCategory,
          sourceDurationSec: probe.durationSec,
          targetLanguage: params.targetLanguage,
          observedBeatLogs: observedBeatLogsText,
          seriesContinuity: effectiveSeriesContinuity
        });
        const raw = await adapters.generateJsonText(stage2Prompt, cfg.requestTimeoutMs);
        let parsed: MasterStoryBlueprint;
        try {
          parsed = parseStrictJsonResponse<MasterStoryBlueprint>(raw);
        } catch {
          const repair = await adapters.generateJsonText(
            `${stage2Prompt}\n\n${INVALID_JSON_RETRY_PROMPT}`,
            cfg.requestTimeoutMs
          );
          parsed = parseStrictJsonResponse<MasterStoryBlueprint>(repair);
        }
        if (typeof parsed?.masterSummary !== 'string' || !parsed.masterSummary.trim()) {
          throw new WorkerNonRetryableError(
            'INVALID_SCHEMA',
            'Master Story Architect returned empty masterSummary.'
          );
        }
        return {
          suggestedTitle:
            typeof parsed.suggestedTitle === 'string' && parsed.suggestedTitle.trim()
              ? parsed.suggestedTitle.trim()
              : 'Original Video Recap',
          masterSummary: parsed.masterSummary.trim()
        };
      }
    });
    params.controller?._attachManager(null);

    if (masterTask.status !== 'SUCCESS' || !masterTask.result) {
      throw new Error(`Master Story Architect failed: ${masterTask.error || masterTask.status}`);
    }
    const blueprint = masterTask.result as MasterStoryBlueprint;
    title = blueprint.suggestedTitle;
    masterSummary = blueprint.masterSummary;
    updateFlowStage(4, 'completed', `Blueprint ready: "${title}"`);

    // ------------------------------------------------------------------------
    // STAGE 3 — SCRIPT GENERATION DEPENDENCY (Single ordered scriptwriter)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(5, 'running', 'Generating chronological spoken recap script...');

    const bounds = resolveSentenceBounds({
      targetLength: params.targetLength,
      targetDurationSec: params.targetDurationSec,
      sourceDurationSec: probe.durationSec,
      minSentences: params.minSentences,
      maxSentences: params.maxSentences
    });

    const scriptChunks = planStage4ScriptChunks({
      sourceDurationSec: probe.durationSec,
      targetDurationSec: bounds.targetDurationSec,
      minSentences: bounds.minSentences,
      maxSentences: bounds.maxSentences,
      beats: mergedBeats
    });
    const effectiveSeriesContinuity = sanitizeSeriesContinuityContext(params.seriesContinuity);

    const scriptManager = new WorkerManager({
      concurrencyLimit: Math.min(1, cfg.aiWorkers),
      stage: 'SCRIPTWRITER',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: cfg.requestTimeoutMs,
      onProgress: emitProgress
    });
    params.controller?._attachManager(scriptManager);

    let baseSentences: GeneratedSentenceItem[] | null = null;
    let usedChunkedStage4 = false;

    if (scriptChunks.length >= 2) {
      const chunkOutputs: Array<{
        chunk: Stage4ScriptChunkPlan;
        sentences: GeneratedSentenceItem[];
      }> = [];
      let previousChunkTailSentences: string[] = [];
      let chunkedFailed = false;

      for (const chunk of scriptChunks) {
        await checkPauseOrCancel();
        updateFlowStage(
          5,
          'running',
          `Writing script chunk ${chunk.chunkIndex}/${chunk.totalChunks} (${formatRenderClockMmSs(chunk.startSec)}–${formatRenderClockMmSs(chunk.endSec)})...`
        );

        const chunkTask = await scriptManager.submit({
          taskId: `scriptwriter-chunk-${chunk.chunkIndex}`,
          stage: 'SCRIPTWRITER',
          index: chunk.chunkIndex,
          priority: 'high',
          dedupeKey: `scriptwriter-chunk-${chunk.chunkIndex}`,
          payload: {
            chunkIndex: chunk.chunkIndex,
            totalChunks: chunk.totalChunks,
            startSec: chunk.startSec,
            endSec: chunk.endSec,
            targetLanguage: params.targetLanguage
          },
          execute: async () => {
            const chunkPrompt = buildStage4ChunkScriptwriterPrompt({
              category: params.category,
              customCategory: params.customCategory,
              narrationTone: params.narrationTone,
              scriptStyle: params.scriptStyle,
              targetLength: params.targetLength,
              targetLanguage: params.targetLanguage,
              sourceDurationSec: probe.durationSec,
              masterSummary,
              chunk,
              previousChunkTailSentences,
              seriesContinuity: effectiveSeriesContinuity
            });
            const raw = await adapters.generateJsonText(chunkPrompt, cfg.requestTimeoutMs);
            let parsed: { sentences: unknown[] };
            try {
              parsed = parseStrictJsonResponse<{ sentences: unknown[] }>(raw);
            } catch {
              const repair = await adapters.generateJsonText(
                `${chunkPrompt}\n\n${INVALID_JSON_RETRY_PROMPT}`,
                cfg.requestTimeoutMs
              );
              parsed = parseStrictJsonResponse<{ sentences: unknown[] }>(repair);
            }
            if (!Array.isArray(parsed?.sentences) || parsed.sentences.length === 0) {
              throw new WorkerNonRetryableError(
                'INVALID_SCHEMA',
                `Chunked Scriptwriter #${chunk.chunkIndex}/${chunk.totalChunks} returned missing sentences.`
              );
            }
            let validatedChunk = validateGeneratedSentences(
              parsed,
              probe.durationSec,
              params.targetLanguage
            );
            warnings.push(...validatedChunk.warnings);

            // If this chunk severely under-generated, run one focused chunk-level expansion pass
            const chunkExpandThreshold = Math.max(3, Math.floor(chunk.minSentences * 0.65));
            if (
              params.minSentences === undefined &&
              validatedChunk.sentences.length < chunkExpandThreshold
            ) {
              try {
                const expandChunkPrompt = `${chunkPrompt}

CRITICAL CHUNK EXPANSION REVISION (Chunk ${chunk.chunkIndex}/${chunk.totalChunks}):
Your draft only had ${validatedChunk.sentences.length} sentences for ${chunk.startSec.toFixed(1)}s–${chunk.endSec.toFixed(1)}s, which skips important dialogue/scenes.
Rewrite THIS chunk only with strictly ${chunk.minSentences} to ${chunk.maxSentences} concise spoken sentences covering every visual and spoken dialogue beat inside ${chunk.startSec.toFixed(1)}s–${chunk.endSec.toFixed(1)}s.`;
                const expRaw = await adapters.generateJsonText(
                  expandChunkPrompt,
                  cfg.requestTimeoutMs
                );
                const expParsed = parseStrictJsonResponse<{ sentences: unknown[] }>(expRaw);
                if (
                  Array.isArray(expParsed?.sentences) &&
                  expParsed.sentences.length > validatedChunk.sentences.length
                ) {
                  const expVal = validateGeneratedSentences(
                    expParsed,
                    probe.durationSec,
                    params.targetLanguage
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

            return validatedChunk.sentences;
          }
        });

        if (params.controller?.isCancelled()) {
          throw new WorkerNonRetryableError('CANCELLED', 'Recap worker pipeline cancelled by user.');
        }

        if (chunkTask.status !== 'SUCCESS' || !Array.isArray(chunkTask.result) || chunkTask.result.length === 0) {
          warnings.push(
            `Chunked Scriptwriter #${chunk.chunkIndex}/${chunk.totalChunks} failed (${chunkTask.error || chunkTask.status}); falling back to single-pass scriptwriter.`
          );
          chunkedFailed = true;
          break;
        }

        const chunkSentences = chunkTask.result as GeneratedSentenceItem[];
        chunkOutputs.push({ chunk, sentences: chunkSentences });
        previousChunkTailSentences = chunkSentences.slice(-3).map((s) => s.text);
      }

      if (!chunkedFailed && chunkOutputs.length === scriptChunks.length) {
        const mergedChunkSentences = mergeStage4ChunkSentences(chunkOutputs, probe.durationSec);
        if (mergedChunkSentences.length > 0) {
          const budgeted = enforceTargetSentenceBudget(
            mergedChunkSentences,
            bounds,
            params.targetLanguage
          );
          if (budgeted.trimmed) {
            warnings.push(
              `Target Length (${Math.round(bounds.targetDurationSec)}s) guard condensed chunked script from ${mergedChunkSentences.length} sentences (~${Math.round(budgeted.estimatedSecBefore)}s) to ${budgeted.sentences.length} sentences (~${Math.round(budgeted.estimatedSecAfter)}s).`
            );
          }
          baseSentences = budgeted.sentences;
          usedChunkedStage4 = true;
        }
      }
    }

    if (!baseSentences) {
      const scriptTask = await scriptManager.submit({
        taskId: 'scriptwriter-1',
        stage: 'SCRIPTWRITER',
        index: 1,
        priority: 'high',
        dedupeKey: 'scriptwriter',
        payload: {
          category: params.category,
          narrationTone: params.narrationTone,
          targetLanguage: params.targetLanguage,
          sourceDurationSec: probe.durationSec
        },
        execute: async () => {
          const stage4Prompt = buildStage4LeadScriptwriterPrompt({
            category: params.category,
            customCategory: params.customCategory,
            narrationTone: params.narrationTone,
            scriptStyle: params.scriptStyle,
            targetLength: params.targetLength,
            minSentences: bounds.minSentences,
            maxSentences: bounds.maxSentences,
            targetDurationSec: bounds.targetDurationSec,
            targetLanguage: params.targetLanguage,
            sourceDurationSec: probe.durationSec,
            masterSummary,
            chronologicalVisualBeats: observedBeatLogsText,
            seriesContinuity: effectiveSeriesContinuity
          });
          const raw = await adapters.generateJsonText(stage4Prompt, cfg.requestTimeoutMs);
          let parsed: { sentences: unknown[] };
          try {
            parsed = parseStrictJsonResponse<{ sentences: unknown[] }>(raw);
          } catch {
            const repair = await adapters.generateJsonText(
              `${stage4Prompt}\n\n${INVALID_JSON_RETRY_PROMPT}`,
              cfg.requestTimeoutMs
            );
            parsed = parseStrictJsonResponse<{ sentences: unknown[] }>(repair);
          }
          if (!Array.isArray(parsed?.sentences) || parsed.sentences.length === 0) {
            throw new WorkerNonRetryableError(
              'INVALID_SCHEMA',
              'Lead Recap Scriptwriter returned missing sentences.'
            );
          }
          let validated = validateGeneratedSentences(parsed, probe.durationSec, params.targetLanguage);
          warnings.push(...validated.warnings);

          const isOriginalModeLocal = isOriginalTargetLength(params.targetLength);
          const minExpandThreshold = Math.floor(bounds.minSentences * (isOriginalModeLocal ? 0.88 : 0.85));
          const initialEstSec = validated.sentences.reduce(
            (sum, s) => sum + estimateSpeechDurationSec(s.text, params.targetLanguage),
            0
          );
          if (
            validated.sentences.length > bounds.maxSentences ||
            initialEstSec > bounds.targetDurationSec * 1.15
          ) {
            try {
              const condensePrompt = `${stage4Prompt}

CRITICAL TARGET LENGTH CONDENSE REVISION (Lead Recap Scriptwriter Agent):
Your previous draft had ${validated.sentences.length} sentences (~${Math.round(initialEstSec)}s), which exceeds the strict Target Length of ${Math.round(bounds.targetDurationSec)}s.
Rewrite a tighter chronological recap covering the ENTIRE ${probe.durationSec.toFixed(1)}s video in strictly ${bounds.minSentences} to ${bounds.maxSentences} concise spoken sentences (~${Math.round(bounds.targetDurationSec)} seconds spoken duration).`;
              const condensedRaw = await adapters.generateJsonText(condensePrompt, cfg.requestTimeoutMs);
              const condensedParsed = parseStrictJsonResponse<{ sentences: unknown[] }>(condensedRaw);
              if (Array.isArray(condensedParsed?.sentences) && condensedParsed.sentences.length > 0) {
                const condensedVal = validateGeneratedSentences(
                  condensedParsed,
                  probe.durationSec,
                  params.targetLanguage
                );
                const condensedEst = condensedVal.sentences.reduce(
                  (sum, s) => sum + estimateSpeechDurationSec(s.text, params.targetLanguage),
                  0
                );
                if (condensedVal.sentences.length >= 2 && condensedEst < initialEstSec) {
                  validated = condensedVal;
                  warnings.push(...condensedVal.warnings);
                }
              }
            } catch {
              // Fall through to deterministic budget guard below
            }
          } else if (
            params.minSentences === undefined &&
            ((isOriginalModeLocal &&
              (validated.sentences.length < minExpandThreshold ||
                initialEstSec < bounds.targetDurationSec * 0.8)) ||
              (!isOriginalModeLocal &&
                probe.durationSec >= 45 &&
                validated.sentences.length >= 6 &&
                validated.sentences.length < minExpandThreshold))
          ) {
            try {
              const expandPrompt = `${stage4Prompt}

CRITICAL EXPANSION REVISION (Lead Recap Scriptwriter Agent):
Your previous draft only had ${validated.sentences.length} sentences, which is too short (~${Math.round(initialEstSec)}s) for the target ${Math.round(bounds.targetDurationSec)}s recap.
Re-write and expand the FULL chronological narration covering the ENTIRE ${probe.durationSec.toFixed(1)}s video so that you produce between ${bounds.minSentences} and ${bounds.maxSentences} concise spoken sentences (~${Math.round(bounds.targetDurationSec)} seconds spoken duration).`;
              const expandedRaw = await adapters.generateJsonText(expandPrompt, cfg.requestTimeoutMs);
              const expandedParsed = parseStrictJsonResponse<{ sentences: unknown[] }>(expandedRaw);
              if (Array.isArray(expandedParsed?.sentences) && expandedParsed.sentences.length > validated.sentences.length) {
                const expandedVal = validateGeneratedSentences(expandedParsed, probe.durationSec, params.targetLanguage);
                if (expandedVal.sentences.length > validated.sentences.length) {
                  validated = expandedVal;
                  warnings.push(...expandedVal.warnings);
                }
              }
            } catch {
              // Keep initial validated sentences if expansion pass fails
            }
          }

          const budgeted = enforceTargetSentenceBudget(
            validated.sentences,
            bounds,
            params.targetLanguage
          );
          if (budgeted.trimmed) {
            warnings.push(
              `Target Length (${Math.round(bounds.targetDurationSec)}s) guard condensed script from ${validated.sentences.length} sentences (~${Math.round(budgeted.estimatedSecBefore)}s) to ${budgeted.sentences.length} sentences (~${Math.round(budgeted.estimatedSecAfter)}s).`
            );
          }

          return budgeted.sentences;
        }
      });

      if (scriptTask.status !== 'SUCCESS' || !Array.isArray(scriptTask.result)) {
        params.controller?._attachManager(null);
        throw new Error(`Lead Recap Scriptwriter failed: ${scriptTask.error || scriptTask.status}`);
      }
      baseSentences = scriptTask.result as GeneratedSentenceItem[];
    }

    params.controller?._attachManager(null);
    sentences = baseSentences;
    updateFlowStage(
      5,
      'completed',
      usedChunkedStage4
        ? `Generated ${baseSentences.length} chronological sentences across ${scriptChunks.length} focused chunks.`
        : `Generated ${baseSentences.length} chronological sentences.`
    );

    // ------------------------------------------------------------------------
    // STAGE 4 — SENTENCE EDITOR WORKERS (Parallel per sentence, sorted by index)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(
      6,
      'running',
      `Polishing ${baseSentences.length} sentences (workers=${cfg.sentenceEditorWorkers})...`
    );

    const editorManager = new WorkerManager({
      concurrencyLimit: cfg.sentenceEditorWorkers,
      stage: 'SENTENCE_EDITOR',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: cfg.requestTimeoutMs,
      stopOnFatalError: cfg.stopOnFatalError,
      onProgress: emitProgress
    });
    params.controller?._attachManager(editorManager);

    const editorTasks = baseSentences.map((s) => ({
      taskId: `sentence-editor-${s.index}`,
      stage: 'SENTENCE_EDITOR' as const,
      index: s.index,
      dedupeKey: `sentence-${s.index}`,
      payload: {
        taskId: `sentence-editor-${s.index}`,
        stage: 'SENTENCE_EDITOR',
        index: s.index,
        sentence: {
          index: s.index,
          text: s.text,
          refSec: s.refSec,
          visualHint: s.visualHint
        }
      },
      execute: async () => {
        const effectiveSeriesContinuity = sanitizeSeriesContinuityContext(params.seriesContinuity);
        const stage5Prompt = buildStage5SentenceEditorPrompt({
          category: params.category,
          customCategory: params.customCategory,
          narrationTone: params.narrationTone,
          scriptStyle: params.scriptStyle,
          targetLanguage: params.targetLanguage,
          masterSummary,
          visualHint: s.visualHint,
          currentSentence: s.text,
          seriesContinuity: effectiveSeriesContinuity
        });
        const raw = await adapters.generateJsonText(stage5Prompt, cfg.requestTimeoutMs);
        const parsed = parseStrictJsonResponse<{ text: string }>(raw);
        if (typeof parsed?.text !== 'string' || !parsed.text.trim()) {
          throw new WorkerNonRetryableError('MISSING_TEXT', 'Sentence editor returned empty text.');
        }
        const cleanEdited = sanitizeSpokenSentenceText(parsed.text, params.targetLanguage);
        if (!cleanEdited) {
          throw new WorkerNonRetryableError(
            'MISSING_TEXT',
            'Sanitized edited sentence text is empty.'
          );
        }
        const isBloated = cleanEdited.length > Math.round(s.text.length * 1.25) + 12;
        return {
          ...s,
          originalText: s.text,
          text: isBloated ? s.text : cleanEdited,
          refSec: s.refSec,
          visualHint: s.visualHint
        } satisfies GeneratedSentenceItem;
      }
    }));

    const settledEditor = await editorManager.submitAll(editorTasks);
    workerStats.sentenceEditor = editorManager.getStageStats();
    params.controller?._attachManager(null);

    if (params.controller?.isCancelled()) {
      throw new WorkerNonRetryableError('CANCELLED', 'Cancelled during Sentence Editor stage.');
    }

    const editedMap = new Map<number, GeneratedSentenceItem>();
    for (const t of settledEditor) {
      if (t.status === 'SUCCESS' && t.result) {
        const res = t.result as GeneratedSentenceItem;
        editedMap.set(res.index, res);
      } else {
        const orig = baseSentences.find((b) => b.index === t.index);
        if (orig) {
          warnings.push(
            `Sentence #${t.index} polish failed (${t.error || t.status}); kept original Stage 3 sentence.`
          );
          editedMap.set(orig.index, { ...orig });
        }
      }
    }

    const polishedSentences = baseSentences
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((s) => editedMap.get(s.index) || { ...s });
    sentences = polishedSentences;
    updateFlowStage(6, 'completed', `Individually polished ${polishedSentences.length} sentences.`);

    // ------------------------------------------------------------------------
    // STAGE 5 — SCENE MATCH WORKERS (Strategy A or Strategy B non-overlapping batches)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    const strategy =
      params.sceneMatchStrategy || (cfg.sceneMatchWorkers <= 1 ? 'sequential' : 'batched');
    updateFlowStage(
      7,
      'running',
      `Matching non-overlapping scenes (${strategy}, workers=${strategy === 'sequential' ? 1 : cfg.sceneMatchWorkers})...`
    );

    const alreadyUsedAbsRanges: TimeRange[] = [];
    const matchBySentenceIndex = new Map<number, SceneMatchResult>();

    // Disjoint time corridors per window so parallel batches do not collide on overlap boundaries
    const windowCorridors = normalizedWindows.map((item, idx) => {
      const prevEnd = idx > 0 ? normalizedWindows[idx - 1].window.endSec : 0;
      const nextStart =
        idx < normalizedWindows.length - 1 ? normalizedWindows[idx + 1].window.startSec : probe.durationSec;
      const corridorStart =
        idx === 0
          ? item.window.startSec
          : Number(
              Math.max(
                item.window.startSec,
                (item.window.startSec + Math.min(item.window.endSec, prevEnd)) / 2
              ).toFixed(3)
            );
      const corridorEnd =
        idx === normalizedWindows.length - 1
          ? item.window.endSec
          : Number(
              Math.min(
                item.window.endSec,
                (item.window.endSec + Math.max(item.window.startSec, nextStart)) / 2
              ).toFixed(3)
            );
      return {
        ...item,
        clipPath: windowClipPaths[idx],
        corridorStart: Math.min(corridorStart, item.window.endSec),
        corridorEnd: Math.max(corridorEnd, corridorStart + 0.5)
      };
    });

    const sentencesByWindow = new Map<number, GeneratedSentenceItem[]>();
    for (const s of polishedSentences) {
      let target = windowCorridors.find(
        (wc) => s.refSec >= wc.corridorStart && s.refSec <= wc.corridorEnd
      );
      if (!target) {
        target = windowCorridors.find(
          (wc) => s.refSec >= wc.window.startSec && s.refSec <= wc.window.endSec
        );
      }
      if (!target) {
        target = windowCorridors[windowCorridors.length - 1];
      }
      const arr = sentencesByWindow.get(target.chunkIndex) || [];
      arr.push(s);
      sentencesByWindow.set(target.chunkIndex, arr);
    }

    const sceneMatchLimit = strategy === 'sequential' ? 1 : cfg.sceneMatchWorkers;
    const sceneMatchManager = new WorkerManager({
      concurrencyLimit: sceneMatchLimit,
      stage: 'SCENE_MATCH',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: cfg.requestTimeoutMs,
      stopOnFatalError: cfg.stopOnFatalError,
      onProgress: emitProgress
    });
    params.controller?._attachManager(sceneMatchManager);

    const isOriginalMode = isOriginalTargetLength(params.targetLength);
    let orderedMatches: SceneMatchResult[] = [];

    if (isOriginalMode) {
      orderedMatches = buildOriginalContiguousSceneMatches(polishedSentences, probe.durationSec);
      workerStats.sceneMatch = {
        stage: 'SCENE_MATCH',
        concurrencyLimit: sceneMatchLimit,
        peakActiveWorkers: 1,
        total: orderedMatches.length,
        completed: orderedMatches.length,
        failed: 0,
        cancelled: 0,
        skipped: 0,
        retries: 0,
        totalDurationMs: 0
      };
      params.controller?._attachManager(null);
    } else {
    // Pre-detect shot cuts per active window batch cleanly
    const shotCutsByChunk = new Map<number, number[]>();
    for (const wc of windowCorridors) {
      const batch = sentencesByWindow.get(wc.chunkIndex);
      if (!batch || batch.length === 0) continue;
      const cuts = await adapters.detectShotCuts(sourcePath, wc.window);
      shotCutsByChunk.set(wc.chunkIndex, cuts);
    }

    // Reserve range atomically in shared registry (single-threaded JS synchronous critical section)
    const tryReserveNonOverlappingRange = (candidate: TimeRange): boolean => {
      if (
        !Number.isFinite(candidate.startSec) ||
        !Number.isFinite(candidate.endSec) ||
        candidate.startSec < 0 ||
        candidate.endSec <= candidate.startSec
      ) {
        return false;
      }
      if (alreadyUsedAbsRanges.some((used) => rangesOverlap(used, candidate))) {
        return false;
      }
      if (lowImportanceAbsRanges.some((filler) => rangesOverlap(filler, candidate))) {
        return false;
      }
      alreadyUsedAbsRanges.push({ startSec: candidate.startSec, endSec: candidate.endSec });
      return true;
    };

    const matchBatchTasks = windowCorridors
      .filter((wc) => (sentencesByWindow.get(wc.chunkIndex)?.length || 0) > 0)
      .map((wc) => {
        const batch = (sentencesByWindow.get(wc.chunkIndex) || [])
          .slice()
          .sort((a, b) => a.index - b.index);
        const shotCuts = shotCutsByChunk.get(wc.chunkIndex) || [0, wc.window.clipDurationSec];
        const shotCutsAbsSec = shotCuts.map((c) => Number((wc.window.startSec + c).toFixed(3)));
        const firstSentence = batch[0];
        const reqDurFirst = estimateSpeechDurationSec(firstSentence.text, params.targetLanguage);

        // Reserved corridor exclusion ranges outside this batch's corridor so parallel batches cannot collide
        const externalReservedAbsRanges: TimeRange[] = [];
        if (strategy === 'batched') {
          if (wc.corridorStart > wc.window.startSec + 0.05) {
            externalReservedAbsRanges.push({
              startSec: wc.window.startSec,
              endSec: wc.corridorStart
            });
          }
          if (wc.corridorEnd < wc.window.endSec - 0.05) {
            externalReservedAbsRanges.push({
              startSec: wc.corridorEnd,
              endSec: wc.window.endSec
            });
          }
        }

        return {
          taskId: `scene-match-${firstSentence.index}`,
          stage: 'SCENE_MATCH' as const,
          index: firstSentence.index,
          dedupeKey: `batch-${wc.chunkIndex}-sentence-${firstSentence.index}`,
          payload: {
            taskId: `scene-match-${firstSentence.index}`,
            stage: 'SCENE_MATCH',
            index: firstSentence.index,
            sentenceIndex: firstSentence.index,
            text: firstSentence.text,
            refSec: firstSentence.refSec,
            visualHint: firstSentence.visualHint,
            requiredDurationSec: reqDurFirst,
            shotCutBoundaries: shotCuts,
            alreadyUsedRanges: alreadyUsedAbsRanges.slice()
          },
          execute: async () => {
            const batchResults: SceneMatchResult[] = [];
            const batchUsedAbsRanges: TimeRange[] = [...externalReservedAbsRanges];

            const requiredDurMap = new Map<number, number>();
            for (const s of batch) {
              requiredDurMap.set(s.index, estimateSpeechDurationSec(s.text, params.targetLanguage));
            }

            const getSnapshotUsedRel = (): TimeRange[] => {
              const combined = [...alreadyUsedAbsRanges, ...batchUsedAbsRanges, ...lowImportanceAbsRanges];
              return combined
                .filter((r) => r.endSec > wc.window.startSec && r.startSec < wc.window.endSec)
                .map((r) => ({
                  startSec: Math.max(0, Number((r.startSec - wc.window.startSec).toFixed(3))),
                  endSec: Math.min(
                    wc.window.clipDurationSec,
                    Number((r.endSec - wc.window.startSec).toFixed(3))
                  )
                }));
            };

            const invokeMatchPrompt = async (attemptIdx: number) => {
              const sentencesToMatch = batch.map((s) => ({
                index: s.index,
                sentenceText: s.text,
                requiredDurationSec: requiredDurMap.get(s.index) || 4.5,
                refSec: Number(
                  Math.max(0, Math.min(wc.window.clipDurationSec, s.refSec - wc.window.startSec)).toFixed(2)
                ),
                visualHint: s.visualHint
              }));

              const prompt = buildStage6SceneMatchPrompt({
                category: params.category,
                customCategory: params.customCategory,
                clipDurationSec: wc.window.clipDurationSec,
                shotCutBoundaries: shotCuts,
                alreadyUsedRanges: getSnapshotUsedRel(),
                sentencesToMatch
              });

              const raw =
                wc.clipPath && fs.existsSync(wc.clipPath)
                  ? await adapters.generateJsonWithVideo(prompt, wc.clipPath, cfg.requestTimeoutMs)
                  : await adapters.generateJsonText(prompt, cfg.requestTimeoutMs);

              const parsed = parseStrictJsonResponse<{ matches: Array<Record<string, unknown>> }>(raw);
              if (!Array.isArray(parsed?.matches)) {
                throw new WorkerNonRetryableError(
                  'INVALID_SCHEMA',
                  `Scene Match #${wc.chunkIndex} (attempt ${attemptIdx + 1}) returned missing matches.`
                );
              }
              return parsed.matches
                .map((m) => normalizeAiSceneMatchCandidate(m, wc.window.startSec, wc.window.clipDurationSec))
                .filter((m): m is NonNullable<typeof m> => m !== null);
            };

            let aiMatches: Array<{
              sentenceIndex: number;
              relStartSec: number;
              relEndSec: number;
              reason?: string;
            }> = [];

            try {
              aiMatches = await invokeMatchPrompt(0);
            } catch (err) {
              warnings.push(
                `Scene Match AI fallback for window #${wc.chunkIndex} (${err instanceof Error ? err.message : String(err)}).`
              );
            }

            let lastAcceptedAbsStartSec: number | undefined;
            for (const s of batch) {
              const reqDur = requiredDurMap.get(s.index) || 4.5;
              let candidate = aiMatches.find((m) => Number(m.sentenceIndex) === s.index);
              let accepted: SceneMatchResult | null = null;

              // Check candidate; if overlap detected, retry once with refreshed alreadyUsedRanges
              for (let retryTurn = 0; retryTurn < 2 && !accepted; retryTurn++) {
                if (!candidate && retryTurn === 0) break;
                if (candidate) {
                  const validation = validateSceneMatchCandidate({
                    sentenceIndex: s.index,
                    relStartSec: Number(candidate.relStartSec),
                    relEndSec: Number(candidate.relEndSec),
                    reason: candidate.reason,
                    requiredDurationSec: reqDur,
                    refSec: s.refSec,
                    minChronologicalAbsStartSec: lastAcceptedAbsStartSec,
                    windowStartSec: wc.window.startSec,
                    clipDurationSec: wc.window.clipDurationSec,
                    alreadyUsedAbsRanges,
                    batchUsedAbsRanges,
                    lowImportanceAbsRanges
                  });

                  if (
                    validation.valid &&
                    tryReserveNonOverlappingRange({
                      startSec: validation.match.absStartSec,
                      endSec: validation.match.absEndSec
                    })
                  ) {
                    if (validation.durationWarning) warnings.push(validation.durationWarning);
                    batchUsedAbsRanges.push({
                      startSec: validation.match.absStartSec,
                      endSec: validation.match.absEndSec
                    });
                    lastAcceptedAbsStartSec = validation.match.absStartSec;
                    accepted = validation.match;
                    break;
                  }

                  // Overlap or invalid range: reject and retry once with updated alreadyUsedRanges
                  if (retryTurn === 0) {
                    warnings.push(
                      `Scene Match #${s.index} rejected (${validation.valid ? 'shared-registry overlap' : validation.reason}); retrying with updated alreadyUsedRanges.`
                    );
                    try {
                      const retryMatches = await invokeMatchPrompt(1);
                      candidate = retryMatches.find((m) => Number(m.sentenceIndex) === s.index);
                    } catch {
                      candidate = undefined;
                    }
                  }
                }
              }

              if (!accepted) {
                const fallbackMatch = findNonOverlappingFallbackVisualRange({
                  sentenceIndex: s.index,
                  refSec: s.refSec,
                  requiredDurationSec: reqDur,
                  sourceDurationSec: probe.durationSec,
                  windowStartSec: wc.window.startSec,
                  clipDurationSec: wc.window.clipDurationSec,
                  shotCutsAbsSec,
                  alreadyUsedAbsRanges: [...alreadyUsedAbsRanges, ...externalReservedAbsRanges],
                  lowImportanceAbsRanges
                });
                if (
                  fallbackMatch &&
                  tryReserveNonOverlappingRange({
                    startSec: fallbackMatch.absStartSec,
                    endSec: fallbackMatch.absEndSec
                  })
                ) {
                  batchUsedAbsRanges.push({
                    startSec: fallbackMatch.absStartSec,
                    endSec: fallbackMatch.absEndSec
                  });
                  accepted = fallbackMatch;
                } else {
                  accepted = createSceneMatchFallback(s.index);
                }
              }

              matchBySentenceIndex.set(s.index, accepted);
              batchResults.push(accepted);
            }

            return batchResults;
          }
        };
      });

    await sceneMatchManager.submitAll(matchBatchTasks);
    workerStats.sceneMatch = sceneMatchManager.getStageStats();
    params.controller?._attachManager(null);

    if (params.controller?.isCancelled()) {
      throw new WorkerNonRetryableError('CANCELLED', 'Cancelled during Scene Match stage.');
    }

    // Final global post-merge validation & strict sorting by sentenceIndex
    const acceptedRangesFinal: TimeRange[] = [];
    orderedMatches = polishedSentences
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((s) => {
        const rawMatch = matchBySentenceIndex.get(s.index);
        if (!rawMatch || rawMatch.needsFallback) {
          return rawMatch || createSceneMatchFallback(s.index);
        }
        const range: TimeRange = { startSec: rawMatch.absStartSec, endSec: rawMatch.absEndSec };
        if (
          range.endSec <= range.startSec ||
          acceptedRangesFinal.some((r) => rangesOverlap(r, range))
        ) {
          warnings.push(
            `Post-merge validation rejected overlapping scene match for sentence #${s.index}; marked needsFallback=true.`
          );
          return createSceneMatchFallback(s.index);
        }
        acceptedRangesFinal.push(range);
        return rawMatch;
      });
    }

    sceneMatches = orderedMatches;

    const validMatchedPairs = polishedSentences
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((sentence) => {
        const match = orderedMatches.find((m) => m.sentenceIndex === sentence.index);
        if (!match || match.needsFallback) return null;
        return { sentence, match };
      })
      .filter((x): x is { sentence: GeneratedSentenceItem; match: SceneMatchItem } => x !== null);

    if (validMatchedPairs.length === 0) {
      throw new Error('No suitable non-overlapping visual ranges found for any sentence.');
    }
    updateFlowStage(
      7,
      'completed',
      isOriginalMode
        ? `Locked ${validMatchedPairs.length}/${polishedSentences.length} sentences across full original ${probe.durationSec.toFixed(1)}s timeline.`
        : `Matched ${validMatchedPairs.length}/${polishedSentences.length} scenes cleanly.`
    );

    // ------------------------------------------------------------------------
    // STAGE 6 — TTS WORKERS (Edge <=30 default 25 | Gemini 5, sorted by sentenceIndex)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    const useBatchedGeminiProTts =
      validatedVoice.ttsEngine === 'GEMINI_STANDARD_TTS' &&
      !params.adapters?.synthesizeSentenceVoiceover &&
      typeof adapters.synthesizeGeminiSentenceBatch === 'function' &&
      validMatchedPairs.length >= 2;

    const effectiveTtsConcurrency = useBatchedGeminiProTts
      ? Math.max(1, Math.min(ttsWorkerLimit, 3))
      : ttsWorkerLimit;

    const ttsBatches = useBatchedGeminiProTts
      ? batchSentencesForGeminiTts(
          validMatchedPairs.map((pair) => ({
            text: pair.sentence.text,
            pair
          })),
          5,
          360
        )
      : [];

    let voiceDoneLines = 0;
    const voiceTotalLines = validMatchedPairs.length;

    updateFlowStage(
      8,
      'running',
      formatVoiceLineProgressLabel(0, voiceTotalLines)
    );

    const ttsManager = new WorkerManager({
      concurrencyLimit: effectiveTtsConcurrency,
      stage: 'TTS',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: Math.max(cfg.requestTimeoutMs, useBatchedGeminiProTts ? 180_000 : cfg.requestTimeoutMs),
      stopOnFatalError: cfg.stopOnFatalError,
      onProgress: emitProgress
    });
    params.controller?._attachManager(ttsManager);

    interface TtsWorkerOutput {
      sentenceIndex: number;
      audioPath: string;
      audioDurationSec: number;
      requiredDurationSec: number;
      rawDurationSec: number;
      tempoRatio: number;
      status: 'SUCCESS';
      pair: { sentence: GeneratedSentenceItem; match: SceneMatchItem };
    }

    const postProcessRawSentenceAudio = async (
      pair: { sentence: GeneratedSentenceItem; match: SceneMatchItem },
      synth: { wavPath: string; durationSec: number },
      tempoWavPath: string
    ): Promise<TtsWorkerOutput> => {
      const s = pair.sentence;
      const m = pair.match;
      const reqDur = Number(Math.max(0.5, m.absEndSec - m.absStartSec).toFixed(3));
      if (synth.wavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
        tempFilesToCleanup.push(synth.wavPath);
      }

      let workingPath = synth.wavPath;
      let workingDuration = synth.durationSec;

      // Apply explicit user voiceSpeed first if != 1.0
      if (Math.abs(validatedVoice.voiceSpeed - 1.0) >= 0.025) {
        const speedOut = await adapters.applyTempoToAudio(
          workingPath,
          tempoWavPath,
          buildAtempoFilterChain(validatedVoice.voiceSpeed)
        );
        workingPath = speedOut.wavPath;
        workingDuration = speedOut.durationSec;
        if (workingPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
          tempFilesToCleanup.push(workingPath);
        }
      }

      let finalWavPath = workingPath;
      let finalDur = workingDuration;
      let clipTempoRatio = 1.0;

      // In Original full-duration mode, preserve real natural voice duration here so Stage 7
      // can allocate exact contiguous full-video slots across [0, probe.durationSec] without
      // premature per-clip distortion.
      if (!isOriginalMode) {
        const tempoPlan = computeVoiceoverTempoMatch(workingDuration, reqDur);
        if (tempoPlan.warning) {
          warnings.push(`Sentence #${s.index}: ${tempoPlan.warning}`);
        }
        clipTempoRatio = tempoPlan.tempoRatio;
        if (tempoPlan.needsTempoAdjust) {
          const fitOutPath = path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_w_vo_fit_${s.index}.wav`
          );
          const adjusted = await adapters.applyTempoToAudio(
            workingPath,
            fitOutPath,
            tempoPlan.atempoFilter
          );
          finalWavPath = adjusted.wavPath;
          finalDur = adjusted.durationSec;
          if (finalWavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
            tempFilesToCleanup.push(finalWavPath);
          }
        }
      }

      return {
        sentenceIndex: s.index,
        audioPath: finalWavPath,
        audioDurationSec: Number(finalDur.toFixed(3)),
        requiredDurationSec: reqDur,
        rawDurationSec: Number(synth.durationSec.toFixed(3)),
        tempoRatio: clipTempoRatio,
        status: 'SUCCESS',
        pair
      };
    };

    let orderedTtsClips: TtsWorkerOutput[] = [];

    if (useBatchedGeminiProTts) {
      const batchTasks = ttsBatches.map((batchEntries, batchIdx) => {
        const firstIdx = batchEntries[0].pair.sentence.index;
        const batchItems = batchEntries.map((entry) => ({
          pair: entry.pair,
          rawWavPath: path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_w_vo_raw_${entry.pair.sentence.index}.wav`
          ),
          tempoWavPath: path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_w_vo_tempo_${entry.pair.sentence.index}.wav`
          )
        }));

        return {
          taskId: `tts-batch-${batchIdx + 1}`,
          stage: 'TTS' as const,
          index: firstIdx,
          dedupeKey: `tts-batch-${batchIdx + 1}`,
          payload: {
            taskId: `tts-batch-${batchIdx + 1}`,
            stage: 'TTS',
            index: firstIdx,
            sentenceIndices: batchItems.map((b) => b.pair.sentence.index),
            voiceId: validatedVoice.voiceId,
            ttsEngine: validatedVoice.ttsEngine
          },
          onCleanup: () => {
            for (const b of batchItems) {
              safeUnlinkTemp(b.rawWavPath);
              safeUnlinkTemp(b.tempoWavPath);
            }
          },
          execute: async (): Promise<TtsWorkerOutput[]> => {
            validateVoiceConfigForWorker(params.voiceConfig, params.targetLanguage);
            for (const b of batchItems) {
              if (!b.pair.sentence.text || !b.pair.sentence.text.trim()) {
                throw new WorkerNonRetryableError(
                  'MISSING_TEXT',
                  `Missing required text for TTS sentence #${b.pair.sentence.index}.`
                );
              }
            }
            const rawResults = await adapters.synthesizeGeminiSentenceBatch!({
              items: batchItems.map((b) => ({
                sentenceIndex: b.pair.sentence.index,
                text: b.pair.sentence.text,
                destWavPath: b.rawWavPath
              })),
              voiceId: validatedVoice.voiceId,
              targetLanguage: params.targetLanguage,
              narrationTone: params.narrationTone
            });
            const byIdx = new Map(rawResults.map((r) => [r.sentenceIndex, r]));
            const batchOut: TtsWorkerOutput[] = [];
            for (const b of batchItems) {
              const synth = byIdx.get(b.pair.sentence.index);
              if (!synth) {
                throw new Error(`Missing synthesized batch audio for sentence #${b.pair.sentence.index}.`);
              }
              batchOut.push(await postProcessRawSentenceAudio(b.pair, synth, b.tempoWavPath));
            }
            voiceDoneLines = Math.min(voiceTotalLines, voiceDoneLines + batchItems.length);
            updateFlowStage(8, 'running', formatVoiceLineProgressLabel(voiceDoneLines, voiceTotalLines));
            return batchOut;
          }
        };
      });

      const settledBatches = await ttsManager.submitAll(batchTasks);
      workerStats.tts = ttsManager.getStageStats();
      params.controller?._attachManager(null);

      if (params.controller?.isCancelled()) {
        throw new WorkerNonRetryableError('CANCELLED', 'Cancelled during TTS stage.');
      }

      const failedBatch = settledBatches.filter((t) => t.status !== 'SUCCESS' || !t.result);
      if (failedBatch.length > 0) {
        throw new Error(
          `TTS failed on batch starting at sentence #${failedBatch[0].index}: ${failedBatch[0].error || failedBatch[0].status}`
        );
      }

      orderedTtsClips = settledBatches
        .flatMap((t) => t.result as TtsWorkerOutput[])
        .sort((a, b) => a.sentenceIndex - b.sentenceIndex);
    } else {
      const ttsTasks = validMatchedPairs.map((pair) => {
        const s = pair.sentence;
        const m = pair.match;
        const reqDur = Number(Math.max(0.5, m.absEndSec - m.absStartSec).toFixed(3));
        const rawWavPath = path.join(
          ORIGINAL_RECAP_WORK_DIR,
          `${jobId}_w_vo_raw_${s.index}.wav`
        );
        const tempoWavPath = path.join(
          ORIGINAL_RECAP_WORK_DIR,
          `${jobId}_w_vo_tempo_${s.index}.wav`
        );

        return {
          taskId: `tts-${s.index}`,
          stage: 'TTS' as const,
          index: s.index,
          dedupeKey: `tts-sentence-${s.index}`,
          payload: {
            taskId: `tts-${s.index}`,
            stage: 'TTS',
            index: s.index,
            sentenceIndex: s.index,
            text: s.text,
            voiceId: validatedVoice.voiceId,
            voiceName: validatedVoice.voiceName,
            ttsEngine: validatedVoice.ttsEngine,
            targetLanguage: params.targetLanguage,
            voiceSpeed: validatedVoice.voiceSpeed,
            requiredDurationSec: reqDur,
            visualStartSec: m.absStartSec,
            visualEndSec: m.absEndSec
          },
          onCleanup: () => {
            safeUnlinkTemp(rawWavPath);
            safeUnlinkTemp(tempoWavPath);
          },
          execute: async (): Promise<TtsWorkerOutput> => {
            if (!s.text || !s.text.trim()) {
              throw new WorkerNonRetryableError(
                'MISSING_TEXT',
                `Missing required text for TTS sentence #${s.index}.`
              );
            }
            validateVoiceConfigForWorker(params.voiceConfig, params.targetLanguage);

            const synth = await adapters.synthesizeSentenceVoiceover({
              text: s.text,
              voiceId: validatedVoice.voiceId,
              targetLanguage: params.targetLanguage,
              narrationTone: params.narrationTone,
              destWavPath: rawWavPath
            });

            const out = await postProcessRawSentenceAudio(pair, synth, tempoWavPath);
            voiceDoneLines = Math.min(voiceTotalLines, voiceDoneLines + 1);
            updateFlowStage(8, 'running', formatVoiceLineProgressLabel(voiceDoneLines, voiceTotalLines));
            return out;
          }
        };
      });

      const settledTts = await ttsManager.submitAll(ttsTasks);
      workerStats.tts = ttsManager.getStageStats();
      params.controller?._attachManager(null);

      if (params.controller?.isCancelled()) {
        throw new WorkerNonRetryableError('CANCELLED', 'Cancelled during TTS stage.');
      }

      const failedTts = settledTts.filter((t) => t.status !== 'SUCCESS' || !t.result);
      if (failedTts.length > 0) {
        throw new Error(
          `TTS failed on sentence #${failedTts[0].index}: ${failedTts[0].error || failedTts[0].status}`
        );
      }

      // Sort TTS results strictly by sentenceIndex (NEVER completion order)
      orderedTtsClips = settledTts
        .map((t) => t.result as TtsWorkerOutput)
        .sort((a, b) => a.sentenceIndex - b.sentenceIndex);
    }

    updateFlowStage(8, 'completed', `Synthesized ${orderedTtsClips.length} TTS clips.`);

    // ------------------------------------------------------------------------
    // STAGE 7 — AUDIO ASSEMBLY (Strict sentenceIndex order)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(9, 'running', 'Assembling voiceover timeline in sentence order...');

    const clipPathsInOrder: string[] = [];
    const assemblyItems: AudioAssemblyItem[] = [];
    const builtTimeline: VoiceoverTimelineItem[] = [];
    const renderPairs: Array<{ match: SceneMatchItem; voiceItem: VoiceoverTimelineItem }> = [];
    const finalClipPathBySentenceIdx = new Map<number, string>();
    let runningTimelineSec = 0;

    if (isOriginalMode) {
      const origPlan = buildOriginalFullDurationPlan({
        sentences: orderedTtsClips.map((c) => c.pair.sentence),
        rawVoiceDurationsSec: orderedTtsClips.map((c) => c.audioDurationSec),
        sourceDurationSec: probe.durationSec
      });
      if (origPlan.uniformTempoRatio > 1.02) {
        warnings.push(
          `Applied smooth ${origPlan.uniformTempoRatio.toFixed(2)}x voiceover pace to align ${origPlan.totalRawVoiceSec.toFixed(1)}s narration with exact Original duration (${probe.durationSec.toFixed(1)}s).`
        );
      }

      const updatedMatches: SceneMatchItem[] = [];
      for (let i = 0; i < orderedTtsClips.length; i++) {
        const clip = orderedTtsClips[i];
        const s = clip.pair.sentence;
        const m = clip.pair.match;
        const slot = origPlan.slots[i];
        const timingFilter = buildOriginalClipTimingFilter(slot);

        let clipAudioPath = clip.audioPath;
        if (timingFilter) {
          const origOutPath = path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_w_vo_orig_${clip.sentenceIndex}.wav`
          );
          const adjusted = await adapters.applyTempoToAudio(clipAudioPath, origOutPath, timingFilter);
          clipAudioPath = adjusted.wavPath;
          if (clipAudioPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
            tempFilesToCleanup.push(clipAudioPath);
          }
        }

        const updatedMatch: SceneMatchItem = {
          ...m,
          relStartSec: slot.visualStartSec,
          relEndSec: slot.visualEndSec,
          absStartSec: slot.visualStartSec,
          absEndSec: slot.visualEndSec,
          needsFallback: false
        };
        updatedMatches.push(updatedMatch);

        assemblyItems.push({
          sentenceIndex: clip.sentenceIndex,
          audioPath: clipAudioPath,
          startSec: slot.visualStartSec,
          endSec: slot.visualEndSec,
          durationSec: slot.slotDurationSec
        });

        const voItem: VoiceoverTimelineItem = {
          sentenceIndex: clip.sentenceIndex,
          text: s.text,
          voiceStartSec: slot.voiceStartSec,
          voiceEndSec: slot.voiceEndSec,
          voiceDurationSec: slot.slotDurationSec,
          visualStartSec: slot.visualStartSec,
          visualEndSec: slot.visualEndSec,
          visualDurationSec: slot.slotDurationSec,
          tempoRatio: slot.tempoRatio,
          rawVoiceDurationSec: clip.rawDurationSec
        };
        clipPathsInOrder.push(clipAudioPath);
        finalClipPathBySentenceIdx.set(clip.sentenceIndex, clipAudioPath);
        builtTimeline.push(voItem);
        renderPairs.push({ match: updatedMatch, voiceItem: voItem });
      }
      sceneMatches = updatedMatches;
    } else {
      const preTargetTotalSec = orderedTtsClips.reduce((sum, c) => sum + c.audioDurationSec, 0);
      const targetPaceFactor = computeTargetDurationPaceFactor(
        preTargetTotalSec,
        bounds.targetDurationSec
      );
      if (targetPaceFactor > 1.02) {
        warnings.push(
          `Applied smooth ${targetPaceFactor.toFixed(2)}x voiceover pace to align ${preTargetTotalSec.toFixed(1)}s narration with Target Length (${Math.round(bounds.targetDurationSec)}s).`
        );
      }

      for (const clip of orderedTtsClips) {
        const s = clip.pair.sentence;
        const m = clip.pair.match;
        const visualDur = Number(Math.max(0.2, m.absEndSec - m.absStartSec).toFixed(3));

        let clipAudioPath = clip.audioPath;
        let clipAudioDur = clip.audioDurationSec;
        let effectiveTempo = clip.tempoRatio;
        if (targetPaceFactor > 1.02) {
          const paceOutPath = path.join(
            ORIGINAL_RECAP_WORK_DIR,
            `${jobId}_w_vo_target_${clip.sentenceIndex}.wav`
          );
          const paced = await adapters.applyTempoToAudio(
            clipAudioPath,
            paceOutPath,
            buildAtempoFilterChain(targetPaceFactor)
          );
          clipAudioPath = paced.wavPath;
          clipAudioDur = Number(paced.durationSec.toFixed(3));
          effectiveTempo = Number((clip.tempoRatio * targetPaceFactor).toFixed(4));
          if (clipAudioPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
            tempFilesToCleanup.push(clipAudioPath);
          }
        }

        const voiceStartSec = Number(runningTimelineSec.toFixed(3));
        const voiceEndSec = Number((runningTimelineSec + clipAudioDur).toFixed(3));
        runningTimelineSec = voiceEndSec;

        assemblyItems.push({
          sentenceIndex: clip.sentenceIndex,
          audioPath: clipAudioPath,
          startSec: voiceStartSec,
          endSec: voiceEndSec,
          durationSec: clipAudioDur
        });

        const voItem: VoiceoverTimelineItem = {
          sentenceIndex: clip.sentenceIndex,
          text: s.text,
          voiceStartSec,
          voiceEndSec,
          voiceDurationSec: clipAudioDur,
          visualStartSec: m.absStartSec,
          visualEndSec: m.absEndSec,
          visualDurationSec: visualDur,
          tempoRatio: effectiveTempo,
          rawVoiceDurationSec: clip.rawDurationSec
        };
        clipPathsInOrder.push(clipAudioPath);
        finalClipPathBySentenceIdx.set(clip.sentenceIndex, clipAudioPath);
        builtTimeline.push(voItem);
        renderPairs.push({ match: m, voiceItem: voItem });
      }
    }

    const masterVoicePath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_master_voice.wav`);
    const assembled = await adapters.assembleVoiceoverMaster(clipPathsInOrder, masterVoicePath);
    if (assembled.wavPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
      tempFilesToCleanup.push(assembled.wavPath);
    }

    voiceoverTimeline = builtTimeline;
    audioAssembly = {
      masterVoiceoverPath: assembled.wavPath,
      items: assemblyItems,
      totalDurationSec: Number(assembled.durationSec.toFixed(3))
    };
    updateFlowStage(
      9,
      'completed',
      `Assembled master voiceover (${assembled.durationSec.toFixed(1)}s) from ${assemblyItems.length} ordered clips.`
    );

    // ------------------------------------------------------------------------
    // STAGE 10 / 11 EQUIVALENTS: Audio Mix + Subtitles (preserving original behavior)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(10, 'running', 'Configuring 44.1kHz stereo audio mix...');
    const audioCfg = params.audioConfig || {};
    const bgmPath = await adapters.resolveOptionalAudioPath(audioCfg.bgmInput);
    const sfxPath = await adapters.resolveOptionalAudioPath(audioCfg.sfxInput);

    const audioMix = buildAudioMixFilterGraph({
      useOriginalAudio: Boolean(audioCfg.useOriginalAudio),
      hasSourceAudio: probe.hasAudio,
      originalAudioVolume: audioCfg.originalAudioVolume,
      hasBgm: Boolean(bgmPath),
      backgroundMusicVolume: audioCfg.backgroundMusicVolume,
      hasSfx: Boolean(sfxPath),
      sfxVolume: audioCfg.sfxVolume,
      sfxDelayMs: audioCfg.sfxDelayMs
    });
    updateFlowStage(10, 'completed', 'Audio mix filtergraph ready.');

    await checkPauseOrCancel();
    updateFlowStage(11, 'running', 'Generating timed subtitles...');
    const renderCfg = params.renderConfig || {};
    const outputEditPlan = buildOriginalRecapVideoEditFilters(
      probe.width,
      probe.height,
      renderCfg.editSettings
    );
    const subContentRect = resolveVideoEditContentRect(
      probe.width,
      probe.height,
      renderCfg.editSettings,
      outputEditPlan.outW,
      outputEditPlan.outH
    );
    const effSubW = subContentRect ? subContentRect.width : outputEditPlan.outW;
    const effSubH = subContentRect ? subContentRect.height : outputEditPlan.outH;
    const subMaxChars = effSubH > effSubW ? 74 : 84;
    const subFontSizePx =
      typeof renderCfg.editSettings?.subtitleFontSize === 'number' &&
      Number.isFinite(renderCfg.editSettings.subtitleFontSize)
        ? Math.max(
            12,
            Math.round(
              Math.max(12, Math.min(72, renderCfg.editSettings.subtitleFontSize)) *
                0.88 *
                ((effSubW <= effSubH ? effSubW : Math.round(effSubH * 1.15)) / 540)
            )
          )
        : Math.max(
            12,
            Math.round(40 * 0.88 * ((effSubW <= effSubH ? effSubW : Math.round(effSubH * 1.15)) / 540))
          );
    const subMarginH = Math.max(20, Math.round(effSubW * 0.06));
    const subMaxVisualChars = computeMaxVisualCharsForFrame(
      effSubW,
      effSubH,
      subFontSizePx,
      subMarginH,
      renderCfg.editSettings?.subtitleStyle !== 'outline_black'
    );
    let builtSubtitles = buildSubtitleTimeline(voiceoverTimeline, {
      maxCharsPerCue: subMaxChars,
      maxVisualChars: subMaxVisualChars
    });
    const effectiveSubtitleLang = (renderCfg.subtitleLanguage || params.targetLanguage).trim();
    const needsSubTrans =
      renderCfg.subtitlesEnabled !== false &&
      builtSubtitles.length > 0 &&
      effectiveSubtitleLang.toLowerCase() !== params.targetLanguage.trim().toLowerCase();

    if (needsSubTrans) {
      try {
        const subPrompt = buildStage11SubtitleTranslatePrompt({
          sourceLanguage: params.targetLanguage,
          subtitleLanguage: effectiveSubtitleLang,
          lines: builtSubtitles.map((l) => ({ sentenceIndex: l.sentenceIndex, text: l.text }))
        });
        const rawTrans = await adapters.generateJsonText(subPrompt, cfg.requestTimeoutMs);
        const parsedTrans = parseStrictJsonResponse<{
          lines: Array<{ sentenceIndex: number; text: string }>;
        }>(rawTrans);
        if (Array.isArray(parsedTrans?.lines) && parsedTrans.lines.length > 0) {
          const map = new Map<number, string>();
          for (const item of parsedTrans.lines) {
            const idx = Number(item?.sentenceIndex);
            const txt = typeof item?.text === 'string' ? item.text.trim() : '';
            if (Number.isFinite(idx) && txt) map.set(idx, txt);
          }
          builtSubtitles = splitSubtitleTimelineItems(
            builtSubtitles.map((l) => ({
              ...l,
              text: map.get(l.sentenceIndex) || l.text
            })),
            subMaxChars,
            { maxVisualChars: subMaxVisualChars }
          );
        }
      } catch (subErr) {
        warnings.push(
          `Subtitle translation failed (${subErr instanceof Error ? subErr.message : String(subErr)}); kept ${params.targetLanguage}.`
        );
      }
    }
    subtitleTimeline = builtSubtitles;

    let assFilePath: string | null = null;
    const hasWatermarkText = Boolean(
      renderCfg.editSettings?.watermarkText?.enabled &&
        renderCfg.editSettings.watermarkText.text?.trim()
    );
    const hasTimedTexts = Boolean(
      Array.isArray(renderCfg.editSettings?.timedTexts) &&
        renderCfg.editSettings.timedTexts.some((tt) => tt && tt.endSec > tt.startSec && tt.text?.trim())
    );
    if (
      (renderCfg.subtitlesEnabled !== false && subtitleTimeline.length > 0) ||
      hasWatermarkText ||
      hasTimedTexts
    ) {
      try {
        const assText = buildSubtitleAssText(
          subtitleTimeline,
          outputEditPlan.outW,
          outputEditPlan.outH,
          effectiveSubtitleLang,
          {
            subtitlesEnabled: renderCfg.subtitlesEnabled !== false,
            fontStyle: renderCfg.editSettings?.subtitleFontStyle,
            style: renderCfg.editSettings?.subtitleStyle,
            fontSize: renderCfg.editSettings?.subtitleFontSize,
            positionY: renderCfg.editSettings?.subtitlePositionY,
            boxColor: renderCfg.editSettings?.subtitleBoxColor,
            textColor: renderCfg.editSettings?.subtitleTextColor,
            watermarkText: renderCfg.editSettings?.watermarkText,
            timedTexts: renderCfg.editSettings?.timedTexts,
            totalDurationSec: isOriginalMode
              ? Math.max(assembled.durationSec, probe.durationSec)
              : assembled.durationSec,
            contentRect: subContentRect,
            measureBoxes: measureOriginalRecapCueBoxesWithPango
          }
        );
        assFilePath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_subtitles.ass`);
        fs.writeFileSync(assFilePath, assText, 'utf-8');
        tempFilesToCleanup.push(assFilePath);
      } catch (assErr) {
        warnings.push(
          `Subtitle ASS file error (${assErr instanceof Error ? assErr.message : String(assErr)}); skipping burn-in.`
        );
      }
    }
    updateFlowStage(11, 'completed', `Generated ${subtitleTimeline.length} subtitle cues.`);

    // ------------------------------------------------------------------------
    // STAGE 8 — RENDER WORKERS (uses autoRenderWorkers or default 2, sorts by sentenceIndex)
    // ------------------------------------------------------------------------
    await checkPauseOrCancel();
    updateFlowStage(
      12,
      'running',
      `Rendering ${renderPairs.length} video segments (renderWorkers=${cfg.renderWorkers})...`
    );

    const renderManager = new WorkerManager({
      concurrencyLimit: cfg.renderWorkers,
      stage: 'VIDEO_RENDER',
      maxRetries: cfg.maxRetries,
      retryDelayMs: cfg.retryDelayMs,
      requestTimeoutMs: Math.max(cfg.requestTimeoutMs, 180_000),
      stopOnFatalError: cfg.stopOnFatalError,
      onProgress: emitProgress
    });

    const subTextByIdx = new Map<number, string>(
      subtitleTimeline.map((st) => [st.sentenceIndex, st.text])
    );
    const ttsPathByIdx = new Map<number, string>(
      orderedTtsClips.map((c) => [
        c.sentenceIndex,
        finalClipPathBySentenceIdx.get(c.sentenceIndex) || c.audioPath
      ])
    );

    // Determine whether caller supplied custom renderSegment or custom renderFinalVideo
    const hasCustomFinalRenderer = Boolean(params.adapters?.renderFinalVideo);
    const hasCustomSegmentRenderer = Boolean(params.adapters?.renderSegment);
    const hasCustomConcatRenderer = Boolean(params.adapters?.concatRenderedSegments);
    const contiguousCheck =
      !hasCustomSegmentRenderer && !hasCustomFinalRenderer && !hasCustomConcatRenderer
        ? isContiguousFullSourceTimeline(renderPairs, probe.durationSec)
        : { contiguous: false, startSec: 0, endSec: 0, targetDurationSec: 0 };
    const useDirectSinglePass = contiguousCheck.contiguous;
    const useSegmentPreRender =
      !useDirectSinglePass && (hasCustomSegmentRenderer || !hasCustomFinalRenderer);

    const outputVideoPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_final.mp4`);

    if (useDirectSinglePass) {
      // Detach any prior WorkerManager so controller.getProgress() reflects live single-pass progress
      // instead of returning 0/0 from an unused renderManager.
      params.controller?._attachManager(null);
      const singlePassStartedAt = Date.now();
      const totalLabel = formatRenderClockMmSs(contiguousCheck.targetDurationSec);
      let lastLoggedMilestone = 0;

      updateFlowStage(
        12,
        'running',
        `Fast single-pass contiguous render active (${contiguousCheck.startSec.toFixed(1)}s–${contiguousCheck.endSec.toFixed(1)}s, skipping ${renderPairs.length}-segment slicing)...`
      );
      emitProgress({
        stage: 'RENDER',
        queued: 0,
        running: 1,
        completed: 0,
        failed: 0,
        total: 100,
        percent: 0,
        message: `Single-Pass Render: 0% (0:00 / ${totalLabel})`
      });

      outputVideo = await defaultConcatSegmentsAndFinalize({
        jobId,
        segmentPaths: [],
        directSourcePath: sourcePath,
        directTrimRange: {
          startSec: contiguousCheck.startSec,
          endSec: contiguousCheck.endSec,
          targetDurationSec: contiguousCheck.targetDurationSec
        },
        probe,
        masterVoicePath: assembled.wavPath,
        bgmPath,
        sfxPath,
        audioMix,
        assFilePath,
        watermarkImagePath: renderCfg.watermarkImagePath || null,
        editSettings: renderCfg.editSettings,
        outputVideoPath,
        expectedDurationSec: contiguousCheck.targetDurationSec,
        isCancelled: () => Boolean(params.controller?.isCancelled()),
        onRenderProgress: (info) => {
          const curLabel = formatRenderClockMmSs(info.currentSec);
          const totLabel = formatRenderClockMmSs(info.totalSec || contiguousCheck.targetDurationSec);
          const speedTag = info.speed ? ` · ${info.speed}` : '';
          emitProgress({
            stage: 'RENDER',
            queued: 0,
            running: 1,
            completed: info.percent,
            failed: 0,
            total: 100,
            percent: info.percent,
            message: `Single-Pass Render: ${info.percent}% (${curLabel} / ${totLabel})${speedTag}`
          });
          const milestone = Math.floor(info.percent / 25) * 25;
          if (milestone >= 25 && milestone > lastLoggedMilestone) {
            lastLoggedMilestone = milestone;
            updateFlowStage(
              12,
              'running',
              `Single-Pass Render progress: ${info.percent}% (${curLabel} / ${totLabel})${speedTag}`
            );
          }
        }
      });

      emitProgress({
        stage: 'RENDER',
        queued: 0,
        running: 0,
        completed: 100,
        failed: 0,
        total: 100,
        percent: 100,
        message: `Single-Pass Render: 100% (${totalLabel} / ${totalLabel})`
      });
      workerStats.render = {
        ...emptyStageStats('VIDEO_RENDER', 1),
        peakActiveWorkers: 1,
        total: 1,
        completed: 1,
        totalDurationMs: Math.max(1, Date.now() - singlePassStartedAt)
      };
    } else {
      params.controller?._attachManager(renderManager);
      const renderTasks = renderPairs.map(({ match, voiceItem }) => {
        const sIdx = voiceItem.sentenceIndex;
        const destSegPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_seg_${sIdx}.mp4`);
        const subtitleText = subTextByIdx.get(sIdx) ?? voiceItem.text;
        const voiceoverAudioPath = ttsPathByIdx.get(sIdx) || assembled.wavPath;

        return {
          taskId: `render-${sIdx}`,
          stage: 'VIDEO_RENDER' as const,
          index: sIdx,
          dedupeKey: `render-sentence-${sIdx}`,
          payload: {
            taskId: `render-${sIdx}`,
            stage: 'VIDEO_RENDER',
            index: sIdx,
            sentenceIndex: sIdx,
            sourceVideo: sourcePath,
            visualStartSec: match.absStartSec,
            visualEndSec: match.absEndSec,
            voiceoverAudioPath,
            subtitleText
          },
          onCleanup: () => {
            safeUnlinkTemp(destSegPath);
          },
          execute: async ({ signal }: { signal: AbortSignal }) => {
            if (!useSegmentPreRender) {
              return {
                sentenceIndex: sIdx,
                segmentPath: destSegPath,
                match,
                voiceItem
              };
            }
            if (adapters.renderSegment) {
              const segPath = await adapters.renderSegment({
                jobId,
                sentenceIndex: sIdx,
                sourcePath,
                probe,
                visualStartSec: match.absStartSec,
                visualEndSec: match.absEndSec,
                voiceoverDurationSec: voiceItem.voiceDurationSec,
                voiceoverAudioPath,
                subtitleText,
                destSegmentPath: destSegPath,
                signal
              });
              if (segPath.startsWith(ORIGINAL_RECAP_WORK_DIR)) {
                tempFilesToCleanup.push(segPath);
              }
              return { sentenceIndex: sIdx, segmentPath: segPath, match, voiceItem };
            }

            const segPath = await defaultRenderSingleSegment({
              sourcePath,
              probe,
              visualStartSec: match.absStartSec,
              visualEndSec: match.absEndSec,
              voiceoverDurationSec: voiceItem.voiceDurationSec,
              includeOriginalAudio: audioMix.useOriginalAudio,
              editSettings: renderCfg.editSettings,
              destSegmentPath: destSegPath
            });
            tempFilesToCleanup.push(segPath);
            return { sentenceIndex: sIdx, segmentPath: segPath, match, voiceItem };
          }
        };
      });

      const settledRender = await renderManager.submitAll(renderTasks);
      workerStats.render = renderManager.getStageStats();
      params.controller?._attachManager(null);

      if (params.controller?.isCancelled()) {
        throw new WorkerNonRetryableError('CANCELLED', 'Cancelled during Video Render stage.');
      }

      const failedRender = settledRender.filter((t) => t.status !== 'SUCCESS' || !t.result);
      if (failedRender.length > 0) {
        throw new Error(
          `Render failed on segment #${failedRender[0].index}: ${failedRender[0].error || failedRender[0].status}`
        );
      }

      // Sort segments strictly by sentenceIndex ascending before final concatenation
      const orderedRenderSegments = settledRender
        .map(
          (t) =>
            t.result as {
              sentenceIndex: number;
              segmentPath: string;
              match: SceneMatchItem;
              voiceItem: VoiceoverTimelineItem;
            }
        )
        .sort((a, b) => a.sentenceIndex - b.sentenceIndex);

      if (adapters.concatRenderedSegments) {
        outputVideo = await adapters.concatRenderedSegments({
          jobId,
          segmentPaths: orderedRenderSegments.map((s) => s.segmentPath),
          probe,
          masterVoicePath: assembled.wavPath,
          bgmPath,
          sfxPath,
          audioMix,
          assFilePath,
          watermarkImagePath: renderCfg.watermarkImagePath || null,
          editSettings: renderCfg.editSettings,
          outputVideoPath
        });
      } else if (!useSegmentPreRender && adapters.renderFinalVideo) {
        outputVideo = await adapters.renderFinalVideo({
          jobId,
          sourcePath,
          probe,
          matchedItems: orderedRenderSegments.map((s) => ({
            match: s.match,
            voiceItem: s.voiceItem
          })),
          masterVoicePath: assembled.wavPath,
          bgmPath,
          sfxPath,
          audioMix,
          assFilePath,
          watermarkImagePath: renderCfg.watermarkImagePath || null,
          editSettings: renderCfg.editSettings,
          outputVideoPath
        });
      } else {
        const finalExpectedDur = assembled.durationSec || probe.durationSec || 0;
        const finalTotalLabel = formatRenderClockMmSs(finalExpectedDur);
        emitProgress({
          stage: 'RENDER',
          queued: 0,
          running: 1,
          completed: 0,
          failed: 0,
          total: 100,
          percent: 0,
          message: `Finalizing Video: 0% (0:00 / ${finalTotalLabel})`
        });
        outputVideo = await defaultConcatSegmentsAndFinalize({
          jobId,
          segmentPaths: orderedRenderSegments.map((s) => s.segmentPath),
          probe,
          masterVoicePath: assembled.wavPath,
          bgmPath,
          sfxPath,
          audioMix,
          assFilePath,
          watermarkImagePath: renderCfg.watermarkImagePath || null,
          editSettings: renderCfg.editSettings,
          outputVideoPath,
          expectedDurationSec: finalExpectedDur,
          isCancelled: () => Boolean(params.controller?.isCancelled()),
          onRenderProgress: (info) => {
            const curLabel = formatRenderClockMmSs(info.currentSec);
            const totLabel = formatRenderClockMmSs(info.totalSec || finalExpectedDur);
            const speedTag = info.speed ? ` · ${info.speed}` : '';
            emitProgress({
              stage: 'RENDER',
              queued: 0,
              running: 1,
              completed: info.percent,
              failed: 0,
              total: 100,
              percent: info.percent,
              message: `Finalizing Video: ${info.percent}% (${curLabel} / ${totLabel})${speedTag}`
            });
          }
        });
        emitProgress({
          stage: 'RENDER',
          queued: 0,
          running: 0,
          completed: 100,
          failed: 0,
          total: 100,
          percent: 100,
          message: `Finalizing Video: 100% (${finalTotalLabel} / ${finalTotalLabel})`
        });
      }
    }

    updateFlowStage(12, 'completed', `Final video rendered: ${path.basename(outputVideo)}`);

    return {
      success: true,
      workerStats,
      beatLogs,
      masterSummary,
      sentences,
      sceneMatches,
      voiceoverTimeline,
      outputVideo,
      warnings,
      errors,
      title,
      audioMix,
      audioAssembly,
      subtitleTimeline
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(msg);
    const activeIdx = stages.findIndex((s) => s.status === 'running');
    if (activeIdx >= 0) {
      updateFlowStage(activeIdx + 1, 'error', msg);
    }
    return {
      success: false,
      workerStats,
      beatLogs,
      masterSummary,
      sentences,
      sceneMatches,
      voiceoverTimeline,
      outputVideo: '',
      warnings,
      errors,
      title,
      audioAssembly,
      subtitleTimeline
    };
  } finally {
    params.controller?._attachManager(null);
    for (const f of tempFilesToCleanup) {
      safeUnlinkTemp(f);
    }
  }
}
