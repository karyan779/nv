import React, { useMemo, useState } from 'react';
import {
  X,
  Search,
  Download,
  FileText,
  Copy,
  Check,
  Trash2,
  Play,
  Captions
} from 'lucide-react';
import {
  formatDuration,
  exportCuesToPlainText,
  type SubtitleCue,
  type TargetLanguageCode
} from '../utils/recapEngine';
import { playUiSound } from '../utils/soundEffects';

export interface SubtitleEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  uiLang: 'my' | 'en';
  cues: SubtitleCue[];
  activeSubtitleLang: TargetLanguageCode;
  currentTimeSec: number;
  onChangeCues: (nextCues: SubtitleCue[]) => void;
  onSeekToSec: (sec: number) => void;
  onDownloadSrt: () => void;
  onDownloadTxt: () => void;
}

export const SubtitleEditorModal: React.FC<SubtitleEditorModalProps> = ({
  isOpen,
  onClose,
  uiLang,
  cues,
  activeSubtitleLang,
  currentTimeSec,
  onChangeCues,
  onSeekToSec,
  onDownloadSrt,
  onDownloadTxt
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedAll, setCopiedAll] = useState<boolean>(false);

  const filteredCues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return cues.map((cue, index) => ({ cue, index }));
    return cues
      .map((cue, index) => ({ cue, index }))
      .filter(({ cue }) => (cue.text || '').toLowerCase().includes(q));
  }, [cues, searchQuery]);

  if (!isOpen) return null;

  const handleEditCueText = (cueId: string, nextText: string) => {
    onChangeCues(
      cues.map((cue) =>
        cue.id === cueId
          ? {
              ...cue,
              text: nextText,
              ...(activeSubtitleLang === 'my' ? { burmeseText: nextText } : {})
            }
          : cue
      )
    );
  };

  const handleDeleteCue = (cueId: string) => {
    playUiSound('tap');
    onChangeCues(cues.filter((cue) => cue.id !== cueId));
  };

  const handleCopyAll = async () => {
    playUiSound('tap');
    try {
      const plain = exportCuesToPlainText(cues);
      await navigator.clipboard.writeText(plain);
      setCopiedAll(true);
      window.setTimeout(() => setCopiedAll(false), 1800);
    } catch {}
  };

  return (
    <div
      data-testid="subtitle-editor-modal"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={uiLang === 'my' ? 'စာတန်းထိုး တည်းဖြတ်ရန်' : 'Subtitle & Text Editor'}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-stone-200 bg-[#FAF8F4] shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0F141B]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-stone-200/80 px-4 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Captions className="size-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-stone-900 dark:text-white">
                {uiLang === 'my' ? 'စာတန်းထိုး တည်းဖြတ်ရန် (Subtitle Editor)' : 'Subtitle & Text Editor'}
              </h2>
              <p className="truncate text-[11px] text-stone-500 dark:text-slate-400">
                {uiLang === 'my'
                  ? `စုစုပေါင်း ${cues.length} ကြောင်း · ပြင်သမျှ Preview, .SRT, .TXT နှင့် MP4 တွင် တိုက်ရိုက်ပြောင်းပါမည်`
                  : `${cues.length} lines · Edits sync live to Preview, .SRT, .TXT & MP4 Export`}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="subtitle-editor-close-btn"
            onClick={() => {
              playUiSound('tap');
              onClose();
            }}
            aria-label="Close subtitle editor"
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-stone-200/80 bg-white text-stone-600 hover:bg-stone-100 dark:border-slate-700 dark:bg-[#151C26] dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Toolbar: Search + Copy + Downloads */}
        <div className="flex flex-wrap items-center gap-2 border-b border-stone-200/70 bg-white/80 px-4 py-2.5 dark:border-slate-800/80 dark:bg-[#131922]">
          <div className="relative min-w-[160px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              data-testid="subtitle-editor-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={uiLang === 'my' ? 'စာသားရှာရန်...' : 'Search captions...'}
              className="h-8.5 w-full rounded-xl border border-stone-200/90 bg-[#FAF8F4] pr-3 pl-8 text-xs text-stone-900 outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-[#0D1219] dark:text-white"
            />
          </div>

          <button
            type="button"
            onClick={handleCopyAll}
            disabled={cues.length === 0}
            className="inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200/90 bg-white px-2.5 text-[11px] font-semibold text-stone-700 hover:border-amber-400/60 hover:text-stone-900 disabled:opacity-40 dark:border-slate-700 dark:bg-[#151C26] dark:text-slate-200"
          >
            {copiedAll ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
            {copiedAll ? (uiLang === 'my' ? 'ကူးပြီး' : 'Copied') : uiLang === 'my' ? 'ကူးယူ' : 'Copy'}
          </button>

          <button
            type="button"
            data-testid="subtitle-editor-download-srt"
            onClick={onDownloadSrt}
            disabled={cues.length === 0}
            className="inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200/90 bg-white px-2.5 text-[11px] font-semibold text-stone-700 hover:border-amber-400/60 hover:text-stone-900 disabled:opacity-40 dark:border-slate-700 dark:bg-[#151C26] dark:text-slate-200"
          >
            <Download className="size-3.5" />
            .SRT
          </button>

          <button
            type="button"
            data-testid="subtitle-editor-download-txt"
            onClick={onDownloadTxt}
            disabled={cues.length === 0}
            className="inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-amber-500 px-2.5 text-[11px] font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
          >
            <FileText className="size-3.5" />
            .TXT
          </button>
        </div>

        {/* Cue List */}
        <div className="flex-1 space-y-2 overflow-y-auto p-3 sm:p-4">
          {filteredCues.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-stone-300 py-10 text-center text-xs text-stone-500 dark:border-slate-700 dark:text-slate-400">
              {cues.length === 0
                ? uiLang === 'my'
                  ? 'စာတန်းထိုး မရှိသေးပါ။ ဗီဒီယို Generate လုပ်ပြီးမှ တည်းဖြတ်နိုင်ပါသည်။'
                  : 'No captions yet. Generate a video first to edit subtitles.'
                : uiLang === 'my'
                  ? 'ရှာဖွေထားသော စာသားနှင့် ကိုက်ညီမှုမရှိပါ။'
                  : 'No captions match your search.'}
            </div>
          ) : (
            filteredCues.map(({ cue, index }) => {
              const startSec = Math.max(0, (cue.start_ms || 0) / 1000);
              const endSec = Math.max(startSec, (cue.end_ms || 0) / 1000);
              const isCurrent = currentTimeSec >= startSec && currentTimeSec <= endSec + 0.15;

              return (
                <div
                  key={cue.id}
                  data-testid={`subtitle-editor-row-${index}`}
                  className={`rounded-xl border p-2.5 transition-colors ${
                    isCurrent
                      ? 'border-amber-500/80 bg-amber-500/10 dark:border-amber-400/70 dark:bg-amber-500/10'
                      : 'border-stone-200/80 bg-white dark:border-slate-800 dark:bg-[#141B24]'
                  }`}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-md bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-stone-600 dark:bg-slate-800 dark:text-slate-300">
                        #{index + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          playUiSound('tap');
                          onSeekToSec(startSec);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-amber-500/12 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                      >
                        <Play className="size-2.5 fill-current" />
                        {formatDuration(Math.floor(startSec))} – {formatDuration(Math.floor(endSec))}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleDeleteCue(cue.id)}
                      aria-label={`Delete caption ${index + 1}`}
                      className="inline-flex size-6.5 cursor-pointer items-center justify-center rounded-lg text-stone-400 hover:bg-red-500/10 hover:text-red-500 dark:text-slate-500 dark:hover:text-red-400"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>

                  <textarea
                    rows={2}
                    data-testid={`subtitle-editor-input-${index}`}
                    value={cue.text}
                    onChange={(e) => handleEditCueText(cue.id, e.target.value)}
                    className="w-full resize-none rounded-lg border border-stone-200/90 bg-[#FAF8F4] px-2.5 py-1.5 text-xs leading-relaxed text-stone-900 outline-none focus:border-amber-500 dark:border-slate-700/80 dark:bg-[#0D1219] dark:text-white"
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
