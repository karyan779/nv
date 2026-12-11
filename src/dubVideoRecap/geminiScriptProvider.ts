/**
 * Gemini Script Provider for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Strictly uses Gemini ONLY (never Groq):
 * - Configurable models from `DEFAULT_DUB_GEMINI_MODELS` / env `DUB_GEMINI_MODELS`
 * - `AI Model = Auto`: checks model availability, key status, cooldown, quota, recent failures,
 *   and follows configured fallback order after retryable errors.
 * - `AI Model = Manual`: strictly uses ONLY the selected model — NEVER silently switches models.
 * - 3-tier JSON output strategy:
 *   1) Structured JSON (`responseMimeType: 'application/json'` + `responseSchema`)
 *   2) JSON MIME output (`responseMimeType: 'application/json'`)
 *   3) Plain JSON prompt fallback
 * - Optional Direct Video Upload mode via Gemini Files API (`ai.files.upload` + wait ACTIVE + reuse URI).
 */

import fs from 'fs';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  DEFAULT_DUB_GEMINI_MODELS,
  type DubAiModelMode,
  type DubDirectVideoState,
  type DubGeminiModelOption
} from './types';
import {
  DubSecureKeyStore,
  maskSecretKey,
  type StoredGeminiPoolKey
} from './secureKeyStore';

export interface GeminiKeyCandidate {
  id: string;
  label: string;
  apiKey: string;
  maskedKey: string;
  isPrimary: boolean;
  source: 'pool' | 'settings' | 'env';
}

export interface GeminiExecutionResult {
  text: string;
  activeModelId: string;
  provider: 'gemini';
  activeKeyId: string;
  activeKeyMasked: string;
  jsonModeUsed: 'schema' | 'mime' | 'plain';
}

const recentModelFailureUntil = new Map<string, number>();

export function getConfiguredDubGeminiModels(): DubGeminiModelOption[] {
  const envModelsRaw = (process.env.DUB_GEMINI_MODELS || '').trim();
  if (!envModelsRaw) return [...DEFAULT_DUB_GEMINI_MODELS];
  const ids = envModelsRaw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) return [...DEFAULT_DUB_GEMINI_MODELS];
  const baseMap = new Map(DEFAULT_DUB_GEMINI_MODELS.map((m) => [m.id, m]));
  return ids.map((id) => {
    const existing = baseMap.get(id);
    if (existing) return existing;
    return {
      id,
      provider: 'gemini' as const,
      label: id,
      supportsVideo: true,
      description: 'Configured Gemini model'
    };
  });
}

export function getDefaultDubGeminiModelId(): string {
  const configured = (process.env.DUB_GEMINI_DEFAULT_MODEL || '').trim();
  const list = getConfiguredDubGeminiModels();
  if (configured && list.some((m) => m.id === configured)) {
    return configured;
  }
  return list[0]?.id || 'gemini-3.1-flash-lite';
}

function classifyGeminiError(err: unknown): {
  isInvalidKey: boolean;
  isQuota: boolean;
  isDailyQuota: boolean;
  isModelNotFound: boolean;
  isSchemaRejected: boolean;
  isServerOverload: boolean;
  isTimeout: boolean;
  isRetryable: boolean;
  retryAfterMs: number;
  message: string;
} {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : JSON.stringify(err || '');
  const lower = raw.toLowerCase();

  const isInvalidKey =
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied') ||
    /(?:^|[^\d])(401|403)(?:$|[^\d])/.test(lower);

  const isQuota =
    /(?:^|[^\d])429(?:$|[^\d])/.test(lower) ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests');

  const isDailyQuota =
    isQuota &&
    (lower.includes('per day') ||
      lower.includes('daily') ||
      lower.includes('rpd') ||
      lower.includes('free_tier'));

  const isModelNotFound =
    /(?:^|[^\d])404(?:$|[^\d])/.test(lower) ||
    lower.includes('not_found') ||
    lower.includes('is not found') ||
    lower.includes('not supported for generatecontent');

  const isSchemaRejected =
    lower.includes('responseschema') ||
    lower.includes('response_schema') ||
    lower.includes('json mode is not enabled') ||
    lower.includes('responsemimetype') ||
    lower.includes('controlled generation');

  const isServerOverload =
    /(?:^|[^\d])(500|502|503|504)(?:$|[^\d])/.test(lower) ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded');

  const isTransient =
    isServerOverload ||
    lower.includes('deadline') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('fetch failed');

  const isTimeout =
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('deadline');

  const retryMatch = raw.match(/retry[^\d]{0,16}(\d+(?:\.\d+)?)\s*(s|sec|seconds|ms)?/i);
  let retryAfterMs = isDailyQuota ? 6 * 60 * 60 * 1000 : 60_000;
  if (retryMatch) {
    const val = Number(retryMatch[1]);
    const unit = (retryMatch[2] || 's').toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      retryAfterMs = unit === 'ms' ? val : Math.round(val * 1000);
    }
  }

  return {
    isInvalidKey,
    isQuota,
    isDailyQuota,
    isModelNotFound,
    isSchemaRejected,
    isServerOverload,
    isTimeout,
    isRetryable: isQuota || isModelNotFound || isTransient,
    retryAfterMs,
    message: raw.slice(0, 320)
  };
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

/**
 * Verifies a single Gemini API key explicitly (on user Save/Test/Check-All action, never on redraw).
 */
export async function verifySingleGeminiKey(apiKey: string): Promise<{
  ok: boolean;
  status: 'usable' | 'invalid' | 'cooldown' | 'quota_exhausted';
  message: string;
  latencyMs: number;
}> {
  const startedAt = Date.now();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey || cleanKey.length < 12) {
    return {
      ok: false,
      status: 'invalid',
      message: 'Gemini API key is empty or invalid format.',
      latencyMs: 0
    };
  }
  try {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=3', {
      method: 'GET',
      headers: {
        'x-goog-api-key': cleanKey,
        'User-Agent': 'aistudio-build'
      },
      signal: AbortSignal.timeout(7000)
    });
    const latencyMs = Date.now() - startedAt;
    if (resp.ok) {
      return {
        ok: true,
        status: 'usable',
        message: `Gemini Key Verified (${latencyMs}ms)`,
        latencyMs
      };
    }
    const body = await resp.text().catch(() => '');
    const classified = classifyGeminiError(`HTTP ${resp.status} ${body}`);
    if (classified.isInvalidKey) {
      return {
        ok: false,
        status: 'invalid',
        message: `Invalid Gemini API key (HTTP ${resp.status})`,
        latencyMs
      };
    }
    if (classified.isQuota) {
      return {
        ok: false,
        status: classified.isDailyQuota ? 'quota_exhausted' : 'cooldown',
        message: `Gemini quota/rate limit reached (HTTP ${resp.status})`,
        latencyMs
      };
    }
    return {
      ok: false,
      status: 'cooldown',
      message: `Gemini check returned HTTP ${resp.status}`,
      latencyMs
    };
  } catch (err) {
    return {
      ok: false,
      status: 'cooldown',
      message: err instanceof Error ? err.message : 'Network error verifying Gemini key',
      latencyMs: Date.now() - startedAt
    };
  }
}

export function resolveEligibleGeminiKeys(
  keyStore: DubSecureKeyStore,
  userId: string,
  extraFallbackKeys?: {
    settingsGeminiKey?: string;
    settingsGeminiKeys?: string[];
    maxUserKeys?: number;
    allowServerEnvKey?: boolean;
  },
  nowMs = Date.now()
): GeminiKeyCandidate[] {
  const pool = keyStore.getGeminiPoolSecrets(userId);
  const candidates: GeminiKeyCandidate[] = [];
  const seen = new Set<string>();
  const userCap =
    typeof extraFallbackKeys?.maxUserKeys === 'number' && extraFallbackKeys.maxUserKeys > 0
      ? Math.min(10, Math.floor(extraFallbackKeys.maxUserKeys))
      : 10;

  // Sort primary first, then usable, then untested
  const sortedPool: StoredGeminiPoolKey[] = [...pool].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    const score = (k: StoredGeminiPoolKey) => (k.status === 'usable' ? 0 : k.status === 'untested' ? 1 : 2);
    return score(a) - score(b);
  });

  for (const k of sortedPool) {
    if (candidates.length >= userCap) break;
    if (k.status === 'invalid') continue;
    if (k.status === 'cooldown' && k.retryAfterAt && k.retryAfterAt > nowMs) continue;
    if (k.status === 'quota_exhausted' && k.dailyResetAt && k.dailyResetAt > nowMs) continue;
    if (!k.apiKey || seen.has(k.apiKey)) continue;
    seen.add(k.apiKey);
    candidates.push({
      id: k.id,
      label: k.label,
      apiKey: k.apiKey,
      maskedKey: maskSecretKey(k.apiKey),
      isPrimary: k.isPrimary,
      source: 'pool'
    });
  }

  const incomingSettingsKeys: string[] = [];
  if (Array.isArray(extraFallbackKeys?.settingsGeminiKeys)) {
    for (const raw of extraFallbackKeys.settingsGeminiKeys) {
      const trimmed = String(raw || '').trim();
      if (trimmed.length >= 12) incomingSettingsKeys.push(trimmed);
    }
  }
  const singleSettingsKey = (extraFallbackKeys?.settingsGeminiKey || '').trim();
  if (singleSettingsKey.length >= 12) {
    incomingSettingsKeys.push(singleSettingsKey);
  }

  for (let i = 0; i < incomingSettingsKeys.length; i++) {
    if (candidates.length >= userCap) break;
    const settingsKey = incomingSettingsKeys[i];
    if (!settingsKey || seen.has(settingsKey)) continue;
    seen.add(settingsKey);
    candidates.push({
      id: `settings_gemini_${i + 1}`,
      label: `Settings Gemini Key #${i + 1}`,
      apiKey: settingsKey,
      maskedKey: maskSecretKey(settingsKey),
      isPrimary: candidates.length === 0,
      source: 'settings'
    });
  }

  if (extraFallbackKeys?.allowServerEnvKey) {
    const envKey = (process.env.GEMINI_API_KEY || '').trim();
    if (envKey.length >= 12 && envKey !== 'MY_GEMINI_API_KEY' && !seen.has(envKey)) {
      seen.add(envKey);
      candidates.push({
        id: 'env_gemini_primary',
        label: 'Server Gemini Key',
        apiKey: envKey,
        maskedKey: maskSecretKey(envKey),
        isPrimary: candidates.length === 0,
        source: 'env'
      });
    }
  }

  return candidates;
}

export function resolveModelOrder(
  aiModelMode: DubAiModelMode,
  selectedModelId: string,
  requireVideo: boolean,
  nowMs = Date.now()
): { models: string[]; error?: string } {
  const configured = getConfiguredDubGeminiModels();

  if (aiModelMode === 'manual') {
    const picked = (selectedModelId || '').trim();
    if (!picked) {
      return { models: [], error: 'Manual AI Model mode requires a selected Gemini model.' };
    }
    const meta = configured.find((m) => m.id === picked);
    if (requireVideo && meta && !meta.supportsVideo) {
      return {
        models: [],
        error: `Selected model "${picked}" does not support video input. Please choose a video-capable Gemini model.`
      };
    }
    // Strictly return ONLY the selected model — NEVER silently switch in Manual mode!
    return { models: [picked] };
  }

  // Auto mode: prioritize selected/default model, push recently failed models to the back
  const eligible = configured.filter((m) => !requireVideo || m.supportsVideo);
  if (eligible.length === 0) {
    return {
      models: [],
      error: requireVideo
        ? 'No video-capable Gemini models are configured.'
        : 'No Gemini models are configured.'
    };
  }

  const preferredFirst = selectedModelId || getDefaultDubGeminiModelId();
  const sorted = [...eligible].sort((a, b) => {
    const aCooling = (recentModelFailureUntil.get(a.id) || 0) > nowMs ? 1 : 0;
    const bCooling = (recentModelFailureUntil.get(b.id) || 0) > nowMs ? 1 : 0;
    if (aCooling !== bCooling) return aCooling - bCooling;
    if (a.id === preferredFirst) return -1;
    if (b.id === preferredFirst) return 1;
    return 0;
  });

  return { models: sorted.map((m) => m.id) };
}

const TRANSLATIONS_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    translations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.INTEGER },
          text: { type: Type.STRING }
        },
        required: ['id', 'text']
      }
    },
    storyNotes: { type: Type.STRING }
  },
  required: ['translations']
};

export interface RunGeminiTextOptions {
  keyStore: DubSecureKeyStore;
  userId: string;
  prompt: string;
  aiModelMode: DubAiModelMode;
  selectedModelId: string;
  expectJson: boolean;
  directVideoFile?: { fileUri: string; mimeType: string };
  preferredKeyId?: string;
  settingsGeminiKey?: string;
  settingsGeminiKeys?: string[];
  maxUserKeys?: number;
  allowServerEnvKey?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  onAttempt?: (info: {
    modelId: string;
    modelIndex: number;
    totalModels: number;
    keyMasked: string;
    jsonMode: 'schema' | 'mime' | 'plain';
    attemptCount: number;
  }) => void;
  /** Optional dependency injection for unit testing */
  invokeModelFn?: (params: {
    apiKey: string;
    modelId: string;
    prompt: string;
    jsonMode: 'schema' | 'mime' | 'plain';
    directVideoFile?: { fileUri: string; mimeType: string };
  }) => Promise<string>;
}

/**
 * Executes a Gemini generation call respecting Auto vs Manual model rules,
 * key-pool rotation, cooldowns, and 3-tier JSON output fallback (schema -> mime -> plain).
 */
export async function executeDubGeminiCall(
  options: RunGeminiTextOptions
): Promise<GeminiExecutionResult> {
  const requireVideo = Boolean(options.directVideoFile?.fileUri);
  const { models, error: modelErr } = resolveModelOrder(
    options.aiModelMode,
    options.selectedModelId,
    requireVideo
  );
  if (modelErr || models.length === 0) {
    throw new Error(modelErr || 'No Gemini model available.');
  }

  let keys = resolveEligibleGeminiKeys(options.keyStore, options.userId, {
    settingsGeminiKey: options.settingsGeminiKey,
    settingsGeminiKeys: options.settingsGeminiKeys,
    maxUserKeys: options.maxUserKeys,
    allowServerEnvKey: options.allowServerEnvKey
  });

  if (options.preferredKeyId) {
    const prefIdx = keys.findIndex((k) => k.id === options.preferredKeyId);
    if (prefIdx > 0) {
      keys = [keys[prefIdx], ...keys.slice(0, prefIdx), ...keys.slice(prefIdx + 1)];
    }
  }

  if (keys.length === 0) {
    throw new Error(
      'No usable Gemini API key is configured. Settings ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပေးပါ။'
    );
  }

  const jsonModes: Array<'schema' | 'mime' | 'plain'> = options.expectJson
    ? ['schema', 'mime', 'plain']
    : ['plain'];

  let lastErrorMsg = 'Gemini request failed.';
  let lastModelId = models[0];
  let attemptCount = 0;
  const perAttemptTimeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : options.directVideoFile?.fileUri
        ? 95_000
        : 40_000;

  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const modelId = models[mIdx];
    lastModelId = modelId;
    let modelNotFound = false;
    let modelTimedOut = false;
    let modelServerOverloaded = false;
    const manualMaxPasses = options.aiModelMode === 'manual' ? 3 : 1;

    for (let manualPass = 0; manualPass < manualMaxPasses; manualPass++) {
      if (manualPass > 0) {
        if (options.signal?.aborted) {
          throw new Error('Gemini script generation was cancelled.');
        }
        await new Promise((r) => setTimeout(r, 1400 * manualPass));
      }
      let sawServerOverloadOnPass = false;

      for (const keyCandidate of keys) {
        if (options.signal?.aborted) {
          throw new Error('Gemini script generation was cancelled.');
        }

        for (let jmIdx = 0; jmIdx < jsonModes.length; jmIdx++) {
          const jsonMode = jsonModes[jmIdx];
          attemptCount += 1;
          try {
            options.onAttempt?.({
              modelId,
              modelIndex: mIdx,
              totalModels: models.length,
              keyMasked: keyCandidate.maskedKey,
              jsonMode,
              attemptCount
            });
          } catch {}

          let timer: ReturnType<typeof setTimeout> | null = null;
          try {
            let rawText: string;
            if (options.invokeModelFn) {
              rawText = await options.invokeModelFn({
                apiKey: keyCandidate.apiKey,
                modelId,
                prompt: options.prompt,
                jsonMode,
                directVideoFile: options.directVideoFile
              });
            } else {
              const ai = createGeminiClient(keyCandidate.apiKey);
              const contents = options.directVideoFile?.fileUri
                ? {
                    parts: [
                      {
                        fileData: {
                          fileUri: options.directVideoFile.fileUri,
                          mimeType: options.directVideoFile.mimeType || 'video/mp4'
                        }
                      },
                      { text: options.prompt }
                    ]
                  }
                : options.prompt;

              const supportsThinkingLow =
                modelId === 'gemini-4-hydrogen' ||
                modelId === 'gemini-4-argon' ||
                modelId === 'gemini-3.1-flash-lite' ||
                modelId === 'gemini-3.8-flash';

              const config: Record<string, unknown> = {
                ...(supportsThinkingLow ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {})
              };
              if (jsonMode === 'schema') {
                config.responseMimeType = 'application/json';
                config.responseSchema = TRANSLATIONS_RESPONSE_SCHEMA;
              } else if (jsonMode === 'mime') {
                config.responseMimeType = 'application/json';
              }

              const resp = await Promise.race([
                ai.models.generateContent({
                  model: modelId,
                  contents,
                  ...(Object.keys(config).length > 0 ? { config } : {})
                }),
                new Promise<never>((_, reject) => {
                  if (options.signal?.aborted) {
                    reject(new Error('Gemini script generation was cancelled.'));
                    return;
                  }
                  const onAbort = () => reject(new Error('Gemini script generation was cancelled.'));
                  options.signal?.addEventListener('abort', onAbort, { once: true });
                  timer = setTimeout(
                    () => {
                      options.signal?.removeEventListener('abort', onAbort);
                      reject(
                        new Error(
                          `Gemini request (${modelId}) timed out after ${Math.round(perAttemptTimeoutMs / 1000)}s`
                        )
                      );
                    },
                    perAttemptTimeoutMs
                  );
                })
              ]);
              rawText = String(resp.text ?? '').trim();
            }

            if (!rawText) {
              throw new Error(`Model ${modelId} returned an empty response.`);
            }

            if (keyCandidate.source === 'pool') {
              options.keyStore.updateGeminiKeyStatus(options.userId, keyCandidate.id, {
                status: 'usable',
                lastCheckedAt: Date.now(),
                lastError: null,
                retryAfterAt: null
              });
            }

            return {
              text: rawText,
              activeModelId: modelId,
              provider: 'gemini',
              activeKeyId: keyCandidate.id,
              activeKeyMasked: keyCandidate.maskedKey,
              jsonModeUsed: jsonMode
            };
          } catch (err) {
            if (options.signal?.aborted) {
              throw new Error('Gemini script generation was cancelled.');
            }
            const info = classifyGeminiError(err);
            lastErrorMsg = `[provider=gemini, model=${modelId}] ${info.message}`;

            // Structured JSON rejected -> fall back to JSON MIME, then plain JSON prompt on same model & key
            if (info.isSchemaRejected && jmIdx + 1 < jsonModes.length) {
              continue;
            }

            if (info.isInvalidKey) {
              if (keyCandidate.source === 'pool') {
                options.keyStore.updateGeminiKeyStatus(options.userId, keyCandidate.id, {
                  status: 'invalid',
                  lastCheckedAt: Date.now(),
                  lastError: info.message
                });
              }
              break; // try next key
            }

            if (info.isQuota) {
              if (keyCandidate.source === 'pool') {
                const now = Date.now();
                options.keyStore.updateGeminiKeyStatus(options.userId, keyCandidate.id, {
                  status: info.isDailyQuota ? 'quota_exhausted' : 'cooldown',
                  retryAfterAt: now + info.retryAfterMs,
                  dailyResetAt: info.isDailyQuota ? now + 24 * 60 * 60 * 1000 : null,
                  lastCheckedAt: now,
                  lastError: info.message
                });
              }
              break; // rotate to next key
            }

            if (info.isModelNotFound) {
              recentModelFailureUntil.set(modelId, Date.now() + 5 * 60 * 1000);
              modelNotFound = true;
              break;
            }

            if (info.isServerOverload) {
              sawServerOverloadOnPass = true;
              recentModelFailureUntil.set(modelId, Date.now() + 2 * 60 * 1000);
              // In Auto mode, 503/overloaded is model-wide: switch immediately to next fallback model
              if (options.aiModelMode !== 'manual') {
                modelServerOverloaded = true;
              }
              break;
            }

            if (info.isTimeout || info.isRetryable) {
              recentModelFailureUntil.set(modelId, Date.now() + 60_000);
              if (info.isTimeout) modelTimedOut = true;
              break;
            }

            // Non-retryable error in Manual mode -> surface immediately with model & provider info
            if (options.aiModelMode === 'manual') {
              throw new Error(lastErrorMsg);
            }
            break;
          } finally {
            if (timer) clearTimeout(timer);
          }
        }

        if (modelNotFound || modelTimedOut || modelServerOverloaded) break;
      }

      if (!sawServerOverloadOnPass) break;
    }

    // In Manual mode, NEVER switch to another model
    if (options.aiModelMode === 'manual') {
      throw new Error(
        `Manual model "${lastModelId}" failed (provider: gemini). Manual mode will not switch models automatically. Auto Model သို့ပြန်ပြောင်းသုံးပါ။ ${lastErrorMsg}`
      );
    }
  }

  throw new Error(`All configured Gemini models/keys failed. Last error: ${lastErrorMsg}`);
}

/**
 * Optional Direct Video Upload mode via Gemini Files API.
 * Uploads the video once, waits until `state === 'ACTIVE'`, and reuses the active fileUri on retries.
 */
export async function ensureGeminiUploadedVideoFile(params: {
  keyStore: DubSecureKeyStore;
  userId: string;
  videoFilePath: string;
  mimeType?: string;
  existingDirectVideo?: DubDirectVideoState;
  settingsGeminiKey?: string;
  settingsGeminiKeys?: string[];
  maxUserKeys?: number;
  allowServerEnvKey?: boolean;
  signal?: AbortSignal;
  onStatus?: (status: DubDirectVideoState['uploadStatus'], detail: string) => void;
}): Promise<DubDirectVideoState & { activeKeyId: string }> {
  const keys = resolveEligibleGeminiKeys(params.keyStore, params.userId, {
    settingsGeminiKey: params.settingsGeminiKey,
    settingsGeminiKeys: params.settingsGeminiKeys,
    maxUserKeys: params.maxUserKeys,
    allowServerEnvKey: params.allowServerEnvKey
  });
  if (keys.length === 0) {
    throw new Error('No usable Gemini API key available for Direct Video upload.');
  }

  // Reuse existing active Gemini file URI if not expired and its uploader key is still eligible
  if (
    params.existingDirectVideo?.fileUri &&
    params.existingDirectVideo.uploadStatus === 'active' &&
    (!params.existingDirectVideo.expiresAt || params.existingDirectVideo.expiresAt > Date.now() + 60_000)
  ) {
    const prevKeyId = params.existingDirectVideo.activeKeyId;
    const matchingKey = prevKeyId ? keys.find((k) => k.id === prevKeyId) : keys[0];
    if (matchingKey) {
      return {
        ...params.existingDirectVideo,
        cleanupStatus: 'retained_for_retry',
        activeKeyId: matchingKey.id
      };
    }
  }

  if (!fs.existsSync(params.videoFilePath)) {
    throw new Error('Source video file not found for Gemini Direct Video upload.');
  }

  const mimeType = params.mimeType || 'video/mp4';
  let lastUploadErr: unknown = null;

  for (const chosenKey of keys) {
    if (params.signal?.aborted) {
      throw new Error('Gemini Direct Video upload cancelled.');
    }
    const ai = createGeminiClient(chosenKey.apiKey);
    try {
      params.onStatus?.('uploading', `Uploading video to Gemini Files API (${chosenKey.maskedKey})...`);

      const uploaded = await ai.files.upload({
        file: params.videoFilePath,
        config: { mimeType }
      });

      if (!uploaded?.name || !uploaded?.uri) {
        throw new Error('Gemini Files API did not return a valid file URI.');
      }

      params.onStatus?.('processing', 'Waiting for Gemini video processing to become ACTIVE...');

      const deadline = Date.now() + 10 * 60 * 1000;
      let fileState = String(uploaded.state || 'PROCESSING').toUpperCase();
      let finalUri = uploaded.uri;
      const finalName = uploaded.name;

      while (fileState !== 'ACTIVE') {
        if (params.signal?.aborted) {
          throw new Error('Gemini Direct Video upload cancelled.');
        }
        if (fileState === 'FAILED') {
          throw new Error('Gemini Files API failed to process the uploaded video.');
        }
        if (Date.now() > deadline) {
          throw new Error('Timed out waiting for Gemini Files API video to become ACTIVE.');
        }
        await new Promise((r) => setTimeout(r, 3000));
        const check = await ai.files.get({ name: finalName });
        fileState = String(check?.state || 'PROCESSING').toUpperCase();
        if (check?.uri) finalUri = check.uri;
      }

      const now = Date.now();
      params.onStatus?.('active', 'Video is ACTIVE on Gemini Files API.');

      return {
        enabled: true,
        fileUri: finalUri,
        fileName: finalName,
        mimeType,
        uploadStatus: 'active',
        uploadedAt: now,
        expiresAt: now + 46 * 60 * 60 * 1000, // 46h safe margin before 48h Gemini Files expiry
        cleanupStatus: 'retained_for_retry',
        activeKeyId: chosenKey.id
      };
    } catch (err) {
      lastUploadErr = err;
      if (params.signal?.aborted) {
        throw new Error('Gemini Direct Video upload cancelled.');
      }
      const info = classifyGeminiError(err);
      if (info.isInvalidKey && chosenKey.source === 'pool') {
        params.keyStore.updateGeminiKeyStatus(params.userId, chosenKey.id, {
          status: 'invalid',
          lastCheckedAt: Date.now(),
          lastError: info.message
        });
      } else if (info.isQuota && chosenKey.source === 'pool') {
        const now = Date.now();
        params.keyStore.updateGeminiKeyStatus(params.userId, chosenKey.id, {
          status: info.isDailyQuota ? 'quota_exhausted' : 'cooldown',
          retryAfterAt: now + info.retryAfterMs,
          dailyResetAt: info.isDailyQuota ? now + 24 * 60 * 60 * 1000 : null,
          lastCheckedAt: now,
          lastError: info.message
        });
      }
      if (!info.isInvalidKey && !info.isRetryable) {
        throw err;
      }
    }
  }

  throw lastUploadErr instanceof Error
    ? lastUploadErr
    : new Error('Gemini Files API video upload failed across all keys.');
}
