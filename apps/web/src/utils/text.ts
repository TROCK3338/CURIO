/**
 * Text helpers for showing saved items nicely.
 * Works on already-saved items too, so older saves look clean without a migration.
 */

interface ItemLike {
  url?: string | null;
  platform?: string | null;
  title?: string | null;
  userNote?: string | null;
  authorUsername?: string | null;
  authorDisplayName?: string | null;
}

// ---------- HTML entities ----------

const NAMED_ENTITIES: Record<string, string> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  apos: "'",
  nbsp: ' ',
};

function fromCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function decodeOnce(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num: string) => fromCodePoint(parseInt(num, 10)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/** Turns "&quot;hello&quot;" into "hello" (handles double-encoded text too). */
export function decodeEntities(input: string | null | undefined): string {
  if (!input) return '';
  let text = decodeOnce(input);
  if (/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text)) text = decodeOnce(text);
  return text;
}

// ---------- Captions & titles ----------

const INSTAGRAM_META_PREFIX =
  /^[\d.,KkMm]+\s+likes?,\s*[\d.,KkMm]+\s+comments?\s*-\s*[^:]*?\s+on\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}(?::\s*|\s*$)/;

/** Removes the "1,387 likes, 12 comments - user on Nov 14, 2026:" noise and wrapping quotes. */
export function cleanCaption(input: string | null | undefined): string {
  let text = decodeEntities(input).trim();
  text = text.replace(INSTAGRAM_META_PREFIX, '');
  text = text.replace(/^["“”]\s*/, '').replace(/\s*["“”]\.?\s*$/, '');
  return text.trim();
}

function capitalize(word: string): string {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/**
 * Extracts a crisp 1-line headline from raw/noisy social captions (already-saved items too).
 * Stops before numbered lists (1️⃣, 1.), SEO pipe dumps, hashtag walls, or "Comment X" CTAs.
 */
function polishHeadline(text: string): string {
  let h = text.replace(/\s+/g, ' ').trim();
  // Cut before keycap lists (1️⃣), inline numbered lists (1. ), SEO pipe walls, or hashtag walls
  const cutMarkers = [
    h.search(/\s*[0-9]\uFE0F?\u20E3/),
    h.search(/\s+🔟/),
    h.search(/\s+\d+\.\s+\S/),
    h.search(/\s+\|\s+[^|]+\s+\|/),
    h.search(/(?:\s+#\w+){2,}/),
    h.search(/\s+(?:comment|follow|save this)\s+["'“]/i),
  ].filter(i => i > 12);

  if (cutMarkers.length > 0) {
    h = h.slice(0, Math.min(...cutMarkers)).trim();
  }

  // Strip trailing decorative separators/punctuation
  h = h.replace(/[\s\-–—:|.…]+$/, '').trim();

  if (h.length <= 90) return h;
  const cut = h.slice(0, 88).replace(/\s+\S*$/, '');
  return `${cut || h.slice(0, 88)}…`;
}

export function displayTitle(item: ItemLike): string {
  const raw = decodeEntities(item.title).trim();
  // 'Aditya Gond on Instagram: "Things to run on oracle free vps"'  ->  the caption part
  const withoutPrefix = raw.replace(/^.+?\s+on\s+Instagram:?\s*/i, '');
  const title = cleanCaption(withoutPrefix);
  if (title) {
    const looksLikeCaptionDump =
      title.length > 90 ||
      /[0-9]\uFE0F?\u20E3|🔟/.test(title) ||
      /\s\|\s+[^|]+\s+\|/.test(title) ||
      /(?:\s+#\w+){2,}/.test(title);
    return looksLikeCaptionDump ? polishHeadline(title) : title;
  }

  const fromNote = cleanCaption(item.userNote);
  if (fromNote) return polishHeadline(fromNote);

  if (item.platform === 'instagram') return 'Instagram Reel';
  return `${capitalize(item.platform || 'Saved')} link`;
}

export interface StructuredCaption {
  intro?: string;
  items: Array<{ num: string; text: string }>;
  body?: string;
  footer?: string;
  /** True when the raw caption came from `item.userNote` so ItemPage avoids showing it twice. */
  fromUserNote: boolean;
}

/** Strips trailing Instagram SEO keyword pipes, hashtag clouds, and DM/save boilerplate. */
function stripCaptionSpam(raw: string): { clean: string; cta?: string } {
  let text = raw.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();

  // Drop SEO pipe dumps like "... free github repos | best github repos 2026 | ..."
  const pipeMatch = text.match(/(?:\.\s*\.\s*\.|…)?\s*[^.!?|]{2,40}\s\|\s[^|]{2,40}\s\|/);
  if (pipeMatch && pipeMatch.index !== undefined && pipeMatch.index > 20) {
    text = text.slice(0, pipeMatch.index).trim();
  }

  // Drop hashtag walls (#tag #tag ...) and any trailing lowercase tag cloud after them
  const hashWall = text.match(/(?:\s+#[a-z0-9_]+){2,}/i);
  if (hashWall && hashWall.index !== undefined && hashWall.index > 20) {
    text = text.slice(0, hashWall.index).trim();
  }

  // Drop "Save this so you don't lose it..." boilerplate
  text = text.replace(/\s*(?:📌\s*)?Save this so you don['’]t lose it[\s\S]*$/i, '').trim();

  // Pull out "Comment 'X' and I'll DM..." / "Follow first..." CTA cleanly
  let cta: string | undefined;
  const ctaMatch = text.match(/(?:💬\s*)?(Comment\s+["'“][^"'”]+["'”][^.!?\n]*(?:[.!?]|(?=\s*⚠️|\s*Follow|$)))/i);
  if (ctaMatch && ctaMatch.index !== undefined && ctaMatch.index > 20) {
    cta = ctaMatch[1].replace(/(?:⚠️?|📌|💬)+/gu, '').trim();
    text = text.slice(0, ctaMatch.index).trim();
  }

  return { clean: text.replace(/[\s.…]+$/, '').trim(), cta };
}

/**
 * Turns messy multi-item social captions into a structured list or clean paragraphs,
 * stripping SEO spam and avoiding duplication with the headline.
 */
export function extractStructuredCaption(item: ItemLike): StructuredCaption | null {
  const titleRaw = cleanCaption(decodeEntities(item.title).replace(/^.+?\s+on\s+Instagram:?\s*/i, ''));
  const noteRaw = cleanCaption(item.userNote);

  const useTitle = titleRaw.length > 95 || /[0-9]\uFE0F?\u20E3|🔟/.test(titleRaw);
  const source = useTitle ? titleRaw : noteRaw;
  const fromUserNote = !useTitle && Boolean(noteRaw);

  if (!source || source.length < 40) return null;

  const { clean, cta } = stripCaptionSpam(source);
  if (!clean) return null;

  // Match keycap emoji numbers (1️⃣..9️⃣, 🔟)
  const keycapRe = /(?:([0-9])\uFE0F?\u20E3|(🔟))/g;
  const matches = [...clean.matchAll(keycapRe)];

  if (matches.length >= 2) {
    const intro = clean.slice(0, matches[0].index).trim();
    const items = matches.map((m, idx) => {
      const start = (m.index ?? 0) + m[0].length;
      const end = idx + 1 < matches.length ? matches[idx + 1].index : clean.length;
      const num = m[1] || '10';
      const itemText = clean.slice(start, end).replace(/^[\s:–—-]+/, '').trim();
      return { num, text: itemText };
    }).filter(x => x.text.length > 0);

    if (items.length >= 2) {
      const headline = displayTitle(item);
      return {
        ...(intro && intro !== headline ? { intro } : {}),
        items,
        ...(cta ? { footer: cta } : {}),
        fromUserNote,
      };
    }
  }

  // If no numbered list, only return body if it adds substantial detail beyond the headline
  const headline = displayTitle(item);
  if (clean.length <= headline.length + 25) return null;

  return {
    items: [],
    body: clean,
    ...(cta ? { footer: cta } : {}),
    fromUserNote,
  };
}

export function displayAuthor(item: ItemLike): string {
  const username = item.authorUsername?.trim();
  // Older saves stored the post code (e.g. "DfwQrOkuedN") as the username
  const looksLikePostCode = Boolean(username && item.url && item.url.includes(`/${username}`));
  if (username && !looksLikePostCode) return `@${username}`;

  const noteUsername = decodeEntities(item.userNote).match(
    /-\s*([\w.]+)\s+on\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}:/,
  )?.[1];
  if (noteUsername) return `@${noteUsername}`;

  const titleName = decodeEntities(item.title).match(/^(.+?)\s+on\s+Instagram/i)?.[1];
  if (titleName) return titleName.trim();

  const display = item.authorDisplayName?.trim();
  if (display && !/^(instagram|tiktok|youtube|x|twitter|reddit|generic)$/i.test(display)) return display;

  // Web links: the site is the most useful "author"
  if (item.url && (!item.platform || item.platform === 'generic')) {
    try {
      return new URL(item.url).hostname.replace(/^www\./, '').replace(/^(en|m)\./, '');
    } catch { /* fall through */ }
  }

  return capitalize(item.platform || 'saved');
}

// ---------- Tags ----------

// Tags that describe where something came from, not what it is about
const NON_TOPIC_TAGS = new Set([
  'instagram', 'tiktok', 'x', 'youtube', 'reddit', 'pinterest', 'linkedin', 'threads',
  'bluesky', 'github', 'generic', 'reels', 'reel', 'shorts', 'tweet', 'thread', 'saved', 'pending', 'video',
]);

export function topicTags(tags: string[] | null | undefined): string[] {
  const seen = new Set<string>();
  for (const tag of tags ?? []) {
    const clean = tag.trim().toLowerCase();
    if (clean && !NON_TOPIC_TAGS.has(clean)) seen.add(clean);
  }
  return [...seen];
}

// ---------- Entities ----------

/** Drops empty or placeholder entities such as "Detected workout". */
export function cleanEntities(
  entities: Record<string, unknown> | null | undefined,
): Record<string, Record<string, unknown>> {
  const cleaned: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(entities ?? {})) {
    if (!value || typeof value !== 'object') continue;
    const data = value as Record<string, unknown>;
    if (typeof data.name === 'string' && /^detected\s/i.test(data.name)) continue;
    const hasContent = Object.values(data).some(v =>
      Array.isArray(v) ? v.length > 0 : v != null && v !== '',
    );
    if (hasContent) cleaned[key] = data;
  }
  return cleaned;
}

// ---------- Summaries ----------

const SUMMARY_FILLER = /^(?:in this (?:video|reel|post|article|thread)|this (?:video|reel|post|article|thread) (?:is about|shows|explains|covers|discusses|shares|demonstrates)|here(?:'s| is) (?:a|an) )\s*/i;

/** Decodes entities, collapses whitespace, and strips generic AI filler openers. */
export function cleanSummary(input: string | null | undefined): string {
  const text = decodeEntities(input).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const stripped = text.replace(SUMMARY_FILLER, '');
  if (!stripped) return text;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

const ABBREVIATION = /(?:^|[\s(])(?:(?:[A-Za-z]\.){1,3}|e\.g\.|i\.e\.|etc\.|vs\.|approx\.|(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|No|Inc|Ltd|Co)\.)$/;

/** Ends at the first real sentence break, not at "U.S.", "e.g." or "Dr.". */
export function firstSentence(text: string): string {
  const ends = /[.!?](?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = ends.exec(text))) {
    const upTo = text.slice(0, m.index + 1);
    if (m[0] === '.' && ABBREVIATION.test(upTo)) continue;
    const next = text.slice(m.index + 1).trimStart();
    if (next && !/^[A-Z0-9"“'‘(\p{Extended_Pictographic}]/u.test(next)) continue;
    return upTo;
  }
  return text;
}

/** First crisp sentence (capped ~130 chars on a word boundary) for fast scanning. */
export function oneLineSummary(input: string | null | undefined): string {
  const clean = cleanSummary(input);
  if (!clean) return '';
  const first = firstSentence(clean);
  if (first.length <= 130) return first;
  const cut = first.slice(0, 129).replace(/\s+\S*$/, '');
  return `${cut || first.slice(0, 129)}…`;
}

export function hasExtendedSummary(input: string | null | undefined): boolean {
  const clean = cleanSummary(input);
  const one = oneLineSummary(input);
  return Boolean(clean && clean.length > one.length + 15);
}

// ---------- Misc ----------

export function pluralize(count: number, word: string, plural = `${word}s`): string {
  return `${count} ${count === 1 ? word : plural}`;
}
