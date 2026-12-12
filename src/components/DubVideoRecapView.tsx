import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  MoreVertical,
  Upload,
  Film,
  AudioLines,
  Subtitles,
  Sparkles,
  Copy,
  Check,
  Lock,
  Unlock,
  Plus,
  Trash2,
  Scissors,
  Merge,
  Undo2,
  Save,
  Play,
  Pause,
  Square,
  RotateCw,
  Volume2,
  Download,
  Share2,
  Key,
  ShieldCheck,
  CheckCircle2,
  Loader2,
  Clock,
  Settings,
  RefreshCw,
  FileText,
  Eye,
  EyeOff,
  ChevronRight,
  ChevronDown,
  AlertTriangle,
  Search,
  SlidersHorizontal,
  Crown,
  Zap,
  X
} from 'lucide-react';
import {
  VOICE_OPTIONS,
  FREE_DAILY_VIDEO_LIMIT,
  FREE_MAX_DURATION_SEC,
  PRO_DUB_VIDEO_MAX_MINUTES,
  formatVoiceLineProgressLabel,
  getClientAuthHeaders,
  getMaxGeminiApiKeysForTier,
  getUserGeminiKeysPayload,
  formatDuration,
  isDurationAllowedForTier,
  isVoiceAllowedInMode,
  pickDubActiveJobOnReload,
  type UserPlanTier
} from '../utils/recapEngine';
import { DubVideoEditStudio } from './DubVideoEditStudio';
import { DubVoiceSelectorPanel } from './DubVoiceSelectorPanel';
import { SrtPromptDubStudioPage } from './SrtPromptDubStudioPage';
import { uploadVideoDirect } from '../utils/r2ClientUpload';
import { downloadVerifiedMp4File } from '../utils/mp4Download';
import { setAndroidBackgroundKeepAlive } from '../utils/androidOnDeviceBridge';
import { playUiSound } from '../utils/soundEffects';
import {
  DUB_VIDEO_RECAP_DISPLAY_NAME,
  DEFAULT_DUB_EDIT_SETTINGS,
  DEFAULT_DUB_VOICE_CONFIG,
  sanitizeDubEditSettingsForTier,
  type AssemblyAiKeyStatusPublic,
  type DubAiModelMode,
  type DubEditSettings,
  type DubExecutionMode,
  type DubGeminiModelOption,
  type DubLongVideoPartCheckpoint,
  type DubScriptSegment,
  type DubScriptStyle,
  type DubScriptValidationResult,
  type DubTranscriptSegment,
  type DubVideoRecapJobRecord,
  type DubVoiceClipRecord,
  type DubVoiceConfig,
  type GeminiPoolKeyPublic
} from '../dubVideoRecap/types';

interface PublicDubJob extends Omit<DubVideoRecapJobRecord, 'voiceClips' | 'partPlan'> {
  sourceVideoStreamUrl?: string;
  masterNarrationUrl?: string;
  outputMp4Url?: string;
  r2OutputKey?: string;
  r2OutputUrl?: string;
  storageMode?: 'r2_direct' | 'local_stream';
  outputSrtUrl?: string;
  outputVttUrl?: string;
  voiceClips: Array<DubVoiceClipRecord & { audioUrl?: string }>;
  partPlan: DubLongVideoPartCheckpoint[];
}

interface DubFeatureConfig {
  featureId: string;
  displayName: string;
  promptVersions: Record<string, string>;
  defaultGeminiModelId: string;
  geminiModels: DubGeminiModelOption[];
  assemblyAiDefaultModel: string;
  maxGeminiPoolKeys: number;
  r2Configured?: boolean;
  storageMode?: 'r2_direct' | 'local_stream';
  defaultVoiceConfig: DubVoiceConfig;
  defaultEditSettings: DubEditSettings;
  voices: Array<{
    id: string;
    label: string;
    labelMy?: string;
    gender: string;
    tier?: 'free' | 'pro';
    tone?: string;
    orbGradient?: string;
  }>;
}

interface DubVideoRecapViewProps {
  uiLang: 'my' | 'en';
  onNavigateToSettings: () => void;
  userTier?: UserPlanTier;
  isOwnerAdmin?: boolean;
  freeRemaining?: number;
  freeLimit?: number;
  onFreeUsageConsumed?: (remaining?: number) => void;
  onNavigateToWallet?: () => void;
}

type ActiveScreen =
  | 'hub'
  | 'import'
  | 'edit'
  | 'transcription'
  | 'translation'
  | 'voice'
  | 'render'
  | 'srt_prompt_studio';
type HubStepStatus = 'completed' | 'waiting' | 'running' | 'failed' | 'locked';

function formatMsShort(ms: number): string {
  const safe = Math.max(0, Math.round(ms || 0));
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function formatClockBadge(ms: number): string {
  const totalSec = Math.max(0, Math.round((ms || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatBytesHuman(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

async function copyTextReliably(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const DubVideoRecapView: React.FC<DubVideoRecapViewProps> = ({
  uiLang,
  onNavigateToSettings,
  userTier = 'pro-max',
  isOwnerAdmin = false,
  freeRemaining,
  freeLimit,
  onFreeUsageConsumed,
  onNavigateToWallet
}) => {
  const isFreeTier = !isOwnerAdmin && userTier === 'free';
  const effectiveFreeLimit = Math.max(1, freeLimit ?? FREE_DAILY_VIDEO_LIMIT);
  const effectiveFreeRemaining = Math.max(0, freeRemaining ?? effectiveFreeLimit);
  const isProSevenMinCapped = !isOwnerAdmin && userTier === 'pro';
  const maxTierGeminiKeys = isOwnerAdmin ? 10 : getMaxGeminiApiKeysForTier(userTier);
  const getSettingsGeminiPayload = useCallback(() => {
    const payload = getUserGeminiKeysPayload(maxTierGeminiKeys);
    return {
      settingsGeminiKey: payload.userGeminiApiKey || undefined,
      settingsGeminiKeys: payload.userGeminiApiKeys
    };
  }, [maxTierGeminiKeys]);
  const [config, setConfig] = useState<DubFeatureConfig | null>(null);
  const [assemblyAi, setAssemblyAi] = useState<AssemblyAiKeyStatusPublic | null>(null);
  const [geminiPool, setGeminiPool] = useState<GeminiPoolKeyPublic[]>([]);
  const [jobs, setJobs] = useState<PublicDubJob[]>([]);
  const [activeJob, setActiveJob] = useState<PublicDubJob | null>(null);

  // Instant local blob preview URLs keyed by jobId (for zero-latency video playback right after upload)
  const [localPreviewUrls, setLocalPreviewUrls] = useState<Record<string, string>>({});
  const localPreviewUrlsRef = useRef<Record<string, string>>({});
  const [r2PreviewFallbackJobIds, setR2PreviewFallbackJobIds] = useState<Record<string, boolean>>({});

  // Hub & Step sub-screen navigation
  const [activeScreen, setActiveScreen] = useState<ActiveScreen>('hub');
  const [showOverflowMenu, setShowOverflowMenu] = useState<boolean>(false);
  const [showModelPickerModal, setShowModelPickerModal] = useState<boolean>(false);
  const [modelSearchQuery, setModelSearchQuery] = useState<string>('');
  const [showPromptPreviewDrawer, setShowPromptPreviewDrawer] = useState<boolean>(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [statusBanner, setStatusBanner] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(
    null
  );

  // Transcript editor state (with Undo stack)
  const [transcriptDraft, setTranscriptDraft] = useState<DubTranscriptSegment[]>([]);
  const [transcriptUndoStack, setTranscriptUndoStack] = useState<DubTranscriptSegment[][]>([]);
  const [transcriptDirty, setTranscriptDirty] = useState<boolean>(false);

  // Script editor state
  const [scriptDraft, setScriptDraft] = useState<DubScriptSegment[]>([]);
  const [scriptDirty, setScriptDirty] = useState<boolean>(false);

  // Prompt & Manual JSON state
  const [promptPreview, setPromptPreview] = useState<string>('');
  const [promptVersionPreview, setPromptVersionPreview] = useState<string>('');
  const [copiedPromptStyle, setCopiedPromptStyle] = useState<DubScriptStyle | null>(null);
  const [manualJsonText, setManualJsonText] = useState<string>('');
  const [manualValidation, setManualValidation] = useState<DubScriptValidationResult | null>(null);

  // Gemini Key Pool drawer
  const [showKeyPoolPanel, setShowKeyPoolPanel] = useState<boolean>(false);
  const [newGeminiKey, setNewGeminiKey] = useState<string>('');
  const [newGeminiLabel, setNewGeminiLabel] = useState<string>('');
  const [showNewGeminiKey, setShowNewGeminiKey] = useState<boolean>(false);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);

  // Story notes / glossary / transcribe options
  const [storyNotesDraft, setStoryNotesDraft] = useState<string>('');
  const [glossaryDraft, setGlossaryDraft] = useState<string>('');
  const [transcribeLang, setTranscribeLang] = useState<string>('auto');
  const [speakerLabels, setSpeakerLabels] = useState<boolean>(true);

  // Voice & Edit local drafts
  const [voiceConfigDraft, setVoiceConfigDraft] = useState<DubVoiceConfig>(DEFAULT_DUB_VOICE_CONFIG);
  const [editSettingsDraft, setEditSettingsDraft] = useState<DubEditSettings>(DEFAULT_DUB_EDIT_SETTINGS);

  // Screenshot-matched Import Video & Better Auto Mode state
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null);
  const [pendingImportMeta, setPendingImportMeta] = useState<{
    durationSec: number;
    width: number;
    height: number;
  } | null>(null);
  const [projectNameInput, setProjectNameInput] = useState<string>('');
  const [betterAutoModeDraft, setBetterAutoModeDraft] = useState<boolean>(true);
  const [autoCutRecapDraft, setAutoCutRecapDraft] = useState<boolean>(false);
  const [importAutoStyle, setImportAutoStyle] = useState<DubScriptStyle>('retell');
  const [importVoiceId, setImportVoiceId] = useState<string>('female');

  // Hidden file input refs (quick import & staged import form)
  const quickImportInputRef = useRef<HTMLInputElement | null>(null);
  const stagedImportInputRef = useRef<HTMLInputElement | null>(null);

  // Download progress state
  const [mp4DownloadPct, setMp4DownloadPct] = useState<number>(0);
  const [showSavedProjectsOnImport, setShowSavedProjectsOnImport] = useState<boolean>(false);

  useEffect(() => {
    return () => {
      for (const u of Object.values(localPreviewUrlsRef.current)) {
        try {
          URL.revokeObjectURL(u);
        } catch {}
      }
    };
  }, []);

  const apiFetch = useCallback(async (url: string, init?: RequestInit) => {
    const headers: Record<string, string> = {
      ...getClientAuthHeaders(),
      ...(init?.headers as Record<string, string> | undefined)
    };
    const method = (init?.method || 'GET').toUpperCase();
    const maxAttempts = method === 'GET' ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(url, {
          ...init,
          headers,
          credentials: 'same-origin'
        });
        const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
        return { res, data };
      } catch (err) {
        if (attempt < maxAttempts) {
          await new Promise((resolve) => window.setTimeout(resolve, 650));
          continue;
        }
        const message =
          err instanceof Error && err.message && err.message !== 'Failed to fetch'
            ? err.message
            : 'Connection to server was interrupted. Please try again.';
        return {
          res: { ok: false, status: 0 } as Response,
          data: { ok: false, error: message, networkError: true }
        };
      }
    }

    return {
      res: { ok: false, status: 0 } as Response,
      data: { ok: false, error: 'Connection to server was interrupted.', networkError: true }
    };
  }, []);

  const syncDraftsFromJob = useCallback(
    (job: PublicDubJob | null, force = false) => {
      if (!job) {
        setTranscriptDraft([]);
        setScriptDraft([]);
        setPromptPreview('');
        return;
      }
      setTranscriptDraft((prev) => {
        if (!force && prev.length > 0 && transcriptDirty) return prev;
        return job.transcript?.segments ? [...job.transcript.segments] : [];
      });
      setScriptDraft((prev) => {
        if (!force && prev.length > 0 && scriptDirty) return prev;
        return job.script ? [...job.script] : [];
      });
      if (force) {
        setTranscriptDirty(false);
        setScriptDirty(false);
        setTranscriptUndoStack([]);
        setStoryNotesDraft(job.storyNotes || '');
        setGlossaryDraft(job.characterGlossary || '');
        setTranscribeLang(job.sourceLanguage || 'auto');
        const nextVoiceCfg = job.voiceConfig || DEFAULT_DUB_VOICE_CONFIG;
        setVoiceConfigDraft(
          isFreeTier && !isVoiceAllowedInMode(nextVoiceCfg.voiceId, true)
            ? { ...nextVoiceCfg, voiceId: 'female', engine: 'edge_neural' }
            : nextVoiceCfg
        );
        const savedEdit = job.editSettings || ({} as Partial<DubEditSettings>);
        const mergedEdit: DubEditSettings = {
          ...DEFAULT_DUB_EDIT_SETTINGS,
          ...savedEdit,
          blurBox: {
            ...DEFAULT_DUB_EDIT_SETTINGS.blurBox,
            ...(savedEdit.blurBox || {})
          },
          coverSubtitleBand: {
            enabled: false,
            heightPct: 14,
            bottomPct: 6,
            blurStrength: 18,
            ...(DEFAULT_DUB_EDIT_SETTINGS.coverSubtitleBand || {}),
            ...(savedEdit.coverSubtitleBand || {})
          },
          watermarkConfig: {
            enabled: false,
            text: '',
            sizePx: 22,
            opacity: 65,
            pos: 'tr',
            moving: false,
            ...(DEFAULT_DUB_EDIT_SETTINGS.watermarkConfig || {}),
            ...(savedEdit.watermarkConfig || {})
          },
          brandLogo: {
            enabled: false,
            dataUrl: '',
            sizePx: 64,
            opacity: 85,
            pos: 'tl',
            ...(DEFAULT_DUB_EDIT_SETTINGS.brandLogo || {}),
            ...(savedEdit.brandLogo || {})
          }
        };
        setEditSettingsDraft(
          isFreeTier ? sanitizeDubEditSettingsForTier(mergedEdit, true) : mergedEdit
        );
        setPromptPreview(job.lastGeneratedPrompt || '');
        setPromptVersionPreview(job.promptVersion || '');
      }
    },
    [transcriptDirty, scriptDirty, isFreeTier]
  );

  useEffect(() => {
    if (!isFreeTier) return;
    setVoiceConfigDraft((prev) =>
      isVoiceAllowedInMode(prev.voiceId, true) && prev.engine === 'edge_neural'
        ? prev
        : { ...prev, voiceId: isVoiceAllowedInMode(prev.voiceId, true) ? prev.voiceId : 'female', engine: 'edge_neural' }
    );
    setImportVoiceId((prev) => (isVoiceAllowedInMode(prev, true) ? prev : 'female'));
    setEditSettingsDraft((prev) => sanitizeDubEditSettingsForTier(prev, true));
  }, [isFreeTier]);

  const loadInitialData = useCallback(async () => {
    try {
      const [cfgRes, keysRes, jobsRes] = await Promise.all([
        apiFetch('/api/dub-video-recap/config'),
        apiFetch('/api/dub-video-recap/keys'),
        apiFetch('/api/dub-video-recap/jobs')
      ]);
      if (cfgRes.data?.ok) setConfig(cfgRes.data);
      if (keysRes.data?.ok) {
        setAssemblyAi(keysRes.data.assemblyAi);
        setGeminiPool(keysRes.data.geminiPool || []);
      }
      if (jobsRes.data?.ok && Array.isArray(jobsRes.data.jobs)) {
        setJobs(jobsRes.data.jobs);
        setActiveJob((prev) => {
          if (prev) {
            const updated = jobsRes.data.jobs.find((j: PublicDubJob) => j.jobId === prev.jobId);
            return updated || null;
          }
          // On reload / initial open, only restore if a job is actively RUNNING; otherwise stay on fresh Import card
          return pickDubActiveJobOnReload(jobsRes.data.jobs);
        });
      }
    } catch {
      // Handled gracefully by apiFetch
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  const activeJobId = activeJob?.jobId || '';
  useEffect(() => {
    if (activeJob) {
      syncDraftsFromJob(activeJob, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJobId]);

  const isJobRunning = activeJob?.status === 'RUNNING';
  useEffect(() => {
    if (!activeJobId || !isJobRunning) {
      setAndroidBackgroundKeepAlive(false);
      return;
    }
    setAndroidBackgroundKeepAlive(
      true,
      `Dub Video — RECAP LONG: ${activeJob?.currentStage || 'processing'} (${activeJob?.progress || 0}%)`
    );
    let cancelled = false;
    let inFlight = false;
    const pollNow = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const { data } = await apiFetch(`/api/dub-video-recap/jobs/${encodeURIComponent(activeJobId)}`);
        if (!cancelled && data?.ok && data.job) {
          const nextJob = data.job as PublicDubJob;
          setActiveJob(nextJob);
          setJobs((prev) => prev.map((j) => (j.jobId === nextJob.jobId ? nextJob : j)));
          if (typeof nextJob.freeRemainingAfter === 'number') {
            onFreeUsageConsumed?.(nextJob.freeRemainingAfter);
          }
          if (nextJob.status !== 'RUNNING') {
            syncDraftsFromJob(nextJob, true);
          }
        }
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => {
      void pollNow();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeJobId, isJobRunning, apiFetch, syncDraftsFromJob]);

  useEffect(() => {
    return () => {
      setAndroidBackgroundKeepAlive(false);
    };
  }, []);

  // ---- Step 1: Select Video (for Screenshot-Matched Import Form) & Create Project ----
  const handleSelectPendingVideoFile = (file: File) => {
    setPendingImportFile(file);
    setPendingImportMeta(null);
    if (!projectNameInput.trim()) {
      setProjectNameInput(stripExtension(file.name));
    }
    const probeUrl = URL.createObjectURL(file);
    const probeVideo = document.createElement('video');
    probeVideo.preload = 'metadata';
    probeVideo.onloadedmetadata = () => {
      setPendingImportMeta({
        durationSec: Number.isFinite(probeVideo.duration) ? Math.round(probeVideo.duration) : 0,
        width: probeVideo.videoWidth || 0,
        height: probeVideo.videoHeight || 0
      });
      try {
        URL.revokeObjectURL(probeUrl);
      } catch {}
    };
    probeVideo.onerror = () => {
      try {
        URL.revokeObjectURL(probeUrl);
      } catch {}
    };
    probeVideo.src = probeUrl;
  };

  const handleImportVideoFile = async (
    file: File,
    opts?: {
      projectName?: string;
      betterAutoMode?: boolean;
      autoCutRecap?: boolean;
      scriptStyle?: DubScriptStyle;
      voiceId?: string;
    }
  ) => {
    if (isFreeTier && effectiveFreeRemaining <= 0) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text:
          uiLang === 'my'
            ? `ယနေ့ Free Mode ပမာဏ (${effectiveFreeLimit}/${effectiveFreeLimit} ပုဒ်) ပြည့်သွားပါပြီ။ ဆက်သုံးရန် PAID Plan ဝယ်ယူပါ။`
            : `Daily Free Mode quota (${effectiveFreeLimit}/${effectiveFreeLimit}) reached. Upgrade for unlimited videos.`
      });
      return;
    }
    if (
      isFreeTier &&
      pendingImportMeta?.durationSec &&
      !isDurationAllowedForTier(pendingImportMeta.durationSec, userTier, isOwnerAdmin, { isDubVideo: true })
    ) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text:
          uiLang === 'my'
            ? `Free Mode တွင် ဗီဒီယို 2:30 မိနစ် (150s) အထိသာ ရပါသည် (လက်ရှိ ${formatDuration(pendingImportMeta.durationSec)})။`
            : `Free Mode supports videos up to 2:30 (${FREE_MAX_DURATION_SEC}s). Selected video is ${formatDuration(pendingImportMeta.durationSec)}.`
      });
      return;
    }

    setBusyAction('import');
    setUploadPct(5);
    setStatusBanner({ kind: 'info', text: `Uploading "${file.name}" and inspecting media...` });
    const localBlobUrl = URL.createObjectURL(file);
    const chosenStyle = opts?.scriptStyle || importAutoStyle || 'retell';
    const chosenBetterAuto =
      typeof opts?.betterAutoMode === 'boolean' ? opts.betterAutoMode : betterAutoModeDraft;
    const chosenAutoCut =
      typeof opts?.autoCutRecap === 'boolean' ? opts.autoCutRecap : autoCutRecapDraft;
    const rawVoiceId = opts?.voiceId || importVoiceId || 'female';
    const chosenVoiceId =
      isFreeTier && !isVoiceAllowedInMode(rawVoiceId, true) ? 'female' : rawVoiceId;
    const chosenName = (opts?.projectName ?? projectNameInput).trim() || undefined;

    try {
      const uploaded = await uploadVideoDirect(
        file,
        (pct, detail) => {
          setUploadPct(Math.max(5, Math.min(92, pct)));
          if (detail) {
            setStatusBanner({ kind: 'info', text: detail });
          }
        },
        'recap',
        !isFreeTier
      );
      setUploadPct(95);
      setStatusBanner({ kind: 'info', text: 'Inspecting video & creating project...' });
      const { res, data } = await apiFetch('/api/dub-video-recap/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          localUploadId: uploaded.localUploadId,
          r2ObjectKey: uploaded.r2ObjectKey,
          fileName: file.name,
          projectName: chosenName,
          betterAutoMode: chosenBetterAuto,
          autoCutRecap: chosenAutoCut,
          scriptStyle: chosenStyle,
          executionMode: 'auto',
          aiModelMode: 'auto',
          voiceId: chosenVoiceId
        })
      });
      if (!res.ok || !data.ok || !data.job) {
        URL.revokeObjectURL(localBlobUrl);
        throw new Error(data.error || 'Failed to create Dub Video — RECAP LONG project.');
      }
      playUiSound('success');
      let created = data.job as PublicDubJob;
      localPreviewUrlsRef.current[created.jobId] = localBlobUrl;
      setLocalPreviewUrls((prev) => ({ ...prev, [created.jobId]: localBlobUrl }));
      setJobs((prev) => [created, ...prev.filter((j) => j.jobId !== created.jobId)]);
      setActiveJob(created);
      syncDraftsFromJob(created, true);
      setPendingImportFile(null);
      setPendingImportMeta(null);
      setProjectNameInput('');
      setBusyAction(null);
      setUploadPct(0);
      // Open Paid Mod Video Edit Studio immediately after upload so user edits video BEFORE Auto Recap
      setActiveScreen('edit');

      // Automatically start AssemblyAI Transcription in the background while user edits video
      if (assemblyAi?.hasKey && created.inspection?.hasAudio) {
        setStatusBanner({
          kind: 'info',
          text:
            uiLang === 'my'
              ? `"${created.sourceVideoName}" တင်ပြီးပါပြီ — Video Edit ကို အရင်စိတ်ကြိုက်ပြင်ပြီး AUTO MOD နဲ့ အလိုလို Recap ထုတ်နိုင်ပါပြီ (Transcription နောက်ကွယ်မှာ အလိုလိုစတင်နေပါတယ်)`
              : `Imported "${created.sourceVideoName}" (${formatDuration(Math.round((created.inspection?.durationMs || 0) / 1000))}). Edit your video first, then launch Full Auto Recap while Transcription runs in the background.`
        });
        const trRes = await apiFetch(
          `/api/dub-video-recap/jobs/${encodeURIComponent(created.jobId)}/transcribe`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ languageCode: 'auto', speakerLabels: true })
          }
        );
        if (trRes.res.ok && trRes.data?.ok && trRes.data.job) {
          created = trRes.data.job as PublicDubJob;
          setActiveJob(created);
          setJobs((prev) => prev.map((j) => (j.jobId === created.jobId ? created : j)));
        } else if (trRes.data?.error) {
          setStatusBanner({
            kind: 'err',
            text: `Imported video, but auto-transcription failed: ${trRes.data.error}`
          });
        }
      } else if (!assemblyAi?.hasKey) {
        setStatusBanner({
          kind: 'info',
          text: `Imported "${created.sourceVideoName}". Add your AssemblyAI API Key in Settings to auto-transcribe.`
        });
      } else {
        setStatusBanner({
          kind: 'ok',
          text: `Imported & inspected "${created.sourceVideoName}".`
        });
      }
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Video import failed.'
      });
    } finally {
      setBusyAction(null);
      setUploadPct(0);
    }
  };

  // ---- AUTO MOD: 1-Click Full End-to-End Pipeline (Transcribe -> Auto Translate/Retell -> Voice -> Final Render) ----
  const handleStartFullAutoRun = async (
    overrideStyle?: DubScriptStyle,
    opts?: { navigateToHub?: boolean; saveEditsFirst?: boolean }
  ) => {
    if (!activeJob) return;
    if (isFreeTier && effectiveFreeRemaining <= 0 && !activeJob.freeUsageRecorded) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text:
          uiLang === 'my'
            ? `ယနေ့ Free Mode ပမာဏ (${effectiveFreeLimit}/${effectiveFreeLimit} ပုဒ်) ပြည့်သွားပါပြီ။`
            : `Daily Free Mode quota (${effectiveFreeLimit}/${effectiveFreeLimit}) reached.`
      });
      return;
    }
    const safeVoice =
      isFreeTier && !isVoiceAllowedInMode(voiceConfigDraft.voiceId, true)
        ? { ...voiceConfigDraft, voiceId: 'female', engine: 'edge_neural' as const }
        : voiceConfigDraft;
    const safeEdit = isFreeTier
      ? sanitizeDubEditSettingsForTier(editSettingsDraft, true)
      : editSettingsDraft;
    setBusyAction('auto-run');
    try {
      if (opts?.saveEditsFirst) {
        await patchJobSettings({ editSettings: safeEdit, voiceConfig: safeVoice }, true);
      }
      const { settingsGeminiKey, settingsGeminiKeys } = getSettingsGeminiPayload();
      const targetStyle = overrideStyle || activeJob.scriptStyle || 'retell';
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/auto-run`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scriptStyle: targetStyle,
            voiceConfig: safeVoice,
            editSettings: safeEdit,
            settingsGeminiKey,
            settingsGeminiKeys,
            languageCode: transcribeLang || activeJob.sourceLanguage || 'auto'
          })
        }
      );
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Failed to start Full Auto Recap mode.');
      }
      playUiSound('success');
      if (data.job) {
        setActiveJob(data.job);
        setJobs((prev) => prev.map((j) => (j.jobId === data.job.jobId ? data.job : j)));
        if (typeof data.job.freeRemainingAfter === 'number') {
          onFreeUsageConsumed?.(data.job.freeRemainingAfter);
        }
      }
      if (opts?.navigateToHub) {
        setActiveScreen('hub');
      }
      setStatusBanner({
        kind: 'info',
        text:
          uiLang === 'my'
            ? `⚡ AUTO MOD စတင်ပါပြီ — Transcription → Auto ${targetStyle === 'retell' ? 'Recap (Retell)' : 'Translate'} → AI Voice → Final Video Render အဆုံးထိ အလိုလိုလုပ်ပေးနေပါတယ်...`
            : `⚡ AUTO MOD started — automatically running Transcription → Auto ${targetStyle === 'retell' ? 'Recap' : 'Translate'} → AI Voice → Final Render...`
      });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to start AUTO MOD.'
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    const { data } = await apiFetch(`/api/dub-video-recap/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE'
    });
    if (data?.ok) {
      if (localPreviewUrlsRef.current[jobId]) {
        try {
          URL.revokeObjectURL(localPreviewUrlsRef.current[jobId]);
        } catch {}
        delete localPreviewUrlsRef.current[jobId];
      }
      const remaining = jobs.filter((j) => j.jobId !== jobId);
      setJobs(remaining);
      if (activeJob?.jobId === jobId) {
        setActiveJob(remaining[0] || null);
        setActiveScreen('hub');
      }
      setStatusBanner({ kind: 'info', text: 'Project deleted.' });
    }
  };

  const patchJobSettings = async (patch: Record<string, unknown>, quiet = false) => {
    if (!activeJob) return;
    const { res, data } = await apiFetch(
      `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/settings`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      }
    );
    if (res.ok && data.ok && data.job) {
      setActiveJob(data.job);
      setJobs((prev) => prev.map((j) => (j.jobId === data.job.jobId ? data.job : j)));
      if (!quiet) {
        setStatusBanner({ kind: 'ok', text: 'Settings saved.' });
      }
    } else if (!quiet) {
      setStatusBanner({ kind: 'err', text: data.error || 'Failed to update settings.' });
    }
  };

  // ---- Step 2: Audio Extract & AssemblyAI Transcription ----
  const handleExtractAudio = async () => {
    if (!activeJob) return;
    setBusyAction('extract-audio');
    setStatusBanner({ kind: 'info', text: 'Extracting 16kHz mono audio track for AssemblyAI...' });
    try {
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/extract-audio`,
        { method: 'POST' }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Audio extraction failed.');
      playUiSound('success');
      setActiveJob(data.job);
      setStatusBanner({ kind: 'ok', text: 'Audio track extracted and ready for AssemblyAI transcription.' });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Audio extraction failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartTranscription = async () => {
    if (!activeJob) return;
    setBusyAction('transcribe');
    setStatusBanner({ kind: 'info', text: 'Submitting audio to AssemblyAI (Universal-2)...' });
    try {
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/transcribe`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ languageCode: transcribeLang, speakerLabels })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to start AssemblyAI transcription.');
      setActiveJob(data.job);
      setStatusBanner({ kind: 'info', text: 'AssemblyAI transcription running in background...' });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Transcription error.' });
    } finally {
      setBusyAction(null);
    }
  };

  // ---- Transcript Editor Helpers ----
  const pushTranscriptEdit = (next: DubTranscriptSegment[]) => {
    setTranscriptUndoStack((stack) => [...stack.slice(-24), transcriptDraft]);
    setTranscriptDraft(next);
    setTranscriptDirty(true);
  };

  const handleUndoTranscript = () => {
    if (transcriptUndoStack.length === 0) return;
    const prev = transcriptUndoStack[transcriptUndoStack.length - 1];
    setTranscriptUndoStack((s) => s.slice(0, -1));
    setTranscriptDraft(prev);
    setTranscriptDirty(true);
  };

  const handleUpdateTranscriptLine = (idx: number, patch: Partial<DubTranscriptSegment>) => {
    const next = transcriptDraft.map((seg, i) => {
      if (i !== idx) return seg;
      const startMs = patch.startMs !== undefined ? Math.max(0, Math.round(patch.startMs)) : seg.startMs;
      const endMs =
        patch.endMs !== undefined
          ? Math.max(startMs + 200, Math.round(patch.endMs))
          : Math.max(startMs + 200, seg.endMs);
      return {
        ...seg,
        ...patch,
        startMs,
        endMs,
        durationMs: endMs - startMs,
        userEdited:
          patch.text !== undefined || patch.startMs !== undefined || patch.endMs !== undefined
            ? true
            : seg.userEdited
      };
    });
    pushTranscriptEdit(next);
  };

  const handleAddTranscriptLine = (afterIdx?: number) => {
    const base =
      afterIdx !== undefined ? transcriptDraft[afterIdx] : transcriptDraft[transcriptDraft.length - 1];
    const startMs = base ? base.endMs : 0;
    const endMs = startMs + 2500;
    const newLine: DubTranscriptSegment = {
      id: 0,
      startMs,
      endMs,
      durationMs: 2500,
      speaker: base?.speaker || 'A',
      text: '',
      confidence: 1,
      words: [],
      reviewed: false,
      locked: false,
      userEdited: true
    };
    const next = [...transcriptDraft];
    if (afterIdx !== undefined) {
      next.splice(afterIdx + 1, 0, newLine);
    } else {
      next.push(newLine);
    }
    pushTranscriptEdit(next.map((s, i) => ({ ...s, id: i })));
  };

  const handleDeleteTranscriptLine = (idx: number) => {
    if (transcriptDraft[idx]?.locked) return;
    const next = transcriptDraft.filter((_, i) => i !== idx).map((s, i) => ({ ...s, id: i }));
    pushTranscriptEdit(next);
  };

  const handleSplitTranscriptLine = (idx: number) => {
    const seg = transcriptDraft[idx];
    if (!seg || seg.locked) return;
    const midMs = Math.round((seg.startMs + seg.endMs) / 2);
    const words = seg.text.trim().split(/\s+/);
    const half = Math.max(1, Math.floor(words.length / 2));
    const firstText = words.slice(0, half).join(' ');
    const secondText = words.slice(half).join(' ') || seg.text;
    const first: DubTranscriptSegment = {
      ...seg,
      endMs: Math.max(seg.startMs + 200, midMs),
      durationMs: Math.max(200, midMs - seg.startMs),
      text: firstText,
      userEdited: true
    };
    const second: DubTranscriptSegment = {
      ...seg,
      startMs: first.endMs,
      endMs: Math.max(first.endMs + 200, seg.endMs),
      durationMs: Math.max(200, seg.endMs - first.endMs),
      text: secondText,
      userEdited: true
    };
    const next = [...transcriptDraft];
    next.splice(idx, 1, first, second);
    pushTranscriptEdit(next.map((s, i) => ({ ...s, id: i })));
  };

  const handleMergeTranscriptWithNext = (idx: number) => {
    if (idx >= transcriptDraft.length - 1) return;
    const a = transcriptDraft[idx];
    const b = transcriptDraft[idx + 1];
    if (a.locked || b.locked) return;
    const merged: DubTranscriptSegment = {
      ...a,
      endMs: Math.max(a.startMs + 200, b.endMs),
      durationMs: Math.max(200, b.endMs - a.startMs),
      text: `${a.text.trim()} ${b.text.trim()}`.trim(),
      words: [...(a.words || []), ...(b.words || [])],
      userEdited: true
    };
    const next = [...transcriptDraft];
    next.splice(idx, 2, merged);
    pushTranscriptEdit(next.map((s, i) => ({ ...s, id: i })));
  };

  const handleSaveTranscriptEdits = async () => {
    if (!activeJob) return;
    setBusyAction('save-transcript');
    try {
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/transcript`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            segments: transcriptDraft,
            language: activeJob.transcript?.language || transcribeLang
          })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to save transcript edits.');
      playUiSound('success');
      setActiveJob(data.job);
      setTranscriptDraft(data.job.transcript?.segments || []);
      setTranscriptDirty(false);
      setStatusBanner({ kind: 'ok', text: `Saved ${transcriptDraft.length} transcript segments.` });
    } catch (err) {
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  // ---- Gemini Key Pool Actions ----
  const handleAddGeminiKey = async () => {
    if (!newGeminiKey.trim()) return;
    setBusyAction('add-gemini-key');
    try {
      const { res, data } = await apiFetch('/api/dub-video-recap/keys/gemini', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add',
          apiKey: newGeminiKey.trim(),
          label: newGeminiLabel.trim() || undefined
        })
      });
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not add Gemini key.');
      playUiSound('success');
      setGeminiPool(data.geminiPool || []);
      setNewGeminiKey('');
      setNewGeminiLabel('');
      setStatusBanner({
        kind: 'ok',
        text: 'Added encrypted Gemini key to pool. Click Verify to check usability.'
      });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to add key.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGeminiPoolAction = async (action: 'remove' | 'set_primary', keyId: string) => {
    const { data } = await apiFetch('/api/dub-video-recap/keys/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, keyId })
    });
    if (data?.ok) {
      setGeminiPool(data.geminiPool || []);
    }
  };

  const handleVerifyGeminiKeys = async (opts: { keyId?: string; checkAll?: boolean }) => {
    setTestingKeyId(opts.checkAll ? 'ALL' : opts.keyId || null);
    try {
      const { res, data } = await apiFetch('/api/dub-video-recap/keys/gemini/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts)
      });
      if (data?.geminiPool) setGeminiPool(data.geminiPool);
      if (res.ok && data.ok) {
        const okCount = (data.results || []).filter((r: { ok: boolean }) => r.ok).length;
        setStatusBanner({
          kind: okCount > 0 ? 'ok' : 'err',
          text: `Verified ${(data.results || []).length} Gemini key(s): ${okCount} usable.`
        });
      } else {
        setStatusBanner({ kind: 'err', text: data.error || 'Gemini key check failed.' });
      }
    } finally {
      setTestingKeyId(null);
    }
  };

  // ---- Step 3: 1-Tap Prompt Copy (Manual) & Script Generation (Auto) ----
  const handleOneTapCopyManualPrompt = async (style: DubScriptStyle) => {
    if (!activeJob) return;
    setBusyAction(`copy-prompt-${style}`);
    try {
      if (
        storyNotesDraft !== (activeJob.storyNotes || '') ||
        glossaryDraft !== (activeJob.characterGlossary || '')
      ) {
        await patchJobSettings(
          { storyNotes: storyNotesDraft, characterGlossary: glossaryDraft },
          true
        );
      }
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/prompt-preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scriptStyle: style })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to build prompt.');
      const builtPrompt = String(data.prompt || '');
      setPromptPreview(builtPrompt);
      setPromptVersionPreview(data.promptVersion || '');
      if (data.job) {
        setActiveJob(data.job);
        setJobs((prev) => prev.map((j) => (j.jobId === data.job.jobId ? data.job : j)));
      }
      const copied = await copyTextReliably(builtPrompt);
      if (copied) {
        playUiSound('success');
        setCopiedPromptStyle(style);
        setTimeout(() => {
          setCopiedPromptStyle((cur) => (cur === style ? null : cur));
        }, 2500);
        setStatusBanner({
          kind: 'ok',
          text: `Copied ${style === 'retell' ? 'Retell' : 'Translate'} prompt (${data.segmentCount} lines) to clipboard! Paste the JSON result below and tap Import JSON.`
        });
      } else {
        setShowPromptPreviewDrawer(true);
        setStatusBanner({
          kind: 'info',
          text: 'Prompt ready below — select & copy it, then paste the JSON result.'
        });
      }
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Prompt build failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateAutoScript = async () => {
    if (!activeJob) return;
    setBusyAction('generate-script');
    try {
      await patchJobSettings(
        { storyNotes: storyNotesDraft, characterGlossary: glossaryDraft },
        true
      );
      const { settingsGeminiKey, settingsGeminiKeys } = getSettingsGeminiPayload();
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/script/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ settingsGeminiKey, settingsGeminiKeys })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to start Gemini script generation.');
      setActiveJob(data.job);
      if (Array.isArray(data.job.script)) {
        setScriptDraft(data.job.script);
        setScriptDirty(false);
      }
      playUiSound('success');
      setStatusBanner({
        kind: 'ok',
        text: `Generated ${data.job.script?.length || 0} Burmese script lines! Tap "Continue to Step 4 · Voice Over" to proceed.`
      });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Script generation failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleManualJsonImport = async () => {
    if (!activeJob || !manualJsonText.trim()) return;
    setBusyAction('import-manual');
    try {
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/script/import-manual`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawJson: manualJsonText, commit: true })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'JSON import failed.');
      const validation = data.validation as DubScriptValidationResult;
      setManualValidation(validation);
      if (data.job) {
        setActiveJob(data.job);
        setJobs((prev) => prev.map((j) => (j.jobId === data.job.jobId ? data.job : j)));
        setScriptDraft(data.job.script || []);
        setScriptDirty(false);
      }
      if (validation.validItems.length > 0) {
        playUiSound('success');
        setStatusBanner({
          kind: validation.ok ? 'ok' : 'info',
          text: validation.ok
            ? `Imported all ${validation.validItems.length} Burmese lines! Tap "Continue to Step 4 · Voice Over" below.`
            : `Imported ${validation.validItems.length} valid line(s) (${validation.invalidIds.length} warning/invalid, ${validation.missingIds.length} missing). You can continue to Step 4 or edit lines below.`
        });
      } else {
        playUiSound('blocked');
        setStatusBanner({
          kind: 'err',
          text: `Could not import JSON: ${validation.issues[0]?.message || 'Check JSON format below.'}`
        });
      }
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Manual JSON import failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveScriptDraft = async () => {
    if (!activeJob) return;
    setBusyAction('save-script');
    try {
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/script`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ script: scriptDraft })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to save script.');
      playUiSound('success');
      setActiveJob(data.job);
      setScriptDraft(data.job.script || []);
      setScriptDirty(false);
      setStatusBanner({ kind: 'ok', text: `Saved ${scriptDraft.length} Burmese script lines.` });
    } catch (err) {
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Save script failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleShortenSingleLine = async (segmentId: number) => {
    if (!activeJob) return;
    setBusyAction(`shorten-${segmentId}`);
    try {
      const { settingsGeminiKey, settingsGeminiKeys } = getSettingsGeminiPayload();
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/script/shorten/${segmentId}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ settingsGeminiKey, settingsGeminiKeys })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to shorten line.');
      playUiSound('success');
      setActiveJob(data.job);
      setScriptDraft(data.job.script || []);
      setScriptDirty(false);
      setStatusBanner({ kind: 'ok', text: `Shortened ID ${segmentId} with Gemini.` });
    } catch (err) {
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Shorten failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewScript = async () => {
    if (!activeJob) return;
    setBusyAction('review-script');
    try {
      const { settingsGeminiKey, settingsGeminiKeys } = getSettingsGeminiPayload();
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/script/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ settingsGeminiKey, settingsGeminiKeys })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Script review failed.');
      playUiSound('success');
      setActiveJob(data.job);
      setScriptDraft(data.job.script || []);
      setScriptDirty(false);
      setStatusBanner({
        kind: 'ok',
        text: `Script review completed (${data.validation?.validItems?.length || 0} lines).`
      });
    } catch (err) {
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Review failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  // ---- Step 4: Burmese Voice Generation & Timeline Alignment ----
  const handleGenerateVoices = async (onlySegmentIds?: number[]) => {
    if (!activeJob) return;
    if (isFreeTier && effectiveFreeRemaining <= 0 && !activeJob.freeUsageRecorded) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text:
          uiLang === 'my'
            ? `ယနေ့ Free Mode ပမာဏ (${effectiveFreeLimit}/${effectiveFreeLimit} ပုဒ်) ပြည့်သွားပါပြီ။`
            : `Daily Free Mode quota (${effectiveFreeLimit}/${effectiveFreeLimit}) reached.`
      });
      return;
    }
    const safeVoice =
      isFreeTier && !isVoiceAllowedInMode(voiceConfigDraft.voiceId, true)
        ? { ...voiceConfigDraft, voiceId: 'female', engine: 'edge_neural' as const }
        : voiceConfigDraft;
    setBusyAction('voice-generate');
    try {
      await patchJobSettings({ voiceConfig: safeVoice }, true);
      const { settingsGeminiKey, settingsGeminiKeys } = getSettingsGeminiPayload();
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/voice/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            onlySegmentIds,
            enableAutoShorten: activeJob.executionMode === 'auto',
            settingsGeminiKey,
            settingsGeminiKeys
          })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Voice generation failed to start.');
      setActiveJob(data.job);
      if (typeof data.job?.freeRemainingAfter === 'number') {
        onFreeUsageConsumed?.(data.job.freeRemainingAfter);
      }
      setStatusBanner({
        kind: 'info',
        text: onlySegmentIds
          ? `Regenerating ${onlySegmentIds.length} voice clip(s) and re-aligning master narration...`
          : 'Generating Burmese TTS clips and aligning timeline in background...'
      });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Voice generation failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  // ---- Step 5: Render ----

  const handleStartRender = async (retryFailedPartsOnly = false) => {
    if (!activeJob) return;
    if (isFreeTier && effectiveFreeRemaining <= 0 && !activeJob.freeUsageRecorded) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'err',
        text:
          uiLang === 'my'
            ? `ယနေ့ Free Mode ပမာဏ (${effectiveFreeLimit}/${effectiveFreeLimit} ပုဒ်) ပြည့်သွားပါပြီ။`
            : `Daily Free Mode quota (${effectiveFreeLimit}/${effectiveFreeLimit}) reached.`
      });
      return;
    }
    const safeEdit = isFreeTier
      ? sanitizeDubEditSettingsForTier(editSettingsDraft, true)
      : editSettingsDraft;
    setBusyAction('render');
    try {
      await patchJobSettings({ editSettings: safeEdit }, true);
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/render`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retryFailedPartsOnly })
        }
      );
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to start video render.');
      setActiveJob(data.job);
      if (typeof data.job?.freeRemainingAfter === 'number') {
        onFreeUsageConsumed?.(data.job.freeRemainingAfter);
      }
      setStatusBanner({ kind: 'info', text: 'Rendering final MP4 + SRT + VTT in background...' });
    } catch (err) {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Render failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleJobControl = async (action: 'pause' | 'cancel' | 'resume') => {
    if (!activeJob) return;
    const { data } = await apiFetch(
      `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/control`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      }
    );
    if (data?.ok && data.job) {
      setActiveJob(data.job);
      setStatusBanner({ kind: 'info', text: `Job action: ${action.toUpperCase()}.` });
    }
  };

  const handleDownloadMp4 = async () => {
    if (!activeJob?.outputMp4Url && !activeJob?.r2OutputUrl) return;
    setMp4DownloadPct(5);
    const desiredName = stripExtension(activeJob.sourceVideoName) + '_dub_recap';
    if (!isFreeTier) {
      try {
        const { res, data } = await apiFetch(
          `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/export/mp4/download-url?name=${encodeURIComponent(desiredName)}`,
          { method: 'GET', cache: 'no-store' }
        );
        if (res.ok && data?.ok && data.storage === 'r2' && typeof data.url === 'string' && /^https?:\/\//i.test(data.url)) {
          setMp4DownloadPct(100);
          playUiSound('success');
          setStatusBanner({ kind: 'ok', text: 'Cloudflare R2 MP4 download started!' });
          window.location.assign(data.url);
          setTimeout(() => setMp4DownloadPct(0), 1500);
          return;
        }
      } catch {
        // Fall back to local verified MP4 download below
      }
    }

    const fallbackUrl = activeJob.outputMp4Url || activeJob.r2OutputUrl || '';
    const ok = await downloadVerifiedMp4File({
      videoUrl: fallbackUrl,
      rawTitle: desiredName,
      fallbackFilename: 'dub_video_recap',
      onProgress: (p) => setMp4DownloadPct(p)
    });
    if (ok) {
      playUiSound('success');
      setStatusBanner({ kind: 'ok', text: 'Verified MP4 downloaded!' });
    } else {
      playUiSound('blocked');
      setStatusBanner({ kind: 'err', text: 'MP4 download verification failed.' });
    }
    setTimeout(() => setMp4DownloadPct(0), 1500);
  };

  const handleDownloadSubtitle = (kind: 'srt' | 'vtt') => {
    if (!activeJob) return;
    const url =
      kind === 'srt'
        ? activeJob.outputSrtUrl ||
          `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/export/srt`
        : activeJob.outputVttUrl ||
          `/api/dub-video-recap/jobs/${encodeURIComponent(activeJob.jobId)}/export/vtt`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stripExtension(activeJob.sourceVideoName)}.${kind}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleShareOutput = async () => {
    if (!activeJob?.outputMp4Url && !activeJob?.r2OutputUrl) return;
    const fullUrl =
      activeJob.r2OutputUrl && /^https?:\/\//i.test(activeJob.r2OutputUrl)
        ? activeJob.r2OutputUrl
        : `${window.location.origin}${activeJob.outputMp4Url}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${DUB_VIDEO_RECAP_DISPLAY_NAME} — ${activeJob.sourceVideoName}`,
          text: 'Rendered Burmese Dub Video — RECAP LONG',
          url: fullUrl
        });
        return;
      } catch {}
    }
    const copied = await copyTextReliably(fullUrl);
    if (copied) {
      setStatusBanner({ kind: 'ok', text: 'Output MP4 link copied to clipboard.' });
    } else {
      handleDownloadMp4();
    }
  };

  // ---- Derived Pipeline Step Statuses & Preview URLs ----
  const effectiveSourceVideoUrl = activeJob
    ? localPreviewUrls[activeJob.jobId] || activeJob.sourceVideoStreamUrl
    : undefined;
  const effectiveOutputMp4Url = activeJob
    ? (!r2PreviewFallbackJobIds[activeJob.jobId] && activeJob.r2OutputUrl) || activeJob.outputMp4Url
    : undefined;
  const hubVideoUrl = activeJob
    ? effectiveOutputMp4Url || effectiveSourceVideoUrl
    : undefined;

  const longTranscriptSuggestions = useMemo(() => {
    return transcriptDraft
      .map((seg, idx) => ({ seg, idx }))
      .filter(({ seg }) => seg.durationMs >= 6000 || seg.text.trim().split(/\s+/).length >= 22);
  }, [transcriptDraft]);

  const filteredGeminiModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    const list = config?.geminiModels || [];
    if (!q) return list;
    return list.filter(
      (m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)
    );
  }, [config?.geminiModels, modelSearchQuery]);

  const step1Status: HubStepStatus = activeJob ? 'completed' : 'waiting';

  const step2Status: HubStepStatus = !activeJob
    ? 'locked'
    : activeJob.currentStage === 'transcribe' && isJobRunning
      ? 'running'
      : transcriptDraft.length > 0
        ? 'completed'
        : activeJob.transcriptStatus === 'FAILED'
          ? 'failed'
          : 'waiting';

  const canEnterTranslation = Boolean(
    activeJob && (transcriptDraft.length > 0 || activeJob.directVideo?.enabled)
  );
  const step3Status: HubStepStatus = !canEnterTranslation
    ? 'locked'
    : activeJob?.currentStage === 'script' && isJobRunning
      ? 'running'
      : scriptDraft.length > 0
        ? 'completed'
        : activeJob?.scriptStatus === 'FAILED'
          ? 'failed'
          : 'waiting';

  const canEnterVoice = Boolean(activeJob && scriptDraft.length > 0);
  const step4Status: HubStepStatus = !canEnterVoice
    ? 'locked'
    : activeJob?.currentStage === 'voice' && isJobRunning
      ? 'running'
      : activeJob?.masterNarrationUrl ||
          ((activeJob?.voiceClips?.length || 0) > 0 && activeJob?.voiceStatus === 'COMPLETED')
        ? 'completed'
        : activeJob?.voiceStatus === 'FAILED'
          ? 'failed'
          : 'waiting';

  const canEnterRender = Boolean(
    activeJob &&
      (activeJob.masterNarrationUrl ||
        (activeJob.voiceClips?.length || 0) > 0 ||
        scriptDraft.length > 0)
  );
  const step5Status: HubStepStatus = !canEnterRender
    ? 'locked'
    : activeJob?.currentStage === 'render' && isJobRunning
      ? 'running'
      : activeJob?.outputMp4Url
        ? 'completed'
        : activeJob?.renderStatus === 'FAILED'
          ? 'failed'
          : 'waiting';

  const editSummaryParts = useMemo(() => {
    const parts: string[] = [];
    parts.push(editSettingsDraft.aspectRatio === 'original' ? 'Original' : editSettingsDraft.aspectRatio);
    if (editSettingsDraft.colorShift && editSettingsDraft.colorShiftPreset) {
      parts.push(editSettingsDraft.colorShiftPreset);
    }
    const blurCount =
      (editSettingsDraft.blurRegions?.length || 0) +
      (editSettingsDraft.blurEnabled && !(editSettingsDraft.blurRegions?.length) ? 1 : 0) +
      (editSettingsDraft.coverSubtitleBand?.enabled ? 1 : 0);
    if (blurCount > 0) parts.push(`${blurCount} Blur`);
    if (editSettingsDraft.watermarkConfig?.enabled || editSettingsDraft.watermarkEnabled) parts.push('Watermark');
    if (editSettingsDraft.brandLogo?.enabled && editSettingsDraft.brandLogo?.dataUrl) parts.push('Logo');
    if (editSettingsDraft.outputHD) parts.push('1080p');
    return parts;
  }, [editSettingsDraft]);

  const handleContinueFromEditToRecap = async () => {
    if (activeJob?.betterAutoMode) {
      await handleStartFullAutoRun(undefined, { navigateToHub: true, saveEditsFirst: true });
      return;
    }
    await patchJobSettings({ editSettings: editSettingsDraft }, true);
    if (transcriptDraft.length === 0) {
      setActiveScreen('transcription');
    } else if (scriptDraft.length === 0) {
      setActiveScreen('translation');
    } else if (step4Status !== 'completed') {
      setActiveScreen('voice');
    } else {
      setActiveScreen('render');
    }
  };

  const availableVoices =
    config?.voices && config.voices.length > 0
      ? config.voices
      : VOICE_OPTIONS.map((v) => ({
          id: v.id,
          label: v.nameEn,
          labelMy: v.nameMy,
          gender: v.genderLabel,
          tier: v.tier,
          tone: v.tone,
          orbGradient: v.orbGradient
        }));

  const renderStatusBadge = (status: HubStepStatus) => {
    switch (status) {
      case 'completed':
        return (
          <span className="shrink-0 rounded-lg bg-teal-500/12 px-2.5 py-1 text-[11px] font-bold text-teal-700 dark:text-teal-300">
            Completed
          </span>
        );
      case 'running':
        return (
          <span className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
            <Loader2 className="size-3 animate-spin" />
            <span>In Progress</span>
          </span>
        );
      case 'failed':
        return (
          <span className="shrink-0 rounded-lg bg-red-500/12 px-2.5 py-1 text-[11px] font-bold text-red-600 dark:text-red-400">
            Failed
          </span>
        );
      case 'locked':
        return (
          <span className="shrink-0 rounded-lg bg-stone-100 dark:bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-stone-400 dark:text-slate-500">
            Locked
          </span>
        );
      default:
        return (
          <span className="shrink-0 rounded-lg bg-stone-100 dark:bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-stone-600 dark:text-slate-300">
            Waiting
          </span>
        );
    }
  };

  const renderStepCircle = (stepNum: number, status: HubStepStatus) => {
    if (status === 'completed') {
      return (
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 via-amber-500 to-teal-500 text-slate-950 shadow-sm shadow-amber-500/20">
          <Check className="size-5 stroke-[2.7]" />
        </div>
      );
    }
    if (status === 'running') {
      return (
        <div className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-500/12 text-sm font-extrabold tabular-nums text-amber-600 dark:text-amber-400 ring-2 ring-amber-500">
          <span>{stepNum}</span>
        </div>
      );
    }
    if (status === 'locked') {
      return (
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-stone-100 dark:bg-slate-800/90 text-stone-400 dark:text-slate-500">
          <Lock className="size-4" />
        </div>
      );
    }
    if (status === 'failed') {
      return (
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-red-500/15 text-red-600 dark:text-red-400">
          <AlertTriangle className="size-4" />
        </div>
      );
    }
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-stone-200/80 dark:bg-slate-800 text-sm font-bold tabular-nums text-stone-700 dark:text-slate-200">
        {stepNum}
      </div>
    );
  };

  const openStep = (screen: ActiveScreen, locked: boolean, reason?: string) => {
    if (locked) {
      playUiSound('blocked');
      setStatusBanner({
        kind: 'info',
        text: reason || 'Complete the previous step first.'
      });
      return;
    }
    playUiSound('select');
    setActiveScreen(screen);
  };

  const renderSubScreenHeader = (title: string, rightSlot?: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 pb-1">
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={() => {
            playUiSound('tap');
            setActiveScreen('hub');
          }}
          className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          aria-label="Back to project hub"
        >
          <ArrowLeft className="size-4.5" />
        </button>
        <h2 className="truncate text-lg sm:text-xl font-extrabold tracking-tight text-stone-900 dark:text-white">
          {title}
        </h2>
      </div>
      {rightSlot && <div className="shrink-0">{rightSlot}</div>}
    </div>
  );

  const renderImportProjectCard = () => {
    const selectedImportVoiceMeta =
      VOICE_OPTIONS.find((v) => v.id === importVoiceId) || VOICE_OPTIONS[1] || VOICE_OPTIONS[0];
    const pendingExceedsFreeLimit =
      isFreeTier &&
      Boolean(pendingImportMeta?.durationSec && pendingImportMeta.durationSec > FREE_MAX_DURATION_SEC + 2);
    const pendingExceedsProSevenMin =
      isProSevenMinCapped &&
      Boolean(pendingImportMeta?.durationSec && pendingImportMeta.durationSec > PRO_DUB_VIDEO_MAX_MINUTES * 60 + 2);
    const pendingExceedsTierLimit = pendingExceedsFreeLimit || pendingExceedsProSevenMin;
    const freeQuotaExhausted = isFreeTier && effectiveFreeRemaining <= 0;

    return (
      <div className="space-y-4 max-w-xl mx-auto">
        {/* Tier Duration Limit Banner: Free (5/day · 2:30m) vs Pro (7m Max) vs Pro Max (Full Video) */}
        <div
          data-testid="dub-plan-duration-banner"
          className={`rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
            isFreeTier || isProSevenMinCapped
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {isFreeTier || isProSevenMinCapped ? (
              <Lock className="size-4 shrink-0 text-amber-500" />
            ) : (
              <Crown className="size-4 shrink-0 text-emerald-500" />
            )}
            <span className="font-semibold leading-snug">
              {isFreeTier
                ? uiLang === 'my'
                  ? `Free Mode: တစ်ရက် ${effectiveFreeLimit} ပုဒ် (${effectiveFreeRemaining} ကျန်) · 2:30 မိနစ်ထိ · Paid Tools Lock`
                  : `Free Mode: ${effectiveFreeRemaining}/${effectiveFreeLimit} left today · Max 2:30m · Paid tools locked`
                : isProSevenMinCapped
                  ? uiLang === 'my'
                    ? `Pro Plan: ${PRO_DUB_VIDEO_MAX_MINUTES} မိနစ်ထိသာ ပြုလုပ်နိုင်သည် · Video စဆုံးလုပ်ရန် Pro Max (45,000 MMK) သို့ Upgrade လုပ်ပါ`
                    : `Pro Plan: Up to ${PRO_DUB_VIDEO_MAX_MINUTES} minutes max · Upgrade to Pro Max (45,000 MMK) for Full Video`
                  : uiLang === 'my'
                    ? 'Pro Max Unlocked: Video စဆုံး (Unlimited) Dub & Auto Recap ပြုလုပ်နိုင်ပါသည်'
                    : 'Pro Max Unlocked: Full Video (Unlimited) Dub & Auto Recap'}
            </span>
          </div>
          {(isFreeTier || isProSevenMinCapped) && onNavigateToWallet && (
            <button
              type="button"
              onClick={onNavigateToWallet}
              className="shrink-0 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 px-2.5 py-1 text-[11px] font-extrabold cursor-pointer"
            >
              {isFreeTier
                ? uiLang === 'my'
                  ? 'Paid Mode ဝယ်မည်'
                  : 'Upgrade Paid'
                : uiLang === 'my'
                  ? 'Pro Max (45k)'
                  : 'Upgrade Pro Max'}
            </button>
          )}
        </div>

        {/* Dedicated Flow Switch: SRT Prompt Dub Studio (ON / OFF Toggle) */}
        <div
          data-testid="dub-open-srt-prompt-studio-card"
          className="rounded-2xl border border-teal-500/40 bg-gradient-to-r from-teal-500/[0.07] via-white to-white dark:from-teal-500/[0.10] dark:via-[#141A24] dark:to-[#111720] px-4 py-3.5 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-white">
                <FileText className="size-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-stone-900 dark:text-white truncate">
                  {uiLang === 'my'
                    ? 'SRT Prompt Dub Studio'
                    : 'SRT Prompt Dub Studio'}
                </p>
                <p className="text-[11px] text-stone-500 dark:text-slate-400 truncate">
                  {uiLang === 'my'
                    ? 'ON ဖွင့်ရင် Paid Mod Edit + Thumbnail + Prompt/SRT + Free AI Voice + R2 စာမျက်နှာသို့ ရောက်မည်'
                    : 'Toggle ON for Paid Mod Edit + Intro Thumbnail + Prompt/.SRT + Microsoft Free AI + Cloudflare R2'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono text-[10px] font-bold uppercase text-stone-500 dark:text-slate-400">
                OFF
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={false}
                aria-label="Enable SRT Prompt Dub Studio"
                data-testid="dub-srt-prompt-studio-switch"
                onClick={() => {
                  playUiSound('select');
                  setActiveScreen('srt_prompt_studio');
                }}
                className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent bg-stone-300 dark:bg-slate-700 hover:bg-teal-500/80 transition-colors cursor-pointer"
              >
                <span className="pointer-events-none block size-5.5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform" />
              </button>
            </div>
          </div>
        </div>

        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-stone-500 dark:text-slate-400">
          VIDEO
        </p>

        {/* Screenshot-Matched Dashed Video Drop / Select Zone */}
        <button
          type="button"
          disabled={busyAction === 'import'}
          onClick={() => stagedImportInputRef.current?.click()}
          data-testid="dub-import-select-video"
          className="group w-full rounded-3xl border-2 border-dashed border-amber-500/40 dark:border-amber-500/35 bg-white dark:bg-[#111720] hover:border-amber-500 hover:bg-amber-500/[0.03] px-6 py-10 text-center transition-all cursor-pointer disabled:opacity-50"
        >
          <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-gradient-to-br from-orange-500 via-amber-500 to-rose-500 text-white shadow-lg shadow-amber-500/25 group-hover:scale-105 transition-transform">
            {busyAction === 'import' ? (
              <Loader2 className="size-7 animate-spin" />
            ) : (
              <Upload className="size-7 stroke-[2.4]" />
            )}
          </div>
          <p className="mt-4 text-lg font-extrabold tracking-tight text-stone-900 dark:text-white">
            {busyAction === 'import'
              ? `Uploading ${uploadPct}%...`
              : pendingImportFile
                ? uiLang === 'my'
                  ? 'ဗီဒီယို ပြောင်းရွေးရန်'
                  : 'Change Video'
                : uiLang === 'my'
                  ? 'Select Video (ဗီဒီယိုရွေးမည်)'
                  : 'Select Video'}
          </p>
          <p className="mt-1 text-xs font-medium text-stone-500 dark:text-slate-400">
            MP4, MOV, MKV{' '}
            {isFreeTier
              ? `· Max 2:30m · ${effectiveFreeRemaining}/${effectiveFreeLimit} left today`
              : isProSevenMinCapped
                ? `· Max ${PRO_DUB_VIDEO_MAX_MINUTES}:00 (Pro Plan)`
                : '· Full Video (Pro Max)'}
          </p>
        </button>

        {/* Waiting / Ready Video Details Pill Card (Exact Screenshot Match) */}
        <div
          className={`rounded-2xl border px-4 py-3.5 flex items-center gap-3 ${
            pendingExceedsTierLimit
              ? 'border-red-500/45 bg-red-500/10'
              : 'border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720]'
          }`}
        >
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
              pendingExceedsTierLimit
                ? 'bg-red-500/20 text-red-700 dark:text-red-300'
                : pendingImportFile
                  ? 'bg-teal-500/15 text-teal-700 dark:text-teal-300'
                  : 'bg-stone-100 dark:bg-[#1B2230] text-stone-500 dark:text-slate-400'
            }`}
          >
            {pendingExceedsFreeLimit
              ? uiLang === 'my'
                ? '2:30m Lock'
                : 'Over 2:30m'
              : pendingExceedsProSevenMin
                ? uiLang === 'my'
                  ? '7m Lock'
                  : 'Over 7m'
                : pendingImportFile
                  ? uiLang === 'my'
                    ? 'အသင့်ဖြစ်ပြီ'
                    : 'Ready'
                  : 'Waiting'}
          </span>
          <div className="min-w-0 flex-1 text-xs text-stone-600 dark:text-slate-300 truncate">
            {pendingImportFile ? (
              <span className="font-mono tabular-nums">
                {pendingImportFile.name} · {formatBytesHuman(pendingImportFile.size)}
                {pendingImportMeta?.durationSec
                  ? ` · ${formatDuration(pendingImportMeta.durationSec)}`
                  : ''}
                {pendingImportMeta?.width
                  ? ` · ${pendingImportMeta.width}×${pendingImportMeta.height}`
                  : ''}
              </span>
            ) : uiLang === 'my' ? (
              'ဗီဒီယိုအချက်အလက်ကြည့်ရန် ဗီဒီယိုတစ်ပုဒ်ရွေးပါ'
            ) : (
              'Pick a video to see its details'
            )}
          </div>
        </div>

        {pendingExceedsTierLimit && (
          <div className="rounded-2xl border border-red-500/35 bg-red-500/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-red-700 dark:text-red-300">
            <div className="flex items-start gap-2">
              <AlertTriangle className="size-4 shrink-0 mt-0.5 text-red-500" />
              <p className="leading-relaxed">
                {pendingExceedsFreeLimit
                  ? uiLang === 'my'
                    ? `Free Mode တွင် ဗီဒီယို 2:30 မိနစ် (150s) အထိသာ ရပါသည် (လက်ရှိ ${formatDuration(pendingImportMeta?.durationSec || 0)})။ Paid Mode သို့ Upgrade လုပ်ပါ။`
                    : `Selected video (${formatDuration(pendingImportMeta?.durationSec || 0)}) exceeds the 2:30 (150s) Free Mode limit. Upgrade to a Paid Plan.`
                  : uiLang === 'my'
                    ? `ရွေးထားသောဗီဒီယိုသည် ${PRO_DUB_VIDEO_MAX_MINUTES} မိနစ်ကျော်နေပါသည် (${formatDuration(pendingImportMeta?.durationSec || 0)})။ Pro Plan တွင် 7 မိနစ်အထိသာ ရပြီး Video စဆုံးလုပ်ရန် Pro Max (45,000 MMK) သို့ Upgrade လုပ်ပါ။`
                    : `Selected video (${formatDuration(pendingImportMeta?.durationSec || 0)}) exceeds the ${PRO_DUB_VIDEO_MAX_MINUTES}-minute Pro Plan limit. Upgrade to Pro Max (45,000 MMK) for Full Video.`}
              </p>
            </div>
            {onNavigateToWallet && (
              <button
                type="button"
                onClick={onNavigateToWallet}
                className="shrink-0 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 px-3 py-2 text-xs font-extrabold cursor-pointer"
              >
                {pendingExceedsFreeLimit
                  ? uiLang === 'my'
                    ? 'Paid Plan ဝယ်မည်'
                    : 'Upgrade Paid'
                  : uiLang === 'my'
                    ? 'Pro Max ဝယ်မည် (45,000 MMK)'
                    : 'Upgrade to Pro Max'}
              </button>
            )}
          </div>
        )}

        {/* PROJECT NAME Input (Exact Screenshot Match) */}
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-[0.14em] text-stone-500 dark:text-slate-400">
            PROJECT NAME
          </label>
          <input
            type="text"
            value={projectNameInput}
            onChange={(e) => setProjectNameInput(e.target.value)}
            placeholder="e.g. Movie Recap — Episode 1"
            className="w-full h-12 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] px-4 text-sm text-stone-900 dark:text-white placeholder:text-stone-400 dark:placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
          />
        </div>

        {/* ⚡ AUTO MOD 👑 (Auto Recap Mode Toggle Card) */}
        <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-gradient-to-r from-amber-500/[0.06] via-white to-white dark:from-amber-500/[0.08] dark:via-[#141A24] dark:to-[#111720] p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Zap className="size-4.5 text-amber-500 fill-amber-500 shrink-0" />
              <span className="text-[15px] font-extrabold tracking-wide text-stone-900 dark:text-white">
                AUTO MOD
              </span>
              <Crown className="size-4.5 text-amber-400 fill-amber-400/20 shrink-0" />
              <span className="hidden sm:inline-block rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                {uiLang === 'my' ? 'Auto Recap + Edit' : 'Full Auto Recap'}
              </span>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={betterAutoModeDraft}
              data-testid="dub-better-auto-mode-switch"
              onClick={() => {
                playUiSound('select');
                setBetterAutoModeDraft((v) => !v);
              }}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                betterAutoModeDraft ? 'bg-amber-500' : 'bg-stone-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none block size-5.5 rounded-full bg-white shadow-sm transition-transform ${
                  betterAutoModeDraft ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {betterAutoModeDraft && (
            <div className="pt-2 border-t border-stone-200/80 dark:border-slate-800 space-y-3">
              <p className="text-[11px] text-stone-500 dark:text-slate-400 leading-relaxed">
                {uiLang === 'my'
                  ? 'ဗီဒီယိုတင်ပြီးတာနဲ့ Video Edit Studio အရင်ဖွင့်ပေးမယ် — Edit ပြင်ပြီးတာနဲ့ Auto ဘာသာပြန်/Auto Recap → AI အသံထည့် → Final Render အဆုံးထိ သူ့ဟာသူ အလိုလိုထုတ်ပေးပါမယ်။'
                  : 'Opens Video Edit Studio right after upload — once you finish editing, 1 tap runs Auto Translate/Recap → AI Voice → Final MP4 Render automatically.'}
              </p>

              {/* Auto Style Selector: Auto Recap (Retell) vs Auto Translate */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-stone-100 dark:bg-[#0B0F17] p-1">
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setImportAutoStyle('retell');
                  }}
                  className={`h-9 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    importAutoStyle === 'retell'
                      ? 'bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 shadow-xs'
                      : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  {uiLang === 'my' ? 'Auto Recap (ဇာတ်လမ်းပြန်ပြော)' : 'Auto Recap (Retell)'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setImportAutoStyle('translate');
                  }}
                  className={`h-9 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    importAutoStyle === 'translate'
                      ? 'bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 shadow-xs'
                      : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  {uiLang === 'my' ? 'Auto ဘာသာပြန် (Translate)' : 'Auto Translate'}
                </button>
              </div>

              {/* 20-Voice Free AI & Paid Pro AI Selector right inside Better Mode */}
              <DubVoiceSelectorPanel
                uiLang={uiLang}
                selectedVoiceId={selectedImportVoiceMeta.id}
                onSelectVoice={(voice) => setImportVoiceId(voice.id)}
                isFreeTier={isFreeTier}
                onUpgradeClick={onNavigateToWallet}
                compact
              />
            </div>
          )}
        </div>

        {/* ✂️ AUTO-CUT RECAP MODE (Voice-First Silence Removal & Tight Scene Sync) */}
        <div className="rounded-2xl border border-teal-500/30 bg-gradient-to-r from-teal-500/[0.06] via-white to-white dark:from-teal-500/[0.09] dark:via-[#141A24] dark:to-[#111720] p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Scissors className="size-4.5 text-teal-500 shrink-0" />
              <div className="min-w-0">
                <span className="text-[14px] font-extrabold tracking-wide text-stone-900 dark:text-white">
                  {uiLang === 'my' ? 'AUTO-CUT RECAP' : 'AUTO-CUT RECAP MODE'}
                </span>
                <span className="ml-2 inline-block rounded-md bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold text-teal-700 dark:text-teal-300">
                  {uiLang === 'my' ? 'အခန်းလွတ် Auto ဖြတ်' : 'Voice-First Sync'}
                </span>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoCutRecapDraft}
              data-testid="dub-import-autocut-switch"
              onClick={() => {
                playUiSound('select');
                setAutoCutRecapDraft((v) => !v);
              }}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                autoCutRecapDraft ? 'bg-teal-500' : 'bg-stone-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none block size-5.5 rounded-full bg-white shadow-sm transition-transform ${
                  autoCutRecapDraft ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <p className="text-[11px] text-stone-500 dark:text-slate-400 leading-relaxed">
            {uiLang === 'my'
              ? 'ဖွင့်ထားရင် စကားမပြောတဲ့ အခန်းလွတ်တွေကို အလိုလိုဖြတ်ထုတ်ပြီး မြန်မာအသံအရှည်အတိုင်း Video နဲ့ Subtitle ကို ကွက်တိချုံ့ဆက်ပေးပါမယ် (ဥပမာ 0:44 → 0:21)။'
              : 'Automatically cuts silent dead-air scenes and trims/fits each video clip 1:1 to the Burmese narration so Video, Voice, and Subtitles stay tightly locked (e.g. 0:44 → 0:21).'}
          </p>
        </div>

        {/* Create Project CTA (Exact Screenshot Match) */}
        <button
          type="button"
          disabled={!pendingImportFile || busyAction === 'import' || pendingExceedsTierLimit || freeQuotaExhausted}
          data-testid="dub-create-project-btn"
          onClick={() => {
            if (pendingExceedsTierLimit || freeQuotaExhausted) {
              playUiSound('blocked');
              if (onNavigateToWallet) onNavigateToWallet();
              return;
            }
            if (!pendingImportFile) {
              stagedImportInputRef.current?.click();
              return;
            }
            void handleImportVideoFile(pendingImportFile, {
              projectName: projectNameInput,
              betterAutoMode: betterAutoModeDraft,
              autoCutRecap: autoCutRecapDraft,
              scriptStyle: importAutoStyle,
              voiceId: importVoiceId
            });
          }}
          className={`w-full h-12 rounded-2xl text-sm font-extrabold transition-all flex items-center justify-center gap-2 ${
            pendingImportFile && busyAction !== 'import' && !pendingExceedsTierLimit && !freeQuotaExhausted
              ? 'bg-gradient-to-r from-amber-500 to-orange-500 hover:brightness-105 text-slate-950 shadow-sm cursor-pointer active:scale-[0.99]'
              : 'bg-stone-200 dark:bg-[#1A202C] text-stone-400 dark:text-slate-500 cursor-not-allowed'
          }`}
        >
          {busyAction === 'import' ? (
            <>
              <Loader2 className="size-4.5 animate-spin" />
              <span>Uploading & Inspecting ({uploadPct}%)...</span>
            </>
          ) : freeQuotaExhausted ? (
            <>
              <Lock className="size-4" />
              <span>
                {uiLang === 'my'
                  ? `ယနေ့ Free Mode (${effectiveFreeLimit}/${effectiveFreeLimit}) ပြည့်ပါပြီ`
                  : `Daily Free Limit Reached (0/${effectiveFreeLimit})`}
              </span>
            </>
          ) : pendingExceedsFreeLimit ? (
            <>
              <Lock className="size-4" />
              <span>
                {uiLang === 'my'
                  ? '2:30 မိနစ်အထက် Lock (Paid Mode လိုအပ်ပါသည်)'
                  : 'Locked (>2:30m requires Paid Plan)'}
              </span>
            </>
          ) : pendingExceedsProSevenMin ? (
            <>
              <Lock className="size-4" />
              <span>
                {uiLang === 'my'
                  ? '7 မိနစ်အထက် Lock (Pro Max လိုအပ်ပါသည်)'
                  : 'Locked (>7m requires Pro Max)'}
              </span>
            </>
          ) : (
            <span>
              {uiLang === 'my'
                ? 'Create Project (Video Edit စတင်မည်)'
                : 'Create Project'}
            </span>
          )}
        </button>

        {/* Quick Provider Links */}
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={onNavigateToSettings}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] px-3 text-xs font-semibold text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Settings className="size-3.5 text-teal-500" />
            <span>AssemblyAI: {assemblyAi?.hasKey ? 'Configured' : 'Not Set'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowKeyPoolPanel(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] px-3 text-xs font-semibold text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Key className="size-3.5 text-amber-500" />
            <span>Gemini Pool ({geminiPool.length}/{config?.maxGeminiPoolKeys || 10})</span>
          </button>
          {config?.r2Configured && (
            <span className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-500/30 bg-teal-500/10 px-3 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <Zap className="size-3.5" />
              <span>Cloudflare R2 Ready</span>
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="dub-video-recap-view"
      className="h-full overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5 select-text"
    >
      {/* Hidden file inputs for quick import and staged screenshot-matched import */}
      <input
        ref={quickImportInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        disabled={busyAction === 'import'}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImportVideoFile(file);
          e.currentTarget.value = '';
        }}
      />
      <input
        ref={stagedImportInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        disabled={busyAction === 'import'}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleSelectPendingVideoFile(file);
          e.currentTarget.value = '';
        }}
      />

      {/* Centered Model Picker Modal (Matches Screenshots 4 & 5 in TTAK Studio Theme) */}
      {showModelPickerModal && activeJob && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          onClick={() => setShowModelPickerModal(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-[#111720] p-5 shadow-2xl space-y-4 max-h-[84vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-extrabold text-stone-900 dark:text-white">
                  Select model
                </h3>
                <p className="text-xs text-stone-500 dark:text-slate-400">
                  {(config?.geminiModels?.length || 0) + 1} models available
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowModelPickerModal(false)}
                className="flex size-9 items-center justify-center rounded-xl text-stone-400 hover:bg-stone-100 dark:hover:bg-slate-800 hover:text-stone-900 dark:hover:text-white cursor-pointer"
                aria-label="Close model picker"
              >
                <X className="size-4.5" />
              </button>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-stone-400 dark:text-slate-500" />
              <input
                type="text"
                value={modelSearchQuery}
                onChange={(e) => setModelSearchQuery(e.target.value)}
                placeholder="Search models"
                className="w-full h-11 rounded-2xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] pl-10 pr-3.5 text-sm text-stone-900 dark:text-white placeholder:text-stone-400 dark:placeholder:text-slate-500"
              />
            </div>

            <div className="overflow-y-auto space-y-2.5 pr-1 flex-1">
              {/* Auto Option */}
              {(!modelSearchQuery.trim() ||
                'auto'.includes(modelSearchQuery.trim().toLowerCase())) && (
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    patchJobSettings({ aiModelMode: 'auto' }, true);
                    setShowModelPickerModal(false);
                  }}
                  className={`w-full text-left rounded-2xl border p-3.5 flex items-center gap-3.5 transition-all cursor-pointer ${
                    activeJob.aiModelMode === 'auto'
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] hover:border-amber-500/40'
                  }`}
                >
                  <div
                    className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${
                      activeJob.aiModelMode === 'auto'
                        ? 'border-amber-500 bg-amber-500 text-slate-950'
                        : 'border-stone-300 dark:border-slate-600'
                    }`}
                  >
                    {activeJob.aiModelMode === 'auto' && <Check className="size-3.5 stroke-[3]" />}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm font-bold text-stone-900 dark:text-white leading-snug">
                      Auto (အကောင်းဆုံး model ကို အလိုလို ရွေးမယ်)
                    </p>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="text-stone-500 dark:text-slate-400 font-medium">Gemini</span>
                      <span className="rounded-md bg-teal-500/15 px-1.5 py-0.5 font-bold text-teal-700 dark:text-teal-300">
                        Auto
                      </span>
                    </div>
                  </div>
                </button>
              )}

              {/* Individual Gemini Models */}
              {filteredGeminiModels.map((m) => {
                const selected =
                  activeJob.aiModelMode === 'manual' && activeJob.selectedModelId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      playUiSound('select');
                      patchJobSettings({ aiModelMode: 'manual', selectedModelId: m.id }, true);
                      setShowModelPickerModal(false);
                    }}
                    className={`w-full text-left rounded-2xl border p-3.5 flex items-center gap-3.5 transition-all cursor-pointer ${
                      selected
                        ? 'border-amber-500 bg-amber-500/10'
                        : 'border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] hover:border-amber-500/40'
                    }`}
                  >
                    <div
                      className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${
                        selected
                          ? 'border-amber-500 bg-amber-500 text-slate-950'
                          : 'border-stone-300 dark:border-slate-600'
                      }`}
                    >
                      {selected && <Check className="size-3.5 stroke-[3]" />}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-sm font-bold text-stone-900 dark:text-white truncate">
                        {m.id}
                      </p>
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="text-stone-500 dark:text-slate-400 font-medium">Gemini</span>
                        <span className="rounded-md bg-teal-500/15 px-1.5 py-0.5 font-bold text-teal-700 dark:text-teal-300">
                          Free
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-stone-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowModelPickerModal(false);
                  setShowKeyPoolPanel(true);
                }}
                className="inline-flex h-9 items-center gap-1.5 text-xs font-bold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
              >
                <Key className="size-3.5" />
                <span>Manage Gemini Key Pool ({geminiPool.length}/{config?.maxGeminiPoolKeys || 10})</span>
              </button>
              <button
                type="button"
                onClick={() => setShowModelPickerModal(false)}
                className="h-9 rounded-xl border border-stone-200 dark:border-slate-700 px-3.5 text-xs font-semibold text-stone-700 dark:text-slate-200 cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {activeScreen === 'srt_prompt_studio' ? (
        <SrtPromptDubStudioPage
          uiLang={uiLang}
          userTier={userTier}
          isOwnerAdmin={isOwnerAdmin}
          freeRemaining={effectiveFreeRemaining}
          freeLimit={effectiveFreeLimit}
          onFreeUsageConsumed={onFreeUsageConsumed}
          onBack={() => setActiveScreen(activeJob ? 'hub' : 'import')}
          onNavigateToWallet={onNavigateToWallet}
          onJobCreatedOrUpdated={(updatedJob) => {
            const asPublic = updatedJob as PublicDubJob;
            setJobs((prev) => [asPublic, ...prev.filter((j) => j.jobId !== asPublic.jobId)]);
          }}
        />
      ) : (
      <div
        className={`mx-auto space-y-4 ${
          activeScreen === 'render' || activeScreen === 'edit'
            ? 'max-w-6xl'
            : activeScreen === 'hub'
              ? 'max-w-5xl'
              : 'max-w-2xl'
        }`}
      >
        {/* Status Banner */}
        {statusBanner && (
          <div
            data-testid="dub-status-banner"
            className={`rounded-2xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-2 ${
              statusBanner.kind === 'ok'
                ? 'border-teal-500/30 bg-teal-500/10 text-teal-800 dark:text-teal-300'
                : statusBanner.kind === 'err'
                  ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
            }`}
          >
            <span>{statusBanner.text}</span>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer shrink-0 px-1"
            >
              ✕
            </button>
          </div>
        )}

        {/* Collapsible Gemini Key Pool Drawer */}
        {showKeyPoolPanel && (
          <div
            data-testid="dub-gemini-pool-panel"
            className="rounded-2xl border border-amber-500/30 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-stone-900 dark:text-white flex items-center gap-2">
                  <Key className="size-4 text-amber-500" />
                  <span>Gemini API Key Pool ({geminiPool.length}/{config?.maxGeminiPoolKeys || 10})</span>
                </h3>
                <p className="text-[11px] text-stone-500 dark:text-slate-400">
                  Encrypted Gemini keys for Dub Video — RECAP LONG. Verified only when you tap Verify or Check All.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={geminiPool.length === 0 || testingKeyId !== null}
                  onClick={() => handleVerifyGeminiKeys({ checkAll: true })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3 text-xs font-bold text-slate-950 disabled:opacity-50 cursor-pointer"
                >
                  {testingKeyId === 'ALL' ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RotateCw className="size-3.5" />
                  )}
                  <span>Check All</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowKeyPoolPanel(false)}
                  className="inline-flex h-9 items-center rounded-xl border border-stone-200 dark:border-slate-700 px-3 text-xs font-semibold text-stone-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="relative sm:col-span-2">
                <input
                  type={showNewGeminiKey ? 'text' : 'password'}
                  value={newGeminiKey}
                  onChange={(e) => setNewGeminiKey(e.target.value)}
                  placeholder="Paste Gemini API Key (AIza...)..."
                  autoComplete="off"
                  className="w-full h-10 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#161E29] pl-3 pr-9 text-xs font-mono text-stone-900 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => setShowNewGeminiKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 cursor-pointer"
                >
                  {showNewGeminiKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newGeminiLabel}
                  onChange={(e) => setNewGeminiLabel(e.target.value)}
                  placeholder="Label (optional)"
                  className="flex-1 h-10 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#161E29] px-3 text-xs text-stone-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={!newGeminiKey.trim() || busyAction === 'add-gemini-key'}
                  onClick={handleAddGeminiKey}
                  className="inline-flex h-10 items-center gap-1 rounded-xl bg-teal-600 hover:bg-teal-500 px-3.5 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="size-3.5" />
                  <span>Add</span>
                </button>
              </div>
            </div>

            {geminiPool.length === 0 ? (
              <p className="text-xs text-stone-500 dark:text-slate-400">
                No Gemini keys added to pool yet. Auto mode can also fall back to your Settings Gemini key.
              </p>
            ) : (
              <div className="space-y-2">
                {geminiPool.map((k) => (
                  <div
                    key={k.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-stone-900 dark:text-white">{k.label}</span>
                        {k.isPrimary && (
                          <span className="text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400">
                            · Primary
                          </span>
                        )}
                        <span className="font-mono text-stone-500 dark:text-slate-400">{k.maskedKey}</span>
                        <span
                          className={`text-[10px] font-bold uppercase ${
                            k.status === 'usable'
                              ? 'text-teal-600 dark:text-teal-400'
                              : k.status === 'invalid'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          · {k.status}
                        </span>
                      </div>
                      <div className="text-[10px] text-stone-500 dark:text-slate-400 mt-0.5 flex flex-wrap gap-3">
                        {k.lastCheckedAt && <span>Checked: {new Date(k.lastCheckedAt).toLocaleTimeString()}</span>}
                        {k.lastError && <span className="text-red-500">{k.lastError}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!k.isPrimary && (
                        <button
                          type="button"
                          onClick={() => handleGeminiPoolAction('set_primary', k.id)}
                          className="rounded-lg border border-stone-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold cursor-pointer hover:bg-stone-100 dark:hover:bg-slate-800"
                        >
                          Set Primary
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={testingKeyId !== null}
                        onClick={() => handleVerifyGeminiKeys({ keyId: k.id })}
                        className="rounded-lg border border-stone-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold cursor-pointer hover:bg-stone-100 dark:hover:bg-slate-800"
                      >
                        {testingKeyId === k.id ? 'Checking...' : 'Verify'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleGeminiPoolAction('remove', k.id)}
                        className="rounded-lg border border-red-500/30 px-2 py-1 text-[11px] font-semibold text-red-500 hover:bg-red-500/10 cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 0: PROJECT HUB (MATCHES SCREENSHOT 3 IN TTAK THEME)       */}
        {/* ================================================================ */}
        {activeScreen === 'hub' && (
          <div className="space-y-4">
            {/* Hub Top Header Bar */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('tap');
                    setActiveScreen('import');
                  }}
                  title="Projects & Video Import"
                  className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="size-4.5" />
                </button>
                <div className="min-w-0">
                  <h2 className="truncate text-lg sm:text-xl font-extrabold tracking-tight text-stone-900 dark:text-white">
                    {activeJob ? stripExtension(activeJob.sourceVideoName) : DUB_VIDEO_RECAP_DISPLAY_NAME}
                  </h2>
                  <p className="text-[11px] text-stone-500 dark:text-slate-400 truncate">
                    {DUB_VIDEO_RECAP_DISPLAY_NAME}
                    {activeJob ? ` · ${activeJob.status} · ${activeJob.progress}%` : ''}
                  </p>
                </div>
              </div>

              {/* Right Overflow Menu */}
              <div className="relative flex items-center gap-2 shrink-0">
                <div
                  data-testid="dub-hub-open-srt-prompt-studio"
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-teal-500/40 bg-white dark:bg-[#111720] px-2.5"
                >
                  <span className="text-[11px] font-extrabold text-teal-700 dark:text-teal-300 whitespace-nowrap">
                    SRT Studio
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={false}
                    aria-label="Enable SRT Prompt Dub Studio"
                    data-testid="dub-hub-srt-studio-switch"
                    onClick={() => {
                      playUiSound('select');
                      setActiveScreen('srt_prompt_studio');
                    }}
                    className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent bg-stone-300 dark:bg-slate-700 hover:bg-teal-500/80 transition-colors cursor-pointer"
                  >
                    <span className="pointer-events-none block size-5 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busyAction === 'import'}
                  onClick={() => quickImportInputRef.current?.click()}
                  className="hidden sm:inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 text-xs font-bold text-slate-950 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {busyAction === 'import' ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  <span>{busyAction === 'import' ? `${uploadPct}%` : 'Import Video'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playUiSound('tap');
                    setShowOverflowMenu((v) => !v);
                  }}
                  aria-label="Project Options"
                  className="flex size-10 items-center justify-center rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <MoreVertical className="size-4.5" />
                </button>

                {showOverflowMenu && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setShowOverflowMenu(false)}
                    />
                    <div className="absolute right-0 top-12 z-50 w-64 rounded-2xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-[#131922] p-2 shadow-xl space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setShowOverflowMenu(false);
                          setActiveScreen('srt_prompt_studio');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-500/10 cursor-pointer"
                      >
                        <FileText className="size-4 text-teal-500" />
                        <span>SRT Prompt Dub Studio</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowOverflowMenu(false);
                          quickImportInputRef.current?.click();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-semibold text-stone-800 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800/70 cursor-pointer"
                      >
                        <Upload className="size-4 text-amber-500" />
                        <span>Import New Video</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowOverflowMenu(false);
                          setShowKeyPoolPanel(true);
                        }}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-xs font-semibold text-stone-800 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800/70 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <Key className="size-4 text-amber-500" />
                          <span>Gemini Key Pool</span>
                        </span>
                        <span className="font-mono text-[11px] text-stone-500 dark:text-slate-400">
                          {geminiPool.length}/{config?.maxGeminiPoolKeys || 10}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowOverflowMenu(false);
                          onNavigateToSettings();
                        }}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-xs font-semibold text-stone-800 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800/70 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <Settings className="size-4 text-teal-500" />
                          <span>AssemblyAI Settings</span>
                        </span>
                        <span className="text-[10px] font-bold text-teal-600 dark:text-teal-400">
                          {assemblyAi?.hasKey ? 'Set' : 'Missing'}
                        </span>
                      </button>

                      {jobs.length > 0 && (
                        <div className="pt-1.5 mt-1 border-t border-stone-200/80 dark:border-slate-800 space-y-1">
                          <p className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-stone-400 dark:text-slate-500">
                            Saved Projects ({jobs.length})
                          </p>
                          <div className="max-h-44 overflow-y-auto space-y-0.5">
                            {jobs.slice(0, 10).map((j) => (
                              <div
                                key={j.jobId}
                                className={`flex items-center justify-between rounded-xl px-2.5 py-2 text-xs ${
                                  activeJob?.jobId === j.jobId
                                    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300 font-bold'
                                    : 'text-stone-700 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveJob(j);
                                    setShowOverflowMenu(false);
                                  }}
                                  className="truncate text-left flex-1 cursor-pointer"
                                >
                                  {stripExtension(j.sourceVideoName)}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteJob(j.jobId)}
                                  title="Delete project"
                                  className="ml-2 text-stone-400 hover:text-red-500 cursor-pointer"
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Empty State when no project exists yet (Exact Screenshot-Matched Import Video UI) */}
            {!activeJob ? (
              renderImportProjectCard()
            ) : (
              /* Active Project Hub: Responsive 1-col mobile (exact Screenshot 3) & 2-col desktop */
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Video Preview Card (Top on mobile, Left Sticky Column on desktop) */}
                <div className="lg:col-span-5 lg:sticky lg:top-4 space-y-3">
                  <div className="relative overflow-hidden rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-black aspect-video shadow-sm">
                    {hubVideoUrl ? (
                      <video
                        key={hubVideoUrl}
                        src={hubVideoUrl}
                        controls
                        playsInline
                        preload="auto"
                        onError={() => {
                          if (
                            activeJob &&
                            activeJob.r2OutputUrl &&
                            hubVideoUrl === activeJob.r2OutputUrl &&
                            !r2PreviewFallbackJobIds[activeJob.jobId]
                          ) {
                            setR2PreviewFallbackJobIds((prev) => ({ ...prev, [activeJob.jobId]: true }));
                            return;
                          }
                          if (
                            activeJob &&
                            localPreviewUrls[activeJob.jobId] &&
                            hubVideoUrl === localPreviewUrls[activeJob.jobId]
                          ) {
                            setLocalPreviewUrls((prev) => {
                              const next = { ...prev };
                              delete next[activeJob.jobId];
                              return next;
                            });
                          }
                        }}
                        className="h-full w-full object-contain bg-black"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-slate-400">
                        Video preview unavailable
                      </div>
                    )}
                    {/* Bottom-Left Duration Badge */}
                    {activeJob.inspection && (
                      <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-black/75 backdrop-blur-xs px-2.5 py-1 font-mono text-xs font-bold tabular-nums text-white">
                        {formatClockBadge(activeJob.inspection.durationMs)}
                      </div>
                    )}
                    {effectiveOutputMp4Url && (
                      <div className="pointer-events-none absolute top-3 right-3 rounded-lg bg-teal-600/90 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
                        {activeJob.r2OutputKey ? 'R2 MP4 Ready' : 'Rendered MP4'}
                      </div>
                    )}
                  </div>

                  {/* Quick Edit Studio Launch CTA */}
                  <button
                    type="button"
                    onClick={() => openStep('edit', false)}
                    data-testid="dub-hub-open-edit-studio"
                    className="w-full flex items-center justify-between gap-2 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-400 hover:brightness-105 px-4 py-3 text-xs font-extrabold text-slate-950 shadow-sm transition-all active:scale-[0.99] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <SlidersHorizontal className="size-4" />
                      <span>
                        {uiLang === 'my'
                          ? 'Video Edit Studio ဖွင့်မည် (Paid Mod Tools အစုံ)'
                          : 'Open Video Edit Studio (All Paid Mod Tools)'}
                      </span>
                    </span>
                    <ArrowRight className="size-4 shrink-0" />
                  </button>

                  {/* Live Running Progress Strip OR Contextual Retry (No duplicate AUTO MOD chooser) */}
                  {(activeJob.status === 'RUNNING' || busyAction === 'auto-run') ? (
                    <div
                      data-testid="dub-hub-live-status"
                      className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-amber-700 dark:text-amber-300">
                        <span className="flex items-center gap-2 min-w-0">
                          <Loader2 className="size-4 shrink-0 animate-spin" />
                          <span className="truncate">
                            {activeJob.currentStage === 'voice'
                              ? formatVoiceLineProgressLabel(
                                  activeJob.voiceDoneCount || 0,
                                  activeJob.voiceTotalCount || 0,
                                  uiLang
                                )
                              : uiLang === 'my'
                                ? `Auto Recap လုပ်နေသည်... (${activeJob.progress}%)`
                                : `Processing Auto Pipeline... (${activeJob.progress}%)`}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleJobControl('cancel')}
                          className="shrink-0 rounded-lg border border-red-500/35 bg-red-500/10 px-2 py-0.5 text-[11px] font-bold text-red-600 dark:text-red-400 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                      {activeJob.keyStatusSummary && (
                        <p className="text-[11px] font-mono text-stone-600 dark:text-slate-300 truncate">
                          {activeJob.keyStatusSummary}
                        </p>
                      )}
                      <div className="h-1.5 w-full rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-amber-500 to-teal-500 transition-all duration-300"
                          style={{ width: `${Math.max(8, Math.min(100, activeJob.progress || 0))}%` }}
                        />
                      </div>
                    </div>
                  ) : activeJob.betterAutoMode &&
                    !activeJob.outputMp4Url &&
                    (activeJob.status === 'FAILED' ||
                      activeJob.status === 'PAUSED' ||
                      activeJob.status === 'CANCELLED') ? (
                    <button
                      type="button"
                      onClick={() => handleStartFullAutoRun()}
                      data-testid="dub-hub-start-auto-recap"
                      className="w-full flex items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/15 px-4 py-3 text-xs font-extrabold text-amber-700 dark:text-amber-300 transition-all active:scale-[0.99] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <RefreshCw className="size-4 shrink-0 text-amber-500" />
                        <span className="truncate">
                          {uiLang === 'my'
                            ? 'ပြန်လည်စတင်မည် (Retry Auto Pipeline)'
                            : 'Retry Auto Pipeline'}
                        </span>
                      </span>
                      <ArrowRight className="size-4 shrink-0 text-amber-500" />
                    </button>
                  ) : null}

                  {/* Quick Provider Strip */}
                  <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-stone-600 dark:text-slate-300">
                      <span className="font-semibold text-stone-900 dark:text-white">AssemblyAI</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          assemblyAi?.hasKey
                            ? 'text-teal-600 dark:text-teal-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400 font-semibold'
                        }
                      >
                        {assemblyAi?.hasKey ? 'Ready' : 'Key Required'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowKeyPoolPanel((v) => !v)}
                        className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        Gemini Pool ({geminiPool.length})
                      </button>
                      <span className="text-stone-300 dark:text-slate-700">|</span>
                      <button
                        type="button"
                        onClick={onNavigateToSettings}
                        className="text-xs font-semibold text-stone-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        Settings
                      </button>
                    </div>
                  </div>
                </div>

                {/* 5 Connected Pipeline Step Cards (Matches Screenshot 3 Vertical Stepper) */}
                <div className="lg:col-span-7 flex flex-col">
                  {/* STEP 1: VIDEO IMPORT */}
                  <button
                    type="button"
                    onClick={() => openStep('import', false)}
                    className="group w-full text-left rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 px-4 py-4 transition-all cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {renderStepCircle(1, step1Status)}
                        <div className="min-w-0">
                          <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                            Video Import
                          </p>
                          {activeJob.inspection && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-stone-500 dark:text-slate-400">
                              <span>{formatClockBadge(activeJob.inspection.durationMs)}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {activeJob.inspection.width} × {activeJob.inspection.height}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{activeJob.inspection.hasAudio ? 'Audio' : 'No Audio'}</span>
                              {activeJob.partPlan && activeJob.partPlan.length > 1 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-amber-600 dark:text-amber-400 font-semibold">
                                    {activeJob.partPlan.length} parts
                                  </span>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {renderStatusBadge(step1Status)}
                        <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    </div>
                  </button>

                  {/* Connector 1 -> Edit Studio */}
                  <div className="pl-[35px] py-0.5">
                    <div
                      className={`w-0.5 h-3.5 rounded-full ${
                        step1Status === 'completed'
                          ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                          : 'bg-stone-200 dark:bg-slate-800'
                      }`}
                    />
                  </div>

                  {/* PRE-RECAP VIDEO EDIT STUDIO (UNLOCKED IMMEDIATELY AFTER UPLOAD!) */}
                  <button
                    type="button"
                    onClick={() => openStep('edit', false)}
                    data-testid="dub-hub-edit-studio-card"
                    className="group w-full text-left rounded-2xl border border-amber-500/45 bg-gradient-to-r from-amber-500/[0.06] via-white to-white dark:from-amber-500/[0.08] dark:via-[#111720] dark:to-[#111720] hover:border-amber-500 px-4 py-4 transition-all cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 ring-2 ring-amber-500/50">
                          <SlidersHorizontal className="size-4.5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                            {uiLang === 'my'
                              ? 'Video Edit Studio (Recap မလုပ်ခင် ပြင်ရန်)'
                              : 'Video Edit Studio (Paid Mod · Before Recap)'}
                          </p>
                          <p className="mt-1 text-xs text-stone-500 dark:text-slate-400 truncate">
                            {editSummaryParts.join(' · ')}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="shrink-0 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                          {uiLang === 'my' ? 'အသင့်သုံး' : 'Ready'}
                        </span>
                        <ChevronRight className="size-4 text-amber-500 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    </div>
                  </button>

                  {/* Connector Edit Studio -> 2 */}
                  <div className="pl-[35px] py-0.5">
                    <div
                      className={`w-0.5 h-3.5 rounded-full ${
                        step1Status === 'completed'
                          ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                          : 'bg-stone-200 dark:bg-slate-800'
                      }`}
                    />
                  </div>

                  {/* STEP 2: TRANSCRIPTION (Includes live In Progress bar matching Screenshot 3) */}
                  <button
                    type="button"
                    onClick={() => openStep('transcription', false)}
                    className={`group w-full text-left rounded-2xl border px-4 py-4 transition-all cursor-pointer ${
                      step2Status === 'running'
                        ? 'border-amber-500/50 bg-white dark:bg-[#111720] shadow-sm shadow-amber-500/10'
                        : 'border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {renderStepCircle(2, step2Status)}
                        <div className="min-w-0">
                          <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                            Transcription
                          </p>
                          {step2Status !== 'running' && (
                            <p className="mt-0.5 text-xs text-stone-500 dark:text-slate-400">
                              {transcriptDraft.length > 0
                                ? `${transcriptDraft.length} lines · AssemblyAI`
                                : step2Status === 'failed'
                                  ? activeJob.errorMessage || 'Tap to retry transcription'
                                  : 'Tap to transcribe with AssemblyAI'}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {renderStatusBadge(step2Status)}
                        <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                    </div>

                    {/* Live Horizontal Progress Bar on Hub Card when Auto-Transcribing (Matches Screenshot 3) */}
                    {step2Status === 'running' && (
                      <div className="mt-3.5 space-y-2">
                        <div className="h-1.5 w-full rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-amber-500 to-teal-500 transition-all duration-500"
                            style={{
                              width: `${Math.max(12, Math.min(96, ((activeJob.progress - 10) / 40) * 100))}%`
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs text-stone-500 dark:text-slate-400">
                          <span>{activeJob.keyStatusSummary || 'Transcribing'}</span>
                          <span className="font-mono tabular-nums">{activeJob.progress}%</span>
                        </div>
                      </div>
                    )}
                  </button>

                  {/* Connector 2 -> 3 */}
                  <div className="pl-[35px] py-0.5">
                    <div
                      className={`w-0.5 h-3.5 rounded-full ${
                        step2Status === 'completed'
                          ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                          : 'bg-stone-200 dark:bg-slate-800'
                      }`}
                    />
                  </div>

                  {/* STEP 3: TRANSLATION */}
                  <button
                    type="button"
                    onClick={() =>
                      openStep(
                        'translation',
                        step3Status === 'locked',
                        'Wait for Step 2 (Transcription) to complete first.'
                      )
                    }
                    className={`group w-full text-left rounded-2xl border px-4 py-4 transition-all ${
                      step3Status === 'locked'
                        ? 'border-stone-200/60 dark:border-slate-800/60 bg-white/70 dark:bg-[#111720]/70 opacity-80 cursor-not-allowed'
                        : 'border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {renderStepCircle(3, step3Status)}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                              Translation
                            </p>
                            {scriptDraft.length > 0 && (
                              <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                                · {scriptDraft.length} lines
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {renderStatusBadge(step3Status)}
                        {step3Status !== 'locked' && (
                          <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                        )}
                      </div>
                    </div>
                  </button>

                  {/* Connector 3 -> 4 */}
                  <div className="pl-[35px] py-0.5">
                    <div
                      className={`w-0.5 h-3.5 rounded-full ${
                        step3Status === 'completed'
                          ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                          : 'bg-stone-200 dark:bg-slate-800'
                      }`}
                    />
                  </div>

                  {/* STEP 4: VOICE OVER */}
                  <button
                    type="button"
                    onClick={() =>
                      openStep(
                        'voice',
                        step4Status === 'locked',
                        'Complete Step 3 (Translation) to unlock Voice Over.'
                      )
                    }
                    className={`group w-full text-left rounded-2xl border px-4 py-4 transition-all ${
                      step4Status === 'locked'
                        ? 'border-stone-200/60 dark:border-slate-800/60 bg-white/70 dark:bg-[#111720]/70 opacity-80 cursor-not-allowed'
                        : 'border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {renderStepCircle(4, step4Status)}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                              Voice Over
                            </p>
                            <span className="rounded-md bg-amber-500/12 px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                              {step4Status === 'running'
                                ? formatVoiceLineProgressLabel(
                                    activeJob.voiceDoneCount || 0,
                                    activeJob.voiceTotalCount || 0,
                                    uiLang
                                  )
                                : (activeJob.voiceClips?.length || 0) > 0
                                  ? `${activeJob.voiceClips.length} clips`
                                  : `${availableVoices.length} voices`}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {renderStatusBadge(step4Status)}
                        {step4Status !== 'locked' && (
                          <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                        )}
                      </div>
                    </div>
                  </button>

                  {/* Connector 4 -> 5 */}
                  <div className="pl-[35px] py-0.5">
                    <div
                      className={`w-0.5 h-3.5 rounded-full ${
                        step4Status === 'completed'
                          ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                          : 'bg-stone-200 dark:bg-slate-800'
                      }`}
                    />
                  </div>

                  {/* STEP 5: RENDER */}
                  <button
                    type="button"
                    onClick={() =>
                      openStep(
                        'render',
                        step5Status === 'locked',
                        'Complete Step 3 & Step 4 before rendering.'
                      )
                    }
                    className={`group w-full text-left rounded-2xl border px-4 py-4 transition-all ${
                      step5Status === 'locked'
                        ? 'border-stone-200/60 dark:border-slate-800/60 bg-white/70 dark:bg-[#111720]/70 opacity-80 cursor-not-allowed'
                        : 'border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        {renderStepCircle(5, step5Status)}
                        <div className="min-w-0">
                          <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                            Render
                          </p>
                          {activeJob.outputMp4Url && (
                            <p className="mt-0.5 text-xs text-teal-600 dark:text-teal-400 font-semibold">
                              MP4 · SRT · VTT ready to download & share
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {renderStatusBadge(step5Status)}
                        {step5Status !== 'locked' && (
                          <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                        )}
                      </div>
                    </div>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 1B: PRE-RECAP VIDEO EDIT STUDIO (PAID MOD FULL SUITE)     */}
        {/* ================================================================ */}
        {activeScreen === 'edit' && activeJob && (
          <div className="space-y-4">
            {renderSubScreenHeader(
              uiLang === 'my'
                ? 'Video Edit Studio (Paid Mod)'
                : 'Video Edit Studio (Paid Mod)',
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => patchJobSettings({ editSettings: editSettingsDraft })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111720] px-3 text-xs font-bold text-stone-800 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Save className="size-3.5 text-teal-500" />
                  <span>{uiLang === 'my' ? 'သိမ်းမည်' : 'Save Edits'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleContinueFromEditToRecap}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 text-xs font-extrabold text-slate-950 cursor-pointer"
                >
                  <span>
                    {activeJob.betterAutoMode
                      ? uiLang === 'my'
                        ? 'Edit ပြီးပြီ · စတင်ထုတ်မည်'
                        : 'Start Auto Recap'
                      : uiLang === 'my'
                        ? 'Recap ဆက်လုပ်မည်'
                        : 'Continue to Recap'}
                  </span>
                  <ArrowRight className="size-3.5" />
                </button>
              </div>
            )}

            {/* Compact Running Progress OR Ready Banner (No duplicate AUTO MOD card after user already picked it!) */}
            {(isJobRunning || activeJob.outputMp4Url) && (
              <div className="rounded-2xl border border-amber-500/35 bg-gradient-to-r from-amber-500/[0.08] via-white to-white dark:from-amber-500/[0.10] dark:via-[#111720] dark:to-[#111720] p-4 space-y-2.5">
                {isJobRunning && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-stone-700 dark:text-slate-200">
                      <span className="flex items-center gap-2 min-w-0 truncate">
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-amber-500" />
                        <span className="truncate">
                          {activeJob.keyStatusSummary || `Stage: ${activeJob.currentStage}`}
                        </span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-bold text-amber-600 dark:text-amber-400">
                          {activeJob.progress}%
                        </span>
                        <button
                          type="button"
                          onClick={() => handleJobControl('cancel')}
                          className="rounded-lg border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-bold text-red-600 dark:text-red-400 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                    <div className="h-2 w-full rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-amber-500 via-orange-500 to-teal-500 transition-all duration-300"
                        style={{ width: `${Math.max(8, Math.min(100, activeJob.progress || 0))}%` }}
                      />
                    </div>
                  </div>
                )}

                {activeJob.outputMp4Url && !isJobRunning && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-teal-700 dark:text-teal-300 flex items-center gap-1.5">
                      <CheckCircle2 className="size-4" />
                      <span>
                        {uiLang === 'my'
                          ? 'Recap Video ထုတ်ပြီးပါပြီ! ကြည့်ရှုပြီး Download ဆွဲနိုင်ပါပြီ။'
                          : 'Final Recap MP4 is ready!'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveScreen('render')}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-500 px-3 text-[11px] font-bold text-white cursor-pointer"
                    >
                      <Download className="size-3.5" />
                      <span>{uiLang === 'my' ? 'ကြည့်မည် / Download' : 'Preview & Download'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Auto-Cut Recap Mode Quick Toggle in Edit Studio */}
            <div className="rounded-2xl border border-teal-500/30 bg-teal-500/[0.06] dark:bg-teal-500/[0.08] px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Scissors className="size-4 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-stone-900 dark:text-white">
                    {uiLang === 'my'
                      ? 'Auto-Cut Recap Mode (အခန်းလွတ် Auto ဖြတ် · Voice-Sync)'
                      : 'Auto-Cut Recap Mode (Remove Silent Gaps · Voice-First Sync)'}
                  </p>
                  <p className="text-[11px] text-stone-600 dark:text-slate-400 mt-0.5">
                    {uiLang === 'my'
                      ? 'စကားမပြောတဲ့ အခန်းလွတ်တွေကို အလိုလိုဖြတ်ပြီး မြန်မာအသံနဲ့ ဗီဒီယို+စာတန်း ကွက်တိချုံ့ဆက်ပေးမည်'
                      : 'Removes silent gaps and fits every video cut 1:1 to Burmese voice clips with zero subtitle drift'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(editSettingsDraft.autoCutRecap)}
                data-testid="dub-edit-autocut-switch"
                onClick={() => {
                  playUiSound('select');
                  setEditSettingsDraft((prev) => ({
                    ...prev,
                    autoCutRecap: !prev.autoCutRecap
                  }));
                }}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                  editSettingsDraft.autoCutRecap ? 'bg-teal-500' : 'bg-stone-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none block size-5.5 rounded-full bg-white shadow-sm transition-transform ${
                    editSettingsDraft.autoCutRecap ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            <DubVideoEditStudio
              uiLang={uiLang}
              isFreeTier={isFreeTier}
              onUpgradeClick={onNavigateToWallet}
              videoFileUrl={effectiveSourceVideoUrl || null}
              voiceoverAudioUrl={activeJob.masterNarrationUrl || null}
              videoDurationSec={Math.max(1, Math.round((activeJob.inspection?.durationMs || 60000) / 1000))}
              script={scriptDraft}
              editSettings={editSettingsDraft}
              onChangeEditSettings={setEditSettingsDraft}
              onSaveEdits={() => patchJobSettings({ editSettings: editSettingsDraft })}
              onPrimaryContinue={() =>
                activeJob.betterAutoMode
                  ? handleStartFullAutoRun(undefined, { navigateToHub: true, saveEditsFirst: true })
                  : handleContinueFromEditToRecap()
              }
              primaryContinueKind="recap"
              primaryContinueLabel={
                activeJob.betterAutoMode
                  ? uiLang === 'my'
                    ? 'Edit ပြီးပြီ · စတင်ထုတ်မည် →'
                    : 'Save Edits & Start Recap →'
                  : uiLang === 'my'
                    ? 'Edit သိမ်းပြီး Recap ဆက်လုပ်မည် →'
                    : 'Save Edits & Continue to Recap →'
              }
            />
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 1: STEP 1 · IMPORT VIDEO (SCREENSHOT-MATCHED UI)          */}
        {/* ================================================================ */}
        {activeScreen === 'import' && (
          <div className="space-y-4">
            {renderSubScreenHeader('Import Video')}

            {renderImportProjectCard()}

            {activeJob?.inspection && (
              <div className="max-w-xl mx-auto grid grid-cols-2 gap-3 rounded-2xl border border-stone-200/80 dark:border-slate-800 bg-white dark:bg-[#111720] p-4 text-xs">
                <div>
                  <span className="text-[11px] text-stone-500 dark:text-slate-400">Active Project Duration</span>
                  <p className="mt-0.5 font-mono font-bold tabular-nums text-stone-900 dark:text-white">
                    {formatClockBadge(activeJob.inspection.durationMs)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-stone-500 dark:text-slate-400">Resolution & Rotation</span>
                  <p className="mt-0.5 font-mono font-bold tabular-nums text-stone-900 dark:text-white">
                    {activeJob.inspection.width} × {activeJob.inspection.height} ({activeJob.inspection.rotation}°)
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-stone-500 dark:text-slate-400">FPS & Codecs</span>
                  <p className="mt-0.5 font-mono font-bold tabular-nums text-stone-900 dark:text-white">
                    {activeJob.inspection.fps} fps · {activeJob.inspection.videoCodec || 'video'}/
                    {activeJob.inspection.hasAudio ? activeJob.inspection.audioCodec || 'audio' : 'none'}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-stone-500 dark:text-slate-400">File / Est. Workspace</span>
                  <p className="mt-0.5 font-mono font-bold tabular-nums text-stone-900 dark:text-white">
                    {formatBytesHuman(activeJob.inspection.fileSizeBytes)} / ~
                    {formatBytesHuman(activeJob.inspection.estimatedWorkBytes)}
                  </p>
                </div>
                {activeJob.partPlan && activeJob.partPlan.length > 1 && (
                  <div className="col-span-2 rounded-xl bg-amber-500/12 border border-amber-500/30 px-3 py-2 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                    Long-Video Checkpoint Mode Active (≥20 min): {activeJob.partPlan.length} parts (~25 min each with 3s overlap & automatic resume).
                  </div>
                )}
              </div>
            )}

            {jobs.length > 0 && (
              <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
                <button
                  type="button"
                  data-testid="dub-toggle-saved-projects-btn"
                  onClick={() => setShowSavedProjectsOnImport((v) => !v)}
                  className="flex w-full items-center justify-between text-left cursor-pointer"
                >
                  <span className="text-sm font-bold text-stone-900 dark:text-white">
                    {uiLang === 'my'
                      ? `ယခင် Project ဟောင်းများ (${jobs.length})`
                      : `Saved Projects (${jobs.length})`}
                  </span>
                  <ChevronDown
                    className={`size-4 text-stone-400 transition-transform ${
                      showSavedProjectsOnImport ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {showSavedProjectsOnImport && (
                  <div className="space-y-2 pt-1">
                    {jobs.map((j) => {
                      const selected = activeJob?.jobId === j.jobId;
                      return (
                        <div
                          key={j.jobId}
                          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                            selected
                              ? 'border-amber-500/50 bg-amber-500/10'
                              : 'border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setActiveJob(j);
                              setActiveScreen('hub');
                            }}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <p className="truncate font-bold text-stone-900 dark:text-white">
                              {stripExtension(j.sourceVideoName)}
                            </p>
                            <p className="text-[11px] text-stone-500 dark:text-slate-400 font-mono tabular-nums">
                              {j.inspection ? formatClockBadge(j.inspection.durationMs) : '--:--'} ·{' '}
                              {j.status} · {j.progress}%
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteJob(j.jobId)}
                            className="flex size-9 items-center justify-center rounded-lg text-stone-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                            title="Delete project"
                          >
                            <Trash2 className="size-4" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 2: STEP 2 · TRANSCRIPTION & TRANSCRIPT EDITOR             */}
        {/* ================================================================ */}
        {activeScreen === 'transcription' && activeJob && (
          <div className="space-y-4">
            {renderSubScreenHeader(
              'Step 2 · Transcription',
              transcriptDraft.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setActiveScreen('translation')}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-amber-500 px-3 text-xs font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                >
                  <span>Step 3</span>
                  <ChevronRight className="size-3.5" />
                </button>
              ) : undefined
            )}

            {/* AssemblyAI Transcription Controls */}
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                  AssemblyAI Audio Transcription
                </h3>
                <p className="text-xs text-stone-500 dark:text-slate-400">
                  Extracts 16kHz mono MP3 and transcribes via AssemblyAI ({assemblyAi?.speechModel || 'universal-2'}).
                </p>
              </div>

              {!assemblyAi?.hasKey && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
                  <span>AssemblyAI API Key is required for transcription.</span>
                  <button
                    type="button"
                    onClick={onNavigateToSettings}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 cursor-pointer"
                  >
                    Configure in Settings
                  </button>
                </div>
              )}

              {activeJob.transcriptStatus === 'FAILED' && activeJob.errorMessage && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-3 text-xs text-red-700 dark:text-red-300">
                  {activeJob.errorMessage}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1.5 text-xs">
                  <span className="font-semibold text-stone-600 dark:text-slate-300">
                    Source Language
                  </span>
                  <select
                    value={transcribeLang}
                    onChange={(e) => setTranscribeLang(e.target.value)}
                    className="w-full h-11 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] px-3 text-xs font-medium text-stone-900 dark:text-white"
                  >
                    <option value="auto">Auto Detect Language</option>
                    <option value="en">English (en)</option>
                    <option value="zh">Chinese (zh)</option>
                    <option value="ja">Japanese (ja)</option>
                    <option value="ko">Korean (ko)</option>
                    <option value="th">Thai (th)</option>
                    <option value="es">Spanish (es)</option>
                    <option value="fr">French (fr)</option>
                  </select>
                </label>

                <div className="flex items-end gap-2">
                  <label className="flex h-11 flex-1 items-center gap-2 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] px-3 text-xs font-semibold text-stone-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={speakerLabels}
                      onChange={(e) => setSpeakerLabels(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Speakers</span>
                  </label>
                  <button
                    type="button"
                    disabled={busyAction === 'extract-audio' || isJobRunning}
                    onClick={handleExtractAudio}
                    className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] px-3.5 text-xs font-bold text-stone-800 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {busyAction === 'extract-audio' ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <AudioLines className="size-3.5 text-teal-500" />
                    )}
                    <span>{activeJob.extractedAudioPath ? 'Re-Extract' : 'Extract Audio'}</span>
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={busyAction === 'transcribe' || isJobRunning}
                onClick={handleStartTranscription}
                className="w-full h-12 inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-400 hover:brightness-105 text-sm font-extrabold text-slate-950 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
              >
                {activeJob.currentStage === 'transcribe' && isJobRunning ? (
                  <Loader2 className="size-4.5 animate-spin" />
                ) : (
                  <Subtitles className="size-4.5" />
                )}
                <span>
                  {activeJob.currentStage === 'transcribe' && isJobRunning
                    ? `Transcribing (${activeJob.progress}%)...`
                    : transcriptDraft.length > 0
                      ? 'Re-Transcribe with AssemblyAI'
                      : 'Transcribe with AssemblyAI'}
                </span>
              </button>
            </div>

            {/* Transcript Editor Card */}
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                    Transcript Editor ({transcriptDraft.length} lines)
                  </h3>
                  <p className="text-[11px] text-stone-500 dark:text-slate-400">
                    Edit text/timestamps, split, merge, review, lock, or undo before Step 3.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleAddTranscriptLine()}
                    className="inline-flex h-9 items-center gap-1 rounded-xl border border-stone-200 dark:border-slate-700 px-3 text-xs font-semibold cursor-pointer hover:bg-stone-100 dark:hover:bg-slate-800"
                  >
                    <Plus className="size-3.5" />
                    <span>Add</span>
                  </button>
                  <button
                    type="button"
                    disabled={transcriptUndoStack.length === 0}
                    onClick={handleUndoTranscript}
                    className="inline-flex h-9 items-center gap-1 rounded-xl border border-stone-200 dark:border-slate-700 px-3 text-xs font-semibold disabled:opacity-40 cursor-pointer hover:bg-stone-100 dark:hover:bg-slate-800"
                  >
                    <Undo2 className="size-3.5" />
                    <span>Undo</span>
                  </button>
                  <button
                    type="button"
                    disabled={!transcriptDirty || busyAction === 'save-transcript'}
                    onClick={handleSaveTranscriptEdits}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 px-3.5 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
                  >
                    <Save className="size-3.5" />
                    <span>Save</span>
                  </button>
                </div>
              </div>

              {transcriptDraft.length === 0 ? (
                <p className="rounded-xl border border-dashed border-stone-300 dark:border-slate-700 p-5 text-center text-xs text-stone-500 dark:text-slate-400">
                  {activeJob.currentStage === 'transcribe' && isJobRunning
                    ? 'AssemblyAI is transcribing your video audio...'
                    : 'Tap “Transcribe with AssemblyAI” above or click “Add” to enter lines manually.'}
                </p>
              ) : (
                <div className="max-h-[440px] overflow-y-auto space-y-2 pr-1">
                  {transcriptDraft.map((seg, idx) => (
                    <div
                      key={`${seg.id}-${idx}`}
                      className={`rounded-xl border p-3 space-y-2 text-xs ${
                        seg.locked
                          ? 'border-amber-500/40 bg-amber-500/[0.06]'
                          : seg.reviewed
                            ? 'border-teal-500/30 bg-teal-500/[0.05]'
                            : 'border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                          <span className="font-bold text-amber-600 dark:text-amber-400">
                            ID {seg.id}
                          </span>
                          <span className="text-[11px] text-stone-500 dark:text-slate-400">
                            {seg.speaker || 'A'} · {((seg.endMs - seg.startMs) / 1000).toFixed(2)}s
                          </span>
                          <input
                            type="number"
                            disabled={seg.locked}
                            value={seg.startMs}
                            aria-label={`ID ${seg.id} start ms`}
                            onChange={(e) =>
                              handleUpdateTranscriptLine(idx, { startMs: Number(e.target.value) })
                            }
                            className="w-20 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-2 py-1 text-[11px]"
                          />
                          <span className="text-stone-400">→</span>
                          <input
                            type="number"
                            disabled={seg.locked}
                            value={seg.endMs}
                            aria-label={`ID ${seg.id} end ms`}
                            onChange={(e) =>
                              handleUpdateTranscriptLine(idx, { endMs: Number(e.target.value) })
                            }
                            className="w-20 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-2 py-1 text-[11px]"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            title="Mark reviewed"
                            onClick={() => handleUpdateTranscriptLine(idx, { reviewed: !seg.reviewed })}
                            className={`rounded-lg p-1.5 cursor-pointer ${
                              seg.reviewed
                                ? 'bg-teal-500/20 text-teal-600 dark:text-teal-300'
                                : 'text-stone-400 hover:text-stone-700 dark:hover:text-slate-200'
                            }`}
                          >
                            <CheckCircle2 className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title={seg.locked ? 'Unlock line' : 'Lock line'}
                            onClick={() => handleUpdateTranscriptLine(idx, { locked: !seg.locked })}
                            className={`rounded-lg p-1.5 cursor-pointer ${
                              seg.locked
                                ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
                                : 'text-stone-400 hover:text-stone-700 dark:hover:text-slate-200'
                            }`}
                          >
                            {seg.locked ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />}
                          </button>
                          <button
                            type="button"
                            title="Split line"
                            disabled={seg.locked}
                            onClick={() => handleSplitTranscriptLine(idx)}
                            className="rounded-lg p-1.5 text-stone-400 hover:text-stone-700 dark:hover:text-slate-200 disabled:opacity-30 cursor-pointer"
                          >
                            <Scissors className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Merge with next"
                            disabled={seg.locked || idx >= transcriptDraft.length - 1}
                            onClick={() => handleMergeTranscriptWithNext(idx)}
                            className="rounded-lg p-1.5 text-stone-400 hover:text-stone-700 dark:hover:text-slate-200 disabled:opacity-30 cursor-pointer"
                          >
                            <Merge className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Delete line"
                            disabled={seg.locked}
                            onClick={() => handleDeleteTranscriptLine(idx)}
                            className="rounded-lg p-1.5 text-stone-400 hover:text-red-500 disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        disabled={seg.locked}
                        value={seg.text}
                        onChange={(e) => handleUpdateTranscriptLine(idx, { text: e.target.value })}
                        className="w-full rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-3 py-2 text-xs text-stone-900 dark:text-white disabled:opacity-70"
                      />
                    </div>
                  ))}
                </div>
              )}

              {transcriptDraft.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveScreen('translation')}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-xs font-extrabold text-white cursor-pointer"
                >
                  <span>Continue to Step 3 · Translation</span>
                  <ArrowRight className="size-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 3: STEP 3 · TRANSLATION (CLEAN MATCH TO SCREENSHOTS 4-6)  */}
        {/* ================================================================ */}
        {activeScreen === 'translation' && activeJob && (
          <div className="space-y-4">
            {renderSubScreenHeader(
              'Step 3 · Translation',
              scriptDraft.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setActiveScreen('voice');
                  }}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-teal-600 hover:bg-teal-500 px-3.5 text-xs font-bold text-white cursor-pointer"
                >
                  <span>Step 4 · Voice</span>
                  <ChevronRight className="size-3.5" />
                </button>
              ) : undefined
            )}

            {/* Card 1: Target language */}
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
              <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">
                Target language
              </h3>
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-100/90 dark:bg-[#0D1117] p-1">
                <button
                  type="button"
                  className="h-11 rounded-lg bg-gradient-to-r from-amber-500 to-amber-400 text-sm font-extrabold text-slate-950 shadow-xs cursor-pointer"
                >
                  Myanmar
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setStatusBanner({
                      kind: 'info',
                      text: 'Dub Video — RECAP LONG outputs Burmese (Myanmar) script.'
                    })
                  }
                  className="h-11 rounded-lg text-sm font-semibold text-stone-400 dark:text-slate-500 hover:text-stone-600 dark:hover:text-slate-300 transition-colors cursor-pointer"
                >
                  Burmese Only
                </button>
              </div>
            </div>

            {/* Card 2: Mode (Auto / Manual) */}
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
              <div className="space-y-1">
                <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">Mode</h3>
                <p className="text-xs text-stone-500 dark:text-slate-400 leading-relaxed">
                  Auto translates with your API key. Manual: copy the prompt, translate elsewhere, paste the JSON back.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-100/90 dark:bg-[#0D1117] p-1">
                {(['auto', 'manual'] as DubExecutionMode[]).map((mode) => {
                  const active = activeJob.executionMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        playUiSound('select');
                        patchJobSettings({ executionMode: mode }, true);
                      }}
                      className={`h-11 rounded-lg text-sm font-extrabold transition-all cursor-pointer ${
                        active
                          ? 'bg-gradient-to-r from-amber-500 to-amber-400 text-slate-950 shadow-xs'
                          : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white font-semibold'
                      }`}
                    >
                      {mode === 'auto' ? 'Auto' : 'Manual'}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* AUTO MODE LAYOUT (Clean, Matching Screenshots 4 & 5) */}
            {activeJob.executionMode === 'auto' && (
              <>
                {/* Card 3: Model — Tapping opens centered Select Model Modal */}
                <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
                  <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">Model</h3>

                  <button
                    type="button"
                    onClick={() => {
                      playUiSound('tap');
                      setModelSearchQuery('');
                      setShowModelPickerModal(true);
                    }}
                    className="w-full text-left rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] hover:border-amber-500/50 p-3.5 space-y-2 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center rounded-md bg-teal-600 dark:bg-teal-500/20 dark:border dark:border-teal-500/30 px-2.5 py-0.5 text-xs font-bold text-white dark:text-teal-300">
                        Gemini
                      </span>
                      <RefreshCw className="size-4 text-stone-400 dark:text-slate-500" />
                    </div>
                    <p className="text-sm font-medium text-stone-800 dark:text-slate-100">
                      {activeJob.aiModelMode === 'auto'
                        ? 'Auto (အကောင်းဆုံး model ကို အလိုလို ရွေးမယ်)'
                        : `${activeJob.selectedModelId} (Manual · အလိုလိုမပြောင်း)`}
                    </p>
                  </button>
                  {activeJob.aiModelMode === 'manual' && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                      <span>Model ကျပ်နေရင် (503) အခြား Model အလိုလိုပြောင်းနိုင်အောင် Auto ထားသုံးပါ</span>
                      <button
                        type="button"
                        onClick={() => {
                          playUiSound('select');
                          patchJobSettings({ aiModelMode: 'auto' }, true);
                        }}
                        className="shrink-0 rounded-lg bg-amber-500 px-2.5 py-1 font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                      >
                        Auto ပြောင်းမယ်
                      </button>
                    </div>
                  )}

                  {/* Keep test-id select synced silently for automated DOM inspection */}
                  <select
                    data-testid="dub-gemini-model-select"
                    value={activeJob.selectedModelId}
                    disabled={activeJob.aiModelMode === 'auto'}
                    aria-hidden="true"
                    className="sr-only"
                    onChange={(e) => patchJobSettings({ selectedModelId: e.target.value }, true)}
                  >
                    {(config?.geminiModels || []).map((m) => (
                      <option key={m.id} value={m.id}>
                        [{m.provider}] {m.id}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Card 4: Style (Translate / Retell) */}
                <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
                  <div className="space-y-1">
                    <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">Style</h3>
                    <p className="text-xs text-stone-500 dark:text-slate-400">
                      Same prompts as Manual copy.
                    </p>
                  </div>
                  <div className="inline-flex rounded-full border border-stone-200/80 dark:border-slate-800 bg-stone-100/90 dark:bg-[#0D1117] p-1">
                    {(['translate', 'retell'] as DubScriptStyle[]).map((style) => {
                      const active = activeJob.scriptStyle === style;
                      return (
                        <button
                          key={style}
                          type="button"
                          onClick={() => {
                            playUiSound('select');
                            patchJobSettings({ scriptStyle: style }, true);
                          }}
                          className={`h-9 min-w-[96px] rounded-full px-5 text-xs font-extrabold transition-all cursor-pointer ${
                            active
                              ? 'bg-gradient-to-r from-amber-500 to-amber-400 text-slate-950 shadow-xs'
                              : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white font-semibold'
                          }`}
                        >
                          {style === 'translate' ? 'Translate' : 'Retell'}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Full-Width Auto Translate / Retell CTA */}
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={busyAction === 'generate-script' || isJobRunning}
                    onClick={handleGenerateAutoScript}
                    className="w-full h-13 inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-500 via-amber-400 to-amber-500 hover:brightness-105 text-[15px] font-extrabold text-slate-950 shadow-sm shadow-amber-500/20 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {busyAction === 'generate-script' || (activeJob.currentStage === 'script' && isJobRunning) ? (
                      <Loader2 className="size-4.5 animate-spin" />
                    ) : (
                      <Sparkles className="size-4.5" />
                    )}
                    <span>
                      {activeJob.currentStage === 'script' && isJobRunning
                        ? `Generating (${activeJob.progress}%)...`
                        : busyAction === 'generate-script'
                          ? 'Generating...'
                          : activeJob.scriptStyle === 'retell'
                            ? 'Retell'
                            : 'Translate'}
                    </span>
                  </button>

                  {(activeJob.currentStage === 'script' && isJobRunning) && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                      <span className="truncate font-mono">
                        {activeJob.keyStatusSummary || 'Translating with Gemini...'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleJobControl('cancel')}
                        className="shrink-0 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-0.5 font-bold text-red-600 dark:text-red-400 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {activeJob.scriptStatus === 'FAILED' && activeJob.errorMessage && !isJobRunning && (
                    <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                      {activeJob.errorMessage}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* MANUAL MODE LAYOUT (Ultra-Clean, Exact Match to Screenshot 6!) */}
            {activeJob.executionMode === 'manual' && (
              <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
                <div className="space-y-1">
                  <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">
                    Manual import
                  </h3>
                  <p className="text-xs text-stone-500 dark:text-slate-400">
                    Copy the prompt, translate it anywhere, paste the JSON result back.
                  </p>
                </div>

                {/* 2 Clean 1-Tap Copy Prompt Buttons (Translate | Retell) matching Screenshot 6 */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={busyAction === 'copy-prompt-translate'}
                    onClick={() => handleOneTapCopyManualPrompt('translate')}
                    className={`h-11 inline-flex items-center justify-center gap-2 rounded-xl text-sm font-extrabold transition-all active:scale-[0.99] cursor-pointer ${
                      copiedPromptStyle === 'translate'
                        ? 'border border-amber-500/50 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                        : activeJob.scriptStyle === 'translate'
                          ? 'bg-gradient-to-r from-amber-500 to-amber-400 text-slate-950 shadow-xs'
                          : 'border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] text-stone-800 dark:text-slate-200 hover:border-amber-500/40'
                    }`}
                  >
                    {busyAction === 'copy-prompt-translate' ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : copiedPromptStyle === 'translate' ? (
                      <Check className="size-4 stroke-[2.6]" />
                    ) : null}
                    <span>{copiedPromptStyle === 'translate' ? 'Copied' : 'Translate'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction === 'copy-prompt-retell'}
                    onClick={() => handleOneTapCopyManualPrompt('retell')}
                    className={`h-11 inline-flex items-center justify-center gap-2 rounded-xl text-sm font-extrabold transition-all active:scale-[0.99] cursor-pointer ${
                      copiedPromptStyle === 'retell'
                        ? 'border border-amber-500/50 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                        : activeJob.scriptStyle === 'retell'
                          ? 'bg-gradient-to-r from-amber-500 to-amber-400 text-slate-950 shadow-xs'
                          : 'border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] text-stone-800 dark:text-slate-200 hover:border-amber-500/40'
                    }`}
                  >
                    {busyAction === 'copy-prompt-retell' ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : copiedPromptStyle === 'retell' ? (
                      <Check className="size-4 stroke-[2.6]" />
                    ) : null}
                    <span>{copiedPromptStyle === 'retell' ? 'Copied' : 'Retell'}</span>
                  </button>
                </div>

                {/* Clean Paste JSON Textarea */}
                <textarea
                  rows={5}
                  value={manualJsonText}
                  onChange={(e) => {
                    setManualJsonText(e.target.value);
                    if (manualValidation) setManualValidation(null);
                  }}
                  placeholder="Paste JSON here"
                  className="w-full rounded-2xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] p-3.5 font-mono text-xs text-stone-900 dark:text-white placeholder:font-sans placeholder:text-sm placeholder:text-stone-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60"
                />

                {/* Prominent Full-Width Import JSON Button RIGHT BELOW the Textarea (Matches Screenshot 6!) */}
                <button
                  type="button"
                  disabled={!manualJsonText.trim() || busyAction === 'import-manual'}
                  onClick={handleManualJsonImport}
                  className={`w-full h-12 inline-flex items-center justify-center gap-2 rounded-xl text-sm font-extrabold transition-all active:scale-[0.99] cursor-pointer ${
                    manualJsonText.trim()
                      ? 'bg-gradient-to-r from-amber-500 to-amber-400 hover:brightness-105 text-slate-950 shadow-sm'
                      : 'bg-stone-100 dark:bg-[#1B222D] text-stone-400 dark:text-slate-500 cursor-not-allowed'
                  }`}
                >
                  {busyAction === 'import-manual' ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : null}
                  <span>{busyAction === 'import-manual' ? 'Importing...' : 'Import JSON'}</span>
                </button>

                {/* Validation feedback (only shown when there are issues) */}
                {manualValidation && !manualValidation.ok && (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-[11px] text-red-700 dark:text-red-300 space-y-1">
                    {manualValidation.validItems.length > 0 && (
                      <p className="font-bold text-teal-700 dark:text-teal-300">
                        Imported {manualValidation.validItems.length} valid lines. Issues on remaining lines:
                      </p>
                    )}
                    {manualValidation.missingIds.length > 0 && (
                      <p>Missing IDs: {manualValidation.missingIds.join(', ')}</p>
                    )}
                    {manualValidation.issues.slice(0, 6).map((issue, i) => (
                      <p key={i}>
                        {issue.id !== null ? `ID ${issue.id}: ` : ''}[{issue.code}] {issue.message}
                      </p>
                    ))}
                  </div>
                )}

                {/* Subtle secondary utility links */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-slate-400 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowPromptPreviewDrawer((v) => !v)}
                    className="inline-flex items-center gap-1 hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                  >
                    <FileText className="size-3.5" />
                    <span>{showPromptPreviewDrawer ? 'Hide prompt text' : 'View prompt text'}</span>
                  </button>
                  <div className="flex items-center gap-3">
                    {scriptDraft.length > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          const json = JSON.stringify(
                            { translations: scriptDraft.map((s) => ({ id: s.id, text: s.text })) },
                            null,
                            2
                          );
                          await copyTextReliably(json);
                          setStatusBanner({ kind: 'ok', text: 'Copied current Script JSON.' });
                        }}
                        className="hover:text-amber-600 dark:hover:text-amber-400 cursor-pointer"
                      >
                        Copy Script JSON
                      </button>
                    )}
                    {manualJsonText && (
                      <button
                        type="button"
                        onClick={() => {
                          setManualJsonText('');
                          setManualValidation(null);
                        }}
                        className="hover:text-red-500 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {showPromptPreviewDrawer && promptPreview && (
                  <div className="space-y-2 pt-2 border-t border-stone-200/80 dark:border-slate-800">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono text-amber-600 dark:text-amber-400">
                        {promptVersionPreview || activeJob.promptVersion}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await copyTextReliably(promptPreview);
                          setStatusBanner({ kind: 'ok', text: 'Prompt copied to clipboard.' });
                        }}
                        className="inline-flex items-center gap-1 font-semibold text-stone-700 dark:text-slate-200 hover:text-amber-500 cursor-pointer"
                      >
                        <Copy className="size-3" />
                        <span>Copy</span>
                      </button>
                    </div>
                    <textarea
                      readOnly
                      rows={5}
                      value={promptPreview}
                      className="w-full rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] p-3 font-mono text-[11px] text-stone-700 dark:text-slate-300"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Prominent Next-Step Continue CTA right after script is ready/imported */}
            {scriptDraft.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  playUiSound('select');
                  setActiveScreen('voice');
                }}
                className="w-full h-12 inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 hover:bg-teal-500 text-sm font-extrabold text-white shadow-sm transition-all active:scale-[0.99] cursor-pointer"
              >
                <span>
                  Continue to Step 4 · Voice Over ({scriptDraft.length} lines ready)
                </span>
                <ArrowRight className="size-4.5" />
              </button>
            )}

            {/* Long lines — consider splitting (Matches bottom card in Screenshots 4, 5, 6) */}
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">
                    Long lines — consider splitting
                  </h3>
                  <p className="text-xs text-stone-500 dark:text-slate-400 leading-relaxed">
                    Suggestion only: splitting is not done automatically, and segment timing is unchanged.
                  </p>
                </div>
                {transcriptDirty && (
                  <button
                    type="button"
                    onClick={handleSaveTranscriptEdits}
                    className="inline-flex h-8 items-center gap-1 rounded-xl bg-teal-600 hover:bg-teal-500 px-3 text-[11px] font-bold text-white cursor-pointer"
                  >
                    <Save className="size-3" />
                    <span>Save Split</span>
                  </button>
                )}
              </div>

              {longTranscriptSuggestions.length === 0 ? (
                <p className="text-xs text-stone-400 dark:text-slate-500">
                  No long lines detected (all segments are under 6.0s).
                </p>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {longTranscriptSuggestions.map(({ seg, idx }) => (
                    <div
                      key={`${seg.id}-${idx}`}
                      className="flex items-center justify-between gap-3 rounded-xl border border-stone-200/70 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] px-3 py-2 text-xs"
                    >
                      <p className="min-w-0 truncate text-stone-700 dark:text-slate-300 font-mono tabular-nums">
                        <span className="font-bold text-amber-600 dark:text-amber-400">
                          ID {seg.id}
                        </span>{' '}
                        · {(seg.durationMs / 1000).toFixed(2)}s ·{' '}
                        <span className="font-sans">{seg.text}</span>
                      </p>
                      <button
                        type="button"
                        disabled={seg.locked}
                        onClick={() => handleSplitTranscriptLine(idx)}
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-2.5 py-1 text-[11px] font-semibold text-stone-700 dark:text-slate-200 hover:border-amber-500/50 disabled:opacity-40 cursor-pointer"
                      >
                        <Scissors className="size-3" />
                        <span>Split</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Burmese Script Editor (Shown neatly once script lines are generated/imported) */}
            {scriptDraft.length > 0 && (
              <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                      Burmese Script ({scriptDraft.length} lines)
                    </h3>
                    <p className="text-[11px] text-stone-500 dark:text-slate-400 font-mono">
                      v{activeJob.scriptVersion || 1} · {activeJob.scriptStyle}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeJob.executionMode === 'auto' && (
                      <button
                        type="button"
                        disabled={busyAction === 'review-script' || isJobRunning}
                        onClick={handleReviewScript}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 px-3 text-xs font-semibold disabled:opacity-40 cursor-pointer hover:bg-stone-100 dark:hover:bg-slate-800"
                      >
                        <ShieldCheck className="size-3.5 text-teal-500" />
                        <span>Review</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!scriptDirty || busyAction === 'save-script'}
                      onClick={handleSaveScriptDraft}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 px-3.5 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
                    >
                      <Save className="size-3.5" />
                      <span>Save</span>
                    </button>
                  </div>
                </div>

                <div className="max-h-96 overflow-y-auto space-y-2 pr-1">
                  {scriptDraft.map((seg, idx) => (
                    <div
                      key={seg.id}
                      className={`rounded-xl border p-3 space-y-2 text-xs ${
                        seg.locked
                          ? 'border-amber-500/40 bg-amber-500/[0.06]'
                          : 'border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-mono tabular-nums">
                          <span className="font-bold text-amber-600 dark:text-amber-400">
                            ID {seg.id}
                          </span>
                          <span className="text-[11px] text-stone-500">
                            {formatMsShort(seg.startMs)} → {formatMsShort(seg.endMs)} (
                            {(seg.durationMs / 1000).toFixed(1)}s)
                          </span>
                          {seg.validationIssues && seg.validationIssues.length > 0 && (
                            <span className="text-[10px] font-bold text-red-500">
                              · {seg.validationIssues[0]}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={seg.locked || busyAction === `shorten-${seg.id}`}
                            onClick={() => handleShortenSingleLine(seg.id)}
                            className="rounded-lg border border-stone-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:bg-stone-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                          >
                            {busyAction === `shorten-${seg.id}` ? 'Shortening...' : 'Shorten'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next = scriptDraft.map((s, i) =>
                                i === idx ? { ...s, reviewed: !s.reviewed } : s
                              );
                              setScriptDraft(next);
                              setScriptDirty(true);
                            }}
                            className={`rounded-lg p-1.5 cursor-pointer ${
                              seg.reviewed ? 'text-teal-500' : 'text-stone-400'
                            }`}
                          >
                            <CheckCircle2 className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const next = scriptDraft.map((s, i) =>
                                i === idx ? { ...s, locked: !s.locked } : s
                              );
                              setScriptDraft(next);
                              setScriptDirty(true);
                            }}
                            className={`rounded-lg p-1.5 cursor-pointer ${
                              seg.locked ? 'text-amber-500' : 'text-stone-400'
                            }`}
                          >
                            {seg.locked ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />}
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        disabled={seg.locked}
                        value={seg.text}
                        onChange={(e) => {
                          const next = scriptDraft.map((s, i) =>
                            i === idx ? { ...s, text: e.target.value, userEdited: true } : s
                          );
                          setScriptDraft(next);
                          setScriptDirty(true);
                        }}
                        className="w-full rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] px-3 py-2 text-xs text-stone-900 dark:text-white disabled:opacity-70"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Compact Collapsible Advanced Drawer (Closed by default so screen stays super clean) */}
            <details className="rounded-2xl border border-stone-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#111720]/80 px-4 py-3 text-xs">
              <summary className="flex items-center justify-between cursor-pointer font-semibold text-stone-500 dark:text-slate-400">
                <span>More options (Story Notes, Glossary, Direct Video)</span>
                <ChevronDown className="size-4" />
              </summary>
              <div className="mt-3.5 space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-stone-600 dark:text-slate-300">
                      Story Notes
                    </label>
                    <textarea
                      rows={2}
                      value={storyNotesDraft}
                      onChange={(e) => setStoryNotesDraft(e.target.value)}
                      placeholder="Key plot context carried across batches..."
                      className="w-full rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] p-2.5 text-xs text-stone-900 dark:text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-stone-600 dark:text-slate-300">
                      Character Glossary
                    </label>
                    <textarea
                      rows={2}
                      value={glossaryDraft}
                      onChange={(e) => setGlossaryDraft(e.target.value)}
                      placeholder="Consistent Burmese character names..."
                      className="w-full rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] p-2.5 text-xs text-stone-900 dark:text-white"
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-dashed border-stone-300 dark:border-slate-700 bg-stone-50/70 dark:bg-[#141A24] p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-stone-800 dark:text-slate-200">
                      Optional Developer Mode · Gemini Direct Video Upload
                    </p>
                    <p className="text-[11px] text-stone-500 dark:text-slate-400">
                      Status:{' '}
                      <span className="font-mono font-bold">
                        {activeJob.directVideo?.uploadStatus || 'idle'}
                      </span>
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(activeJob.directVideo?.enabled)}
                      onChange={(e) => patchJobSettings({ directVideoEnabled: e.target.checked })}
                    />
                    <span>Enable Direct Video</span>
                  </label>
                </div>
              </div>
            </details>
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 4: STEP 4 · VOICE OVER & TIMELINE ALIGNMENT               */}
        {/* ================================================================ */}
        {activeScreen === 'voice' && activeJob && (
          <div className="space-y-4">
            {renderSubScreenHeader(
              'Step 4 · Voice Over',
              activeJob.masterNarrationUrl ? (
                <button
                  type="button"
                  onClick={() => setActiveScreen('render')}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 text-xs font-bold text-slate-950 cursor-pointer"
                >
                  <span>Step 5 · Render</span>
                  <ChevronRight className="size-3.5" />
                </button>
              ) : undefined
            )}

            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
              <div className="space-y-1">
                <h3 className="text-[15px] font-bold text-stone-900 dark:text-white">
                  Burmese Voice & Timeline Alignment
                </h3>
                <p className="text-xs text-stone-500 dark:text-slate-400">
                  Generates one cached TTS clip per script ID, aligns strictly to original timestamps, never stretches short clips, and never silently truncates audio.
                </p>
              </div>

              {/* Full 20-Voice Paid Mod Studio Selector (12 Free AI Voices + 8 Paid/Pro AI Voices with Live Preview) */}
              <DubVoiceSelectorPanel
                uiLang={uiLang}
                isFreeTier={isFreeTier}
                onUpgradeClick={onNavigateToWallet}
                selectedVoiceId={voiceConfigDraft.voiceId}
                disabled={isJobRunning}
                onSelectVoice={(voice) =>
                  setVoiceConfigDraft((v) => ({
                    ...v,
                    voiceId: voice.id,
                    engine: voice.tier === 'pro' ? 'gemini_pro' : 'edge_neural'
                  }))
                }
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="flex h-11 items-center gap-2.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#151C26] px-3.5 cursor-pointer sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={voiceConfigDraft.allowOverlap}
                    onChange={(e) =>
                      setVoiceConfigDraft((v) => ({ ...v, allowOverlap: e.target.checked }))
                    }
                    className="accent-amber-500"
                  />
                  <span className="font-semibold text-stone-800 dark:text-slate-200">
                    Allow Clip Overlap
                  </span>
                </label>

                <label className="space-y-1.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] p-3">
                  <div className="flex items-center justify-between font-semibold text-stone-600 dark:text-slate-300">
                    <span>Base Rate</span>
                    <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400">
                      {voiceConfigDraft.baseRatePct >= 0
                        ? `+${voiceConfigDraft.baseRatePct}`
                        : voiceConfigDraft.baseRatePct}
                      %
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-20}
                    max={30}
                    step={2}
                    value={voiceConfigDraft.baseRatePct}
                    onChange={(e) =>
                      setVoiceConfigDraft((v) => ({ ...v, baseRatePct: Number(e.target.value) }))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="space-y-1.5 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] p-3">
                  <div className="flex items-center justify-between font-semibold text-stone-600 dark:text-slate-300">
                    <span>Max Safe Speed</span>
                    <span className="font-mono tabular-nums text-teal-600 dark:text-teal-400">
                      {voiceConfigDraft.maxSafeSpeed.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.1}
                    max={1.45}
                    step={0.05}
                    value={voiceConfigDraft.maxSafeSpeed}
                    onChange={(e) =>
                      setVoiceConfigDraft((v) => ({ ...v, maxSafeSpeed: Number(e.target.value) }))
                    }
                    className="w-full accent-teal-500"
                  />
                </label>
              </div>

              <button
                type="button"
                disabled={scriptDraft.length === 0 || busyAction === 'voice-generate' || isJobRunning}
                onClick={() => handleGenerateVoices()}
                className="w-full h-12 inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-400 hover:brightness-105 text-sm font-extrabold text-slate-950 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
              >
                {activeJob.currentStage === 'voice' && isJobRunning ? (
                  <Loader2 className="size-4.5 animate-spin" />
                ) : (
                  <Volume2 className="size-4.5" />
                )}
                <span>
                  {activeJob.currentStage === 'voice' && isJobRunning
                    ? formatVoiceLineProgressLabel(
                        activeJob.voiceDoneCount || 0,
                        activeJob.voiceTotalCount || 0,
                        uiLang
                      )
                    : 'Generate & Align Voices'}
                </span>
              </button>

              {activeJob.masterNarrationUrl && (
                <button
                  type="button"
                  onClick={() => setActiveScreen('render')}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-xs font-extrabold text-white cursor-pointer"
                >
                  <span>Continue to Step 5 · Render & Export</span>
                  <ArrowRight className="size-4" />
                </button>
              )}

              {(activeJob.voiceClips || []).some(
                (c) => c.status === 'FAILED' || c.status === 'NEEDS_REVIEW'
              ) && (
                <button
                  type="button"
                  disabled={isJobRunning}
                  onClick={() =>
                    handleGenerateVoices(
                      activeJob.voiceClips
                        .filter((c) => c.status === 'FAILED' || c.status === 'NEEDS_REVIEW')
                        .map((c) => c.id)
                    )
                  }
                  className="w-full h-10 inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs font-bold text-amber-700 dark:text-amber-300 cursor-pointer"
                >
                  <RefreshCw className="size-3.5" />
                  <span>Regenerate Failed / Needs Review Clips</span>
                </button>
              )}
            </div>

            {activeJob.voiceClips && activeJob.voiceClips.length > 0 && (
              <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                    Voice Clips ({activeJob.voiceClips.length})
                  </h3>
                  {activeJob.voiceConfig?.engine === 'gemini_pro' && (
                    <span className="text-[11px] font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                      PRO AI {activeJob.voiceClips.filter((c) => c.engine === 'gemini_pro').length}/
                      {activeJob.voiceClips.length}
                    </span>
                  )}
                </div>
                {activeJob.voiceConfig?.engine === 'gemini_pro' &&
                  activeJob.voiceClips.some((c) => c.engine !== 'gemini_pro') && (
                    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                      {uiLang === 'my'
                        ? `Pro AI Voice အချို့အပိုင်းများ (${activeJob.voiceClips.filter((c) => c.engine !== 'gemini_pro').length}/${activeJob.voiceClips.length}) ရိုးရိုးအသံသို့ ပြောင်းသွားပါသည် — ${activeJob.voiceClips.find((c) => c.fallbackReason)?.fallbackReason || 'Gemini API Key သို့မဟုတ် Quota ကို စစ်ဆေးပြီး Generate & Align Voices ပြန်နှိပ်ပါ။'}`
                        : `Some clips (${activeJob.voiceClips.filter((c) => c.engine !== 'gemini_pro').length}/${activeJob.voiceClips.length}) fell back to standard Edge voice — ${activeJob.voiceClips.find((c) => c.fallbackReason)?.fallbackReason || 'check your Gemini API key/quota and click Generate & Align Voices again.'}`}
                    </div>
                  )}
                <div className="max-h-[420px] overflow-y-auto space-y-2 pr-1">
                  {activeJob.voiceClips.map((clip) => (
                    <div
                      key={clip.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] px-3 py-2.5 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                        <span className="font-bold text-amber-600 dark:text-amber-400">
                          ID {clip.id}
                        </span>
                        <span
                          className={`font-bold ${
                            clip.status === 'COMPLETED'
                              ? 'text-teal-600 dark:text-teal-400'
                              : clip.status === 'NEEDS_REVIEW'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-red-500'
                          }`}
                        >
                          · {clip.shortened ? 'SHORTENED' : clip.status}
                        </span>
                        {clip.engine === 'gemini_pro' ? (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-extrabold text-amber-700 dark:text-amber-300">
                            PRO AI
                          </span>
                        ) : clip.fallbackReason ? (
                          <span className="rounded bg-stone-200/80 dark:bg-slate-800 px-1.5 py-0.5 text-[9px] font-bold text-stone-600 dark:text-slate-400">
                            FALLBACK
                          </span>
                        ) : null}
                        <span className="text-stone-500 dark:text-slate-400">
                          Slot {(clip.targetDurationMs / 1000).toFixed(1)}s · Clip{' '}
                          {(clip.actualDurationMs / 1000).toFixed(1)}s · {clip.speedApplied.toFixed(2)}x
                        </span>
                        {clip.errorMessage && (
                          <span className="text-amber-600 dark:text-amber-400">{clip.errorMessage}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {clip.audioUrl && (
                          <audio controls preload="none" src={clip.audioUrl} className="h-7 w-40" />
                        )}
                        <button
                          type="button"
                          disabled={isJobRunning}
                          onClick={() => handleGenerateVoices([clip.id])}
                          className="rounded-lg border border-stone-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold cursor-pointer hover:bg-stone-100 dark:hover:bg-slate-800"
                        >
                          Regen
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* SCREEN 5: STEP 5 · PREVIEW, EDIT, RENDER, EXPORT & SHARE         */}
        {/* ================================================================ */}
        {activeScreen === 'render' && activeJob && (
          <div className="space-y-4">
            {renderSubScreenHeader(
              'Step 5 · Render & Export',
              <button
                type="button"
                onClick={() => patchJobSettings({ editSettings: editSettingsDraft })}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111720] px-3 text-xs font-bold text-stone-800 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Save className="size-3.5 text-teal-500" />
                <span>Save Edits</span>
              </button>
            )}

            {/* Full Paid Mod Live Preview & Video Edit Studio */}
            <DubVideoEditStudio
              uiLang={uiLang}
              isFreeTier={isFreeTier}
              onUpgradeClick={onNavigateToWallet}
              videoFileUrl={effectiveSourceVideoUrl || null}
              voiceoverAudioUrl={activeJob.masterNarrationUrl || null}
              videoDurationSec={Math.max(1, Math.round((activeJob.inspection?.durationMs || 60000) / 1000))}
              script={scriptDraft}
              editSettings={editSettingsDraft}
              onChangeEditSettings={setEditSettingsDraft}
              onSaveEdits={() => patchJobSettings({ editSettings: editSettingsDraft })}
              onPrimaryContinue={() => handleStartRender(false)}
              primaryContinueKind="render"
              primaryContinueLabel={
                activeJob.currentStage === 'render' && isJobRunning
                  ? `Rendering (${activeJob.progress}%)...`
                  : uiLang === 'my'
                    ? 'Edit အကုန်ထည့်ပြီး Render ထုတ်မည်'
                    : 'Render Final Video'
              }
              disabled={busyAction === 'render' || isJobRunning}
              isRendering={activeJob.currentStage === 'render' && isJobRunning}
              renderProgress={activeJob.progress || 0}
              renderMessage={activeJob.keyStatusSummary || ''}
            />

            {/* Render & Export Card */}
            <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
              {/* Auto-Cut Recap Mode Toggle right above Render */}
              <div className="rounded-xl border border-teal-500/30 bg-teal-500/[0.06] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2 min-w-0">
                  <Scissors className="size-4 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-stone-900 dark:text-white">
                      {uiLang === 'my'
                        ? 'Auto-Cut Recap Mode (အခန်းလွတ် Auto ဖြတ်မည်)'
                        : 'Auto-Cut Recap Mode (Voice-First Smart Cut)'}
                    </p>
                    <p className="text-[11px] text-stone-500 dark:text-slate-400">
                      {uiLang === 'my'
                        ? 'ဖွင့်ပြီး Render နှိပ်ရင် စကားမပြောတဲ့အချိန်တွေဖြတ်ပြီး Voice + Video + Subtitle ကွက်တိထုတ်ပေးပါမယ်'
                        : 'Cuts silent gaps and syncs every video clip 1:1 to voice duration & subtitles on render'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(editSettingsDraft.autoCutRecap)}
                  data-testid="dub-render-autocut-switch"
                  disabled={busyAction === 'render' || isJobRunning}
                  onClick={() => {
                    playUiSound('select');
                    setEditSettingsDraft((prev) => ({
                      ...prev,
                      autoCutRecap: !prev.autoCutRecap
                    }));
                  }}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer disabled:opacity-50 ${
                    editSettingsDraft.autoCutRecap ? 'bg-teal-500' : 'bg-stone-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none block size-5.5 rounded-full bg-white shadow-sm transition-transform ${
                      editSettingsDraft.autoCutRecap ? 'translate-x-5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={busyAction === 'render' || isJobRunning}
                  onClick={() => handleStartRender(false)}
                  className="flex-1 min-w-[200px] h-12 inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-400 hover:brightness-105 px-5 text-sm font-extrabold text-slate-950 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                >
                  {activeJob.currentStage === 'render' && isJobRunning ? (
                    <Loader2 className="size-4.5 animate-spin" />
                  ) : (
                    <Film className="size-4.5" />
                  )}
                  <span>
                    {activeJob.currentStage === 'render' && isJobRunning
                      ? `Rendering (${activeJob.progress}%)...`
                      : 'Render Final Video'}
                  </span>
                </button>

                {(activeJob.partPlan || []).some((p) => p.status === 'FAILED') && (
                  <button
                    type="button"
                    disabled={isJobRunning}
                    onClick={() => handleStartRender(true)}
                    className="inline-flex h-12 items-center gap-1.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 text-xs font-bold text-amber-700 dark:text-amber-300 cursor-pointer"
                  >
                    <RotateCw className="size-3.5" />
                    <span>Retry Failed Parts</span>
                  </button>
                )}

                {isJobRunning && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleJobControl('pause')}
                      className="inline-flex h-12 items-center gap-1.5 rounded-2xl border border-stone-200 dark:border-slate-700 px-4 text-xs font-semibold cursor-pointer"
                    >
                      <Pause className="size-3.5" />
                      <span>Pause</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleJobControl('cancel')}
                      className="inline-flex h-12 items-center gap-1.5 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 text-xs font-semibold text-red-500 cursor-pointer"
                    >
                      <Square className="size-3.5" />
                      <span>Cancel</span>
                    </button>
                  </>
                )}
              </div>

              {/* Progress Bar */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-stone-500 dark:text-slate-400">
                  <span>
                    Stage: {activeJob.currentStage} · Status: {activeJob.status}
                  </span>
                  <span>{activeJob.progress}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-teal-500 to-amber-500 transition-all duration-300"
                    style={{ width: `${Math.max(0, Math.min(100, activeJob.progress || 0))}%` }}
                  />
                </div>
              </div>

              {/* Long-Video Part Checkpoints */}
              {activeJob.partPlan && activeJob.partPlan.length > 1 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                  {activeJob.partPlan.map((part) => (
                    <div
                      key={part.partIndex}
                      className="rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#151C26] p-3 flex items-center justify-between"
                    >
                      <div>
                        <p className="font-bold">Part {part.partIndex + 1}</p>
                        <p className="font-mono text-[10px] tabular-nums text-stone-500">
                          {formatMsShort(part.startMs)} → {formatMsShort(part.endMs)}
                        </p>
                      </div>
                      <span
                        className={`font-mono text-[10px] font-bold ${
                          part.verified
                            ? 'text-teal-600 dark:text-teal-400'
                            : part.status === 'FAILED'
                              ? 'text-red-500'
                              : 'text-stone-500'
                        }`}
                      >
                        {part.verified ? 'VERIFIED' : part.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Export / Download / Share Row */}
              <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-stone-200/80 dark:border-slate-800">
                <button
                  type="button"
                  disabled={!activeJob.outputMp4Url || mp4DownloadPct > 0}
                  onClick={handleDownloadMp4}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-4 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
                >
                  <Download className="size-4" />
                  <span>
                    {mp4DownloadPct > 0
                      ? `Downloading (${mp4DownloadPct}%)`
                      : 'Download Verified MP4'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={scriptDraft.length === 0}
                  onClick={() => handleDownloadSubtitle('srt')}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#161E29] px-3.5 text-xs font-bold text-stone-800 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <Download className="size-3.5" />
                  <span>Export SRT</span>
                </button>
                <button
                  type="button"
                  disabled={scriptDraft.length === 0}
                  onClick={() => handleDownloadSubtitle('vtt')}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#161E29] px-3.5 text-xs font-bold text-stone-800 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <Download className="size-3.5" />
                  <span>Export VTT</span>
                </button>
                <button
                  type="button"
                  disabled={!activeJob.outputMp4Url}
                  onClick={handleShareOutput}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 text-xs font-bold text-amber-800 dark:text-amber-300 disabled:opacity-40 cursor-pointer"
                >
                  <Share2 className="size-3.5" />
                  <span>Share</span>
                </button>
              </div>

              {effectiveOutputMp4Url && (
                <div className="rounded-xl border border-teal-500/30 bg-teal-500/[0.05] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-teal-700 dark:text-teal-300 flex items-center gap-1.5">
                      <CheckCircle2 className="size-4" />
                      <span>
                        Final Verified MP4 Ready
                        {activeJob.editSettings?.autoCutRecap &&
                        activeJob.inspection?.durationMs &&
                        activeJob.outputDurationMs
                          ? ` · Auto-Cut (${formatClockBadge(activeJob.inspection.durationMs)} → ${formatClockBadge(activeJob.outputDurationMs)})`
                          : ''}
                      </span>
                    </p>
                    {activeJob.r2OutputKey && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-teal-500/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-bold text-teal-700 dark:text-teal-300">
                        <Zap className="size-3" />
                        Cloudflare R2
                      </span>
                    )}
                  </div>
                  <video
                    controls
                    playsInline
                    src={effectiveOutputMp4Url}
                    onError={() => {
                      if (
                        activeJob.r2OutputUrl &&
                        effectiveOutputMp4Url === activeJob.r2OutputUrl &&
                        !r2PreviewFallbackJobIds[activeJob.jobId]
                      ) {
                        setR2PreviewFallbackJobIds((prev) => ({ ...prev, [activeJob.jobId]: true }));
                      }
                    }}
                    className="w-full max-h-80 rounded-xl bg-black"
                  />
                </div>
              )}

              {activeJob.logs && activeJob.logs.length > 0 && (
                <details className="rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] p-3 text-[11px]">
                  <summary className="cursor-pointer font-bold text-stone-600 dark:text-slate-300 flex items-center gap-1.5">
                    <Clock className="size-3.5" />
                    <span>Pipeline Activity Log ({activeJob.logs.length})</span>
                  </summary>
                  <div className="mt-2 max-h-40 overflow-y-auto space-y-1 font-mono text-[10px] text-stone-500 dark:text-slate-400">
                    {activeJob.logs.slice(-25).map((entry, i) => (
                      <div key={i}>{entry}</div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </div>
        )}
      </div>
      )}
    </div>
  );
};
