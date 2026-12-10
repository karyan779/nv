/**
 * Clean-room AssemblyAI Speech-to-Text provider for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Speech-to-text ONLY:
 * - Secure API-key loading (never logged or exposed in error messages)
 * - Streaming audio upload
 * - Transcript job creation (defaults to Universal-2 when no model is configured)
 * - Polling with Retry-After, timeout, cancellation, typed errors, and no-speech detection
 * - Exact normalized transcript structure with speaker labels & word timestamps
 */

import fs from 'fs';
import crypto from 'crypto';
import type {
  DubNormalizedTranscript,
  DubTranscriptSegment,
  DubTranscriptWord
} from './types';

export const ASSEMBLYAI_BASE_URL = 'https://api.assemblyai.com/v2';
export const DEFAULT_ASSEMBLYAI_MODEL = 'universal-2';

export function resolveAssemblyAiSpeechModels(rawModel?: string): string[] {
  const source = (rawModel || process.env.ASSEMBLYAI_SPEECH_MODEL || DEFAULT_ASSEMBLYAI_MODEL).trim();
  const parsed = source
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)
    .map((m) => (m.toLowerCase() === 'universal' ? 'universal-2' : m));
  const unique = Array.from(new Set(parsed));
  return unique.length > 0 ? unique : [DEFAULT_ASSEMBLYAI_MODEL];
}

export type AssemblyAiErrorCode =
  | 'INVALID_KEY'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'NO_SPEECH'
  | 'UPLOAD_FAILED'
  | 'TRANSCRIPT_FAILED'
  | 'NETWORK_ERROR';

export class AssemblyAiProviderError extends Error {
  readonly code: AssemblyAiErrorCode;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  readonly retryable: boolean;

  constructor(
    code: AssemblyAiErrorCode,
    message: string,
    opts?: { httpStatus?: number; retryAfterMs?: number; retryable?: boolean }
  ) {
    super(message);
    this.name = 'AssemblyAiProviderError';
    this.code = code;
    this.httpStatus = opts?.httpStatus;
    this.retryAfterMs = opts?.retryAfterMs;
    this.retryable =
      opts?.retryable ??
      (code === 'RATE_LIMIT' ||
        code === 'TIMEOUT' ||
        code === 'NO_SPEECH' ||
        code === 'NETWORK_ERROR');
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(120_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(120_000, dateMs - Date.now());
  }
  return undefined;
}

function redactSecret(text: string, secret: string): string {
  if (!secret || secret.length < 6) return text;
  return text.split(secret).join('[REDACTED]');
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AssemblyAiProviderError('CANCELLED', 'AssemblyAI transcription was cancelled.', { retryable: false }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AssemblyAiProviderError('CANCELLED', 'AssemblyAI transcription was cancelled.', { retryable: false }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function testAssemblyAiKey(apiKey: string): Promise<{
  ok: boolean;
  status: 'connected' | 'invalid' | 'error';
  message: string;
  latencyMs: number;
}> {
  const startedAt = Date.now();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey || cleanKey.length < 10) {
    return {
      ok: false,
      status: 'invalid',
      message: 'AssemblyAI API key is empty or invalid.',
      latencyMs: 0
    };
  }
  try {
    const resp = await fetch(`${ASSEMBLYAI_BASE_URL}/transcript?limit=1`, {
      method: 'GET',
      headers: {
        Authorization: cleanKey
      },
      signal: AbortSignal.timeout(8000)
    });
    const latencyMs = Date.now() - startedAt;
    if (resp.ok) {
      return {
        ok: true,
        status: 'connected',
        message: `AssemblyAI Connected (${latencyMs}ms)`,
        latencyMs
      };
    }
    if (resp.status === 401 || resp.status === 403) {
      return {
        ok: false,
        status: 'invalid',
        message: 'Invalid AssemblyAI API key (401/403 Unauthorized).',
        latencyMs
      };
    }
    const errText = redactSecret(await resp.text().catch(() => ''), cleanKey).slice(0, 180);
    return {
      ok: false,
      status: 'error',
      message: `AssemblyAI returned HTTP ${resp.status}${errText ? `: ${errText}` : ''}`,
      latencyMs
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      message: redactSecret(
        err instanceof Error ? err.message : 'Network error connecting to AssemblyAI',
        cleanKey
      ),
      latencyMs: Date.now() - startedAt
    };
  }
}

export async function uploadAudioToAssemblyAi(
  apiKey: string,
  audioFilePath: string,
  signal?: AbortSignal
): Promise<string> {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new AssemblyAiProviderError('INVALID_KEY', 'AssemblyAI API key is not configured.', {
      retryable: false
    });
  }
  if (!fs.existsSync(audioFilePath)) {
    throw new AssemblyAiProviderError('UPLOAD_FAILED', 'Extracted audio file was not found.', {
      retryable: false
    });
  }

  const audioBuffer = fs.readFileSync(audioFilePath);
  if (audioBuffer.byteLength <= 0) {
    throw new AssemblyAiProviderError('UPLOAD_FAILED', 'Extracted audio file is empty.', {
      retryable: false
    });
  }

  let resp: Response;
  try {
    resp = await fetch(`${ASSEMBLYAI_BASE_URL}/upload`, {
      method: 'POST',
      headers: {
        Authorization: cleanKey,
        'Content-Type': 'application/octet-stream'
      },
      body: audioBuffer,
      signal
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new AssemblyAiProviderError('CANCELLED', 'Audio upload cancelled.', { retryable: false });
    }
    throw new AssemblyAiProviderError(
      'NETWORK_ERROR',
      redactSecret(err instanceof Error ? err.message : 'Upload network error', cleanKey),
      { retryable: true }
    );
  }

  if (resp.status === 401 || resp.status === 403) {
    throw new AssemblyAiProviderError('INVALID_KEY', 'AssemblyAI API key rejected during audio upload.', {
      httpStatus: resp.status,
      retryable: false
    });
  }
  if (resp.status === 429) {
    throw new AssemblyAiProviderError('RATE_LIMIT', 'AssemblyAI rate limit reached during upload.', {
      httpStatus: 429,
      retryAfterMs: parseRetryAfterMs(resp.headers.get('retry-after')) ?? 10_000,
      retryable: true
    });
  }
  if (!resp.ok) {
    const body = redactSecret(await resp.text().catch(() => ''), cleanKey).slice(0, 200);
    throw new AssemblyAiProviderError(
      'UPLOAD_FAILED',
      `AssemblyAI audio upload failed (${resp.status}): ${body}`,
      { httpStatus: resp.status, retryable: resp.status >= 500 }
    );
  }

  const data = (await resp.json()) as { upload_url?: string };
  if (!data?.upload_url) {
    throw new AssemblyAiProviderError('UPLOAD_FAILED', 'AssemblyAI did not return an upload_url.', {
      retryable: true
    });
  }
  return data.upload_url;
}

export interface AssemblyAiCreateOptions {
  speechModel?: string;
  languageCode?: string;
  speakerLabels?: boolean;
  webhookUrl?: string;
}

export async function createAssemblyAiTranscriptJob(
  apiKey: string,
  uploadUrl: string,
  options?: AssemblyAiCreateOptions,
  signal?: AbortSignal
): Promise<{ transcriptId: string; modelUsed: string }> {
  const cleanKey = String(apiKey || '').trim();
  const speechModels = resolveAssemblyAiSpeechModels(options?.speechModel);
  const payload: Record<string, unknown> = {
    audio_url: uploadUrl,
    speech_models: speechModels,
    speaker_labels: options?.speakerLabels !== false,
    punctuate: true,
    format_text: true
  };

  if (options?.languageCode && options.languageCode !== 'auto') {
    payload.language_code = options.languageCode;
  } else {
    payload.language_detection = true;
  }
  if (options?.webhookUrl) {
    payload.webhook_url = options.webhookUrl;
  }

  let resp: Response;
  try {
    resp = await fetch(`${ASSEMBLYAI_BASE_URL}/transcript`, {
      method: 'POST',
      headers: {
        Authorization: cleanKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new AssemblyAiProviderError('CANCELLED', 'Transcript request cancelled.', { retryable: false });
    }
    throw new AssemblyAiProviderError(
      'NETWORK_ERROR',
      redactSecret(err instanceof Error ? err.message : 'Transcript network error', cleanKey),
      { retryable: true }
    );
  }

  if (resp.status === 401 || resp.status === 403) {
    throw new AssemblyAiProviderError('INVALID_KEY', 'AssemblyAI API key rejected when creating transcript.', {
      httpStatus: resp.status,
      retryable: false
    });
  }
  if (resp.status === 429) {
    throw new AssemblyAiProviderError('RATE_LIMIT', 'AssemblyAI rate limit exceeded.', {
      httpStatus: 429,
      retryAfterMs: parseRetryAfterMs(resp.headers.get('retry-after')) ?? 10_000,
      retryable: true
    });
  }
  if (!resp.ok) {
    const body = redactSecret(await resp.text().catch(() => ''), cleanKey).slice(0, 240);
    throw new AssemblyAiProviderError(
      'TRANSCRIPT_FAILED',
      `AssemblyAI transcript creation failed (${resp.status}): ${body}`,
      { httpStatus: resp.status, retryable: resp.status >= 500 }
    );
  }

  const data = (await resp.json()) as { id?: string };
  if (!data?.id) {
    throw new AssemblyAiProviderError('TRANSCRIPT_FAILED', 'AssemblyAI did not return a transcript ID.');
  }
  return {
    transcriptId: data.id,
    modelUsed: speechModels.join(', ')
  };
}

export interface RawAssemblyAiWord {
  text?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: string | null;
}

export interface RawAssemblyAiUtterance {
  text?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: string | null;
  words?: RawAssemblyAiWord[];
}

export interface RawAssemblyAiTranscriptResponse {
  id?: string;
  status?: 'queued' | 'processing' | 'completed' | 'error';
  error?: string;
  language_code?: string;
  audio_duration?: number;
  text?: string;
  confidence?: number;
  words?: RawAssemblyAiWord[];
  utterances?: RawAssemblyAiUtterance[];
}

/**
 * Normalizes AssemblyAI completed transcript payload (utterances or word-grouped sentences)
 * into the exact required DubNormalizedTranscript structure.
 */
export function normalizeAssemblyAiTranscript(
  raw: RawAssemblyAiTranscriptResponse,
  modelUsed = 'Universal-2'
): DubNormalizedTranscript {
  const stableId =
    (raw.id && String(raw.id).trim()) ||
    `aai_${crypto.randomBytes(6).toString('hex')}`;
  const language = String(raw.language_code || 'unknown').trim();
  const rawDurationMs =
    typeof raw.audio_duration === 'number' && Number.isFinite(raw.audio_duration)
      ? Math.round(raw.audio_duration * 1000)
      : 0;

  const normalizeWords = (words?: RawAssemblyAiWord[]): DubTranscriptWord[] => {
    if (!Array.isArray(words)) return [];
    return words
      .filter((w) => w && typeof w.text === 'string' && w.text.trim().length > 0)
      .map((w) => ({
        text: String(w.text).trim(),
        startMs: Math.max(0, Math.round(Number(w.start) || 0)),
        endMs: Math.max(0, Math.round(Number(w.end) || 0)),
        confidence:
          typeof w.confidence === 'number' && Number.isFinite(w.confidence)
            ? Number(w.confidence.toFixed(4))
            : 0,
        speaker: w.speaker ? String(w.speaker) : undefined
      }));
  };

  const rawSegments: DubTranscriptSegment[] = [];

  const pushWordChunk = (chunkWords: DubTranscriptWord[], speaker: string) => {
    if (chunkWords.length === 0) return;
    const cStart = chunkWords[0].startMs;
    const cEnd = Math.max(cStart + 200, chunkWords[chunkWords.length - 1].endMs);
    const avgConf =
      chunkWords.reduce((sum, w) => sum + w.confidence, 0) / chunkWords.length;
    rawSegments.push({
      id: rawSegments.length,
      startMs: cStart,
      endMs: cEnd,
      durationMs: Math.max(200, cEnd - cStart),
      speaker,
      text: chunkWords.map((w) => w.text).join(' ').trim(),
      confidence: Number(avgConf.toFixed(4)),
      words: chunkWords
    });
  };

  if (Array.isArray(raw.utterances) && raw.utterances.length > 0) {
    // Keep natural utterances intact up to ~10.5s (matching smooth Retell cadence),
    // and only split genuinely long utterances at clean sentence boundaries without leaving tiny orphans.
    for (const utt of raw.utterances) {
      const uttWords = normalizeWords(utt.words);
      const uttStart = Math.max(0, Math.round(Number(utt.start) || 0));
      const uttEnd = Math.max(uttStart + 200, Math.round(Number(utt.end) || uttStart + 500));
      const uttText = String(utt.text || '').trim();
      const speaker = utt.speaker ? String(utt.speaker) : 'A';
      if (!uttText) continue;

      if (uttWords.length > 12 && uttEnd - uttStart > 10_500) {
        let chunkWords: DubTranscriptWord[] = [];
        for (let wi = 0; wi < uttWords.length; wi++) {
          const w = uttWords[wi];
          const prev = chunkWords[chunkWords.length - 1];
          const pauseMs = prev ? w.startMs - prev.endMs : 0;
          const curDurMs = chunkWords.length > 0 ? w.endMs - chunkWords[0].startMs : 0;
          const remainingWords = uttWords.length - wi;
          const remainingDurMs = uttEnd - w.startMs;

          // Split before this word only on long silence pause or hard cap, ensuring enough content remains
          if (
            chunkWords.length >= 6 &&
            remainingWords >= 3 &&
            remainingDurMs >= 1800 &&
            (pauseMs >= 950 && curDurMs >= 5500)
          ) {
            pushWordChunk(chunkWords, speaker);
            chunkWords = [];
          }

          chunkWords.push(w);

          const updatedDurMs = w.endMs - chunkWords[0].startMs;
          const tailWords = uttWords.length - 1 - wi;
          const tailDurMs = tailWords > 0 ? uttEnd - uttWords[wi + 1].startMs : 0;
          const endsSentence = /[.!?。！？]$/.test(w.text);
          const endsClause = /[,，、;；]$/.test(w.text);

          if (tailWords >= 3 && tailDurMs >= 1800) {
            if (endsSentence && updatedDurMs >= 5500) {
              pushWordChunk(chunkWords, speaker);
              chunkWords = [];
            } else if (endsClause && updatedDurMs >= 9200) {
              pushWordChunk(chunkWords, speaker);
              chunkWords = [];
            } else if (updatedDurMs >= 10_800) {
              pushWordChunk(chunkWords, speaker);
              chunkWords = [];
            }
          }
        }
        pushWordChunk(chunkWords, speaker);
      } else {
        rawSegments.push({
          id: rawSegments.length,
          startMs: uttStart,
          endMs: uttEnd,
          durationMs: Math.max(200, uttEnd - uttStart),
          speaker,
          text: uttText,
          confidence:
            typeof utt.confidence === 'number' && Number.isFinite(utt.confidence)
              ? Number(utt.confidence.toFixed(4))
              : 0,
          words: uttWords
        });
      }
    }
  } else if (Array.isArray(raw.words) && raw.words.length > 0) {
    const allWords = normalizeWords(raw.words);
    let chunk: DubTranscriptWord[] = [];
    const totalEndMs = allWords[allWords.length - 1]?.endMs || 0;

    for (let wi = 0; wi < allWords.length; wi++) {
      const w = allWords[wi];
      const prev = chunk[chunk.length - 1];
      const speakerChanged = prev && w.speaker && prev.speaker && w.speaker !== prev.speaker;
      const pauseMs = prev ? w.startMs - prev.endMs : 0;
      const curDurMs = chunk.length > 0 ? w.endMs - chunk[0].startMs : 0;
      const remainingWords = allWords.length - wi;
      const remainingDurMs = totalEndMs - w.startMs;

      if (
        chunk.length > 0 &&
        (speakerChanged ||
          (pauseMs >= 950 && curDurMs >= 4500 && remainingDurMs >= 1500) ||
          (curDurMs >= 10_200 && remainingWords >= 3 && remainingDurMs >= 1500))
      ) {
        pushWordChunk(chunk, chunk[0].speaker || 'A');
        chunk = [];
      }
      chunk.push(w);
      const updatedDurMs = w.endMs - chunk[0].startMs;
      const tailWords = allWords.length - 1 - wi;
      const tailDurMs = tailWords > 0 ? totalEndMs - allWords[wi + 1].startMs : 0;
      if (/[.!?。！？]$/.test(w.text) && updatedDurMs >= 5800 && tailWords >= 3 && tailDurMs >= 1600) {
        pushWordChunk(chunk, chunk[0].speaker || 'A');
        chunk = [];
      }
    }
    pushWordChunk(chunk, chunk[0]?.speaker || 'A');
  } else if (raw.text && raw.text.trim()) {
    const endMs = Math.max(1000, rawDurationMs || 5000);
    rawSegments.push({
      id: 0,
      startMs: 0,
      endMs,
      durationMs: endMs,
      speaker: 'A',
      text: raw.text.trim(),
      confidence: typeof raw.confidence === 'number' ? Number(raw.confidence.toFixed(4)) : 0,
      words: []
    });
  }

  // Merge consecutive short same-speaker utterances & tiny orphan fragments (<1.4s or <=2 chars)
  // into smooth ~6-10s narrative segments so Retell scripts flow naturally without broken words.
  const mergePair = (a: DubTranscriptSegment, b: DubTranscriptSegment): DubTranscriptSegment => {
    const words = [...(a.words || []), ...(b.words || [])];
    const startMs = Math.min(a.startMs, b.startMs);
    const endMs = Math.max(a.endMs, b.endMs);
    const combinedText = `${a.text.trim()} ${b.text.trim()}`.replace(/\s+/g, ' ').trim();
    const totalW = Math.max(1, a.durationMs + b.durationMs);
    const conf = (a.confidence * a.durationMs + b.confidence * b.durationMs) / totalW;
    return {
      id: a.id,
      startMs,
      endMs,
      durationMs: Math.max(200, endMs - startMs),
      speaker: a.speaker || b.speaker || 'A',
      text: combinedText,
      confidence: Number(conf.toFixed(4)),
      words
    };
  };

  const segments: DubTranscriptSegment[] = [];
  for (const seg of rawSegments) {
    if (segments.length === 0) {
      segments.push({ ...seg });
      continue;
    }
    const prev = segments[segments.length - 1];
    const gapMs = Math.max(0, seg.startMs - prev.endMs);
    const combinedDurMs = Math.max(prev.endMs, seg.endMs) - prev.startMs;
    const sameSpeaker = prev.speaker === seg.speaker;
    const prevCompactLen = prev.text.replace(/\s+/g, '').length;
    const segCompactLen = seg.text.replace(/\s+/g, '').length;
    const prevEndsSentence = /[.!?。！？]$/.test(prev.text.trim());

    const isTinyFragment = seg.durationMs < 1400 || segCompactLen <= 2;
    const prevIsTiny = prev.durationMs < 1400 || prevCompactLen <= 2;
    const brokenMidSentence = !prevEndsSentence && gapMs < 850 && combinedDurMs <= 10_800;
    const smoothSameSpeakerGroup = sameSpeaker && gapMs < 750 && combinedDurMs <= 9_600;

    if (
      (isTinyFragment && gapMs < 1200 && combinedDurMs <= 11_500) ||
      (prevIsTiny && gapMs < 1200 && combinedDurMs <= 11_500) ||
      brokenMidSentence ||
      smoothSameSpeakerGroup
    ) {
      segments[segments.length - 1] = mergePair(prev, seg);
    } else {
      segments.push({ ...seg });
    }
  }

  // Re-index cleanly 0..N-1
  const indexedSegments: DubTranscriptSegment[] = segments.map((s, idx) => ({
    ...s,
    id: idx
  }));

  const lastEnd = indexedSegments.length > 0 ? indexedSegments[indexedSegments.length - 1].endMs : 0;
  return {
    id: stableId,
    language,
    durationMs: Math.max(rawDurationMs, lastEnd),
    modelUsed,
    segments: indexedSegments
  };
}

export async function pollAssemblyAiTranscript(
  apiKey: string,
  transcriptId: string,
  options?: {
    modelUsed?: string;
    timeoutMs?: number;
    pollIntervalMs?: number;
    signal?: AbortSignal;
    onProgress?: (status: string, elapsedMs: number) => void;
  }
): Promise<DubNormalizedTranscript> {
  const cleanKey = String(apiKey || '').trim();
  const timeoutMs = options?.timeoutMs ?? 20 * 60 * 1000;
  const pollIntervalMs = options?.pollIntervalMs ?? 3000;
  const startedAt = Date.now();

  while (true) {
    if (options?.signal?.aborted) {
      throw new AssemblyAiProviderError('CANCELLED', 'AssemblyAI transcription was cancelled.', {
        retryable: false
      });
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed > timeoutMs) {
      throw new AssemblyAiProviderError(
        'TIMEOUT',
        `AssemblyAI transcription timed out after ${Math.round(timeoutMs / 1000)}s.`,
        { retryable: true }
      );
    }

    let resp: Response;
    try {
      resp = await fetch(`${ASSEMBLYAI_BASE_URL}/transcript/${encodeURIComponent(transcriptId)}`, {
        method: 'GET',
        headers: {
          Authorization: cleanKey
        },
        signal: options?.signal
      });
    } catch (err) {
      if (options?.signal?.aborted) {
        throw new AssemblyAiProviderError('CANCELLED', 'AssemblyAI transcription cancelled.', {
          retryable: false
        });
      }
      await sleepWithAbort(pollIntervalMs, options?.signal);
      continue;
    }

    if (resp.status === 401 || resp.status === 403) {
      throw new AssemblyAiProviderError('INVALID_KEY', 'AssemblyAI API key rejected during polling.', {
        httpStatus: resp.status,
        retryable: false
      });
    }
    if (resp.status === 429) {
      const waitMs = parseRetryAfterMs(resp.headers.get('retry-after')) ?? 8000;
      options?.onProgress?.(`Rate limited — waiting ${Math.round(waitMs / 1000)}s`, elapsed);
      await sleepWithAbort(waitMs, options?.signal);
      continue;
    }
    if (!resp.ok) {
      if (resp.status >= 500) {
        await sleepWithAbort(pollIntervalMs * 2, options?.signal);
        continue;
      }
      const body = redactSecret(await resp.text().catch(() => ''), cleanKey).slice(0, 200);
      throw new AssemblyAiProviderError(
        'TRANSCRIPT_FAILED',
        `AssemblyAI polling failed (${resp.status}): ${body}`,
        { httpStatus: resp.status, retryable: false }
      );
    }

    const raw = (await resp.json()) as RawAssemblyAiTranscriptResponse;
    options?.onProgress?.(raw.status || 'processing', elapsed);

    if (raw.status === 'completed') {
      const normalized = normalizeAssemblyAiTranscript(raw, options?.modelUsed || 'Universal-2');
      if (normalized.segments.length === 0) {
        throw new AssemblyAiProviderError(
          'NO_SPEECH',
          'No spoken speech was detected in the audio track. Your project has been preserved — check the audio track or retry transcription.',
          { retryable: true }
        );
      }
      return normalized;
    }

    if (raw.status === 'error') {
      const errMsg = redactSecret(String(raw.error || 'AssemblyAI transcription error'), cleanKey);
      if (/no speech|silent|empty audio/i.test(errMsg)) {
        throw new AssemblyAiProviderError(
          'NO_SPEECH',
          'No speech detected by AssemblyAI. Your project is preserved and you can retry.',
          { retryable: true }
        );
      }
      throw new AssemblyAiProviderError('TRANSCRIPT_FAILED', errMsg, { retryable: true });
    }

    await sleepWithAbort(pollIntervalMs, options?.signal);
  }
}

export async function transcribeAudioWithAssemblyAi(
  apiKey: string,
  audioFilePath: string,
  options?: AssemblyAiCreateOptions & {
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (stage: string, elapsedMs: number) => void;
    onTranscriptCreated?: (transcriptId: string) => void;
  }
): Promise<DubNormalizedTranscript> {
  options?.onProgress?.('uploading_audio', 0);
  const uploadUrl = await uploadAudioToAssemblyAi(apiKey, audioFilePath, options?.signal);
  options?.onProgress?.('creating_transcript', 0);
  const { transcriptId, modelUsed } = await createAssemblyAiTranscriptJob(
    apiKey,
    uploadUrl,
    options,
    options?.signal
  );
  options?.onTranscriptCreated?.(transcriptId);
  return await pollAssemblyAiTranscript(apiKey, transcriptId, {
    modelUsed,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
    onProgress: options?.onProgress
  });
}
