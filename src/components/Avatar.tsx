import React from 'react';
import type { AvatarColor } from '../types';

const COLOR_MAP: Record<AvatarColor, string> = {
  teal: 'bg-teal-700 text-white dark:bg-teal-600',
  slate: 'bg-slate-700 text-white dark:bg-slate-600',
  amber: 'bg-amber-700 text-white dark:bg-amber-600',
  sky: 'bg-sky-700 text-white dark:bg-sky-600',
  rose: 'bg-rose-700 text-white dark:bg-rose-600',
  emerald: 'bg-emerald-700 text-white dark:bg-emerald-600',
};

export const AVATAR_COLORS: { value: AvatarColor; label: string; swatch: string }[] = [
  { value: 'teal', label: 'Teal', swatch: 'bg-teal-700' },
  { value: 'slate', label: 'Slate', swatch: 'bg-slate-700' },
  { value: 'sky', label: 'Sky', swatch: 'bg-sky-700' },
  { value: 'emerald', label: 'Emerald', swatch: 'bg-emerald-700' },
  { value: 'amber', label: 'Amber', swatch: 'bg-amber-700' },
  { value: 'rose', label: 'Rose', swatch: 'bg-rose-700' },
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

interface AvatarProps {
  name: string;
  color: AvatarColor;
  imageUrl?: string | null;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}

export const Avatar: React.FC<AvatarProps> = ({
  name,
  color,
  imageUrl,
  size = 'md',
}) => {
  const sizeClass =
    size === 'sm'
      ? 'h-9 w-9 text-xs'
      : size === 'lg'
        ? 'h-12 w-12 text-base'
        : size === 'xl'
          ? 'h-20 w-20 text-2xl'
          : 'h-10 w-10 text-sm';

  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={name}
        className={`shrink-0 rounded-full object-cover select-none ring-1 ring-white/20 ${sizeClass}`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`shrink-0 rounded-full flex items-center justify-center font-display font-semibold tracking-tight select-none ${sizeClass} ${COLOR_MAP[color] ?? COLOR_MAP.teal}`}
    >
      {getInitials(name)}
    </div>
  );
};
