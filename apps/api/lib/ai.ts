/**
 * AI Client (Cloudflare Workers AI)
 *
 * Talks to Cloudflare Workers AI's REST API (free daily allowance, no credit
 * card needed). Handles: embeddings, summarization, tagging,
 * entity extraction, chat and clustering.
 *
 * Required env vars:
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_API_TOKEN   (token with Workers AI read + edit permission)
 */

import type { SavedItem, ExtractedEntities, Platform } from './types';
import { PROMPTS } from './prompts.js';

// ============================================
// Configuration
// ============================================

const PRIMARY_TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const FALLBACK_TEXT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fp8-fast';
const EMBEDDING_MODEL = '@cf/baai/bge-base-en-v1.5';
const EMBEDDING_DIMENSIONS = 768; // must match the vector column size in the DB

const REQUEST_TIMEOUT_MS = 25_000;
/** The 70B model gets a short leash: if it's slow, the 8B fallback still fits the request budget. */
const PRIMARY_TIMEOUT_MS = 12_000;
/** Fast 8B helper calls (clues, short rewrites) shouldn't hold a request hostage. */
const FAST_TIMEOUT_MS = 10_000;
/** Skip the general-knowledge second pass if the first already used this much of the budget. */
const ASK_TIER2_BUDGET_MS = 12_000;

// Small models have short context windows, so keep prompts compact.
const MAX_EMBEDDING_CHARS = 2000;
const MAX_NOTE_CHARS = 4000;
const MAX_CHAT_CONTEXT_CHARS = 6000;

function getCredentials(): { accountId: string; apiToken: string } {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !apiToken) {
    throw new Error('Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN environment variable');
  }
  return { accountId, apiToken };
}

// ============================================
// Low-level Cloudflare REST helpers
// ============================================

interface CloudflareResponse<T> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

async function runModel<T>(model: string, body: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const { accountId, apiToken } = getCredentials();
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  let json: CloudflareResponse<T> | null = null;
  try {
    json = await response.json() as CloudflareResponse<T>;
  } catch {
    // fall through to the error below
  }

  if (!response.ok || !json || json.success === false || json.result === undefined) {
    const detail = json?.errors?.map(e => e.message).filter(Boolean).join('; ');
    throw new Error(`Cloudflare AI request failed (${response.status})${detail ? `: ${detail}` : ''}`);
  }

  return json.result;
}

async function generateText(
  userPrompt: string,
  options: { maxTokens?: number; temperature?: number } = {},
): Promise<string> {
  const payload = {
    messages: [
      { role: 'system', content: PROMPTS.SYSTEM },
      { role: 'user', content: userPrompt },
    ],
    max_tokens: options.maxTokens ?? 1024,
    temperature: options.temperature ?? 0.3,
  };

  let result: { response?: unknown };
  try {
    result = await runModel<{ response?: unknown }>(PRIMARY_TEXT_MODEL, payload, PRIMARY_TIMEOUT_MS);
  } catch (err) {
    console.warn('[AI] Primary 70B model failed, falling back to 8B:', err instanceof Error ? err.message : err);
    result = await runModel<{ response?: unknown }>(FALLBACK_TEXT_MODEL, payload);
  }

  const out = result.response;
  if (typeof out === 'string') return out;
  if (out == null) return '';
  return JSON.stringify(out); // some models return already-parsed JSON
}

/**
 * Fast System-1 text generation using Llama 3.1 8B directly (e.g. MemoRAG
 * global-memory clue generation) so retrieval stays low-latency while System 2
 * synthesis uses Llama 3.3 70B.
 */
export async function generateFastText(
  prompt: string,
  opts: { maxTokens?: number; temperature?: number } = {},
): Promise<string> {
  const payload = {
    messages: [
      { role: 'system', content: PROMPTS.SYSTEM },
      { role: 'user', content: prompt },
    ],
    max_tokens: opts.maxTokens ?? 256,
    temperature: opts.temperature ?? 0.2,
  };

  const result = await runModel<{ response?: unknown }>(FALLBACK_TEXT_MODEL, payload, FAST_TIMEOUT_MS);
  const out = result.response;
  if (typeof out === 'string') return out;
  if (out == null) return '';
  return JSON.stringify(out);
}

function extractJson(text: string, kind: 'object' | 'array'): unknown {
  const pattern = kind === 'object' ? /\{[\s\S]*\}/ : /\[[\s\S]*\]/;
  const match = text.match(pattern);
  return JSON.parse(match ? match[0] : text);
}

// ============================================
// Core AI Functions
// ============================================

export async function generateEmbedding(text: string): Promise<Float32Array> {
  try {
    const input = text.slice(0, MAX_EMBEDDING_CHARS);
    const result = await runModel<{ data?: number[][] }>(EMBEDDING_MODEL, { text: [input] });

    const vector = result.data?.[0];
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Unexpected embedding shape (expected ${EMBEDDING_DIMENSIONS} numbers, got ${Array.isArray(vector) ? vector.length : typeof vector})`,
      );
    }
    return new Float32Array(vector);
  } catch (error) {
    console.error('[AI] Embedding failed:', error);
    throw new Error('Failed to generate embedding');
  }
}

export interface ProcessedItem {
  title?: string;
  summary: string;
  tags: string[];
  entities: ExtractedEntities;
}

function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags = raw
    .filter((t): t is string => typeof t === 'string')
    .map(t => t.trim().toLowerCase())
    .filter(t => t.length > 0 && t.length <= 40);
  return [...new Set(tags)].slice(0, 8);
}

export async function processItem(
  url: string,
  platform: Platform,
  title: string | null,
  userNote: string | null,
  mediaContext?: string
): Promise<ProcessedItem> {
  const contextParts = [
    `Platform: ${platform}`,
    `URL: ${url}`,
    title ? `Title: ${title}` : null,
    userNote ? `User Note/Caption: ${userNote.slice(0, MAX_NOTE_CHARS)}` : null,
    mediaContext ? `Media Analysis: ${mediaContext.slice(0, MAX_NOTE_CHARS)}` : null,
  ].filter(Boolean);

  const prompt = PROMPTS.PROCESS_ITEM(contextParts.join('\n'));

  try {
    const response = await generateText(prompt, { maxTokens: 1024, temperature: 0.2 });
    const parsed = extractJson(response, 'object') as Record<string, unknown>;

    const entities =
      parsed.entities && typeof parsed.entities === 'object' && !Array.isArray(parsed.entities)
        ? (parsed.entities as ExtractedEntities)
        : {};

    const rawTitle = typeof parsed.title === 'string' ? parsed.title.replace(/\s+/g, ' ').trim() : '';
    const cleanTitle = rawTitle && rawTitle.length <= 120 ? rawTitle : undefined;

    return {
      ...(cleanTitle ? { title: cleanTitle } : {}),
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
      tags: cleanTags(parsed.tags),
      entities,
    };
  } catch (error) {
    console.error('[AI] Process item failed:', error);
    return {
      summary: userNote?.slice(0, 200) ?? 'Saved from ' + platform,
      tags: [platform, 'saved'],
      entities: {},
    };
  }
}

export interface ChatResult {
  answer: string;
  citations: Array<{
    itemId: string;
    itemTitle: string;
    itemUrl: string;
    relevanceScore: number;
    excerpt: string;
    /** The [n] number used in the answer text. */
    marker: number;
  }>;
}

export async function chatWithSaves(
  question: string,
  items: SavedItem[],
  maxContextItems = 10
): Promise<ChatResult> {
  const contextItems = items.slice(0, maxContextItems);

  let context = '';
  const usedItems: SavedItem[] = [];
  for (const [i, item] of contextItems.entries()) {
    const block = `
[${i + 1}] ${item.title || 'Untitled'} (${item.platform})
URL: ${item.url}
Summary: ${(item.summary || item.userNote || 'No summary').slice(0, 400)}
Tags: ${item.tags.join(', ')}
`;
    if (context.length + block.length > MAX_CHAT_CONTEXT_CHARS) break;
    context += (context ? '\n---\n' : '') + block;
    usedItems.push(item);
  }

  const prompt = PROMPTS.CHAT(context) + question;

  try {
    const answer = (await generateText(prompt, { maxTokens: 1024, temperature: 0.3 })).trim();
    const citations = citationsFromAnswer(answer, usedItems);
    return { answer, citations };
  } catch (error) {
    console.error('[AI] Chat failed:', error);
    return {
      answer: 'Sorry, I encountered an error while processing your question.',
      citations: [],
    };
  }
}

export const NOT_IN_SAVE_SENTINEL = '[NOT_IN_SAVE]';

/** Returns true when the Tier 1 RAG model signalled that the save/library lacks the answer. */
export function isNotInSaveResponse(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/^\[NOT_IN_SAVE\]/i.test(trimmed)) return true;
  return /(?:^|\s)\[NOT_IN_SAVE\](?:\s|$)/i.test(trimmed);
}

function formatPrimarySaveContext(item: SavedItem, extraContent?: string): string {
  const lines: string[] = [
    `Title: ${item.title || 'Untitled'}`,
    `Platform: ${item.platform}`,
    `URL: ${item.url}`,
  ];
  if (item.authorUsername || item.authorDisplayName) {
    lines.push(`Author: ${item.authorDisplayName || item.authorUsername}`);
  }
  if (item.summary) lines.push(`Summary: ${item.summary.slice(0, 1000)}`);
  if (item.userNote) lines.push(`User Note: ${item.userNote.slice(0, 1200)}`);
  if (item.tags.length > 0) lines.push(`Tags: ${item.tags.join(', ')}`);

  if (item.entities && Object.keys(item.entities).length > 0) {
    const entityJson = JSON.stringify(item.entities);
    if (entityJson.length > 2) {
      lines.push(`Extracted Details: ${entityJson.slice(0, 1500)}`);
    }
  }
  if (extraContent && extraContent.trim()) {
    lines.push(`Additional Content:\n${extraContent.trim().slice(0, 2500)}`);
  }
  return lines.join('\n');
}

/**
 * 2-tier per-item Q&A:
 *   Tier 1 (RAG): Answers strictly from this save + up to 3 related saves.
 *                 If not covered, model returns [NOT_IN_SAVE].
 *   Tier 2 (AI):  Falls back to general AI knowledge in the topic context of this save.
 */
export async function askAboutItem(
  question: string,
  item: SavedItem,
  relatedItems: SavedItem[],
  extraContent?: string,
): Promise<ChatResult & { source: 'rag' | 'ai' }> {
  const primaryBlock = formatPrimarySaveContext(item, extraContent);

  let relatedContext = '';
  const usedRelated: SavedItem[] = [];
  let remaining = Math.max(0, MAX_CHAT_CONTEXT_CHARS - primaryBlock.length);

  for (const [i, rel] of relatedItems.slice(0, 3).entries()) {
    const block = `[${i + 1}] ${rel.title || 'Untitled'} (${rel.platform})\nURL: ${rel.url}\nSummary: ${(rel.summary || rel.userNote || 'No summary').slice(0, 350)}\nTags: ${rel.tags.join(', ')}`;
    if (block.length > remaining) break;
    relatedContext += (relatedContext ? '\n---\n' : '') + block;
    remaining -= block.length;
    usedRelated.push(rel);
  }

  const ragPrompt = `You are CURIO's helpful assistant answering a question about one specific saved item.

PRIMARY SAVE:
${primaryBlock}
${relatedContext ? `\nRELATED SAVES IN USER'S LIBRARY:\n${relatedContext}\n` : ''}
RULES:
1. Answer concisely and directly using ONLY facts from the PRIMARY SAVE (and RELATED SAVES if relevant, citing them inline as [1], [2], etc.).
2. Do NOT use outside knowledge or guess missing details.
3. If the question cannot be answered from the PRIMARY SAVE or RELATED SAVES above, reply with ONLY this exact token and nothing else: ${NOT_IN_SAVE_SENTINEL}

Question: ${question}`;

  const startedAt = Date.now();
  try {
    const tier1 = (await generateText(ragPrompt, { maxTokens: 700, temperature: 0.2 })).trim();

    if (!isNotInSaveResponse(tier1)) {
      return {
        answer: tier1,
        citations: citationsFromAnswer(tier1, usedRelated),
        source: 'rag',
      };
    }

    if (Date.now() - startedAt > ASK_TIER2_BUDGET_MS) {
      return {
        answer: "That isn't covered in this save, and the AI is slow right now. Try asking again in a moment.",
        citations: [],
        source: 'ai',
      };
    }

    const aiPrompt = `You are CURIO's helpful AI assistant. The user is viewing this saved item and asked a question that isn't directly answered in the saved text:

Saved item: ${item.title || 'Untitled'} (${item.platform})
URL: ${item.url}
${item.summary ? `Summary: ${item.summary.slice(0, 400)}\n` : ''}
Answer the user's question clearly and concisely using general knowledge in the context of this save. Do not invent claims about other items in the user's library.

Question: ${question}`;

    const tier2 = (await generateText(aiPrompt, { maxTokens: 800, temperature: 0.4 })).trim();
    return {
      answer: tier2 || 'Sorry, I could not generate an answer right now.',
      citations: [],
      source: 'ai',
    };
  } catch (error) {
    console.error('[AI] askAboutItem failed:', error);
    return {
      answer: 'Sorry, I encountered an error while processing your question.',
      citations: [],
      source: 'ai',
    };
  }
}

/**
 * Maps the [n] markers the model wrote back to the numbered context items,
 * in the order they were first cited. Out-of-range numbers are ignored.
 */
export function citationsFromAnswer(answer: string, usedItems: SavedItem[]): ChatResult['citations'] {
  const seen = new Set<number>();
  const order: number[] = [];
  for (const match of answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const part of match[1].split(',')) {
      const n = Number(part.trim());
      if (n >= 1 && n <= usedItems.length && !seen.has(n)) {
        seen.add(n);
        order.push(n);
      }
    }
  }

  return order.map((n, i) => {
    const item = usedItems[n - 1];
    return {
      itemId: item.id,
      itemTitle: item.title || 'Untitled',
      itemUrl: item.url,
      relevanceScore: Math.max(0.1, 1 - i * 0.1),
      excerpt: (item.summary || item.userNote || '').slice(0, 300),
      marker: n,
    };
  });
}

export interface Cluster {
  id: string;
  label: string;
  description: string;
  tags: string[];
  itemIds: string[];
}

export async function generateClusters(items: SavedItem[]): Promise<Cluster[]> {
  if (items.length < 5) return [];

  // Keep the prompt small so it fits the model's context window.
  const sample = items.slice(0, 60);
  const knownIds = new Set(sample.map(item => item.id));
  const context = sample
    .map(item =>
      [
        item.id,
        (item.title || '').slice(0, 60),
        (item.summary || item.userNote || '').slice(0, 100),
        item.tags.slice(0, 5).join(','),
      ].join('|'),
    )
    .join('\n');

  const prompt = PROMPTS.CLUSTER(context);

  try {
    const response = await generateText(prompt, { maxTokens: 2048, temperature: 0.3 });
    const parsed = extractJson(response, 'array');
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
      .map((c, index) => ({
        id: typeof c.id === 'string' && c.id ? c.id : `cluster-${index + 1}`,
        label: typeof c.label === 'string' ? c.label : `Cluster ${index + 1}`,
        description: typeof c.description === 'string' ? c.description : '',
        tags: cleanTags(c.tags),
        itemIds: Array.isArray(c.itemIds)
          ? c.itemIds.filter((id): id is string => typeof id === 'string' && knownIds.has(id))
          : [],
      }))
      .filter(c => c.itemIds.length > 0);
  } catch (error) {
    console.error('[AI] Clustering failed:', error);
    return [];
  }
}

export async function countTokens(text: string): Promise<number> {
  // Rough estimate (~4 characters per token); Workers AI has no token-count endpoint.
  return Math.ceil(text.length / 4);
}
