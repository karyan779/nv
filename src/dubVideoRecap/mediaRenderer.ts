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
  DubLongVideoPartCheckpoint,
  DubMediaInspection,
  DubScriptSegment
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
    const assText = buildSubtitleAssText(
      relTimeline,
      filterPlan.outW,
      filterPlan.outH,
      'Burmese',
      {
        subtitlesEnabled: editSettings.burnInSubtitles && relTimeline.length > 0,
        fontStyle: editSettings.subtitleFontStyle,
        fontSize: editSettings.subtitleFontSize,
        positionY: editSettings.subtitlePositionY,
        style: editSettings.subtitleStyle,
        boxColor: editSettings.subtitleBoxColor || '#000000',
        textColor: editSettings.subtitleTextColor || '',
        watermarkText: effectiveWmCfg,
        timedTexts: relEditSettings.timedTexts,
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
}> {
  const {
    jobWorkDir,
    sourceVideoPath,
    masterNarrationPath,
    inspection,
    script,
    editSettings
  } = options;

  const partsDir = path.join(jobWorkDir, 'render_parts');
  if (!fs.existsSync(partsDir)) {
    fs.mkdirSync(partsDir, { recursive: true });
  }

  // 1) Always export global-timeline SRT and VTT from final script IDs
  const outputSrtPath = path.join(jobWorkDir, 'output_subtitles.srt');
  const outputVttPath = path.join(jobWorkDir, 'output_subtitles.vtt');
  fs.writeFileSync(outputSrtPath, generateSrtFromScript(script), 'utf8');
  fs.writeFileSync(outputVttPath, generateVttFromScript(script), 'utf8');

  // 2) Initialize or reuse persisted part checkpoints
  const partPlan: DubLongVideoPartCheckpoint[] =
    options.existingPartPlan && options.existingPartPlan.length > 0
      ? options.existingPartPlan.map((p) => ({ ...p }))
      : planLongVideoParts(inspection.durationMs);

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
        sourceVideoPath,
        masterNarrationPath,
        inspection,
        script,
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

  // 4) Final MP4 verification & atomic promotion
  const finalCheck = await verifyRenderedMp4(tmpFinalPath);
  if (!finalCheck.valid) {
    try {
      fs.unlinkSync(tmpFinalPath);
    } catch {}
    throw new Error(finalCheck.error || 'Final MP4 verification failed.');
  }

  fs.renameSync(tmpFinalPath, finalMp4Path);

  // 5) Safe cleanup of temporary trimmed/concat files after final verification succeeds
  try {
    for (const f of fs.readdirSync(partsDir)) {
      if (f.startsWith('trimmed_') || f === 'concat_list.txt' || f.endsWith('.tmp.mp4')) {
        fs.unlinkSync(path.join(partsDir, f));
      }
    }
  } catch {}

  options.onPartUpdate?.(partPlan, 100, 'Final MP4 verified and ready for download & share.');

  return {
    outputMp4Path: finalMp4Path,
    outputSrtPath,
    outputVttPath,
    partPlan,
    verified: true
  };
}
