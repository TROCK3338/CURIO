import { getDb, type AuthContext } from './db';
import type { Env } from './env';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'search_saves',
    description:
      'Search the user’s CURIO library by meaning or keywords. Returns matching saves with IDs, titles, summaries, tags, and URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for (topic, tool name, recipe, keyword, etc.)' },
        platform: {
          type: 'string',
          description: 'Optional platform filter: instagram, github, youtube, tiktok, x, reddit, linkedin, generic',
        },
        board: { type: 'string', description: 'Optional board name to scope the search' },
        entity: {
          type: 'string',
          description: 'Optional collection type: repo, recipe, place, event, workout, product',
        },
        limit: { type: 'number', description: 'Max results (1-20, default 8)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_save',
    description:
      'Get full details for a single CURIO save by ID, including its summary, full note/caption, tags, extracted entities (installCmd, prompt, recipe ingredients), and boards.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The CURIO item ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_boards',
    description: 'List all CURIO boards owned by or shared with the user, including item counts.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_board_saves',
    description: 'List saves inside a specific CURIO board by boardId or boardName.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: 'Board ID' },
        boardName: { type: 'string', description: 'Board name (case-insensitive)' },
        limit: { type: 'number', description: 'Max items to return (default 20)' },
      },
    },
  },
  {
    name: 'save_link',
    description: 'Save a new URL into the user’s CURIO library with AI summary, tags, and auto-board filing.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http/https URL to save' },
        note: { type: 'string', description: 'Optional note or context about why this was saved' },
      },
      required: ['url'],
    },
  },
];

async function generateQueryEmbedding(text: string, env: Env): Promise<number[] | null> {
  const input = text.slice(0, 2000);
  if (env.AI) {
    try {
      const res = await env.AI.run('@cf/baai/bge-base-en-v1.5', { text: [input] });
      const vec = res?.data?.[0];
      if (Array.isArray(vec) && vec.length > 0) return vec;
    } catch {
      /* fall through to REST API fallback */
    }
  }
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) return null;
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/baai/bge-base-en-v1.5`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: [input] }),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: { data?: number[][] } };
    return data.result?.data?.[0] ?? null;
  } catch {
    return null;
  }
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    url: String(r.url),
    platform: String(r.platform),
    title: r.title ? String(r.title) : null,
    summary: r.summary ? String(r.summary) : null,
    userNote: r.user_note ? String(r.user_note) : null,
    tags: parseJson<string[]>(r.tags, []),
    entities: parseJson<Record<string, unknown>>(r.entities, {}),
    author: r.author_username ? `@${r.author_username}` : r.author_display_name ? String(r.author_display_name) : null,
    savedAt: String(r.saved_at),
  };
}

export async function callMcpTool(
  name: string,
  args: Record<string, unknown>,
  auth: AuthContext,
  bearerToken: string,
  env: Env,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const db = getDb(env);
  const userId = auth.userId;

  try {
    if (name === 'search_saves') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return { content: [{ type: 'text', text: 'query is required' }], isError: true };
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 8));
      const platform = typeof args.platform === 'string' ? args.platform.trim().toLowerCase() : undefined;
      const boardName = typeof args.board === 'string' ? args.board.trim() : undefined;
      const entity = typeof args.entity === 'string' ? args.entity.trim().toLowerCase() : undefined;

      const conditions = [`user_id = ?`, `deleted_at IS NULL`];
      const baseArgs: Array<string | number> = [userId];

      if (platform) {
        conditions.push(`platform = ?`);
        baseArgs.push(platform);
      }
      if (entity && ['repo', 'recipe', 'place', 'event', 'workout', 'product'].includes(entity)) {
        conditions.push(`json_extract(entities, '$.${entity}') IS NOT NULL`);
      }
      if (boardName) {
        conditions.push(
          `EXISTS (SELECT 1 FROM board_items bi JOIN boards b ON b.id = bi.board_id JOIN board_members m ON m.board_id = b.id AND m.user_id = ? WHERE bi.item_id = items.id AND LOWER(b.name) = LOWER(?))`,
        );
        baseArgs.push(userId, boardName);
      }

      // Escape LIKE wildcards so "%" or "_" in a query match literally
      const likePattern = `%${query.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`;
      const keywordSql = `SELECT id, url, platform, title, user_note, summary, tags, entities, author_username, author_display_name, saved_at
                          FROM items
                          WHERE ${conditions.join(' AND ')}
                            AND (LOWER(COALESCE(title,'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(summary,'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(user_note,'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(tags,'')) LIKE ? ESCAPE '\\')
                          ORDER BY saved_at DESC
                          LIMIT ?`;
      const [keywordRes, vec] = await Promise.all([
        db.execute({
          sql: keywordSql,
          args: [...baseArgs, likePattern, likePattern, likePattern, likePattern, limit],
        }),
        generateQueryEmbedding(query, env),
      ]);

      const keywordItems = keywordRes.rows.map(r => formatRow(r as Record<string, unknown>));
      let vectorItems: Array<ReturnType<typeof formatRow>> = [];

      if (vec) {
        try {
          const vecStr = `[${vec.join(',')}]`;
          const vecRes = await db.execute({
            sql: `SELECT id, url, platform, title, user_note, summary, tags, entities, author_username, author_display_name, saved_at,
                         vector_distance_cos(embedding, vector32(?)) AS dist
                  FROM items
                  WHERE ${conditions.join(' AND ')} AND embedding IS NOT NULL
                  ORDER BY dist ASC
                  LIMIT ?`,
            args: [vecStr, ...baseArgs, limit],
          });
          vectorItems = vecRes.rows.map(r => formatRow(r as Record<string, unknown>));
        } catch {
          /* vector_distance_cos unavailable in local SQLite fallback */
        }
      }

      // True hybrid blend: items matching both keyword and vector first, then interleaved
      const vectorIds = new Set(vectorItems.map(i => i.id));
      const blended: Array<ReturnType<typeof formatRow>> = [];
      const seen = new Set<string>();

      for (const item of keywordItems) {
        if (vectorIds.has(item.id) && !seen.has(item.id)) {
          seen.add(item.id);
          blended.push(item);
        }
      }

      const maxLen = Math.max(keywordItems.length, vectorItems.length);
      for (let i = 0; i < maxLen && blended.length < limit; i++) {
        const kw = keywordItems[i];
        if (kw && !seen.has(kw.id)) {
          seen.add(kw.id);
          blended.push(kw);
        }
        const vc = vectorItems[i];
        if (vc && !seen.has(vc.id) && blended.length < limit) {
          seen.add(vc.id);
          blended.push(vc);
        }
      }

      const items = blended.slice(0, limit);
      return { content: [{ type: 'text', text: JSON.stringify({ count: items.length, items }, null, 2) }] };
    }

    if (name === 'get_save') {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) return { content: [{ type: 'text', text: 'id is required' }], isError: true };

      const res = await db.execute({
        sql: `SELECT id, url, platform, title, user_note, summary, tags, entities, author_username, author_display_name, saved_at
              FROM items WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        args: [id, userId],
      });
      if (res.rows.length === 0) {
        return { content: [{ type: 'text', text: 'Save not found' }], isError: true };
      }

      const boardsRes = await db.execute({
        sql: `SELECT b.id, b.name, b.emoji
              FROM board_items bi
              JOIN boards b ON b.id = bi.board_id
              JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
              WHERE bi.item_id = ?`,
        args: [userId, id],
      });

      const item = {
        ...formatRow(res.rows[0] as Record<string, unknown>),
        boards: boardsRes.rows.map(b => ({ id: String(b.id), name: String(b.name), emoji: b.emoji ? String(b.emoji) : null })),
      };
      return { content: [{ type: 'text', text: JSON.stringify(item, null, 2) }] };
    }

    if (name === 'list_boards') {
      const res = await db.execute({
        sql: `SELECT b.id, b.name, b.emoji, COUNT(i.id) AS item_count
              FROM boards b
              JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
              LEFT JOIN board_items bi ON bi.board_id = b.id
              LEFT JOIN items i ON i.id = bi.item_id AND i.deleted_at IS NULL
              GROUP BY b.id
              ORDER BY b.updated_at DESC`,
        args: [userId],
      });
      const boards = res.rows.map(r => ({
        id: String(r.id),
        name: String(r.name),
        emoji: r.emoji ? String(r.emoji) : null,
        itemCount: Number(r.item_count ?? 0),
      }));
      return { content: [{ type: 'text', text: JSON.stringify({ boards }, null, 2) }] };
    }

    if (name === 'get_board_saves') {
      const boardId = typeof args.boardId === 'string' ? args.boardId.trim() : undefined;
      const boardName = typeof args.boardName === 'string' ? args.boardName.trim() : undefined;
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
      if (!boardId && !boardName) {
        return { content: [{ type: 'text', text: 'Provide boardId or boardName' }], isError: true };
      }

      const boardFilter = boardId ? `b.id = ?` : `LOWER(b.name) = LOWER(?)`;
      const res = await db.execute({
        sql: `SELECT i.id, i.url, i.platform, i.title, i.user_note, i.summary, i.tags, i.entities, i.author_username, i.author_display_name, i.saved_at
              FROM board_items bi
              JOIN boards b ON b.id = bi.board_id
              JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
              JOIN items i ON i.id = bi.item_id AND i.deleted_at IS NULL
              WHERE ${boardFilter}
              ORDER BY bi.added_at DESC
              LIMIT ?`,
        args: [userId, (boardId ?? boardName)!, limit],
      });
      const items = res.rows.map(r => formatRow(r as Record<string, unknown>));
      return { content: [{ type: 'text', text: JSON.stringify({ count: items.length, items }, null, 2) }] };
    }

    if (name === 'save_link') {
      if (!auth.scopes.has('curio:write')) {
        return {
          content: [{ type: 'text', text: 'This connection is read-only. Reconnect CURIO with write access to save links.' }],
          isError: true,
        };
      }
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      const note = typeof args.note === 'string' ? args.note.trim() : undefined;
      if (!/^https?:\/\//i.test(url)) {
        return { content: [{ type: 'text', text: 'A valid http(s) URL is required' }], isError: true };
      }
      const appBase = (env.CURIO_APP_URL || 'https://curio-omega-tawny.vercel.app').replace(/\/$/, '');
      const ingestRes = await fetch(`${appBase}/api/ingest`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url, ...(note ? { userNote: note } : {}) }),
      });
      const data = await ingestRes.json().catch(() => ({ error: 'Failed to save link' }));
      if (!ingestRes.ok) {
        return { content: [{ type: 'text', text: JSON.stringify(data) }], isError: true };
      }
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }

    return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  } catch (err) {
    console.error('[MCP] tool error', name, err);
    return {
      content: [{ type: 'text', text: 'CURIO hit an error running this tool. Please try again.' }],
      isError: true,
    };
  }
}
