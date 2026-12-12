import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cloud,
  Copy,
  Crown,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Square,
  Subtitles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2
} from 'lucide-react';
import {
  FREE_DAILY_VIDEO_LIMIT,
  FREE_MAX_DURATION_SEC,
  PRO_DUB_VIDEO_MAX_MINUTES,
  VOICE_OPTIONS,
  formatDuration,
  formatVoiceLineProgressLabel,
  getClientAuthHeaders,
  getMaxGeminiApiKeysForTier,
  getUserGeminiKeysPayload,
  getVoicePreviewSampleText,
  isDurationAllowedForTier,
  isVoiceAllowedInMode,
  type UserPlanTier,
  type VoiceOptionMeta
} from '../utils/recapEngine';
import {
  fetchR2PublicStatus,
  uploadSrtToR2Direct,
  uploadVideoDirect,
  type R2PublicStatus
} from '../utils/r2ClientUpload';
import { downloadVerifiedMp4File } from '../utils/mp4Download';
import { playUiSound } from '../utils/soundEffects';
import {
  DEFAULT_DUB_EDIT_SETTINGS,
  DEFAULT_DUB_VOICE_CONFIG,
  sanitizeDubEditSettingsForTier,
  type DubEditSettings,
  type DubScriptSegment,
  type DubVideoRecapJobRecord,
  type DubVoiceClipRecord
} from '../dubVideoRecap/types';
import {
  EXAMPLE_MYANMAR_SRT_SAMPLE,
  MASTER_MYANMAR_SRT_RECAP_PROMPT,
  formatMsToSrtTimestamp,
  formatSegmentsBackToSrt,
  parseSrtToDubScriptSegments,
  sanitizeMyanmarTtsSrtText
} from '../dubVideoRecap/srtPromptStudio';
import {
  POST_RENDER_RATIO_OPTIONS,
  POST_RENDER_THUMB_DURATIONS,
  applyPostRenderAspectRatio,
  applyPostRenderIntroThumbnail,
  buildPostRenderExportBaseName
} from '../dubVideoRecap/postRenderSettings';
import { DubVideoEditStudio } from './DubVideoEditStudio';

interface PublicStudioJob extends Omit<DubVideoRecapJobRecord, 'voiceClips' | 'partPlan'> {
  sourceVideoStreamUrl?: string;
  masterNarrationUrl?: string;
  outputMp4Url?: string;
  r2OutputKey?: string;
  r2OutputUrl?: string;
  storageMode?: 'r2_direct' | 'local_stream';
  outputSrtUrl?: string;
  outputVttUrl?: string;
  voiceClips: Array<DubVoiceClipRecord & { audioUrl?: string }>;
}

export interface SrtPromptDubStudioPageProps {
  uiLang: 'my' | 'en';
  userTier?: UserPlanTier;
  isOwnerAdmin?: boolean;
  freeRemaining?: number;
  freeLimit?: number;
  onFreeUsageConsumed?: (remaining?: number) => void;
  onBack: () => void;
  onNavigateToWallet?: () => void;
  onJobCreatedOrUpdated?: (job: PublicStudioJob) => void;
}

type StudioSubScreen = 'hub' | 'import' | 'edit' | 'srt' | 'voice' | 'render';
type HubStepStatus = 'completed' | 'running' | 'waiting' | 'locked' | 'failed';
type VoiceTierFilter = 'free' | 'pro';
type PipelinePhase = 'idle' | 'importing_srt' | 'generating_voice' | 'rendering_video' | 'completed' | 'error';

function stripExtension(name: string): string {
  return String(name || 'Untitled Project').replace(/\.[^/.]+$/, '');
}

function formatBytesHuman(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatClockBadge(ms: number): string {
  const totalSec = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

async function copyTextSafe(text: string): Promise<boolean> {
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

async function resizeThumbnailToJpeg(file: File): Promise<string> {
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

export const SrtPromptDubStudioPage: React.FC<SrtPromptDubStudioPageProps> = ({
  uiLang,
  userTier = 'pro-max',
  isOwnerAdmin = false,
  freeRemaining,
  freeLimit,
  onFreeUsageConsumed,
  onBack,
  onNavigateToWallet,
  onJobCreatedOrUpdated
}) => {
  const isMy = uiLang === 'my';
  const isFreeTier = !isOwnerAdmin && userTier === 'free';
  const effectiveFreeLimit = Math.max(1, freeLimit ?? FREE_DAILY_VIDEO_LIMIT);
  const effectiveFreeRemaining = Math.max(0, freeRemaining ?? effectiveFreeLimit);
  const isProSevenMinCapped = !isOwnerAdmin && userTier === 'pro';
  const maxTierGeminiKeys = isOwnerAdmin ? 10 : getMaxGeminiApiKeysForTier(userTier);

  // Navigation (Matches Dub Video — RECAP LONG Hub-and-Spoke architecture)
  const [subScreen, setSubScreen] = useState<StudioSubScreen>('hub');

  // Cloudflare R2 Live Status
  const [r2Status, setR2Status] = useState<R2PublicStatus | null>(null);
  const [r2SrtKey, setR2SrtKey] = useState<string | null>(null);
  const [r2PreviewFallback, setR2PreviewFallback] = useState<boolean>(false);

  // Project & Video Import state
  const [studioJob, setStudioJob] = useState<PublicStudioJob | null>(null);
  const [projectNameInput, setProjectNameInput] = useState<string>('');
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [uploadingVideo, setUploadingVideo] = useState<boolean>(false);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [uploadDetail, setUploadDetail] = useState<string>('');
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const srtFileInputRef = useRef<HTMLInputElement | null>(null);
  const importThumbInputRef = useRef<HTMLInputElement | null>(null);

  // Full Paid Mod Edit Settings (100% shared with DubVideoEditStudio + Intro Thumbnail)
  const [editSettingsDraft, setEditSettingsDraft] = useState<DubEditSettings>(() => ({
    ...DEFAULT_DUB_EDIT_SETTINGS,
    muteOriginalAudio: true,
    originalAudioVolume: 0,
    burnInSubtitles: true
  }));
  const [savingEdits, setSavingEdits] = useState<boolean>(false);

  // Prompt & SRT State
  const [copiedPrompt, setCopiedPrompt] = useState<boolean>(false);
  const [promptExpanded, setPromptExpanded] = useState<boolean>(false);
  const [srtText, setSrtText] = useState<string>('');
  const [autoSanitizeTts, setAutoSanitizeTts] = useState<boolean>(true);
  const [showCueEditor, setShowCueEditor] = useState<boolean>(false);

  // Microsoft Free AI & Pro Voice State
  const [voiceTab, setVoiceTab] = useState<VoiceTierFilter>('free');
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>('male'); // Microsoft my-MM-ThihaNeural
  const [voiceRatePct, setVoiceRatePct] = useState<number>(0);
  const [voicePitchHz, setVoicePitchHz] = useState<number>(0);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Pipeline & Export State
  const [phase, setPhase] = useState<PipelinePhase>('idle');
  const [phaseMessage, setPhaseMessage] = useState<string>('');
  const [pipelinePct, setPipelinePct] = useState<number>(0);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [downloadingMp4, setDownloadingMp4] = useState<boolean>(false);
  const [postRenderUpdatedTag, setPostRenderUpdatedTag] = useState<string | null>(null);
  const [renderRevision, setRenderRevision] = useState<number>(0);
  const postRenderThumbInputRef = useRef<HTMLInputElement | null>(null);
  const abortPollRef = useRef<boolean>(false);

  const apiFetch = useCallback(async (url: string, init?: RequestInit) => {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...getClientAuthHeaders(),
        ...(init?.headers || {})
      },
      credentials: 'same-origin'
    });
    const text = await res.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: text || `HTTP ${res.status}` };
    }
    return { res, data };
  }, []);

  // Load live Cloudflare R2 status on mount
  useEffect(() => {
    let active = true;
    void fetchR2PublicStatus().then((st) => {
      if (active) setR2Status(st);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isFreeTier) return;
    setVoiceTab('free');
    setSelectedVoiceId((prev) => (isVoiceAllowedInMode(prev, true) ? prev : 'male'));
    setEditSettingsDraft((prev) => sanitizeDubEditSettingsForTier(prev, true));
  }, [isFreeTier]);

  useEffect(() => {
    return () => {
      abortPollRef.current = true;
      if (localVideoUrl) {
        try {
          URL.revokeObjectURL(localVideoUrl);
        } catch {}
      }
      if (previewAudioRef.current) {
        try {
          previewAudioRef.current.pause();
        } catch {}
      }
    };
  }, [localVideoUrl]);

  // Live parsed SRT preview
  const parsedSrt = useMemo(
    () => parseSrtToDubScriptSegments(srtText, { sanitizeForTts: autoSanitizeTts }),
    [srtText, autoSanitizeTts]
  );

  const freeVoices = useMemo(() => VOICE_OPTIONS.filter((v) => v.tier === 'free'), []);
  const proVoices = useMemo(() => VOICE_OPTIONS.filter((v) => v.tier === 'pro'), []);
  const visibleVoices = voiceTab === 'free' ? freeVoices : proVoices;

  const selectedVoice = useMemo(
    () => VOICE_OPTIONS.find((v) => v.id === selectedVoiceId) || freeVoices[0] || VOICE_OPTIONS[0],
    [selectedVoiceId, freeVoices]
  );

  const isRunning =
    phase === 'importing_srt' || phase === 'generating_voice' || phase === 'rendering_video';

  const effectiveOutputMp4Url = useMemo(() => {
    if (!studioJob) return null;
    if (studioJob.r2OutputUrl && !r2PreviewFallback) return studioJob.r2OutputUrl;
    return studioJob.outputMp4Url || null;
  }, [studioJob, r2PreviewFallback]);

  const hubVideoUrl =
    effectiveOutputMp4Url || localVideoUrl || studioJob?.sourceVideoStreamUrl || null;

  const editSummaryParts = useMemo(() => {
    const parts: string[] = [
      editSettingsDraft.aspectRatio === 'original' ? 'Original Ratio' : editSettingsDraft.aspectRatio
    ];
    if (editSettingsDraft.introThumbnail?.enabled && editSettingsDraft.introThumbnail?.dataUrl) {
      parts.push(`Thumbnail ${(editSettingsDraft.introThumbnail.durationSec ?? 1.5).toFixed(1)}s`);
    }
    if (editSettingsDraft.burnInSubtitles) {
      parts.push('Ratio-Safe Subtitles');
    }
    if (editSettingsDraft.blurEnabled || editSettingsDraft.coverSubtitleBand?.enabled) {
      parts.push('Blur ON');
    }
    if (editSettingsDraft.colorShift) {
      parts.push('CapCut FX');
    }
    if (editSettingsDraft.brandLogo?.enabled || editSettingsDraft.watermarkConfig?.enabled) {
      parts.push('Brand');
    }
    if (editSettingsDraft.autoCutRecap) {
      parts.push('Auto-Cut');
    }
    return parts;
  }, [editSettingsDraft]);

  const r2Configured = !isFreeTier && Boolean(r2Status?.configured || studioJob?.storageMode === 'r2_direct');

  // ---- Save Paid Mod Edit Settings to server job (if created) ----
  const saveEditSettingsToServer = useCallback(
    async (nextSettings?: DubEditSettings, silent = false) => {
      const rawSettings = nextSettings || editSettingsDraft;
      const payloadSettings = isFreeTier
        ? sanitizeDubEditSettingsForTier(rawSettings, true)
        : rawSettings;
      if (!studioJob) {
        if (!silent) {
          playUiSound('success');
          setBanner({
            kind: 'ok',
            text: isMy
              ? 'Paid Mod Edit ဆက်တင်များ မှတ်သားပြီးပါပြီ (ဗီဒီယိုတင်ပြီးတာနဲ့ အလိုလိုပါဝင်ပါမည်)။'
              : 'Saved Paid Mod edit settings locally — they will apply automatically once you upload a video.'
          });
        }
        return true;
      }

      setSavingEdits(true);
      try {
        const { res, data } = await apiFetch(
          `/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/settings`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              executionMode: 'manual',
              voiceConfig: {
                ...DEFAULT_DUB_VOICE_CONFIG,
                voiceId: selectedVoice.id,
                engine: selectedVoice.tier === 'pro' ? 'gemini_pro' : 'edge_neural',
                baseRatePct: voiceRatePct,
                pitchHz: voicePitchHz
              },
              editSettings: payloadSettings
            })
          }
        );
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || 'Failed to save Paid Mod edit settings.');
        }
        if (data.job) {
          setStudioJob(data.job);
          onJobCreatedOrUpdated?.(data.job);
        }
        if (!silent) {
          playUiSound('success');
          setBanner({
            kind: 'ok',
            text: isMy
              ? 'Paid Mod Video Edit နှင့် Thumbnail ဆက်တင်များ သိမ်းဆည်းပြီးပါပြီ။'
              : 'Saved Paid Mod edit & thumbnail settings.'
          });
        }
        return true;
      } catch (err) {
        playUiSound('blocked');
        setBanner({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Failed to save edit settings.'
        });
        return false;
      } finally {
        setSavingEdits(false);
      }
    },
    [
      apiFetch,
      editSettingsDraft,
      isMy,
      onJobCreatedOrUpdated,
      selectedVoice.id,
      selectedVoice.tier,
      studioJob,
      voicePitchHz,
      voiceRatePct
    ]
  );

  // ---- Step 1: Upload Video (Cloudflare R2 Direct with automatic Local Stream fallback) ----
  const handleSelectVideoFile = async (file: File | null) => {
    if (!file) return;
    setBanner(null);

    if (isFreeTier && effectiveFreeRemaining <= 0) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: isMy
          ? `ယနေ့ Free Mode ပမာဏ (${effectiveFreeLimit}/${effectiveFreeLimit} ပုဒ်) ပြည့်သွားပါပြီ။ ဆက်သုံးရန် Paid Plan ဝယ်ယူပါ။`
          : `Daily Free Mode quota (${effectiveFreeLimit}/${effectiveFreeLimit}) reached. Upgrade to continue.`
      });
      return;
    }

    const previewBlobUrl = URL.createObjectURL(file);
    try {
      const probedDurationSec = await new Promise<number>((resolve) => {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.src = previewBlobUrl;
        v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? v.duration : 0);
        v.onerror = () => resolve(0);
      });
      if (isFreeTier && !isDurationAllowedForTier(probedDurationSec, isFreeTier ? 'free' : 'pro')) {
        URL.revokeObjectURL(previewBlobUrl);
        playUiSound('blocked');
        setBanner({
          kind: 'err',
          text: isMy
            ? `Free Mode တွင် ဗီဒီယို 2:30 မိနစ် (150s) အထိသာ ရပါသည် (လက်ရှိ ${formatDuration(probedDurationSec)})။ Paid Mode သို့ Upgrade လုပ်ပါ။`
            : `Selected video (${formatDuration(probedDurationSec)}) exceeds the 2:30 (${FREE_MAX_DURATION_SEC}s) Free Mode limit.`
        });
        return;
      }
      if (isProSevenMinCapped && probedDurationSec > PRO_DUB_VIDEO_MAX_MINUTES * 60 + 2) {
        URL.revokeObjectURL(previewBlobUrl);
        playUiSound('blocked');
        setBanner({
          kind: 'err',
          text: isMy
            ? `ရွေးထားသောဗီဒီယိုသည် ${PRO_DUB_VIDEO_MAX_MINUTES} မိနစ်ကျော်နေပါသည် (${formatDuration(probedDurationSec)})။ Video စဆုံးလုပ်ရန် Pro Max (45,000 MMK) သို့ Upgrade လုပ်ပါ။`
            : `Selected video (${formatDuration(probedDurationSec)}) exceeds the ${PRO_DUB_VIDEO_MAX_MINUTES}-minute Pro Plan limit. Upgrade to Pro Max for Full Video.`
        });
        return;
      }
    } catch {}

    setUploadingVideo(true);
    setUploadPct(5);
    setUploadDetail(
      isMy
        ? `"${file.name}" ကို ${r2Configured ? 'Cloudflare R2' : 'Server'} သို့ တင်နေပါသည်...`
        : `Uploading "${file.name}" via ${r2Configured ? 'Cloudflare R2' : 'Direct Stream'}...`
    );

    try {
      const uploaded = await uploadVideoDirect(
        file,
        (pct, detail) => {
          setUploadPct(Math.max(5, Math.min(92, pct)));
          if (detail) setUploadDetail(detail);
        },
        'recap',
        !isFreeTier
      );
      setUploadPct(95);
      setUploadDetail(isMy ? 'ဗီဒီယိုအချက်အလက် စစ်ဆေးနေပါသည်...' : 'Inspecting video & creating workspace...');

      const cleanTitle = projectNameInput.trim() || stripExtension(file.name);
      const { res, data } = await apiFetch('/api/dub-video-recap/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          localUploadId: uploaded.localUploadId,
          r2ObjectKey: uploaded.r2ObjectKey,
          fileName: file.name,
          projectName: cleanTitle,
          betterAutoMode: false,
          autoCutRecap: Boolean(editSettingsDraft.autoCutRecap),
          scriptStyle: 'retell',
          executionMode: 'manual',
          aiModelMode: 'manual',
          voiceId: selectedVoice.id
        })
      });

      if (!res.ok || !data?.ok || !data?.job) {
        URL.revokeObjectURL(previewBlobUrl);
        throw new Error(data?.error || 'Failed to upload video for SRT Prompt Studio.');
      }

      if (localVideoUrl) {
        try {
          URL.revokeObjectURL(localVideoUrl);
        } catch {}
      }
      const created = data.job as PublicStudioJob;
      setLocalVideoUrl(previewBlobUrl);
      setProjectNameInput(cleanTitle);
      setStudioJob(created);
      setR2PreviewFallback(false);
      setPhase('idle');
      setPipelinePct(0);
      setSubScreen('hub');

      // Immediately sync any pre-configured Paid Mod edit settings / Intro Thumbnail to the newly created job
      await apiFetch(`/api/dub-video-recap/jobs/${encodeURIComponent(created.jobId)}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          editSettings: editSettingsDraft
        })
      }).catch(() => {});

      onJobCreatedOrUpdated?.(created);
      playUiSound('success');
      setBanner({
        kind: 'ok',
        text: isMy
          ? `"${created.sourceVideoName}" တင်ပြီးပါပြီ (${uploaded.r2ObjectKey ? 'Cloudflare R2' : 'Direct Stream'}) — Paid Mod Video Edit Studio မှာ Ratio / Thumbnail ပြင်နိုင်သလို Step 2 မှ Prompt ကို Copy ယူပြီး .srt ထည့်နိုင်ပါပြီ။`
          : `Uploaded "${created.sourceVideoName}" via ${uploaded.r2ObjectKey ? 'Cloudflare R2' : 'Direct Stream'}. Customize Paid Mod Video Edits or open Step 2 for Gemini .srt.`
      });
    } catch (err) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Video upload failed.'
      });
    } finally {
      setUploadingVideo(false);
      setUploadPct(0);
      setUploadDetail('');
    }
  };

  // ---- Copy Master Prompt ----
  const handleCopyMasterPrompt = async () => {
    const ok = await copyTextSafe(MASTER_MYANMAR_SRT_RECAP_PROMPT);
    if (ok) {
      playUiSound('success');
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2600);
    } else {
      playUiSound('blocked');
      setBanner({ kind: 'err', text: 'Clipboard copy blocked. Select and copy the prompt manually.' });
    }
  };

  // ---- Upload .SRT file (preserves raw timestamps locally AND mirrors to Cloudflare R2 if configured) ----
  const handleUploadSrtFile = async (file: File | null) => {
    if (!file) return;
    try {
      const rawContent = await file.text();
      setSrtText(rawContent);
      playUiSound('success');

      // Mirror original .srt to Cloudflare R2 when configured without losing timestamps (Paid only)
      if (!isFreeTier && r2Status?.configured) {
        const uploadedSrt = await uploadSrtToR2Direct(file).catch(() => null);
        if (uploadedSrt?.r2SrtKey) {
          setR2SrtKey(uploadedSrt.r2SrtKey);
        }
      }

      setBanner({
        kind: 'ok',
        text: isMy
          ? `"${file.name}" SRT ဖိုင် ထည့်သွင်းပြီးပါပြီ${!isFreeTier && r2Status?.configured ? ' (Cloudflare R2 synced)' : ''}။`
          : `Loaded "${file.name}"${!isFreeTier && r2Status?.configured ? ' (synced to Cloudflare R2)' : ''}.`
      });
    } catch {
      setBanner({ kind: 'err', text: 'Could not read .srt file.' });
    }
  };

  const handleApplyCleanSpelling = () => {
    if (!srtText.trim()) return;
    const parsed = parseSrtToDubScriptSegments(srtText, { sanitizeForTts: true });
    if (parsed.segments.length > 0) {
      setSrtText(formatSegmentsBackToSrt(parsed.segments));
      playUiSound('success');
      setBanner({
        kind: 'ok',
        text: isMy
          ? `TTS စာလုံးပေါင်း သန့်စင်ပြီးပါပြီ (${parsed.segments.length} ကြောင်း — ယောက်ကျား/သဌေး/။)`
          : `Normalized TTS Myanmar spelling across ${parsed.segments.length} cue(s).`
      });
    } else {
      setSrtText(sanitizeMyanmarTtsSrtText(srtText));
    }
  };

  const handleInlineCueTextChange = (cueIdx: number, nextText: string) => {
    const updated: DubScriptSegment[] = parsedSrt.segments.map((seg, idx) =>
      idx === cueIdx ? { ...seg, text: nextText } : seg
    );
    setSrtText(formatSegmentsBackToSrt(updated));
  };

  const stopPreviewAudio = () => {
    if (previewAudioRef.current) {
      try {
        previewAudioRef.current.pause();
        previewAudioRef.current.currentTime = 0;
      } catch {}
      previewAudioRef.current = null;
    }
    setPlayingVoiceId(null);
  };

  const handlePreviewVoice = async (e: React.MouseEvent, voice: VoiceOptionMeta) => {
    e.stopPropagation();
    setPreviewErr(null);

    if (isFreeTier && voice.tier === 'pro') {
      playUiSound('blocked');
      setPreviewErr(
        isMy
          ? 'Paid Pro AI အသံများကို Paid Mode တွင်သာ အသုံးပြုနိုင်ပါသည်။'
          : 'Paid Pro AI voices require a Paid Plan.'
      );
      return;
    }

    if (playingVoiceId === voice.id) {
      stopPreviewAudio();
      return;
    }

    stopPreviewAudio();
    setPreviewLoadingId(voice.id);
    try {
      const geminiPayload = getUserGeminiKeysPayload(maxTierGeminiKeys);
      const sampleText = getVoicePreviewSampleText(voice.id, 'my');
      const res = await fetch('/api/recap/tts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getClientAuthHeaders()
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          voiceGender: voice.id,
          targetLanguage: 'my',
          text: sampleText,
          ttsEngine: voice.ttsEngineId,
          isFreeMode: voice.tier === 'free',
          userGeminiApiKey: geminiPayload.userGeminiApiKey,
          userGeminiApiKeys: geminiPayload.userGeminiApiKeys
        })
      });
      const data = await res.json().catch(() => ({ ok: false }));
      if (!res.ok || !data?.ok || !data?.audio_base64) {
        throw new Error(data?.error || 'Voice preview unavailable right now.');
      }
      if (voice.tier === 'pro' && data.used_pro_voice === false) {
        setPreviewErr(
          isMy
            ? 'Paid Pro AI Voice အတွက် Gemini API Key မရှိသေးတာ (သို့) Quota ပြည့်နေတာကြောင့် Microsoft Free AI အသံဖြင့် ယာယီဖွင့်ပြထားပါသည်။'
            : 'Paid Pro AI Voice fell back to Microsoft Free AI (add Gemini API Key in Settings or check quota).'
        );
      }

      const audioSrc = data.audio_base64.startsWith('data:')
        ? data.audio_base64
        : `data:audio/wav;base64,${data.audio_base64}`;
      const audio = new Audio(audioSrc);
      previewAudioRef.current = audio;
      setPlayingVoiceId(voice.id);
      audio.onended = () => setPlayingVoiceId((cur) => (cur === voice.id ? null : cur));
      audio.onerror = () => setPlayingVoiceId((cur) => (cur === voice.id ? null : cur));
      await audio.play();
    } catch (err) {
      setPreviewErr(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setPreviewLoadingId(null);
    }
  };

  // ---- Poll helper for Voice & Render background jobs ----
  const pollJobUntilStageDone = async (
    jobId: string,
    targetField: 'voiceStatus' | 'renderStatus',
    onTick: (job: PublicStudioJob) => void
  ): Promise<PublicStudioJob> => {
    abortPollRef.current = false;
    while (!abortPollRef.current) {
      await new Promise((r) => setTimeout(r, 1500));
      if (abortPollRef.current) {
        throw new Error('Cancelled by user.');
      }
      const { res, data } = await apiFetch(`/api/dub-video-recap/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok || !data?.ok || !data?.job) {
        throw new Error(data?.error || 'Failed to poll job status.');
      }
      const latest = data.job as PublicStudioJob;
      setStudioJob(latest);
      if (typeof latest.freeRemainingAfter === 'number') {
        onFreeUsageConsumed?.(latest.freeRemainingAfter);
      }
      onJobCreatedOrUpdated?.(latest);
      onTick(latest);

      const stageStatus = latest[targetField];
      if (stageStatus === 'COMPLETED') {
        return latest;
      }
      if (stageStatus === 'FAILED' || stageStatus === 'CANCELLED') {
        throw new Error(latest.errorMessage || `Stage ${stageStatus.toLowerCase()}.`);
      }
    }
    throw new Error('Cancelled.');
  };

  // ---- Run Import SRT -> Patch Full Paid Mod Edits + Voice -> Generate Voice -> Render & R2 Mirror ----
  const runPipeline = async (mode: 'voice_and_merge' | 'voice_only') => {
    setBanner(null);
    if (!studioJob) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: isMy
          ? 'ဗီဒီယိုကို အရင် Upload တင်ပေးပါ။'
          : 'Please upload a video first.'
      });
      setSubScreen('import');
      return;
    }
    if (isFreeTier && effectiveFreeRemaining <= 0 && !studioJob.freeUsageRecorded) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: isMy
          ? `ယနေ့ Free Mode ပမာဏ (${effectiveFreeLimit}/${effectiveFreeLimit} ပုဒ်) ပြည့်သွားပါပြီ။`
          : `Daily Free Mode quota (${effectiveFreeLimit}/${effectiveFreeLimit}) reached.`
      });
      return;
    }
    if (parsedSrt.segments.length === 0) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: isMy
          ? 'Step 2 မှာ Gemini ဘာသာပြန်ပေးထားတဲ့ .srt စာသားကို အရင် Paste လုပ်ပေးပါ။'
          : 'Please paste a valid .srt subtitle script in Step 2 first.'
      });
      setSubScreen('srt');
      return;
    }

    try {
      // 1. Import parsed SRT into the job
      setPhase('importing_srt');
      setPipelinePct(12);
      setPhaseMessage(
        isMy
          ? `SRT စာကြောင်း ${parsedSrt.segments.length} ကြောင်း ထည့်သွင်းနေပါသည်...`
          : `Importing ${parsedSrt.segments.length} SRT cue(s)...`
      );

      const importRes = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/srt/import`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            srtText,
            sanitizeForTts: autoSanitizeTts
          })
        }
      );
      if (!importRes.res.ok || !importRes.data?.ok) {
        throw new Error(importRes.data?.error || 'Failed to import SRT into project.');
      }
      if (importRes.data.job) {
        setStudioJob(importRes.data.job);
      }

      // 2. Patch full Paid Mod edit settings (including Intro Thumbnail, Ratio, Blur, Watermark, FX) + Voice config
      setPipelinePct(20);
      const saved = await saveEditSettingsToServer(editSettingsDraft, true);
      if (!saved) {
        throw new Error('Failed to save Paid Mod edit and voice settings.');
      }

      // 3. Start Burmese AI Voice generation
      setPhase('generating_voice');
      setPipelinePct(28);
      setPhaseMessage(
        isMy
          ? `${selectedVoice.nameMy.split('·')[0].trim()} ဖြင့် အသံသွင်းနေပါသည်...`
          : `Generating voiceover with ${selectedVoice.nameEn.split('·')[0].trim()}...`
      );

      const geminiPayload = getUserGeminiKeysPayload(maxTierGeminiKeys);
      const voiceStart = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/voice/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enableAutoShorten: false,
            settingsGeminiKey: geminiPayload.userGeminiApiKey || undefined,
            settingsGeminiKeys: geminiPayload.userGeminiApiKeys
          })
        }
      );
      if (!voiceStart.res.ok || !voiceStart.data?.ok) {
        throw new Error(voiceStart.data?.error || 'Failed to start voice generation.');
      }

      const afterVoice = await pollJobUntilStageDone(studioJob.jobId, 'voiceStatus', (latest) => {
        const doneClips =
          typeof latest.voiceDoneCount === 'number'
            ? latest.voiceDoneCount
            : (latest.voiceClips || []).filter(
                (c) => c.status === 'COMPLETED' || c.status === 'NEEDS_REVIEW'
              ).length;
        const total = Math.max(
          1,
          typeof latest.voiceTotalCount === 'number' && latest.voiceTotalCount > 0
            ? latest.voiceTotalCount
            : latest.script?.length || parsedSrt.segments.length
        );
        const pct =
          mode === 'voice_only'
            ? 28 + Math.round((doneClips / total) * 70)
            : 28 + Math.round((doneClips / total) * 34);
        setPipelinePct(Math.min(mode === 'voice_only' ? 98 : 62, pct));
        setPhaseMessage(formatVoiceLineProgressLabel(doneClips, total, uiLang));
      });

      if (mode === 'voice_only') {
        setPhase('completed');
        setPipelinePct(100);
        setPhaseMessage(
          isMy ? 'မြန်မာအသံသွင်းပြီးပါပြီ — နားထောင်စစ်ဆေးနိုင်ပါပြီ။' : 'Voice narration ready!'
        );
        playUiSound('success');
        setBanner({
          kind: 'ok',
          text: isMy
            ? `အသံဖိုင် ${afterVoice.voiceClips.length} ပိုင်း သွင်းပြီးပါပြီ။ Step 4 မှာ Final MP4 တွဲထုတ်နိုင်ပါပြီ။`
            : `Generated ${afterVoice.voiceClips.length} voice clips. Continue to Step 4 to merge final MP4.`
        });
        return;
      }

      // 4. Mute original audio, apply Paid Mod edits + Intro Thumbnail + Ratio-safe Subtitles & mirror to Cloudflare R2
      setPhase('rendering_video');
      setPipelinePct(66);
      setPhaseMessage(
        isMy
          ? editSettingsDraft.muteOriginalAudio
            ? 'မှုရင်းအသံဖျောက်ပြီး Paid Mod Edit + Voice တွဲထုတ်နေပါသည်...'
            : 'Paid Mod Edit + Voice တွဲထုတ်နေပါသည်...'
          : editSettingsDraft.muteOriginalAudio
            ? 'Muting original audio and rendering Paid Mod MP4...'
            : 'Rendering Paid Mod MP4...'
      );

      const renderStart = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/render`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retryFailedPartsOnly: false })
        }
      );
      if (!renderStart.res.ok || !renderStart.data?.ok) {
        throw new Error(renderStart.data?.error || 'Failed to start final MP4 merge.');
      }

      const afterRender = await pollJobUntilStageDone(studioJob.jobId, 'renderStatus', (latest) => {
        const mapped = Math.max(66, Math.min(99, latest.progress || 70));
        setPipelinePct(mapped);
        setPhaseMessage(
          latest.keyStatusSummary ||
            (isMy ? `Final MP4 တွဲထုတ်နေပါသည် (${mapped}%)...` : `Rendering final MP4 (${mapped}%)...`)
        );
      });

      setR2PreviewFallback(false);
      setPhase('completed');
      setPipelinePct(100);
      setPhaseMessage(
        isMy
          ? 'ပြီးစီးပါပြီ — Final MP4 ကို ကြည့်ရှုပြီး Download ဆွဲနိုင်ပါပြီ။'
          : 'Final MP4 ready to download!'
      );
      playUiSound('success');
      setBanner({
        kind: 'ok',
        text: isMy
          ? `"${afterRender.sourceVideoName}" ကို အောင်မြင်စွာ တွဲထုတ်ပြီးပါပြီ${afterRender.r2OutputKey ? ' (Cloudflare R2 Ready)' : ''}။`
          : `Rendered "${afterRender.sourceVideoName}" successfully${afterRender.r2OutputKey ? ' (Cloudflare R2 Ready)' : ''}.`
      });
    } catch (err) {
      playUiSound('blocked');
      setPhase('error');
      const msg = err instanceof Error ? err.message : 'Pipeline error.';
      setPhaseMessage(msg);
      setBanner({ kind: 'err', text: msg });
    }
  };

  const handleCancelRunning = async () => {
    abortPollRef.current = true;
    if (studioJob) {
      try {
        await apiFetch(`/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel' })
        });
      } catch {}
    }
    setPhase('idle');
    setPhaseMessage('');
    setPipelinePct(0);
    setBanner({ kind: 'info', text: isMy ? 'လုပ်ဆောင်မှုကို ရပ်တန့်လိုက်ပါပြီ။' : 'Cancelled.' });
  };

  const handlePostRenderThumbnailFile = async (file: File | null) => {
    if (!file) return;
    try {
      const dataUrl = await resizeThumbnailToJpeg(file);
      setEditSettingsDraft((prev) =>
        applyPostRenderIntroThumbnail(prev, {
          enabled: true,
          dataUrl
        })
      );
      setPostRenderUpdatedTag(null);
      playUiSound('success');
      setBanner({
        kind: 'ok',
        text: isMy
          ? 'Cover Thumbnail ပုံထည့်ပြီးပါပြီ — "Video ပြန်ထုတ်မည်" ကိုနှိပ်ပြီး ရှေ့ဆုံး 0:00 မှာ ထည့်သွင်းနိုင်ပါပြီ။'
          : 'Cover thumbnail loaded — click Apply & Re-Render to prepend it at 0:00.'
      });
    } catch (err) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Thumbnail image could not be loaded.'
      });
    }
  };

  // ---- Fast Post-Render Re-Render (Ratio + 0:00 Cover Thumbnail WITHOUT re-generating Voice!) ----
  const handlePostRenderApply = async () => {
    if (!studioJob || isRunning) return;

    // If user toggled Cover Thumbnail ON without choosing an image yet, prompt gently
    if (editSettingsDraft.introThumbnail?.enabled && !editSettingsDraft.introThumbnail?.dataUrl) {
      playUiSound('blocked');
      setBanner({
        kind: 'err',
        text: isMy
          ? 'Video ရှေ့ဆုံး Cover Thumbnail ဖွင့်ထားပါသည် — ကျေးဇူးပြု၍ Thumbnail ပုံအရင်ရွေးပါ (သို့မဟုတ် ပိတ်ထားပါ)။'
          : 'Cover Thumbnail is enabled — please upload an image first or toggle it off.'
      });
      return;
    }

    // If master narration is missing for any reason, run the full voice + merge pipeline
    if (!studioJob.masterNarrationUrl) {
      await runPipeline('voice_and_merge');
      return;
    }

    setBanner(null);
    abortPollRef.current = false;

    const ratioLabel =
      editSettingsDraft.aspectRatio === 'original' ? 'Original' : editSettingsDraft.aspectRatio;
    const hasThumb = Boolean(
      editSettingsDraft.introThumbnail?.enabled && editSettingsDraft.introThumbnail?.dataUrl
    );
    const thumbSec = (editSettingsDraft.introThumbnail?.durationSec ?? 1.5).toFixed(1);

    try {
      setPhase('rendering_video');
      setPipelinePct(15);
      setPhaseMessage(
        isMy
          ? `Ratio (${ratioLabel})${hasThumb ? ` + Cover Thumbnail (${thumbSec}s)` : ''} ဆက်တင် သိမ်းဆည်းနေပါသည်...`
          : `Saving Ratio (${ratioLabel})${hasThumb ? ` + Cover (${thumbSec}s)` : ''} settings...`
      );

      const saved = await saveEditSettingsToServer(editSettingsDraft, true);
      if (!saved) {
        throw new Error('Failed to save updated Ratio & Cover Thumbnail settings.');
      }

      setPipelinePct(30);
      setPhaseMessage(
        isMy
          ? `အသံမပြောင်းဘဲ Ratio (${ratioLabel})${hasThumb ? ` + ရှေ့ဆုံး Cover (${thumbSec}s)` : ''} ဖြင့် Video အမြန်ပြန်ထုတ်နေပါသည်...`
          : `Fast re-rendering MP4 with ${ratioLabel}${hasThumb ? ` + ${thumbSec}s Cover` : ''} (keeping existing voice)...`
      );

      const renderStart = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/render`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retryFailedPartsOnly: false })
        }
      );
      if (!renderStart.res.ok || !renderStart.data?.ok) {
        throw new Error(renderStart.data?.error || 'Failed to start post-render MP4 update.');
      }

      const afterRender = await pollJobUntilStageDone(studioJob.jobId, 'renderStatus', (latest) => {
        const raw = Number(latest.progress || 85);
        // Map backend 82..100 render range cleanly into 35..99% for post-render progress feedback
        const mapped = Math.max(35, Math.min(99, raw >= 82 ? 35 + Math.round(((raw - 82) / 18) * 64) : raw));
        setPipelinePct(mapped);
        setPhaseMessage(
          latest.keyStatusSummary ||
            (isMy
              ? `Ratio (${ratioLabel})${hasThumb ? ' + Cover' : ''} Video ပြန်ထုတ်နေပါသည် (${mapped}%)...`
              : `Re-rendering MP4 (${mapped}%)...`)
        );
      });

      setR2PreviewFallback(false);
      setRenderRevision((r) => r + 1);
      const tagParts = [ratioLabel];
      if (hasThumb) tagParts.push(`Cover ${thumbSec}s`);
      setPostRenderUpdatedTag(tagParts.join(' · '));
      setPhase('completed');
      setPipelinePct(100);
      setPhaseMessage(
        isMy
          ? `ပြီးစီးပါပြီ — ${tagParts.join(' + ')} ဖြင့် Video အသစ် အသင့်ဖြစ်ပါပြီ။ ယခု Download ပြန်ဆွဲနိုင်ပါပြီ။`
          : `Updated MP4 ready (${tagParts.join(' + ')}) — ready to download!`
      );
      playUiSound('success');
      setBanner({
        kind: 'ok',
        text: isMy
          ? `${tagParts.join(' + ')} ဖြင့် Video အသစ် ပြန်ထုတ်ပြီးပါပြီ${afterRender.r2OutputKey ? ' (Cloudflare R2 Ready)' : ''} — ယခု Download ဆွဲနိုင်ပါပြီ။`
          : `Re-rendered MP4 with ${tagParts.join(' + ')} — ready to download!`
      });
    } catch (err) {
      playUiSound('blocked');
      setPhase('error');
      const msg = err instanceof Error ? err.message : 'Post-render update failed.';
      setPhaseMessage(msg);
      setBanner({ kind: 'err', text: msg });
    }
  };

  const handleDownloadFinalMp4 = async () => {
    if (!studioJob) return;
    setDownloadingMp4(true);
    try {
      const baseName = buildPostRenderExportBaseName(studioJob.sourceVideoName, editSettingsDraft);
      const { res, data } = await apiFetch(
        `/api/dub-video-recap/jobs/${encodeURIComponent(studioJob.jobId)}/export/mp4/download-url?name=${encodeURIComponent(`${baseName}.mp4`)}`
      );
      const url = res.ok && data?.ok && data?.url ? String(data.url) : effectiveOutputMp4Url;
      if (!url) throw new Error('Rendered MP4 URL not available yet.');
      await downloadVerifiedMp4File({
        videoUrl: url,
        rawTitle: baseName,
        fallbackFilename: baseName
      });
      playUiSound('success');
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'MP4 download failed.'
      });
    } finally {
      setDownloadingMp4(false);
    }
  };

  const handleResetWorkspace = () => {
    stopPreviewAudio();
    abortPollRef.current = true;
    if (localVideoUrl) {
      try {
        URL.revokeObjectURL(localVideoUrl);
      } catch {}
    }
    setLocalVideoUrl(null);
    setStudioJob(null);
    setProjectNameInput('');
    setSrtText('');
    setR2SrtKey(null);
    setPhase('idle');
    setPipelinePct(0);
    setPhaseMessage('');
    setBanner(null);
    setPostRenderUpdatedTag(null);
    setRenderRevision(0);
    setSubScreen('hub');
    playUiSound('tap');
  };

  // ---- Step statuses matching DubVideoRecapView Hub visual language ----
  const step1Status: HubStepStatus = studioJob ? 'completed' : uploadingVideo ? 'running' : 'waiting';
  const step2Status: HubStepStatus =
    parsedSrt.segments.length > 0 ? 'completed' : copiedPrompt ? 'running' : 'waiting';
  const step3Status: HubStepStatus =
    phase === 'generating_voice'
      ? 'running'
      : studioJob?.masterNarrationUrl
        ? 'completed'
        : parsedSrt.segments.length > 0
          ? 'waiting'
          : 'waiting';
  const step4Status: HubStepStatus =
    phase === 'rendering_video'
      ? 'running'
      : effectiveOutputMp4Url
        ? 'completed'
        : phase === 'error'
          ? 'failed'
          : studioJob && parsedSrt.segments.length > 0
            ? 'waiting'
            : 'waiting';

  const renderStatusBadge = (status: HubStepStatus) => {
    switch (status) {
      case 'completed':
        return (
          <span className="shrink-0 rounded-lg bg-teal-500/15 px-2.5 py-1 text-[11px] font-bold text-teal-700 dark:text-teal-300">
            Completed
          </span>
        );
      case 'running':
        return (
          <span className="shrink-0 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
            In Progress
          </span>
        );
      case 'failed':
        return (
          <span className="shrink-0 rounded-lg bg-red-500/15 px-2.5 py-1 text-[11px] font-bold text-red-600 dark:text-red-400">
            Error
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

  const renderSubScreenHeader = (title: string, rightSlot?: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 pb-1">
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={() => {
            playUiSound('tap');
            setSubScreen('hub');
          }}
          data-testid="srt-subscreen-back-hub"
          className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          aria-label="Back to SRT Studio Hub"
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

  // ---- Shared Import Video Card (Matches DubVideoRecapView's Import UI Style) ----
  const renderImportSection = () => {
    const thumb = editSettingsDraft.introThumbnail;
    return (
      <div className="space-y-4 max-w-xl mx-auto">
        {/* Tier Duration Limit Banner */}
        <div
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
                ? isMy
                  ? `Free Mode: တစ်ရက် ${effectiveFreeLimit} ပုဒ် (${effectiveFreeRemaining} ကျန်) · 2:30 မိနစ်ထိ · Paid Tools Lock`
                  : `Free Mode: ${effectiveFreeRemaining}/${effectiveFreeLimit} left today · Max 2:30m · Paid tools locked`
                : isProSevenMinCapped
                  ? isMy
                    ? `Pro Plan: ${PRO_DUB_VIDEO_MAX_MINUTES} မိနစ်ထိ · Pro Max (45k): Video စဆုံး`
                    : `Pro Plan: Up to ${PRO_DUB_VIDEO_MAX_MINUTES}m · Pro Max: Full Video`
                  : isMy
                    ? 'Pro Max Unlocked · SRT Prompt Dub Studio + Paid Mod Edit + Cloudflare R2'
                    : 'Pro Max Unlocked · SRT Prompt Dub Studio + Paid Mod Edit + Cloudflare R2'}
            </span>
          </div>
          {(isFreeTier || isProSevenMinCapped) && onNavigateToWallet && (
            <button
              type="button"
              onClick={onNavigateToWallet}
              className="shrink-0 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 px-2.5 py-1 text-[11px] font-extrabold cursor-pointer"
            >
              {isFreeTier ? (isMy ? 'Paid Mode' : 'Upgrade') : isMy ? 'Pro Max (45k)' : 'Upgrade'}
            </button>
          )}
        </div>

        {/* Dashed Video Upload Drop Zone (Exact Dub Video RECAP LONG visual style) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-stone-500 dark:text-slate-400">
              VIDEO · {r2Configured ? 'CLOUDFLARE R2 DIRECT' : 'FAST DIRECT STREAM'}
            </p>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-600 dark:text-teal-400">
              <Cloud className="size-3.5" />
              <span>{r2Configured ? 'R2 Connected' : 'Local Stream'}</span>
            </span>
          </div>

          <button
            type="button"
            disabled={uploadingVideo}
            onClick={() => videoInputRef.current?.click()}
            data-testid="srt-studio-upload-video-btn"
            className="group w-full rounded-3xl border-2 border-dashed border-amber-500/40 dark:border-amber-500/35 bg-white dark:bg-[#111720] hover:border-amber-500 hover:bg-amber-500/[0.03] px-6 py-10 text-center transition-all cursor-pointer disabled:opacity-60"
          >
            <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-gradient-to-br from-orange-500 via-amber-500 to-rose-500 text-white shadow-lg shadow-amber-500/25 group-hover:scale-105 transition-transform">
              {uploadingVideo ? (
                <Loader2 className="size-7 animate-spin" />
              ) : (
                <Upload className="size-7 stroke-[2.4]" />
              )}
            </div>
            <p className="mt-4 text-lg font-extrabold tracking-tight text-stone-900 dark:text-white">
              {uploadingVideo
                ? `${uploadPct}% · ${uploadDetail || 'Uploading...'}`
                : studioJob
                  ? isMy
                    ? 'ဗီဒီယို ပြောင်းရွေးမည်'
                    : 'Change Video'
                  : isMy
                    ? 'Select Video (ဗီဒီယိုရွေးတင်မည်)'
                    : 'Select Video'}
            </p>
            <p className="mt-1 text-xs font-medium text-stone-500 dark:text-slate-400">
              MP4, MOV, MKV ·{' '}
              {r2Configured
                ? isMy
                  ? 'Cloudflare R2 ဖြင့် အမြန်တင် & သိမ်းမည်'
                  : 'Cloudflare R2 Direct Upload & Export'
                : isMy
                  ? 'Paid Mod Edit & Microsoft Free AI အသံသွင်း'
                  : 'Paid Mod Edit & Microsoft Free AI Dubbing'}
            </p>
          </button>
        </div>

        {/* Project Name Input */}
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-[0.14em] text-stone-500 dark:text-slate-400">
            PROJECT NAME
          </label>
          <input
            type="text"
            value={projectNameInput}
            onChange={(e) => setProjectNameInput(e.target.value)}
            placeholder={isMy ? 'ဥပမာ — Movie Recap EP-01' : 'e.g. Movie Recap — Episode 1'}
            className="w-full h-12 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] px-4 text-sm text-stone-900 dark:text-white placeholder:text-stone-400 dark:placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
          />
        </div>

        {/* Quick Intro Thumbnail (Video ရှေ့ဆုံး 0:00 Thumbnail) Card */}
        <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <ImageIcon className="size-4.5 text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="text-sm font-extrabold text-stone-900 dark:text-white truncate">
                    {isMy ? 'Video ရှေ့ဆုံး Thumbnail ထည့်မည်' : 'Intro Thumbnail (0:00 Cover)'}
                  </p>
                  {isFreeTier && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-700 dark:text-amber-300 shrink-0">
                      <Lock className="size-2.5" />
                      Paid
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-stone-500 dark:text-slate-400 truncate">
                  {isMy
                    ? 'ဗီဒီယိုအစ 0:00 မှာ Cover Thumbnail ပုံထည့်ပေးမည်'
                    : 'Prepends your cover image cleanly at 0:00'}
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!isFreeTier && Boolean(thumb?.enabled)}
              aria-label="Enable Intro Thumbnail"
              disabled={isFreeTier}
              onClick={() => {
                if (isFreeTier) {
                  playUiSound('blocked');
                  return;
                }
                playUiSound('select');
                setEditSettingsDraft((prev) => ({
                  ...prev,
                  introThumbnail: {
                    ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                    enabled: !prev.introThumbnail?.enabled
                  }
                }));
              }}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                !isFreeTier && thumb?.enabled ? 'bg-amber-500' : 'bg-stone-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`pointer-events-none block size-5.5 rounded-full bg-white shadow-sm transition-transform ${
                  !isFreeTier && thumb?.enabled ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {!isFreeTier && thumb?.enabled && (
            <div className="flex items-center gap-3 pt-2 border-t border-stone-200/70 dark:border-slate-800">
              {thumb.dataUrl ? (
                <img
                  src={thumb.dataUrl}
                  alt="Intro Thumbnail"
                  className="h-14 w-24 shrink-0 rounded-xl border border-stone-200 dark:border-slate-700 object-cover bg-black"
                />
              ) : (
                <div className="flex h-14 w-24 shrink-0 items-center justify-center rounded-xl border border-dashed border-stone-300 dark:border-slate-700 bg-stone-50 dark:bg-[#0D1117] text-stone-400">
                  <ImageIcon className="size-5" />
                </div>
              )}
              <div className="flex flex-1 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => importThumbInputRef.current?.click()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3 text-xs font-extrabold text-slate-950 cursor-pointer"
                >
                  <ImageIcon className="size-3.5" />
                  <span>{thumb.dataUrl ? (isMy ? 'ပုံပြောင်းမည်' : 'Change') : (isMy ? 'ပုံရွေးမည်' : 'Pick Image')}</span>
                </button>
                {thumb.dataUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      setEditSettingsDraft((prev) => ({
                        ...prev,
                        introThumbnail: {
                          ...(prev.introThumbnail || DEFAULT_DUB_EDIT_SETTINGS.introThumbnail!),
                          dataUrl: undefined,
                          enabled: false
                        }
                      }))
                    }
                    className="inline-flex h-9 items-center gap-1 rounded-xl border border-red-500/30 px-2.5 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="size-3.5" />
                    <span>{isMy ? 'ဖျက်' : 'Remove'}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Auto-Cut Recap Switch Card (Exact DubVideoRecapView Match) */}
        <div className="rounded-2xl border border-teal-500/30 bg-gradient-to-r from-teal-500/[0.06] via-white to-white dark:from-teal-500/[0.09] dark:via-[#141A24] dark:to-[#111720] p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Scissors className="size-4.5 text-teal-500 shrink-0" />
              <span className="text-[14px] font-extrabold tracking-wide text-stone-900 dark:text-white truncate">
                {isMy ? 'AUTO-CUT RECAP (အခန်းလွတ် Auto ဖြတ်)' : 'AUTO-CUT RECAP MODE'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(editSettingsDraft.autoCutRecap)}
              aria-label="Auto-Cut Recap"
              onClick={() => {
                playUiSound('select');
                setEditSettingsDraft((prev) => ({ ...prev, autoCutRecap: !prev.autoCutRecap }));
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
          <p className="text-[11px] text-stone-500 dark:text-slate-400 leading-relaxed">
            {isMy
              ? 'စကားမပြောတဲ့ အခန်းလွတ်တွေကို အလိုလိုဖြတ်ထုတ်ပြီး Voice + Subtitle ကွက်တိချုံ့ဆက်ပေးပါမယ်။'
              : 'Cuts silent gaps automatically so Video, Voice, and Subtitles stay tightly synced.'}
          </p>
        </div>

        {/* Quick-Access Hub Shortcuts (Works even before uploading a video!) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
          <button
            type="button"
            data-testid="srt-quick-open-edit"
            onClick={() => {
              playUiSound('select');
              setSubScreen('edit');
            }}
            className="flex items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-white dark:bg-[#111720] hover:border-amber-500 px-3.5 py-3 text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <SlidersHorizontal className="size-4 text-amber-500 shrink-0" />
              <span className="text-xs font-bold text-stone-900 dark:text-white truncate">
                {isMy ? 'Paid Mod Edit' : 'Paid Mod Edit'}
              </span>
            </div>
            <ChevronRight className="size-4 text-amber-500 shrink-0" />
          </button>

          <button
            type="button"
            data-testid="srt-quick-open-prompt"
            onClick={() => {
              playUiSound('select');
              setSubScreen('srt');
            }}
            className="flex items-center justify-between gap-2 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] hover:border-teal-500/50 px-3.5 py-3 text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="size-4 text-teal-500 shrink-0" />
              <span className="text-xs font-bold text-stone-900 dark:text-white truncate">
                {isMy ? 'Prompt & .SRT' : 'Prompt & .SRT'}
              </span>
            </div>
            <ChevronRight className="size-4 text-stone-400 shrink-0" />
          </button>

          <button
            type="button"
            data-testid="srt-quick-open-voices"
            onClick={() => {
              playUiSound('select');
              setSubScreen('voice');
            }}
            className="flex items-center justify-between gap-2 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] hover:border-teal-500/50 px-3.5 py-3 text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AudioLines className="size-4 text-teal-500 shrink-0" />
              <span className="text-xs font-bold text-stone-900 dark:text-white truncate">
                {isMy ? 'Free AI Voices' : 'Free AI Voices'}
              </span>
            </div>
            <ChevronRight className="size-4 text-stone-400 shrink-0" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="srt-prompt-dub-studio-page"
      className="mx-auto max-w-6xl space-y-4 pb-12"
    >
      {/* Hidden File Inputs */}
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          e.target.value = '';
          void handleSelectVideoFile(f);
        }}
      />
      <input
        ref={srtFileInputRef}
        type="file"
        accept=".srt,.vtt,.txt"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          e.target.value = '';
          void handleUploadSrtFile(f);
        }}
      />
      <input
        ref={importThumbInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            const dataUrl = await resizeThumbnailToJpeg(file);
            playUiSound('success');
            setEditSettingsDraft((prev) => ({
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

      {/* Global Status Banner */}
      {banner && (
        <div
          data-testid="srt-studio-banner"
          className={`rounded-2xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-3 ${
            banner.kind === 'ok'
              ? 'border-teal-500/35 bg-teal-500/10 text-teal-800 dark:text-teal-200'
              : banner.kind === 'err'
                ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
          }`}
        >
          <span className="leading-relaxed">{banner.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {banner.kind === 'err' && isProSevenMinCapped && onNavigateToWallet && (
              <button
                type="button"
                onClick={onNavigateToWallet}
                className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 cursor-pointer"
              >
                Pro Max
              </button>
            )}
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss notification"
              className="opacity-70 hover:opacity-100 px-1 cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* SCREEN 0: SRT PROMPT DUB STUDIO HUB (MATCHES DUB VIDEO UI STYLE) */}
      {/* ================================================================ */}
      {subScreen === 'hub' && (
        <div className="space-y-4">
          {/* Hub Top Header Bar (Matches DubVideoRecapView Header + ON/OFF Switch) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                data-testid="srt-studio-back-btn"
                onClick={() => {
                  playUiSound('tap');
                  onBack();
                }}
                aria-label={isMy ? 'Dub Video သို့ ပြန်သွားရန်' : 'Back to Dub Video'}
                className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <ArrowLeft className="size-4.5" />
              </button>
              <div className="min-w-0">
                <h1 className="truncate text-lg sm:text-xl font-extrabold tracking-tight text-stone-900 dark:text-white">
                  {studioJob ? stripExtension(studioJob.sourceVideoName) : 'SRT Prompt Dub Studio'}
                </h1>
                <p className="text-[11px] text-stone-500 dark:text-slate-400 truncate">
                  SRT Prompt Dub Studio · {r2Configured ? 'Cloudflare R2 Direct' : 'Direct Stream'}
                  {studioJob ? ` · ${studioJob.status}` : ''}
                </p>
              </div>
            </div>

            {/* Right Actions: ON/OFF Switch + Import/New Video */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex h-10 items-center gap-2 rounded-xl border border-teal-500/45 bg-teal-500/10 px-3">
                <span className="text-[11px] font-extrabold text-teal-800 dark:text-teal-200 whitespace-nowrap">
                  SRT Studio
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={true}
                  aria-label="SRT Prompt Dub Studio Mode"
                  data-testid="srt-studio-header-toggle"
                  onClick={() => {
                    playUiSound('select');
                    onBack();
                  }}
                  className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent bg-teal-500 transition-colors cursor-pointer"
                >
                  <span className="pointer-events-none block size-5 translate-x-5 rounded-full bg-white shadow-sm transition-transform" />
                </button>
              </div>

              {studioJob && (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={handleResetWorkspace}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] px-3 text-xs font-bold text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="size-3.5" />
                  <span className="hidden sm:inline">{isMy ? 'အသစ်စမည်' : 'New Video'}</span>
                </button>
              )}

              <button
                type="button"
                disabled={uploadingVideo || isRunning}
                onClick={() => videoInputRef.current?.click()}
                className="hidden sm:inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 text-xs font-extrabold text-slate-950 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {uploadingVideo ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Upload className="size-4" />
                )}
                <span>{uploadingVideo ? `${uploadPct}%` : isMy ? 'ဗီဒီယိုတင်မည်' : 'Import Video'}</span>
              </button>
            </div>
          </div>

          {/* Empty State vs Active Project Hub (Exact DubVideoRecapView Layout!) */}
          {!studioJob ? (
            renderImportSection()
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* LEFT STICKY COLUMN (5 cols): Video Preview + Paid Mod Edit CTA + Live Progress + R2 Strip */}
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
                          studioJob.r2OutputUrl &&
                          hubVideoUrl === studioJob.r2OutputUrl &&
                          !r2PreviewFallback
                        ) {
                          setR2PreviewFallback(true);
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
                  {studioJob.inspection && (
                    <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-black/75 backdrop-blur-xs px-2.5 py-1 font-mono text-xs font-bold tabular-nums text-white">
                      {formatClockBadge(studioJob.inspection.durationMs)}
                    </div>
                  )}

                  {/* Top-Left Intro Thumbnail Indicator */}
                  {editSettingsDraft.introThumbnail?.enabled && editSettingsDraft.introThumbnail?.dataUrl && (
                    <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-1.5 rounded-lg bg-black/75 backdrop-blur-xs px-2 py-1 text-[10px] font-bold text-amber-300">
                      <ImageIcon className="size-3" />
                      <span>0:00 Cover ({(editSettingsDraft.introThumbnail.durationSec ?? 1.5).toFixed(1)}s)</span>
                    </div>
                  )}

                  {/* Top-Right R2 / Rendered Status */}
                  {effectiveOutputMp4Url && (
                    <div className="pointer-events-none absolute top-3 right-3 rounded-lg bg-teal-600/90 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
                      {studioJob.r2OutputKey ? 'R2 MP4 Ready' : 'Rendered MP4'}
                    </div>
                  )}
                </div>

                {/* Primary Amber CTA: Paid Mod Video Edit Studio */}
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setSubScreen('edit');
                  }}
                  data-testid="srt-hub-open-edit-studio"
                  className="w-full flex items-center justify-between gap-2 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-400 hover:brightness-105 px-4 py-3 text-xs font-extrabold text-slate-950 shadow-sm transition-all active:scale-[0.99] cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <SlidersHorizontal className="size-4 shrink-0" />
                    <span className="truncate">
                      {isMy
                        ? 'Video Edit Studio ဖွင့်မည် (Paid Mod Tools အစုံ)'
                        : 'Open Video Edit Studio (All Paid Mod Tools)'}
                    </span>
                  </span>
                  <ArrowRight className="size-4 shrink-0" />
                </button>

                {/* Live Running Progress Strip OR 1-Click Quick Render CTA */}
                {isRunning ? (
                  <div
                    data-testid="srt-hub-live-progress"
                    className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-amber-700 dark:text-amber-300">
                      <span className="flex items-center gap-2 min-w-0">
                        <Loader2 className="size-4 shrink-0 animate-spin" />
                        <span className="truncate">
                          {phaseMessage || `Processing (${pipelinePct}%)...`}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCancelRunning()}
                        className="shrink-0 rounded-lg border border-red-500/35 bg-red-500/10 px-2 py-0.5 text-[11px] font-bold text-red-600 dark:text-red-400 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-stone-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-amber-500 to-teal-500 transition-all duration-300"
                        style={{ width: `${Math.max(8, Math.min(100, pipelinePct))}%` }}
                      />
                    </div>
                  </div>
                ) : parsedSrt.segments.length > 0 ? (
                  <button
                    type="button"
                    data-testid="srt-hub-quick-run-btn"
                    onClick={() => void runPipeline('voice_and_merge')}
                    className="w-full flex items-center justify-between gap-2 rounded-2xl border border-teal-500/45 bg-teal-600 hover:bg-teal-500 px-4 py-3 text-xs font-extrabold text-white transition-all cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Wand2 className="size-4 shrink-0" />
                      <span className="truncate">
                        {isMy
                          ? 'Voice သွင်းပြီး မှုရင်းအသံဖျောက် Video တွဲထုတ်မည်'
                          : 'Generate Voice & Merge Final MP4'}
                      </span>
                    </span>
                    <ArrowRight className="size-4 shrink-0" />
                  </button>
                ) : null}

                {/* Cloudflare R2 & Studio Status Strip (Matches DubVideoRecapView Provider Strip) */}
                <div className="rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-stone-600 dark:text-slate-300">
                    <Cloud className="size-3.5 text-teal-500 shrink-0" />
                    <span className="font-semibold text-stone-900 dark:text-white">Cloudflare R2</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        r2Configured
                          ? 'text-teal-600 dark:text-teal-400 font-semibold'
                          : 'text-stone-500 dark:text-slate-400 font-semibold'
                      }
                    >
                      {r2Configured ? 'Active' : 'Local Stream'}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-stone-500 dark:text-slate-400">
                    {selectedVoice.nameEn.split('·')[0].trim()} ·{' '}
                    {editSettingsDraft.aspectRatio === 'original' ? 'Original' : editSettingsDraft.aspectRatio}
                  </span>
                </div>
              </div>

              {/* RIGHT COLUMN (7 cols): Connected Pipeline Step Cards (Exact DubVideoRecapView Style) */}
              <div className="lg:col-span-7 flex flex-col">
                {/* STEP 1: VIDEO IMPORT & CLOUDFLARE R2 */}
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setSubScreen('import');
                  }}
                  data-testid="srt-hub-step-import"
                  className="group w-full text-left rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 px-4 py-4 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {renderStepCircle(1, step1Status)}
                      <div className="min-w-0">
                        <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                          {isMy ? 'Video Import & Cloudflare R2' : 'Video Import & Cloudflare R2'}
                        </p>
                        {studioJob.inspection && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-stone-500 dark:text-slate-400">
                            <span>{formatClockBadge(studioJob.inspection.durationMs)}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {studioJob.inspection.width} × {studioJob.inspection.height}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatBytesHuman(studioJob.inspection.fileSizeBytes)}</span>
                            {studioJob.r2ObjectKey && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-teal-600 dark:text-teal-400 font-semibold">R2 Cloud</span>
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

                {/* Connector 1 -> Paid Mod Edit */}
                <div className="pl-[35px] py-0.5">
                  <div className="w-0.5 h-3.5 rounded-full bg-gradient-to-b from-amber-500 to-teal-500" />
                </div>

                {/* PAID MOD VIDEO EDIT STUDIO CARD (Exact Amber Highlight Match) */}
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setSubScreen('edit');
                  }}
                  data-testid="srt-hub-step-edit"
                  className="group w-full text-left rounded-2xl border border-amber-500/45 bg-gradient-to-r from-amber-500/[0.06] via-white to-white dark:from-amber-500/[0.08] dark:via-[#111720] dark:to-[#111720] hover:border-amber-500 px-4 py-4 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 ring-2 ring-amber-500/50">
                        <SlidersHorizontal className="size-4.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                          {isMy
                            ? 'Video Edit Studio (Paid Mod Tools + Intro Thumbnail)'
                            : 'Video Edit Studio (All Paid Mod Tools + Intro Thumbnail)'}
                        </p>
                        <p className="mt-1 text-xs text-stone-500 dark:text-slate-400 truncate">
                          {editSummaryParts.join(' · ')}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="shrink-0 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                        {isMy ? 'Paid Mod' : 'Paid Mod'}
                      </span>
                      <ChevronRight className="size-4 text-amber-500 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>
                </button>

                {/* Connector Edit -> Step 2 */}
                <div className="pl-[35px] py-0.5">
                  <div className="w-0.5 h-3.5 rounded-full bg-gradient-to-b from-amber-500 to-teal-500" />
                </div>

                {/* STEP 2: GEMINI PROMPT COPY & PASTE/UPLOAD .SRT */}
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setSubScreen('srt');
                  }}
                  data-testid="srt-hub-step-srt"
                  className="group w-full text-left rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 px-4 py-4 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {renderStepCircle(2, step2Status)}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                            {isMy ? 'Gemini Prompt & .SRT ဘာသာပြန်' : 'Gemini Prompt & .SRT Script'}
                          </p>
                          {parsedSrt.segments.length > 0 && (
                            <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                              · {parsedSrt.segments.length} cues
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-stone-500 dark:text-slate-400 truncate">
                          {parsedSrt.segments.length > 0
                            ? `${formatClockBadge(parsedSrt.totalDurationMs)} · ${
                                r2SrtKey ? 'Cloudflare R2 Synced' : 'Ready for Voiceover'
                              }`
                            : isMy
                              ? 'Prompt Copy ယူပြီး Gemini ဘာသာပြန် .srt ထည့်သွင်းပါ'
                              : 'Copy Master Prompt & paste/upload Gemini .srt output'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {renderStatusBadge(step2Status)}
                      <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>
                </button>

                {/* Connector Step 2 -> Step 3 */}
                <div className="pl-[35px] py-0.5">
                  <div
                    className={`w-0.5 h-3.5 rounded-full ${
                      step2Status === 'completed'
                        ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                        : 'bg-stone-200 dark:bg-slate-800'
                    }`}
                  />
                </div>

                {/* STEP 3: MICROSOFT FREE MYANMAR AI VOICES */}
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setSubScreen('voice');
                  }}
                  data-testid="srt-hub-step-voice"
                  className="group w-full text-left rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 px-4 py-4 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {renderStepCircle(3, step3Status)}
                      <div className="min-w-0">
                        <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                          {isMy ? 'Microsoft Free Myanmar AI Voices' : 'Voice Over (Microsoft Free AI)'}
                        </p>
                        <p className="mt-0.5 text-xs text-stone-500 dark:text-slate-400 truncate">
                          {selectedVoice.nameMy.split('·')[0].trim()} ·{' '}
                          {selectedVoice.tier === 'free' ? 'Microsoft Free AI' : 'Paid Pro AI'}
                          {studioJob.masterNarrationUrl ? ' · Audio Ready' : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {renderStatusBadge(step3Status)}
                      <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>
                </button>

                {/* Connector Step 3 -> Step 4 */}
                <div className="pl-[35px] py-0.5">
                  <div
                    className={`w-0.5 h-3.5 rounded-full ${
                      step3Status === 'completed'
                        ? 'bg-gradient-to-b from-amber-500 to-teal-500'
                        : 'bg-stone-200 dark:bg-slate-800'
                    }`}
                  />
                </div>

                {/* STEP 4: MUTE ORIGINAL & EXPORT MP4 (CLOUDFLARE R2) */}
                <button
                  type="button"
                  onClick={() => {
                    playUiSound('select');
                    setSubScreen('render');
                  }}
                  data-testid="srt-hub-step-render"
                  className="group w-full text-left rounded-2xl border border-stone-200/90 dark:border-slate-800/90 bg-white dark:bg-[#111720] hover:border-amber-500/40 px-4 py-4 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {renderStepCircle(4, step4Status)}
                      <div className="min-w-0">
                        <p className="text-[15px] font-bold text-stone-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                          {isMy ? 'Mute Original & Export MP4 (R2)' : 'Render & Export MP4 (Cloudflare R2)'}
                        </p>
                        <p className="mt-0.5 text-xs text-stone-500 dark:text-slate-400 truncate">
                          {effectiveOutputMp4Url
                            ? studioJob.r2OutputKey
                              ? isMy
                                ? 'Cloudflare R2 MP4 အသင့်ဖြစ်ပြီ — Download ဆွဲနိုင်ပြီ'
                                : 'Cloudflare R2 MP4 Ready — Tap to Watch & Download'
                              : isMy
                                ? 'Final MP4 အသင့်ဖြစ်ပြီ — Download ဆွဲနိုင်ပြီ'
                                : 'Final MP4 Ready — Tap to Watch & Download'
                            : isMy
                              ? 'မှုရင်းအသံဖျောက် + Paid Mod Edit + Ratio-Safe Subtitle တွဲထုတ်မည်'
                              : 'Mute original audio, apply Paid Mod edits & export to Cloudflare R2'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {renderStatusBadge(step4Status)}
                      <ChevronRight className="size-4 text-stone-400 dark:text-slate-600 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================ */}
      {/* SUB-SCREEN 1: VIDEO IMPORT & CLOUDFLARE R2                       */}
      {/* ================================================================ */}
      {subScreen === 'import' && (
        <div className="space-y-4">
          {renderSubScreenHeader(
            isMy ? '1. Video Import & Cloudflare R2' : '1. Video Import & Cloudflare R2'
          )}
          {renderImportSection()}
        </div>
      )}

      {/* ================================================================ */}
      {/* SUB-SCREEN 2: FULL PAID MOD VIDEO EDIT STUDIO                    */}
      {/* ================================================================ */}
      {subScreen === 'edit' && (
        <div data-testid="srt-edit-subscreen" className="space-y-4">
          {renderSubScreenHeader(
            isMy
              ? 'Video Edit Studio (Paid Mod Tools + Intro Thumbnail)'
              : 'Video Edit Studio (All Paid Mod Tools)',
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
              <span>{editSettingsDraft.aspectRatio === 'original' ? 'Original' : editSettingsDraft.aspectRatio}</span>
              {editSettingsDraft.introThumbnail?.enabled && editSettingsDraft.introThumbnail?.dataUrl && (
                <span>· Cover {(editSettingsDraft.introThumbnail.durationSec ?? 1.5).toFixed(1)}s</span>
              )}
            </span>
          )}

          <DubVideoEditStudio
            uiLang={uiLang}
            isFreeTier={isFreeTier}
            onUpgradeClick={onNavigateToWallet}
            videoFileUrl={localVideoUrl || studioJob?.sourceVideoStreamUrl || null}
            voiceoverAudioUrl={studioJob?.masterNarrationUrl || null}
            videoDurationSec={(studioJob?.inspection?.durationMs || 60_000) / 1000}
            script={parsedSrt.segments}
            editSettings={editSettingsDraft}
            onChangeEditSettings={setEditSettingsDraft}
            onSaveEdits={async () => {
              await saveEditSettingsToServer(editSettingsDraft, false);
            }}
            onPrimaryContinue={async () => {
              await saveEditSettingsToServer(editSettingsDraft, true);
              setSubScreen(parsedSrt.segments.length > 0 ? 'render' : 'srt');
            }}
            primaryContinueLabel={
              parsedSrt.segments.length > 0
                ? isMy
                  ? 'Save ပြီး Render & Export သို့ သွားမည်'
                  : 'Save & Continue to Render'
                : isMy
                  ? 'Save ပြီး Prompt & .SRT သို့ သွားမည်'
                  : 'Save & Continue to Prompt & .SRT'
            }
            primaryContinueKind={parsedSrt.segments.length > 0 ? 'render' : 'recap'}
            isSaving={savingEdits}
            disabled={isRunning}
            isRendering={phase === 'rendering_video'}
            renderProgress={pipelinePct}
            renderMessage={phaseMessage}
          />
        </div>
      )}

      {/* ================================================================ */}
      {/* SUB-SCREEN 3: MASTER GEMINI PROMPT & PASTE/UPLOAD .SRT           */}
      {/* ================================================================ */}
      {subScreen === 'srt' && (
        <div data-testid="srt-script-subscreen" className="space-y-4">
          {renderSubScreenHeader(
            isMy ? '2. Gemini Prompt & .SRT ဘာသာပြန်' : '2. Gemini Prompt & .SRT Script',
            <button
              type="button"
              onClick={() => {
                playUiSound('select');
                setSubScreen('voice');
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 text-xs font-extrabold text-slate-950 cursor-pointer"
            >
              <span>{isMy ? 'Voice ရွေးမည်' : 'Next: Voice'}</span>
              <ArrowRight className="size-3.5" />
            </button>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Master Gemini Prompt Card */}
            <section className="lg:col-span-5 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-3.5">
              <div>
                <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                  {isMy ? 'Gemini Script Prompt Copy ယူပါ' : 'Master Gemini SRT Prompt'}
                </h3>
                <p className="mt-0.5 text-[11px] text-stone-500 dark:text-slate-400">
                  {isMy
                    ? 'Prompt Copy ယူပြီး Gemini ထဲမှာ ဗီဒီယိုနဲ့တွဲပို့ကာ မြန်မာ .srt ထုတ်ခိုင်းပါ'
                    : 'Copy this exact prompt and send it with your video in Gemini to generate timed Myanmar .srt'}
                </p>
              </div>

              <ol className="space-y-1.5 rounded-xl bg-stone-50 dark:bg-[#0D1117] border border-stone-200/80 dark:border-slate-800/80 px-3.5 py-2.5 text-xs text-stone-600 dark:text-slate-300">
                <li>
                  <span className="font-bold text-stone-900 dark:text-white">1.</span>{' '}
                  {isMy ? '"Script Prompt ကို Copy ယူမည်" ကို နှိပ်ပါ' : 'Click "Copy Script Prompt"'}
                </li>
                <li>
                  <span className="font-bold text-stone-900 dark:text-white">2.</span>{' '}
                  {isMy ? 'Gemini App / Web မှာ ဗီဒီယိုတွဲပြီး Paste လုပ်ပို့ပါ' : 'Attach video + paste prompt in Gemini'}
                </li>
                <li>
                  <span className="font-bold text-stone-900 dark:text-white">3.</span>{' '}
                  {isMy ? 'ရလာတဲ့ .srt ကို ညာဘက်အကွက်မှာ Paste လုပ်ပါ' : 'Paste the returned .srt on the right'}
                </li>
              </ol>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyMasterPrompt}
                  data-testid="srt-studio-copy-prompt-btn"
                  className={`flex-1 inline-flex h-10 items-center justify-center gap-2 rounded-xl text-xs font-extrabold transition-colors cursor-pointer ${
                    copiedPrompt
                      ? 'bg-teal-600 text-white'
                      : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                  }`}
                >
                  {copiedPrompt ? (
                    <>
                      <Check className="size-4 stroke-[2.6]" />
                      <span>{isMy ? 'Prompt ကို Copy ယူပြီးပါပြီ!' : 'Prompt Copied!'}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-4" />
                      <span>{isMy ? 'Script Prompt ကို Copy ယူမည်' : 'Copy Script Prompt'}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  aria-expanded={promptExpanded}
                  onClick={() => setPromptExpanded((v) => !v)}
                  className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] px-3 text-xs font-semibold text-stone-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <span>{promptExpanded ? (isMy ? 'ခေါက်' : 'Hide') : (isMy ? 'ကြည့်' : 'View')}</span>
                  {promptExpanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                </button>
              </div>

              <div
                className={`overflow-y-auto rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] p-3 font-mono text-[11px] leading-relaxed text-stone-700 dark:text-slate-300 whitespace-pre-wrap transition-all ${
                  promptExpanded ? 'max-h-[440px]' : 'max-h-40'
                }`}
              >
                {MASTER_MYANMAR_SRT_RECAP_PROMPT}
              </div>
            </section>

            {/* Right: Paste / Upload .SRT + TTS Cleanup + Cue Editor */}
            <section className="lg:col-span-7 rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                    {isMy ? 'ဘာသာပြန် .srt ထည့်သွင်းပါ' : 'Paste or Upload Translated .SRT'}
                  </h3>
                  <p className="text-[11px] text-stone-500 dark:text-slate-400">
                    {isMy
                      ? '```srt code block ပါလာလည်း အလိုလိုဖတ်ပေးပါတယ် · Cloudflare R2 Sync ပါဝင်ပါတယ်'
                      : 'Supports raw .srt or ```srt fenced output · auto-syncs uploaded .srt to Cloudflare R2'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => srtFileInputRef.current?.click()}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#0D1117] px-2.5 text-[11px] font-semibold text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <FileText className="size-3.5" />
                    <span>{isMy ? '.srt ဖိုင်တင်မည်' : 'Upload .srt'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!srtText.trim()}
                    onClick={handleApplyCleanSpelling}
                    data-testid="srt-studio-clean-tts-btn"
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-teal-500/35 bg-teal-500/10 px-2.5 text-[11px] font-bold text-teal-700 dark:text-teal-300 hover:bg-teal-500/20 disabled:opacity-45 cursor-pointer"
                  >
                    <Sparkles className="size-3.5" />
                    <span>{isMy ? 'TTS သန့်စင်မည်' : 'Clean TTS'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playUiSound('tap');
                      setSrtText(EXAMPLE_MYANMAR_SRT_SAMPLE);
                    }}
                    data-testid="srt-studio-load-sample-btn"
                    className="inline-flex h-8 items-center rounded-lg border border-stone-200 dark:border-slate-700 bg-stone-50 dark:bg-[#0D1117] px-2.5 text-[11px] font-semibold text-stone-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {isMy ? 'နမူနာထည့်' : 'Sample'}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <textarea
                  data-testid="srt-studio-textarea"
                  value={srtText}
                  onChange={(e) => setSrtText(e.target.value)}
                  rows={10}
                  spellCheck={false}
                  placeholder={
                    isMy
                      ? '1\n00:00:00,000 --> 00:00:04,500\nဒီနေရာမှာ Gemini ဘာသာပြန်ပေးတဲ့ မြန်မာ .srt စာသားကို Paste လုပ်ပါ။'
                      : '1\n00:00:00,000 --> 00:00:04,500\nPaste the translated Myanmar .srt returned by Gemini here...'
                  }
                  className="w-full rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] p-3 font-mono text-xs leading-relaxed text-stone-900 dark:text-slate-100 placeholder:text-stone-400 dark:placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-[11px]">
                    <span
                      data-testid="srt-studio-cue-count"
                      className={
                        parsedSrt.segments.length > 0
                          ? 'font-bold text-teal-700 dark:text-teal-300'
                          : 'text-stone-500 dark:text-slate-400'
                      }
                    >
                      {parsedSrt.segments.length > 0
                        ? `${parsedSrt.segments.length} cues · ${formatClockBadge(parsedSrt.totalDurationMs)}`
                        : isMy
                          ? '0 cues — .srt စာသားထည့်ပါ'
                          : '0 cues — paste .srt'}
                    </span>
                    {parsedSrt.foreignCharLineIds.length > 0 && (
                      <span className="inline-flex items-center gap-1 font-sans text-amber-700 dark:text-amber-300 font-semibold">
                        <AlertTriangle className="size-3.5" />
                        {isMy
                          ? `ဘာသာခြားစာလုံး ပါဝင်မှု: #${parsedSrt.foreignCharLineIds.slice(0, 4).join(', #')}`
                          : `Foreign chars in #${parsedSrt.foreignCharLineIds.slice(0, 4).join(', #')}`}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-stone-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoSanitizeTts}
                        onChange={(e) => setAutoSanitizeTts(e.target.checked)}
                        className="size-3.5 rounded accent-teal-600"
                      />
                      <span>{isMy ? 'Auto TTS Cleanup' : 'Auto TTS Cleanup'}</span>
                    </label>

                    {parsedSrt.segments.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowCueEditor((v) => !v)}
                        className="text-[11px] font-bold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        {showCueEditor
                          ? isMy
                            ? 'စာကြောင်းစာရင်း ခေါက်မည်'
                            : 'Hide Cues'
                          : isMy
                            ? `စာကြောင်း ${parsedSrt.segments.length} ကြောင်း ပြင်မည်`
                            : `Edit ${parsedSrt.segments.length} Cues`}
                      </button>
                    )}
                  </div>
                </div>

                {showCueEditor && parsedSrt.segments.length > 0 && (
                  <div className="max-h-60 overflow-y-auto rounded-xl border border-stone-200 dark:border-slate-800 divide-y divide-stone-200/80 dark:divide-slate-800/80">
                    {parsedSrt.segments.map((seg, idx) => (
                      <div
                        key={`${seg.id}-${seg.startMs}`}
                        className="p-2.5 bg-stone-50/70 dark:bg-[#0D1117] flex flex-col sm:flex-row sm:items-center gap-2"
                      >
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-stone-500 dark:text-slate-400 sm:w-36">
                          #{idx + 1} · {formatMsToSrtTimestamp(seg.startMs).slice(0, 8)} →{' '}
                          {formatMsToSrtTimestamp(seg.endMs).slice(0, 8)}
                        </span>
                        <input
                          type="text"
                          value={seg.text}
                          onChange={(e) => handleInlineCueTextChange(idx, e.target.value)}
                          className="flex-1 rounded-lg border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] px-2.5 py-1.5 text-xs text-stone-900 dark:text-white focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* SUB-SCREEN 4: MICROSOFT FREE MYANMAR AI VOICES                   */}
      {/* ================================================================ */}
      {subScreen === 'voice' && (
        <div data-testid="srt-voice-subscreen" className="space-y-4">
          {renderSubScreenHeader(
            isMy ? '3. Microsoft Free Myanmar AI Voices' : '3. Microsoft Free Myanmar AI Voices',
            <button
              type="button"
              onClick={() => {
                playUiSound('select');
                setSubScreen('render');
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 text-xs font-extrabold text-slate-950 cursor-pointer"
            >
              <span>{isMy ? 'Render & Export' : 'Next: Export'}</span>
              <ArrowRight className="size-3.5" />
            </button>
          )}

          <section className="rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AudioLines className="size-4 text-teal-600 dark:text-teal-400" />
                <h3 className="text-sm font-bold text-stone-900 dark:text-white">
                  {isMy ? 'မြန်မာ AI အသံရွေးချယ်ပါ' : 'Select Myanmar AI Voice'}
                </h3>
              </div>

              <div className="inline-flex rounded-xl bg-stone-100 dark:bg-[#0D1117] p-1 border border-stone-200/80 dark:border-slate-800">
                <button
                  type="button"
                  data-testid="srt-studio-voice-tab-free"
                  onClick={() => {
                    playUiSound('select');
                    setVoiceTab('free');
                  }}
                  className={`h-8 rounded-lg px-3 text-[11px] font-bold transition-colors cursor-pointer ${
                    voiceTab === 'free'
                      ? 'bg-teal-600 text-white'
                      : 'text-stone-600 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  {isMy ? `Microsoft Free AI (${freeVoices.length})` : `Microsoft Free AI (${freeVoices.length})`}
                </button>
                <button
                  type="button"
                  data-testid="srt-studio-voice-tab-pro"
                  onClick={() => {
                    playUiSound('select');
                    setVoiceTab('pro');
                  }}
                  className={`h-8 rounded-lg px-3 text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1 ${
                    voiceTab === 'pro'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-stone-600 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  {isFreeTier ? <Lock className="size-3" /> : <Crown className="size-3" />}
                  <span>{isMy ? `Paid Pro AI (${proVoices.length})` : `Paid Pro AI (${proVoices.length})`}</span>
                </button>
              </div>
            </div>

            {voiceTab === 'free' && (
              <p className="text-[11px] text-stone-500 dark:text-slate-400">
                {isMy
                  ? 'Microsoft Edge Neural (my-MM-ThihaNeural ကျားအသံ & my-MM-NilarNeural မအသံ) အခမဲ့ မြန်မာ AI အသံ ၁၂ မျိုး — API Key မလိုဘဲ အကန့်အသတ်မရှိ သွင်းနိုင်ပါသည်။'
                  : 'Microsoft Edge Neural free Myanmar AI voices (my-MM-ThihaNeural & my-MM-NilarNeural) — 12 presets, no API key required.'}
              </p>
            )}

            {isFreeTier && voiceTab === 'pro' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Lock className="size-3.5 text-amber-500 shrink-0" />
                  <span>
                    {isMy
                      ? 'Paid Pro AI အသံ ၈ မျိုးကို Paid Mode တွင်သာ ရွေးချယ်အသုံးပြုနိုင်ပါသည်။'
                      : '8 Studio Pro voices are locked in Free Mode. Upgrade to Paid Plan to unlock.'}
                  </span>
                </span>
                {onNavigateToWallet && (
                  <button
                    type="button"
                    onClick={onNavigateToWallet}
                    className="rounded-lg bg-amber-500 hover:bg-amber-400 px-2.5 py-1 text-[10px] font-extrabold text-slate-950 cursor-pointer"
                  >
                    {isMy ? 'Upgrade Paid' : 'Upgrade'}
                  </button>
                )}
              </div>
            )}

            {previewErr && (
              <p className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                {previewErr}
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {visibleVoices.map((voice) => {
                const isSelected = selectedVoice.id === voice.id;
                const isPlaying = playingVoiceId === voice.id;
                const isLoading = previewLoadingId === voice.id;
                const isVoiceLocked = isFreeTier && voice.tier === 'pro';
                const displayName = (isMy ? voice.nameMy : voice.nameEn).split('·')[0].trim();
                const voiceCode =
                  voice.tier === 'free'
                    ? voice.genderLabel === 'Female'
                      ? 'my-MM-NilarNeural'
                      : 'my-MM-ThihaNeural'
                    : voice.ttsEngineId;

                return (
                  <div
                    key={voice.id}
                    data-testid={`srt-voice-card-${voice.id}`}
                    className={`rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                      isVoiceLocked
                        ? 'border-stone-200/70 dark:border-slate-800/70 bg-stone-100/70 dark:bg-[#0D1117]/60 opacity-60'
                        : isSelected
                          ? voice.tier === 'free'
                            ? 'border-teal-500 bg-teal-500/10'
                            : 'border-amber-500 bg-amber-500/10'
                          : 'border-stone-200 dark:border-slate-800 bg-stone-50/70 dark:bg-[#0D1117] hover:border-stone-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={isVoiceLocked}
                      onClick={() => {
                        if (isVoiceLocked) {
                          playUiSound('blocked');
                          return;
                        }
                        playUiSound('select');
                        setSelectedVoiceId(voice.id);
                      }}
                      className="flex-1 min-w-0 text-left cursor-pointer disabled:cursor-not-allowed"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            voice.genderLabel === 'Female' ? 'bg-rose-400' : 'bg-sky-400'
                          }`}
                        />
                        <span className="truncate text-xs font-bold text-stone-900 dark:text-white">
                          {displayName}
                        </span>
                        {isVoiceLocked && (
                          <Lock className="size-3 shrink-0 text-amber-500" />
                        )}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[10px] text-stone-500 dark:text-slate-400">
                        {isVoiceLocked ? '🔒 Paid Pro' : `${voiceCode} · ${voice.tone}`}
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={isVoiceLocked}
                      onClick={(e) => void handlePreviewVoice(e, voice)}
                      aria-label={`Preview ${displayName}`}
                      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isPlaying
                          ? 'border-teal-500 bg-teal-600 text-white'
                          : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] text-stone-700 dark:text-slate-200 hover:border-teal-500'
                      }`}
                    >
                      {isLoading ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : isPlaying ? (
                        <Square className="size-3 fill-current" />
                      ) : isVoiceLocked ? (
                        <Lock className="size-3.5 text-amber-500" />
                      ) : (
                        <Play className="size-3.5 fill-current" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Voice Rate & Pitch Sliders */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-stone-200/80 dark:border-slate-800">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                  <span>{isMy ? 'စကားပြောအမြန်နှုန်း (Speed)' : 'Speaking Speed'}</span>
                  <span className="font-mono tabular-nums text-stone-900 dark:text-white">
                    {voiceRatePct >= 0 ? `+${voiceRatePct}%` : `${voiceRatePct}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-20}
                  max={25}
                  step={1}
                  value={voiceRatePct}
                  onChange={(e) => setVoiceRatePct(Number(e.target.value))}
                  className="w-full accent-teal-600 cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] font-semibold text-stone-600 dark:text-slate-300">
                  <span>{isMy ? 'အသံအနိမ့်အမြင့် (Pitch)' : 'Voice Pitch'}</span>
                  <span className="font-mono tabular-nums text-stone-900 dark:text-white">
                    {voicePitchHz >= 0 ? `+${voicePitchHz}Hz` : `${voicePitchHz}Hz`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={1}
                  value={voicePitchHz}
                  onChange={(e) => setVoicePitchHz(Number(e.target.value))}
                  className="w-full accent-teal-600 cursor-pointer"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                disabled={isRunning || !studioJob || parsedSrt.segments.length === 0}
                onClick={() => void runPipeline('voice_only')}
                data-testid="srt-studio-voice-only-btn"
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-5 text-xs font-extrabold text-white transition-colors cursor-pointer disabled:opacity-50"
              >
                {phase === 'generating_voice' ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Volume2 className="size-4" />
                )}
                <span>{isMy ? 'အသံဖိုင်သီးသန့် သွင်းမည်' : 'Generate Voice Only'}</span>
              </button>

              {studioJob?.masterNarrationUrl && (
                <div className="flex-1 min-w-[240px] flex items-center gap-2 rounded-xl border border-teal-500/35 bg-teal-500/10 px-3 py-1.5">
                  <audio src={studioJob.masterNarrationUrl} controls className="h-8 w-full" />
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================ */}
      {/* SUB-SCREEN 5: MUTE ORIGINAL, PAID MOD RENDER & CLOUDFLARE R2     */}
      {/* ================================================================ */}
      {subScreen === 'render' && (
        <div data-testid="srt-render-subscreen" className="space-y-4">
          {renderSubScreenHeader(
            isMy ? '4. Mute Original & Export Final MP4 (R2)' : '4. Mute Original & Export Final MP4 (R2)'
          )}

          <section className="rounded-2xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111720] p-4 sm:p-5 space-y-4">
            {/* Key Toggle Summary Row */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {/* Mute Original Video Audio */}
              <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] px-3 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {editSettingsDraft.muteOriginalAudio ? (
                    <VolumeX className="size-4 text-teal-500 shrink-0" />
                  ) : (
                    <Volume2 className="size-4 text-amber-500 shrink-0" />
                  )}
                  <span className="text-xs font-bold text-stone-800 dark:text-slate-200 truncate">
                    {isMy ? 'မှုရင်းအသံဖျောက်မည်' : 'Mute Original'}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editSettingsDraft.muteOriginalAudio}
                  data-testid="srt-studio-mute-switch"
                  onClick={() => {
                    playUiSound('select');
                    setEditSettingsDraft((prev) => ({
                      ...prev,
                      muteOriginalAudio: !prev.muteOriginalAudio,
                      originalAudioVolume: !prev.muteOriginalAudio ? 0 : 0.15
                    }));
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    editSettingsDraft.muteOriginalAudio ? 'bg-teal-600' : 'bg-stone-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none block size-4.5 rounded-full bg-white shadow-xs transition-transform ${
                      editSettingsDraft.muteOriginalAudio ? 'translate-x-5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {/* Burn-in Ratio-Safe Subtitles */}
              <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] px-3 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Subtitles className="size-4 text-amber-500 shrink-0" />
                  <span className="text-xs font-bold text-stone-800 dark:text-slate-200 truncate">
                    {isMy ? 'Ratio-Safe စာတန်းထိုး' : 'Ratio-Safe Subs'}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editSettingsDraft.burnInSubtitles}
                  onClick={() => {
                    playUiSound('select');
                    setEditSettingsDraft((prev) => ({
                      ...prev,
                      burnInSubtitles: !prev.burnInSubtitles
                    }));
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    editSettingsDraft.burnInSubtitles ? 'bg-amber-500' : 'bg-stone-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none block size-4.5 rounded-full bg-white shadow-xs transition-transform ${
                      editSettingsDraft.burnInSubtitles ? 'translate-x-5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {/* Auto-Cut Recap */}
              <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] px-3 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Scissors className="size-4 text-teal-500 shrink-0" />
                  <span className="text-xs font-bold text-stone-800 dark:text-slate-200 truncate">
                    {isMy ? 'Auto-Cut အခန်းလွတ်ဖြတ်' : 'Auto-Cut Gaps'}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(editSettingsDraft.autoCutRecap)}
                  onClick={() => {
                    playUiSound('select');
                    setEditSettingsDraft((prev) => ({
                      ...prev,
                      autoCutRecap: !prev.autoCutRecap
                    }));
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    editSettingsDraft.autoCutRecap ? 'bg-teal-600' : 'bg-stone-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none block size-4.5 rounded-full bg-white shadow-xs transition-transform ${
                      editSettingsDraft.autoCutRecap ? 'translate-x-5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Paid Mod & Cloudflare R2 Pre-Render Summary */}
            <div className="rounded-xl border border-stone-200/80 dark:border-slate-800 bg-stone-50/70 dark:bg-[#0D1117] px-3.5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-stone-600 dark:text-slate-300">
                <span className="font-bold text-stone-900 dark:text-white">Paid Mod Active:</span>
                <span>{editSummaryParts.join(' · ')}</span>
              </div>
              <button
                type="button"
                onClick={() => setSubScreen('edit')}
                className="text-xs font-bold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
              >
                {isMy ? 'Edit Studio ပြန်ပြင်မည်' : 'Edit in Studio'}
              </button>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={isRunning || !studioJob || parsedSrt.segments.length === 0}
                onClick={() => void runPipeline('voice_and_merge')}
                data-testid="srt-studio-merge-btn"
                className="flex-1 min-w-[240px] inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 px-5 text-xs font-extrabold text-slate-950 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isRunning ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Wand2 className="size-4" />
                )}
                <span>
                  {isMy
                    ? 'Voice သွင်းပြီး မှုရင်းအသံဖျောက် Video တွဲထုတ်မည်'
                    : 'Generate Voice & Export Final MP4'}
                </span>
              </button>

              {isRunning && (
                <button
                  type="button"
                  onClick={() => void handleCancelRunning()}
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 px-4 text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-500/20 cursor-pointer"
                >
                  <span>{isMy ? 'ရပ်မည်' : 'Cancel'}</span>
                </button>
              )}
            </div>

            {/* Live Progress Bar */}
            {(isRunning || phase === 'completed' || phase === 'error') && phaseMessage && (
              <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#0D1117] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-stone-800 dark:text-slate-200 flex items-center gap-2">
                    {isRunning ? (
                      <Loader2 className="size-4 animate-spin text-amber-500" />
                    ) : phase === 'completed' ? (
                      <CheckCircle2 className="size-4 text-teal-500" />
                    ) : (
                      <AlertTriangle className="size-4 text-red-500" />
                    )}
                    <span>{phaseMessage}</span>
                  </span>
                  <span className="font-mono tabular-nums font-bold text-stone-700 dark:text-slate-300">
                    {pipelinePct}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-slate-800">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      phase === 'error'
                        ? 'bg-red-500'
                        : phase === 'completed'
                          ? 'bg-teal-500'
                          : 'bg-gradient-to-r from-amber-500 to-teal-500'
                    }`}
                    style={{ width: `${Math.max(4, Math.min(100, pipelinePct))}%` }}
                  />
                </div>
              </div>
            )}

            {/* Final Merged MP4 Video Output + Post-Render Ratio & Cover Thumbnail + Cloudflare R2 Download */}
            {effectiveOutputMp4Url && studioJob && (
              <div
                data-testid="srt-studio-final-output"
                className="rounded-2xl border border-teal-500/40 bg-teal-500/[0.05] p-4 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Film className="size-4 text-teal-600 dark:text-teal-400 shrink-0" />
                    <span className="text-sm font-extrabold text-stone-900 dark:text-white truncate">
                      {isMy ? 'Final Dubbed Video (အသင့်ဖြစ်ပါပြီ)' : 'Final Dubbed Video Ready'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {postRenderUpdatedTag && (
                      <span
                        data-testid="srt-post-render-updated-badge"
                        className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 dark:text-amber-300"
                      >
                        ✓ {postRenderUpdatedTag}
                      </span>
                    )}
                    <span className="font-mono text-[11px] font-semibold text-teal-700 dark:text-teal-300">
                      {studioJob.r2OutputKey ? 'Cloudflare R2 Direct' : 'Verified MP4'}
                    </span>
                  </div>
                </div>

                <div className="overflow-hidden rounded-xl border border-stone-200 dark:border-slate-800 bg-black aspect-video flex items-center justify-center">
                  <video
                    key={`${effectiveOutputMp4Url}#rev${renderRevision}`}
                    src={effectiveOutputMp4Url}
                    controls
                    playsInline
                    onError={() => {
                      if (
                        studioJob.r2OutputUrl &&
                        effectiveOutputMp4Url === studioJob.r2OutputUrl &&
                        !r2PreviewFallback
                      ) {
                        setR2PreviewFallback(true);
                      }
                    }}
                    className="h-full w-full object-contain"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={downloadingMp4 || isRunning}
                    onClick={() => void handleDownloadFinalMp4()}
                    data-testid="srt-studio-download-mp4-btn"
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-4 text-xs font-extrabold text-white cursor-pointer disabled:opacity-60"
                  >
                    {downloadingMp4 ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Download className="size-4" />
                    )}
                    <span>
                      {postRenderUpdatedTag
                        ? isMy
                          ? `ပြင်ပြီး MP4 Download (${postRenderUpdatedTag})`
                          : `Download Updated MP4 (${postRenderUpdatedTag})`
                        : studioJob.r2OutputKey
                          ? isMy
                            ? 'Cloudflare R2 MP4 Download'
                            : 'Download MP4 (R2)'
                          : isMy
                            ? 'Final MP4 Download ဆွဲမည်'
                            : 'Download Final MP4'}
                    </span>
                  </button>

                  {studioJob.outputSrtUrl && (
                    <a
                      href={studioJob.outputSrtUrl}
                      download={`${stripExtension(studioJob.sourceVideoName)}.srt`}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] px-3.5 text-xs font-bold text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800"
                    >
                      <FileText className="size-3.5" />
                      <span>.SRT</span>
                    </a>
                  )}

                  {studioJob.masterNarrationUrl && (
                    <a
                      href={studioJob.masterNarrationUrl}
                      download={`${stripExtension(studioJob.sourceVideoName)}_voice.mp3`}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] px-3.5 text-xs font-bold text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800"
                    >
                      <AudioLines className="size-3.5" />
                      <span>Voice .MP3</span>
                    </a>
                  )}

                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => void handlePostRenderApply()}
                    className="ml-auto inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#151C26] px-3 text-xs font-semibold text-stone-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="size-3.5" />
                    <span>{isMy ? 'ပြန်တွဲမည်' : 'Re-Merge'}</span>
                  </button>
                </div>

                {/* ========================================================= */}
                {/* POST-RENDER STUDIO: RATIO CHANGE + 0:00 COVER THUMBNAIL   */}
                {/* ========================================================= */}
                <div
                  data-testid="srt-post-render-panel"
                  className="rounded-2xl border border-amber-500/35 bg-white dark:bg-[#0D1117] p-3.5 sm:p-4 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <SlidersHorizontal className="size-4 text-amber-500 shrink-0" />
                        <h3 className="text-xs sm:text-sm font-extrabold text-stone-900 dark:text-white">
                          {isMy
                            ? 'Render ပြီးနောက် Ratio ပြောင်း & ရှေ့ဆုံး Cover Thumbnail ထည့်မည်'
                            : 'Post-Render: Change Ratio & Add 0:00 Cover Thumbnail'}
                        </h3>
                      </div>
                      <p className="text-[11px] leading-relaxed text-stone-500 dark:text-slate-400">
                        {isMy
                          ? 'အသံပြန်သွင်းစရာမလိုဘဲ Video Ratio ပြောင်းပြီး ရှေ့ဆုံး 0:00 မှာ Cover Thumbnail ထည့်ကာ Video အသစ်ပြန်ထုတ် → ပြန်ဒေါင်းနိုင်ပါသည်။'
                          : 'Switch aspect ratio & prepend a 0:00 cover thumbnail without re-generating voice, then re-download the updated MP4.'}
                      </p>
                    </div>
                  </div>

                  {/* 1) Aspect Ratio Selector */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-stone-600 dark:text-slate-300">
                        {isMy ? '1. Video Ratio ပြောင်းမည်' : '1. Output Aspect Ratio'}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={editSettingsDraft.fitMode !== 'crop'}
                        data-testid="srt-post-render-fitmode-switch"
                        onClick={() => {
                          playUiSound('select');
                          setEditSettingsDraft((prev) => ({
                            ...prev,
                            fitMode: prev.fitMode === 'crop' ? 'pad' : 'crop'
                          }));
                          setPostRenderUpdatedTag(null);
                        }}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-bold text-stone-600 dark:text-slate-300 cursor-pointer shrink-0"
                      >
                        <span>{isMy ? 'Blur BG Fit' : 'Blur BG Fit'}</span>
                        <span
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                            editSettingsDraft.fitMode !== 'crop'
                              ? 'bg-amber-500'
                              : 'bg-stone-300 dark:bg-slate-700'
                          }`}
                        >
                          <span
                            className={`pointer-events-none block size-3.5 rounded-full bg-white shadow-xs transition-transform ${
                              editSettingsDraft.fitMode !== 'crop'
                                ? 'translate-x-4.5'
                                : 'translate-x-0.5'
                            }`}
                          />
                        </span>
                      </button>
                    </div>

                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                      {POST_RENDER_RATIO_OPTIONS.map((opt) => {
                        const active = editSettingsDraft.aspectRatio === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isRunning}
                            data-testid={`srt-post-render-ratio-${opt.id.replace(':', 'x')}`}
                            onClick={() => {
                              playUiSound('select');
                              setEditSettingsDraft((prev) =>
                                applyPostRenderAspectRatio(prev, opt.id)
                              );
                              setPostRenderUpdatedTag(null);
                            }}
                            className={`flex flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition-all cursor-pointer disabled:opacity-50 ${
                              active
                                ? 'border-amber-500 bg-amber-500 text-slate-950 shadow-xs'
                                : 'border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-[#111720] text-stone-800 dark:text-slate-200 hover:border-amber-500/50'
                            }`}
                          >
                            <span className="text-xs font-extrabold leading-tight">{opt.label}</span>
                            <span
                              className={`text-[10px] font-semibold leading-tight mt-0.5 ${
                                active ? 'text-slate-900/80' : 'text-stone-500 dark:text-slate-400'
                              }`}
                            >
                              {isMy ? opt.subLabelMy : opt.subLabelEn}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <p className="text-[10px] text-teal-700 dark:text-teal-400 font-medium">
                      {isMy
                        ? '✓ Ratio ပြောင်းတိုင်း စာတန်းထိုးကို ဗီဒီယိုဘောင်အတွင်း ဘောင်မကျော်အောင် အလိုလိုချိန်ညှိပေးပါသည်။'
                        : '✓ Subtitles automatically recalibrate to fill cleanly inside the selected ratio frame without overflow.'}
                    </p>
                  </div>

                  {/* 2) 0:00 Cover Thumbnail Controls */}
                  <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-50/80 dark:bg-[#111720] p-3 space-y-3">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2 min-w-0">
                        <ImageIcon className="size-4 text-amber-500 shrink-0 mt-0.5" />
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <p className="text-xs font-extrabold leading-snug text-stone-900 dark:text-white">
                              {isMy
                                ? '2. Video ရှေ့ဆုံး (0:00) Cover Thumbnail ထည့်မည်'
                                : '2. Prepend Cover Thumbnail at 0:00'}
                            </p>
                            {isFreeTier && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-700 dark:text-amber-300 shrink-0">
                                <Lock className="size-2.5" />
                                Paid
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] leading-snug text-stone-500 dark:text-slate-400">
                            {isMy
                              ? 'ဗီဒီယိုစဖွင့်ချိန် 0:00 မှာ Cover ပုံထည့်ပြီးမှ အသံနဲ့ဗီဒီယို စတင်ပါမည်'
                              : 'Frame 0 shows your cover image while keeping voice & subtitles 100% synced'}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={!isFreeTier && Boolean(editSettingsDraft.introThumbnail?.enabled)}
                        aria-label="Enable 0:00 Cover Thumbnail"
                        data-testid="srt-post-render-thumb-switch"
                        disabled={isFreeTier}
                        onClick={() => {
                          if (isFreeTier) {
                            playUiSound('blocked');
                            return;
                          }
                          playUiSound('select');
                          setEditSettingsDraft((prev) =>
                            applyPostRenderIntroThumbnail(prev, {
                              enabled: !prev.introThumbnail?.enabled
                            })
                          );
                          setPostRenderUpdatedTag(null);
                        }}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          !isFreeTier && editSettingsDraft.introThumbnail?.enabled
                            ? 'bg-amber-500'
                            : 'bg-stone-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`pointer-events-none block size-4.5 rounded-full bg-white shadow-xs transition-transform ${
                            !isFreeTier && editSettingsDraft.introThumbnail?.enabled
                              ? 'translate-x-5'
                              : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>

                    <input
                      ref={postRenderThumbInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        e.target.value = '';
                        void handlePostRenderThumbnailFile(f);
                      }}
                    />

                    <div className="flex flex-wrap items-center gap-3">
                      {!isFreeTier && editSettingsDraft.introThumbnail?.dataUrl ? (
                        <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg border border-amber-500/40 bg-black">
                          <img
                            src={editSettingsDraft.introThumbnail.dataUrl}
                            alt="Cover thumbnail preview"
                            className={`h-full w-full ${
                              editSettingsDraft.introThumbnail.fitMode === 'contain'
                                ? 'object-contain'
                                : 'object-cover'
                            }`}
                          />
                        </div>
                      ) : (
                        <div className="flex h-14 w-24 shrink-0 items-center justify-center rounded-lg border border-dashed border-stone-300 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-400 dark:text-slate-500">
                          <ImageIcon className="size-5" />
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[160px]">
                        <button
                          type="button"
                          disabled={isRunning || isFreeTier}
                          data-testid="srt-post-render-thumb-upload-btn"
                          onClick={() => postRenderThumbInputRef.current?.click()}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 px-3 text-xs font-extrabold text-slate-950 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {isFreeTier ? <Lock className="size-3.5" /> : <Upload className="size-3.5" />}
                          <span>
                            {isFreeTier
                              ? isMy
                                ? 'Cover Thumbnail · Paid Only'
                                : 'Cover Image (Paid)'
                              : editSettingsDraft.introThumbnail?.dataUrl
                                ? isMy
                                  ? 'Thumbnail ပုံပြောင်းမည်'
                                  : 'Change Cover'
                                : isMy
                                  ? 'Cover Thumbnail ပုံရွေးမည်'
                                  : 'Upload Cover Image'}
                          </span>
                        </button>

                        {editSettingsDraft.introThumbnail?.dataUrl && (
                          <button
                            type="button"
                            disabled={isRunning}
                            aria-label="Remove Cover Thumbnail"
                            data-testid="srt-post-render-thumb-remove-btn"
                            onClick={() => {
                              playUiSound('tap');
                              setEditSettingsDraft((prev) =>
                                applyPostRenderIntroThumbnail(prev, {
                                  enabled: false,
                                  dataUrl: ''
                                })
                              );
                              setPostRenderUpdatedTag(null);
                            }}
                            className="inline-flex h-9 items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-500/20 cursor-pointer"
                          >
                            <Trash2 className="size-3.5" />
                            <span>{isMy ? 'ဖျက်မည်' : 'Remove'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {(editSettingsDraft.introThumbnail?.enabled ||
                      editSettingsDraft.introThumbnail?.dataUrl) && (
                      <div className="space-y-2.5 pt-1 border-t border-stone-200/80 dark:border-slate-800">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-stone-600 dark:text-slate-300">
                            {isMy ? 'Thumbnail ပြသချိန်' : 'Cover Duration'}
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            {POST_RENDER_THUMB_DURATIONS.map((sec) => {
                              const currentSec =
                                editSettingsDraft.introThumbnail?.durationSec ?? 1.5;
                              const active = Math.abs(currentSec - sec) < 0.05;
                              return (
                                <button
                                  key={sec}
                                  type="button"
                                  disabled={isRunning}
                                  data-testid={`srt-post-render-thumb-dur-${String(sec).replace('.', '_')}`}
                                  onClick={() => {
                                    playUiSound('select');
                                    setEditSettingsDraft((prev) =>
                                      applyPostRenderIntroThumbnail(prev, { durationSec: sec })
                                    );
                                    setPostRenderUpdatedTag(null);
                                  }}
                                  className={`h-7 rounded-lg border px-2 text-[11px] font-bold tabular-nums transition-colors cursor-pointer ${
                                    active
                                      ? 'border-amber-500 bg-amber-500 text-slate-950'
                                      : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-700 dark:text-slate-300 hover:border-amber-500/50'
                                  }`}
                                >
                                  {sec === Math.floor(sec) ? `${sec}s` : `${sec.toFixed(1)}s`}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-stone-600 dark:text-slate-300">
                            {isMy ? 'ပုံအနေအထား' : 'Cover Fit'}
                          </span>
                          <div className="inline-flex items-center gap-1">
                            {(
                              [
                                { id: 'cover', my: 'ဘောင်အပြည့်', en: 'Fill Frame' },
                                { id: 'contain', my: 'ပုံအပြည့် (Blur BG)', en: 'Fit (Blur BG)' }
                              ] as const
                            ).map((mode) => {
                              const active =
                                (editSettingsDraft.introThumbnail?.fitMode || 'cover') === mode.id;
                              return (
                                <button
                                  key={mode.id}
                                  type="button"
                                  disabled={isRunning}
                                  data-testid={`srt-post-render-thumb-fit-${mode.id}`}
                                  onClick={() => {
                                    playUiSound('select');
                                    setEditSettingsDraft((prev) =>
                                      applyPostRenderIntroThumbnail(prev, { fitMode: mode.id })
                                    );
                                    setPostRenderUpdatedTag(null);
                                  }}
                                  className={`h-7 rounded-lg border px-2.5 text-[11px] font-bold transition-colors cursor-pointer ${
                                    active
                                      ? 'border-amber-500 bg-amber-500 text-slate-950'
                                      : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-700 dark:text-slate-300 hover:border-amber-500/50'
                                  }`}
                                >
                                  {isMy ? mode.my : mode.en}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 3) Fast Re-Render & Re-Download CTA */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => void handlePostRenderApply()}
                      data-testid="srt-post-render-apply-btn"
                      className="flex-1 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 px-4 py-2.5 text-xs font-extrabold leading-snug text-center text-slate-950 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {phase === 'rendering_video' ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Sparkles className="size-4" />
                      )}
                      <span>
                        {phase === 'rendering_video'
                          ? isMy
                            ? `Video အသစ်ထုတ်နေသည် (${pipelinePct}%)...`
                            : `Re-Rendering (${pipelinePct}%)...`
                          : isMy
                            ? `Ratio (${editSettingsDraft.aspectRatio === 'original' ? 'Original' : editSettingsDraft.aspectRatio})${
                                editSettingsDraft.introThumbnail?.enabled &&
                                editSettingsDraft.introThumbnail?.dataUrl
                                  ? ' + Cover'
                                  : ''
                              } ဖြင့် Video ပြန်ထုတ်မည် (အသံမပြောင်းပါ)`
                            : `Apply ${editSettingsDraft.aspectRatio}${
                                editSettingsDraft.introThumbnail?.enabled &&
                                editSettingsDraft.introThumbnail?.dataUrl
                                  ? ' + Cover'
                                  : ''
                              } & Re-Render (Fast)`}
                      </span>
                    </button>

                    {postRenderUpdatedTag && !isRunning && (
                      <button
                        type="button"
                        disabled={downloadingMp4}
                        onClick={() => void handleDownloadFinalMp4()}
                        data-testid="srt-post-render-redownload-btn"
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-4 text-xs font-extrabold text-white transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {downloadingMp4 ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Download className="size-4" />
                        )}
                        <span>
                          {isMy ? 'Video အသစ် ပြန်ဒေါင်းမည်' : 'Re-Download Updated MP4'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};

export default SrtPromptDubStudioPage;
