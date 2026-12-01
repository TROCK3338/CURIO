import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, FolderPlus, Loader2, Sparkles, Upload } from 'lucide-react';
import { Sheet } from './Sheet';
import { Switch } from './ui/Switch';
import { bulkImport, workImport } from '../services/api';
import { parseImportFile, type ParsedImportResult } from '../utils/importParsers';
import { useErrorToast, useSuccessToast } from './ui/Toast';
import { cn } from '../utils/cn';

const APP_GUIDES = [
  {
    key: 'instagram',
    label: 'Instagram',
    guide: 'Instagram → Accounts Center → Your information and permissions → Export your information → pick Saved (JSON). Upload the ZIP or saved_posts.json / saved_collections.json.',
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    guide: 'TikTok → Settings and privacy → Account → Download your data (JSON). Upload the ZIP or user_data_tiktok.json.',
  },
  {
    key: 'x',
    label: 'X / Twitter',
    guide: 'Export your X bookmarks as JSON (from your X data archive or a bookmark exporter) and upload it here.',
  },
  {
    key: 'youtube',
    label: 'YouTube',
    guide: 'Google Takeout → YouTube and YouTube Music → pick History / Playlists (JSON or CSV). Upload the ZIP or file.',
  },
  {
    key: 'bookmarks',
    label: 'Browser',
    guide: 'Chrome, Safari, Firefox or Arc → Bookmark Manager → Export Bookmarks (.html). Folders become boards.',
  },
  {
    key: 'curio',
    label: 'CURIO / Links',
    guide: 'Upload a CURIO JSON backup or any .txt / .csv file containing links.',
  },
] as const;

type Step =
  | { kind: 'pick' }
  | { kind: 'parsing' }
  | { kind: 'preview'; parsed: ParsedImportResult }
  | { kind: 'importing'; total: number; uploaded: number }
  | {
      kind: 'enriching';
      imported: number;
      skipped: number;
      boardsCreated: number;
      initialPending: number;
      remaining: number;
      enriched: number;
    }
  | { kind: 'done'; imported: number; skipped: number; boardsCreated: number; remaining: number };

const BATCH_SIZE = 250;
const WORK_PAUSE_MS = 1500;

export function ImportSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const successToast = useSuccessToast();
  const errorToast = useErrorToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);

  const [guideKey, setGuideKey] = useState<string>('instagram');
  const [createBoards, setCreateBoards] = useState(true);
  const [step, setStep] = useState<Step>({ kind: 'pick' });

  useEffect(() => {
    if (!open) {
      cancelledRef.current = true;
      setStep({ kind: 'pick' });
    } else {
      cancelledRef.current = false;
    }
  }, [open]);

  const onFileSelected = async (file: File) => {
    setStep({ kind: 'parsing' });
    try {
      const parsed = await parseImportFile(file);
      if (parsed.items.length === 0) {
        throw new Error('No links found in that file.');
      }
      setCreateBoards(parsed.boards.length > 0);
      setStep({ kind: 'preview', parsed });
    } catch (e) {
      errorToast('Couldn’t read file', e instanceof Error ? e.message : undefined);
      setStep({ kind: 'pick' });
    }
  };

  const startImport = async (parsed: ParsedImportResult) => {
    cancelledRef.current = false;
    const items = parsed.items;
    setStep({ kind: 'importing', total: items.length, uploaded: 0 });

    let totalImported = 0;
    let totalSkipped = 0;
    let totalBoardsCreated = 0;
    let pendingCount = 0;

    try {
      for (let i = 0; i < items.length; i += BATCH_SIZE) {
        const chunk = items.slice(i, i + BATCH_SIZE);
        const res = await bulkImport(chunk, createBoards);
        totalImported += res.imported;
        totalSkipped += res.skipped;
        totalBoardsCreated += res.boardsCreated;
        pendingCount = res.pendingCount;
        setStep({ kind: 'importing', total: items.length, uploaded: Math.min(i + chunk.length, items.length) });
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['items'] }),
        queryClient.invalidateQueries({ queryKey: ['boards'] }),
      ]);

      if (pendingCount === 0) {
        setStep({
          kind: 'done',
          imported: totalImported,
          skipped: totalSkipped,
          boardsCreated: totalBoardsCreated,
          remaining: 0,
        });
        successToast(`Imported ${totalImported} saves`);
        return;
      }

      // Start throttled background-friendly enrichment pump while the sheet is open
      let remaining = pendingCount;
      let enrichedTotal = 0;
      setStep({
        kind: 'enriching',
        imported: totalImported,
        skipped: totalSkipped,
        boardsCreated: totalBoardsCreated,
        initialPending: pendingCount,
        remaining,
        enriched: 0,
      });

      while (!cancelledRef.current && remaining > 0) {
        const work = await workImport(3);
        remaining = work.remaining;
        enrichedTotal += work.enriched;
        setStep({
          kind: 'enriching',
          imported: totalImported,
          skipped: totalSkipped,
          boardsCreated: totalBoardsCreated,
          initialPending: pendingCount,
          remaining,
          enriched: enrichedTotal,
        });
        await queryClient.invalidateQueries({ queryKey: ['items'] });
        if (work.processed === 0 || remaining === 0 || cancelledRef.current) break;
        await new Promise(r => setTimeout(r, WORK_PAUSE_MS));
      }

      if (!cancelledRef.current) {
        setStep({
          kind: 'done',
          imported: totalImported,
          skipped: totalSkipped,
          boardsCreated: totalBoardsCreated,
          remaining,
        });
      }
    } catch (e) {
      errorToast('Import failed', e instanceof Error ? e.message : undefined);
      setStep({ kind: 'preview', parsed });
    }
  };

  const activeGuide = APP_GUIDES.find(g => g.key === guideKey) ?? APP_GUIDES[0];

  return (
    <Sheet open={open} onClose={onClose} title="Import your saves">
      <input
        ref={fileRef}
        type="file"
        accept=".zip,.json,.html,.htm,.csv,.txt,application/zip,application/json,text/html,text/plain,text/csv"
        className="hidden"
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) void onFileSelected(f);
          e.target.value = '';
        }}
      />

      {step.kind === 'pick' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {APP_GUIDES.map(app => (
              <button
                key={app.key}
                type="button"
                onClick={() => setGuideKey(app.key)}
                className={cn(
                  'rounded-full px-3 py-1.5 text-xs font-semibold transition-colors',
                  guideKey === app.key ? 'bg-foreground text-background' : 'bg-elevated text-muted-foreground hover:text-foreground',
                )}
              >
                {app.label}
              </button>
            ))}
          </div>

          <p className="rounded-2xl border bg-elevated p-3.5 text-[13px] leading-relaxed text-muted-foreground">
            {activeGuide.guide}
          </p>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="pressable flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary font-semibold text-primary-foreground"
          >
            <Upload className="h-4 w-4" /> Choose file (.zip, .json, .html, .csv)
          </button>
        </div>
      )}

      {step.kind === 'parsing' && (
        <div className="flex flex-col items-center py-8 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="mt-3 font-medium">Reading export on your device…</p>
          <p className="mt-1 text-xs text-muted-foreground">Only your links are sent to CURIO</p>
        </div>
      )}

      {step.kind === 'preview' && (
        <div className="space-y-4">
          <div className="rounded-2xl border bg-elevated p-4">
            <span className="inline-block rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
              {step.parsed.sourceLabel}
            </span>
            <p className="mt-2 text-lg font-bold">
              {step.parsed.items.length} {step.parsed.items.length === 1 ? 'save' : 'saves'} found
              {step.parsed.boards.length > 0 && ` · ${step.parsed.boards.length} ${step.parsed.boards.length === 1 ? 'collection' : 'collections'}`}
            </p>
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              {step.parsed.items.slice(0, 3).map((item, idx) => (
                <p key={idx} className="truncate">
                  • {item.title || item.userNote || item.url}
                </p>
              ))}
            </div>
          </div>

          {step.parsed.boards.length > 0 && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border bg-card px-4 py-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FolderPlus className="h-4 w-4 shrink-0 text-primary" />
                <div className="min-w-0">
                  <p className="text-sm font-medium">Create boards from collections</p>
                  <p className="truncate text-xs text-muted-foreground">{step.parsed.boards.slice(0, 4).join(', ')}</p>
                </div>
              </div>
              <Switch checked={createBoards} onCheckedChange={setCreateBoards} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStep({ kind: 'pick' })}
              className="h-12 rounded-2xl border bg-elevated font-semibold"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => void startImport(step.parsed)}
              className="pressable h-12 rounded-2xl bg-primary font-semibold text-primary-foreground"
            >
              Import {step.parsed.items.length}
            </button>
          </div>
        </div>
      )}

      {step.kind === 'importing' && (
        <div className="flex flex-col items-center py-8 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="mt-3 font-medium">
            Adding {step.uploaded} / {step.total} saves…
          </p>
        </div>
      )}

      {step.kind === 'enriching' && (
        <div className="space-y-4 py-2">
          <div className="rounded-2xl border bg-elevated p-4">
            <div className="flex items-center gap-2 font-semibold">
              <Sparkles className="h-4 w-4 text-primary" />
              <span>Added {step.imported} saves</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {[
                step.skipped > 0 ? `${step.skipped} already in CURIO` : null,
                step.boardsCreated > 0 ? `${step.boardsCreated} boards created` : null,
              ].filter(Boolean).join(' · ') || 'They’re already in your library'}
            </p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-background">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.round(((step.initialPending - step.remaining) / Math.max(1, step.initialPending)) * 100))}%`,
                }}
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Reading &amp; summarising {step.initialPending - step.remaining} / {step.initialPending}…
            </p>
          </div>

          <button
            type="button"
            onClick={() => { cancelledRef.current = true; onClose(); }}
            className="h-12 w-full rounded-2xl border bg-elevated font-semibold"
          >
            Continue in background
          </button>
        </div>
      )}

      {step.kind === 'done' && (
        <div className="space-y-4 py-2 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success/15 text-success">
            <Check className="h-7 w-7" strokeWidth={2.5} />
          </span>
          <div>
            <p className="text-lg font-bold">Import complete</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {step.imported} added
              {step.skipped > 0 && ` · ${step.skipped} already saved`}
              {step.boardsCreated > 0 && ` · ${step.boardsCreated} boards created`}
              {step.remaining > 0 && ` · ${step.remaining} finishing in background`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="pressable h-12 w-full rounded-2xl bg-primary font-semibold text-primary-foreground"
          >
            Done
          </button>
        </div>
      )}
    </Sheet>
  );
}
