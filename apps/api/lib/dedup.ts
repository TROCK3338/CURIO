import { buildCanonicalUrl, detectPlatform, extractShortcode } from './extractor.js';

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'igsh',
  'igshid',
  'si',
  's',
  't',
  'ref',
  'ref_src',
  'feature',
]);

/**
 * Normalize a URL for duplicate detection.
 * Canonicalizes known platforms (Instagram, YouTube, X, etc.), strips tracking
 * query parameters, normalizes www/mobile subdomains, and trims trailing slashes.
 */
export function normalizeUrlForDedup(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const platform = detectPlatform(trimmed);
  const shortcode = extractShortcode(trimmed, platform);
  const candidate = shortcode ? buildCanonicalUrl(platform, shortcode) : trimmed;

  try {
    const parsed = new URL(candidate);
    parsed.hash = '';
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, '');

    // Remove tracking query params and sort remaining params for deterministic comparison
    const kept = new URLSearchParams();
    const keys = Array.from(parsed.searchParams.keys()).sort();
    for (const key of keys) {
      if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) continue;
      for (const value of parsed.searchParams.getAll(key)) {
        kept.append(key, value);
      }
    }
    parsed.search = kept.toString();

    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    parsed.pathname = pathname;

    return parsed.toString();
  } catch {
    return candidate.toLowerCase();
  }
}

export interface DeduplicableItem {
  id: string;
  url: string;
  savedAt: string;
  enrichmentStatus?: string;
  summary?: string | null;
  userNote?: string | null;
}

export interface DuplicateGroup<T extends DeduplicableItem> {
  normalizedUrl: string;
  keep: T;
  duplicates: T[];
}

export interface DuplicateScanResult<T extends DeduplicableItem> {
  groups: DuplicateGroup<T>[];
  duplicateIds: string[];
  totalDuplicates: number;
}

function itemQualityScore(item: DeduplicableItem): number {
  let score = 0;
  if (item.enrichmentStatus === 'enriched') score += 4;
  if (item.summary && item.summary.trim().length > 0) score += 2;
  if (item.userNote && item.userNote.trim().length > 0) score += 3;
  return score;
}

/**
 * Group items by normalized URL and pick the highest-value canonical copy to keep.
 */
export function findDuplicateGroups<T extends DeduplicableItem>(items: T[]): DuplicateScanResult<T> {
  const byUrl = new Map<string, T[]>();

  for (const item of items) {
    const key = normalizeUrlForDedup(item.url);
    if (!key) continue;
    const list = byUrl.get(key);
    if (list) list.push(item);
    else byUrl.set(key, [item]);
  }

  const groups: DuplicateGroup<T>[] = [];
  const duplicateIds: string[] = [];

  for (const [normalizedUrl, group] of byUrl.entries()) {
    if (group.length <= 1) continue;

    const sorted = [...group].sort((a, b) => {
      const scoreDiff = itemQualityScore(b) - itemQualityScore(a);
      if (scoreDiff !== 0) return scoreDiff;
      // Tie-breaker: keep earliest saved item
      return a.savedAt.localeCompare(b.savedAt);
    });

    const [keep, ...duplicates] = sorted;
    groups.push({ normalizedUrl, keep, duplicates });
    for (const dup of duplicates) {
      duplicateIds.push(dup.id);
    }
  }

  return {
    groups,
    duplicateIds,
    totalDuplicates: duplicateIds.length,
  };
}
