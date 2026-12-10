/**
 * ORIGINAL RECAP AUTO FLOW — Isolated Admin Panel API Key Pool & Auto-Rotate Module
 *
 * Reads the Admin Panel Gemini API Key Pool (`/tmp/sw_recap_jobs/admin_api_key_pool.json`),
 * prioritizes Admin-added Gemini keys over env defaults, distributes requests round-robin,
 * and automatically rotates to the next healthy key on 429 quota / rate-limit / 401 invalid
 * / 503 overload errors while keeping pool usage & cooldown status synchronized.
 */

import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import {
  getPoolDateKey,
  maskApiKeyString,
  isApiKeyQuotaOrLimitError,
  selectNextHealthyPoolKey,
  recordPoolKeyOutcome,
  type AdminApiKeyRecord
} from '../utils/recapEngine.ts';

export const ADMIN_API_KEY_POOL_FILE = '/tmp/sw_recap_jobs/admin_api_key_pool.json';
export const PRO_DIRECTOR_ADMIN_POOL_EMAIL = 'aungkyawbk96@gmail.com';

export function isProDirectorAdminPoolEmail(email?: string | null): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  const envRaw = String(process.env.PRO_DIRECTOR_ADMIN_POOL_EMAILS || '').trim();
  if (envRaw) {
    const allowed = envRaw
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (allowed.length > 0) {
      return allowed.includes(normalized);
    }
  }
  return normalized === PRO_DIRECTOR_ADMIN_POOL_EMAIL;
}

export interface OriginalRecapPoolState {
  keys: AdminApiKeyRecord[];
  geminiCursor: number;
  groqCursor: number;
  totalFailovers: number;
}

export interface KeyPoolExecutionOptions {
  poolFilePath?: string;
  envGeminiApiKey?: string;
  envGeminiApiKeys?: string;
  userGeminiApiKeys?: string[];
  /**
   * When false, strictly forbids using Admin Panel API Key Pool or server env Gemini keys.
   * Only the caller's own `userGeminiApiKeys` may be used.
   */
  allowAdminPool?: boolean;
  maxTransientRetriesPerKey?: number;
  transientRetryDelayMs?: number;
  /**
   * When true, per-model 429/quota errors still rotate across keys in memory for the current
   * model call without persisting a global 24h cooldown to the Admin Panel pool, allowing
   * subsequent fallback models (which have independent Gemini quota buckets) to reuse the same key.
   * Invalid key errors (401/API_KEY_INVALID) are always persisted immediately.
   */
  skipPoolCooldownOnQuota?: boolean;
  /**
   * When true (another model is available in the fallback chain), immediately surface
   * transient 503/overload responses to the caller so it can switch to the next model
   * on the same healthy key instead of waiting through retries or falling into env keys.
   */
  fastFallbackOnTransientOverload?: boolean;
  /**
   * Optional Gemini REST API version override (e.g. 'v1beta' required for TTS speechConfig/speechMetadata
   * because @google/genai >= 3.5 defaults to 'v1').
   */
  apiVersion?: string;
  /**
   * Optional model identifier used to track per-model in-memory quota cooldowns (e.g. Gemini TTS 10/day
   * Free Tier cap) without marking the underlying API key as globally cooled-down for text/video models.
   */
  modelName?: string;
  /**
   * When all keys for `modelName` are only resting on a short per-minute (RPM) cooldown that expires
   * within this threshold (ms), briefly wait for the soonest key to recover and retry once instead of
   * immediately exhausting the model.
   */
  waitForShortRpmCooldownMs?: number;
  nowMs?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  onRotate?: (info: {
    failedLabel: string;
    failedMaskedKey: string;
    reason: string;
    nextLabel: string | null;
    cooldownMs: number;
  }) => void;
}

const perModelKeyQuotaCooldownUntil = new Map<string, number>();

export function clearPerModelKeyQuotaCooldowns(): void {
  perModelKeyQuotaCooldownUntil.clear();
}

export function isKeyCoolingDownForModel(
  modelName: string | undefined,
  keyId: string,
  nowMs = Date.now()
): boolean {
  if (!modelName) return false;
  const k = `${modelName}::${keyId}`;
  const until = perModelKeyQuotaCooldownUntil.get(k);
  if (!until) return false;
  if (until <= nowMs) {
    perModelKeyQuotaCooldownUntil.delete(k);
    return false;
  }
  return true;
}

export function markKeyCooldownForModel(
  modelName: string | undefined,
  keyId: string,
  cooldownMs: number,
  nowMs = Date.now()
): void {
  if (!modelName || cooldownMs <= 0) return;
  perModelKeyQuotaCooldownUntil.set(`${modelName}::${keyId}`, nowMs + cooldownMs);
}

export function getSoonestModelCooldownRemainingMs(
  modelName: string | undefined,
  keyIds: readonly string[],
  nowMs = Date.now()
): number | null {
  if (!modelName || keyIds.length === 0) return null;
  let minRem: number | null = null;
  for (const id of keyIds) {
    const until = perModelKeyQuotaCooldownUntil.get(`${modelName}::${id}`);
    if (!until || until <= nowMs) continue;
    const rem = until - nowMs;
    if (minRem === null || rem < minRem) {
      minRem = rem;
    }
  }
  return minRem;
}

export function parseGeminiApiKeyList(raw?: string | string[]): string[] {
  const parts = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\r\n,;\s]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const cleaned = String(part || '').trim();
    if (cleaned.length >= 12 && cleaned !== 'MY_GEMINI_API_KEY' && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

export function isTransientGeminiOverloadError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err || '');
  const lower = raw.toLowerCase();
  return (
    /(?:^|[^\d])(500|502|503|504)(?:$|[^\d])/.test(lower) ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('internal error') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('deadline exceeded') ||
    lower.includes('ai timeout after') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('socket hang up')
  );
}

export function isModelNotAvailableError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err || '');
  const lower = raw.toLowerCase();
  return (
    /(?:^|[^\d])404(?:$|[^\d])/.test(lower) ||
    lower.includes('not_found') ||
    lower.includes('model not found') ||
    lower.includes('is not found for api version') ||
    lower.includes('is not supported for generatecontent') ||
    lower.includes('not supported for this api')
  );
}

export function isModelFallbackEligibleError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err || '');
  const lower = raw.toLowerCase();
  const errInfo = isApiKeyQuotaOrLimitError(err);
  if (errInfo.isInvalidKey) return false;
  if (errInfo.shouldRotate) return true;
  if (raw.includes('Admin Panel pool') && !lower.includes('api_key_invalid')) {
    return true;
  }
  if (
    lower.includes('tts returned no audio data') ||
    lower.includes('no audio data') ||
    lower.includes('invalid or zero duration')
  ) {
    return true;
  }
  return isTransientGeminiOverloadError(err) || isModelNotAvailableError(err);
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildEnvGeminiSeedKeys(
  envGeminiApiKey?: string,
  envGeminiApiKeys?: string,
  nowMs = Date.now()
): AdminApiKeyRecord[] {
  const rawList = [
    envGeminiApiKey ?? process.env.GEMINI_API_KEY ?? '',
    ...(envGeminiApiKeys ?? process.env.GEMINI_API_KEYS ?? '').split(/[\r\n,;\s]+/)
  ]
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s !== 'MY_GEMINI_API_KEY');

  const seen = new Set<string>();
  const seeds: AdminApiKeyRecord[] = [];
  rawList.forEach((keyVal, idx) => {
    if (seen.has(keyVal)) return;
    seen.add(keyVal);
    seeds.push({
      id: idx === 0 ? 'env_gemini_1' : `env_gemini_${idx + 1}`,
      provider: 'gemini',
      label: idx === 0 ? 'Env Gemini Key #1' : `Env Gemini Key #${idx + 1}`,
      apiKey: keyVal,
      maskedKey: maskApiKeyString(keyVal),
      enabled: true,
      status: 'healthy',
      cooldownUntil: 0,
      usageCount: 0,
      dailyUsageCount: 0,
      dailyDateKey: getPoolDateKey(nowMs),
      failoverCount: 0,
      addedAt: nowMs,
      isEnvDefault: true
    });
  });
  return seeds;
}

export function loadOriginalRecapGeminiPoolState(
  options?: Pick<KeyPoolExecutionOptions, 'poolFilePath' | 'envGeminiApiKey' | 'envGeminiApiKeys' | 'nowMs'>
): OriginalRecapPoolState {
  const poolFile = options?.poolFilePath || ADMIN_API_KEY_POOL_FILE;
  const now = options?.nowMs ? options.nowMs() : Date.now();

  let state: OriginalRecapPoolState = {
    keys: [],
    geminiCursor: 0,
    groqCursor: 0,
    totalFailovers: 0
  };

  try {
    if (fs.existsSync(poolFile)) {
      const parsed = JSON.parse(fs.readFileSync(poolFile, 'utf-8'));
      if (parsed && Array.isArray(parsed.keys)) {
        state = {
          keys: parsed.keys,
          geminiCursor: Number(parsed.geminiCursor) || 0,
          groqCursor: Number(parsed.groqCursor) || 0,
          totalFailovers: Number(parsed.totalFailovers) || 0
        };
      }
    }
  } catch {
    // Fallback cleanly to env seed keys if pool file is unreadable
  }

  // Auto-restore expired cooldown keys
  let changed = false;
  state.keys = state.keys.map((k) => {
    if (k.provider === 'gemini' && k.status === 'cooldown' && k.cooldownUntil <= now) {
      changed = true;
      return {
        ...k,
        status: 'healthy' as const,
        cooldownUntil: 0,
        lastError: undefined
      };
    }
    return k;
  });

  // Append env fallback keys only if not already represented in Admin Pool
  const envSeeds = buildEnvGeminiSeedKeys(options?.envGeminiApiKey, options?.envGeminiApiKeys, now);
  for (const seed of envSeeds) {
    if (!state.keys.some((k) => k.provider === 'gemini' && k.apiKey === seed.apiKey)) {
      state.keys.push(seed);
      changed = true;
    }
  }

  if (changed && fs.existsSync(path.dirname(poolFile))) {
    saveOriginalRecapGeminiPoolState(state, poolFile);
  }

  return state;
}

export function saveOriginalRecapGeminiPoolState(
  state: OriginalRecapPoolState,
  poolFilePath = ADMIN_API_KEY_POOL_FILE
): void {
  try {
    const dir = path.dirname(poolFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(poolFilePath, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // Non-fatal persistence error; in-memory rotation still proceeds
  }
}

/**
 * Selects the next Gemini key with Admin Panel priority:
 * 1. Healthy enabled Admin Panel keys (`!isEnvDefault`), round-robin by `geminiCursor`.
 * 2. Healthy enabled env fallback keys (`isEnvDefault`), if no healthy Admin key remains.
 * 3. Soonest-expiring cooldown key only if all keys are currently resting and haven't been tried yet.
 */
export function pickNextOriginalRecapGeminiKey(
  state: OriginalRecapPoolState,
  triedIds: Set<string>,
  nowMs = Date.now(),
  transientUserKeys: AdminApiKeyRecord[] = []
): { selected: AdminApiKeyRecord | null; nextCursor: number; updatedKeys: AdminApiKeyRecord[] } {
  const refreshedKeys = state.keys.map((k) => {
    if (k.provider === 'gemini' && k.status === 'cooldown' && k.cooldownUntil <= nowMs) {
      return { ...k, status: 'healthy' as const, cooldownUntil: 0, lastError: undefined };
    }
    return k;
  });

  const enabledPoolGemini = refreshedKeys.filter(
    (k) => k.provider === 'gemini' && k.enabled && k.apiKey.trim().length >= 12 && !triedIds.has(k.id)
  );
  const availableUserKeys = transientUserKeys.filter(
    (k) => k.enabled && k.apiKey.trim().length >= 12 && !triedIds.has(k.id)
  );

  if (enabledPoolGemini.length === 0 && availableUserKeys.length === 0) {
    return { selected: null, nextCursor: state.geminiCursor, updatedKeys: refreshedKeys };
  }

  // Tier 1: Healthy Admin Panel added keys (`!isEnvDefault`), round-robin
  const healthyAdminKeys = enabledPoolGemini.filter((k) => !k.isEnvDefault && k.status === 'healthy');
  if (healthyAdminKeys.length > 0) {
    const pick = selectNextHealthyPoolKey(healthyAdminKeys, 'gemini', state.geminiCursor, nowMs);
    if (pick.selected) {
      return {
        selected: pick.selected,
        nextCursor: pick.nextCursor,
        updatedKeys: refreshedKeys
      };
    }
  }

  // Tier 2: User Settings Gemini API key(s) (used immediately when Admin Pool has no healthy admin key, e.g. Free/Preview)
  if (availableUserKeys.length > 0) {
    return {
      selected: availableUserKeys[0],
      nextCursor: state.geminiCursor,
      updatedKeys: refreshedKeys
    };
  }

  // Tier 3: Healthy server env fallback keys (`isEnvDefault`)
  const healthyEnvKeys = enabledPoolGemini.filter((k) => k.isEnvDefault && k.status === 'healthy');
  if (healthyEnvKeys.length > 0) {
    const pick = selectNextHealthyPoolKey(healthyEnvKeys, 'gemini', state.geminiCursor, nowMs);
    if (pick.selected) {
      return {
        selected: pick.selected,
        nextCursor: pick.nextCursor,
        updatedKeys: refreshedKeys
      };
    }
  }

  // Tier 4: Soonest-expiring cooldown key (Admin first, then Env)
  const coolingKeys = enabledPoolGemini
    .filter((k) => k.status === 'cooldown')
    .sort((a, b) => {
      if (Boolean(a.isEnvDefault) !== Boolean(b.isEnvDefault)) {
        return a.isEnvDefault ? 1 : -1;
      }
      return a.cooldownUntil - b.cooldownUntil;
    });

  if (coolingKeys.length > 0) {
    return {
      selected: coolingKeys[0],
      nextCursor: (state.geminiCursor + 1) % Math.max(1, enabledPoolGemini.length),
      updatedKeys: refreshedKeys
    };
  }

  return { selected: null, nextCursor: state.geminiCursor, updatedKeys: refreshedKeys };
}

/**
 * Executes an async Gemini operation using the Admin Panel API Key Pool + optional
 * Settings user Gemini key(s) with automatic round-robin + failover rotation across all keys.
 */
export async function executeOriginalRecapWithGeminiKeyPool<T>(
  runner: (ai: GoogleGenAI, keyRec: AdminApiKeyRecord) => Promise<T>,
  options?: KeyPoolExecutionOptions
): Promise<{ result: T; keyRec: AdminApiKeyRecord }> {
  const poolFile = options?.poolFilePath || ADMIN_API_KEY_POOL_FILE;
  const getNow = options?.nowMs || (() => Date.now());
  const doSleep = options?.sleepFn || sleepMs;
  const allowAdminPool = options?.allowAdminPool !== false;

  const emptyPoolState = (): OriginalRecapPoolState => ({
    keys: [],
    geminiCursor: 0,
    groqCursor: 0,
    totalFailovers: 0
  });

  const initialState = allowAdminPool ? loadOriginalRecapGeminiPoolState(options) : emptyPoolState();
  const poolKeySet = new Set(
    initialState.keys.filter((k) => k.provider === 'gemini').map((k) => k.apiKey.trim())
  );
  const nowInit = getNow();
  const transientUserKeys: AdminApiKeyRecord[] = parseGeminiApiKeyList(options?.userGeminiApiKeys)
    .filter((rawKey) => !allowAdminPool || !poolKeySet.has(rawKey))
    .map((rawKey, idx) => ({
      id: `user_settings_gemini_${idx + 1}`,
      provider: 'gemini' as const,
      label: idx === 0 ? 'Settings Gemini Key' : `Settings Gemini Key #${idx + 1}`,
      apiKey: rawKey,
      maskedKey: maskApiKeyString(rawKey),
      enabled: true,
      status: 'healthy' as const,
      cooldownUntil: 0,
      usageCount: 0,
      dailyUsageCount: 0,
      dailyDateKey: getPoolDateKey(nowInit),
      failoverCount: 0,
      addedAt: nowInit,
      isEnvDefault: false
    }));

  const enabledPoolCount = allowAdminPool
    ? initialState.keys.filter(
        (k) => k.provider === 'gemini' && k.enabled && k.apiKey.trim().length >= 12
      ).length
    : 0;
  const totalKeyCount = enabledPoolCount + transientUserKeys.length;

  if (totalKeyCount === 0) {
    throw new Error(
      allowAdminPool
        ? 'No enabled Gemini API keys found in Admin Panel pool, Settings, or server environment. Please add a Gemini API key in Settings or Admin Panel.'
        : 'Pro Director Flow အသုံးပြုရန် Settings ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပေးပါ။ (Admin Panel API Key များကို သတ်မှတ်ထားသော Admin Gmail တစ်ခုတည်းသာ အသုံးပြုနိုင်ပါသည်)'
    );
  }

  const maxAttempts = Math.min(Math.max(1, totalKeyCount), 200);
  const maxTransientRetriesPerKey = Math.max(0, options?.maxTransientRetriesPerKey ?? 2);
  const baseTransientDelayMs = Math.max(0, options?.transientRetryDelayMs ?? 1500);
  const triedIds = new Set<string>();
  const modelCooldownKey = options?.skipPoolCooldownOnQuota ? options?.modelName : undefined;
  const allCandidateIds = [
    ...initialState.keys.filter((k) => k.provider === 'gemini' && k.enabled).map((k) => k.id),
    ...transientUserKeys.map((k) => k.id)
  ];

  const markCoolingKeysTried = (checkNow: number) => {
    if (!modelCooldownKey) return;
    for (const id of allCandidateIds) {
      if (isKeyCoolingDownForModel(modelCooldownKey, id, checkNow)) {
        triedIds.add(id);
      }
    }
  };
  markCoolingKeysTried(getNow());

  // If every key for this model is only in a brief RPM cooldown (e.g. 3 RPM burst on Gemini TTS),
  // wait briefly for the soonest key to recover instead of immediately failing over out of Gemini Pro!
  if (
    modelCooldownKey &&
    options?.waitForShortRpmCooldownMs &&
    options.waitForShortRpmCooldownMs > 0 &&
    triedIds.size >= allCandidateIds.length &&
    allCandidateIds.length > 0
  ) {
    const soonestRem = getSoonestModelCooldownRemainingMs(
      modelCooldownKey,
      allCandidateIds,
      getNow()
    );
    if (soonestRem !== null && soonestRem <= options.waitForShortRpmCooldownMs) {
      const waitMs = Math.min(options.waitForShortRpmCooldownMs, Math.max(500, soonestRem + 250));
      console.info(
        `[OriginalRecap KeyPool] All keys for ${modelCooldownKey} are in short RPM rest; waiting ${Math.round(waitMs / 1000)}s to resume Gemini Pro...`
      );
      await doSleep(waitMs);
      triedIds.clear();
      markCoolingKeysTried(getNow());
    }
  }

  let lastError: unknown = null;
  let waitedForRpmOnce = false;

  for (let attempt = 0; attempt < maxAttempts + 1; attempt++) {
    const nowMs = getNow();
    const state = allowAdminPool ? loadOriginalRecapGeminiPoolState(options) : emptyPoolState();
    const { selected, nextCursor, updatedKeys } = pickNextOriginalRecapGeminiKey(
      state,
      triedIds,
      nowMs,
      transientUserKeys
    );
    state.keys = updatedKeys;

    if (!selected) {
      // If we exhausted keys purely on short RPM bursts during this loop, wait once and retry
      if (
        !waitedForRpmOnce &&
        modelCooldownKey &&
        options?.waitForShortRpmCooldownMs &&
        options.waitForShortRpmCooldownMs > 0
      ) {
        const soonestRem = getSoonestModelCooldownRemainingMs(
          modelCooldownKey,
          allCandidateIds,
          getNow()
        );
        if (soonestRem !== null && soonestRem <= options.waitForShortRpmCooldownMs) {
          waitedForRpmOnce = true;
          const waitMs = Math.min(options.waitForShortRpmCooldownMs, Math.max(500, soonestRem + 250));
          console.info(
            `[OriginalRecap KeyPool] Waiting ${Math.round(waitMs / 1000)}s for ${modelCooldownKey} RPM window reset...`
          );
          await doSleep(waitMs);
          triedIds.clear();
          markCoolingKeysTried(getNow());
          attempt = -1;
          continue;
        }
      }
      break;
    }

    const isTransientUserKey = selected.id.startsWith('user_settings_gemini_');
    triedIds.add(selected.id);
    if (allowAdminPool && !isTransientUserKey) {
      state.geminiCursor = nextCursor;
      saveOriginalRecapGeminiPoolState(state, poolFile);
    }

    const ai = new GoogleGenAI({
      apiKey: selected.apiKey,
      ...(options?.apiVersion ? { apiVersion: options.apiVersion } : {}),
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });

    let shouldRotateToNextKey = false;
    for (let transientTry = 0; transientTry <= maxTransientRetriesPerKey; transientTry++) {
      try {
        const result = await runner(ai, selected);
        if (allowAdminPool && !isTransientUserKey) {
          const latest = loadOriginalRecapGeminiPoolState(options);
          latest.keys = latest.keys.map((k) =>
            k.id === selected.id ? recordPoolKeyOutcome(k, { ok: true, nowMs: getNow() }) : k
          );
          saveOriginalRecapGeminiPoolState(latest, poolFile);
        }
        return { result, keyRec: selected };
      } catch (err) {
        lastError = err;
        const errInfo = isApiKeyQuotaOrLimitError(err);
        const latest = allowAdminPool ? loadOriginalRecapGeminiPoolState(options) : emptyPoolState();
        const failNowMs = getNow();

        if (errInfo.shouldRotate) {
          const shouldPersistCooldown =
            allowAdminPool &&
            !isTransientUserKey &&
            (errInfo.isInvalidKey || !options?.skipPoolCooldownOnQuota);
          if (shouldPersistCooldown) {
            latest.keys = latest.keys.map((k) =>
              k.id === selected.id
                ? recordPoolKeyOutcome(k, { ok: false, error: err, nowMs: failNowMs })
                : k
            );
            latest.totalFailovers = (latest.totalFailovers || 0) + 1;
            saveOriginalRecapGeminiPoolState(latest, poolFile);
          } else if (modelCooldownKey && !errInfo.isInvalidKey) {
            // Isolate per-model quota exhaustion (e.g. Gemini TTS 10/day Free Tier cap or 3 RPM burst)
            // in memory without poisoning the key for Stage 1-7 text/video analysis!
            // Keep per-minute RPM cooldowns short (22s) so Gemini Pro recovers instead of dropping out;
            // keep daily RPD cooldowns at 15m so exhausted daily keys are skipped immediately.
            const isShortRpmBurst = errInfo.cooldownMs > 0 && errInfo.cooldownMs <= 90_000;
            const modelRestMs = isShortRpmBurst
              ? 22_000
              : Math.min(errInfo.cooldownMs || 15 * 60_000, 15 * 60_000);
            markKeyCooldownForModel(modelCooldownKey, selected.id, modelRestMs, failNowMs);
          }

          const nextPreview = pickNextOriginalRecapGeminiKey(
            latest,
            triedIds,
            failNowMs,
            transientUserKeys
          );
          options?.onRotate?.({
            failedLabel: selected.label,
            failedMaskedKey: selected.maskedKey,
            reason: errInfo.reason,
            nextLabel: nextPreview.selected ? nextPreview.selected.label : null,
            cooldownMs: shouldPersistCooldown ? errInfo.cooldownMs : 0
          });
          console.info(
            `[OriginalRecap KeyPool] ${selected.label} (${selected.maskedKey}) hit limit (${errInfo.reason}); auto-rotating to ${nextPreview.selected ? nextPreview.selected.label : 'next fallback model / no remaining key'}...`
          );
          shouldRotateToNextKey = true;
          break;
        }

        if (isTransientGeminiOverloadError(err)) {
          if (options?.fastFallbackOnTransientOverload) {
            throw err;
          }
          if (transientTry < maxTransientRetriesPerKey) {
            const delayMs = baseTransientDelayMs * (transientTry + 1);
            console.info(
              `[OriginalRecap KeyPool] ${selected.label} temporarily busy; retrying in ${delayMs}ms (${transientTry + 1}/${maxTransientRetriesPerKey})...`
            );
            await sleepMs(delayMs);
            continue;
          }
          if (attempt + 1 < maxAttempts) {
            console.info(
              `[OriginalRecap KeyPool] ${selected.label} still busy after retries; checking next healthy pool key without resting...`
            );
            shouldRotateToNextKey = true;
            break;
          }
        }

        throw err;
      }
    }

    if (shouldRotateToNextKey) {
      continue;
    }
  }

  const finalMsg = lastError instanceof Error ? lastError.message : String(lastError || 'All Gemini API keys exhausted');
  throw new Error(
    `All ${triedIds.size} Gemini API key(s) in Admin Panel pool failed or reached quota limit. Last error: ${finalMsg}`
  );
}
