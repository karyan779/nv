import React, { useMemo, useState } from 'react';
import { Ban, Check, Lock, Sparkles } from 'lucide-react';
import {
  COLOR_SHIFT_PRESETS,
  type ColorShiftFilterCategory,
  type ColorShiftPresetId
} from '../utils/recapEngine';
import { playUiSound } from '../utils/soundEffects';

export interface CapCutFilterGridProps {
  uiLang: 'my' | 'en';
  enabled: boolean;
  selectedPresetId: ColorShiftPresetId;
  disabled?: boolean;
  testIdPrefix?: string;
  onSelectNone: () => void;
  onSelectPreset: (presetId: ColorShiftPresetId) => void;
}

const FILTER_TABS: ReadonlyArray<{
  id: 'all' | ColorShiftFilterCategory;
  labelEn: string;
  labelMy: string;
}> = [
  { id: 'all', labelEn: 'All (20)', labelMy: 'အားလုံး (၂၀)' },
  { id: 'hd', labelEn: '4K / 8K HD', labelMy: '4K / 8K HD' },
  { id: 'featured', labelEn: 'Featured', labelMy: 'လူကြိုက်များ' },
  { id: 'cinema', labelEn: 'Cinema', labelMy: 'ရုပ်ရှင်' },
  { id: 'mood', labelEn: 'Mood', labelMy: 'စတိုင်' }
];

export const CapCutFilterGrid: React.FC<CapCutFilterGridProps> = ({
  uiLang,
  enabled,
  selectedPresetId,
  disabled = false,
  testIdPrefix = 'capcut-filter',
  onSelectNone,
  onSelectPreset
}) => {
  const isMy = uiLang === 'my';
  const [activeCat, setActiveCat] = useState<'all' | ColorShiftFilterCategory>('all');

  const visiblePresets = useMemo(() => {
    if (activeCat === 'all') return COLOR_SHIFT_PRESETS;
    return COLOR_SHIFT_PRESETS.filter((p) => p.category === activeCat);
  }, [activeCat]);

  const activePreset = useMemo(
    () => COLOR_SHIFT_PRESETS.find((p) => p.id === selectedPresetId),
    [selectedPresetId]
  );

  return (
    <div
      data-testid={`${testIdPrefix}-panel`}
      className={`space-y-2.5 rounded-xl border border-stone-200/80 bg-stone-50/70 p-3 dark:border-slate-800 dark:bg-[#111722] ${
        disabled ? 'opacity-65' : ''
      }`}
    >
      {/* Header + Active Filter Name */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="size-3.5 text-amber-500 shrink-0" />
          <span className="text-[11px] font-bold text-stone-800 dark:text-slate-100">
            {isMy ? 'CapCut စတိုင် Video Filters (၂၀ မျိုး)' : 'CapCut-Style Video Filters (20 FX)'}
          </span>
          {disabled && (
            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-600 dark:text-amber-400">
              <Lock className="size-2.5" />
              Paid
            </span>
          )}
        </div>
        <span className="text-[10.5px] font-bold text-amber-700 dark:text-amber-300">
          {enabled && activePreset
            ? `${activePreset.labelEn}${isMy ? ` · ${activePreset.labelMy}` : ''}`
            : isMy
              ? 'မူရင်း (Filter မထည့်ပါ)'
              : 'None (Original)'}
        </span>
      </div>

      {/* Category Filter Bar */}
      <div className="flex flex-wrap items-center gap-1">
        {FILTER_TABS.map((tab) => {
          const isTabActive = activeCat === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={disabled}
              data-testid={`${testIdPrefix}-cat-${tab.id}`}
              onClick={() => {
                playUiSound('select');
                setActiveCat(tab.id);
              }}
              className={`h-7 whitespace-nowrap rounded-lg border px-2.5 text-[10.5px] font-bold transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                isTabActive
                  ? 'border-teal-500 bg-teal-500 text-slate-950'
                  : 'border-stone-200 bg-white text-stone-600 hover:border-amber-500/60 dark:border-slate-700/80 dark:bg-[#0D111A] dark:text-slate-300'
              }`}
            >
              {isMy ? tab.labelMy : tab.labelEn}
            </button>
          );
        })}
      </div>

      {/* Visual Filter Tiles Grid (4 cols mobile, 5 cols desktop — matching CapCut layout) */}
      <div
        data-testid={`${testIdPrefix}-grid`}
        className="grid max-h-[250px] grid-cols-3 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-4 md:grid-cols-5"
      >
        {/* None / Original Tile */}
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testIdPrefix}-none`}
          onClick={() => {
            playUiSound('select');
            onSelectNone();
          }}
          className={`flex flex-col items-center justify-between overflow-hidden rounded-xl border transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
            !enabled
              ? 'border-amber-500 bg-amber-500/15 ring-1 ring-amber-500/50 dark:border-amber-400'
              : 'border-stone-200 bg-white hover:border-amber-500/50 dark:border-slate-700/80 dark:bg-[#0D111A]'
          }`}
        >
          <div className="flex h-11 w-full items-center justify-center bg-stone-200/70 text-stone-500 dark:bg-slate-800/80 dark:text-slate-400">
            <Ban className="size-4" />
          </div>
          <span
            className={`w-full truncate px-1 py-1 text-center text-[10px] font-bold ${
              !enabled
                ? 'bg-amber-500 text-slate-950'
                : 'text-stone-700 dark:text-slate-300'
            }`}
          >
            {isMy ? 'မူရင်း' : 'None'}
          </span>
        </button>

        {/* 20 CapCut-Style Filter Tiles */}
        {visiblePresets.map((preset) => {
          const isSelected = enabled && selectedPresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              data-testid={`${testIdPrefix}-${preset.id}`}
              onClick={() => {
                playUiSound('select');
                onSelectPreset(preset.id);
              }}
              className={`group relative flex flex-col items-center justify-between overflow-hidden rounded-xl border transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                isSelected
                  ? 'border-amber-500 bg-amber-500/15 ring-1 ring-amber-500/50 dark:border-amber-400'
                  : 'border-stone-200 bg-white hover:border-amber-500/60 dark:border-slate-700/80 dark:bg-[#0D111A]'
              }`}
            >
              <div
                className="relative flex h-11 w-full items-center justify-center overflow-hidden"
                style={{ background: preset.swatchGradient }}
              >
                {/* Subtle cinematic landscape silhouette preview inside swatch */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-black/45 to-transparent" />
                {preset.category === 'hd' && (
                  <span className="absolute top-1 left-1 rounded bg-black/55 px-1 py-0.5 font-mono text-[8px] font-extrabold text-white">
                    HD
                  </span>
                )}
                {isSelected && (
                  <span className="relative z-10 flex size-5 items-center justify-center rounded-full bg-black/65 text-amber-300">
                    <Check className="size-3 stroke-[3]" />
                  </span>
                )}
              </div>
              <span
                className={`w-full truncate px-1 py-1 text-center text-[10px] font-bold ${
                  isSelected
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-stone-700 dark:text-slate-200'
                }`}
              >
                {preset.labelEn}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
