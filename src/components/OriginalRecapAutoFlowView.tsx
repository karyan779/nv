import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  Upload,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  Film,
  Volume2,
  Music,
  Sparkles,
  Sliders,
  Subtitles,
  Download,
  Copy,
  Check,
  Layers,
  XCircle,
  ChevronDown,
  Wand2,
  Type as TypeIcon,
  RotateCcw,
  Award,
  Image as ImageIcon,
  Trash2,
  Clock,
  Cpu,
  Minus,
  Plus,
  Link2,
  ArrowRight,
  Lock
} from 'lucide-react';
import {
  ORIGINAL_RECAP_FLOW_STAGES,
  ORIGINAL_RECAP_AI_MODEL_OPTIONS,
  SHORT_FLOW_STAGE_LABELS,
  STORY_COMBO_PRESETS,
  SUBTITLE_BOX_COLOR_PRESETS,
  PRO_DIRECTOR_VOICE_OPTIONS,
  computeFlowProgressPercent,
  buildSubtitleSrtText,
  isBurmeseLanguage,
  resolveUploadedVideoTargetPlan,
  formatDurationMinSec,
  resolveOriginalRecapVoiceSpec,
  buildSeriesContinuityFromCompletedResult,
  sanitizeSeriesContinuityContext,
  sanitizeOriginalRecapInputForTier,
  type OriginalRecapCategory,
  type NarrationTone,
  type ScriptStyle,
  type TargetLength,
  type FlowStageStatus,
  type OriginalRecapResult,
  type OriginalRecapEditSettings,
  type ResizeExportAspectRatio,
  type SeriesContinuityContext
} from '../originalRecapAutoFlow/promptsAndRules';
import { extractLocalVideoDurationSec } from '../originalRecapAutoFlow/videoDurationParser';
import {
  isAndroidOnDeviceRenderAvailable,
  openAndroidPhoneCpuStudio,
  runAndroidOnDeviceRender,
  setAndroidBackgroundKeepAlive
} from '../utils/androidOnDeviceBridge';
import {
  loadFreeUserApiKeys,
  getClientAuthHeaders,
  DEFAULT_DEEPRECAP_EDIT_CONFIG,
  TARGET_LANGUAGES as ENGINE_TARGET_LANGUAGES,
  CAPTION_COLOR_PRESETS,
  BURMESE_FONT_STYLES,
  COLOR_SHIFT_PRESETS,
  FREE_DAILY_VIDEO_LIMIT,
  FREE_MAX_DURATION_SEC,
  FREE_BURMESE_FONT_ID,
  isDurationAllowedForTier,
  formatDuration,
  getVoicePreviewSampleText,
  resolveBurmeseFontMeta,
  resolveSubtitleFontMeta,
  type UserPlanTier,
  type AspectRatioMode,
  type FramingFitMode,
  type ColorShiftPresetId,
  type SubtitleStyleMode,
  type BurmeseFontStyle,
  type TargetLanguageCode,
  type BlurRegion,
  type AntiCopyrightEffects,
  type DeepRecapEditConfig,
  type SubtitleOverlayConfig,
  type SubtitleCue,
  type BrandGridPos,
  type WatermarkTextConfig,
  type BrandLogoConfig,
  type TimedBlurOverlay,
  type TimedTextOverlay
} from '../utils/recapEngine';
import { downloadVerifiedMp4File } from '../utils/mp4Download';
import {
  clearPersistedDirectorJob,
  loadPersistedDirectorJob,
  savePersistedDirectorJob,
  type PersistedDirectorCompletedSnapshot,
  type PersistedDirectorJobRecord,
  type PersistedDirectorResizeJob
} from '../utils/recapJobPersistence';
import { formatBytesReadable } from '../utils/r2Direct';
import { uploadVideoDirect } from '../utils/r2ClientUpload';
import { playUiSound } from '../utils/soundEffects';
import { DarkSelectMenu, type DarkSelectOption } from './DarkSelectMenu';
import { CanvasVideoEditor } from './CanvasVideoEditor';
import { CopyrightTimedOverlaysPanel } from './CopyrightTimedOverlaysPanel';
import { PostRecapThumbnailCoverPanel } from './PostRecapThumbnailCoverPanel';
import { CapCutFilterGrid } from './CapCutFilterGrid';
import {
  WORKER_CONTROL_BOUNDS,
  WORKER_SPEED_PRESETS,
  sanitizeWorkerUiOverrides,
  detectWorkerSpeedPreset,
  type AdjustableWorkerPoolConfig,
  type WorkerSpeedPresetId,
  type WorkerProgressSnapshot
} from '../originalRecapAutoFlow/workerManager';

const CATEGORIES: OriginalRecapCategory[] = [
  'Movie / Series',
  'Animal / Wildlife',
  'Science / History',
  'Crafting / DIY / Cooking / Restoration',
  'Mystery / Thriller / True Crime',
  'Anime / Animation',
  'Custom Topic'
];

const NARRATION_TONES: { id: NarrationTone; labelMy: string }[] = [
  { id: 'Dramatic', labelMy: 'စိတ်လှုပ်ရှားဖွယ်' },
  { id: 'Natural', labelMy: 'သဘာဝကျကျ' },
  { id: 'Documentary', labelMy: 'မှတ်တမ်းတင်' }
];

const SCRIPT_STYLES: ScriptStyle[] = [
  'Natural Flow',
  'Fast Recap',
  'Hybrid Dialogue',
  'Storytelling',
  'Gen Z',
  'News',
  'Documentary'
];

const TARGET_LANGUAGES: { label: string; code: TargetLanguageCode }[] = [
  { label: 'Burmese', code: 'my' },
  { label: 'English', code: 'en' },
  { label: 'Thai', code: 'th' },
  { label: 'Japanese', code: 'ja' },
  { label: 'Korean', code: 'ko' },
  { label: 'Chinese', code: 'zh' },
  { label: 'Spanish', code: 'en' }
];

const TARGET_LENGTHS: { id: TargetLength; label: string; labelMy?: string; defaultDurationSec: number }[] = [
  { id: 'Original', label: 'Original', labelMy: 'မူရင်းအတိုင်း', defaultDurationSec: 0 },
  { id: 'Short', label: 'Short (1m)', defaultDurationSec: 60 },
  { id: 'Medium', label: 'Medium (2.5m)', defaultDurationSec: 150 },
  { id: 'Long', label: 'Long (5m)', defaultDurationSec: 300 }
];

const ASPECT_RATIO_OPTIONS: { id: AspectRatioMode; label: string; hint: string }[] = [
  { id: 'original', label: 'Original', hint: 'မူရင်း' },
  { id: '9:16', label: '9:16', hint: 'TikTok/Reels' },
  { id: '4:5', label: '4:5', hint: 'FB/IG' },
  { id: '16:9', label: '16:9', hint: 'YouTube' },
  { id: '1:1', label: '1:1', hint: 'Square' }
];

const POST_EXPORT_ASPECT_RATIO_OPTIONS: { id: ResizeExportAspectRatio; label: string; hint: string }[] = [
  { id: 'original', label: 'Original', hint: 'မူရင်း' },
  { id: '9:16', label: '9:16', hint: 'TikTok/Reels' },
  { id: '16:9', label: '16:9', hint: 'YouTube' },
  { id: '1:1', label: '1:1', hint: 'Square' },
  { id: '4:5', label: '4:5', hint: 'FB/IG' },
  { id: '3:4', label: '3:4', hint: 'Portrait' }
];

type SettingsTab = 'story' | 'editing' | 'subtitles';

export interface OriginalRecapAutoFlowViewProps {
  uiLang: 'my' | 'en';
  userTier?: UserPlanTier;
  isFreeTier?: boolean;
  isOwnerAdmin?: boolean;
  freeRemaining?: number;
  freeLimit?: number;
  onFreeUsageConsumed?: (remaining?: number) => void;
  onNavigateToWallet?: () => void;
}

async function parseJsonResponseSafe<T>(res: Response): Promise<T | null> {
  const raw = await res.text();
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.startsWith('<')) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

const GRID_POSITIONS: BrandGridPos[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

function DirectorNineGridPicker({
  value,
  onChange
}: {
  value: BrandGridPos;
  onChange: (pos: BrandGridPos) => void;
}) {
  return (
    <div className="inline-grid grid-cols-3 gap-1 rounded-xl border border-stone-200/90 bg-stone-100 p-1 dark:border-slate-800 dark:bg-[#111722]">
      {GRID_POSITIONS.map((pos) => {
        const active = value === pos;
        return (
          <button
            key={pos}
            type="button"
            onClick={() => {
              playUiSound('select');
              onChange(pos);
            }}
            aria-label={`Position ${pos}`}
            className={`flex size-4.5 cursor-pointer items-center justify-center rounded-md transition-all ${
              active ? 'bg-amber-500 shadow-xs' : 'hover:bg-stone-200/80 dark:hover:bg-white/10'
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${
                active ? 'bg-slate-950' : 'bg-stone-400 dark:bg-slate-500'
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}

async function processDirectorLogoToSquarePng(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = objectUrl;
    });
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    const minSide = Math.min(img.width, img.height);
    const sx = (img.width - minSide) / 2;
    const sy = (img.height - minSide) / 2;
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function boxHexToRgbaCss(hex: string | undefined, alpha = 0.85): string {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return `rgba(0, 0, 0, ${alpha})`;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const DIRECTOR_WORKER_STORAGE_KEY = 'ttak_pro_director_worker_config_v1';
const DIRECTOR_USE_WORKERS_STORAGE_KEY = 'ttak_pro_director_use_workers_v1';

function loadPersistedUseWorkers(): boolean {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(DIRECTOR_USE_WORKERS_STORAGE_KEY) : null;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {}
  return false;
}

function savePersistedUseWorkers(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(DIRECTOR_USE_WORKERS_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {}
}

function loadPersistedWorkerConfig(): AdjustableWorkerPoolConfig {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(DIRECTOR_WORKER_STORAGE_KEY) : null;
    if (raw) {
      return sanitizeWorkerUiOverrides(JSON.parse(raw));
    }
  } catch {}
  return { ...WORKER_SPEED_PRESETS.balanced.config };
}

function savePersistedWorkerConfig(cfg: AdjustableWorkerPoolConfig): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(DIRECTOR_WORKER_STORAGE_KEY, JSON.stringify(cfg));
    }
  } catch {}
}

const DIRECTOR_SERIES_CONTINUITY_KEY = 'ttak_pro_director_series_continuity_v1';
const DIRECTOR_LAST_COMPLETED_PART_KEY = 'ttak_pro_director_last_completed_part_v1';

function loadPersistedSeriesContext(storageKey: string): SeriesContinuityContext | null {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null;
    if (!raw) return null;
    return sanitizeSeriesContinuityContext(JSON.parse(raw)) ?? null;
  } catch {
    return null;
  }
}

function savePersistedSeriesContext(storageKey: string, ctx: SeriesContinuityContext | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (!ctx) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, JSON.stringify(ctx));
    }
  } catch {}
}

const WORKER_CONTROL_ITEMS: ReadonlyArray<{
  key: keyof AdjustableWorkerPoolConfig;
  labelEn: string;
  labelMy: string;
  hintEn: string;
  hintMy: string;
}> = [
  {
    key: 'analysisWorkers',
    labelEn: 'Scene Observer',
    labelMy: 'Scene Observer (ဗီဒီယိုပိုင်းခွဲ)',
    hintEn: 'Parallel video window analysis',
    hintMy: 'ဗီဒီယိုအပိုင်းများ တစ်ပြိုင်နက် စစ်ဆေးမှု'
  },
  {
    key: 'sentenceEditorWorkers',
    labelEn: 'Sentence Editor',
    labelMy: 'Sentence Editor (စာကြောင်းပြင်)',
    hintEn: 'Parallel line-by-line polishing',
    hintMy: 'စာကြောင်းတစ်ကြောင်းချင်း ချောမွေ့ပြင်ဆင်မှု'
  },
  {
    key: 'sceneMatchWorkers',
    labelEn: 'Scene-Match',
    labelMy: 'Scene-Match (ဇာတ်ကွက်တွဲ)',
    hintEn: 'Non-overlapping visual intervals',
    hintMy: 'ဇာတ်ဝင်ခန်း အချိန်ကွက် တွဲစပ်မှု'
  },
  {
    key: 'edgeTtsWorkers',
    labelEn: 'Edge TTS Voice (12 Free)',
    labelMy: 'Edge TTS (အခမဲ့ ၁၂ မျိုး · API Key မလို)',
    hintEn: 'Max 30 parallel voice threads (No API Key)',
    hintMy: 'အများဆုံး ၃၀ ခုအထိ တိုးနိုင်သည် (API Key မလို)'
  },
  {
    key: 'geminiTtsWorkers',
    labelEn: 'Gemini TTS Voice',
    labelMy: 'Gemini TTS (Pro Voices)',
    hintEn: '20 Studio voices parallel pool',
    hintMy: 'Pro Studio အသံ ၂၀ မျိုးအတွက်'
  },
  {
    key: 'renderWorkers',
    labelEn: 'Video Render (FFmpeg)',
    labelMy: 'Video Render (FFmpeg ထုတ်လုပ်)',
    hintEn: 'CPU-heavy (2–4 ideal for VPS)',
    hintMy: 'VPS CPU သုံးသည် (2–4 အသင့်တော်ဆုံး)'
  }
];

export const OriginalRecapAutoFlowView: React.FC<OriginalRecapAutoFlowViewProps> = ({
  uiLang,
  userTier = 'free',
  isFreeTier: isFreeTierProp,
  isOwnerAdmin = false,
  freeRemaining,
  freeLimit,
  onFreeUsageConsumed,
  onNavigateToWallet
}) => {
  const effectiveIsFreeTier =
    typeof isFreeTierProp === 'boolean' ? isFreeTierProp : !isOwnerAdmin && userTier === 'free';
  const effectiveFreeLimit = Math.max(1, freeLimit ?? FREE_DAILY_VIDEO_LIMIT);
  const effectiveFreeRemaining = Math.max(0, freeRemaining ?? effectiveFreeLimit);

  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const bgmInputRef = useRef<HTMLInputElement | null>(null);
  const sfxInputRef = useRef<HTMLInputElement | null>(null);
  const brandLogoInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voicePreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const progressCardRef = useRef<HTMLDivElement | null>(null);
  const topStageRef = useRef<HTMLElement | null>(null);
  const prevCompletedRef = useRef<boolean>(false);

  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTab>('story');
  const [uploadPercent, setUploadPercent] = useState<number>(0);

  // Source video & optional audio
  const [selectedVideoFile, setSelectedVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string>('');
  const [sourceDurationHintSec, setSourceDurationHintSec] = useState<number>(0);
  const [uploadProgressText, setUploadProgressText] = useState<string>('');
  const [bgmFile, setBgmFile] = useState<File | null>(null);
  const [sfxFile, setSfxFile] = useState<File | null>(null);
  const [isOverlayEditMode, setIsOverlayEditMode] = useState<boolean>(false);
  const [previewCurrentTimeSec, setPreviewCurrentTimeSec] = useState<number>(0);
  const [externalSeekRequest, setExternalSeekRequest] = useState<{ sec: number; seq: number } | null>(
    null
  );

  // Story & Voice parameters
  const [category, setCategory] = useState<OriginalRecapCategory>('Movie / Series');
  const [customCategory, setCustomCategory] = useState<string>('');
  const [targetLanguage, setTargetLanguage] = useState<string>('Burmese');
  const [subtitleLanguage, setSubtitleLanguage] = useState<string>('Burmese');
  const [narrationTone, setNarrationTone] = useState<NarrationTone>('Dramatic');
  const [scriptStyle, setScriptStyle] = useState<ScriptStyle>('Natural Flow');
  const [targetLength, setTargetLength] = useState<TargetLength>('Medium');
  const [targetDurationSec, setTargetDurationSec] = useState<number>(150);
  const [autoMatchedDurationLabel, setAutoMatchedDurationLabel] = useState<string>('');
  const [voiceId, setVoiceId] = useState<string>('male');
  const [aiModel, setAiModel] = useState<string>('auto');

  // Voice preview state
  const [isLoadingVoicePreview, setIsLoadingVoicePreview] = useState<boolean>(false);
  const [isPlayingVoicePreview, setIsPlayingVoicePreview] = useState<boolean>(false);
  const [voicePreviewError, setVoicePreviewError] = useState<string>('');

  // Audio mix
  const [useOriginalAudio, setUseOriginalAudio] = useState<boolean>(false);
  const [originalAudioVolume, setOriginalAudioVolume] = useState<number>(0.08);
  const [backgroundMusicVolume, setBackgroundMusicVolume] = useState<number>(0.14);
  const [sfxVolume, setSfxVolume] = useState<number>(0.35);
  const [sfxDelayMs, setSfxDelayMs] = useState<number>(0);

  // Editing, Ratio Size & Anti-Copyright settings (live-synced with CanvasVideoEditor)
  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>('original');
  const [fitMode, setFitMode] = useState<FramingFitMode>('pad');
  const [outputHD, setOutputHD] = useState<boolean>(true);
  const [zoomEffect, setZoomEffect] = useState<boolean>(false);
  const [mirrorEffect, setMirrorEffect] = useState<boolean>(false);
  const [cropEffect, setCropEffect] = useState<boolean>(false);
  const [grainEffect, setGrainEffect] = useState<boolean>(false);
  const [colorShiftEnabled, setColorShiftEnabled] = useState<boolean>(false);
  const [colorShiftPreset, setColorShiftPreset] = useState<ColorShiftPresetId>('vivid');
  const [blurWatermark, setBlurWatermark] = useState<boolean>(false);
  const [blurX, setBlurX] = useState<number>(72);
  const [blurY, setBlurY] = useState<number>(4);
  const [blurWidth, setBlurWidth] = useState<number>(24);
  const [blurHeight, setBlurHeight] = useState<number>(10);

  // Brand Watermark & Circular Logo + Timed Blur / Add Text Overlays
  const [brandSectionOpen, setBrandSectionOpen] = useState<boolean>(false);
  const [timedOverlaysOpen, setTimedOverlaysOpen] = useState<boolean>(false);
  const [watermarkText, setWatermarkText] = useState<WatermarkTextConfig>(
    () => ({ ...DEFAULT_DEEPRECAP_EDIT_CONFIG.watermarkText })
  );
  const [brandLogo, setBrandLogo] = useState<BrandLogoConfig>(
    () => ({ ...DEFAULT_DEEPRECAP_EDIT_CONFIG.brandLogo })
  );
  const [timedBlurs, setTimedBlurs] = useState<TimedBlurOverlay[]>([]);
  const [timedTexts, setTimedTexts] = useState<TimedTextOverlay[]>([]);

  // Subtitles & Beautiful Fonts settings (live-synced with CanvasVideoEditor)
  const [subtitlesEnabled, setSubtitlesEnabled] = useState<boolean>(true);
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyleMode>('box_black');
  const [subtitleFontStyle, setSubtitleFontStyle] = useState<BurmeseFontStyle>('Yati_Round');
  const [subtitleFontSize, setSubtitleFontSize] = useState<number>(40);
  const [subtitlePositionY, setSubtitlePositionY] = useState<number>(74);
  const [subtitleBoxColor, setSubtitleBoxColor] = useState<string>('#000000');
  const [subtitleTextColor, setSubtitleTextColor] = useState<string>('');

  // Execution & Progress state
  const [useWorkersEnabled, setUseWorkersEnabled] = useState<boolean>(() =>
    loadPersistedUseWorkers()
  );
  const [workerConfig, setWorkerConfig] = useState<AdjustableWorkerPoolConfig>(() =>
    loadPersistedWorkerConfig()
  );
  const [workerPanelOpen, setWorkerPanelOpen] = useState<boolean>(false);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [workerProgress, setWorkerProgress] = useState<WorkerProgressSnapshot | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [validationError, setValidationError] = useState<string>('');
  const [runtimeError, setRuntimeError] = useState<string>('');
  const [stages, setStages] = useState<FlowStageStatus[]>(() =>
    ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' }))
  );
  const [logs, setLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState<boolean>(false);
  const [result, setResult] = useState<OriginalRecapResult | null>(null);
  const [outputVideoUrl, setOutputVideoUrl] = useState<string>('');
  const [baseOutputVideoUrl, setBaseOutputVideoUrl] = useState<string>('');
  const [preThumbOutputVideoUrl, setPreThumbOutputVideoUrl] = useState<string>('');
  const [showSetupAfterResult, setShowSetupAfterResult] = useState<boolean>(false);
  const [exportAspectRatio, setExportAspectRatio] = useState<ResizeExportAspectRatio>('original');
  const [exportFitMode, setExportFitMode] = useState<FramingFitMode>('pad');
  const [exportOutputHD, setExportOutputHD] = useState<boolean>(false);
  const [isExportingSize, setIsExportingSize] = useState<boolean>(false);
  const [exportSizeError, setExportSizeError] = useState<string>('');
  const [appliedExportKey, setAppliedExportKey] = useState<string>('original|pad|false');
  const [appliedExportDims, setAppliedExportDims] = useState<{ outW?: number; outH?: number } | null>(null);
  const [copiedScript, setCopiedScript] = useState<boolean>(false);
  const [isDownloadingMp4, setIsDownloadingMp4] = useState<boolean>(false);
  const [mp4DownloadPct, setMp4DownloadPct] = useState<number>(0);
  const [mp4DownloadError, setMp4DownloadError] = useState<string>('');
  const [canUseAdminPool, setCanUseAdminPool] = useState<boolean | null>(null);
  const [seriesContinuity, setSeriesContinuity] = useState<SeriesContinuityContext | null>(() =>
    loadPersistedSeriesContext(DIRECTOR_SERIES_CONTINUITY_KEY)
  );
  const [lastCompletedContinuity, setLastCompletedContinuity] =
    useState<SeriesContinuityContext | null>(() =>
      loadPersistedSeriesContext(DIRECTOR_LAST_COMPLETED_PART_KEY)
    );
  const [seriesDetailsOpen, setSeriesDetailsOpen] = useState<boolean>(false);

  useEffect(() => {
    savePersistedSeriesContext(DIRECTOR_SERIES_CONTINUITY_KEY, seriesContinuity);
  }, [seriesContinuity]);

  // Keep Android APK Foreground Service + WakeLock alive while Pro Director Part flow or Resize is running
  useEffect(() => {
    if (isRunning || isExportingSize) {
      const pct = isExportingSize ? 50 : computeFlowProgressPercent(stages);
      const partNum = seriesContinuity ? seriesContinuity.partNumber : 1;
      const detail = isExportingSize
        ? 'Phone CPU ဖြင့် Video Size ပြောင်းနေပါသည်...'
        : `Part ${partNum} ဖန်တီးနေပါသည် (${pct}%) — Background တွင် ဆက်လက်အလုပ်လုပ်နေသည်`;
      setAndroidBackgroundKeepAlive(true, `TTAK Part ${partNum} Running`, detail, pct);
    } else {
      setAndroidBackgroundKeepAlive(false);
    }
    return () => {
      if (isRunning || isExportingSize) {
        setAndroidBackgroundKeepAlive(false);
      }
    };
  }, [isRunning, isExportingSize, stages, seriesContinuity]);

  useEffect(() => {
    let active = true;
    fetch('/api/original-recap/key-access', {
      headers: { ...getClientAuthHeaders() },
      cache: 'no-store'
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; canUseAdminPool?: boolean } | null) => {
        if (active && data?.ok && typeof data.canUseAdminPool === 'boolean') {
          setCanUseAdminPool(data.canUseAdminPool);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Enforce Free Mode feature locks cleanly whenever tier switches to Free
  useEffect(() => {
    if (!effectiveIsFreeTier) return;
    setTargetLanguage('Burmese');
    setSubtitleLanguage('Burmese');
    setTargetLength((prev) => (prev === 'Long' ? 'Medium' : prev));
    setTargetDurationSec((prev) => Math.max(5, Math.min(FREE_MAX_DURATION_SEC, prev)));
    setVoiceId((prev) => {
      const opt = PRO_DIRECTOR_VOICE_OPTIONS.find((v) => v.id === prev);
      return opt?.tier === 'free' ? prev : 'male';
    });
    setSubtitleFontStyle(FREE_BURMESE_FONT_ID);
    setOutputHD(false);
    setExportOutputHD(false);
    setZoomEffect(false);
    setWatermarkText((prev) => ({ ...prev, enabled: false, text: '' }));
    setBrandLogo((prev) => ({ ...prev, enabled: false, dataUrl: undefined }));
    setTimedBlurs([]);
    setTimedTexts([]);
    setSeriesContinuity(null);
  }, [effectiveIsFreeTier]);

  const videoPreviewUrlRef = useRef<string>('');
  const fileSelectionIdRef = useRef<number>(0);
  const userManuallyEditedDurationRef = useRef<boolean>(false);
  const targetLengthRef = useRef<TargetLength>(targetLength);
  const targetDurationSecRef = useRef<number>(targetDurationSec);
  targetLengthRef.current = targetLength;
  targetDurationSecRef.current = targetDurationSec;
  const seriesContinuityRef = useRef<SeriesContinuityContext | null>(seriesContinuity);
  seriesContinuityRef.current = seriesContinuity;
  const latestStoryMetaRef = useRef({
    category,
    narrationTone,
    scriptStyle,
    voiceId
  });
  latestStoryMetaRef.current = {
    category,
    narrationTone,
    scriptStyle,
    voiceId
  };
  const userCustomizedSubtitleLangRef = useRef<boolean>(false);
  const runStartedAtRef = useRef<number>(Date.now());
  const activeJobIdRef = useRef<string>('');
  const completedJobIdRef = useRef<string>('');
  const isMountedRef = useRef<boolean>(true);
  const resizePollCancelRef = useRef<boolean>(false);

  const buildCompactCompletedSnapshot = (params: {
    outputVideoUrl: string;
    baseOutputVideoUrl: string;
    preThumbOutputVideoUrl?: string;
    exportAspectRatio: ResizeExportAspectRatio;
    exportFitMode: FramingFitMode;
    exportOutputHD: boolean;
    appliedExportKey: string;
    appliedExportDims: { outW?: number; outH?: number } | null;
    resultObj: OriginalRecapResult | null;
    activeResizeJob?: PersistedDirectorResizeJob | null;
  }): PersistedDirectorCompletedSnapshot => {
    const rawSentences = Array.isArray(params.resultObj?.sentences)
      ? params.resultObj!.sentences
      : [];
    const rawSubs = Array.isArray(params.resultObj?.subtitleTimeline)
      ? params.resultObj!.subtitleTimeline
      : [];
    return {
      outputVideoUrl: params.outputVideoUrl,
      baseOutputVideoUrl: params.baseOutputVideoUrl || params.outputVideoUrl,
      preThumbOutputVideoUrl: params.preThumbOutputVideoUrl || '',
      exportAspectRatio: params.exportAspectRatio,
      exportFitMode: params.exportFitMode,
      exportOutputHD: params.exportOutputHD,
      appliedExportKey: params.appliedExportKey,
      appliedExportDims:
        params.appliedExportDims?.outW && params.appliedExportDims?.outH
          ? {
              outW: params.appliedExportDims.outW,
              outH: params.appliedExportDims.outH
            }
          : null,
      title: params.resultObj?.title || '',
      masterSummary: params.resultObj?.masterSummary || '',
      sentences: rawSentences.map((s, idx) => ({
        index: typeof s === 'object' && s && Number.isFinite(s.index) ? s.index : idx + 1,
        text: typeof s === 'string' ? s : String(s?.text || '')
      })),
      subtitleTimeline: rawSubs.map((c, idx) => ({
        index: Number.isFinite(c?.sentenceIndex) ? c.sentenceIndex : idx + 1,
        startSec: Number(c?.startSec) || 0,
        endSec: Number(c?.endSec) || 0,
        text: String(c?.text || '')
      })),
      activeResizeJob: params.activeResizeJob ?? null
    };
  };

  const persistCompletedDirectorSnapshot = (
    overrides?: Partial<PersistedDirectorCompletedSnapshot>
  ) => {
    const existing = loadPersistedDirectorJob();
    const jobId = completedJobIdRef.current || activeJobIdRef.current || existing?.jobId || '';
    const finalOutUrl = overrides?.outputVideoUrl ?? outputVideoUrl;
    if (!jobId || !finalOutUrl) return;
    const baseSnap = buildCompactCompletedSnapshot({
      outputVideoUrl: finalOutUrl,
      baseOutputVideoUrl: overrides?.baseOutputVideoUrl ?? (baseOutputVideoUrl || finalOutUrl),
      preThumbOutputVideoUrl: overrides?.preThumbOutputVideoUrl ?? preThumbOutputVideoUrl,
      exportAspectRatio:
        (overrides?.exportAspectRatio as ResizeExportAspectRatio | undefined) ?? exportAspectRatio,
      exportFitMode: overrides?.exportFitMode ?? exportFitMode,
      exportOutputHD: overrides?.exportOutputHD ?? exportOutputHD,
      appliedExportKey: overrides?.appliedExportKey ?? appliedExportKey,
      appliedExportDims:
        overrides && 'appliedExportDims' in overrides
          ? overrides.appliedExportDims ?? null
          : appliedExportDims,
      resultObj: result,
      activeResizeJob:
        overrides && 'activeResizeJob' in overrides
          ? overrides.activeResizeJob
          : existing?.completedSnapshot?.activeResizeJob ?? null
    });
    savePersistedDirectorJob({
      jobId,
      startedAt: existing?.startedAt || runStartedAtRef.current,
      status: 'completed',
      fileName: existing?.fileName || selectedVideoFile?.name,
      category: existing?.category || category,
      targetLanguage: existing?.targetLanguage || targetLanguage,
      subtitleLanguage: existing?.subtitleLanguage || subtitleLanguage,
      aspectRatio: existing?.aspectRatio || aspectRatio,
      completedSnapshot: {
        ...baseSnap,
        ...overrides
      }
    });
  };

  const buildRestoredResultFromSnapshot = (
    snap: PersistedDirectorCompletedSnapshot
  ): OriginalRecapResult => ({
    success: true,
    title: snap.title || 'Pro Director Recap',
    masterSummary: snap.masterSummary || '',
    sentences: (snap.sentences || []).map((s, idx) => ({
      index: Number.isFinite(s.index) ? s.index : idx + 1,
      text: s.text || '',
      refSec: 0,
      visualHint: ''
    })),
    sceneMatches: [],
    voiceoverTimeline: [],
    audioMix: {},
    subtitleTimeline: (snap.subtitleTimeline || []).map((c, idx) => ({
      sentenceIndex: Number.isFinite(c.index) ? c.index : idx + 1,
      startSec: Number(c.startSec) || 0,
      endSec: Number(c.endSec) || 0,
      text: c.text || ''
    })),
    outputVideo: snap.outputVideoUrl,
    warnings: []
  });

  const pollResizeExportJob = async (
    resizeJobId: string,
    targetRatio: ResizeExportAspectRatio,
    targetFit: FramingFitMode,
    targetHD: boolean
  ): Promise<string | null> => {
    const desiredKey = `${targetRatio}|${targetFit}|${targetHD}`;
    resizePollCancelRef.current = false;
    setExportSizeError('');
    setIsExportingSize(true);
    try {
      const deadline = Date.now() + 260_000;
      while (isMountedRef.current && !resizePollCancelRef.current && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1200));
        if (!isMountedRef.current || resizePollCancelRef.current) return null;
        try {
          const stRes = await fetch(
            `/api/original-recap/export-size-status/${encodeURIComponent(resizeJobId)}`,
            { cache: 'no-store' }
          );
          if (stRes.status === 404) {
            throw new Error(
              uiLang === 'my'
                ? 'Size ပြောင်းသည့်လုပ်ငန်း မတွေ့တော့ပါ။ ထပ်မံနှိပ်ပေးပါ။'
                : 'Resize job expired. Please tap Apply Size again.'
            );
          }
          const stData = await parseJsonResponseSafe<{
            ok?: boolean;
            status?: 'running' | 'completed' | 'failed';
            outputVideoUrl?: string;
            outW?: number;
            outH?: number;
            error?: string;
          }>(stRes);
          if (!stData?.ok) continue;
          if (stData.status === 'completed' && stData.outputVideoUrl) {
            const dims =
              stData.outW && stData.outH
                ? { outW: stData.outW, outH: stData.outH }
                : null;
            setPreThumbOutputVideoUrl('');
            setOutputVideoUrl(stData.outputVideoUrl);
            setExportAspectRatio(targetRatio);
            setExportFitMode(targetFit);
            setExportOutputHD(targetHD);
            setAppliedExportKey(desiredKey);
            setAppliedExportDims(dims);
            persistCompletedDirectorSnapshot({
              outputVideoUrl: stData.outputVideoUrl,
              preThumbOutputVideoUrl: '',
              exportAspectRatio: targetRatio,
              exportFitMode: targetFit,
              exportOutputHD: targetHD,
              appliedExportKey: desiredKey,
              appliedExportDims: dims,
              activeResizeJob: null
            });
            return stData.outputVideoUrl;
          }
          if (stData.status === 'failed') {
            throw new Error(stData.error || 'Failed to resize video.');
          }
        } catch (innerErr) {
          if (innerErr instanceof Error && !innerErr.message.includes('Failed to fetch')) {
            throw innerErr;
          }
        }
      }
      throw new Error(
        uiLang === 'my'
          ? 'Video Size ပြောင်းချိန် ကြာမြင့်နေပါသည်။ ထပ်မံစမ်းကြည့်ပေးပါ။'
          : 'Video resize timed out. Please try again.'
      );
    } catch (err) {
      persistCompletedDirectorSnapshot({ activeResizeJob: null });
      if (isMountedRef.current) {
        setExportSizeError(
          err instanceof Error
            ? err.message
            : uiLang === 'my'
              ? 'ဗီဒီယို Size ပြောင်းရာတွင် အမှားဖြစ်သွားပါသည်။'
              : 'Failed to change video size.'
        );
      }
      return null;
    } finally {
      if (isMountedRef.current) {
        setIsExportingSize(false);
      }
    }
  };

  const startPollingDirectorJob = (
    jobId: string,
    meta?: Partial<PersistedDirectorJobRecord>
  ) => {
    activeJobIdRef.current = jobId;
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    const pollOnce = async () => {
      try {
        const stRes = await fetch(`/api/original-recap/status/${encodeURIComponent(jobId)}`, {
          cache: 'no-store'
        });
        if (stRes.status === 404) {
          if (pollTimerRef.current) {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          activeJobIdRef.current = '';
          // Never wipe an already-hydrated completed snapshot when server status Map resets
          const persisted = loadPersistedDirectorJob();
          if (!persisted?.completedSnapshot?.outputVideoUrl) {
            clearPersistedDirectorJob();
          }
          if (isMountedRef.current) {
            setIsRunning(false);
            setIsPaused(false);
            setWorkerProgress(null);
            setUploadProgressText('');
          }
          return;
        }
        const stData = await parseJsonResponseSafe<{
          ok?: boolean;
          status?: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
          stages?: FlowStageStatus[];
          workerProgress?: WorkerProgressSnapshot | null;
          logs?: string[];
          outputVideoUrl?: string;
          remainingCredits?: number;
          freeRemainingAfter?: number;
          result?: OriginalRecapResult;
          error?: string;
        }>(stRes);
        if (!stRes.ok || !stData?.ok || !isMountedRef.current) return;
        if (typeof stData.freeRemainingAfter === 'number') {
          onFreeUsageConsumed?.(stData.freeRemainingAfter);
        }

        if (Array.isArray(stData.stages)) {
          setStages(stData.stages);
        }
        if ('workerProgress' in stData) {
          setWorkerProgress(stData.workerProgress ?? null);
        }
        if (Array.isArray(stData.logs)) {
          setLogs(stData.logs);
        }

        if (stData.status === 'paused') {
          setIsPaused(true);
          setIsRunning(true);
        } else if (stData.status === 'running') {
          setIsPaused(false);
        }

        if (
          stData.status === 'completed' ||
          stData.status === 'failed' ||
          stData.status === 'cancelled'
        ) {
          if (pollTimerRef.current) {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          activeJobIdRef.current = '';
          setIsRunning(false);
          setIsPaused(false);
          setWorkerProgress(null);
          setUploadProgressText('');
          setUploadPercent(0);
          if (stData.result) {
            setResult(stData.result);
          }
          if (stData.outputVideoUrl) {
            completedJobIdRef.current = jobId;
            setOutputVideoUrl(stData.outputVideoUrl);
            setBaseOutputVideoUrl(stData.outputVideoUrl);
            setPreThumbOutputVideoUrl('');
            setExportAspectRatio('original');
            setExportFitMode('pad');
            setExportOutputHD(false);
            setAppliedExportKey('original|pad|false');
            setAppliedExportDims(null);
            setExportSizeError('');
          }
          if (stData.status === 'failed') {
            clearPersistedDirectorJob();
            setRuntimeError(stData.error || stData.result?.error || 'Pro Director Flow failed.');
          } else if (stData.status === 'cancelled') {
            clearPersistedDirectorJob();
            setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));
          } else {
            if (stData.result && Array.isArray(stData.result.sentences) && stData.result.sentences.length > 0) {
              const activeCtx = seriesContinuityRef.current;
              const completedPartNum = activeCtx ? activeCtx.partNumber : 1;
              const storyMeta = latestStoryMetaRef.current;
              const nextPartSnap = buildSeriesContinuityFromCompletedResult({
                result: stData.result,
                completedPartNumber: completedPartNum,
                previousContext: activeCtx || undefined,
                category: storyMeta.category,
                narrationTone: storyMeta.narrationTone,
                scriptStyle: storyMeta.scriptStyle,
                voiceId: storyMeta.voiceId,
                characterGlossary: activeCtx?.characterGlossary
              });
              setLastCompletedContinuity(nextPartSnap);
              savePersistedSeriesContext(DIRECTOR_LAST_COMPLETED_PART_KEY, nextPartSnap);
            }
            const finalUrl = stData.outputVideoUrl || '';
            completedJobIdRef.current = jobId;
            savePersistedDirectorJob({
              jobId,
              startedAt: meta?.startedAt || runStartedAtRef.current,
              status: 'completed',
              fileName: meta?.fileName,
              category: meta?.category,
              targetLanguage: meta?.targetLanguage,
              subtitleLanguage: meta?.subtitleLanguage,
              aspectRatio: meta?.aspectRatio,
              completedSnapshot: finalUrl
                ? buildCompactCompletedSnapshot({
                    outputVideoUrl: finalUrl,
                    baseOutputVideoUrl: finalUrl,
                    preThumbOutputVideoUrl: '',
                    exportAspectRatio: 'original',
                    exportFitMode: 'pad',
                    exportOutputHD: false,
                    appliedExportKey: 'original|pad|false',
                    appliedExportDims: null,
                    resultObj: stData.result || null,
                    activeResizeJob: null
                  })
                : undefined
            });
            playUiSound('toggleOn');
          }
        }
      } catch {
        // Keep polling on transient network blip
      }
    };

    void pollOnce();
    pollTimerRef.current = setInterval(() => {
      void pollOnce();
    }, 1500);
  };

  useEffect(() => {
    isMountedRef.current = true;
    resizePollCancelRef.current = false;
    const saved = loadPersistedDirectorJob();
    if (saved) {
      if (saved.aspectRatio) setAspectRatio(saved.aspectRatio);
      if (saved.targetLanguage) setTargetLanguage(saved.targetLanguage);
      if (saved.subtitleLanguage) setSubtitleLanguage(saved.subtitleLanguage);
      runStartedAtRef.current = saved.startedAt;
      if (saved.status === 'completed' && saved.completedSnapshot?.outputVideoUrl) {
        const snap = saved.completedSnapshot;
        completedJobIdRef.current = saved.jobId;
        setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'completed' })));
        setResult(buildRestoredResultFromSnapshot(snap));
        setOutputVideoUrl(snap.outputVideoUrl);
        setBaseOutputVideoUrl(snap.baseOutputVideoUrl || snap.outputVideoUrl);
        setPreThumbOutputVideoUrl(snap.preThumbOutputVideoUrl || '');
        const restoredRatio = (snap.exportAspectRatio || 'original') as ResizeExportAspectRatio;
        const restoredFit: FramingFitMode = snap.exportFitMode === 'crop' ? 'crop' : 'pad';
        const restoredHd = Boolean(snap.exportOutputHD);
        setExportAspectRatio(restoredRatio);
        setExportFitMode(restoredFit);
        setExportOutputHD(restoredHd);
        setAppliedExportKey(
          snap.appliedExportKey || `${restoredRatio}|${restoredFit}|${restoredHd}`
        );
        setAppliedExportDims(snap.appliedExportDims || null);
        if (snap.activeResizeJob?.resizeJobId) {
          const rj = snap.activeResizeJob;
          void pollResizeExportJob(
            rj.resizeJobId,
            (rj.aspectRatio || 'original') as ResizeExportAspectRatio,
            rj.fitMode === 'crop' ? 'crop' : 'pad',
            Boolean(rj.outputHD)
          );
        }
      } else {
        if (saved.status === 'running') {
          setIsRunning(true);
          setElapsedSec(Math.max(0, Math.floor((Date.now() - saved.startedAt) / 1000)));
          setUploadProgressText('');
        }
        startPollingDirectorJob(saved.jobId, saved);
      }
    }

    return () => {
      isMountedRef.current = false;
      resizePollCancelRef.current = true;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (voicePreviewAudioRef.current) {
        voicePreviewAudioRef.current.pause();
        voicePreviewAudioRef.current = null;
      }
      if (videoPreviewUrlRef.current) {
        URL.revokeObjectURL(videoPreviewUrlRef.current);
        videoPreviewUrlRef.current = '';
      }
    };
  }, []);

  useEffect(() => {
    if (isRunning) {
      const startTs = runStartedAtRef.current || Date.now();
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startTs) / 1000)));
      elapsedTimerRef.current = setInterval(() => {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - startTs) / 1000)));
      }, 1000);
    } else if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    return () => {
      if (elapsedTimerRef.current) {
        clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
    };
  }, [isRunning]);

  useEffect(() => {
    const nowCompleted = Boolean(result && result.success);
    if (nowCompleted && !prevCompletedRef.current) {
      setTimeout(() => {
        topStageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
    prevCompletedRef.current = nowCompleted;
  }, [result]);

  const activeLangCode: TargetLanguageCode =
    TARGET_LANGUAGES.find((l) => l.label === targetLanguage)?.code || 'my';
  const activeSubtitleLangCode: TargetLanguageCode =
    TARGET_LANGUAGES.find((l) => l.label === subtitleLanguage)?.code || activeLangCode;

  const effectiveSourceDurationSec = Math.max(
    10,
    Math.round(sourceDurationHintSec || targetDurationSec || 60)
  );

  // Live CanvasVideoEditor configs derived directly from Studio controls so every click updates the preview immediately
  const liveEffects: AntiCopyrightEffects = useMemo(
    () => ({
      outputHD,
      zoom: zoomEffect,
      mirror: mirrorEffect,
      colorShift: colorShiftEnabled,
      colorShiftPreset,
      crop: cropEffect,
      grain: grainEffect,
      pitchShift: false
    }),
    [
      outputHD,
      zoomEffect,
      mirrorEffect,
      colorShiftEnabled,
      colorShiftPreset,
      cropEffect,
      grainEffect
    ]
  );

  const liveEditConfig: DeepRecapEditConfig = useMemo(
    () => ({
      ...DEFAULT_DEEPRECAP_EDIT_CONFIG,
      fitMode,
      watermarkText,
      brandLogo,
      captionTextColor: subtitleTextColor,
      timedBlurs,
      timedTexts
    }),
    [fitMode, watermarkText, brandLogo, subtitleTextColor, timedBlurs, timedTexts]
  );

  const handlePanelEditConfigChange: React.Dispatch<React.SetStateAction<DeepRecapEditConfig>> = (
    updater
  ) => {
    const next =
      typeof updater === 'function' ? updater(liveEditConfig) : updater;
    if (next.timedBlurs !== undefined) {
      setTimedBlurs(next.timedBlurs);
    }
    if (next.timedTexts !== undefined) {
      setTimedTexts(next.timedTexts);
    }
  };

  const liveBlurRegions: BlurRegion[] = useMemo(
    () =>
      blurWatermark
        ? [
            {
              id: 'director-wm-blur',
              x: blurX,
              y: blurY,
              width: blurWidth,
              height: blurHeight,
              blurStrength: 24
            }
          ]
        : [],
    [blurWatermark, blurX, blurY, blurWidth, blurHeight]
  );

  const liveSubtitleConfig: SubtitleOverlayConfig = useMemo(
    () => ({
      enabled: subtitlesEnabled,
      style: subtitleStyle,
      fontStyle: subtitleFontStyle,
      subtitleLanguage: activeSubtitleLangCode,
      boxColor: subtitleBoxColor,
      x: 50,
      y: subtitlePositionY,
      fontSize: subtitleFontSize,
      maxWidth: 88,
      samplePreviewLight: false
    }),
    [
      subtitlesEnabled,
      subtitleStyle,
      subtitleFontStyle,
      activeSubtitleLangCode,
      subtitleBoxColor,
      subtitlePositionY,
      subtitleFontSize
    ]
  );

  const liveSampleCaptionText = useMemo(() => {
    const engineLang = ENGINE_TARGET_LANGUAGES.find((l) => l.code === activeSubtitleLangCode);
    if (isBurmeseLanguage(subtitleLanguage)) {
      return 'ဒီနေရာမှာ စာတန်းထိုး ဖောင့်အလှ ပေါ်ပါမယ်';
    }
    return engineLang?.sampleCaption || 'Styled subtitles preview appears here';
  }, [activeSubtitleLangCode, subtitleLanguage]);

  const livePreviewCues: SubtitleCue[] = useMemo(() => {
    if (result?.subtitleTimeline && result.subtitleTimeline.length > 0) {
      return result.subtitleTimeline.map((item, idx) => ({
        id: `res-cue-${idx + 1}`,
        start_ms: Math.round(item.startSec * 1000),
        end_ms: Math.round(item.endSec * 1000),
        text: item.text
      }));
    }
    if (!subtitlesEnabled) return [];
    const spanMs = Math.max(600_000, Math.round((sourceDurationHintSec || 600) * 1000));
    return [
      {
        id: 'live-sample-cue',
        start_ms: 0,
        end_ms: spanMs,
        text: liveSampleCaptionText
      }
    ];
  }, [result, subtitlesEnabled, sourceDurationHintSec, liveSampleCaptionText]);

  const handleCanvasBlurRegionsChange = (regions: BlurRegion[]) => {
    const first = regions[0];
    if (!first) {
      setBlurWatermark(false);
      return;
    }
    setBlurX(Math.round(first.x));
    setBlurY(Math.round(first.y));
    setBlurWidth(Math.round(first.width));
    setBlurHeight(Math.round(first.height));
  };

  const handleCanvasSubtitleConfigChange = (nextCfg: SubtitleOverlayConfig) => {
    setSubtitlesEnabled(nextCfg.enabled);
    setSubtitleStyle(nextCfg.style);
    setSubtitleFontStyle(nextCfg.fontStyle);
    setSubtitleFontSize(Math.max(20, Math.min(64, Math.round(nextCfg.fontSize))));
    setSubtitlePositionY(Math.max(15, Math.min(82, Math.round(nextCfg.y))));
  };

  const applyDetectedVideoDuration = (dur: number, selectionId?: number) => {
    if (!Number.isFinite(dur) || dur <= 0) return;
    if (selectionId !== undefined && selectionId !== fileSelectionIdRef.current) return;
    setSourceDurationHintSec(dur);
    const plan = resolveUploadedVideoTargetPlan({
      sourceDurationSec: dur,
      currentTargetLength: targetLengthRef.current,
      currentTargetDurationSec: targetDurationSecRef.current,
      userManuallyEdited: userManuallyEditedDurationRef.current
    });
    if (effectiveIsFreeTier) {
      const clampedDur = Math.max(5, Math.min(FREE_MAX_DURATION_SEC, plan.targetDurationSec));
      setTargetDurationSec(clampedDur);
      setTargetLength(plan.targetLength === 'Long' ? 'Medium' : plan.targetLength);
      setAutoMatchedDurationLabel(
        dur > FREE_MAX_DURATION_SEC
          ? `${plan.badgeLabel} · Free Max ${formatDuration(FREE_MAX_DURATION_SEC)}`
          : plan.badgeLabel
      );
      if (!isDurationAllowedForTier(dur, 'free', false)) {
        setValidationError(
          uiLang === 'my'
            ? `Free Mode တွင် ဗီဒီယိုအရှည် ${formatDuration(FREE_MAX_DURATION_SEC)} (2:30 မိနစ်) ထိသာ တင်နိုင်ပါသည် (လက်ရှိ ${formatDurationMinSec(dur)})။`
            : `Free Mode supports videos up to ${formatDuration(FREE_MAX_DURATION_SEC)} (2:30 min). Uploaded video is ${formatDurationMinSec(dur)}.`
        );
      }
      return;
    }
    setTargetDurationSec(plan.targetDurationSec);
    setTargetLength(plan.targetLength);
    setAutoMatchedDurationLabel(plan.badgeLabel);
  };

  const handleVideoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    playUiSound('select');
    setValidationError('');
    setRuntimeError('');
    if (videoPreviewUrlRef.current) {
      URL.revokeObjectURL(videoPreviewUrlRef.current);
    }
    const selectionId = ++fileSelectionIdRef.current;

    setSelectedVideoFile(file);
    const objUrl = URL.createObjectURL(file);
    videoPreviewUrlRef.current = objUrl;
    setVideoPreviewUrl(objUrl);
    activeJobIdRef.current = '';
    setIsPaused(false);
    setWorkerProgress(null);
    clearPersistedDirectorJob();
    setSourceDurationHintSec(0);
    setAutoMatchedDurationLabel('');
    setUploadProgressText('');
    setUploadPercent(0);
    setResult(null);
    setOutputVideoUrl('');
    setBaseOutputVideoUrl('');
    setExportSizeError('');
    setAppliedExportDims(null);
    setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));
    setLogs([]);

    void extractLocalVideoDurationSec(file).then((parsedDur) => {
      if (parsedDur && parsedDur > 0) {
        applyDetectedVideoDuration(parsedDur, selectionId);
      }
    });

    const probeEl = document.createElement('video');
    probeEl.preload = 'metadata';
    const probeUrl = URL.createObjectURL(file);
    const cleanupProbe = () => {
      probeEl.onloadedmetadata = null;
      probeEl.ondurationchange = null;
      probeEl.onerror = null;
      URL.revokeObjectURL(probeUrl);
    };
    const handleProbeDur = () => {
      if (Number.isFinite(probeEl.duration) && probeEl.duration > 0) {
        applyDetectedVideoDuration(probeEl.duration, selectionId);
        cleanupProbe();
      }
    };
    probeEl.onloadedmetadata = handleProbeDur;
    probeEl.ondurationchange = handleProbeDur;
    probeEl.onerror = cleanupProbe;
    probeEl.src = probeUrl;
    probeEl.load();
  };

  const handleRemoveSelectedVideo = () => {
    playUiSound('tap');
    activeJobIdRef.current = '';
    completedJobIdRef.current = '';
    resizePollCancelRef.current = true;
    setIsPaused(false);
    setIsExportingSize(false);
    setWorkerProgress(null);
    clearPersistedDirectorJob();
    if (videoPreviewUrlRef.current) {
      URL.revokeObjectURL(videoPreviewUrlRef.current);
      videoPreviewUrlRef.current = '';
    }
    setSelectedVideoFile(null);
    setVideoPreviewUrl('');
    setSourceDurationHintSec(0);
    setAutoMatchedDurationLabel('');
    setUploadProgressText('');
    setUploadPercent(0);
    setIsOverlayEditMode(false);
    setResult(null);
    setOutputVideoUrl('');
    setBaseOutputVideoUrl('');
    setPreThumbOutputVideoUrl('');
    setExportSizeError('');
    setAppliedExportDims(null);
    setAppliedExportKey('original|pad|false');
    setRuntimeError('');
    setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));
    setLogs([]);
    if (videoInputRef.current) {
      videoInputRef.current.value = '';
    }
  };

  const handleResetProgressView = () => {
    playUiSound('tap');
    activeJobIdRef.current = '';
    completedJobIdRef.current = '';
    resizePollCancelRef.current = true;
    setIsPaused(false);
    setIsExportingSize(false);
    setWorkerProgress(null);
    clearPersistedDirectorJob();
    setResult(null);
    setOutputVideoUrl('');
    setBaseOutputVideoUrl('');
    setPreThumbOutputVideoUrl('');
    setExportSizeError('');
    setAppliedExportDims(null);
    setAppliedExportKey('original|pad|false');
    setRuntimeError('');
    setUploadProgressText('');
    setUploadPercent(0);
    setLogs([]);
    setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));
  };

  const applySeriesContinuitySnapshot = (
    nextCtx: SeriesContinuityContext,
    clearVideoForNextPart: boolean
  ) => {
    playUiSound('toggleOn');
    setSeriesContinuity(nextCtx);
    setSeriesDetailsOpen(false);
    if (nextCtx.lockedCategory) setCategory(nextCtx.lockedCategory);
    if (nextCtx.lockedNarrationTone) setNarrationTone(nextCtx.lockedNarrationTone);
    if (nextCtx.lockedScriptStyle) setScriptStyle(nextCtx.lockedScriptStyle);
    if (nextCtx.lockedVoiceId) setVoiceId(nextCtx.lockedVoiceId);
    setActiveSettingsTab('story');

    if (clearVideoForNextPart) {
      activeJobIdRef.current = '';
      completedJobIdRef.current = '';
      resizePollCancelRef.current = true;
      setIsPaused(false);
      setIsExportingSize(false);
      setWorkerProgress(null);
      clearPersistedDirectorJob();
      if (videoPreviewUrlRef.current) {
        URL.revokeObjectURL(videoPreviewUrlRef.current);
        videoPreviewUrlRef.current = '';
      }
      setSelectedVideoFile(null);
      setVideoPreviewUrl('');
      setSourceDurationHintSec(0);
      setAutoMatchedDurationLabel('');
      setUploadProgressText('');
      setUploadPercent(0);
      setIsOverlayEditMode(false);
      setResult(null);
      setOutputVideoUrl('');
      setBaseOutputVideoUrl('');
      setPreThumbOutputVideoUrl('');
      setExportSizeError('');
      setAppliedExportDims(null);
      setAppliedExportKey('original|pad|false');
      setRuntimeError('');
      setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));
      setLogs([]);
      if (videoInputRef.current) {
        videoInputRef.current.value = '';
      }
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  };

  const handleContinueNextPartFromResult = () => {
    if (!result) return;
    const completedPartNum = seriesContinuity ? seriesContinuity.partNumber : 1;
    const nextCtx = buildSeriesContinuityFromCompletedResult({
      result,
      completedPartNumber: completedPartNum,
      previousContext: seriesContinuity || undefined,
      category,
      narrationTone,
      scriptStyle,
      voiceId,
      characterGlossary: seriesContinuity?.characterGlossary
    });
    setLastCompletedContinuity(nextCtx);
    savePersistedSeriesContext(DIRECTOR_LAST_COMPLETED_PART_KEY, nextCtx);
    applySeriesContinuitySnapshot(nextCtx, true);
  };

  const handleResetSeriesToPart1 = () => {
    playUiSound('tap');
    setSeriesContinuity(null);
    setSeriesDetailsOpen(false);
  };

  const handlePreviewVoice = async () => {
    playUiSound('tap');
    setVoicePreviewError('');

    if (isPlayingVoicePreview && voicePreviewAudioRef.current) {
      voicePreviewAudioRef.current.pause();
      voicePreviewAudioRef.current.currentTime = 0;
      setIsPlayingVoicePreview(false);
      return;
    }
    if (isLoadingVoicePreview) return;

    if (effectiveIsFreeTier) {
      const selectedVoice = PRO_DIRECTOR_VOICE_OPTIONS.find((v) => v.id === voiceId);
      if (!selectedVoice || selectedVoice.tier !== 'free') {
        setVoicePreviewError(
          uiLang === 'my'
            ? 'Studio Pro အသံများသည် Paid Mode တွင်သာ အသုံးပြုနိုင်ပါသည်။'
            : 'Studio Pro voices require Paid Mode.'
        );
        return;
      }
    }

    const spec = resolveOriginalRecapVoiceSpec(voiceId, targetLanguage);
    const sampleGender =
      spec.voiceGender === 'male' ||
      spec.voiceGender === 'female' ||
      spec.voiceGender === 'kore' ||
      spec.voiceGender === 'aoede' ||
      spec.voiceGender === 'charon' ||
      spec.voiceGender === 'leda' ||
      spec.voiceGender === 'fenrir' ||
      spec.voiceGender === 'puck' ||
      spec.voiceGender === 'orus' ||
      spec.voiceGender === 'zephyr'
        ? spec.voiceGender
        : 'kore';
    const sampleText = getVoicePreviewSampleText(sampleGender, activeLangCode);
    const savedKeys = loadFreeUserApiKeys();
    const allUserGeminiKeys =
      savedKeys.geminiKeys && savedKeys.geminiKeys.length > 0
        ? savedKeys.geminiKeys
        : savedKeys.geminiKey && savedKeys.geminiKey.trim().length >= 12
          ? [savedKeys.geminiKey.trim()]
          : [];

    setIsLoadingVoicePreview(true);
    try {
      const res = await fetch('/api/original-recap/tts-preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getClientAuthHeaders()
        },
        body: JSON.stringify({
          voiceId,
          targetLanguage,
          text: sampleText,
          userGeminiApiKey: allUserGeminiKeys.length > 0 ? allUserGeminiKeys.join(',') : undefined
        })
      });
      const data = await parseJsonResponseSafe<{ ok?: boolean; audio_base64?: string; error?: string }>(res);
      if (data?.ok && data?.audio_base64) {
        if (voicePreviewAudioRef.current) {
          voicePreviewAudioRef.current.pause();
        }
        const audio = new Audio(`data:audio/wav;base64,${data.audio_base64}`);
        voicePreviewAudioRef.current = audio;
        audio.onended = () => setIsPlayingVoicePreview(false);
        audio.onerror = () => setIsPlayingVoicePreview(false);
        setIsPlayingVoicePreview(true);
        await audio.play();
      } else {
        setVoicePreviewError(
          data?.error ||
            (uiLang === 'my'
              ? 'အသံအစမ်းဖွင့်ရန် မအောင်မြင်ပါ။'
              : 'Unable to play voice preview right now.')
        );
      }
    } catch (err) {
      setVoicePreviewError(err instanceof Error ? err.message : 'Voice preview failed.');
      setIsPlayingVoicePreview(false);
    } finally {
      setIsLoadingVoicePreview(false);
    }
  };

  const uploadOptionalAudioTrack = async (file: File, kind: 'bgm' | 'sfx'): Promise<string> => {
    const ext = file.name.split('.').pop() || 'mp3';
    const res = await fetch(
      `/api/original-recap/upload-audio?kind=${kind}&ext=${encodeURIComponent(ext)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file
      }
    );
    const data = await parseJsonResponseSafe<{ ok?: boolean; audioId?: string; error?: string }>(res);
    if (!res.ok || !data?.ok || !data?.audioId) {
      throw new Error(data?.error || `Failed to upload ${kind.toUpperCase()} audio file.`);
    }
    return data.audioId;
  };

  const handleTogglePauseRun = async () => {
    const jobId = activeJobIdRef.current;
    if (!jobId || !isRunning) return;
    playUiSound('tap');
    const nextPause = !isPaused;
    try {
      const res = await fetch(
        `/api/original-recap/${nextPause ? 'pause' : 'resume'}/${encodeURIComponent(jobId)}`,
        { method: 'POST' }
      );
      if (res.ok) {
        setIsPaused(nextPause);
      }
    } catch {
      // Keep polling for backend state
    }
  };

  const handleCancelRun = () => {
    playUiSound('tap');
    const jobId = activeJobIdRef.current;
    activeJobIdRef.current = '';
    if (jobId) {
      void fetch(`/api/original-recap/cancel/${encodeURIComponent(jobId)}`, {
        method: 'POST'
      }).catch(() => {});
    }
    clearPersistedDirectorJob();
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setIsRunning(false);
    setIsPaused(false);
    setWorkerProgress(null);
    setUploadProgressText('');
    setUploadPercent(0);
    setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));
  };

  const handleRunDirectorFlow = async () => {
    if (isRunning) return;
    playUiSound('tap');
    setValidationError('');
    setRuntimeError('');

    if (!selectedVideoFile) {
      setValidationError(
        uiLang === 'my'
          ? 'မူရင်းဗီဒီယိုဖိုင် (Source Video) ကို အရင်ရွေးချယ်တင်သွင်းပေးပါ။'
          : 'Please upload a source video file first.'
      );
      return;
    }

    if (category === 'Custom Topic' && !customCategory.trim()) {
      setValidationError(
        uiLang === 'my'
          ? 'Custom Topic ရွေးထားပါက ခေါင်းစဉ်ထည့်ပေးပါ။'
          : 'Please enter a Custom Topic description.'
      );
      return;
    }

    if (effectiveIsFreeTier && effectiveFreeRemaining <= 0) {
      setValidationError(
        uiLang === 'my'
          ? `ယနေ့အတွက် Free Mode ဗီဒီယို ${effectiveFreeLimit} ပုဒ် ပြည့်သွားပါပြီ (Mode အားလုံးစုစုပေါင်း ၁ ရက် ${effectiveFreeLimit} ပုဒ်)။ Paid Plan သို့ Upgrade လုပ်ပြီး ဆက်သုံးနိုင်ပါသည်။`
          : `Daily Free limit reached (${effectiveFreeLimit} videos/day shared across all modes). Upgrade to continue.`
      );
      return;
    }

    if (
      effectiveIsFreeTier &&
      sourceDurationHintSec > 0 &&
      !isDurationAllowedForTier(sourceDurationHintSec, 'free', false)
    ) {
      setValidationError(
        uiLang === 'my'
          ? `Free Mode တွင် ဗီဒီယိုအရှည် ${formatDuration(FREE_MAX_DURATION_SEC)} (2:30 မိနစ်) ထိသာ အသုံးပြုနိုင်ပါသည်။`
          : `Free Mode supports videos up to ${formatDuration(FREE_MAX_DURATION_SEC)} (2:30 min).`
      );
      return;
    }

    const savedUserKeys = loadFreeUserApiKeys();
    const hasOwnGeminiKey = Boolean(
      savedUserKeys.geminiKey && savedUserKeys.geminiKey.trim().length >= 12
    );
    if (canUseAdminPool === false && !hasOwnGeminiKey) {
      setValidationError(
        uiLang === 'my'
          ? 'Pro Director Flow အသုံးပြုရန် Settings ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပေးပါ။'
          : 'Please add your own Gemini API key in Settings to run Pro Director Flow.'
      );
      return;
    }

    activeJobIdRef.current = '';
    clearPersistedDirectorJob();
    runStartedAtRef.current = Date.now();
    setIsRunning(true);
    setIsPaused(false);
    setWorkerProgress(null);
    setResult(null);
    setOutputVideoUrl('');
    setBaseOutputVideoUrl('');
    setExportSizeError('');
    setAppliedExportDims(null);
    setLogs([]);
    setUploadPercent(2);
    setUploadProgressText(
      uiLang === 'my' ? 'ဗီဒီယိုဖိုင် အမြန်တင်နေသည်...' : 'Uploading video...'
    );
    setStages(ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' })));

    setTimeout(() => {
      progressCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, 60);

    try {
      // High-speed Cloudflare R2 Direct Upload for Paid users; direct chunked local stream for Free users
      const uploadRes = await uploadVideoDirect(
        selectedVideoFile,
        (pct, detail) => {
          setUploadPercent(Math.max(2, Math.min(100, pct)));
          setUploadProgressText(detail);
        },
        'recap',
        !effectiveIsFreeTier
      );

      let bgmInput: string | undefined;
      if (bgmFile) {
        setUploadProgressText(uiLang === 'my' ? 'BGM တင်နေသည်...' : 'Uploading BGM...');
        bgmInput = await uploadOptionalAudioTrack(bgmFile, 'bgm');
      }

      let sfxInput: string | undefined;
      if (sfxFile) {
        setUploadProgressText(uiLang === 'my' ? 'SFX တင်နေသည်...' : 'Uploading SFX...');
        sfxInput = await uploadOptionalAudioTrack(sfxFile, 'sfx');
      }

      setUploadProgressText(uiLang === 'my' ? 'AI ဒါရိုက်တာ စတင်နေသည်...' : 'Starting AI pipeline...');
      const runHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...getClientAuthHeaders()
      };
      const allUserGeminiKeys =
        savedUserKeys.geminiKeys && savedUserKeys.geminiKeys.length > 0
          ? savedUserKeys.geminiKeys
          : savedUserKeys.geminiKey && savedUserKeys.geminiKey.trim().length >= 12
            ? [savedUserKeys.geminiKey.trim()]
            : [];
      if (allUserGeminiKeys.length > 0) {
        runHeaders['x-user-gemini-api-key'] = allUserGeminiKeys.join(',');
      }

      const editSettings: OriginalRecapEditSettings = {
        aspectRatio,
        fitMode,
        outputHD,
        zoom: zoomEffect,
        mirror: mirrorEffect,
        crop: cropEffect,
        grain: grainEffect,
        colorShift: colorShiftEnabled,
        colorShiftPreset,
        blurWatermark,
        blurX,
        blurY,
        blurWidth,
        blurHeight,
        subtitleStyle,
        subtitleFontStyle,
        subtitleFontSize,
        subtitlePositionY,
        subtitleBoxColor,
        subtitleTextColor,
        watermarkText,
        brandLogo,
        timedBlurs,
        timedTexts
      };

      const rawInputPayload = {
        videoInput: uploadRes.localUploadId || uploadRes.r2ObjectKey || '',
        r2ObjectKey: effectiveIsFreeTier ? undefined : uploadRes.r2ObjectKey,
        localUploadId: uploadRes.localUploadId,
        billingMode: (effectiveIsFreeTier ? 'free' : 'paid') as 'free' | 'paid',
        useWorkers: useWorkersEnabled,
        ...(useWorkersEnabled ? { workerConfig } : {}),
        sourceDurationSec: effectiveSourceDurationSec,
        category,
        customCategory: category === 'Custom Topic' ? customCategory.trim() : '',
        targetLanguage,
        subtitleLanguage,
        scriptStyle,
        narrationTone,
        targetLength,
        targetDurationSec:
          targetLength === 'Original'
            ? effectiveSourceDurationSec > 0
              ? effectiveIsFreeTier
                ? Math.min(FREE_MAX_DURATION_SEC, Math.round(effectiveSourceDurationSec))
                : Math.round(effectiveSourceDurationSec)
              : undefined
            : effectiveIsFreeTier
              ? Math.min(FREE_MAX_DURATION_SEC, targetDurationSec)
              : targetDurationSec,
        originalAudioVolume,
        backgroundMusicVolume,
        sfxVolume,
        voiceId,
        aiModel,
        subtitlesEnabled,
        useOriginalAudio,
        bgmInput,
        sfxInput,
        sfxDelayMs,
        editSettings,
        ...(!effectiveIsFreeTier && seriesContinuity
          ? { seriesContinuity: sanitizeSeriesContinuityContext(seriesContinuity) }
          : {})
      };
      const sanitizedPayload = sanitizeOriginalRecapInputForTier(
        rawInputPayload,
        effectiveIsFreeTier
      );

      const startRes = await fetch('/api/original-recap/run', {
        method: 'POST',
        headers: runHeaders,
        body: JSON.stringify(sanitizedPayload)
      });

      const startData = await parseJsonResponseSafe<{
        ok?: boolean;
        jobId?: string;
        stages?: FlowStageStatus[];
        freeRemainingAfter?: number;
        error?: string;
      }>(startRes);
      if (!startRes.ok || !startData?.ok || !startData?.jobId) {
        throw new Error(
          startData?.error ||
            (uiLang === 'my'
              ? `Server ချိတ်ဆက်မှု မအောင်မြင်ပါ (${startRes.status})။ ထပ်မံကြိုးစားကြည့်ပါ။`
              : `Failed to start Pro Director Flow (${startRes.status}).`)
        );
      }
      if (typeof startData.freeRemainingAfter === 'number') {
        onFreeUsageConsumed?.(startData.freeRemainingAfter);
      }

      const jobId = startData.jobId;
      activeJobIdRef.current = jobId;
      setUploadProgressText('');
      if (Array.isArray(startData.stages)) {
        setStages(startData.stages);
      }

      const persistedMeta: PersistedDirectorJobRecord = {
        jobId,
        startedAt: runStartedAtRef.current,
        status: 'running',
        fileName: selectedVideoFile.name,
        category,
        targetLanguage,
        subtitleLanguage,
        aspectRatio
      };
      savePersistedDirectorJob(persistedMeta);
      startPollingDirectorJob(jobId, persistedMeta);
    } catch (err) {
      activeJobIdRef.current = '';
      setIsRunning(false);
      setIsPaused(false);
      setWorkerProgress(null);
      setUploadProgressText('');
      setUploadPercent(0);
      setRuntimeError(err instanceof Error ? err.message : String(err));
    }
  };

  const extractDirectorVideoFilename = (url: string): string => {
    const clean = (url || '').split('?')[0];
    const parts = clean.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || '';
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  };

  const requestResizedExportVideo = async (
    targetRatio: ResizeExportAspectRatio,
    targetFit: FramingFitMode,
    targetHD: boolean
  ): Promise<string | null> => {
    const masterUrl = baseOutputVideoUrl || outputVideoUrl;
    if (!masterUrl) return null;
    const desiredKey = `${targetRatio}|${targetFit}|${targetHD}`;
    if (desiredKey === appliedExportKey && outputVideoUrl) {
      return outputVideoUrl;
    }
    const filename = extractDirectorVideoFilename(masterUrl);
    if (!filename) return masterUrl;

    setExportSizeError('');
    setIsExportingSize(true);
    try {
      // When opened inside TTAK Android APK, run Aspect Ratio / HD Resize directly on the phone CPU
      if (isAndroidOnDeviceRenderAvailable()) {
        const phoneRes = await runAndroidOnDeviceRender({
          videoUrl: masterUrl,
          aspectRatio: targetRatio,
          fitMode: targetFit,
          outputHD: targetHD,
          outputBaseName: `${filename.replace(/\.mp4$/i, '')}_${targetRatio.replace(':', 'x')}`
        });
        const dims =
          phoneRes.width && phoneRes.height
            ? { outW: phoneRes.width, outH: phoneRes.height }
            : null;
        setPreThumbOutputVideoUrl('');
        setOutputVideoUrl(phoneRes.outputVideoUrl);
        setAppliedExportKey(desiredKey);
        setAppliedExportDims(dims);
        persistCompletedDirectorSnapshot({
          outputVideoUrl: phoneRes.outputVideoUrl,
          preThumbOutputVideoUrl: '',
          exportAspectRatio: targetRatio,
          exportFitMode: targetFit,
          exportOutputHD: targetHD,
          appliedExportKey: desiredKey,
          appliedExportDims: dims,
          activeResizeJob: null
        });
        setIsExportingSize(false);
        return phoneRes.outputVideoUrl;
      }

      const resp = await fetch('/api/original-recap/export-size', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getClientAuthHeaders()
        },
        body: JSON.stringify({
          filename,
          aspectRatio: targetRatio,
          fitMode: targetFit,
          outputHD: targetHD,
          asyncMode: true
        })
      });
      const data = await parseJsonResponseSafe<{
        ok?: boolean;
        async?: boolean;
        resizeJobId?: string;
        status?: 'running' | 'completed' | 'failed';
        outputVideoUrl?: string;
        outW?: number;
        outH?: number;
        error?: string;
      }>(resp);

      if (!resp.ok || !data?.ok) {
        throw new Error(data?.error || 'Failed to resize video.');
      }

      // Non-blocking async resize job: save resizeJobId so even a page reload resumes cleanly!
      if (data.async && data.resizeJobId) {
        persistCompletedDirectorSnapshot({
          activeResizeJob: {
            resizeJobId: data.resizeJobId,
            aspectRatio: targetRatio,
            fitMode: targetFit,
            outputHD: targetHD,
            startedAt: Date.now()
          }
        });
        return await pollResizeExportJob(data.resizeJobId, targetRatio, targetFit, targetHD);
      }

      if (!data.outputVideoUrl) {
        throw new Error(data.error || 'Failed to resize video.');
      }

      const dims = data.outW && data.outH ? { outW: data.outW, outH: data.outH } : null;
      setPreThumbOutputVideoUrl('');
      setOutputVideoUrl(data.outputVideoUrl);
      setAppliedExportKey(desiredKey);
      setAppliedExportDims(dims);
      persistCompletedDirectorSnapshot({
        outputVideoUrl: data.outputVideoUrl,
        preThumbOutputVideoUrl: '',
        exportAspectRatio: targetRatio,
        exportFitMode: targetFit,
        exportOutputHD: targetHD,
        appliedExportKey: desiredKey,
        appliedExportDims: dims,
        activeResizeJob: null
      });
      setIsExportingSize(false);
      return data.outputVideoUrl;
    } catch (err) {
      setExportSizeError(
        err instanceof Error
          ? err.message
          : uiLang === 'my'
            ? 'ဗီဒီယို Size ပြောင်းရာတွင် အမှားဖြစ်သွားပါသည်။'
            : 'Failed to change video size.'
      );
      setIsExportingSize(false);
      return null;
    }
  };

  const handleApplyExportSize = async () => {
    if (isExportingSize || isDownloadingMp4) return;
    playUiSound('tap');
    await requestResizedExportVideo(exportAspectRatio, exportFitMode, exportOutputHD);
  };

  const handleDownloadMp4 = async () => {
    if (!outputVideoUrl || isDownloadingMp4 || isExportingSize) return;
    playUiSound('tap');
    setMp4DownloadError('');
    const desiredKey = `${exportAspectRatio}|${exportFitMode}|${exportOutputHD}`;
    let downloadUrl = outputVideoUrl;
    if (desiredKey !== appliedExportKey) {
      const convertedUrl = await requestResizedExportVideo(
        exportAspectRatio,
        exportFitMode,
        exportOutputHD
      );
      if (!convertedUrl) return;
      downloadUrl = convertedUrl;
    }

    setIsDownloadingMp4(true);
    setMp4DownloadPct(5);
    try {
      const sizeSuffix =
        exportAspectRatio !== 'original'
          ? `_${exportAspectRatio.replace(':', 'x')}${exportOutputHD ? '_1080p' : ''}`
          : exportOutputHD
            ? '_1080p'
            : '';
      const ok = await downloadVerifiedMp4File({
        videoUrl: downloadUrl,
        rawTitle: `${result?.title || selectedVideoFile?.name || 'pro_director_recap'}${sizeSuffix}`,
        fallbackFilename: `pro_director_recap${sizeSuffix}`,
        onProgress: (pct) => setMp4DownloadPct(pct)
      });
      if (!ok) {
        setMp4DownloadError(
          uiLang === 'my'
            ? 'MP4 ဖိုင်ဒေါင်းလုဒ်မအောင်မြင်ပါ။ ထပ်မံကြိုးစားကြည့်ပါ။'
            : 'Unable to download verified MP4 file. Please try again.'
        );
      }
    } catch (err) {
      setMp4DownloadError(
        err instanceof Error ? err.message : 'MP4 download failed.'
      );
    } finally {
      setIsDownloadingMp4(false);
    }
  };

  const handleDownloadSrt = () => {
    if (!result || result.subtitleTimeline.length === 0) return;
    const srt = buildSubtitleSrtText(result.subtitleTimeline);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(result.title || 'pro_director_recap').slice(0, 40).replace(/[^\w\u1000-\u109F-]+/g, '_')}.srt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyScript = async () => {
    if (!result || result.sentences.length === 0) return;
    try {
      const fullText = result.sentences.map((s) => s.text).join('\n');
      await navigator.clipboard.writeText(fullText);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2000);
    } catch {}
  };

  // Option lists for sleek dark dropdown menus
  const categoryOptions: DarkSelectOption[] = CATEGORIES.map((c) => ({ value: c, label: c }));
  const languageOptions: DarkSelectOption[] = TARGET_LANGUAGES.map((l) => ({
    value: l.label,
    label: l.label
  }));
  const scriptStyleOptions: DarkSelectOption[] = SCRIPT_STYLES.map((s) => ({ value: s, label: s }));
  const modelOptions: DarkSelectOption[] = ORIGINAL_RECAP_AI_MODEL_OPTIONS.map((m) => ({
    value: m.id,
    label: m.label
  }));
  const freeDirectorVoiceCount = PRO_DIRECTOR_VOICE_OPTIONS.filter((v) => v.tier === 'free').length;
  const proDirectorVoiceCount = PRO_DIRECTOR_VOICE_OPTIONS.length - freeDirectorVoiceCount;
  const voiceOptions: DarkSelectOption[] = PRO_DIRECTOR_VOICE_OPTIONS.map((v) => {
    const locked = effectiveIsFreeTier && v.tier !== 'free';
    return {
      value: v.id,
      label: uiLang === 'my' ? v.nameMy : v.nameEn,
      sublabel: locked
        ? uiLang === 'my'
          ? 'Paid Mode တွင်သာ'
          : 'Paid Mode only'
        : v.tier === 'free'
          ? `${v.tone} · API Key မလို`
          : v.tone,
      orbGradient: v.orbGradient,
      badge: locked ? '🔒 Paid' : v.tier === 'free' ? 'Free · No Key' : 'Studio',
      disabled: locked
    };
  });

  const stageProgressPercent = computeFlowProgressPercent(stages);
  const completedStagesCount = stages.filter((s) => s.status === 'completed').length;
  const activeStage = stages.find((s) => s.status === 'running');
  const failedStage = stages.find((s) => s.status === 'error');
  const isUploadingPhase = isRunning && !activeStage && Boolean(uploadProgressText);

  const progressPercent = isUploadingPhase
    ? Math.max(1, Math.min(9, Math.round((uploadPercent / 100) * 9)))
    : stageProgressPercent;

  const isCompletedView = Boolean(result && result.success);

  // Hide the progress card completely until a recap run starts or errors, and swap cleanly to the single top completed stage when finished
  const showProgressCard =
    !isCompletedView &&
    (isRunning ||
      Boolean(runtimeError) ||
      stages.some((s) => s.status !== 'pending'));

  const getShortStageLabel = (key: string, fallback: string) => {
    const entry = SHORT_FLOW_STAGE_LABELS[key];
    if (!entry) return fallback;
    return uiLang === 'my' ? entry.my : entry.en;
  };

  const currentHeadingLabel = isRunning
    ? isPaused
      ? uiLang === 'my'
        ? 'ခေတ္တရပ်နားထားသည် (Paused)'
        : 'Paused'
      : activeStage
        ? activeStage.detail || getShortStageLabel(activeStage.key, activeStage.label)
        : uploadProgressText || (uiLang === 'my' ? 'ပြင်ဆင်နေသည်...' : 'Preparing...')
    : failedStage
      ? getShortStageLabel(failedStage.key, failedStage.label)
      : progressPercent === 100
        ? uiLang === 'my'
          ? 'ဗီဒီယို ထုတ်လုပ်ပြီးပါပြီ'
          : 'Video ready'
        : uiLang === 'my'
          ? 'လုပ်ဆောင်နေသည်...'
          : 'Processing...';

  const activeFontMeta = resolveSubtitleFontMeta(
    subtitleFontStyle,
    activeSubtitleLangCode,
    liveSampleCaptionText
  );
  const activeEffectCount = [
    aspectRatio !== 'original',
    outputHD,
    zoomEffect,
    mirrorEffect,
    cropEffect,
    grainEffect,
    colorShiftEnabled,
    blurWatermark,
    watermarkText.enabled && watermarkText.text.trim().length > 0,
    brandLogo.enabled && Boolean(brandLogo.dataUrl),
    timedBlurs.length > 0,
    timedTexts.length > 0
  ].filter(Boolean).length;

  return (
    <div
      data-testid="original-recap-auto-flow-workspace"
      className="h-full w-full overflow-x-hidden overflow-y-auto bg-[#F7F6F2] dark:bg-[#090C10] text-stone-900 dark:text-slate-100"
    >
      <div className="mx-auto max-w-[1360px] px-4 py-4 sm:px-6 lg:px-8">
        {/* Clean Minimal Studio Header */}
        <div className="mb-4 flex flex-col gap-3 border-b border-stone-200/80 dark:border-slate-800/80 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/25">
              <Layers className="size-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold tracking-tight text-stone-900 dark:text-white">
                Pro Director Flow
              </h2>
              <p className="text-xs text-stone-500 dark:text-slate-400">
                {effectiveIsFreeTier
                  ? uiLang === 'my'
                    ? `Free Mode (${effectiveFreeRemaining}/${effectiveFreeLimit} ကျန် · Max 2:30m) · Paid ဖန်ရှင်များ Lock ချထားသည်`
                    : `Free Mode (${effectiveFreeRemaining}/${effectiveFreeLimit} left today · Max 2:30m) · Paid features locked`
                  : uiLang === 'my'
                    ? 'AI ဒါရိုက်တာ အော်တိုစနစ် · Pro Mode · Live Edit နှင့် အမြန်တင်စနစ်'
                    : 'AI Director Auto Pipeline · Pro Mode · Live Edit & Fast Upload'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {effectiveIsFreeTier && onNavigateToWallet && (
              <button
                type="button"
                data-testid="director-upgrade-btn"
                onClick={() => {
                  playUiSound('tap');
                  onNavigateToWallet();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-2 text-xs font-bold text-amber-700 dark:text-amber-300 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="size-3.5" />
                <span>{uiLang === 'my' ? 'Paid ဖွင့်မည်' : 'Upgrade'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRunDirectorFlow}
              disabled={isRunning}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-[0.99] px-4 py-2.5 text-xs font-extrabold text-slate-950 transition-all cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {isRunning ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Play className="size-3.5 fill-slate-950" />
              )}
              <span>
                {isRunning
                  ? `${progressPercent}%`
                  : uiLang === 'my'
                    ? 'စတင်ထုတ်လုပ်မည်'
                    : 'Start Pro Director'}
              </span>
            </button>
          </div>
        </div>

        {/* Main 2-Column Studio Workspace: Live CanvasVideoEditor (Left 7 cols) & 3-Tab Studio Controls (Right 5 cols) */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          {/* STAGE COLUMN (7 cols on desktop, top on mobile): Single Active Video Stage (Completed Recap OR Live Editor OR Upload) */}
          <section
            ref={topStageRef}
            aria-label="Live Video Stage"
            className="lg:col-span-7 min-w-0 space-y-4"
          >
            {/* Hidden Video File Input */}
            <input
              ref={videoInputRef}
              id="orig-recap-video-input"
              type="file"
              accept="video/*"
              onChange={handleVideoFileChange}
              className="sr-only"
            />

            {isCompletedView && result ? (
              <div
                data-testid="director-completed-result-card"
                className="rounded-2xl border border-teal-500/35 bg-white dark:bg-[#0D1117] p-4 space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold text-teal-600 dark:text-teal-400">
                      {uiLang === 'my' ? 'ထုတ်လုပ်မှု ပြီးဆုံးပါပြီ' : 'Render Complete'}
                    </p>
                    <h3 className="truncate text-sm font-extrabold text-stone-900 dark:text-white">
                      {result.title || 'Pro Director Recap'}
                    </h3>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-xs font-bold tabular-nums text-teal-600 dark:text-teal-400">
                      100%
                    </span>
                    <button
                      type="button"
                      data-testid="director-edit-again-btn"
                      onClick={handleResetProgressView}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] px-2.5 py-1 text-[11px] font-semibold text-stone-700 dark:text-slate-200 hover:border-amber-500/60 cursor-pointer"
                    >
                      <RotateCcw className="size-3" />
                      <span>{uiLang === 'my' ? 'ပြန်တည်းဖြတ်မည်' : 'Edit Again'}</span>
                    </button>
                  </div>
                </div>

                {outputVideoUrl && (
                  <div className="flex items-center justify-center overflow-hidden rounded-xl border border-stone-200 dark:border-slate-800 bg-black">
                    <video
                      data-testid="director-completed-video"
                      src={outputVideoUrl}
                      controls
                      playsInline
                      className="max-h-[480px] w-full object-contain"
                    />
                  </div>
                )}

                {outputVideoUrl && (
                  <div
                    data-testid="director-post-export-size-panel"
                    className="space-y-2.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-stone-700 dark:text-slate-200">
                        {uiLang === 'my'
                          ? 'Video Size စိတ်ကြိုက်ပြောင်းပြီး Save ရန်'
                          : 'Change Video Size Before Download'}
                      </span>
                      {appliedExportDims?.outW && appliedExportDims?.outH && (
                        <span className="rounded-md bg-teal-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-teal-700 dark:text-teal-300">
                          {appliedExportDims.outW}×{appliedExportDims.outH}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                      {POST_EXPORT_ASPECT_RATIO_OPTIONS.map((opt) => {
                        const active = exportAspectRatio === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`director-export-ratio-${opt.id}`}
                            disabled={isExportingSize || isDownloadingMp4}
                            onClick={() => {
                              playUiSound('select');
                              setExportAspectRatio(opt.id);
                            }}
                            className={`min-h-[34px] rounded-lg border px-2 py-1 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                              active
                                ? 'border-amber-500 bg-amber-500 text-slate-950'
                                : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-700 dark:text-slate-200 hover:border-amber-500/60'
                            }`}
                          >
                            {opt.id === 'original'
                              ? uiLang === 'my'
                                ? 'မူရင်း'
                                : 'Original'
                              : opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {exportAspectRatio !== 'original' && (
                          <div className="inline-flex rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] p-0.5">
                            {(
                              [
                                { id: 'pad', label: uiLang === 'my' ? 'Blur ဘောင်' : 'Blur Pad' },
                                { id: 'crop', label: uiLang === 'my' ? 'အပြည့်ဖြတ်' : 'Crop Fill' }
                              ] as { id: FramingFitMode; label: string }[]
                            ).map((fm) => (
                              <button
                                key={fm.id}
                                type="button"
                                disabled={isExportingSize || isDownloadingMp4}
                                onClick={() => {
                                  playUiSound('select');
                                  setExportFitMode(fm.id);
                                }}
                                className={`rounded-md px-2.5 py-1 text-[10px] font-bold transition-colors cursor-pointer ${
                                  exportFitMode === fm.id
                                    ? 'bg-amber-500 text-slate-950'
                                    : 'text-stone-600 dark:text-slate-300'
                                }`}
                              >
                                {fm.label}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="inline-flex rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] p-0.5">
                          {(
                            [
                              { hd: false, label: '720p' },
                              { hd: true, label: '1080p HD' }
                            ] as const
                          ).map((q) => {
                            const lockedHd = effectiveIsFreeTier && q.hd;
                            return (
                              <button
                                key={q.label}
                                type="button"
                                disabled={isExportingSize || isDownloadingMp4 || lockedHd}
                                title={lockedHd ? (uiLang === 'my' ? 'Paid Mode တွင်သာ' : 'Paid Mode only') : undefined}
                                onClick={() => {
                                  if (lockedHd) return;
                                  playUiSound('select');
                                  setExportOutputHD(q.hd);
                                }}
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[10px] font-bold transition-colors ${
                                  lockedHd
                                    ? 'opacity-50 cursor-not-allowed text-stone-400 dark:text-slate-500'
                                    : exportOutputHD === q.hd
                                      ? 'cursor-pointer bg-teal-500 text-slate-950'
                                      : 'cursor-pointer text-stone-600 dark:text-slate-300'
                                }`}
                              >
                                {lockedHd && <Lock className="size-2.5" />}
                                <span>{q.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <button
                        type="button"
                        data-testid="director-apply-export-size-btn"
                        disabled={
                          isExportingSize ||
                          isDownloadingMp4 ||
                          `${exportAspectRatio}|${exportFitMode}|${exportOutputHD}` === appliedExportKey
                        }
                        onClick={handleApplyExportSize}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-amber-500/70 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-1 text-[11px] font-bold text-amber-800 dark:text-amber-200 transition-colors cursor-pointer disabled:opacity-45"
                      >
                        {isExportingSize ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Check className="size-3" />
                        )}
                        <span>
                          {isExportingSize
                            ? uiLang === 'my'
                              ? 'Size ပြောင်းနေသည်...'
                              : 'Converting...'
                            : `${exportAspectRatio}|${exportFitMode}|${exportOutputHD}` === appliedExportKey
                              ? uiLang === 'my'
                                ? 'အသင့်ဖြစ်ပါပြီ'
                                : 'Ready'
                              : uiLang === 'my'
                                ? 'Size ပြောင်းမည်'
                                : 'Apply Size'}
                        </span>
                      </button>
                    </div>

                    {exportSizeError && (
                      <p className="text-[11px] text-red-600 dark:text-red-400">{exportSizeError}</p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {outputVideoUrl && (
                    <button
                      type="button"
                      data-testid="director-download-mp4-btn"
                      onClick={handleDownloadMp4}
                      disabled={isDownloadingMp4 || isExportingSize}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-4 py-2 text-xs font-extrabold text-slate-950 transition-colors cursor-pointer disabled:opacity-70"
                    >
                      {isDownloadingMp4 || isExportingSize ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Download className="size-3.5" />
                      )}
                      <span>
                        {isExportingSize
                          ? uiLang === 'my'
                            ? 'Size ပြောင်းနေသည်...'
                            : 'Converting Size...'
                          : isDownloadingMp4
                            ? uiLang === 'my'
                              ? `MP4 Save နေသည်... ${mp4DownloadPct}%`
                              : `Saving MP4... ${mp4DownloadPct}%`
                            : uiLang === 'my'
                              ? `ဗီဒီယို Save မည် (${exportAspectRatio === 'original' ? 'MP4' : exportAspectRatio})`
                              : `Download MP4${exportAspectRatio !== 'original' ? ` (${exportAspectRatio})` : ''}`}
                      </span>
                    </button>
                  )}
                  {Array.isArray(result.subtitleTimeline) && result.subtitleTimeline.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadSrt}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] px-3.5 py-2 text-xs font-semibold text-stone-800 dark:text-slate-100 hover:border-amber-500/70 cursor-pointer"
                    >
                      <Subtitles className="size-3.5 text-amber-500" />
                      <span>Export .SRT</span>
                    </button>
                  )}
                  {Array.isArray(result.sentences) && result.sentences.length > 0 && (
                    <button
                      type="button"
                      onClick={handleCopyScript}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] px-3.5 py-2 text-xs font-semibold text-stone-800 dark:text-slate-100 hover:border-amber-500/70 cursor-pointer"
                    >
                      {copiedScript ? (
                        <Check className="size-3.5 text-teal-500" />
                      ) : (
                        <Copy className="size-3.5 text-stone-400" />
                      )}
                      <span>
                        {copiedScript
                          ? uiLang === 'my'
                            ? 'ကူးယူပြီးပါပြီ'
                            : 'Copied'
                          : uiLang === 'my'
                            ? 'ဇာတ်ညွှန်း Copy ကူးမည်'
                            : 'Copy Script'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="director-continue-next-part-btn"
                    disabled={effectiveIsFreeTier}
                    onClick={handleContinueNextPartFromResult}
                    className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                      effectiveIsFreeTier
                        ? 'border-stone-200 dark:border-slate-700 bg-stone-100 dark:bg-slate-800/50 text-stone-400 dark:text-slate-500 opacity-60 cursor-not-allowed'
                        : 'border-teal-500/50 bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-300 cursor-pointer'
                    }`}
                  >
                    {effectiveIsFreeTier ? <Lock className="size-3.5" /> : <ArrowRight className="size-3.5" />}
                    <span>
                      {uiLang === 'my'
                        ? `Part ${(seriesContinuity ? seriesContinuity.partNumber : 1) + 1} ဆက်လုပ်မည်`
                        : `Continue Part ${(seriesContinuity ? seriesContinuity.partNumber : 1) + 1}`}
                      {effectiveIsFreeTier ? ' (Paid)' : ''}
                    </span>
                  </button>
                  {isAndroidOnDeviceRenderAvailable() && (
                    <button
                      type="button"
                      onClick={() => openAndroidPhoneCpuStudio('merge')}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-300 transition-colors cursor-pointer"
                    >
                      <Cpu className="size-3.5" />
                      <span>
                        {uiLang === 'my'
                          ? 'ဖုန်း CPU ဖြင့် Part များပေါင်းမည်'
                          : 'Merge Parts on Phone CPU'}
                      </span>
                    </button>
                  )}
                </div>

                {mp4DownloadError && (
                  <p className="text-xs text-red-600 dark:text-red-400">{mp4DownloadError}</p>
                )}

                {(outputVideoUrl || baseOutputVideoUrl) && (
                  <PostRecapThumbnailCoverPanel
                    uiLang={uiLang}
                    baseVideoUrl={preThumbOutputVideoUrl || outputVideoUrl || baseOutputVideoUrl}
                    videoAspectRatio={exportAspectRatio === 'original' ? aspectRatio : exportAspectRatio}
                    scriptText={
                      (Array.isArray(result.sentences)
                        ? result.sentences
                            .map((s) => (typeof s === 'string' ? s : s?.text || ''))
                            .filter(Boolean)
                            .join(' ')
                        : '') ||
                      result.masterSummary ||
                      ''
                    }
                    cues={
                      Array.isArray(result.subtitleTimeline)
                        ? result.subtitleTimeline.map((c) => ({ text: c?.text || '' }))
                        : []
                    }
                    initialTitle={result.title || ''}
                    initialPartNumber={seriesContinuity ? seriesContinuity.partNumber : 1}
                    targetLanguage={targetLanguage}
                    videoDurationSec={
                      Array.isArray(result.subtitleTimeline) && result.subtitleTimeline.length > 0
                        ? result.subtitleTimeline[result.subtitleTimeline.length - 1]?.endSec || 30
                        : 30
                    }
                    isFreeMode={effectiveIsFreeTier}
                    modeTag="pro_director"
                    variant="inline"
                    onMergedVideoReady={(mergedUrl, meta) => {
                      const savedPreThumb = preThumbOutputVideoUrl || outputVideoUrl;
                      if (!preThumbOutputVideoUrl && outputVideoUrl) {
                        setPreThumbOutputVideoUrl(outputVideoUrl);
                      }
                      setOutputVideoUrl(mergedUrl);
                      const nextDims =
                        meta?.width && meta?.height
                          ? { outW: meta.width, outH: meta.height }
                          : appliedExportDims;
                      if (meta?.width && meta?.height) {
                        setAppliedExportDims({ outW: meta.width, outH: meta.height });
                      }
                      persistCompletedDirectorSnapshot({
                        outputVideoUrl: mergedUrl,
                        preThumbOutputVideoUrl: savedPreThumb,
                        appliedExportDims:
                          nextDims?.outW && nextDims?.outH
                            ? { outW: nextDims.outW, outH: nextDims.outH }
                            : null
                      });
                    }}
                    onRevertToBaseVideo={() => {
                      if (preThumbOutputVideoUrl) {
                        const revertedUrl = preThumbOutputVideoUrl;
                        setOutputVideoUrl(revertedUrl);
                        setPreThumbOutputVideoUrl('');
                        persistCompletedDirectorSnapshot({
                          outputVideoUrl: revertedUrl,
                          preThumbOutputVideoUrl: ''
                        });
                      }
                    }}
                  />
                )}
              </div>
            ) : videoPreviewUrl ? (
              <div
                data-testid="director-live-editor-stage"
                className="space-y-2.5"
              >
                {/* Compact Loaded Video Header Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200/90 dark:border-slate-800/80 bg-white dark:bg-[#0D1117] px-3.5 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Film className="size-3.5 shrink-0 text-amber-500" />
                    <span className="truncate text-xs font-bold text-stone-800 dark:text-slate-100">
                      {selectedVideoFile?.name || 'Source Video'}
                    </span>
                    {selectedVideoFile && (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-teal-600 dark:text-teal-400">
                        {formatBytesReadable(selectedVideoFile.size)}
                        {sourceDurationHintSec > 0 ? ` · ${formatDurationMinSec(sourceDurationHintSec)}` : ''}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => videoInputRef.current?.click()}
                    disabled={isRunning}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] px-2.5 py-1 text-[11px] font-semibold text-stone-700 dark:text-slate-200 hover:border-amber-500/60 cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="size-3 text-amber-500" />
                    <span>{uiLang === 'my' ? 'ဗီဒီယိုပြောင်းရန်' : 'Change Video'}</span>
                  </button>
                </div>

                {/* Real Interactive CanvasVideoEditor — Ratio, Crop/Pad, Color Shift, Mirror, Zoom, Grain, Blur, Subtitles ALL preview LIVE! */}
                <CanvasVideoEditor
                  videoFileUrl={videoPreviewUrl}
                  demoScene="cyberpunk"
                  videoDuration={Math.max(1, Math.round(sourceDurationHintSec || 15))}
                  onDurationLoaded={(dur) => applyDetectedVideoDuration(dur, fileSelectionIdRef.current)}
                  aspectRatio={aspectRatio}
                  blurEnabled={blurWatermark}
                  blurStyle="frosted"
                  blurRegions={liveBlurRegions}
                  onChangeBlurRegions={handleCanvasBlurRegionsChange}
                  onEnableBlur={() => setBlurWatermark(true)}
                  subtitleConfig={liveSubtitleConfig}
                  onChangeSubtitleConfig={handleCanvasSubtitleConfigChange}
                  effects={liveEffects}
                  editConfig={liveEditConfig}
                  onChangeEditConfig={handlePanelEditConfigChange}
                  cues={livePreviewCues}
                  targetLanguage={activeLangCode}
                  hasMuxedAudio={true}
                  isOverlayEditMode={isOverlayEditMode}
                  onToggleOverlayEditMode={setIsOverlayEditMode}
                  onRemoveVideo={handleRemoveSelectedVideo}
                  onCurrentTimeChange={setPreviewCurrentTimeSec}
                  externalSeekRequest={externalSeekRequest}
                  isRendering={isRunning}
                  renderProgress={progressPercent}
                  renderMessage={currentHeadingLabel}
                />
              </div>
            ) : (
              /* Clean Upload Dropzone Card before a video is chosen */
              <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/80 bg-white dark:bg-[#0D1117] p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-xs font-bold text-stone-700 dark:text-slate-200">
                    <Film className="size-4 text-amber-500" />
                    <span>{uiLang === 'my' ? '၁။ ဗီဒီယိုဖိုင် ရွေးချယ်တင်သွင်းရန်' : '1. Upload Source Video'}</span>
                  </h3>
                  <span className="font-mono text-[10px] font-semibold text-stone-400 dark:text-slate-500">
                    MP4 · MOV · WEBM · MKV
                  </span>
                </div>

                <button
                  type="button"
                  data-testid="director-upload-dropzone"
                  onClick={() => videoInputRef.current?.click()}
                  disabled={isRunning}
                  className="group flex min-h-[220px] w-full flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed border-stone-300 dark:border-slate-700 bg-stone-50/70 dark:bg-[#111722] px-6 py-8 text-center hover:border-amber-500/80 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <div className="flex size-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500 transition-transform group-hover:scale-105">
                    <Upload className="size-6" />
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-stone-900 dark:text-white">
                      {uiLang === 'my'
                        ? 'ဗီဒီယိုဖိုင် ရွေးချယ်ပါ (တင်ပြီးတာနဲ့ Live Edit ကြည့်နိုင်သည်)'
                        : 'Select Source Video (Instant Live Edit Preview)'}
                    </p>
                    <p className="mt-1 text-xs text-stone-500 dark:text-slate-400">
                      {uiLang === 'my'
                        ? 'ဗီဒီယိုဖိုင် 2GB အထိ Error မတက်ဘဲ ချောမွေ့မြန်ဆန်စွာ တင်နိုင်ပါသည်'
                        : 'Fast, resilient upload up to 2GB with automatic chunk retry'}
                    </p>
                  </div>
                </button>
              </div>
            )}
          </section>

          {/* CONTROLS COLUMN (5 cols on desktop, below video on mobile): Always keeps Part-by-Part Recap visible even after completion */}
          <section aria-label="Pro Director Studio Controls" className="lg:col-span-5 min-w-0 space-y-4">
            {result && !isRunning && !showSetupAfterResult ? (
              <div className="space-y-3">
                {/* Always-visible Part-by-Part Recap Continuity Card so Part 1 -> Part 2 never disappears after completion or reload */}
                <div
                  data-testid="director-completed-series-continuity-card"
                  className="rounded-2xl border border-teal-500/35 bg-white dark:bg-[#0D1117] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <Link2 className="size-4 shrink-0 text-teal-600 dark:text-teal-400" />
                        <h3 className="text-xs font-extrabold text-stone-900 dark:text-white">
                          {uiLang === 'my'
                            ? 'အပိုင်းဆက် Recap လုပ်ရန် (Part 1 → Part 2)'
                            : 'Part-by-Part Recap Continuity (Part 1 → Part 2)'}
                        </h3>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-stone-500 dark:text-slate-400">
                        {uiLang === 'my'
                          ? `လက်ရှိပြီးဆုံးထားသော Part ${seriesContinuity ? seriesContinuity.partNumber : 1} ၏ စကားပြောဟန်နှင့် ဇာတ်ကောင်အမည်အတိုင်း Part ${(seriesContinuity ? seriesContinuity.partNumber : 1) + 1} ဗီဒီယိုကို တိုက်ရိုက်ဆက်လုပ်နိုင်ပါသည်။`
                          : `Continue directly into Part ${(seriesContinuity ? seriesContinuity.partNumber : 1) + 1} with the exact same narrator phrasing and character names from Part ${seriesContinuity ? seriesContinuity.partNumber : 1}.`}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="director-side-continue-next-part-btn"
                      disabled={effectiveIsFreeTier}
                      onClick={handleContinueNextPartFromResult}
                      className={`inline-flex flex-1 min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-colors ${
                        effectiveIsFreeTier
                          ? 'bg-stone-200 dark:bg-slate-800 text-stone-400 dark:text-slate-500 opacity-60 cursor-not-allowed'
                          : 'bg-teal-600 hover:bg-teal-500 text-white cursor-pointer'
                      }`}
                    >
                      {effectiveIsFreeTier ? <Lock className="size-3.5" /> : <ArrowRight className="size-3.5" />}
                      <span>
                        {uiLang === 'my'
                          ? `Part ${(seriesContinuity ? seriesContinuity.partNumber : 1) + 1} ဗီဒီယို ဆက်လုပ်မည်`
                          : `Start Part ${(seriesContinuity ? seriesContinuity.partNumber : 1) + 1} Video`}
                        {effectiveIsFreeTier ? ' (Paid)' : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        playUiSound('select');
                        setShowSetupAfterResult(true);
                        setActiveSettingsTab('story');
                      }}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] px-3 py-2 text-[11px] font-bold text-stone-700 dark:text-slate-200 hover:border-amber-500/70 transition-colors cursor-pointer"
                    >
                      <span>{uiLang === 'my' ? 'Part ချိန်ညှိမည်' : 'Part Settings'}</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/80 bg-white dark:bg-[#0D1117] p-4">
                  <button
                    type="button"
                    data-testid="director-expand-setup-after-result-btn"
                    onClick={() => {
                      playUiSound('select');
                      setShowSetupAfterResult(true);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] px-3.5 py-2.5 text-left text-xs font-bold text-stone-800 dark:text-slate-100 hover:border-amber-500/70 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Sliders className="size-4 text-amber-500 shrink-0" />
                      <span>
                        {uiLang === 'my'
                          ? 'Recap အသစ်အတွက် ချိန်ညှိမှုများ ဖွင့်မည် (ဇာတ်ညွှန်း · Filter · စာတန်းထိုး)'
                          : 'Open Setup Settings for Next Recap (Story · Filters · Subtitles)'}
                      </span>
                    </span>
                    <ChevronDown className="size-4 text-stone-400 shrink-0" />
                  </button>
                </div>
              </div>
            ) : (
            <>
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/80 bg-white dark:bg-[#0D1117] p-4 space-y-4">
              {result && !isRunning && (
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setShowSetupAfterResult(false);
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#111722] px-3 py-1.5 text-[11px] font-semibold text-stone-600 dark:text-slate-300 hover:border-amber-500/60 cursor-pointer"
                >
                  <span>{uiLang === 'my' ? 'ချိန်ညှိမှုများ ပြန်ပိတ်မည်' : 'Hide Setup Settings'}</span>
                  <ChevronDown className="size-3.5 rotate-180 text-stone-400" />
                </button>
              )}
              {/* Segmented Tab Bar */}
              <div
                role="tablist"
                aria-label="Studio Settings Sections"
                className="grid grid-cols-3 gap-1 rounded-xl bg-stone-100 dark:bg-[#111722] p-1 border border-stone-200/70 dark:border-slate-800"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="director-tab-story"
                  aria-selected={activeSettingsTab === 'story'}
                  onClick={() => {
                    playUiSound('select');
                    setActiveSettingsTab('story');
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    activeSettingsTab === 'story'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  <Sliders className="size-3.5 shrink-0" />
                  <span className="truncate">{uiLang === 'my' ? 'ဇာတ်ညွှန်း' : 'Story'}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="director-tab-editing"
                  aria-selected={activeSettingsTab === 'editing'}
                  onClick={() => {
                    playUiSound('select');
                    setActiveSettingsTab('editing');
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    activeSettingsTab === 'editing'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  <Wand2 className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {uiLang === 'my' ? 'တည်းဖြတ်' : 'Edit'}
                    {activeEffectCount > 0 ? ` (${activeEffectCount})` : ''}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="director-tab-subtitles"
                  aria-selected={activeSettingsTab === 'subtitles'}
                  onClick={() => {
                    playUiSound('select');
                    setActiveSettingsTab('subtitles');
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    activeSettingsTab === 'subtitles'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  <TypeIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{uiLang === 'my' ? 'စာတန်းထိုး' : 'Subtitles'}</span>
                </button>
              </div>

              {/* TAB 1: STORY & VOICE PARAMETERS (All sleek dark custom dropdowns — ZERO white select boxes) */}
              {activeSettingsTab === 'story' && (
                <div className="space-y-3.5" data-testid="director-panel-story">
                  {/* Series / Multi-Part Continuity Control (Part 1 -> Part 2 -> Part 3...) */}
                  <div
                    data-testid="director-series-continuity-box"
                    className="space-y-2.5 rounded-xl border border-stone-200/90 dark:border-slate-800 bg-stone-50/80 dark:bg-[#111722] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <Link2 className="size-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                          <span className="text-[11px] font-bold text-stone-800 dark:text-slate-100">
                            {uiLang === 'my'
                              ? 'အပိုင်းဆက် ချိတ်ဆက်မှု (Part 1 → Part 2)'
                              : 'Series Continuity (Part 1 → Part 2)'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10.5px] text-stone-500 dark:text-slate-400">
                          {seriesContinuity
                            ? uiLang === 'my'
                              ? `Part ${seriesContinuity.partNumber} အဆက် · Part ${seriesContinuity.partNumber - 1} စကားပြောဟန် + ဇာတ်ကောင်အမည် ချိတ်ဆက်ပြီး`
                              : `Part ${seriesContinuity.partNumber} · Locked to Part ${seriesContinuity.partNumber - 1} voice phrasing & character names`
                            : uiLang === 'my'
                              ? 'Part 1 (ဗီဒီယိုအသစ်) · Part 2 ဆက်လုပ်ချိန် စကားအသုံးအနှုန်း တစ်ထပ်တည်းတူစေမည်'
                              : 'Standalone / Part 1 · Carry exact narrator phrasing & names into Part 2+'}
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-1 rounded-lg border border-stone-200 dark:border-slate-700/80 bg-white dark:bg-[#0D111A] p-0.5 shrink-0">
                        <button
                          type="button"
                          data-testid="director-series-mode-part1"
                          disabled={isRunning}
                          onClick={handleResetSeriesToPart1}
                          className={`min-h-[30px] rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 ${
                            !seriesContinuity
                              ? 'bg-amber-500 text-slate-950 font-bold'
                              : 'text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                          }`}
                        >
                          {uiLang === 'my' ? 'Part 1 အသစ်' : 'Part 1'}
                        </button>
                        <button
                          type="button"
                          data-testid="director-series-mode-continue"
                          disabled={isRunning || effectiveIsFreeTier}
                          onClick={() => {
                            if (effectiveIsFreeTier || seriesContinuity) return;
                            if (lastCompletedContinuity) {
                              applySeriesContinuitySnapshot(lastCompletedContinuity, false);
                            } else {
                              playUiSound('select');
                              setSeriesContinuity({
                                partNumber: 2,
                                seriesTitle: '',
                                previousPartSummary: '',
                                characterGlossary: ''
                              });
                              setSeriesDetailsOpen(true);
                            }
                          }}
                          className={`inline-flex items-center gap-1 min-h-[30px] rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap transition-colors disabled:opacity-50 ${
                            effectiveIsFreeTier
                              ? 'cursor-not-allowed text-stone-400 dark:text-slate-500'
                              : seriesContinuity
                                ? 'cursor-pointer bg-teal-600 text-white font-bold'
                                : 'cursor-pointer text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                          }`}
                        >
                          {effectiveIsFreeTier && <Lock className="size-2.5" />}
                          <span>
                            {uiLang === 'my'
                              ? `Part ${seriesContinuity ? seriesContinuity.partNumber : lastCompletedContinuity ? lastCompletedContinuity.partNumber : 2} အဆက်`
                              : `Part ${seriesContinuity ? seriesContinuity.partNumber : lastCompletedContinuity ? lastCompletedContinuity.partNumber : 2}+`}
                          </span>
                        </button>
                      </div>
                    </div>

                    {!effectiveIsFreeTier && !seriesContinuity && lastCompletedContinuity && (
                      <button
                        type="button"
                        data-testid="director-restore-last-part-btn"
                        disabled={isRunning}
                        onClick={() => applySeriesContinuitySnapshot(lastCompletedContinuity, false)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border border-teal-500/35 bg-teal-500/5 hover:bg-teal-500/10 px-2.5 py-1.5 text-left text-[11px] font-medium text-teal-700 dark:text-teal-300 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <span className="truncate">
                          {uiLang === 'my'
                            ? `နောက်ဆုံးပြီးခဲ့တဲ့ "${lastCompletedContinuity.seriesTitle || 'Recap'}" (Part ${lastCompletedContinuity.partNumber - 1}) မှ Part ${lastCompletedContinuity.partNumber} ဆက်မည်`
                            : `Link with last completed "${lastCompletedContinuity.seriesTitle || 'Recap'}" (Part ${lastCompletedContinuity.partNumber - 1}) → Part ${lastCompletedContinuity.partNumber}`}
                        </span>
                        <ArrowRight className="size-3.5 shrink-0" />
                      </button>
                    )}

                    {seriesContinuity && (
                      <div className="space-y-2 border-t border-stone-200/80 dark:border-slate-800/90 pt-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-stone-600 dark:text-slate-300 whitespace-nowrap">
                              {uiLang === 'my' ? 'အပိုင်းနံပါတ်:' : 'Part #:'}
                            </span>
                            <div className="inline-flex items-center rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D111A]">
                              <button
                                type="button"
                                aria-label="Decrease part number"
                                disabled={isRunning || seriesContinuity.partNumber <= 2}
                                onClick={() =>
                                  setSeriesContinuity((prev) =>
                                    prev
                                      ? { ...prev, partNumber: Math.max(2, prev.partNumber - 1) }
                                      : prev
                                  )
                                }
                                className="px-2 py-1 text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white disabled:opacity-35 cursor-pointer"
                              >
                                <Minus className="size-3" />
                              </button>
                              <span
                                data-testid="director-series-part-number"
                                className="px-2 font-mono text-[11px] font-bold tabular-nums text-teal-700 dark:text-teal-300"
                              >
                                Part {seriesContinuity.partNumber}
                              </span>
                              <button
                                type="button"
                                aria-label="Increase part number"
                                disabled={isRunning || seriesContinuity.partNumber >= 99}
                                onClick={() =>
                                  setSeriesContinuity((prev) =>
                                    prev
                                      ? { ...prev, partNumber: Math.min(99, prev.partNumber + 1) }
                                      : prev
                                  )
                                }
                                className="px-2 py-1 text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white disabled:opacity-35 cursor-pointer"
                              >
                                <Plus className="size-3" />
                              </button>
                            </div>
                            {seriesContinuity.seriesTitle && (
                              <span className="truncate text-stone-500 dark:text-slate-400">
                                · {seriesContinuity.seriesTitle}
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => setSeriesDetailsOpen((v) => !v)}
                            className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
                          >
                            {seriesDetailsOpen
                              ? uiLang === 'my'
                                ? 'အသေးစိတ်ပိတ်မည်'
                                : 'Hide details'
                              : uiLang === 'my'
                                ? 'Part 1 မှတ်စုပြင်မည်'
                                : 'Edit Part 1 notes'}
                          </button>
                        </div>

                        {seriesContinuity.previousPartTailLines &&
                          seriesContinuity.previousPartTailLines.length > 0 && (
                            <p className="line-clamp-2 text-[10.5px] leading-relaxed text-stone-600 dark:text-slate-400">
                              <span className="font-semibold text-stone-700 dark:text-slate-300">
                                {uiLang === 'my'
                                  ? `Part ${seriesContinuity.partNumber - 1} နောက်ဆုံးစာကြောင်း: `
                                  : `Part ${seriesContinuity.partNumber - 1} ending: `}
                              </span>
                              “{seriesContinuity.previousPartTailLines[seriesContinuity.previousPartTailLines.length - 1]}”
                            </p>
                          )}

                        <div>
                          <label
                            htmlFor="orig-series-glossary-input"
                            className="mb-1 block text-[10.5px] font-semibold text-stone-600 dark:text-slate-300"
                          >
                            {uiLang === 'my'
                              ? 'ဇာတ်ကောင်အမည် / အခေါ်အဝေါ် Lock (Optional)'
                              : 'Character Names & Terms Lock (Optional)'}
                          </label>
                          <input
                            id="orig-series-glossary-input"
                            data-testid="director-series-glossary-input"
                            type="text"
                            disabled={isRunning}
                            value={seriesContinuity.characterGlossary || ''}
                            onChange={(e) =>
                              setSeriesContinuity((prev) =>
                                prev ? { ...prev, characterGlossary: e.target.value } : prev
                              )
                            }
                            placeholder={
                              uiLang === 'my'
                                ? 'ဥပမာ - လီမင် = မင်းသား၊ ဦးလေး = သူဌေး၊ မမ = အစ်မ'
                                : 'e.g., Li Ming = hero, Uncle Chen = boss'
                            }
                            className="min-h-[36px] w-full rounded-lg border border-stone-200 dark:border-slate-700/80 bg-white dark:bg-[#0D111A] px-2.5 py-1.5 text-xs text-stone-900 dark:text-slate-100 placeholder:text-stone-400 focus:border-teal-500 focus:outline-none"
                          />
                        </div>

                        {seriesDetailsOpen && (
                          <div className="space-y-2 pt-1">
                            <div>
                              <label
                                htmlFor="orig-series-title-input"
                                className="mb-1 block text-[10.5px] font-semibold text-stone-600 dark:text-slate-300"
                              >
                                {uiLang === 'my' ? 'ဇာတ်ကားအမည် (Series Title)' : 'Series Title'}
                              </label>
                              <input
                                id="orig-series-title-input"
                                type="text"
                                disabled={isRunning}
                                value={seriesContinuity.seriesTitle || ''}
                                onChange={(e) =>
                                  setSeriesContinuity((prev) =>
                                    prev ? { ...prev, seriesTitle: e.target.value } : prev
                                  )
                                }
                                placeholder={uiLang === 'my' ? 'ဇာတ်ကားခေါင်းစဉ်...' : 'Movie or series title...'}
                                className="min-h-[36px] w-full rounded-lg border border-stone-200 dark:border-slate-700/80 bg-white dark:bg-[#0D111A] px-2.5 py-1.5 text-xs text-stone-900 dark:text-slate-100 placeholder:text-stone-400 focus:border-teal-500 focus:outline-none"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor="orig-series-summary-input"
                                className="mb-1 block text-[10.5px] font-semibold text-stone-600 dark:text-slate-300"
                              >
                                {uiLang === 'my'
                                  ? `Part ${seriesContinuity.partNumber - 1} ဇာတ်ညွှန်း / အကျဉ်းချုပ် (ကိုယ်တိုင် Paste ထည့်နိုင်သည်)`
                                  : `Part ${seriesContinuity.partNumber - 1} Recap Summary / Script Excerpt`}
                              </label>
                              <textarea
                                id="orig-series-summary-input"
                                data-testid="director-series-summary-input"
                                rows={3}
                                disabled={isRunning}
                                value={seriesContinuity.previousPartSummary || ''}
                                onChange={(e) =>
                                  setSeriesContinuity((prev) =>
                                    prev ? { ...prev, previousPartSummary: e.target.value } : prev
                                  )
                                }
                                placeholder={
                                  uiLang === 'my'
                                    ? 'Part 1 မှာ ဘယ်လိုပြီးသွားလဲ သို့မဟုတ် Part 1 ဇာတ်ညွှန်းစာသားအချို့ ထည့်ထားနိုင်ပါသည်...'
                                    : 'Paste Part 1 ending summary or sample lines so Part 2 matches the exact phrasing...'
                                }
                                className="w-full rounded-lg border border-stone-200 dark:border-slate-700/80 bg-white dark:bg-[#0D111A] px-2.5 py-2 text-xs text-stone-900 dark:text-slate-100 placeholder:text-stone-400 focus:border-teal-500 focus:outline-none"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Quick 1-Tap Story Combos (Category + Script Style + Tone) */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                        {uiLang === 'my'
                          ? '၁ ချက်နှိပ် Story Combo ရွေးရန်'
                          : 'Quick Story Combos (1-Tap)'}
                      </span>
                      <span className="text-[10px] text-amber-600 dark:text-amber-400">
                        Category · Style · Tone
                      </span>
                    </div>
                    <div
                      data-testid="director-story-combo-grid"
                      className="grid grid-cols-2 gap-1.5"
                    >
                      {STORY_COMBO_PRESETS.map((combo) => {
                        const active =
                          category === combo.category &&
                          scriptStyle === combo.scriptStyle &&
                          narrationTone === combo.narrationTone;
                        return (
                          <button
                            key={combo.id}
                            type="button"
                            data-testid={`director-combo-${combo.id}`}
                            disabled={isRunning}
                            onClick={() => {
                              playUiSound('select');
                              setCategory(combo.category);
                              setScriptStyle(combo.scriptStyle);
                              setNarrationTone(combo.narrationTone);
                            }}
                            className={`flex items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                              active
                                ? 'border-amber-500 bg-amber-500/15 text-amber-900 dark:text-amber-200'
                                : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-200 hover:border-stone-300 dark:hover:border-slate-600'
                            }`}
                          >
                            <span className="text-sm leading-none pt-0.5">{combo.emoji}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[11px] font-bold leading-tight">
                                {uiLang === 'my' ? combo.labelMy : combo.labelEn}
                              </span>
                              <span className="block truncate text-[9.5px] opacity-75">
                                {uiLang === 'my' ? combo.hintMy : combo.hintEn}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <DarkSelectMenu
                      id="orig-category-select"
                      testId="director-category-select"
                      label={uiLang === 'my' ? 'အမျိုးအစား (Category)' : 'Category'}
                      value={category}
                      options={categoryOptions}
                      onChange={(val) => setCategory(val as OriginalRecapCategory)}
                      disabled={isRunning}
                    />
                    <DarkSelectMenu
                      id="orig-language-select"
                      testId="director-language-select"
                      label={
                        effectiveIsFreeTier
                          ? uiLang === 'my'
                            ? 'ဘာသာစကား (Free: Burmese 🔒)'
                            : 'Language (Free: Burmese 🔒)'
                          : uiLang === 'my'
                            ? 'ဇာတ်ညွှန်း/အသံ ဘာသာစကား'
                            : 'Voice & Script Language'
                      }
                      value={targetLanguage}
                      options={languageOptions}
                      onChange={(val) => {
                        if (effectiveIsFreeTier) return;
                        setTargetLanguage(val);
                        if (!userCustomizedSubtitleLangRef.current) {
                          setSubtitleLanguage(val);
                        }
                      }}
                      disabled={isRunning || effectiveIsFreeTier}
                    />
                  </div>

                  {category === 'Custom Topic' && (
                    <div>
                      <label
                        htmlFor="orig-custom-category-input"
                        className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300"
                      >
                        {uiLang === 'my' ? 'Custom ခေါင်းစဉ်' : 'Custom Topic Focus'}
                      </label>
                      <input
                        id="orig-custom-category-input"
                        type="text"
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value)}
                        disabled={isRunning}
                        placeholder="e.g., Street Food Exploration, Car Rebuild..."
                        className="min-h-[40px] w-full rounded-xl border border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] px-3 py-2 text-xs text-stone-900 dark:text-slate-100 placeholder:text-stone-400 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  )}

                  {/* Narration Tone Segmented Control */}
                  <div>
                    <span className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                      {uiLang === 'my' ? 'ပြောပြမည့်လေသံ (Narration Tone)' : 'Narration Tone'}
                    </span>
                    <div
                      role="radiogroup"
                      aria-label="Narration Tone"
                      data-testid="director-tone-group"
                      className="grid grid-cols-3 gap-1.5"
                    >
                      {NARRATION_TONES.map((tone) => {
                        const active = narrationTone === tone.id;
                        return (
                          <button
                            key={tone.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            data-testid={`director-tone-${tone.id.toLowerCase()}`}
                            disabled={isRunning}
                            onClick={() => {
                              playUiSound('select');
                              setNarrationTone(tone.id);
                            }}
                            className={`min-h-[40px] rounded-xl border px-2 py-1.5 text-center transition-colors cursor-pointer disabled:opacity-50 ${
                              active
                                ? 'border-amber-500/80 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-bold'
                                : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-300 hover:border-stone-300 dark:hover:border-slate-600'
                            }`}
                          >
                            <span className="block text-xs leading-tight">{tone.id}</span>
                            {uiLang === 'my' && (
                              <span className="block text-[10px] opacity-75 font-normal">
                                {tone.labelMy}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Script Style & AI Model Dark Dropdowns */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <DarkSelectMenu
                      id="orig-style-select"
                      testId="director-style-select"
                      label={uiLang === 'my' ? 'ဇာတ်ညွှန်းစတိုင် (Script Style)' : 'Script Style'}
                      value={scriptStyle}
                      options={scriptStyleOptions}
                      onChange={(val) => setScriptStyle(val as ScriptStyle)}
                      disabled={isRunning}
                    />
                    <DarkSelectMenu
                      id="orig-ai-model-select"
                      testId="director-ai-model-select"
                      label={uiLang === 'my' ? 'AI Model (Auto-Fallback)' : 'AI Model (Auto-Fallback)'}
                      value={aiModel}
                      options={modelOptions}
                      onChange={(val) => setAiModel(val)}
                      disabled={isRunning}
                    />
                  </div>

                  {/* Target Length & Duration */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <span className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                        {uiLang === 'my' ? 'ဗီဒီယိုအရှည် (Target Length)' : 'Target Length'}
                      </span>
                      <div className="grid grid-cols-2 gap-1 rounded-xl border border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] p-1 sm:grid-cols-4">
                        {TARGET_LENGTHS.map((l) => {
                          const active = targetLength === l.id;
                          const lockedLength = effectiveIsFreeTier && l.id === 'Long';
                          return (
                            <button
                              key={l.id}
                              type="button"
                              data-testid={`director-target-length-${l.id.toLowerCase()}`}
                              disabled={isRunning || lockedLength}
                              onClick={() => {
                                if (lockedLength) return;
                                playUiSound('select');
                                userManuallyEditedDurationRef.current = true;
                                setTargetLength(l.id);
                                const capMax = effectiveIsFreeTier ? FREE_MAX_DURATION_SEC : 1800;
                                if (l.id === 'Original') {
                                  if (sourceDurationHintSec > 0) {
                                    const origSec = Math.max(
                                      5,
                                      Math.min(capMax, Math.round(sourceDurationHintSec))
                                    );
                                    setTargetDurationSec(origSec);
                                    setAutoMatchedDurationLabel(
                                      `Original: ${formatDurationMinSec(origSec)} (${origSec}s)`
                                    );
                                  } else {
                                    setAutoMatchedDurationLabel(
                                      uiLang === 'my' ? 'မူရင်းအတိုင်း' : 'Auto: Original'
                                    );
                                  }
                                } else {
                                  const rawNextSec =
                                    sourceDurationHintSec > 0
                                      ? Math.min(
                                          l.defaultDurationSec,
                                          Math.max(5, Math.round(sourceDurationHintSec))
                                        )
                                      : l.defaultDurationSec;
                                  const nextSec = Math.min(capMax, rawNextSec);
                                  setTargetDurationSec(nextSec);
                                  setAutoMatchedDurationLabel(
                                    sourceDurationHintSec > 0
                                      ? `Video: ${formatDurationMinSec(sourceDurationHintSec)} → ${formatDurationMinSec(nextSec)}`
                                      : ''
                                  );
                                }
                              }}
                              className={`inline-flex items-center justify-center gap-1 min-h-[30px] rounded-lg px-1.5 text-[11px] font-semibold transition-colors ${
                                lockedLength
                                  ? 'opacity-45 cursor-not-allowed text-stone-400 dark:text-slate-500'
                                  : active
                                    ? 'cursor-pointer bg-amber-500 text-slate-950 font-bold'
                                    : 'cursor-pointer text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                              }`}
                            >
                              {lockedLength && <Lock className="size-2.5 shrink-0" />}
                              <span>{uiLang === 'my' && l.labelMy ? l.labelMy : l.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-1">
                        <label
                          htmlFor="orig-target-dur-input"
                          className="block text-[11px] font-semibold text-stone-600 dark:text-slate-300"
                        >
                          {uiLang === 'my'
                            ? effectiveIsFreeTier
                              ? 'ကြာချိန် (စက္ကန့် · Max 150s)'
                              : 'ကြာချိန် (စက္ကန့်)'
                            : effectiveIsFreeTier
                              ? 'Duration (sec · Max 150s)'
                              : 'Duration (sec)'}
                        </label>
                        {autoMatchedDurationLabel && (
                          <span
                            data-testid="auto-duration-badge"
                            className="font-mono text-[10px] font-semibold text-teal-600 dark:text-teal-400"
                          >
                            {autoMatchedDurationLabel}
                          </span>
                        )}
                      </div>
                      <input
                        id="orig-target-dur-input"
                        type="number"
                        min={5}
                        max={effectiveIsFreeTier ? FREE_MAX_DURATION_SEC : 1800}
                        value={targetDurationSec}
                        onChange={(e) => {
                          userManuallyEditedDurationRef.current = true;
                          setAutoMatchedDurationLabel('');
                          const maxAllowed = effectiveIsFreeTier ? FREE_MAX_DURATION_SEC : 1800;
                          setTargetDurationSec(
                            Math.max(5, Math.min(maxAllowed, Number(e.target.value) || 5))
                          );
                        }}
                        disabled={isRunning}
                        className="min-h-[40px] w-full rounded-xl border border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] px-3 py-2 font-mono text-xs tabular-nums text-stone-900 dark:text-slate-100 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Merged TTS Voice Selector (22 Voices: Edge Neural + Studio Pro) + Live Voice Preview Button */}
                  <div className="pt-1 border-t border-stone-200/70 dark:border-slate-800/80">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                        {uiLang === 'my'
                          ? `နောက်ခံပြောပြမည့်အသံ (AI Voice · ${PRO_DIRECTOR_VOICE_OPTIONS.length} မျိုး)`
                          : `Narrator AI Voice (${PRO_DIRECTOR_VOICE_OPTIONS.length} Voices)`}
                      </span>
                      <span className="text-[10px] text-stone-500 dark:text-slate-400">
                        {effectiveIsFreeTier
                          ? uiLang === 'my'
                            ? `Free ${freeDirectorVoiceCount} (Unlocked) · Studio Pro 🔒 Paid`
                            : `${freeDirectorVoiceCount} Free · Studio Pro 🔒 Paid`
                          : uiLang === 'my'
                            ? `Free (API Key မလို) ${freeDirectorVoiceCount} · Studio Pro ${proDirectorVoiceCount}`
                            : `${freeDirectorVoiceCount} Free (No Key) · ${proDirectorVoiceCount} Studio Pro`}
                      </span>
                    </div>
                    <div className="flex items-stretch gap-2">
                      <div className="min-w-0 flex-1">
                        <DarkSelectMenu
                          id="orig-voice-select"
                          testId="director-voice-select"
                          value={voiceId}
                          options={voiceOptions}
                          openUpward
                          onChange={(val) => {
                            if (effectiveIsFreeTier) {
                              const picked = PRO_DIRECTOR_VOICE_OPTIONS.find((v) => v.id === val);
                              if (!picked || picked.tier !== 'free') {
                                setVoicePreviewError(
                                  uiLang === 'my'
                                    ? 'Studio Pro အသံများသည် Paid Mode တွင်သာ အသုံးပြုနိုင်ပါသည်။'
                                    : 'Studio Pro voices require Paid Mode.'
                                );
                                return;
                              }
                            }
                            if (voicePreviewAudioRef.current) {
                              voicePreviewAudioRef.current.pause();
                              setIsPlayingVoicePreview(false);
                            }
                            setVoicePreviewError('');
                            setVoiceId(val);
                          }}
                          disabled={isRunning}
                        />
                      </div>
                      <button
                        type="button"
                        data-testid="director-voice-preview-btn"
                        onClick={handlePreviewVoice}
                        disabled={isLoadingVoicePreview}
                        className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60 ${
                          isPlayingVoicePreview
                            ? 'border-amber-500 bg-amber-500 text-slate-950'
                            : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-800 dark:text-slate-100 hover:border-amber-500/70'
                        }`}
                      >
                        {isLoadingVoicePreview ? (
                          <Loader2 className="size-3.5 animate-spin text-amber-500" />
                        ) : isPlayingVoicePreview ? (
                          <Square className="size-3 fill-current" />
                        ) : (
                          <Volume2 className="size-3.5 text-amber-500" />
                        )}
                        <span>
                          {isLoadingVoicePreview
                            ? uiLang === 'my'
                              ? 'ဖွင့်နေသည်...'
                              : 'Loading'
                            : isPlayingVoicePreview
                              ? uiLang === 'my'
                                ? 'ရပ်မည်'
                                : 'Stop'
                              : uiLang === 'my'
                                ? 'အသံစမ်းရန်'
                                : 'Preview'}
                        </span>
                      </button>
                    </div>
                    {voicePreviewError && (
                      <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                        {voicePreviewError}
                      </p>
                    )}
                  </div>

                  {isBurmeseLanguage(targetLanguage) && (
                    <p
                      data-testid="burmese-spoken-rule-banner"
                      className="text-[11px] text-stone-500 dark:text-slate-400"
                    >
                      {uiLang === 'my'
                        ? 'မြန်မာစကားပြောဟန် အလိုအလျောက်စနစ် ဖွင့်ထားပါသည် (စာအုပ်ဆန်သော သည်/၏/၌ ရှောင်ရှားမည်)။'
                        : 'Spoken Burmese rules active: natural conversational delivery without stiff literary particles.'}
                    </p>
                  )}

                  {/* Adjustable Worker Pool Speed & Concurrency Controls */}
                  {(() => {
                    const activePreset = detectWorkerSpeedPreset(workerConfig);
                    const updateWorkerValue = (
                      key: keyof AdjustableWorkerPoolConfig,
                      nextRaw: number
                    ) => {
                      setWorkerConfig((prev) => {
                        const updated = sanitizeWorkerUiOverrides({ ...prev, [key]: nextRaw });
                        savePersistedWorkerConfig(updated);
                        return updated;
                      });
                    };
                    const applyWorkerPreset = (presetId: WorkerSpeedPresetId) => {
                      playUiSound('select');
                      const next = { ...WORKER_SPEED_PRESETS[presetId].config };
                      setWorkerConfig(next);
                      savePersistedWorkerConfig(next);
                    };

                    const toggleWorkersEnabled = () => {
                      if (isRunning) return;
                      playUiSound('select');
                      setUseWorkersEnabled((prev) => {
                        const next = !prev;
                        savePersistedUseWorkers(next);
                        if (!next) {
                          setWorkerPanelOpen(false);
                        }
                        return next;
                      });
                    };

                    return (
                      <div
                        data-testid="director-worker-config-section"
                        className="rounded-xl border border-stone-200/90 dark:border-slate-700/80 bg-stone-50/70 dark:bg-[#111722] overflow-hidden"
                      >
                        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                          <button
                            type="button"
                            data-testid="director-worker-config-toggle"
                            aria-expanded={useWorkersEnabled && workerPanelOpen}
                            disabled={!useWorkersEnabled}
                            onClick={() => {
                              if (!useWorkersEnabled) return;
                              playUiSound('tap');
                              setWorkerPanelOpen((v) => !v);
                            }}
                            className={`flex flex-1 items-center gap-2 min-w-0 text-left transition-colors ${
                              useWorkersEnabled
                                ? 'cursor-pointer hover:opacity-90'
                                : 'cursor-default'
                            }`}
                          >
                            <Cpu
                              className={`size-3.5 shrink-0 transition-colors ${
                                useWorkersEnabled
                                  ? 'text-amber-500'
                                  : 'text-stone-400 dark:text-slate-500'
                              }`}
                            />
                            <div className="min-w-0">
                              <span className="block truncate text-[11px] font-bold text-stone-800 dark:text-slate-100">
                                {uiLang === 'my'
                                  ? 'Worker စနစ် (အမြန်နှုန်း ချိန်ညှိရန်)'
                                  : 'Worker System'}
                              </span>
                              <span
                                data-testid="director-worker-status-label"
                                className="block truncate font-mono text-[10px] text-stone-500 dark:text-slate-400"
                              >
                                {useWorkersEnabled
                                  ? `${
                                      activePreset === 'vps_safe'
                                        ? 'Eco'
                                        : activePreset === 'balanced'
                                          ? 'Balanced'
                                          : activePreset === 'turbo'
                                            ? 'Turbo'
                                            : 'Custom'
                                    } · Edge ${workerConfig.edgeTtsWorkers} · Edit ${workerConfig.sentenceEditorWorkers} · Render ${workerConfig.renderWorkers}`
                                  : uiLang === 'my'
                                    ? 'ပိတ်ထားသည် · ပုံမှန်စနစ် (Sequential)'
                                    : 'OFF · Standard Sequential Mode'}
                              </span>
                            </div>
                          </button>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={useWorkersEnabled}
                              aria-label={
                                uiLang === 'my'
                                  ? 'Worker စနစ် ဖွင့်/ပိတ်'
                                  : 'Toggle Worker System'
                              }
                              data-testid="director-worker-enabled-switch"
                              disabled={isRunning}
                              onClick={toggleWorkersEnabled}
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                                useWorkersEnabled
                                  ? 'border-amber-500 bg-amber-500'
                                  : 'border-stone-300 dark:border-slate-600 bg-stone-200 dark:bg-slate-700'
                              }`}
                            >
                              <span
                                className={`inline-block size-3.5 transform rounded-full bg-white shadow-sm transition-transform ${
                                  useWorkersEnabled ? 'translate-x-4' : 'translate-x-0.5'
                                }`}
                              />
                            </button>

                            {useWorkersEnabled && (
                              <button
                                type="button"
                                aria-label={
                                  uiLang === 'my'
                                    ? 'Worker ချိန်ညှိချက်များ ဖွင့်/ပိတ်'
                                    : 'Expand Worker Settings'
                                }
                                onClick={() => {
                                  playUiSound('tap');
                                  setWorkerPanelOpen((v) => !v);
                                }}
                                className="flex size-6 items-center justify-center rounded-md text-stone-400 hover:bg-stone-200/70 dark:hover:bg-white/[0.06] hover:text-stone-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                              >
                                <ChevronDown
                                  className={`size-4 transition-transform ${
                                    workerPanelOpen ? 'rotate-180' : ''
                                  }`}
                                />
                              </button>
                            )}
                          </div>
                        </div>

                        {useWorkersEnabled && workerPanelOpen && (
                          <div
                            data-testid="director-worker-config-panel"
                            className="border-t border-stone-200/80 dark:border-slate-800 p-3 space-y-3"
                          >
                            {/* 3 Quick Presets */}
                            <div className="grid grid-cols-3 gap-1.5">
                              {(['vps_safe', 'balanced', 'turbo'] as const).map((pid) => {
                                const preset = WORKER_SPEED_PRESETS[pid];
                                const isSel = activePreset === pid;
                                return (
                                  <button
                                    key={pid}
                                    type="button"
                                    data-testid={`worker-preset-${pid}`}
                                    disabled={isRunning}
                                    onClick={() => applyWorkerPreset(pid)}
                                    title={uiLang === 'my' ? preset.hintMy : preset.hintEn}
                                    className={`rounded-lg border px-2 py-1.5 text-center transition-colors cursor-pointer disabled:opacity-50 ${
                                      isSel
                                        ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-bold'
                                        : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-700 dark:text-slate-300 hover:border-stone-300 dark:hover:border-slate-600'
                                    }`}
                                  >
                                    <span className="block truncate text-[10.5px] leading-tight">
                                      {uiLang === 'my' ? preset.labelMy : preset.labelEn}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>

                            {/* Individual Worker Sliders & +/- Steppers */}
                            <div className="space-y-2.5">
                              {WORKER_CONTROL_ITEMS.map((item) => {
                                const bounds = WORKER_CONTROL_BOUNDS[item.key];
                                const val = workerConfig[item.key];
                                return (
                                  <div
                                    key={item.key}
                                    data-testid={`worker-control-${item.key}`}
                                    className="rounded-lg border border-stone-200/70 dark:border-slate-800 bg-white dark:bg-[#0D1117] px-2.5 py-2 space-y-1.5"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="min-w-0">
                                        <label
                                          htmlFor={`worker-range-${item.key}`}
                                          className="block truncate text-[11px] font-semibold text-stone-800 dark:text-slate-100"
                                        >
                                          {uiLang === 'my' ? item.labelMy : item.labelEn}
                                        </label>
                                        <span className="block truncate text-[9.5px] text-stone-500 dark:text-slate-400">
                                          {uiLang === 'my' ? item.hintMy : item.hintEn}
                                        </span>
                                      </div>

                                      <div className="flex items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          data-testid={`worker-dec-${item.key}`}
                                          aria-label={`Decrease ${item.labelEn}`}
                                          disabled={isRunning || val <= bounds.min}
                                          onClick={() => updateWorkerValue(item.key, val - 1)}
                                          className="flex size-6 items-center justify-center rounded-md border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-200 hover:border-amber-500/60 cursor-pointer disabled:opacity-40"
                                        >
                                          <Minus className="size-3" />
                                        </button>
                                        <span
                                          data-testid={`worker-val-${item.key}`}
                                          className="min-w-[26px] text-center font-mono text-xs font-extrabold tabular-nums text-amber-600 dark:text-amber-400"
                                        >
                                          {val}
                                        </span>
                                        <button
                                          type="button"
                                          data-testid={`worker-inc-${item.key}`}
                                          aria-label={`Increase ${item.labelEn}`}
                                          disabled={isRunning || val >= bounds.max}
                                          onClick={() => updateWorkerValue(item.key, val + 1)}
                                          className="flex size-6 items-center justify-center rounded-md border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-200 hover:border-amber-500/60 cursor-pointer disabled:opacity-40"
                                        >
                                          <Plus className="size-3" />
                                        </button>
                                      </div>
                                    </div>

                                    <input
                                      id={`worker-range-${item.key}`}
                                      type="range"
                                      min={bounds.min}
                                      max={bounds.max}
                                      value={val}
                                      disabled={isRunning}
                                      onChange={(e) =>
                                        updateWorkerValue(item.key, Number(e.target.value))
                                      }
                                      className="h-1.5 w-full accent-amber-500 cursor-pointer disabled:opacity-50"
                                    />
                                  </div>
                                );
                              })}
                            </div>

                            {workerConfig.renderWorkers > 4 && (
                              <p
                                data-testid="worker-render-cpu-warning"
                                className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] text-amber-800 dark:text-amber-200"
                              >
                                <AlertTriangle className="size-3.5 shrink-0 mt-0.5 text-amber-500" />
                                <span>
                                  {uiLang === 'my'
                                    ? 'Video Render Worker 4 ခုထက်များပါက VPS CPU/RAM သုံးစွဲမှု မြင့်မားနိုင်ပါသည်။'
                                    : 'More than 4 Video Render workers can heavily load VPS CPU/RAM.'}
                                </span>
                              </p>
                            )}

                            <div className="flex items-center justify-between pt-0.5">
                              <span className="text-[10px] text-stone-400 dark:text-slate-500">
                                {uiLang === 'my'
                                  ? 'Edge TTS အများဆုံး 30 ကန့်သတ်ထားသည်'
                                  : 'Edge TTS capped at 30 max for safety'}
                              </span>
                              <button
                                type="button"
                                data-testid="worker-config-reset-btn"
                                disabled={isRunning}
                                onClick={() => applyWorkerPreset('balanced')}
                                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-2 py-1 text-[10.5px] font-semibold text-stone-600 dark:text-slate-300 hover:border-amber-500/60 cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw className="size-3" />
                                <span>{uiLang === 'my' ? 'မူလအတိုင်း' : 'Reset'}</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* TAB 2: EDITING, RATIO SIZE, ANTI-COPYRIGHT & AUDIO MIX (Live-synced with CanvasVideoEditor!) */}
              {activeSettingsTab === 'editing' && (
                <div className="space-y-4" data-testid="director-panel-editing">
                  {/* Aspect Ratio Size */}
                  <div>
                    <span className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                      {uiLang === 'my' ? 'ဗီဒီယိုအချိုးအစား (Ratio Size · Live)' : 'Aspect Ratio Size (Live)'}
                    </span>
                    <div
                      className="grid grid-cols-5 gap-1.5"
                      data-testid="director-aspect-ratio-group"
                    >
                      {ASPECT_RATIO_OPTIONS.map((opt) => {
                        const active = aspectRatio === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`director-ratio-${opt.id.replace(':', 'x')}`}
                            disabled={isRunning}
                            onClick={() => {
                              playUiSound('select');
                              setAspectRatio(opt.id);
                            }}
                            className={`min-h-[42px] rounded-xl border px-1 py-1.5 text-center transition-colors cursor-pointer ${
                              active
                                ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-bold'
                                : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-300 hover:border-stone-300 dark:hover:border-slate-600'
                            }`}
                          >
                            <span className="block font-mono text-[11px] leading-tight">
                              {opt.label}
                            </span>
                            <span className="block text-[9px] opacity-70 font-normal">
                              {opt.hint}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {aspectRatio !== 'original' && (
                      <div className="mt-2 grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { id: 'pad', label: uiLang === 'my' ? 'Blur နောက်ခံဖြည့် (Pad)' : 'Blur Backdrop Pad' },
                            { id: 'crop', label: uiLang === 'my' ? 'အပြည့်ဖြတ် (Crop Fill)' : 'Full Crop Fill' }
                          ] as { id: FramingFitMode; label: string }[]
                        ).map((fm) => (
                          <button
                            key={fm.id}
                            type="button"
                            data-testid={`director-fit-${fm.id}`}
                            disabled={isRunning}
                            onClick={() => {
                              playUiSound('select');
                              setFitMode(fm.id);
                            }}
                            className={`min-h-[34px] rounded-lg border px-2.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                              fitMode === fm.id
                                ? 'border-teal-500/70 bg-teal-500/15 text-teal-700 dark:text-teal-300'
                                : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-600 dark:text-slate-300'
                            }`}
                          >
                            {fm.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Anti-Copyright Editing Toggles */}
                  <div className="border-t border-stone-200/70 dark:border-slate-800/80 pt-3">
                    <span className="mb-2 block text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                      {uiLang === 'my'
                        ? 'မူပိုင်ခွင့်ကာကွယ် တည်းဖြတ်ချက်များ (Live Preview)'
                        : 'Anti-Copyright Editing Effects (Live)'}
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        {
                          key: 'hd',
                          label: 'FHD 1080p',
                          checked: outputHD,
                          locked: effectiveIsFreeTier,
                          toggle: () => setOutputHD((v) => !v)
                        },
                        {
                          key: 'zoom',
                          label: uiLang === 'my' ? 'Zoom 1.07x ချဲ့ရန်' : 'Subtle Zoom 1.07x',
                          checked: zoomEffect,
                          locked: effectiveIsFreeTier,
                          toggle: () => setZoomEffect((v) => !v)
                        },
                        {
                          key: 'mirror',
                          label: uiLang === 'my' ? 'ဘယ်ညာလှန် (Mirror)' : 'Mirror Flip',
                          checked: mirrorEffect,
                          locked: false,
                          toggle: () => setMirrorEffect((v) => !v)
                        },
                        {
                          key: 'crop',
                          label: uiLang === 'my' ? 'ဘေးသားဖြတ် (Crop 4%)' : 'Edge Crop 4%',
                          checked: cropEffect,
                          locked: false,
                          toggle: () => setCropEffect((v) => !v)
                        },
                        {
                          key: 'grain',
                          label: uiLang === 'my' ? 'Film Grain ထည့်ရန်' : 'Film Grain',
                          checked: grainEffect,
                          locked: false,
                          toggle: () => setGrainEffect((v) => !v)
                        },
                        {
                          key: 'color',
                          label: uiLang === 'my' ? 'အရောင်ပြောင်း (Color Shift)' : 'Color Shift',
                          checked: colorShiftEnabled,
                          locked: false,
                          toggle: () => setColorShiftEnabled((v) => !v)
                        },
                        {
                          key: 'blur',
                          label: uiLang === 'my' ? 'Watermark ဝါးရန် (Blur)' : 'Watermark Blur',
                          checked: blurWatermark,
                          locked: false,
                          toggle: () => {
                            setBlurWatermark((prev) => {
                              const next = !prev;
                              if (next) setIsOverlayEditMode(true);
                              return next;
                            });
                          }
                        }
                      ].map((eff) => (
                        <button
                          key={eff.key}
                          type="button"
                          role="switch"
                          aria-checked={eff.checked}
                          data-testid={`director-effect-${eff.key}`}
                          disabled={isRunning || eff.locked}
                          onClick={() => {
                            if (eff.locked) return;
                            playUiSound('select');
                            eff.toggle();
                          }}
                          className={`flex min-h-[40px] items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                            eff.locked
                              ? 'border-stone-200 dark:border-slate-800 bg-stone-100/70 dark:bg-[#111722]/60 text-stone-400 dark:text-slate-500 opacity-60 cursor-not-allowed'
                              : eff.checked
                                ? 'cursor-pointer border-amber-500/70 bg-amber-500/12 text-amber-800 dark:text-amber-300'
                                : 'cursor-pointer border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-300 hover:border-stone-300 dark:hover:border-slate-600'
                          }`}
                        >
                          <span className="truncate">{eff.label}</span>
                          {eff.locked ? (
                            <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                              <Lock className="size-3" />
                              <span>Paid</span>
                            </span>
                          ) : (
                            <span
                              className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${
                                eff.checked
                                  ? 'border-amber-500 bg-amber-500 text-slate-950'
                                  : 'border-stone-400 dark:border-slate-600'
                              }`}
                            >
                              {eff.checked && <Check className="size-2.5 stroke-[3]" />}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>

                    {/* CapCut-Style 20 Video Filters Grid (Live Preview + FFmpeg Render) */}
                    <div className="mt-3">
                      <CapCutFilterGrid
                        uiLang={uiLang}
                        enabled={colorShiftEnabled}
                        selectedPresetId={colorShiftPreset}
                        disabled={isRunning}
                        testIdPrefix="director-color"
                        onSelectNone={() => setColorShiftEnabled(false)}
                        onSelectPreset={(presetId) => {
                          setColorShiftEnabled(true);
                          setColorShiftPreset(presetId);
                        }}
                      />
                    </div>

                    {/* Watermark Blur Box Sliders (synced with CanvasVideoEditor drag box) */}
                    {blurWatermark && (
                      <div className="mt-3 grid grid-cols-2 gap-2.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] p-3">
                        {[
                          { label: 'Blur X %', val: blurX, min: 0, max: 90, set: setBlurX },
                          { label: 'Blur Y %', val: blurY, min: 0, max: 90, set: setBlurY },
                          { label: 'Width %', val: blurWidth, min: 6, max: 60, set: setBlurWidth },
                          { label: 'Height %', val: blurHeight, min: 4, max: 40, set: setBlurHeight }
                        ].map((sl) => (
                          <div key={sl.label}>
                            <div className="flex items-center justify-between text-[10px] text-stone-500 dark:text-slate-400">
                              <span>{sl.label}</span>
                              <span className="font-mono tabular-nums">{sl.val}%</span>
                            </div>
                            <input
                              type="range"
                              min={sl.min}
                              max={sl.max}
                              value={sl.val}
                              onChange={(e) => sl.set(Number(e.target.value))}
                              disabled={isRunning}
                              className="w-full accent-amber-500"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Audio Mix (Original / BGM / SFX) */}
                  <div className="border-t border-stone-200/70 dark:border-slate-800/80 pt-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-stone-700 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useOriginalAudio}
                          onChange={(e) => setUseOriginalAudio(e.target.checked)}
                          disabled={isRunning}
                          className="size-4 rounded accent-amber-500"
                        />
                        <span>{uiLang === 'my' ? 'မူရင်းအသံ ထည့်မည်' : 'Preserve Original Audio'}</span>
                      </label>
                      <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-slate-400">
                        {useOriginalAudio ? `${Math.round(originalAudioVolume * 100)}%` : 'Muted'}
                      </span>
                    </div>
                    {useOriginalAudio && (
                      <input
                        aria-label="Original Audio Volume"
                        type="range"
                        min={0}
                        max={0.5}
                        step={0.01}
                        value={originalAudioVolume}
                        onChange={(e) => setOriginalAudioVolume(Number(e.target.value))}
                        disabled={isRunning}
                        className="w-full accent-amber-500"
                      />
                    )}

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] p-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11px]">
                          <span className="flex items-center gap-1 font-semibold text-stone-700 dark:text-slate-200">
                            <Music className="size-3 text-teal-500" /> BGM
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-stone-500">
                            {Math.round(backgroundMusicVolume * 100)}%
                          </span>
                        </div>
                        <input
                          ref={bgmInputRef}
                          type="file"
                          accept="audio/*"
                          onChange={(e) => setBgmFile(e.target.files?.[0] || null)}
                          className="sr-only"
                        />
                        <button
                          type="button"
                          onClick={() => bgmInputRef.current?.click()}
                          disabled={isRunning}
                          className="mb-1.5 w-full truncate rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-2.5 py-1.5 text-[11px] font-medium text-stone-700 dark:text-slate-300 hover:border-teal-500 cursor-pointer"
                        >
                          {bgmFile ? bgmFile.name : uiLang === 'my' ? 'BGM ရွေးရန်' : 'Select BGM'}
                        </button>
                        <input
                          aria-label="BGM Volume"
                          type="range"
                          min={0}
                          max={0.5}
                          step={0.01}
                          value={backgroundMusicVolume}
                          onChange={(e) => setBackgroundMusicVolume(Number(e.target.value))}
                          disabled={isRunning}
                          className="w-full accent-teal-500"
                        />
                      </div>

                      <div className="rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] p-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11px]">
                          <span className="flex items-center gap-1 font-semibold text-stone-700 dark:text-slate-200">
                            <Sparkles className="size-3 text-amber-500" /> SFX
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-stone-500">
                            {Math.round(sfxVolume * 100)}%
                          </span>
                        </div>
                        <input
                          ref={sfxInputRef}
                          type="file"
                          accept="audio/*"
                          onChange={(e) => setSfxFile(e.target.files?.[0] || null)}
                          className="sr-only"
                        />
                        <button
                          type="button"
                          onClick={() => sfxInputRef.current?.click()}
                          disabled={isRunning}
                          className="mb-1.5 w-full truncate rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-2.5 py-1.5 text-[11px] font-medium text-stone-700 dark:text-slate-300 hover:border-amber-500 cursor-pointer"
                        >
                          {sfxFile ? sfxFile.name : uiLang === 'my' ? 'SFX ရွေးရန်' : 'Select SFX'}
                        </button>
                        <div className="flex items-center gap-2">
                          <input
                            aria-label="SFX Volume"
                            type="range"
                            min={0}
                            max={0.8}
                            step={0.01}
                            value={sfxVolume}
                            onChange={(e) => setSfxVolume(Number(e.target.value))}
                            disabled={isRunning}
                            className="w-full accent-amber-500"
                          />
                          <input
                            aria-label="SFX Delay ms"
                            type="number"
                            min={0}
                            max={60000}
                            step={100}
                            value={sfxDelayMs}
                            onChange={(e) => setSfxDelayMs(Math.max(0, Number(e.target.value) || 0))}
                            disabled={isRunning}
                            className="w-14 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-1.5 py-1 font-mono text-[10px] text-stone-700 dark:text-slate-200"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Collapsible Accordion: Brand Watermark Text & Circular Logo */}
                  <div className="border-t border-stone-200/70 dark:border-slate-800/80 pt-3">
                    <button
                      type="button"
                      data-testid="director-brand-accordion-btn"
                      onClick={() => {
                        playUiSound('tap');
                        setBrandSectionOpen((v) => !v);
                      }}
                      aria-expanded={brandSectionOpen}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] px-3 py-2.5 text-left transition-colors hover:border-amber-500/50 cursor-pointer"
                    >
                      <span className="flex items-center gap-2 text-xs font-bold text-stone-800 dark:text-slate-100">
                        <Award className="size-3.5 text-amber-500" />
                        <span>
                          {uiLang === 'my'
                            ? 'Brand Watermark နှင့် Logo ထည့်ရန်'
                            : 'Brand Watermark & Circular Logo'}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        {effectiveIsFreeTier ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                            <Lock className="size-2.5" />
                            <span>Paid</span>
                          </span>
                        ) : (
                          (watermarkText.enabled || brandLogo.enabled) && (
                            <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-600 dark:text-amber-400">
                              ON
                            </span>
                          )
                        )}
                        <ChevronDown
                          className={`size-4 text-stone-400 transition-transform ${brandSectionOpen ? 'rotate-180' : ''}`}
                        />
                      </span>
                    </button>

                    {brandSectionOpen && (
                      <div
                        data-testid="director-brand-panel"
                        className="mt-2.5 space-y-3 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/60 dark:bg-[#111722]/70 p-3"
                      >
                        {/* Channel Watermark Text */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-stone-700 dark:text-slate-200">
                              {uiLang === 'my' ? 'Channel စာသား Watermark' : 'Channel Watermark Text'}
                            </span>
                            <label className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${effectiveIsFreeTier ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                              <input
                                type="checkbox"
                                data-testid="director-wm-text-toggle"
                                checked={watermarkText.enabled}
                                disabled={isRunning || effectiveIsFreeTier}
                                onChange={(e) => {
                                  if (effectiveIsFreeTier) return;
                                  setWatermarkText((prev) => ({
                                    ...prev,
                                    enabled: e.target.checked
                                  }));
                                }}
                                className="size-4 accent-amber-500"
                              />
                              <span>{effectiveIsFreeTier ? '🔒 Paid' : watermarkText.enabled ? 'ON' : 'OFF'}</span>
                            </label>
                          </div>

                          {watermarkText.enabled && (
                            <div className="space-y-2">
                              <input
                                type="text"
                                data-testid="director-wm-text-input"
                                value={watermarkText.text}
                                maxLength={40}
                                disabled={isRunning}
                                placeholder="@YourChannelName"
                                onChange={(e) =>
                                  setWatermarkText((prev) => ({ ...prev, text: e.target.value }))
                                }
                                className="h-9 w-full rounded-xl border border-stone-200 dark:border-slate-700/80 bg-white dark:bg-[#0D1117] px-3 text-xs text-stone-900 dark:text-white outline-none focus:border-amber-500"
                              />
                              <div className="grid grid-cols-2 gap-2.5">
                                <div>
                                  <div className="flex justify-between text-[10px] text-stone-500 dark:text-slate-400">
                                    <span>Size</span>
                                    <span className="font-mono">{watermarkText.sizePx}px</span>
                                  </div>
                                  <input
                                    type="range"
                                    min={10}
                                    max={40}
                                    value={watermarkText.sizePx}
                                    disabled={isRunning}
                                    onChange={(e) =>
                                      setWatermarkText((prev) => ({
                                        ...prev,
                                        sizePx: Number(e.target.value)
                                      }))
                                    }
                                    className="w-full accent-amber-500"
                                  />
                                </div>
                                <div>
                                  <div className="flex justify-between text-[10px] text-stone-500 dark:text-slate-400">
                                    <span>Opacity</span>
                                    <span className="font-mono">{watermarkText.opacity}%</span>
                                  </div>
                                  <input
                                    type="range"
                                    min={10}
                                    max={100}
                                    step={5}
                                    value={watermarkText.opacity}
                                    disabled={isRunning}
                                    onChange={(e) =>
                                      setWatermarkText((prev) => ({
                                        ...prev,
                                        opacity: Number(e.target.value)
                                      }))
                                    }
                                    className="w-full accent-amber-500"
                                  />
                                </div>
                              </div>
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] text-stone-500 dark:text-slate-400">
                                    Position
                                  </span>
                                  <DirectorNineGridPicker
                                    value={watermarkText.pos}
                                    onChange={(pos) =>
                                      setWatermarkText((prev) => ({ ...prev, pos, moving: false }))
                                    }
                                  />
                                </div>
                                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-stone-600 dark:text-slate-300">
                                  <input
                                    type="checkbox"
                                    checked={watermarkText.moving}
                                    disabled={isRunning}
                                    onChange={(e) =>
                                      setWatermarkText((prev) => ({
                                        ...prev,
                                        moving: e.target.checked
                                      }))
                                    }
                                    className="accent-amber-500"
                                  />
                                  <span>{uiLang === 'my' ? 'ရွေ့လျား' : 'Moving'}</span>
                                </label>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Circular Brand Logo */}
                        <div className="space-y-2 border-t border-stone-200/70 dark:border-slate-800 pt-2.5">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-700 dark:text-slate-200">
                              <ImageIcon className="size-3.5 text-teal-500" />
                              <span>
                                {uiLang === 'my' ? 'Logo အဝိုင်းထည့်ရန်' : 'Circular Brand Logo'}
                              </span>
                            </span>
                            <label className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${effectiveIsFreeTier ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                              <input
                                type="checkbox"
                                data-testid="director-brand-logo-toggle"
                                checked={brandLogo.enabled}
                                disabled={isRunning || effectiveIsFreeTier}
                                onChange={(e) => {
                                  if (effectiveIsFreeTier) return;
                                  setBrandLogo((prev) => ({ ...prev, enabled: e.target.checked }));
                                }}
                                className="size-4 accent-amber-500"
                              />
                              <span>{effectiveIsFreeTier ? '🔒 Paid' : brandLogo.enabled ? 'ON' : 'OFF'}</span>
                            </label>
                          </div>

                          {brandLogo.enabled && (
                            <div className="space-y-2">
                              <input
                                ref={brandLogoInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                className="hidden"
                                onChange={async (e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = '';
                                  if (!file) return;
                                  try {
                                    const dataUrl = await processDirectorLogoToSquarePng(file);
                                    setBrandLogo((prev) => ({ ...prev, dataUrl }));
                                  } catch {}
                                }}
                              />
                              <div className="flex items-center gap-2">
                                {brandLogo.dataUrl && (
                                  <img
                                    src={brandLogo.dataUrl}
                                    alt="Brand logo"
                                    className="size-9 shrink-0 rounded-full border border-stone-300 object-cover dark:border-slate-700"
                                  />
                                )}
                                <button
                                  type="button"
                                  data-testid="director-upload-logo-btn"
                                  disabled={isRunning}
                                  onClick={() => brandLogoInputRef.current?.click()}
                                  className="h-9 flex-1 cursor-pointer rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-3 text-[11px] font-semibold text-stone-800 dark:text-slate-200 hover:border-amber-500/60"
                                >
                                  {brandLogo.dataUrl
                                    ? uiLang === 'my'
                                      ? 'Logo ပြောင်းမည်'
                                      : 'Change Logo'
                                    : uiLang === 'my'
                                      ? 'Logo တင်မည် (PNG/JPG)'
                                      : 'Upload Logo (PNG/JPG)'}
                                </button>
                                {brandLogo.dataUrl && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setBrandLogo((prev) => ({ ...prev, dataUrl: undefined }))
                                    }
                                    className="flex size-9 cursor-pointer items-center justify-center rounded-xl border border-stone-200 dark:border-slate-700 text-stone-400 hover:text-red-500"
                                    title="Remove logo"
                                  >
                                    <Trash2 className="size-3.5" />
                                  </button>
                                )}
                              </div>

                              <div className="grid grid-cols-2 gap-2.5">
                                <div>
                                  <div className="flex justify-between text-[10px] text-stone-500 dark:text-slate-400">
                                    <span>Size</span>
                                    <span className="font-mono">{brandLogo.sizePx}px</span>
                                  </div>
                                  <input
                                    type="range"
                                    min={24}
                                    max={120}
                                    step={4}
                                    value={brandLogo.sizePx}
                                    disabled={isRunning}
                                    onChange={(e) =>
                                      setBrandLogo((prev) => ({
                                        ...prev,
                                        sizePx: Number(e.target.value)
                                      }))
                                    }
                                    className="w-full accent-amber-500"
                                  />
                                </div>
                                <div>
                                  <div className="flex justify-between text-[10px] text-stone-500 dark:text-slate-400">
                                    <span>Opacity</span>
                                    <span className="font-mono">{brandLogo.opacity}%</span>
                                  </div>
                                  <input
                                    type="range"
                                    min={10}
                                    max={100}
                                    step={5}
                                    value={brandLogo.opacity}
                                    disabled={isRunning}
                                    onChange={(e) =>
                                      setBrandLogo((prev) => ({
                                        ...prev,
                                        opacity: Number(e.target.value)
                                      }))
                                    }
                                    className="w-full accent-amber-500"
                                  />
                                </div>
                              </div>

                              <div className="flex items-center justify-between">
                                <span className="text-[10px] text-stone-500 dark:text-slate-400">
                                  Logo Position
                                </span>
                                <DirectorNineGridPicker
                                  value={brandLogo.pos}
                                  onChange={(pos) => setBrandLogo((prev) => ({ ...prev, pos }))}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Collapsible Accordion: Timed Blur (အချိန်သတ်မှတ် Blur) & Add Text */}
                  <div className="border-t border-stone-200/70 dark:border-slate-800/80 pt-3">
                    <button
                      type="button"
                      data-testid="director-timed-overlays-accordion-btn"
                      onClick={() => {
                        playUiSound('tap');
                        setTimedOverlaysOpen((v) => !v);
                      }}
                      aria-expanded={timedOverlaysOpen}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] px-3 py-2.5 text-left transition-colors hover:border-amber-500/50 cursor-pointer"
                    >
                      <span className="flex items-center gap-2 text-xs font-bold text-stone-800 dark:text-slate-100">
                        <Clock className="size-3.5 text-teal-500" />
                        <span>
                          {uiLang === 'my'
                            ? 'အချိန်သတ်မှတ် Blur နှင့် Add Text'
                            : 'Timed Blur & Add Text Overlays'}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        {timedBlurs.length + timedTexts.length > 0 && (
                          <span className="rounded-md bg-teal-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-600 dark:text-teal-400">
                            {timedBlurs.length + timedTexts.length}
                          </span>
                        )}
                        <ChevronDown
                          className={`size-4 text-stone-400 transition-transform ${timedOverlaysOpen ? 'rotate-180' : ''}`}
                        />
                      </span>
                    </button>

                    {timedOverlaysOpen && (
                      <div className="mt-2.5" data-testid="director-timed-overlays-panel">
                        <CopyrightTimedOverlaysPanel
                          uiLang={uiLang}
                          isFreeTier={effectiveIsFreeTier}
                          videoDuration={effectiveSourceDurationSec}
                          currentTimeSec={previewCurrentTimeSec}
                          editConfig={liveEditConfig}
                          onChangeEditConfig={handlePanelEditConfigChange}
                          onSeekPreview={(sec) =>
                            setExternalSeekRequest({ sec, seq: Date.now() })
                          }
                          onEnterEditMode={() => setIsOverlayEditMode(true)}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: SUBTITLES, LANGUAGE, BOX COLOR & BEAUTIFUL FONTS (Live-synced with CanvasVideoEditor!) */}
              {activeSettingsTab === 'subtitles' && (
                <div className="space-y-3.5" data-testid="director-panel-subtitles">
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-stone-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={subtitlesEnabled}
                        onChange={(e) => setSubtitlesEnabled(e.target.checked)}
                        disabled={isRunning}
                        className="size-4 rounded accent-amber-500"
                      />
                      <span>
                        {uiLang === 'my' ? 'ဗီဒီယိုထဲ စာတန်းထိုးထည့်မည် (Burn Subtitles)' : 'Burn Subtitles into Video'}
                      </span>
                    </label>
                    <Subtitles className="size-4 text-amber-500" />
                  </div>

                  {/* Separate Subtitle Language Selector (supports all Credit Mode languages!) */}
                  <div>
                    <DarkSelectMenu
                      id="orig-subtitle-language-select"
                      testId="director-subtitle-language-select"
                      label={
                        uiLang === 'my'
                          ? 'စာတန်းထိုး ဘာသာစကား (Subtitle Language)'
                          : 'Subtitle Display Language'
                      }
                      value={subtitleLanguage}
                      options={languageOptions}
                      onChange={(val) => {
                        if (effectiveIsFreeTier) return;
                        userCustomizedSubtitleLangRef.current = true;
                        setSubtitleLanguage(val);
                      }}
                      disabled={isRunning || !subtitlesEnabled || effectiveIsFreeTier}
                    />
                    {subtitleLanguage !== targetLanguage && (
                      <p className="mt-1 text-[10.5px] text-teal-600 dark:text-teal-400">
                        {uiLang === 'my'
                          ? `✓ အသံက ${targetLanguage} အတိုင်းထွက်ပြီး စာတန်းထိုးကို ${subtitleLanguage} သို့ ဘာသာပြန်ထည့်ပေးပါမည်။`
                          : `✓ Voiceover stays ${targetLanguage}; subtitles will translate to ${subtitleLanguage}.`}
                      </p>
                    )}
                  </div>

                  {/* Live Subtitle Font & Box Color Preview Box */}
                  <div
                    data-testid="director-subtitle-font-preview"
                    className="relative flex h-24 w-full items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-gradient-to-b from-slate-900 to-slate-950 px-4 text-center"
                  >
                    <span
                      style={{
                        fontFamily: activeFontMeta.cssFontFamily,
                        fontSize: `${Math.max(14, Math.min(24, Math.round(subtitleFontSize * 0.48)))}px`,
                        color:
                          subtitleTextColor ||
                          (subtitleStyle === 'box_black' ? '#FDE047' : '#FFFFFF'),
                        ...(subtitleStyle === 'box_black'
                          ? {
                              backgroundColor: boxHexToRgbaCss(subtitleBoxColor, 0.86)
                            }
                          : {
                              textShadow:
                                '0 2px 6px rgba(0,0,0,0.95), -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000'
                            })
                      }}
                      className={`font-bold leading-snug transition-all ${
                        subtitleStyle === 'box_black' ? 'rounded-lg px-3 py-1.5 shadow-sm' : ''
                      } ${!subtitlesEnabled ? 'opacity-35 line-through' : ''}`}
                    >
                      {liveSampleCaptionText}
                    </span>
                  </div>

                  {/* Style Mode: Outline vs Box */}
                  <div>
                    <span className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                      {uiLang === 'my' ? 'စာတန်းထိုးပုံစံ (Subtitle Style)' : 'Subtitle Style'}
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          { id: 'outline_black', label: uiLang === 'my' ? 'အနားသတ်အမည်း (Outline)' : 'Black Outline' },
                          { id: 'box_black', label: uiLang === 'my' ? 'နောက်ခံ Box (Color Box)' : 'Color Box' }
                        ] as { id: SubtitleStyleMode; label: string }[]
                      ).map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          data-testid={`director-substyle-${st.id}`}
                          disabled={isRunning || !subtitlesEnabled}
                          onClick={() => {
                            playUiSound('select');
                            setSubtitleStyle(st.id);
                          }}
                          className={`min-h-[38px] rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
                            subtitleStyle === st.id
                              ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-bold'
                              : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-300'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Box Background Color Picker (shown when Box style is active) */}
                  {subtitleStyle === 'box_black' && (
                    <div
                      data-testid="director-box-color-picker"
                      className="space-y-1.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] p-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                          {uiLang === 'my' ? 'နောက်ခံ Box အရောင်' : 'Box Background Color'}
                        </span>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10px] font-mono text-stone-500 dark:text-slate-400">
                          <span>Custom</span>
                          <input
                            type="color"
                            aria-label="Custom subtitle box color"
                            data-testid="director-box-color-custom"
                            value={subtitleBoxColor || '#000000'}
                            disabled={isRunning || !subtitlesEnabled}
                            onChange={(e) => setSubtitleBoxColor(e.target.value)}
                            className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {SUBTITLE_BOX_COLOR_PRESETS.map((preset) => {
                          const active =
                            subtitleBoxColor.toLowerCase() === preset.hex.toLowerCase();
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              data-testid={`director-box-color-${preset.id}`}
                              disabled={isRunning || !subtitlesEnabled}
                              onClick={() => {
                                playUiSound('select');
                                setSubtitleBoxColor(preset.hex);
                              }}
                              title={preset.label}
                              className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-all cursor-pointer ${
                                active
                                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                  : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-600 dark:text-slate-300'
                              }`}
                            >
                              <span
                                className="size-3 rounded-full border border-white/25"
                                style={{ backgroundColor: preset.hex }}
                              />
                              <span>{preset.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Subtitle Text Color Swatches */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                      {uiLang === 'my' ? 'စာသားအရောင်' : 'Text Color'}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {CAPTION_COLOR_PRESETS.map((preset) => {
                        const active = subtitleTextColor === preset.hex;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`director-text-color-${preset.id}`}
                            title={preset.label}
                            disabled={isRunning || !subtitlesEnabled}
                            onClick={() => {
                              playUiSound('select');
                              setSubtitleTextColor(preset.hex);
                            }}
                            className={`size-5 rounded-full border transition-transform cursor-pointer ${
                              active
                                ? 'scale-110 ring-2 ring-amber-500 border-white'
                                : 'border-stone-300 dark:border-slate-600'
                            }`}
                            style={{
                              background:
                                preset.hex ||
                                'linear-gradient(135deg, #FFFFFF 50%, #FDE047 50%)'
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>

                  {/* Beautiful Burmese Fonts Selector Grid (when subtitle language is Burmese) */}
                  {isBurmeseLanguage(subtitleLanguage) && (
                    <div>
                      <span className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                        {uiLang === 'my'
                          ? 'မြန်မာဖောင့်အလှများ (Burmese Fonts)'
                          : 'Burmese Stylish Fonts'}
                      </span>
                      <div
                        className="grid grid-cols-2 gap-1.5"
                        data-testid="director-burmese-fonts-grid"
                      >
                        {BURMESE_FONT_STYLES.map((font) => {
                          const active = subtitleFontStyle === font.id;
                          const fontLocked = effectiveIsFreeTier && font.id !== FREE_BURMESE_FONT_ID;
                          return (
                            <button
                              key={font.id}
                              type="button"
                              data-testid={`director-font-${font.id}`}
                              disabled={isRunning || !subtitlesEnabled || fontLocked}
                              onClick={() => {
                                if (fontLocked) return;
                                playUiSound('select');
                                setSubtitleFontStyle(font.id);
                              }}
                              className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors disabled:opacity-40 ${
                                fontLocked
                                  ? 'cursor-not-allowed border-stone-200 dark:border-slate-800 bg-stone-100/70 dark:bg-[#111722]/60 text-stone-400 dark:text-slate-500'
                                  : active
                                    ? 'cursor-pointer border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                    : 'cursor-pointer border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-700 dark:text-slate-200 hover:border-stone-300 dark:hover:border-slate-600'
                              }`}
                            >
                              <span
                                style={{ fontFamily: font.cssFontFamily }}
                                className="w-full truncate text-xs font-bold leading-snug"
                              >
                                မြန်မာစာတန်း ဖောင့်အလှ
                              </span>
                              <span className="flex w-full items-center justify-between gap-1 truncate text-[10px] opacity-75">
                                <span className="truncate">{font.shortName}</span>
                                {fontLocked && (
                                  <span className="inline-flex shrink-0 items-center gap-0.5 text-amber-600 dark:text-amber-400">
                                    <Lock className="size-2.5" />
                                    <span>Paid</span>
                                  </span>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Font Size & Vertical Position Sliders */}
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-stone-600 dark:text-slate-300">
                          {uiLang === 'my' ? 'ဖောင့်အရွယ်အစား' : 'Font Size'}
                        </span>
                        <span className="font-mono tabular-nums text-stone-500 dark:text-slate-400">
                          {subtitleFontSize}px
                        </span>
                      </div>
                      <input
                        aria-label="Subtitle Font Size"
                        type="range"
                        min={20}
                        max={64}
                        value={subtitleFontSize}
                        onChange={(e) => setSubtitleFontSize(Number(e.target.value))}
                        disabled={isRunning || !subtitlesEnabled}
                        className="w-full accent-amber-500"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-stone-600 dark:text-slate-300">
                          {uiLang === 'my' ? 'အပေါ်/အောက်နေရာ' : 'Vertical Position'}
                        </span>
                        <span className="font-mono tabular-nums text-stone-500 dark:text-slate-400">
                          {subtitlePositionY}%
                        </span>
                      </div>
                      <input
                        aria-label="Subtitle Vertical Position"
                        type="range"
                        min={15}
                        max={82}
                        value={Math.min(82, subtitlePositionY)}
                        onChange={(e) => setSubtitlePositionY(Number(e.target.value))}
                        disabled={isRunning || !subtitlesEnabled}
                        className="w-full accent-amber-500"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* API Key Source Status (Admin Pool vs Own Settings Key) */}
            {canUseAdminPool !== null && (() => {
              const savedNow = loadFreeUserApiKeys();
              const ownKeyCount = savedNow.geminiKeys?.length || (savedNow.geminiKey?.trim().length >= 12 ? 1 : 0);
              const hasOwnKeyNow = ownKeyCount > 0;
              return (
                <div
                  data-testid="director-key-access-banner"
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] font-medium ${
                    canUseAdminPool
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : hasOwnKeyNow
                        ? 'border-stone-200 dark:border-slate-700/80 bg-stone-50/70 dark:bg-[#111722] text-stone-700 dark:text-slate-300'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  <span className="truncate">
                    {canUseAdminPool
                      ? uiLang === 'my'
                        ? 'Admin Panel API Key Pool (အလိုအလျောက် လှည့်သုံးမည်)'
                        : 'Admin Panel API Key Pool (Auto-Rotate Active)'
                      : hasOwnKeyNow
                        ? uiLang === 'my'
                          ? `Settings မှ ကိုယ်ပိုင် Gemini API Key ${ownKeyCount} ခုဖြင့် အလိုအလျောက်လှည့်သုံးမည်`
                          : `Using your ${ownKeyCount} Gemini API key(s) from Settings (Auto-Rotate)`
                        : uiLang === 'my'
                          ? 'Settings ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပြီးမှ စတင်ပါ'
                          : 'Add your own Gemini API Key in Settings to start'}
                  </span>
                </div>
              );
            })()}

            {/* Validation / Runtime Errors */}
            {validationError && (
              <div
                role="alert"
                data-testid="orig-recap-validation-error"
                className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-200"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                <span>{validationError}</span>
              </div>
            )}

            {runtimeError && (
              <div
                role="alert"
                data-testid="orig-recap-runtime-error"
                className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300"
              >
                <XCircle className="mt-0.5 size-4 shrink-0 text-red-500" />
                <span>{runtimeError}</span>
              </div>
            )}

            {/* Primary Action Button */}
            <button
              type="button"
              data-testid="run-original-recap-btn"
              onClick={handleRunDirectorFlow}
              disabled={isRunning}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-amber-500 hover:bg-amber-400 active:scale-[0.99] px-5 py-3 text-sm font-extrabold text-slate-950 transition-all cursor-pointer disabled:opacity-60"
            >
              {isRunning ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  <span>
                    {currentHeadingLabel} · {progressPercent}%
                  </span>
                </>
              ) : (
                <>
                  <Play className="size-4 fill-slate-950" />
                  <span>
                    {uiLang === 'my'
                      ? 'Pro Director Flow စတင်မည်'
                      : 'Start Pro Director Flow'}
                  </span>
                </>
              )}
            </button>
            </>
            )}
          </section>
        </div>

        {/* Bottom Progress Section while Running or on Error (Hidden once completed so only 1 top video appears) */}
        {showProgressCard && (
          <section
            aria-label="Recap Progress"
            className="mt-5 space-y-4"
          >
            {/* Live Screenshot-Matched Progress Card */}
            <div
              ref={progressCardRef}
              data-testid="director-flow-progress-card"
              className="rounded-2xl border border-stone-200/90 dark:border-slate-800/80 bg-white dark:bg-[#0D1117] p-5 space-y-4"
            >
              {/* Top Row: Spinner + Current Short Stage + File Meta + Big % */}
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 shrink-0">
                    {isRunning ? (
                      <Loader2 className="size-5 animate-spin text-amber-500" />
                    ) : failedStage || runtimeError ? (
                      <XCircle className="size-5 text-red-500" />
                    ) : progressPercent === 100 ? (
                      <CheckCircle2 className="size-5 text-emerald-500" />
                    ) : (
                      <div className="size-5 rounded-full border-2 border-stone-300 dark:border-slate-700" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-extrabold tracking-tight text-stone-900 dark:text-white">
                      {currentHeadingLabel}
                    </h3>
                    <p className="mt-0.5 truncate text-xs text-stone-500 dark:text-slate-400">
                      {selectedVideoFile ? selectedVideoFile.name : 'Source Video'}
                      {' · '}Pro Director{' · '}
                      {aspectRatio === 'original' ? 'Original' : aspectRatio}
                    </p>
                  </div>
                </div>

                <span
                  data-testid="director-progress-percent"
                  className="shrink-0 font-mono text-2xl font-extrabold tabular-nums text-amber-600 dark:text-amber-400"
                >
                  {progressPercent}%
                </span>
              </div>

              {/* Smooth Horizontal Progress Bar */}
              <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200/90 dark:bg-slate-800">
                <div
                  data-testid="director-progress-bar-fill"
                  className={`h-full rounded-full transition-all duration-300 ${
                    failedStage || runtimeError
                      ? 'bg-red-500'
                      : progressPercent === 100
                        ? 'bg-emerald-500'
                        : 'bg-amber-500'
                  }`}
                  style={{ width: `${Math.max(isRunning ? 4 : 0, progressPercent)}%` }}
                />
              </div>

              {/* Elapsed Timer & Step Ratio */}
              <div className="flex items-center justify-between text-xs text-stone-500 dark:text-slate-400">
                <span className="font-mono tabular-nums">
                  Elapsed {Math.floor(elapsedSec / 60)}:{String(elapsedSec % 60).padStart(2, '0')}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  {completedStagesCount} / {stages.length}
                </span>
              </div>

              {/* Live Worker Pool Telemetry */}
              {isRunning && workerProgress && (
                <div
                  data-testid="director-worker-progress"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/20 bg-amber-500/8 px-3 py-2 text-[11px]"
                >
                  <span className="flex items-center gap-2 truncate font-medium text-amber-800 dark:text-amber-200">
                    {workerProgress.running > 0 && (
                      <span className="inline-block size-2 shrink-0 rounded-full bg-amber-500 animate-pulse" />
                    )}
                    <span className="truncate">{workerProgress.message || workerProgress.stage}</span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums font-semibold text-stone-600 dark:text-slate-300">
                    {workerProgress.stage === 'RENDER' &&
                    workerProgress.total === 100 &&
                    (workerProgress.message || '').includes('%')
                      ? `${workerProgress.running > 0 ? 'Encoding' : 'Done'} · ${workerProgress.percent}%`
                      : `Running ${workerProgress.running} · Queued ${workerProgress.queued} · ${workerProgress.completed}/${workerProgress.total}`}
                  </span>
                </div>
              )}

              {/* Single-Column Concise Checklist (Step-by-step green checkmarks) */}
              <div className="space-y-1 pt-1" data-testid="director-stage-checklist">
                {stages.map((stage) => {
                  const isDone = stage.status === 'completed';
                  const isActive = stage.status === 'running';
                  const isErr = stage.status === 'error';
                  const shortLabel = getShortStageLabel(stage.key, stage.label);

                  return (
                    <div
                      key={stage.key}
                      data-testid={`director-stage-${stage.step}`}
                      data-status={stage.status}
                      className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 transition-colors ${
                        isActive
                          ? 'bg-amber-500/12 text-stone-900 dark:text-white font-bold'
                          : isDone
                            ? 'text-stone-800 dark:text-slate-200 font-medium'
                            : isErr
                              ? 'bg-red-500/10 text-red-700 dark:text-red-300 font-semibold'
                              : 'text-stone-400 dark:text-slate-500'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="shrink-0">
                          {isDone ? (
                            <CheckCircle2 className="size-4 text-emerald-500" />
                          ) : isActive ? (
                            <span className="flex size-4 items-center justify-center rounded-full border-2 border-amber-500">
                              <span className="size-1.5 rounded-full bg-amber-500" />
                            </span>
                          ) : isErr ? (
                            <XCircle className="size-4 text-red-500" />
                          ) : (
                            <span className="block size-4 rounded-full border border-stone-300 dark:border-slate-700" />
                          )}
                        </span>
                        <span className="truncate text-xs">
                          {isActive && stage.detail ? stage.detail : shortLabel}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums opacity-70">
                        {isDone ? '✓' : isActive ? '...' : `${stage.step}`}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Keep Page Open Notice while Running */}
              {isRunning && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
                  <span>
                    {uiLang === 'my'
                      ? 'ဗီဒီယိုထုတ်လုပ်နေစဉ် ဒီစာမျက်နှာကို ဖွင့်ထားပေးပါ။ ပြီးဆုံးတာနဲ့ တိုက်ရိုက် Save နိုင်ပါပြီ။'
                      : 'Keep this page open while your video is being generated. You can download it immediately once complete.'}
                  </span>
                </div>
              )}

              {/* Collapsible Details (log) + Cancel / Close Button */}
              <div className="space-y-2 pt-1 border-t border-stone-200/70 dark:border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setShowLogs((v) => !v)}
                  className="flex min-h-[40px] w-full items-center justify-between rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#111722] px-3.5 py-2 text-xs font-semibold text-stone-700 dark:text-slate-200 hover:border-stone-300 dark:hover:border-slate-700 cursor-pointer"
                >
                  <span>
                    {uiLang === 'my' ? 'အသေးစိတ်မှတ်တမ်း (Log)' : 'Details (log)'}
                    {logs.length > 0 ? ` (${logs.length})` : ''}
                  </span>
                  <ChevronDown
                    className={`size-4 text-stone-400 transition-transform ${showLogs ? 'rotate-180' : ''}`}
                  />
                </button>

                {showLogs && (
                  <div className="max-h-44 overflow-y-auto rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-950 p-3 font-mono text-[11px] leading-relaxed text-slate-300 space-y-1">
                    {logs.length === 0 ? (
                      <p className="text-slate-500">
                        {uiLang === 'my' ? 'မှတ်တမ်း မရှိသေးပါ။' : 'No activity logs yet.'}
                      </p>
                    ) : (
                      logs.map((line, i) => <div key={i}>{line}</div>)
                    )}
                  </div>
                )}

                {isRunning ? (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="director-pause-resume-btn"
                      onClick={handleTogglePauseRun}
                      disabled={!activeJobIdRef.current}
                      className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-xs font-bold text-amber-700 dark:text-amber-300 hover:bg-amber-500/18 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isPaused ? (
                        <Play className="size-3.5 fill-current" />
                      ) : (
                        <Pause className="size-3.5" />
                      )}
                      <span>
                        {isPaused
                          ? uiLang === 'my'
                            ? 'ပြန်စမည် (Resume)'
                            : 'Resume'
                          : uiLang === 'my'
                            ? 'ခေတ္တရပ်မည် (Pause)'
                            : 'Pause'}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="director-cancel-btn"
                      onClick={handleCancelRun}
                      className="flex min-h-[42px] items-center justify-center rounded-xl border border-red-500/35 bg-red-500/8 text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-500/15 transition-colors cursor-pointer"
                    >
                      {uiLang === 'my' ? 'ရပ်တန့်မည် (Cancel)' : 'Cancel'}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleResetProgressView}
                    className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#111722] text-xs font-semibold text-stone-700 dark:text-slate-200 hover:border-amber-500/60 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="size-3.5" />
                    <span>{uiLang === 'my' ? 'ပိတ်ပြီး တည်းဖြတ်မှုသို့ပြန်သွားမည်' : 'Close & Return to Editor'}</span>
                  </button>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
