import React, { useMemo, useRef, useState } from 'react';
import { Crown, Loader2, Lock, Play, Sparkles, Square, Volume2 } from 'lucide-react';
import {
  VOICE_OPTIONS,
  getClientAuthHeaders,
  getUserGeminiKeysPayload,
  getVoicePreviewSampleText,
  type VoiceOptionMeta
} from '../utils/recapEngine';
import { playUiSound } from '../utils/soundEffects';

export interface DubVoiceSelectorPanelProps {
  uiLang: 'my' | 'en';
  selectedVoiceId: string;
  onSelectVoice: (voice: VoiceOptionMeta) => void;
  compact?: boolean;
  disabled?: boolean;
  isFreeTier?: boolean;
  onUpgradeClick?: () => void;
}

type VoiceFilterTab = 'all' | 'free' | 'pro';

function normalizeVoiceId(raw: string): string {
  if (raw === 'my-MM-NilarNeural') return 'female';
  if (raw === 'my-MM-ThihaNeural') return 'male';
  return raw || 'female';
}

export const DubVoiceSelectorPanel: React.FC<DubVoiceSelectorPanelProps> = ({
  uiLang,
  selectedVoiceId,
  onSelectVoice,
  compact = false,
  disabled = false,
  isFreeTier = false,
  onUpgradeClick
}) => {
  const isMy = uiLang === 'my';
  const [tierTab, setTierTab] = useState<VoiceFilterTab>('all');
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const normalizedSelected = normalizeVoiceId(selectedVoiceId);
  const freeCount = useMemo(() => VOICE_OPTIONS.filter((v) => v.tier === 'free').length, []);
  const proCount = useMemo(() => VOICE_OPTIONS.filter((v) => v.tier === 'pro').length, []);

  const filteredVoices = useMemo(() => {
    if (tierTab === 'free') return VOICE_OPTIONS.filter((v) => v.tier === 'free');
    if (tierTab === 'pro') return VOICE_OPTIONS.filter((v) => v.tier === 'pro');
    return VOICE_OPTIONS;
  }, [tierTab]);

  const activeVoice = useMemo(
    () => VOICE_OPTIONS.find((v) => v.id === normalizedSelected) || VOICE_OPTIONS[1] || VOICE_OPTIONS[0],
    [normalizedSelected]
  );

  const stopPreviewAudio = () => {
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {}
      audioRef.current = null;
    }
    setPlayingVoiceId(null);
  };

  const handleLockedProNotice = () => {
    playUiSound('blocked');
    setPreviewErr(
      isMy
        ? '🔒 Pro AI Voice များသည် Paid Plan တွင်သာ အသုံးပြုနိုင်ပါသည်။ Free Mode တွင် Free AI Voice 12 မျိုးကို အခမဲ့ သုံးနိုင်ပါသည်။'
        : '🔒 Pro AI Voices require a Paid Plan. Free Mode includes all 12 Free AI Voices.'
    );
  };

  const handlePreviewVoice = async (e: React.MouseEvent, voice: VoiceOptionMeta) => {
    e.stopPropagation();
    setPreviewErr(null);

    if (isFreeTier && voice.tier === 'pro') {
      stopPreviewAudio();
      handleLockedProNotice();
      return;
    }

    if (playingVoiceId === voice.id) {
      stopPreviewAudio();
      return;
    }

    stopPreviewAudio();
    setPreviewLoadingId(voice.id);
    try {
      const geminiPayload = getUserGeminiKeysPayload();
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
            ? 'Pro AI Voice အတွက် Gemini API Key မရှိသေးတာ (သို့) Quota ပြည့်နေတာကြောင့် ရိုးရိုးအသံဖြင့် ယာယီဖွင့်ပြထားပါသည်။ Settings တွင် Gemini Key ထည့်ပေးပါ။'
            : 'Pro AI Voice fell back to standard voice (add a Gemini API Key in Settings or check quota).'
        );
      }

      const audioSrc = data.audio_base64.startsWith('data:')
        ? data.audio_base64
        : `data:audio/wav;base64,${data.audio_base64}`;
      const audio = new Audio(audioSrc);
      audioRef.current = audio;
      setPlayingVoiceId(voice.id);
      audio.onended = () => {
        setPlayingVoiceId((cur) => (cur === voice.id ? null : cur));
      };
      audio.onerror = () => {
        setPlayingVoiceId((cur) => (cur === voice.id ? null : cur));
      };
      await audio.play();
    } catch (err) {
      setPreviewErr(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setPreviewLoadingId(null);
    }
  };

  return (
    <div className="space-y-3" data-testid="dub-voice-selector-panel">
      {/* Header + Tier Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Volume2 className="size-4 text-amber-500 shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-stone-900 dark:text-white truncate">
              {isMy
                ? 'AI အသံရွေးချယ်ရန် (Free AI Voice + Paid Pro Voice)'
                : 'Select AI Voice (Free AI Voices + Paid Pro Voices)'}
            </p>
            <p className="text-[11px] text-stone-500 dark:text-slate-400 truncate">
              {isMy ? activeVoice.nameMy : activeVoice.nameEn}
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-xl border border-stone-200 dark:border-slate-800 bg-stone-100 dark:bg-[#0D1117] p-0.5 text-[11px] font-bold">
          <button
            type="button"
            onClick={() => {
              playUiSound('tap');
              setTierTab('all');
            }}
            className={`rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${
              tierTab === 'all'
                ? 'bg-white dark:bg-[#1B2432] text-stone-900 dark:text-white shadow-xs'
                : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
            }`}
          >
            {isMy ? `အားလုံး (${VOICE_OPTIONS.length})` : `All (${VOICE_OPTIONS.length})`}
          </button>
          <button
            type="button"
            onClick={() => {
              playUiSound('tap');
              setTierTab('free');
            }}
            className={`rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${
              tierTab === 'free'
                ? 'bg-teal-600 text-white shadow-xs'
                : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
            }`}
          >
            {isMy ? `Free AI (${freeCount})` : `Free AI (${freeCount})`}
          </button>
          <button
            type="button"
            onClick={() => {
              playUiSound('tap');
              setTierTab('pro');
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${
              tierTab === 'pro'
                ? 'bg-amber-500 text-slate-950 shadow-xs'
                : 'text-stone-500 dark:text-slate-400 hover:text-stone-900 dark:hover:text-white'
            }`}
          >
            {isFreeTier ? <Lock className="size-3" /> : <Crown className="size-3" />}
            <span>{isMy ? `Paid Pro (${proCount})` : `Paid Pro (${proCount})`}</span>
          </button>
        </div>
      </div>

      {previewErr && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          <span>{previewErr}</span>
          {isFreeTier && onUpgradeClick && (
            <button
              type="button"
              onClick={onUpgradeClick}
              className="rounded-lg bg-amber-500 hover:bg-amber-400 px-2 py-0.5 text-[10px] font-bold text-slate-950 cursor-pointer shrink-0"
            >
              {isMy ? 'Paid ဖွင့်မည်' : 'Upgrade'}
            </button>
          )}
        </div>
      )}

      {/* Voice Grid */}
      <div
        className={`grid grid-cols-1 sm:grid-cols-2 gap-2 ${
          compact ? 'max-h-60 overflow-y-auto pr-1' : 'max-h-[380px] overflow-y-auto pr-1'
        }`}
      >
        {filteredVoices.map((voice) => {
          const isSelected = normalizedSelected === voice.id;
          const isPro = voice.tier === 'pro';
          const isLockedPro = isFreeTier && isPro;
          const isLoading = previewLoadingId === voice.id;
          const isPlaying = playingVoiceId === voice.id;

          return (
            <div
              key={voice.id}
              role="button"
              tabIndex={disabled ? -1 : 0}
              aria-disabled={disabled || isLockedPro}
              onClick={() => {
                if (disabled) return;
                if (isLockedPro) {
                  handleLockedProNotice();
                  return;
                }
                setPreviewErr(null);
                playUiSound('select');
                onSelectVoice(voice);
              }}
              onKeyDown={(e) => {
                if (disabled) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (isLockedPro) {
                    handleLockedProNotice();
                    return;
                  }
                  setPreviewErr(null);
                  playUiSound('select');
                  onSelectVoice(voice);
                }
              }}
              className={`group flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
                disabled || isLockedPro ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
              } ${
                isSelected && !isLockedPro
                  ? isPro
                    ? 'border-amber-500 bg-amber-500/12 ring-1 ring-amber-500/40'
                    : 'border-teal-500 bg-teal-500/10 ring-1 ring-teal-500/35'
                  : 'border-stone-200/80 dark:border-slate-800 bg-stone-50/90 dark:bg-[#151C26] hover:border-amber-500/40'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="size-8 shrink-0 rounded-full shadow-inner ring-1 ring-white/25"
                  style={{ background: voice.orbGradient }}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-xs font-bold text-stone-900 dark:text-white">
                      {(isMy ? voice.nameMy : voice.nameEn).split('·')[0].trim()}
                    </p>
                    {isPro ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                        {isLockedPro ? <Lock className="size-2.5" /> : <Crown className="size-2.5" />}
                        {isLockedPro ? 'LOCKED · PAID' : 'PRO AI'}
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-teal-500/15 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-teal-700 dark:text-teal-300">
                        <Sparkles className="size-2.5" />
                        FREE AI
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[10px] text-stone-500 dark:text-slate-400">
                    {voice.genderLabel} · {voice.tone}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={disabled || isLoading}
                onClick={(e) => handlePreviewVoice(e, voice)}
                title={
                  isLockedPro
                    ? isMy
                      ? 'Paid Plan တွင်သာ နားထောင်နိုင်သည်'
                      : 'Paid Plan required'
                    : isMy
                      ? 'အသံနမူနာ နားထောင်ရန်'
                      : 'Preview voice'
                }
                className={`flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                  isLockedPro
                    ? 'border-stone-200 dark:border-slate-700 bg-white/70 dark:bg-[#0D1117] text-amber-500/80'
                    : isPlaying
                      ? 'border-amber-500 bg-amber-500 text-slate-950'
                      : 'border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-stone-600 dark:text-slate-300 hover:border-amber-500/60 hover:text-amber-500'
                }`}
              >
                {isLockedPro ? (
                  <Lock className="size-3.5" />
                ) : isLoading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : isPlaying ? (
                  <Square className="size-3 fill-current" />
                ) : (
                  <Play className="size-3.5 fill-current" />
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
