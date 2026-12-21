import type { ComponentPropsWithoutRef, ReactNode } from 'react';

import { cn } from '@/shared/utils';

/* ── Container ─────────────────────────────────────────────────── */
type PillBarProps = ComponentPropsWithoutRef<'div'> & {
  children: ReactNode;
};

/** Used by the project-workspace and settings modules as the horizontal tab strip. */
export function PillBar({ children, className, ...props }: PillBarProps) {
  return (
    <div
      className={cn('inline-flex items-center gap-1 rounded-xl border border-border/50 bg-muted/60 p-1', className)}
      {...props}
    >
      {children}
    </div>
  );
}

/* ── Individual pill button ────────────────────────────────────── */
type PillProps = Omit<ComponentPropsWithoutRef<'button'>, 'onClick'> & {
  isActive: boolean;
  onClick: () => void;
  children: ReactNode;
};

/** A single tab inside PillBar, used by the project-workspace and settings modules. */
export function Pill({ isActive, onClick, children, className, ...props }: PillProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex shrink-0 touch-manipulation items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold outline-none transition-all duration-150 focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 focus-visible:ring-offset-muted',
        isActive
          ? 'bg-card text-foreground shadow-sm ring-1 ring-border/60'
          : 'text-muted-foreground hover:bg-card/60 hover:text-foreground active:bg-card/80',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
