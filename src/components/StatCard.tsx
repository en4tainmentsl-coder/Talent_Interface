import React from 'react';
import { cn } from '../utils';

type Tone = 'dark' | 'accent' | 'plain';

const tones: Record<Tone, { card: string; icon: string; value: string; caption: string }> = {
  dark: {
    card: 'bg-black text-white shadow-xl',
    icon: 'bg-white/10 text-white',
    value: 'text-white',
    caption: 'text-white/50',
  },
  accent: {
    card: 'bg-emerald-500 text-white shadow-xl',
    icon: 'bg-white/10 text-white',
    value: 'text-white',
    caption: 'text-white/60',
  },
  plain: {
    card: 'bg-white border shadow-sm hover:shadow-md transition-shadow',
    icon: 'bg-gray-50 text-gray-600',
    value: 'text-black',
    caption: 'text-gray-400',
  },
};

// Padding is deliberately flat, not responsive. This card sits inside a
// container-queried grid, so a viewport breakpoint here would widen the padding
// exactly when the cards are narrowest - four across on a wide screen - which is
// the fault this component exists to remove. A container query cannot be used
// instead: a container query never styles the element that establishes the
// container, so it would resolve against the grid and reinstate the same bug.
const PADDING = 'p-5';

function valueSize(value: string): string {
  if (value.length <= 4) return 'text-4xl';
  if (value.length <= 8) return 'text-3xl';
  if (value.length <= 12) return 'text-2xl';
  if (value.length <= 14) return 'text-xl';
  return 'text-base';
}

export default function StatCard({
  icon,
  value,
  caption,
  tone = 'plain',
  iconClassName,
}: {
  icon: React.ReactNode;
  value: string;
  caption: string;
  tone?: Tone;
  iconClassName?: string;
}) {
  const t = tones[tone];
  return (
    <div className={cn('rounded-[2rem]', PADDING, t.card)}>
      <div
        className={cn(
          'mb-4 inline-flex items-center justify-center rounded-2xl p-3',
          t.icon,
          iconClassName,
        )}
      >
        {icon}
      </div>
      <div className={cn('font-bold tabular-nums break-words leading-tight', valueSize(value), t.value)}>
        {value}
      </div>
      <p className={cn('mt-1 text-sm font-medium', t.caption)}>{caption}</p>
    </div>
  );
}
