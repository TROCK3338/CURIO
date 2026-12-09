/**
 * Client-side parsers for popular-app data exports:
 *   - Instagram (ZIP or saved_posts.json / saved_collections.json, both Meta layouts + UTF-8 mojibake fix)
 *   - TikTok (user_data_tiktok.json / Favorite Videos)
 *   - X / Twitter (bookmarks.json / tweets)
 *   - YouTube (Google Takeout JSON or playlist CSV)
 *   - Browser Bookmarks (Netscape HTML from Chrome, Safari, Firefox, Arc)
 *   - CURIO lossless JSON export
 *   - Plain text / generic JSON links
 */

import { findUrl } from '../services/save';
import { readZipTextFiles } from './zip';

export type ImportSource =
  | 'instagram'
  | 'tiktok'
  | 'x'
  | 'youtube'
  | 'bookmarks'
  | 'curio'
  | 'text';

export interface ParsedImportItem {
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

export interface ParsedImportResult {
  source: ImportSource;
  sourceLabel: string;
  items: ParsedImportItem[];
  boards: string[];
}

const SOURCE_LABELS: Record<ImportSource, string> = {
  instagram: 'Instagram export',
  tiktok: 'TikTok export',
  x: 'X / Twitter bookmarks',
  youtube: 'YouTube Takeout',
  bookmarks: 'Browser bookmarks',
  curio: 'CURIO backup',
  text: 'Links file',
};

/**
 * Meta exports encode UTF-8 bytes as Latin-1 code points ("\u00f0\u009f\u00a6\u0088" for 🦈).
 * Reverses that when every character fits in 0..255 and decodes cleanly as UTF-8.
 */
export function decodeMetaUtf8(value: string): string {
  if (!value || !/[\u0080-\u00ff]/.test(value)) return value;
  try {
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code > 255) return value;
      bytes[i] = code;
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return decoded;
  } catch {
    return value;
  }
}

function unixToIso(ts: unknown): string | undefined {
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
    return new Date(ms).toISOString();
  }
  if (typeof ts === 'string' && ts.trim()) {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return undefined;
}

function isValidHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/* ============================================
   Instagram Parser (both Meta JSON layouts)
   ============================================ */

interface LabelValueNode {
  label?: string;
  value?: unknown;
  href?: unknown;
  timestamp_value?: unknown;
  title?: unknown;
  dict?: LabelValueNode[];
}

function parseInstagramLabelValues(nodes: LabelValueNode[]): {
  url: string | null;
  caption: string | null;
  title: string | null;
  hashtags: string[];
  ownerName: string | null;
  ownerUsername: string | null;
} {
  let url: string | null = null;
  let caption: string | null = null;
  let title: string | null = null;
  const hashtags: string[] = [];
  let ownerName: string | null = null;
  let ownerUsername: string | null = null;

  for (const node of nodes) {
    if (node.label === 'URL' && isValidHttpUrl(node.href || node.value)) {
      url = String(node.href || node.value);
    } else if (node.label === 'Caption' && typeof node.value === 'string' && node.value.trim()) {
      caption = decodeMetaUtf8(node.value).trim();
    } else if (node.label === 'Title' && typeof node.value === 'string' && node.value.trim()) {
      title = decodeMetaUtf8(node.value).trim();
    } else if (node.title === 'Hashtags' && Array.isArray(node.dict)) {
      for (const entry of node.dict) {
        for (const inner of entry.dict ?? []) {
          if (inner.label === 'Name' && typeof inner.value === 'string' && inner.value.trim()) {
            hashtags.push(decodeMetaUtf8(inner.value).trim().toLowerCase());
          }
        }
      }
    } else if (node.title === 'Owner' && Array.isArray(node.dict)) {
      for (const entry of node.dict) {
        for (const inner of entry.dict ?? []) {
          if (inner.label === 'Name' && typeof inner.value === 'string' && inner.value.trim()) {
            ownerName = decodeMetaUtf8(inner.value).trim();
          } else if (inner.label === 'Username' && typeof inner.value === 'string' && inner.value.trim()) {
            ownerUsername = decodeMetaUtf8(inner.value).trim();
          }
        }
      }
    }
  }

  return { url, caption, title, hashtags, ownerName, ownerUsername };
}

function parseInstagramJson(data: unknown): ParsedImportItem[] {
  const items: ParsedImportItem[] = [];

  // Layout A: top-level array of { timestamp, label_values: [...] } (modern Meta export)
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { timestamp?: number; label_values?: LabelValueNode[] };
      if (!Array.isArray(obj.label_values)) continue;

      const savedAt = unixToIso(obj.timestamp);

      // Case 1: saved_collections.json entry (has Name + nested dict of posts)
      const nameNode = obj.label_values.find(n => n.label === 'Name' && typeof n.value === 'string');
      const collectionName = nameNode ? decodeMetaUtf8(String(nameNode.value)).trim() : null;
      const postsContainer = obj.label_values.find(n => Array.isArray(n.dict) && !n.title);

      if (collectionName && postsContainer?.dict) {
        for (const postNode of postsContainer.dict) {
          if (!Array.isArray(postNode.dict)) continue;
          const parsed = parseInstagramLabelValues(postNode.dict);
          if (!parsed.url) continue;
          items.push({
            url: parsed.url,
            title: parsed.title,
            userNote: parsed.caption,
            tags: parsed.hashtags,
            authorUsername: parsed.ownerUsername,
            authorDisplayName: parsed.ownerName,
            savedAt,
            boards: [collectionName],
          });
        }
        continue;
      }

      // Case 2: saved_posts.json entry (flat label_values)
      const parsed = parseInstagramLabelValues(obj.label_values);
      if (parsed.url) {
        items.push({
          url: parsed.url,
          title: parsed.title,
          userNote: parsed.caption,
          tags: parsed.hashtags,
          authorUsername: parsed.ownerUsername,
          authorDisplayName: parsed.ownerName,
          savedAt,
        });
      }
    }
    if (items.length > 0) return items;
  }

  // Layout B: legacy { saved_saved_media: [...] } or { saved_saved_collections: [...] } with string_map_data
  if (data && typeof data === 'object') {
    const root = data as Record<string, unknown>;
    const mediaList = root.saved_saved_media;
    if (Array.isArray(mediaList)) {
      for (const entry of mediaList) {
        if (!entry || typeof entry !== 'object') continue;
        const e = entry as { title?: string; string_map_data?: Record<string, { href?: string; value?: string; timestamp?: number }> };
        const sm = e.string_map_data?.['Saved on'];
        const url = sm?.href;
        if (!isValidHttpUrl(url)) continue;
        items.push({
          url,
          authorUsername: e.title ? decodeMetaUtf8(e.title).trim() : null,
          savedAt: unixToIso(sm?.timestamp),
        });
      }
    }

    const collections = root.saved_saved_collections;
    if (Array.isArray(collections)) {
      let currentBoard: string | null = null;
      for (const entry of collections) {
        if (!entry || typeof entry !== 'object') continue;
        const e = entry as { title?: string; string_map_data?: Record<string, { href?: string; value?: string; timestamp?: number }> };
        const nameVal = e.string_map_data?.Name?.value;
        if (typeof nameVal === 'string' && nameVal.trim()) {
          currentBoard = decodeMetaUtf8(nameVal).trim();
        }
        const savedOn = e.string_map_data?.['Saved on'];
        if (savedOn?.href && isValidHttpUrl(savedOn.href)) {
          items.push({
            url: savedOn.href,
            authorUsername: e.title ? decodeMetaUtf8(e.title).trim() : null,
            savedAt: unixToIso(savedOn.timestamp),
            boards: currentBoard ? [currentBoard] : undefined,
          });
        }
      }
    }
  }

  return items;
}

/* ============================================
   TikTok, X, YouTube, Bookmarks, CURIO Parsers
   ============================================ */

function parseTikTokJson(data: unknown): ParsedImportItem[] {
  const items: ParsedImportItem[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const link = obj.Link ?? obj.link ?? obj.URL ?? obj.url;
    if (typeof link === 'string' && /tiktok\.com/i.test(link) && isValidHttpUrl(link)) {
      items.push({
        url: link,
        savedAt: unixToIso(obj.Date ?? obj.date ?? obj.timestamp),
      });
      return;
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(data);
  return items;
}

function parseXJson(data: unknown): ParsedImportItem[] {
  const items: ParsedImportItem[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const candidate = obj.tweet_url ?? obj.url ?? obj.expanded_url;
    if (typeof candidate === 'string' && /(x\.com|twitter\.com)\/.+\/status\/\d+/i.test(candidate) && isValidHttpUrl(candidate)) {
      const text = typeof obj.full_text === 'string' ? obj.full_text : typeof obj.text === 'string' ? obj.text : null;
      const screenName = typeof obj.screen_name === 'string' ? obj.screen_name : null;
      items.push({
        url: candidate,
        userNote: text?.trim() || null,
        authorUsername: screenName,
        savedAt: unixToIso(obj.created_at ?? obj.timestamp),
      });
      return;
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(data);
  return items;
}

function parseYouTubeJson(data: unknown): ParsedImportItem[] {
  const items: ParsedImportItem[] = [];
  if (!Array.isArray(data)) return items;
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const url = obj.titleUrl ?? obj.url;
    if (!isValidHttpUrl(url) || !/(youtube\.com|youtu\.be)/i.test(url)) continue;
    const rawTitle = typeof obj.title === 'string' ? obj.title.replace(/^Watched\s+/i, '').trim() : null;
    const sub = Array.isArray(obj.subtitles) && obj.subtitles[0] && typeof obj.subtitles[0] === 'object'
      ? String((obj.subtitles[0] as Record<string, unknown>).name ?? '')
      : null;
    items.push({
      url,
      title: rawTitle,
      authorDisplayName: sub || null,
      savedAt: unixToIso(obj.time),
    });
  }
  return items;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseYouTubeCsv(text: string, filename: string): ParsedImportItem[] | null {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return null;
  const headers = parseCsvLine(lines[0]).map(h => h.toLowerCase());
  const idIdx = headers.findIndex(h => h === 'video id' || h === 'videoid');
  if (idIdx < 0) return null;

  const tsIdx = headers.findIndex(h => h.includes('timestamp') || h.includes('date'));
  const baseName = filename.replace(/^.*\//, '').replace(/\.csv$/i, '').replace(/[-_]+/g, ' ').trim();
  const board = baseName && !/^watch[- ]?later$/i.test(baseName) ? baseName : 'Watch later';

  const items: ParsedImportItem[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const videoId = cols[idIdx]?.trim();
    if (!videoId || !/^[\w-]{6,}$/.test(videoId)) continue;
    items.push({
      url: `https://www.youtube.com/watch?v=${videoId}`,
      savedAt: tsIdx >= 0 ? unixToIso(cols[tsIdx]) : undefined,
      boards: [board],
    });
  }
  return items;
}

function parseBookmarksHtml(html: string): ParsedImportItem[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const items: ParsedImportItem[] = [];

  const walkDl = (dl: Element, folder: string | null) => {
    for (const child of Array.from(dl.children)) {
      if (child.tagName !== 'DT') continue;
      const h3 = child.querySelector(':scope > H3');
      const subDl = child.querySelector(':scope > DL');
      if (h3 && subDl) {
        const name = h3.textContent?.trim() || null;
        const skipRoot = !name || /^(bookmarks bar|bookmarks menu|favorites|other bookmarks)$/i.test(name);
        walkDl(subDl, skipRoot ? folder : name);
        continue;
      }
      const a = child.querySelector(':scope > A');
      if (a) {
        const href = a.getAttribute('href');
        if (!isValidHttpUrl(href)) continue;
        const addDate = a.getAttribute('add_date');
        items.push({
          url: href,
          title: a.textContent?.trim() || null,
          savedAt: addDate && /^\d+$/.test(addDate) ? unixToIso(Number(addDate)) : undefined,
          boards: folder ? [folder] : undefined,
        });
      }
    }
  };

  for (const dl of Array.from(doc.querySelectorAll('body > DL, body > dl'))) {
    walkDl(dl, null);
  }
  if (items.length === 0) {
    for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
      const href = a.getAttribute('href');
      if (isValidHttpUrl(href)) {
        items.push({ url: href, title: a.textContent?.trim() || null });
      }
    }
  }
  return items;
}

function parseCurioExport(data: unknown): ParsedImportItem[] | null {
  const list = Array.isArray(data) ? data : (data as { items?: unknown })?.items;
  if (!Array.isArray(list) || list.length === 0) return null;
  const first = list[0];
  if (!first || typeof first !== 'object') return null;
  const looksLikeCurio = 'url' in first && ('platform' in first || 'enrichmentStatus' in first || 'savedAt' in first);
  if (!looksLikeCurio) return null;

  const items: ParsedImportItem[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    if (!isValidHttpUrl(obj.url)) continue;
    items.push({
      url: obj.url,
      title: typeof obj.title === 'string' ? obj.title : null,
      userNote: typeof obj.userNote === 'string' ? obj.userNote : null,
      summary: typeof obj.summary === 'string' ? obj.summary : null,
      tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string') : undefined,
      entities: obj.entities && typeof obj.entities === 'object' ? (obj.entities as Record<string, unknown>) : undefined,
      authorUsername: typeof obj.authorUsername === 'string' ? obj.authorUsername : null,
      authorDisplayName: typeof obj.authorDisplayName === 'string' ? obj.authorDisplayName : null,
      thumbnailUrl: typeof obj.thumbnailUrl === 'string' ? obj.thumbnailUrl : null,
      mediaUrl: typeof obj.mediaUrl === 'string' ? obj.mediaUrl : null,
      savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : undefined,
    });
  }
  return items;
}

function parseGenericJsonUrls(data: unknown): ParsedImportItem[] {
  const items: ParsedImportItem[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const url = obj.url ?? obj.href ?? obj.link;
    if (isValidHttpUrl(url)) {
      items.push({
        url,
        title: typeof obj.title === 'string' ? obj.title : null,
        savedAt: unixToIso(obj.savedAt ?? obj.timestamp ?? obj.created_at),
      });
      return;
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(data);
  return items;
}

/* ============================================
   Unified Dispatcher & Merger
   ============================================ */

/**
 * Plain-text fallback. In CSV/TSV files a URL ends at the cell separator, so
 * `"Title",https://a.com/x,1700000000` yields https://a.com/x, not the rest of the row.
 */
export function extractPlainUrls(name: string, text: string): string[] {
  const isTable = /\.(csv|tsv)$/i.test(name);
  const tokens = isTable ? text.split(/[\s,;\t"]+/) : text.split(/\s+/);
  return [...new Set(tokens.map(findUrl).filter((u): u is string => !!u))];
}

function parseSingleTextFile(name: string, text: string): { source: ImportSource; items: ParsedImportItem[] } {
  const lower = name.toLowerCase();

  if (lower.endsWith('.html') || lower.endsWith('.htm') || /<!doctype\s+netscape-bookmark-file/i.test(text) || /<dl>/i.test(text)) {
    const items = parseBookmarksHtml(text);
    if (items.length > 0) return { source: 'bookmarks', items };
  }

  if (lower.endsWith('.csv')) {
    const yt = parseYouTubeCsv(text, name);
    if (yt && yt.length > 0) return { source: 'youtube', items: yt };
  }

  if (lower.endsWith('.json') || text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) {
    try {
      const data = JSON.parse(text);
      const curio = parseCurioExport(data);
      if (curio && curio.length > 0) return { source: 'curio', items: curio };

      const ig = parseInstagramJson(data);
      if (ig.length > 0) return { source: 'instagram', items: ig };

      const yt = parseYouTubeJson(data);
      if (yt.length > 0) return { source: 'youtube', items: yt };

      const x = parseXJson(data);
      if (x.length > 0) return { source: 'x', items: x };

      const tt = parseTikTokJson(data);
      if (tt.length > 0) return { source: 'tiktok', items: tt };

      const generic = parseGenericJsonUrls(data);
      if (generic.length > 0) return { source: 'text', items: generic };
    } catch {
      // Fall through to plain-text URL extraction
    }
  }

  return { source: 'text', items: extractPlainUrls(name, text).map(url => ({ url })) };
}

function mergeParsedItems(batches: Array<{ source: ImportSource; items: ParsedImportItem[] }>): ParsedImportResult {
  const byUrl = new Map<string, ParsedImportItem>();
  const boards = new Set<string>();
  const sourceCounts = new Map<ImportSource, number>();

  for (const batch of batches) {
    if (batch.items.length > 0) {
      sourceCounts.set(batch.source, (sourceCounts.get(batch.source) ?? 0) + batch.items.length);
    }
    for (const item of batch.items) {
      for (const b of item.boards ?? []) boards.add(b);
      const existing = byUrl.get(item.url);
      if (!existing) {
        byUrl.set(item.url, { ...item, boards: item.boards ? [...new Set(item.boards)] : undefined });
      } else {
        const mergedBoards = new Set([...(existing.boards ?? []), ...(item.boards ?? [])]);
        existing.boards = mergedBoards.size > 0 ? [...mergedBoards] : undefined;
        if (!existing.title && item.title) existing.title = item.title;
        if (!existing.userNote && item.userNote) existing.userNote = item.userNote;
        if (!existing.authorUsername && item.authorUsername) existing.authorUsername = item.authorUsername;
        if (!existing.authorDisplayName && item.authorDisplayName) existing.authorDisplayName = item.authorDisplayName;
        if (!existing.savedAt && item.savedAt) existing.savedAt = item.savedAt;
      }
    }
  }

  let primarySource: ImportSource = 'text';
  let bestCount = 0;
  for (const [src, count] of sourceCounts.entries()) {
    if (src !== 'text' && count > bestCount) {
      primarySource = src;
      bestCount = count;
    }
  }

  return {
    source: primarySource,
    sourceLabel: SOURCE_LABELS[primarySource],
    items: [...byUrl.values()],
    boards: [...boards],
  };
}

export async function parseImportFile(file: File): Promise<ParsedImportResult> {
  const isZip = file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
  if (isZip) {
    const entries = await readZipTextFiles(file);
    const batches = entries.map(e => parseSingleTextFile(e.name, e.text));
    return mergeParsedItems(batches);
  }

  const text = await file.text();
  return mergeParsedItems([parseSingleTextFile(file.name, text)]);
}
