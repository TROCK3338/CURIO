export type DemoPlatform = 'instagram' | 'youtube' | 'x' | 'github' | 'generic';

export interface DemoItem {
  id: string;
  title: string;
  summary: string;
  platform: DemoPlatform;
  url: string;
  authorUsername: string;
  tags: string[];
  daysAgo: number;
  category: string;
  accent: string;
}

export const DEMO_THREE_DAY_THRESHOLD_DAYS = 3;

export const DEMO_LIBRARY_ITEMS: DemoItem[] = [
  {
    id: 'demo-1',
    title: 'Zero-downtime Docker deploys with Caddy & healthchecks',
    summary: '30-second Reel walking through rolling container swaps on a single VPS using Docker Compose labels and Caddy reverse proxy.',
    platform: 'instagram',
    url: 'https://www.instagram.com/reel/demo-docker-caddy/',
    authorUsername: 'devops.bits',
    tags: ['docker', 'devops', 'self-hosting', 'caddy'],
    daysAgo: 4,
    category: 'Tech Hack',
    accent: 'from-violet-500/25 via-fuchsia-500/10 to-transparent',
  },
  {
    id: 'demo-2',
    title: '15-minute crispy chili garlic ramen',
    summary: 'Pantry-only weeknight noodle recipe using toasted sesame oil, gochugaru flakes, soft-boiled eggs, and scallion whites.',
    platform: 'instagram',
    url: 'https://www.instagram.com/reel/demo-chili-ramen/',
    authorUsername: 'wokwithme',
    tags: ['recipe', 'ramen', 'quick-meal'],
    daysAgo: 5,
    category: 'Recipe',
    accent: 'from-amber-500/25 via-orange-500/10 to-transparent',
  },
  {
    id: 'demo-3',
    title: 'Local-first sync engines explained in 60 seconds',
    summary: 'YouTube Short comparing CRDTs, IndexedDB, and optimistic mutations for instant-feel web apps that still work offline.',
    platform: 'youtube',
    url: 'https://www.youtube.com/shorts/demo-local-first',
    authorUsername: 'syntaxsnacks',
    tags: ['local-first', 'indexeddb', 'pwa', 'architecture'],
    daysAgo: 1,
    category: 'DevTalk',
    accent: 'from-rose-500/25 via-red-500/10 to-transparent',
  },
  {
    id: 'demo-4',
    title: 'CSS anchor positioning without a single line of JS',
    summary: 'Native popover + anchor-name pattern for tooltips and context menus that automatically flip near viewport edges.',
    platform: 'x',
    url: 'https://x.com/csswizard/status/1800000001',
    authorUsername: 'csswizard',
    tags: ['css', 'frontend', 'ui', 'popover'],
    daysAgo: 3,
    category: 'UI Pattern',
    accent: 'from-sky-500/25 via-cyan-500/10 to-transparent',
  },
  {
    id: 'demo-5',
    title: 'Hybrid BM25 + vector search with Reciprocal Rank Fusion',
    summary: 'Open-source TypeScript reference showing how RRF merges exact keyword hits with semantic embeddings in under 40 lines.',
    platform: 'github',
    url: 'https://github.com/example/rrf-hybrid-search',
    authorUsername: 'searchcraft',
    tags: ['ai', 'rag', 'search', 'typescript'],
    daysAgo: 2,
    category: 'AI & RAG',
    accent: 'from-emerald-500/25 via-teal-500/10 to-transparent',
  },
  {
    id: 'demo-6',
    title: 'Hidden rooftop espresso bar in Indiranagar',
    summary: 'Saved Reel for weekend coffee & coworking: quiet patio, fast Wi-Fi, pour-over single origins, and power outlets at every table.',
    platform: 'instagram',
    url: 'https://www.instagram.com/reel/demo-espresso-spot/',
    authorUsername: 'blr.cafes',
    tags: ['coffee', 'place', 'bengaluru', 'coworking'],
    daysAgo: 6,
    category: 'Place',
    accent: 'from-yellow-500/25 via-amber-500/10 to-transparent',
  },
  {
    id: 'demo-7',
    title: 'iOS Shortcut: Share sheet to API in under 1 second',
    summary: 'How to pass URLs from Instagram and Safari directly to a webhook without leaving the app or opening a browser tab.',
    platform: 'youtube',
    url: 'https://www.youtube.com/shorts/demo-ios-shortcut',
    authorUsername: 'appleautomations',
    tags: ['ios', 'shortcut', 'automation', 'productivity'],
    daysAgo: 2,
    category: 'Workflow',
    accent: 'from-indigo-500/25 via-purple-500/10 to-transparent',
  },
  {
    id: 'demo-8',
    title: 'Why 3-day triage beats infinite bookmark folders',
    summary: 'Short breakdown on reviewing unorganized saves every 72 hours so your library stays actionable instead of becoming a graveyard.',
    platform: 'generic',
    url: 'https://example.com/articles/3-day-triage',
    authorUsername: 'curio.notes',
    tags: ['productivity', 'triage', 'second-brain'],
    daysAgo: 4,
    category: 'Essay',
    accent: 'from-pink-500/25 via-purple-500/10 to-transparent',
  },
];

export interface DemoFilterOptions {
  threeDayClearOnly?: boolean;
  platform?: DemoPlatform | 'all';
}

export function isThreeDayClearCandidate(item: Pick<DemoItem, 'daysAgo'>): boolean {
  return item.daysAgo >= DEMO_THREE_DAY_THRESHOLD_DAYS;
}

export function countThreeDayTriageItems(items: DemoItem[]): number {
  return items.filter(isThreeDayClearCandidate).length;
}

export function filterDemoItems(
  items: DemoItem[],
  query: string,
  options: DemoFilterOptions = {},
): DemoItem[] {
  const { threeDayClearOnly = false, platform = 'all' } = options;
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return items.filter(item => {
    if (threeDayClearOnly && !isThreeDayClearCandidate(item)) {
      return false;
    }
    if (platform !== 'all' && item.platform !== platform) {
      return false;
    }
    if (terms.length === 0) {
      return true;
    }

    const haystack = [
      item.title,
      item.summary,
      item.platform,
      item.authorUsername,
      item.category,
      ...item.tags,
    ]
      .join(' ')
      .toLowerCase();

    return terms.every(term => haystack.includes(term));
  });
}
