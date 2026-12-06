import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCurrency(amount: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'LKR',
  }).format(amount);
}

export function stripInternalNotice(md: string): string {
  if (!md.trimStart().startsWith('>')) return md;
  const marker = '\n---\n';
  const i = md.indexOf(marker);
  return i === -1 ? md : md.slice(i + marker.length).trimStart();
}
