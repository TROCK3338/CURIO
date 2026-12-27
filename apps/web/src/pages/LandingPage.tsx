import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  Clock,
  Download,
  Lock,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import {
  DEMO_LIBRARY_ITEMS,
  DEMO_THREE_DAY_THRESHOLD_DAYS,
  countThreeDayTriageItems,
  filterDemoItems,
  type DemoItem,
  type DemoPlatform,
} from '../data/demoLibrary';
import { cn } from '../utils/cn';

const PLATFORM_LABELS: Record<DemoPlatform | 'all', string> = {
  all: 'All saves',
  instagram: 'Instagram',
  youtube: 'YouTube',
  x: 'X',
  github: 'GitHub',
  generic: 'Web',
};

const SAMPLE_QUERIES = ['docker', 'ramen', 'rag', 'css', 'coffee'];

const FREE_FEATURES = [
  '100 saves per month',
  '10 AI enrichments per month',
  'Keyword search & 3-day clear queue',
  'iOS Shortcut & Android Share Sheet',
  '1-click JSON & Markdown export',
];

const PRO_FEATURES = [
  'Unlimited saves & AI enrichments',
  'Hybrid RAG search (semantic + keyword)',
  'Chat with Saves & Ask Item Orb',
  'MCP connector (Claude, ChatGPT, Cursor)',
  'Duplicate URL cleanup & priority sync',
];

export function LandingPage() {
  const [query, setQuery] = useState('');
  const [platform, setPlatform] = useState<DemoPlatform | 'all'>('all');
  const [threeDayClearOnly, setThreeDayClearOnly] = useState(false);
  const [clearedIds, setClearedIds] = useState<string[]>([]);

  const activeDemoItems = useMemo(
    () => DEMO_LIBRARY_ITEMS.filter(item => !clearedIds.includes(item.id)),
    [clearedIds],
  );

  const triageCount = useMemo(() => countThreeDayTriageItems(activeDemoItems), [activeDemoItems]);

  const filteredItems = useMemo(
    () => filterDemoItems(activeDemoItems, query, { threeDayClearOnly, platform }),
    [activeDemoItems, query, threeDayClearOnly, platform],
  );

  const clearDemoItem = (id: string) => {
    setClearedIds(prev => (prev.includes(id) ? prev : [...prev, id]));
  };

  const resetDemo = () => {
    setClearedIds([]);
    setQuery('');
    setPlatform('all');
    setThreeDayClearOnly(false);
  };

  return (
    <div className="relative min-h-[100dvh] overflow-x-hidden bg-background text-foreground">
      {/* Ambient gradient */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[560px]"
        style={{
          background:
            'radial-gradient(60% 50% at 20% 0%, hsl(var(--primary) / 0.28), transparent 70%), radial-gradient(45% 45% at 85% 15%, rgba(219, 39, 119, 0.16), transparent 70%)',
        }}
      />

      {/* Top Navigation */}
      <header className="relative z-10 mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Link to="/" className="flex items-center gap-2.5">
          <img
            src="/icons/icon-192x192.png"
            alt="Curio"
            className="h-9 w-9 rounded-[11px] shadow-[0_8px_24px_hsl(var(--primary)/0.35)]"
          />
          <span className="font-display text-3xl italic leading-none">curio</span>
        </Link>

        <nav className="hidden items-center gap-7 text-sm font-medium text-muted-foreground md:flex">
          <a href="#demo" className="transition-colors hover:text-foreground">Live demo</a>
          <a href="#pricing" className="transition-colors hover:text-foreground">Pricing</a>
          <a href="#privacy" className="transition-colors hover:text-foreground">Privacy &amp; export</a>
        </nav>

        <div className="flex items-center gap-2.5">
          <Link
            to="/sign-in"
            className="rounded-full px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Sign in
          </Link>
          <Link
            to="/sign-in"
            className="pressable inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-[0_8px_24px_hsl(var(--primary)/0.35)]"
          >
            Start free <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-5 pb-24 sm:px-8">
        {/* Hero */}
        <section className="mx-auto max-w-3xl pb-16 pt-10 text-center sm:pt-16">
          <div className="inline-flex items-center gap-2 rounded-full border bg-card/80 px-3.5 py-1.5 text-xs font-medium text-muted-foreground backdrop-blur">
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            <span>iOS Shortcut · Android Share Sheet · Hybrid RAG Search</span>
          </div>

          <h1 className="mt-6 text-balance text-4xl font-bold tracking-tight sm:text-6xl sm:leading-[1.06]">
            AI Second Brain for Reels, Shorts &amp; Links
          </h1>

          <p className="mx-auto mt-5 max-w-2xl text-balance text-base text-muted-foreground sm:text-lg">
            Save anything in one tap without leaving Instagram, YouTube, X, or Safari. Curio extracts
            captions, summaries, and tags automatically—so you find every hack, recipe, and repo by meaning.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/sign-in"
              className="pressable inline-flex h-12 items-center gap-2 rounded-full bg-foreground px-6 text-sm font-semibold text-background"
            >
              Get started free <ArrowRight className="h-4 w-4" />
            </Link>
            <a
              href="#demo"
              className="pressable inline-flex h-12 items-center gap-2 rounded-full border bg-card px-6 text-sm font-semibold text-foreground hover:bg-accent"
            >
              Try interactive demo
            </a>
          </div>

          <p className="mt-4 text-xs text-muted-foreground">
            Free tier includes 100 saves/mo · No credit card required · 1-click JSON &amp; Markdown export
          </p>
        </section>

        {/* Interactive Read-Only Demo Library */}
        <section id="demo" className="scroll-mt-8 rounded-[28px] border bg-card/70 p-5 backdrop-blur sm:p-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <span className="section-label text-primary">Interactive Demo (Read-Only)</span>
              <h2 className="mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
                Search sample saves &amp; preview 3-day clear
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Try live keyword search or toggle the {DEMO_THREE_DAY_THRESHOLD_DAYS}-day clear queue to see how Curio keeps your library tidy.
              </p>
            </div>
            {clearedIds.length > 0 && (
              <button
                type="button"
                onClick={resetDemo}
                className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border bg-elevated px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset demo ({clearedIds.length} cleared)
              </button>
            )}
          </div>

          {/* Search & 3-day clear controls */}
          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search sample Reels, recipes, Docker, CSS, coffee..."
                aria-label="Search demo library"
                className="h-11 w-full rounded-2xl border bg-background pl-10 pr-9 text-sm placeholder:text-muted-foreground/70 focus:border-primary"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setThreeDayClearOnly(v => !v)}
              aria-pressed={threeDayClearOnly}
              className={cn(
                'inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-2xl border px-4 text-sm font-medium transition-colors',
                threeDayClearOnly
                  ? 'border-warning/50 bg-warning/15 text-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground',
              )}
            >
              <Clock className="h-4 w-4 text-warning" />
              <span>3-day clear queue ({triageCount})</span>
            </button>
          </div>

          {/* Filter chips & sample query shortcuts */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(PLATFORM_LABELS) as Array<DemoPlatform | 'all'>).map(key => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPlatform(key)}
                  className={cn('chip', platform === key && 'chip-active')}
                >
                  {PLATFORM_LABELS[key]}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>Try:</span>
              {SAMPLE_QUERIES.map(term => (
                <button
                  key={term}
                  type="button"
                  onClick={() => setQuery(term)}
                  className="rounded-full bg-elevated px-2.5 py-1 font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
                >
                  {term}
                </button>
              ))}
            </div>
          </div>

          {/* Demo Cards Grid */}
          {filteredItems.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-dashed bg-background/60 px-6 py-12 text-center">
              <p className="text-sm font-medium">No demo saves match your filter.</p>
              <p className="mt-1 text-xs text-muted-foreground">Try another keyword or reset the demo filters.</p>
              <button
                type="button"
                onClick={resetDemo}
                className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-elevated px-4 py-1.5 text-xs font-medium hover:bg-accent"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset filters
              </button>
            </div>
          ) : (
            <div className="mt-6 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredItems.map(item => (
                <DemoCard
                  key={item.id}
                  item={item}
                  highlightTriage={threeDayClearOnly || item.daysAgo >= DEMO_THREE_DAY_THRESHOLD_DAYS}
                  onClearPreview={() => clearDemoItem(item.id)}
                />
              ))}
            </div>
          )}
        </section>

        {/* Pricing Table */}
        <section id="pricing" className="scroll-mt-8 pt-20">
          <div className="mx-auto max-w-2xl text-center">
            <span className="section-label text-primary">Simple Pricing</span>
            <h2 className="mt-1.5 text-3xl font-bold tracking-tight sm:text-4xl">
              Start free. Upgrade when your library grows.
            </h2>
            <p className="mt-2 text-sm text-muted-foreground sm:text-base">
              Priced fairly for India and global creators—less than a single coffee a month.
            </p>
          </div>

          <div className="mx-auto mt-10 grid max-w-4xl gap-5 md:grid-cols-2">
            {/* Free Plan */}
            <div className="flex flex-col justify-between rounded-[26px] border bg-card p-7">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-bold">Free</h3>
                  <span className="rounded-full bg-elevated px-3 py-1 text-xs font-medium text-muted-foreground">
                    Forever free
                  </span>
                </div>
                <div className="mt-4 flex items-baseline gap-1.5">
                  <span className="text-4xl font-bold tracking-tight">$0</span>
                  <span className="text-sm text-muted-foreground">/ month</span>
                </div>
                <p className="mt-2 text-sm text-muted-foreground">
                  Everything you need to capture Reels, Shorts, and links with 3-day triage.
                </p>

                <ul className="mt-6 space-y-3 text-sm">
                  {FREE_FEATURES.map(feature => (
                    <li key={feature} className="flex items-start gap-2.5">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <Link
                to="/sign-in"
                className="pressable mt-8 inline-flex h-12 items-center justify-center rounded-2xl border bg-elevated text-sm font-semibold transition-colors hover:bg-accent"
              >
                Start Free
              </Link>
            </div>

            {/* Pro Plan */}
            <div className="relative flex flex-col justify-between rounded-[26px] border-2 border-primary/70 bg-card p-7 shadow-[0_18px_50px_hsl(var(--primary)/0.16)]">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-bold">Pro</h3>
                  <span className="rounded-full bg-primary/15 px-3 py-1 text-xs font-semibold text-primary">
                    Best value
                  </span>
                </div>
                <div className="mt-4 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                  <span className="text-4xl font-bold tracking-tight">INR 299</span>
                  <span className="text-sm text-muted-foreground">/ mo · or $7/mo global</span>
                </div>
                <p className="mt-2 text-sm text-muted-foreground">
                  Unlimited AI enrichment, hybrid RAG search, Chat with Saves, and MCP access.
                </p>

                <ul className="mt-6 space-y-3 text-sm">
                  {PRO_FEATURES.map(feature => (
                    <li key={feature} className="flex items-start gap-2.5">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <Link
                to="/sign-in"
                className="pressable mt-8 inline-flex h-12 items-center justify-center gap-2 rounded-2xl bg-primary text-sm font-semibold text-primary-foreground shadow-[0_8px_24px_hsl(var(--primary)/0.35)]"
              >
                Get Curio Pro <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </section>

        {/* Privacy & 1-Click Export Trust Section */}
        <section id="privacy" className="scroll-mt-8 pt-20">
          <div className="rounded-[28px] border bg-card/70 p-6 sm:p-10">
            <div className="max-w-2xl">
              <span className="section-label text-primary">Privacy &amp; Ownership</span>
              <h2 className="mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
                Your second brain belongs to you—never locked in
              </h2>
              <p className="mt-2 text-sm text-muted-foreground sm:text-base">
                Export your entire library in one click, keep your saves private by default, and access them offline.
              </p>
            </div>

            <div className="mt-8 grid gap-5 sm:grid-cols-3">
              <div className="rounded-2xl border bg-background/70 p-5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/15 text-primary">
                  <Lock className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-semibold">Private by default</h3>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Every save is scoped to your account. No public feeds, no ad pixels, and no training on your personal links.
                </p>
              </div>

              <div className="rounded-2xl border bg-background/70 p-5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-success/15 text-success">
                  <Download className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-semibold">1-click JSON &amp; Markdown</h3>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Download every URL, caption, AI summary, note, and tag in open formats anytime from Settings.
                </p>
              </div>

              <div className="rounded-2xl border bg-background/70 p-5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-warning/15 text-warning">
                  <WifiOff className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-semibold">Offline-ready PWA</h3>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Saves are cached in IndexedDB on your phone or laptop so you can search even without signal.
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-elevated/60 px-5 py-4">
              <div className="flex items-center gap-3 text-sm">
                <ShieldCheck className="h-5 w-5 shrink-0 text-success" />
                <span>
                  Read-only demo above uses local sample data. Sign in to connect your own private library.
                </span>
              </div>
              <Link
                to="/sign-in"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
              >
                Open your library <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t py-8 text-center text-xs text-muted-foreground">
        <span className="font-display text-base italic text-foreground">curio</span> · AI Second Brain for Reels, Shorts &amp; Links
      </footer>
    </div>
  );
}

function DemoCard({
  item,
  highlightTriage,
  onClearPreview,
}: {
  item: DemoItem;
  highlightTriage: boolean;
  onClearPreview: () => void;
}) {
  return (
    <article className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border bg-background/90 p-4 transition-colors hover:border-primary/40">
      <div
        aria-hidden="true"
        className={cn('pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b opacity-80', item.accent)}
      />
      <div className="relative">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="rounded-full border bg-card/80 px-2.5 py-0.5 font-medium capitalize text-foreground/90">
            {item.platform === 'generic' ? 'Web' : item.platform}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium',
              highlightTriage ? 'bg-warning/15 text-warning' : 'text-muted-foreground',
            )}
          >
            {item.daysAgo}d ago{item.daysAgo >= DEMO_THREE_DAY_THRESHOLD_DAYS ? ' · 3d clear' : ''}
          </span>
        </div>

        <h3 className="mt-3 font-semibold leading-snug text-foreground">{item.title}</h3>
        <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{item.summary}</p>
      </div>

      <div className="relative mt-4 flex items-center justify-between gap-2 pt-2">
        <div className="flex flex-wrap gap-1">
          {item.tags.slice(0, 3).map(tag => (
            <span key={tag} className="rounded-md bg-elevated px-2 py-0.5 text-[11px] text-muted-foreground">
              #{tag}
            </span>
          ))}
        </div>

        {item.daysAgo >= DEMO_THREE_DAY_THRESHOLD_DAYS && (
          <button
            type="button"
            onClick={onClearPreview}
            title="Preview clearing this 3+ day save"
            className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
          >
            <Trash2 className="h-3 w-3" /> Clear
          </button>
        )}
      </div>
    </article>
  );
}
