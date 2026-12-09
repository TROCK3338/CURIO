/**
 * Turso (libSQL) Database Client
 * HTTP-based, works great in Vercel serverless functions
 *
 * Vector search uses Turso's built-in vector functions (vector32 /
 * vector_distance_cos) directly on the `items.embedding` BLOB column.
 * The old sqlite-vec `vec0` virtual table is not available on Turso, so it
 * is no longer used.
 */

import { createClient } from '@libsql/client';
import type { SavedItem } from './types';

// ============================================
// Client Setup
// ============================================

type LibSQLDatabase = ReturnType<typeof createClient>;

let db: LibSQLDatabase | null = null;

export function getDb(): LibSQLDatabase {
  if (!db) {
    const url = process.env.TURSO_DATABASE_URL;
    const authToken = process.env.TURSO_AUTH_TOKEN;

    if (!url || !authToken) {
      throw new Error('Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN');
    }

    db = createClient({ url, authToken });
  }
  return db;
}

// ============================================
// Schema Initialization
// ============================================

const SCHEMA_STATEMENTS: string[] = [
  // Personal save keys (iOS Shortcut "silent save"); only a SHA-256 hash is stored
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id)`,
  // Boards: named lists of saves (a save can be on several). Members are ready for sharing.
  `CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    emoji TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS board_members (
    board_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    last_read_at TEXT,
    PRIMARY KEY (board_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_members_user ON board_members(user_id)`,
  `CREATE TABLE IF NOT EXISTS board_items (
    board_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (board_id, item_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_items_item ON board_items(item_id)`,
  `CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'legacy',
    url TEXT NOT NULL,
    platform TEXT NOT NULL,
    title TEXT,
    user_note TEXT,
    summary TEXT,
    tags TEXT,
    entities TEXT,
    embedding BLOB,
    media_url TEXT,
    thumbnail_url TEXT,
    author_username TEXT,
    author_display_name TEXT,
    published_at TEXT,
    saved_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    enrichment_status TEXT NOT NULL DEFAULT 'pending',
    enrichment_error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_items_platform ON items(platform)`,
  `CREATE INDEX IF NOT EXISTS idx_items_saved_at ON items(saved_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_items_author ON items(author_username)`,
  `CREATE INDEX IF NOT EXISTS idx_items_enrichment ON items(enrichment_status)`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'legacy',
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS clusters (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'legacy',
    label TEXT NOT NULL,
    description TEXT NOT NULL,
    item_count INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    representative_items TEXT NOT NULL DEFAULT '[]',
    generated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'curio:read curio:write',
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    client_name TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    refresh_token_hash TEXT,
    scope TEXT NOT NULL DEFAULT 'curio:read curio:write',
    created_at TEXT NOT NULL,
    expires_at TEXT,
    refresh_expires_at TEXT,
    last_used_at TEXT,
    revoked_at TEXT
  )`,
];

async function ensureUserIdColumn(table: 'items' | 'clusters' | 'settings'): Promise<void> {
  const client = getDb();
  const info = await client.execute(`PRAGMA table_info(${table})`);
  const hasUserId = info.rows.some(r => String(r.name) === 'user_id');
  if (!hasUserId) {
    await client.execute(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT 'legacy'`);
  }
}

async function ensureItemsTableWithoutGlobalUrlUnique(): Promise<void> {
  const client = getDb();
  try {
    const master = await client.execute(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'`);
    const sql = String(master.rows[0]?.sql || '');
    let hasGlobalUrlUnique = /\burl\b[^,]*\bUNIQUE\b/i.test(sql) || /UNIQUE\s*\([^)]*\burl\b[^)]*\)/i.test(sql);

    if (!hasGlobalUrlUnique) {
      const idxList = await client.execute(`PRAGMA index_list(items)`);
      for (const idx of idxList.rows) {
        if (Number(idx.unique) !== 1) continue;
        const idxName = String(idx.name || '');
        if (!idxName) continue;
        const idxInfo = await client.execute(`PRAGMA index_info("${idxName.replace(/"/g, '""')}")`);
        const cols = idxInfo.rows.map(c => String(c.name));
        if (cols.length === 1 && cols[0] === 'url') {
          hasGlobalUrlUnique = true;
          break;
        }
      }
    }

    if (hasGlobalUrlUnique) {
      console.log('[DB] Migrating items table to remove global UNIQUE on url...');
      await client.batch([
        `DROP TABLE IF EXISTS items_v2`,
        `CREATE TABLE items_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'legacy',
          url TEXT NOT NULL,
          platform TEXT NOT NULL,
          title TEXT,
          user_note TEXT,
          summary TEXT,
          tags TEXT,
          entities TEXT,
          embedding BLOB,
          media_url TEXT,
          thumbnail_url TEXT,
          author_username TEXT,
          author_display_name TEXT,
          published_at TEXT,
          saved_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          enrichment_status TEXT NOT NULL DEFAULT 'pending',
          enrichment_error TEXT
        )`,
        `INSERT OR REPLACE INTO items_v2 SELECT 
          id, 
          COALESCE(user_id, 'legacy'), 
          url, platform, title, user_note, summary, tags, entities, 
          embedding, media_url, thumbnail_url, author_username, 
          author_display_name, published_at, saved_at, updated_at, 
          enrichment_status, enrichment_error 
        FROM items`,
        `DROP TABLE items`,
        `ALTER TABLE items_v2 RENAME TO items`,
        `CREATE INDEX IF NOT EXISTS idx_items_platform ON items(platform)`,
        `CREATE INDEX IF NOT EXISTS idx_items_saved_at ON items(saved_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_items_author ON items(author_username)`,
        `CREATE INDEX IF NOT EXISTS idx_items_enrichment ON items(enrichment_status)`,
        `CREATE INDEX IF NOT EXISTS idx_items_user_id ON items(user_id, saved_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_items_user_url ON items(user_id, url)`,
      ], 'write');
      console.log('[DB] Migration complete: items table now supports multi-user saves per url');
    }
  } catch (err) {
    console.warn('[DB] Migration check/execution warning:', err);
  }

  // Also drop any standalone unique indexes on items(url)
  try {
    const indexes = await client.execute(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'items'`);
    for (const row of indexes.rows) {
      const idxSql = String(row.sql || '');
      const idxName = String(row.name || '');
      if (idxSql && /UNIQUE/i.test(idxSql) && /url/i.test(idxSql) && !/user_id/i.test(idxSql)) {
        try {
          await client.execute(`DROP INDEX IF EXISTS "${idxName}"`);
        } catch (e) {
          console.warn(`[DB] Could not drop index ${idxName}:`, e);
        }
      }
    }
  } catch (err) {
    console.warn('[DB] Index cleanup warning:', err);
  }
}

// Run the setup once per warm function instance instead of on every request.
let schemaPromise: Promise<void> | null = null;

export function initializeSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const client = getDb();
      await client.batch(SCHEMA_STATEMENTS, 'write');
      await ensureUserIdColumn('items');
      await ensureUserIdColumn('clusters');
      await ensureUserIdColumn('settings');
      await ensureItemsTableWithoutGlobalUrlUnique();
      const itemColumns = await client.execute(`PRAGMA table_info(items)`);
      if (!itemColumns.rows.some(r => String(r.name) === 'enrichment_attempts')) {
        await client.execute(`ALTER TABLE items ADD COLUMN enrichment_attempts INTEGER NOT NULL DEFAULT 0`);
      }
      // "Done" saves: hidden from the library but still searchable (NULL = active)
      if (!itemColumns.rows.some(r => String(r.name) === 'done_at')) {
        await client.execute(`ALTER TABLE items ADD COLUMN done_at TEXT`);
      }
      // "Recently deleted": kept for TRASH_RETENTION_DAYS, then purged by the daily cron
      if (!itemColumns.rows.some(r => String(r.name) === 'deleted_at')) {
        await client.execute(`ALTER TABLE items ADD COLUMN deleted_at TEXT`);
      }
      // "Triaged": saves reviewed in the weekly 1-week triage ("Keep")
      if (!itemColumns.rows.some(r => String(r.name) === 'triaged_at')) {
        await client.execute(`ALTER TABLE items ADD COLUMN triaged_at TEXT`);
      }
      // One-off data migrations run once, not as a full-table scan on every cold start
      await client.execute(
        `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
      );
      const applied = new Set(
        (await client.execute(`SELECT name FROM schema_migrations`)).rows.map(r => String(r.name)),
      );
      const runOnce = async (name: string, sql: string) => {
        if (applied.has(name)) return;
        await client.execute(sql);
        await client.execute({
          sql: `INSERT OR IGNORE INTO schema_migrations (name, applied_at) VALUES (?, ?)`,
          args: [name, new Date().toISOString()],
        });
      };
      // Backfill older GitHub saves that were saved as 'generic' before 'github' existed
      await runOnce(
        '2026-12-github-platform-backfill',
        `UPDATE items SET platform = 'github'
         WHERE platform = 'generic'
           AND (LOWER(url) LIKE 'https://github.com/%/%' OR LOWER(url) LIKE 'http://github.com/%/%'
                OR LOWER(url) LIKE 'https://www.github.com/%/%' OR LOWER(url) LIKE 'http://www.github.com/%/%')`,
      );
      // Save keys gain a kind: 'save' (iPhone Shortcut, save-only) or 'mcp' (AI apps, can read).
      const apiKeyColumns = await client.execute(`PRAGMA table_info(api_keys)`);
      if (!apiKeyColumns.rows.some(r => String(r.name) === 'kind')) {
        await client.execute(`ALTER TABLE api_keys ADD COLUMN kind TEXT NOT NULL DEFAULT 'save'`);
      }
      // Keys made by the old "Generate & Copy Key Config" button were AI-app keys
      await runOnce('2026-12-api-keys-mcp-kind', `UPDATE api_keys SET kind = 'mcp' WHERE label = 'MCP CLI'`);
      // "Done" now means "clear to the Bin": move saves marked done before that change
      // into Recently deleted with a fresh retention window (a no-op once migrated)
      await client.execute({
        sql: `UPDATE items SET deleted_at = ?, done_at = NULL WHERE done_at IS NOT NULL AND deleted_at IS NULL`,
        args: [new Date().toISOString()],
      });
      const oauthTokenColumns = await client.execute(`PRAGMA table_info(oauth_tokens)`);
      if (!oauthTokenColumns.rows.some(r => String(r.name) === 'refresh_token_hash')) {
        await client.execute(`ALTER TABLE oauth_tokens ADD COLUMN refresh_token_hash TEXT`);
      }
      if (!oauthTokenColumns.rows.some(r => String(r.name) === 'expires_at')) {
        await client.execute(`ALTER TABLE oauth_tokens ADD COLUMN expires_at TEXT`);
      }
      if (!oauthTokenColumns.rows.some(r => String(r.name) === 'refresh_expires_at')) {
        await client.execute(`ALTER TABLE oauth_tokens ADD COLUMN refresh_expires_at TEXT`);
      }
      await client.batch([
        `CREATE INDEX IF NOT EXISTS idx_items_user_id ON items(user_id, saved_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_clusters_user_id ON clusters(user_id, generated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_items_user_url ON items(user_id, url)`,
      ], 'write');
    })().catch(error => {
      schemaPromise = null; // allow a retry on the next request
      throw error;
    });
  }
  return schemaPromise;
}

// ============================================
// CRUD Operations
// ============================================

function embeddingToBlob(embedding: number[] | null): Buffer | null {
  return embedding ? Buffer.from(new Float32Array(embedding).buffer) : null;
}

/** Every column except the embedding BLOB (~3 KB per row) for list/search queries. */
const ITEM_COLUMNS = `id, user_id, url, platform, title, user_note, summary, tags, entities,
  media_url, thumbnail_url, author_username, author_display_name, published_at,
  saved_at, updated_at, enrichment_status, enrichment_error, done_at, deleted_at`;

export type StoredItem = SavedItem & { enrichmentAttempts?: number };

export async function upsertItem(item: StoredItem): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  const userId = item.userId || 'legacy';

  await db.execute({
    sql: `
      INSERT INTO items (
        id, user_id, url, platform, title, user_note, summary, tags, entities,
        embedding, media_url, thumbnail_url, author_username,
        author_display_name, published_at, saved_at, updated_at,
        enrichment_status, enrichment_error, enrichment_attempts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        platform = excluded.platform,
        title = excluded.title,
        user_note = excluded.user_note,
        summary = excluded.summary,
        tags = excluded.tags,
        entities = excluded.entities,
        embedding = excluded.embedding,
        media_url = excluded.media_url,
        thumbnail_url = excluded.thumbnail_url,
        author_username = excluded.author_username,
        author_display_name = excluded.author_display_name,
        published_at = excluded.published_at,
        updated_at = excluded.updated_at,
        enrichment_status = excluded.enrichment_status,
        enrichment_error = excluded.enrichment_error,
        enrichment_attempts = excluded.enrichment_attempts
      WHERE items.user_id = excluded.user_id
    `,
    args: [
      item.id,
      userId,
      item.url,
      item.platform,
      item.title,
      item.userNote,
      item.summary,
      JSON.stringify(item.tags),
      JSON.stringify(item.entities),
      embeddingToBlob(item.embedding),
      item.mediaUrl,
      item.thumbnailUrl,
      item.authorUsername,
      item.authorDisplayName,
      item.publishedAt,
      item.savedAt,
      now,
      item.enrichmentStatus,
      item.enrichmentError,
      item.enrichmentAttempts ?? 0,
    ],
  });
}

export async function getItem(id: string, userId: string): Promise<StoredItem | null> {
  const db = getDb();
  const result = await db.execute({
    sql: `SELECT *, COALESCE(enrichment_attempts, 0) AS attempts FROM items WHERE id = ? AND user_id = ?`,
    args: [id, userId],
  });
  if (result.rows.length === 0) return null;
  const row = result.rows[0] as Record<string, unknown>;
  return { ...rowToItem(row), enrichmentAttempts: Number(row.attempts ?? 0) };
}

/** Days a deleted save stays in Recently deleted before it's erased for good. */
export const TRASH_RETENTION_DAYS = 7;

/** Moves a save to Recently deleted (hidden everywhere, restorable for TRASH_RETENTION_DAYS). */
export async function trashItem(id: string, userId: string): Promise<boolean> {
  const result = await getDb().execute({
    sql: `UPDATE items SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    args: [new Date().toISOString(), id, userId],
  });
  return (result.rowsAffected ?? 0) > 0;
}

export async function restoreItem(id: string, userId: string): Promise<boolean> {
  const result = await getDb().execute({
    sql: `UPDATE items SET deleted_at = NULL WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL`,
    args: [id, userId],
  });
  return (result.rowsAffected ?? 0) > 0;
}

/** Erases saves deleted more than TRASH_RETENTION_DAYS ago (all users). Returns how many. */
export async function purgeDeletedItems(): Promise<number> {
  const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 86400_000).toISOString();
  const result = await getDb().execute({
    sql: `DELETE FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?`,
    args: [cutoff],
  });
  await getDb().execute(`DELETE FROM board_items WHERE item_id NOT IN (SELECT id FROM items)`);
  return result.rowsAffected ?? 0;
}

/** Erases a save immediately ("Delete now"). */
export async function deleteItem(id: string, userId: string): Promise<boolean> {
  const db = getDb();
  const result = await db.execute({
    sql: `DELETE FROM items WHERE id = ? AND user_id = ?`,
    args: [id, userId],
  });
  if ((result.rowsAffected ?? 0) > 0) {
    await db.execute({ sql: `DELETE FROM board_items WHERE item_id = ?`, args: [id] });
  }
  return (result.rowsAffected ?? 0) > 0;
}

/** Marks a save done (hidden from the library, still searchable) or moves it back. */
export async function setItemDone(id: string, userId: string, done: boolean): Promise<boolean> {
  const result = await getDb().execute({
    sql: `UPDATE items SET done_at = ? WHERE id = ? AND user_id = ?`,
    args: [done ? new Date().toISOString() : null, id, userId],
  });
  return (result.rowsAffected ?? 0) > 0;
}

export interface UserEditableFields {
  title?: string | null;
  userNote?: string | null;
  tags?: string[];
}

/** Applies user edits; pass a fresh embedding to keep semantic search in sync. */
export async function updateItemFields(
  id: string,
  userId: string,
  fields: UserEditableFields,
  embedding?: number[] | null,
): Promise<void> {
  const sets: string[] = [];
  const args: (string | null | Buffer)[] = [];

  if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
  if (fields.userNote !== undefined) { sets.push('user_note = ?'); args.push(fields.userNote); }
  if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
  if (embedding) { sets.push('embedding = ?'); args.push(embeddingToBlob(embedding)); }
  if (sets.length === 0) return;

  sets.push('updated_at = ?');
  args.push(new Date().toISOString());

  await getDb().execute({
    sql: `UPDATE items SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`,
    args: [...args, id, userId],
  });
}

/** Marks a save as reviewed in the 1-week triage so it won't be nudged again. */
export async function markItemTriaged(id: string, userId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await getDb().execute({
    sql: `UPDATE items SET triaged_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    args: [now, now, id, userId],
  });
  return (result.rowsAffected ?? 0) > 0;
}

/** Pending items for a specific user (used by the client-driven import pump). */
export async function getUserItemsToEnrich(userId: string, limit = 3): Promise<StoredItem[]> {
  const result = await getDb().execute({
    sql: `SELECT ${ITEM_COLUMNS}, COALESCE(enrichment_attempts, 0) AS attempts
          FROM items
          WHERE user_id = ? AND enrichment_status = 'pending' AND deleted_at IS NULL AND COALESCE(enrichment_attempts, 0) < 3
          ORDER BY saved_at DESC
          LIMIT ?`,
    args: [userId, limit],
  });
  return result.rows.map(row => ({
    ...rowToItem(row as Record<string, unknown>),
    enrichmentAttempts: Number((row as Record<string, unknown>).attempts ?? 0),
  }));
}

export async function countPendingEnrichment(userId: string): Promise<number> {
  const result = await getDb().execute({
    sql: `SELECT COUNT(*) AS n FROM items
          WHERE user_id = ? AND enrichment_status = 'pending' AND deleted_at IS NULL AND COALESCE(enrichment_attempts, 0) < 3`,
    args: [userId],
  });
  return Number(result.rows[0]?.n ?? 0);
}

/** Items still waiting for AI enrichment, oldest first, skipping ones touched in the last few minutes. */
export async function getItemsToRetry(limit = 10): Promise<StoredItem[]> {
  const staleBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const result = await getDb().execute({
    sql: `SELECT ${ITEM_COLUMNS}, COALESCE(enrichment_attempts, 0) AS attempts
          FROM items
          WHERE enrichment_status = 'pending' AND deleted_at IS NULL AND updated_at < ?
          ORDER BY updated_at ASC
          LIMIT ?`,
    args: [staleBefore, limit],
  });
  return result.rows.map(row => ({
    ...rowToItem(row as Record<string, unknown>),
    enrichmentAttempts: Number((row as Record<string, unknown>).attempts ?? 0),
  }));
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null || value === '') return fallback;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

export function rowToItem(row: Record<string, unknown>): SavedItem {
  return {
    id: String(row.id),
    userId: row.user_id ? String(row.user_id) : undefined,
    url: String(row.url),
    platform: row.platform as SavedItem['platform'],
    title: row.title as string | null,
    userNote: row.user_note as string | null,
    summary: row.summary as string | null,
    tags: parseJson<string[]>(row.tags, []),
    entities: parseJson(row.entities, {}),
    embedding: row.embedding ? Array.from(new Float32Array(row.embedding as ArrayBuffer)) : null,
    mediaUrl: row.media_url as string | null,
    thumbnailUrl: row.thumbnail_url as string | null,
    authorUsername: row.author_username as string | null,
    authorDisplayName: row.author_display_name as string | null,
    publishedAt: row.published_at as string | null,
    savedAt: String(row.saved_at),
    updatedAt: String(row.updated_at),
    enrichmentStatus: row.enrichment_status as SavedItem['enrichmentStatus'],
    enrichmentError: row.enrichment_error as string | null,
    doneAt: (row.done_at as string | null | undefined) ?? null,
    deletedAt: (row.deleted_at as string | null | undefined) ?? null,
  };
}

// ============================================
// Search Operations
// ============================================

/** Entity kinds the AI extracts; also the "smart collections" the app shows. */
export const ENTITY_TYPES = ['recipe', 'place', 'product', 'event', 'workout', 'repo'] as const;
export type EntityType = typeof ENTITY_TYPES[number];

export interface SearchFilters {
  userId?: string;
  platform?: string;
  tags?: string[];
  dateFrom?: string;
  dateTo?: string;
  enrichmentStatus?: string;
  entity?: EntityType;
  excludeId?: string;
  /** active = not done, done = only done, all (default) = both; deleted = Recently deleted only */
  status?: 'active' | 'done' | 'all' | 'deleted';
  /** Only saves on this board */
  boardId?: string;
  /** Unsorted saves older than 7 days that haven't been triaged yet */
  triage?: boolean;
}

const ENTITY_TAG_FALLBACKS: Record<Exclude<EntityType, 'repo'>, string[]> = {
  recipe: ['recipe', 'cooking'],
  workout: ['workout', 'fitness'],
  place: ['place', 'restaurant', 'hotel'],
  product: ['product', 'shopping'],
  event: ['event'],
};

/** Shared SQL predicate for a smart collection (deterministic for GitHub repos + tag fallback for others). */
function entityCondition(type: EntityType): string {
  if (type === 'repo') {
    return `(json_type(entities, '$.repo') = 'object' OR platform = 'github' OR LOWER(url) LIKE 'https://github.com/%/%' OR LOWER(url) LIKE 'http://github.com/%/%' OR LOWER(url) LIKE 'https://www.github.com/%/%' OR LOWER(url) LIKE 'http://www.github.com/%/%')`;
  }
  const tags = ENTITY_TAG_FALLBACKS[type].map(t => `'${t}'`).join(', ');
  return `(json_type(entities, '$.${type}') = 'object' OR (json_valid(items.tags) AND EXISTS (SELECT 1 FROM json_each(items.tags) WHERE json_each.value IN (${tags}))))`;
}

function buildFilterConditions(filters: SearchFilters): { conditions: string[]; args: (string | number)[] } {
  const conditions: string[] = [];
  const args: (string | number)[] = [];

  if (filters.userId) {
    conditions.push(`user_id = ?`);
    args.push(filters.userId);
  }

  if (filters.platform) {
    conditions.push(`platform = ?`);
    args.push(filters.platform);
  }

  if (filters.tags && filters.tags.length > 0) {
    // Exact tag match inside the JSON array (LIKE '%ai%' would also match "email", "rain", ...)
    const tagConditions = filters.tags
      .map(() => `EXISTS (SELECT 1 FROM json_each(items.tags) WHERE json_each.value = ?)`)
      .join(' OR ');
    conditions.push(`(${tagConditions})`);
    filters.tags.forEach(tag => args.push(tag.toLowerCase()));
  }

  if (filters.dateFrom) {
    conditions.push(`saved_at >= ?`);
    args.push(filters.dateFrom);
  }

  if (filters.dateTo) {
    conditions.push(`saved_at <= ?`);
    args.push(filters.dateTo);
  }

  if (filters.enrichmentStatus) {
    conditions.push(`enrichment_status = ?`);
    args.push(filters.enrichmentStatus);
  }

  if (filters.entity && (ENTITY_TYPES as readonly string[]).includes(filters.entity)) {
    // Safe to inline: whitelisted above
    conditions.push(entityCondition(filters.entity));
  }

  // Deleted saves only ever show up in the Recently deleted list
  conditions.push(filters.status === 'deleted' ? `deleted_at IS NOT NULL` : `deleted_at IS NULL`);
  if (filters.status === 'active') conditions.push(`done_at IS NULL`);
  if (filters.status === 'done') conditions.push(`done_at IS NOT NULL`);

  if (filters.boardId) {
    conditions.push(`EXISTS (SELECT 1 FROM board_items bi WHERE bi.item_id = items.id AND bi.board_id = ?)`);
    args.push(filters.boardId);
  }

  if (filters.triage) {
    const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
    conditions.push(`triaged_at IS NULL`);
    conditions.push(`saved_at <= ?`);
    args.push(weekAgo);
    conditions.push(`NOT EXISTS (SELECT 1 FROM board_items bi WHERE bi.item_id = items.id)`);
  }

  if (filters.excludeId) {
    conditions.push(`id != ?`);
    args.push(filters.excludeId);
  }

  return { conditions, args };
}

export async function searchItems(
  query: string,
  filters: SearchFilters = {},
  limit = 20,
  offset = 0
): Promise<{ items: SavedItem[]; total: number }> {
  const db = getDb();

  const { conditions, args } = buildFilterConditions(filters);

  if (query.trim()) {
    conditions.unshift(`(
      title LIKE ? OR
      user_note LIKE ? OR
      summary LIKE ? OR
      tags LIKE ? OR
      author_username LIKE ? OR
      author_display_name LIKE ?
    )`);
    const likeQuery = `%${query.trim()}%`;
    args.unshift(likeQuery, likeQuery, likeQuery, likeQuery, likeQuery, likeQuery);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [countResult, itemsResult] = await Promise.all([
    db.execute({ sql: `SELECT COUNT(*) as total FROM items ${whereClause}`, args }),
    db.execute({
      sql: `SELECT ${ITEM_COLUMNS} FROM items ${whereClause} ORDER BY saved_at DESC LIMIT ? OFFSET ?`,
      args: [...args, limit, offset],
    }),
  ]);

  return {
    items: itemsResult.rows.map(row => rowToItem(row as Record<string, unknown>)),
    total: Number(countResult.rows[0]?.total ?? 0),
  };
}

/**
 * Cosine distance above which a save is considered unrelated to the query.
 * bge-base embeddings put clearly unrelated text above ~0.5 distance and
 * related text well below that. Override with SEMANTIC_MAX_DISTANCE.
 */
const SEMANTIC_MAX_DISTANCE = Number(process.env.SEMANTIC_MAX_DISTANCE) || 0.5;

/**
 * Meaning-based search: ranks saved items by cosine distance between the
 * query embedding and each item's stored embedding (brute force, which is
 * perfectly fast for a personal library). Only items within
 * SEMANTIC_MAX_DISTANCE are returned. Falls back to keyword search if vector
 * search is unavailable or finds nothing.
 */
export async function semanticSearch(
  queryEmbedding: Float32Array,
  filters: SearchFilters = {},
  limit = 20,
  offset = 0,
  fallbackQuery = ''
): Promise<{ items: SavedItem[]; total: number }> {
  const db = getDb();

  const { conditions, args } = buildFilterConditions(filters);
  conditions.unshift('embedding IS NOT NULL');
  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  // vector32() takes a JSON array of numbers and builds the vector for us.
  const queryVector = `[${Array.from(queryEmbedding).join(',')}]`;
  const ranked = `
    SELECT ${ITEM_COLUMNS}, vector_distance_cos(embedding, vector32(?)) AS distance
    FROM items
    ${whereClause}
  `;

  try {
    const [result, countResult] = await Promise.all([
      db.execute({
        sql: `SELECT * FROM (${ranked}) WHERE distance <= ? ORDER BY distance ASC LIMIT ? OFFSET ?`,
        args: [queryVector, ...args, SEMANTIC_MAX_DISTANCE, limit, offset],
      }),
      db.execute({
        sql: `SELECT COUNT(*) AS total FROM (${ranked}) WHERE distance <= ?`,
        args: [queryVector, ...args, SEMANTIC_MAX_DISTANCE],
      }),
    ]);

    const items = result.rows.map(row => rowToItem(row as Record<string, unknown>));
    if (items.length === 0 && offset === 0 && fallbackQuery.trim()) {
      return searchItems(fallbackQuery, filters, limit, offset);
    }

    return { items, total: Number(countResult.rows[0]?.total ?? 0) };
  } catch (e) {
    console.warn('[DB] Vector search failed, falling back to keyword:', e);
    return searchItems(fallbackQuery, filters, limit, offset);
  }
}

/** The stored embedding of one of the user's items (for "related saves"). */
export async function getItemEmbedding(id: string, userId: string): Promise<Float32Array | null> {
  const result = await getDb().execute({
    sql: `SELECT embedding FROM items WHERE id = ? AND user_id = ? AND embedding IS NOT NULL`,
    args: [id, userId],
  });
  const blob = result.rows[0]?.embedding as ArrayBuffer | undefined;
  return blob ? new Float32Array(blob) : null;
}

export interface LibraryFacets {
  /** Active (not done) saves; every other count below also skips done saves */
  total: number;
  done: number;
  /** Saves in Recently deleted */
  deleted: number;
  /** Unsorted saves older than 7 days waiting for weekly triage */
  triage: number;
  platforms: Record<string, number>;
  entities: Record<EntityType, number>;
  tags: Array<{ tag: string; count: number }>;
}

/** Counts that drive the Collections screen and search suggestions. */
export async function getLibraryFacets(userId: string): Promise<LibraryFacets> {
  const db = getDb();
  const entityCounts = ENTITY_TYPES.map(
    t => `SUM(CASE WHEN ${entityCondition(t)} THEN 1 ELSE 0 END) AS ${t}`,
  ).join(', ');

  const active = `done_at IS NULL AND deleted_at IS NULL`;
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
  const [totals, platforms, tags, done, deleted, triage] = await Promise.all([
    db.execute({ sql: `SELECT COUNT(*) AS total, ${entityCounts} FROM items WHERE user_id = ? AND ${active}`, args: [userId] }),
    db.execute({ sql: `SELECT platform, COUNT(*) AS n FROM items WHERE user_id = ? AND ${active} GROUP BY platform ORDER BY n DESC`, args: [userId] }),
    db.execute({
      sql: `SELECT j.value AS tag, COUNT(*) AS n
            FROM items, json_each(items.tags) AS j
            WHERE items.user_id = ? AND items.done_at IS NULL AND items.deleted_at IS NULL AND json_valid(items.tags)
            GROUP BY j.value ORDER BY n DESC LIMIT 40`,
      args: [userId],
    }),
    db.execute({ sql: `SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND done_at IS NOT NULL AND deleted_at IS NULL`, args: [userId] }),
    db.execute({ sql: `SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND deleted_at IS NOT NULL`, args: [userId] }),
    db.execute({
      sql: `SELECT COUNT(*) AS n FROM items
            WHERE user_id = ? AND ${active} AND triaged_at IS NULL AND saved_at <= ?
              AND NOT EXISTS (SELECT 1 FROM board_items bi WHERE bi.item_id = items.id)`,
      args: [userId, weekAgo],
    }),
  ]);

  const row = (totals.rows[0] ?? {}) as Record<string, unknown>;
  return {
    total: Number(row.total ?? 0),
    done: Number(done.rows[0]?.n ?? 0),
    deleted: Number(deleted.rows[0]?.n ?? 0),
    triage: Number(triage.rows[0]?.n ?? 0),
    platforms: Object.fromEntries(platforms.rows.map(r => [String(r.platform), Number(r.n)])),
    entities: Object.fromEntries(ENTITY_TYPES.map(t => [t, Number(row[t] ?? 0)])) as Record<EntityType, number>,
    tags: tags.rows.map(r => ({ tag: String(r.tag), count: Number(r.n) })),
  };
}

/** Updates scraped media fields only (used when a thumbnail link has expired). */
export async function updateItemMedia(
  id: string,
  userId: string,
  media: { thumbnailUrl: string | null; mediaUrl: string | null },
): Promise<void> {
  await getDb().execute({
    sql: `UPDATE items SET thumbnail_url = COALESCE(?, thumbnail_url), media_url = COALESCE(?, media_url)
          WHERE id = ? AND user_id = ?`,
    args: [media.thumbnailUrl, media.mediaUrl, id, userId],
  });
}

/** Recently saved, fully enriched items for clustering (no embeddings needed). */
export async function getItemsForClustering(userId: string, limit = 1000): Promise<SavedItem[]> {
  const result = await getDb().execute({
    sql: `SELECT ${ITEM_COLUMNS} FROM items
          WHERE user_id = ? AND enrichment_status = 'enriched' AND done_at IS NULL AND deleted_at IS NULL
          ORDER BY saved_at DESC LIMIT ?`,
    args: [userId, limit],
  });
  return result.rows.map(row => rowToItem(row as Record<string, unknown>));
}

// ============================================
// Clustering / Analytics
// ============================================

export interface ClusterRow {
  id: string;
  user_id?: string;
  label: string;
  description: string;
  item_count: number;
  tags: string;
  representative_items: string;
  generated_at: string;
}

/** Replaces the user's clusters with a freshly generated set. */
export async function saveClusters(clusters: ClusterRow[], userId: string): Promise<void> {
  const db = getDb();
  await db.batch([
    { sql: `DELETE FROM clusters WHERE user_id = ?`, args: [userId] },
    ...clusters.map(c => ({
      sql: `
        INSERT OR REPLACE INTO clusters (id, user_id, label, description, item_count, tags, representative_items, generated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        `${userId}:${c.id}`,
        userId,
        c.label,
        c.description,
        c.item_count,
        c.tags,
        c.representative_items,
        c.generated_at,
      ],
    })),
  ], 'write');
}

export async function getLatestClusters(userId: string): Promise<ClusterRow[]> {
  const result = await getDb().execute({
    sql: `SELECT * FROM clusters WHERE user_id = ? ORDER BY generated_at DESC, item_count DESC LIMIT 20`,
    args: [userId],
  });
  return result.rows as unknown as ClusterRow[];
}
