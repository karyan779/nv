/**
 * Isolated Express Router for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Mounted at `/api/dub-video-recap`. Zero modifications to any existing routes.
 * Security:
 * - Resolves authenticated user on every route and strictly scopes keys & jobs to that user
 * - Raw API keys are encrypted at rest and NEVER returned in responses or logged
 * - All filesystem paths are confined strictly inside the job work root with `path.sep` check
 * - Never calls Groq (uses AssemblyAI for transcription + Gemini for scripts/review/repair)
 */

import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  DEFAULT_DUB_EDIT_SETTINGS,
  DEFAULT_DUB_VOICE_CONFIG,
  DUB_PROMPT_VERSIONS,
  DUB_VIDEO_RECAP_DISPLAY_NAME,
  DUB_VIDEO_RECAP_FEATURE_ID,
  sanitizeDubEditSettingsForTier,
  type DubAiModelMode,
  type DubEditSettings,
  type DubExecutionMode,
  type DubScriptSegment,
  type DubScriptStyle,
  type DubTranscriptSegment,
  type DubVideoRecapJobRecord,
  type DubVoiceConfig
} from './types';
import {
  buildDirectVideoScriptPrompt,
  buildRepairScriptPrompt,
  buildRetellRecapPrompt,
  buildScriptReviewPrompt,
  buildShortenLinePrompt,
  buildTranslateDubPrompt
} from './prompts';
import {
  buildTranscriptBatches,
  generateSrtFromScript,
  generateVttFromScript,
  mergeScriptPreservingLocked,
  planLongVideoParts,
  salvageUnrepairedScriptLines,
  validateDubScriptJsonResponse
} from './validation';
import { parseSrtToDubScriptSegments } from './srtPromptStudio';
import {
  defaultDubKeyStore,
  DubSecureKeyStore,
  MAX_GEMINI_POOL_KEYS
} from './secureKeyStore';
import {
  AssemblyAiProviderError,
  DEFAULT_ASSEMBLYAI_MODEL,
  testAssemblyAiKey,
  transcribeAudioWithAssemblyAi
} from './assemblyAiProvider';
import {
  ensureGeminiUploadedVideoFile,
  executeDubGeminiCall,
  getConfiguredDubGeminiModels,
  getDefaultDubGeminiModelId,
  verifySingleGeminiKey
} from './geminiScriptProvider';
import {
  createUnifiedDubTtsProvider,
  generateAndAlignVoiceTimeline,
  resolveDubVoiceOption
} from './ttsAndAligner';
import {
  FREE_DAILY_VIDEO_LIMIT,
  FREE_MAX_DURATION_SEC,
  PRO_DUB_VIDEO_MAX_MINUTES,
  PRO_DUB_VIDEO_MAX_MS,
  VOICE_OPTIONS,
  formatVoiceLineProgressLabel,
  isVoiceAllowedInMode,
  type UserPlanTier,
  type VoiceGender
} from '../utils/recapEngine.ts';
import {
  extractAudioTrackForAssemblyAi,
  inspectSourceMedia,
  renderDubVideoProject
} from './mediaRenderer';
import { defaultDubJobStore, DubVideoRecapJobStore } from './jobStore';

export interface DubUserAccess {
  tier: UserPlanTier;
  isAdmin: boolean;
  maxGeminiKeys: number;
}

export interface DubVideoRecapRouterDeps {
  resolveAuthenticatedUser: (
    req: Request
  ) => { userId: string; email: string; name: string } | null;
  resolveUserAccess?: (req: Request) => DubUserAccess;
  synthesizeEdgeNeuralMp3: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer>;
  synthesizeGeminiProVoiceWav?: (params: {
    text: string;
    geminiVoiceName: string;
    userApiKey?: string;
    userApiKeys?: string[];
    allowAdminPool?: boolean;
  }) => Promise<Buffer | null>;
  downloadR2VideoToLocal: (r2ObjectKey: string, destPath: string) => Promise<boolean>;
  uploadLocalVideoToR2?: (
    localPath: string,
    filenameHint: string,
    downloadFilename?: string
  ) => Promise<{ objectKey: string; publicUrl?: string; signedGetUrl: string } | null>;
  signR2VideoDownloadUrl?: (
    objectKey: string,
    downloadFilename?: string
  ) => Promise<string | null>;
  getR2Status?: () => { configured: boolean; mode: 'r2_direct' | 'local_stream' };
  getFreeUsage?: (userId: string) => { freeUsedToday: number; freeRemaining: number; freeLimit: number };
  recordFreeUsage?: (userId: string) => { freeUsedToday: number; freeRemaining: number; freeLimit: number };
  jobsTempDir: string;
  keyStore?: DubSecureKeyStore;
  jobStore?: DubVideoRecapJobStore;
}

function getEffectiveUserId(
  req: Request,
  resolveAuthenticatedUser: DubVideoRecapRouterDeps['resolveAuthenticatedUser']
): string | null {
  const auth = resolveAuthenticatedUser(req);
  if (auth?.userId) return auth.userId;
  return null;
}

function sanitizeFilename(raw: string, ext: string): string {
  const base = String(raw || 'dub_video_recap')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 80);
  return `${base || 'dub_video_recap'}${ext}`;
}

function streamFileWithRangeSupport(
  req: Request,
  res: Response,
  filePath: string,
  contentType: string,
  downloadName?: string
): void {
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ ok: false, error: 'Media file not found' });
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');
  if (downloadName) {
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
  }

  const range = req.headers.range;
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(total - 1, parseInt(match[2], 10)) : total - 1;
      if (start >= total || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.setHeader('Content-Length', String(total));
  fs.createReadStream(filePath).pipe(res);
}

const DUB_MEDIA_HMAC_SECRET = crypto
  .createHash('sha256')
  .update(
    String(
      process.env.DUB_MEDIA_TOKEN_SECRET ||
        process.env.SESSION_SECRET ||
        process.env.GEMINI_API_KEY ||
        'ttak_dub_video_recap_media_v1'
    )
  )
  .digest();

const DUB_MEDIA_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function signDubMediaToken(jobId: string, userId: string): string {
  const exp = Date.now() + DUB_MEDIA_TOKEN_TTL_MS;
  const payload = `${jobId}|${userId}|${exp}`;
  const sig = crypto
    .createHmac('sha256', DUB_MEDIA_HMAC_SECRET)
    .update(payload)
    .digest('base64url');
  return `${exp}.${sig}`;
}

function verifyDubMediaToken(token: string, jobId: string, userId: string): boolean {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 2) return false;
    const exp = Number(parts[0]);
    if (!Number.isFinite(exp) || exp < Date.now()) return false;
    const payload = `${jobId}|${userId}|${exp}`;
    const expected = crypto
      .createHmac('sha256', DUB_MEDIA_HMAC_SECRET)
      .update(payload)
      .digest('base64url');
    const a = Buffer.from(parts[1]);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Strips raw filesystem paths from public job payloads while preserving safe API stream URLs
 * with HMAC-scoped media tokens so HTML5 <video>/<audio> elements play cleanly in iframes.
 */
export function resolveDubJobStorageMode(
  job: Pick<DubVideoRecapJobRecord, 'r2ObjectKey' | 'r2OutputKey' | 'r2OutputUrl'>
): 'r2_direct' | 'local_stream' {
  return job.r2OutputUrl || job.r2OutputKey || job.r2ObjectKey ? 'r2_direct' : 'local_stream';
}

export function toPublicJobSnapshot(job: DubVideoRecapJobRecord) {
  const base = `/api/dub-video-recap/jobs/${encodeURIComponent(job.jobId)}`;
  const mt = encodeURIComponent(signDubMediaToken(job.jobId, job.userId));
  const hasRenderedOutput = Boolean(job.outputMp4Path || job.r2OutputKey || job.r2OutputUrl);
  return {
    ...job,
    sourceVideoPath: job.sourceVideoPath ? 'stored' : '',
    extractedAudioPath: job.extractedAudioPath ? 'stored' : undefined,
    masterNarrationPath: job.masterNarrationPath ? 'stored' : undefined,
    outputMp4Path: job.outputMp4Path ? 'stored' : undefined,
    outputSrtPath: job.outputSrtPath ? 'stored' : undefined,
    outputVttPath: job.outputVttPath ? 'stored' : undefined,
    r2OutputKey: job.r2OutputKey,
    r2OutputUrl: job.r2OutputUrl,
    storageMode: resolveDubJobStorageMode(job),
    sourceVideoStreamUrl: job.sourceVideoPath ? `${base}/export/source?mt=${mt}` : undefined,
    masterNarrationUrl: job.masterNarrationPath ? `${base}/export/narration?mt=${mt}` : undefined,
    outputMp4Url: hasRenderedOutput ? `${base}/export/mp4?mt=${mt}` : undefined,
    outputSrtUrl: `${base}/export/srt?mt=${mt}`,
    outputVttUrl: `${base}/export/vtt?mt=${mt}`,
    voiceClips: (job.voiceClips || []).map((c) => ({
      ...c,
      audioPath: c.audioPath ? 'stored' : '',
      audioUrl: c.audioPath
        ? `${base}/export/clip/${c.id}?v=${encodeURIComponent(c.cacheFingerprint)}&mt=${mt}`
        : undefined
    })),
    partPlan: (job.partPlan || []).map((p) => ({
      ...p,
      partPath: p.partPath ? 'stored' : undefined
    }))
  };
}

export function createDubVideoRecapRouter(deps: DubVideoRecapRouterDeps) {
  const router = express.Router();
  const keyStore = deps.keyStore || defaultDubKeyStore;
  const jobStore = deps.jobStore || defaultDubJobStore;
  const ttsProvider = createUnifiedDubTtsProvider({
    synthesizeEdgeNeuralMp3: deps.synthesizeEdgeNeuralMp3,
    synthesizeGeminiProVoiceWav: deps.synthesizeGeminiProVoiceWav
  });
  const activeAbortControllers = new Map<string, AbortController>();

  function resolveAccess(req: Request): DubUserAccess {
    if (typeof deps.resolveUserAccess === 'function') {
      return deps.resolveUserAccess(req);
    }
    return { tier: 'pro-max', isAdmin: false, maxGeminiKeys: MAX_GEMINI_POOL_KEYS };
  }

  function clampVoiceForTier(rawVoiceId: string | undefined, isFreeTier: boolean) {
    const candidate = rawVoiceId || DEFAULT_DUB_VOICE_CONFIG.voiceId;
    const safeId =
      isFreeTier && !isVoiceAllowedInMode(candidate as VoiceGender, true)
        ? DEFAULT_DUB_VOICE_CONFIG.voiceId
        : candidate;
    return resolveDubVoiceOption(safeId);
  }

  function enforceDubPlanAccess(
    req: Request,
    res: Response,
    durationMs?: number,
    opts?: { skipQuotaCheck?: boolean }
  ): DubUserAccess | null {
    const access = resolveAccess(req);
    if (!access.isAdmin && access.tier === 'free') {
      if (
        typeof durationMs === 'number' &&
        Number.isFinite(durationMs) &&
        durationMs > (FREE_MAX_DURATION_SEC + 2) * 1000
      ) {
        const secsText = Math.round(durationMs / 1000);
        res.status(403).json({
          ok: false,
          code: 'FREE_DURATION_LIMIT',
          maxDurationSec: FREE_MAX_DURATION_SEC,
          error: `Free Mod တွင် ဗီဒီယို ၁ ပုဒ်လျှင် အများဆုံး 2:30 မိနစ် (${FREE_MAX_DURATION_SEC}s) အထိသာ ပြုလုပ်နိုင်ပါသည် (ယခုဗီဒီယို: ${secsText}s)။ ဗီဒီယိုရှည်များအတွက် Paid Plan သို့ Upgrade လုပ်ပါ။`
        });
        return null;
      }
      if (!opts?.skipQuotaCheck && typeof deps.getFreeUsage === 'function') {
        const userId = getEffectiveUserId(req, deps.resolveAuthenticatedUser);
        if (userId) {
          const snap = deps.getFreeUsage(userId);
          if (snap.freeRemaining <= 0) {
            res.status(429).json({
              ok: false,
              code: 'FREE_DAILY_LIMIT_REACHED',
              freeLimit: snap.freeLimit,
              freeRemaining: 0,
              error: `ယနေ့ Free Mod ကန့်သတ်ချက် (တစ်ရက် ${snap.freeLimit} ပုဒ်) ပြည့်သွားပါပြီ။ မနက်ဖြန်မှ ထပ်သုံးနိုင်သည် သို့မဟုတ် Paid Plan သို့ Upgrade လုပ်ပါ။`
            });
            return null;
          }
        }
      }
    }
    if (
      !access.isAdmin &&
      access.tier === 'pro' &&
      typeof durationMs === 'number' &&
      Number.isFinite(durationMs) &&
      durationMs > PRO_DUB_VIDEO_MAX_MS + 3000
    ) {
      const minsText = (durationMs / 60_000).toFixed(1);
      res.status(403).json({
        ok: false,
        code: 'PRO_DURATION_LIMIT_7M',
        maxDurationMinutes: PRO_DUB_VIDEO_MAX_MINUTES,
        error: `Pro Plan တွင် Dub Video — RECAP LONG ကို ${PRO_DUB_VIDEO_MAX_MINUTES} မိနစ်အထိသာ ပြုလုပ်နိုင်ပါသည် (ယခုဗီဒီယို: ${minsText} မိနစ်)။ Video စဆုံး (Unlimited) လုပ်ရန် Pro Max (45,000 MMK) သို့ Upgrade လုပ်ပါ။`
      });
      return null;
    }
    return access;
  }

  function buildCombinedUserGeminiKeys(
    userId: string,
    bodyKeys: { settingsGeminiKey?: string; settingsGeminiKeys?: string[] },
    maxKeys: number
  ): string[] {
    const combined: string[] = [];
    const seen = new Set<string>();
    const add = (raw?: string) => {
      const k = String(raw || '').trim();
      if (k.length < 12 || seen.has(k) || combined.length >= maxKeys) return;
      seen.add(k);
      combined.push(k);
    };
    const pool = keyStore.getGeminiPoolSecrets(userId);
    const orderedPool = [...pool].sort((a, b) => (a.isPrimary === b.isPrimary ? 0 : a.isPrimary ? -1 : 1));
    for (const k of orderedPool) add(k.apiKey);
    if (Array.isArray(bodyKeys.settingsGeminiKeys)) {
      for (const k of bodyKeys.settingsGeminiKeys) add(k);
    }
    add(bodyKeys.settingsGeminiKey);
    return combined;
  }

  function requireUser(req: Request, res: Response): string | null {
    const userId = getEffectiveUserId(req, deps.resolveAuthenticatedUser);
    if (!userId) {
      res.status(401).json({
        ok: false,
        error: 'Sign in required to use Dub Video — RECAP LONG.'
      });
      return null;
    }
    return userId;
  }

  function requireJob(req: Request, res: Response, userId: string): DubVideoRecapJobRecord | null {
    const job = jobStore.getJobForUser(req.params.jobId, userId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Dub Video — RECAP LONG project not found.' });
      return null;
    }
    return job;
  }

  function requireJobForMedia(req: Request, res: Response): DubVideoRecapJobRecord | null {
    const userId = getEffectiveUserId(req, deps.resolveAuthenticatedUser);
    if (userId) {
      return requireJob(req, res, userId);
    }
    const mt = typeof req.query.mt === 'string' ? req.query.mt.trim() : '';
    const job = jobStore.getJob(req.params.jobId);
    if (job && mt && verifyDubMediaToken(mt, job.jobId, job.userId)) {
      return job;
    }
    res.status(401).json({
      ok: false,
      error: 'Sign in required to access Dub Video — RECAP LONG media.'
    });
    return null;
  }

  function startJobController(jobId: string): AbortController {
    const prev = activeAbortControllers.get(jobId);
    if (prev) {
      try {
        prev.abort();
      } catch {}
    }
    const ctrl = new AbortController();
    activeAbortControllers.set(jobId, ctrl);
    return ctrl;
  }

  function clearJobController(jobId: string, ctrl: AbortController): void {
    if (activeAbortControllers.get(jobId) === ctrl) {
      activeAbortControllers.delete(jobId);
    }
  }

  async function mirrorRenderedOutputToR2(
    job: DubVideoRecapJobRecord,
    outputMp4Path: string
  ): Promise<void> {
    if (!deps.uploadLocalVideoToR2 || !outputMp4Path || !fs.existsSync(outputMp4Path)) {
      return;
    }
    const r2Status = deps.getR2Status?.();
    if (r2Status && !r2Status.configured) {
      return;
    }
    try {
      const downloadName = sanitizeFilename(job.sourceVideoName, '_dub_recap.mp4');
      const uploaded = await deps.uploadLocalVideoToR2(
        outputMp4Path,
        `${job.jobId}_dub_recap.mp4`,
        downloadName
      );
      if (uploaded) {
        job.r2OutputKey = uploaded.objectKey;
        job.r2OutputUrl = uploaded.publicUrl || uploaded.signedGetUrl;
        jobStore.appendLog(
          job.jobId,
          `Uploaded rendered MP4 to Cloudflare R2 (${uploaded.objectKey}).`
        );
      }
    } catch (r2Err) {
      const msg = r2Err instanceof Error ? r2Err.message : String(r2Err);
      console.warn('[DubVideoRecap][R2] Output mirror upload skipped:', msg);
      jobStore.appendLog(
        job.jobId,
        `Cloudflare R2 output upload skipped (using local stream fallback): ${msg}`
      );
    }
  }

  // ---- 1. Feature Configuration & Model Catalog ----
  router.get('/config', (req, res) => {
    const access = resolveAccess(req);
    const userId = getEffectiveUserId(req, deps.resolveAuthenticatedUser);
    const r2Status = deps.getR2Status?.() || { configured: false, mode: 'local_stream' as const };
    const isFreeTier = !access.isAdmin && access.tier === 'free';
    res.json({
      ok: true,
      featureId: DUB_VIDEO_RECAP_FEATURE_ID,
      displayName: DUB_VIDEO_RECAP_DISPLAY_NAME,
      promptVersions: DUB_PROMPT_VERSIONS,
      defaultGeminiModelId: getDefaultDubGeminiModelId(),
      geminiModels: getConfiguredDubGeminiModels(),
      assemblyAiDefaultModel: process.env.ASSEMBLYAI_SPEECH_MODEL || DEFAULT_ASSEMBLYAI_MODEL,
      maxGeminiPoolKeys: Math.min(MAX_GEMINI_POOL_KEYS, access.maxGeminiKeys),
      maxDurationMinutes: !access.isAdmin && access.tier === 'pro' ? PRO_DUB_VIDEO_MAX_MINUTES : null,
      freeMaxDurationSec: FREE_MAX_DURATION_SEC,
      freeDailyLimit: FREE_DAILY_VIDEO_LIMIT,
      freeUsage: userId && deps.getFreeUsage ? deps.getFreeUsage(userId) : undefined,
      userTier: access.tier,
      r2Configured: isFreeTier ? false : r2Status.configured,
      storageMode: isFreeTier ? 'local_stream' : r2Status.mode,
      defaultVoiceConfig: DEFAULT_DUB_VOICE_CONFIG,
      defaultEditSettings: sanitizeDubEditSettingsForTier(DEFAULT_DUB_EDIT_SETTINGS, isFreeTier),
      voices: VOICE_OPTIONS.map((v) => ({
        id: v.id,
        label: v.nameEn,
        labelMy: v.nameMy,
        gender: v.genderLabel,
        tier: v.tier,
        tone: v.tone,
        orbGradient: v.orbGradient
      }))
    });
  });

  // ---- 2. Encrypted API Key Management (AssemblyAI + Gemini Pool ONLY; NO Groq) ----
  router.get('/keys', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const access = resolveAccess(req);
    res.json({
      ok: true,
      assemblyAi: keyStore.getAssemblyAiPublicStatus(userId),
      geminiPool: keyStore.getGeminiPoolPublic(userId),
      maxGeminiPoolKeys: Math.min(MAX_GEMINI_POOL_KEYS, access.maxGeminiKeys)
    });
  });

  router.post('/keys/assemblyai', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    try {
      const { apiKey, speechModel, remove } = (req.body || {}) as {
        apiKey?: string;
        speechModel?: string;
        remove?: boolean;
      };
      if (remove) {
        const status = keyStore.removeAssemblyAiKey(userId);
        return res.json({ ok: true, assemblyAi: status });
      }
      const status = keyStore.setAssemblyAiKey(userId, String(apiKey || ''), speechModel);
      return res.json({ ok: true, assemblyAi: status });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to save AssemblyAI key.'
      });
    }
  });

  router.post('/keys/assemblyai/test', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const { apiKey } = (req.body || {}) as { apiKey?: string };
    const stored = keyStore.getAssemblyAiSecret(userId);
    const keyToTest = (apiKey && apiKey.trim()) || stored?.apiKey || '';
    if (!keyToTest) {
      return res.status(400).json({ ok: false, error: 'Enter or save an AssemblyAI API key first.' });
    }
    const result = await testAssemblyAiKey(keyToTest);
    if (stored && (!apiKey || apiKey.trim() === stored.apiKey)) {
      keyStore.updateAssemblyAiTestResult(userId, {
        status: result.status,
        lastError: result.ok ? null : result.message
      });
    }
    return res.json({
      ok: result.ok,
      status: result.status,
      message: result.message,
      latencyMs: result.latencyMs,
      assemblyAi: keyStore.getAssemblyAiPublicStatus(userId)
    });
  });

  router.post('/keys/gemini', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    try {
      const { action, apiKey, label, isPrimary, keyId } = (req.body || {}) as {
        action?: 'add' | 'remove' | 'set_primary';
        apiKey?: string;
        label?: string;
        isPrimary?: boolean;
        keyId?: string;
      };
      if (action === 'remove') {
        if (!keyId) return res.status(400).json({ ok: false, error: 'keyId required' });
        const pool = keyStore.removeGeminiPoolKey(userId, keyId);
        return res.json({ ok: true, geminiPool: pool });
      }
      if (action === 'set_primary') {
        if (!keyId) return res.status(400).json({ ok: false, error: 'keyId required' });
        const pool = keyStore.setGeminiPrimaryKey(userId, keyId);
        return res.json({ ok: true, geminiPool: pool });
      }
      const access = resolveAccess(req);
      const currentPool = keyStore.getGeminiPoolPublic(userId);
      if (currentPool.length >= access.maxGeminiKeys) {
        return res.status(403).json({
          ok: false,
          code: 'GEMINI_KEY_LIMIT_REACHED',
          error: `သင့် Plan တွင် Gemini API Key အများဆုံး ${access.maxGeminiKeys} ခုသာ ထည့်နိုင်ပါသည်။ ပိုမိုထည့်သွင်းရန် Plan Upgrade လုပ်ပါ။`
        });
      }
      const added = keyStore.addGeminiPoolKey(userId, String(apiKey || ''), {
        label,
        isPrimary
      });
      return res.json({
        ok: true,
        added,
        geminiPool: keyStore.getGeminiPoolPublic(userId)
      });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update Gemini key pool.'
      });
    }
  });

  router.post('/keys/gemini/test', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const { keyId, checkAll } = (req.body || {}) as { keyId?: string; checkAll?: boolean };
    const secrets = keyStore.getGeminiPoolSecrets(userId);
    const targets = checkAll ? secrets : secrets.filter((k) => k.id === keyId);
    if (targets.length === 0) {
      return res.status(404).json({ ok: false, error: 'No matching Gemini key found to verify.' });
    }

    const results: Array<{ keyId: string; ok: boolean; status: string; message: string; latencyMs: number }> = [];
    for (const target of targets) {
      const check = await verifySingleGeminiKey(target.apiKey);
      keyStore.updateGeminiKeyStatus(userId, target.id, {
        status: check.status,
        lastCheckedAt: Date.now(),
        lastError: check.ok ? null : check.message,
        retryAfterAt: check.status === 'cooldown' ? Date.now() + 60_000 : null,
        dailyResetAt: check.status === 'quota_exhausted' ? Date.now() + 24 * 60 * 60 * 1000 : null
      });
      results.push({
        keyId: target.id,
        ok: check.ok,
        status: check.status,
        message: check.message,
        latencyMs: check.latencyMs
      });
    }

    return res.json({
      ok: true,
      results,
      geminiPool: keyStore.getGeminiPoolPublic(userId)
    });
  });

  // ---- 3. Job Listing, Creation & Step 1-2 (Import + Media Inspection) ----
  router.get('/jobs', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const jobs = jobStore.listJobsForUser(userId).map((j) => toPublicJobSnapshot(j));
    res.json({ ok: true, jobs });
  });

  router.post('/jobs', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const initialAccess = enforceDubPlanAccess(req, res);
    if (!initialAccess) return;
    try {
      const {
        localUploadId,
        r2ObjectKey,
        fileName,
        projectName,
        betterAutoMode = false,
        autoCutRecap = false,
        scriptStyle = 'retell',
        executionMode = 'auto',
        aiModelMode = 'auto',
        selectedModelId,
        voiceId
      } = (req.body || {}) as {
        localUploadId?: string;
        r2ObjectKey?: string;
        fileName?: string;
        projectName?: string;
        betterAutoMode?: boolean;
        autoCutRecap?: boolean;
        scriptStyle?: DubScriptStyle;
        executionMode?: DubExecutionMode;
        aiModelMode?: DubAiModelMode;
        selectedModelId?: string;
        voiceId?: string;
      };

      const isFreeTier = !initialAccess.isAdmin && initialAccess.tier === 'free';
      const jobId = `dvr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      const workDir = jobStore.getJobWorkDir(jobId);
      const sourceVideoPath = path.join(workDir, 'source_video.mp4');

      if (localUploadId) {
        const safeId = String(localUploadId).replace(/[^a-zA-Z0-9_-]/g, '');
        const candidate = path.resolve(deps.jobsTempDir, `${safeId}_upload.mp4`);
        const tempRoot = path.resolve(deps.jobsTempDir);
        if (!candidate.startsWith(tempRoot + path.sep) || !fs.existsSync(candidate)) {
          return res.status(404).json({ ok: false, error: 'Uploaded video file not found on server.' });
        }
        try {
          fs.renameSync(candidate, sourceVideoPath);
        } catch {
          fs.copyFileSync(candidate, sourceVideoPath);
          try { fs.unlinkSync(candidate); } catch {}
        }
      } else if (r2ObjectKey) {
        if (isFreeTier) {
          try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
          return res.status(403).json({
            ok: false,
            code: 'FREE_R2_DISABLED',
            error: 'Free Mod တွင် Cloudflare R2 အသုံးမပြုဘဲ Server Direct Stream ဖြင့်သာ တင်နိုင်ပါသည်။'
          });
        }
        const downloaded = await deps.downloadR2VideoToLocal(String(r2ObjectKey), sourceVideoPath);
        if (!downloaded || !fs.existsSync(sourceVideoPath)) {
          return res.status(404).json({ ok: false, error: 'Failed to retrieve video from cloud storage.' });
        }
      } else {
        return res.status(400).json({
          ok: false,
          error: 'Either localUploadId or r2ObjectKey is required to create a Dub Video — RECAP LONG job.'
        });
      }

      // Step 2: Inspect source media
      const inspection = await inspectSourceMedia(sourceVideoPath, fileName || 'source_video.mp4');
      if (!inspection.hasVideo) {
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
        return res.status(400).json({ ok: false, error: 'Imported file does not contain a valid video track.' });
      }
      if (!enforceDubPlanAccess(req, res, inspection.durationMs)) {
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
        return;
      }

      const defaultModel = selectedModelId || getDefaultDubGeminiModelId();
      const partPlan = planLongVideoParts(inspection.durationMs);
      const now = Date.now();

      const resolvedVoice = clampVoiceForTier(voiceId || DEFAULT_DUB_VOICE_CONFIG.voiceId, isFreeTier);
      const cleanProjectName =
        typeof projectName === 'string' && projectName.trim()
          ? projectName.trim().slice(0, 120)
          : undefined;

      const job: DubVideoRecapJobRecord = {
        jobId,
        featureId: DUB_VIDEO_RECAP_FEATURE_ID,
        userId,
        status: 'IDLE',
        currentStage: 'inspect',
        progress: 10,
        sourceVideoPath,
        sourceVideoName: cleanProjectName || inspection.fileName,
        projectName: cleanProjectName,
        betterAutoMode: Boolean(betterAutoMode),
        localUploadId,
        r2ObjectKey: isFreeTier ? undefined : r2ObjectKey,
        inspection,
        transcriptStatus: 'IDLE',
        scriptStyle: scriptStyle === 'translate' ? 'translate' : 'retell',
        executionMode: executionMode === 'manual' ? 'manual' : 'auto',
        sourceLanguage: 'auto',
        scriptStatus: 'IDLE',
        scriptVersion: 1,
        script: [],
        storyNotes: '',
        characterGlossary: '',
        aiModelMode: aiModelMode === 'manual' ? 'manual' : 'auto',
        selectedModelId: defaultModel,
        activeModelId: defaultModel,
        provider: 'gemini',
        promptVersion:
          scriptStyle === 'translate' ? DUB_PROMPT_VERSIONS.translate : DUB_PROMPT_VERSIONS.retell,
        directVideo: {
          enabled: false,
          uploadStatus: 'idle',
          cleanupStatus: 'none'
        },
        voiceConfig: {
          ...DEFAULT_DUB_VOICE_CONFIG,
          voiceId: resolvedVoice.id,
          engine: resolvedVoice.tier === 'pro' ? 'gemini_pro' : 'edge_neural'
        },
        voiceStatus: 'IDLE',
        voiceClips: [],
        editSettings: sanitizeDubEditSettingsForTier(
          {
            ...DEFAULT_DUB_EDIT_SETTINGS,
            autoCutRecap: Boolean(autoCutRecap)
          },
          isFreeTier
        ),
        renderStatus: 'IDLE',
        partPlan,
        isFreeTier,
        logs: [
          `[${new Date(now).toISOString()}] Imported "${cleanProjectName || inspection.fileName}" (${inspection.width}x${inspection.height}, ${inspection.fps}fps, ${(inspection.durationMs / 1000).toFixed(1)}s, rotation=${inspection.rotation}°, audio=${inspection.hasAudio ? inspection.audioCodec : 'none'}, parts=${partPlan.length}, storage=${!isFreeTier && r2ObjectKey ? 'cloudflare_r2' : 'local_stream'}, betterAuto=${Boolean(betterAutoMode)}, voice=${resolvedVoice.id}${isFreeTier ? ', tier=free_2m30s' : ''}).`
        ],
        createdAt: now,
        updatedAt: now
      };

      jobStore.saveJob(job);
      return res.json({ ok: true, job: toPublicJobSnapshot(job) });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to inspect imported video.'
      });
    }
  });

  router.get('/jobs/:jobId', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  router.delete('/jobs/:jobId', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const ctrl = activeAbortControllers.get(req.params.jobId);
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {}
      activeAbortControllers.delete(req.params.jobId);
    }
    const deleted = jobStore.deleteJob(req.params.jobId, userId);
    res.json({ ok: deleted });
  });

  // Update job settings (style, auto/manual, AI model auto/manual, directVideo toggle, voiceConfig, editSettings)
  router.patch('/jobs/:jobId/settings', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = resolveAccess(req);
    const isFreeTier = !access.isAdmin && access.tier === 'free';
    job.isFreeTier = isFreeTier;

    const body = (req.body || {}) as Partial<{
      projectName: string;
      betterAutoMode: boolean;
      scriptStyle: DubScriptStyle;
      executionMode: DubExecutionMode;
      sourceLanguage: string;
      aiModelMode: DubAiModelMode;
      selectedModelId: string;
      storyNotes: string;
      characterGlossary: string;
      directVideoEnabled: boolean;
      voiceConfig: Partial<DubVoiceConfig>;
      editSettings: Partial<DubEditSettings>;
    }>;

    if (typeof body.projectName === 'string' && body.projectName.trim()) {
      job.projectName = body.projectName.trim().slice(0, 120);
      job.sourceVideoName = job.projectName;
    }
    if (typeof body.betterAutoMode === 'boolean') {
      job.betterAutoMode = body.betterAutoMode;
    }
    if (body.scriptStyle === 'retell' || body.scriptStyle === 'translate') {
      job.scriptStyle = body.scriptStyle;
      job.promptVersion = job.directVideo.enabled
        ? DUB_PROMPT_VERSIONS.directVideo
        : body.scriptStyle === 'translate'
          ? DUB_PROMPT_VERSIONS.translate
          : DUB_PROMPT_VERSIONS.retell;
    }
    if (body.executionMode === 'auto' || body.executionMode === 'manual') {
      job.executionMode = body.executionMode;
    }
    if (typeof body.sourceLanguage === 'string') {
      job.sourceLanguage = body.sourceLanguage.trim() || 'auto';
    }
    if (body.aiModelMode === 'auto' || body.aiModelMode === 'manual') {
      job.aiModelMode = body.aiModelMode;
    }
    if (typeof body.selectedModelId === 'string' && body.selectedModelId.trim()) {
      job.selectedModelId = body.selectedModelId.trim();
    }
    if (typeof body.storyNotes === 'string') {
      job.storyNotes = body.storyNotes;
    }
    if (typeof body.characterGlossary === 'string') {
      job.characterGlossary = body.characterGlossary;
    }
    if (typeof body.directVideoEnabled === 'boolean') {
      job.directVideo = {
        ...job.directVideo,
        enabled: body.directVideoEnabled
      };
      job.promptVersion = body.directVideoEnabled
        ? DUB_PROMPT_VERSIONS.directVideo
        : job.scriptStyle === 'translate'
          ? DUB_PROMPT_VERSIONS.translate
          : DUB_PROMPT_VERSIONS.retell;
    }
    if (body.voiceConfig && typeof body.voiceConfig === 'object') {
      const mergedVoice = { ...job.voiceConfig, ...body.voiceConfig };
      const voiceMeta = clampVoiceForTier(mergedVoice.voiceId, isFreeTier);
      job.voiceConfig = {
        ...mergedVoice,
        voiceId: voiceMeta.id,
        engine: voiceMeta.tier === 'pro' ? 'gemini_pro' : 'edge_neural'
      };
    }
    if (body.editSettings && typeof body.editSettings === 'object') {
      const incoming = body.editSettings;
      const mergedWatermark = incoming.watermarkConfig
        ? {
            ...(job.editSettings.watermarkConfig || DEFAULT_DUB_EDIT_SETTINGS.watermarkConfig!),
            ...incoming.watermarkConfig
          }
        : job.editSettings.watermarkConfig;
      const mergedSettings: DubEditSettings = {
        ...job.editSettings,
        ...incoming,
        blurBox: incoming.blurBox
          ? { ...job.editSettings.blurBox, ...incoming.blurBox }
          : job.editSettings.blurBox,
        coverSubtitleBand: incoming.coverSubtitleBand
          ? {
              ...(job.editSettings.coverSubtitleBand || DEFAULT_DUB_EDIT_SETTINGS.coverSubtitleBand!),
              ...incoming.coverSubtitleBand
            }
          : job.editSettings.coverSubtitleBand,
        watermarkConfig: mergedWatermark,
        brandLogo: incoming.brandLogo
          ? {
              ...(job.editSettings.brandLogo || DEFAULT_DUB_EDIT_SETTINGS.brandLogo!),
              ...incoming.brandLogo
            }
          : job.editSettings.brandLogo,
        introThumbnail: incoming.introThumbnail
          ? {
              ...(job.editSettings.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
              ...incoming.introThumbnail
            }
          : job.editSettings.introThumbnail,
        // Keep legacy watermark fields synced with watermarkConfig
        watermarkEnabled:
          typeof incoming.watermarkConfig?.enabled === 'boolean'
            ? incoming.watermarkConfig.enabled
            : typeof incoming.watermarkEnabled === 'boolean'
              ? incoming.watermarkEnabled
              : job.editSettings.watermarkEnabled,
        watermarkText:
          typeof incoming.watermarkConfig?.text === 'string'
            ? incoming.watermarkConfig.text
            : typeof incoming.watermarkText === 'string'
              ? incoming.watermarkText
              : job.editSettings.watermarkText,
        watermarkOpacity:
          typeof incoming.watermarkConfig?.opacity === 'number'
            ? incoming.watermarkConfig.opacity
            : typeof incoming.watermarkOpacity === 'number'
              ? incoming.watermarkOpacity
              : job.editSettings.watermarkOpacity
      };
      job.editSettings = sanitizeDubEditSettingsForTier(mergedSettings, isFreeTier);
    }

    jobStore.saveJob(job);
    res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 4. Step 3: Audio Extraction ----
  router.post('/jobs/:jobId/extract-audio', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;

    if (!job.inspection?.hasAudio) {
      return res.status(400).json({
        ok: false,
        error: 'Source video has no audio track to extract for AssemblyAI transcription.'
      });
    }

    try {
      job.status = 'RUNNING';
      job.currentStage = 'extract_audio';
      job.progress = 20;
      job.errorMessage = undefined;
      jobStore.saveJob(job);

      const workDir = jobStore.getJobWorkDir(job.jobId);
      const audioOut = path.join(workDir, 'extracted_audio.mp3');
      const extracted = await extractAudioTrackForAssemblyAi(job.sourceVideoPath, audioOut);

      job.extractedAudioPath = extracted.audioPath;
      job.status = 'IDLE';
      job.progress = 28;
      jobStore.appendLog(
        job.jobId,
        `Extracted 16kHz mono audio track (${(extracted.sizeBytes / (1024 * 1024)).toFixed(2)} MB).`
      );
      return res.json({ ok: true, job: toPublicJobSnapshot(job) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Audio extraction failed.';
      job.status = 'FAILED';
      job.errorMessage = msg;
      jobStore.appendLog(job.jobId, `Audio extraction failed: ${msg}`);
      return res.status(500).json({ ok: false, error: msg, job: toPublicJobSnapshot(job) });
    }
  });

  // ---- 5. Step 4: AssemblyAI Transcription (Background with Poll/Cancel/Retry) ----
  router.post('/jobs/:jobId/transcribe', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    if (!enforceDubPlanAccess(req, res, job.inspection?.durationMs)) return;

    const assemblySecret = keyStore.getAssemblyAiSecret(userId);
    if (!assemblySecret?.apiKey) {
      return res.status(400).json({
        ok: false,
        error: 'AssemblyAI API key is not configured. Open Settings and add your AssemblyAI API key first.'
      });
    }

    const { languageCode, speakerLabels = true } = (req.body || {}) as {
      languageCode?: string;
      speakerLabels?: boolean;
    };

    const ctrl = startJobController(job.jobId);
    job.status = 'RUNNING';
    job.currentStage = 'transcribe';
    job.transcriptStatus = 'RUNNING';
    job.errorMessage = undefined;
    job.progress = 30;
    jobStore.saveJob(job);

    // Run transcription asynchronously so UI polls live status and survives background transitions
    void (async () => {
      try {
        if (!job.extractedAudioPath || !fs.existsSync(job.extractedAudioPath)) {
          const workDir = jobStore.getJobWorkDir(job.jobId);
          const audioOut = path.join(workDir, 'extracted_audio.mp3');
          jobStore.appendLog(job.jobId, 'Extracting audio track before AssemblyAI upload...');
          const extracted = await extractAudioTrackForAssemblyAi(job.sourceVideoPath, audioOut);
          job.extractedAudioPath = extracted.audioPath;
          jobStore.saveJob(job);
        }

        const normalized = await transcribeAudioWithAssemblyAi(
          assemblySecret.apiKey,
          job.extractedAudioPath,
          {
            speechModel: assemblySecret.speechModel,
            languageCode: languageCode || job.sourceLanguage,
            speakerLabels,
            signal: ctrl.signal,
            onTranscriptCreated: (tid) => {
              job.transcriptJobExternalId = tid;
              jobStore.appendLog(
                job.jobId,
                `AssemblyAI transcript created (ID: ${tid}, model: ${assemblySecret.speechModel || 'Universal-2'}).`
              );
            },
            onProgress: (stage, elapsedMs) => {
              job.progress = Math.min(48, 32 + Math.floor(elapsedMs / 5000));
              jobStore.saveJob(job);
              if (stage === 'uploading_audio' || stage === 'queued' || stage === 'processing') {
                job.keyStatusSummary = `AssemblyAI: ${stage}`;
              }
            }
          }
        );

        // Preserve any previously locked/user-edited segments if user re-runs transcription
        if (job.transcript?.segments?.length) {
          const lockedMap = new Map(
            job.transcript.segments
              .filter((s) => s.locked || s.userEdited)
              .map((s) => [s.id, s])
          );
          normalized.segments = normalized.segments.map((seg) => lockedMap.get(seg.id) || seg);
        }

        job.transcript = normalized;
        job.sourceLanguage = normalized.language || job.sourceLanguage;
        job.transcriptStatus = 'COMPLETED';
        job.status = 'IDLE';
        job.currentStage = 'transcript_edit';
        job.progress = 50;
        keyStore.updateAssemblyAiTestResult(userId, { status: 'connected', lastError: null });
        jobStore.appendLog(
          job.jobId,
          `AssemblyAI transcription complete: ${normalized.segments.length} timestamped segments detected (language: ${normalized.language}).`
        );
      } catch (err) {
        const isCancelled =
          err instanceof AssemblyAiProviderError && err.code === 'CANCELLED';
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof AssemblyAiProviderError && err.code === 'INVALID_KEY') {
          keyStore.updateAssemblyAiTestResult(userId, { status: 'invalid', lastError: msg });
        }
        job.transcriptStatus = isCancelled ? 'CANCELLED' : 'FAILED';
        job.status = isCancelled ? 'CANCELLED' : 'FAILED';
        job.errorMessage = msg;
        jobStore.appendLog(job.jobId, `Transcription ${job.transcriptStatus}: ${msg}`);
      } finally {
        clearJobController(job.jobId, ctrl);
      }
    })();

    return res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 6. Step 5: Transcript Editor Save ----
  router.put('/jobs/:jobId/transcript', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;

    const { segments, language } = (req.body || {}) as {
      segments?: DubTranscriptSegment[];
      language?: string;
    };
    if (!Array.isArray(segments)) {
      return res.status(400).json({ ok: false, error: 'segments array is required.' });
    }

    const sanitized: DubTranscriptSegment[] = segments.map((s, idx) => {
      const startMs = Math.max(0, Math.round(Number(s.startMs) || 0));
      const endMs = Math.max(startMs + 200, Math.round(Number(s.endMs) || startMs + 1000));
      return {
        id: idx,
        startMs,
        endMs,
        durationMs: Math.max(200, endMs - startMs),
        speaker: String(s.speaker || 'A').trim() || 'A',
        text: String(s.text || '').trim(),
        confidence: typeof s.confidence === 'number' ? s.confidence : 1.0,
        words: Array.isArray(s.words) ? s.words : [],
        reviewed: Boolean(s.reviewed),
        locked: Boolean(s.locked),
        userEdited: Boolean(s.userEdited)
      };
    });

    const maxEnd = sanitized.reduce((m, s) => Math.max(m, s.endMs), job.inspection?.durationMs || 0);
    job.transcript = {
      id: job.transcript?.id || `edited_${job.jobId}`,
      language: (language || job.transcript?.language || job.sourceLanguage || 'auto').trim(),
      durationMs: maxEnd,
      modelUsed: job.transcript?.modelUsed || 'Manual/Edited',
      segments: sanitized
    };
    job.transcriptStatus = 'COMPLETED';
    job.currentStage = 'script';
    jobStore.appendLog(job.jobId, `Saved ${sanitized.length} edited transcript segments.`);
    return res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 7. Step 7: Build Exact Retell / Translate / Direct Video Prompt Preview ----
  function buildJobPromptForSegments(
    job: DubVideoRecapJobRecord,
    segments: DubTranscriptSegment[],
    previousNarrationLines?: string[]
  ): { prompt: string; promptVersion: string } {
    if (job.directVideo.enabled) {
      return {
        promptVersion: DUB_PROMPT_VERSIONS.directVideo,
        prompt: buildDirectVideoScriptPrompt({
          mode: job.scriptStyle === 'translate' ? 'TRANSLATE' : 'RETELL',
          sourceLanguage: job.transcript?.language || job.sourceLanguage || 'auto',
          syllablesPerSecond: job.voiceConfig.syllablesPerSecond || 3.0,
          previousNarrationLines,
          storyNotes: job.storyNotes,
          characterGlossary: job.characterGlossary,
          transcriptSegments: job.transcript?.segments,
          inputTimelineSegments: segments
        })
      };
    }

    if (job.scriptStyle === 'translate') {
      return {
        promptVersion: DUB_PROMPT_VERSIONS.translate,
        prompt: buildTranslateDubPrompt(segments, {
          sourceLanguage: job.transcript?.language || job.sourceLanguage || 'auto-detected',
          syllablesPerSecond: job.voiceConfig.syllablesPerSecond || 3.0,
          context: {
            previousNarrationLines,
            storyNotes: job.storyNotes,
            characterGlossary: job.characterGlossary
          }
        })
      };
    }

    return {
      promptVersion: DUB_PROMPT_VERSIONS.retell,
      prompt: buildRetellRecapPrompt(segments, {
        previousNarrationLines,
        storyNotes: job.storyNotes,
        characterGlossary: job.characterGlossary
      })
    };
  }

  function resolveTimelineForDirectVideoWithoutTranscript(
    job: DubVideoRecapJobRecord
  ): DubTranscriptSegment[] {
    if (job.transcript?.segments?.length) {
      return job.transcript.segments;
    }
    // Create clean 6-second observable intervals across the video when Direct Video mode is explicitly run without AssemblyAI
    const totalMs = Math.max(6000, job.inspection?.durationMs || 6000);
    const stepMs = 6000;
    const slots: DubTranscriptSegment[] = [];
    let id = 0;
    for (let startMs = 0; startMs < totalMs; startMs += stepMs) {
      const endMs = Math.min(totalMs, startMs + stepMs);
      if (endMs - startMs < 500) break;
      slots.push({
        id: id++,
        startMs,
        endMs,
        durationMs: endMs - startMs,
        speaker: 'NARRATOR',
        text: '[Observe video interval — narrate only visible facts and audible dialogue]',
        confidence: 1.0,
        words: []
      });
    }
    return slots;
  }

  router.post('/jobs/:jobId/prompt-preview', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;

    const { scriptStyle } = (req.body || {}) as { scriptStyle?: DubScriptStyle };
    if (scriptStyle === 'translate' || scriptStyle === 'retell') {
      job.scriptStyle = scriptStyle;
    }

    const timeline = job.directVideo.enabled
      ? resolveTimelineForDirectVideoWithoutTranscript(job)
      : job.transcript?.segments || [];

    if (timeline.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'Complete AssemblyAI transcription (or add transcript lines) before generating the script prompt.'
      });
    }

    const { prompt, promptVersion } = buildJobPromptForSegments(job, timeline);
    job.lastGeneratedPrompt = prompt;
    job.promptVersion = promptVersion;
    jobStore.saveJob(job);

    res.json({
      ok: true,
      prompt,
      promptVersion,
      segmentCount: timeline.length,
      style: job.scriptStyle,
      directVideoEnabled: job.directVideo.enabled,
      job: toPublicJobSnapshot(job)
    });
  });

  // ---- 8. Step 8 (Auto Mode): Generate Burmese Script via Gemini + Strict Validate + Auto-Repair ----
  router.post('/jobs/:jobId/script/generate', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = enforceDubPlanAccess(req, res, job.inspection?.durationMs);
    if (!access) return;

    if (job.executionMode === 'manual') {
      return res.status(400).json({
        ok: false,
        error: 'Job is in Manual mode. Copy the prompt and use "Validate & Import JSON" instead of calling Gemini.'
      });
    }

    const timeline = job.directVideo.enabled
      ? resolveTimelineForDirectVideoWithoutTranscript(job)
      : job.transcript?.segments || [];

    if (timeline.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'No transcript segments available. Run AssemblyAI transcription first.'
      });
    }

    const { settingsGeminiKey, settingsGeminiKeys } = (req.body || {}) as {
      settingsGeminiKey?: string;
      settingsGeminiKeys?: string[];
    };
    const ctrl = startJobController(job.jobId);

    job.status = 'RUNNING';
    job.currentStage = 'script';
    job.scriptStatus = 'RUNNING';
    job.errorMessage = undefined;
    jobStore.saveJob(job);

    try {
      let directVideoFileRef: { fileUri: string; mimeType: string } | undefined;
      let preferredKeyId: string | undefined;

      // Optional Developer Mode: Upload video once to Gemini Files API and reuse on retries
      if (job.directVideo.enabled) {
        const uploaded = await ensureGeminiUploadedVideoFile({
          keyStore,
          userId,
          videoFilePath: job.sourceVideoPath,
          existingDirectVideo: job.directVideo,
          settingsGeminiKey,
          settingsGeminiKeys,
          maxUserKeys: access.maxGeminiKeys,
          allowServerEnvKey: access.isAdmin,
          signal: ctrl.signal,
          onStatus: (uploadStatus, detail) => {
            job.directVideo = { ...job.directVideo, uploadStatus };
            jobStore.appendLog(job.jobId, detail);
          }
        });
        preferredKeyId = uploaded.activeKeyId;
        job.directVideo = {
          ...uploaded,
          activeModelId: job.selectedModelId,
          activeKeyId: uploaded.activeKeyId,
          promptVersion: DUB_PROMPT_VERSIONS.directVideo
        };
        directVideoFileRef = {
          fileUri: uploaded.fileUri!,
          mimeType: uploaded.mimeType || 'video/mp4'
        };
        jobStore.saveJob(job);
      }

      const batches = buildTranscriptBatches(timeline, job.scriptStyle === 'retell' ? 60 : 75);
      let workingScript: DubScriptSegment[] = [...(job.script || [])];
      let prevNarrationLines: string[] = [];
      let rollingStoryNotes = job.storyNotes || '';
      const allIssues: Array<{ id: number | null; code: string; message: string }> = [];
      job.progress = Math.max(job.progress || 0, 51);
      job.keyStatusSummary = 'Step 3: Translating with Gemini...';
      jobStore.saveJob(job);

      for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const batch = batches[bIdx];
        const { prompt, promptVersion } = buildJobPromptForSegments(
          { ...job, storyNotes: rollingStoryNotes },
          batch,
          prevNarrationLines
        );
        job.lastGeneratedPrompt = prompt;
        job.promptVersion = promptVersion;

        const batchBasePct = 51 + Math.round((bIdx / batches.length) * 14);
        const execRes = await executeDubGeminiCall({
          keyStore,
          userId,
          prompt,
          aiModelMode: job.aiModelMode,
          selectedModelId: job.selectedModelId,
          expectJson: true,
          directVideoFile: directVideoFileRef,
          preferredKeyId,
          settingsGeminiKey,
          settingsGeminiKeys,
          maxUserKeys: access.maxGeminiKeys,
          allowServerEnvKey: access.isAdmin,
          signal: ctrl.signal,
          onAttempt: (info) => {
            job.activeModelId = info.modelId;
            job.progress = Math.min(62, batchBasePct + Math.min(8, info.attemptCount));
            job.keyStatusSummary = `Translation (${bIdx + 1}/${batches.length}): ${info.modelId} (${info.keyMasked})...`;
            jobStore.saveJob(job);
          }
        });

        job.activeModelId = execRes.activeModelId;
        job.provider = execRes.provider;
        job.activeKeyId = execRes.activeKeyId;
        job.activeKeyMasked = execRes.activeKeyMasked;
        if (job.directVideo.enabled) {
          job.directVideo.activeModelId = execRes.activeModelId;
          job.directVideo.promptVersion = promptVersion;
        }
        job.progress = Math.max(job.progress, 60);
        job.keyStatusSummary = `Translation (${bIdx + 1}/${batches.length}): Validating Burmese JSON...`;
        jobStore.saveJob(job);

        const validation = validateDubScriptJsonResponse(execRes.text, batch, {
          syllablesPerSecond: job.voiceConfig.syllablesPerSecond,
          existingScript: workingScript
        });

        if (validation.storyNotes) {
          rollingStoryNotes = validation.storyNotes;
        }

        // Save valid lines immediately, preserving locked/user-edited lines
        workingScript = mergeScriptPreservingLocked(timeline, workingScript, validation.validItems);

        // Send ONLY invalid or missing IDs to the repair flow
        const rawCandidates: string[] = [execRes.text];
        const repairIds = Array.from(new Set([...validation.invalidIds, ...validation.missingIds]));
        if (repairIds.length > 0) {
          const repairSet = new Set(repairIds);
          const expectedRepairSegments = batch.filter((s) => repairSet.has(s.id));
          if (expectedRepairSegments.length > 0) {
            job.progress = Math.max(job.progress, 64);
            job.keyStatusSummary = `Translation (${bIdx + 1}/${batches.length}): Refining ${expectedRepairSegments.length} line(s)...`;
            jobStore.saveJob(job);
            jobStore.appendLog(
              job.jobId,
              `Batch ${bIdx + 1}/${batches.length}: repairing ${expectedRepairSegments.length} invalid/missing IDs...`
            );
            const repairPrompt = buildRepairScriptPrompt(expectedRepairSegments, execRes.text, {
              style: job.scriptStyle,
              storyNotes: rollingStoryNotes
            });
            try {
              const repairRes = await executeDubGeminiCall({
                keyStore,
                userId,
                prompt: repairPrompt,
                aiModelMode: job.aiModelMode,
                selectedModelId: job.selectedModelId,
                expectJson: true,
                preferredKeyId,
                settingsGeminiKey,
                settingsGeminiKeys,
                maxUserKeys: access.maxGeminiKeys,
                allowServerEnvKey: access.isAdmin,
                timeoutMs: 30_000,
                signal: ctrl.signal
              });
              rawCandidates.unshift(repairRes.text);
              const repairVal = validateDubScriptJsonResponse(repairRes.text, expectedRepairSegments, {
                syllablesPerSecond: job.voiceConfig.syllablesPerSecond,
                existingScript: workingScript
              });
              workingScript = mergeScriptPreservingLocked(
                timeline,
                workingScript,
                repairVal.validItems
              );
              if (!repairVal.ok) {
                allIssues.push(...repairVal.issues);
              }
            } catch (repairErr) {
              allIssues.push(...validation.issues);
              jobStore.appendLog(
                job.jobId,
                `Auto-repair warning: ${repairErr instanceof Error ? repairErr.message : String(repairErr)}`
              );
            }
          }
        }

        // Salvage any remaining blank slots (digit/markdown/overflow formatting) so no scene turns silent
        workingScript = salvageUnrepairedScriptLines(rawCandidates, batch, workingScript);

        const batchDoneTexts = batch
          .map((s) => workingScript.find((w) => w.id === s.id)?.text || '')
          .filter(Boolean);
        prevNarrationLines = [...prevNarrationLines, ...batchDoneTexts].slice(-5);

        job.script = workingScript;
        job.storyNotes = rollingStoryNotes;
        job.progress = 52 + Math.round(((bIdx + 1) / batches.length) * 16);
        jobStore.saveJob(job);
      }

      if (!workingScript.some((s) => s.text && s.text.trim().length > 0)) {
        const firstIssue = allIssues[0]?.message || 'Gemini returned no valid Burmese translation lines.';
        throw new Error(firstIssue);
      }

      job.scriptVersion = (job.scriptVersion || 1) + 1;
      job.scriptStatus = 'COMPLETED';
      job.status = 'IDLE';
      job.progress = 68;
      job.keyStatusSummary = `Burmese script ready (${workingScript.length} lines)`;
      jobStore.appendLog(
        job.jobId,
        `Generated Burmese ${job.scriptStyle.toUpperCase()} script (${workingScript.length} lines) via ${job.provider}/${job.activeModelId} [${job.promptVersion}].`
      );

      return res.json({
        ok: true,
        issues: allIssues,
        job: toPublicJobSnapshot(job)
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Script generation failed.';
      job.scriptStatus = 'FAILED';
      job.status = 'FAILED';
      job.errorMessage = msg;
      job.keyStatusSummary = `Translation failed: ${msg}`;
      jobStore.saveJob(job);
      jobStore.appendLog(job.jobId, `Script generation failed: ${msg}`);
      return res.status(500).json({ ok: false, error: msg, job: toPublicJobSnapshot(job) });
    } finally {
      clearJobController(job.jobId, ctrl);
    }
  });

  // ---- 9. Step 8 (Manual Mode): Validate & Import Pasted JSON using identical rules ----
  router.post('/jobs/:jobId/script/import-manual', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;

    const { rawJson, commit = true } = (req.body || {}) as {
      rawJson?: string;
      commit?: boolean;
    };
    const timeline = job.directVideo.enabled
      ? resolveTimelineForDirectVideoWithoutTranscript(job)
      : job.transcript?.segments || [];
    if (timeline.length === 0) {
      return res.status(400).json({ ok: false, error: 'No input timeline available for validation.' });
    }

    const validation = validateDubScriptJsonResponse(String(rawJson || ''), timeline, {
      syllablesPerSecond: job.voiceConfig.syllablesPerSecond,
      existingScript: job.script
    });

    if (commit && validation.validItems.length > 0) {
      job.script = mergeScriptPreservingLocked(timeline, job.script || [], validation.validItems);
      if (validation.storyNotes) {
        job.storyNotes = validation.storyNotes;
      }
      job.scriptVersion = (job.scriptVersion || 1) + 1;
      job.scriptStatus = validation.ok ? 'COMPLETED' : 'PAUSED';
      job.currentStage = 'script';
      jobStore.appendLog(
        job.jobId,
        `Manual JSON import: ${validation.validItems.length}/${timeline.length} valid lines imported (${validation.invalidIds.length} invalid, ${validation.missingIds.length} missing).`
      );
    }

    return res.json({
      ok: true,
      validation,
      job: toPublicJobSnapshot(job)
    });
  });

  // Save edited Burmese script lines (preserving lock/reviewed flags)
  router.put('/jobs/:jobId/script', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;

    const { script } = (req.body || {}) as { script?: DubScriptSegment[] };
    if (!Array.isArray(script)) {
      return res.status(400).json({ ok: false, error: 'script array is required.' });
    }

    job.script = script.map((s) => ({
      ...s,
      id: Number(s.id),
      startMs: Math.max(0, Math.round(Number(s.startMs) || 0)),
      endMs: Math.max(200, Math.round(Number(s.endMs) || 1000)),
      durationMs: Math.max(200, Math.round((Number(s.endMs) || 1000) - (Number(s.startMs) || 0))),
      text: String(s.text || '').trim(),
      locked: Boolean(s.locked),
      reviewed: Boolean(s.reviewed),
      userEdited: Boolean(s.userEdited)
    }));
    job.scriptVersion = (job.scriptVersion || 1) + 1;
    job.scriptStatus = 'COMPLETED';
    jobStore.appendLog(job.jobId, `Saved edited Burmese script (${job.script.length} lines, v${job.scriptVersion}).`);
    return res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 9B. SRT Prompt Dub Studio: Direct `.srt` Import (bypasses AssemblyAI & Gemini auto-script) ----
  router.post('/jobs/:jobId/srt/import', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    if (!enforceDubPlanAccess(req, res, job.inspection?.durationMs)) return;

    const { srtText, sanitizeForTts = true } = (req.body || {}) as {
      srtText?: string;
      sanitizeForTts?: boolean;
    };

    if (typeof srtText !== 'string' || !srtText.trim()) {
      return res.status(400).json({
        ok: false,
        error: 'Please paste or upload a valid .srt subtitle script first.'
      });
    }

    const parsed = parseSrtToDubScriptSegments(srtText, { sanitizeForTts: Boolean(sanitizeForTts) });
    if (parsed.segments.length === 0) {
      return res.status(400).json({
        ok: false,
        error:
          'No valid SRT subtitle cues found. Make sure each block includes timestamps like 00:00:00,500 --> 00:00:05,200.'
      });
    }

    job.script = parsed.segments;
    job.scriptVersion = (job.scriptVersion || 0) + 1;
    job.scriptStatus = 'COMPLETED';
    job.transcriptStatus = 'COMPLETED';
    job.executionMode = 'manual';
    job.voiceClips = [];
    job.voiceStatus = 'IDLE';
    job.masterNarrationPath = undefined;
    job.masterNarrationDurationMs = undefined;
    job.renderStatus = 'IDLE';
    job.outputMp4Path = undefined;
    job.outputSrtPath = undefined;
    job.outputVttPath = undefined;
    job.r2OutputKey = undefined;
    job.r2OutputUrl = undefined;
    job.status = 'IDLE';
    job.currentStage = 'voice';
    job.progress = 55;
    job.errorMessage = undefined;
    job.keyStatusSummary = `Imported ${parsed.segments.length} SRT cue(s) — ready for voice synthesis.`;
    jobStore.appendLog(
      job.jobId,
      `[SRT Prompt Studio] Imported ${parsed.segments.length} timed SRT cues (${(parsed.totalDurationMs / 1000).toFixed(1)}s, sanitizeForTts=${Boolean(sanitizeForTts)}).`
    );

    return res.json({
      ok: true,
      job: toPublicJobSnapshot(job),
      parsedCount: parsed.segments.length,
      warnings: parsed.warnings,
      foreignCharLineIds: parsed.foreignCharLineIds,
      totalDurationMs: parsed.totalDurationMs
    });
  });

  // Explicit Repair / Shorten / Review actions
  router.post('/jobs/:jobId/script/shorten/:segmentId', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = enforceDubPlanAccess(req, res, job.inspection?.durationMs);
    if (!access) return;

    const segId = Number(req.params.segmentId);
    const seg = job.script.find((s) => s.id === segId);
    if (!seg) {
      return res.status(404).json({ ok: false, error: `Script segment ID ${segId} not found.` });
    }

    const { settingsGeminiKey, settingsGeminiKeys } = (req.body || {}) as {
      settingsGeminiKey?: string;
      settingsGeminiKeys?: string[];
    };
    try {
      const prompt = buildShortenLinePrompt(
        seg.text,
        seg.durationMs / 1000,
        job.voiceConfig.syllablesPerSecond || 3.0
      );
      const execRes = await executeDubGeminiCall({
        keyStore,
        userId,
        prompt,
        aiModelMode: job.aiModelMode,
        selectedModelId: job.selectedModelId,
        expectJson: false,
        settingsGeminiKey,
        settingsGeminiKeys,
        maxUserKeys: access.maxGeminiKeys,
        allowServerEnvKey: access.isAdmin
      });
      const shortened = execRes.text.replace(/^["'`]+|["'`]+$/g, '').trim();
      if (!shortened) {
        return res.status(500).json({ ok: false, error: 'Shorten prompt returned empty text.' });
      }
      seg.text = shortened;
      job.activeModelId = execRes.activeModelId;
      job.scriptVersion = (job.scriptVersion || 1) + 1;
      jobStore.appendLog(job.jobId, `Shortened ID ${segId} via ${execRes.activeModelId}.`);
      return res.json({ ok: true, shortened, job: toPublicJobSnapshot(job) });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to shorten line.'
      });
    }
  });

  router.post('/jobs/:jobId/script/review', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = enforceDubPlanAccess(req, res, job.inspection?.durationMs);
    if (!access) return;

    if (!job.script.length) {
      return res.status(400).json({ ok: false, error: 'No script lines to review.' });
    }

    const { settingsGeminiKey, settingsGeminiKeys } = (req.body || {}) as {
      settingsGeminiKey?: string;
      settingsGeminiKeys?: string[];
    };
    try {
      const sourceSegments = job.transcript?.segments || [];
      const prompt = buildScriptReviewPrompt(job.script, sourceSegments, {
        storyNotes: job.storyNotes,
        characterGlossary: job.characterGlossary,
        syllablesPerSecond: job.voiceConfig.syllablesPerSecond
      });

      const execRes = await executeDubGeminiCall({
        keyStore,
        userId,
        prompt,
        aiModelMode: job.aiModelMode,
        selectedModelId: job.selectedModelId,
        expectJson: true,
        settingsGeminiKey,
        settingsGeminiKeys,
        maxUserKeys: access.maxGeminiKeys,
        allowServerEnvKey: access.isAdmin
      });

      const validation = validateDubScriptJsonResponse(execRes.text, job.script, {
        syllablesPerSecond: job.voiceConfig.syllablesPerSecond,
        existingScript: job.script
      });

      // Strictly preserve locked/user-edited lines
      job.script = mergeScriptPreservingLocked(job.script, job.script, validation.validItems);
      job.activeModelId = execRes.activeModelId;
      job.scriptVersion = (job.scriptVersion || 1) + 1;
      jobStore.appendLog(
        job.jobId,
        `Script review completed via ${execRes.activeModelId} (${validation.validItems.length} validated, locked lines preserved).`
      );
      return res.json({ ok: true, validation, job: toPublicJobSnapshot(job) });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Script review failed.'
      });
    }
  });

  // ---- 10. Step 9: Per-ID Burmese TTS Generation & Automatic Timeline Alignment ----
  router.post('/jobs/:jobId/voice/generate', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = enforceDubPlanAccess(req, res, job.inspection?.durationMs, {
      skipQuotaCheck: Boolean(job.freeUsageRecorded || job.voiceStatus === 'COMPLETED')
    });
    if (!access) return;

    if (!job.script || job.script.length === 0) {
      return res.status(400).json({ ok: false, error: 'Generate or import the Burmese script before voice synthesis.' });
    }

    const isFreeTier = !access.isAdmin && access.tier === 'free';
    job.isFreeTier = isFreeTier;
    const clampedVoice = clampVoiceForTier(job.voiceConfig?.voiceId, isFreeTier);
    job.voiceConfig = {
      ...job.voiceConfig,
      voiceId: clampedVoice.id,
      engine: clampedVoice.tier === 'pro' ? 'gemini_pro' : 'edge_neural'
    };

    const { onlySegmentIds, enableAutoShorten = true, settingsGeminiKey, settingsGeminiKeys } = (req.body || {}) as {
      onlySegmentIds?: number[];
      enableAutoShorten?: boolean;
      settingsGeminiKey?: string;
      settingsGeminiKeys?: string[];
    };

    const totalExpectedLines = Array.isArray(onlySegmentIds) && onlySegmentIds.length > 0
      ? onlySegmentIds.length
      : job.script.length;
    const ctrl = startJobController(job.jobId);
    job.status = 'RUNNING';
    job.currentStage = 'voice';
    job.voiceStatus = 'RUNNING';
    job.voiceDoneCount = 0;
    job.voiceTotalCount = totalExpectedLines;
    job.keyStatusSummary = formatVoiceLineProgressLabel(0, totalExpectedLines);
    job.errorMessage = undefined;
    jobStore.saveJob(job);

    void (async () => {
      try {
        const workDir = jobStore.getJobWorkDir(job.jobId);
        const combinedUserKeys = buildCombinedUserGeminiKeys(
          userId,
          { settingsGeminiKey, settingsGeminiKeys },
          access.maxGeminiKeys
        );
        const primaryOrFirstKey = combinedUserKeys[0] || undefined;
        const aligned = await generateAndAlignVoiceTimeline({
          jobWorkDir: workDir,
          script: job.script,
          scriptVersion: job.scriptVersion || 1,
          voiceConfig: job.voiceConfig,
          existingClips: job.voiceClips || [],
          ttsProvider,
          videoDurationMs: job.inspection?.durationMs || 60_000,
          onlySegmentIds,
          geminiApiKey: primaryOrFirstKey,
          geminiApiKeys: combinedUserKeys,
          allowAdminPool: access.isAdmin,
          preserveNaturalPace: Boolean(job.editSettings?.autoCutRecap),
          signal: ctrl.signal,
          shortenLineFn:
            enableAutoShorten && job.executionMode === 'auto' && !job.editSettings?.autoCutRecap
              ? async (seg, targetSec) => {
                  const p = buildShortenLinePrompt(
                    seg.text,
                    targetSec,
                    job.voiceConfig.syllablesPerSecond || 3.0
                  );
                  const r = await executeDubGeminiCall({
                    keyStore,
                    userId,
                    prompt: p,
                    aiModelMode: job.aiModelMode,
                    selectedModelId: job.selectedModelId,
                    expectJson: false,
                    settingsGeminiKey,
                    settingsGeminiKeys,
                    maxUserKeys: access.maxGeminiKeys,
                    allowServerEnvKey: access.isAdmin,
                    signal: ctrl.signal
                  });
                  return r.text.replace(/^["'`]+|["'`]+$/g, '').trim() || null;
                }
              : undefined,
          onScriptShortened: (segId, shortenedText) => {
            const target = job.script.find((s) => s.id === segId);
            if (target && !target.locked && !target.userEdited) {
              target.text = shortenedText;
              jobStore.appendLog(job.jobId, `Auto-shortened overlong voice segment ID ${segId}.`);
            }
          },
          onSegmentUpdated: (clip, completedCount, totalCount) => {
            const idx = job.voiceClips.findIndex((c) => c.id === clip.id);
            if (idx >= 0) job.voiceClips[idx] = clip;
            else job.voiceClips.push(clip);
            job.voiceDoneCount = completedCount;
            job.voiceTotalCount = totalCount;
            job.keyStatusSummary = formatVoiceLineProgressLabel(completedCount, totalCount);
            job.progress = 68 + Math.round((completedCount / Math.max(1, totalCount)) * 14);
            jobStore.saveJob(job);
          }
        });

        job.voiceClips = aligned.clips;
        job.masterNarrationPath = aligned.masterNarrationPath;
        job.masterNarrationDurationMs = aligned.masterNarrationDurationMs;
        job.voiceStatus = 'COMPLETED';
        job.status = 'IDLE';
        job.currentStage = 'preview';
        job.progress = 82;
        const reviewCount = aligned.clips.filter((c) => c.needsReview).length;
        const requestedVoiceMeta = resolveDubVoiceOption(job.voiceConfig.voiceId);
        const proSuccessCount = aligned.clips.filter((c) => c.engine === 'gemini_pro').length;
        const proFallbackClip = aligned.clips.find((c) => Boolean(c.fallbackReason));
        const engineSummary =
          requestedVoiceMeta.tier === 'pro'
            ? proSuccessCount === aligned.clips.length
              ? ` · PRO AI (${requestedVoiceMeta.geminiVoice})`
              : ` · PRO AI ${proSuccessCount}/${aligned.clips.length} (fallback: ${proFallbackClip?.fallbackReason || 'Edge Neural'})`
            : '';
        if (requestedVoiceMeta.tier === 'pro' && proSuccessCount < aligned.clips.length) {
          job.keyStatusSummary = `Pro AI voice (${requestedVoiceMeta.geminiVoice}) fell back to Edge Neural on ${aligned.clips.length - proSuccessCount}/${aligned.clips.length} clip(s): ${proFallbackClip?.fallbackReason || 'Check Gemini API key or quota.'}`;
        } else if (requestedVoiceMeta.tier === 'pro' && proSuccessCount > 0) {
          job.keyStatusSummary = `Pro AI voice (${requestedVoiceMeta.geminiVoice}) generated ${proSuccessCount}/${aligned.clips.length} clips.`;
        }
        jobStore.appendLog(
          job.jobId,
          `Aligned ${aligned.clips.length} TTS clips into master narration (${(aligned.masterNarrationDurationMs / 1000).toFixed(1)}s${reviewCount > 0 ? `, ${reviewCount} flagged for review` : ''}${engineSummary}).`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Voice generation failed.';
        const cancelled = ctrl.signal.aborted;
        job.voiceStatus = cancelled ? 'CANCELLED' : 'FAILED';
        job.status = cancelled ? 'CANCELLED' : 'FAILED';
        job.errorMessage = msg;
        jobStore.appendLog(job.jobId, `Voice synthesis ${job.voiceStatus}: ${msg}`);
      } finally {
        clearJobController(job.jobId, ctrl);
      }
    })();

    return res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 11. Step 11 & 12: Background Video Render + Long-Video Part Checkpoints + SRT/VTT Export ----
  router.post('/jobs/:jobId/render', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = enforceDubPlanAccess(req, res, job.inspection?.durationMs, {
      skipQuotaCheck: Boolean(job.freeUsageRecorded)
    });
    if (!access) return;

    if (!job.inspection) {
      return res.status(400).json({ ok: false, error: 'Media inspection missing.' });
    }
    if (!job.masterNarrationPath || !fs.existsSync(job.masterNarrationPath)) {
      return res.status(400).json({
        ok: false,
        error: 'Generate and align the Burmese voice narration before rendering the final video.'
      });
    }

    const isFreeTier = !access.isAdmin && access.tier === 'free';
    job.isFreeTier = isFreeTier;
    job.editSettings = sanitizeDubEditSettingsForTier(job.editSettings, isFreeTier);

    const { retryFailedPartsOnly = false } = (req.body || {}) as {
      retryFailedPartsOnly?: boolean;
    };

    const ctrl = startJobController(job.jobId);
    job.status = 'RUNNING';
    job.currentStage = 'render';
    job.renderStatus = 'RUNNING';
    job.errorMessage = undefined;
    if (!retryFailedPartsOnly) {
      // Fresh render requested (e.g. post-render Ratio or Cover Thumbnail change) — never reuse stale parts
      job.partPlan = planLongVideoParts(job.inspection.durationMs);
    }
    jobStore.saveJob(job);

    void (async () => {
      try {
        const workDir = jobStore.getJobWorkDir(job.jobId);
        const result = await renderDubVideoProject({
          jobWorkDir: workDir,
          sourceVideoPath: job.sourceVideoPath,
          masterNarrationPath: job.masterNarrationPath!,
          inspection: job.inspection!,
          script: job.script,
          voiceClips: job.voiceClips,
          editSettings: job.editSettings,
          existingPartPlan: job.partPlan,
          signal: ctrl.signal,
          onPartUpdate: (parts, pct, message) => {
            job.partPlan = parts;
            job.progress = 82 + Math.round((pct / 100) * 18);
            jobStore.appendLog(job.jobId, message);
          }
        });

        job.partPlan = result.partPlan;
        job.outputMp4Path = result.outputMp4Path;
        job.outputSrtPath = result.outputSrtPath;
        job.outputVttPath = result.outputVttPath;
        job.outputVerified = result.verified;
        job.outputDurationMs = result.outputDurationMs;
        if (!isFreeTier && deps.getR2Status?.().configured && deps.uploadLocalVideoToR2) {
          job.progress = 98;
          job.keyStatusSummary = 'Uploading rendered MP4 to Cloudflare R2...';
          jobStore.saveJob(job);
          await mirrorRenderedOutputToR2(job, result.outputMp4Path);
        }
        job.renderStatus = 'COMPLETED';
        job.status = 'COMPLETED';
        job.currentStage = 'export';
        job.progress = 100;
        if (isFreeTier && !job.freeUsageRecorded && typeof deps.recordFreeUsage === 'function') {
          const snap = deps.recordFreeUsage(userId);
          job.freeUsageRecorded = true;
          job.freeRemainingAfter = snap.freeRemaining;
        }
        const cutTag = result.autoCutSummary
          ? ` (Auto-Cut ${(result.autoCutSummary.sourceDurationMs / 1000).toFixed(1)}s → ${(result.outputDurationMs / 1000).toFixed(1)}s)`
          : '';
        job.keyStatusSummary = job.r2OutputKey
          ? `Render Completed${cutTag} — Cloudflare R2 MP4, SRT & VTT ready!`
          : `Render Completed${cutTag} — MP4, SRT & VTT ready!`;
        jobStore.saveJob(job);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Background render failed.';
        const cancelled = ctrl.signal.aborted;
        job.renderStatus = cancelled ? 'CANCELLED' : 'FAILED';
        job.status = cancelled ? 'CANCELLED' : 'FAILED';
        job.errorMessage = msg;
        jobStore.appendLog(job.jobId, `Render ${job.renderStatus}: ${msg}`);
      } finally {
        clearJobController(job.jobId, ctrl);
      }
    })();

    return res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 11B. Better Auto Mode: 1-Click Full End-to-End Pipeline (Transcribe -> Auto Translate/Retell -> Voice -> Final Render) ----
  router.post('/jobs/:jobId/auto-run', async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;
    const access = enforceDubPlanAccess(req, res, job.inspection?.durationMs, {
      skipQuotaCheck: Boolean(job.freeUsageRecorded)
    });
    if (!access) return;

    if (!job.inspection) {
      return res.status(400).json({ ok: false, error: 'Media inspection missing. Re-upload the video.' });
    }

    const isFreeTier = !access.isAdmin && access.tier === 'free';
    job.isFreeTier = isFreeTier;

    const {
      scriptStyle,
      voiceConfig,
      editSettings,
      settingsGeminiKey,
      settingsGeminiKeys,
      languageCode,
      forceRegenerateScript = false
    } = (req.body || {}) as {
      scriptStyle?: DubScriptStyle;
      voiceConfig?: Partial<DubVoiceConfig>;
      editSettings?: Partial<DubEditSettings>;
      settingsGeminiKey?: string;
      settingsGeminiKeys?: string[];
      languageCode?: string;
      forceRegenerateScript?: boolean;
    };

    const hasExistingTranscript = Boolean(job.transcript?.segments?.length);
    const assemblySecret = keyStore.getAssemblyAiSecret(userId);
    if (!hasExistingTranscript && !job.directVideo.enabled && !assemblySecret?.apiKey) {
      return res.status(400).json({
        ok: false,
        error: 'AssemblyAI API key is required for Auto Transcription. Add your AssemblyAI API key in Settings first.'
      });
    }

    if (scriptStyle === 'retell' || scriptStyle === 'translate') {
      job.scriptStyle = scriptStyle;
      job.promptVersion =
        scriptStyle === 'translate' ? DUB_PROMPT_VERSIONS.translate : DUB_PROMPT_VERSIONS.retell;
    }
    const mergedVoice = voiceConfig && typeof voiceConfig === 'object'
      ? { ...job.voiceConfig, ...voiceConfig }
      : job.voiceConfig;
    const voiceMeta = clampVoiceForTier(mergedVoice.voiceId, isFreeTier);
    job.voiceConfig = {
      ...mergedVoice,
      voiceId: voiceMeta.id,
      engine: voiceMeta.tier === 'pro' ? 'gemini_pro' : 'edge_neural'
    };
    if (editSettings && typeof editSettings === 'object') {
      const incoming = editSettings;
      job.editSettings = {
        ...job.editSettings,
        ...incoming,
        blurBox: incoming.blurBox
          ? { ...job.editSettings.blurBox, ...incoming.blurBox }
          : job.editSettings.blurBox,
        coverSubtitleBand: incoming.coverSubtitleBand
          ? {
              ...(job.editSettings.coverSubtitleBand || DEFAULT_DUB_EDIT_SETTINGS.coverSubtitleBand!),
              ...incoming.coverSubtitleBand
            }
          : job.editSettings.coverSubtitleBand,
        watermarkConfig: incoming.watermarkConfig
          ? {
              ...(job.editSettings.watermarkConfig || DEFAULT_DUB_EDIT_SETTINGS.watermarkConfig!),
              ...incoming.watermarkConfig
            }
          : job.editSettings.watermarkConfig,
        brandLogo: incoming.brandLogo
          ? {
              ...(job.editSettings.brandLogo || DEFAULT_DUB_EDIT_SETTINGS.brandLogo!),
              ...incoming.brandLogo
            }
          : job.editSettings.brandLogo,
        introThumbnail: incoming.introThumbnail
          ? {
              ...(job.editSettings.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
              ...incoming.introThumbnail
            }
          : job.editSettings.introThumbnail
      };
    }
    job.editSettings = sanitizeDubEditSettingsForTier(job.editSettings, isFreeTier);

    job.betterAutoMode = true;
    job.executionMode = 'auto';
    job.aiModelMode = 'auto';
    if (!job.selectedModelId || job.selectedModelId === 'gemini-4-hydrogen') {
      job.selectedModelId = getDefaultDubGeminiModelId();
    }
    job.errorMessage = undefined;
    job.status = 'RUNNING';
    job.keyStatusSummary = 'Auto Mode: Starting full pipeline...';

    const ctrl = startJobController(job.jobId);
    jobStore.saveJob(job);

    void (async () => {
      try {
        const workDir = jobStore.getJobWorkDir(job.jobId);

        // STAGE 1: AssemblyAI Transcription (if not already completed and video has audio)
        if (!job.transcript?.segments?.length && !job.directVideo.enabled && job.inspection?.hasAudio !== false) {
          if (!assemblySecret?.apiKey) {
            throw new Error('AssemblyAI API key is missing.');
          }
          job.currentStage = 'transcribe';
          job.transcriptStatus = 'RUNNING';
          job.progress = 18;
          job.keyStatusSummary = 'Auto Mode (1/4): Transcribing audio with AssemblyAI...';
          jobStore.saveJob(job);

          if (!job.extractedAudioPath || !fs.existsSync(job.extractedAudioPath)) {
            const audioOut = path.join(workDir, 'extracted_audio.mp3');
            const extracted = await extractAudioTrackForAssemblyAi(job.sourceVideoPath, audioOut);
            job.extractedAudioPath = extracted.audioPath;
            jobStore.saveJob(job);
          }

          const normalized = await transcribeAudioWithAssemblyAi(
            assemblySecret.apiKey,
            job.extractedAudioPath,
            {
              speechModel: assemblySecret.speechModel,
              languageCode: languageCode || job.sourceLanguage,
              speakerLabels: true,
              signal: ctrl.signal,
              onTranscriptCreated: (tid) => {
                job.transcriptJobExternalId = tid;
                jobStore.appendLog(job.jobId, `[Auto Mode] AssemblyAI transcript created (ID: ${tid}).`);
              },
              onProgress: (stage, elapsedMs) => {
                job.progress = Math.min(44, 22 + Math.floor(elapsedMs / 5000));
                job.keyStatusSummary = `Auto Mode (1/4): AssemblyAI ${stage}...`;
                jobStore.saveJob(job);
              }
            }
          );

          job.transcript = normalized;
          job.sourceLanguage = normalized.language || job.sourceLanguage;
          job.transcriptStatus = 'COMPLETED';
          job.progress = 46;
          jobStore.appendLog(
            job.jobId,
            `[Auto Mode] Transcription complete: ${normalized.segments.length} lines.`
          );
        }

        if (ctrl.signal.aborted) throw new Error('Auto Mode cancelled.');

        // STAGE 2: Auto Burmese Translation / Retell Recap Script
        // Strictly use AssemblyAI speech-timed transcript (unless user explicitly enabled Developer Direct Video)
        let directVideoFileRef: { fileUri: string; mimeType: string } | undefined;
        let preferredKeyId: string | undefined;

        const needsScript =
          forceRegenerateScript ||
          !job.script ||
          !job.script.some((s) => s.text && s.text.trim().length > 0) ||
          job.scriptStatus !== 'COMPLETED';

        if (needsScript && job.directVideo.enabled && fs.existsSync(job.sourceVideoPath)) {
          const uploaded = await ensureGeminiUploadedVideoFile({
            keyStore,
            userId,
            videoFilePath: job.sourceVideoPath,
            existingDirectVideo: job.directVideo,
            settingsGeminiKey,
            settingsGeminiKeys,
            maxUserKeys: access.maxGeminiKeys,
            allowServerEnvKey: access.isAdmin,
            signal: ctrl.signal,
            onStatus: (uploadStatus, detail) => {
              job.directVideo = { ...job.directVideo, uploadStatus };
              jobStore.appendLog(job.jobId, `[Auto Mode] ${detail}`);
            }
          });
          preferredKeyId = uploaded.activeKeyId;
          job.directVideo = {
            ...uploaded,
            enabled: true,
            activeModelId: job.selectedModelId,
            activeKeyId: uploaded.activeKeyId,
            promptVersion: DUB_PROMPT_VERSIONS.directVideo
          };
          directVideoFileRef = {
            fileUri: uploaded.fileUri!,
            mimeType: uploaded.mimeType || 'video/mp4'
          };
          job.promptVersion = DUB_PROMPT_VERSIONS.directVideo;
          jobStore.saveJob(job);
        }

        const timeline = job.directVideo.enabled
          ? resolveTimelineForDirectVideoWithoutTranscript(job)
          : job.transcript?.segments || [];

        if (timeline.length === 0) {
          throw new Error('No transcript segments found for Auto Translation / Recap.');
        }

        if (needsScript) {
          job.currentStage = 'script';
          job.scriptStatus = 'RUNNING';
          job.progress = 51;
          job.keyStatusSummary = `Auto Mode (2/4): Generating Burmese ${job.scriptStyle === 'retell' ? 'Recap (Retell)' : 'Translation'}...`;
          jobStore.saveJob(job);

          const batchLimit = 75;
          const batches = buildTranscriptBatches(timeline, batchLimit);
          let workingScript: DubScriptSegment[] = forceRegenerateScript ? [] : [...(job.script || [])];
          let prevNarrationLines: string[] = [];
          let rollingStoryNotes = job.storyNotes || '';

          for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            if (ctrl.signal.aborted) throw new Error('Auto Mode cancelled.');
            const batch = batches[bIdx];
            const { prompt, promptVersion } = buildJobPromptForSegments(
              { ...job, storyNotes: rollingStoryNotes },
              batch,
              prevNarrationLines
            );
            job.lastGeneratedPrompt = prompt;
            job.promptVersion = promptVersion;

            const batchBasePct = 51 + Math.round((bIdx / batches.length) * 14);
            const execRes = await executeDubGeminiCall({
              keyStore,
              userId,
              prompt,
              aiModelMode: job.aiModelMode,
              selectedModelId: job.selectedModelId,
              expectJson: true,
              directVideoFile: directVideoFileRef,
              preferredKeyId,
              settingsGeminiKey,
              settingsGeminiKeys,
              maxUserKeys: access.maxGeminiKeys,
              allowServerEnvKey: access.isAdmin,
              signal: ctrl.signal,
              onAttempt: (info) => {
                job.activeModelId = info.modelId;
                job.progress = Math.min(62, batchBasePct + Math.min(8, info.attemptCount));
                job.keyStatusSummary = `Auto Mode (2/4): ${info.modelId} (${info.keyMasked})...`;
                jobStore.saveJob(job);
              }
            });

            job.activeModelId = execRes.activeModelId;
            job.provider = execRes.provider;
            job.activeKeyId = execRes.activeKeyId;
            job.activeKeyMasked = execRes.activeKeyMasked;
            job.progress = Math.max(job.progress, 60);
            job.keyStatusSummary = `Auto Mode (2/4): Validating Burmese script (${execRes.activeModelId})...`;
            jobStore.saveJob(job);

            const validation = validateDubScriptJsonResponse(execRes.text, batch, {
              syllablesPerSecond: job.voiceConfig.syllablesPerSecond,
              existingScript: workingScript
            });
            if (validation.storyNotes) rollingStoryNotes = validation.storyNotes;
            workingScript = mergeScriptPreservingLocked(timeline, workingScript, validation.validItems);

            const rawCandidates: string[] = [execRes.text];
            const repairIds = Array.from(new Set([...validation.invalidIds, ...validation.missingIds]));
            if (repairIds.length > 0) {
              const repairSet = new Set(repairIds);
              const expectedRepairSegments = batch.filter((s) => repairSet.has(s.id));
              if (expectedRepairSegments.length > 0) {
                job.progress = Math.max(job.progress, 64);
                job.keyStatusSummary = `Auto Mode (2/4): Refining ${expectedRepairSegments.length} line(s)...`;
                jobStore.saveJob(job);
                const repairPrompt = buildRepairScriptPrompt(expectedRepairSegments, execRes.text, {
                  style: job.scriptStyle,
                  storyNotes: rollingStoryNotes
                });
                try {
                  const repairRes = await executeDubGeminiCall({
                    keyStore,
                    userId,
                    prompt: repairPrompt,
                    aiModelMode: job.aiModelMode,
                    selectedModelId: job.selectedModelId,
                    expectJson: true,
                    preferredKeyId,
                    settingsGeminiKey,
                    settingsGeminiKeys,
                    maxUserKeys: access.maxGeminiKeys,
                    allowServerEnvKey: access.isAdmin,
                    timeoutMs: 30_000,
                    signal: ctrl.signal
                  });
                  rawCandidates.unshift(repairRes.text);
                  const repairVal = validateDubScriptJsonResponse(
                    repairRes.text,
                    expectedRepairSegments,
                    {
                      syllablesPerSecond: job.voiceConfig.syllablesPerSecond,
                      existingScript: workingScript
                    }
                  );
                  workingScript = mergeScriptPreservingLocked(
                    timeline,
                    workingScript,
                    repairVal.validItems
                  );
                } catch {}
              }
            }

            // Salvage any remaining blank slots (digit/markdown/overflow formatting) so no spoken line is dropped
            workingScript = salvageUnrepairedScriptLines(rawCandidates, batch, workingScript);

            const batchDoneTexts = batch
              .map((s) => workingScript.find((w) => w.id === s.id)?.text || '')
              .filter(Boolean);
            prevNarrationLines = [...prevNarrationLines, ...batchDoneTexts].slice(-5);
            job.script = workingScript;
            job.storyNotes = rollingStoryNotes;
            job.progress = 52 + Math.round(((bIdx + 1) / batches.length) * 16);
            job.keyStatusSummary = `Auto Mode (2/4): Script batch ${bIdx + 1}/${batches.length} (${job.activeModelId})`;
            jobStore.saveJob(job);
          }

          if (!workingScript.some((s) => s.text && s.text.trim().length > 0)) {
            throw new Error(
              'Gemini did not return any valid Burmese translation lines. Check your Gemini API Key quota or try again.'
            );
          }

          job.scriptVersion = (job.scriptVersion || 1) + 1;
          job.scriptStatus = 'COMPLETED';
          job.progress = 68;
          jobStore.appendLog(
            job.jobId,
            `[Auto Mode] Burmese ${job.scriptStyle.toUpperCase()} script ready (${workingScript.length} lines).`
          );
        }

        if (ctrl.signal.aborted) throw new Error('Auto Mode cancelled.');

        // STAGE 3: Voice Over & Timeline Alignment (All 20 Free & Paid AI Voices)
        const voiceMeta = resolveDubVoiceOption(job.voiceConfig.voiceId);
        job.currentStage = 'voice';
        job.voiceStatus = 'RUNNING';
        job.voiceDoneCount = 0;
        job.voiceTotalCount = job.script.length;
        job.progress = 70;
        job.keyStatusSummary = `Auto Mode (3/4): ${formatVoiceLineProgressLabel(0, job.script.length)}`;
        jobStore.saveJob(job);

        const combinedUserKeys = buildCombinedUserGeminiKeys(
          userId,
          { settingsGeminiKey, settingsGeminiKeys },
          access.maxGeminiKeys
        );
        const primaryOrFirstKey = combinedUserKeys[0] || undefined;

        const aligned = await generateAndAlignVoiceTimeline({
          jobWorkDir: workDir,
          script: job.script,
          scriptVersion: job.scriptVersion || 1,
          voiceConfig: job.voiceConfig,
          existingClips: job.voiceClips || [],
          ttsProvider,
          videoDurationMs: job.inspection?.durationMs || 60_000,
          geminiApiKey: primaryOrFirstKey,
          geminiApiKeys: combinedUserKeys,
          allowAdminPool: access.isAdmin,
          preserveNaturalPace: Boolean(job.editSettings?.autoCutRecap),
          signal: ctrl.signal,
          shortenLineFn: job.editSettings?.autoCutRecap
            ? undefined
            : async (seg, targetSec) => {
            const p = buildShortenLinePrompt(
              seg.text,
              targetSec,
              job.voiceConfig.syllablesPerSecond || 3.0
            );
            const r = await executeDubGeminiCall({
              keyStore,
              userId,
              prompt: p,
              aiModelMode: job.aiModelMode,
              selectedModelId: job.selectedModelId,
              expectJson: false,
              settingsGeminiKey,
              settingsGeminiKeys,
              maxUserKeys: access.maxGeminiKeys,
              allowServerEnvKey: access.isAdmin,
              signal: ctrl.signal
            });
            return r.text.replace(/^["'`]+|["'`]+$/g, '').trim() || null;
          },
          onScriptShortened: (segId, shortenedText) => {
            const target = job.script.find((s) => s.id === segId);
            if (target && !target.locked && !target.userEdited) {
              target.text = shortenedText;
            }
          },
          onSegmentUpdated: (clip, completedCount, totalCount) => {
            const idx = job.voiceClips.findIndex((c) => c.id === clip.id);
            if (idx >= 0) job.voiceClips[idx] = clip;
            else job.voiceClips.push(clip);
            job.voiceDoneCount = completedCount;
            job.voiceTotalCount = totalCount;
            job.progress = 68 + Math.round((completedCount / Math.max(1, totalCount)) * 14);
            job.keyStatusSummary = `Auto Mode (3/4): ${formatVoiceLineProgressLabel(completedCount, totalCount)}`;
            jobStore.saveJob(job);
          }
        });

        job.voiceClips = aligned.clips;
        job.masterNarrationPath = aligned.masterNarrationPath;
        job.masterNarrationDurationMs = aligned.masterNarrationDurationMs;
        job.voiceStatus = 'COMPLETED';
        job.progress = 82;
        const proSuccessCount = aligned.clips.filter((c) => c.engine === 'gemini_pro').length;
        const proFallbackClip = aligned.clips.find((c) => Boolean(c.fallbackReason));
        const proNote =
          voiceMeta.tier === 'pro'
            ? proSuccessCount === aligned.clips.length
              ? `, engine=gemini_pro:${voiceMeta.geminiVoice}`
              : `, pro_ai=${proSuccessCount}/${aligned.clips.length} (${proFallbackClip?.fallbackReason || 'edge fallback'})`
            : '';
        jobStore.appendLog(
          job.jobId,
          `[Auto Mode] Voice aligned (${aligned.clips.length} clips, voice=${voiceMeta.id}${proNote}).`
        );

        if (ctrl.signal.aborted) throw new Error('Auto Mode cancelled.');

        // STAGE 4: Final Video Render with ALL Paid Mod Edit Studio settings
        job.currentStage = 'render';
        job.renderStatus = 'RUNNING';
        job.keyStatusSummary = 'Auto Mode (4/4): Rendering final MP4 with Video Edit Studio effects...';
        job.partPlan = planLongVideoParts(job.inspection!.durationMs);
        jobStore.saveJob(job);

        const result = await renderDubVideoProject({
          jobWorkDir: workDir,
          sourceVideoPath: job.sourceVideoPath,
          masterNarrationPath: job.masterNarrationPath!,
          inspection: job.inspection!,
          script: job.script,
          voiceClips: job.voiceClips,
          editSettings: job.editSettings,
          existingPartPlan: job.partPlan,
          signal: ctrl.signal,
          onPartUpdate: (parts, pct, message) => {
            job.partPlan = parts;
            job.progress = 82 + Math.round((pct / 100) * 18);
            job.keyStatusSummary = `Auto Mode (4/4): ${message}`;
            jobStore.appendLog(job.jobId, `[Auto Mode] ${message}`);
          }
        });

        job.partPlan = result.partPlan;
        job.outputMp4Path = result.outputMp4Path;
        job.outputSrtPath = result.outputSrtPath;
        job.outputVttPath = result.outputVttPath;
        job.outputVerified = result.verified;
        job.outputDurationMs = result.outputDurationMs;
        if (!isFreeTier && deps.getR2Status?.().configured && deps.uploadLocalVideoToR2) {
          job.progress = 98;
          job.keyStatusSummary = 'Auto Mode (4/4): Uploading final MP4 to Cloudflare R2...';
          jobStore.saveJob(job);
          await mirrorRenderedOutputToR2(job, result.outputMp4Path);
        }
        job.renderStatus = 'COMPLETED';
        job.status = 'COMPLETED';
        job.currentStage = 'export';
        job.progress = 100;
        if (isFreeTier && !job.freeUsageRecorded && typeof deps.recordFreeUsage === 'function') {
          const snap = deps.recordFreeUsage(userId);
          job.freeUsageRecorded = true;
          job.freeRemainingAfter = snap.freeRemaining;
        }
        const cutTag = result.autoCutSummary
          ? ` (Auto-Cut ${(result.autoCutSummary.sourceDurationMs / 1000).toFixed(1)}s → ${(result.outputDurationMs / 1000).toFixed(1)}s)`
          : '';
        job.keyStatusSummary = job.r2OutputKey
          ? `Auto Mode Completed${cutTag} — Cloudflare R2 MP4, SRT & VTT ready!`
          : `Auto Mode Completed${cutTag} — MP4, SRT & VTT ready!`;
        jobStore.saveJob(job);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Auto Mode pipeline failed.';
        const cancelled = ctrl.signal.aborted;
        const nextStatus = cancelled ? 'CANCELLED' : 'FAILED';
        if (job.transcriptStatus === 'RUNNING') job.transcriptStatus = nextStatus;
        if (job.scriptStatus === 'RUNNING') job.scriptStatus = nextStatus;
        if (job.voiceStatus === 'RUNNING') job.voiceStatus = nextStatus;
        if (job.renderStatus === 'RUNNING') job.renderStatus = nextStatus;
        job.status = nextStatus;
        job.errorMessage = msg;
        job.keyStatusSummary = `Auto Mode ${nextStatus}: ${msg}`;
        jobStore.appendLog(job.jobId, `[Auto Mode] ${nextStatus}: ${msg}`);
      } finally {
        clearJobController(job.jobId, ctrl);
      }
    })();

    return res.json({ ok: true, job: toPublicJobSnapshot(job) });
  });

  // ---- 12. Background Control (Pause / Cancel / Resume) ----
  router.post('/jobs/:jobId/control', (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const job = requireJob(req, res, userId);
    if (!job) return;

    const { action } = (req.body || {}) as { action?: 'pause' | 'cancel' | 'resume' };
    if (action === 'cancel' || action === 'pause') {
      const ctrl = activeAbortControllers.get(job.jobId);
      if (ctrl) {
        try {
          ctrl.abort();
        } catch {}
        activeAbortControllers.delete(job.jobId);
      }
      job.status = action === 'pause' ? 'PAUSED' : 'CANCELLED';
      if (job.transcriptStatus === 'RUNNING') job.transcriptStatus = job.status;
      if (job.scriptStatus === 'RUNNING') job.scriptStatus = job.status;
      if (job.voiceStatus === 'RUNNING') job.voiceStatus = job.status;
      if (job.renderStatus === 'RUNNING') job.renderStatus = job.status;
      jobStore.appendLog(job.jobId, `Job ${job.status} by user.`);
      return res.json({ ok: true, job: toPublicJobSnapshot(job) });
    }

    if (action === 'resume') {
      job.status = 'IDLE';
      job.errorMessage = undefined;
      jobStore.appendLog(job.jobId, `Job resumed at stage "${job.currentStage}".`);
      return res.json({ ok: true, job: toPublicJobSnapshot(job) });
    }

    return res.status(400).json({ ok: false, error: 'Unsupported control action.' });
  });

  // ---- 13. Export & Streaming (SRT, VTT, MP4, Master Narration, Per-ID Clip, Source Preview) ----
  router.get('/jobs/:jobId/export/srt', (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job) return;

    const srt =
      job.outputSrtPath && fs.existsSync(job.outputSrtPath)
        ? fs.readFileSync(job.outputSrtPath, 'utf8')
        : generateSrtFromScript(job.script || []);
    const fname = sanitizeFilename(job.sourceVideoName, '.srt');
    res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(srt);
  });

  router.get('/jobs/:jobId/export/vtt', (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job) return;

    const vtt =
      job.outputVttPath && fs.existsSync(job.outputVttPath)
        ? fs.readFileSync(job.outputVttPath, 'utf8')
        : generateVttFromScript(job.script || []);
    const fname = sanitizeFilename(job.sourceVideoName, '.vtt');
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(vtt);
  });

  router.get('/jobs/:jobId/export/mp4/download-url', async (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job) return;

    const downloadName = sanitizeFilename(
      String(req.query.name || job.sourceVideoName),
      '_dub_recap.mp4'
    );

    if (job.r2OutputKey && deps.signR2VideoDownloadUrl) {
      try {
        const signedUrl = await deps.signR2VideoDownloadUrl(job.r2OutputKey, downloadName);
        if (signedUrl) {
          return res.json({
            ok: true,
            storage: 'r2',
            url: signedUrl,
            objectKey: job.r2OutputKey,
            filename: downloadName
          });
        }
      } catch (err) {
        console.warn('[DubVideoRecap][R2] Failed to sign R2 download URL:', err);
      }
    }

    // Lazily mirror previously rendered local MP4 to Cloudflare R2 when configured
    if (
      !job.r2OutputKey &&
      job.outputMp4Path &&
      fs.existsSync(job.outputMp4Path) &&
      deps.getR2Status?.().configured &&
      deps.uploadLocalVideoToR2
    ) {
      try {
        const uploaded = await deps.uploadLocalVideoToR2(
          job.outputMp4Path,
          `${job.jobId}_dub_recap.mp4`,
          downloadName
        );
        if (uploaded) {
          job.r2OutputKey = uploaded.objectKey;
          job.r2OutputUrl = uploaded.publicUrl || uploaded.signedGetUrl;
          jobStore.saveJob(job);
          return res.json({
            ok: true,
            storage: 'r2',
            url: uploaded.signedGetUrl,
            objectKey: uploaded.objectKey,
            filename: downloadName
          });
        }
      } catch (err) {
        console.warn('[DubVideoRecap][R2] On-demand R2 output upload failed:', err);
      }
    }

    if (job.outputMp4Path && fs.existsSync(job.outputMp4Path)) {
      const mt = encodeURIComponent(signDubMediaToken(job.jobId, job.userId));
      return res.json({
        ok: true,
        storage: 'local',
        url: `/api/dub-video-recap/jobs/${encodeURIComponent(job.jobId)}/export/mp4?mt=${mt}&dl=1&name=${encodeURIComponent(downloadName)}`,
        filename: downloadName
      });
    }

    if (job.r2OutputUrl) {
      return res.json({
        ok: true,
        storage: 'r2',
        url: job.r2OutputUrl,
        objectKey: job.r2OutputKey,
        filename: downloadName
      });
    }

    return res.status(404).json({ ok: false, error: 'Rendered MP4 not available yet.' });
  });

  router.get('/jobs/:jobId/export/mp4', async (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job) return;
    const downloadName =
      req.query.dl === '1'
        ? sanitizeFilename(String(req.query.name || job.sourceVideoName), '.mp4')
        : undefined;

    if (job.outputMp4Path && fs.existsSync(job.outputMp4Path)) {
      streamFileWithRangeSupport(req, res, job.outputMp4Path, 'video/mp4', downloadName);
      return;
    }

    if (job.r2OutputKey && deps.signR2VideoDownloadUrl) {
      try {
        const signedUrl = await deps.signR2VideoDownloadUrl(
          job.r2OutputKey,
          downloadName || sanitizeFilename(job.sourceVideoName, '.mp4')
        );
        if (signedUrl) {
          res.redirect(302, signedUrl);
          return;
        }
      } catch (err) {
        console.warn('[DubVideoRecap][R2] Fallback redirect signing failed:', err);
      }
    }

    if (job.r2OutputUrl) {
      res.redirect(302, job.r2OutputUrl);
      return;
    }

    return res.status(404).json({ ok: false, error: 'Rendered MP4 not available yet.' });
  });

  router.get('/jobs/:jobId/export/source', (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job || !job.sourceVideoPath) {
      return res.status(404).json({ ok: false, error: 'Source video not found.' });
    }
    streamFileWithRangeSupport(req, res, job.sourceVideoPath, 'video/mp4');
  });

  router.get('/jobs/:jobId/export/narration', (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job || !job.masterNarrationPath) {
      return res.status(404).json({ ok: false, error: 'Aligned master narration not generated yet.' });
    }
    streamFileWithRangeSupport(req, res, job.masterNarrationPath, 'audio/mpeg');
  });

  router.get('/jobs/:jobId/export/clip/:clipId', (req, res) => {
    const job = requireJobForMedia(req, res);
    if (!job) return;
    const clipId = Number(req.params.clipId);
    const clip = (job.voiceClips || []).find((c) => c.id === clipId);
    if (!clip || !clip.audioPath) {
      return res.status(404).json({ ok: false, error: 'Voice clip not found.' });
    }
    streamFileWithRangeSupport(req, res, clip.audioPath, 'audio/mpeg');
  });

  return router;
}
