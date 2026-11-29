import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import type { SavedItem } from '@curio/shared';
import { Link } from 'react-router-dom';
import { useClusters, useFacets, useInfiniteSearch, useLocalItems } from '../hooks/useItems';
import { saveItemLocally } from '../services/indexeddb';
import type { SearchParams } from '../services/api';
import { PinCardSkeleton } from '../components/SaveCard';
import { useMasonryColumns } from '../components/Masonry';
import { SaveGrid, SelectBar, useSelection } from '../components/SaveGrid';
import { BoardPicker, boardLabel } from '../components/BoardPicker';
import { useBoards } from '../hooks/useBoards';
import { useClearMany } from '../hooks/useClear';
import { useOpenSaveSheet } from '../components/Layout';
import { QuickSaveNudge } from '../components/QuickSaveNudge';
import { COLLECTIONS, COLLECTION_TYPES } from '../utils/collections';
import { cn } from '../utils/cn';

const PAGE_SIZE = 20;

interface Tab {
  key: string;
  label: string;
  params: SearchParams;
}

export function HomePage() {
  const openSave = useOpenSaveSheet();
  const { data: facets } = useFacets();
  const { data: clustersData } = useClusters();
  const columns = useMasonryColumns();
  const [tabKey, setTabKey] = useState('all');
  const { data: boards } = useBoards();
  const sel = useSelection();
  const clearMany = useClearMany();
  const [pickerIds, setPickerIds] = useState<string[]>([]);

  // Pinterest-style tabs: All, the smart collections you have, AI topics, Done
  const tabs = useMemo<Tab[]>(() => {
    const list: Tab[] = [{ key: 'all', label: 'All', params: {} }];
    for (const b of boards ?? []) {
      if (b.itemCount > 0) list.push({ key: `board:${b.id}`, label: boardLabel(b), params: { boardId: b.id } });
    }
    for (const t of COLLECTION_TYPES) {
      if ((facets?.entities?.[t] ?? 0) > 0) list.push({ key: t, label: COLLECTIONS[t].title, params: { entity: t } });
    }
    for (const c of (clustersData?.clusters ?? []).slice(0, 6)) {
      list.push({ key: `topic:${c.id}`, label: c.label, params: { q: c.label } });
    }
    return list;
  }, [facets, clustersData, boards]);
  const tab = tabs.find(t => t.key === tabKey) ?? tabs[0];

  const feed = useInfiniteSearch({ limit: PAGE_SIZE, ...tab.params, status: 'active' });
  const cached = useLocalItems(40, 0);

  const serverItems = useMemo(() => feed.data?.pages.flatMap(p => p.items) ?? [], [feed.data]);
  const offline = feed.isError && serverItems.length === 0;
  const items: SavedItem[] = useMemo(
    () => (offline && tab.key === 'all' ? cached.data ?? [] : serverItems).filter(i => !i.doneAt && !i.deletedAt),
    [offline, tab.key, cached.data, serverItems],
  );

  // Keep an offline copy of what the user has seen
  useEffect(() => {
    if (serverItems.length) void Promise.all(serverItems.map(saveItemLocally));
  }, [serverItems]);

  // Infinite scroll
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage();
    }, { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [feed.hasNextPage, feed.isFetchingNextPage, feed.fetchNextPage]);

  const total = facets?.total ?? 0;
  const isEmpty = !feed.isLoading && !offline && total === 0 && tab.key === 'all';

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
      {tabs.length > 1 ? (
        <nav className="no-scrollbar -ml-4 flex min-w-0 flex-1 gap-5 overflow-x-auto pl-4 lg:ml-0 lg:pl-0" role="tablist" aria-label="Filter saves">
          {tabs.map(t => {
            const active = t.key === tab.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => { setTabKey(t.key); sel.stop(); window.scrollTo({ top: 0 }); }}
                className={cn(
                  'relative shrink-0 whitespace-nowrap pb-2 text-[16px] font-semibold transition-colors',
                  active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t.label}
                {active && <span className="absolute inset-x-0 bottom-0 h-[3px] rounded-full bg-foreground" />}
              </button>
            );
          })}
        </nav>
      ) : <div className="flex-1" />}
        {items.length > 0 && (
          <button
            type="button"
            onClick={sel.selection.active ? sel.stop : sel.start}
            className="shrink-0 rounded-full bg-elevated px-3 py-1 text-[13px] font-semibold"
          >
            {sel.selection.active ? 'Done' : 'Select'}
          </button>
        )}
      </div>

      {!isEmpty && <QuickSaveNudge />}

      {offline && (
        <div className="flex items-center gap-3 rounded-2xl border bg-card p-3 text-sm">
          <WifiOff className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="flex-1 text-muted-foreground">Can&rsquo;t reach CURIO. Showing saves on this device.</span>
          <button type="button" onClick={() => feed.refetch()} className="rounded-full p-1.5 hover:bg-accent" aria-label="Retry">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      )}

      {isEmpty && <EmptyLibrary onSave={() => openSave()} />}

      {!isEmpty && !feed.isLoading && items.length === 0 && !offline && (
        <p className="py-16 text-center text-sm text-muted-foreground">
          Nothing here yet.
        </p>
      )}

      {feed.isLoading && !offline ? (
        <div className="grid gap-[10px]" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns * 2 }, (_, i) => <PinCardSkeleton key={i} tall={i % 3 === 0} />)}
        </div>
      ) : (
        <SaveGrid key={tab.key} items={items} selection={sel.selection} onToggle={sel.toggle} />
      )}
      <div ref={sentinel} />
      {feed.isFetchingNextPage && <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>}

      {sel.selection.active && (
        <SelectBar
          count={sel.selection.ids.size}
          onBoard={() => setPickerIds([...sel.selection.ids])}
          onClear={() => { void clearMany([...sel.selection.ids]); sel.stop(); }}
          onCancel={sel.stop}
        />
      )}
      <BoardPicker itemIds={pickerIds} onClose={() => { setPickerIds([]); sel.stop(); }} />
    </div>
  );
}

function EmptyLibrary({ onSave }: { onSave: () => void }) {
  return (
    <section className="rounded-[28px] border bg-gradient-to-br from-primary/20 via-card to-card p-6 text-center lg:mx-auto lg:max-w-xl lg:p-10">
      <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-[22px] bg-primary/20 text-3xl">🪄</div>
      <h2 className="font-display text-3xl italic">Start your collection</h2>
      <p className="mx-auto mt-2 max-w-xs text-sm text-muted-foreground">
        Save a Reel, video, thread or article. CURIO reads it, tags it and makes it findable by meaning.
      </p>
      <button type="button" onClick={onSave} className="pressable mt-5 h-12 w-full rounded-2xl bg-primary font-semibold text-primary-foreground">
        Save your first link
      </button>
      <Link to="/welcome" className="mt-3 block text-sm font-medium text-primary">
        Set up sharing from other apps
      </Link>
    </section>
  );
}
