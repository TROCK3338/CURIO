/**
 * Content Extraction Utilities
 * Tries multiple strategies to enrich URLs with metadata
 * Works in serverless (no puppeteer/playwright - too heavy)
 */

import type { Platform, ExtractedEntities } from './types';

const NAMED_ENTITIES: Record<string, string> = {
  quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c',
};

function fromCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function decodeEntitiesOnce(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num: string) => fromCodePoint(parseInt(num, 10)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/**
 * Decodes named and numeric HTML entities ("&quot;", "&#064;", "&#x1f924;").
 * Scraped meta tags are often double-encoded ("&amp;quot;"), so a second pass runs when needed.
 */
export function decodeHtmlEntities(text: string): string {
  let out = decodeEntitiesOnce(text);
  if (/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(out)) out = decodeEntitiesOnce(out);
  return out;
}

// ============================================
// Platform Detection & URL Parsing
// ============================================

export function extractShortcode(url: string, platform: Platform): string | null {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname;

    // YouTube IDs live in the query string (?v=) or the youtu.be path, not just /shorts/
    if (platform === 'youtube') {
      const v = parsed.searchParams.get('v');
      if (v && /^[\w-]{6,}$/.test(v)) return v;
      if (isDomain(parsed.hostname.toLowerCase(), 'youtu.be')) {
        const id = pathname.split('/')[1];
        if (id && /^[\w-]{6,}$/.test(id)) return id;
      }
    }

    const patterns: Record<Platform, RegExp[]> = {
      instagram: [
        /\/reel\/([^/?#]+)/,
        /\/p\/([^/?#]+)/,
        /\/tv\/([^/?#]+)/,
      ],
      tiktok: [
        /\/video\/(\d+)/,
        /\/@[^/]+\/video\/(\d+)/,
      ],
      x: [
        /\/status\/(\d+)/,
      ],
      youtube: [
        /\/shorts\/([^/?#]+)/,
        /\/live\/([^/?#]+)/,
      ],
      reddit: [
        /\/comments\/([^/?#]+)/,
      ],
      pinterest: [
        /\/pin\/(\d+)/,
      ],
      linkedin: [
        /\/feed\/update\/urn:li:activity:(\d+)/,
      ],
      threads: [
        /\/post\/([^/?#]+)/,
      ],
      bluesky: [
        /\/profile\/[^/]+\/post\/([^/?#]+)/,
      ],
      github: [],
      generic: [],
    };

    for (const regex of patterns[platform] || []) {
      const match = pathname.match(regex);
      if (match) return match[1];
    }
    return null;
  } catch {
    return null;
  }
}

export function buildCanonicalUrl(platform: Platform, shortcode: string): string {
  const bases: Record<Platform, string> = {
    instagram: `https://www.instagram.com/reel/${shortcode}/`,
    tiktok: `https://www.tiktok.com/@user/video/${shortcode}`,
    x: `https://x.com/user/status/${shortcode}`,
    youtube: `https://www.youtube.com/watch?v=${shortcode}`,
    reddit: `https://www.reddit.com/comments/${shortcode}`,
    pinterest: `https://www.pinterest.com/pin/${shortcode}/`,
    linkedin: `https://www.linkedin.com/feed/update/urn:li:activity:${shortcode}`,
    threads: `https://www.threads.net/@user/post/${shortcode}`,
    bluesky: `https://bsky.app/profile/user/post/${shortcode}`,
    github: shortcode,
    generic: shortcode,
  };
  return bases[platform] || shortcode;
}

// ============================================
// oEmbed / Public Endpoints (No Auth)
// ============================================

interface OEmbedResponse {
  title?: string;
  author_name?: string;
  author_url?: string;
  thumbnail_url?: string;
  html?: string;
  width?: number;
  height?: number;
  type?: string;
  version?: string;
}

export async function tryOEmbed(url: string): Promise<Partial<OEmbedResponse> | null> {
  const endpoints: Record<string, string> = {
    'instagram.com': 'https://graph.facebook.com/v18.0/instagram_oembed?url=',
    'tiktok.com': 'https://www.tiktok.com/oembed?url=',
    'x.com': 'https://publish.twitter.com/oembed?url=',
    'twitter.com': 'https://publish.twitter.com/oembed?url=',
    'youtube.com': 'https://www.youtube.com/oembed?url=',
    'youtu.be': 'https://www.youtube.com/oembed?url=',
    'reddit.com': 'https://www.reddit.com/oembed?url=',
    'pinterest.com': 'https://www.pinterest.com/oembed?url=',
    'vimeo.com': 'https://vimeo.com/api/oembed.json?url=',
    'soundcloud.com': 'https://soundcloud.com/oembed?url=',
  };

  try {
    const hostname = new URL(url).hostname.replace('www.', '');
    const baseUrl = endpoints[hostname];
    if (!baseUrl) return null;

    const response = await fetch(`${baseUrl}${encodeURIComponent(url)}`, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) return null;
    return await response.json() as OEmbedResponse;
  } catch {
    return null;
  }
}

// ============================================
// Meta Tag Scraping (Lightweight)
// ============================================

export interface MetaTags {
  title?: string;
  description?: string;
  image?: string;
  video?: string;
  author?: string;
  publishedTime?: string;
  tags?: string[];
  [key: string]: string | string[] | undefined;
}

function isPrivateIPv4(ip: string): boolean {
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [parseInt(m[1], 10), parseInt(m[2], 10)];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) ||           // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224                              // multicast / reserved
  );
}

function isPrivateIPv6(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (!v.includes(':')) return false;
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(v)) return true; // hex-form mapped v4: refuse
  return /^(fc|fd|fe[89ab]|ff)/.test(v); // unique-local, link-local, multicast
}

/** Hostname check before any fetch. WHATWG URL already turns "2130706433" into "127.0.0.1". */
export function isPrivateOrLoopback(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim().replace(/\.$/, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.lan') ||
    lower.endsWith('.home.arpa')
  ) {
    return true;
  }
  return isPrivateIPv4(lower) || isPrivateIPv6(lower);
}

/** Resolves the host and refuses if any address is private (catches DNS names pointing inside). */
async function resolvesToPrivate(hostname: string): Promise<boolean> {
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (/^[\d.]+$/.test(bare) || bare.includes(':')) return isPrivateOrLoopback(hostname);
  try {
    const { lookup } = await import('node:dns/promises');
    const addrs = await lookup(bare, { all: true });
    return addrs.some(a => isPrivateOrLoopback(a.address));
  } catch {
    return true; // unresolvable: nothing useful to fetch anyway
  }
}

const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 1_500_000;

/** fetch() that re-checks every redirect hop against private networks. */
async function safeFetch(url: string, init: RequestInit): Promise<Response | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrLoopback(parsed.hostname) || (await resolvesToPrivate(parsed.hostname))) return null;
    const res = await fetch(current, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return null;
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  return null;
}

async function readTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  reader.cancel().catch(() => {});
  const buf = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.length - off);
    buf.set(c.subarray(0, take), off);
    off += take;
    if (off >= buf.length) break;
  }
  return new TextDecoder().decode(buf);
}

export async function fetchMetaTags(url: string): Promise<MetaTags | null> {
  try {
    const response = await safeFetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CURIO/1.0; +https://curio-omega-tawny.vercel.app)',
        'Accept': 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!response || !response.ok) return null;
    const html = await readTextCapped(response, MAX_HTML_BYTES);

    const meta: MetaTags = {};
    const metaRegex = /<meta\s+(?:property|name)=["']([^"']+)["']\s+content=["']([^"']*)["']/gi;
    let match;
    while ((match = metaRegex.exec(html)) !== null) {
      const [, key, value] = match;
      if (key.startsWith('og:') || key.startsWith('twitter:') || key === 'description' || key === 'author') {
        (meta as Record<string, string | string[] | undefined>)[key] = value;
      }
    }

    const jsonLdRegex = /<script\s+type=["']application\/ld\+json["']>([\s\S]*?)<\/script>/gi;
    while ((match = jsonLdRegex.exec(html)) !== null) {
      try {
        const data = JSON.parse(match[1]);
        if (data['@type'] === 'VideoObject' || data['@type'] === 'SocialMediaPosting') {
          meta.title = meta.title || data.name;
          meta.description = meta.description || data.description;
          meta.image = meta.image || data.thumbnailUrl;
          meta.video = meta.video || data.contentUrl;
          meta.author = meta.author || data.author?.name;
          meta.publishedTime = meta.publishedTime || data.datePublished;
        }
      } catch {}
    }

    return {
      title: (meta['og:title'] || meta['twitter:title'] || meta.title) as string | undefined,
      description: (meta['og:description'] || meta['twitter:description'] || meta.description) as string | undefined,
      image: (meta['og:image'] || meta['twitter:image'] || meta.image) as string | undefined,
      video: (meta['og:video'] || meta['twitter:player:stream'] || meta.video) as string | undefined,
      author: (meta['og:site_name'] || meta.author) as string | undefined,
      publishedTime: (meta['article:published_time'] || meta.publishedTime) as string | undefined,
      tags: meta['og:tag'] ? (Array.isArray(meta['og:tag']) ? meta['og:tag'] : [meta['og:tag']]) : [],
    };
  } catch {
    return null;
  }
}

// ============================================
// Platform-Specific Enrichment
// ============================================

export interface EnrichedMetadata {
  title?: string;
  description?: string;
  thumbnailUrl?: string;
  mediaUrl?: string;
  authorUsername?: string;
  authorDisplayName?: string;
  publishedAt?: string;
  tags?: string[];
  entities?: ExtractedEntities;
  repoMeta?: {
    owner: string;
    repo: string;
    stars?: number;
    language?: string;
    license?: string;
    topics?: string[];
    homepage?: string;
    installCmd?: string;
    prompt?: string;
    quickStart?: string[];
  };
}

const GITHUB_RESERVED_PATHS = new Set([
  'settings', 'explore', 'notifications', 'marketplace', 'topics', 'search',
  'login', 'signup', 'orgs', 'features', 'pricing', 'about', 'sponsors', 'users',
]);

export function parseGitHubRepo(url: string): { owner: string; repo: string; isRoot: boolean } | null {
  try {
    const parsed = new URL(url);
    if (!isDomain(parsed.hostname.toLowerCase(), 'github.com')) return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    if (GITHUB_RESERVED_PATHS.has(owner.toLowerCase())) return null;
    const repo = parts[1].replace(/\.git$/i, '');
    if (!repo) return null;
    const isRoot = parts.length === 2 || (parts.length >= 3 && parts[2] === 'tree');
    return { owner, repo, isRoot };
  } catch {
    return null;
  }
}

const INSTALL_CMD_RE = /^(?:npx|npm|pnpm|yarn|bun|pip3?|uv|brew|git\s+clone|curl|docker|cargo|go\s+install|claude|agy|gh)\b/i;
const SHELL_LANG_RE = /^(?:bash|sh|shell|zsh|console|text|markdown|md|)$/i;
const PRIORITY_SECTION_RE = /(?:install|installation|quick\s*start|getting\s*started|setup|usage|how\s*to\s*use|prompt|skills?|commands?|run)/i;
const PROMPT_SECTION_RE = /(?:prompt|usage|invoke|slash|example)/i;

/**
 * Deterministically extracts install commands, quick-start shell steps, and skill/slash prompts
 * from raw README markdown so GitHub saves always have copyable commands even if the LLM omits them.
 */
export function extractReadmeQuickStart(rawMarkdown: string): {
  installCmd?: string;
  prompt?: string;
  quickStart: string[];
} {
  const text = rawMarkdown.replace(/\r\n/g, '\n');

  interface CodeBlock {
    heading: string;
    lang: string;
    lines: string[];
  }
  const blocks: CodeBlock[] = [];
  const lines = text.split('\n');
  let currentHeading = '';
  let inFence = false;
  let fenceLang = '';
  let fenceLines: string[] = [];

  for (const line of lines) {
    if (!inFence) {
      const h = line.match(/^#{1,4}\s+(.+)/);
      if (h) {
        currentHeading = h[1].trim();
        continue;
      }
      const open = line.match(/^```([^\s`]*)/);
      if (open) {
        inFence = true;
        fenceLang = open[1].trim();
        fenceLines = [];
      }
    } else {
      if (/^```\s*$/.test(line)) {
        blocks.push({ heading: currentHeading, lang: fenceLang, lines: fenceLines });
        inFence = false;
        fenceLang = '';
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
    }
  }

  // Sort blocks so priority sections (Install / Quick Start / Usage / Skill) come first
  const ordered = [
    ...blocks.filter(b => PRIORITY_SECTION_RE.test(b.heading)),
    ...blocks.filter(b => !PRIORITY_SECTION_RE.test(b.heading)),
  ];

  const commands: string[] = [];
  const seenCmds = new Set<string>();
  let installCmd: string | undefined;
  let prompt: string | undefined;

  for (const block of ordered) {
    if (!SHELL_LANG_RE.test(block.lang)) continue;
    for (const rawLine of block.lines) {
      const cleaned = rawLine.trim().replace(/^\$\s+/, '');
      if (!cleaned || cleaned.startsWith('#') || cleaned.startsWith('//')) continue;

      // Slash command / skill prompt (e.g. "/100x build me a ...")
      if (/^\/[a-z0-9_-]+(?:\s+.+)?$/i.test(cleaned) && !cleaned.startsWith('/dev/') && !cleaned.startsWith('/usr/') && !cleaned.startsWith('/tmp/')) {
        if (!prompt) prompt = cleaned;
        continue;
      }

      if (!installCmd && INSTALL_CMD_RE.test(cleaned)) {
        installCmd = cleaned;
      }
      if (!seenCmds.has(cleaned) && (INSTALL_CMD_RE.test(cleaned) || PRIORITY_SECTION_RE.test(block.heading))) {
        seenCmds.add(cleaned);
        commands.push(cleaned);
      }
    }
    if (!prompt && PROMPT_SECTION_RE.test(block.heading) && block.lines.length > 0 && block.lines.length <= 6) {
      const joined = block.lines.map(l => l.trim()).filter(Boolean).join('\n');
      if (joined && !INSTALL_CMD_RE.test(joined)) {
        prompt = joined;
      }
    }
  }

  // Fallback: scan inline backticked commands under priority headings if no fenced blocks matched
  if (commands.length === 0) {
    let heading = '';
    for (const line of lines) {
      const h = line.match(/^#{1,4}\s+(.+)/);
      if (h) { heading = h[1].trim(); continue; }
      if (!PRIORITY_SECTION_RE.test(heading)) continue;
      const m = line.match(/`([^`]+)`/);
      if (m) {
        const cmd = m[1].trim().replace(/^\$\s+/, '');
        if (!installCmd && INSTALL_CMD_RE.test(cmd)) installCmd = cmd;
        if (INSTALL_CMD_RE.test(cmd) && !seenCmds.has(cmd)) {
          seenCmds.add(cmd);
          commands.push(cmd);
        }
      }
    }
  }

  return {
    ...(installCmd ? { installCmd } : {}),
    ...(prompt ? { prompt } : {}),
    quickStart: commands.slice(0, 5),
  };
}

export function cleanReadme(markdown: string, maxChars = 3500): string {
  const cleaned = markdown
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length <= maxChars) return cleaned;

  // Keep the opening overview AND pull in install / quick-start / prompt / usage sections if further down
  const headLimit = Math.floor(maxChars * 0.55);
  const head = cleaned.slice(0, headLimit);
  const tail = cleaned.slice(headLimit);
  const interesting = tail.match(/(?:^|\n)#{1,3}\s+(?:install|installation|quick\s*start|getting\s*started|usage|prompt|skills?|commands?|examples?)[^\n]*\n[\s\S]{0,1600}/i);
  if (interesting) {
    return `${head.trim()}\n\n${interesting[0].trim()}`.slice(0, maxChars).trim();
  }
  return cleaned.slice(0, maxChars).trim();
}

async function fetchGitHubRepo(owner: string, repo: string): Promise<Partial<EnrichedMetadata> | null> {
  const headers: Record<string, string> = {
    'User-Agent': 'CURIO/1.0 (+https://curio-omega-tawny.vercel.app)',
  };
  if (process.env.GITHUB_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const [repoRes, readmeRes] = await Promise.allSettled([
    fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: { ...headers, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(5000),
    }),
    fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`, {
      headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
      signal: AbortSignal.timeout(6000),
    }),
  ]);

  interface GitHubRepoApi {
    full_name?: string;
    description?: string | null;
    stargazers_count?: number;
    language?: string | null;
    license?: { spdx_id?: string | null; name?: string | null } | null;
    topics?: string[];
    homepage?: string | null;
    owner?: { login?: string; avatar_url?: string };
  }

  let data: GitHubRepoApi | null = null;

  if (repoRes.status === 'fulfilled' && repoRes.value.ok) {
    data = await repoRes.value.json() as GitHubRepoApi;
  }

  let rawReadme = '';
  let readme = '';
  if (readmeRes.status === 'fulfilled' && readmeRes.value.ok) {
    rawReadme = await readmeRes.value.text();
    readme = cleanReadme(rawReadme);
  }

  if (!data && !readme) return null;

  const extracted = rawReadme ? extractReadmeQuickStart(rawReadme) : { quickStart: [] };
  const repoFull = data?.full_name || `${owner}/${repo}`;
  const descParts = [
    data?.description ? `Repo description: ${data.description}` : null,
    data?.language ? `Language: ${data.language}` : null,
    typeof data?.stargazers_count === 'number' ? `Stars: ${data.stargazers_count}` : null,
    readme ? `README:\n${readme}` : null,
  ].filter(Boolean);

  return {
    title: data?.description ? `${repoFull}: ${data.description}` : repoFull,
    description: descParts.join('\n\n'),
    thumbnailUrl: `https://opengraph.githubassets.com/1/${owner}/${repo}`,
    authorUsername: data?.owner?.login || owner,
    authorDisplayName: owner,
    tags: (data?.topics ?? []).slice(0, 6).map(t => t.toLowerCase()),
    repoMeta: {
      owner,
      repo,
      stars: data?.stargazers_count,
      language: data?.language ?? undefined,
      license: data?.license?.spdx_id && data.license.spdx_id !== 'NOASSERTION'
        ? data.license.spdx_id
        : (data?.license?.name ?? undefined),
      topics: (data?.topics ?? []).slice(0, 6),
      homepage: data?.homepage || undefined,
      ...(extracted.installCmd ? { installCmd: extracted.installCmd } : {}),
      ...(extracted.prompt ? { prompt: extracted.prompt } : {}),
      ...(extracted.quickStart.length > 0 ? { quickStart: extracted.quickStart } : {}),
    },
  };
}

export async function enrichUrl(url: string, platform: Platform): Promise<EnrichedMetadata> {
  const result: EnrichedMetadata = {};

  // For an issue / PR / file link, the repo's title and README are only context:
  // the page's own title and description (from oEmbed/meta below) should win.
  let deepLinkRepo: { title?: string; description?: string } | null = null;
  if (platform === 'github') {
    const parsed = parseGitHubRepo(url);
    if (parsed) {
      const gh = await fetchGitHubRepo(parsed.owner, parsed.repo);
      if (gh) {
        Object.assign(result, gh);
        if (!parsed.isRoot) {
          deepLinkRepo = { title: result.title, description: result.description };
          result.title = undefined;
          result.description = undefined;
        }
      }
    }
  }

  const oembed = await tryOEmbed(url);
  if (oembed) {
    result.title = result.title || oembed.title;
    result.authorDisplayName = result.authorDisplayName || oembed.author_name;
    result.thumbnailUrl = result.thumbnailUrl || oembed.thumbnail_url;
  }

  const meta = await fetchMetaTags(url);
  if (meta) {
    result.title = result.title || meta.title;
    result.description = result.description || meta.description;
    result.thumbnailUrl = result.thumbnailUrl || meta.image;
    result.mediaUrl = result.mediaUrl || meta.video;
    result.authorDisplayName = result.authorDisplayName || meta.author;
    result.publishedAt = result.publishedAt || meta.publishedTime;
    result.tags = result.tags?.length ? result.tags : meta.tags;
  }

  if (deepLinkRepo) {
    result.title = result.title || deepLinkRepo.title;
    result.description = result.description || deepLinkRepo.description;
  }

  switch (platform) {
    case 'instagram':
      break;
    case 'youtube':
      if (result.mediaUrl && !result.mediaUrl.includes('youtube.com')) {
        const videoId = extractShortcode(url, 'youtube');
        if (videoId) {
          result.mediaUrl = `https://www.youtube.com/embed/${videoId}`;
        }
      }
      break;
    case 'tiktok':
      break;
    case 'x':
      break;
  }

  return result;
}

// ============================================
// Entity Extraction Helpers (Regex-based fallbacks)
// ============================================

const RECIPE_KEYWORDS = ['recipe', 'ingredients', 'instructions', 'cook', 'bake', 'oven', 'minutes', 'cups', 'tbsp', 'tsp', 'grams', 'kg'];
const WORKOUT_KEYWORDS = ['workout', 'exercise', 'reps', 'sets', 'cardio', 'strength', 'hiit', 'yoga', 'pilates', 'run', 'km', 'miles'];
const PRODUCT_KEYWORDS = ['buy', 'price', '$', '€', '£', 'amazon', 'shop', 'store', 'discount', 'sale', 'coupon'];
const PLACE_KEYWORDS = ['restaurant', 'cafe', 'hotel', 'address', 'location', 'visit', 'travel', 'trip', 'city', 'street'];
const EVENT_KEYWORDS = ['event', 'conference', 'meetup', 'workshop', 'webinar', 'date', 'time', 'venue', 'ticket'];

export function quickEntityExtraction(text: string): ExtractedEntities {
  const lower = text.toLowerCase();
  const entities: ExtractedEntities = {};

  if (RECIPE_KEYWORDS.some(k => lower.includes(k))) {
    entities.recipe = {
      name: 'Detected recipe',
      ingredients: extractListItems(text, 'ingredient'),
      instructions: extractListItems(text, 'instruction'),
    };
  }

  if (WORKOUT_KEYWORDS.some(k => lower.includes(k))) {
    entities.workout = {
      name: 'Detected workout',
      type: lower.includes('hiit') ? 'HIIT' : lower.includes('yoga') ? 'Yoga' : 'General',
      duration: extractDuration(text),
    };
  }

  if (PRODUCT_KEYWORDS.some(k => lower.includes(k))) {
    entities.product = {
      name: 'Detected product',
      price: extractPrice(text),
    };
  }

  if (PLACE_KEYWORDS.some(k => lower.includes(k))) {
    entities.place = {
      name: 'Detected place',
    };
  }

  if (EVENT_KEYWORDS.some(k => lower.includes(k))) {
    entities.event = {
      name: 'Detected event',
    };
  }

  return entities;
}

function extractListItems(text: string, type: string): string[] {
  const lines = text.split('\n').filter(l => l.trim().length > 0);
  return lines
    .filter(l => l.toLowerCase().includes(type) || /^[\d\-\*•]\s/.test(l.trim()))
    .slice(0, 10)
    .map(l => l.replace(/^[\d\-\*•]\s*/, '').trim());
}

function extractDuration(text: string): string | undefined {
  const match = text.match(/(\d+)\s*(min|mins|minutes|hr|hrs|hours?)/i);
  return match ? `${match[1]} ${match[2]}` : undefined;
}

function extractPrice(text: string): string | undefined {
  const match = text.match(/[$€£]\s?(\d+(?:[.,]\d+)?)/);
  return match ? match[0] : undefined;
}

const PLATFORM_DOMAINS: Array<[Platform, string[]]> = [
  ['instagram', ['instagram.com', 'instagr.am']],
  ['tiktok', ['tiktok.com']],
  ['x', ['x.com', 'twitter.com']],
  ['youtube', ['youtube.com', 'youtu.be']],
  ['reddit', ['reddit.com', 'redd.it']],
  ['pinterest', ['pinterest.com', 'pin.it']],
  ['linkedin', ['linkedin.com']],
  ['threads', ['threads.net', 'threads.com']],
  ['bluesky', ['bsky.app']],
  ['github', ['github.com']],
];

/** True when `hostname` is `domain` or a subdomain of it (so "netflix.com" is not "x.com"). */
function isDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function detectPlatform(url: string): Platform {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    for (const [platform, domains] of PLATFORM_DOMAINS) {
      if (domains.some(domain => isDomain(hostname, domain))) return platform;
    }
    return 'generic';
  } catch {
    return 'generic';
  }
}

export function extractUsername(url: string, platform: Platform): string | null {
  try {
    const pathname = new URL(url).pathname;

    if (platform === 'instagram') {
      const match = pathname.match(/^\/@?([^/]+)/);
      if (!match) return null;
      const firstSegment = match[1];
      if (['reel', 'reels', 'p', 'tv', 'explore', 'direct', 'stories'].includes(firstSegment)) {
        if (firstSegment === 'stories') {
          const storiesMatch = pathname.match(/^\/stories\/([^/]+)/);
          return storiesMatch ? storiesMatch[1] : null;
        }
        return null;
      }
      return firstSegment;
    }

    if (platform === 'github') {
      const m = pathname.match(/^\/([^/]+)/);
      if (!m || GITHUB_RESERVED_PATHS.has(m[1].toLowerCase())) return null;
      return m[1];
    }

    const patterns: Record<Platform, RegExp> = {
      instagram: /^\/@?([^/]+)\//,
      tiktok: /^\/@?([^/]+)\//,
      x: /^\/@?([^/]+)\//,
      youtube: /^\/(?:@|c\/|user\/)?([^/]+)/,
      reddit: /^\/user\/([^/]+)/,
      pinterest: /^\/@?([^/]+)\//,
      linkedin: /^\/in\/([^/]+)/,
      threads: /^\/@?([^/]+)\//,
      bluesky: /^\/profile\/([^/]+)/,
      github: /^\/([^/]+)/,
      generic: /^\/?([^/]+)/,
    };
    const match = pathname.match(patterns[platform]);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}