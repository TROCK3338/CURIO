import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../utils/cn';

export interface RadialAction {
  key: string;
  icon: LucideIcon;
  label: string;
  run: () => void;
}

const HOLD_MS = 420;
const MOVE_TOLERANCE = 10; // px of finger movement that still counts as "holding"
const RADIUS = 86;
const BUTTON = 54;

interface MenuState {
  x: number;
  y: number;
  /** touch: drag onto an icon and release; mouse: click an icon */
  mode: 'touch' | 'mouse';
}

/** Where the icons sit: an arc around the finger, opening toward the middle of the screen. */
function positions(x: number, y: number, count: number) {
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  const toCenter = Math.atan2(cy - y, cx - x);
  const spread = (50 * Math.PI) / 180;
  return Array.from({ length: count }, (_, i) => {
    const a = toCenter + (i - (count - 1) / 2) * spread;
    return { x: x + Math.cos(a) * RADIUS, y: y + Math.sin(a) * RADIUS };
  });
}

/**
 * Pinterest-style long-press: hold a card, the actions fan out around your
 * finger, drag onto one and let go. Right-click opens the same menu on laptops.
 * Taps and scrolling are untouched.
 */
export function LongPress({ actions, children, className }: { actions: () => RadialAction[]; children: ReactNode; className?: string }) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const opened = useRef(false);
  const list = useRef<RadialAction[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  const cancelTimer = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const open = useCallback((x: number, y: number, mode: MenuState['mode']) => {
    list.current = actions();
    opened.current = true;
    setHover(null);
    setMenu({ x, y, mode });
    window.dispatchEvent(new Event('curio:longpress-used'));
  }, [actions]);

  const close = useCallback(() => {
    setMenu(null);
    setHover(null);
    // Let the click that follows touchend be swallowed before resetting
    window.setTimeout(() => { opened.current = false; }, 50);
  }, []);

  const hitTest = useCallback((x: number, y: number) => {
    if (!menu) return null;
    const pts = positions(menu.x, menu.y, list.current.length);
    const i = pts.findIndex(p => Math.hypot(p.x - x, p.y - y) < BUTTON * 0.75);
    return i >= 0 ? i : null;
  }, [menu]);

  // The touch listeners are bound once; keep them pointed at the latest hit test
  const hitTestRef = useRef(hitTest);
  hitTestRef.current = hitTest;

  // Touch handling needs a non-passive touchmove so the page can't scroll while the menu is open
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      start.current = { x: t.clientX, y: t.clientY };
      cancelTimer();
      timer.current = window.setTimeout(() => {
        if (start.current) open(start.current.x, start.current.y, 'touch');
      }, HOLD_MS);
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!opened.current) {
        if (start.current && Math.hypot(t.clientX - start.current.x, t.clientY - start.current.y) > MOVE_TOLERANCE) {
          cancelTimer();
          start.current = null;
        }
        return;
      }
      e.preventDefault();
      setHover(hitTestRef.current(t.clientX, t.clientY));
    };
    const onEnd = (e: TouchEvent) => {
      cancelTimer();
      start.current = null;
      if (!opened.current) return;
      e.preventDefault(); // no click/navigation after a long-press
      const t = e.changedTouches[0];
      const i = hitTestRef.current(t.clientX, t.clientY);
      const action = i !== null ? list.current[i] : null;
      close();
      action?.run();
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: false });
    // A cancelled touch (e.g. Android's own long-press) leaves an open menu up for tapping
    const onCancel = () => { cancelTimer(); start.current = null; };
    el.addEventListener('touchcancel', onCancel);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onCancel);
      cancelTimer();
    };
  }, [open, close]);

  return (
    <div
      ref={ref}
      className={cn(
        'select-none transition-transform duration-200 [-webkit-touch-callout:none]',
        menu && 'relative z-[71] scale-[0.96]', // the pressed card stays bright above the dimmed page
        className,
      )}
      onContextMenu={e => {
        e.preventDefault(); // Android long-press / laptop right-click
        if (!opened.current) open(e.clientX, e.clientY, e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === 'touch' ? 'touch' : 'mouse');
      }}
      onClickCapture={e => { if (opened.current) { e.preventDefault(); e.stopPropagation(); } }}
      onDragStart={e => e.preventDefault()}
    >
      {children}
      {menu && createPortal(
        <RadialMenu menu={menu} actions={list.current} hover={hover} onHover={setHover} onClose={close} />,
        document.body,
      )}
    </div>
  );
}

function RadialMenu({ menu, actions, hover, onHover, onClose }: {
  menu: MenuState;
  actions: RadialAction[];
  hover: number | null;
  onHover: (i: number | null) => void;
  onClose: () => void;
}) {
  const pts = positions(menu.x, menu.y, actions.length);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
    {/* Layers: dim (70) < pressed card (71) < icons (72) */}
    <div className="fixed inset-0 z-[70] bg-black/55 animate-in fade-in" onClick={onClose} onContextMenu={e => { e.preventDefault(); onClose(); }} />
    <div className="pointer-events-none fixed inset-0 z-[72]">
      {/* where the finger is */}
      <span
        className="absolute h-12 w-12 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/70"
        style={{ left: menu.x, top: menu.y }}
      />
      {actions.map((a, i) => {
        const Icon = a.icon;
        const active = hover === i;
        return (
          <button
            key={a.key}
            type="button"
            onClick={e => { e.stopPropagation(); onClose(); a.run(); }}
            onMouseEnter={() => onHover(i)}
            onMouseLeave={() => onHover(null)}
            className={cn(
              'pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full shadow-[0_8px_24px_rgba(0,0,0,0.45)] transition-transform duration-150',
              active ? 'scale-[1.22] bg-foreground text-background' : 'bg-card text-foreground',
            )}
            style={{ left: pts[i].x, top: pts[i].y, width: BUTTON, height: BUTTON }}
            aria-label={a.label}
          >
            <Icon className="h-6 w-6" />
            {active && (
              <span className="absolute -top-9 whitespace-nowrap rounded-full bg-foreground px-2.5 py-1 text-xs font-semibold text-background">
                {a.label}
              </span>
            )}
          </button>
        );
      })}
    </div>
    </>
  );
}
