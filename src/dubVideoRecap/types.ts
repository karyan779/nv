import {
  FREE_BURMESE_FONT_ID,
  type AspectRatioMode,
  type BlurRegion,
  type BlurStyleMode,
  type BrandLogoConfig,
  type BurmeseFontStyle,
  type ColorShiftPresetId,
  type CoverSubtitleBandConfig,
  type FocusAnchor,
  type FramingFitMode,
  type WatermarkTextConfig
} from '../utils/recapEngine';

export const DUB_VIDEO_RECAP_FEATURE_ID = 'DUB_VIDEO_RECAP' as const;
export const DUB_VIDEO_RECAP_DISPLAY_NAME = 'Dub Video — RECAP LONG' as const;

export const DUB_PROMPT_VERSIONS = {
  retell: 'retell-prompt-v1.0.0',
  translate: 'translate-prompt-v1.0.0',
  directVideo: 'gemini-video-script-v1.0.0',
  repair: 'repair-prompt-v1.0.0',
  shorten: 'shorten-prompt-v1.0.0',
  review: 'script-review-v1.0.0'
} as const;

export type DubJobStatus =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'RETRYING';

export type DubStageStatus =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'RETRYING';

export type DubScriptStyle = 'retell' | 'translate';
export type DubExecutionMode = 'auto' | 'manual';
export type DubAiModelMode = 'auto' | 'manual';

export interface DubGeminiModelOption {
  id: string;
  provider: 'gemini';
  label: string;
  supportsVideo: boolean;
  description: string;
}

export const DEFAULT_DUB_GEMINI_MODELS: DubGeminiModelOption[] = [
  {
    id: 'gemini-3.1-flash-lite',
    provider: 'gemini',
    label: 'Gemini 3.1 Flash Lite (Fast & High Quota)',
    supportsVideo: true,
    description: 'Ultra-fast, high-quota Gemini model for rapid Burmese translation, recap scripts, and Direct Video'
  },
  {
    id: 'gemini-3.8-flash',
    provider: 'gemini',
    label: 'Gemini 3.8 Flash (Balanced & Reliable)',
    supportsVideo: true,
    description: 'Reliable high-speed model for transcription-driven Burmese scripts and repairs'
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    label: 'Gemini 4 Hydrogen (Quality & Video)',
    supportsVideo: true,
    description: 'Balanced speed and accuracy for Burmese Retell, Translation, and optional Direct Video'
  },
  {
    id: 'gemini-2.5-flash',
    provider: 'gemini',
    label: 'Gemini 2.5 Flash (Stable Fallback)',
    supportsVideo: true,
    description: 'Proven fallback model for JSON dubbing translation and repair'
  },
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    label: 'Gemini 3.5 Flash Lite',
    supportsVideo: true,
    description: 'Low-latency text/JSON model for fast transcription-driven scripts and repairs'
  },
  {
    id: 'gemini-4-argon',
    provider: 'gemini',
    label: 'Gemini 4 Argon (Deep Reasoning)',
    supportsVideo: true,
    description: 'High-consistency reasoning model for complex long-form movie recaps and review'
  }
];

export interface DubMediaInspection {
  fileName: string;
  fileSizeBytes: number;
  estimatedWorkBytes: number;
  durationMs: number;
  width: number;
  height: number;
  rotation: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  videoCodec: string;
  audioCodec: string;
  bitrateKbps?: number;
}

export interface DubTranscriptWord {
  text: string;
  startMs: number;
  endMs: number;
  confidence: number;
  speaker?: string;
}

export interface DubTranscriptSegment {
  id: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  speaker: string;
  text: string;
  confidence: number;
  words: DubTranscriptWord[];
  reviewed?: boolean;
  locked?: boolean;
  userEdited?: boolean;
}

export interface DubNormalizedTranscript {
  id: string;
  language: string;
  durationMs: number;
  modelUsed?: string;
  segments: DubTranscriptSegment[];
}

export interface DubScriptSegment {
  id: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  text: string;
  visualEvidence?: string;
  confidence?: number;
  reviewed?: boolean;
  locked?: boolean;
  userEdited?: boolean;
  validationIssues?: string[];
}

export interface DubValidationIssue {
  id: number | null;
  code:
    | 'JSON_PARSE'
    | 'MISSING_TRANSLATIONS'
    | 'NON_NUMERIC_ID'
    | 'DUPLICATE_ID'
    | 'MISSING_ID'
    | 'UNEXPECTED_ID'
    | 'WRONG_ORDER'
    | 'EMPTY_TEXT'
    | 'MARKDOWN_OR_COMMENTARY'
    | 'NON_BURMESE_SCRIPT'
    | 'ASCII_DIGITS'
    | 'DURATION_OVERFLOW';
  message: string;
}

export interface DubScriptValidationResult {
  ok: boolean;
  validItems: DubScriptSegment[];
  invalidIds: number[];
  missingIds: number[];
  issues: DubValidationIssue[];
  storyNotes?: string;
}

export type DubVoiceClipStatus =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'NEEDS_REVIEW'
  | 'FAILED';

export interface DubVoiceClipRecord {
  id: number;
  startMs: number;
  endMs: number;
  targetDurationMs: number;
  actualDurationMs: number;
  audioPath: string;
  audioUrl?: string;
  engine: string;
  voiceId: string;
  cacheFingerprint: string;
  status: DubVoiceClipStatus;
  speedApplied: number;
  paddingMs: number;
  alignedStartMs: number;
  alignedEndMs: number;
  shortened?: boolean;
  needsReview?: boolean;
  errorMessage?: string;
  fallbackReason?: string;
}

export interface DubVoiceConfig {
  engine: 'edge_neural' | 'gemini_pro';
  voiceId: string;
  baseRatePct: number;
  pitchHz: number;
  volume: number;
  maxSafeSpeed: number;
  allowOverlap: boolean;
  syllablesPerSecond: number;
}

export interface DubBlurBox {
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
}

export interface DubTimedBlurItem {
  id: string;
  startMs: number;
  endMs: number;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
  blurStrength?: number;
}

export interface DubTimedTextOverlay {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  xPct: number;
  yPct: number;
  fontSize: number;
  color: string;
  bgColor?: string;
}

export interface DubIntroThumbnailConfig {
  enabled: boolean;
  dataUrl?: string;
  durationSec: number;
  fitMode?: 'cover' | 'contain';
}

export interface DubEditSettings {
  aspectRatio: AspectRatioMode;
  fitMode: FramingFitMode;
  focus?: FocusAnchor;
  padSize?: number;
  padX?: number;
  padY?: number;
  frameZoom?: number;
  outputHD: boolean;
  mirror: boolean;
  zoom: boolean;
  crop?: boolean;
  grain?: boolean;
  colorShift?: boolean;
  colorShiftPreset?: ColorShiftPresetId;
  pitchShift?: boolean;
  burnInSubtitles: boolean;
  subtitleFontStyle: BurmeseFontStyle;
  subtitleFontSize: number;
  subtitlePositionX?: number;
  subtitlePositionY: number;
  subtitleStyle: 'box_black' | 'outline_black';
  subtitleBoxColor?: string;
  subtitleTextColor?: string;
  captionOutlineWidth?: number;
  muteOriginalAudio: boolean;
  originalAudioVolume: number;
  narrationVolume: number;
  blurEnabled: boolean;
  blurStyle?: BlurStyleMode;
  blurBox: DubBlurBox;
  blurRegions?: BlurRegion[];
  coverSubtitleBand?: CoverSubtitleBandConfig;
  timedBlurs: DubTimedBlurItem[];
  timedTexts: DubTimedTextOverlay[];
  watermarkEnabled: boolean;
  watermarkText: string;
  watermarkOpacity: number;
  watermarkConfig?: WatermarkTextConfig;
  brandLogo?: BrandLogoConfig;
  /** Optional Intro Thumbnail prepended at 0:00 as video cover / intro slide */
  introThumbnail?: DubIntroThumbnailConfig;
  /** Voice-First Auto-Cut Recap Mode: removes silent/empty gaps and trims/fits video clips 1:1 to exact Burmese voice duration */
  autoCutRecap?: boolean;
  /** Breath pause between consecutive Auto-Cut voice segments in ms (default 180ms) */
  autoCutGapMs?: number;
}

export interface DubLongVideoPartCheckpoint {
  partIndex: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  trimOverlapStartMs: number;
  status: DubStageStatus;
  partPath?: string;
  verified: boolean;
  attempts: number;
  errorMessage?: string;
  updatedAt: number;
}

export interface DubDirectVideoState {
  enabled: boolean;
  fileUri?: string;
  fileName?: string;
  mimeType?: string;
  uploadStatus: 'idle' | 'uploading' | 'processing' | 'active' | 'expired' | 'failed';
  uploadedAt?: number;
  expiresAt?: number;
  cleanupStatus?: 'none' | 'retained_for_retry' | 'cleaned';
  activeModelId?: string;
  activeKeyId?: string;
  promptVersion?: string;
  errorMessage?: string;
}

export interface DubVideoRecapJobRecord {
  jobId: string;
  featureId: typeof DUB_VIDEO_RECAP_FEATURE_ID;
  userId: string;
  status: DubJobStatus;
  currentStage:
    | 'import'
    | 'inspect'
    | 'extract_audio'
    | 'transcribe'
    | 'transcript_edit'
    | 'script'
    | 'voice'
    | 'preview'
    | 'render'
    | 'export';
  progress: number;
  sourceVideoPath: string;
  sourceVideoName: string;
  projectName?: string;
  betterAutoMode?: boolean;
  localUploadId?: string;
  r2ObjectKey?: string;
  extractedAudioPath?: string;
  inspection?: DubMediaInspection;
  transcriptStatus: DubStageStatus;
  transcriptJobExternalId?: string;
  transcript?: DubNormalizedTranscript;
  scriptStyle: DubScriptStyle;
  executionMode: DubExecutionMode;
  sourceLanguage: string;
  scriptStatus: DubStageStatus;
  scriptVersion: number;
  script: DubScriptSegment[];
  storyNotes: string;
  characterGlossary: string;
  lastGeneratedPrompt?: string;
  aiModelMode: DubAiModelMode;
  selectedModelId: string;
  activeModelId: string;
  provider: 'gemini';
  promptVersion: string;
  activeKeyId?: string;
  activeKeyMasked?: string;
  directVideo: DubDirectVideoState;
  voiceConfig: DubVoiceConfig;
  voiceStatus: DubStageStatus;
  voiceClips: DubVoiceClipRecord[];
  masterNarrationPath?: string;
  masterNarrationDurationMs?: number;
  editSettings: DubEditSettings;
  renderStatus: DubStageStatus;
  partPlan: DubLongVideoPartCheckpoint[];
  outputMp4Path?: string;
  outputSrtPath?: string;
  outputVttPath?: string;
  outputVerified?: boolean;
  outputDurationMs?: number;
  r2OutputKey?: string;
  r2OutputUrl?: string;
  voiceDoneCount?: number;
  voiceTotalCount?: number;
  isFreeTier?: boolean;
  freeUsageRecorded?: boolean;
  freeRemainingAfter?: number;
  keyStatusSummary?: string;
  errorMessage?: string;
  logs: string[];
  createdAt: number;
  updatedAt: number;
}

export interface AssemblyAiKeyStatusPublic {
  hasKey: boolean;
  maskedKey: string;
  status: 'untested' | 'connected' | 'invalid' | 'error';
  lastCheckedAt: number | null;
  lastError: string | null;
  speechModel: string;
}

export interface GeminiPoolKeyPublic {
  id: string;
  label: string;
  maskedKey: string;
  isPrimary: boolean;
  status: 'untested' | 'usable' | 'invalid' | 'cooldown' | 'quota_exhausted';
  retryAfterAt: number | null;
  dailyResetAt: number | null;
  lastCheckedAt: number | null;
  lastError: string | null;
}

export const DEFAULT_DUB_VOICE_CONFIG: DubVoiceConfig = {
  engine: 'edge_neural',
  voiceId: 'female',
  baseRatePct: 0,
  pitchHz: 0,
  volume: 1.0,
  maxSafeSpeed: 1.28,
  allowOverlap: false,
  syllablesPerSecond: 3.0
};

export const DEFAULT_DUB_EDIT_SETTINGS: DubEditSettings = {
  aspectRatio: 'original',
  fitMode: 'pad',
  focus: 'center',
  padSize: 1.0,
  padX: 0,
  padY: 0,
  frameZoom: 100,
  outputHD: true,
  mirror: false,
  zoom: false,
  crop: false,
  grain: false,
  colorShift: false,
  colorShiftPreset: 'capcut_4k',
  pitchShift: false,
  burnInSubtitles: true,
  subtitleFontStyle: 'Yati_Round',
  subtitleFontSize: 40,
  subtitlePositionX: 50,
  subtitlePositionY: 82,
  subtitleStyle: 'box_black',
  subtitleBoxColor: '#000000',
  subtitleTextColor: '',
  captionOutlineWidth: 3,
  muteOriginalAudio: true,
  originalAudioVolume: 0,
  narrationVolume: 1.0,
  blurEnabled: false,
  blurStyle: 'frosted',
  blurBox: {
    xPct: 72,
    yPct: 4,
    widthPct: 24,
    heightPct: 10
  },
  blurRegions: [],
  coverSubtitleBand: {
    enabled: false,
    heightPct: 14,
    bottomPct: 6,
    blurStrength: 20
  },
  timedBlurs: [],
  timedTexts: [],
  watermarkEnabled: false,
  watermarkText: '',
  watermarkOpacity: 75,
  watermarkConfig: {
    enabled: false,
    text: '',
    sizePx: 18,
    opacity: 75,
    pos: 'tr',
    moving: false
  },
  brandLogo: {
    enabled: false,
    dataUrl: undefined,
    sizePx: 52,
    opacity: 90,
    pos: 'tl'
  },
  introThumbnail: {
    enabled: false,
    dataUrl: undefined,
    durationSec: 1.5,
    fitMode: 'cover'
  },
  autoCutRecap: false,
  autoCutGapMs: 180
};

export function sanitizeDubEditSettingsForTier(
  settings: DubEditSettings,
  isFreeTier: boolean
): DubEditSettings {
  if (!isFreeTier) return settings;
  return {
    ...settings,
    outputHD: false,
    zoom: false,
    subtitleFontStyle: FREE_BURMESE_FONT_ID,
    timedBlurs: [],
    timedTexts: [],
    watermarkEnabled: false,
    watermarkText: '',
    watermarkConfig: settings.watermarkConfig
      ? {
          ...settings.watermarkConfig,
          enabled: false,
          text: ''
        }
      : {
          enabled: false,
          text: '',
          sizePx: 18,
          opacity: 75,
          pos: 'tr',
          moving: false
        },
    brandLogo: settings.brandLogo
      ? {
          ...settings.brandLogo,
          enabled: false,
          dataUrl: undefined
        }
      : {
          enabled: false,
          dataUrl: undefined,
          sizePx: 52,
          opacity: 90,
          pos: 'tl'
        },
    introThumbnail: settings.introThumbnail
      ? {
          ...settings.introThumbnail,
          enabled: false,
          dataUrl: undefined
        }
      : {
          enabled: false,
          dataUrl: undefined,
          durationSec: 1.5,
          fitMode: 'cover'
        }
  };
}
