import {
  VOICE_OPTIONS,
  FREE_BURMESE_FONT_ID,
  FREE_MAX_DURATION_SEC,
  isVoiceAllowedInMode,
  resolveSubtitleFontMeta,
  resolveBurmeseFontMeta,
  computeAssSubtitleFontSize,
  computeAspectCanvasLayout,
  resolveColorShiftPreset,
  hexToAssBgr,
  resolveBrandGridCoords,
  buildTimedBlurEnableExpr,
  buildAssRoundedBoxPath,
  sanitizeTimedTextForAss,
  splitCuesIntoShortPhrases,
  type AspectRatioMode,
  type FramingFitMode,
  type ColorShiftPresetId,
  type SubtitleStyleMode,
  type BurmeseFontStyle,
  type WatermarkTextConfig,
  type BrandLogoConfig,
  type TimedBlurOverlay,
  type TimedTextOverlay,
  type VoiceGender
} from '../utils/recapEngine.ts';

// ============================================================================
// ORIGINAL RECAP AUTO FLOW — ISOLATED TYPES, PROMPTS, VALIDATORS & FILTERGRAPHS
// ============================================================================

export type OriginalRecapCategory =
  | 'Movie / Series'
  | 'Animal / Wildlife'
  | 'Science / History'
  | 'Crafting / DIY / Cooking / Restoration'
  | 'Mystery / Thriller / True Crime'
  | 'Anime / Animation'
  | 'Custom Topic';

export type NarrationTone = 'Documentary' | 'Natural' | 'Dramatic';

export type ScriptStyle =
  | 'Fast Recap'
  | 'Natural Flow'
  | 'Hybrid Dialogue'
  | 'Storytelling'
  | 'Gen Z'
  | 'News'
  | 'Documentary';

export type TargetLength = 'Original' | 'Short' | 'Medium' | 'Long' | string;

export interface OriginalRecapEditSettings {
  aspectRatio?: AspectRatioMode;
  fitMode?: FramingFitMode;
  outputHD?: boolean;
  zoom?: boolean;
  mirror?: boolean;
  colorShift?: boolean;
  colorShiftPreset?: ColorShiftPresetId;
  crop?: boolean;
  grain?: boolean;
  blurWatermark?: boolean;
  blurX?: number; // 0..100 %
  blurY?: number; // 0..100 %
  blurWidth?: number; // 5..100 %
  blurHeight?: number; // 3..100 %
  subtitleStyle?: SubtitleStyleMode;
  subtitleFontStyle?: BurmeseFontStyle;
  subtitleFontSize?: number; // 20..64 (default 40)
  subtitlePositionY?: number; // 15..92 % from top (default 84)
  subtitleBoxColor?: string; // hex e.g. '#000000', '#B91C1C'
  subtitleTextColor?: string; // hex e.g. '' (auto) or '#FFFFFF'
  watermarkText?: WatermarkTextConfig;
  brandLogo?: BrandLogoConfig;
  timedBlurs?: TimedBlurOverlay[];
  timedTexts?: TimedTextOverlay[];
}

export interface SeriesContinuityContext {
  seriesTitle?: string;
  partNumber: number;
  previousPartSummary?: string;
  previousPartTailLines?: string[];
  previousPartStyleSamples?: string[];
  characterGlossary?: string;
  lockedCategory?: OriginalRecapCategory;
  lockedNarrationTone?: NarrationTone;
  lockedScriptStyle?: ScriptStyle;
  lockedVoiceId?: string;
}

export interface OriginalRecapInput {
  videoInput: string;
  category: OriginalRecapCategory;
  customCategory?: string;
  targetLanguage: string;
  subtitleLanguage?: string;
  scriptStyle: ScriptStyle;
  narrationTone: NarrationTone;
  targetLength: TargetLength;
  targetDurationSec?: number;
  minSentences?: number;
  maxSentences?: number;
  originalAudioVolume?: number;
  backgroundMusicVolume?: number;
  sfxVolume?: number;
  voiceId?: string;
  subtitlesEnabled?: boolean;
  useOriginalAudio?: boolean;
  // Optional isolated extras for audio tracks, editing/copyright, & watermark overlay
  bgmInput?: string;
  sfxInput?: string;
  sfxDelayMs?: number;
  watermarkImagePath?: string;
  aiModel?: string;
  editSettings?: OriginalRecapEditSettings;
  seriesContinuity?: SeriesContinuityContext;
}

export interface OriginalRecapAiModelOption {
  id: string;
  label: string;
}

export const ORIGINAL_RECAP_FALLBACK_MODEL_CHAIN: readonly string[] = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash'
];

export const ORIGINAL_RECAP_AI_MODEL_OPTIONS: readonly OriginalRecapAiModelOption[] = [
  {
    id: 'auto',
    label: 'Auto Smart Fallback (4-Hydrogen → 3.1-Lite → 2.5-Flash → 3.5-Lite)'
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'gemini-3.1-flash-lite (High Quota · Fast)'
  },
  {
    id: 'gemini-2.5-flash',
    label: 'gemini-2.5-flash (Balanced · Reliable)'
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'gemini-3.5-flash-lite (Fast Lite)'
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'gemini-4-hydrogen (Highest Quality · Lower Free Quota)'
  }
];

const DEPRECATED_GEMINI_MODEL_PATTERN = /^(?:gemini-(?:1\.5|2\.0)-|gemini-pro$)/i;

export function isSupportedOriginalRecapAiModel(modelId?: string): boolean {
  const cleaned = String(modelId || '').trim();
  if (!cleaned || cleaned === 'auto') return false;
  if (DEPRECATED_GEMINI_MODEL_PATTERN.test(cleaned)) return false;
  return /^[a-z0-9][a-z0-9._-]{2,63}$/i.test(cleaned);
}

export function resolveOriginalRecapModelChain(preferredModel?: string): string[] {
  const cleaned = String(preferredModel || '').trim();
  const baseChain = [...ORIGINAL_RECAP_FALLBACK_MODEL_CHAIN];
  if (!cleaned || cleaned === 'auto' || !isSupportedOriginalRecapAiModel(cleaned)) {
    return baseChain;
  }
  const rest = baseChain.filter((m) => m !== cleaned);
  return [cleaned, ...rest];
}

export interface AnalysisWindow {
  agentNumber: number;
  totalAgents: number;
  startSec: number;
  endSec: number;
  clipDurationSec: number;
}

export interface RawSceneBeat {
  relStartSec: number;
  relEndSec: number;
  visualAction: string;
  dialogueOrSound: string;
  importance: 'high' | 'medium' | 'low';
}

export interface AbsoluteSceneBeat extends RawSceneBeat {
  absStartSec: number;
  absEndSec: number;
  agentNumber: number;
}

export interface SceneObserverOutput {
  summary: string;
  beats: RawSceneBeat[];
}

export interface MasterStoryBlueprint {
  suggestedTitle: string;
  masterSummary: string;
}

export interface GeneratedSentenceItem {
  index: number;
  text: string;
  originalText?: string;
  refSec: number;
  visualHint: string;
}

export interface TimeRange {
  startSec: number;
  endSec: number;
}

export interface SceneMatchItem {
  sentenceIndex: number;
  relStartSec: number;
  relEndSec: number;
  absStartSec: number;
  absEndSec: number;
  reason: string;
  needsFallback?: false;
}

export interface SceneMatchFallback {
  sentenceIndex: number;
  needsFallback: true;
  reason: string;
}

export type SceneMatchResult = SceneMatchItem | SceneMatchFallback;

export interface VoiceoverTimelineItem {
  sentenceIndex: number;
  text: string;
  voiceStartSec: number;
  voiceEndSec: number;
  voiceDurationSec: number;
  visualStartSec: number;
  visualEndSec: number;
  visualDurationSec: number;
  tempoRatio?: number;
  rawVoiceDurationSec?: number;
}

export interface AudioMixSummary {
  sampleRateHz: 44100;
  channels: 2;
  codec: 'aac';
  bitrate: '192k';
  useOriginalAudio: boolean;
  hasSourceAudio: boolean;
  originalAudioVolume: number;
  hasBgm: boolean;
  backgroundMusicVolume: number;
  hasSfx: boolean;
  sfxVolume: number;
  sfxDelayMs: number;
  filterComplex: string;
}

export interface SubtitleTimelineItem {
  sentenceIndex: number;
  text: string;
  startSec: number;
  endSec: number;
}

export interface OriginalRecapResult {
  success: boolean;
  title: string;
  masterSummary: string;
  sentences: GeneratedSentenceItem[];
  sceneMatches: SceneMatchResult[];
  voiceoverTimeline: VoiceoverTimelineItem[];
  audioMix: AudioMixSummary | Record<string, unknown>;
  subtitleTimeline: SubtitleTimelineItem[];
  outputVideo: string;
  warnings: string[];
  error?: string;
}

export interface FlowStageStatus {
  step: number;
  key: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'warning' | 'error';
  detail?: string;
}

export const ORIGINAL_RECAP_FLOW_STAGES: ReadonlyArray<{ step: number; key: string; label: string }> = [
  { step: 1, key: 'split_windows', label: 'Split source video into analysis windows' },
  { step: 2, key: 'scene_observer', label: 'Analyze every window with Scene Observer Agent' },
  { step: 3, key: 'merge_beats', label: 'Merge all chronological beat logs' },
  { step: 4, key: 'master_blueprint', label: 'Generate Master Story Blueprint' },
  { step: 5, key: 'spoken_script', label: 'Generate main spoken recap script' },
  { step: 6, key: 'sentence_editor', label: 'Rewrite and polish every sentence individually' },
  { step: 7, key: 'scene_match', label: 'Match every sentence with non-repeating video interval' },
  { step: 8, key: 'voiceover_gen', label: 'Generate sentence-by-sentence voiceover' },
  { step: 9, key: 'duration_match', label: 'Match voice duration with visual duration' },
  { step: 10, key: 'audio_mix', label: 'Mix voiceover, original audio, BGM, and SFX' },
  { step: 11, key: 'subtitles', label: 'Generate subtitles' },
  { step: 12, key: 'video_render', label: 'Render final recap video' }
];

export const SHORT_FLOW_STAGE_LABELS: Record<string, { en: string; my: string }> = {
  split_windows: { en: 'Split video', my: 'ဗီဒီယိုပိုင်းခွဲခြင်း' },
  scene_observer: { en: 'Analyze scenes', my: 'ဇာတ်ကွက်လေ့လာခြင်း' },
  merge_beats: { en: 'Merge timeline', my: 'အချိန်စဉ်စုစည်းခြင်း' },
  master_blueprint: { en: 'Story blueprint', my: 'ဇာတ်ညွှန်းအနှစ်ချုပ်' },
  spoken_script: { en: 'Write script', my: 'စကားပြောဇာတ်ညွှန်းရေးခြင်း' },
  sentence_editor: { en: 'Polish lines', my: 'စာကြောင်းချောမွေ့အောင်ပြင်ခြင်း' },
  scene_match: { en: 'Match scenes', my: 'ဇာတ်ဝင်ခန်းတွဲစပ်ခြင်း' },
  voiceover_gen: { en: 'Voiceover', my: 'အသံသွင်းခြင်း' },
  duration_match: { en: 'Sync pacing', my: 'အသံနှင့်ဗီဒီယိုချိန်ညှိခြင်း' },
  audio_mix: { en: 'Mix audio', my: 'အသံနှင့်တေးဂီတပေါင်းစပ်ခြင်း' },
  subtitles: { en: 'Subtitles', my: 'စာတန်းထိုးဖန်တီးခြင်း' },
  video_render: { en: 'Render video', my: 'ဗီဒီယိုထုတ်လုပ်ခြင်း' }
};

export function computeFlowProgressPercent(stages: ReadonlyArray<FlowStageStatus>): number {
  const total = stages.length || 12;
  const completed = stages.filter((s) => s.status === 'completed').length;
  if (completed >= total) return 100;
  const running = stages.some((s) => s.status === 'running') ? 0.45 : 0;
  return Math.max(0, Math.min(99, Math.round(((completed + running) / total) * 100)));
}

export interface StoryComboPreset {
  id: string;
  emoji: string;
  labelMy: string;
  labelEn: string;
  hintMy: string;
  hintEn: string;
  category: OriginalRecapCategory;
  scriptStyle: ScriptStyle;
  narrationTone: NarrationTone;
}

export const STORY_COMBO_PRESETS: readonly StoryComboPreset[] = [
  {
    id: 'horror_mystery',
    emoji: '👻',
    labelMy: 'သရဲ / လျှို့ဝှက်',
    labelEn: 'Horror & Mystery',
    hintMy: 'စိတ်လှုပ်ရှားဖွယ် ဇာတ်ရှိန်တင်',
    hintEn: 'Suspenseful twist storytelling',
    category: 'Mystery / Thriller / True Crime',
    scriptStyle: 'Storytelling',
    narrationTone: 'Dramatic'
  },
  {
    id: 'action_movie',
    emoji: '💥',
    labelMy: 'အက်ရှင် / ရုပ်ရှင်',
    labelEn: 'Action Movie',
    hintMy: 'သွက်သွက်လက်လက် အမြန်ချုပ်',
    hintEn: 'Fast-paced crisp movie recap',
    category: 'Movie / Series',
    scriptStyle: 'Fast Recap',
    narrationTone: 'Dramatic'
  },
  {
    id: 'drama_dialogue',
    emoji: '🎭',
    labelMy: 'ဒရာမာ / စကားပြော',
    labelEn: 'Drama & Dialogue',
    hintMy: 'ဇာတ်ကြောင်း + စကားပြော တွဲဖက်',
    hintEn: 'Narration + character quotes',
    category: 'Movie / Series',
    scriptStyle: 'Hybrid Dialogue',
    narrationTone: 'Natural'
  },
  {
    id: 'anime_hype',
    emoji: '⚔️',
    labelMy: 'Anime / အန်နီမေးရှင်း',
    labelEn: 'Anime Recap',
    hintMy: 'တိုက်ပွဲစိတ်လှုပ်ရှားမှု အပြည့်',
    hintEn: 'High-energy anime action',
    category: 'Anime / Animation',
    scriptStyle: 'Fast Recap',
    narrationTone: 'Dramatic'
  },
  {
    id: 'wildlife_natgeo',
    emoji: '🦁',
    labelMy: 'တိရစ္ဆာန် / မှတ်တမ်း',
    labelEn: 'Wildlife NatGeo',
    hintMy: 'National Geographic မှတ်တမ်းဟန်',
    hintEn: 'Calm nature documentary',
    category: 'Animal / Wildlife',
    scriptStyle: 'Documentary',
    narrationTone: 'Documentary'
  },
  {
    id: 'diy_restore',
    emoji: '🔧',
    labelMy: 'DIY / ပြုပြင် / ချက်ပြုတ်',
    labelEn: 'DIY & Cooking',
    hintMy: 'တစ်ဆင့်ချင်း သဘာဝကျကျ',
    hintEn: 'Smooth step-by-step flow',
    category: 'Crafting / DIY / Cooking / Restoration',
    scriptStyle: 'Natural Flow',
    narrationTone: 'Natural'
  },
  {
    id: 'science_history',
    emoji: '🔬',
    labelMy: 'သိပ္ပံ / သမိုင်း',
    labelEn: 'Science & History',
    hintMy: 'အချက်အလက်တိကျ မှတ်တမ်းဟန်',
    hintEn: 'Authoritative factual breakdown',
    category: 'Science / History',
    scriptStyle: 'Documentary',
    narrationTone: 'Documentary'
  },
  {
    id: 'tiktok_viral',
    emoji: '🔥',
    labelMy: 'TikTok / Gen Z Viral',
    labelEn: 'Viral Gen Z',
    hintMy: 'လူငယ်ကြိုက် သွက်လက်စတိုင်',
    hintEn: 'Punchy modern social style',
    category: 'Movie / Series',
    scriptStyle: 'Gen Z',
    narrationTone: 'Dramatic'
  }
];

export const SUBTITLE_BOX_COLOR_PRESETS: ReadonlyArray<{ id: string; label: string; hex: string }> = [
  { id: 'black', label: 'Black', hex: '#000000' },
  { id: 'navy', label: 'Navy', hex: '#0F172A' },
  { id: 'crimson', label: 'Red', hex: '#B91C1C' },
  { id: 'gold', label: 'Gold', hex: '#B45309' },
  { id: 'emerald', label: 'Green', hex: '#047857' },
  { id: 'purple', label: 'Purple', hex: '#6D28D9' },
  { id: 'pink', label: 'Pink', hex: '#BE185D' },
  { id: 'teal', label: 'Teal', hex: '#0F766E' }
];

export interface ProDirectorVoiceOption {
  id: string;
  nameEn: string;
  nameMy: string;
  tone: string;
  genderLabel: 'Male' | 'Female' | 'Neutral';
  tier: 'free' | 'pro';
  geminiVoice: string;
  orbGradient: string;
}

export const PRO_DIRECTOR_EXTRA_VOICES: readonly ProDirectorVoiceOption[] = [
  {
    id: 'achernar',
    nameEn: 'Achernar · Female (Soft Warm Pro)',
    nameMy: 'Achernar · Female (နူးညံ့ချိုသာ Pro)',
    tone: 'Soft & Gentle Drama',
    genderLabel: 'Female',
    tier: 'pro',
    geminiVoice: 'Achernar',
    orbGradient: 'radial-gradient(circle at 30% 30%, #fbcfe8, #be185d)'
  },
  {
    id: 'algenib',
    nameEn: 'Algenib · Male (Gravelly Horror Pro)',
    nameMy: 'Algenib · Male (ဩရှရှ သရဲ/သည်းထိတ်ရင်ဖို Pro)',
    tone: 'Gravelly & Suspense',
    genderLabel: 'Male',
    tier: 'pro',
    geminiVoice: 'Algenib',
    orbGradient: 'radial-gradient(circle at 30% 30%, #f87171, #7f1d1d)'
  },
  {
    id: 'algieba',
    nameEn: 'Algieba · Male (Smooth Cinema Pro)',
    nameMy: 'Algieba · Male (ချောမွေ့တည်ငြိမ် Pro)',
    tone: 'Smooth & Cinematic',
    genderLabel: 'Male',
    tier: 'pro',
    geminiVoice: 'Algieba',
    orbGradient: 'radial-gradient(circle at 30% 30%, #60a5fa, #1e3a8a)'
  },
  {
    id: 'callirrhoe',
    nameEn: 'Callirrhoe · Female (Easygoing Pro)',
    nameMy: 'Callirrhoe · Female (သဘာဝစကားပြော Pro)',
    tone: 'Easygoing & Natural',
    genderLabel: 'Female',
    tier: 'pro',
    geminiVoice: 'Callirrhoe',
    orbGradient: 'radial-gradient(circle at 30% 30%, #f472b6, #9d174d)'
  },
  {
    id: 'despina',
    nameEn: 'Despina · Female (Velvet Story Pro)',
    nameMy: 'Despina · Female (ဇာတ်ကြောင်းပြောချောမွေ့ Pro)',
    tone: 'Warm Storytelling',
    genderLabel: 'Female',
    tier: 'pro',
    geminiVoice: 'Despina',
    orbGradient: 'radial-gradient(circle at 30% 30%, #c084fc, #6b21a8)'
  },
  {
    id: 'enceladus',
    nameEn: 'Enceladus · Male (Breathy Thriller Pro)',
    nameMy: 'Enceladus · Male (လျှို့ဝှက်သည်းထိတ် Pro)',
    tone: 'Breathy Thriller',
    genderLabel: 'Male',
    tier: 'pro',
    geminiVoice: 'Enceladus',
    orbGradient: 'radial-gradient(circle at 30% 30%, #94a3b8, #1e293b)'
  },
  {
    id: 'erinome',
    nameEn: 'Erinome · Female (Clear News Pro)',
    nameMy: 'Erinome · Female (ရှင်းလင်းပြတ်သား Pro)',
    tone: 'Clear & Informative',
    genderLabel: 'Female',
    tier: 'pro',
    geminiVoice: 'Erinome',
    orbGradient: 'radial-gradient(circle at 30% 30%, #2dd4bf, #115e59)'
  },
  {
    id: 'gacrux',
    nameEn: 'Gacrux · Female (Mature Documentary Pro)',
    nameMy: 'Gacrux · Female (ရင့်ကျက်မှတ်တမ်း Pro)',
    tone: 'Mature Documentary',
    genderLabel: 'Female',
    tier: 'pro',
    geminiVoice: 'Gacrux',
    orbGradient: 'radial-gradient(circle at 30% 30%, #fbbf24, #92400e)'
  },
  {
    id: 'iapetus',
    nameEn: 'Iapetus · Male (Crisp Action Pro)',
    nameMy: 'Iapetus · Male (သွက်လက်ပြတ်သား Pro)',
    tone: 'Clear & Energetic',
    genderLabel: 'Male',
    tier: 'pro',
    geminiVoice: 'Iapetus',
    orbGradient: 'radial-gradient(circle at 30% 30%, #fb923c, #9a3412)'
  },
  {
    id: 'sulafat',
    nameEn: 'Sulafat · Female (Warm Bright Pro)',
    nameMy: 'Sulafat · Female (နွေးထွေးတက်ကြွ Pro)',
    tone: 'Warm & Bright',
    genderLabel: 'Female',
    tier: 'pro',
    geminiVoice: 'Sulafat',
    orbGradient: 'radial-gradient(circle at 30% 30%, #fde047, #ca8a04)'
  },
  {
    id: 'umbriel',
    nameEn: 'Umbriel · Male (Calm Steady Pro)',
    nameMy: 'Umbriel · Male (အေးဆေးတည်ငြိမ် Pro)',
    tone: 'Calm & Steady',
    genderLabel: 'Male',
    tier: 'pro',
    geminiVoice: 'Umbriel',
    orbGradient: 'radial-gradient(circle at 30% 30%, #22d3ee, #155e75)'
  },
  {
    id: 'zubenelgenubi',
    nameEn: 'Zubenelgenubi · Male (Casual Gen Z Pro)',
    nameMy: 'Zubenelgenubi · Male (လူငယ်စကားပြော Pro)',
    tone: 'Casual & Real',
    genderLabel: 'Male',
    tier: 'pro',
    geminiVoice: 'Zubenelgenubi',
    orbGradient: 'radial-gradient(circle at 30% 30%, #4ade80, #166534)'
  }
];

export const PRO_DIRECTOR_VOICE_OPTIONS: readonly ProDirectorVoiceOption[] = [
  ...VOICE_OPTIONS.map((v) => ({
    id: v.id,
    nameEn: v.nameEn,
    nameMy: v.nameMy,
    tone: v.tone,
    genderLabel: v.genderLabel,
    tier: v.tier,
    geminiVoice: v.geminiVoice,
    orbGradient: v.orbGradient
  })),
  ...PRO_DIRECTOR_EXTRA_VOICES
];

export interface OriginalRecapVoiceSpec {
  engine: 'edge-neural' | 'gemini-tts';
  voiceGender: VoiceGender;
  edgeVoiceName?: string;
  edgeRate?: string;
  edgePitch?: string;
  edgeFfmpegFilter?: string;
  geminiVoiceName: string;
}

const GEMINI_VOICE_MAP: Record<string, { geminiVoiceName: string; voiceGender: VoiceGender }> = {
  kore: { geminiVoiceName: 'Kore', voiceGender: 'kore' },
  aoede: { geminiVoiceName: 'Aoede', voiceGender: 'aoede' },
  charon: { geminiVoiceName: 'Charon', voiceGender: 'charon' },
  leda: { geminiVoiceName: 'Leda', voiceGender: 'leda' },
  fenrir: { geminiVoiceName: 'Fenrir', voiceGender: 'fenrir' },
  puck: { geminiVoiceName: 'Puck', voiceGender: 'puck' },
  orus: { geminiVoiceName: 'Orus', voiceGender: 'orus' },
  zephyr: { geminiVoiceName: 'Zephyr', voiceGender: 'zephyr' },
  achernar: { geminiVoiceName: 'Achernar', voiceGender: 'aoede' },
  algenib: { geminiVoiceName: 'Algenib', voiceGender: 'charon' },
  algieba: { geminiVoiceName: 'Algieba', voiceGender: 'orus' },
  callirrhoe: { geminiVoiceName: 'Callirrhoe', voiceGender: 'leda' },
  despina: { geminiVoiceName: 'Despina', voiceGender: 'aoede' },
  enceladus: { geminiVoiceName: 'Enceladus', voiceGender: 'charon' },
  erinome: { geminiVoiceName: 'Erinome', voiceGender: 'leda' },
  gacrux: { geminiVoiceName: 'Gacrux', voiceGender: 'kore' },
  iapetus: { geminiVoiceName: 'Iapetus', voiceGender: 'fenrir' },
  sulafat: { geminiVoiceName: 'Sulafat', voiceGender: 'zephyr' },
  umbriel: { geminiVoiceName: 'Umbriel', voiceGender: 'orus' },
  zubenelgenubi: { geminiVoiceName: 'Zubenelgenubi', voiceGender: 'puck' }
};

function resolveEdgeNeuralVoiceForLanguage(isFemale: boolean, targetLanguage?: string): string {
  const lang = String(targetLanguage || 'Burmese').trim().toLowerCase();
  if (lang.includes('english') || lang === 'en') {
    return isFemale ? 'en-US-AvaNeural' : 'en-US-AndrewNeural';
  }
  if (lang.includes('thai') || lang === 'th') {
    return isFemale ? 'th-TH-PremwadeeNeural' : 'th-TH-NiwatNeural';
  }
  if (lang.includes('japanese') || lang === 'ja') {
    return isFemale ? 'ja-JP-NanamiNeural' : 'ja-JP-KeitaNeural';
  }
  if (lang.includes('korean') || lang === 'ko') {
    return isFemale ? 'ko-KR-SunHiNeural' : 'ko-KR-InJoonNeural';
  }
  if (lang.includes('chinese') || lang === 'zh') {
    return isFemale ? 'zh-CN-XiaoxiaoNeural' : 'zh-CN-YunxiNeural';
  }
  if (lang.includes('spanish') || lang === 'es') {
    return isFemale ? 'es-ES-ElviraNeural' : 'es-ES-AlvaroNeural';
  }
  return isFemale ? 'my-MM-NilarNeural' : 'my-MM-ThihaNeural';
}

export function resolveOriginalRecapVoiceSpec(
  voiceId?: string,
  targetLanguage?: string
): OriginalRecapVoiceSpec {
  const norm = String(voiceId || 'Kore').trim().toLowerCase();
  if (norm === 'male' || norm === 'thiha' || norm === 'my-mm-thihaneural') {
    return {
      engine: 'edge-neural',
      voiceGender: 'male',
      edgeVoiceName: resolveEdgeNeuralVoiceForLanguage(false, targetLanguage),
      edgeRate: '+7%',
      edgePitch: '+0Hz',
      geminiVoiceName: 'Orus'
    };
  }
  if (norm === 'female' || norm === 'nilar' || norm === 'my-mm-nilarneural') {
    return {
      engine: 'edge-neural',
      voiceGender: 'female',
      edgeVoiceName: resolveEdgeNeuralVoiceForLanguage(true, targetLanguage),
      edgeRate: '+7%',
      edgePitch: '+0Hz',
      geminiVoiceName: 'Aoede'
    };
  }
  const freeVoiceOpt = VOICE_OPTIONS.find(
    (v) => v.tier === 'free' && v.id.toLowerCase() === norm
  );
  if (freeVoiceOpt) {
    return {
      engine: 'edge-neural',
      voiceGender: freeVoiceOpt.id,
      edgeVoiceName: resolveEdgeNeuralVoiceForLanguage(
        freeVoiceOpt.genderLabel === 'Female',
        targetLanguage
      ),
      edgeRate: freeVoiceOpt.edgeRate || '+7%',
      edgePitch: freeVoiceOpt.edgePitch || '+0Hz',
      edgeFfmpegFilter: freeVoiceOpt.edgeFfmpegFilter,
      geminiVoiceName: freeVoiceOpt.geminiVoice || 'Orus'
    };
  }
  const gem = GEMINI_VOICE_MAP[norm] || GEMINI_VOICE_MAP.kore;
  const matchedOption = PRO_DIRECTOR_VOICE_OPTIONS.find(
    (v) => v.id.toLowerCase() === norm || v.geminiVoice.toLowerCase() === norm
  );
  const isFemaleFallback = matchedOption?.genderLabel === 'Female';
  return {
    engine: 'gemini-tts',
    voiceGender: gem.voiceGender,
    edgeVoiceName: resolveEdgeNeuralVoiceForLanguage(isFemaleFallback, targetLanguage),
    edgeRate: '+7%',
    edgePitch: '+0Hz',
    geminiVoiceName: gem.geminiVoiceName
  };
}

/**
 * Cleans stray quotes, brackets, markdown markers, and control characters from a recap sentence
 * when retrying Gemini TTS after an empty-audio candidate response.
 */
export function sanitizeTextForTtsRetry(text: string): string {
  const cleaned = String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[*_`~#|<>[\]{}]/g, ' ')
    .replace(/["""''„‟«»]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || String(text || '').trim();
}

/**
 * Extracts base64 audio bytes from any candidate/part in a Gemini TTS GenerateContentResponse
 * and surfaces the first candidate's finishReason for diagnostics.
 */
export function extractBase64AudioFromGeminiResponse(response: {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{
        inlineData?: { data?: string; mimeType?: string };
      }>;
    };
  }>;
} | null | undefined): { base64Audio: string | null; finishReason: string | null } {
  const candidates = Array.isArray(response?.candidates) ? response!.candidates! : [];
  let finishReason: string | null = null;
  for (const cand of candidates) {
    if (!finishReason && cand?.finishReason) {
      finishReason = String(cand.finishReason);
    }
    const parts = Array.isArray(cand?.content?.parts) ? cand.content!.parts! : [];
    for (const part of parts) {
      const data = part?.inlineData?.data;
      if (typeof data === 'string' && data.trim().length > 0) {
        return { base64Audio: data, finishReason };
      }
    }
  }
  return { base64Audio: null, finishReason };
}

export interface OriginalRecapVideoEditFilterPlan {
  outW: number;
  outH: number;
  filterGraphParts: string[];
  outputLabel: string;
}

/**
 * Builds post-concat FFmpeg video filter chain for Aspect Ratio framing (9:16, 16:9, 4:5, 1:1, original),
 * Anti-Copyright effects (Mirror, Zoom, Crop, Color Shift presets, Film Grain, HD 1080p),
 * and Watermark Blur — applied BEFORE subtitle burn-in so subtitles stay sharp and upright.
 */
export function resolveSafeRenderOutputFps(probeFps?: number): number {
  const n = Number(probeFps);
  if (!Number.isFinite(n) || n <= 0) return 30;
  return Math.max(24, Math.min(30, Math.round(n)));
}

export function resolveSafeWorkingDimensions(
  probeW: number,
  probeH: number,
  editSettings?: OriginalRecapEditSettings
): { width: number; height: number } {
  const safeW = Math.max(320, Math.round((probeW || 1280) / 2) * 2);
  const safeH = Math.max(320, Math.round((probeH || 720) / 2) * 2);
  const maxLongSide = editSettings?.outputHD ? 1920 : 1280;
  const currentLongSide = Math.max(safeW, safeH);
  if (currentLongSide <= maxLongSide) {
    return { width: safeW, height: safeH };
  }
  const scale = maxLongSide / currentLongSide;
  const w = Math.max(320, Math.floor((safeW * scale) / 2) * 2);
  const h = Math.max(320, Math.floor((safeH * scale) / 2) * 2);
  return { width: w, height: h };
}

export interface FfmpegRenderSpeedProfile {
  threads: number;
  filterThreads: number;
  preset: 'ultrafast' | 'superfast';
  crf: string;
  maxrate: string;
  bufsize: string;
}

/**
 * Computes a memory-safe, multi-core FFmpeg render profile so Single-Pass Render and
 * resize exports saturate available CPU cores (capped at 8 to avoid libx264 RAM spikes)
 * while parallel segment workers split cores evenly without fighting each other.
 */
export function resolveFfmpegRenderSpeedProfile(params: {
  mode: 'single_pass' | 'parallel_segment' | 'resize_export';
  cpuCount?: number;
  outputHD?: boolean;
}): FfmpegRenderSpeedProfile {
  const safeCpus = Math.max(1, Math.floor(Number(params.cpuCount) || 4));
  if (params.mode === 'parallel_segment') {
    const threads = Math.max(2, Math.min(4, Math.floor(safeCpus / 2) || 2));
    return {
      threads,
      filterThreads: Math.max(2, Math.min(4, threads)),
      preset: 'ultrafast',
      crf: '20',
      maxrate: params.outputHD ? '8M' : '6M',
      bufsize: params.outputHD ? '16M' : '12M'
    };
  }

  const threads = Math.max(2, Math.min(8, safeCpus));
  const filterThreads = Math.max(2, Math.min(4, threads));
  if (params.mode === 'resize_export') {
    return {
      threads,
      filterThreads,
      preset: 'superfast',
      crf: '22',
      maxrate: params.outputHD ? '7M' : '5M',
      bufsize: params.outputHD ? '14M' : '10M'
    };
  }

  // single_pass final render: superfast preserves CABAC + deblocking clarity while running ~2x+ faster than veryfast
  return {
    threads,
    filterThreads,
    preset: 'superfast',
    crf: '23',
    maxrate: params.outputHD ? '7M' : '5M',
    bufsize: params.outputHD ? '14M' : '10M'
  };
}

/**
 * Builds the linear direct-contiguous FFmpeg video filter chain, skipping redundant
 * per-frame scale+pad when source dimensions already match safe working dimensions.
 */
export function buildDirectContiguousVideoFilter(params: {
  safeFps: number;
  targetDurationSec: number;
  probeWidth: number;
  probeHeight: number;
  workWidth: number;
  workHeight: number;
  outputLabel: string;
}): string {
  const targetDur = Math.max(0.2, Number(params.targetDurationSec) || 0.2).toFixed(3);
  const needsScale =
    Math.round(params.probeWidth || 0) !== Math.round(params.workWidth) ||
    Math.round(params.probeHeight || 0) !== Math.round(params.workHeight);
  const scalePart = needsScale
    ? `,scale=${params.workWidth}:${params.workHeight}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${params.workWidth}:${params.workHeight}:(ow-iw)/2:(oh-ih)/2`
    : '';
  return `[0:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1.5,fps=${params.safeFps},trim=duration=${targetDur},setpts=PTS-STARTPTS${scalePart},format=yuv420p${params.outputLabel}`;
}

export interface ContiguousTimelineCheck {
  contiguous: boolean;
  startSec: number;
  endSec: number;
  targetDurationSec: number;
}

/**
 * Detects whether matched visual clips already form one uninterrupted contiguous span of the
 * original source video (e.g. Original / မူရင်းအတိုင်း mode) with ~1.0x speed, allowing FFmpeg
 * to stream the source video directly in ONE linear pass instead of slicing & concatenating 80+
 * separate temp clips.
 */
export function isContiguousFullSourceTimeline(
  matchedItems: ReadonlyArray<{
    match: { absStartSec: number; absEndSec: number };
    voiceItem: { voiceDurationSec: number };
  }>,
  sourceDurationSec?: number
): ContiguousTimelineCheck {
  if (!Array.isArray(matchedItems) || matchedItems.length === 0) {
    return { contiguous: false, startSec: 0, endSec: 0, targetDurationSec: 0 };
  }
  const firstStart = Number(matchedItems[0].match.absStartSec) || 0;
  let totalVoiceDur = 0;
  let prevEnd = firstStart;

  for (let i = 0; i < matchedItems.length; i++) {
    const m = matchedItems[i].match;
    const v = matchedItems[i].voiceItem;
    const s = Number(m.absStartSec);
    const e = Number(m.absEndSec);
    const vDur = Number(v.voiceDurationSec);
    if (!Number.isFinite(s) || !Number.isFinite(e) || !Number.isFinite(vDur) || e <= s || vDur <= 0) {
      return { contiguous: false, startSec: 0, endSec: 0, targetDurationSec: 0 };
    }
    if (i > 0 && Math.abs(s - prevEnd) > 0.15) {
      return { contiguous: false, startSec: 0, endSec: 0, targetDurationSec: 0 };
    }
    const visDur = e - s;
    const ratio = vDur / Math.max(0.05, visDur);
    if (Math.abs(visDur - vDur) > 0.18 && (ratio < 0.96 || ratio > 1.04)) {
      return { contiguous: false, startSec: 0, endSec: 0, targetDurationSec: 0 };
    }
    prevEnd = e;
    totalVoiceDur += vDur;
  }

  const spanDur = prevEnd - firstStart;
  if (spanDur <= 0.1 || Math.abs(spanDur - totalVoiceDur) > 0.5) {
    return { contiguous: false, startSec: 0, endSec: 0, targetDurationSec: 0 };
  }
  const clampedEnd =
    Number.isFinite(sourceDurationSec) && (sourceDurationSec as number) > 0
      ? Math.min(prevEnd, sourceDurationSec as number)
      : prevEnd;

  return {
    contiguous: true,
    startSec: Math.max(0, Number(firstStart.toFixed(3))),
    endSec: Math.max(0.2, Number(clampedEnd.toFixed(3))),
    targetDurationSec: Math.max(0.2, Number(totalVoiceDur.toFixed(3)))
  };
}

export function buildOriginalRecapVideoEditFilters(
  sourceW: number,
  sourceH: number,
  editSettings?: OriginalRecapEditSettings,
  inputLabel = '[vconcat]'
): OriginalRecapVideoEditFilterPlan {
  const safeWork = resolveSafeWorkingDimensions(sourceW, sourceH, editSettings);
  const safeSrcW = safeWork.width;
  const safeSrcH = safeWork.height;
  const cfg = editSettings || {};
  const aspectRatio: AspectRatioMode = cfg.aspectRatio || 'original';
  const fitMode: FramingFitMode = cfg.fitMode === 'crop' ? 'crop' : 'pad';

  const layout = computeAspectCanvasLayout(safeSrcW, safeSrcH, aspectRatio, { fitMode });
  let outW = layout.outW;
  let outH = layout.outH;

  if (cfg.outputHD) {
    const minLongSide = 1080;
    const currentLongSide = Math.max(outW, outH);
    if (currentLongSide < minLongSide) {
      const scaleUp = minLongSide / currentLongSide;
      outW = Math.max(320, Math.round((outW * scaleUp) / 2) * 2);
      outH = Math.max(320, Math.round((outH * scaleUp) / 2) * 2);
    }
  }

  const parts: string[] = [];
  let curLabel = inputLabel;

  // 1) Pre-framing Anti-Copyright transforms on source frames
  const preFilters: string[] = [];
  if (cfg.mirror) {
    preFilters.push('hflip');
  }
  if (cfg.crop) {
    preFilters.push('crop=iw*0.92:ih*0.92:iw*0.04:ih*0.04');
  }
  if (cfg.zoom) {
    preFilters.push('crop=iw/1.07:ih/1.07:(iw-iw/1.07)/2:(ih-ih/1.07)/2');
  }
  if (cfg.colorShift) {
    const preset = resolveColorShiftPreset(cfg.colorShiftPreset || 'vivid');
    if (preset?.ffmpegFilter) {
      preFilters.push(preset.ffmpegFilter);
    }
  }
  if (cfg.grain) {
    preFilters.push('noise=alls=7:allf=t+u');
  }

  if (preFilters.length > 0) {
    parts.push(`${curLabel}${preFilters.join(',')}[vedit_pre]`);
    curLabel = '[vedit_pre]';
  }

  // 2) Aspect ratio framing (blurred backdrop pad vs full-bleed center crop vs original scale)
  if (aspectRatio !== 'original') {
    if (fitMode === 'crop') {
      parts.push(
        `${curLabel}scale=${outW}:${outH}:flags=fast_bilinear:force_original_aspect_ratio=increase,crop=${outW}:${outH},setsar=1[vframed]`
      );
      curLabel = '[vframed]';
    } else {
      const bgW = Math.max(180, Math.floor(outW / 4 / 2) * 2);
      const bgH = Math.max(180, Math.floor(outH / 4 / 2) * 2);
      parts.push(`${curLabel}split=2[vbg_in][vfg_in]`);
      parts.push(
        `[vbg_in]scale=${bgW}:${bgH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${bgW}:${bgH},boxblur=6:2,eq=brightness=-0.08:saturation=0.85,scale=${outW}:${outH}:flags=fast_bilinear[vbg_blur]`
      );
      parts.push(
        `[vfg_in]scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=fast_bilinear[vfg_scaled]`
      );
      parts.push(`[vbg_blur][vfg_scaled]overlay=(W-w)/2:(H-h)/2,setsar=1[vframed]`);
      curLabel = '[vframed]';
    }
  } else if (outW !== safeSrcW || outH !== safeSrcH) {
    parts.push(`${curLabel}scale=${outW}:${outH}:flags=fast_bilinear,setsar=1[vframed]`);
    curLabel = '[vframed]';
  }

  // 3) Optional Watermark Blur region on the framed output
  if (cfg.blurWatermark) {
    const bxPct = Math.max(0, Math.min(95, Number(cfg.blurX ?? 72)));
    const byPct = Math.max(0, Math.min(95, Number(cfg.blurY ?? 4)));
    const bwPct = Math.max(5, Math.min(100 - bxPct, Number(cfg.blurWidth ?? 24)));
    const bhPct = Math.max(3, Math.min(100 - byPct, Number(cfg.blurHeight ?? 10)));
    let bx = Math.max(0, Math.min(outW - 16, Math.round((bxPct / 100) * outW)));
    let by = Math.max(0, Math.min(outH - 16, Math.round((byPct / 100) * outH)));
    let bw = Math.max(16, Math.min(outW - bx, Math.round((bwPct / 100) * outW)));
    let bh = Math.max(16, Math.min(outH - by, Math.round((bhPct / 100) * outH)));
    bx -= bx % 2;
    by -= by % 2;
    bw = Math.max(16, bw - (bw % 2));
    bh = Math.max(16, bh - (bh % 2));
    if (bx + bw > outW) bw = Math.max(16, outW - bx - ((outW - bx) % 2));
    if (by + bh > outH) bh = Math.max(16, outH - by - ((outH - by) % 2));

    // In YUV420P, chroma dimensions are half of luma dimensions; clamp radii strictly within FFmpeg boxblur limits
    const minSide = Math.min(bw, bh);
    const lumaR = Math.max(1, Math.min(18, Math.floor(minSide / 2) - 1));
    const chromaR = Math.max(1, Math.min(18, Math.floor(minSide / 4) - 1));

    parts.push(`${curLabel}split=2[vblur_base][vblur_src]`);
    parts.push(`[vblur_src]crop=${bw}:${bh}:${bx}:${by},boxblur=${lumaR}:2:${chromaR}:2[vblur_box]`);
    parts.push(`[vblur_base][vblur_box]overlay=${bx}:${by}[vblurred]`);
    curLabel = '[vblurred]';
  }

  // 4) Optional Timed Blur Overlays (only visible between startSec..endSec)
  const validTimedBlurs = Array.isArray(cfg.timedBlurs)
    ? cfg.timedBlurs.filter((tb) => tb && tb.width > 1 && tb.height > 1 && tb.endSec > tb.startSec)
    : [];
  for (let i = 0; i < validTimedBlurs.length; i++) {
    const tb = validTimedBlurs[i];
    let bx = Math.max(0, Math.min(outW - 16, Math.round(((tb.x || 0) / 100) * outW)));
    let by = Math.max(0, Math.min(outH - 16, Math.round(((tb.y || 0) / 100) * outH)));
    let bw = Math.max(16, Math.min(outW - bx, Math.round(((tb.width || 30) / 100) * outW)));
    let bh = Math.max(16, Math.min(outH - by, Math.round(((tb.height || 12) / 100) * outH)));
    bx -= bx % 2;
    by -= by % 2;
    bw = Math.max(16, bw - (bw % 2));
    bh = Math.max(16, bh - (bh % 2));
    if (bx + bw > outW) bw = Math.max(16, outW - bx - ((outW - bx) % 2));
    if (by + bh > outH) bh = Math.max(16, outH - by - ((outH - by) % 2));

    const maxRadius = Math.max(2, Math.min(20, Math.floor(Math.min(bw, bh) / 4) - 1));
    const lumaR = Math.max(2, Math.min(maxRadius, Math.round((tb.blurStrength ?? 24) / 1.5)));
    const chromaR = Math.max(1, Math.min(Math.floor(maxRadius / 2), lumaR));
    const enableExpr = buildTimedBlurEnableExpr(tb.startSec, tb.endSec);

    parts.push(`${curLabel}split=2[vtbase_${i}][vtsrc_${i}]`);
    parts.push(`[vtsrc_${i}]crop=${bw}:${bh}:${bx}:${by},boxblur=${lumaR}:2:${chromaR}:1[vtbox_${i}]`);
    parts.push(`[vtbase_${i}][vtbox_${i}]overlay=${bx}:${by}:enable='${enableExpr}':shortest=1[vtout_${i}]`);
    curLabel = `[vtout_${i}]`;
  }

  return {
    outW,
    outH,
    filterGraphParts: parts,
    outputLabel: curLabel
  };
}

export type ResizeExportAspectRatio = AspectRatioMode | '3:4';

export interface OriginalRecapResizeExportPlan {
  outW: number;
  outH: number;
  filterComplex: string;
  outputLabel: string;
  aspectRatio: ResizeExportAspectRatio;
  fitMode: FramingFitMode;
  outputHD: boolean;
  tag: string;
}

/**
 * Builds a fast, clean single-pass FFmpeg filtergraph to re-export an already-finished
 * Pro Director Flow MP4 into any desired Aspect Ratio (9:16, 16:9, 1:1, 4:5, 3:4, original),
 * Fit Mode (blur pad vs full crop), and Resolution (720p vs 1080p HD) without re-running AI/TTS.
 */
export function buildOriginalRecapResizeExportPlan(params: {
  srcW: number;
  srcH: number;
  aspectRatio: ResizeExportAspectRatio;
  fitMode?: FramingFitMode;
  outputHD?: boolean;
}): OriginalRecapResizeExportPlan {
  const safeSrcW = Math.max(2, Math.round(params.srcW || 1280));
  const safeSrcH = Math.max(2, Math.round(params.srcH || 720));
  const aspectRatio: ResizeExportAspectRatio = params.aspectRatio || 'original';
  const fitMode: FramingFitMode = params.fitMode === 'crop' ? 'crop' : 'pad';
  const outputHD = Boolean(params.outputHD);

  const layout = computeAspectCanvasLayout(
    safeSrcW,
    safeSrcH,
    aspectRatio === '3:4' ? 'original' : aspectRatio,
    {
      outputHD,
      fitMode
    }
  );
  let rawOutW = layout.outW;
  let rawOutH = layout.outH;
  if (aspectRatio === '3:4') {
    rawOutW = outputHD ? 1080 : 720;
    rawOutH = outputHD ? 1440 : 960;
  } else if (aspectRatio === 'original' && outputHD) {
    const shortEdge = Math.min(safeSrcW, safeSrcH);
    if (shortEdge > 0 && shortEdge < 1080) {
      const scale = 1080 / shortEdge;
      rawOutW = Math.round(safeSrcW * scale);
      rawOutH = Math.round(safeSrcH * scale);
    }
  }
  const outW = Math.max(2, rawOutW - (rawOutW % 2));
  const outH = Math.max(2, rawOutH - (rawOutH % 2));

  let filterComplex: string;
  if (aspectRatio === 'original' && outW === safeSrcW && outH === safeSrcH) {
    filterComplex = `[0:v]setsar=1[vout]`;
  } else if (aspectRatio === 'original') {
    filterComplex = `[0:v]scale=${outW}:${outH}:flags=lanczos,setsar=1[vout]`;
  } else if (fitMode === 'crop') {
    // When cropping a finished portrait (9:16) recap video to landscape (16:9), anchor vertically
    // to keep the lower-middle frame (~52%..84%) visible so burned-in bottom subtitles stay inside the frame.
    const isPortraitToLandscape = safeSrcH > safeSrcW && outW > outH;
    const cropExpr = isPortraitToLandscape
      ? `crop=${outW}:${outH}:(iw-${outW})/2:min(ih-${outH}\\,max(0\\,round(ih*0.84-${outH})))`
      : `crop=${outW}:${outH}`;
    filterComplex = `[0:v]scale=${outW}:${outH}:force_original_aspect_ratio=increase,${cropExpr},setsar=1[vout]`;
  } else {
    // Downscale the background branch 4x before boxblur so 720p/1080p blur-pad uses ~16x less RAM & CPU
    // and never triggers container OOM restarts during post-recap video resizing.
    const bgW = Math.max(180, Math.floor(outW / 4 / 2) * 2);
    const bgH = Math.max(180, Math.floor(outH / 4 / 2) * 2);
    filterComplex = [
      `[0:v]split=2[vbg_in][vfg_in]`,
      `[vbg_in]scale=${bgW}:${bgH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${bgW}:${bgH},boxblur=6:2,eq=brightness=-0.08:saturation=0.85,scale=${outW}:${outH}:flags=bilinear[vbg_blur]`,
      `[vfg_in]scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=bilinear[vfg_scaled]`,
      `[vbg_blur][vfg_scaled]overlay=(W-w)/2:(H-h)/2,setsar=1[vout]`
    ].join(';');
  }

  const ratioSlug = aspectRatio.replace(/[^a-zA-Z0-9]+/g, 'x');
  const tag = `${ratioSlug}_${fitMode}_${outputHD ? '1080p' : '720p'}`;

  return {
    outW,
    outH,
    filterComplex,
    outputLabel: '[vout]',
    aspectRatio,
    fitMode,
    outputHD,
    tag
  };
}

export const INVALID_JSON_RETRY_PROMPT =
  'Return valid JSON only. Do not include Markdown, explanations, comments, or code fences.';

export const NO_SUITABLE_VISUAL_RANGE_FALLBACK = {
  needsFallback: true as const,
  reason: 'No suitable non-overlapping visual range found'
};

// ============================================================================
// CATEGORY, TONE & SCRIPT STYLE PROMPTS
// ============================================================================

export function getCategoryPrompt(
  category: OriginalRecapCategory,
  customCategory?: string
): string {
  switch (category) {
    case 'Movie / Series':
      return 'CATEGORY: Movie / Series Story Recap. Focus on main characters, conflict, plot progression, turning points, and resolution.';
    case 'Animal / Wildlife':
      return 'CATEGORY: Animal & Wildlife Documentary (National Geographic style). Focus on animal species, habitat, hunting/survival behavior, natural instincts, and outcome.';
    case 'Science / History':
      return 'CATEGORY: Science / History Documentary. Focus on chronological facts, discoveries, visual demonstrations, and clear educational storytelling.';
    case 'Crafting / DIY / Cooking / Restoration':
      return 'CATEGORY: Crafting / DIY / Cooking / Restoration. Focus on raw/initial state, tools & materials, step-by-step craftsmanship transformations, and final reveal.';
    case 'Mystery / Thriller / True Crime':
      return 'CATEGORY: Mystery / Thriller / True Crime. Focus on clues, timeline, suspense, twists, and final revelation.';
    case 'Anime / Animation':
      return 'CATEGORY: Anime / Animation Recap. Focus on characters, action sequences, emotional stakes, and climax.';
    case 'Custom Topic':
      return `CATEGORY: Custom Topic — "${(customCategory || '').trim() || 'General Story'}". Stay 100% faithful to actual visual events.`;
    default:
      return `CATEGORY: Custom Topic — "${(customCategory || String(category)).trim()}". Stay 100% faithful to actual visual events.`;
  }
}

export function getNarrationTonePrompt(tone: NarrationTone): string {
  switch (tone) {
    case 'Documentary':
      return 'NARRATION TONE: Deep, authoritative, insightful documentary narrator.';
    case 'Natural':
      return 'NARRATION TONE: Warm, natural, conversational storyteller.';
    case 'Dramatic':
      return 'NARRATION TONE: High-retention dramatic recap narrator! Open with a strong hook and maintain crisp pacing.';
    default:
      return 'NARRATION TONE: Warm, natural, conversational storyteller.';
  }
}

export function getScriptStylePrompt(style: ScriptStyle): string {
  switch (style) {
    case 'Fast Recap':
      return 'Use short, energetic narration. Move quickly from one important event to the next. Remove repeated explanations and minor details. Open with a strong hook and maintain crisp pacing.';
    case 'Natural Flow':
      return 'Use smooth, conversational narration. Connect events naturally with simple transitions. Balance speed and explanation. Avoid sounding like a list of events.';
    case 'Hybrid Dialogue':
      return 'Use mostly narration with occasional short dialogue-style lines. Do not copy long source dialogue. Only use dialogue-like wording when the visual or audio clearly supports it. Keep the narrator’s voice dominant.';
    case 'Storytelling':
      return 'Use cinematic but factual narration. Build curiosity, tension, and emotional progression. Do not exaggerate facts or invent inner thoughts.';
    case 'Gen Z':
      return 'Use modern, concise, casual spoken language. Keep the tone energetic and relatable. Avoid excessive slang, forced memes, and emojis. Do not sacrifice factual accuracy for humor.';
    case 'News':
      return 'Use a neutral, direct, information-first tone. Prioritize who, what, when, where, why, and the result. Avoid emotional exaggeration and unsupported claims.';
    case 'Documentary':
      return 'Use calm, informative, observational narration. Explain context and cause-and-effect clearly. Avoid clickbait language and unsupported dramatic claims.';
    default:
      return 'Use smooth, conversational narration. Connect events naturally with simple transitions. Balance speed and explanation. Avoid sounding like a list of events.';
  }
}

export function isBurmeseLanguage(targetLanguage: string): boolean {
  const norm = (targetLanguage || '').trim().toLowerCase();
  return (
    norm === 'my' ||
    norm === 'burmese' ||
    norm === 'myanmar' ||
    norm.includes('burmese') ||
    norm.includes('myanmar') ||
    norm.includes('မြန်မာ')
  );
}

// ============================================================================
// STAGE 1–6 PROMPT BUILDERS
// ============================================================================

export function buildStage1SceneObserverPrompt(params: {
  agentNumber: number;
  totalAgents: number;
  category: OriginalRecapCategory;
  customCategory?: string;
  clipDurationSec: number;
}): string {
  const categoryPrompt = getCategoryPrompt(params.category, params.customCategory);
  const dur = Number(params.clipDurationSec.toFixed(2));
  return `You are Scene Observer Agent #${params.agentNumber} of ${params.totalAgents} in an Original Video Recap Studio.

${categoryPrompt}

VIDEO WINDOW CONTEXT:
- Clip-relative duration is ${dur} seconds (0.0s to ${dur}s).
- Report ALL timestamps as CLIP-RELATIVE seconds ("relStartSec" and "relEndSec" between 0.0 and ${dur}).

STRICT RULES:
1. Log ONLY what visually happens and is audibly heard in THIS clip. Never invent scenes.
2. Break into dense chronological beats every 3 to 8 seconds so fast-paced scenes and back-and-forth conversations are NEVER skipped.
3. DIALOGUE & SUBTITLE CAPTURE (CRITICAL): In "dialogueOrSound", explicitly summarize EVERY important spoken line, question, answer, argument, confession, accusation, phone call, voiceover, or on-screen subtitle/text spoken during that beat (who says what to whom). NEVER write vague "people talking" or "none" when meaningful speech is audible!
4. Mark intros/logos/static filler/credits as importance="low".
5. Mark key actions, spoken revelations, emotional confrontations, and plot turns as importance="high".

Return STRICT JSON ONLY:
{
  "summary": "3-5 sentence factual summary of this clip including key spoken revelations",
  "beats": [
    {
      "relStartSec": 0.0,
      "relEndSec": 6.5,
      "visualAction": "Specific visual description of subject, expressions, and action",
      "dialogueOrSound": "Detailed summary of spoken dialogue, on-screen text, or key sound (or 'none' only if silent)",
      "importance": "high"
    }
  ]
}`;
}

function stripPartSuffixFromTitle(rawTitle: string): string {
  return String(rawTitle || '')
    .replace(/\s*[-–—|·:(]?\s*(?:part|pt\.?|episode|ep\.?|အပိုင်း)\s*[(\[]?\s*[0-9၀-၉]+\s*[)\]]?\s*\)?\s*$/gi, '')
    .trim();
}

export function sanitizeSeriesContinuityContext(raw: unknown): SeriesContinuityContext | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawPart = Math.floor(Number(obj.partNumber) || 1);
  const partNumber = Math.max(1, Math.min(99, rawPart));

  const seriesTitle =
    typeof obj.seriesTitle === 'string'
      ? stripPartSuffixFromTitle(obj.seriesTitle).slice(0, 140)
      : '';
  const previousPartSummary =
    typeof obj.previousPartSummary === 'string'
      ? obj.previousPartSummary.replace(/\s+/g, ' ').trim().slice(0, 1600)
      : '';
  const characterGlossary =
    typeof obj.characterGlossary === 'string'
      ? obj.characterGlossary.replace(/\r\n/g, '\n').trim().slice(0, 800)
      : '';

  const normalizeLines = (val: unknown, maxCount: number): string[] => {
    if (!Array.isArray(val)) return [];
    return val
      .map((item) => (typeof item === 'string' ? item.replace(/\s+/g, ' ').trim().slice(0, 240) : ''))
      .filter(Boolean)
      .slice(0, maxCount);
  };

  const previousPartTailLines = normalizeLines(obj.previousPartTailLines, 8);
  const previousPartStyleSamples = normalizeLines(obj.previousPartStyleSamples, 6);

  const hasAnyPreviousContext = Boolean(
    previousPartSummary ||
      previousPartTailLines.length > 0 ||
      previousPartStyleSamples.length > 0 ||
      characterGlossary
  );

  // Only activate continuity mode for Part 2+ (or if explicit glossary/previous context was supplied)
  if (partNumber <= 1 && !hasAnyPreviousContext) {
    return undefined;
  }

  return {
    seriesTitle: seriesTitle || undefined,
    partNumber: Math.max(2, partNumber),
    previousPartSummary: previousPartSummary || undefined,
    previousPartTailLines: previousPartTailLines.length > 0 ? previousPartTailLines : undefined,
    previousPartStyleSamples:
      previousPartStyleSamples.length > 0 ? previousPartStyleSamples : undefined,
    characterGlossary: characterGlossary || undefined,
    lockedCategory:
      typeof obj.lockedCategory === 'string'
        ? (obj.lockedCategory as OriginalRecapCategory)
        : undefined,
    lockedNarrationTone:
      typeof obj.lockedNarrationTone === 'string'
        ? (obj.lockedNarrationTone as NarrationTone)
        : undefined,
    lockedScriptStyle:
      typeof obj.lockedScriptStyle === 'string'
        ? (obj.lockedScriptStyle as ScriptStyle)
        : undefined,
    lockedVoiceId:
      typeof obj.lockedVoiceId === 'string' && obj.lockedVoiceId.trim()
        ? obj.lockedVoiceId.trim().slice(0, 80)
        : undefined
  };
}

/**
 * Captures an exact Series Continuity handoff package from a completed Part N recap
 * so Part N+1 automatically preserves identical speaking style, sentence endings,
 * character names, terminology, story arc, and narrator voice.
 */
export function buildSeriesContinuityFromCompletedResult(params: {
  result: Pick<OriginalRecapResult, 'title' | 'masterSummary' | 'sentences'>;
  completedPartNumber: number;
  previousContext?: SeriesContinuityContext;
  category: OriginalRecapCategory;
  narrationTone: NarrationTone;
  scriptStyle: ScriptStyle;
  voiceId: string;
  characterGlossary?: string;
}): SeriesContinuityContext {
  const completedPart = Math.max(1, Math.min(98, Math.floor(params.completedPartNumber || 1)));
  const nextPart = completedPart + 1;

  const cleanSeriesTitle =
    stripPartSuffixFromTitle(params.previousContext?.seriesTitle || '') ||
    stripPartSuffixFromTitle(params.result.title || '') ||
    'Movie Recap Series';

  const sentenceTexts = Array.isArray(params.result.sentences)
    ? params.result.sentences
        .slice()
        .sort((a, b) => a.index - b.index)
        .map((s) => String(s?.text || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    : [];

  // Lock style samples from Part 1 (or current part if Part 1) so narrator voice never drifts across Parts 1 -> 2 -> 3 -> 4
  const openingSamples = sentenceTexts.slice(0, 3);
  const midIdx = sentenceTexts.length > 6 ? Math.floor(sentenceTexts.length / 2) : -1;
  const currentStyleSamples =
    midIdx > 2 ? [...openingSamples, sentenceTexts[midIdx]] : openingSamples;
  const lockedStyleSamples =
    params.previousContext?.previousPartStyleSamples &&
    params.previousContext.previousPartStyleSamples.length > 0
      ? params.previousContext.previousPartStyleSamples.slice(0, 5)
      : currentStyleSamples.slice(0, 5);

  // Always capture the last 6 spoken sentences from the JUST-COMPLETED part so Part N+1 picks up seamlessly
  const tailLines = sentenceTexts.slice(-6);

  // Build concise rolling story recap across parts (capped cleanly to avoid prompt bloat)
  const latestSummary = String(params.result.masterSummary || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 750);
  const priorSummary = String(params.previousContext?.previousPartSummary || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 650);
  const combinedSummary = priorSummary
    ? `${priorSummary} | Part ${completedPart}: ${latestSummary}`.slice(0, 1550)
    : `Part ${completedPart}: ${latestSummary}`.slice(0, 1550);

  const glossary =
    typeof params.characterGlossary === 'string' && params.characterGlossary.trim()
      ? params.characterGlossary.trim().slice(0, 800)
      : params.previousContext?.characterGlossary;

  return {
    seriesTitle: cleanSeriesTitle,
    partNumber: nextPart,
    previousPartSummary: combinedSummary || undefined,
    previousPartTailLines: tailLines.length > 0 ? tailLines : undefined,
    previousPartStyleSamples: lockedStyleSamples.length > 0 ? lockedStyleSamples : undefined,
    characterGlossary: glossary || undefined,
    lockedCategory: params.category,
    lockedNarrationTone: params.narrationTone,
    lockedScriptStyle: params.scriptStyle,
    lockedVoiceId: params.voiceId
  };
}

export function buildSeriesContinuityPromptBlock(
  rawCtx: SeriesContinuityContext | undefined,
  targetLanguage: string,
  role: 'architect' | 'scriptwriter' | 'editor'
): string {
  const ctx = sanitizeSeriesContinuityContext(rawCtx);
  if (!ctx) return '';

  const prevPartNum = Math.max(1, ctx.partNumber - 1);
  const isBurmese = isBurmeseLanguage(targetLanguage);
  const titleLine = ctx.seriesTitle ? `SERIES TITLE: ${ctx.seriesTitle}\n` : '';
  const glossaryBlock = ctx.characterGlossary
    ? `CHARACTER NAMES, PRONOUNS & TERMINOLOGY LOCK (MUST USE IDENTICAL SPELLING/TERMS):\n${ctx.characterGlossary}\n`
    : '';
  const summaryBlock = ctx.previousPartSummary
    ? `STORY SO FAR (UP TO PART ${prevPartNum}):\n${ctx.previousPartSummary}\n`
    : '';
  const styleSamplesBlock =
    ctx.previousPartStyleSamples && ctx.previousPartStyleSamples.length > 0
      ? `PART 1/${prevPartNum} NARRATOR VOICE & PHRASING SAMPLES (MIRROR THIS EXACT REGISTER, SENTENCE ENDINGS, PRONOUNS & VOCABULARY):\n${ctx.previousPartStyleSamples
          .map((l, i) => `- ${i + 1}) ${l}`)
          .join('\n')}\n`
      : '';
  const tailBlock =
    ctx.previousPartTailLines && ctx.previousPartTailLines.length > 0
      ? `EXACT ENDING LINES OF PART ${prevPartNum} (CONTINUE DIRECTLY FROM THIS MOMENT — DO NOT START LIKE A NEW MOVIE):\n${ctx.previousPartTailLines
          .map((l, i) => `- ${i + 1}) ${l}`)
          .join('\n')}\n`
      : '';

  if (role === 'architect') {
    return `\n=== SERIES CONTINUATION MODE — PART ${ctx.partNumber} (CONTINUING FROM PART ${prevPartNum}) ===
${titleLine}${glossaryBlock}${summaryBlock}${tailBlock}CONTINUITY RULES FOR MASTER BLUEPRINT:
- This video is PART ${ctx.partNumber} of the SAME ongoing story — NOT a brand-new standalone video.
- Keep ALL character names, nicknames, relationships, and terminology 100% consistent with Part ${prevPartNum}.
- Connect the opening of THIS video directly to the ending of Part ${prevPartNum}.
- Title should clearly reflect the same series (e.g. "${ctx.seriesTitle || 'Series'} - Part ${ctx.partNumber}").
============================================================\n`;
  }

  if (role === 'editor') {
    const compactRefs = [
      ...(ctx.previousPartStyleSamples || []).slice(0, 2),
      ...(ctx.previousPartTailLines || []).slice(-2)
    ].slice(0, 4);
    const refLines =
      compactRefs.length > 0
        ? `REFERENCE SPEAKING STYLE FROM PART ${prevPartNum} (MATCH THIS EXACT TONE, PRONOUNS & ENDINGS):\n${compactRefs
            .map((l) => `- ${l}`)
            .join('\n')}\n`
        : '';
    return `\n=== SERIES CONTINUITY LOCK (PART ${ctx.partNumber} · CONTINUING PART ${prevPartNum}) ===
${titleLine}${glossaryBlock}${refLines}- Preserve the EXACT same narrator speaking register, pronouns, honorifics, and character names as Part ${prevPartNum}.
- NEVER rewrite this sentence as if introducing a brand-new movie or switching speaking style.
============================================================\n`;
  }

  // role === 'scriptwriter'
  const burmeseRules = isBurmese
    ? `
- မြန်မာစကားပြောဟန် တစ်ထပ်တည်းတူရမည်: Part ${prevPartNum} မှာသုံးခဲ့တဲ့ နာမ်စား (သူ/သူမ/ကောင်လေး/မင်းသား/ဦးလေး စသဖြင့်)၊ ဇာတ်ကောင်အမည်ခေါ်ပုံ၊ ဝါကျအဆုံးသတ်ပုံ (ဥပမာ - ပါတယ်/လိုက်ပါတယ်/ဖြစ်သွားခဲ့တယ်) နဲ့ ပြောပြတဲ့အရှိန်အဟုန်အတိုင်း တစ်ထပ်တည်း ဆက်ပြောရမည်။ "ခင်ဗျာ / ခဗျာ / ဗျာ / ရှင်" စတဲ့ စကားဖြည့်စာလုံးတွေကို ခဏခဏ ထပ်မသုံးရ။
- ဗီဒီယိုအသစ်တစ်ပုဒ်လို လုံးဝမစရ: "ဒီနေ့ပြောပြပေးမယ့် ဇာတ်ကားကတော့..." / "ဒီဗီဒီယိုမှာတော့..." လို အစကနေပြန်မိတ်ဆက်ခြင်း လုံးဝမလုပ်ရ။
- အပိုင်း (${ctx.partNumber}) အဆက်အဖြစ် တိုက်ရိုက်ဆက်ပြောပါ: Part ${prevPartNum} ရဲ့ နောက်ဆုံးစာကြောင်းကနေ ချောချောမွေ့မွေ့ တန်းဆက်ပြီး (ဥပမာ - "ရှေ့အပိုင်းမှာ ... ပြီးနောက် အခု အပိုင်း (${ctx.partNumber}) မှာတော့..." သို့မဟုတ် ဇာတ်လမ်းအဆက်အတိုင်း တိုက်ရိုက်) ဒီဗီဒီယိုထဲက အခန်းသစ်တွေကို ဆက်လက်ပြောပြပါ။`
    : `
- MATCH EXACT NARRATOR VOICE: Mirror the exact phrasing, pronouns, sentence endings, vocabulary, and energy used in Part ${prevPartNum}.
- NEVER OPEN LIKE A BRAND-NEW MOVIE: Do NOT say "Today we are recapping a movie about..." or re-introduce the whole premise from scratch.
- DIRECT CONTINUATION: Open smoothly right where Part ${prevPartNum}'s last line left off (brief 1-sentence bridge max), then immediately narrate the new events in this Part ${ctx.partNumber} video.`;

  return `\n=== SERIES CONTINUATION MODE — PART ${ctx.partNumber} (CONTINUING FROM PART ${prevPartNum}) ===
${titleLine}${glossaryBlock}${summaryBlock}${styleSamplesBlock}${tailBlock}MANDATORY MULTI-PART CONTINUITY RULES:
1. This video is PART ${ctx.partNumber} of the EXACT SAME story as Part ${prevPartNum} — viewers ALREADY watched Part ${prevPartNum}.
2. Keep EVERY character name, nickname, relationship, and term 100% identical to Part ${prevPartNum}. NEVER rename characters or switch speaking tone mid-series.
3. Do NOT re-summarize all of Part ${prevPartNum}; bridge in at most 1 brief opening phrase and spend 95%+ of the narration on the NEW scenes observed in THIS Part ${ctx.partNumber} video.${burmeseRules}
============================================================\n`;
}

export function buildStage2MasterArchitectPrompt(params: {
  category: OriginalRecapCategory;
  customCategory?: string;
  sourceDurationSec: number;
  targetLanguage: string;
  observedBeatLogs: string;
  seriesContinuity?: SeriesContinuityContext;
}): string {
  const categoryPrompt = getCategoryPrompt(params.category, params.customCategory);
  const dur = Number(params.sourceDurationSec.toFixed(2));
  const continuityBlock = buildSeriesContinuityPromptBlock(
    params.seriesContinuity,
    params.targetLanguage,
    'architect'
  );
  return `You are the Master Story Architect Agent in an Original Video Recap Studio.

${categoryPrompt}

SOURCE VIDEO DURATION: ${dur} seconds.
TARGET LANGUAGE: ${params.targetLanguage}
${continuityBlock}
OBSERVED BEAT LOGS:
${params.observedBeatLogs}

Synthesize the entire video into a complete Master Story Blueprint with exact [seconds] anchors for every major event, character/subject arc, climax, and ending.

Return STRICT JSON ONLY:
{
  "suggestedTitle": "Compelling recap title in ${params.targetLanguage}",
  "masterSummary": "Structured blueprint covering premise, chronological turning points with [seconds] anchors, climax, resolution, and filler/credits to skip."
}

Do not write the final narration at this stage.
Do not invent any fact outside the observed beat logs.`;
}

export function buildStage3SpokenScriptRules(targetLanguage: string): string {
  if (isBurmeseLanguage(targetLanguage)) {
    return `CRITICAL BURMESE SPOKEN SCRIPT RULES:
1. Write in 100% natural SPOKEN Burmese movie-recap style (စကားပြောဟန် — "ပါတယ်၊ လိုက်ပါတယ်၊ ဖြစ်သွားပါတယ်၊ နေပါတယ်၊ ခဲ့ပါတယ်"). NEVER use literary "သည်၊ ၏၊ ၌".
2. EVERY SINGLE SENTENCE MUST END WITH THE BURMESE FULL STOP "။" — NO EXCEPTIONS!
3. Keep each sentence ~4.0 to 6.5 seconds of natural speech (~50 to 95 Burmese characters) with clear visual storytelling.
4. Zero markdown, zero numbering, zero brackets, zero emojis inside "text".
5. STRICT ANTI-FILLER RULE: NEVER add repetitive polite filler words like "ခင်ဗျာ", "ခဗျာ", "ခင်ဗျ", "ဗျာ", "ဗျ", "ရှင်", or "နော်" at the end of sentences or between clauses. End sentences cleanly with natural storytelling verbs ("ပါတယ်", "လိုက်ပါတယ်", "ဖြစ်သွားပါတယ်", "သွားပါတယ်", "လာပါတယ်", "တော့တယ်").`;
  }
  return `CRITICAL SPOKEN SCRIPT RULES:
1. Write in natural spoken ${targetLanguage} for voiceover narration.
2. Every sentence must end with ".", "!", or "?".
3. Keep each sentence ~4.0 to 6.5 seconds of speech.
4. Zero markdown, numbering, brackets, or emojis.`;
}

export function buildStage4LeadScriptwriterPrompt(params: {
  category: OriginalRecapCategory;
  customCategory?: string;
  narrationTone: NarrationTone;
  scriptStyle: ScriptStyle;
  targetLength: TargetLength;
  minSentences: number;
  maxSentences: number;
  targetDurationSec?: number;
  targetLanguage: string;
  sourceDurationSec: number;
  masterSummary: string;
  chronologicalVisualBeats: string;
  seriesContinuity?: SeriesContinuityContext;
}): string {
  const categoryPrompt = getCategoryPrompt(params.category, params.customCategory);
  const tonePrompt = getNarrationTonePrompt(params.narrationTone);
  const stylePrompt = getScriptStylePrompt(params.scriptStyle);
  const spokenScriptRules = buildStage3SpokenScriptRules(params.targetLanguage);
  const continuityBlock = buildSeriesContinuityPromptBlock(
    params.seriesContinuity,
    params.targetLanguage,
    'scriptwriter'
  );
  const sourceDur = Number(params.sourceDurationSec.toFixed(2));
  const maximumRefSec = Number(Math.max(0.1, params.sourceDurationSec - 0.1).toFixed(2));
  const targetDurNote =
    typeof params.targetDurationSec === 'number' && Number.isFinite(params.targetDurationSec)
      ? ` (~${Math.round(params.targetDurationSec)} seconds total spoken duration)`
      : '';

  const isOriginalMode = isOriginalTargetLength(params.targetLength);
  const originalModeDirective = isOriginalMode
    ? `\nORIGINAL FULL-DURATION MODE (CRITICAL): The user selected "Original" length to match the ENTIRE ${sourceDur}s video 1:1. Do NOT skip scenes or shorten the recap — narrate every key visual progression chronologically from 0.0s to ${sourceDur}s so the spoken narration naturally fills the full ${sourceDur}s duration.`
    : '';

  return `You are the Lead Recap Scriptwriter Agent.

${categoryPrompt}

${tonePrompt}

SCRIPT STYLE (${params.scriptStyle}):
${stylePrompt}

TARGET LENGTH: ${params.targetLength}${targetDurNote} — Write between ${params.minSentences} and ${params.maxSentences} spoken sentences in ${params.targetLanguage}.
SOURCE VIDEO DURATION: ${sourceDur}s.${originalModeDirective}
${continuityBlock}
=== MASTER STORY BLUEPRINT ===
${params.masterSummary}

=== CHRONOLOGICAL VISUAL BEATS ===
${params.chronologicalVisualBeats}

${spokenScriptRules}

Every sentence MUST include "refSec" (0.0 to ${maximumRefSec}) pointing to the exact visual moment in the video, plus "visualHint".

Return STRICT JSON ONLY:
{
  "sentences": [
    {
      "index": 1,
      "text": "Spoken sentence",
      "refSec": 14.5,
      "visualHint": "Visual action at refSec"
    }
  ]
}

Rules:
1. Follow chronological order from opening to ending across the entire video.
2. Use only facts supported by the blueprint and visual beats.
3. Do not invent names, dialogue, motives, locations, or outcomes.
4. Each sentence must express one clear narration idea with rich visual detail AND faithfully incorporate the key spoken dialogue/revelations logged in the beats (do NOT gloss over or skip important conversations).
5. Each sentence must have a matching visual anchor.
6. Do not put timestamps inside the text field.
7. Do not put brackets, scene directions, or technical notes inside text.
8. Do not repeat the same idea in consecutive sentences.
${
  isOriginalMode
    ? `9. Cover the ENTIRE original ${sourceDur}s video smoothly from the very first scene (near 0.0s) through the final scene (near ${maximumRefSec}s) without dropping opening, middle dialogue, or ending moments.`
    : '9. Skip intros, logos, credits, black frames, and filler.'
}
10. Keep every sentence concise for voiceover (~3.8 to 5.0 seconds spoken; ~52–74 Burmese characters or ~11–16 English words).
11. STRICT TARGET LENGTH BUDGET: Output between ${params.minSentences} and ${params.maxSentences} sentences TOTAL — NEVER exceed ${params.maxSentences} sentences — so the finished voiceover lands tightly on ${targetDurNote ? targetDurNote.trim() : params.targetLength} while covering the full beginning-to-end story arc.
12. Return JSON only.`;
}

export interface Stage4ScriptChunkPlan {
  chunkIndex: number;
  totalChunks: number;
  startSec: number;
  endSec: number;
  minSentences: number;
  maxSentences: number;
  targetDurationSec: number;
  beats: AbsoluteSceneBeat[];
}

/**
 * Splits long-form recap scriptwriting (~3+ minutes / >= 165s target duration) into focused
 * chronological ~90-120s story chunks so Gemini writes ~16-24 rich, dialogue-complete sentences
 * per chunk instead of compressing or dropping middle scenes in a single giant JSON response.
 * Returns a single-element or empty array when single-pass scriptwriting is more appropriate.
 */
export function planStage4ScriptChunks(params: {
  sourceDurationSec: number;
  targetDurationSec: number;
  minSentences: number;
  maxSentences: number;
  beats: readonly AbsoluteSceneBeat[];
  preferredChunkDurationSec?: number;
}): Stage4ScriptChunkPlan[] {
  const safeSource = Math.max(1, Number(params.sourceDurationSec) || 1);
  const safeTarget = Math.max(1, Number(params.targetDurationSec) || safeSource);

  // Keep short/medium videos (under ~2m 45s or < 24 min sentences) on crisp single-pass generation
  if (
    safeTarget < 165 ||
    safeSource < 165 ||
    params.minSentences < 24 ||
    !Array.isArray(params.beats) ||
    params.beats.length < 12
  ) {
    return [];
  }

  const preferredChunkDur = Math.max(60, Math.min(130, params.preferredChunkDurationSec || 95));
  const chunkCount = Math.max(2, Math.min(12, Math.round(safeSource / preferredChunkDur)));
  const spanPerChunk = safeSource / chunkCount;

  const sortedBeats = params.beats
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec || a.absEndSec - b.absEndSec);

  const buckets: AbsoluteSceneBeat[][] = Array.from({ length: chunkCount }, () => []);
  for (const beat of sortedBeats) {
    const midSec = (beat.absStartSec + beat.absEndSec) / 2;
    const idx = Math.max(0, Math.min(chunkCount - 1, Math.floor(midSec / spanPerChunk)));
    buckets[idx].push(beat);
  }

  // Ensure no chunk has an empty beat list by borrowing nearest boundary beats if a quiet span occurs
  for (let i = 0; i < chunkCount; i++) {
    if (buckets[i].length === 0) {
      const chunkStart = i * spanPerChunk;
      const chunkEnd = i === chunkCount - 1 ? safeSource : (i + 1) * spanPerChunk;
      const overlapping = sortedBeats.filter(
        (b) => b.absEndSec >= chunkStart - 3 && b.absStartSec <= chunkEnd + 3
      );
      if (overlapping.length > 0) {
        buckets[i].push(...overlapping);
      } else {
        // Nearest single beat by distance to chunk center
        const center = (chunkStart + chunkEnd) / 2;
        const nearest = sortedBeats
          .slice()
          .sort(
            (a, b) =>
              Math.abs((a.absStartSec + a.absEndSec) / 2 - center) -
              Math.abs((b.absStartSec + b.absEndSec) / 2 - center)
          )[0];
        if (nearest) buckets[i].push(nearest);
      }
    }
  }

  // Allocate exact proportional sentence budgets summing cleanly to [minSentences, maxSentences]
  const rawMinShares: number[] = [];
  const rawMaxShares: number[] = [];
  const beatWeightSum = buckets.reduce((sum, b) => sum + Math.max(1, b.length), 0);

  let allocatedMin = 0;
  let allocatedMax = 0;
  for (let i = 0; i < chunkCount; i++) {
    // Blend 65% time-proportion + 35% beat-density so dialogue-dense chunks get extra sentences
    const timeWeight = 1 / chunkCount;
    const beatWeight = Math.max(1, buckets[i].length) / Math.max(1, beatWeightSum);
    const weight = 0.65 * timeWeight + 0.35 * beatWeight;
    const isLast = i === chunkCount - 1;
    const chunkMin = isLast
      ? Math.max(4, params.minSentences - allocatedMin)
      : Math.max(4, Math.round(params.minSentences * weight));
    const chunkMax = isLast
      ? Math.max(chunkMin + 2, params.maxSentences - allocatedMax)
      : Math.max(chunkMin + 2, Math.round(params.maxSentences * weight));
    rawMinShares.push(chunkMin);
    rawMaxShares.push(chunkMax);
    allocatedMin += chunkMin;
    allocatedMax += chunkMax;
  }

  return buckets.map((beats, i) => {
    const startSec = Number((i * spanPerChunk).toFixed(2));
    const endSec = Number((i === chunkCount - 1 ? safeSource : (i + 1) * spanPerChunk).toFixed(2));
    const chunkTargetDur = Number(
      ((safeTarget / Math.max(1, params.minSentences)) * rawMinShares[i]).toFixed(1)
    );
    return {
      chunkIndex: i + 1,
      totalChunks: chunkCount,
      startSec,
      endSec,
      minSentences: rawMinShares[i],
      maxSentences: rawMaxShares[i],
      targetDurationSec: Math.max(10, chunkTargetDur),
      beats
    };
  });
}

/**
 * Builds a focused chunk-level Stage 4 Scriptwriter prompt for one ~90-120s window of a long video.
 * Receives the global Master Story Blueprint, the exact beats & dialogue inside [startSec, endSec],
 * and the exact last 3 spoken sentences from the previous chunk so narration flows seamlessly with
 * zero dropped scenes or re-introductions.
 */
export function buildStage4ChunkScriptwriterPrompt(params: {
  category: OriginalRecapCategory;
  customCategory?: string;
  narrationTone: NarrationTone;
  scriptStyle: ScriptStyle;
  targetLength: TargetLength;
  targetLanguage: string;
  sourceDurationSec: number;
  masterSummary: string;
  chunk: Stage4ScriptChunkPlan;
  previousChunkTailSentences?: string[];
  seriesContinuity?: SeriesContinuityContext;
}): string {
  const { chunk } = params;
  const categoryPrompt = getCategoryPrompt(params.category, params.customCategory);
  const tonePrompt = getNarrationTonePrompt(params.narrationTone);
  const stylePrompt = getScriptStylePrompt(params.scriptStyle);
  const spokenScriptRules = buildStage3SpokenScriptRules(params.targetLanguage);
  const continuityBlock =
    chunk.chunkIndex === 1
      ? buildSeriesContinuityPromptBlock(params.seriesContinuity, params.targetLanguage, 'scriptwriter')
      : buildSeriesContinuityPromptBlock(params.seriesContinuity, params.targetLanguage, 'editor');

  const chunkBeatsText = formatObservedBeatLogsText(chunk.beats);
  const isOriginalMode = isOriginalTargetLength(params.targetLength);
  const isFirstChunk = chunk.chunkIndex === 1;
  const isLastChunk = chunk.chunkIndex === chunk.totalChunks;

  const prevTailLines = (params.previousChunkTailSentences || []).slice(-3).filter(Boolean);
  const tailBridgeBlock =
    !isFirstChunk && prevTailLines.length > 0
      ? `\n=== PREVIOUS CHUNK ENDING LINES (CONTINUE DIRECTLY FROM HERE — DO NOT RE-INTRODUCE THE STORY) ===\n${prevTailLines
          .map((l, idx) => `- ${idx + 1}) ${l}`)
          .join('\n')}\n==================================================================================\n`
      : '';

  const positionDirective = isFirstChunk
    ? `This is CHUNK 1 of ${chunk.totalChunks} (OPENING: ${chunk.startSec.toFixed(1)}s to ${chunk.endSec.toFixed(1)}s). Open cleanly and narrate every scene & spoken dialogue beat up to ${chunk.endSec.toFixed(1)}s — do NOT wrap up or conclude the whole movie yet.`
    : isLastChunk
      ? `This is CHUNK ${chunk.chunkIndex} of ${chunk.totalChunks} (FINAL SEGMENT: ${chunk.startSec.toFixed(1)}s to ${chunk.endSec.toFixed(1)}s). Continue seamlessly from the previous chunk's last sentence with ZERO re-intro, cover every scene & dialogue beat through the climax, and deliver a satisfying ending right at ${chunk.endSec.toFixed(1)}s.`
      : `This is CHUNK ${chunk.chunkIndex} of ${chunk.totalChunks} (MIDDLE SEGMENT: ${chunk.startSec.toFixed(1)}s to ${chunk.endSec.toFixed(1)}s). Continue directly from the previous chunk's last sentence with ZERO re-intro, narrate EVERY visual action and spoken dialogue beat inside ${chunk.startSec.toFixed(1)}s–${chunk.endSec.toFixed(1)}s, and do NOT conclude the movie yet.`;

  return `You are the Lead Recap Scriptwriter Agent writing CHUNK ${chunk.chunkIndex}/${chunk.totalChunks} of a full chronological video recap.

${categoryPrompt}

${tonePrompt}

SCRIPT STYLE (${params.scriptStyle}):
${stylePrompt}

CHUNK WINDOW: ${chunk.startSec.toFixed(1)}s to ${chunk.endSec.toFixed(1)}s (out of ${params.sourceDurationSec.toFixed(1)}s total video).
CHUNK BUDGET: Write strictly between ${chunk.minSentences} and ${chunk.maxSentences} spoken sentences in ${params.targetLanguage} (~${Math.round(chunk.targetDurationSec)}s spoken duration).
${positionDirective}
${
  isOriginalMode
    ? 'ORIGINAL FULL-DURATION MODE (CRITICAL): Cover EVERY single chronological moment and spoken dialogue beat inside this window without skipping conversations or rushing ahead.'
    : ''
}
${continuityBlock}${tailBridgeBlock}
=== GLOBAL MASTER STORY BLUEPRINT (FOR CHARACTER & PLOT CONTEXT ONLY) ===
${params.masterSummary}

=== CHRONOLOGICAL VISUAL & DIALOGUE BEATS FOR THIS CHUNK (${chunk.startSec.toFixed(1)}s – ${chunk.endSec.toFixed(1)}s) ===
${chunkBeatsText}

${spokenScriptRules}

Every sentence MUST include "refSec" strictly inside [${chunk.startSec.toFixed(1)}, ${chunk.endSec.toFixed(1)}] pointing to the exact visual moment in THIS chunk, plus "visualHint".

Return STRICT JSON ONLY:
{
  "sentences": [
    {
      "index": 1,
      "text": "Spoken sentence",
      "refSec": ${Number(Math.min(chunk.endSec, chunk.startSec + 4).toFixed(1))},
      "visualHint": "Visual action at refSec"
    }
  ]
}

Rules:
1. Narrate ONLY the scenes and spoken dialogue inside THIS chunk (${chunk.startSec.toFixed(1)}s–${chunk.endSec.toFixed(1)}s) in strict chronological order.
2. NEVER skip meaningful spoken dialogue/revelations logged in the beats above — weave every key conversation naturally into the narration.
3. ${
  isFirstChunk
    ? 'Do NOT repeat the same idea in consecutive sentences.'
    : 'Do NOT repeat events already narrated in the PREVIOUS CHUNK ENDING LINES or repeat the same idea in consecutive sentences.'
}
4. Keep every sentence concise for voiceover (~3.8 to 5.0 seconds spoken; ~52–74 Burmese characters or ~11–16 English words).
5. Output strictly between ${chunk.minSentences} and ${chunk.maxSentences} sentences for this chunk.
6. Zero timestamps, brackets, markdown, or stage directions inside "text".
7. Return JSON only.`;
}

/**
 * Merges ordered chunk sentence arrays from Chunked Stage 4 into one clean chronological
 * sentence list (1..N), deduplicating accidental identical boundary lines and enforcing
 * monotonically sensible timestamps across chunks.
 */
export function mergeStage4ChunkSentences(
  chunkOutputs: ReadonlyArray<{
    chunk: Stage4ScriptChunkPlan;
    sentences: GeneratedSentenceItem[];
  }>,
  sourceDurationSec: number
): GeneratedSentenceItem[] {
  const maxRef = Math.max(0.1, Number((sourceDurationSec - 0.1).toFixed(2)));
  const merged: GeneratedSentenceItem[] = [];
  let prevNormText = '';

  const sortedChunks = chunkOutputs
    .slice()
    .sort((a, b) => a.chunk.chunkIndex - b.chunk.chunkIndex);

  for (const { chunk, sentences } of sortedChunks) {
    const ordered = sentences.slice().sort((a, b) => a.index - b.index);
    const minChunkRef = Math.max(0, Math.min(maxRef, chunk.startSec));
    const maxChunkRef = Math.max(minChunkRef, Math.min(maxRef, chunk.endSec));

    for (const s of ordered) {
      const cleanText = String(s.text || '').trim();
      if (!cleanText) continue;
      const norm = cleanText.replace(/\s+/g, '').toLowerCase();
      if (norm && norm === prevNormText) continue;
      prevNormText = norm;

      const clampedRef = Number(
        Math.max(minChunkRef, Math.min(maxChunkRef, Number(s.refSec) || minChunkRef)).toFixed(2)
      );
      merged.push({
        index: merged.length + 1,
        text: cleanText,
        refSec: clampedRef,
        visualHint: s.visualHint || `Visual scene at ${clampedRef}s`
      });
    }
  }

  return merged;
}

export function buildStage5SentenceEditorPrompt(params: {
  category: OriginalRecapCategory;
  customCategory?: string;
  narrationTone: NarrationTone;
  scriptStyle?: ScriptStyle;
  targetLanguage: string;
  masterSummary: string;
  visualHint: string;
  currentSentence: string;
  seriesContinuity?: SeriesContinuityContext;
}): string {
  const categoryPrompt = getCategoryPrompt(params.category, params.customCategory);
  const tonePrompt = getNarrationTonePrompt(params.narrationTone);
  const styleLine = params.scriptStyle
    ? `\nSCRIPT STYLE (${params.scriptStyle}): ${getScriptStylePrompt(params.scriptStyle)}\n`
    : '';
  const spokenRules = buildStage3SpokenScriptRules(params.targetLanguage);
  const continuityBlock = buildSeriesContinuityPromptBlock(
    params.seriesContinuity,
    params.targetLanguage,
    'editor'
  );

  return `You are a professional Original Recap Script Editor.

${categoryPrompt}

${tonePrompt}
${styleLine}
TARGET LANGUAGE: ${params.targetLanguage}
${continuityBlock}
STORY BLUEPRINT:
${params.masterSummary}

SCENE VISUAL ANCHOR: ${params.visualHint}

CURRENT SENTENCE:
"${params.currentSentence}"

${spokenRules}

Rewrite ONLY this single narration sentence in natural spoken ${params.targetLanguage} so it sounds vivid, clear, and smooth for voiceover narration while keeping exact factual meaning.
Do NOT include timestamps, numbering, quotes, or brackets.

Rules:
1. Rewrite only one sentence.
2. Preserve exact factual meaning.
3. Do not add new facts.
4. Do not remove the main action.
5. Keep the same visual anchor.
6. Keep the rewritten sentence concise — equal or slightly shorter speaking duration than CURRENT SENTENCE (do NOT lengthen or expand it).
7. Do not add timestamps.
8. Do not add brackets or stage directions.
${
  isBurmeseLanguage(params.targetLanguage)
    ? '9. Remove any repetitive Burmese polite fillers ("ခင်ဗျာ", "ခဗျာ", "ခင်ဗျ", "ဗျာ", "ဗျ", "ရှင်") and end cleanly with natural spoken recap phrasing ("ပါတယ်", "လိုက်ပါတယ်", "ဖြစ်သွားပါတယ်").\n10. Return JSON only.'
    : '9. Return JSON only.'
}

Return STRICT JSON ONLY:
{ "text": "Polished spoken narration sentence" }`;
}

export interface SentenceMatchPromptItem {
  index: number;
  sentenceText: string;
  requiredDurationSec: number;
  refSec: number;
  visualHint: string;
}

export function buildStage6SceneMatchPrompt(params: {
  category: OriginalRecapCategory;
  customCategory?: string;
  clipDurationSec: number;
  shotCutBoundaries: number[];
  alreadyUsedRanges: TimeRange[];
  sentencesToMatch: SentenceMatchPromptItem[];
}): string {
  const categoryPrompt = getCategoryPrompt(params.category, params.customCategory);
  const dur = Number(params.clipDurationSec.toFixed(2));
  const boundariesStr = params.shotCutBoundaries
    .map((t) => Number(t.toFixed(2)))
    .join(', ');
  const usedStr = params.alreadyUsedRanges
    .map((r) => `[${r.startSec.toFixed(2)}, ${r.endSec.toFixed(2)}]`)
    .join(', ');

  const sentencesBlock = params.sentencesToMatch
    .map(
      (s) =>
        `Sentence ${s.index}:\nText: ${s.sentenceText}\nRequired Duration: ${s.requiredDurationSec.toFixed(2)} seconds\nReference Time: ${s.refSec.toFixed(2)} seconds\nVisual Hint: ${s.visualHint}`
    )
    .join('\n\n');

  return `You are the Overlapping-Window Visual Director Agent in an Original Video Recap Studio.

${categoryPrompt}

VIDEO WINDOW:
- Clip-relative time runs from 0.0s to ${dur}s.
- Report ALL timestamps as CLIP-RELATIVE seconds ("relStartSec" and "relEndSec" between 0.0 and ${dur}).
- Shot-cut boundaries (clip-relative seconds): [${boundariesStr}]
- ALREADY USED RANGES (DO NOT OVERLAP!): [${usedStr}]

SENTENCES TO MATCH:
${sentencesBlock}

RULES:
1. Pick the clip-relative interval [relStartSec, relEndSec] whose visual action best matches each sentence.
2. (relEndSec - relStartSec) MUST closely match Required Duration (±15%).
3. NEVER overlap already-used ranges.
4. Do not assign overlapping ranges within this batch.
5. Skip logos, credits, black frames, static filler, and unrelated shots.
6. Prefer shot boundaries when possible.
7. Keep timestamps inside the video window.
8. Anchor each sentence closely around its Reference Time (refSec, ideally within ±8s) and strictly preserve chronological order across sentences (Sentence N+1 MUST NOT start earlier than Sentence N).

Return STRICT JSON ONLY:
{
  "matches": [
    {
      "sentenceIndex": 1,
      "relStartSec": 12.0,
      "relEndSec": 17.4,
      "reason": "Matches action"
    }
  ]
}`;
}

// ============================================================================
// RUNTIME SIZING, WINDOW SPLITTING & CHRONOLOGICAL MERGING
// ============================================================================

export function formatDurationMinSec(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function computeAutoTargetDurationFromSource(sourceDurationSec: number): {
  targetDurationSec: number;
  targetLength: TargetLength;
  formattedDuration: string;
} {
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0) {
    return {
      targetDurationSec: 150,
      targetLength: 'Medium',
      formattedDuration: '2m 30s'
    };
  }
  const roundedSec = Math.max(5, Math.min(1800, Math.round(sourceDurationSec)));
  const targetLength: TargetLength =
    roundedSec <= 75 ? 'Short' : roundedSec <= 210 ? 'Medium' : 'Long';

  return {
    targetDurationSec: roundedSec,
    targetLength,
    formattedDuration: formatDurationMinSec(roundedSec)
  };
}

/**
 * Resolves Target Length & Duration when a user uploads a new source video:
 * - Preserves the user's selected preset (e.g. Medium = 150s, Short = 60s, Long = 300s) when the
 *   uploaded video is longer than the target, so a 10-minute movie on Medium stays a 2.5m recap.
 * - Only clamps down to the source video's duration if the uploaded video is shorter than the target.
 */
export function resolveUploadedVideoTargetPlan(params: {
  sourceDurationSec: number;
  currentTargetLength: TargetLength;
  currentTargetDurationSec: number;
  userManuallyEdited?: boolean;
}): {
  targetDurationSec: number;
  targetLength: TargetLength;
  badgeLabel: string;
} {
  const safeSource = Math.max(5, Math.min(1800, Math.round(params.sourceDurationSec || 0)));
  const norm = String(params.currentTargetLength || 'Medium').trim().toLowerCase();

  // Dedicated "Original" mode always matches the uploaded video's exact duration
  if (norm.includes('original')) {
    return {
      targetDurationSec: safeSource,
      targetLength: 'Original',
      badgeLabel: `Original: ${formatDurationMinSec(safeSource)} (${safeSource}s)`
    };
  }

  const presetDefault = norm.includes('short')
    ? 60
    : norm.includes('long')
      ? 300
      : 150;
  const desiredDur =
    typeof params.currentTargetDurationSec === 'number' &&
    Number.isFinite(params.currentTargetDurationSec) &&
    params.currentTargetDurationSec >= 5
      ? Math.round(params.currentTargetDurationSec)
      : presetDefault;

  if (safeSource < desiredDur) {
    const clampedLength: TargetLength =
      safeSource <= 75 ? 'Short' : safeSource <= 210 ? 'Medium' : 'Long';
    return {
      targetDurationSec: safeSource,
      targetLength: params.userManuallyEdited ? params.currentTargetLength : clampedLength,
      badgeLabel: `Video: ${formatDurationMinSec(safeSource)} (${safeSource}s)`
    };
  }

  return {
    targetDurationSec: desiredDur,
    targetLength: params.currentTargetLength || 'Medium',
    badgeLabel: `Video: ${formatDurationMinSec(safeSource)} → ${formatDurationMinSec(desiredDur)}`
  };
}

export function isOriginalTargetLength(targetLength?: TargetLength | string): boolean {
  return String(targetLength || '')
    .trim()
    .toLowerCase()
    .includes('original');
}

export function resolveSentenceBounds(params: {
  targetLength: TargetLength;
  targetDurationSec?: number;
  sourceDurationSec: number;
  minSentences?: number;
  maxSentences?: number;
}): { minSentences: number; maxSentences: number; targetDurationSec: number } {
  const safeSource = Math.max(1, params.sourceDurationSec);
  const originalMode = isOriginalTargetLength(params.targetLength);

  let defaultTargetDur = originalMode ? safeSource : params.targetDurationSec;
  if (!defaultTargetDur || !Number.isFinite(defaultTargetDur) || defaultTargetDur <= 0) {
    const norm = (params.targetLength || '').trim().toLowerCase();
    if (norm.includes('original')) {
      defaultTargetDur = safeSource;
    } else if (norm.includes('short') || norm === '1m') {
      defaultTargetDur = Math.min(safeSource, 60);
    } else if (norm.includes('long') || norm === '5m' || norm === '10m') {
      defaultTargetDur = Math.min(safeSource, 300);
    } else {
      defaultTargetDur = Math.min(safeSource, 150);
    }
  }
  const effectiveTarget = originalMode
    ? safeSource
    : Math.max(5, Math.min(defaultTargetDur, Math.max(5, safeSource)));

  // Real-world Burmese/multilingual TTS narration averages ~4.5s per spoken recap sentence
  // In Original mode, aim slightly denser (~4.2s/sentence) so narration fills the entire original video cleanly
  const avgSpokenSecPerSentence = originalMode ? 4.2 : 4.5;
  const idealCount = Math.max(2, Math.round(effectiveTarget / avgSpokenSecPerSentence));
  const minSentences =
    typeof params.minSentences === 'number' && params.minSentences >= 1
      ? Math.floor(params.minSentences)
      : Math.max(2, Math.floor(idealCount * (originalMode ? 0.9 : 0.86)));
  const maxSentences =
    typeof params.maxSentences === 'number' && params.maxSentences >= minSentences
      ? Math.floor(params.maxSentences)
      : Math.max(minSentences + 2, Math.ceil(idealCount * (originalMode ? 1.15 : 1.08)));

  return {
    minSentences,
    maxSentences,
    targetDurationSec: Number(effectiveTarget.toFixed(2))
  };
}

/**
 * Deterministically enforces the Target Length sentence & estimated duration budget.
 * If the script exceeds `maxSentences` or `targetDurationSec * 1.12`, it selects a
 * chronologically balanced subset across the full story arc — ALWAYS keeping the opening
 * sentence (#1) and closing sentence (#last) — and re-indexes sequentially `1..N`.
 */
export function enforceTargetSentenceBudget(
  sentences: GeneratedSentenceItem[],
  bounds: { minSentences: number; maxSentences: number; targetDurationSec: number },
  targetLanguage: string
): {
  sentences: GeneratedSentenceItem[];
  trimmed: boolean;
  estimatedSecBefore: number;
  estimatedSecAfter: number;
} {
  const ordered = sentences.slice().sort((a, b) => a.index - b.index);
  if (ordered.length === 0) {
    return { sentences: [], trimmed: false, estimatedSecBefore: 0, estimatedSecAfter: 0 };
  }

  const perSentenceSec = ordered.map((s) => estimateSpeechDurationSec(s.text, targetLanguage));
  const estBefore = Number(perSentenceSec.reduce((sum, d) => sum + d, 0).toFixed(2));
  const maxAllowedDur = Math.max(8, bounds.targetDurationSec * 1.12);
  const hardMaxCount = Math.max(2, bounds.maxSentences);

  if (ordered.length <= hardMaxCount && estBefore <= maxAllowedDur) {
    return {
      sentences: ordered.map((s, idx) => ({ ...s, index: idx + 1 })),
      trimmed: false,
      estimatedSecBefore: estBefore,
      estimatedSecAfter: estBefore
    };
  }

  const avgSec = estBefore / Math.max(1, ordered.length);
  const countCapFromDur = Math.max(2, Math.floor(maxAllowedDur / Math.max(2.5, avgSec)));
  let keepCount = Math.max(2, Math.min(ordered.length, hardMaxCount, countCapFromDur));

  const pickEvenly = (count: number): GeneratedSentenceItem[] => {
    if (count >= ordered.length) return ordered.slice();
    if (count <= 1) return [ordered[0]];
    if (count === 2) return [ordered[0], ordered[ordered.length - 1]];
    const pickedIndices = new Set<number>([0, ordered.length - 1]);
    const innerSlots = count - 2;
    const step = (ordered.length - 1) / (innerSlots + 1);
    for (let k = 1; k <= innerSlots; k++) {
      let idx = Math.round(k * step);
      idx = Math.max(1, Math.min(ordered.length - 2, idx));
      while (pickedIndices.has(idx) && idx < ordered.length - 2) idx++;
      while (pickedIndices.has(idx) && idx > 1) idx--;
      pickedIndices.add(idx);
    }
    return Array.from(pickedIndices)
      .sort((a, b) => a - b)
      .map((i) => ordered[i]);
  };

  let kept = pickEvenly(keepCount);
  let estAfter = kept.reduce((sum, s) => sum + estimateSpeechDurationSec(s.text, targetLanguage), 0);
  while (keepCount > 2 && estAfter > maxAllowedDur) {
    keepCount--;
    kept = pickEvenly(keepCount);
    estAfter = kept.reduce((sum, s) => sum + estimateSpeechDurationSec(s.text, targetLanguage), 0);
  }

  return {
    sentences: kept.map((s, idx) => ({ ...s, index: idx + 1 })),
    trimmed: true,
    estimatedSecBefore: estBefore,
    estimatedSecAfter: Number(estAfter.toFixed(2))
  };
}

/**
 * Computes a gentle, uniform voiceover pace multiplier (1.0..1.22x) when the total
 * synthesized voiceover duration still exceeds the user's Target Length by >8%.
 * Keeps narration smooth and consistent while bringing the final video right onto Target Length.
 */
export function computeTargetDurationPaceFactor(
  totalVoiceoverSec: number,
  targetDurationSec: number
): number {
  if (
    !Number.isFinite(totalVoiceoverSec) ||
    !Number.isFinite(targetDurationSec) ||
    totalVoiceoverSec <= 0 ||
    targetDurationSec <= 0
  ) {
    return 1.0;
  }
  const ratio = totalVoiceoverSec / targetDurationSec;
  if (ratio <= 1.08) return 1.0;
  return Number(Math.min(1.22, ratio).toFixed(4));
}

export interface OriginalFullDurationSlot {
  sentenceIndex: number;
  visualStartSec: number;
  visualEndSec: number;
  slotDurationSec: number;
  spokenDurationSec: number;
  rawVoiceDurationSec: number;
  tempoRatio: number;
  preSilenceSec: number;
  postSilenceSec: number;
  voiceStartSec: number;
  voiceEndSec: number;
}

export interface OriginalFullDurationPlan {
  sourceDurationSec: number;
  totalRawVoiceSec: number;
  totalSlotDurationSec: number;
  uniformTempoRatio: number;
  slots: OriginalFullDurationSlot[];
}

/**
 * Builds a deterministic 1:1 full-duration timeline for `Original (မူရင်းအတိုင်း)` mode.
 *
 * Guarantees:
 * - Visual slots partition `[0, sourceDurationSec]` contiguously and seamlessly
 *   (`sum(slotDurationSec) === sourceDurationSec`), so a 0:45 source video ALWAYS renders
 *   as a full 0:45 recap video at natural 1.0x playback speed with zero dropped scenes.
 * - When raw TTS narration is shorter than `sourceDurationSec` (e.g., 35s voiceover on a 45s video),
 *   narration stays at crisp natural `1.0x` speed (never slow-motion) with balanced natural pauses
 *   between clips, while `voiceStartSec..voiceEndSec` locks subtitles strictly to spoken audio.
 * - When raw TTS narration exceeds `sourceDurationSec`, applies a smooth uniform `atempo` factor
 *   so narration lands cleanly inside the exact original video duration.
 */
/**
 * Computes monotonic visual anchor timestamps and midpoint slot boundaries `[0, sourceDurationSec]`
 * directly from each sentence's `refSec` so narration stays locked to the exact on-screen moment
 * instead of drifting 20-60 seconds early/late across sparse vs dialogue-dense movie sections.
 */
function computeRefSecAnchorPartition(
  sentences: ReadonlyArray<GeneratedSentenceItem>,
  safeSource: number
): { anchors: number[]; boundaries: number[]; hasMeaningfulRefs: boolean } {
  const count = sentences.length;
  if (count <= 0) {
    return { anchors: [], boundaries: [0, safeSource], hasMeaningfulRefs: false };
  }
  if (count === 1) {
    const r = Number(sentences[0]?.refSec);
    const anchor = Number.isFinite(r) ? Math.max(0, Math.min(safeSource, r)) : safeSource / 2;
    return { anchors: [anchor], boundaries: [0, safeSource], hasMeaningfulRefs: Number.isFinite(r) };
  }

  const rawRefs = sentences.map((s, idx) => {
    const r = Number(s?.refSec);
    if (Number.isFinite(r) && r >= 0) {
      return Math.max(0, Math.min(safeSource, r));
    }
    return ((idx + 0.5) / count) * safeSource;
  });

  const minRef = Math.min(...rawRefs);
  const maxRef = Math.max(...rawRefs);
  const hasMeaningfulRefs = maxRef - minRef >= Math.max(1, safeSource * 0.12);

  if (!hasMeaningfulRefs) {
    const step = safeSource / count;
    const anchors = Array.from({ length: count }, (_, i) => (i + 0.5) * step);
    const boundaries = Array.from({ length: count + 1 }, (_, i) =>
      i === count ? safeSource : i * step
    );
    return { anchors, boundaries, hasMeaningfulRefs: false };
  }

  // Enforce strict monotonic non-decreasing anchors with tiny separation floor so zero slots collapse
  const minSep = Math.min(0.25, safeSource / (count * 4));
  const anchors = rawRefs.slice();
  for (let i = 1; i < count; i++) {
    if (anchors[i] < anchors[i - 1] + minSep) {
      anchors[i] = Math.min(safeSource, anchors[i - 1] + minSep);
    }
  }
  // Backward pass if right edge saturated at safeSource
  for (let i = count - 2; i >= 0; i--) {
    if (anchors[i] > anchors[i + 1] - minSep) {
      anchors[i] = Math.max(0, anchors[i + 1] - minSep);
    }
  }

  const boundaries: number[] = new Array(count + 1);
  boundaries[0] = 0;
  boundaries[count] = safeSource;
  for (let k = 1; k < count; k++) {
    boundaries[k] = (anchors[k - 1] + anchors[k]) / 2;
  }

  return { anchors, boundaries, hasMeaningfulRefs: true };
}

export function buildOriginalFullDurationPlan(params: {
  sentences: GeneratedSentenceItem[];
  rawVoiceDurationsSec: number[];
  sourceDurationSec: number;
}): OriginalFullDurationPlan {
  const safeSource = Number(Math.max(0.5, params.sourceDurationSec || 0.5).toFixed(3));
  const count = Math.min(params.sentences.length, params.rawVoiceDurationsSec.length);
  if (count <= 0) {
    return {
      sourceDurationSec: safeSource,
      totalRawVoiceSec: 0,
      totalSlotDurationSec: 0,
      uniformTempoRatio: 1.0,
      slots: []
    };
  }

  const activeSentences = params.sentences.slice(0, count);
  const rawDurs = params.rawVoiceDurationsSec
    .slice(0, count)
    .map((d) => Math.max(0.25, Number.isFinite(d) ? d : 1.0));
  const totalRawVoiceSec = Number(rawDurs.reduce((s, d) => s + d, 0).toFixed(3));

  // If total voice exceeds source duration, gently speed up uniformly so narration fits inside safeSource.
  // Allow up to 1.45x in extreme overshoot cases so total audio still locks to original video length.
  let uniformTempoRatio = 1.0;
  if (totalRawVoiceSec > safeSource + 0.02) {
    uniformTempoRatio = Number(Math.min(1.45, totalRawVoiceSec / safeSource).toFixed(4));
  }

  const pacedDurs = rawDurs.map((d) => d / uniformTempoRatio);
  const totalPacedSec = pacedDurs.reduce((s, d) => s + d, 0);

  const { anchors, boundaries: baseBounds, hasMeaningfulRefs } = computeRefSecAnchorPartition(
    activeSentences,
    safeSource
  );

  let slotBounds: number[];
  if (hasMeaningfulRefs) {
    // Start from exact refSec midpoint boundaries, then allow bounded local slack borrowing (±2.5s)
    // so dense dialogue bursts borrow nearby breathing room without ever drifting off-scene!
    slotBounds = baseBounds.slice();
    const minSlot = Math.min(0.35, safeSource / (count * 2));
    const maxShift = Math.min(2.5, safeSource * 0.08);

    for (let iter = 0; iter < 8; iter++) {
      let moved = false;
      for (let k = 1; k < count; k++) {
        const leftDur = slotBounds[k] - slotBounds[k - 1];
        const rightDur = slotBounds[k + 1] - slotBounds[k];
        const leftNeed = pacedDurs[k - 1] - leftDur;
        const rightNeed = pacedDurs[k] - rightDur;

        if (leftNeed > 0.02 && rightNeed < -0.02) {
          const maxRight = Math.min(baseBounds[k] + maxShift, slotBounds[k + 1] - minSlot);
          const delta = Math.min(leftNeed, -rightNeed * 0.65, 0.75, Math.max(0, maxRight - slotBounds[k]));
          if (delta > 0.005) {
            slotBounds[k] += delta;
            moved = true;
          }
        } else if (rightNeed > 0.02 && leftNeed < -0.02) {
          const minLeft = Math.max(baseBounds[k] - maxShift, slotBounds[k - 1] + minSlot);
          const delta = Math.min(rightNeed, -leftNeed * 0.65, 0.75, Math.max(0, slotBounds[k] - minLeft));
          if (delta > 0.005) {
            slotBounds[k] -= delta;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  } else {
    // Fallback when sentences have no refSec timestamps: distribute spare room proportionally
    const rawSlotDurs: number[] = [];
    if (totalPacedSec <= safeSource) {
      const spareSec = Math.max(0, safeSource - totalPacedSec);
      const weightSum = pacedDurs.reduce(
        (s, d) => s + (0.65 + 0.35 * (d / Math.max(0.1, totalPacedSec / count))),
        0
      );
      for (let i = 0; i < count; i++) {
        const weight = 0.65 + 0.35 * (pacedDurs[i] / Math.max(0.1, totalPacedSec / count));
        const share = spareSec * (weight / Math.max(0.001, weightSum));
        rawSlotDurs.push(pacedDurs[i] + share);
      }
    } else {
      const scale = safeSource / totalPacedSec;
      for (let i = 0; i < count; i++) {
        rawSlotDurs.push(Math.max(0.2, pacedDurs[i] * scale));
      }
    }
    slotBounds = [0];
    let acc = 0;
    for (let i = 0; i < count; i++) {
      acc += rawSlotDurs[i];
      slotBounds.push(i === count - 1 ? safeSource : Math.min(safeSource, acc));
    }
  }

  // Convert into millisecond-rounded contiguous slots [0, safeSource] with exact closure on final slot
  const slots: OriginalFullDurationSlot[] = [];
  let cursorSec = 0;

  for (let i = 0; i < count; i++) {
    const sentence = activeSentences[i];
    const isLast = i === count - 1;
    const visualStartSec = Number(cursorSec.toFixed(3));
    const visualEndSec = isLast
      ? safeSource
      : Number(
          Math.max(
            visualStartSec + 0.1,
            Math.min(safeSource - 0.1 * (count - 1 - i), slotBounds[i + 1])
          ).toFixed(3)
        );
    const slotDurationSec = Number(Math.max(0.1, visualEndSec - visualStartSec).toFixed(3));
    cursorSec = visualEndSec;

    // Determine exact tempo ratio for this clip if slot is tighter than raw clip
    let clipTempoRatio = uniformTempoRatio;
    let spokenDurationSec = Number((rawDurs[i] / clipTempoRatio).toFixed(3));
    if (spokenDurationSec > slotDurationSec + 0.015) {
      clipTempoRatio = Number(Math.min(1.6, rawDurs[i] / Math.max(0.1, slotDurationSec)).toFixed(4));
      spokenDurationSec = Number(Math.min(slotDurationSec, rawDurs[i] / clipTempoRatio).toFixed(3));
    } else {
      spokenDurationSec = Math.min(slotDurationSec, spokenDurationSec);
    }

    const gapSec = Math.max(0, Number((slotDurationSec - spokenDurationSec).toFixed(3)));
    let preSilenceSec = 0;
    if (gapSec >= 0.04) {
      if (hasMeaningfulRefs) {
        const anchorRef = anchors[i];
        if (i === 0 && anchorRef <= 3.5) {
          // Crisp immediate opening when the first scene starts near 0:00
          preSilenceSec = Number(Math.min(0.12, gapSec * 0.2).toFixed(3));
        } else {
          // Position narration right across the sentence's visual moment (starting ~30% before refSec)
          const idealVoiceStart = anchorRef - spokenDurationSec * 0.3;
          const desiredPre = idealVoiceStart - visualStartSec;
          const minLead = Math.min(0.12, gapSec * 0.15);
          preSilenceSec = Number(Math.max(minLead, Math.min(gapSec, desiredPre)).toFixed(3));
        }
      } else {
        const maxLeadIn = i === 0 ? 0.08 : 0.18;
        preSilenceSec = Number(Math.min(maxLeadIn, gapSec * 0.22).toFixed(3));
      }
    }
    const postSilenceSec = Number(Math.max(0, gapSec - preSilenceSec).toFixed(3));

    const voiceStartSec = Number((visualStartSec + preSilenceSec).toFixed(3));
    const voiceEndSec = Number(
      Math.min(visualEndSec, Math.max(voiceStartSec + 0.05, voiceStartSec + spokenDurationSec)).toFixed(3)
    );

    slots.push({
      sentenceIndex: sentence.index,
      visualStartSec,
      visualEndSec,
      slotDurationSec,
      spokenDurationSec: Number((voiceEndSec - voiceStartSec).toFixed(3)),
      rawVoiceDurationSec: Number(rawDurs[i].toFixed(3)),
      tempoRatio: clipTempoRatio,
      preSilenceSec,
      postSilenceSec,
      voiceStartSec,
      voiceEndSec
    });
  }

  const totalSlotDurationSec = Number(
    slots.reduce((sum, item) => sum + item.slotDurationSec, 0).toFixed(3)
  );

  return {
    sourceDurationSec: safeSource,
    totalRawVoiceSec,
    totalSlotDurationSec,
    uniformTempoRatio,
    slots
  };
}

/**
 * Builds the FFmpeg `-af` filter string to pace and/or silence-pad a single voiceover clip
 * to match its exact `OriginalFullDurationSlot` duration sample-accurately (zero concat drift).
 */
export function buildOriginalClipTimingFilter(slot: OriginalFullDurationSlot): string | null {
  const parts: string[] = [];
  const needsTempo = Math.abs(slot.tempoRatio - 1.0) >= 0.015;
  if (needsTempo) {
    parts.push(buildAtempoFilterChain(slot.tempoRatio));
  }
  const preMs = Math.max(0, Math.round(slot.preSilenceSec * 1000));
  if (preMs >= 10) {
    parts.push(`adelay=${preMs}:all=1`);
  }
  // Always pad + trim to exact slotDurationSec so concatenating 70-100 clips has 0.000s cumulative drift
  const durStr = Math.max(0.1, slot.slotDurationSec).toFixed(3);
  parts.push(`apad=whole_dur=${durStr}`, `atrim=0:${durStr}`, 'asetpts=PTS-STARTPTS');
  return parts.join(',');
}

/**
 * Guarantees every sentence receives a contiguous chronological SceneMatchItem covering
 * `[0, sourceDurationSec]` anchored to each sentence's `refSec` when `Original (မူရင်းအတိုင်း)` mode is active.
 */
export function buildOriginalContiguousSceneMatches(
  sentences: GeneratedSentenceItem[],
  sourceDurationSec: number
): SceneMatchItem[] {
  const ordered = sentences.slice().sort((a, b) => a.index - b.index);
  if (ordered.length === 0) return [];
  const safeSource = Number(Math.max(0.5, sourceDurationSec || 0.5).toFixed(3));
  const { boundaries } = computeRefSecAnchorPartition(ordered, safeSource);
  return ordered.map((s, idx) => {
    const startSec = Number(boundaries[idx].toFixed(3));
    const endSec = idx === ordered.length - 1 ? safeSource : Number(boundaries[idx + 1].toFixed(3));
    return {
      sentenceIndex: s.index,
      relStartSec: startSec,
      relEndSec: endSec,
      absStartSec: startSec,
      absEndSec: endSec,
      reason: 'Original full-duration 1:1 refSec-anchored chronological timeline slot',
      needsFallback: false
    };
  });
}

export function splitSourceVideoIntoWindows(
  sourceDurationSec: number,
  windowDurationSec = 90,
  overlapSec = 5
): AnalysisWindow[] {
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0) {
    throw new Error('Source video duration must be greater than 0 seconds.');
  }

  const safeWindow = Math.max(10, windowDurationSec);
  const safeOverlap = Math.max(0, Math.min(overlapSec, safeWindow * 0.25));

  // Handle video shorter than or equal to one analysis window
  if (sourceDurationSec <= safeWindow) {
    return [
      {
        agentNumber: 1,
        totalAgents: 1,
        startSec: 0,
        endSec: Number(sourceDurationSec.toFixed(3)),
        clipDurationSec: Number(sourceDurationSec.toFixed(3))
      }
    ];
  }

  const step = Math.max(1, safeWindow - safeOverlap);
  const rawWindows: { startSec: number; endSec: number }[] = [];
  let cursor = 0;
  while (cursor < sourceDurationSec) {
    const endSec = Math.min(sourceDurationSec, cursor + safeWindow);
    rawWindows.push({
      startSec: Number(cursor.toFixed(3)),
      endSec: Number(endSec.toFixed(3))
    });
    if (endSec >= sourceDurationSec - 0.05) break;
    cursor += step;
  }

  const totalAgents = rawWindows.length;
  return rawWindows.map((w, idx) => ({
    agentNumber: idx + 1,
    totalAgents,
    startSec: w.startSec,
    endSec: w.endSec,
    clipDurationSec: Number(Math.max(0.1, w.endSec - w.startSec).toFixed(3))
  }));
}

export function parseStrictJsonResponse<T>(rawText: string): T {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Empty AI JSON response.');
  }
  const trimmed = rawText.trim();
  // Reject Markdown code fences explicitly so retry loop catches non-strict JSON,
  // or if we want strict validation: parse directly first!
  if (trimmed.startsWith('```') || trimmed.endsWith('```')) {
    throw new Error('AI response contained Markdown code fences instead of strict JSON.');
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error('AI JSON response must be a JSON object or array.');
    }
    return parsed as T;
  } catch (err) {
    throw new Error(`Invalid JSON from AI: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function convertWindowBeatsToAbsolute(
  window: AnalysisWindow,
  observation: SceneObserverOutput
): { beats: AbsoluteSceneBeat[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!observation || !Array.isArray(observation.beats) || observation.beats.length === 0) {
    warnings.push(`Window #${window.agentNumber} returned no scene beats.`);
    return { beats: [], warnings };
  }

  const beats: AbsoluteSceneBeat[] = [];
  for (const beat of observation.beats) {
    const relStart = Number(beat?.relStartSec);
    const relEnd = Number(beat?.relEndSec);
    if (!Number.isFinite(relStart) || !Number.isFinite(relEnd)) {
      warnings.push(`Window #${window.agentNumber} skipped beat with non-numeric timestamps.`);
      continue;
    }
    const clampedStart = Math.max(0, Math.min(window.clipDurationSec, relStart));
    const clampedEnd = Math.max(0, Math.min(window.clipDurationSec, relEnd));
    if (clampedEnd <= clampedStart) {
      warnings.push(
        `Window #${window.agentNumber} skipped invalid beat range [${relStart}, ${relEnd}].`
      );
      continue;
    }
    const importance: 'high' | 'medium' | 'low' =
      beat.importance === 'high' || beat.importance === 'low' || beat.importance === 'medium'
        ? beat.importance
        : 'medium';
    beats.push({
      relStartSec: Number(clampedStart.toFixed(3)),
      relEndSec: Number(clampedEnd.toFixed(3)),
      absStartSec: Number((window.startSec + clampedStart).toFixed(3)),
      absEndSec: Number((window.startSec + clampedEnd).toFixed(3)),
      visualAction: String(beat.visualAction || '').trim() || 'Observed visual action',
      dialogueOrSound: String(beat.dialogueOrSound || 'none').trim() || 'none',
      importance,
      agentNumber: window.agentNumber
    });
  }

  beats.sort((a, b) => a.absStartSec - b.absStartSec || a.absEndSec - b.absEndSec);
  return { beats, warnings };
}

export function mergeChronologicalBeatLogs(
  allWindowBeats: AbsoluteSceneBeat[][]
): AbsoluteSceneBeat[] {
  const flattened = allWindowBeats
    .flat()
    .slice()
    .sort((a, b) => a.absStartSec - b.absStartSec || a.absEndSec - b.absEndSec);

  // Deduplicate heavily overlapping beats from window overlap regions while preserving chronological order
  const merged: AbsoluteSceneBeat[] = [];
  for (const beat of flattened) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const overlapStart = Math.max(prev.absStartSec, beat.absStartSec);
      const overlapEnd = Math.min(prev.absEndSec, beat.absEndSec);
      const overlap = Math.max(0, overlapEnd - overlapStart);
      const minDur = Math.max(0.1, Math.min(prev.absEndSec - prev.absStartSec, beat.absEndSec - beat.absStartSec));
      if (overlap / minDur > 0.75 && prev.agentNumber !== beat.agentNumber) {
        // Keep higher-importance or more detailed beat
        const rank = (imp: string) => (imp === 'high' ? 3 : imp === 'medium' ? 2 : 1);
        if (
          rank(beat.importance) > rank(prev.importance) ||
          (rank(beat.importance) === rank(prev.importance) &&
            beat.visualAction.length > prev.visualAction.length)
        ) {
          merged[merged.length - 1] = beat;
        }
        continue;
      }
    }
    merged.push(beat);
  }
  return merged;
}

export function formatObservedBeatLogsText(beats: AbsoluteSceneBeat[]): string {
  return beats
    .map(
      (b) =>
        `[${b.absStartSec.toFixed(1)}s - ${b.absEndSec.toFixed(1)}s] (${b.importance}) Visual: ${b.visualAction} | Audio: ${b.dialogueOrSound}`
    )
    .join('\n');
}

// ============================================================================
// SENTENCE SANITIZATION & VALIDATION
// ============================================================================

/**
 * Removes repetitive Burmese polite filler suffixes ("ခင်ဗျာ", "ခဗျာ", "ခင်ဗျ", "ဗျာ", "ဗျ", "ရှင်")
 * attached to narration verb endings or sentence boundaries, without ever altering real Burmese
 * words that contain similar syllables (e.g. "ကဗျာ", "ဗျာဒိတ်", "ဘုရင်မရှင်").
 */
export function stripExcessiveBurmesePoliteFillers(text: string): string {
  if (!text) return '';
  let out = text;
  // 1. Strip polite filler suffixes immediately after common Burmese spoken verb/clause endings
  out = out.replace(
    /(ပါတယ်|လိုက်ပါတယ်|လိုက်တယ်|ဖြစ်သွားပါတယ်|ဖြစ်သွားခဲ့တယ်|ဖြစ်သွားတယ်|သွားပါတယ်|သွားတယ်|နေပါတယ်|နေတယ်|လာပါတယ်|လာတယ်|ခဲ့ပါတယ်|ခဲ့တယ်|တော့ပါတယ်|တော့တယ်|ပါပြီ|ပြီ|ပါဘူး|မယ်|ပါမယ်|တယ်|တာပါ|တာပဲ|တာပေါ့|ပေါ့)\s*(?:ခင်ဗျာ|ခဗျာ|ခင်ဗျ|ဗျာ|ဗျ|ရှင်)(?=\s*(?:[။၊,.!?]|$))/g,
    '$1'
  );
  // 2. Strip standalone "ခင်ဗျာ / ခဗျာ / ခင်ဗျ" filler tokens at sentence start or after pauses
  out = out.replace(/(?:^|[\s၊,])(?:ခင်ဗျာ|ခဗျာ|ခင်ဗျ)(?=\s*(?:[။၊,.!?]|$))/g, '');
  return out.replace(/\s+/g, ' ').trim();
}

export function sanitizeSpokenSentenceText(text: string, targetLanguage: string): string {
  let clean = (text || '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\(\d+:\d+(?:\.\d+)?(?:\s*-\s*\d+:\d+(?:\.\d+)?)?\)/g, '')
    .replace(/^\s*\d+[.)]\s*/g, '')
    .replace(/[*_`#"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return '';

  if (isBurmeseLanguage(targetLanguage)) {
    clean = stripExcessiveBurmesePoliteFillers(clean);
    clean = clean.replace(/[.!?]+$/g, '').trim();
    if (!clean) return '';
    if (!clean.endsWith('။')) {
      clean = `${clean}။`;
    }
  } else {
    if (!/[.!?]$/.test(clean)) {
      clean = `${clean}.`;
    }
  }
  return clean;
}

export interface SilenceInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
  midSec: number;
}

/**
 * Groups consecutive sentences into compact batches for Gemini Pro TTS so a 72-sentence
 * 6-minute video uses ~15 Gemini Pro API calls instead of 72 (~5x quota reduction),
 * while staying safely inside natural spoken phrasing length (~20-28s audio per batch).
 */
export function batchSentencesForGeminiTts<T extends { text: string }>(
  items: readonly T[],
  maxBatchSize = 5,
  maxBatchChars = 360
): T[][] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const safeMaxCount = Math.max(1, Math.min(8, Math.floor(maxBatchSize || 5)));
  const safeMaxChars = Math.max(80, Math.floor(maxBatchChars || 360));
  const batches: T[][] = [];
  let current: T[] = [];
  let currentChars = 0;

  for (const item of items) {
    const len = String(item?.text || '').trim().length;
    if (
      current.length > 0 &&
      (current.length >= safeMaxCount || currentChars + len + 4 > safeMaxChars)
    ) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += len + 2;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * Parses FFmpeg `silencedetect` stderr lines (`silence_start: X` / `silence_end: Y | silence_duration: Z`)
 * into sorted silence valley intervals.
 */
export function parseFfmpegSilenceIntervals(stderr: string): SilenceInterval[] {
  if (!stderr || typeof stderr !== 'string') return [];
  const intervals: SilenceInterval[] = [];
  let pendingStart: number | null = null;
  const lines = stderr.split(/\r?\n/);

  for (const line of lines) {
    const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
    if (startMatch) {
      const val = Number(startMatch[1]);
      if (Number.isFinite(val)) pendingStart = val;
      continue;
    }
    const endMatch = line.match(/silence_end:\s*([0-9.]+)(?:\s*\|\s*silence_duration:\s*([0-9.]+))?/);
    if (endMatch) {
      const endVal = Number(endMatch[1]);
      const durVal = endMatch[2] ? Number(endMatch[2]) : NaN;
      const startVal =
        pendingStart !== null
          ? pendingStart
          : Number.isFinite(durVal)
            ? Math.max(0, endVal - durVal)
            : endVal;
      pendingStart = null;
      if (Number.isFinite(startVal) && Number.isFinite(endVal) && endVal > startVal) {
        const durationSec = Number((endVal - startVal).toFixed(3));
        const midSec = Number(((startVal + endVal) / 2).toFixed(3));
        intervals.push({ startSec: startVal, endSec: endVal, durationSec, midSec });
      }
    }
  }
  return intervals.sort((a, b) => a.midSec - b.midSec);
}

/**
 * Snaps N-1 inter-sentence cut points inside a multi-sentence Gemini Pro TTS WAV strictly to
 * real detected silence valleys closest to each sentence's character-ratio expected boundary.
 * Returns null if any boundary lacks a safe silence valley so the caller can fall back to
 * per-sentence Gemini Pro synthesis with zero clipped syllables.
 */
export function computeBatchSentenceSplitPoints(
  sentenceTexts: readonly string[],
  totalDurationSec: number,
  silences: readonly SilenceInterval[]
): number[] | null {
  const n = sentenceTexts.length;
  if (n <= 1) return [];
  if (!Number.isFinite(totalDurationSec) || totalDurationSec < n * 0.45) return null;

  // Exclude leading/trailing outer silence margins
  const innerSilences = silences.filter(
    (s) => s.midSec > 0.3 && s.midSec < totalDurationSec - 0.3 && s.durationSec >= 0.14
  );
  if (innerSilences.length < n - 1) return null;

  const weights = sentenceTexts.map((t) => Math.max(8, String(t || '').trim().length));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight <= 0) return null;

  const expectedCuts: number[] = [];
  let accW = 0;
  for (let i = 0; i < n - 1; i++) {
    accW += weights[i];
    expectedCuts.push((accW / totalWeight) * totalDurationSec);
  }

  const avgSentenceDur = totalDurationSec / n;
  const maxDriftSec = Math.max(1.8, Math.min(4.2, avgSentenceDur * 0.65));
  const minSliceDur = 0.35;
  const chosen: number[] = [];
  let prevCut = 0;
  const usedSilenceIdx = new Set<number>();

  for (let k = 0; k < expectedCuts.length; k++) {
    const target = expectedCuts[k];
    const remainingAfter = n - 1 - k;
    const minAllowed = prevCut + minSliceDur;
    const maxAllowed = totalDurationSec - remainingAfter * minSliceDur;

    let bestIdx = -1;
    let bestScore = Infinity;

    for (let j = 0; j < innerSilences.length; j++) {
      if (usedSilenceIdx.has(j)) continue;
      const sil = innerSilences[j];
      if (sil.midSec < minAllowed || sil.midSec > maxAllowed) continue;
      const dist = Math.abs(sil.midSec - target);
      if (dist > maxDriftSec) continue;
      // Favor silence valleys closer to expected character proportion, with bonus for longer pauses
      const durationBonus = Math.min(0.6, sil.durationSec * 0.65);
      const score = dist - durationBonus;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = j;
      }
    }

    if (bestIdx < 0) {
      return null;
    }
    usedSilenceIdx.add(bestIdx);
    const cutSec = Number(innerSilences[bestIdx].midSec.toFixed(3));
    chosen.push(cutSec);
    prevCut = cutSec;
  }

  return chosen;
}

export function validateGeneratedSentences(
  raw: { sentences?: unknown },
  sourceDurationSec: number,
  targetLanguage: string
): { sentences: GeneratedSentenceItem[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!raw || !Array.isArray(raw.sentences) || raw.sentences.length === 0) {
    throw new Error('Lead Recap Scriptwriter returned missing or empty sentences.');
  }

  const maxRef = Math.max(0.1, sourceDurationSec - 0.1);
  const validated: GeneratedSentenceItem[] = [];

  for (let i = 0; i < raw.sentences.length; i++) {
    const item = raw.sentences[i] as Record<string, unknown>;
    const rawText = typeof item?.text === 'string' ? item.text : '';
    const cleaned = sanitizeSpokenSentenceText(rawText, targetLanguage);
    if (!cleaned) {
      warnings.push(`Sentence #${i + 1} was empty and skipped.`);
      continue;
    }

    const refSecNum = Number(item?.refSec);
    if (!Number.isFinite(refSecNum)) {
      throw new Error(`Sentence #${i + 1} is missing a valid numeric refSec.`);
    }
    const clampedRef = Number(Math.max(0, Math.min(maxRef, refSecNum)).toFixed(2));
    if (Math.abs(clampedRef - refSecNum) > 0.05) {
      warnings.push(
        `Sentence #${i + 1} refSec (${refSecNum}) clamped inside [0, ${maxRef.toFixed(2)}].`
      );
    }

    const visualHint =
      typeof item?.visualHint === 'string' && item.visualHint.trim()
        ? item.visualHint.trim()
        : 'Observed visual moment';

    validated.push({
      index: validated.length + 1,
      text: cleaned,
      originalText: cleaned,
      refSec: clampedRef,
      visualHint
    });
  }

  if (validated.length === 0) {
    throw new Error('No valid spoken sentences remained after validation.');
  }

  // Enforce chronological order by refSec if out of order? Warn and preserve order as checked
  for (let i = 1; i < validated.length; i++) {
    if (validated[i].refSec < validated[i - 1].refSec) {
      warnings.push(
        `Sentence #${validated[i].index} refSec (${validated[i].refSec}s) precedes sentence #${validated[i - 1].index} (${validated[i - 1].refSec}s).`
      );
    }
  }

  return { sentences: validated, warnings };
}

// ============================================================================
// STAGE 6 — SCENE MATCH VALIDATION (STRICT NON-OVERLAPPING & NO INVENTED TIME)
// ============================================================================

export function rangesOverlap(a: TimeRange, b: TimeRange, epsilon = 0.001): boolean {
  return a.startSec < b.endSec - epsilon && b.startSec < a.endSec - epsilon;
}

export function isLowImportanceOrFillerBeat(beat: Pick<AbsoluteSceneBeat, 'importance' | 'visualAction'>): boolean {
  if (beat.importance === 'low') return true;
  const action = (beat.visualAction || '').toLowerCase();
  return /\b(intro logo|channel logo|studio logo|end credits|closing credits|black frame|black screen|static filler|title card|subscribe screen)\b/.test(
    action
  );
}

export function validateSceneMatchCandidate(params: {
  sentenceIndex: number;
  relStartSec: number;
  relEndSec: number;
  reason?: string;
  requiredDurationSec?: number;
  refSec?: number;
  minChronologicalAbsStartSec?: number;
  windowStartSec: number;
  clipDurationSec: number;
  alreadyUsedAbsRanges: TimeRange[];
  batchUsedAbsRanges: TimeRange[];
  lowImportanceAbsRanges: TimeRange[];
}): { valid: true; match: SceneMatchItem; durationWarning?: string } | { valid: false; reason: string } {
  const {
    sentenceIndex,
    relStartSec,
    relEndSec,
    reason,
    requiredDurationSec,
    refSec,
    minChronologicalAbsStartSec,
    windowStartSec,
    clipDurationSec,
    alreadyUsedAbsRanges,
    batchUsedAbsRanges,
    lowImportanceAbsRanges
  } = params;

  if (!Number.isFinite(relStartSec) || !Number.isFinite(relEndSec)) {
    return { valid: false, reason: 'Invalid non-numeric visual range' };
  }
  if (relStartSec < 0) {
    return { valid: false, reason: `relStartSec (${relStartSec}) must be >= 0` };
  }
  if (relEndSec <= relStartSec) {
    return { valid: false, reason: `relEndSec (${relEndSec}) must be > relStartSec (${relStartSec})` };
  }
  if (relEndSec > clipDurationSec + 0.05) {
    return {
      valid: false,
      reason: `relEndSec (${relEndSec}) exceeds clipDurationSec (${clipDurationSec})`
    };
  }

  const clampedEnd = Math.min(clipDurationSec, relEndSec);
  const absRange: TimeRange = {
    startSec: Number((windowStartSec + relStartSec).toFixed(3)),
    endSec: Number((windowStartSec + clampedEnd).toFixed(3))
  };

  if (
    typeof minChronologicalAbsStartSec === 'number' &&
    Number.isFinite(minChronologicalAbsStartSec) &&
    absRange.startSec < minChronologicalAbsStartSec - 0.25
  ) {
    return {
      valid: false,
      reason: `Range [${absRange.startSec}, ${absRange.endSec}] jumps backwards before previous matched scene (${minChronologicalAbsStartSec.toFixed(1)}s)`
    };
  }

  if (typeof refSec === 'number' && Number.isFinite(refSec) && clipDurationSec > 25) {
    const maxAnchorDrift = Math.max(18, (requiredDurationSec || 4.5) * 2.5);
    const distFromRef =
      refSec < absRange.startSec
        ? absRange.startSec - refSec
        : refSec > absRange.endSec
          ? refSec - absRange.endSec
          : 0;
    if (distFromRef > maxAnchorDrift) {
      return {
        valid: false,
        reason: `Range [${absRange.startSec}, ${absRange.endSec}] is ${distFromRef.toFixed(1)}s away from refSec (${refSec.toFixed(1)}s)`
      };
    }
  }

  for (const used of alreadyUsedAbsRanges) {
    if (rangesOverlap(absRange, used)) {
      return {
        valid: false,
        reason: `Range [${absRange.startSec}, ${absRange.endSec}] overlaps already-used range [${used.startSec}, ${used.endSec}]`
      };
    }
  }

  for (const used of batchUsedAbsRanges) {
    if (rangesOverlap(absRange, used)) {
      return {
        valid: false,
        reason: `Range [${absRange.startSec}, ${absRange.endSec}] overlaps another match in batch [${used.startSec}, ${used.endSec}]`
      };
    }
  }

  // Reject if majority (>50%) of candidate falls inside low-importance filler/logo/credits
  const candDur = Math.max(0.05, absRange.endSec - absRange.startSec);
  let fillerOverlap = 0;
  for (const low of lowImportanceAbsRanges) {
    if (rangesOverlap(absRange, low)) {
      const ov = Math.min(absRange.endSec, low.endSec) - Math.max(absRange.startSec, low.startSec);
      if (ov > 0) fillerOverlap += ov;
    }
  }
  if (fillerOverlap / candDur > 0.5) {
    return {
      valid: false,
      reason: `Range [${absRange.startSec}, ${absRange.endSec}] falls inside low-importance logo/credit/filler segment`
    };
  }

  let durationWarning: string | undefined;
  if (
    typeof requiredDurationSec === 'number' &&
    Number.isFinite(requiredDurationSec) &&
    requiredDurationSec > 0
  ) {
    const matchedDur = absRange.endSec - absRange.startSec;
    const diffRatio = Math.abs(matchedDur - requiredDurationSec) / requiredDurationSec;
    if (diffRatio > 0.15) {
      durationWarning = `Sentence #${sentenceIndex} matched duration (${matchedDur.toFixed(2)}s) differs by ${Math.round(diffRatio * 100)}% from required (${requiredDurationSec.toFixed(2)}s); will align with atempo.`;
    }
  }

  return {
    valid: true,
    match: {
      sentenceIndex,
      relStartSec: Number(relStartSec.toFixed(3)),
      relEndSec: Number(clampedEnd.toFixed(3)),
      absStartSec: absRange.startSec,
      absEndSec: absRange.endSec,
      reason: (reason || 'Matches action').trim()
    },
    durationWarning
  };
}

export function createSceneMatchFallback(sentenceIndex: number): SceneMatchFallback {
  return {
    sentenceIndex,
    needsFallback: true,
    reason: NO_SUITABLE_VISUAL_RANGE_FALLBACK.reason
  };
}

/**
 * Normalizes flexible AI JSON scene-match items (accepting alias field names and
 * converting absolute source timestamps into window-relative seconds when needed).
 */
export function normalizeAiSceneMatchCandidate(
  raw: Record<string, unknown>,
  windowStartSec: number,
  clipDurationSec: number
): { sentenceIndex: number; relStartSec: number; relEndSec: number; reason?: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const idx = Number(raw.sentenceIndex ?? raw.index ?? raw.sentence_index);
  let start = Number(raw.relStartSec ?? raw.startSec ?? raw.absStartSec ?? raw.start);
  let end = Number(raw.relEndSec ?? raw.endSec ?? raw.absEndSec ?? raw.end);
  if (!Number.isFinite(idx) || !Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }

  // If AI returned absolute video timestamps for a non-zero window, convert back to clip-relative
  if (
    windowStartSec > 0 &&
    start >= windowStartSec - 0.1 &&
    end > clipDurationSec + 0.05 &&
    end - windowStartSec <= clipDurationSec + 0.5
  ) {
    start = Number((start - windowStartSec).toFixed(3));
    end = Number((end - windowStartSec).toFixed(3));
  }

  return {
    sentenceIndex: Math.round(idx),
    relStartSec: start,
    relEndSec: end,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined
  };
}

function subtractBlockedRanges(totalDurationSec: number, blocked: TimeRange[]): TimeRange[] {
  const clamped = blocked
    .map((r) => ({
      startSec: Math.max(0, Math.min(totalDurationSec, r.startSec)),
      endSec: Math.max(0, Math.min(totalDurationSec, r.endSec))
    }))
    .filter((r) => r.endSec - r.startSec > 0.02)
    .sort((a, b) => a.startSec - b.startSec);

  const merged: TimeRange[] = [];
  for (const r of clamped) {
    const prev = merged[merged.length - 1];
    if (!prev || r.startSec > prev.endSec + 0.01) {
      merged.push({ ...r });
    } else {
      prev.endSec = Math.max(prev.endSec, r.endSec);
    }
  }

  const free: TimeRange[] = [];
  let cursor = 0;
  for (const b of merged) {
    if (b.startSec - cursor > 0.05) {
      free.push({ startSec: cursor, endSec: b.startSec });
    }
    cursor = Math.max(cursor, b.endSec);
  }
  if (totalDurationSec - cursor > 0.05) {
    free.push({ startSec: cursor, endSec: totalDurationSec });
  }
  return free;
}

/**
 * Deterministically finds the closest non-overlapping visual range near `refSec`,
 * snapping cleanly to nearby shot-cut boundaries when available and avoiding all
 * already-used intervals and low-importance filler ranges.
 */
export function findNonOverlappingFallbackVisualRange(params: {
  sentenceIndex: number;
  refSec: number;
  requiredDurationSec: number;
  sourceDurationSec: number;
  windowStartSec: number;
  clipDurationSec: number;
  shotCutsAbsSec?: number[];
  alreadyUsedAbsRanges: TimeRange[];
  lowImportanceAbsRanges: TimeRange[];
}): SceneMatchItem | null {
  const {
    sentenceIndex,
    refSec,
    requiredDurationSec,
    sourceDurationSec,
    windowStartSec,
    clipDurationSec,
    shotCutsAbsSec = [],
    alreadyUsedAbsRanges,
    lowImportanceAbsRanges
  } = params;

  const safeTotal = Math.max(0.5, sourceDurationSec);
  const safeRef = Math.max(0, Math.min(safeTotal, Number.isFinite(refSec) ? refSec : 0));
  const desiredDur = Math.max(1.5, Math.min(12, Number.isFinite(requiredDurationSec) ? requiredDurationSec : 4.5));
  const minUsableDur = Math.max(0.8, Math.min(desiredDur * 0.45, 2.0));

  const trySelectFromBlocked = (blocked: TimeRange[]): SceneMatchItem | null => {
    const freeGaps = subtractBlockedRanges(safeTotal, blocked).filter(
      (g) => g.endSec - g.startSec >= minUsableDur
    );
    if (freeGaps.length === 0) return null;

    // Pick free gap closest to safeRef (0 distance if safeRef falls inside the gap)
    let bestGap = freeGaps[0];
    let bestDist = Infinity;
    for (const g of freeGaps) {
      const dist =
        safeRef >= g.startSec && safeRef <= g.endSec
          ? 0
          : Math.min(Math.abs(safeRef - g.startSec), Math.abs(safeRef - g.endSec));
      if (dist < bestDist) {
        bestDist = dist;
        bestGap = g;
      }
    }

    const gapLen = bestGap.endSec - bestGap.startSec;
    const allocDur = Math.min(desiredDur, gapLen);

    // Anchor near safeRef inside bestGap
    let startSec = Math.max(
      bestGap.startSec,
      Math.min(bestGap.endSec - allocDur, safeRef - allocDur * 0.25)
    );

    // Snap startSec to a nearby shot-cut boundary inside bestGap (within ±1.2s) if one fits
    if (shotCutsAbsSec.length > 0) {
      let bestCut = startSec;
      let bestCutDiff = 1.21;
      for (const cut of shotCutsAbsSec) {
        if (cut >= bestGap.startSec && cut + allocDur <= bestGap.endSec + 0.02) {
          const diff = Math.abs(cut - startSec);
          if (diff < bestCutDiff) {
            bestCutDiff = diff;
            bestCut = cut;
          }
        }
      }
      startSec = Math.max(bestGap.startSec, Math.min(bestGap.endSec - allocDur, bestCut));
    }

    const absStartSec = Number(startSec.toFixed(3));
    const absEndSec = Number(Math.min(bestGap.endSec, startSec + allocDur).toFixed(3));
    if (absEndSec - absStartSec < 0.5) return null;

    const relStartSec = Number(Math.max(0, Math.min(clipDurationSec, absStartSec - windowStartSec)).toFixed(3));
    const relEndSec = Number(Math.max(relStartSec + 0.1, Math.min(clipDurationSec, absEndSec - windowStartSec)).toFixed(3));

    return {
      sentenceIndex,
      relStartSec,
      relEndSec,
      absStartSec,
      absEndSec,
      reason: 'Auto-aligned to nearest non-overlapping shot interval near refSec'
    };
  };

  // Pass 1: Avoid BOTH already-used ranges AND low-importance filler/logo/credits
  const cleanMatch = trySelectFromBlocked([...alreadyUsedAbsRanges, ...lowImportanceAbsRanges]);
  if (cleanMatch) return cleanMatch;

  // Pass 2: If all non-filler space is full on a very dense/short source, still strictly avoid already-used ranges
  return trySelectFromBlocked(alreadyUsedAbsRanges);
}

// ============================================================================
// VOICEOVER TEMPO MATCHING & TIMELINE ASSEMBLY
// ============================================================================

export function buildAtempoFilterChain(tempoRatio: number): string {
  // FFmpeg atempo supports [0.5, 2.0] per filter instance; chain safely while preserving pitch
  const safeRatio = Number.isFinite(tempoRatio) && tempoRatio > 0 ? tempoRatio : 1.0;
  // Clamp extreme speedups/slowdowns so words are never garbled or cut
  const clamped = Math.max(0.5, Math.min(2.0, safeRatio));
  const filters: string[] = [];
  let remaining = clamped;
  while (remaining > 2.0) {
    filters.push('atempo=2.000');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.500');
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining.toFixed(4)}`);
  return filters.join(',');
}

export function computeVoiceoverTempoMatch(
  rawVoiceDurationSec: number,
  visualDurationSec: number
): {
  tempoRatio: number;
  atempoFilter: string;
  matchedVoiceDurationSec: number;
  needsTempoAdjust: boolean;
  warning?: string;
} {
  const safeVoice = Math.max(0.2, rawVoiceDurationSec);
  const safeVisual = Math.max(0.5, visualDurationSec);
  const rawRatio = safeVoice / safeVisual;

  // Keep narrator tempo steady and natural (0.95x–1.08x) so speech never swings slow/fast;
  // visual clip duration absorbs any remaining difference cleanly in Stage 12.
  const MIN_NATURAL_TEMPO = 0.95;
  const MAX_NATURAL_TEMPO = 1.08;

  let warning: string | undefined;
  let tempoRatio = rawRatio;
  if (rawRatio < MIN_NATURAL_TEMPO) {
    tempoRatio = MIN_NATURAL_TEMPO;
    warning = `Voiceover (${safeVoice.toFixed(2)}s) shorter than visual (${safeVisual.toFixed(2)}s); kept natural voice speed at ${MIN_NATURAL_TEMPO}x and aligned visual clip.`;
  } else if (rawRatio > MAX_NATURAL_TEMPO) {
    tempoRatio = MAX_NATURAL_TEMPO;
    warning = `Voiceover (${safeVoice.toFixed(2)}s) longer than visual (${safeVisual.toFixed(2)}s); kept natural voice speed at ${MAX_NATURAL_TEMPO}x and aligned visual clip.`;
  }

  const needsTempoAdjust = Math.abs(tempoRatio - 1.0) >= 0.025;
  const effectiveRatio = needsTempoAdjust ? Number(tempoRatio.toFixed(4)) : 1.0;
  const matchedVoiceDurationSec = Number((safeVoice / effectiveRatio).toFixed(3));

  return {
    tempoRatio: effectiveRatio,
    atempoFilter: buildAtempoFilterChain(effectiveRatio),
    matchedVoiceDurationSec,
    needsTempoAdjust,
    warning
  };
}

export interface VisualClipSyncPlan {
  effectiveStartSec: number;
  effectiveEndSec: number;
  ptsScale: number;
  tailPadSec: number;
  renderedDurationSec: number;
}

/**
 * Aligns a matched video segment cleanly to the steady voiceover duration without
 * audio-video drift or extreme playback speed changes:
 * - If visual is >15% longer than voice: trim visual end to exact voice duration at crisp 1.0x speed.
 * - If visual is close: apply gentle setpts (0.87x–1.35x) for exact duration match.
 * - If visual is much shorter: cap gentle slow-motion at 1.35x and clone the final frame for the tiny tail.
 */
export function computeVisualClipSyncPlan(
  segStartSec: number,
  segEndSec: number,
  targetDurationSec: number
): VisualClipSyncPlan {
  const safeStart = Math.max(0, Number.isFinite(segStartSec) ? segStartSec : 0);
  const rawSegDur = Math.max(0.2, (Number.isFinite(segEndSec) ? segEndSec : safeStart + 0.2) - safeStart);
  const targetDur = Math.max(0.2, Number.isFinite(targetDurationSec) ? targetDurationSec : rawSegDur);

  // Case 1: Visual clip is noticeably longer than voiceover -> trim cleanly at 1.0x natural speed
  if (rawSegDur > targetDur * 1.15) {
    const trimmedEnd = Number((safeStart + targetDur).toFixed(3));
    return {
      effectiveStartSec: Number(safeStart.toFixed(3)),
      effectiveEndSec: trimmedEnd,
      ptsScale: 1.0,
      tailPadSec: 0,
      renderedDurationSec: Number(targetDur.toFixed(3))
    };
  }

  // Case 2: Close match -> gentle PTS scaling without any frame hold
  const idealPts = targetDur / rawSegDur;
  const MAX_VISUAL_PTS_SCALE = 1.35;
  if (idealPts <= MAX_VISUAL_PTS_SCALE) {
    const ptsScale = Number(Math.max(0.85, idealPts).toFixed(4));
    return {
      effectiveStartSec: Number(safeStart.toFixed(3)),
      effectiveEndSec: Number((safeStart + rawSegDur).toFixed(3)),
      ptsScale,
      tailPadSec: 0,
      renderedDurationSec: Number((rawSegDur * ptsScale).toFixed(3))
    };
  }

  // Case 3: Voiceover is significantly longer than matched clip -> gentle 1.35x slow-mo + exact tail frame hold
  const scaledDur = rawSegDur * MAX_VISUAL_PTS_SCALE;
  const tailPadSec = Number(Math.max(0, targetDur - scaledDur).toFixed(3));
  return {
    effectiveStartSec: Number(safeStart.toFixed(3)),
    effectiveEndSec: Number((safeStart + rawSegDur).toFixed(3)),
    ptsScale: MAX_VISUAL_PTS_SCALE,
    tailPadSec,
    renderedDurationSec: Number((scaledDur + tailPadSec).toFixed(3))
  };
}

export function estimateSpeechDurationSec(text: string, targetLanguage: string): number {
  const clean = (text || '').trim();
  if (!clean) return 3.2;
  if (isBurmeseLanguage(targetLanguage)) {
    // Burmese ~14.5 chars/sec at crisp +8% recap pace; target ~3.2 to 7.0s
    const est = clean.length / 14.5;
    return Number(Math.max(3.2, Math.min(7.0, est)).toFixed(2));
  }
  const words = clean.split(/\s+/).filter(Boolean).length;
  const est = words / 2.85;
  return Number(Math.max(3.2, Math.min(7.0, est)).toFixed(2));
}

// ============================================================================
// AUDIO MIXING FILTERGRAPH (EXACT SPEC, NO LOUDNORM/COMPRESSION/SIDECHAIN)
// ============================================================================

export function buildAudioMixFilterGraph(params: {
  useOriginalAudio: boolean;
  hasSourceAudio: boolean;
  originalAudioVolume?: number;
  hasBgm: boolean;
  backgroundMusicVolume?: number;
  hasSfx: boolean;
  sfxVolume?: number;
  sfxDelayMs?: number;
  // Input stream labels in FFmpeg command (e.g. '0:a', '1:a', '2:a', '3:a')
  originalInputLabel?: string;
  voiceInputLabel?: string;
  bgmInputLabel?: string;
  sfxInputLabel?: string;
}): AudioMixSummary {
  const preserveOriginal = Boolean(params.useOriginalAudio && params.hasSourceAudio);
  // If no setting is provided, keep original source audio low or muted (0.08 when enabled, 0 when disabled)
  const rawOrigVol =
    typeof params.originalAudioVolume === 'number' && Number.isFinite(params.originalAudioVolume)
      ? Math.max(0, Math.min(1, params.originalAudioVolume))
      : preserveOriginal
        ? 0.08
        : 0;
  // Keep BGM and SFX below narration
  const bgmVol =
    typeof params.backgroundMusicVolume === 'number' &&
    Number.isFinite(params.backgroundMusicVolume)
      ? Math.max(0, Math.min(0.6, params.backgroundMusicVolume))
      : 0.14;
  const sfxVol =
    typeof params.sfxVolume === 'number' && Number.isFinite(params.sfxVolume)
      ? Math.max(0, Math.min(0.8, params.sfxVolume))
      : 0.35;
  const sfxDelayMs =
    typeof params.sfxDelayMs === 'number' && Number.isFinite(params.sfxDelayMs)
      ? Math.max(0, Math.round(params.sfxDelayMs))
      : 0;

  const origIn = params.originalInputLabel || 'original';
  const voiceIn = params.voiceInputLabel || 'voice';
  const bgmIn = params.bgmInputLabel || 'bgm';
  const sfxIn = params.sfxInputLabel || 'sfx';

  const parts: string[] = [];
  const mixInputs: string[] = [];

  if (preserveOriginal && rawOrigVol > 0) {
    parts.push(
      `[${origIn}]aresample=44100,aformat=channel_layouts=stereo,volume=${rawOrigVol.toFixed(3)}[aorig]`
    );
    mixInputs.push('[aorig]');
  }

  // Voiceover is always present and clearly audible
  parts.push(`[${voiceIn}]aresample=44100,aformat=channel_layouts=stereo[avoice]`);
  mixInputs.push('[avoice]');

  if (params.hasBgm && bgmVol > 0) {
    parts.push(
      `[${bgmIn}]aresample=44100,aformat=channel_layouts=stereo,volume=${bgmVol.toFixed(3)}[abgm]`
    );
    mixInputs.push('[abgm]');
  }

  if (params.hasSfx && sfxVol > 0) {
    parts.push(
      `[${sfxIn}]aresample=44100,aformat=channel_layouts=stereo,volume=${sfxVol.toFixed(3)},adelay=${sfxDelayMs}|${sfxDelayMs}[asfx]`
    );
    mixInputs.push('[asfx]');
  }

  // Note: If multiple inputs are mixed, keep voiceover first or ensure duration=first matches timeline length.
  // When original audio (concatenated scene timeline) is present, it matches total visual duration;
  // when only voiceover is present, pass [avoice] straight to [aout] via acopy or 1-input amix.
  if (mixInputs.length === 1) {
    parts.push(`[avoice]anull[aout]`);
  } else {
    // Put [avoice] first if original is absent so duration=first aligns with master voiceover
    parts.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[aout]`
    );
  }

  return {
    sampleRateHz: 44100,
    channels: 2,
    codec: 'aac',
    bitrate: '192k',
    useOriginalAudio: preserveOriginal,
    hasSourceAudio: params.hasSourceAudio,
    originalAudioVolume: preserveOriginal ? Number(rawOrigVol.toFixed(3)) : 0,
    hasBgm: Boolean(params.hasBgm && bgmVol > 0),
    backgroundMusicVolume: params.hasBgm ? Number(bgmVol.toFixed(3)) : 0,
    hasSfx: Boolean(params.hasSfx && sfxVol > 0),
    sfxVolume: params.hasSfx ? Number(sfxVol.toFixed(3)) : 0,
    sfxDelayMs,
    filterComplex: parts.join(';')
  };
}

// ============================================================================
// SUBTITLE TIMELINE & ASS / SRT GENERATION
// ============================================================================

const ZERO_WIDTH_SUBTITLE_MARKS_RE = /[\u102D-\u1030\u1032-\u1037\u1039-\u103A\u103C-\u103E\u1058-\u1059\u105E-\u1060\u200B-\u200D\uFEFF]/g;

export function countVisualSubtitleChars(text: string): number {
  if (!text) return 0;
  return text.replace(ZERO_WIDTH_SUBTITLE_MARKS_RE, '').length;
}

export function computeMaxVisualCharsForFrame(
  width: number,
  height: number,
  fontSizePx: number,
  marginH: number,
  isBoxStyle: boolean
): number {
  const safeW = Math.max(320, Math.round(width || 720));
  const usableW = Math.max(180, safeW - marginH * 2 - (isBoxStyle ? 24 : 8));
  const est = Math.round(usableW / (Math.max(16, fontSizePx) * 0.325));
  const upperCap = height > width ? 42 : 56;
  return Math.max(18, Math.min(upperCap, est));
}

function splitLongPhraseByVisualLimit(phrase: string, maxVisualChars: number): string[] {
  const trimmed = phrase.trim();
  if (!trimmed || countVisualSubtitleChars(trimmed) <= maxVisualChars) {
    return trimmed ? [trimmed] : [];
  }

  // Prefer splitting near the visual midpoint at a space or Burmese clause boundary
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const totalVis = countVisualSubtitleChars(trimmed);
    const halfVis = totalVis / 2;
    let bestSplitIdx = 1;
    let bestDiff = Infinity;
    let accVis = 0;
    for (let i = 0; i < words.length - 1; i++) {
      accVis += countVisualSubtitleChars(words[i]) + (i > 0 ? 1 : 0);
      const diff = Math.abs(accVis - halfVis);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSplitIdx = i + 1;
      }
    }
    const left = words.slice(0, bestSplitIdx).join(' ').trim();
    const right = words.slice(bestSplitIdx).join(' ').trim();
    if (left && right && left !== trimmed && right !== trimmed) {
      return [
        ...splitLongPhraseByVisualLimit(left, maxVisualChars),
        ...splitLongPhraseByVisualLimit(right, maxVisualChars)
      ];
    }
  }

  // Single spaceless token: split cleanly near midpoint on a base character (never mid-combining mark)
  let mid = Math.floor(trimmed.length / 2);
  while (mid < trimmed.length - 1 && /[\u102B-\u103F\u1056-\u1060]/.test(trimmed[mid])) {
    mid++;
  }
  if (mid <= 0 || mid >= trimmed.length) return [trimmed];
  const left = trimmed.slice(0, mid).trim();
  const right = trimmed.slice(mid).trim();
  if (!left || !right) return [trimmed];
  return [
    ...splitLongPhraseByVisualLimit(left, maxVisualChars),
    ...splitLongPhraseByVisualLimit(right, maxVisualChars)
  ];
}

/**
 * Guarantees strictly monotonic, non-overlapping subtitle intervals with at least `minGapSec`
 * separation between consecutive cues so libass never stacks two captions top-and-bottom.
 */
export function enforceNonOverlappingSubtitleTimeline(
  items: SubtitleTimelineItem[],
  minGapSec = 0.03
): SubtitleTimelineItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const safeGap = Math.max(0.02, Math.min(0.15, minGapSec));

  const indexed = items
    .map((item, order) => ({ item, order }))
    .filter(
      ({ item }) =>
        Boolean(item && item.text && item.text.trim()) &&
        Number.isFinite(item.startSec) &&
        Number.isFinite(item.endSec) &&
        item.endSec > item.startSec
    )
    .sort((a, b) => a.item.startSec - b.item.startSec || a.order - b.order);

  const out: SubtitleTimelineItem[] = [];
  for (const { item } of indexed) {
    let startSec = Math.max(0, Number(item.startSec.toFixed(3)));
    let endSec = Number(item.endSec.toFixed(3));
    if (endSec <= startSec) continue;

    if (out.length > 0) {
      const prev = out[out.length - 1];
      const maxPrevEnd = Number((startSec - safeGap).toFixed(3));
      if (prev.endSec > maxPrevEnd) {
        if (maxPrevEnd >= prev.startSec + 0.12) {
          prev.endSec = maxPrevEnd;
        } else {
          // Previous cue is already near minimum length; shift current start cleanly after prev + gap
          startSec = Number((prev.endSec + safeGap).toFixed(3));
          if (endSec < startSec + 0.12) {
            endSec = Number((startSec + 0.12).toFixed(3));
          }
        }
      }
    }

    out.push({
      sentenceIndex: item.sentenceIndex,
      text: item.text.trim(),
      startSec,
      endSec
    });
  }

  return out;
}

export function splitSubtitleTimelineItems(
  items: SubtitleTimelineItem[],
  maxCharsPerCue = 74,
  options?: { maxVisualChars?: number }
): SubtitleTimelineItem[] {
  const safeMax = Math.max(20, Math.min(90, Math.round(maxCharsPerCue)));
  const maxVisual =
    typeof options?.maxVisualChars === 'number' && Number.isFinite(options.maxVisualChars)
      ? Math.max(16, Math.min(60, Math.round(options.maxVisualChars)))
      : undefined;
  const out: SubtitleTimelineItem[] = [];

  for (const item of items) {
    const cleanText = String(item.text || '')
      .replace(/\[\d+(?:\.\d+)?s?(?:\s*-\s*\d+(?:\.\d+)?s?)?\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanText || item.endSec <= item.startSec) continue;

    const visLen = countVisualSubtitleChars(cleanText);
    const fitsCharLimit = cleanText.length <= safeMax;
    const fitsVisualLimit = maxVisual === undefined || visLen <= maxVisual;

    if (fitsCharLimit && fitsVisualLimit) {
      out.push({
        sentenceIndex: item.sentenceIndex,
        text: cleanText,
        startSec: Number(item.startSec.toFixed(3)),
        endSec: Number(item.endSec.toFixed(3))
      });
      continue;
    }

    const effectiveCharMax =
      maxVisual !== undefined && visLen > maxVisual
        ? Math.min(
            safeMax,
            Math.max(20, Math.floor(maxVisual * (cleanText.length / Math.max(1, visLen)) * 0.92))
          )
        : safeMax;

    const splitCues = splitCuesIntoShortPhrases(
      [
        {
          id: `s-${item.sentenceIndex}`,
          start_ms: Math.round(item.startSec * 1000),
          end_ms: Math.round(item.endSec * 1000),
          text: cleanText
        }
      ],
      effectiveCharMax
    );

    const phrases: string[] = [];
    for (const sc of splitCues) {
      const t = sc.text.trim();
      if (!t) continue;
      if (maxVisual !== undefined && countVisualSubtitleChars(t) > maxVisual) {
        phrases.push(...splitLongPhraseByVisualLimit(t, maxVisual));
      } else {
        phrases.push(t);
      }
    }

    if (phrases.length <= 1) {
      out.push({
        sentenceIndex: item.sentenceIndex,
        text: phrases[0] || cleanText,
        startSec: Number(item.startSec.toFixed(3)),
        endSec: Number(item.endSec.toFixed(3))
      });
      continue;
    }

    // Allocate proportional timestamps strictly inside [item.startSec, item.endSec] with clean 30ms gaps
    const totalDur = Math.max(0.25, item.endSec - item.startSec);
    const interGapSec = phrases.length > 1 ? Math.min(0.03, (totalDur * 0.15) / (phrases.length - 1)) : 0;
    const activeDur = Math.max(0.15, totalDur - interGapSec * (phrases.length - 1));
    const totalWeight = Math.max(
      1,
      phrases.reduce((acc, p) => acc + Math.max(1, countVisualSubtitleChars(p)), 0)
    );

    let cursor = item.startSec;
    phrases.forEach((phraseText, idx) => {
      const isLast = idx === phrases.length - 1;
      const weight = Math.max(1, countVisualSubtitleChars(phraseText));
      const sliceDur = isLast ? Math.max(0.12, item.endSec - cursor) : (weight / totalWeight) * activeDur;
      const segEnd = isLast ? item.endSec : Math.min(item.endSec - 0.05, cursor + sliceDur);
      out.push({
        sentenceIndex: item.sentenceIndex,
        text: phraseText,
        startSec: Number(cursor.toFixed(3)),
        endSec: Number(Math.max(cursor + 0.12, segEnd).toFixed(3))
      });
      cursor = segEnd + interGapSec;
    });
  }

  return enforceNonOverlappingSubtitleTimeline(out, 0.03);
}

export function buildSubtitleTimeline(
  voiceoverTimeline: VoiceoverTimelineItem[],
  options?: { maxCharsPerCue?: number; maxVisualChars?: number }
): SubtitleTimelineItem[] {
  const rawItems: SubtitleTimelineItem[] = voiceoverTimeline
    .filter((item) => Boolean(item.text && item.text.trim()) && item.voiceEndSec > item.voiceStartSec)
    .map((item) => ({
      sentenceIndex: item.sentenceIndex,
      // Strip any accidental technical timestamps so subtitles never show timestamps
      text: item.text
        .replace(/\[\d+(?:\.\d+)?s?(?:\s*-\s*\d+(?:\.\d+)?s?)?\]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
      startSec: Number(item.voiceStartSec.toFixed(3)),
      endSec: Number(item.voiceEndSec.toFixed(3))
    }));

  if (
    (typeof options?.maxCharsPerCue === 'number' && Number.isFinite(options.maxCharsPerCue)) ||
    (typeof options?.maxVisualChars === 'number' && Number.isFinite(options.maxVisualChars))
  ) {
    return splitSubtitleTimelineItems(rawItems, options.maxCharsPerCue ?? 74, {
      maxVisualChars: options.maxVisualChars
    });
  }
  return rawItems;
}

function formatAssTime(sec: number): string {
  const totalCs = Math.max(0, Math.round(Math.max(0, sec) * 100));
  const hours = Math.floor(totalCs / 360000);
  const mins = Math.floor((totalCs % 360000) / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function formatSrtTime(sec: number): string {
  const safe = Math.max(0, sec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.min(999, Math.round((safe - Math.floor(safe)) * 1000));
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function buildSubtitleSrtText(timeline: SubtitleTimelineItem[]): string {
  return timeline
    .map(
      (item, idx) =>
        `${idx + 1}\n${formatSrtTime(item.startSec)} --> ${formatSrtTime(item.endSec)}\n${item.text}\n`
    )
    .join('\n');
}

export function buildStage11SubtitleTranslatePrompt(params: {
  sourceLanguage: string;
  subtitleLanguage: string;
  lines: Array<{ sentenceIndex: number; text: string }>;
}): string {
  return `You are a professional subtitle translator for short-form and movie recap videos.
Translate EVERY subtitle line from ${params.sourceLanguage} into natural, concise spoken ${params.subtitleLanguage} subtitles.

INPUT LINES:
${JSON.stringify(params.lines)}

RULES:
1. Return the EXACT same number of items with identical "sentenceIndex" values.
2. Keep each subtitle crisp, natural, and readable on screen (~50 to 74 chars, matching original Recap subtitle length) and faithful to the meaning.
3. No timestamps, no brackets, no markdown, no speaker prefixes.

Return STRICT JSON ONLY:
{
  "lines": [
    { "sentenceIndex": 1, "text": "Translated subtitle line" }
  ]
}`;
}

export type SubtitleBoxMeasureFn = (
  texts: string[],
  pangoPx: number,
  maxTextWidthPx: number,
  pangoFontDesc: string
) => Array<{ w: number; h: number }>;

export interface SubtitleContentRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function resolveVideoEditContentRect(
  sourceW: number,
  sourceH: number,
  editSettings:
    | {
        aspectRatio?: AspectRatioMode;
        fitMode?: FramingFitMode;
        padSize?: number;
        padX?: number;
        padY?: number;
        outputHD?: boolean;
      }
    | undefined,
  outW: number,
  outH: number
): SubtitleContentRect | undefined {
  const aspectRatio: AspectRatioMode = editSettings?.aspectRatio || 'original';
  const fitMode: FramingFitMode = editSettings?.fitMode === 'crop' ? 'crop' : 'pad';
  if (aspectRatio === 'original' || fitMode === 'crop') {
    return undefined;
  }
  const padLayout = computeAspectCanvasLayout(
    Math.max(64, Math.round(sourceW || 720)),
    Math.max(64, Math.round(sourceH || 1280)),
    aspectRatio,
    {
      fitMode: 'pad',
      padSize: editSettings?.padSize ?? 1,
      padX: editSettings?.padX ?? 0,
      padY: editSettings?.padY ?? 0,
      outputHD: Boolean(editSettings?.outputHD)
    }
  );
  if (!padLayout.needsAspectBlurPad) {
    return undefined;
  }
  const scaleX = outW / Math.max(1, padLayout.outW);
  const scaleY = outH / Math.max(1, padLayout.outH);
  const rawX = padLayout.fgX * scaleX;
  const rawY = padLayout.fgY * scaleY;
  const rawW = padLayout.fgW * scaleX;
  const rawH = padLayout.fgH * scaleY;
  const visLeft = Math.max(0, Math.round(rawX));
  const visTop = Math.max(0, Math.round(rawY));
  const visRight = Math.min(outW, Math.round(rawX + rawW));
  const visBottom = Math.min(outH, Math.round(rawY + rawH));
  const visW = visRight - visLeft;
  const visH = visBottom - visTop;
  if (visW <= 0 || visH <= 0 || visW >= outW * 0.92) {
    return undefined;
  }
  return {
    x: visLeft,
    y: visTop,
    width: Math.max(120, visW),
    height: Math.max(120, visH)
  };
}

export interface OriginalRecapSubtitleStyleOptions {
  subtitlesEnabled?: boolean;
  fontStyle?: BurmeseFontStyle;
  style?: SubtitleStyleMode;
  fontSize?: number; // 20..64
  positionY?: number; // 15..92 (% from top, clamped to 82% to match Live Preview 1:1)
  boxColor?: string; // hex e.g. '#000000', '#B91C1C'
  textColor?: string; // hex e.g. '' or '#FFFFFF'
  watermarkText?: WatermarkTextConfig;
  timedTexts?: TimedTextOverlay[];
  totalDurationSec?: number;
  measureBoxes?: SubtitleBoxMeasureFn;
  contentRect?: SubtitleContentRect;
}

/**
 * Wraps a Burmese or multilingual subtitle line into explicit ASS lines (`\N`) so `{\an5\pos(x,y)}`
 * NEVER overflows past the left or right borders of 16:9, 9:16, 1:1, or 4:5 frames.
 */
export function wrapSubtitleTextForAss(
  text: string,
  maxVisualCharsPerLine: number,
  maxLines = 3
): string[] {
  const clean = String(text || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const limit = Math.max(10, Math.floor(maxVisualCharsPerLine || 24));
  if (countVisualSubtitleChars(clean) <= limit) {
    return [clean];
  }

  const lines: string[] = [];
  let remaining = clean;

  while (remaining.length > 0 && lines.length < maxLines - 1) {
    if (countVisualSubtitleChars(remaining) <= limit) {
      lines.push(remaining);
      remaining = '';
      break;
    }

    // Balance across remaining lines so the last line isn't an orphan 2-char tail
    const remVis = countVisualSubtitleChars(remaining);
    const remLineBudget = Math.max(1, maxLines - lines.length);
    const targetVis = Math.min(limit, Math.max(10, Math.ceil(remVis / Math.min(remLineBudget, Math.ceil(remVis / limit)))));

    // Find the best space boundary near targetVis (within [60%..105%] of targetVis, never > limit)
    let visCount = 0;
    let bestSpaceIdx = -1;
    let fallbackBaseIdx = -1;
    for (let i = 0; i < remaining.length; i++) {
      const ch = remaining[i];
      const isZeroWidth = ZERO_WIDTH_SUBTITLE_MARKS_RE.test(ch);
      ZERO_WIDTH_SUBTITLE_MARKS_RE.lastIndex = 0;
      if (!isZeroWidth) visCount++;

      if (ch === ' ' && visCount <= limit && visCount >= Math.max(6, Math.floor(targetVis * 0.55))) {
        bestSpaceIdx = i;
        if (visCount >= targetVis) break;
      }
      if (!isZeroWidth && visCount <= targetVis) {
        fallbackBaseIdx = i + 1;
      }
      if (visCount > limit) break;
    }

    let splitIdx = bestSpaceIdx > 0 ? bestSpaceIdx : fallbackBaseIdx;
    if (splitIdx <= 0 || splitIdx >= remaining.length) {
      splitIdx = Math.max(1, Math.floor(remaining.length / 2));
    }
    // Never split right before a Myanmar combining mark / virama / subscript
    while (splitIdx < remaining.length - 1 && /[\u102B-\u103F\u1056-\u1060]/.test(remaining[splitIdx])) {
      splitIdx++;
    }

    const head = remaining.slice(0, splitIdx).trim();
    const tail = remaining.slice(splitIdx).trim();
    if (!head || !tail) {
      lines.push(remaining);
      remaining = '';
      break;
    }
    lines.push(head);
    remaining = tail;
  }

  if (remaining) {
    lines.push(remaining);
  }
  return lines;
}

/**
 * Clamps ASS vertical center coordinate (`\pos(x,y)` with `\an5`) so multi-line subtitle boxes
 * NEVER clip outside the top or bottom border (especially critical on shorter 16:9 720px frames).
 */
export function clampAssSubtitlePosY(
  rawPosY: number,
  boxHeight: number,
  frameHeight: number,
  minEdgeMarginPx?: number
): number {
  const safeH = Math.max(240, Math.round(frameHeight || 720));
  const safeBoxH = Math.max(20, Math.round(boxHeight || 48));
  const edgePad = Math.max(12, Math.round(minEdgeMarginPx ?? safeH * 0.025));
  const halfH = Math.ceil(safeBoxH / 2);
  const minY = Math.min(Math.round(safeH / 2), halfH + edgePad);
  const maxY = Math.max(minY, safeH - halfH - edgePad);
  return Math.max(minY, Math.min(maxY, Math.round(rawPosY)));
}

/**
 * Computes the exact vertical center pixel coordinate for ASS `{\an5\pos(x,y)}`
 * matching `CanvasVideoEditor` live preview (`top: Math.min(y, 82)%; transform: translate(-50%, -50%)`).
 * This guarantees subtitles placed over a Blur bar stay centered on the Blur bar in the rendered MP4.
 */
export function computeAlignedSubtitlePosY(
  positionY: number | undefined,
  safeH: number
): number {
  const rawPct =
    typeof positionY === 'number' && Number.isFinite(positionY)
      ? Math.max(12, Math.min(82, positionY))
      : 74;
  return Math.max(40, Math.min(safeH - 40, Math.round((rawPct / 100) * safeH)));
}

export function buildSubtitleAssText(
  timeline: SubtitleTimelineItem[],
  width: number,
  height: number,
  targetLanguage: string,
  subtitleOptions?: OriginalRecapSubtitleStyleOptions
): string {
  const safeW = Math.max(320, Math.round(width || 1280));
  const safeH = Math.max(320, Math.round(height || 720));
  const isMy = isBurmeseLanguage(targetLanguage);
  const langLower = String(targetLanguage || 'my').trim().toLowerCase();
  const langCode = isMy
    ? 'my'
    : langLower.includes('thai') || langLower === 'th'
      ? 'th'
      : langLower.includes('japanese') || langLower === 'ja'
        ? 'ja'
        : langLower.includes('korean') || langLower === 'ko'
          ? 'ko'
          : langLower.includes('chinese') || langLower === 'zh'
            ? 'zh'
            : 'en';

  const sampleCueText = (timeline || [])
    .map((item) => (item?.text || '').trim())
    .filter(Boolean)
    .slice(0, 5)
    .join(' ');
  const fontMeta = isMy && subtitleOptions?.fontStyle
    ? resolveBurmeseFontMeta(subtitleOptions.fontStyle)
    : resolveSubtitleFontMeta(
        isMy ? 'Yati_Round' : 'default',
        langCode,
        isMy ? '' : sampleCueText
      );
  const fontName = fontMeta?.assFontName || (isMy ? 'Padauk' : 'DejaVu Sans');
  const fontBold = typeof fontMeta?.assBold === 'number' ? fontMeta.assBold : -1;
  const pangoFontDesc = fontMeta?.pangoFontDesc || (isMy ? 'Padauk Bold' : 'DejaVu Sans Bold');
  const pangoAssScale = fontMeta?.pangoAssScale || 0.70;

  const rawRect = subtitleOptions?.contentRect;
  const clampedRectX = rawRect
    ? Math.max(0, Math.min(safeW - 120, Math.round(rawRect.x)))
    : 0;
  const clampedRectY = rawRect
    ? Math.max(0, Math.min(safeH - 120, Math.round(rawRect.y)))
    : 0;
  const clampedRectW = rawRect
    ? Math.max(120, Math.min(safeW - clampedRectX, Math.round(rawRect.width)))
    : safeW;
  const clampedRectH = rawRect
    ? Math.max(120, Math.min(safeH - clampedRectY, Math.round(rawRect.height)))
    : safeH;
  const hasNarrowContentBox = Boolean(rawRect && clampedRectW < safeW * 0.92);
  const effW = hasNarrowContentBox ? clampedRectW : safeW;
  const effH = hasNarrowContentBox ? clampedRectH : safeH;

  const fontSize = computeAssSubtitleFontSize(
    typeof subtitleOptions?.fontSize === 'number' && Number.isFinite(subtitleOptions.fontSize)
      ? subtitleOptions.fontSize
      : 40,
    effW,
    effH
  );

  // Default to black rounded box (`box_black` with #000000) unless explicitly set to `outline_black`
  const isBoxStyle = subtitleOptions?.style !== 'outline_black';
  const padX = hasNarrowContentBox
    ? Math.max(10, Math.round(fontSize * 0.40))
    : Math.max(16, Math.round(fontSize * 0.42));
  const padY = hasNarrowContentBox
    ? Math.max(6, Math.round(fontSize * 0.20))
    : Math.max(9, Math.round(fontSize * 0.20));

  const maxBoxRatio = effW >= effH ? 0.92 : 0.90;
  const maxBoxW = Math.max(120, Math.round(effW * maxBoxRatio));

  const marginH =
    effW >= effH
      ? Math.max(20, Math.round(effW * 0.04))
      : Math.max(24, Math.round(effW * 0.06));
  const narrowInnerMargin = hasNarrowContentBox
    ? Math.max(8, Math.round((effW - maxBoxW) / 2) + (isBoxStyle ? padX : 6))
    : marginH;
  const styleMarginL = hasNarrowContentBox ? clampedRectX + narrowInnerMargin : marginH;
  const styleMarginR = hasNarrowContentBox
    ? Math.max(8, safeW - (clampedRectX + effW) + narrowInnerMargin)
    : marginH;
  const posX = hasNarrowContentBox
    ? Math.round(clampedRectX + effW / 2)
    : Math.round(safeW / 2);
  const posY = computeAlignedSubtitlePosY(subtitleOptions?.positionY, safeH);

  const customBoxAss =
    hexToAssBgr(subtitleOptions?.boxColor || '#000000', '28') || '&H28000000';
  const customTextAss = hexToAssBgr(subtitleOptions?.textColor || '', '00');
  const primaryColour = customTextAss || (isBoxStyle ? '&H0047E0FD' : '&H00FFFFFF');
  // Use BorderStyle=1 on Default for both modes; Box mode draws a smooth rounded pill on Layer 0 (BoxBg)
  const borderStyle = 1;
  const outlineWidth = isBoxStyle
    ? Math.max(1.2, Number((fontSize * 0.04).toFixed(1)))
    : 3;
  const shadowDepth = isBoxStyle ? 0 : 1;
  const outlineColour = isBoxStyle ? '&H00000000' : '&H00121212';
  const backColour = '&H64000000';

  const scaleFactor = safeW / 540;
  const wmCfg = subtitleOptions?.watermarkText;
  const wmText = wmCfg?.enabled ? (wmCfg.text || '').trim() : '';
  const wmOpacity = Math.max(10, Math.min(100, wmCfg?.opacity ?? 75));
  const wmAlphaHex = Math.max(0, Math.min(230, Math.round((1 - wmOpacity / 100) * 255)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  const wmPrimary = `&H${wmAlphaHex}FFFFFF`;
  const wmOutline = `&H${wmAlphaHex}000000`;
  const wmSizePx = Math.max(16, Math.round((wmCfg?.sizePx || 18) * scaleFactor * 1.15));

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${safeW}`,
    `PlayResY: ${safeH}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: BoxBg,Arial,20,${customBoxAss},&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    `Style: Default,${fontName},${fontSize},${primaryColour},&H000000FF,${outlineColour},${backColour},${fontBold},0,0,0,100,100,0,0,${borderStyle},${outlineWidth},${shadowDepth},5,${styleMarginL},${styleMarginR},12,1`,
    `Style: Watermark,DejaVu Sans,${wmSizePx},${wmPrimary},&H000000FF,${wmOutline},&H64000000,-1,0,0,0,100,100,0,0,1,2,1,5,12,12,12,1`,
    `Style: TimedText,${fontName},${Math.max(18, Math.round(safeH * 0.036))},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,5,12,12,12,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events: string[] = [];

  if (subtitleOptions?.subtitlesEnabled !== false) {
    const maxTextWidthPx = hasNarrowContentBox
      ? Math.max(96, isBoxStyle ? maxBoxW - padX * 2 : maxBoxW - 12)
      : Math.max(140, safeW - marginH * 2);
    const pangoPx = Math.max(12, Math.round(fontSize * pangoAssScale));

    // Match Original Recap cue length while enforcing visual fit inside active content box & non-overlapping timestamps
    const assMaxChars = effH > effW ? 74 : 84;
    const baseMaxVisualChars = computeMaxVisualCharsForFrame(
      effW,
      effH,
      fontSize,
      narrowInnerMargin,
      isBoxStyle
    );
    const narrowPerLineChars = Math.max(
      11,
      Math.floor(maxTextWidthPx / Math.max(10, fontSize * 0.56))
    );
    const splitMaxVisualChars = hasNarrowContentBox
      ? Math.max(28, Math.min(54, narrowPerLineChars * 2 + 4))
      : baseMaxVisualChars;
    const shortAssTimeline = splitSubtitleTimelineItems(timeline, assMaxChars, {
      maxVisualChars: splitMaxVisualChars
    });

    const preparedCues: Array<{ startStr: string; endStr: string; escapedText: string; rawText: string }> = [];
    let lastEndCs = -10;
    for (const item of shortAssTimeline) {
      let startCs = Math.max(0, Math.round(item.startSec * 100));
      let endCs = Math.max(startCs + 10, Math.round(item.endSec * 100));
      if (lastEndCs >= 0 && startCs <= lastEndCs) {
        startCs = lastEndCs + 2;
        if (endCs <= startCs + 8) {
          endCs = startCs + 10;
        }
      }
      lastEndCs = endCs;
      const escapedText = item.text
        .replace(/\\/g, '\\\\')
        .replace(/\{/g, '(')
        .replace(/\}/g, ')')
        .replace(/\r?\n/g, ' ')
        .trim();
      if (!escapedText) continue;
      preparedCues.push({
        startStr: formatAssTime(startCs / 100),
        endStr: formatAssTime(endCs / 100),
        escapedText,
        rawText: item.text.replace(/\r?\n/g, ' ').replace(/[{}]/g, '').trim()
      });
    }

    // Calibrated Burmese visual character width per line so `{\an5\pos(x,y)}` NEVER spills past foreground bounds
    const maxLineVisualChars = hasNarrowContentBox
      ? narrowPerLineChars
      : Math.max(
          baseMaxVisualChars,
          Math.floor(maxTextWidthPx / Math.max(12, fontSize * 0.50))
        );
    const wrapMaxLines = hasNarrowContentBox ? 4 : 3;
    const buildWrappedCue = (c: { startStr: string; endStr: string; escapedText: string; rawText: string }, charLimit: number) => {
      const wrappedLines = wrapSubtitleTextForAss(c.rawText, charLimit, wrapMaxLines);
      const longestLineVis = wrappedLines.reduce(
        (max, ln) => Math.max(max, countVisualSubtitleChars(ln)),
        0
      );
      const assWrappedText = wrappedLines
        .map((ln) =>
          ln
            .replace(/\\/g, '\\\\')
            .replace(/\{/g, '(')
            .replace(/\}/g, ')')
            .trim()
        )
        .filter(Boolean)
        .join('\\N');
      return {
        ...c,
        wrappedLines,
        longestLineVis,
        assWrappedText: assWrappedText || c.escapedText
      };
    };
    let wrappedCues = preparedCues.map((c) => buildWrappedCue(c, maxLineVisualChars));

    let measuredBoxes: Array<{ w: number; h: number }> = [];
    const shouldMeasure = (isBoxStyle || hasNarrowContentBox) && wrappedCues.length > 0;
    if (shouldMeasure) {
      if (typeof subtitleOptions?.measureBoxes === 'function') {
        try {
          measuredBoxes = subtitleOptions.measureBoxes(
            wrappedCues.map((c) => c.wrappedLines.join('\n')),
            pangoPx,
            maxTextWidthPx,
            pangoFontDesc
          );
          // If any cue in a narrow padded frame still measures wider than maxTextWidthPx, tighten its line wrap once
          if (hasNarrowContentBox && measuredBoxes.length === wrappedCues.length) {
            const tightIndices: number[] = [];
            for (let i = 0; i < measuredBoxes.length; i++) {
              if (measuredBoxes[i].w > maxTextWidthPx && maxLineVisualChars > 11) {
                const ratio = maxTextWidthPx / Math.max(1, measuredBoxes[i].w);
                const tighterChars = Math.max(10, Math.floor(maxLineVisualChars * ratio * 0.92));
                wrappedCues[i] = buildWrappedCue(preparedCues[i], tighterChars);
                tightIndices.push(i);
              }
            }
            if (tightIndices.length > 0) {
              const remeasured = subtitleOptions.measureBoxes(
                tightIndices.map((i) => wrappedCues[i].wrappedLines.join('\n')),
                pangoPx,
                maxTextWidthPx,
                pangoFontDesc
              );
              if (remeasured.length === tightIndices.length) {
                tightIndices.forEach((cueIdx, rIdx) => {
                  measuredBoxes[cueIdx] = remeasured[rIdx];
                });
              }
            }
          }
        } catch {
          measuredBoxes = [];
        }
      }
      if (measuredBoxes.length !== wrappedCues.length) {
        measuredBoxes = wrappedCues.map((c) => {
          const lineCount = Math.max(1, c.wrappedLines.length);
          const estCharW = hasNarrowContentBox
            ? Math.max(pangoPx * 0.68, fontSize * 0.56)
            : Math.max(pangoPx * 0.62, fontSize * 0.50);
          const estW = Math.min(
            maxTextWidthPx,
            Math.max(56, Math.round(c.longestLineVis * estCharW))
          );
          const estH = Math.max(pangoPx + 6, Math.round(pangoPx * 1.42 * lineCount));
          return { w: estW, h: estH };
        });
      }
    }

    for (let idx = 0; idx < wrappedCues.length; idx++) {
      const cue = wrappedCues[idx];
      const lineCount = Math.max(1, cue.wrappedLines.length);
      const estBoxH = measuredBoxes[idx]
        ? Math.max(Math.round(fontSize * 1.12 * lineCount), measuredBoxes[idx].h + padY * 2)
        : Math.max(Math.round(fontSize * 1.18 * lineCount), Math.round(fontSize * 1.35 * lineCount));
      const safePosY = clampAssSubtitlePosY(
        posY,
        estBoxH,
        safeH,
        Math.max(14, Math.round(safeH * 0.025))
      );

      // Horizontal scale safety clamp when actual measured width or unsplit visual length exceeds maxTextWidthPx
      const actualMeasuredW =
        typeof subtitleOptions?.measureBoxes === 'function' && measuredBoxes[idx]
          ? measuredBoxes[idx].w
          : 0;
      const estOverflowPx =
        actualMeasuredW > 0
          ? actualMeasuredW
          : cue.longestLineVis > maxLineVisualChars
            ? Math.round((cue.longestLineVis / Math.max(1, maxLineVisualChars)) * maxTextWidthPx)
            : 0;
      const minFscx = hasNarrowContentBox ? 58 : 76;
      const fscxTag =
        estOverflowPx > maxTextWidthPx
          ? `\\fscx${Math.max(minFscx, Math.floor((maxTextWidthPx / estOverflowPx) * 100))}`
          : '';

      if (isBoxStyle && measuredBoxes[idx]) {
        const clampedTextW = Math.min(maxTextWidthPx, measuredBoxes[idx].w);
        const boxW = Math.min(maxBoxW, clampedTextW + padX * 2);
        const boxH = estBoxH;
        const radius = Math.min(Math.floor(boxH / 2), Math.max(10, Math.round(fontSize * 0.34)));
        const pillPath = buildAssRoundedBoxPath(boxW, boxH, radius);
        events.push(
          `Dialogue: 0,${cue.startStr},${cue.endStr},BoxBg,,0,0,0,,{\\an5\\pos(${posX},${safePosY})\\p1}${pillPath}{\\p0}`
        );
      }
      events.push(
        `Dialogue: 1,${cue.startStr},${cue.endStr},Default,,0,0,0,,{\\an5\\pos(${posX},${safePosY})\\q0${fscxTag}}${cue.assWrappedText}`
      );
    }
  }

  const maxDurSec = Math.max(
    5,
    subtitleOptions?.totalDurationSec ||
      (timeline.length > 0 ? timeline[timeline.length - 1].endSec + 1 : 60)
  );

  if (wmText.length > 0 && wmCfg) {
    const safeWmText = wmText.replace(/\r?\n/g, ' ').replace(/[{}]/g, '').trim();
    if (wmCfg.moving) {
      const segSec = 6;
      const pts = [
        { x: Math.round(safeW * 0.2), y: Math.round(safeH * 0.14) },
        { x: Math.round(safeW * 0.8), y: Math.round(safeH * 0.42) },
        { x: Math.round(safeW * 0.22), y: Math.round(safeH * 0.78) },
        { x: Math.round(safeW * 0.78), y: Math.round(safeH * 0.18) }
      ];
      let curSec = 0;
      let idx = 0;
      while (curSec < maxDurSec) {
        const nextSec = Math.min(maxDurSec, curSec + segSec);
        const p1 = pts[idx % pts.length];
        const p2 = pts[(idx + 1) % pts.length];
        events.push(
          `Dialogue: 2,${formatAssTime(curSec)},${formatAssTime(nextSec)},Watermark,,0,0,0,,{\\an5\\move(${p1.x},${p1.y},${p2.x},${p2.y})}${safeWmText}`
        );
        curSec = nextSec;
        idx++;
      }
    } else {
      const marginPx = Math.max(16, Math.round(safeW * 0.04));
      const { x, y, assAlign } = resolveBrandGridCoords(
        wmCfg.pos || 'tr',
        safeW,
        safeH,
        0,
        0,
        marginPx
      );
      events.push(
        `Dialogue: 2,0:00:00.00,${formatAssTime(maxDurSec)},Watermark,,0,0,0,,{\\an${assAlign}\\pos(${x},${y})}${safeWmText}`
      );
    }
  }

  const validTimedTexts = Array.isArray(subtitleOptions?.timedTexts)
    ? subtitleOptions.timedTexts.filter(
        (tt) => tt && tt.endSec > tt.startSec && sanitizeTimedTextForAss(tt.text).length > 0
      )
    : [];
  for (const tt of validTimedTexts) {
    const safeTt = sanitizeTimedTextForAss(tt.text);
    const tx = Math.max(20, Math.min(safeW - 20, Math.round(((tt.x ?? 50) / 100) * safeW)));
    const ty = Math.max(20, Math.min(safeH - 20, Math.round(((tt.y ?? 25) / 100) * safeH)));
    const tSize = computeAssSubtitleFontSize(tt.fontSize || 30, safeW, safeH);
    const tColorAss = hexToAssBgr(tt.color || '#FFE600', '00') || '&H0000E6FF';
    const hasBg = Boolean(tt.bgColor && tt.bgColor.trim().length > 0);
    const bgAss = hasBg ? hexToAssBgr(tt.bgColor, '28') || '&H28000000' : '&H00000000';
    const boxOverrides = hasBg ? `\\bord10\\shad0\\3c${bgAss}\\4c${bgAss}` : `\\bord3\\shad1\\3c&H00000000`;
    events.push(
      `Dialogue: 3,${formatAssTime(tt.startSec)},${formatAssTime(tt.endSec)},TimedText,,0,0,0,,{\\an5\\pos(${tx},${ty})\\fs${tSize}\\c${tColorAss}${boxOverrides}}${safeTt}`
    );
  }

  return [...header, ...events, ''].join('\n');
}

export function sanitizeOriginalRecapInputForTier(
  input: OriginalRecapInput,
  isFreeTier: boolean
): OriginalRecapInput {
  if (!isFreeTier) return input;
  const rawVoice = (input.voiceId || 'male') as VoiceGender;
  const safeVoiceId = isVoiceAllowedInMode(rawVoice, true) ? rawVoice : 'male';
  const safeTargetLength: TargetLength =
    input.targetLength === 'Short' ? 'Short' : input.targetLength === 'Original' ? 'Original' : 'Medium';
  const safeDurationSec =
    typeof input.targetDurationSec === 'number' && Number.isFinite(input.targetDurationSec)
      ? Math.max(30, Math.min(FREE_MAX_DURATION_SEC, Math.round(input.targetDurationSec)))
      : undefined;

  const cleanEdit = input.editSettings
    ? {
        ...input.editSettings,
        outputHD: false,
        zoom: false,
        subtitleFontStyle: FREE_BURMESE_FONT_ID,
        watermarkText: input.editSettings.watermarkText
          ? { ...input.editSettings.watermarkText, enabled: false, text: '' }
          : undefined,
        brandLogo: input.editSettings.brandLogo
          ? { ...input.editSettings.brandLogo, enabled: false, dataUrl: undefined }
          : undefined,
        timedBlurs: [],
        timedTexts: []
      }
    : undefined;

  return {
    ...input,
    targetLanguage: 'Burmese',
    subtitleLanguage: 'Burmese',
    targetLength: safeTargetLength,
    targetDurationSec: safeDurationSec,
    voiceId: safeVoiceId,
    watermarkImagePath: undefined,
    seriesContinuity: undefined,
    editSettings: cleanEdit
  };
}

