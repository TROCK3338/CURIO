# CURIO — AI, Scoped RAG, Hybrid Search & MCP Roadmap

> Planned architecture for the next major upgrade to CURIO's intelligence, search, and terminal/agent integration.

---

## 1. Zomato / Siri-style AI Orb & Scoped Q&A (`ItemPage`)

Because CURIO already uses a clean 3-icon layout, per-item AI lives in a **single floating ✨ AI orb** in the bottom-right of `ItemPage` instead of adding another bottom bar:

- **At rest:** Subtle glowing orb in CURIO's violet–magenta accent. Zero visual clutter.
- **On tap:**
  - Full-screen **aurora edge-glow** ripples around all four screen borders (Siri / Zomato AI style).
  - Subtle haptic feedback (`navigator.vibrate` on Android) + spring pop animation.
  - Background post dims/scales slightly behind a frosted glass Q&A overlay scoped to **this exact save** (+ 2–3 semantically related saves so you can ask *"How does this compare to that other skill I saved?"*).
  - 1-tap starter chips tailored to the platform (e.g. *"How do I set this up?"*, *"What's the catch?"*, *"Key takeaways"*).
- **While thinking:** The edge-glow shimmers smoothly around the screen border until the answer streams/arrives.
- *(Later, the same orb can expand to global library Q&A from Home/Search.)*

---

## 2. Full-Content Storage & Chunked RAG

Today, CURIO fetches the page/README, sends a slice to Llama 3.1 8B, and discards the raw text. To power real Q&A:

1. **Persist raw source text:** Add a `content TEXT` column on `items` (full GitHub README, article body, or YouTube transcript).
2. **Chunked RAG (`item_chunks` table):**
   ```sql
   CREATE TABLE IF NOT EXISTS item_chunks (
     id TEXT PRIMARY KEY,
     item_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     chunk_index INTEGER NOT NULL,
     content TEXT NOT NULL,
     embedding BLOB NOT NULL
   );
   ```
   - Short saves (Reels, tweets) pass their full text directly into the prompt.
   - Long saves (READMEs, articles, transcripts) embed ~500-token overlapping chunks and retrieve the top 4–5 chunks for any question.
3. **Stronger Q&A model & tighter tags:**
   - Keep `@cf/meta/llama-3.1-8b-instruct-fp8-fast` for fast ingest/tagging, but tighten tagging to **2–4 specific tags** (eliminating generic tag spray).
   - Route RAG Q&A (`chat.ts` and per-item Ask) to a stronger reasoning model (e.g. `@cf/meta/llama-3.3-70b-instruct-fp8-fast` or Gemini Flash).

---

## 3. Hybrid Search & Embedding-Based Categorisation

- **Hybrid Search (`apps/api/lib/db.ts` + `SearchPage.tsx`):**
  - Combine exact/prefix keyword matches (title, tags, `@username`, repo name) with cosine vector similarity using Reciprocal Rank Fusion (RRF) instead of relying on vector distance alone.
  - Show instant local IndexedDB matches immediately while the server semantic query resolves.
  - Support multi-facet filtering across Board + Smart Collection + Platform + Tags.
- **Embedding-Based Topics (`apps/api/lib/clustering.ts`):**
  - Cluster *all* enriched saves by their stored 768-dim embeddings (instead of sending 60 lines to Llama), and have the LLM only name each cluster.
  - Persist real `item_ids` per cluster so **"Make it a board"** converts an entire topic accurately.
- **Auto-Board Suggestions:**
  - Compare each new save's embedding against existing Board centroids to auto-suggest (or auto-add for high-confidence private boards) right on ingest.

---

## 4. CURIO MCP Server (`packages/mcp`)

Turn CURIO into **long-term memory for coding & terminal agents** (`agy` CLI, OpenCode, Claude Code, Cursor) — e.g. *"Scan my CURIO saves for that Amazon open-weight model post and tell me if it's useful here."*

### Auth (Zero new Vercel functions needed)
- Reuse CURIO's existing personal save keys (`curio_...` in `apps/api/lib/apiKeys.ts`).
- Enable `{ allowSaveKey: true }` on `search.ts`, `items/[id].ts`, `boards.ts`, and `chat.ts` (currently only `ingest.ts` allows save keys).

### Client Config
```json
{
  "mcpServers": {
    "curio": {
      "command": "npx",
      "args": ["-y", "@curio/mcp"],
      "env": {
        "CURIO_URL": "https://curio-omega-tawny.vercel.app",
        "CURIO_API_KEY": "curio_..."
      }
    }
  }
}
```

### MCP Tools Exposed
| Tool | Purpose |
|---|---|
| `curio_search(query, platform?, board?, entity?)` | Hybrid keyword + semantic search across saves |
| `curio_get_item(id)` | Full summary, raw `content`/README, install commands, and exact prompts |
| `curio_save(url, note?, board?)` | Save a link right from the terminal |
| `curio_boards()` / `curio_board_items(boardId)` | List boards and browse saves on a board |
| `curio_ask(question, itemId?)` | RAG Q&A over the whole library or one specific save |
