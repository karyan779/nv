import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
  X
} from 'lucide-react';
import {
  buildGeminiThumbnailPromptSuite,
  extractLocalFallbackTitles,
  formatPartBadgeLabel,
  formatSeriesTitleWithPart,
  resolveThumbnailDimensions,
  sanitizeBurmeseTitle,
  stripPartSuffixFromTitle,
  toMyanmarNumeral,
  type GeminiThumbnailPromptStyleId,
  type ThumbnailPartNumber,
  type ThumbnailPrependFitMode
} from '../utils/thumbnailStudio';
import { downloadVerifiedMp4File } from '../utils/mp4Download';
import { getClientAuthHeaders, getUserGeminiKeysPayload } from '../utils/recapEngine';
import { playUiSound } from '../utils/soundEffects';
import {
  isAndroidOnDeviceRenderAvailable,
  runAndroidOnDeviceRender
} from '../utils/androidOnDeviceBridge';

export interface PostRecapThumbnailCoverPanelProps {
  uiLang: 'my' | 'en';
  /** Base finished recap MP4 URL (e.g. /api/recap/video/... or /api/original-recap/video/...) */
  baseVideoUrl: string | null;
  /** Optional async resolver when a mode needs to burn/export the server MP4 first (e.g. FreeRecapStudio) */
  ensureBaseVideoUrl?: () => Promise<string | null>;
  /** Current video aspect ratio ('9:16' | '16:9' | '1:1' | '4:5' | '3:4' | 'original') */
  videoAspectRatio?: string;
  /** Completed recap narration script / master summary */
  scriptText?: string;
  /** Subtitle cues for title analysis */
  cues?: Array<{ text: string }>;
  /** Initial movie/video title hint */
  initialTitle?: string;
  /** Optional initial part number (e.g. from Pro Director Series Continuity) */
  initialPartNumber?: ThumbnailPartNumber;
  /** Optional target language code */
  targetLanguage?: string;
  /** Optional server jobId / localUploadId for visual frame scan */
  jobId?: string | null;
  localUploadId?: string | null;
  videoDurationSec?: number;
  /** Whether user is in Free mode (used only to read user's optional Gemini key, never locks the panel!) */
  isFreeMode?: boolean;
  /** Optional mode label for filenames */
  modeTag?: string;
  /** Inline card vs modal overlay */
  variant?: 'inline' | 'modal';
  isOpen?: boolean;
  onClose?: () => void;
  /** Notifies parent when merged MP4 is ready (or reverted to baseVideoUrl) */
  onMergedVideoReady?: (mergedVideoUrl: string, meta?: { width?: number; height?: number; durationSec?: number }) => void;
  onRevertToBaseVideo?: () => void;
}

const ASPECT_RATIO_CHOICES = [
  { id: '9:16', label: '9:16' },
  { id: '16:9', label: '16:9' },
  { id: '1:1', label: '1:1' },
  { id: '4:5', label: '4:5' },
  { id: '3:4', label: '3:4' }
] as const;

const INTRO_DURATION_OPTIONS = [0.5, 1.0, 1.5, 2.0, 3.0] as const;

function normalizeEditableAspectRatio(raw?: string): string {
  const clean = String(raw || '').trim();
  if (clean === '16:9' || clean === '1:1' || clean === '4:5' || clean === '3:4' || clean === '9:16') {
    return clean;
  }
  return '9:16';
}

function getPreviewAspectClass(ratio: string): string {
  if (ratio === '16:9') return 'aspect-video max-w-[340px]';
  if (ratio === '1:1') return 'aspect-square max-w-[230px]';
  if (ratio === '4:5') return 'aspect-[4/5] max-w-[210px]';
  if (ratio === '3:4') return 'aspect-[3/4] max-w-[205px]';
  return 'aspect-[9/16] max-w-[180px]';
}

/**
 * Composites uploaded thumbnail image + optional Burmese Title & Part badge onto a high-res Canvas
 * matching the chosen video aspect ratio, returning a crisp PNG data URL.
 */
async function compositeThumbnailWithOverlay(params: {
  imageDataUrl: string;
  aspectRatio: string;
  fitMode: ThumbnailPrependFitMode;
  burnTitleAndPart: boolean;
  selectedTitle: string;
  partNumber: ThumbnailPartNumber;
}): Promise<string> {
  if (!params.burnTitleAndPart) {
    return params.imageDataUrl;
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const { width, height } = resolveThumbnailDimensions(params.aspectRatio);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(params.imageDataUrl);
          return;
        }

        // Fill background + draw image according to fitMode
        ctx.fillStyle = '#090D14';
        ctx.fillRect(0, 0, width, height);

        const srcAspect = img.width / Math.max(1, img.height);
        const dstAspect = width / Math.max(1, height);

        const drawCover = (blurPx: number) => {
          ctx.save();
          if (blurPx > 0) ctx.filter = `blur(${blurPx}px) brightness(0.62)`;
          let drawW = width;
          let drawH = height;
          let offsetX = 0;
          let offsetY = 0;
          if (srcAspect > dstAspect) {
            drawH = height;
            drawW = height * srcAspect;
            offsetX = (width - drawW) / 2;
          } else {
            drawW = width;
            drawH = width / srcAspect;
            offsetY = (height - drawH) / 2;
          }
          ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
          ctx.restore();
        };

        if (params.fitMode === 'pad') {
          drawCover(26);
          let fgW = width;
          let fgH = height;
          if (srcAspect > dstAspect) {
            fgW = width;
            fgH = width / srcAspect;
          } else {
            fgH = height;
            fgW = height * srcAspect;
          }
          ctx.drawImage(img, (width - fgW) / 2, (height - fgH) / 2, fgW, fgH);
        } else {
          drawCover(0);
        }

        // Top dark cinema gradient for title legibility
        const topGrad = ctx.createLinearGradient(0, 0, 0, height * 0.42);
        topGrad.addColorStop(0, 'rgba(6, 9, 15, 0.88)');
        topGrad.addColorStop(0.62, 'rgba(6, 9, 15, 0.48)');
        topGrad.addColorStop(1, 'rgba(6, 9, 15, 0)');
        ctx.fillStyle = topGrad;
        ctx.fillRect(0, 0, width, height * 0.42);

        const cleanTitle = stripPartSuffixFromTitle(params.selectedTitle) || params.selectedTitle.trim();
        const partLabel = formatPartBadgeLabel(params.partNumber);
        const fontFamily = '"Pyidaungsu", "Noto Sans Myanmar", "Padauk", system-ui, sans-serif';
        const baseFontSize = Math.round(Math.min(width, height) * (width > height ? 0.072 : 0.068));

        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = `900 ${baseFontSize}px ${fontFamily}`;

        // Wrap title cleanly into up to 3 lines
        const maxLineWidth = width * 0.86;
        const words = cleanTitle.split(/\s+/).filter(Boolean);
        const lines: string[] = [];
        let current = '';
        for (const w of words) {
          const test = current ? `${current} ${w}` : w;
          if (ctx.measureText(test).width <= maxLineWidth || !current) {
            current = test;
          } else {
            lines.push(current);
            current = w;
            if (lines.length >= 2) break;
          }
        }
        if (current && lines.length < 3) lines.push(current);
        if (lines.length === 0 && cleanTitle) lines.push(cleanTitle);

        const lineHeight = Math.round(baseFontSize * 1.32);
        let cursorY = Math.round(height * 0.055);

        for (const line of lines) {
          ctx.save();
          ctx.lineJoin = 'round';
          ctx.lineWidth = Math.max(8, Math.round(baseFontSize * 0.16));
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.94)';
          ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
          ctx.shadowBlur = 18;
          ctx.shadowOffsetY = 6;
          ctx.strokeText(line, width / 2, cursorY);

          const goldGrad = ctx.createLinearGradient(0, cursorY, 0, cursorY + baseFontSize);
          goldGrad.addColorStop(0, '#FFF7CC');
          goldGrad.addColorStop(0.45, '#FACC15');
          goldGrad.addColorStop(1, '#D97706');
          ctx.fillStyle = goldGrad;
          ctx.fillText(line, width / 2, cursorY);
          ctx.restore();
          cursorY += lineHeight;
        }

        if (partLabel) {
          const badgeFontSize = Math.round(baseFontSize * 0.58);
          ctx.font = `800 ${badgeFontSize}px ${fontFamily}`;
          const textW = ctx.measureText(partLabel).width;
          const padX = Math.round(badgeFontSize * 0.95);
          const padY = Math.round(badgeFontSize * 0.42);
          const boxW = textW + padX * 2;
          const boxH = badgeFontSize + padY * 2;
          const boxX = (width - boxW) / 2;
          const boxY = cursorY + Math.round(baseFontSize * 0.18);
          const radius = Math.round(boxH * 0.24);

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(boxX, boxY, boxW, boxH, radius);
          const badgeGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY + boxH);
          badgeGrad.addColorStop(0, '#B91C1C');
          badgeGrad.addColorStop(1, '#7F1D1D');
          ctx.fillStyle = badgeGrad;
          ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
          ctx.shadowBlur = 14;
          ctx.shadowOffsetY = 4;
          ctx.fill();
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#FCD34D';
          ctx.stroke();

          ctx.fillStyle = '#FFFFFF';
          ctx.textBaseline = 'middle';
          ctx.fillText(partLabel, width / 2, boxY + boxH / 2 + 1);
          ctx.restore();
        }

        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(params.imageDataUrl);
      }
    };
    img.onerror = () => reject(new Error('Failed to load thumbnail image for compositing.'));
    img.src = params.imageDataUrl;
  });
}

export const PostRecapThumbnailCoverPanel: React.FC<PostRecapThumbnailCoverPanelProps> = ({
  uiLang,
  baseVideoUrl,
  ensureBaseVideoUrl,
  videoAspectRatio = '9:16',
  scriptText = '',
  cues = [],
  initialTitle = '',
  initialPartNumber = 1,
  targetLanguage = 'my',
  jobId,
  localUploadId,
  videoDurationSec = 30,
  isFreeMode = false,
  modeTag = 'recap',
  variant = 'inline',
  isOpen = true,
  onClose,
  onMergedVideoReady,
  onRevertToBaseVideo
}) => {
  const isMy = uiLang === 'my';

  // Step 1: 5 Viral Titles + Regenerate + Part Selector
  const [titles, setTitles] = useState<string[]>(() =>
    extractLocalFallbackTitles({
      scriptText,
      cues,
      rawTitle: initialTitle
    })
  );
  const [selectedTitle, setSelectedTitle] = useState<string>(() => {
    const cleanInit = sanitizeBurmeseTitle(initialTitle);
    if (cleanInit && cleanInit.length >= 4) return cleanInit;
    const fallbacks = extractLocalFallbackTitles({ scriptText, cues, rawTitle: initialTitle });
    return fallbacks[0] || '';
  });
  const [partNumber, setPartNumber] = useState<ThumbnailPartNumber>(initialPartNumber);
  const [customPartInput, setCustomPartInput] = useState<string>(
    typeof initialPartNumber === 'number' && initialPartNumber > 5 ? String(initialPartNumber) : ''
  );
  const [storySummary, setStorySummary] = useState<string>('');
  const [originalMovieTitle, setOriginalMovieTitle] = useState<string>('');
  const [isLoadingTitles, setIsLoadingTitles] = useState<boolean>(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [rejectedHistory, setRejectedHistory] = useState<string[]>([]);
  const autoFetchedKeyRef = useRef<string>('');

  // Step 2: Gemini App Prompts
  const [promptAspectRatio, setPromptAspectRatio] = useState<string>(() =>
    normalizeEditableAspectRatio(videoAspectRatio)
  );
  const [activePromptStyleId, setActivePromptStyleId] =
    useState<GeminiThumbnailPromptStyleId>('gemini_video_my');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Step 3: Thumbnail Upload + Merge to Video
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadedThumbDataUrl, setUploadedThumbDataUrl] = useState<string | null>(null);
  const [uploadedThumbName, setUploadedThumbName] = useState<string>('');
  const [fitMode, setFitMode] = useState<ThumbnailPrependFitMode>('crop');
  const [introDurationSec, setIntroDurationSec] = useState<number>(1.5);
  const [matchVideoSizeMode, setMatchVideoSizeMode] = useState<'original' | string>('original');
  const [burnTitleAndPart, setBurnTitleAndPart] = useState<boolean>(false);
  const [isMerging, setIsMerging] = useState<boolean>(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergedVideoUrl, setMergedVideoUrl] = useState<string | null>(null);
  const [mergedMeta, setMergedMeta] = useState<{
    width?: number;
    height?: number;
    durationSec?: number;
  } | null>(null);
  const [isDownloadingMerged, setIsDownloadingMerged] = useState<boolean>(false);

  // Keep prompt aspect ratio synced whenever parent video aspect ratio changes
  useEffect(() => {
    setPromptAspectRatio(normalizeEditableAspectRatio(videoAspectRatio));
  }, [videoAspectRatio]);

  useEffect(() => {
    if (initialPartNumber !== undefined) {
      setPartNumber(initialPartNumber);
    }
  }, [initialPartNumber]);

  // Reset merged preview if base video changes completely
  useEffect(() => {
    setMergedVideoUrl(null);
    setMergedMeta(null);
    setMergeError(null);
  }, [baseVideoUrl]);

  const fetchFiveTitles = async (opts: { regenerate: boolean }) => {
    if (isLoadingTitles) return;
    setIsLoadingTitles(true);
    setTitleError(null);
    try {
      const geminiPayload = getUserGeminiKeysPayload();
      const nextExclude = opts.regenerate
        ? Array.from(new Set([...rejectedHistory, ...titles])).slice(-20)
        : [];
      if (opts.regenerate && nextExclude.length > 0) {
        setRejectedHistory(nextExclude);
      }

      const resp = await fetch('/api/recap/suggest-titles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getClientAuthHeaders() },
        body: JSON.stringify({
          isFreeMode,
          allowAllModes: true,
          userGeminiApiKey: geminiPayload.userGeminiApiKey,
          userGeminiApiKeys: geminiPayload.userGeminiApiKeys,
          scriptText: String(scriptText || '').slice(0, 4000),
          cues: Array.isArray(cues) ? cues.slice(0, 32).map((c) => ({ text: c.text })) : [],
          videoTitle: initialTitle || '',
          targetLanguage: 'my',
          partNumber,
          aspectRatio: promptAspectRatio,
          jobId: jobId || undefined,
          localUploadId: localUploadId || undefined,
          videoDuration: Math.max(10, Number(videoDurationSec) || 30),
          regenerate: opts.regenerate,
          excludeTitles: nextExclude
        })
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok) {
        throw new Error(data?.error || 'Could not generate 5 video titles.');
      }

      const incomingTitles: string[] = Array.isArray(data.suggested_titles)
        ? data.suggested_titles
        : Array.isArray(data.titles)
          ? data.titles
          : [];
      const cleaned = incomingTitles
        .map((t) => sanitizeBurmeseTitle(String(t || '').trim()))
        .filter((t) => t.length >= 4)
        .slice(0, 5);

      if (cleaned.length > 0) {
        setTitles(cleaned);
        setSelectedTitle(cleaned[0]);
      }
      if (typeof data.summary_burmese === 'string' && data.summary_burmese.trim()) {
        setStorySummary(data.summary_burmese.trim());
      }
      if (typeof data.original_title === 'string' && data.original_title.trim()) {
        setOriginalMovieTitle(data.original_title.trim());
      }
    } catch (err) {
      setTitleError(
        err instanceof Error
          ? err.message
          : isMy
            ? 'ခေါင်းစဉ် ၅ ခု ထုတ်ယူရာတွင် အမှားဖြစ်ပွားပါသည်။'
            : 'Failed to generate 5 titles.'
      );
    } finally {
      setIsLoadingTitles(false);
    }
  };

  // Auto-generate 5 titles once per completed recap when panel is visible
  useEffect(() => {
    if (variant === 'modal' && !isOpen) return;
    const contentKey = `${baseVideoUrl || ''}|${String(scriptText || '').slice(0, 90)}|${cues.length}`;
    if (!contentKey.replace(/\|/g, '').trim()) return;
    if (autoFetchedKeyRef.current === contentKey) return;
    autoFetchedKeyRef.current = contentKey;
    void fetchFiveTitles({ regenerate: false });
  }, [variant, isOpen, baseVideoUrl, scriptText, cues.length]);

  const promptSuite = useMemo(
    () =>
      buildGeminiThumbnailPromptSuite({
        selectedTitle,
        partNumber,
        aspectRatio: promptAspectRatio,
        storySummary: storySummary || undefined,
        originalMovieTitle
      }),
    [selectedTitle, partNumber, promptAspectRatio, storySummary, originalMovieTitle]
  );

  const activePromptItem = useMemo(
    () => promptSuite.find((p) => p.id === activePromptStyleId) || promptSuite[0],
    [promptSuite, activePromptStyleId]
  );

  const formattedFullTitle = useMemo(
    () => formatSeriesTitleWithPart(selectedTitle, partNumber),
    [selectedTitle, partNumber]
  );

  const copyTextWithFeedback = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      playUiSound('tap');
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      // Fallback textarea copy
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        playUiSound('tap');
        setCopiedId(id);
        setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
      } catch {}
      document.body.removeChild(ta);
    }
  };

  const handleThumbFileSelected = (file: File | null | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
      setMergeError(
        isMy
          ? 'PNG, JPG သို့မဟုတ် WebP ပုံဖိုင်ကိုသာ ရွေးချယ်ပေးပါ။'
          : 'Please choose a PNG, JPG, or WebP image file.'
      );
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setMergeError(
        isMy ? 'ပုံဖိုင်အရွယ်အစား 20MB ထက် မကျော်ရပါ။' : 'Image size must be under 20MB.'
      );
      return;
    }
    setMergeError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : null;
      if (result) {
        playUiSound('select');
        setUploadedThumbDataUrl(result);
        setUploadedThumbName(file.name);
        setMergedVideoUrl(null);
        setMergedMeta(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleMergeThumbnailToVideo = async () => {
    if (isMerging) return;
    if (!uploadedThumbDataUrl) {
      setMergeError(
        isMy
          ? 'အရင်ဆုံး Thumbnail ပုံတစ်ပုံ တင်ပေးပါ။'
          : 'Please upload a thumbnail image first.'
      );
      return;
    }
    playUiSound('tap');
    setIsMerging(true);
    setMergeError(null);

    try {
      let resolvedVideoUrl = baseVideoUrl;
      if (ensureBaseVideoUrl) {
        const ensured = await ensureBaseVideoUrl();
        if (ensured) resolvedVideoUrl = ensured;
      }
      if (!resolvedVideoUrl) {
        throw new Error(
          isMy
            ? 'Recap Video မတွေ့ရှိသေးပါ။ Video ကို အရင် Generate လုပ်ပေးပါ။'
            : 'No rendered recap video found yet. Please generate the recap first.'
        );
      }

      const effectiveRatioForOverlay =
        matchVideoSizeMode === 'original' ? promptAspectRatio : matchVideoSizeMode;

      const finalThumbnailDataUrl = await compositeThumbnailWithOverlay({
        imageDataUrl: uploadedThumbDataUrl,
        aspectRatio: effectiveRatioForOverlay,
        fitMode,
        burnTitleAndPart,
        selectedTitle,
        partNumber
      });

      // When running inside the TTAK Android APK, render Thumbnail + Video directly on the phone CPU
      if (isAndroidOnDeviceRenderAvailable()) {
        const phoneResult = await runAndroidOnDeviceRender({
          videoUrl: resolvedVideoUrl,
          thumbnailDataUrl: finalThumbnailDataUrl,
          introDurationSec,
          aspectRatio: matchVideoSizeMode,
          fitMode,
          outputBaseName: `${modeTag}_cover`
        });
        playUiSound('success');
        setMergedVideoUrl(phoneResult.outputVideoUrl);
        setMergedMeta({
          width: phoneResult.width || undefined,
          height: phoneResult.height || undefined,
          durationSec: phoneResult.durationSec || undefined
        });
        onMergedVideoReady?.(phoneResult.outputVideoUrl, {
          width: phoneResult.width || undefined,
          height: phoneResult.height || undefined,
          durationSec: phoneResult.durationSec || undefined
        });
        return;
      }

      const resp = await fetch('/api/recap/prepend-thumbnail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getClientAuthHeaders() },
        body: JSON.stringify({
          videoUrl: resolvedVideoUrl,
          thumbnailDataUrl: finalThumbnailDataUrl,
          fitMode,
          introDurationSec,
          aspectRatio: matchVideoSizeMode
        })
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok || !data.outputVideoUrl) {
        throw new Error(
          data?.error ||
            (isMy
              ? 'Thumbnail နှင့် Video ပေါင်းစပ်မှု မအောင်မြင်ပါ။ ထပ်မံကြိုးစားကြည့်ပါ။'
              : 'Failed to prepend thumbnail to video. Please try again.')
        );
      }

      playUiSound('success');
      setMergedVideoUrl(data.outputVideoUrl);
      setMergedMeta({
        width: data.width,
        height: data.height,
        durationSec: data.durationSec
      });
      onMergedVideoReady?.(data.outputVideoUrl, {
        width: data.width,
        height: data.height,
        durationSec: data.durationSec
      });
    } catch (err) {
      playUiSound('error');
      setMergeError(
        err instanceof Error
          ? err.message
          : isMy
            ? 'Thumbnail + Video ပေါင်းစပ်ရာတွင် အမှားဖြစ်ပွားပါသည်။'
            : 'Error merging thumbnail with video.'
      );
    } finally {
      setIsMerging(false);
    }
  };

  const handleDownloadMergedMp4 = async () => {
    if (!mergedVideoUrl || isDownloadingMerged) return;
    playUiSound('tap');
    setIsDownloadingMerged(true);
    setMergeError(null);
    try {
      const partTag = typeof partNumber === 'number' && partNumber >= 1 ? `_part${partNumber}` : '';
      const ok = await downloadVerifiedMp4File({
        videoUrl: mergedVideoUrl,
        rawTitle: `${(selectedTitle || modeTag).slice(0, 32)}${partTag}_cover`,
        fallbackFilename: `${modeTag}_with_thumbnail`,
        isFreeMode
      });
      if (!ok) {
        playUiSound('error');
        setMergeError(
          isMy
            ? 'MP4 Download ဆွဲ၍မရပါ။ ထပ်မံနှိပ်ကြည့်ပါ။'
            : 'Failed to download merged MP4. Please try again.'
        );
      }
    } finally {
      setIsDownloadingMerged(false);
    }
  };

  if (variant === 'modal' && !isOpen) {
    return null;
  }

  const previewAspectRatio = matchVideoSizeMode === 'original' ? promptAspectRatio : matchVideoSizeMode;

  const panelBody = (
    <div
      data-testid="post-recap-thumbnail-cover-panel"
      className="space-y-4 rounded-2xl border border-stone-200/90 bg-white p-4 text-stone-900 dark:border-slate-800 dark:bg-[#111722] dark:text-slate-100"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200/80 pb-3 dark:border-slate-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <ImageIcon className="size-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-stone-900 dark:text-white leading-tight">
              {isMy
                ? 'ခေါင်းစဉ် ၅ ခု၊ Gemini Thumbnail Prompt & Cover ပေါင်းရန်'
                : '5 Viral Titles, Gemini Thumbnail Prompts & Cover Merger'}
            </h3>
            <p className="text-[11px] text-stone-500 dark:text-slate-400">
              {isMy
                ? 'ခေါင်းစဉ် + အပိုင်း ရွေးပါ → Gemini App မှာ Prompt ပို့ပြီးပုံထုတ်ပါ → Video အရှေ့မှာ Thumbnail ပေါင်းပြီး ဒေါင်းပါ'
                : 'Pick Title & Part → Copy Gemini App Video Prompt → Upload Thumbnail & Prepend to MP4'}
            </p>
          </div>
        </div>

        {variant === 'modal' && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Thumbnail Cover Studio"
            className="inline-flex size-8 items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100 dark:border-slate-700 dark:bg-[#171F2C] dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      {/* STEP 1: 5 Viral Titles + Regenerate + Part Selector */}
      <section className="space-y-3 rounded-xl border border-stone-200/80 bg-[#FAF8F4] p-3.5 dark:border-slate-800 dark:bg-[#0D121B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-stone-800 dark:text-slate-100">
            {isMy ? '၁။ ဗီဒီယို ခေါင်းစဉ် ၅ ခု နှင့် အပိုင်း ရွေးချယ်ပါ' : '1. Pick 1 of 5 Viral Titles & Episode Part'}
          </span>

          <button
            type="button"
            data-testid="thumbnail-regenerate-5-titles-btn"
            disabled={isLoadingTitles}
            onClick={() => {
              playUiSound('tap');
              void fetchFiveTitles({ regenerate: true });
            }}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-500/60 bg-amber-500/12 px-3 text-[11px] font-bold text-amber-800 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300 cursor-pointer transition-colors"
          >
            {isLoadingTitles ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            <span>
              {isLoadingTitles
                ? isMy
                  ? 'ခေါင်းစဉ် ၅ ခု ထုတ်နေသည်...'
                  : 'Generating 5...'
                : isMy
                  ? 'ခေါင်းစဉ် ၅ ခု အသစ်ပြန်ထုတ်မည်'
                  : 'Regenerate 5 Titles'}
            </span>
          </button>
        </div>

        {titleError && (
          <p className="text-[11px] font-medium text-red-600 dark:text-red-400">{titleError}</p>
        )}

        {/* 5 Clickable Titles */}
        <div className="grid grid-cols-1 gap-1.5">
          {titles.slice(0, 5).map((titleItem, idx) => {
            const isSelected = stripPartSuffixFromTitle(selectedTitle) === stripPartSuffixFromTitle(titleItem);
            return (
              <button
                key={`${idx}-${titleItem}`}
                type="button"
                data-testid={`thumbnail-title-option-${idx + 1}`}
                onClick={() => {
                  playUiSound('select');
                  setSelectedTitle(titleItem);
                }}
                className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                  isSelected
                    ? 'border-amber-500 bg-amber-500/12 text-stone-900 font-bold dark:bg-amber-500/15 dark:text-white'
                    : 'border-stone-200/90 bg-white text-stone-700 hover:border-amber-500/50 dark:border-slate-800 dark:bg-[#131A26] dark:text-slate-200'
                }`}
              >
                <span
                  className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-[10px] font-extrabold ${
                    isSelected
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-stone-100 text-stone-600 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {idx + 1}
                </span>
                <span className="flex-1 leading-relaxed">{titleItem}</span>
                {isSelected && <Check className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
              </button>
            );
          })}
        </div>

        {/* Custom Edit Input + Copy Selected Title */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            type="text"
            data-testid="thumbnail-selected-title-input"
            value={selectedTitle}
            onChange={(e) => setSelectedTitle(e.target.value)}
            placeholder={isMy ? 'ရွေးထားသော ခေါင်းစဉ်ကို စိတ်ကြိုက်ပြင်နိုင်ပါသည်...' : 'Edit selected title...'}
            className="h-9 flex-1 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-[#131A26] dark:text-white"
          />
          <button
            type="button"
            data-testid="thumbnail-copy-title-btn"
            onClick={() => void copyTextWithFeedback('selected-title', formattedFullTitle)}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-3 text-[11px] font-bold text-stone-700 hover:border-amber-500/60 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200 cursor-pointer"
          >
            {copiedId === 'selected-title' ? (
              <Check className="size-3.5 text-teal-500" />
            ) : (
              <Copy className="size-3.5" />
            )}
            <span>
              {copiedId === 'selected-title'
                ? isMy
                  ? 'Copy ယူပြီး'
                  : 'Copied'
                : isMy
                  ? 'ခေါင်းစဉ် Copy'
                  : 'Copy Title'}
            </span>
          </button>
        </div>

        {/* Part Number Selector (အပိုင်း (၁), အပိုင်း (၂), ...) */}
        <div className="space-y-1.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-stone-700 dark:text-slate-300">
              {isMy ? 'အပိုင်းရွေးရန် (Thumbnail Prompt ထဲ အလိုအလျောက်ထည့်ပေးမည်)' : 'Select Episode Part (Auto-synced to all Prompts)'}
            </span>
            <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
              {formattedFullTitle}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="thumbnail-part-none"
              onClick={() => {
                playUiSound('select');
                setPartNumber(null);
                setCustomPartInput('');
              }}
              className={`h-8 whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                partNumber === null
                  ? 'border-amber-500 bg-amber-500 text-slate-950'
                  : 'border-stone-200 bg-white text-stone-700 hover:border-amber-500/60 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200'
              }`}
            >
              {isMy ? 'အပိုင်းမထည့်ပါ' : 'No Part'}
            </button>

            {[1, 2, 3, 4, 5].map((num) => {
              const active = partNumber === num;
              return (
                <button
                  key={num}
                  type="button"
                  data-testid={`thumbnail-part-${num}`}
                  onClick={() => {
                    playUiSound('select');
                    setPartNumber(num);
                    setCustomPartInput('');
                  }}
                  className={`h-8 whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                    active
                      ? 'border-amber-500 bg-amber-500 text-slate-950'
                      : 'border-stone-200 bg-white text-stone-700 hover:border-amber-500/60 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200'
                  }`}
                >
                  {isMy ? `အပိုင်း (${toMyanmarNumeral(num)})` : `Part ${num}`}
                </button>
              );
            })}

            <div className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 dark:border-slate-700 dark:bg-[#131A26]">
              <span className="text-[10px] font-semibold text-stone-500 dark:text-slate-400">
                {isMy ? 'အခြား:' : 'Custom:'}
              </span>
              <input
                type="number"
                min={1}
                max={99}
                data-testid="thumbnail-part-custom-input"
                value={customPartInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  setCustomPartInput(raw);
                  const parsed = Math.floor(Number(raw));
                  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 99) {
                    setPartNumber(parsed);
                  }
                }}
                placeholder="6"
                className="w-10 bg-transparent text-center text-xs font-bold text-stone-900 focus:outline-none dark:text-white"
              />
            </div>
          </div>
        </div>
      </section>

      {/* STEP 2: Comprehensive Gemini App Thumbnail Prompt Suite */}
      <section className="space-y-3 rounded-xl border border-stone-200/80 bg-[#FAF8F4] p-3.5 dark:border-slate-800 dark:bg-[#0D121B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-amber-500 shrink-0" />
            <span className="text-xs font-bold text-stone-800 dark:text-slate-100">
              {isMy
                ? '၂။ Gemini App မှာ Video + Prompt ပို့ပြီး Thumbnail ထုတ်ရန် (Prompt အစုံ)'
                : '2. Gemini App Video + Thumbnail Prompt Suite (All Styles)'}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {ASPECT_RATIO_CHOICES.map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`thumbnail-prompt-ratio-${opt.id}`}
                onClick={() => {
                  playUiSound('select');
                  setPromptAspectRatio(opt.id);
                }}
                className={`h-7 whitespace-nowrap rounded-md border px-2 text-[10px] font-bold transition-colors cursor-pointer ${
                  promptAspectRatio === opt.id
                    ? 'border-teal-500 bg-teal-500 text-slate-950'
                    : 'border-stone-200 bg-white text-stone-600 hover:border-teal-500/50 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-300'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-stone-600 dark:text-slate-400">
          {isMy
            ? 'Recap Video ကို Gemini App ထဲ Upload တင်ပြီး အောက်က Prompt တစ်ခုခုကို Copy ကူးပို့လိုက်ပါ — ရွေးထားတဲ့ ခေါင်းစဉ်နဲ့ အပိုင်းစာသား အပြည့်အစုံ အလိုအလျောက် ပါပြီးသားဖြစ်ပါတယ်။'
            : 'Upload your recap video in the Gemini app and paste any prompt below — your chosen Title, Part badge, and Video Aspect Ratio are injected automatically.'}
        </p>

        {/* 6 Style Tabs */}
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {promptSuite.map((item) => {
            const active = activePromptItem?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`thumbnail-prompt-style-${item.id}`}
                onClick={() => {
                  playUiSound('select');
                  setActivePromptStyleId(item.id);
                }}
                className={`flex flex-col items-start gap-0.5 rounded-xl border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-amber-500 bg-amber-500/12 text-stone-900 dark:bg-amber-500/15 dark:text-white'
                    : 'border-stone-200/90 bg-white text-stone-700 hover:border-amber-500/45 dark:border-slate-800 dark:bg-[#131A26] dark:text-slate-300'
                }`}
              >
                <span className="text-[11px] font-bold leading-snug">
                  {isMy ? item.labelMy : item.labelEn}
                </span>
                <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                  {item.badge}
                </span>
              </button>
            );
          })}
        </div>

        {/* Active Prompt Preview + Copy Buttons */}
        {activePromptItem && (
          <div className="space-y-2 rounded-xl border border-stone-200 bg-white p-3 dark:border-slate-700/80 dark:bg-[#131A26]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-stone-600 dark:text-slate-300">
                {isMy ? activePromptItem.descriptionMy : activePromptItem.descriptionEn}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="thumbnail-copy-active-prompt-btn"
                  onClick={() => void copyTextWithFeedback(activePromptItem.id, activePromptItem.prompt)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-amber-500 px-3 text-[11px] font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer transition-colors"
                >
                  {copiedId === activePromptItem.id ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                  <span>
                    {copiedId === activePromptItem.id
                      ? isMy
                        ? 'Copy ယူပြီးပါပြီ!'
                        : 'Prompt Copied!'
                      : isMy
                        ? 'ဒီ Prompt ကို Copy ယူမည်'
                        : 'Copy This Prompt'}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="thumbnail-copy-all-prompts-btn"
                  onClick={() => {
                    const allCombined = promptSuite
                      .map(
                        (item, idx) =>
                          `=== ${idx + 1}. ${item.labelMy} (${item.labelEn}) ===\n${item.prompt}`
                      )
                      .join('\n\n----------------------------------------\n\n');
                    void copyTextWithFeedback('copy-all-prompts', allCombined);
                  }}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-stone-200 bg-stone-50 px-2.5 text-[11px] font-bold text-stone-700 hover:border-amber-500/60 dark:border-slate-700 dark:bg-[#192231] dark:text-slate-200 cursor-pointer"
                >
                  {copiedId === 'copy-all-prompts' ? (
                    <Check className="size-3.5 text-teal-500" />
                  ) : (
                    <Layers className="size-3.5" />
                  )}
                  <span>
                    {copiedId === 'copy-all-prompts'
                      ? isMy
                        ? '၆ မျိုးလုံး Copy ပြီး'
                        : 'Copied All 6'
                      : isMy
                        ? 'Prompt ၆ မျိုးလုံး Copy'
                        : 'Copy All 6'}
                  </span>
                </button>
              </div>
            </div>

            <pre
              data-testid="thumbnail-active-prompt-text"
              className="max-h-52 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-stone-200/80 bg-[#FAF8F4] p-3 font-sans text-[11px] leading-relaxed text-stone-800 select-all dark:border-slate-800 dark:bg-[#0B0F17] dark:text-slate-200"
            >
              {activePromptItem.prompt}
            </pre>
          </div>
        )}
      </section>

      {/* STEP 3: Upload Thumbnail Image + Match Video Size + Merge to Front of Recap Video */}
      <section className="space-y-3 rounded-xl border border-stone-200/80 bg-[#FAF8F4] p-3.5 dark:border-slate-800 dark:bg-[#0D121B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Film className="size-4 text-teal-600 dark:text-teal-400 shrink-0" />
            <span className="text-xs font-bold text-stone-800 dark:text-slate-100">
              {isMy
                ? '၃။ Thumbnail ပုံကို Video အရှေ့မှာ ပေါင်းထည့်ပြီး ဒေါင်းမည်'
                : '3. Upload Thumbnail & Prepend to Front of Recap Video'}
            </span>
          </div>
          {mergedMeta?.width && mergedMeta?.height && (
            <span className="font-mono text-[11px] font-bold text-teal-700 dark:text-teal-300">
              {mergedMeta.width}×{mergedMeta.height}
              {mergedMeta.durationSec ? ` · ${mergedMeta.durationSec.toFixed(1)}s` : ''}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          {/* Left: Upload + Live Aspect-Matched Preview */}
          <div className="md:col-span-5 flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-stone-300 bg-white p-3 dark:border-slate-700 dark:bg-[#131A26]">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              data-testid="thumbnail-upload-input"
              onChange={(e) => handleThumbFileSelected(e.target.files?.[0])}
              className="hidden"
            />

            {uploadedThumbDataUrl ? (
              <div className="flex w-full flex-col items-center gap-2">
                <div
                  className={`relative w-full overflow-hidden rounded-xl border border-stone-200 bg-slate-950 dark:border-slate-700 ${getPreviewAspectClass(
                    previewAspectRatio
                  )}`}
                >
                  {fitMode === 'pad' && (
                    <img
                      src={uploadedThumbDataUrl}
                      alt=""
                      aria-hidden="true"
                      className="absolute inset-0 h-full w-full scale-110 object-cover opacity-55 blur-md"
                    />
                  )}
                  <img
                    src={uploadedThumbDataUrl}
                    alt="Thumbnail Preview"
                    className={`relative z-10 h-full w-full ${
                      fitMode === 'pad' ? 'object-contain' : 'object-cover'
                    }`}
                  />
                  {burnTitleAndPart && (
                    <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col items-center gap-1 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-2 pt-2.5 pb-5 text-center">
                      <span className="line-clamp-2 text-[11px] font-black leading-snug text-amber-300 drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]">
                        {stripPartSuffixFromTitle(selectedTitle) || selectedTitle}
                      </span>
                      {formatPartBadgeLabel(partNumber) && (
                        <span className="rounded border border-amber-300 bg-red-800 px-2 py-0.5 text-[9px] font-extrabold text-white">
                          {formatPartBadgeLabel(partNumber)}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-stone-200 bg-stone-50 px-2.5 text-[11px] font-bold text-stone-700 hover:border-amber-500/60 dark:border-slate-700 dark:bg-[#182230] dark:text-slate-200 cursor-pointer"
                  >
                    <Upload className="size-3.5" />
                    <span>{isMy ? 'ပုံအသစ်ပြောင်းမည်' : 'Change Image'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUploadedThumbDataUrl(null);
                      setUploadedThumbName('');
                      setMergedVideoUrl(null);
                      setMergedMeta(null);
                    }}
                    className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2.5 text-[11px] font-semibold text-stone-600 hover:text-red-600 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-300 cursor-pointer"
                  >
                    <X className="size-3.5" />
                    <span>{isMy ? 'ဖယ်မည်' : 'Remove'}</span>
                  </button>
                </div>
                {uploadedThumbName && (
                  <p className="max-w-full truncate text-[10px] text-stone-500 dark:text-slate-400">
                    {uploadedThumbName}
                  </p>
                )}
              </div>
            ) : (
              <button
                type="button"
                data-testid="thumbnail-upload-trigger-btn"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full flex-col items-center justify-center gap-2 py-5 text-center cursor-pointer"
              >
                <div className="flex size-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                  <Upload className="size-5" />
                </div>
                <span className="text-xs font-bold text-stone-800 dark:text-white">
                  {isMy ? 'Thumbnail ပုံ ထည့်ရန် နှိပ်ပါ' : 'Click to Upload Thumbnail Image'}
                </span>
                <span className="text-[11px] text-stone-500 dark:text-slate-400">
                  {isMy
                    ? 'Gemini App မှ ထုတ်ထားသော ပုံ (PNG / JPG / WebP)'
                    : 'PNG / JPG / WebP generated from Gemini App or gallery'}
                </span>
              </button>
            )}
          </div>

          {/* Right: Video Size Fit, Intro Duration, Optional Title Burn, Merge & Download CTAs */}
          <div className="md:col-span-7 flex flex-col justify-between gap-3">
            <div className="space-y-3">
              {/* Output Size Match */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-stone-700 dark:text-slate-300">
                  {isMy ? 'Thumbnail & Video Size အချိုး' : 'Thumbnail & Output Video Size'}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    data-testid="thumbnail-merge-size-original"
                    onClick={() => {
                      playUiSound('select');
                      setMatchVideoSizeMode('original');
                    }}
                    className={`h-8 whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                      matchVideoSizeMode === 'original'
                        ? 'border-amber-500 bg-amber-500 text-slate-950'
                        : 'border-stone-200 bg-white text-stone-700 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200'
                    }`}
                  >
                    {isMy ? 'Video Size အတိုင်း Auto' : 'Auto Match Video'}
                  </button>
                  {ASPECT_RATIO_CHOICES.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`thumbnail-merge-size-${opt.id}`}
                      onClick={() => {
                        playUiSound('select');
                        setMatchVideoSizeMode(opt.id);
                      }}
                      className={`h-8 whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                        matchVideoSizeMode === opt.id
                          ? 'border-amber-500 bg-amber-500 text-slate-950'
                          : 'border-stone-200 bg-white text-stone-700 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Fit Mode & Duration */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="text-[11px] font-bold text-stone-700 dark:text-slate-300">
                    {isMy ? 'Thumbnail ပုံအံဝင်ပုံ' : 'Thumbnail Fit Mode'}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'crop', labelMy: 'အပြည့်ဖြည့်', labelEn: 'Crop Fill' },
                        { id: 'pad', labelMy: 'Blur ဘောင်', labelEn: 'Blur Pad' }
                      ] as const
                    ).map((fm) => (
                      <button
                        key={fm.id}
                        type="button"
                        data-testid={`thumbnail-fit-${fm.id}`}
                        onClick={() => {
                          playUiSound('select');
                          setFitMode(fm.id);
                        }}
                        className={`h-8 whitespace-nowrap rounded-lg border px-2 text-[11px] font-bold transition-colors cursor-pointer ${
                          fitMode === fm.id
                            ? 'border-teal-500 bg-teal-500 text-slate-950'
                            : 'border-stone-200 bg-white text-stone-700 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200'
                        }`}
                      >
                        {isMy ? fm.labelMy : fm.labelEn}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="text-[11px] font-bold text-stone-700 dark:text-slate-300">
                    {isMy ? 'Thumbnail ပြချိန် (စက္ကန့်)' : 'Cover Duration (sec)'}
                  </span>
                  <div className="grid grid-cols-5 gap-1">
                    {INTRO_DURATION_OPTIONS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        data-testid={`thumbnail-dur-${sec}`}
                        onClick={() => {
                          playUiSound('select');
                          setIntroDurationSec(sec);
                        }}
                        className={`h-8 whitespace-nowrap rounded-lg border text-[11px] font-bold transition-colors cursor-pointer ${
                          introDurationSec === sec
                            ? 'border-amber-500 bg-amber-500 text-slate-950'
                            : 'border-stone-200 bg-white text-stone-700 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Optional Burmese Title + Part Auto-Overlay Toggle */}
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-stone-200/90 bg-white p-2.5 text-[11px] dark:border-slate-700/80 dark:bg-[#131A26]">
                <input
                  type="checkbox"
                  data-testid="thumbnail-burn-overlay-checkbox"
                  checked={burnTitleAndPart}
                  onChange={(e) => setBurnTitleAndPart(e.target.checked)}
                  className="mt-0.5 size-4 accent-amber-500 cursor-pointer"
                />
                <span className="leading-snug text-stone-700 dark:text-slate-300">
                  <strong className="font-bold text-stone-900 dark:text-white">
                    {isMy
                      ? 'ပုံပေါ်မှာ ရွေးထားတဲ့ ခေါင်းစဉ် + အပိုင်း Auto ထည့်ပေးမည်'
                      : 'Auto-burn chosen Title & Part onto uploaded image'}
                  </strong>{' '}
                  {isMy
                    ? '(Gemini ပုံမှာ စာသားပါပြီးသားဆိုရင် မရွေးဘဲထားပါ)'
                    : '(Leave unchecked if your Gemini thumbnail already includes text)'}
                </span>
              </label>
            </div>

            {mergeError && (
              <p className="text-[11px] font-semibold text-red-600 dark:text-red-400">{mergeError}</p>
            )}

            {/* Merge & Download Action Buttons */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid="thumbnail-merge-video-btn"
                disabled={isMerging || !uploadedThumbDataUrl}
                onClick={handleMergeThumbnailToVideo}
                className="inline-flex h-10 flex-1 min-w-[180px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-amber-500 px-4 text-xs font-extrabold text-slate-950 hover:bg-amber-400 disabled:opacity-45 cursor-pointer transition-colors"
              >
                {isMerging ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Film className="size-4" />
                )}
                <span>
                  {isMerging
                    ? isMy
                      ? 'Thumbnail + Video ပေါင်းနေသည်...'
                      : 'Merging Thumbnail + Video...'
                    : isMy
                      ? 'Thumbnail + Video ပေါင်းမည်'
                      : 'Merge Thumbnail to Video Front'}
                </span>
              </button>

              {mergedVideoUrl && (
                <>
                  <button
                    type="button"
                    data-testid="thumbnail-download-merged-mp4-btn"
                    disabled={isDownloadingMerged}
                    onClick={handleDownloadMergedMp4}
                    className="inline-flex h-10 flex-1 min-w-[180px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-teal-600 px-4 text-xs font-extrabold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    {isDownloadingMerged ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Download className="size-4" />
                    )}
                    <span>
                      {isDownloadingMerged
                        ? isMy
                          ? 'ဒေါင်းနေသည်...'
                          : 'Downloading...'
                        : isMy
                          ? 'Thumbnail ပါပြီး MP4 ဒေါင်းမည်'
                          : 'Download Merged MP4'}
                    </span>
                  </button>

                  {onRevertToBaseVideo && (
                    <button
                      type="button"
                      data-testid="thumbnail-revert-video-btn"
                      onClick={() => {
                        playUiSound('tap');
                        setMergedVideoUrl(null);
                        setMergedMeta(null);
                        onRevertToBaseVideo();
                      }}
                      className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-slate-700 dark:bg-[#131A26] dark:text-slate-200 cursor-pointer"
                    >
                      <RotateCcw className="size-3.5" />
                      <span>{isMy ? 'မူရင်းပြန်သုံး' : 'Revert'}</span>
                    </button>
                  )}
                </>
              )}
            </div>

            {mergedVideoUrl && (
              <div className="rounded-lg border border-teal-500/40 bg-teal-500/10 px-3 py-2 text-[11px] font-semibold text-teal-800 dark:text-teal-200">
                {isMy
                  ? `✓ Thumbnail (${introDurationSec}s) ကို Video အရှေ့မှာ အောင်မြင်စွာ ပေါင်းထည့်ပြီးပါပြီ! အပေါ်က "Thumbnail ပါပြီး MP4 ဒေါင်းမည်" ခလုတ်ကိုနှိပ်ပြီး Save နိုင်ပါပြီ။`
                  : `✓ Thumbnail (${introDurationSec}s) prepended to the video! Click "Download Merged MP4" to save.`}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );

  if (variant === 'modal') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-5 backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
      >
        <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl shadow-2xl">
          {panelBody}
        </div>
      </div>
    );
  }

  return panelBody;
};
