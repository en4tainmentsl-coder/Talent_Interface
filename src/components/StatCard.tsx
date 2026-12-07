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
    card: 'bg-white border border-gray-100 shadow-sm',
    icon: 'bg-gray-50 text-gray-600',
    value: 'text-black',
    caption: 'text-gray-400',
  },
};

function valueSize(value: string): string {
  if (value.length <= 4) return 'text-4xl';
  if (value.length <= 8) return 'text-3xl';
  if (value.length <= 13) return 'text-2xl';
  return 'text-xl';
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
    <div className={cn('rounded-[2rem] p-5 md:p-6', t.card)}>
      <div
        className={cn(
          'mb-4 inline-flex shrink-0 items-center justify-center rounded-2xl p-3',
          t.icon,
          iconClassName,
        )}
      >
        {icon}
      </div>
      <div className={cn('min-w-0 font-bold tabular-nums break-words leading-tight', valueSize(value), t.value)}>
        {value}
      </div>
      <p className={cn('mt-1 text-sm font-medium', t.caption)}>{caption}</p>
    </div>
  );
}
