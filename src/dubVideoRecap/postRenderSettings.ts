import type { AspectRatioMode } from '../utils/recapEngine';
import type { DubEditSettings, DubIntroThumbnailConfig } from './types';

export interface PostRenderRatioOption {
  id: AspectRatioMode;
  label: string;
  subLabelMy: string;
  subLabelEn: string;
}

export const POST_RENDER_RATIO_OPTIONS: PostRenderRatioOption[] = [
  { id: 'original', label: 'Original', subLabelMy: 'မူရင်း', subLabelEn: 'Source' },
  { id: '9:16', label: '9:16', subLabelMy: 'TikTok / Reels', subLabelEn: 'Vertical' },
  { id: '16:9', label: '16:9', subLabelMy: 'YouTube / FB', subLabelEn: 'Landscape' },
  { id: '1:1', label: '1:1', subLabelMy: 'Square', subLabelEn: 'Square' },
  { id: '4:5', label: '4:5', subLabelMy: 'FB / IG Feed', subLabelEn: 'Portrait' }
];

export const POST_RENDER_THUMB_DURATIONS = [0.2, 1.0, 1.5, 2.0, 3.0] as const;

/**
 * Applies a post-render aspect ratio change while preserving every existing Paid Mod edit
 * (blur, watermark, CapCut FX, cover band, timed texts, auto-cut) and recalibrating
 * subtitle position/size so burned-in subtitles stay cleanly inside the target video frame.
 */
export function applyPostRenderAspectRatio(
  current: DubEditSettings,
  nextRatio: AspectRatioMode
): DubEditSettings {
  const prevSize = Number(current.subtitleFontSize || 40);
  const prevPosY = Number(current.subtitlePositionY || 82);

  let nextFontSize = prevSize;
  let nextPosY = prevPosY;

  if (nextRatio === '16:9') {
    nextFontSize = Math.max(22, Math.min(44, prevSize));
    nextPosY = Math.max(18, Math.min(82, prevPosY));
  } else if (nextRatio === '1:1') {
    nextFontSize = Math.max(20, Math.min(46, prevSize));
    nextPosY = Math.max(18, Math.min(82, prevPosY));
  } else if (nextRatio === '9:16' || nextRatio === '4:5') {
    nextFontSize = Math.max(20, Math.min(50, prevSize));
    nextPosY = Math.max(16, Math.min(82, prevPosY));
  } else {
    nextPosY = Math.max(16, Math.min(82, prevPosY));
  }

  return {
    ...current,
    aspectRatio: nextRatio,
    // Enable cinematic Blur BG pad mode automatically when converting to a fixed target ratio
    fitMode: nextRatio === 'original' ? current.fitMode : 'pad',
    subtitlePositionX: 50,
    subtitlePositionY: nextPosY,
    subtitleFontSize: nextFontSize
  };
}

/**
 * Safely merges a post-render Cover Thumbnail (0:00 intro image) update with clamped duration
 * and validated fitMode, preserving all other Paid Mod edit settings.
 */
export function applyPostRenderIntroThumbnail(
  current: DubEditSettings,
  patch: Partial<DubIntroThumbnailConfig>
): DubEditSettings {
  const existing: DubIntroThumbnailConfig = current.introThumbnail || {
    enabled: false,
    dataUrl: '',
    durationSec: 1.5,
    fitMode: 'cover'
  };

  const mergedDuration =
    patch.durationSec !== undefined
      ? Math.max(0.2, Math.min(5.0, Number(patch.durationSec) || 1.5))
      : Math.max(0.2, Math.min(5.0, Number(existing.durationSec) || 1.5));

  const mergedFitMode: 'cover' | 'contain' =
    (patch.fitMode ?? existing.fitMode) === 'contain' ? 'contain' : 'cover';

  const mergedDataUrl = patch.dataUrl !== undefined ? patch.dataUrl : existing.dataUrl;
  const mergedEnabled =
    patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(existing.enabled);

  return {
    ...current,
    introThumbnail: {
      enabled: mergedEnabled,
      dataUrl: mergedDataUrl,
      durationSec: Number(mergedDuration.toFixed(1)),
      fitMode: mergedFitMode
    }
  };
}

/**
 * Builds a distinct export base filename that reflects applied aspect ratio & cover thumbnail
 * so re-downloading after a post-render adjustment never collides with the initial file.
 */
export function buildPostRenderExportBaseName(
  sourceVideoName: string,
  editSettings: Pick<DubEditSettings, 'aspectRatio' | 'introThumbnail'>
): string {
  const stem = String(sourceVideoName || 'video')
    .replace(/\.[^.]+$/, '')
    .trim() || 'video';
  const parts = [`${stem}_srt_dub`];
  if (editSettings.aspectRatio && editSettings.aspectRatio !== 'original') {
    parts.push(editSettings.aspectRatio.replace(':', 'x'));
  }
  if (editSettings.introThumbnail?.enabled && editSettings.introThumbnail?.dataUrl) {
    parts.push('cover');
  }
  return parts.join('_');
}
