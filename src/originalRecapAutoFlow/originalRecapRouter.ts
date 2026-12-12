import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pipeline } from 'stream/promises';
import {
  FREE_MAX_DURATION_SEC,
  sanitizeMp4DownloadName,
  type AspectRatioMode,
  type FramingFitMode,
  type UserPlanTier
} from '../utils/recapEngine.ts';
import {
  ORIGINAL_RECAP_FLOW_STAGES,
  buildAudioMixFilterGraph,
  buildSubtitleTimeline,
  buildOriginalRecapResizeExportPlan,
  resolveFfmpegRenderSpeedProfile,
  resolveOriginalRecapVoiceSpec,
  sanitizeOriginalRecapInputForTier,
  sanitizeSeriesContinuityContext,
  type FlowStageStatus,
  type OriginalRecapInput,
  type OriginalRecapResult,
  type ResizeExportAspectRatio,
  type SeriesContinuityContext,
  type VoiceoverTimelineItem
} from './promptsAndRules.ts';
import {
  isProDirectorAdminPoolEmail,
  parseGeminiApiKeyList
} from './geminiKeyPoolRotator.ts';
import {
  ORIGINAL_RECAP_WORK_DIR,
  generateOriginalRecap,
  synthesizeOriginalRecapTtsPreviewBuffer
} from './originalRecapService.ts';
import {
  runOriginalRecapWorkers,
  createOriginalRecapWorkerController,
  type RunOriginalRecapWorkersResult,
  type OriginalRecapWorkerAdapters,
  type WorkerVoiceConfig,
  type WorkerAudioConfig,
  type WorkerRenderConfig,
  type WorkerAnalysisWindowInput
} from './originalRecapWorkers.ts';
import {
  sanitizeWorkerUiOverrides,
  resolveWorkerConfig,
  type WorkerProgressSnapshot,
  type WorkerConfig
} from './workerManager.ts';

const execFileAsync = promisify(execFile);
const VALID_EXPORT_ASPECT_RATIOS = new Set<ResizeExportAspectRatio>([
  'original',
  '9:16',
  '16:9',
  '1:1',
  '4:5',
  '3:4'
]);

interface OriginalRecapJobRecord {
  jobId: string;
  status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  createdAt: number;
  updatedAt: number;
  stages: FlowStageStatus[];
  logs: string[];
  workerProgress?: WorkerProgressSnapshot | null;
  workerStats?: RunOriginalRecapWorkersResult['workerStats'];
  useWorkers?: boolean;
  result?: OriginalRecapResult;
  outputVideoUrl?: string;
  error?: string;
}

const originalRecapJobs = new Map<string, OriginalRecapJobRecord>();

function getJobSnapshotPath(jobId: string): string {
  const safeId = String(jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(ORIGINAL_RECAP_WORK_DIR, `${safeId}.job.json`);
}

function persistDirectorJobSnapshot(job: EnrichedJobRecord): void {
  try {
    if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
      fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
    }
    const targetPath = getJobSnapshotPath(job.jobId);
    const tmpPath = `${targetPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(job), 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch {
    // Non-fatal disk snapshot failure
  }
}

function loadDirectorJobSnapshot(jobId: string): EnrichedJobRecord | undefined {
  try {
    const safeId = String(jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) return undefined;
    const targetPath = getJobSnapshotPath(safeId);
    if (!fs.existsSync(targetPath)) return undefined;
    const raw = fs.readFileSync(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as EnrichedJobRecord;
    if (!parsed || !parsed.jobId) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function buildSampleDemoResult(): {
  stages: FlowStageStatus[];
  result: OriginalRecapResult;
} {
  const voiceoverTimeline: VoiceoverTimelineItem[] = [
    {
      sentenceIndex: 1,
      text: 'မနက်ခင်းမြူခိုးတွေကြားထဲမှာ လူငယ်တစ်ယောက်က စက်ဘီးဟောင်းလေးကို စတင်ပြုပြင်နေတာကို မြင်တွေ့ရပါတယ်။',
      voiceStartSec: 0.0,
      voiceEndSec: 5.4,
      voiceDurationSec: 5.4,
      visualStartSec: 4.0,
      visualEndSec: 9.5,
      visualDurationSec: 5.5,
      tempoRatio: 1.0,
      rawVoiceDurationSec: 5.4
    },
    {
      sentenceIndex: 2,
      text: 'သံချေးတက်နေတဲ့ ဘီးချိန်းနဲ့ ဘရိတ်ကြိုးတွေကို ဂရုတစိုက်ဖြုတ်ပြီး သန့်စင်ဆေးကြောလိုက်ပါတယ်။',
      voiceStartSec: 5.4,
      voiceEndSec: 10.6,
      voiceDurationSec: 5.2,
      visualStartSec: 16.0,
      visualEndSec: 21.3,
      visualDurationSec: 5.3,
      tempoRatio: 1.019,
      rawVoiceDurationSec: 5.3
    },
    {
      sentenceIndex: 3,
      text: 'ပြီးတော့ စက်ဘီးကိုယ်ထည်တစ်ခုလုံးကို သံချေးချွတ်ပြီး အပြာရောင်ဆေးသစ်နဲ့ သပ်သပ်ရပ်ရပ် ပြန်မှုတ်လိုက်ပါတယ်။',
      voiceStartSec: 10.6,
      voiceEndSec: 16.4,
      voiceDurationSec: 5.8,
      visualStartSec: 32.0,
      visualEndSec: 37.9,
      visualDurationSec: 5.9,
      tempoRatio: 0.983,
      rawVoiceDurationSec: 5.7
    },
    {
      sentenceIndex: 4,
      text: 'နောက်ဆုံးမှာတော့ အစိတ်အပိုင်းအသစ်တွေ ပြန်တပ်ဆင်ပြီး လမ်းမပေါ်မှာ ချောချောမွေ့မွေ့ စမ်းသပ်စီးနင်းပြသွားခဲ့ပါတယ်။',
      voiceStartSec: 16.4,
      voiceEndSec: 22.2,
      voiceDurationSec: 5.8,
      visualStartSec: 51.0,
      visualEndSec: 56.8,
      visualDurationSec: 5.8,
      tempoRatio: 1.0,
      rawVoiceDurationSec: 5.8
    }
  ];

  const audioMix = buildAudioMixFilterGraph({
    useOriginalAudio: true,
    hasSourceAudio: true,
    originalAudioVolume: 0.1,
    hasBgm: true,
    backgroundMusicVolume: 0.15,
    hasSfx: true,
    sfxVolume: 0.3,
    sfxDelayMs: 500
  });

  const subtitleTimeline = buildSubtitleTimeline(voiceoverTimeline);

  const stages: FlowStageStatus[] = ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({
    ...s,
    status: 'completed',
    detail: 'Completed (Sample Reference Flow)'
  }));

  const result: OriginalRecapResult = {
    success: true,
    title: 'သံချေးတက်စက်ဘီးဟောင်းကို အသစ်အတိုင်း ပြန်လည်ပြုပြင်ခြင်း',
    masterSummary:
      'Premise [4.0s]: A vintage rusted bicycle is brought into a workshop. Turning point 1 [16.0s]: Rusted chain and brake cables are stripped and degreased. Turning point 2 [32.0s]: The steel frame is sanded down and repainted deep metallic blue. Resolution [51.0s]: Fresh components are reassembled and the restored bicycle rides smoothly outdoors. Skip intro logo [0.0s-3.5s] and end credits [58.0s-62.0s].',
    sentences: [
      {
        index: 1,
        originalText: 'မနက်ခင်းမှာ လူငယ်က စက်ဘီးဟောင်းကို ပြုပြင်ဖို့ စတင်လိုက်ပါတယ်။',
        text: voiceoverTimeline[0].text,
        refSec: 5.2,
        visualHint: 'Workshop table with rusted vintage bicycle frame under morning light'
      },
      {
        index: 2,
        originalText: 'သံချေးတက်နေတဲ့ ချိန်းနဲ့ ဘရိတ်ကို ဖြုတ်ပြီး ဆေးလိုက်ပါတယ်။',
        text: voiceoverTimeline[1].text,
        refSec: 18.0,
        visualHint: 'Hands removing corroded chain and soaking parts in degreaser tray'
      },
      {
        index: 3,
        originalText: 'ကိုယ်ထည်ကို သံချေးချွတ်ပြီး အပြာရောင်ဆေးသစ် မှုတ်ပါတယ်။',
        text: voiceoverTimeline[2].text,
        refSec: 34.5,
        visualHint: 'Spray-painting sanded bicycle frame with metallic blue coat'
      },
      {
        index: 4,
        originalText: 'နောက်ဆုံးမှာ ပြန်တပ်ဆင်ပြီး လမ်းပေါ်မှာ စမ်းစီးပြပါတယ်။',
        text: voiceoverTimeline[3].text,
        refSec: 53.0,
        visualHint: 'Final restored blue bicycle rolling smoothly on sunlit street'
      }
    ],
    sceneMatches: [
      {
        sentenceIndex: 1,
        relStartSec: 4.0,
        relEndSec: 9.5,
        absStartSec: 4.0,
        absEndSec: 9.5,
        reason: 'Matches opening inspection of rusted bicycle while skipping 0-3.5s intro logo'
      },
      {
        sentenceIndex: 2,
        relStartSec: 16.0,
        relEndSec: 21.3,
        absStartSec: 16.0,
        absEndSec: 21.3,
        reason: 'Matches chain disassembly and cleaning shot boundary'
      },
      {
        sentenceIndex: 3,
        relStartSec: 32.0,
        relEndSec: 37.9,
        absStartSec: 32.0,
        absEndSec: 37.9,
        reason: 'Matches frame sanding and blue repainting transformation'
      },
      {
        sentenceIndex: 4,
        relStartSec: 51.0,
        relEndSec: 56.8,
        absStartSec: 51.0,
        absEndSec: 56.8,
        reason: 'Matches final reveal test ride while excluding 58-62s end credits'
      }
    ],
    voiceoverTimeline,
    audioMix,
    subtitleTimeline,
    outputVideo: '',
    warnings: []
  };

  return { stages, result };
}

export interface OriginalRecapCreditAuthResult {
  ok: boolean;
  status?: number;
  error?: string;
  userId?: string;
  email?: string;
  name?: string;
  requiredCredits?: number;
  currentCredits?: number;
  isFreeTier?: boolean;
  tier?: UserPlanTier;
  freeRemaining?: number;
  suppressTelegram?: boolean;
}

export interface OriginalRecapRouterOptions {
  synthesizeEdgeNeuralMp3?: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer | null>;
  downloadR2VideoToLocal?: (r2ObjectKey: string, destPath: string) => Promise<boolean>;
  resizeExportVideo?: (params: {
    sourceFilePath: string;
    destFilePath: string;
    aspectRatio: ResizeExportAspectRatio;
    fitMode: FramingFitMode;
    outputHD: boolean;
  }) => Promise<{ outW: number; outH: number }>;
  authorizeCreditRun?: (
    req: express.Request,
    params: { durationSec: number; voiceId: string }
  ) => OriginalRecapCreditAuthResult;
  chargeCreditRun?: (params: {
    userId: string;
    email: string;
    name: string;
    durationSec: number;
    voiceId: string;
    isFreeTier?: boolean;
    suppressTelegram?: boolean;
  }) => { deducted: number; remainingCredits: number; freeRemainingAfter?: number };
  workerAdapters?: OriginalRecapWorkerAdapters;
  autoRenderWorkers?: number;
  /**
   * Server-side verified session resolver. When provided, ONLY the authorized admin Gmail
   * (`aungkyawbk96@gmail.com`) is permitted to use & rotate Admin Panel API keys in Pro Director Flow;
   * all other users must supply their own Gemini API key(s).
   */
  resolveAuthenticatedUser?: (req: express.Request) => {
    userId: string;
    email: string;
    name?: string;
  } | null;
}

interface OriginalRecapJobBillingMeta {
  billingMode: 'credit' | 'own_key';
  creditsDeducted?: number;
  remainingCredits?: number;
  isFreeTier?: boolean;
  freeRemainingAfter?: number;
  storageMode?: 'r2_direct' | 'local_stream';
}

type EnrichedJobRecord = OriginalRecapJobRecord & OriginalRecapJobBillingMeta;

export function createOriginalRecapRouter(
  options: OriginalRecapRouterOptions = {}
): express.Router {
  const router = express.Router();
  const directorControllers = new Map<
    string,
    ReturnType<typeof createOriginalRecapWorkerController>
  >();

  const OWN_API_KEY_REQUIRED_MSG =
    'Pro Director Flow အသုံးပြုရန် Settings ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပေးပါ။ (Admin Panel API Key များကို သတ်မှတ်ထားသော Admin Gmail တစ်ခုတည်းသာ အသုံးပြုနိုင်ပါသည်)';

  const resolveAdminPoolAccess = (
    req: express.Request
  ): { allowAdminPool: boolean; authEmail: string | null } => {
    if (!options.resolveAuthenticatedUser) {
      return { allowAdminPool: true, authEmail: null };
    }
    const authUser = options.resolveAuthenticatedUser(req);
    const email = authUser?.email ? String(authUser.email).trim().toLowerCase() : null;
    return {
      allowAdminPool: isProDirectorAdminPoolEmail(email),
      authEmail: email
    };
  };

  // Server-verified check telling the UI whether the signed-in account can use Admin Panel API keys
  router.get('/key-access', (req, res) => {
    const { allowAdminPool } = resolveAdminPoolAccess(req);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      canUseAdminPool: allowAdminPool,
      requiresOwnApiKey: !allowAdminPool
    });
  });

  // Isolated streaming video upload (completely independent of existing upload/R2 routes)
  router.post('/upload-video', async (req, res) => {
    try {
      if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
        fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
      }
      const rawExt = typeof req.query.ext === 'string' ? req.query.ext.replace(/[^a-zA-Z0-9]/g, '') : 'mp4';
      const safeExt = rawExt && rawExt.length <= 6 ? rawExt.toLowerCase() : 'mp4';
      const filename = `orig_src_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${safeExt}`;
      const destPath = path.join(ORIGINAL_RECAP_WORK_DIR, filename);

      const writeStream = fs.createWriteStream(destPath);
      await pipeline(req, writeStream);

      const sizeBytes = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
      if (sizeBytes <= 0) {
        try {
          fs.unlinkSync(destPath);
        } catch {}
        return res.status(400).json({ ok: false, error: 'Uploaded video file is empty.' });
      }

      return res.json({
        ok: true,
        videoId: filename,
        filename,
        sizeBytes
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Source video upload failed.'
      });
    }
  });

  // Isolated optional audio upload (BGM or SFX)
  router.post('/upload-audio', async (req, res) => {
    try {
      if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
        fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
      }
      const kind = req.query.kind === 'sfx' ? 'sfx' : 'bgm';
      const rawExt = typeof req.query.ext === 'string' ? req.query.ext.replace(/[^a-zA-Z0-9]/g, '') : 'mp3';
      const safeExt = rawExt && rawExt.length <= 6 ? rawExt.toLowerCase() : 'mp3';
      const filename = `orig_${kind}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${safeExt}`;
      const destPath = path.join(ORIGINAL_RECAP_WORK_DIR, filename);

      const writeStream = fs.createWriteStream(destPath);
      await pipeline(req, writeStream);

      const sizeBytes = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
      if (sizeBytes <= 0) {
        try {
          fs.unlinkSync(destPath);
        } catch {}
        return res.status(400).json({ ok: false, error: 'Uploaded audio file is empty.' });
      }

      return res.json({
        ok: true,
        audioId: filename,
        filename,
        sizeBytes
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Audio upload failed.'
      });
    }
  });

  // Deterministic sample inspection endpoint (read-only preview of schema & 12-stage output)
  router.get('/demo-sample', (_req, res) => {
    const sample = buildSampleDemoResult();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...sample });
  });

  // Isolated voice preview endpoint supporting all 22 Pro Director voices (Edge Neural + Gemini Studio Pro)
  router.post('/tts-preview', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        voiceId?: string;
        targetLanguage?: string;
        text?: string;
        userGeminiApiKey?: string;
      };
      const voiceId = typeof body.voiceId === 'string' && body.voiceId.trim() ? body.voiceId.trim() : 'male';
      const targetLanguage =
        typeof body.targetLanguage === 'string' && body.targetLanguage.trim()
          ? body.targetLanguage.trim()
          : 'Burmese';
      const text =
        typeof body.text === 'string' && body.text.trim()
          ? body.text.trim().slice(0, 260)
          : targetLanguage.toLowerCase().includes('burmese') || targetLanguage === 'my'
            ? 'မင်္ဂလာပါ၊ ဒါက Pro Director Flow ရဲ့ AI အသံနမူနာ ဖြစ်ပါတယ်။'
            : 'Hello, this is a live voice preview for Pro Director Flow.';

      const { allowAdminPool } = resolveAdminPoolAccess(req);
      const rawHeaderPreviewKey = req.headers['x-user-gemini-api-key'];
      const previewUserKey =
        typeof rawHeaderPreviewKey === 'string' && rawHeaderPreviewKey.trim()
          ? rawHeaderPreviewKey.trim()
          : typeof body.userGeminiApiKey === 'string'
            ? body.userGeminiApiKey.trim()
            : '';
      const voiceSpec = resolveOriginalRecapVoiceSpec(voiceId, targetLanguage);
      if (
        !allowAdminPool &&
        voiceSpec.engine !== 'edge-neural' &&
        parseGeminiApiKeyList(previewUserKey).length === 0
      ) {
        return res.status(403).json({
          ok: false,
          code: 'OWN_API_KEY_REQUIRED',
          error: OWN_API_KEY_REQUIRED_MSG
        });
      }

      const preview = await synthesizeOriginalRecapTtsPreviewBuffer({
        text,
        voiceId,
        targetLanguage,
        userGeminiApiKey: previewUserKey || undefined,
        allowAdminPool,
        synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3
      });

      return res.json({
        ok: true,
        audio_base64: preview.wavBuffer.toString('base64'),
        voice_engine: preview.voiceEngine
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to generate voice preview right now.'
      });
    }
  });

  // Start Pro Director Flow job (supports r2ObjectKey, localUploadId, or videoInput + optional Credit Mode)
  router.post('/run', async (req, res) => {
    const body = (req.body || {}) as Partial<OriginalRecapInput> & {
      r2ObjectKey?: string;
      localUploadId?: string;
      billingMode?: 'credit' | 'own_key';
      sourceDurationSec?: number;
      userGeminiApiKey?: string;
      useWorkers?: boolean;
      workerConfig?: Partial<WorkerConfig>;
      sceneMatchStrategy?: 'sequential' | 'batched';
    };

    const r2ObjectKey = typeof body.r2ObjectKey === 'string' ? body.r2ObjectKey.trim() : '';
    const localUploadId = typeof body.localUploadId === 'string' ? body.localUploadId.trim() : '';
    const directVideoInput = typeof body.videoInput === 'string' ? body.videoInput.trim() : '';
    const resolvedVideoInput = directVideoInput || localUploadId || r2ObjectKey;

    if (!resolvedVideoInput) {
      return res.status(400).json({
        ok: false,
        error: 'videoInput is required. Please upload a source video before running Pro Director Flow.'
      });
    }

    if (body.category === 'Custom Topic' && (!body.customCategory || !body.customCategory.trim())) {
      return res.status(400).json({
        ok: false,
        error: 'customCategory is required when category is "Custom Topic".'
      });
    }

    const billingMode: 'credit' | 'own_key' = body.billingMode === 'credit' ? 'credit' : 'own_key';
    const requestedVoiceId = typeof body.voiceId === 'string' && body.voiceId.trim() ? body.voiceId.trim() : 'Kore';
    const estDurationSec = Math.max(
      10,
      Number(body.sourceDurationSec) || Number(body.targetDurationSec) || 60
    );

    const { allowAdminPool } = resolveAdminPoolAccess(req);

    let creditAuth: OriginalRecapCreditAuthResult | null = null;
    if (options.authorizeCreditRun) {
      creditAuth = options.authorizeCreditRun(req, { durationSec: estDurationSec, voiceId: requestedVoiceId });
      if (!creditAuth.ok) {
        const errorCode =
          creditAuth.status === 429
            ? 'FREE_DAILY_LIMIT_REACHED'
            : creditAuth.isFreeTier || creditAuth.status === 403
              ? 'FREE_DURATION_LIMIT'
              : 'PRO_MAX_REQUIRED';
        return res.status(creditAuth.status || 403).json({
          ok: false,
          code: errorCode,
          requiredCredits: creditAuth.requiredCredits,
          currentCredits: creditAuth.currentCredits,
          error:
            creditAuth.error ||
            'Free Mod ကန့်သတ်ချက် ပြည့်သွားပါပြီ သို့မဟုတ် Plan Upgrade လိုအပ်ပါသည်။'
        });
      }
    }

    const isFreeTier = Boolean(!allowAdminPool && (creditAuth?.isFreeTier || creditAuth?.tier === 'free'));
    if (isFreeTier && estDurationSec > FREE_MAX_DURATION_SEC + 2) {
      return res.status(403).json({
        ok: false,
        code: 'FREE_DURATION_LIMIT',
        maxDurationSec: FREE_MAX_DURATION_SEC,
        error: `Free Mod တွင် ဗီဒီယို ၁ ပုဒ်လျှင် အများဆုံး 2:30 မိနစ် (${FREE_MAX_DURATION_SEC}s) အထိသာ ပြုလုပ်နိုင်ပါသည်။`
      });
    }
    if (isFreeTier && r2ObjectKey && !localUploadId && !directVideoInput) {
      return res.status(403).json({
        ok: false,
        code: 'FREE_R2_DISABLED',
        error: 'Free Mod တွင် Cloudflare R2 အသုံးမပြုဘဲ Server Direct Stream ဖြင့်သာ တင်နိုင်ပါသည်။'
      });
    }

    const effectiveR2Key = isFreeTier ? '' : r2ObjectKey;
    const rawInput: OriginalRecapInput = {
      videoInput: resolvedVideoInput,
      category: body.category || 'Movie / Series',
      customCategory: body.customCategory || '',
      targetLanguage: body.targetLanguage || 'Burmese',
      subtitleLanguage:
        typeof body.subtitleLanguage === 'string' && body.subtitleLanguage.trim()
          ? body.subtitleLanguage.trim()
          : undefined,
      scriptStyle: body.scriptStyle || 'Natural Flow',
      narrationTone: body.narrationTone || 'Natural',
      targetLength: body.targetLength || 'Medium',
      targetDurationSec:
        typeof body.targetDurationSec === 'number' && Number.isFinite(body.targetDurationSec)
          ? body.targetDurationSec
          : undefined,
      minSentences:
        typeof body.minSentences === 'number' && Number.isFinite(body.minSentences)
          ? body.minSentences
          : undefined,
      maxSentences:
        typeof body.maxSentences === 'number' && Number.isFinite(body.maxSentences)
          ? body.maxSentences
          : undefined,
      originalAudioVolume:
        typeof body.originalAudioVolume === 'number' ? body.originalAudioVolume : 0.08,
      backgroundMusicVolume:
        typeof body.backgroundMusicVolume === 'number' ? body.backgroundMusicVolume : 0.14,
      sfxVolume: typeof body.sfxVolume === 'number' ? body.sfxVolume : 0.35,
      voiceId: requestedVoiceId,
      subtitlesEnabled: body.subtitlesEnabled !== false,
      useOriginalAudio: Boolean(body.useOriginalAudio),
      bgmInput: typeof body.bgmInput === 'string' ? body.bgmInput.trim() : undefined,
      sfxInput: typeof body.sfxInput === 'string' ? body.sfxInput.trim() : undefined,
      sfxDelayMs: typeof body.sfxDelayMs === 'number' ? body.sfxDelayMs : 0,
      aiModel: typeof body.aiModel === 'string' && body.aiModel.trim() ? body.aiModel.trim() : 'auto',
      editSettings: body.editSettings && typeof body.editSettings === 'object' ? body.editSettings : undefined,
      seriesContinuity: sanitizeSeriesContinuityContext(body.seriesContinuity)
    };
    const input = sanitizeOriginalRecapInputForTier(rawInput, isFreeTier);
    const voiceId = input.voiceId || 'male';

    const rawHeaderKey = req.headers['x-user-gemini-api-key'];
    const userGeminiApiKey =
      typeof rawHeaderKey === 'string' && rawHeaderKey.trim()
        ? rawHeaderKey.trim()
        : typeof body.userGeminiApiKey === 'string'
          ? body.userGeminiApiKey.trim()
          : '';

    if (!allowAdminPool && parseGeminiApiKeyList(userGeminiApiKey).length === 0) {
      return res.status(403).json({
        ok: false,
        code: 'OWN_API_KEY_REQUIRED',
        error: OWN_API_KEY_REQUIRED_MSG
      });
    }

    const useWorkers = Boolean(body.useWorkers);
    const jobId = `orig_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const job: EnrichedJobRecord = {
      jobId,
      status: 'running',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      stages: ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })),
      logs: [
        `[${new Date().toISOString()}] Started Pro Director Flow (${jobId}) · Mode: ${allowAdminPool ? 'Admin Pool Auto-Rotate' : isFreeTier ? 'Free Mod (2:30m · 5/day)' : billingMode === 'credit' ? 'PAID MODE (Unlimited)' : 'Own Key'}${effectiveR2Key ? ' · Cloudflare R2' : ''}${useWorkers ? ' · Workers Enabled' : ''}${input.seriesContinuity ? ` · Series Part ${input.seriesContinuity.partNumber} Continuity` : ''}`
      ],
      workerProgress: null,
      useWorkers,
      billingMode,
      isFreeTier,
      storageMode: effectiveR2Key ? 'r2_direct' : 'local_stream'
    };
    originalRecapJobs.set(jobId, job);
    persistDirectorJobSnapshot(job);

    const customAdapters =
      effectiveR2Key && options.downloadR2VideoToLocal
        ? {
            resolveVideoPath: async () => {
              if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
                fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
              }
              const r2DestPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_r2_input.mp4`);
              job.logs.push(`[${new Date().toISOString()}] Fetching uploaded video from Cloudflare R2...`);
              const downloaded = await options.downloadR2VideoToLocal!(effectiveR2Key, r2DestPath);
              if (!downloaded || !fs.existsSync(r2DestPath) || fs.statSync(r2DestPath).size <= 0) {
                throw new Error('Failed to fetch source video from Cloudflare R2.');
              }
              return r2DestPath;
            }
          }
        : undefined;

    const finalizeBillingOnSuccess = (result: OriginalRecapResult) => {
      if (
        result.success &&
        (billingMode === 'credit' || isFreeTier) &&
        creditAuth?.ok &&
        creditAuth.userId &&
        creditAuth.email &&
        options.chargeCreditRun
      ) {
        try {
          const chargeRes = options.chargeCreditRun({
            userId: creditAuth.userId,
            email: creditAuth.email,
            name: creditAuth.name || '',
            durationSec: estDurationSec,
            voiceId,
            isFreeTier,
            suppressTelegram: creditAuth.suppressTelegram
          });
          job.creditsDeducted = 0;
          job.remainingCredits = chargeRes.remainingCredits;
          if (typeof chargeRes.freeRemainingAfter === 'number') {
            job.freeRemainingAfter = chargeRes.freeRemainingAfter;
          }
          job.logs.push(
            isFreeTier
              ? `[${new Date().toISOString()}] FREE MOD: completed (remaining today: ${chargeRes.freeRemainingAfter ?? 'updated'})`
              : `[${new Date().toISOString()}] PAID MODE (Unlimited): completed with 0 credit deduction`
          );
        } catch (chargeErr) {
          job.logs.push(
            `[${new Date().toISOString()}] Paid Mode sync note: ${chargeErr instanceof Error ? chargeErr.message : String(chargeErr)}`
          );
        }
      }
    };

    const executeWithWorkers = async () => {
      const controller = createOriginalRecapWorkerController();
      directorControllers.set(jobId, controller);
      let lastSnapshotSaveAt = 0;

      const workerAdaptersForRun: OriginalRecapWorkerAdapters = {
        ...(options.workerAdapters || {}),
        ...(customAdapters || {})
      };

      const sanitizedWorkerOverrides = body.workerConfig
        ? sanitizeWorkerUiOverrides(body.workerConfig)
        : undefined;
      const mergedWorkerConfig: Partial<WorkerConfig> | undefined = body.workerConfig
        ? { ...body.workerConfig, ...sanitizedWorkerOverrides }
        : undefined;
      const effectiveWorkers = resolveWorkerConfig(mergedWorkerConfig, {
        autoRenderWorkers: options.autoRenderWorkers
      });
      if (useWorkers) {
        job.logs.push(
          `[${new Date().toISOString()}] Worker Limits: Observer=${effectiveWorkers.analysisWorkers}, Editor=${effectiveWorkers.sentenceEditorWorkers}, Match=${effectiveWorkers.sceneMatchWorkers}, EdgeTTS=${effectiveWorkers.edgeTtsWorkers}, GeminiTTS=${effectiveWorkers.geminiTtsWorkers}, Render=${effectiveWorkers.renderWorkers}`
        );
      }

      try {
        const wr = await runOriginalRecapWorkers({
          jobId,
          videoInput: input.videoInput,
          category: input.category,
          customCategory: input.customCategory,
          targetLanguage: input.targetLanguage,
          scriptStyle: input.scriptStyle,
          narrationTone: input.narrationTone,
          targetLength: input.targetLength,
          targetDurationSec: input.targetDurationSec,
          minSentences: input.minSentences,
          maxSentences: input.maxSentences,
          voiceConfig: { voiceId: input.voiceId || 'Kore' },
          audioConfig: {
            useOriginalAudio: input.useOriginalAudio,
            originalAudioVolume: input.originalAudioVolume,
            backgroundMusicVolume: input.backgroundMusicVolume,
            sfxVolume: input.sfxVolume,
            bgmInput: input.bgmInput,
            sfxInput: input.sfxInput,
            sfxDelayMs: input.sfxDelayMs
          },
          renderConfig: {
            autoRenderWorkers: options.autoRenderWorkers,
            subtitlesEnabled: input.subtitlesEnabled,
            subtitleLanguage: input.subtitleLanguage,
            editSettings: input.editSettings
          },
          seriesContinuity: input.seriesContinuity,
          workerConfig: mergedWorkerConfig,
          aiModel: input.aiModel,
          userGeminiApiKey,
          allowAdminPool,
          sceneMatchStrategy: body.sceneMatchStrategy,
          synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3,
          adapters: workerAdaptersForRun,
          controller,
          onProgress: (snapshot) => {
            job.workerProgress = snapshot;
            job.updatedAt = Date.now();
            const now = Date.now();
            if (now - lastSnapshotSaveAt >= 800) {
              lastSnapshotSaveAt = now;
              persistDirectorJobSnapshot(job);
            }
          },
          onStagesProgress: (stages, logMessage) => {
            job.stages = stages;
            job.updatedAt = Date.now();
            if (logMessage) {
              job.logs.push(logMessage);
            }
            persistDirectorJobSnapshot(job);
          }
        });

        job.workerStats = wr.workerStats;
        job.workerProgress = controller.getProgress() || job.workerProgress;
        const result: OriginalRecapResult = {
          success: wr.success,
          title: wr.title || 'Pro Director Recap',
          masterSummary: wr.masterSummary,
          sentences: wr.sentences,
          sceneMatches: wr.sceneMatches,
          voiceoverTimeline: wr.voiceoverTimeline,
          audioMix:
            wr.audioMix ||
            buildAudioMixFilterGraph({
              useOriginalAudio: Boolean(input.useOriginalAudio),
              hasSourceAudio: true,
              originalAudioVolume: input.originalAudioVolume,
              hasBgm: Boolean(input.bgmInput),
              backgroundMusicVolume: input.backgroundMusicVolume,
              hasSfx: Boolean(input.sfxInput),
              sfxVolume: input.sfxVolume,
              sfxDelayMs: input.sfxDelayMs
            }),
          subtitleTimeline: wr.subtitleTimeline || [],
          outputVideo: wr.outputVideo,
          warnings: wr.warnings,
          error: wr.errors.length > 0 ? wr.errors[wr.errors.length - 1] : undefined
        };
        job.result = result;
        job.status = controller.isCancelled()
          ? 'cancelled'
          : result.success
            ? 'completed'
            : 'failed';
        job.error = result.error;
        if (result.outputVideo) {
          job.outputVideoUrl = `/api/original-recap/video/${encodeURIComponent(path.basename(result.outputVideo))}`;
        }
        finalizeBillingOnSuccess(result);
        job.updatedAt = Date.now();
        persistDirectorJobSnapshot(job);
        return result;
      } finally {
        directorControllers.delete(jobId);
      }
    };

    // Optional synchronous execution mode
    if (req.query.sync === '1' || req.query.sync === 'true') {
      const result = useWorkers
        ? await executeWithWorkers()
        : await generateOriginalRecap(input, {
            jobId,
            userGeminiApiKey,
            allowAdminPool,
            synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3,
            adapters: customAdapters,
            onProgress: (stages, logMessage) => {
              job.stages = stages;
              job.updatedAt = Date.now();
              if (logMessage) job.logs.push(logMessage);
            }
          });
      if (!useWorkers) {
        job.result = result;
        job.status = result.success ? 'completed' : 'failed';
        job.error = result.error;
        if (result.outputVideo) {
          job.outputVideoUrl = `/api/original-recap/video/${encodeURIComponent(path.basename(result.outputVideo))}`;
        }
        finalizeBillingOnSuccess(result);
        job.updatedAt = Date.now();
      }
      return res.status(result.success ? 200 : 422).json({
        ok: result.success,
        jobId,
        status: job.status,
        stages: job.stages,
        workerProgress: job.workerProgress,
        workerStats: job.workerStats,
        outputVideoUrl: job.outputVideoUrl,
        creditsDeducted: job.creditsDeducted,
        remainingCredits: job.remainingCredits,
        storageMode: job.storageMode,
        result
      });
    }

    // Default asynchronous background execution so browser polling never times out
    if (useWorkers) {
      void executeWithWorkers().catch((err) => {
        job.status = directorControllers.get(jobId)?.isCancelled() ? 'cancelled' : 'failed';
        job.error = err instanceof Error ? err.message : String(err);
        job.updatedAt = Date.now();
        persistDirectorJobSnapshot(job);
      });
    } else {
      void generateOriginalRecap(input, {
        jobId,
        userGeminiApiKey,
        allowAdminPool,
        synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3,
        adapters: customAdapters,
        onProgress: (stages, logMessage) => {
          job.stages = stages;
          job.updatedAt = Date.now();
          if (logMessage) {
            job.logs.push(logMessage);
          }
          persistDirectorJobSnapshot(job);
        }
      })
        .then((result) => {
          job.result = result;
          job.status = result.success ? 'completed' : 'failed';
          job.error = result.error;
          if (result.outputVideo) {
            job.outputVideoUrl = `/api/original-recap/video/${encodeURIComponent(path.basename(result.outputVideo))}`;
          }
          finalizeBillingOnSuccess(result);
          job.updatedAt = Date.now();
          persistDirectorJobSnapshot(job);
        })
        .catch((err) => {
          job.status = 'failed';
          job.error = err instanceof Error ? err.message : String(err);
          job.updatedAt = Date.now();
          persistDirectorJobSnapshot(job);
        });
    }

    return res.status(202).json({
      ok: true,
      jobId,
      status: job.status,
      stages: job.stages,
      storageMode: job.storageMode,
      useWorkers
    });
  });

  // Poll job status
  router.get('/status/:jobId', (req, res) => {
    let job = originalRecapJobs.get(req.params.jobId) as EnrichedJobRecord | undefined;
    if (!job) {
      const diskJob = loadDirectorJobSnapshot(req.params.jobId);
      if (diskJob) {
        if (diskJob.status === 'running' || diskJob.status === 'paused') {
          diskJob.status = 'failed';
          diskJob.error = 'Server restarted while processing. Please start again.';
          persistDirectorJobSnapshot(diskJob);
        }
        originalRecapJobs.set(diskJob.jobId, diskJob);
        job = diskJob;
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Pro Director job not found.' });
    }
    const activeController = directorControllers.get(job.jobId);
    const liveStatus = activeController
      ? activeController.isCancelled()
        ? 'cancelled'
        : activeController.isPaused() && job.status === 'running'
          ? 'paused'
          : job.status
      : job.status;
    const liveWorkerProgress = activeController?.getProgress() || job.workerProgress || null;
    return res.json({
      ok: true,
      jobId: job.jobId,
      status: liveStatus,
      stages: job.stages,
      workerProgress: liveWorkerProgress,
      workerStats: job.workerStats,
      useWorkers: job.useWorkers,
      logs: job.logs,
      outputVideoUrl: job.outputVideoUrl,
      creditsDeducted: job.creditsDeducted,
      remainingCredits: job.remainingCredits,
      isFreeTier: job.isFreeTier,
      freeRemainingAfter: job.freeRemainingAfter,
      storageMode: job.storageMode,
      result: job.result,
      error: job.error
    });
  });

  // Pause / Resume / Cancel controls for Pro Director Flow jobs
  router.post('/pause/:jobId', (req, res) => {
    const job = originalRecapJobs.get(req.params.jobId) as EnrichedJobRecord | undefined;
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Pro Director job not found.' });
    }
    const ctrl = directorControllers.get(job.jobId);
    ctrl?.pause();
    if (job.status === 'running') {
      job.status = 'paused';
      job.updatedAt = Date.now();
      persistDirectorJobSnapshot(job);
    }
    return res.json({ ok: true, jobId: job.jobId, status: job.status });
  });

  router.post('/resume/:jobId', (req, res) => {
    const job = originalRecapJobs.get(req.params.jobId) as EnrichedJobRecord | undefined;
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Pro Director job not found.' });
    }
    const ctrl = directorControllers.get(job.jobId);
    ctrl?.resume();
    if (job.status === 'paused') {
      job.status = 'running';
      job.updatedAt = Date.now();
      persistDirectorJobSnapshot(job);
    }
    return res.json({ ok: true, jobId: job.jobId, status: job.status });
  });

  router.post('/cancel/:jobId', (req, res) => {
    const job = originalRecapJobs.get(req.params.jobId) as EnrichedJobRecord | undefined;
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Pro Director job not found.' });
    }
    const ctrl = directorControllers.get(job.jobId);
    ctrl?.cancel();
    if (job.status === 'running' || job.status === 'paused') {
      job.status = 'cancelled';
      job.updatedAt = Date.now();
      persistDirectorJobSnapshot(job);
    }
    return res.json({ ok: true, jobId: job.jobId, status: job.status });
  });

  // Serve rendered Original Recap MP4 files with HTTP 206 Range seeking
  router.get('/video/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    if (!safeName.startsWith('orig_') || !safeName.endsWith('.mp4')) {
      return res.status(400).json({ ok: false, error: 'Invalid Original Recap video filename.' });
    }
    const filePath = path.join(ORIGINAL_RECAP_WORK_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ ok: false, error: 'Original Recap video not found.' });
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const isDownload = req.query.dl === '1' || req.query.dl === 'true';
    const rawReqName = typeof req.query.name === 'string' ? req.query.name : '';
    const downloadName = rawReqName
      ? sanitizeMp4DownloadName(rawReqName, safeName.replace(/\.mp4$/i, ''))
      : safeName;

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader(
      'Content-Disposition',
      isDownload ? `attachment; filename="${downloadName}"` : `inline; filename="${safeName}"`
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', isDownload ? 'no-store' : 'private, max-age=3600');

    const range = req.headers.range;
    if (range && fileSize > 0) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(fileSize - 1, parseInt(match[2], 10)) : fileSize - 1;
        if (start >= 0 && start < fileSize && start <= end) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.setHeader('Content-Length', String(fileSize));
    fs.createReadStream(filePath).pipe(res);
  });

  interface ResizeExportJobRecord {
    resizeJobId: string;
    status: 'running' | 'completed' | 'failed';
    createdAt: number;
    updatedAt: number;
    outputVideoUrl?: string;
    outW?: number;
    outH?: number;
    aspectRatio: ResizeExportAspectRatio;
    fitMode: FramingFitMode;
    outputHD: boolean;
    cached?: boolean;
    error?: string;
  }

  const resizeExportJobs = new Map<string, ResizeExportJobRecord>();

  const getResizeJobPath = (resizeJobId: string): string => {
    const safeId = String(resizeJobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(ORIGINAL_RECAP_WORK_DIR, `${safeId}.resize.json`);
  };

  const persistResizeJobSnapshot = (rec: ResizeExportJobRecord): void => {
    try {
      if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
        fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
      }
      const target = getResizeJobPath(rec.resizeJobId);
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(rec), 'utf8');
      fs.renameSync(tmp, target);
    } catch {
      // Non-fatal
    }
  };

  const loadResizeJobSnapshot = (resizeJobId: string): ResizeExportJobRecord | undefined => {
    try {
      const safeId = String(resizeJobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!safeId) return undefined;
      const target = getResizeJobPath(safeId);
      if (!fs.existsSync(target)) return undefined;
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as ResizeExportJobRecord;
      return parsed && parsed.resizeJobId ? parsed : undefined;
    } catch {
      return undefined;
    }
  };

  const runResizeFfmpegAtomic = async (params: {
    sourceFilePath: string;
    destFilePath: string;
    filterComplex: string;
    outputLabel: string;
  }): Promise<void> => {
    const tmpDestPath = `${params.destFilePath}.${crypto.randomBytes(3).toString('hex')}.part.mp4`;
    const resizeSpeed = resolveFfmpegRenderSpeedProfile({
      mode: 'resize_export',
      cpuCount: os.cpus().length
    });
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-threads',
          String(resizeSpeed.threads),
          '-filter_complex_threads',
          String(resizeSpeed.filterThreads),
          '-i',
          params.sourceFilePath,
          '-filter_complex',
          params.filterComplex,
          '-map',
          params.outputLabel,
          '-map',
          '0:a?',
          '-c:v',
          'libx264',
          '-preset',
          resizeSpeed.preset,
          '-crf',
          resizeSpeed.crf,
          '-maxrate',
          resizeSpeed.maxrate,
          '-bufsize',
          resizeSpeed.bufsize,
          '-pix_fmt',
          'yuv420p',
          '-threads',
          String(resizeSpeed.threads),
          '-max_muxing_queue_size',
          '1024',
          '-c:a',
          'copy',
          '-movflags',
          '+faststart',
          tmpDestPath
        ],
        { timeout: 240_000, maxBuffer: 16 * 1024 * 1024 }
      );
      if (!fs.existsSync(tmpDestPath) || fs.statSync(tmpDestPath).size <= 0) {
        throw new Error('Resized video export produced empty file.');
      }
      fs.renameSync(tmpDestPath, params.destFilePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpDestPath)) fs.unlinkSync(tmpDestPath);
      } catch {}
      throw err;
    }
  };

  // Poll async resize export job status (survives browser reloads & prevents HTTP timeouts)
  router.get('/export-size-status/:resizeJobId', (req, res) => {
    const id = String(req.params.resizeJobId || '').trim();
    let rec = resizeExportJobs.get(id);
    if (!rec) {
      const disk = loadResizeJobSnapshot(id);
      if (disk) {
        if (disk.status === 'running') {
          disk.status = 'failed';
          disk.error = 'Server restarted while resizing video. Please tap Apply Size again.';
          persistResizeJobSnapshot(disk);
        }
        resizeExportJobs.set(disk.resizeJobId, disk);
        rec = disk;
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    if (!rec) {
      return res.status(404).json({ ok: false, error: 'Resize job not found.' });
    }
    return res.json({
      ok: true,
      resizeJobId: rec.resizeJobId,
      status: rec.status,
      outputVideoUrl: rec.outputVideoUrl,
      outW: rec.outW,
      outH: rec.outH,
      aspectRatio: rec.aspectRatio,
      fitMode: rec.fitMode,
      outputHD: rec.outputHD,
      cached: rec.cached,
      error: rec.error
    });
  });

  // Post-recap custom Aspect Ratio / Size re-export (fast OOM-safe FFmpeg re-frame, no AI/TTS re-run)
  router.post('/export-size', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        filename?: string;
        aspectRatio?: string;
        fitMode?: string;
        outputHD?: boolean;
        asyncMode?: boolean;
      };

      const rawRatio = String(body.aspectRatio || 'original').trim() as ResizeExportAspectRatio;
      if (!VALID_EXPORT_ASPECT_RATIOS.has(rawRatio)) {
        return res.status(400).json({ ok: false, error: 'Unsupported aspect ratio.' });
      }
      const fitMode: FramingFitMode = body.fitMode === 'crop' ? 'crop' : 'pad';
      const outputHD = Boolean(body.outputHD);
      const asyncMode = Boolean(body.asyncMode);

      const rawFilename = String(body.filename || '').trim();
      const baseName = path.basename(rawFilename);
      // Strict filename allowlist prevents path traversal & restricts to Pro Director outputs
      if (
        !rawFilename ||
        baseName !== rawFilename ||
        !/^orig_[a-zA-Z0-9_-]+\.mp4$/.test(baseName)
      ) {
        return res.status(400).json({ ok: false, error: 'Invalid video filename.' });
      }

      // Always re-export from the original finished recap MP4 (strip any previous _size_... suffix)
      const masterBaseName = baseName.replace(/_size_[a-zA-Z0-9_]+\.mp4$/, '.mp4');
      const sourceFilePath = fs.existsSync(path.join(ORIGINAL_RECAP_WORK_DIR, masterBaseName))
        ? path.join(ORIGINAL_RECAP_WORK_DIR, masterBaseName)
        : path.join(ORIGINAL_RECAP_WORK_DIR, baseName);

      if (!fs.existsSync(sourceFilePath)) {
        return res.status(404).json({ ok: false, error: 'Rendered recap video not found.' });
      }

      // Fast path: requesting original size without HD upscale returns the master finished recap immediately
      if (rawRatio === 'original' && !outputHD) {
        const masterFile = path.basename(sourceFilePath);
        return res.json({
          ok: true,
          status: 'completed',
          outputVideoUrl: `/api/original-recap/video/${encodeURIComponent(masterFile)}`,
          aspectRatio: rawRatio,
          fitMode,
          outputHD,
          cached: true
        });
      }

      // Probe source dimensions safely via ffprobe (no shell interpolation)
      let srcW = 1280;
      let srcH = 720;
      if (!options.resizeExportVideo) {
        const { stdout } = await execFileAsync(
          'ffprobe',
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-show_entries',
            'stream=width,height',
            '-of',
            'json',
            sourceFilePath
          ],
          { timeout: 15_000, maxBuffer: 1024 * 1024 }
        );
        const parsed = JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number }> };
        srcW = Number(parsed?.streams?.[0]?.width) || 1280;
        srcH = Number(parsed?.streams?.[0]?.height) || 720;
      }

      const plan = buildOriginalRecapResizeExportPlan({
        srcW,
        srcH,
        aspectRatio: rawRatio,
        fitMode,
        outputHD
      });

      const stem = path.basename(sourceFilePath, '.mp4');
      const destFileName = `${stem}_size_${plan.tag}.mp4`;
      const destFilePath = path.join(ORIGINAL_RECAP_WORK_DIR, destFileName);
      const outputVideoUrl = `/api/original-recap/video/${encodeURIComponent(destFileName)}`;

      // Reuse already-converted export if present on disk
      if (fs.existsSync(destFilePath) && fs.statSync(destFilePath).size > 1024) {
        return res.json({
          ok: true,
          status: 'completed',
          outputVideoUrl,
          outW: plan.outW,
          outH: plan.outH,
          aspectRatio: plan.aspectRatio,
          fitMode: plan.fitMode,
          outputHD: plan.outputHD,
          cached: true
        });
      }

      // Non-blocking async mode: immediately return a resizeJobId so mobile browsers & proxies never time out
      if (asyncMode) {
        const resizeJobId = `resize_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const jobRec: ResizeExportJobRecord = {
          resizeJobId,
          status: 'running',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          outW: plan.outW,
          outH: plan.outH,
          aspectRatio: plan.aspectRatio,
          fitMode: plan.fitMode,
          outputHD: plan.outputHD,
          cached: false
        };
        resizeExportJobs.set(resizeJobId, jobRec);
        persistResizeJobSnapshot(jobRec);

        void (async () => {
          try {
            if (options.resizeExportVideo) {
              const customOut = await options.resizeExportVideo({
                sourceFilePath,
                destFilePath,
                aspectRatio: plan.aspectRatio,
                fitMode: plan.fitMode,
                outputHD: plan.outputHD
              });
              jobRec.outW = customOut.outW;
              jobRec.outH = customOut.outH;
            } else {
              await runResizeFfmpegAtomic({
                sourceFilePath,
                destFilePath,
                filterComplex: plan.filterComplex,
                outputLabel: plan.outputLabel
              });
            }
            jobRec.status = 'completed';
            jobRec.outputVideoUrl = outputVideoUrl;
            jobRec.updatedAt = Date.now();
            persistResizeJobSnapshot(jobRec);
          } catch (err) {
            jobRec.status = 'failed';
            jobRec.error =
              err instanceof Error ? err.message : 'Failed to resize video for export.';
            jobRec.updatedAt = Date.now();
            persistResizeJobSnapshot(jobRec);
          }
        })();

        return res.status(202).json({
          ok: true,
          async: true,
          resizeJobId,
          status: 'running',
          outW: plan.outW,
          outH: plan.outH,
          aspectRatio: plan.aspectRatio,
          fitMode: plan.fitMode,
          outputHD: plan.outputHD
        });
      }

      if (options.resizeExportVideo) {
        const customOut = await options.resizeExportVideo({
          sourceFilePath,
          destFilePath,
          aspectRatio: plan.aspectRatio,
          fitMode: plan.fitMode,
          outputHD: plan.outputHD
        });
        return res.json({
          ok: true,
          status: 'completed',
          outputVideoUrl,
          outW: customOut.outW,
          outH: customOut.outH,
          aspectRatio: plan.aspectRatio,
          fitMode: plan.fitMode,
          outputHD: plan.outputHD,
          cached: false
        });
      }

      await runResizeFfmpegAtomic({
        sourceFilePath,
        destFilePath,
        filterComplex: plan.filterComplex,
        outputLabel: plan.outputLabel
      });

      return res.json({
        ok: true,
        status: 'completed',
        outputVideoUrl,
        outW: plan.outW,
        outH: plan.outH,
        aspectRatio: plan.aspectRatio,
        fitMode: plan.fitMode,
        outputHD: plan.outputHD,
        cached: false
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to resize video for export.'
      });
    }
  });

  // ============================================================================
  // ISOLATED WORKER SYSTEM ENDPOINTS (/api/original-recap/workers/*)
  // ============================================================================
  interface OriginalRecapWorkerJobRecord {
    jobId: string;
    status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
    createdAt: number;
    updatedAt: number;
    stages: FlowStageStatus[];
    workerProgress: WorkerProgressSnapshot | null;
    logs: string[];
    outputVideoUrl?: string;
    result?: RunOriginalRecapWorkersResult;
    error?: string;
    controller: ReturnType<typeof createOriginalRecapWorkerController>;
  }

  const workerJobs = new Map<string, OriginalRecapWorkerJobRecord>();

  router.post('/workers/run', (req, res) => {
    const body = (req.body || {}) as {
      videoInput?: string;
      localUploadId?: string;
      r2ObjectKey?: string;
      analysisWindows?: WorkerAnalysisWindowInput[];
      category?: OriginalRecapInput['category'];
      customCategory?: string;
      targetLanguage?: string;
      scriptStyle?: OriginalRecapInput['scriptStyle'];
      narrationTone?: OriginalRecapInput['narrationTone'];
      targetLength?: OriginalRecapInput['targetLength'];
      targetDurationSec?: number;
      minSentences?: number;
      maxSentences?: number;
      voiceConfig?: WorkerVoiceConfig;
      voiceId?: string;
      audioConfig?: WorkerAudioConfig;
      renderConfig?: WorkerRenderConfig;
      seriesContinuity?: SeriesContinuityContext;
      workerConfig?: Partial<WorkerConfig>;
      aiModel?: string;
      userGeminiApiKey?: string;
      sceneMatchStrategy?: 'sequential' | 'batched';
    };

    const resolvedVideoInput =
      (typeof body.videoInput === 'string' ? body.videoInput.trim() : '') ||
      (typeof body.localUploadId === 'string' ? body.localUploadId.trim() : '') ||
      (typeof body.r2ObjectKey === 'string' ? body.r2ObjectKey.trim() : '');

    if (!resolvedVideoInput) {
      return res.status(400).json({
        ok: false,
        error: 'videoInput is required to run Original Recap workers.'
      });
    }

    const { allowAdminPool } = resolveAdminPoolAccess(req);
    const rawHeaderKey = req.headers['x-user-gemini-api-key'];
    const userGeminiApiKey =
      typeof rawHeaderKey === 'string' && rawHeaderKey.trim()
        ? rawHeaderKey.trim()
        : typeof body.userGeminiApiKey === 'string'
          ? body.userGeminiApiKey.trim()
          : '';

    if (!allowAdminPool && parseGeminiApiKeyList(userGeminiApiKey).length === 0) {
      return res.status(403).json({
        ok: false,
        code: 'OWN_API_KEY_REQUIRED',
        error: OWN_API_KEY_REQUIRED_MSG
      });
    }

    const jobId = `orig_wk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const controller = createOriginalRecapWorkerController();

    const job: OriginalRecapWorkerJobRecord = {
      jobId,
      status: 'running',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      stages: ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })),
      workerProgress: null,
      logs: [`[${new Date().toISOString()}] Started Isolated Worker Pipeline (${jobId})`],
      controller
    };
    workerJobs.set(jobId, job);

    const r2Key = typeof body.r2ObjectKey === 'string' ? body.r2ObjectKey.trim() : '';
    const workerAdapters: OriginalRecapWorkerAdapters = {
      ...(options.workerAdapters || {}),
      ...(r2Key && options.downloadR2VideoToLocal && !options.workerAdapters?.resolveVideoPath
        ? {
            resolveVideoPath: async () => {
              if (!fs.existsSync(ORIGINAL_RECAP_WORK_DIR)) {
                fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
              }
              const r2DestPath = path.join(ORIGINAL_RECAP_WORK_DIR, `${jobId}_r2_input.mp4`);
              const ok = await options.downloadR2VideoToLocal!(r2Key, r2DestPath);
              if (!ok || !fs.existsSync(r2DestPath) || fs.statSync(r2DestPath).size <= 0) {
                throw new Error('Failed to fetch source video from Cloudflare R2.');
              }
              return r2DestPath;
            }
          }
        : {})
    };

    void runOriginalRecapWorkers({
      jobId,
      videoInput: resolvedVideoInput,
      analysisWindows: body.analysisWindows,
      category: body.category || 'Movie / Series',
      customCategory: body.customCategory,
      targetLanguage: body.targetLanguage || 'Burmese',
      scriptStyle: body.scriptStyle || 'Natural Flow',
      narrationTone: body.narrationTone || 'Natural',
      targetLength: body.targetLength || 'Medium',
      targetDurationSec: body.targetDurationSec,
      minSentences: body.minSentences,
      maxSentences: body.maxSentences,
      voiceConfig: body.voiceConfig || { voiceId: body.voiceId || 'Kore' },
      audioConfig: body.audioConfig,
      renderConfig: {
        ...(body.renderConfig || {}),
        autoRenderWorkers: body.renderConfig?.autoRenderWorkers ?? options.autoRenderWorkers
      },
      seriesContinuity: sanitizeSeriesContinuityContext(body.seriesContinuity),
      workerConfig: body.workerConfig,
      aiModel: body.aiModel || 'auto',
      userGeminiApiKey,
      allowAdminPool,
      sceneMatchStrategy: body.sceneMatchStrategy,
      synthesizeEdgeNeuralMp3: options.synthesizeEdgeNeuralMp3,
      adapters: workerAdapters,
      controller,
      onProgress: (snapshot) => {
        job.workerProgress = snapshot;
        job.updatedAt = Date.now();
      },
      onStagesProgress: (stages, logMessage) => {
        job.stages = stages;
        job.updatedAt = Date.now();
        if (logMessage) job.logs.push(logMessage);
      }
    })
      .then((result) => {
        job.result = result;
        job.updatedAt = Date.now();
        if (controller.isCancelled()) {
          job.status = 'cancelled';
        } else {
          job.status = result.success ? 'completed' : 'failed';
        }
        if (result.outputVideo) {
          job.outputVideoUrl = `/api/original-recap/video/${encodeURIComponent(path.basename(result.outputVideo))}`;
        }
        if (!result.success && result.errors.length > 0) {
          job.error = result.errors[result.errors.length - 1];
        }
      })
      .catch((err) => {
        job.status = controller.isCancelled() ? 'cancelled' : 'failed';
        job.error = err instanceof Error ? err.message : String(err);
        job.updatedAt = Date.now();
      });

    return res.status(202).json({
      ok: true,
      jobId,
      status: job.status,
      stages: job.stages
    });
  });

  router.get('/workers/status/:jobId', (req, res) => {
    const job = workerJobs.get(req.params.jobId);
    res.setHeader('Cache-Control', 'no-store');
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Worker job not found.' });
    }
    return res.json({
      ok: true,
      jobId: job.jobId,
      status: job.controller.isCancelled()
        ? 'cancelled'
        : job.controller.isPaused() && job.status === 'running'
          ? 'paused'
          : job.status,
      stages: job.stages,
      workerProgress: job.controller.getProgress() || job.workerProgress,
      logs: job.logs,
      outputVideoUrl: job.outputVideoUrl,
      result: job.result,
      error: job.error
    });
  });

  router.post('/workers/:jobId/pause', (req, res) => {
    const job = workerJobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Worker job not found.' });
    }
    job.controller.pause();
    if (job.status === 'running') job.status = 'paused';
    job.updatedAt = Date.now();
    return res.json({ ok: true, jobId: job.jobId, status: job.status });
  });

  router.post('/workers/:jobId/resume', (req, res) => {
    const job = workerJobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Worker job not found.' });
    }
    job.controller.resume();
    if (job.status === 'paused') job.status = 'running';
    job.updatedAt = Date.now();
    return res.json({ ok: true, jobId: job.jobId, status: job.status });
  });

  router.post('/workers/:jobId/cancel', (req, res) => {
    const job = workerJobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Worker job not found.' });
    }
    job.controller.cancel();
    job.status = 'cancelled';
    job.updatedAt = Date.now();
    return res.json({ ok: true, jobId: job.jobId, status: job.status });
  });

  return router;
}
