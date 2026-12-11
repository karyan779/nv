/**
 * Replaceable TTS Provider + Automatic Voice-to-Video Timeline Aligner
 * for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Performs timestamp alignment (NOT claiming phoneme lip-sync):
 * 1. Computes cache fingerprint per segment (`text + engine + voiceId + speed + pitch + volume + scriptVersion`).
 * 2. Generates or reuses cached clip per script ID.
 * 3. Measures real synthesized duration via `ffprobe`.
 * 4. Places clip at global `startMs` on the master narration timeline.
 * 5. Overlong clip strategy:
 *    a) Apply safe speed adjustment (`atempo` up to `maxSafeSpeed`, e.g. 1.28x).
 *    b) If still overlong, invoke optional Gemini Shorten Prompt and regenerate ONLY that segment.
 *    c) If still cannot fit, mark `status = 'NEEDS_REVIEW'` instead of silently truncating speech.
 * 6. Shorter clip: preserve natural speed & add only required timeline gap (never stretch speech unnaturally).
 * 7. Prevent overlap with next segment unless `allowOverlap` is explicitly enabled.
 * 8. Concatenate/mix all aligned segments in global timestamp order into master narration MP3/WAV
 *    and verify master narration duration covers the video timeline.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { buildAtempoFilterChain } from '../originalRecapAutoFlow/promptsAndRules.ts';
import { VOICE_OPTIONS, type VoiceOptionMeta } from '../utils/recapEngine.ts';
import type {
  DubScriptSegment,
  DubVoiceClipRecord,
  DubVoiceConfig
} from './types';

const execFileAsync = promisify(execFile);

export interface TtsSynthesizeRequest {
  text: string;
  voiceId: string;
  ratePct: number;
  pitchHz: number;
  outputPath: string;
  geminiApiKey?: string;
  geminiApiKeys?: string[];
  allowAdminPool?: boolean;
}

export interface TtsSynthesizeResult {
  audioPath: string;
  durationMs: number;
  actualEngine?: 'gemini_pro' | 'edge_neural';
  fallbackReason?: string;
}

export interface TtsProvider {
  readonly engineId: string;
  synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

/**
 * Pure cache eligibility guard: when the user selected a Paid/Pro AI voice (`tier === 'pro'`),
 * NEVER reuse a previously cached clip that had silently fallen back to Edge Neural or legacy
 * `'unified_dub_tts'` engine — only reuse when `prevClip.engine === 'gemini_pro'`.
 */
export function shouldReuseCachedVoiceClip(params: {
  prevClip?: DubVoiceClipRecord;
  fingerprint: string;
  requestedVoiceTier: 'free' | 'pro';
  isExplicitlyRequested: boolean;
  audioFileExists: boolean;
}): boolean {
  const { prevClip, fingerprint, requestedVoiceTier, isExplicitlyRequested, audioFileExists } = params;
  if (isExplicitlyRequested || !prevClip) return false;
  if (prevClip.cacheFingerprint !== fingerprint) return false;
  if (prevClip.status !== 'COMPLETED' && prevClip.status !== 'NEEDS_REVIEW') return false;
  if (!prevClip.audioPath || !audioFileExists) return false;
  if (requestedVoiceTier === 'pro' && prevClip.engine !== 'gemini_pro') {
    return false;
  }
  return true;
}

/**
 * Resolves any of the 20 Paid Mod voices (`male`, `female`, `free_cinema_male`, ..., `kore`, `zephyr`)
 * as well as legacy Edge IDs (`my-MM-NilarNeural`, `my-MM-ThihaNeural`) to its canonical VoiceOptionMeta.
 */
export function resolveDubVoiceOption(voiceId: string): VoiceOptionMeta {
  const raw = String(voiceId || '').trim();
  if (raw === 'my-MM-ThihaNeural') {
    return VOICE_OPTIONS.find((v) => v.id === 'male') || VOICE_OPTIONS[0];
  }
  if (raw === 'my-MM-NilarNeural') {
    return VOICE_OPTIONS.find((v) => v.id === 'female') || VOICE_OPTIONS[1] || VOICE_OPTIONS[0];
  }
  const byId = VOICE_OPTIONS.find((v) => v.id === raw);
  if (byId) return byId;
  const byEngine = VOICE_OPTIONS.find((v) => v.ttsEngineId === raw);
  if (byEngine) return byEngine;
  return VOICE_OPTIONS.find((v) => v.id === 'female') || VOICE_OPTIONS[0];
}

function parseSignedInt(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const m = String(raw).match(/([+-]?\d+)/);
  return m ? Number(m[1]) : fallback;
}

export async function probeAudioDurationMs(audioPath: string): Promise<number> {
  if (!fs.existsSync(audioPath)) return 0;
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
    const sec = Number(String(stdout || '').trim());
    if (Number.isFinite(sec) && sec > 0) {
      return Math.round(sec * 1000);
    }
  } catch {
    // Fall back to 0 so caller can retry
  }
  return 0;
}

export function computeVoiceClipFingerprint(params: {
  text: string;
  engine: string;
  voiceId: string;
  baseRatePct: number;
  pitchHz: number;
  volume: number;
  scriptVersion: number;
  startMs: number;
  endMs: number;
}): string {
  const payload = JSON.stringify({
    text: params.text.trim(),
    engine: params.engine,
    voiceId: params.voiceId,
    baseRatePct: params.baseRatePct,
    pitchHz: params.pitchHz,
    volume: Number(params.volume.toFixed(2)),
    scriptVersion: params.scriptVersion,
    startMs: params.startMs,
    endMs: params.endMs
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 20);
}

/**
 * Default Edge Neural TTS provider wrapping the server's existing `synthesizeEdgeNeuralMp3`
 * (e.g. `my-MM-NilarNeural`, `my-MM-ThihaNeural`). Preview samples are NEVER reused here.
 */
export function createEdgeNeuralTtsProvider(
  synthesizeEdgeNeuralMp3: (
    text: string,
    edgeVoiceName: string,
    rateStr?: string,
    pitchStr?: string
  ) => Promise<Buffer>
): TtsProvider {
  return {
    engineId: 'edge_neural',
    async synthesize(req: TtsSynthesizeRequest) {
      const rateSign = req.ratePct >= 0 ? '+' : '';
      const pitchSign = req.pitchHz >= 0 ? '+' : '';
      const rateStr = `${rateSign}${Math.round(req.ratePct)}%`;
      const pitchStr = `${pitchSign}${Math.round(req.pitchHz)}Hz`;

      const mp3Buf = await synthesizeEdgeNeuralMp3(
        req.text,
        req.voiceId || 'my-MM-NilarNeural',
        rateStr,
        pitchStr
      );
      if (!mp3Buf || mp3Buf.byteLength < 128) {
        throw new Error('TTS engine returned empty audio buffer.');
      }
      const dir = path.dirname(req.outputPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${req.outputPath}.tmp`;
      fs.writeFileSync(tmpPath, mp3Buf);
      fs.renameSync(tmpPath, req.outputPath);

      const durationMs = await probeAudioDurationMs(req.outputPath);
      if (durationMs <= 0) {
        throw new Error('Synthesized TTS clip has invalid or zero duration.');
      }
      return { audioPath: req.outputPath, durationMs };
    }
  };
}

/**
 * Full 20-voice Unified TTS Provider matching Paid Mod (12 Free AI Edge Neural voices with
 * distinct vocal shaping filters + 8 Paid/Pro Gemini Studio AI voices with automatic fallback).
 */
export function createUnifiedDubTtsProvider(deps: {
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
}): TtsProvider {
  return {
    engineId: 'unified_dub_tts',
    async synthesize(req: TtsSynthesizeRequest) {
      const meta = resolveDubVoiceOption(req.voiceId);
      const dir = path.dirname(req.outputPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      // 1. Paid/Pro Gemini Studio AI Voice (Kore, Aoede, Charon, Leda, Fenrir, Puck, Orus, Zephyr)
      let proFallbackReason: string | undefined;
      if (meta.tier === 'pro') {
        const hasAnyGeminiKey = Boolean(
          (req.geminiApiKey && req.geminiApiKey.trim().length > 0) ||
            (Array.isArray(req.geminiApiKeys) && req.geminiApiKeys.some((k) => k && k.trim().length > 0)) ||
            req.allowAdminPool === true
        );
        if (typeof deps.synthesizeGeminiProVoiceWav !== 'function') {
          proFallbackReason = 'Gemini Pro TTS provider is not connected on this server.';
        } else if (!hasAnyGeminiKey) {
          proFallbackReason = 'No Gemini API key configured — add a Gemini API key in Settings to use Pro AI voices.';
        } else {
          try {
            const wavBuf = await deps.synthesizeGeminiProVoiceWav({
              text: req.text,
              geminiVoiceName: meta.geminiVoice,
              userApiKey: req.geminiApiKey,
              userApiKeys: req.geminiApiKeys,
              allowAdminPool: req.allowAdminPool === true
            });
            if (wavBuf && wavBuf.byteLength > 256) {
              const tmpWav = `${req.outputPath}.pro.wav`;
              const tmpMp3 = `${req.outputPath}.tmp.mp3`;
              fs.writeFileSync(tmpWav, wavBuf);
              try {
                const filters: string[] = [];
                const speedFromRate = Math.max(0.75, Math.min(1.35, 1 + (req.ratePct || 0) / 100));
                if (Math.abs(speedFromRate - 1.0) > 0.02) {
                  filters.push(buildAtempoFilterChain(speedFromRate));
                }
                const args = ['-y', '-i', tmpWav];
                if (filters.length > 0) {
                  args.push('-af', filters.join(','));
                }
                args.push('-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', tmpMp3);
                await execFileAsync('ffmpeg', args, { timeout: 60_000 });
                fs.renameSync(tmpMp3, req.outputPath);
                const durationMs = await probeAudioDurationMs(req.outputPath);
                if (durationMs > 0) {
                  return {
                    audioPath: req.outputPath,
                    durationMs,
                    actualEngine: 'gemini_pro'
                  };
                }
                proFallbackReason = 'Gemini Pro TTS audio post-processing returned zero duration.';
              } finally {
                try {
                  if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
                  if (fs.existsSync(tmpMp3)) fs.unlinkSync(tmpMp3);
                } catch {}
              }
            } else {
              proFallbackReason = `Gemini Pro TTS (${meta.geminiVoice}) unavailable or quota reached — fell back to Edge Neural.`;
            }
          } catch (proErr) {
            const msg = proErr instanceof Error ? proErr.message : String(proErr);
            proFallbackReason = `Gemini Pro TTS (${meta.geminiVoice}) error: ${msg.slice(0, 120)}`;
            console.warn(`[Dub Unified TTS] ${proFallbackReason}`);
          }
        }
      }

      // 2. Free AI Voice (or graceful fallback for Pro voice) via Edge Neural + per-voice vocal filter
      const edgeVoiceName =
        meta.ttsEngineId.startsWith('my-MM-')
          ? meta.ttsEngineId
          : meta.genderLabel === 'Female'
            ? 'my-MM-NilarNeural'
            : 'my-MM-ThihaNeural';

      const baseRate = parseSignedInt(meta.edgeRate, 0);
      const basePitch = parseSignedInt(meta.edgePitch, 0);
      const totalRate = Math.max(-35, Math.min(45, Math.round(baseRate + (req.ratePct || 0))));
      const totalPitch = Math.max(-30, Math.min(30, Math.round(basePitch + (req.pitchHz || 0))));
      const rateStr = `${totalRate >= 0 ? '+' : ''}${totalRate}%`;
      const pitchStr = `${totalPitch >= 0 ? '+' : ''}${totalPitch}Hz`;

      const mp3Buf = await deps.synthesizeEdgeNeuralMp3(
        req.text,
        edgeVoiceName,
        rateStr,
        pitchStr
      );
      if (!mp3Buf || mp3Buf.byteLength < 128) {
        throw new Error('TTS engine returned empty audio buffer.');
      }

      if (meta.edgeFfmpegFilter) {
        const tmpIn = `${req.outputPath}.raw.mp3`;
        const tmpOut = `${req.outputPath}.shaped.mp3`;
        fs.writeFileSync(tmpIn, mp3Buf);
        try {
          await execFileAsync(
            'ffmpeg',
            [
              '-y',
              '-i',
              tmpIn,
              '-af',
              meta.edgeFfmpegFilter,
              '-ar',
              '24000',
              '-ac',
              '1',
              '-c:a',
              'libmp3lame',
              '-b:a',
              '96k',
              tmpOut
            ],
            { timeout: 60_000 }
          );
          fs.renameSync(tmpOut, req.outputPath);
        } catch {
          // If filter fails for any reason, preserve clean raw Edge Neural audio
          fs.renameSync(tmpIn, req.outputPath);
        } finally {
          try {
            if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
            if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
          } catch {}
        }
      } else {
        const tmpPath = `${req.outputPath}.tmp`;
        fs.writeFileSync(tmpPath, mp3Buf);
        fs.renameSync(tmpPath, req.outputPath);
      }

      const durationMs = await probeAudioDurationMs(req.outputPath);
      if (durationMs <= 0) {
        throw new Error('Synthesized TTS clip has invalid or zero duration.');
      }
      return {
        audioPath: req.outputPath,
        durationMs,
        actualEngine: 'edge_neural',
        ...(proFallbackReason ? { fallbackReason: proFallbackReason } : {})
      };
    }
  };
}

async function applyAtempoAndVolumeToClip(
  inputPath: string,
  outputPath: string,
  speedFactor: number,
  volume: number
): Promise<number> {
  const filters: string[] = [];
  if (Math.abs(speedFactor - 1.0) > 0.015) {
    filters.push(buildAtempoFilterChain(speedFactor));
  }
  if (Math.abs(volume - 1.0) > 0.02) {
    filters.push(`volume=${Math.max(0.1, Math.min(2.5, volume)).toFixed(2)}`);
  }
  const tmpPath = `${outputPath}.tmp.mp3`;
  const args = ['-y', '-i', inputPath];
  if (filters.length > 0) {
    args.push('-af', filters.join(','));
  }
  args.push('-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', tmpPath);

  await execFileAsync('ffmpeg', args, { timeout: 60_000 });
  fs.renameSync(tmpPath, outputPath);
  return await probeAudioDurationMs(outputPath);
}

export interface AlignVoicePipelineOptions {
  jobWorkDir: string;
  script: DubScriptSegment[];
  scriptVersion: number;
  voiceConfig: DubVoiceConfig;
  existingClips: DubVoiceClipRecord[];
  ttsProvider: TtsProvider;
  videoDurationMs: number;
  onlySegmentIds?: number[];
  geminiApiKey?: string;
  geminiApiKeys?: string[];
  allowAdminPool?: boolean;
  shortenLineFn?: (segment: DubScriptSegment, targetSec: number) => Promise<string | null>;
  preserveNaturalPace?: boolean;
  onSegmentUpdated?: (clip: DubVoiceClipRecord, completedCount: number, totalCount: number) => void;
  onScriptShortened?: (segmentId: number, shortenedText: string) => void;
  signal?: AbortSignal;
}

/**
 * Generates / reuses cached per-ID TTS clips, applies safe speed adjustment + optional shorten prompt,
 * prevents unintended overlap, and assembles the globally aligned master narration track.
 */
export async function generateAndAlignVoiceTimeline(
  options: AlignVoicePipelineOptions
): Promise<{
  clips: DubVoiceClipRecord[];
  masterNarrationPath: string;
  masterNarrationDurationMs: number;
}> {
  const ttsDir = path.join(options.jobWorkDir, 'tts_cache');
  if (!fs.existsSync(ttsDir)) {
    fs.mkdirSync(ttsDir, { recursive: true });
  }

  const orderedScript = [...options.script].sort((a, b) => a.startMs - b.startMs || a.id - b.id);
  const existingMap = new Map(options.existingClips.map((c) => [c.id, c]));
  const onlySet =
    options.onlySegmentIds && options.onlySegmentIds.length > 0
      ? new Set(options.onlySegmentIds)
      : null;
  const maxSafeSpeed = Math.max(1.05, Math.min(1.45, options.voiceConfig.maxSafeSpeed || 1.28));

  const updatedClips: DubVoiceClipRecord[] = [];

  for (let i = 0; i < orderedScript.length; i++) {
    if (options.signal?.aborted) {
      throw new Error('Voice synthesis was cancelled.');
    }

    const seg = orderedScript[i];
    const nextSeg = i + 1 < orderedScript.length ? orderedScript[i + 1] : null;
    const targetDurationMs = Math.max(250, seg.endMs - seg.startMs);

    // Available gap until the next segment starts (prevents overlap unless explicitly allowed)
    const maxWindowBeforeNextMs =
      nextSeg && !options.voiceConfig.allowOverlap
        ? Math.max(targetDurationMs, nextSeg.startMs - seg.startMs - 40)
        : targetDurationMs;

    const fingerprint = computeVoiceClipFingerprint({
      text: seg.text,
      engine: options.voiceConfig.engine,
      voiceId: options.voiceConfig.voiceId,
      baseRatePct: options.voiceConfig.baseRatePct,
      pitchHz: options.voiceConfig.pitchHz,
      volume: options.voiceConfig.volume,
      scriptVersion: options.scriptVersion,
      startMs: seg.startMs,
      endMs: seg.endMs
    });

    const prevClip = existingMap.get(seg.id);
    const requestedVoiceMeta = resolveDubVoiceOption(options.voiceConfig.voiceId);
    const shouldReuseCache = shouldReuseCachedVoiceClip({
      prevClip,
      fingerprint,
      requestedVoiceTier: requestedVoiceMeta.tier,
      isExplicitlyRequested: Boolean(onlySet && onlySet.has(seg.id)),
      audioFileExists: Boolean(prevClip?.audioPath && fs.existsSync(prevClip.audioPath))
    });

    if (shouldReuseCache && prevClip) {
      updatedClips.push(prevClip);
      options.onSegmentUpdated?.(prevClip, updatedClips.length, orderedScript.length);
      continue;
    }

    if (!seg.text || !seg.text.trim()) {
      const failedClip: DubVoiceClipRecord = {
        id: seg.id,
        startMs: seg.startMs,
        endMs: seg.endMs,
        targetDurationMs,
        actualDurationMs: 0,
        audioPath: '',
        engine: options.ttsProvider.engineId,
        voiceId: options.voiceConfig.voiceId,
        cacheFingerprint: fingerprint,
        status: 'FAILED',
        speedApplied: 1.0,
        paddingMs: 0,
        alignedStartMs: seg.startMs,
        alignedEndMs: seg.endMs,
        needsReview: true,
        errorMessage: 'Script line is empty.'
      };
      updatedClips.push(failedClip);
      options.onSegmentUpdated?.(failedClip, updatedClips.length, orderedScript.length);
      continue;
    }

    const rawClipPath = path.join(ttsDir, `seg_${seg.id}_${fingerprint}_raw.mp3`);
    const alignedClipPath = path.join(ttsDir, `seg_${seg.id}_${fingerprint}_aligned.mp3`);

    let finalClip: DubVoiceClipRecord | null = null;
    let lastErr = '';
    const rawFallbackVoiceId = requestedVoiceMeta.genderLabel === 'Male' ? 'male' : 'female';

    for (let attempt = 0; attempt < 4; attempt++) {
      const voiceIdForAttempt =
        attempt === 3 && requestedVoiceMeta.id !== rawFallbackVoiceId
          ? rawFallbackVoiceId
          : options.voiceConfig.voiceId;
      try {
        let currentText = seg.text.trim();
        let shortened = false;

        // 1) Synthesize raw clip
        let synth = await options.ttsProvider.synthesize({
          text: currentText,
          voiceId: voiceIdForAttempt,
          ratePct: options.voiceConfig.baseRatePct,
          pitchHz: options.voiceConfig.pitchHz,
          outputPath: rawClipPath,
          geminiApiKey: options.geminiApiKey,
          geminiApiKeys: options.geminiApiKeys,
          allowAdminPool: options.allowAdminPool === true
        });

        let speedApplied = 1.0;
        let finalDurationMs = synth.durationMs;
        let needsReview = false;

        // 2) Check fit against targetDurationMs / non-overlap window
        // In Auto-Cut Recap Mode (preserveNaturalPace=true), the video trims/adapts to the voice,
        // so we preserve natural Burmese speech speed without squeezing or shortening lines.
        const fitLimitMs = Math.max(targetDurationMs, maxWindowBeforeNextMs);
        if (!options.preserveNaturalPace && finalDurationMs > fitLimitMs) {
          const neededSpeed = finalDurationMs / Math.max(250, fitLimitMs);
          if (neededSpeed <= maxSafeSpeed) {
            // Safe speed adjustment fits cleanly
            speedApplied = Number(neededSpeed.toFixed(3));
            finalDurationMs = await applyAtempoAndVolumeToClip(
              rawClipPath,
              alignedClipPath,
              speedApplied,
              options.voiceConfig.volume
            );
          } else {
            // Exceeds safe speed -> try Shorten Prompt once (if not locked/userEdited and shortenLineFn provided)
            if (options.shortenLineFn && !seg.locked && !seg.userEdited) {
              const shortenedCandidate = await options
                .shortenLineFn(seg, targetDurationMs / 1000)
                .catch(() => null);
              if (shortenedCandidate && shortenedCandidate.trim().length > 0) {
                currentText = shortenedCandidate.trim();
                shortened = true;
                options.onScriptShortened?.(seg.id, currentText);
                synth = await options.ttsProvider.synthesize({
                  text: currentText,
                  voiceId: voiceIdForAttempt,
                  ratePct: options.voiceConfig.baseRatePct,
                  pitchHz: options.voiceConfig.pitchHz,
                  outputPath: rawClipPath,
                  geminiApiKey: options.geminiApiKey,
                  geminiApiKeys: options.geminiApiKeys,
                  allowAdminPool: options.allowAdminPool === true
                });
                finalDurationMs = synth.durationMs;
              }
            }

            const ratioAfterShorten = finalDurationMs / Math.max(250, fitLimitMs);
            if (ratioAfterShorten <= maxSafeSpeed) {
              speedApplied = ratioAfterShorten > 1.02 ? Number(ratioAfterShorten.toFixed(3)) : 1.0;
              finalDurationMs = await applyAtempoAndVolumeToClip(
                rawClipPath,
                alignedClipPath,
                speedApplied,
                options.voiceConfig.volume
              );
            } else {
              // Apply max safe speed WITHOUT silently cutting speech, and mark NEEDS_REVIEW
              speedApplied = maxSafeSpeed;
              finalDurationMs = await applyAtempoAndVolumeToClip(
                rawClipPath,
                alignedClipPath,
                speedApplied,
                options.voiceConfig.volume
              );
              needsReview = true;
            }
          }
        } else {
          // Fits naturally — preserve natural timing, apply volume only if needed (no speech stretching!)
          if (Math.abs(options.voiceConfig.volume - 1.0) > 0.02) {
            finalDurationMs = await applyAtempoAndVolumeToClip(
              rawClipPath,
              alignedClipPath,
              1.0,
              options.voiceConfig.volume
            );
          } else {
            fs.copyFileSync(rawClipPath, alignedClipPath);
          }
        }

        const paddingMs = Math.max(0, targetDurationMs - finalDurationMs);
        finalClip = {
          id: seg.id,
          startMs: seg.startMs,
          endMs: seg.endMs,
          targetDurationMs,
          actualDurationMs: finalDurationMs,
          audioPath: alignedClipPath,
          engine: synth.actualEngine || options.ttsProvider.engineId,
          voiceId: voiceIdForAttempt,
          cacheFingerprint: fingerprint,
          status: needsReview ? 'NEEDS_REVIEW' : 'COMPLETED',
          speedApplied,
          paddingMs,
          alignedStartMs: seg.startMs,
          alignedEndMs: seg.startMs + finalDurationMs,
          shortened,
          needsReview,
          errorMessage: needsReview
            ? `Clip (${(finalDurationMs / 1000).toFixed(2)}s) exceeds target slot (${(targetDurationMs / 1000).toFixed(2)}s) even at ${maxSafeSpeed}x safe speed. Speech preserved — please shorten text or adjust timing.`
            : undefined,
          fallbackReason: synth.fallbackReason
        };
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        }
      }
    }

    if (!finalClip) {
      finalClip = {
        id: seg.id,
        startMs: seg.startMs,
        endMs: seg.endMs,
        targetDurationMs,
        actualDurationMs: 0,
        audioPath: '',
        engine: options.ttsProvider.engineId,
        voiceId: options.voiceConfig.voiceId,
        cacheFingerprint: fingerprint,
        status: 'FAILED',
        speedApplied: 1.0,
        paddingMs: 0,
        alignedStartMs: seg.startMs,
        alignedEndMs: seg.endMs,
        needsReview: true,
        errorMessage: lastErr || 'TTS generation failed.'
      };
    }

    updatedClips.push(finalClip);
    options.onSegmentUpdated?.(finalClip, updatedClips.length, orderedScript.length);

    // Light pacing between consecutive Pro AI TTS requests prevents instant RPM 429 spikes on single keys
    if (finalClip.engine === 'gemini_pro' && i + 1 < orderedScript.length) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // Assemble aligned master narration track in global timestamp order
  const masterNarrationPath = path.join(options.jobWorkDir, 'master_narration.mp3');
  const playableClips = updatedClips.filter(
    (c) => (c.status === 'COMPLETED' || c.status === 'NEEDS_REVIEW') && c.audioPath && fs.existsSync(c.audioPath)
  );

  const lastClipEndMs = playableClips.reduce(
    (maxEnd, c) => Math.max(maxEnd, c.alignedEndMs),
    0
  );
  const totalTimelineMs = Math.max(options.videoDurationMs, lastClipEndMs, 1000);

  if (playableClips.length === 0) {
    throw new Error('No playable TTS clips were generated.');
  }

  const masterDurationMs = await assembleAlignedMasterNarration(
    playableClips,
    totalTimelineMs,
    masterNarrationPath,
    options.jobWorkDir,
    options.voiceConfig.allowOverlap
  );

  return {
    clips: updatedClips,
    masterNarrationPath,
    masterNarrationDurationMs: masterDurationMs
  };
}

/**
 * Places every clip at its exact global `alignedStartMs` on a master timeline without duplicating clips.
 * Uses chunked batch mixing (up to 40 clips per batch) so even 2-hour movies with 1,000+ clips
 * stay completely immune to FFmpeg command-line / file-descriptor limits.
 */
export async function assembleAlignedMasterNarration(
  clips: DubVoiceClipRecord[],
  totalTimelineMs: number,
  outputPath: string,
  workDir: string,
  allowOverlap = false
): Promise<number> {
  const sorted = [...clips].sort((a, b) => a.alignedStartMs - b.alignedStartMs || a.id - b.id);
  const totalSec = Math.max(1, Number((totalTimelineMs / 1000).toFixed(3)));
  const batchSize = 36;
  const batchOutputs: string[] = [];

  // Prevent unintended overlap by slightly nudging startMs forward only if an un-allowed overlap occurs,
  // and write back the exact placed timestamps onto each clip so burned-in subtitles match voice 1:1.
  let prevEndMs = 0;
  const placed = sorted.map((clip) => {
    let startMs = Math.max(0, clip.alignedStartMs);
    if (!allowOverlap && startMs < prevEndMs) {
      startMs = prevEndMs + 25;
    }
    const endMs = startMs + clip.actualDurationMs;
    clip.alignedStartMs = startMs;
    clip.alignedEndMs = endMs;
    prevEndMs = Math.max(prevEndMs, endMs);
    return { ...clip, effectiveStartMs: startMs };
  });

  const finalRequiredSec = Math.max(totalSec, Number((prevEndMs / 1000 + 0.25).toFixed(3)));

  if (placed.length <= batchSize) {
    await mixClipBatchIntoTrack(placed, finalRequiredSec, outputPath);
    return await probeAudioDurationMs(outputPath);
  }

  const batchDir = path.join(workDir, 'narration_batches');
  if (!fs.existsSync(batchDir)) {
    fs.mkdirSync(batchDir, { recursive: true });
  }

  try {
    for (let i = 0; i < placed.length; i += batchSize) {
      const slice = placed.slice(i, i + batchSize);
      const batchPath = path.join(batchDir, `batch_${i}.wav`);
      await mixClipBatchIntoTrack(slice, finalRequiredSec, batchPath, true);
      batchOutputs.push(batchPath);
    }

    // Mix all batch tracks together cleanly (amix without volume drop via normalize=0)
    const args: string[] = ['-y'];
    for (const bp of batchOutputs) {
      args.push('-i', bp);
    }
    const labels = batchOutputs.map((_, idx) => `[${idx}:a]`).join('');
    const tmpOut = `${outputPath}.tmp.mp3`;
    args.push(
      '-filter_complex',
      `${labels}amix=inputs=${batchOutputs.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`,
      '-map',
      '[aout]',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      tmpOut
    );
    await execFileAsync('ffmpeg', args, { timeout: 600_000 });
    fs.renameSync(tmpOut, outputPath);
    return await probeAudioDurationMs(outputPath);
  } finally {
    try {
      fs.rmSync(batchDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

async function mixClipBatchIntoTrack(
  clips: Array<DubVoiceClipRecord & { effectiveStartMs: number }>,
  totalDurationSec: number,
  outputPath: string,
  asWav = false
): Promise<void> {
  const args: string[] = [
    '-y',
    '-f',
    'lavfi',
    '-t',
    String(totalDurationSec),
    '-i',
    'anullsrc=channel_layout=mono:sample_rate=24000'
  ];

  for (const c of clips) {
    args.push('-i', c.audioPath);
  }

  const filterParts: string[] = [];
  const mixInputs: string[] = ['[0:a]'];

  clips.forEach((c, idx) => {
    const inputIdx = idx + 1;
    const delayMs = Math.max(0, Math.round(c.effectiveStartMs));
    filterParts.push(
      `[${inputIdx}:a]aformat=sample_rates=24000:channel_layouts=mono,aresample=24000,adelay=${delayMs}:all=1[d${idx}]`
    );
    mixInputs.push(`[d${idx}]`);
  });

  filterParts.push(
    `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
  );

  const tmpOut = `${outputPath}.tmp${asWav ? '.wav' : '.mp3'}`;
  args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]');
  if (asWav) {
    args.push('-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', tmpOut);
  } else {
    args.push('-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', tmpOut);
  }

  await execFileAsync('ffmpeg', args, { timeout: 300_000 });
  fs.renameSync(tmpOut, outputPath);
}
