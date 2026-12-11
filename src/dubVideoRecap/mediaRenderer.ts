/**
 * Media Inspector, Audio Extractor & Background Video Renderer
 * for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Reuses the existing project renderer primitives (`buildOriginalRecapVideoEditFilters`,
 * `buildSubtitleAssText`, `measureOriginalRecapCueBoxesWithPango`) instead of inventing
 * an unrelated renderer:
 * - Source-pixel blur/mosaic (NEVER a dark rectangle) confined strictly to normalized coordinates
 * - Timed subtitles strictly active during `startMs <= t < endMs`
 * - Timed blur and timed text overlays strictly active during their configured ranges
 * - Atomic temporary write -> ffprobe video+audio verification -> atomic promote -> safe cleanup
 * - Long-video (>= 20 min) 25-min part checkpointing with 3s overlap, duplicate overlap removal,
 *   ordered concatenation, resume without re-rendering verified parts, and global SRT/VTT export.
 */

import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import {
  buildOriginalRecapVideoEditFilters,
  buildSubtitleAssText,
  resolveVideoEditContentRect,
  type OriginalRecapEditSettings,
  type SubtitleTimelineItem
} from '../originalRecapAutoFlow/promptsAndRules.ts';
import { measureOriginalRecapCueBoxesWithPango } from '../originalRecapAutoFlow/originalRecapService.ts';
import { computeAspectCanvasLayout, type BrandGridPos } from '../utils/recapEngine';
import {
  generateSrtFromScript,
  generateVttFromScript,
  planLongVideoParts
} from './validation';
import type {
  DubEditSettings,
  DubIntroThumbnailConfig,
  DubLongVideoPartCheckpoint,
  DubMediaInspection,
  DubScriptSegment,
  DubVoiceClipRecord
} from './types';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const FONTS_DIR = path.join(PROJECT_ROOT, 'public', 'fonts');

function parseFpsFraction(rateStr?: string): number {
  if (!rateStr) return 30;
  const parts = String(rateStr).split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const n = Number(rateStr);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : 30;
}

/**
 * Step 2: Inspect duration, resolution, rotation, frame rate, audio track, video track,
 * and estimated working storage requirements.
 */
export async function inspectSourceMedia(
  videoPath: string,
  originalFileName?: string
): Promise<DubMediaInspection> {
  if (!fs.existsSync(videoPath)) {
    throw new Error('Source video file does not exist.');
  }
  const stat = fs.statSync(videoPath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration,side_data_list:stream_tags=rotate:format=duration,bit_rate,size',
      '-of',
      'json',
      videoPath
    ],
    { timeout: 30_000 }
  );

  const parsed = JSON.parse(stdout || '{}');
  const streams: Array<Record<string, any>> = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s?.codec_type === 'video' && Number(s.width) > 0);
  const audioStream = streams.find((s) => s?.codec_type === 'audio');

  let width = Number(videoStream?.width || 1280);
  let height = Number(videoStream?.height || 720);
  const tagRot = Number(videoStream?.tags?.rotate || 0);
  const sideRot = Array.isArray(videoStream?.side_data_list)
    ? Number(videoStream.side_data_list.find((d: any) => d?.rotation !== undefined)?.rotation || 0)
    : 0;
  const rotation = Math.round(tagRot || sideRot || 0);
  if (Math.abs(rotation) === 90 || Math.abs(rotation) === 270) {
    [width, height] = [height, width];
  }
  width = Math.max(64, width - (width % 2));
  height = Math.max(64, height - (height % 2));

  const formatDur = Number(parsed?.format?.duration);
  const vidDur = Number(videoStream?.duration);
  const audDur = Number(audioStream?.duration);
  const bestDurSec =
    Number.isFinite(formatDur) && formatDur > 0
      ? formatDur
      : Number.isFinite(vidDur) && vidDur > 0
        ? vidDur
        : Number.isFinite(audDur) && audDur > 0
          ? audDur
          : 0;

  const fps = parseFpsFraction(videoStream?.avg_frame_rate || videoStream?.r_frame_rate);
  const bitrateKbps = parsed?.format?.bit_rate
    ? Math.round(Number(parsed.format.bit_rate) / 1000)
    : undefined;

  // Estimate temporary workspace requirement (~2.5x input size + 50MB for TTS/parts)
  const estimatedWorkBytes = Math.round(stat.size * 2.5 + 50 * 1024 * 1024);

  return {
    fileName: originalFileName || path.basename(videoPath),
    fileSizeBytes: stat.size,
    estimatedWorkBytes,
    durationMs: Math.round(bestDurSec * 1000),
    width,
    height,
    rotation,
    fps,
    hasAudio: Boolean(audioStream),
    hasVideo: Boolean(videoStream),
    videoCodec: String(videoStream?.codec_name || 'unknown'),
    audioCodec: String(audioStream?.codec_name || 'none'),
    bitrateKbps
  };
}

/**
 * Step 3: Extract compact 16kHz mono MP3 audio track suitable for AssemblyAI transcription.
 */
export async function extractAudioTrackForAssemblyAi(
  videoPath: string,
  outputAudioPath: string
): Promise<{ audioPath: string; sizeBytes: number }> {
  const dir = path.dirname(outputAudioPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${outputAudioPath}.tmp.mp3`;
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      tmpPath
    ],
    { timeout: 600_000 }
  );
  if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size <= 0) {
    throw new Error('Failed to extract audio track from source video.');
  }
  fs.renameSync(tmpPath, outputAudioPath);
  return { audioPath: outputAudioPath, sizeBytes: fs.statSync(outputAudioPath).size };
}

/**
 * Verifies a rendered MP4 contains valid video AND audio streams with non-zero duration.
 */
export async function verifyRenderedMp4(mp4Path: string): Promise<{
  valid: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
  durationMs: number;
  error?: string;
}> {
  if (!fs.existsSync(mp4Path) || fs.statSync(mp4Path).size < 1024) {
    return { valid: false, hasVideo: false, hasAudio: false, durationMs: 0, error: 'Output file missing or empty' };
  }
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type:format=duration',
        '-of',
        'json',
        mp4Path
      ],
      { timeout: 30_000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams: Array<{ codec_type?: string }> = Array.isArray(parsed.streams)
      ? parsed.streams
      : [];
    const hasVideo = streams.some((s) => s.codec_type === 'video');
    const hasAudio = streams.some((s) => s.codec_type === 'audio');
    const durationMs = Math.round((Number(parsed?.format?.duration) || 0) * 1000);
    const valid = hasVideo && hasAudio && durationMs > 200;
    return {
      valid,
      hasVideo,
      hasAudio,
      durationMs,
      error: valid
        ? undefined
        : `MP4 verification failed (hasVideo=${hasVideo}, hasAudio=${hasAudio}, durationMs=${durationMs})`
    };
  } catch (err) {
    return {
      valid: false,
      hasVideo: false,
      hasAudio: false,
      durationMs: 0,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

function escapeAssPathForFfmpeg(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function computeBrandLogoOverlayXY(
  pos: BrandGridPos,
  outW: number,
  outH: number,
  logoSize: number
): { x: number; y: number } {
  const padX = Math.round(outW * 0.04);
  const padTop = Math.round(outH * 0.04);
  const padBottom = Math.round(outH * 0.14);
  const row = pos[0] || 't';
  const col = pos[1] || 'l';
  let x = padX;
  if (col === 'c') x = Math.round((outW - logoSize) / 2);
  else if (col === 'r') x = Math.max(0, outW - logoSize - padX);
  let y = padTop;
  if (row === 'm') y = Math.round((outH - logoSize) / 2);
  else if (row === 'b') y = Math.max(0, outH - logoSize - padBottom);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

function buildPartRelativeEditSettings(
  edit: DubEditSettings,
  partStartMs: number,
  partEndMs: number
): OriginalRecapEditSettings {
  const partStartSec = partStartMs / 1000;
  const partEndSec = partEndMs / 1000;

  // Clip timed blurs & timed text overlays strictly to this part's time window
  const timedBlurs = (edit.timedBlurs || [])
    .filter((tb) => tb.endMs > partStartMs && tb.startMs < partEndMs)
    .map((tb) => ({
      id: tb.id,
      startSec: Math.max(0, Number((tb.startMs / 1000 - partStartSec).toFixed(3))),
      endSec: Math.min(
        Number((partEndSec - partStartSec).toFixed(3)),
        Number((tb.endMs / 1000 - partStartSec).toFixed(3))
      ),
      x: tb.xPct,
      y: tb.yPct,
      width: tb.widthPct,
      height: tb.heightPct,
      blurStrength: typeof tb.blurStrength === 'number' ? tb.blurStrength : 24
    }))
    .filter((tb) => tb.endSec > tb.startSec);

  const timedTexts = (edit.timedTexts || [])
    .filter((tt) => tt.endMs > partStartMs && tt.startMs < partEndMs && tt.text.trim())
    .map((tt) => ({
      id: tt.id,
      startSec: Math.max(0, Number((tt.startMs / 1000 - partStartSec).toFixed(3))),
      endSec: Math.min(
        Number((partEndSec - partStartSec).toFixed(3)),
        Number((tt.endMs / 1000 - partStartSec).toFixed(3))
      ),
      text: tt.text.trim(),
      x: tt.xPct,
      y: tt.yPct,
      fontSize: tt.fontSize,
      color: tt.color,
      bgColor: tt.bgColor || ''
    }))
    .filter((tt) => tt.endSec > tt.startSec);

  // If multi-box blurRegions is present, we apply them explicitly below so disable single legacy blurWatermark here
  const hasMultiBlur = Boolean(edit.blurEnabled && Array.isArray(edit.blurRegions) && edit.blurRegions.length > 0);

  return {
    aspectRatio: edit.aspectRatio,
    fitMode: edit.fitMode,
    outputHD: edit.outputHD,
    mirror: edit.mirror,
    zoom: edit.zoom,
    crop: Boolean(edit.crop),
    grain: Boolean(edit.grain),
    colorShift: Boolean(edit.colorShift),
    colorShiftPreset: edit.colorShiftPreset || 'capcut_4k',
    blurWatermark: edit.blurEnabled && !hasMultiBlur,
    blurX: edit.blurBox.xPct,
    blurY: edit.blurBox.yPct,
    blurWidth: edit.blurBox.widthPct,
    blurHeight: edit.blurBox.heightPct,
    timedBlurs,
    timedTexts
  };
}

export function resolveVoiceSyncedScript(
  script: DubScriptSegment[],
  voiceClips?: DubVoiceClipRecord[]
): DubScriptSegment[] {
  if (!Array.isArray(voiceClips) || voiceClips.length === 0) return script;
  const clipMap = new Map<number, DubVoiceClipRecord>();
  for (const c of voiceClips) {
    if ((c.status === 'COMPLETED' || c.status === 'NEEDS_REVIEW') && c.actualDurationMs > 0) {
      clipMap.set(c.id, c);
    }
  }
  if (clipMap.size === 0) return script;
  return script.map((seg) => {
    const clip = clipMap.get(seg.id);
    if (!clip) return seg;
    const startMs = Math.max(0, Math.round(clip.alignedStartMs));
    const endMs = Math.max(startMs + 250, Math.round(clip.alignedEndMs));
    return {
      ...seg,
      startMs,
      endMs,
      durationMs: endMs - startMs
    };
  });
}

export interface AutoCutRecapCutSegment {
  id: number;
  text: string;
  audioPath: string;
  /** Original video slice start/end in ms */
  sourceStartMs: number;
  sourceEndMs: number;
  sourceDurationMs: number;
  /** Smooth speed factor applied to the source visual clip (0.72..1.45) */
  videoSpeedFactor: number;
  /** Spoken Burmese voice duration in ms */
  voiceDurationMs: number;
  /** Silence breath gap appended after this cut in ms */
  gapAfterMs: number;
  /** Exact cut duration on the compacted output timeline (voiceDurationMs + gapAfterMs) */
  cutDurationMs: number;
  /** Exact output timeline window where this spoken line & subtitle appear */
  outputStartMs: number;
  outputEndMs: number;
}

export interface AutoCutRecapPlan {
  cuts: AutoCutRecapCutSegment[];
  compactedScript: DubScriptSegment[];
  totalOutputMs: number;
  sourceDurationMs: number;
  gapMs: number;
}

/**
 * Pure, deterministic Voice-First Auto-Cut Recap planner.
 * Eliminates silent/unspoken dead air from the source video by letting each Burmese TTS clip
 * drive the compacted timeline, trimming or smoothly speed-fitting its matching source scene
 * so Video, Burmese Voice, and Subtitles stay 100% locked with zero cumulative drift.
 */
export function buildAutoCutRecapTimelinePlan(
  script: DubScriptSegment[],
  voiceClips: DubVoiceClipRecord[] | undefined,
  sourceDurationMs: number,
  gapMs = 180
): AutoCutRecapPlan {
  const safeSourceDurMs = Math.max(1000, Math.round(sourceDurationMs || 1000));
  const safeGapMs = Math.max(60, Math.min(600, Math.round(gapMs || 180)));
  const clipById = new Map<number, DubVoiceClipRecord>();
  for (const c of voiceClips || []) {
    if (
      (c.status === 'COMPLETED' || c.status === 'NEEDS_REVIEW') &&
      c.audioPath &&
      c.actualDurationMs > 60
    ) {
      clipById.set(c.id, c);
    }
  }

  const ordered = [...(script || [])]
    .filter((s) => s.text && s.text.trim().length > 0 && clipById.has(s.id))
    .sort((a, b) => a.startMs - b.startMs || a.id - b.id);

  const cuts: AutoCutRecapCutSegment[] = [];
  const compactedScript: DubScriptSegment[] = [];
  let cursorMs = 0;

  for (let i = 0; i < ordered.length; i++) {
    const seg = ordered[i];
    const nextSeg = i + 1 < ordered.length ? ordered[i + 1] : null;
    const clip = clipById.get(seg.id)!;

    const voiceDurationMs = Math.max(120, Math.round(clip.actualDurationMs));
    const isLast = i === ordered.length - 1;
    const gapAfterMs = isLast ? 150 : safeGapMs;
    const cutDurationMs = voiceDurationMs + gapAfterMs;

    const rawStartMs = Math.max(0, Math.min(safeSourceDurMs - 150, Math.round(seg.startMs)));
    const rawEndMs = Math.max(rawStartMs + 150, Math.min(safeSourceDurMs, Math.round(seg.endMs)));
    const origDurMs = rawEndMs - rawStartMs;

    let sourceStartMs = rawStartMs;
    let sourceEndMs = rawEndMs;
    let videoSpeedFactor = 1.0;

    if (origDurMs >= cutDurationMs) {
      const ratio = origDurMs / cutDurationMs;
      if (ratio <= 1.45) {
        // Show the entire scene smoothly with gentle speed-up (<=1.45x)
        videoSpeedFactor = Number(ratio.toFixed(4));
      } else {
        // Very long source scene: keep crisp 1.35x dynamic pacing and trim cleanly
        videoSpeedFactor = 1.35;
        const neededSrcMs = Math.round(cutDurationMs * videoSpeedFactor);
        sourceEndMs = Math.min(safeSourceDurMs, sourceStartMs + neededSrcMs);
      }
    } else {
      // Source scene is shorter than Burmese voice: borrow natural visual tail before next spoken line first
      const nextBoundaryMs = nextSeg
        ? Math.max(rawEndMs, Math.min(safeSourceDurMs, Math.round(nextSeg.startMs)))
        : safeSourceDurMs;
      const desiredEndMs = Math.min(nextBoundaryMs, sourceStartMs + cutDurationMs);
      sourceEndMs = Math.max(rawEndMs, desiredEndMs);
      let availMs = sourceEndMs - sourceStartMs;

      if (availMs < cutDurationMs && sourceStartMs > 0) {
        // Borrow small lead-in up to 350ms if helpful without going negative
        const prevEndBound = cuts.length > 0 ? cuts[cuts.length - 1].sourceEndMs : 0;
        const leadBorrow = Math.min(350, Math.max(0, sourceStartMs - prevEndBound), cutDurationMs - availMs);
        sourceStartMs -= leadBorrow;
        availMs = sourceEndMs - sourceStartMs;
      }

      if (availMs < cutDurationMs) {
        // Gentle slow-down (clamped >= 0.72x) so video keeps moving smoothly with zero freeze
        videoSpeedFactor = Number(Math.max(0.72, availMs / cutDurationMs).toFixed(4));
        const maxNeededSrcMs = Math.round(cutDurationMs * videoSpeedFactor);
        sourceEndMs = Math.min(safeSourceDurMs, Math.max(sourceStartMs + 150, sourceStartMs + maxNeededSrcMs));
      } else {
        videoSpeedFactor = 1.0;
      }
    }

    const sourceDurationMsSlice = Math.max(150, sourceEndMs - sourceStartMs);
    const outputStartMs = cursorMs;
    const outputEndMs = outputStartMs + voiceDurationMs;
    cursorMs += cutDurationMs;

    cuts.push({
      id: seg.id,
      text: seg.text.trim(),
      audioPath: clip.audioPath,
      sourceStartMs,
      sourceEndMs,
      sourceDurationMs: sourceDurationMsSlice,
      videoSpeedFactor,
      voiceDurationMs,
      gapAfterMs,
      cutDurationMs,
      outputStartMs,
      outputEndMs
    });

    compactedScript.push({
      ...seg,
      startMs: outputStartMs,
      endMs: outputEndMs,
      durationMs: voiceDurationMs
    });
  }

  return {
    cuts,
    compactedScript,
    totalOutputMs: cursorMs,
    sourceDurationMs: safeSourceDurMs,
    gapMs: safeGapMs
  };
}

/**
 * Builds compacted Auto-Cut base video (`autocut_source.mp4`) and matching tight Burmese voice
 * track (`autocut_narration.mp3`) using bounded batches so both 0:44 shorts and 2-hour movies
 * render fast with low RAM and exact millisecond lock across every cut.
 */
async function assembleAutoCutBaseMedia(params: {
  sourceVideoPath: string;
  inspection: DubMediaInspection;
  plan: AutoCutRecapPlan;
  workDir: string;
  keepOriginalAudio: boolean;
  onProgress?: (pct: number, message: string) => void;
  signal?: AbortSignal;
}): Promise<{ autoCutVideoPath: string; autoCutAudioPath: string }> {
  const { sourceVideoPath, inspection, plan, workDir, keepOriginalAudio, onProgress, signal } = params;
  const cutsDir = path.join(workDir, 'autocut_batches');
  if (!fs.existsSync(cutsDir)) {
    fs.mkdirSync(cutsDir, { recursive: true });
  }

  const outW = Math.max(64, inspection.width - (inspection.width % 2));
  const outH = Math.max(64, inspection.height - (inspection.height % 2));

  // 1) Build compacted Auto-Cut Burmese Narration Audio (batches of up to 24 clips)
  const audioBatchSize = 24;
  const audioBatchPaths: string[] = [];
  const totalAudioBatches = Math.ceil(plan.cuts.length / audioBatchSize);

  for (let b = 0; b < totalAudioBatches; b++) {
    if (signal?.aborted) throw new Error('Auto-Cut render was cancelled.');
    const slice = plan.cuts.slice(b * audioBatchSize, (b + 1) * audioBatchSize);
    const batchAudioOut = path.join(cutsDir, `audio_batch_${b}.mp3`);
    const args: string[] = ['-y'];
    const filterParts: string[] = [];
    const concatInputs: string[] = [];

    for (let i = 0; i < slice.length; i++) {
      const cut = slice[i];
      args.push('-i', cut.audioPath);
      const cutSec = Number((cut.cutDurationMs / 1000).toFixed(3));
      const padSec = Number(((cut.gapAfterMs + 300) / 1000).toFixed(3));
      filterParts.push(
        `[${i}:a]aresample=44100,aformat=channel_layouts=mono,apad=pad_dur=${padSec},atrim=duration=${cutSec},asetpts=PTS-STARTPTS[ac${i}]`
      );
      concatInputs.push(`[ac${i}]`);
    }

    if (slice.length === 1) {
      filterParts.push(`${concatInputs[0]}anull[aout]`);
    } else {
      filterParts.push(`${concatInputs.join('')}concat=n=${slice.length}:v=0:a=1[aout]`);
    }

    args.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[aout]',
      '-ar',
      '44100',
      '-ac',
      '1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      batchAudioOut
    );
    await execFileAsync('ffmpeg', args, { timeout: 600_000 });
    audioBatchPaths.push(batchAudioOut);
  }

  const autoCutAudioPath = path.join(workDir, 'autocut_narration.mp3');
  if (audioBatchPaths.length === 1) {
    fs.renameSync(audioBatchPaths[0], autoCutAudioPath);
  } else {
    const audioConcatList = path.join(cutsDir, 'audio_concat.txt');
    fs.writeFileSync(
      audioConcatList,
      audioBatchPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
      'utf8'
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
        audioConcatList,
        '-ar',
        '44100',
        '-ac',
        '1',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '128k',
        autoCutAudioPath
      ],
      { timeout: 600_000 }
    );
  }

  onProgress?.(
    18,
    `Auto-Cut audio locked (${(plan.totalOutputMs / 1000).toFixed(1)}s from ${(plan.sourceDurationMs / 1000).toFixed(1)}s). Cutting & syncing ${plan.cuts.length} video scenes...`
  );

  // 2) Build compacted Auto-Cut Source Video (batches of up to 12 cuts for low RAM & fast seek)
  const videoBatchSize = 12;
  const videoBatchPaths: string[] = [];
  const totalVideoBatches = Math.ceil(plan.cuts.length / videoBatchSize);
  const includeSourceAudio = Boolean(keepOriginalAudio && inspection.hasAudio);

  for (let b = 0; b < totalVideoBatches; b++) {
    if (signal?.aborted) throw new Error('Auto-Cut render was cancelled.');
    const slice = plan.cuts.slice(b * videoBatchSize, (b + 1) * videoBatchSize);
    const batchVideoOut = path.join(cutsDir, `video_batch_${b}.mp4`);
    const args: string[] = ['-y'];
    const filterParts: string[] = [];
    const concatPairs: string[] = [];

    for (let i = 0; i < slice.length; i++) {
      const cut = slice[i];
      const srcStartSec = Number((cut.sourceStartMs / 1000).toFixed(3));
      // Request small +0.35s read margin so speed-up / frame rounding never starves the tail
      const srcReadSec = Number(((cut.sourceDurationMs + 350) / 1000).toFixed(3));
      const cutSec = Number((cut.cutDurationMs / 1000).toFixed(3));
      const spd = Math.max(0.5, Math.min(2.0, cut.videoSpeedFactor)).toFixed(4);

      args.push('-ss', String(srcStartSec), '-t', String(srcReadSec), '-i', sourceVideoPath);

      filterParts.push(
        `[${i}:v]setpts=(PTS-STARTPTS)/${spd},fps=30,scale=${outW}:${outH}:flags=fast_bilinear,setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=0.6,trim=duration=${cutSec},setpts=PTS-STARTPTS[vc${i}]`
      );
      if (includeSourceAudio) {
        const atempoVal = Math.max(0.5, Math.min(2.0, cut.videoSpeedFactor)).toFixed(4);
        filterParts.push(
          `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,atempo=${atempoVal},apad=pad_dur=0.6,atrim=duration=${cutSec},asetpts=PTS-STARTPTS[va${i}]`
        );
        concatPairs.push(`[vc${i}][va${i}]`);
      } else {
        concatPairs.push(`[vc${i}]`);
      }
    }

    if (slice.length === 1) {
      filterParts.push(`[vc0]null[vout]`);
      if (includeSourceAudio) {
        filterParts.push(`[va0]anull[aout]`);
      }
    } else if (includeSourceAudio) {
      filterParts.push(`${concatPairs.join('')}concat=n=${slice.length}:v=1:a=1[vout][aout]`);
    } else {
      filterParts.push(`${concatPairs.join('')}concat=n=${slice.length}:v=1:a=0[vout]`);
    }

    args.push('-filter_complex', filterParts.join(';'), '-map', '[vout]');
    if (includeSourceAudio) {
      args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '128k');
    } else {
      args.push('-an');
    }
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      batchVideoOut
    );

    await execFileAsync('ffmpeg', args, { timeout: 1_200_000 });
    videoBatchPaths.push(batchVideoOut);

    const pct = 18 + Math.round(((b + 1) / totalVideoBatches) * 28);
    onProgress?.(
      pct,
      `Auto-Cut video batch ${b + 1}/${totalVideoBatches} ready (${plan.cuts.length} cuts)...`
    );
  }

  const autoCutVideoPath = path.join(workDir, 'autocut_source.mp4');
  if (videoBatchPaths.length === 1) {
    fs.renameSync(videoBatchPaths[0], autoCutVideoPath);
  } else {
    const videoConcatList = path.join(cutsDir, 'video_concat.txt');
    fs.writeFileSync(
      videoConcatList,
      videoBatchPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
      'utf8'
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
        videoConcatList,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        autoCutVideoPath
      ],
      { timeout: 600_000 }
    );
  }

  try {
    fs.rmSync(cutsDir, { recursive: true, force: true });
  } catch {}

  return { autoCutVideoPath, autoCutAudioPath };
}

function buildPartRelativeSubtitleTimeline(
  script: DubScriptSegment[],
  partStartMs: number,
  partEndMs: number
): SubtitleTimelineItem[] {
  const partDurSec = Math.max(0.1, (partEndMs - partStartMs) / 1000);
  const items: SubtitleTimelineItem[] = [];
  let idx = 1;
  for (const seg of script) {
    if (!seg.text || !seg.text.trim()) continue;
    if (seg.endMs <= partStartMs || seg.startMs >= partEndMs) continue;
    const relStart = Math.max(0, (seg.startMs - partStartMs) / 1000);
    const relEnd = Math.min(partDurSec, (seg.endMs - partStartMs) / 1000);
    if (relEnd <= relStart + 0.05) continue;
    items.push({
      sentenceIndex: idx++,
      startSec: Number(relStart.toFixed(3)),
      endSec: Number(relEnd.toFixed(3)),
      text: seg.text.trim()
    });
  }
  return items;
}

async function renderSinglePartMp4(params: {
  sourceVideoPath: string;
  masterNarrationPath: string;
  inspection: DubMediaInspection;
  script: DubScriptSegment[];
  editSettings: DubEditSettings;
  part: DubLongVideoPartCheckpoint;
  outputPartPath: string;
  workDir: string;
  signal?: AbortSignal;
}): Promise<void> {
  const {
    sourceVideoPath,
    masterNarrationPath,
    inspection,
    script,
    editSettings,
    part,
    outputPartPath,
    workDir
  } = params;

  const partStartSec = Number((part.startMs / 1000).toFixed(3));
  const partDurSec = Number(((part.endMs - part.startMs) / 1000).toFixed(3));

  const relEditSettings = buildPartRelativeEditSettings(editSettings, part.startMs, part.endMs);

  // Optional Frame Zoom (100%..130%) applied cleanly before framing
  const frameZoomPct = Math.max(100, Math.min(130, Number(editSettings.frameZoom || 100)));
  const videoFilterParts: string[] = [];
  let sourceVideoInputLabel = '[0:v]';
  if (frameZoomPct > 100) {
    const z = Number((frameZoomPct / 100).toFixed(3));
    videoFilterParts.push(
      `[0:v]crop=iw/${z}:ih/${z}:(iw-iw/${z})/2:(ih-ih/${z})/2[vfzoom]`
    );
    sourceVideoInputLabel = '[vfzoom]';
  }

  // Handle custom Pad framing (padSize / padX / padY) or Crop focus (top / bottom) accurately
  const hasCustomPadTransform =
    editSettings.aspectRatio !== 'original' &&
    editSettings.fitMode === 'pad' &&
    (Math.abs((editSettings.padSize ?? 1) - 1) > 0.01 ||
      Math.abs(editSettings.padX ?? 0) > 0.5 ||
      Math.abs(editSettings.padY ?? 0) > 0.5);
  const hasCustomCropFocus =
    editSettings.aspectRatio !== 'original' &&
    editSettings.fitMode === 'crop' &&
    (editSettings.focus === 'top' || editSettings.focus === 'bottom');

  const filterPlan = buildOriginalRecapVideoEditFilters(
    inspection.width,
    inspection.height,
    relEditSettings,
    sourceVideoInputLabel
  );

  for (const rawPart of filterPlan.filterGraphParts) {
    if (hasCustomCropFocus && rawPart.includes('force_original_aspect_ratio=increase,crop=')) {
      const yExpr = editSettings.focus === 'top' ? '0' : `ih-${filterPlan.outH}`;
      videoFilterParts.push(
        rawPart.replace(
          `crop=${filterPlan.outW}:${filterPlan.outH}`,
          `crop=${filterPlan.outW}:${filterPlan.outH}:(iw-${filterPlan.outW})/2:${yExpr}`
        )
      );
    } else if (
      hasCustomPadTransform &&
      rawPart.startsWith('[vfg_in]scale=') &&
      rawPart.endsWith('[vfg_scaled]')
    ) {
      const padLayout = computeAspectCanvasLayout(
        inspection.width,
        inspection.height,
        editSettings.aspectRatio,
        {
          fitMode: 'pad',
          padSize: editSettings.padSize ?? 1,
          padX: editSettings.padX ?? 0,
          padY: editSettings.padY ?? 0,
          outputHD: editSettings.outputHD
        }
      );
      const scaleRatioX = filterPlan.outW / Math.max(1, padLayout.outW);
      const scaleRatioY = filterPlan.outH / Math.max(1, padLayout.outH);
      const fgW = Math.max(16, Math.round((padLayout.fgW * scaleRatioX) / 2) * 2);
      const fgH = Math.max(16, Math.round((padLayout.fgH * scaleRatioY) / 2) * 2);
      videoFilterParts.push(`[vfg_in]scale=${fgW}:${fgH}:flags=fast_bilinear[vfg_scaled]`);
    } else if (
      hasCustomPadTransform &&
      rawPart.startsWith('[vbg_blur][vfg_scaled]overlay=')
    ) {
      const padLayout = computeAspectCanvasLayout(
        inspection.width,
        inspection.height,
        editSettings.aspectRatio,
        {
          fitMode: 'pad',
          padSize: editSettings.padSize ?? 1,
          padX: editSettings.padX ?? 0,
          padY: editSettings.padY ?? 0,
          outputHD: editSettings.outputHD
        }
      );
      const scaleRatioX = filterPlan.outW / Math.max(1, padLayout.outW);
      const scaleRatioY = filterPlan.outH / Math.max(1, padLayout.outH);
      const fgX = Math.round(padLayout.fgX * scaleRatioX);
      const fgY = Math.round(padLayout.fgY * scaleRatioY);
      videoFilterParts.push(
        `[vbg_blur][vfg_scaled]overlay=${fgX}:${fgY},setsar=1[vframed]`
      );
    } else {
      videoFilterParts.push(rawPart);
    }
  }
  let finalVideoLabel = filterPlan.outputLabel;

  // Apply multi-region Blur Boxes (Paid Mod) with real source-pixel boxblur
  const activeBlurRegions =
    editSettings.blurEnabled && Array.isArray(editSettings.blurRegions)
      ? editSettings.blurRegions.filter((r) => r && r.width > 1 && r.height > 1)
      : [];
  for (let bi = 0; bi < activeBlurRegions.length; bi++) {
    const r = activeBlurRegions[bi];
    let bx = Math.max(0, Math.min(filterPlan.outW - 16, Math.round((r.x / 100) * filterPlan.outW)));
    let by = Math.max(0, Math.min(filterPlan.outH - 16, Math.round((r.y / 100) * filterPlan.outH)));
    let bw = Math.max(16, Math.min(filterPlan.outW - bx, Math.round((r.width / 100) * filterPlan.outW)));
    let bh = Math.max(16, Math.min(filterPlan.outH - by, Math.round((r.height / 100) * filterPlan.outH)));
    bx -= bx % 2;
    by -= by % 2;
    bw = Math.max(16, bw - (bw % 2));
    bh = Math.max(16, bh - (bh % 2));
    if (bx + bw > filterPlan.outW) bw = Math.max(16, filterPlan.outW - bx - ((filterPlan.outW - bx) % 2));
    if (by + bh > filterPlan.outH) bh = Math.max(16, filterPlan.outH - by - ((filterPlan.outH - by) % 2));
    const minSide = Math.min(bw, bh);
    const maxR = Math.max(1, Math.min(20, Math.floor(minSide / 2) - 1));
    const lumaR = Math.max(1, Math.min(maxR, Math.round((r.blurStrength ?? 24) / 1.5)));
    const chromaR = Math.max(1, Math.min(Math.floor(minSide / 4) - 1, lumaR));
    videoFilterParts.push(`${finalVideoLabel}split=2[vmbase_${bi}][vmsrc_${bi}]`);
    videoFilterParts.push(`[vmsrc_${bi}]crop=${bw}:${bh}:${bx}:${by},boxblur=${lumaR}:2:${chromaR}:1[vmbox_${bi}]`);
    videoFilterParts.push(`[vmbase_${bi}][vmbox_${bi}]overlay=${bx}:${by}[vmout_${bi}]`);
    finalVideoLabel = `[vmout_${bi}]`;
  }

  // Apply Full-Width Original Subtitle Cover Band (real source-pixel blur)
  const coverBand = editSettings.coverSubtitleBand;
  if (coverBand?.enabled) {
    const hPct = Math.max(3, Math.min(50, Number(coverBand.heightPct ?? 14)));
    const bPct = Math.max(0, Math.min(60, Number(coverBand.bottomPct ?? 6)));
    let bh = Math.max(16, Math.round((hPct / 100) * filterPlan.outH));
    let by = Math.max(
      0,
      Math.min(filterPlan.outH - bh, Math.round(((100 - bPct - hPct) / 100) * filterPlan.outH))
    );
    by -= by % 2;
    bh = Math.max(16, bh - (bh % 2));
    if (by + bh > filterPlan.outH) bh = Math.max(16, filterPlan.outH - by - ((filterPlan.outH - by) % 2));
    const minSide = Math.min(filterPlan.outW, bh);
    const maxR = Math.max(1, Math.min(20, Math.floor(minSide / 2) - 1));
    const lumaR = Math.max(1, Math.min(maxR, Math.round((coverBand.blurStrength ?? 20) / 1.5)));
    const chromaR = Math.max(1, Math.min(Math.floor(minSide / 4) - 1, lumaR));
    videoFilterParts.push(`${finalVideoLabel}split=2[vcbase][vcsrc]`);
    videoFilterParts.push(`[vcsrc]crop=${filterPlan.outW}:${bh}:0:${by},boxblur=${lumaR}:2:${chromaR}:1[vcbox]`);
    videoFilterParts.push(`[vcbase][vcbox]overlay=0:${by}[vcout]`);
    finalVideoLabel = '[vcout]';
  }

  // Optional Circular Brand Logo PNG overlay (input index 2 when active)
  let brandLogoPath: string | null = null;
  const brandLogoCfg = editSettings.brandLogo;
  if (
    brandLogoCfg?.enabled &&
    typeof brandLogoCfg.dataUrl === 'string' &&
    brandLogoCfg.dataUrl.startsWith('data:image/')
  ) {
    try {
      const base64Part = brandLogoCfg.dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
      const buf = Buffer.from(base64Part, 'base64');
      if (buf.byteLength > 64) {
        brandLogoPath = path.join(workDir, `part_${part.partIndex}_brand_logo.png`);
        fs.writeFileSync(brandLogoPath, buf);
      }
    } catch {
      brandLogoPath = null;
    }
  }

  if (brandLogoPath && brandLogoCfg?.enabled) {
    const rawSize = Math.round((brandLogoCfg.sizePx || 52) * (filterPlan.outW / 540));
    const logoSize = Math.max(24, Math.min(Math.round(filterPlan.outW * 0.45), rawSize - (rawSize % 2)));
    const opacityFloat = Math.max(0.1, Math.min(1.0, (brandLogoCfg.opacity ?? 90) / 100)).toFixed(2);
    const { x: lx, y: ly } = computeBrandLogoOverlayXY(
      brandLogoCfg.pos || 'tl',
      filterPlan.outW,
      filterPlan.outH,
      logoSize
    );
    videoFilterParts.push(
      `[2:v]scale=${logoSize}:${logoSize},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),min(W,H)/2),alpha(X,Y)*${opacityFloat},0)'[vblogo_rgba]`
    );
    videoFilterParts.push(`${finalVideoLabel}[vblogo_rgba]overlay=${lx}:${ly}:format=auto[vblogo_out]`);
    finalVideoLabel = '[vblogo_out]';
  }

  // Build ASS subtitle + timed-text + watermark file strictly for this part's time range
  const relTimeline = editSettings.burnInSubtitles
    ? buildPartRelativeSubtitleTimeline(script, part.startMs, part.endMs)
    : [];
  const hasTimedTexts = (relEditSettings.timedTexts || []).length > 0;
  const effectiveWmCfg = editSettings.watermarkConfig
    ? {
        enabled: Boolean(editSettings.watermarkConfig.enabled && editSettings.watermarkConfig.text.trim()),
        text: editSettings.watermarkConfig.text,
        opacity: editSettings.watermarkConfig.opacity ?? 75,
        pos: editSettings.watermarkConfig.pos || 'tr',
        sizePx: editSettings.watermarkConfig.sizePx || 18,
        moving: Boolean(editSettings.watermarkConfig.moving)
      }
    : {
        enabled: Boolean(editSettings.watermarkEnabled && editSettings.watermarkText.trim()),
        text: editSettings.watermarkText,
        opacity: editSettings.watermarkOpacity ?? 75,
        pos: 'tr' as BrandGridPos,
        sizePx: 18,
        moving: false
      };
  const needsAssOverlay = relTimeline.length > 0 || hasTimedTexts || effectiveWmCfg.enabled;

  let assPath: string | null = null;
  if (needsAssOverlay) {
    const contentRect = resolveVideoEditContentRect(
      inspection.width,
      inspection.height,
      editSettings,
      filterPlan.outW,
      filterPlan.outH
    );
    const ratioSafeSub = computeRatioSafeSubtitleLayout(
      contentRect ? contentRect.width : filterPlan.outW,
      contentRect ? contentRect.height : filterPlan.outH,
      editSettings.subtitleFontSize,
      editSettings.subtitlePositionY
    );
    const assText = buildSubtitleAssText(
      relTimeline,
      filterPlan.outW,
      filterPlan.outH,
      'Burmese',
      {
        subtitlesEnabled: editSettings.burnInSubtitles && relTimeline.length > 0,
        fontStyle: editSettings.subtitleFontStyle,
        fontSize: ratioSafeSub.fontSize,
        positionY: ratioSafeSub.positionY,
        style: editSettings.subtitleStyle,
        boxColor: editSettings.subtitleBoxColor || '#000000',
        textColor: editSettings.subtitleTextColor || '',
        watermarkText: effectiveWmCfg,
        timedTexts: relEditSettings.timedTexts,
        contentRect,
        measureBoxes: (texts: string[], fontPx: number, maxW: number, fontDesc: string) =>
          measureOriginalRecapCueBoxesWithPango(texts, fontPx, maxW, fontDesc)
      }
    );
    assPath = path.join(workDir, `part_${part.partIndex}_subtitles.ass`);
    fs.writeFileSync(assPath, assText, 'utf8');
    const escapedAss = escapeAssPathForFfmpeg(assPath);
    const escapedFontsDir = escapeAssPathForFfmpeg(FONTS_DIR);
    videoFilterParts.push(
      `${finalVideoLabel}ass='${escapedAss}':fontsdir='${escapedFontsDir}'[vsub]`
    );
    finalVideoLabel = '[vsub]';
  }

  // Audio mix: original audio (muted or scaled) + aligned narration track (+ optional +5% pitch shift)
  const narrVol = Math.max(0.1, Math.min(2.5, editSettings.narrationVolume ?? 1.0)).toFixed(2);
  const keepOrig = inspection.hasAudio && !editSettings.muteOriginalAudio && editSettings.originalAudioVolume > 0.005;
  const origVol = Math.max(0.01, Math.min(1.5, editSettings.originalAudioVolume ?? 0.12)).toFixed(2);
  const pitchChain = editSettings.pitchShift
    ? ',asetrate=44100*1.05,aresample=44100,atempo=0.95238'
    : '';

  let audioFilterGraph: string;
  if (keepOrig) {
    audioFilterGraph = `[0:a]aresample=44100,volume=${origVol}[aorig];[1:a]aresample=44100${pitchChain},volume=${narrVol}[anarr];[aorig][anarr]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`;
  } else {
    audioFilterGraph = `[1:a]aresample=44100${pitchChain},volume=${narrVol},alimiter=limit=0.95[aout]`;
  }

  const allFilters = [...videoFilterParts, audioFilterGraph].join(';');
  const tmpOutputPath = `${outputPartPath}.tmp.mp4`;

  const args: string[] = [
    '-y',
    '-ss',
    String(partStartSec),
    '-t',
    String(partDurSec),
    '-i',
    sourceVideoPath,
    '-ss',
    String(partStartSec),
    '-t',
    String(partDurSec),
    '-i',
    masterNarrationPath,
    ...(brandLogoPath ? ['-i', brandLogoPath] : []),
    '-filter_complex',
    allFilters,
    '-map',
    finalVideoLabel,
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    '-shortest',
    tmpOutputPath
  ];

  try {
    await execFileAsync('ffmpeg', args, { timeout: 1_800_000 });

    const check = await verifyRenderedMp4(tmpOutputPath);
    if (!check.valid) {
      try {
        fs.unlinkSync(tmpOutputPath);
      } catch {}
      throw new Error(check.error || `Part ${part.partIndex + 1} verification failed.`);
    }

    // Atomic promote to verified part checkpoint
    fs.renameSync(tmpOutputPath, outputPartPath);
  } finally {
    if (assPath && fs.existsSync(assPath)) {
      try {
        fs.unlinkSync(assPath);
      } catch {}
    }
    if (brandLogoPath && fs.existsSync(brandLogoPath)) {
      try {
        fs.unlinkSync(brandLogoPath);
      } catch {}
    }
  }
}

export interface RenderDubProjectOptions {
  jobWorkDir: string;
  sourceVideoPath: string;
  masterNarrationPath: string;
  inspection: DubMediaInspection;
  script: DubScriptSegment[];
  voiceClips?: DubVoiceClipRecord[];
  editSettings: DubEditSettings;
  existingPartPlan?: DubLongVideoPartCheckpoint[];
  onPartUpdate?: (parts: DubLongVideoPartCheckpoint[], progressPct: number, message: string) => void;
  signal?: AbortSignal;
}

/**
 * Step 11 & 12: Background render with long-video part checkpoints, overlap removal,
 * ordered concatenation, atomic final MP4 promotion, and global SRT/VTT export.
 * Never overwrites the source video and never re-renders already verified parts.
 */
export async function renderDubVideoProject(
  options: RenderDubProjectOptions
): Promise<{
  outputMp4Path: string;
  outputSrtPath: string;
  outputVttPath: string;
  partPlan: DubLongVideoPartCheckpoint[];
  verified: boolean;
  outputDurationMs: number;
  autoCutSummary?: {
    enabled: boolean;
    cutCount: number;
    sourceDurationMs: number;
    outputDurationMs: number;
  };
}> {
  const {
    jobWorkDir,
    sourceVideoPath,
    masterNarrationPath,
    inspection,
    script,
    voiceClips,
    editSettings
  } = options;

  let effectiveSourceVideoPath = sourceVideoPath;
  let effectiveMasterNarrationPath = masterNarrationPath;
  let effectiveInspection: DubMediaInspection = inspection;
  let syncedScript = resolveVoiceSyncedScript(script, voiceClips);
  let autoCutTempFiles: string[] = [];
  let autoCutSummary:
    | {
        enabled: boolean;
        cutCount: number;
        sourceDurationMs: number;
        outputDurationMs: number;
      }
    | undefined;

  // Optional Voice-First Auto-Cut Recap Mode: cut out silent/empty gaps and fit video scenes 1:1 to Burmese voice clips
  if (editSettings.autoCutRecap && voiceClips && voiceClips.length > 0) {
    const playableClips = voiceClips.filter(
      (c) =>
        (c.status === 'COMPLETED' || c.status === 'NEEDS_REVIEW') &&
        c.audioPath &&
        fs.existsSync(c.audioPath) &&
        c.actualDurationMs > 60
    );
    if (playableClips.length > 0) {
      const autoCutPlan = buildAutoCutRecapTimelinePlan(
        script,
        playableClips,
        inspection.durationMs,
        editSettings.autoCutGapMs ?? 180
      );
      if (autoCutPlan.cuts.length > 0 && autoCutPlan.totalOutputMs >= 300) {
        const keepOrig =
          inspection.hasAudio &&
          !editSettings.muteOriginalAudio &&
          (editSettings.originalAudioVolume ?? 0) > 0.005;
        options.onPartUpdate?.(
          planLongVideoParts(autoCutPlan.totalOutputMs),
          5,
          `Auto-Cut Recap Mode: trimming ${(inspection.durationMs / 1000).toFixed(1)}s → ${(autoCutPlan.totalOutputMs / 1000).toFixed(1)}s (${autoCutPlan.cuts.length} voice-locked scenes)...`
        );
        const assembled = await assembleAutoCutBaseMedia({
          sourceVideoPath,
          inspection,
          plan: autoCutPlan,
          workDir: jobWorkDir,
          keepOriginalAudio: keepOrig,
          signal: options.signal,
          onProgress: (pct, msg) => {
            options.onPartUpdate?.(planLongVideoParts(autoCutPlan.totalOutputMs), Math.min(46, pct), msg);
          }
        });
        effectiveSourceVideoPath = assembled.autoCutVideoPath;
        effectiveMasterNarrationPath = assembled.autoCutAudioPath;
        effectiveInspection = {
          ...inspection,
          durationMs: autoCutPlan.totalOutputMs,
          hasAudio: keepOrig
        };
        syncedScript = autoCutPlan.compactedScript;
        autoCutTempFiles = [assembled.autoCutVideoPath, assembled.autoCutAudioPath];
        autoCutSummary = {
          enabled: true,
          cutCount: autoCutPlan.cuts.length,
          sourceDurationMs: inspection.durationMs,
          outputDurationMs: autoCutPlan.totalOutputMs
        };
      }
    }
  }

  const partsDir = path.join(jobWorkDir, 'render_parts');
  if (!fs.existsSync(partsDir)) {
    fs.mkdirSync(partsDir, { recursive: true });
  }

  // 1) Always export global-timeline SRT and VTT locked to exact voice clip timing
  const outputSrtPath = path.join(jobWorkDir, 'output_subtitles.srt');
  const outputVttPath = path.join(jobWorkDir, 'output_subtitles.vtt');
  fs.writeFileSync(outputSrtPath, generateSrtFromScript(syncedScript), 'utf8');
  fs.writeFileSync(outputVttPath, generateVttFromScript(syncedScript), 'utf8');

  // 2) Initialize or reuse persisted part checkpoints (always fresh plan when Auto-Cut changes duration)
  const partPlan: DubLongVideoPartCheckpoint[] =
    !autoCutSummary && options.existingPartPlan && options.existingPartPlan.length > 0
      ? options.existingPartPlan.map((p) => ({ ...p }))
      : planLongVideoParts(effectiveInspection.durationMs);

  const totalParts = partPlan.length;

  for (let i = 0; i < totalParts; i++) {
    if (options.signal?.aborted) {
      throw new Error('Background video rendering was cancelled.');
    }

    const part = partPlan[i];
    const partPath = path.join(partsDir, `part_${String(part.partIndex).padStart(3, '0')}.mp4`);

    // Resume guarantee: never re-render a completed valid part checkpoint after restart!
    if (part.verified && part.status === 'COMPLETED' && part.partPath && fs.existsSync(part.partPath)) {
      const stillValid = await verifyRenderedMp4(part.partPath);
      if (stillValid.valid) {
        const pct = Math.round(((i + 1) / (totalParts + 1)) * 90);
        options.onPartUpdate?.(
          partPlan,
          pct,
          `Reusing verified Part ${i + 1}/${totalParts} checkpoint.`
        );
        continue;
      }
    }

    part.status = 'RUNNING';
    part.attempts = (part.attempts || 0) + 1;
    part.errorMessage = undefined;
    part.updatedAt = Date.now();
    options.onPartUpdate?.(
      partPlan,
      Math.round((i / (totalParts + 1)) * 90),
      `Rendering Part ${i + 1}/${totalParts} (${Math.round(part.startMs / 1000)}s–${Math.round(part.endMs / 1000)}s)...`
    );

    try {
      await renderSinglePartMp4({
        sourceVideoPath: effectiveSourceVideoPath,
        masterNarrationPath: effectiveMasterNarrationPath,
        inspection: effectiveInspection,
        script: syncedScript,
        editSettings,
        part,
        outputPartPath: partPath,
        workDir: partsDir,
        signal: options.signal
      });
      part.partPath = partPath;
      part.verified = true;
      part.status = 'COMPLETED';
      part.updatedAt = Date.now();
      options.onPartUpdate?.(
        partPlan,
        Math.round(((i + 1) / (totalParts + 1)) * 90),
        `Verified Part ${i + 1}/${totalParts}.`
      );
    } catch (err) {
      part.status = 'FAILED';
      part.verified = false;
      part.errorMessage = err instanceof Error ? err.message : String(err);
      part.updatedAt = Date.now();
      options.onPartUpdate?.(
        partPlan,
        Math.round((i / (totalParts + 1)) * 90),
        `Part ${i + 1}/${totalParts} failed: ${part.errorMessage}`
      );
      throw err;
    }
  }

  const finalMp4Path = path.join(jobWorkDir, 'dub_video_recap_final.mp4');
  const tmpFinalPath = `${finalMp4Path}.tmp.mp4`;

  // 3) Single part vs multi-part ordered concatenation with duplicate overlap trimming
  if (totalParts === 1 && partPlan[0].partPath) {
    fs.copyFileSync(partPlan[0].partPath, tmpFinalPath);
  } else {
    options.onPartUpdate?.(
      partPlan,
      92,
      `Trimming 3s continuity overlaps and concatenating ${totalParts} parts in order...`
    );
    const trimmedPaths: string[] = [];
    for (const part of partPlan) {
      if (!part.partPath) {
        throw new Error(`Missing verified file for Part ${part.partIndex + 1}`);
      }
      if (part.trimOverlapStartMs > 0) {
        const trimmedPath = path.join(partsDir, `trimmed_${part.partIndex}.mp4`);
        const trimSec = Number((part.trimOverlapStartMs / 1000).toFixed(3));
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            String(trimSec),
            '-i',
            part.partPath,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '22',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            trimmedPath
          ],
          { timeout: 600_000 }
        );
        trimmedPaths.push(trimmedPath);
      } else {
        trimmedPaths.push(part.partPath);
      }
    }

    const concatListPath = path.join(partsDir, 'concat_list.txt');
    const concatText = trimmedPaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(concatListPath, concatText, 'utf8');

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
        '-movflags',
        '+faststart',
        tmpFinalPath
      ],
      { timeout: 600_000 }
    );
  }

  // 3B) Optional Intro Thumbnail prepended at 0:00 (preserves exact voice/subtitle sync on main video)
  const introThumb = editSettings.introThumbnail;
  if (introThumb?.enabled && introThumb.dataUrl && introThumb.dataUrl.startsWith('data:image/')) {
    const preThumbPath = `${finalMp4Path}.pre_thumb.mp4`;
    fs.renameSync(tmpFinalPath, preThumbPath);
    try {
      const targetPlan = buildOriginalRecapVideoEditFilters(
        effectiveInspection.width,
        effectiveInspection.height,
        {
          aspectRatio: editSettings.aspectRatio,
          fitMode: editSettings.fitMode,
          outputHD: editSettings.outputHD
        }
      );
      options.onPartUpdate?.(
        partPlan,
        96,
        `Adding Intro Thumbnail (${Math.max(0.2, Math.min(5, Number(introThumb.durationSec) || 1.5)).toFixed(1)}s) at video start...`
      );
      await prependIntroThumbnailToMp4({
        workDir: partsDir,
        mainVideoPath: preThumbPath,
        outputMp4Path: tmpFinalPath,
        introThumbnail: introThumb,
        outW: targetPlan.outW,
        outH: targetPlan.outH
      });
    } finally {
      if (fs.existsSync(preThumbPath)) {
        try {
          fs.unlinkSync(preThumbPath);
        } catch {}
      }
    }
  }

  // 4) Final MP4 verification & atomic promotion
  const finalCheck = await verifyRenderedMp4(tmpFinalPath);
  if (!finalCheck.valid) {
    try {
      fs.unlinkSync(tmpFinalPath);
    } catch {}
    throw new Error(finalCheck.error || 'Final MP4 verification failed.');
  }

  fs.renameSync(tmpFinalPath, finalMp4Path);

  // 5) Safe cleanup of temporary trimmed/concat/autocut files after final verification succeeds
  try {
    for (const f of fs.readdirSync(partsDir)) {
      if (f.startsWith('trimmed_') || f === 'concat_list.txt' || f.endsWith('.tmp.mp4')) {
        fs.unlinkSync(path.join(partsDir, f));
      }
    }
    for (const tempFile of autoCutTempFiles) {
      if (fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }
    }
  } catch {}

  const finalOutputDurationMs =
    finalCheck.durationMs && finalCheck.durationMs > 0
      ? Math.round(finalCheck.durationMs)
      : effectiveInspection.durationMs;

  options.onPartUpdate?.(
    partPlan,
    100,
    autoCutSummary
      ? `Auto-Cut Recap verified (${(autoCutSummary.sourceDurationMs / 1000).toFixed(1)}s → ${(finalOutputDurationMs / 1000).toFixed(1)}s, ${autoCutSummary.cutCount} cuts) and ready for download & share.`
      : 'Final MP4 verified and ready for download & share.'
  );

  return {
    outputMp4Path: finalMp4Path,
    outputSrtPath,
    outputVttPath,
    partPlan,
    verified: true,
    outputDurationMs: finalOutputDurationMs,
    autoCutSummary
  };
}

export interface RatioSafeSubtitleLayout {
  ratioBucket: 'landscape' | 'portrait' | 'square';
  fontSize: number;
  positionY: number;
  maxWidthPct: number;
}

/**
 * Calibrates subtitle size and vertical position per output aspect ratio (16:9, 9:16, 1:1, 4:5, original)
 * so subtitles cleanly span the safe frame width (90%–92%) without ever overflowing left, right, or bottom borders.
 */
export function computeRatioSafeSubtitleLayout(
  outW: number,
  outH: number,
  requestedFontSize = 40,
  requestedPosY = 82
): RatioSafeSubtitleLayout {
  const safeW = Math.max(320, Math.round(outW || 1280));
  const safeH = Math.max(320, Math.round(outH || 720));
  const aspect = safeW / safeH;

  const baseSize = Math.max(16, Math.min(64, Math.round(Number(requestedFontSize) || 40)));
  const basePosY = Math.max(15, Math.min(88, Math.round(Number(requestedPosY) || 82)));

  if (aspect >= 1.25) {
    // 16:9 Landscape: slightly compact cap so 2-line Burmese text stays inside shorter height & fills 92% width cleanly
    return {
      ratioBucket: 'landscape',
      fontSize: Math.max(20, Math.min(48, Math.round(baseSize * 0.94))),
      positionY: Math.max(16, Math.min(82, basePosY)),
      maxWidthPct: 92
    };
  }
  if (aspect <= 0.85) {
    // 9:16 or 4:5 Portrait: generous vertical space, safe 90% width
    return {
      ratioBucket: 'portrait',
      fontSize: Math.max(18, Math.min(54, baseSize)),
      positionY: Math.max(15, Math.min(82, basePosY)),
      maxWidthPct: 90
    };
  }
  // 1:1 Square
  return {
    ratioBucket: 'square',
    fontSize: Math.max(18, Math.min(50, Math.round(baseSize * 0.96))),
    positionY: Math.max(15, Math.min(82, basePosY)),
    maxWidthPct: 92
  };
}

export interface PrependIntroThumbnailOptions {
  workDir: string;
  mainVideoPath: string;
  outputMp4Path: string;
  introThumbnail: DubIntroThumbnailConfig;
  outW: number;
  outH: number;
}

/**
 * Prepends a user-selected Thumbnail image at `0:00` of a rendered MP4 using FFmpeg concat,
 * guaranteeing Frame 0 is the exact cover thumbnail and main video voice/subtitle sync stays 100% intact.
 */
export async function prependIntroThumbnailToMp4(
  options: PrependIntroThumbnailOptions
): Promise<{ outputMp4Path: string; durationSec: number }> {
  const { workDir, mainVideoPath, outputMp4Path, introThumbnail, outW, outH } = options;
  const dataUrl = String(introThumbnail.dataUrl || '').trim();
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
  if (!match) {
    throw new Error('Invalid intro thumbnail image format (expected PNG, JPEG, or WebP).');
  }

  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const imgBuf = Buffer.from(match[2], 'base64');
  if (!imgBuf || imgBuf.length < 32) {
    throw new Error('Intro thumbnail image data is empty.');
  }

  if (!fs.existsSync(workDir)) {
    fs.mkdirSync(workDir, { recursive: true });
  }

  const thumbPath = path.join(workDir, `intro_thumb_${Date.now()}.${ext}`);
  fs.writeFileSync(thumbPath, imgBuf);

  const safeW = Math.max(320, Math.round((outW || 1280) / 2) * 2);
  const safeH = Math.max(320, Math.round((outH || 720) / 2) * 2);
  const durationSec = Math.max(0.2, Math.min(5.0, Number(introThumbnail.durationSec) || 1.5));
  const fitMode = introThumbnail.fitMode === 'contain' ? 'contain' : 'cover';

  // Detect whether mainVideoPath contains an audio stream so concat never fails on silent test videos
  let mainHasAudio = true;
  let mainDurationSec = 1;
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      mainVideoPath
    ]);
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    mainHasAudio = streams.some((s: any) => s.codec_type === 'audio');
    const parsedDur = Number(parsed.format?.duration);
    if (Number.isFinite(parsedDur) && parsedDur > 0) {
      mainDurationSec = parsedDur;
    }
  } catch {
    mainHasAudio = true;
  }

  let introVideoFilter: string;
  if (fitMode === 'contain') {
    const bgW = Math.max(160, Math.floor(safeW / 4 / 2) * 2);
    const bgH = Math.max(160, Math.floor(safeH / 4 / 2) * 2);
    introVideoFilter =
      `[0:v]split=2[tbg_in][tfg_in];` +
      `[tbg_in]scale=${bgW}:${bgH}:force_original_aspect_ratio=increase,crop=${bgW}:${bgH},boxblur=6:2,scale=${safeW}:${safeH}[tbg];` +
      `[tfg_in]scale=${safeW}:${safeH}:force_original_aspect_ratio=decrease[tfg];` +
      `[tbg][tfg]overlay=(W-w)/2:(H-h)/2,fps=30,setsar=1,format=yuv420p[intro_v]`;
  } else {
    introVideoFilter = `[0:v]scale=${safeW}:${safeH}:force_original_aspect_ratio=increase,crop=${safeW}:${safeH},fps=30,setsar=1,format=yuv420p[intro_v]`;
  }

  const mainVideoFilter = `[2:v]scale=${safeW}:${safeH}:force_original_aspect_ratio=decrease,pad=${safeW}:${safeH}:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1,format=yuv420p[main_v]`;
  const introAudioFilter = `[1:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo[intro_a]`;
  const mainAudioFilter = mainHasAudio
    ? `[2:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo[main_a]`
    : `anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${mainDurationSec.toFixed(3)}[main_a]`;

  const filterComplex = [
    introVideoFilter,
    mainVideoFilter,
    introAudioFilter,
    mainAudioFilter,
    `[intro_v][intro_a][main_v][main_a]concat=n=2:v=1:a=1[vout][aout]`
  ].join(';');

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-loop',
        '1',
        '-framerate',
        '30',
        '-t',
        durationSec.toFixed(3),
        '-i',
        thumbPath,
        '-f',
        'lavfi',
        '-t',
        durationSec.toFixed(3),
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-i',
        mainVideoPath,
        '-filter_complex',
        filterComplex,
        '-map',
        '[vout]',
        '-map',
        '[aout]',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        outputMp4Path
      ],
      { timeout: 600_000 }
    );
    return { outputMp4Path, durationSec };
  } finally {
    if (fs.existsSync(thumbPath)) {
      try {
        fs.unlinkSync(thumbPath);
      } catch {}
    }
  }
}

