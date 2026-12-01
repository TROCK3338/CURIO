import { useEffect, useState } from 'react';
import { Hand, MousePointerClick } from 'lucide-react';

const SEEN_KEY = 'curio.taphold-hint.seen';

function wasSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* private browsing */
  }
}

/**
 * First-time coachmark teaching users about the tap-and-hold (or right-click)
 * radial menu on any save card. Dismisses permanently the first time they use it
 * or tap "Got it".
 */
export function TapHoldHint() {
  const [seen, setSeen] = useState(wasSeen);
  const [isTouch, setIsTouch] = useState(true);

  useEffect(() => {
    setIsTouch(window.matchMedia?.('(pointer: coarse)').matches ?? true);
    const onUsed = () => {
      markSeen();
      setSeen(true);
    };
    window.addEventListener('curio:longpress-used', onUsed);
    return () => window.removeEventListener('curio:longpress-used', onUsed);
  }, []);

  if (seen) return null;

  const dismiss = () => {
    markSeen();
    setSeen(true);
  };

  return (
    <div className="flex items-center gap-3 rounded-2xl border border-primary/30 bg-card px-3.5 py-2.5 animate-in">
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
        {isTouch ? (
          <>
            <span className="absolute inset-0 animate-ping rounded-xl bg-primary/25" />
            <Hand className="relative h-4 w-4" />
          </>
        ) : (
          <MousePointerClick className="h-4 w-4" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold leading-tight">
          {isTouch ? 'Tip: Tap & hold any save' : 'Tip: Right-click any save'}
        </p>
        <p className="text-[12.5px] text-muted-foreground">
          {isTouch
            ? 'Drag to add to a board, clear, or share'
            : 'Quickly add to a board, clear, or share'}
        </p>
      </div>
      <button
        type="button"
        onClick={dismiss}
        className="shrink-0 rounded-full bg-elevated px-3 py-1 text-xs font-semibold hover:bg-accent"
      >
        Got it
      </button>
    </div>
  );
}
