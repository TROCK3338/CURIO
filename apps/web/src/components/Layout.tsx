import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { UserButton, useUser } from '@clerk/react';
import { Home, Layers, MessageCircle, Plus, Search, Settings2, UserRound } from 'lucide-react';
import { cn } from '../utils/cn';
import { useKeyboardShortcuts, useSettings } from '../hooks/useSettings';
import { findUrl } from '../services/save';
import { SaveSheet } from './SaveSheet';

const SaveSheetContext = createContext<(url?: string) => void>(() => {});

/** Opens the global "Save a link" sheet from anywhere in the app. */
export function useOpenSaveSheet() {
  return useContext(SaveSheetContext);
}

const NAV = [
  { path: '/', label: 'Home', icon: Home },
  { path: '/search', label: 'Search', icon: Search },
  { path: '/collections', label: 'Collections', icon: Layers },
  { path: '/chat', label: 'Ask', icon: MessageCircle },
] as const;

/** Phones: three icon-only buttons, Pinterest style. Ask lives in Search, Save is the top bar's +. */
const PHONE_NAV = [
  { path: '/', label: 'Home', icon: Home },
  { path: '/search', label: 'Search', icon: Search },
  { path: '/settings', label: 'You', icon: UserRound },
] as const;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * App shell. Phones: slim top bar (logo + Save) and three floating icon buttons.
 * Laptops (lg+): a fixed left sidebar and a wide content area.
 */
export function Layout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { syncStatus } = useSettings();
  const { user } = useUser();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveUrl, setSaveUrl] = useState('');

  const openSave = useCallback((url = '') => {
    setSaveUrl(url);
    setSaveOpen(true);
  }, []);

  useKeyboardShortcuts({
    search: () => navigate('/search'),
    chat: () => navigate('/chat'),
    escape: () => setSaveOpen(false),
  });

  // Desktop nicety: paste a link anywhere (outside a text field) to save it
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]') || saveOpen) return;
      const url = findUrl(e.clipboardData?.getData('text') ?? '');
      if (url) {
        e.preventDefault();
        openSave(url);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [openSave, saveOpen]);

  // Item pages have a full-bleed hero with their own floating controls on phones
  const immersive = location.pathname.startsWith('/item/');
  const isChat = location.pathname.startsWith('/chat');
  const pending = syncStatus.isSyncing || syncStatus.queuedCount > 0;

  const isActive = (path: string) =>
    path === '/' ? location.pathname === '/' : location.pathname.startsWith(path);

  const syncBadge = pending && (
    <span
      className="flex items-center gap-1.5 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary"
      title={syncStatus.queuedCount > 0 ? `${syncStatus.queuedCount} waiting to sync` : 'Syncing'}
    >
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
      {syncStatus.queuedCount > 0 ? `${syncStatus.queuedCount} queued` : 'Syncing'}
    </span>
  );

  return (
    <SaveSheetContext.Provider value={openSave}>
      <div className="min-h-[100dvh] bg-background">
        {/* ---------- Laptop: slim icon rail (Pinterest web) ---------- */}
        <aside className="fixed inset-y-0 left-0 z-40 hidden w-[72px] flex-col items-center border-r py-5 lg:flex">
          <Link to="/" aria-label="CURIO home" className="mb-6">
            <img src="/icons/icon-72x72.png" alt="" className="h-9 w-9 rounded-[11px]" />
          </Link>
          <nav aria-label="Main" className="flex flex-col items-center gap-2">
            {NAV.map(item => {
              const Icon = item.icon;
              const active = isActive(item.path);
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex h-12 w-12 items-center justify-center rounded-2xl transition-colors',
                    active ? 'bg-elevated text-foreground' : 'text-muted-foreground hover:bg-elevated/60 hover:text-foreground',
                  )}
                >
                  <Icon className="h-6 w-6" strokeWidth={active ? 2.4 : 1.8} />
                </NavLink>
              );
            })}
            <button
              type="button"
              onClick={() => openSave()}
              title={`Save a link (or paste anywhere with ${isMac ? '⌘V' : 'Ctrl V'})`}
              aria-label="Save a link"
              className="flex h-12 w-12 items-center justify-center rounded-2xl text-muted-foreground transition-colors hover:bg-elevated/60 hover:text-foreground"
            >
              <Plus className="h-6 w-6" strokeWidth={1.8} />
            </button>
          </nav>
          <div className="flex-1" />
          {syncBadge && <div className="mb-3 scale-90">{syncBadge}</div>}
          <NavLink
            to="/settings"
            title="Settings"
            aria-label="Settings"
            className={({ isActive: active }) =>
              cn('flex h-12 w-12 items-center justify-center rounded-2xl transition-colors', active ? 'bg-elevated text-foreground' : 'text-muted-foreground hover:bg-elevated/60 hover:text-foreground')
            }
          >
            <Settings2 className="h-6 w-6" strokeWidth={1.8} />
          </NavLink>
        </aside>

        {/* ---------- Content ---------- */}
        <div className="relative mx-auto min-h-[100dvh] max-w-xl lg:ml-[72px] lg:max-w-none">
          {/* Laptop: one wide search bar on top, like Pinterest web */}
          {!immersive && !isChat && !location.pathname.startsWith('/search') && (
            <header className="sticky top-0 z-30 hidden items-center gap-3 bg-background/90 px-6 py-3 backdrop-blur-xl lg:flex">
              <form
                className="flex h-12 flex-1 items-center gap-3 rounded-2xl bg-elevated px-4 focus-within:ring-2 focus-within:ring-primary/50"
                onSubmit={e => {
                  e.preventDefault();
                  const q = String(new FormData(e.currentTarget).get('q') ?? '').trim();
                  navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
                }}
              >
                <Search className="h-5 w-5 text-muted-foreground" />
                <input name="q" placeholder="Search your saves" className="h-full flex-1 bg-transparent text-[15px] placeholder:text-muted-foreground focus:outline-none" aria-label="Search your saves" />
                <kbd className="rounded bg-background px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
              </form>
              <div className="flex h-10 w-10 items-center justify-center"><UserButton /></div>
            </header>
          )}
          {/* Phone top bar */}
          {!immersive && (
            <header className="glass sticky top-0 z-40 pt-safe lg:hidden">
              <div className="flex h-14 items-center gap-2 px-4">
                <Link to="/" className="flex items-center gap-2" aria-label="CURIO home">
                  <img src="/icons/icon-72x72.png" alt="" className="h-7 w-7 rounded-[9px]" />
                  <span className="font-display text-[26px] italic leading-none tracking-tight">curio</span>
                </Link>
                {syncBadge && <span className="ml-1">{syncBadge}</span>}
                <div className="flex-1" />
                <button
                  type="button"
                  onClick={() => openSave()}
                  className="pressable flex h-9 w-9 items-center justify-center rounded-full bg-foreground text-background"
                  aria-label="Save a link"
                >
                  <Plus className="h-5 w-5" strokeWidth={2.5} />
                </button>
              </div>
            </header>
          )}

          <main
            className={cn(
              isChat ? '' : 'pb-32 lg:pb-12',
              !immersive && !isChat && 'px-4 pt-2 lg:px-6 lg:pt-2',
              !immersive && !isChat && location.pathname !== '/' && 'lg:mx-auto lg:max-w-6xl lg:pt-6',
              immersive && 'lg:mx-auto lg:max-w-6xl lg:px-10 lg:pt-10',
            )}
          >
            <Outlet />
          </main>
        </div>

        {/* ---------- Phone tab bar: three floating icon buttons ---------- */}
        <nav
          aria-label="Main"
          className="pointer-events-none fixed inset-x-0 bottom-[max(0.75rem,calc(env(safe-area-inset-bottom)+0.25rem))] z-50 flex justify-center gap-2 lg:hidden"
        >
          {PHONE_NAV.map(item => {
            const Icon = item.icon;
            const active = isActive(item.path);
            const avatar = item.path === '/settings' && user?.imageUrl;
            return (
              <NavLink
                key={item.path}
                to={item.path}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'pointer-events-auto pressable glass flex h-[52px] w-[52px] items-center justify-center rounded-[18px] border border-white/10 shadow-[0_8px_28px_rgba(0,0,0,0.4)] transition-colors',
                  active ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {avatar ? (
                  <img src={user.imageUrl} alt="" className={cn('h-7 w-7 rounded-full object-cover', active && 'ring-2 ring-foreground ring-offset-2 ring-offset-background')} />
                ) : (
                  <Icon className="h-6 w-6" strokeWidth={active ? 2.6 : 1.9} />
                )}
              </NavLink>
            );
          })}
        </nav>

        <SaveSheet open={saveOpen} onClose={() => setSaveOpen(false)} initialUrl={saveUrl} />
      </div>
    </SaveSheetContext.Provider>
  );
}
