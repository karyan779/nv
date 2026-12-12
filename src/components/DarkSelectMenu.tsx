import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface DarkSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  orbGradient?: string;
  badge?: string;
  disabled?: boolean;
}

interface DarkSelectMenuProps {
  id?: string;
  label?: string;
  value: string;
  options: readonly DarkSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  testId?: string;
  placeholder?: string;
  openUpward?: boolean;
}

export const DarkSelectMenu: React.FC<DarkSelectMenuProps> = ({
  id,
  label,
  value,
  options,
  onChange,
  disabled = false,
  testId,
  placeholder = 'Select...',
  openUpward = false
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((opt) => opt.value === value) || options[0];

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      {label && (
        <label
          htmlFor={id}
          className="mb-1.5 block text-[11px] font-semibold text-stone-600 dark:text-slate-300"
        >
          {label}
        </label>
      )}
      <button
        id={id}
        type="button"
        data-testid={testId}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
          open
            ? 'border-amber-500/80 bg-white dark:bg-[#141B29] text-stone-900 dark:text-white'
            : 'border-stone-200 dark:border-slate-700/80 bg-stone-50 dark:bg-[#111722] text-stone-900 dark:text-slate-100 hover:border-stone-300 dark:hover:border-slate-600'
        }`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {selected?.orbGradient && (
            <span
              aria-hidden="true"
              className="size-4 shrink-0 rounded-full border border-white/20"
              style={{ background: selected.orbGradient }}
            />
          )}
          <span className="truncate">{selected ? selected.label : placeholder}</span>
        </span>
        <ChevronDown
          className={`size-3.5 shrink-0 text-stone-400 dark:text-slate-400 transition-transform duration-150 ${
            open ? 'rotate-180 text-amber-500' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          data-testid={testId ? `${testId}-menu` : undefined}
          className={`absolute left-0 right-0 z-50 max-h-64 overflow-y-auto rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#0F1522] p-1 shadow-xl ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            const isOptDisabled = Boolean(opt.disabled);
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                aria-disabled={isOptDisabled}
                disabled={isOptDisabled}
                onClick={() => {
                  if (isOptDisabled) return;
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                  isOptDisabled
                    ? 'opacity-50 cursor-not-allowed text-stone-400 dark:text-slate-500'
                    : isSelected
                      ? 'cursor-pointer bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold'
                      : 'cursor-pointer text-stone-700 dark:text-slate-200 hover:bg-stone-100 dark:hover:bg-slate-800/80'
                }`}
              >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {opt.orbGradient && (
                    <span
                      aria-hidden="true"
                      className="size-4 shrink-0 rounded-full border border-white/20"
                      style={{ background: opt.orbGradient }}
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.sublabel && (
                      <span className="block truncate text-[10px] text-stone-500 dark:text-slate-400 font-normal">
                        {opt.sublabel}
                      </span>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {opt.badge && (
                    <span className="font-mono text-[10px] text-stone-400 dark:text-slate-400">
                      {opt.badge}
                    </span>
                  )}
                  {isSelected && <Check className="size-3.5 text-amber-500" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
