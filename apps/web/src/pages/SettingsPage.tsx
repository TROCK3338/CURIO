import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useClerk, useUser } from '@clerk/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  CreditCard,
  Download,
  FileText,
  HardDrive,
  Zap,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Plug,
  RefreshCw,
  Share2,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useSettings } from '../hooks/useSettings';
import {
  downloadExport,
  getBillingStatus,
  previewDuplicateCleanup,
  runDuplicateCleanup,
  startBillingCheckout,
  TRASH_RETENTION_DAYS,
  type DuplicateScanResponse,
} from '../services/api';
import { getAppIcon, setAppIcon, type AppIcon } from '../utils/appIcon';
import { clearAllItems } from '../services/indexeddb';
import { triggerManualSync } from '../services/sync';
import { Sheet } from '../components/Sheet';
import { ImportSheet } from '../components/ImportSheet';
import { McpConnectSheet } from '../components/McpConnectSheet';
import { QuickSaveSetup } from '../components/QuickSaveSetup';
import { Switch } from '../components/ui/Switch';
import { useErrorToast, useSuccessToast } from '../components/ui/Toast';
import { cn } from '../utils/cn';

function Group({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="space-y-2">
      {title && <h2 className="section-label px-1">{title}</h2>}
      <div className="divide-y overflow-hidden rounded-[22px] border bg-card">{children}</div>
      {footer && <p className="px-1 text-xs text-muted-foreground">{footer}</p>}
    </section>
  );
}

function Row({
  icon: Icon, label, hint, right, onClick, to, danger, disabled,
}: {
  icon: LucideIcon; label: string; hint?: string; right?: ReactNode; onClick?: () => void; to?: string; danger?: boolean; disabled?: boolean;
}) {
  const body = (
    <>
      <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-elevated', danger && 'text-destructive')}>
        <Icon className="h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block font-medium', danger && 'text-destructive')}>{label}</span>
        {hint && <span className="block text-[13px] text-muted-foreground">{hint}</span>}
      </span>
      {right ?? ((onClick || to) && <ChevronRight className="h-4 w-4 text-muted-foreground/60" />)}
    </>
  );
  const cls = cn('flex w-full items-center gap-3 px-4 py-3 text-left', (onClick || to) && 'hover:bg-accent/50', disabled && 'pointer-events-none opacity-50');
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls} disabled={disabled}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

const THEMES = [
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'system', label: 'Auto', icon: Monitor },
] as const;

export function SettingsPage() {
  const [appIcon, setAppIconState] = useState<AppIcon>(getAppIcon);
  const { settings, updateSettings, syncStatus } = useSettings();
  const { user } = useUser();
  const clerk = useClerk();
  const queryClient = useQueryClient();
  const successToast = useSuccessToast();
  const errorToast = useErrorToast();
  const [exporting, setExporting] = useState<'json' | 'markdown' | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [quickSaveOpen, setQuickSaveOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [scanningDuplicates, setScanningDuplicates] = useState(false);
  const [cleaningDuplicates, setCleaningDuplicates] = useState(false);
  const [duplicateScan, setDuplicateScan] = useState<DuplicateScanResponse | null>(null);
  const [checkingOut, setCheckingOut] = useState<'razorpay' | 'stripe' | null>(null);

  const { data: billing } = useQuery({
    queryKey: ['billing'],
    queryFn: getBillingStatus,
    staleTime: 60_000,
  });

  const installed =
    window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

  const exportAll = async (format: 'json' | 'markdown') => {
    setExporting(format);
    try {
      await downloadExport(format);
      successToast(`${format === 'markdown' ? 'Markdown' : 'JSON'} export downloaded`);
    } catch (e) {
      errorToast('Export failed', e instanceof Error ? e.message : undefined);
    } finally {
      setExporting(null);
    }
  };

  const openDuplicateScanner = async () => {
    setCleanupOpen(true);
    setScanningDuplicates(true);
    try {
      const scan = await previewDuplicateCleanup();
      setDuplicateScan(scan);
    } catch (e) {
      errorToast('Duplicate scan failed', e instanceof Error ? e.message : undefined);
      setCleanupOpen(false);
    } finally {
      setScanningDuplicates(false);
    }
  };

  const cleanDuplicates = async () => {
    setCleaningDuplicates(true);
    try {
      const result = await runDuplicateCleanup();
      await queryClient.invalidateQueries({ queryKey: ['items'] });
      setCleanupOpen(false);
      setDuplicateScan(null);
      successToast(
        result.removedCount > 0
          ? `Moved ${result.removedCount} duplicate${result.removedCount === 1 ? '' : 's'} to Bin`
          : 'No duplicates found',
      );
    } catch (e) {
      errorToast('Cleanup failed', e instanceof Error ? e.message : undefined);
    } finally {
      setCleaningDuplicates(false);
    }
  };

  const handleCheckout = async (provider: 'razorpay' | 'stripe') => {
    setCheckingOut(provider);
    try {
      const res = await startBillingCheckout(provider);
      if (res.checkoutUrl) {
        window.location.href = res.checkoutUrl;
      } else if (res.orderId) {
        successToast('Razorpay order created', `Order ${res.orderId}`);
      }
    } catch (e) {
      errorToast('Checkout unavailable', e instanceof Error ? e.message : undefined);
    } finally {
      setCheckingOut(null);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      await triggerManualSync();
      await queryClient.invalidateQueries({ queryKey: ['items'] });
      successToast('Up to date');
    } finally {
      setSyncing(false);
    }
  };

  const clearDevice = async () => {
    await clearAllItems();
    await queryClient.invalidateQueries();
    setConfirmClear(false);
    successToast('Device cache cleared', 'Your saves are still in your account');
  };

  return (
    <div className="space-y-7 pt-2 lg:mx-auto lg:max-w-2xl">
      <h1 className="screen-title lg:text-4xl">Settings</h1>

      <Group>
        <div className="flex items-center gap-3 px-4 py-4">
          <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-elevated text-lg font-bold uppercase">
            {(user?.firstName || user?.username || '?').charAt(0)}
            {user?.imageUrl && (
              <img
                src={user.imageUrl}
                alt=""
                className="absolute inset-0 h-full w-full object-cover"
                onError={e => { e.currentTarget.style.display = 'none'; }}
              />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{user?.fullName || user?.username || 'Your account'}</p>
            <p className="truncate text-sm text-muted-foreground">{user?.primaryEmailAddress?.emailAddress}</p>
          </div>
        </div>
        <Row icon={UserRound} label="Manage account" onClick={() => clerk.openUserProfile()} />
      </Group>

      <Group
        title="Plan & usage"
        footer={
          billing?.plan === 'pro'
            ? 'Curio Pro active: unlimited AI enrichments, hybrid search, Chat with Saves, and MCP connector.'
            : 'Free includes 100 saves/mo & 10 AI enrichments/mo. Pro unlocks unlimited AI, hybrid search, Chat & MCP.'
        }
      >
        <div className="space-y-3 px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <span className="font-semibold">
                {billing?.plan === 'pro' ? 'Curio Pro' : 'Free Plan'}
              </span>
            </div>
            <span className="rounded-full bg-elevated px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              {billing?.usage.yearMonth ?? 'This month'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border bg-background/60 p-3">
              <span className="text-muted-foreground">Monthly saves</span>
              <p className="mt-1 text-base font-bold">
                {billing?.usage.savesCount ?? 0}
                <span className="text-xs font-normal text-muted-foreground">
                  {billing?.limits.saves ? ` / ${billing.limits.saves}` : ' / ∞'}
                </span>
              </p>
            </div>
            <div className="rounded-xl border bg-background/60 p-3">
              <span className="text-muted-foreground">AI enrichments</span>
              <p className="mt-1 text-base font-bold">
                {billing?.usage.enrichmentsCount ?? 0}
                <span className="text-xs font-normal text-muted-foreground">
                  {billing?.limits.enrichments ? ` / ${billing.limits.enrichments}` : ' / ∞'}
                </span>
              </p>
            </div>
          </div>

          {billing?.plan !== 'pro' && (
            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleCheckout('razorpay')}
                disabled={checkingOut !== null}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-50"
              >
                {checkingOut === 'razorpay' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5" />}
                Upgrade via Razorpay (INR 299/mo)
              </button>
              <button
                type="button"
                onClick={() => handleCheckout('stripe')}
                disabled={checkingOut !== null}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border bg-elevated px-3 text-xs font-semibold hover:bg-accent disabled:opacity-50"
              >
                {checkingOut === 'stripe' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CreditCard className="h-3.5 w-3.5" />}
                Upgrade via Stripe ($7/mo)
              </button>
            </div>
          )}
        </div>
      </Group>

      <Group title="Appearance">
        <div className="grid grid-cols-3 gap-2 p-2">
          {THEMES.map(t => {
            const Icon = t.icon;
            const active = settings.theme === t.value;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => updateSettings({ theme: t.value })}
                className={cn('flex flex-col items-center gap-1.5 rounded-2xl py-3 text-sm font-medium', active ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-accent')}
                aria-pressed={active}
              >
                <Icon className="h-5 w-5" /> {t.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1">
            <span className="block font-medium">App icon</span>
            <span className="block text-[13px] text-muted-foreground">Used when you add CURIO to your Home Screen</span>
          </span>
          {(['dark', 'light'] as const).map(icon => (
            <button
              key={icon}
              type="button"
              onClick={() => { setAppIcon(icon); setAppIconState(icon); }}
              aria-pressed={appIcon === icon}
              aria-label={`${icon === 'dark' ? 'Dark' : 'Light'} icon`}
              className={cn('rounded-[14px] p-0.5', appIcon === icon ? 'ring-2 ring-primary' : 'opacity-70 hover:opacity-100')}
            >
              <img src={icon === 'dark' ? '/icons/icon-96x96.png' : '/icons/icon-light-96x96.png'} alt="" className="h-11 w-11 rounded-[12px]" />
            </button>
          ))}
        </div>
      </Group>

      <Group title="Saving" footer="CURIO appears in your share sheet once it's installed on your phone.">
        <Row icon={Zap} label="iPhone quick save" hint="Share to CURIO without leaving the app you’re in" onClick={() => setQuickSaveOpen(true)} />
        <Row icon={Plug} label="Connect AI apps (MCP)" hint="Use CURIO inside Claude, ChatGPT, Gemini, or Cursor" onClick={() => setMcpOpen(true)} />
        <Row icon={Share2} label="Set up sharing from other apps" hint="Instagram, YouTube, Safari, Android share sheet" to="/welcome?step=share" />
        <Row
          icon={Smartphone}
          label={installed ? 'Installed on this device' : 'Install the app'}
          hint={installed ? 'Opens full-screen from your home screen' : 'Add CURIO to your home screen'}
          to={installed ? undefined : '/welcome?step=install'}
        />
      </Group>

      <Group title="Offline & sync" footer="Links you save offline are kept on this device and uploaded automatically when you reconnect.">
        <Row
          icon={RefreshCw}
          label="Upload offline saves automatically"
          right={<Switch checked={settings.syncEnabled} onCheckedChange={v => updateSettings({ syncEnabled: v })} />}
        />
        <Row
          icon={syncing ? Loader2 : RefreshCw}
          label="Sync now"
          hint={syncStatus.queuedCount > 0 ? `${syncStatus.queuedCount} waiting to upload` : 'Everything is uploaded'}
          onClick={syncNow}
          disabled={syncing}
        />
      </Group>

      <Group title="Your data">
        <Row icon={exporting === 'json' ? Loader2 : Download} label="Export as JSON" hint="Full structured backup with every link, note, summary and tag" onClick={() => exportAll('json')} disabled={exporting !== null} />
        <Row icon={exporting === 'markdown' ? Loader2 : FileText} label="Export as Markdown" hint="Readable .md notes ready for Obsidian, Notion, or Git" onClick={() => exportAll('markdown')} disabled={exporting !== null} />
        <Row icon={Sparkles} label="Clean duplicates" hint="Find duplicate URLs and move extra copies to Bin" onClick={openDuplicateScanner} />
        <Row icon={Upload} label="Import saves" hint="Instagram, TikTok, X, YouTube, browser bookmarks or CURIO" onClick={() => setImportOpen(true)} />
        <Row icon={Trash2} label="Bin" hint={`Cleared saves, erased after ${TRASH_RETENTION_DAYS} days`} to="/settings/deleted" />
        <Row icon={HardDrive} label="Clear this device’s cache" hint="Doesn’t delete anything from your account" onClick={() => setConfirmClear(true)} />
      </Group>

      <Group>
        <Row icon={LogOut} label="Sign out" danger onClick={() => clerk.signOut({ redirectUrl: '/' })} />
      </Group>

      <p className="pb-4 text-center text-xs text-muted-foreground">
        <span className="font-display text-base italic text-foreground">curio</span> · your saves, made findable
      </p>

      <ImportSheet open={importOpen} onClose={() => setImportOpen(false)} />
      <McpConnectSheet open={mcpOpen} onClose={() => setMcpOpen(false)} />

      <Sheet open={quickSaveOpen} onClose={() => setQuickSaveOpen(false)} title="iPhone quick save">
        <QuickSaveSetup />
      </Sheet>

      <Sheet open={confirmClear} onClose={() => setConfirmClear(false)} title="Clear device cache?">
        <p className="text-sm text-muted-foreground">
          Removes the copy of your saves stored on this device for offline use. Everything stays in your CURIO account and downloads again next time you open the app.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setConfirmClear(false)} className="h-12 rounded-2xl border bg-elevated font-semibold">Cancel</button>
          <button type="button" onClick={clearDevice} className="h-12 rounded-2xl bg-foreground font-semibold text-background">Clear</button>
        </div>
      </Sheet>

      <Sheet open={cleanupOpen} onClose={() => setCleanupOpen(false)} title="Clean duplicate URLs">
        {scanningDuplicates ? (
          <div className="flex items-center gap-3 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Scanning your library for duplicate links...
          </div>
        ) : duplicateScan && duplicateScan.duplicateCount > 0 ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Found <strong className="text-foreground">{duplicateScan.duplicateCount}</strong> duplicate save
              {duplicateScan.duplicateCount === 1 ? '' : 's'} across{' '}
              <strong className="text-foreground">{duplicateScan.groups.length}</strong> URL
              {duplicateScan.groups.length === 1 ? '' : 's'}. We keep the richest copy and move extras to Bin.
            </p>
            <div className="max-h-56 space-y-2 overflow-y-auto rounded-2xl border bg-background/60 p-3 text-xs">
              {duplicateScan.groups.slice(0, 10).map(group => (
                <div key={group.normalizedUrl} className="rounded-xl bg-elevated/70 p-2.5">
                  <p className="truncate font-medium">{group.keep.title || group.normalizedUrl}</p>
                  <p className="mt-0.5 text-muted-foreground">
                    Keeping 1 · Moving {group.duplicates.length} extra{group.duplicates.length === 1 ? '' : 's'} to Bin
                  </p>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setCleanupOpen(false)} className="h-12 rounded-2xl border bg-elevated font-semibold">
                Cancel
              </button>
              <button
                type="button"
                onClick={cleanDuplicates}
                disabled={cleaningDuplicates}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl bg-foreground font-semibold text-background disabled:opacity-50"
              >
                {cleaningDuplicates && <Loader2 className="h-4 w-4 animate-spin" />}
                Clean {duplicateScan.duplicateCount}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Your library is clean—no duplicate URLs were found across {duplicateScan?.totalScanned ?? 0} saves.
            </p>
            <button type="button" onClick={() => setCleanupOpen(false)} className="h-12 w-full rounded-2xl bg-foreground font-semibold text-background">
              Done
            </button>
          </div>
        )}
      </Sheet>
    </div>
  );
}
