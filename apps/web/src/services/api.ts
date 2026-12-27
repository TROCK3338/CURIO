/**
 * API client for the CURIO PWA
 * Handles communication with Vercel serverless functions
 */

import type { SavedItem, SearchResponse, ChatResponse, ClusterResponse, IngestRequest, IngestResponse } from '@curio/shared';

const API_BASE = '/api';

type AuthTokenGetter = () => Promise<string | null>;
let getAuthToken: AuthTokenGetter | null = null;

export function setAuthTokenGetter(getter: AuthTokenGetter | null): void {
  getAuthToken = getter;
}

class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

async function fetchJson<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const token = getAuthToken ? await getAuthToken() : null;
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options?.headers,
    },
  });

  if (!response.ok) {
    let error: { error?: string; details?: unknown } = {};
    try {
      error = await response.json();
    } catch {
      // Vercel runtime crashes may return an HTML error page instead of JSON.
    }
    const message = error.error || `CURIO server request failed (${response.status})`;
    throw new ApiError(response.status, message, error.details);
  }

  return response.json();
}

/* ============================================
   Ingest - Save new items
   ============================================ */

export async function ingestItem(data: IngestRequest): Promise<IngestResponse> {
  return fetchJson<IngestResponse>('/ingest', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/* ============================================
   Search - Semantic + keyword search
   ============================================ */

export interface SearchParams {
  q?: string;
  platform?: string;
  tags?: string[];
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
  semantic?: boolean;
  /** Smart collection: recipe | place | product | event | workout */
  entity?: string;
  /** Saves similar to this item id */
  relatedTo?: string;
  /** active = not done, done = only done, all. Server default: all when searching, else active */
  status?: 'active' | 'done' | 'all' | 'deleted';
  /** Only saves on this board */
  boardId?: string;
  /** Unsorted saves older than 7 days waiting for weekly triage */
  triage?: boolean;
}

export interface LibraryFacets {
  /** Active saves; done saves are left out of every count except `done` */
  total: number;
  done?: number;
  /** Saves in Recently deleted */
  deleted?: number;
  /** Unsorted saves older than 7 days waiting for weekly triage */
  triage?: number;
  platforms: Record<string, number>;
  entities: Record<string, number>;
  tags: Array<{ tag: string; count: number }>;
}

export async function getFacets(): Promise<LibraryFacets> {
  return fetchJson<LibraryFacets>('/search?facets=1');
}

export async function searchItems(params: SearchParams = {}): Promise<SearchResponse> {
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      if (Array.isArray(value)) {
        searchParams.append(key, value.join(','));
      } else {
        searchParams.append(key, String(value));
      }
    }
  });

  return fetchJson<SearchResponse>(`/search?${searchParams.toString()}`);
}

/* ============================================
   Chat - RAG over saved items
   ============================================ */

export interface ChatParams {
  message: string;
  itemId?: string;
  contextLimit?: number;
  filter?: {
    platform?: string;
    tags?: string[];
    dateFrom?: string;
    dateTo?: string;
  };
}

export async function chatWithSaves(params: ChatParams): Promise<ChatResponse> {
  return fetchJson<ChatResponse>('/chat', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

/* ============================================
   Clusters - AI-generated thematic groups
   ============================================ */

export async function getClusters(): Promise<ClusterResponse> {
  return fetchJson<ClusterResponse>('/clusters');
}

export async function regenerateClusters(): Promise<ClusterResponse> {
  return fetchJson<ClusterResponse>('/clusters', {
    method: 'POST',
  });
}

/* ============================================
   Item Operations
   ============================================ */

export async function getItem(id: string): Promise<SavedItem | null> {
  try {
    return await fetchJson<SavedItem>(`/items/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export interface ItemEdits {
  title?: string | null;
  userNote?: string | null;
  tags?: string[];
  /** Mark done (hidden from the library, still searchable) or move back */
  done?: boolean;
  /** Mark as reviewed in the 1-week triage */
  triaged?: boolean;
}

export async function updateItem(id: string, edits: ItemEdits): Promise<SavedItem> {
  return fetchJson<SavedItem>(`/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(edits),
  });
}

/** Days a deleted save stays in Recently deleted (matches the server). */
export const TRASH_RETENTION_DAYS = 7;

/** Moves a save to Recently deleted, or erases it now with `permanent`. */
export async function deleteItem(id: string, permanent = false): Promise<void> {
  await fetchJson<{ success: boolean }>(`/items/${encodeURIComponent(id)}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' });
}

/** Brings a save back from Recently deleted. */
export async function restoreItem(id: string): Promise<SavedItem> {
  return fetchJson<SavedItem>(`/items/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'restore' }),
  });
}

/** Re-run AI summary, tags, entities and embedding for a save. */
export async function reprocessItem(id: string): Promise<SavedItem> {
  return fetchJson<SavedItem>(`/items/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'reprocess' }),
  });
}

/** Re-scrape an item's preview image (social CDN links expire). */
export async function refreshItemMedia(id: string): Promise<SavedItem & { refreshed?: boolean }> {
  return fetchJson<SavedItem & { refreshed?: boolean }>(`/items/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'refresh-media' }),
  });
}

/** Downloads every save as JSON or Markdown (authenticated, unlike a plain link). */
export async function downloadExport(format: 'json' | 'markdown' = 'json'): Promise<void> {
  const token = getAuthToken ? await getAuthToken() : null;
  const query = format === 'markdown' ? '?format=markdown' : '';
  const response = await fetch(`${API_BASE}/export${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, `Export failed (${response.status})`);
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  const ext = format === 'markdown' ? 'md' : 'json';
  a.download = `curio-export-${new Date().toISOString().slice(0, 10)}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/* ============================================
   Duplicate Cleanup
   ============================================ */

export interface DuplicateScanGroup {
  normalizedUrl: string;
  keep: { id: string; title: string | null; url: string; savedAt: string };
  duplicates: Array<{ id: string; title: string | null; url: string; savedAt: string }>;
}

export interface DuplicateScanResponse {
  totalScanned: number;
  duplicateCount: number;
  groups: DuplicateScanGroup[];
}

export interface DuplicateCleanupResponse {
  removedCount: number;
  keptCount: number;
  groupsCleaned: number;
}

export async function previewDuplicateCleanup(): Promise<DuplicateScanResponse> {
  return fetchJson<DuplicateScanResponse>('/cleanup');
}

export async function runDuplicateCleanup(): Promise<DuplicateCleanupResponse> {
  return fetchJson<DuplicateCleanupResponse>('/cleanup', { method: 'POST' });
}

/* ============================================
   Billing & Usage Metering
   ============================================ */

export interface BillingSummary {
  plan: 'free' | 'pro';
  limits: { saves: number | null; enrichments: number | null };
  usage: { yearMonth: string; savesCount: number; enrichmentsCount: number };
  pricing: { inrMonthly: number; usdMonthly: number };
  features: { hybridSearch: boolean; chatWithSaves: boolean; mcpConnector: boolean };
  providers: { razorpay: boolean; stripe: boolean };
}

export async function getBillingStatus(): Promise<BillingSummary> {
  return fetchJson<BillingSummary>('/billing');
}

export async function startBillingCheckout(provider: 'razorpay' | 'stripe'): Promise<{
  configured: boolean;
  provider: 'razorpay' | 'stripe';
  checkoutUrl?: string | null;
  orderId?: string;
}> {
  return fetchJson('/billing?action=checkout', {
    method: 'POST',
    body: JSON.stringify({ provider }),
  });
}

/* ============================================
   Personal save keys (iOS Shortcut silent save)
   ============================================ */

export interface SaveKeySummary {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listSaveKeys(): Promise<SaveKeySummary[]> {
  return (await fetchJson<{ keys: SaveKeySummary[] }>('/keys')).keys;
}

/** Returns the full key; it is never shown again. */
export async function createSaveKey(label: string): Promise<SaveKeySummary & { key: string }> {
  return fetchJson<SaveKeySummary & { key: string }>('/keys', {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
}

export async function revokeSaveKey(id: string): Promise<void> {
  await fetchJson<{ success: boolean }>(`/keys?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function getOAuthClient(clientId: string): Promise<{ client_id: string; client_name: string }> {
  return fetchJson(`/keys?action=oauth-client&client_id=${encodeURIComponent(clientId)}`);
}

export async function approveOAuthClient(params: {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope?: string;
  state?: string;
}): Promise<{ redirectUrl: string }> {
  return fetchJson('/keys?action=oauth-approve', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export interface ConnectedMcpApp {
  id: string;
  clientId: string;
  clientName: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listConnectedMcpApps(): Promise<ConnectedMcpApp[]> {
  return (await fetchJson<{ tokens: ConnectedMcpApp[] }>('/keys?action=oauth-tokens')).tokens;
}

export async function revokeConnectedMcpApp(id: string): Promise<void> {
  await fetchJson<{ success: boolean }>(`/keys?action=oauth-token&id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/* ============================================
   Boards
   ============================================ */

export interface Board {
  id: string;
  name: string;
  emoji: string | null;
  role: 'owner' | 'member';
  itemCount: number;
  covers: string[];
  createdAt: string;
  updatedAt: string;
}

export async function listBoards(): Promise<Board[]> {
  return (await fetchJson<{ boards: Board[] }>('/boards')).boards;
}

export async function boardsForItem(itemId: string): Promise<string[]> {
  return (await fetchJson<{ boardIds: string[] }>(`/boards?itemId=${encodeURIComponent(itemId)}`)).boardIds;
}

export interface BoardSuggestion {
  id: string;
  name: string;
  emoji: string | null;
  distance: number;
}

export async function getBoardSuggestions(): Promise<Record<string, BoardSuggestion>> {
  return (await fetchJson<{ suggestions: Record<string, BoardSuggestion> }>('/boards?suggestions=1')).suggestions;
}

export async function createBoard(name: string, emoji: string | null, itemIds: string[] = []): Promise<Board> {
  return fetchJson<Board>('/boards', { method: 'POST', body: JSON.stringify({ name, emoji, itemIds }) });
}

export async function editBoardItems(boardId: string, action: 'add' | 'remove', itemIds: string[]): Promise<number> {
  const r = await fetchJson<{ changed: number }>(`/boards?id=${encodeURIComponent(boardId)}`, {
    method: 'POST',
    body: JSON.stringify({ action, itemIds }),
  });
  return r.changed;
}

export async function renameBoard(boardId: string, name: string, emoji: string | null): Promise<Board> {
  return fetchJson<Board>(`/boards?id=${encodeURIComponent(boardId)}`, { method: 'PATCH', body: JSON.stringify({ name, emoji }) });
}

export async function deleteBoard(boardId: string): Promise<void> {
  await fetchJson(`/boards?id=${encodeURIComponent(boardId)}`, { method: 'DELETE' });
}

/* ============================================
   Health Check
   ============================================ */

export async function healthCheck(): Promise<{ status: string; timestamp: string }> {
  return fetchJson('/health');
}

/* ============================================
   Bulk Import
   ============================================ */

export interface BulkImportItem {
  url: string;
  title?: string | null;
  userNote?: string | null;
  summary?: string | null;
  tags?: string[];
  entities?: Record<string, unknown>;
  authorUsername?: string | null;
  authorDisplayName?: string | null;
  thumbnailUrl?: string | null;
  mediaUrl?: string | null;
  savedAt?: string;
  boards?: string[];
}

export interface BulkImportResponse {
  imported: number;
  skipped: number;
  boardsCreated: number;
  pendingCount: number;
}

export interface WorkImportResponse {
  processed: number;
  enriched: number;
  remaining: number;
}

export async function bulkImport(items: BulkImportItem[], createBoards = true): Promise<BulkImportResponse> {
  return fetchJson<BulkImportResponse>('/import', {
    method: 'POST',
    body: JSON.stringify({ items, createBoards }),
  });
}

export async function workImport(limit = 3): Promise<WorkImportResponse> {
  return fetchJson<WorkImportResponse>('/import?action=work', {
    method: 'POST',
    body: JSON.stringify({ limit }),
  });
}

export { ApiError };
