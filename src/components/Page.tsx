import React from 'react';
import { cn } from '../utils';

type PageWidth = 'narrow' | 'default' | 'wide';

const widths: Record<PageWidth, string> = {
  narrow: 'max-w-2xl',
  default: 'max-w-4xl',
  wide: 'max-w-6xl',
};

export default function Page({
  width = 'default',
  className,
  children,
}: {
  width?: PageWidth;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'mx-auto w-full px-4 py-6 md:px-8 md:py-10',
        widths[width],
        className,
      )}
    >
      {children}
    </div>
  );
}
