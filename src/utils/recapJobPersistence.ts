import type {
  AspectRatioMode,
  BlurRegion,
  BlurStyleMode,
  DeepRecapEditConfig,
  AntiCopyrightEffects,
  RecapMode,
  RecapNarrationToneId,
  ScriptStyleId,
  SubtitleOverlayConfig,
  TargetLanguageCode,
  TranslateAudioMode,
  VoiceGender
} from './recapEngine';

export const PERSISTED_DIRECTOR_JOB_KEY = 'ttak_active_pro_director_job_v1';
export const PERSISTED_JOB_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PersistedDirectorResizeJob {
  resizeJobId: string;
  aspectRatio: string;
  fitMode: 'pad' | 'crop';
  outputHD: boolean;
  startedAt: number;
}

export interface PersistedDirectorCompletedSnapshot {
  outputVideoUrl: string;
  baseOutputVideoUrl: string;
  preThumbOutputVideoUrl?: string;
  exportAspectRatio?: string;
  exportFitMode?: 'pad' | 'crop';
  exportOutputHD?: boolean;
  appliedExportKey?: string;
  appliedExportDims?: { outW: number; outH: number } | null;
  title?: string;
  masterSummary?: string;
  sentences?: Array<{ index: number; text: string }>;
  subtitleTimeline?: Array<{ index: number; startSec: number; endSec: number; text: string }>;
  activeResizeJob?: PersistedDirectorResizeJob | null;
}

export interface PersistedDirectorJobRecord {
  jobId: string;
  startedAt: number;
  status: 'running' | 'completed' | 'failed';
  fileName?: string;
  category?: string;
  targetLanguage?: string;
  subtitleLanguage?: string;
  aspectRatio?: AspectRatioMode;
  completedSnapshot?: PersistedDirectorCompletedSnapshot;
}

export interface PersistedRecapStudioJobRecord {
  jobId: string;
  startedAt: number;
  isFreeTier: boolean;
  originalFilename: string;
  videoTitle: string;
  sourceUrl?: string;
  durationSec: number;
  mode: RecapMode;
  translateAudio?: TranslateAudioMode;
  scriptStyle: ScriptStyleId;
  narrationTone: RecapNarrationToneId;
  targetLanguage: TargetLanguageCode;
  voiceGender: VoiceGender;
  aspectRatio: AspectRatioMode;
  blurRegions?: BlurRegion[];
  blurStyle?: BlurStyleMode;
  subtitleConfig?: SubtitleOverlayConfig;
  effects?: AntiCopyrightEffects;
  editConfig?: DeepRecapEditConfig;
}

function resolveBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Storage access blocked (private mode / sandbox)
  }
  return null;
}

export function buildRecapStudioJobKey(isFreeTier: boolean): string {
  return isFreeTier ? 'ttak_active_free_recap_job_v1' : 'ttak_active_pro_recap_job_v1';
}

export function savePersistedDirectorJob(
  record: PersistedDirectorJobRecord,
  storage?: StorageLike | null
): void {
  const store = resolveBrowserStorage(storage);
  if (!store || !record?.jobId) return;
  try {
    store.setItem(PERSISTED_DIRECTOR_JOB_KEY, JSON.stringify(record));
  } catch {
    // Fallback without bulky sentences/subtitles if quota is tight
    try {
      const compact: PersistedDirectorJobRecord = {
        ...record,
        completedSnapshot: record.completedSnapshot
          ? {
              ...record.completedSnapshot,
              sentences: record.completedSnapshot.sentences?.slice(0, 40),
              subtitleTimeline: record.completedSnapshot.subtitleTimeline?.slice(0, 60)
            }
          : undefined
      };
      store.setItem(PERSISTED_DIRECTOR_JOB_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export function loadPersistedDirectorJob(
  storage?: StorageLike | null,
  nowMs = Date.now()
): PersistedDirectorJobRecord | null {
  const store = resolveBrowserStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(PERSISTED_DIRECTOR_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedDirectorJobRecord>;
    if (!parsed || typeof parsed.jobId !== 'string' || !parsed.jobId.trim()) {
      store.removeItem(PERSISTED_DIRECTOR_JOB_KEY);
      return null;
    }
    const startedAt = Number(parsed.startedAt);
    if (!Number.isFinite(startedAt) || nowMs - startedAt > PERSISTED_JOB_TTL_MS || startedAt > nowMs + 60_000) {
      store.removeItem(PERSISTED_DIRECTOR_JOB_KEY);
      return null;
    }
    const status =
      parsed.status === 'completed' || parsed.status === 'failed' ? parsed.status : 'running';
    const rawSnap = parsed.completedSnapshot;
    const completedSnapshot: PersistedDirectorCompletedSnapshot | undefined =
      rawSnap && typeof rawSnap.outputVideoUrl === 'string' && rawSnap.outputVideoUrl.trim()
        ? {
            outputVideoUrl: rawSnap.outputVideoUrl.trim(),
            baseOutputVideoUrl:
              typeof rawSnap.baseOutputVideoUrl === 'string' && rawSnap.baseOutputVideoUrl.trim()
                ? rawSnap.baseOutputVideoUrl.trim()
                : rawSnap.outputVideoUrl.trim(),
            preThumbOutputVideoUrl:
              typeof rawSnap.preThumbOutputVideoUrl === 'string'
                ? rawSnap.preThumbOutputVideoUrl
                : '',
            exportAspectRatio:
              typeof rawSnap.exportAspectRatio === 'string'
                ? rawSnap.exportAspectRatio
                : 'original',
            exportFitMode: rawSnap.exportFitMode === 'crop' ? 'crop' : 'pad',
            exportOutputHD: Boolean(rawSnap.exportOutputHD),
            appliedExportKey:
              typeof rawSnap.appliedExportKey === 'string'
                ? rawSnap.appliedExportKey
                : 'original|pad|false',
            appliedExportDims:
              rawSnap.appliedExportDims &&
              Number.isFinite(rawSnap.appliedExportDims.outW) &&
              Number.isFinite(rawSnap.appliedExportDims.outH)
                ? {
                    outW: Number(rawSnap.appliedExportDims.outW),
                    outH: Number(rawSnap.appliedExportDims.outH)
                  }
                : null,
            title: typeof rawSnap.title === 'string' ? rawSnap.title : '',
            masterSummary: typeof rawSnap.masterSummary === 'string' ? rawSnap.masterSummary : '',
            sentences: Array.isArray(rawSnap.sentences)
              ? rawSnap.sentences
                  .filter((s) => s && typeof s.text === 'string')
                  .map((s, i) => ({
                    index: Number.isFinite(s.index) ? Number(s.index) : i + 1,
                    text: s.text
                  }))
              : [],
            subtitleTimeline: Array.isArray(rawSnap.subtitleTimeline)
              ? rawSnap.subtitleTimeline
                  .filter((c) => c && typeof c.text === 'string')
                  .map((c, i) => ({
                    index: Number.isFinite(c.index) ? Number(c.index) : i + 1,
                    startSec: Number(c.startSec) || 0,
                    endSec: Number(c.endSec) || 0,
                    text: c.text
                  }))
              : [],
            activeResizeJob:
              rawSnap.activeResizeJob &&
              typeof rawSnap.activeResizeJob.resizeJobId === 'string' &&
              rawSnap.activeResizeJob.resizeJobId.trim() &&
              nowMs - Number(rawSnap.activeResizeJob.startedAt || 0) < 15 * 60 * 1000
                ? {
                    resizeJobId: rawSnap.activeResizeJob.resizeJobId.trim(),
                    aspectRatio: String(rawSnap.activeResizeJob.aspectRatio || 'original'),
                    fitMode: rawSnap.activeResizeJob.fitMode === 'crop' ? 'crop' : 'pad',
                    outputHD: Boolean(rawSnap.activeResizeJob.outputHD),
                    startedAt: Number(rawSnap.activeResizeJob.startedAt) || nowMs
                  }
                : null
          }
        : undefined;
    return {
      ...parsed,
      jobId: parsed.jobId.trim(),
      startedAt,
      status,
      completedSnapshot
    };
  } catch {
    try {
      store.removeItem(PERSISTED_DIRECTOR_JOB_KEY);
    } catch {}
    return null;
  }
}

export function clearPersistedDirectorJob(storage?: StorageLike | null): void {
  const store = resolveBrowserStorage(storage);
  if (!store) return;
  try {
    store.removeItem(PERSISTED_DIRECTOR_JOB_KEY);
  } catch {}
}

export function savePersistedRecapStudioJob(
  isFreeTier: boolean,
  record: PersistedRecapStudioJobRecord,
  storage?: StorageLike | null
): void {
  const store = resolveBrowserStorage(storage);
  if (!store || !record?.jobId) return;
  try {
    store.setItem(buildRecapStudioJobKey(isFreeTier), JSON.stringify(record));
  } catch {}
}

export function loadPersistedRecapStudioJob(
  isFreeTier: boolean,
  storage?: StorageLike | null,
  nowMs = Date.now()
): PersistedRecapStudioJobRecord | null {
  const store = resolveBrowserStorage(storage);
  if (!store) return null;
  const key = buildRecapStudioJobKey(isFreeTier);
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedRecapStudioJobRecord>;
    if (!parsed || typeof parsed.jobId !== 'string' || !parsed.jobId.trim()) {
      store.removeItem(key);
      return null;
    }
    const startedAt = Number(parsed.startedAt);
    if (!Number.isFinite(startedAt) || nowMs - startedAt > PERSISTED_JOB_TTL_MS || startedAt > nowMs + 60_000) {
      store.removeItem(key);
      return null;
    }
    return {
      jobId: parsed.jobId.trim(),
      startedAt,
      isFreeTier: Boolean(parsed.isFreeTier),
      originalFilename: parsed.originalFilename || 'Video Recap.mp4',
      videoTitle: parsed.videoTitle || parsed.originalFilename || 'Video Recap',
      sourceUrl: parsed.sourceUrl,
      durationSec: Number(parsed.durationSec) || 15,
      mode: parsed.mode === 'translate' ? 'translate' : 'recap',
      translateAudio: parsed.translateAudio,
      scriptStyle: parsed.scriptStyle || 'narrator',
      narrationTone: parsed.narrationTone || 'Dramatic',
      targetLanguage: parsed.targetLanguage || 'my',
      voiceGender: parsed.voiceGender || 'male',
      aspectRatio: parsed.aspectRatio || 'original',
      blurRegions: Array.isArray(parsed.blurRegions) ? parsed.blurRegions : undefined,
      blurStyle: parsed.blurStyle,
      subtitleConfig: parsed.subtitleConfig,
      effects: parsed.effects,
      editConfig: parsed.editConfig
    };
  } catch {
    try {
      store.removeItem(key);
    } catch {}
    return null;
  }
}

export function clearPersistedRecapStudioJob(
  isFreeTier: boolean,
  storage?: StorageLike | null
): void {
  const store = resolveBrowserStorage(storage);
  if (!store) return;
  try {
    store.removeItem(buildRecapStudioJobKey(isFreeTier));
  } catch {}
}
