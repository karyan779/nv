import React, { useMemo, useRef, useState } from 'react';
import {
  Award,
  Check,
  ChevronDown,
  Image as ImageIcon,
  Loader2,
  Moon,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  Sun,
  Trash2,
  Type,
  Volume2,
  ArrowRight,
  Film,
  Lock
} from 'lucide-react';
import {
  BURMESE_FONT_STYLES,
  CAPTION_COLOR_PRESETS,
  DEFAULT_DEEPRECAP_EDIT_CONFIG,
  FREE_BURMESE_FONT_ID,
  calculateSubtitleScalePercent,
  resolveBurmeseFontMeta,
  type AntiCopyrightEffects,
  type AspectRatioMode,
  type BlurRegion,
  type BlurStyleMode,
  type BrandGridPos,
  type BurmeseFontStyle,
  type DeepRecapEditConfig,
  type FocusAnchor,
  type SubtitleCue,
  type SubtitleOverlayConfig,
  type SubtitleStyleMode
} from '../utils/recapEngine';
import { playUiSound } from '../utils/soundEffects';
import { CanvasVideoEditor } from './CanvasVideoEditor';
import { CapCutFilterGrid } from './CapCutFilterGrid';
import { CopyrightTimedOverlaysPanel } from './CopyrightTimedOverlaysPanel';
import {
  DEFAULT_DUB_EDIT_SETTINGS,
  type DubEditSettings,
  type DubScriptSegment
} from '../dubVideoRecap/types';

type EditStudioTab = 'video' | 'captions' | 'effects' | 'audio';
type BlurDropdownMode = 'off' | 'auto' | 'frosted' | 'simple';

const SUBTITLE_BOX_COLOR_PRESETS: ReadonlyArray<{ id: string; label: string; hex: string }> = [
  { id: 'black', label: 'Black', hex: '#000000' },
  { id: 'navy', label: 'Navy', hex: '#0F172A' },
  { id: 'crimson', label: 'Crimson', hex: '#991B1B' },
  { id: 'amber', label: 'Amber', hex: '#92400E' },
  { id: 'teal', label: 'Teal', hex: '#115E59' },
  { id: 'plum', label: 'Plum', hex: '#581C87' }
];

const NINE_GRID_POSITIONS: ReadonlyArray<BrandGridPos> = [
  'tl',
  'tc',
  'tr',
  'ml',
  'mc',
  'mr',
  'bl',
  'bc',
  'br'
];

function boxHexToRgbaCss(hex: string | undefined, alpha = 0.86): string {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return `rgba(0, 0, 0, ${alpha})`;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

async function processLogoFileToSquarePng(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read logo file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas not supported'));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

async function processIntroThumbnailToJpeg(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read thumbnail image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const outW = Math.max(2, Math.round((img.width * scale) / 2) * 2);
        const outH = Math.max(2, Math.round((img.height * scale) / 2) * 2);
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas not supported'));
          return;
        }
        ctx.drawImage(img, 0, 0, outW, outH);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

const CompactNineGridPicker: React.FC<{
  value: BrandGridPos;
  onChange: (pos: BrandGridPos) => void;
  disabled?: boolean;
}> = ({ value, onChange, disabled }) => (
  <div className="grid grid-cols-3 gap-0.5 rounded-lg border border-stone-200 bg-stone-100 p-0.5 dark:border-slate-700 dark:bg-[#0D1117]">
    {NINE_GRID_POSITIONS.map((pos) => {
      const active = value === pos;
      return (
        <button
          key={pos}
          type="button"
          disabled={disabled}
          aria-label={`Position ${pos}`}
          onClick={() => {
            playUiSound('select');
            onChange(pos);
          }}
          className={`size-4 rounded-[3px] transition-colors cursor-pointer disabled:opacity-40 ${
            active
              ? 'bg-amber-500'
              : 'bg-white hover:bg-amber-500/30 dark:bg-slate-800 dark:hover:bg-amber-500/30'
          }`}
        />
      );
    })}
  </div>
);

const StudioSwitch: React.FC<{
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
}> = ({ checked, onCheckedChange, disabled, ariaLabel, testId }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    data-testid={testId}
    disabled={disabled}
    onClick={() => {
      if (disabled) return;
      playUiSound('select');
      onCheckedChange(!checked);
    }}
    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50 ${
      checked ? 'bg-amber-500' : 'bg-stone-300 dark:bg-slate-700'
    }`}
  >
    <span
      className={`pointer-events-none block size-5 rounded-full bg-white shadow-sm transition-transform ${
        checked ? 'translate-x-5' : 'translate-x-0'
      }`}
    />
  </button>
);

export interface DubVideoEditStudioProps {
  uiLang: 'my' | 'en';
  videoFileUrl: string | null;
  voiceoverAudioUrl?: string | null;
  videoDurationSec: number;
  script: DubScriptSegment[];
  editSettings: DubEditSettings;
  onChangeEditSettings: React.Dispatch<React.SetStateAction<DubEditSettings>>;
  onSaveEdits: () => Promise<void> | void;
  onPrimaryContinue?: () => Promise<void> | void;
  primaryContinueLabel?: string;
  primaryContinueKind?: 'recap' | 'render';
  isSaving?: boolean;
  disabled?: boolean;
  isRendering?: boolean;
  renderProgress?: number;
  renderMessage?: string;
  isFreeTier?: boolean;
  onUpgradeClick?: () => void;
}

export const DubVideoEditStudio: React.FC<DubVideoEditStudioProps> = ({
  uiLang,
  videoFileUrl,
  voiceoverAudioUrl = null,
  videoDurationSec,
  script,
  editSettings,
  onChangeEditSettings,
  onSaveEdits,
  onPrimaryContinue,
  primaryContinueLabel,
  primaryContinueKind = 'recap',
  isSaving = false,
  disabled = false,
  isRendering = false,
  renderProgress = 0,
  renderMessage = '',
  isFreeTier = false,
  onUpgradeClick
}) => {
  const isMy = uiLang === 'my';
  const [activeTab, setActiveTab] = useState<EditStudioTab>('video');
  const [isOverlayEditMode, setIsOverlayEditMode] = useState<boolean>(false);
  const [isBrandCardOpen, setIsBrandCardOpen] = useState<boolean>(false);
  const [samplePreviewLight, setSamplePreviewLight] = useState<boolean>(false);
  const [previewCurrentTimeSec, setPreviewCurrentTimeSec] = useState<number>(0);
  const [loadedDurationSec, setLoadedDurationSec] = useState<number>(videoDurationSec || 60);
  const [externalSeekRequest, setExternalSeekRequest] = useState<{ sec: number; seq: number } | null>(
    null
  );
  const [showThumbPreviewOnStage, setShowThumbPreviewOnStage] = useState<boolean>(false);
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);
  const introThumbInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveDuration = Math.max(
    1,
    videoDurationSec > 0 ? videoDurationSec : loadedDurationSec > 0 ? loadedDurationSec : 60
  );

  // Normalized sub-configs derived from DubEditSettings
  const effectiveBlurRegions: BlurRegion[] = useMemo(() => {
    if (Array.isArray(editSettings.blurRegions) && editSettings.blurRegions.length > 0) {
      return editSettings.blurRegions;
    }
    if (editSettings.blurEnabled && editSettings.blurBox) {
      return [
        {
          id: 'blur-main',
          x: editSettings.blurBox.xPct,
          y: editSettings.blurBox.yPct,
          width: editSettings.blurBox.widthPct,
          height: editSettings.blurBox.heightPct,
          blurStrength: 24
        }
      ];
    }
    return [];
  }, [editSettings.blurEnabled, editSettings.blurRegions, editSettings.blurBox]);

  const blurStyle: BlurStyleMode = editSettings.blurStyle === 'simple' ? 'simple' : 'frosted';
  const blurDropdownValue: BlurDropdownMode = !editSettings.blurEnabled
    ? 'off'
    : editSettings.blurStyle === 'simple'
      ? 'simple'
      : 'frosted';

  const coverSubtitleBand = editSettings.coverSubtitleBand || DEFAULT_DUB_EDIT_SETTINGS.coverSubtitleBand!;
  const watermarkText = useMemo(
    () => ({
      ...(DEFAULT_DUB_EDIT_SETTINGS.watermarkConfig!),
      ...(editSettings.watermarkConfig || {}),
      enabled:
        editSettings.watermarkConfig !== undefined
          ? editSettings.watermarkConfig.enabled
          : editSettings.watermarkEnabled,
      text:
        editSettings.watermarkConfig !== undefined
          ? editSettings.watermarkConfig.text
          : editSettings.watermarkText,
      opacity:
        editSettings.watermarkConfig !== undefined
          ? editSettings.watermarkConfig.opacity
          : editSettings.watermarkOpacity
    }),
    [editSettings.watermarkConfig, editSettings.watermarkEnabled, editSettings.watermarkText, editSettings.watermarkOpacity]
  );

  const brandLogo = useMemo(
    () => ({
      ...(DEFAULT_DUB_EDIT_SETTINGS.brandLogo!),
      ...(editSettings.brandLogo || {})
    }),
    [editSettings.brandLogo]
  );

  const introThumbnail = useMemo(
    () => ({
      ...(DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
      ...(editSettings.introThumbnail || {})
    }),
    [editSettings.introThumbnail]
  );

  // Convert DubEditSettings -> DeepRecapEditConfig for CanvasVideoEditor & CopyrightTimedOverlaysPanel
  const liveDeepEditConfig: DeepRecapEditConfig = useMemo(
    () => ({
      ...DEFAULT_DEEPRECAP_EDIT_CONFIG,
      fitMode: editSettings.fitMode || 'pad',
      focus: editSettings.focus || 'center',
      padSize: editSettings.padSize ?? 1.0,
      padX: editSettings.padX ?? 0,
      padY: editSettings.padY ?? 0,
      frameZoom: editSettings.frameZoom ?? 100,
      coverSubtitleBand,
      watermarkText,
      brandLogo,
      captionTextColor: editSettings.subtitleTextColor || '',
      captionOutlineWidth: editSettings.captionOutlineWidth ?? 3,
      timedBlurs: (editSettings.timedBlurs || []).map((tb) => ({
        id: tb.id,
        x: tb.xPct,
        y: tb.yPct,
        width: tb.widthPct,
        height: tb.heightPct,
        blurStrength: tb.blurStrength ?? 24,
        startSec: Number((tb.startMs / 1000).toFixed(2)),
        endSec: Number((tb.endMs / 1000).toFixed(2))
      })),
      timedTexts: (editSettings.timedTexts || []).map((tt) => ({
        id: tt.id,
        text: tt.text,
        x: tt.xPct,
        y: tt.yPct,
        fontSize: tt.fontSize,
        color: tt.color,
        bgColor: tt.bgColor || '',
        startSec: Number((tt.startMs / 1000).toFixed(2)),
        endSec: Number((tt.endMs / 1000).toFixed(2))
      }))
    }),
    [editSettings, coverSubtitleBand, watermarkText, brandLogo]
  );

  const handleDeepEditConfigChange: React.Dispatch<React.SetStateAction<DeepRecapEditConfig>> = (
    updater
  ) => {
    const nextDeep = typeof updater === 'function' ? updater(liveDeepEditConfig) : updater;
    onChangeEditSettings((prev) => ({
      ...prev,
      fitMode: nextDeep.fitMode,
      focus: nextDeep.focus,
      padSize: nextDeep.padSize,
      padX: nextDeep.padX,
      padY: nextDeep.padY,
      frameZoom: nextDeep.frameZoom,
      coverSubtitleBand: { ...nextDeep.coverSubtitleBand },
      watermarkConfig: { ...nextDeep.watermarkText },
      watermarkEnabled: nextDeep.watermarkText.enabled,
      watermarkText: nextDeep.watermarkText.text,
      watermarkOpacity: nextDeep.watermarkText.opacity,
      brandLogo: { ...nextDeep.brandLogo },
      subtitleTextColor: nextDeep.captionTextColor,
      captionOutlineWidth: nextDeep.captionOutlineWidth,
      timedBlurs: (nextDeep.timedBlurs || []).map((tb) => ({
        id: tb.id,
        startMs: Math.round(tb.startSec * 1000),
        endMs: Math.round(tb.endSec * 1000),
        xPct: tb.x,
        yPct: tb.y,
        widthPct: tb.width,
        heightPct: tb.height,
        blurStrength: tb.blurStrength
      })),
      timedTexts: (nextDeep.timedTexts || []).map((tt) => ({
        id: tt.id,
        startMs: Math.round(tt.startSec * 1000),
        endMs: Math.round(tt.endSec * 1000),
        text: tt.text,
        xPct: tt.x,
        yPct: tt.y,
        fontSize: tt.fontSize,
        color: tt.color,
        bgColor: tt.bgColor || ''
      }))
    }));
  };

  const liveSubtitleConfig: SubtitleOverlayConfig = useMemo(
    () => ({
      enabled: editSettings.burnInSubtitles,
      style: editSettings.subtitleStyle || 'box_black',
      fontStyle: editSettings.subtitleFontStyle || 'Yati_Round',
      subtitleLanguage: 'my',
      boxColor: editSettings.subtitleBoxColor || '#000000',
      x: editSettings.subtitlePositionX ?? 50,
      y: editSettings.subtitlePositionY ?? 82,
      fontSize: editSettings.subtitleFontSize ?? 40,
      maxWidth: 92,
      samplePreviewLight
    }),
    [editSettings, samplePreviewLight]
  );

  const liveEffects: AntiCopyrightEffects = useMemo(
    () => ({
      outputHD: editSettings.outputHD,
      zoom: editSettings.zoom,
      mirror: editSettings.mirror,
      colorShift: Boolean(editSettings.colorShift),
      colorShiftPreset: editSettings.colorShiftPreset || 'capcut_4k',
      crop: Boolean(editSettings.crop),
      grain: Boolean(editSettings.grain),
      pitchShift: Boolean(editSettings.pitchShift)
    }),
    [editSettings]
  );

  const previewCues: SubtitleCue[] = useMemo(
    () =>
      (script || []).map((s) => ({
        id: String(s.id),
        start_ms: s.startMs,
        end_ms: s.endMs,
        text: s.text
      })),
    [script]
  );

  const activeFontMeta = resolveBurmeseFontMeta(editSettings.subtitleFontStyle || 'Yati_Round');
  const scalePercent = calculateSubtitleScalePercent(editSettings.subtitleFontSize || 40);

  return (
    <div
      data-testid="dub-video-edit-studio"
      className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start"
    >
      {/* LEFT / TOP (7 cols): Interactive Live Paid Mod CanvasVideoEditor Stage */}
      <div className="lg:col-span-7 flex flex-col gap-3 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#10151F] p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Film className="size-4 text-amber-500 shrink-0" />
            <span className="text-xs font-bold text-stone-900 dark:text-white truncate">
              {isMy ? 'Live Video Edit Preview (Paid Studio)' : 'Live Video Edit Preview (Paid Studio)'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {introThumbnail.enabled && introThumbnail.dataUrl && (
              <button
                type="button"
                onClick={() => {
                  playUiSound('tap');
                  setShowThumbPreviewOnStage((v) => !v);
                }}
                data-testid="dub-edit-toggle-thumb-preview"
                className={`min-h-[32px] whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                  showThumbPreviewOnStage
                    ? 'border-teal-500 bg-teal-600 text-white'
                    : 'border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] text-stone-700 dark:text-slate-200 hover:border-teal-500/60'
                }`}
              >
                {showThumbPreviewOnStage
                  ? isMy
                    ? '✓ Video ပြန်ကြည့်'
                    : '✓ Show Video'
                  : isMy
                    ? 'Thumbnail ကြည့်'
                    : 'Preview Cover'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                playUiSound('tap');
                setIsOverlayEditMode((v) => !v);
              }}
              className={`min-h-[32px] whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                isOverlayEditMode
                  ? 'border-amber-500 bg-amber-500 text-slate-950'
                  : 'border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] text-stone-700 dark:text-slate-200 hover:border-amber-500/60'
              }`}
            >
              {isOverlayEditMode
                ? isMy
                  ? '✓ Drag Mode ပြီးပြီ'
                  : '✓ Done Dragging'
                : isMy
                  ? 'Blur / စာတန်း ဆွဲချိန်မယ်'
                  : 'Drag Overlays'}
            </button>
          </div>
        </div>

        {showThumbPreviewOnStage && introThumbnail.enabled && introThumbnail.dataUrl ? (
          <div className="relative overflow-hidden rounded-xl border border-teal-500/40 bg-black flex items-center justify-center min-h-[260px] max-h-[420px]">
            <div
              className={`relative overflow-hidden bg-black flex items-center justify-center ${
                editSettings.aspectRatio === '9:16'
                  ? 'aspect-[9/16] h-[380px]'
                  : editSettings.aspectRatio === '4:5'
                    ? 'aspect-[4/5] h-[360px]'
                    : editSettings.aspectRatio === '1:1'
                      ? 'aspect-square h-[340px]'
                      : 'aspect-video w-full'
              }`}
            >
              {introThumbnail.fitMode === 'contain' && (
                <img
                  src={introThumbnail.dataUrl}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full object-cover blur-lg scale-110 opacity-65"
                />
              )}
              <img
                src={introThumbnail.dataUrl}
                alt="Intro Thumbnail Preview"
                className={`relative z-10 h-full w-full ${
                  introThumbnail.fitMode === 'contain' ? 'object-contain' : 'object-cover'
                }`}
              />
              <span className="absolute top-2.5 left-2.5 z-20 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[10px] font-bold text-teal-300">
                0:00 INTRO THUMBNAIL · {introThumbnail.durationSec.toFixed(1)}s
              </span>
            </div>
          </div>
        ) : null}

        <CanvasVideoEditor
          videoFileUrl={videoFileUrl}
          demoScene="cyberpunk"
          videoDuration={effectiveDuration}
          onDurationLoaded={(sec) => {
            if (Number.isFinite(sec) && sec > 0) setLoadedDurationSec(sec);
          }}
          aspectRatio={editSettings.aspectRatio || 'original'}
          blurEnabled={editSettings.blurEnabled}
          blurStyle={blurStyle}
          blurRegions={effectiveBlurRegions}
          onChangeBlurRegions={(regions) => {
            const first = regions[0];
            onChangeEditSettings((prev) => ({
              ...prev,
              blurEnabled: regions.length > 0 ? prev.blurEnabled : false,
              blurRegions: regions,
              blurBox: first
                ? {
                    xPct: first.x,
                    yPct: first.y,
                    widthPct: first.width,
                    heightPct: first.height
                  }
                : prev.blurBox
            }));
          }}
          onEnableBlur={() =>
            onChangeEditSettings((prev) => ({
              ...prev,
              blurEnabled: true
            }))
          }
          subtitleConfig={liveSubtitleConfig}
          onChangeSubtitleConfig={(cfg) => {
            setSamplePreviewLight(cfg.samplePreviewLight);
            onChangeEditSettings((prev) => ({
              ...prev,
              burnInSubtitles: cfg.enabled,
              subtitleStyle: cfg.style,
              subtitleFontStyle: cfg.fontStyle,
              subtitleBoxColor: cfg.boxColor || '#000000',
              subtitlePositionX: cfg.x,
              subtitlePositionY: cfg.y,
              subtitleFontSize: cfg.fontSize
            }));
          }}
          effects={liveEffects}
          editConfig={liveDeepEditConfig}
          onChangeEditConfig={handleDeepEditConfigChange}
          externalSeekRequest={externalSeekRequest}
          onCurrentTimeChange={setPreviewCurrentTimeSec}
          cues={previewCues}
          targetLanguage="my"
          voiceoverAudioUrl={voiceoverAudioUrl}
          hasMuxedAudio={false}
          isOverlayEditMode={isOverlayEditMode}
          onToggleOverlayEditMode={setIsOverlayEditMode}
          onRemoveVideo={() => {}}
          isRendering={isRendering}
          renderProgress={renderProgress}
          renderMessage={renderMessage}
        />

        <p className="text-[11px] leading-relaxed text-stone-500 dark:text-slate-400">
          {isMy
            ? 'ဗီဒီယိုပေါ်မှာ Blur Box၊ Timed Text နဲ့ စာတန်းထိုးနေရာတွေကို လက်နဲ့တိုက်ရိုက်ဆွဲရွှေ့/အကြီးအသေးချိန်နိုင်ပါတယ်။ ခုပြင်ထားသမျှအားလုံး Final MP4 ထုတ်တဲ့အခါ တစ်ထပ်တည်းပါဝင်ပါမယ်။'
            : 'Drag & resize Blur boxes, Timed Texts, and Subtitles directly on the stage. Every edit shown here renders 1:1 into your final MP4.'}
        </p>
      </div>

      {/* RIGHT / BOTTOM (5 cols): Full Paid Mod 4-Tab Studio Controls */}
      <div className="lg:col-span-5 flex flex-col gap-3">
        {/* 4-Tab Segmented Bar */}
        <div
          role="tablist"
          aria-label="Paid Mod Edit Sections"
          className="flex items-center justify-between gap-1 rounded-xl border border-stone-200/90 bg-[#EFECE5] p-1 dark:border-slate-800 dark:bg-[#141B24]"
        >
          {(
            [
              { id: 'video', label: 'VIDEO SIZE' },
              { id: 'captions', label: 'Captions' },
              { id: 'effects', label: 'Copyright FX' },
              { id: 'audio', label: 'Audio' }
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`dub-edit-tab-${tab.id}`}
                onClick={() => {
                  playUiSound('select');
                  setActiveTab(tab.id);
                }}
                className={`flex min-h-[36px] flex-1 cursor-pointer items-center justify-center rounded-lg px-2 text-[10.5px] tracking-tight whitespace-nowrap shrink-0 transition-all ${
                  active
                    ? 'bg-white font-bold text-stone-900 shadow-xs ring-1 ring-black/[0.04] dark:bg-[#1E293B] dark:text-amber-300 dark:ring-amber-400/20'
                    : 'font-medium text-stone-500 hover:text-stone-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: VIDEO SIZE · Aspect Ratio, Fit Mode, Pad Size/X/Y, Focus, Frame Zoom, Blur Watermark, Subtitle Cover Band */}
        {activeTab === 'video' && (
          <div
            data-testid="dub-edit-panel-video"
            className="flex flex-col gap-3.5 rounded-2xl border border-stone-200/80 bg-white p-3.5 dark:border-slate-800/90 dark:bg-[#111720]"
          >
            {/* Aspect Ratio */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-stone-600 dark:text-slate-300">
                  {isMy ? 'ဗီဒီယိုအချိုး (Aspect Ratio)' : 'Aspect Ratio'}
                </span>
                <span className="font-mono text-[10px] font-semibold text-stone-400 dark:text-slate-500">
                  {editSettings.aspectRatio === 'original' ? 'Auto' : editSettings.aspectRatio}
                </span>
              </div>
              <select
                data-testid="dub-edit-aspect-select"
                disabled={disabled}
                value={editSettings.aspectRatio}
                onChange={(e) => {
                  playUiSound('select');
                  const nextRatio = e.target.value as AspectRatioMode;
                  onChangeEditSettings((prev) => ({
                    ...prev,
                    aspectRatio: nextRatio,
                    // Re-center and calibrate subtitle size/Y per ratio so captions fill cleanly without border overflow
                    subtitlePositionX: 50,
                    subtitlePositionY: Math.max(16, Math.min(82, prev.subtitlePositionY ?? 82)),
                    subtitleFontSize:
                      nextRatio === '16:9'
                        ? Math.min(44, prev.subtitleFontSize || 40)
                        : nextRatio === '1:1'
                          ? Math.min(46, prev.subtitleFontSize || 40)
                          : prev.subtitleFontSize || 40
                  }));
                }}
                className="h-10 w-full rounded-xl border border-stone-200/90 bg-white px-3 text-xs font-medium text-stone-900 outline-none focus:border-amber-500 cursor-pointer dark:border-slate-700/80 dark:bg-[#151C26] dark:text-white"
              >
                <option value="original">Auto (Original)</option>
                <option value="9:16">9:16 (Portrait / TikTok)</option>
                <option value="4:5">4:5 (Instagram / FB Portrait)</option>
                <option value="1:1">1:1 (Square)</option>
                <option value="16:9">16:9 (Landscape / YouTube)</option>
              </select>
              <p className="text-[10.5px] leading-relaxed text-stone-500 dark:text-slate-400">
                {isMy
                  ? 'Ratio ပြောင်းတိုင်း စာတန်းထိုးကို ဗီဒီယိုဘောင်အတွင်း အပြည့်အဝ ဘောင်မကျော်အောင် အလိုလိုချိန်ညှိပေးပါတယ်။'
                  : 'Subtitles automatically fit cleanly inside the selected ratio frame with zero border overflow.'}
              </p>
            </div>

            {/* Intro Thumbnail (Prepended at 0:00 of Video) */}
            <div
              data-testid="dub-edit-intro-thumb-section"
              className="flex flex-col gap-2.5 border-t border-stone-200/70 pt-3 dark:border-slate-800"
            >
              <input
                ref={introThumbInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const dataUrl = await processIntroThumbnailToJpeg(file);
                    playUiSound('success');
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      introThumbnail: {
                        ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                        enabled: true,
                        dataUrl
                      }
                    }));
                  } catch {
                    playUiSound('blocked');
                  }
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ImageIcon className="size-3.5 text-teal-500 shrink-0" />
                  <div className="min-w-0">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-800 dark:text-slate-200 truncate">
                      <span className="truncate">
                        {isMy ? 'Video ရှေ့ဆုံး Thumbnail ထည့်မည်' : 'Intro Thumbnail (0:00 Cover)'}
                      </span>
                      {isFreeTier && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-600 dark:text-amber-300">
                          <Lock className="size-2.5" /> Paid
                        </span>
                      )}
                    </span>
                    <span className="block text-[10px] text-stone-400 dark:text-slate-500 truncate">
                      {isMy
                        ? 'ဗီဒီယိုစစချင်း 0:00 မှာ Cover ပုံထည့်ပေးမည်'
                        : 'Prepends cover image at 0:00 without drifting voice sync'}
                    </span>
                  </div>
                </div>
                <StudioSwitch
                  ariaLabel="Intro Thumbnail"
                  testId="dub-edit-intro-thumb-switch"
                  disabled={disabled || isFreeTier}
                  checked={!isFreeTier && Boolean(introThumbnail.enabled)}
                  onCheckedChange={(checked) => {
                    if (isFreeTier) return;
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      introThumbnail: {
                        ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                        enabled: checked
                      }
                    }));
                    if (!checked) setShowThumbPreviewOnStage(false);
                  }}
                />
              </div>

              {!isFreeTier && introThumbnail.enabled && (
                <div className="space-y-2.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#0D1117] p-2.5">
                  <div className="flex items-center gap-2.5">
                    {introThumbnail.dataUrl ? (
                      <img
                        src={introThumbnail.dataUrl}
                        alt="Intro Thumbnail"
                        className="h-14 w-20 shrink-0 rounded-lg border border-stone-200 dark:border-slate-700 object-cover bg-black"
                      />
                    ) : (
                      <div className="flex h-14 w-20 shrink-0 items-center justify-center rounded-lg border border-dashed border-stone-300 dark:border-slate-700 bg-white dark:bg-[#151C26] text-stone-400">
                        <ImageIcon className="size-5" />
                      </div>
                    )}
                    <div className="flex flex-1 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={disabled}
                        data-testid="dub-edit-intro-thumb-upload-btn"
                        onClick={() => introThumbInputRef.current?.click()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 px-2.5 text-[11px] font-bold text-slate-950 cursor-pointer disabled:opacity-50"
                      >
                        <ImageIcon className="size-3.5" />
                        <span>
                          {introThumbnail.dataUrl
                            ? isMy
                              ? 'ပုံပြောင်းမည်'
                              : 'Change Image'
                            : isMy
                              ? 'Thumbnail ပုံရွေးမည်'
                              : 'Upload Thumbnail'}
                        </span>
                      </button>
                      {introThumbnail.dataUrl && (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            setShowThumbPreviewOnStage(false);
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              introThumbnail: {
                                ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                                dataUrl: undefined,
                                enabled: false
                              }
                            }));
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-500/30 px-2 text-[11px] font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                        >
                          <Trash2 className="size-3" />
                          <span>{isMy ? 'ဖျက်' : 'Remove'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Thumbnail Duration Selector */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="text-stone-500 dark:text-slate-400">
                        {isMy ? 'Thumbnail ပြချိန်' : 'Display Duration'}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                        {(introThumbnail.durationSec ?? 1.5).toFixed(1)}s
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {[0.2, 1.0, 1.5, 2.0, 3.0].map((sec) => {
                        const active = Math.abs((introThumbnail.durationSec ?? 1.5) - sec) < 0.05;
                        return (
                          <button
                            key={sec}
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              playUiSound('select');
                              onChangeEditSettings((prev) => ({
                                ...prev,
                                introThumbnail: {
                                  ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                                  durationSec: sec
                                }
                              }));
                            }}
                            className={`h-7 rounded-lg text-[10px] font-bold tabular-nums transition-colors cursor-pointer ${
                              active
                                ? 'bg-amber-500 text-slate-950'
                                : 'border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] text-stone-600 dark:text-slate-300'
                            }`}
                          >
                            {sec === 0.2 ? '0.2s' : `${sec}s`}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Thumbnail Fit Mode */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] text-stone-500 dark:text-slate-400">
                      {isMy ? 'ပုံအနေအထား' : 'Thumbnail Fit'}
                    </span>
                    <div className="inline-flex rounded-lg border border-stone-200/80 bg-white p-0.5 dark:border-slate-700 dark:bg-[#151C26]">
                      {(
                        [
                          { id: 'cover', label: isMy ? 'ဘောင်အပြည့်' : 'Fill' },
                          { id: 'contain', label: isMy ? 'ပုံအပြည့် (Blur BG)' : 'Fit' }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            playUiSound('select');
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              introThumbnail: {
                                ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                                fitMode: opt.id
                              }
                            }));
                          }}
                          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                            (introThumbnail.fitMode || 'cover') === opt.id
                              ? 'bg-amber-500 text-slate-950 font-bold'
                              : 'text-stone-500 dark:text-slate-400'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Fit Mode, Position, Focus & Frame Zoom */}
            <div className="flex flex-col gap-2.5 border-t border-stone-200/70 pt-3 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-stone-800 dark:text-slate-200">
                    Fit Mode
                  </span>
                  <span className="text-[10px] text-stone-400 dark:text-slate-500">
                    {editSettings.fitMode === 'pad'
                      ? 'ON · Full Frame (Blur BG)'
                      : 'OFF · Fill Frame (Crop)'}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {((editSettings.padSize ?? 1) !== 1 ||
                    (editSettings.padX ?? 0) !== 0 ||
                    (editSettings.padY ?? 0) !== 0 ||
                    (editSettings.frameZoom ?? 100) !== 100) && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        playUiSound('tap');
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          padSize: 1.0,
                          padX: 0,
                          padY: 0,
                          frameZoom: 100
                        }));
                      }}
                      className="cursor-pointer text-[10px] font-semibold text-amber-600 dark:text-amber-400 hover:underline"
                    >
                      Reset
                    </button>
                  )}
                  <StudioSwitch
                    ariaLabel="Fit Mode"
                    disabled={disabled}
                    checked={editSettings.fitMode === 'pad'}
                    onCheckedChange={(checked) =>
                      onChangeEditSettings((prev) => ({
                        ...prev,
                        fitMode: checked ? 'pad' : 'crop'
                      }))
                    }
                  />
                </div>
              </div>

              {editSettings.aspectRatio !== 'original' && (
                <>
                  {editSettings.fitMode === 'pad' ? (
                    <div className="flex flex-col gap-2 pt-0.5">
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-stone-500 dark:text-slate-400">Picture size</span>
                          <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                            {(editSettings.padSize ?? 1).toFixed(2)}×
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={1.6}
                          step={0.05}
                          disabled={disabled}
                          value={editSettings.padSize ?? 1}
                          onChange={(e) =>
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              padSize: Number(e.target.value)
                            }))
                          }
                          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-stone-500 dark:text-slate-400">Move L/R</span>
                            <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                              {(editSettings.padX ?? 0) > 0
                                ? `+${editSettings.padX}`
                                : editSettings.padX ?? 0}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-100}
                            max={100}
                            step={5}
                            disabled={disabled}
                            value={editSettings.padX ?? 0}
                            onChange={(e) =>
                              onChangeEditSettings((prev) => ({
                                ...prev,
                                padX: Number(e.target.value)
                              }))
                            }
                            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                          />
                        </div>

                        <div className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-stone-500 dark:text-slate-400">Move U/D</span>
                            <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                              {(editSettings.padY ?? 0) > 0
                                ? `+${editSettings.padY}`
                                : editSettings.padY ?? 0}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-100}
                            max={100}
                            step={5}
                            disabled={disabled}
                            value={editSettings.padY ?? 0}
                            onChange={(e) =>
                              onChangeEditSettings((prev) => ({
                                ...prev,
                                padY: Number(e.target.value)
                              }))
                            }
                            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-stone-500 dark:text-slate-400">Focus</span>
                      <div className="inline-flex rounded-xl border border-stone-200/80 bg-[#FAF8F4] p-0.5 dark:border-slate-700/80 dark:bg-[#151C26]">
                        {(
                          [
                            { id: 'top', label: 'Top' },
                            { id: 'center', label: 'Center' },
                            { id: 'bottom', label: 'Bottom' }
                          ] as { id: FocusAnchor; label: string }[]
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              playUiSound('select');
                              onChangeEditSettings((prev) => ({ ...prev, focus: opt.id }));
                            }}
                            className={`cursor-pointer rounded-lg px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                              (editSettings.focus || 'center') === opt.id
                                ? 'bg-amber-500 text-slate-950'
                                : 'text-stone-500 hover:text-stone-900 dark:text-slate-400 dark:hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Frame Zoom (100% - 130%) */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-stone-500 dark:text-slate-400">Frame Zoom</span>
                  <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                    {editSettings.frameZoom ?? 100}%
                  </span>
                </div>
                <input
                  type="range"
                  min={100}
                  max={130}
                  step={5}
                  disabled={disabled}
                  value={editSettings.frameZoom ?? 100}
                  onChange={(e) =>
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      frameZoom: Number(e.target.value)
                    }))
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                />
              </div>
            </div>

            {/* Blur Watermark + Interactive Adjust */}
            <div className="flex flex-col gap-2 border-t border-stone-200/70 pt-3 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-stone-800 dark:text-slate-200">
                  {isMy ? 'Blur Watermark (လိုဂို/စာတန်း ဝါးရန်)' : 'Blur Watermark'}
                </span>
                {editSettings.blurEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      playUiSound('tap');
                      setIsOverlayEditMode((v) => !v);
                    }}
                    className="cursor-pointer rounded-lg bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                  >
                    {isOverlayEditMode ? 'Done' : 'Adjust'}
                  </button>
                )}
              </div>

              <select
                disabled={disabled}
                value={blurDropdownValue}
                onChange={(e) => {
                  playUiSound('select');
                  const next = e.target.value as BlurDropdownMode;
                  if (next === 'off') {
                    onChangeEditSettings((prev) => ({ ...prev, blurEnabled: false }));
                  } else {
                    const nextStyle: BlurStyleMode = next === 'simple' ? 'simple' : 'frosted';
                    const nextRegions =
                      effectiveBlurRegions.length > 0
                        ? effectiveBlurRegions
                        : [
                            {
                              id: `blur-${Date.now()}`,
                              x: 4,
                              y: 72,
                              width: 92,
                              height: 10,
                              blurStrength: 24
                            }
                          ];
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      blurEnabled: true,
                      blurStyle: nextStyle,
                      blurRegions: nextRegions,
                      blurBox: {
                        xPct: nextRegions[0].x,
                        yPct: nextRegions[0].y,
                        widthPct: nextRegions[0].width,
                        heightPct: nextRegions[0].height
                      }
                    }));
                    setIsOverlayEditMode(true);
                  }
                }}
                className="h-10 w-full rounded-xl border border-stone-200/90 bg-white px-3 text-xs font-medium text-stone-900 outline-none focus:border-amber-500 cursor-pointer dark:border-slate-700/80 dark:bg-[#151C26] dark:text-white"
              >
                <option value="off">Off (No Blur)</option>
                <option value="auto">Auto (Device Optimized)</option>
                <option value="frosted">Frosted Glass (iOS & Desktop)</option>
                <option value="simple">Simple Blur (Fast for Mobile)</option>
              </select>
            </div>

            {/* Full-Width Original Subtitle Cover Band */}
            <div className="flex flex-col gap-2 border-t border-stone-200/70 pt-3 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-stone-800 dark:text-slate-200">
                  {isMy ? 'မူရင်းစာတန်းဖုံး Blur ဘား (Cover Band)' : 'Subtitle Cover Band'}
                </span>
                <StudioSwitch
                  ariaLabel="Subtitle Cover Band"
                  disabled={disabled}
                  checked={coverSubtitleBand.enabled}
                  onCheckedChange={(checked) =>
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      coverSubtitleBand: { ...coverSubtitleBand, enabled: checked }
                    }))
                  }
                />
              </div>

              {coverSubtitleBand.enabled && (
                <div className="grid grid-cols-3 gap-2 pt-0.5">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-stone-500 dark:text-slate-400">Height</span>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                        {coverSubtitleBand.heightPct}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={3}
                      max={50}
                      step={1}
                      disabled={disabled}
                      value={coverSubtitleBand.heightPct}
                      onChange={(e) =>
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          coverSubtitleBand: {
                            ...coverSubtitleBand,
                            heightPct: Number(e.target.value)
                          }
                        }))
                      }
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-stone-500 dark:text-slate-400">Bottom</span>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                        {coverSubtitleBand.bottomPct}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={60}
                      step={1}
                      disabled={disabled}
                      value={coverSubtitleBand.bottomPct}
                      onChange={(e) =>
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          coverSubtitleBand: {
                            ...coverSubtitleBand,
                            bottomPct: Number(e.target.value)
                          }
                        }))
                      }
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-stone-500 dark:text-slate-400">Blur</span>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                        {coverSubtitleBand.blurStrength}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={40}
                      step={1}
                      disabled={disabled}
                      value={coverSubtitleBand.blurStrength}
                      onChange={(e) =>
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          coverSubtitleBand: {
                            ...coverSubtitleBand,
                            blurStrength: Number(e.target.value)
                          }
                        }))
                      }
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: CAPTIONS · Style, Box Color, Text Color, Outline Width, All Myanmar Stylish Fonts, Scale & Vertical Position */}
        {activeTab === 'captions' && (
          <div
            data-testid="dub-edit-panel-captions"
            className="flex flex-col gap-3 rounded-2xl border border-stone-200/80 bg-white p-3.5 dark:border-slate-800/90 dark:bg-[#111720]"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-900 dark:text-white">
                <Subtitles className="size-3.5 text-amber-500" />
                {isMy ? 'စာတန်းထိုးထည့်မည် (Captions)' : 'Burn-in Captions'}
              </span>
              <StudioSwitch
                ariaLabel="Captions"
                disabled={disabled}
                checked={editSettings.burnInSubtitles}
                onCheckedChange={(checked) =>
                  onChangeEditSettings((prev) => ({ ...prev, burnInSubtitles: checked }))
                }
              />
            </div>

            {editSettings.burnInSubtitles && (
              <>
                {/* Style Toggle: Outline vs Highlight Box */}
                <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-stone-200/80 bg-stone-100/70 p-1 dark:border-slate-800 dark:bg-[#0D1117]">
                  {(
                    [
                      { id: 'outline_black', label: isMy ? 'အနားသတ် (Outline)' : 'Outline' },
                      { id: 'box_black', label: isMy ? 'နောက်ခံ Box (Highlight)' : 'Highlight Box' }
                    ] as { id: SubtitleStyleMode; label: string }[]
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        playUiSound('select');
                        onChangeEditSettings((prev) => ({ ...prev, subtitleStyle: st.id }));
                      }}
                      className={`min-h-[34px] rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                        editSettings.subtitleStyle === st.id
                          ? 'bg-amber-500 text-slate-950 font-bold'
                          : 'text-stone-600 dark:text-slate-300 hover:text-stone-900 dark:hover:text-white'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>

                {/* Box Background Color Picker */}
                {editSettings.subtitleStyle === 'box_black' && (
                  <div className="space-y-1.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#0D1117] p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                        {isMy ? 'နောက်ခံ Box အရောင်' : 'Box Background Color'}
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[10px] text-stone-500 dark:text-slate-400">
                        <span>Custom</span>
                        <input
                          type="color"
                          aria-label="Custom box background color"
                          value={editSettings.subtitleBoxColor || '#000000'}
                          disabled={disabled}
                          onChange={(e) =>
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              subtitleBoxColor: e.target.value
                            }))
                          }
                          className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {SUBTITLE_BOX_COLOR_PRESETS.map((preset) => {
                        const active =
                          (editSettings.subtitleBoxColor || '#000000').toLowerCase() ===
                          preset.hex.toLowerCase();
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              playUiSound('select');
                              onChangeEditSettings((prev) => ({
                                ...prev,
                                subtitleBoxColor: preset.hex
                              }));
                            }}
                            className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-all cursor-pointer ${
                              active
                                ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] text-stone-600 dark:text-slate-300'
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

                {/* Live Sample Preview Box with Light/Dark toggle */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                      {isMy ? 'စာတန်းနမူနာ' : 'Sample Preview'}
                    </span>
                    <div className="inline-flex items-center rounded-lg border border-stone-200/80 bg-[#F2EFE9] p-0.5 dark:border-slate-700/80 dark:bg-[#151C26]">
                      <button
                        type="button"
                        aria-label="Light preview"
                        onClick={() => setSamplePreviewLight(true)}
                        className={`cursor-pointer rounded-md p-1 ${
                          samplePreviewLight
                            ? 'bg-white text-stone-900 dark:bg-amber-500 dark:text-slate-950'
                            : 'text-stone-400'
                        }`}
                      >
                        <Sun className="size-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="Dark preview"
                        onClick={() => setSamplePreviewLight(false)}
                        className={`cursor-pointer rounded-md p-1 ${
                          !samplePreviewLight
                            ? 'bg-white text-stone-900 dark:bg-amber-500 dark:text-slate-950'
                            : 'text-stone-400'
                        }`}
                      >
                        <Moon className="size-3" />
                      </button>
                    </div>
                  </div>
                  <div
                    className={`flex min-h-[82px] w-full items-center justify-center rounded-xl border px-3 text-center transition-colors ${
                      !samplePreviewLight
                        ? 'border-slate-800 bg-[#090C10] text-white'
                        : 'border-stone-200 bg-[#F7F6F2] text-stone-900'
                    }`}
                  >
                    <span
                      style={{
                        fontFamily: activeFontMeta.cssFontFamily,
                        fontWeight: activeFontMeta.fontWeight,
                        fontSize: `${Math.max(12, Math.min(22, Math.round((editSettings.subtitleFontSize || 40) * 0.42)))}px`,
                        color:
                          editSettings.subtitleTextColor ||
                          (editSettings.subtitleStyle === 'box_black'
                            ? '#FDE047'
                            : !samplePreviewLight
                              ? '#FFFFFF'
                              : '#171717'),
                        ...(editSettings.subtitleStyle === 'box_black'
                          ? {
                              backgroundColor: boxHexToRgbaCss(
                                editSettings.subtitleBoxColor || '#000000',
                                0.86
                              )
                            }
                          : {
                              textShadow: !samplePreviewLight
                                ? '0 1.5px 4px #000, -1px -1px 0 #000, 1px 1px 0 #000'
                                : '0 1px 2px rgba(255,255,255,0.8)'
                            })
                      }}
                      className={`max-w-full truncate leading-relaxed ${
                        editSettings.subtitleStyle === 'box_black' ? 'rounded-lg px-3 py-1' : ''
                      }`}
                    >
                      ဒီနေရာမှာ မြန်မာစာတန်းထိုး ပေါ်မယ်
                    </span>
                  </div>
                </div>

                {/* Caption Text Color Swatches */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-stone-500 dark:text-slate-400">
                    {isMy ? 'စာသားအရောင်' : 'Caption color'}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {CAPTION_COLOR_PRESETS.map((preset) => {
                      const active = (editSettings.subtitleTextColor || '') === preset.hex;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          title={preset.label}
                          disabled={disabled}
                          onClick={() => {
                            playUiSound('select');
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              subtitleTextColor: preset.hex
                            }));
                          }}
                          className={`size-5 rounded-full border transition-transform cursor-pointer ${
                            active
                              ? 'scale-110 ring-2 ring-amber-500 border-white'
                              : 'border-stone-300 dark:border-slate-600'
                          }`}
                          style={{
                            background:
                              preset.hex ||
                              'linear-gradient(135deg, #FFFFFF 50%, #FFE600 50%)'
                          }}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Outline Thickness (when Outline style active) */}
                {editSettings.subtitleStyle === 'outline_black' && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-stone-500 dark:text-slate-400">Outline thickness</span>
                      <span className="font-mono text-[11px] font-semibold tabular-nums text-stone-900 dark:text-white">
                        {editSettings.captionOutlineWidth ?? 3}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={8}
                      step={1}
                      disabled={disabled}
                      value={editSettings.captionOutlineWidth ?? 3}
                      onChange={(e) =>
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          captionOutlineWidth: Number(e.target.value)
                        }))
                      }
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                    />
                  </div>
                )}

                {/* All Myanmar Stylish Fonts Grid */}
                <div className="space-y-1.5 border-t border-stone-200/70 pt-3 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-stone-700 dark:text-slate-200">
                      {isMy
                        ? `မြန်မာဖောင့်အလှများ (${BURMESE_FONT_STYLES.length})`
                        : `Myanmar Font Style (${BURMESE_FONT_STYLES.length})`}
                    </span>
                    <span className="font-mono text-[10px] font-bold text-teal-600 dark:text-teal-400">
                      {activeFontMeta.shortName}
                    </span>
                  </div>
                  <div className="grid max-h-[210px] grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
                    {BURMESE_FONT_STYLES.map((font) => {
                      const isFontLocked = isFreeTier && font.id !== FREE_BURMESE_FONT_ID;
                      const active = (isFreeTier ? FREE_BURMESE_FONT_ID : editSettings.subtitleFontStyle) === font.id;
                      return (
                        <button
                          key={font.id}
                          type="button"
                          disabled={disabled || isFontLocked}
                          onClick={() => {
                            if (isFontLocked) {
                              playUiSound('blocked');
                              onUpgradeClick?.();
                              return;
                            }
                            playUiSound('select');
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              subtitleFontStyle: font.id as BurmeseFontStyle
                            }));
                          }}
                          className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition-all ${
                            isFontLocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                          } ${
                            active
                              ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                              : 'border-stone-200/80 bg-[#FAF8F4] text-stone-700 hover:border-stone-300 dark:border-slate-800 dark:bg-[#151C26] dark:text-slate-200'
                          }`}
                        >
                          <span className="flex w-full items-center justify-between gap-1 text-[10px] font-bold opacity-80">
                            <span className="truncate">{font.shortName}</span>
                            {isFontLocked && <Lock className="size-2.5 shrink-0 text-amber-500" />}
                          </span>
                          <span
                            style={{
                              fontFamily: font.cssFontFamily,
                              fontWeight: font.fontWeight
                            }}
                            className="mt-0.5 w-full truncate text-xs leading-relaxed"
                          >
                            စာတန်းထိုး နမူနာအလှ
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Scale & Vertical Position Sliders */}
                <div className="grid grid-cols-2 gap-3 border-t border-stone-200/70 pt-3 dark:border-slate-800">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-stone-500 dark:text-slate-400">Scale</span>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                        {scalePercent}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={68}
                      step={2}
                      disabled={disabled}
                      value={editSettings.subtitleFontSize}
                      onChange={(e) =>
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          subtitleFontSize: Number(e.target.value)
                        }))
                      }
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-stone-500 dark:text-slate-400">Position Y</span>
                      <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                        {editSettings.subtitlePositionY}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={15}
                      max={88}
                      step={1}
                      disabled={disabled}
                      value={editSettings.subtitlePositionY}
                      onChange={(e) =>
                        onChangeEditSettings((prev) => ({
                          ...prev,
                          subtitlePositionY: Number(e.target.value)
                        }))
                      }
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: COPYRIGHT FX · Brand Watermark + Circular Logo + Anti-Copyright Switches + 20 CapCut Filters + Timed Blur & Timed Text */}
        {activeTab === 'effects' && (
          <div
            data-testid="dub-edit-panel-effects"
            className="flex flex-col gap-3.5 rounded-2xl border border-stone-200/80 bg-white p-3.5 dark:border-slate-800/90 dark:bg-[#111720]"
          >
            {/* Collapsible Brand Watermark & Circular Logo */}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  playUiSound('tap');
                  setIsBrandCardOpen((o) => !o);
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-stone-200/80 bg-[#FAF8F4] px-3 py-2.5 text-left transition-colors hover:border-amber-500/50 dark:border-slate-800 dark:bg-[#0D1117]"
              >
                <span className="flex items-center gap-2 text-xs font-bold text-stone-900 dark:text-white">
                  <Award className="size-3.5 text-amber-500 shrink-0" />
                  <span>
                    {isMy ? 'Brand Watermark နှင့် Circular Logo' : 'Brand Watermark & Circular Logo'}
                  </span>
                  {isFreeTier && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-600 dark:text-amber-300">
                      <Lock className="size-2.5" /> Paid
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1.5">
                  {!isFreeTier && (watermarkText.enabled || brandLogo.enabled) && (
                    <span className="rounded bg-teal-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-teal-600 dark:text-teal-400">
                      ON
                    </span>
                  )}
                  <ChevronDown
                    className={`size-4 text-stone-400 transition-transform ${
                      isBrandCardOpen ? 'rotate-180' : ''
                    }`}
                  />
                </span>
              </button>

              {isBrandCardOpen && (
                <div className="flex flex-col gap-3 rounded-xl border border-stone-200/80 bg-stone-50/60 p-3 dark:border-slate-800 dark:bg-[#0D1117]/80">
                  {/* Channel Watermark Text */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-800 dark:text-slate-200">
                        <Type className="size-3.5 text-stone-500" />
                        Watermark Text
                        {isFreeTier && <Lock className="size-3 text-amber-500" />}
                      </span>
                      <StudioSwitch
                        ariaLabel="Watermark Text"
                        disabled={disabled || isFreeTier}
                        checked={!isFreeTier && watermarkText.enabled}
                        onCheckedChange={(checked) => {
                          if (isFreeTier) return;
                          onChangeEditSettings((prev) => ({
                            ...prev,
                            watermarkEnabled: checked,
                            watermarkConfig: { ...watermarkText, enabled: checked }
                          }));
                        }}
                      />
                    </div>

                    {!isFreeTier && watermarkText.enabled && (
                      <div className="flex flex-col gap-2">
                        <input
                          type="text"
                          maxLength={60}
                          disabled={disabled}
                          placeholder="@ChannelName"
                          value={watermarkText.text}
                          onChange={(e) => {
                            const txt = e.target.value;
                            onChangeEditSettings((prev) => ({
                              ...prev,
                              watermarkText: txt,
                              watermarkConfig: { ...watermarkText, text: txt }
                            }));
                          }}
                          className="h-9 w-full rounded-xl border border-stone-200/90 bg-white px-3 text-xs text-stone-900 outline-none focus:border-amber-500 dark:border-slate-700/80 dark:bg-[#151C26] dark:text-white"
                        />

                        <div className="grid grid-cols-2 gap-2.5">
                          <div className="flex flex-col gap-1">
                            <div className="flex justify-between text-[10px]">
                              <span className="text-stone-500 dark:text-slate-400">Size</span>
                              <span className="font-mono font-semibold tabular-nums">
                                {watermarkText.sizePx}px
                              </span>
                            </div>
                            <input
                              type="range"
                              min={10}
                              max={40}
                              step={1}
                              disabled={disabled}
                              value={watermarkText.sizePx}
                              onChange={(e) =>
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  watermarkConfig: {
                                    ...watermarkText,
                                    sizePx: Number(e.target.value)
                                  }
                                }))
                              }
                              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <div className="flex justify-between text-[10px]">
                              <span className="text-stone-500 dark:text-slate-400">Opacity</span>
                              <span className="font-mono font-semibold tabular-nums">
                                {watermarkText.opacity}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={10}
                              max={100}
                              step={5}
                              disabled={disabled}
                              value={watermarkText.opacity}
                              onChange={(e) => {
                                const op = Number(e.target.value);
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  watermarkOpacity: op,
                                  watermarkConfig: { ...watermarkText, opacity: op }
                                }));
                              }}
                              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-stone-500 dark:text-slate-400">
                              Position
                            </span>
                            <CompactNineGridPicker
                              disabled={disabled}
                              value={watermarkText.pos}
                              onChange={(pos) =>
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  watermarkConfig: { ...watermarkText, pos, moving: false }
                                }))
                              }
                            />
                          </div>
                          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-stone-600 dark:text-slate-300">
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={watermarkText.moving}
                              onChange={(e) =>
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  watermarkConfig: { ...watermarkText, moving: e.target.checked }
                                }))
                              }
                              className="accent-amber-500"
                            />
                            <span>{isMy ? 'ရွေ့လျား' : 'Moving'}</span>
                          </label>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Circular Brand Logo */}
                  <div className="flex flex-col gap-2 border-t border-stone-200/70 pt-2.5 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-800 dark:text-slate-200">
                        <ImageIcon className="size-3.5 text-teal-500" />
                        {isMy ? 'Circular Brand Logo (အဝိုင်း)' : 'Circular Brand Logo'}
                        {isFreeTier && <Lock className="size-3 text-amber-500" />}
                      </span>
                      <StudioSwitch
                        ariaLabel="Circular Brand Logo"
                        disabled={disabled || isFreeTier}
                        checked={!isFreeTier && brandLogo.enabled}
                        onCheckedChange={(checked) => {
                          if (isFreeTier) return;
                          onChangeEditSettings((prev) => ({
                            ...prev,
                            brandLogo: { ...brandLogo, enabled: checked }
                          }));
                        }}
                      />
                    </div>

                    {!isFreeTier && brandLogo.enabled && (
                      <div className="flex flex-col gap-2">
                        <input
                          ref={logoFileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            try {
                              const dataUrl = await processLogoFileToSquarePng(file);
                              onChangeEditSettings((prev) => ({
                                ...prev,
                                brandLogo: { ...brandLogo, dataUrl }
                              }));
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
                            disabled={disabled}
                            onClick={() => logoFileInputRef.current?.click()}
                            className="h-9 flex-1 cursor-pointer rounded-xl border border-stone-200 bg-white px-3 text-[11px] font-semibold text-stone-800 hover:border-amber-500/60 dark:border-slate-700 dark:bg-[#151C26] dark:text-slate-200"
                          >
                            {brandLogo.dataUrl
                              ? isMy
                                ? 'Logo ပြောင်းမည်'
                                : 'Change Logo'
                              : isMy
                                ? 'Logo တင်မည် (PNG/JPG)'
                                : 'Upload Logo (PNG/JPG)'}
                          </button>
                          {brandLogo.dataUrl && (
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() =>
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  brandLogo: { ...brandLogo, dataUrl: undefined }
                                }))
                              }
                              className="flex size-9 cursor-pointer items-center justify-center rounded-xl border border-stone-200 text-stone-400 hover:text-red-500 dark:border-slate-700"
                              title="Remove logo"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          <div className="flex flex-col gap-1">
                            <div className="flex justify-between text-[10px]">
                              <span className="text-stone-500 dark:text-slate-400">Size</span>
                              <span className="font-mono font-semibold tabular-nums">
                                {brandLogo.sizePx}px
                              </span>
                            </div>
                            <input
                              type="range"
                              min={24}
                              max={120}
                              step={4}
                              disabled={disabled}
                              value={brandLogo.sizePx}
                              onChange={(e) =>
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  brandLogo: { ...brandLogo, sizePx: Number(e.target.value) }
                                }))
                              }
                              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <div className="flex justify-between text-[10px]">
                              <span className="text-stone-500 dark:text-slate-400">Opacity</span>
                              <span className="font-mono font-semibold tabular-nums">
                                {brandLogo.opacity}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={10}
                              max={100}
                              step={5}
                              disabled={disabled}
                              value={brandLogo.opacity}
                              onChange={(e) =>
                                onChangeEditSettings((prev) => ({
                                  ...prev,
                                  brandLogo: { ...brandLogo, opacity: Number(e.target.value) }
                                }))
                              }
                              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-0.5">
                          <span className="text-[10px] text-stone-500 dark:text-slate-400">
                            Logo Position
                          </span>
                          <CompactNineGridPicker
                            disabled={disabled}
                            value={brandLogo.pos}
                            onChange={(pos) =>
                              onChangeEditSettings((prev) => ({
                                ...prev,
                                brandLogo: { ...brandLogo, pos }
                              }))
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Anti-Copyright Effects Toggles */}
            <div className="flex flex-col gap-1 border-t border-stone-200/70 pt-3 dark:border-slate-800">
              <div className="flex items-center justify-between pb-1">
                <span className="text-xs font-bold text-stone-900 dark:text-white">
                  {isMy ? 'မူပိုင်ခွင့်ကာကွယ် Effects' : 'Copyright Effects'}
                </span>
                <ShieldCheck className="size-3.5 text-teal-500" />
              </div>

              {(
                [
                  {
                    key: 'outputHD',
                    label: 'FHD 1080p',
                    checked: editSettings.outputHD,
                    toggle: (v: boolean) =>
                      onChangeEditSettings((p) => ({ ...p, outputHD: v }))
                  },
                  {
                    key: 'zoom',
                    label: isMy ? 'Dynamic zoom (1.07x)' : 'Dynamic zoom',
                    checked: editSettings.zoom,
                    toggle: (v: boolean) =>
                      onChangeEditSettings((p) => ({ ...p, zoom: v }))
                  },
                  {
                    key: 'mirror',
                    label: isMy ? 'ဘယ်ညာလှန် (Mirror flip)' : 'Mirror flip',
                    checked: editSettings.mirror,
                    toggle: (v: boolean) =>
                      onChangeEditSettings((p) => ({ ...p, mirror: v }))
                  },
                  {
                    key: 'crop',
                    label: isMy ? 'ဘေးသားဖြတ် (Slight crop 4%)' : 'Slight crop (4%)',
                    checked: Boolean(editSettings.crop),
                    toggle: (v: boolean) =>
                      onChangeEditSettings((p) => ({ ...p, crop: v }))
                  },
                  {
                    key: 'grain',
                    label: isMy ? 'Film grain ထည့်ရန်' : 'Film grain',
                    checked: Boolean(editSettings.grain),
                    toggle: (v: boolean) =>
                      onChangeEditSettings((p) => ({ ...p, grain: v }))
                  },
                  {
                    key: 'pitchShift',
                    label: isMy ? 'အသံ Pitch +5% ပြောင်းရန်' : 'Audio pitch (+5%)',
                    checked: Boolean(editSettings.pitchShift),
                    toggle: (v: boolean) =>
                      onChangeEditSettings((p) => ({ ...p, pitchShift: v }))
                  }
                ] as const
              ).map((row) => {
                const rowLocked = isFreeTier && (row.key === 'outputHD' || row.key === 'zoom');
                return (
                  <div
                    key={row.key}
                    className="flex items-center justify-between border-b border-stone-100 py-2 dark:border-slate-800/70"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-medium text-stone-700 dark:text-slate-200">
                      <span>{row.label}</span>
                      {rowLocked && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-600 dark:text-amber-300">
                          <Lock className="size-2.5" /> Paid
                        </span>
                      )}
                    </span>
                    <StudioSwitch
                      ariaLabel={row.label}
                      disabled={disabled || rowLocked}
                      checked={rowLocked ? false : row.checked}
                      onCheckedChange={(v) => {
                        if (rowLocked) return;
                        row.toggle(v);
                      }}
                    />
                  </div>
                );
              })}

              {/* CapCut-Style 20 Video Filters */}
              <div className="pt-2.5">
                <CapCutFilterGrid
                  uiLang={uiLang}
                  enabled={Boolean(editSettings.colorShift)}
                  selectedPresetId={editSettings.colorShiftPreset || 'capcut_4k'}
                  disabled={disabled}
                  testIdPrefix="dub-capcut-filter"
                  onSelectNone={() =>
                    onChangeEditSettings((prev) => ({ ...prev, colorShift: false }))
                  }
                  onSelectPreset={(presetId) =>
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      colorShift: true,
                      colorShiftPreset: presetId
                    }))
                  }
                />
              </div>

              {/* Timed Blur & Timed Add Text Overlays */}
              <CopyrightTimedOverlaysPanel
                uiLang={uiLang}
                isFreeTier={Boolean(isFreeTier)}
                videoDuration={effectiveDuration}
                currentTimeSec={previewCurrentTimeSec}
                editConfig={liveDeepEditConfig}
                onChangeEditConfig={handleDeepEditConfigChange}
                onSeekPreview={(sec) =>
                  setExternalSeekRequest((prev) => ({ sec, seq: (prev?.seq || 0) + 1 }))
                }
                onEnterEditMode={() => setIsOverlayEditMode(true)}
              />
            </div>
          </div>
        )}

        {/* TAB 4: AUDIO MIX · Mute Original, Original Volume, Burmese Narration Volume */}
        {activeTab === 'audio' && (
          <div
            data-testid="dub-edit-panel-audio"
            className="flex flex-col gap-3.5 rounded-2xl border border-stone-200/80 bg-white p-3.5 dark:border-slate-800/90 dark:bg-[#111720]"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-bold text-stone-900 dark:text-white">
                <Volume2 className="size-3.5 text-amber-500" />
                {isMy ? 'အသံချိန်ညှိမှု (Audio Mix)' : 'Audio Mix'}
              </span>
            </div>

            <div className="flex items-center justify-between border-b border-stone-100 pb-3 dark:border-slate-800/70">
              <span className="text-xs font-medium text-stone-700 dark:text-slate-200">
                {isMy ? 'မူရင်းဗီဒီယိုအသံ ပိတ်ထားမယ် (Mute Original)' : 'Mute Original Audio'}
              </span>
              <StudioSwitch
                ariaLabel="Mute Original Audio"
                disabled={disabled}
                checked={editSettings.muteOriginalAudio}
                onCheckedChange={(checked) =>
                  onChangeEditSettings((prev) => ({
                    ...prev,
                    muteOriginalAudio: checked,
                    originalAudioVolume:
                      !checked && prev.originalAudioVolume <= 0.01 ? 0.1 : prev.originalAudioVolume
                  }))
                }
              />
            </div>

            {!editSettings.muteOriginalAudio && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-stone-500 dark:text-slate-400">
                    {isMy ? 'မူရင်းအသံအကျယ်' : 'Original Audio Volume'}
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                    {Math.round(editSettings.originalAudioVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  disabled={disabled}
                  value={editSettings.originalAudioVolume}
                  onChange={(e) =>
                    onChangeEditSettings((prev) => ({
                      ...prev,
                      originalAudioVolume: Number(e.target.value)
                    }))
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
                />
              </div>
            )}

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-stone-500 dark:text-slate-400">
                  {isMy ? 'မြန်မာအသံထည့် အကျယ် (Narration)' : 'Burmese Narration Volume'}
                </span>
                <span className="font-mono font-semibold tabular-nums text-stone-900 dark:text-white">
                  {Math.round(editSettings.narrationVolume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.2}
                max={2}
                step={0.05}
                disabled={disabled}
                value={editSettings.narrationVolume}
                onChange={(e) =>
                  onChangeEditSettings((prev) => ({
                    ...prev,
                    narrationVolume: Number(e.target.value)
                  }))
                }
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-stone-200 accent-amber-500 dark:bg-slate-800"
              />
            </div>
          </div>
        )}

        {/* Sticky Bottom Actions: Save Edits + Continue to Recap / Render Final MP4 */}
        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            disabled={isSaving || disabled}
            onClick={() => void onSaveEdits()}
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] px-4 text-xs font-bold text-stone-800 dark:text-slate-100 hover:border-amber-500/60 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isSaving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            <span>{isMy ? 'Edit Setting များ သိမ်းမည်' : 'Save Edit Settings'}</span>
          </button>

          {onPrimaryContinue && (
            <button
              type="button"
              data-testid="dub-edit-primary-continue-btn"
              disabled={isSaving || disabled}
              onClick={() => void onPrimaryContinue()}
              className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-sm font-extrabold transition-all cursor-pointer disabled:opacity-50 ${
                primaryContinueKind === 'render'
                  ? 'bg-teal-500 hover:bg-teal-400 text-slate-950'
                  : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
              }`}
            >
              {primaryContinueKind === 'render' ? (
                <Sparkles className="size-4" />
              ) : (
                <SlidersHorizontal className="size-4" />
              )}
              <span>
                {primaryContinueLabel ||
                  (isMy ? 'Edit သိမ်းပြီး Recap ဆက်လုပ်မည်' : 'Save & Continue to Recap')}
              </span>
              <ArrowRight className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
