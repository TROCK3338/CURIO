# CURIO handoff: make every feature real, end to end

Written 2026-12-10 for whichever agent picks this up next. Read this whole file first.

## 0. Where things stand

- **Branch:** `fix/mcp-security` (pushed, **not merged**). `main` = production (`https://curio-omega-tawny.vercel.app`). Pushing `main` deploys to production.
- **Shipping rule (owner's):** feature branch → push → test the Vercel preview in the owner's Chrome → owner explicitly approves the merge to `main`. Never merge or deploy without that yes.
- **Commits already on the branch:**
  - `5ee41b2` MCP/OAuth security: the Deny/Allow XSS + open redirect fix, a consent screen showing the signed-in account and the destination host, 1h tokens with 60-day rotating refresh, scope enforcement, single-use codes, save-only iPhone keys vs `mcp` AI-app keys, and end-to-end OAuth tests.
  - `4e86730` Review follow-ups: offline retries, Ask AI stale answer, emoji/summary text bugs, SW reload timing, GitHub deep-link titles, SSRF hardening, AI timeouts + `maxDuration` 60, board-suggestion cap, import tolerance/CSV/ZIP fixes.
- **Tests:** `npm test` runs apps/api (82) + apps/mcp (15); all pass. `npm run build` passes.
- **Owner's product rules:**
  - Mobile-first, but a REAL desktop layout on laptops (not a phone column).
  - Dark-first.
  - Minimal UI copy: buttons + one short line.
  - Pinterest look (masonry, text tabs, icon-only floating nav): "Pinterest rebuilt for the AI era". Nothing may be fluff.
- **Privacy:** `your_instagram_activity/` is the owner's personal export (git-ignored). Never send its contents anywhere.

### Blockers only the owner can clear

1. **Preview builds can't sign in.** Clerk + Cloudflare env vars are Production-only in Vercel. Tick "Preview" on `VITE_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, then redeploy. Until then, browser testing of a branch is impossible.
2. **Owner must sign in to CURIO in Chrome** for live checks. Agents must never enter credentials.
3. **The Cloudflare MCP worker's `TURSO_DATABASE_URL` secret is wrong.** Its `/health` returns a Turso 404, so the connector has never worked in production. Agents were blocked from reading Vercel/Turso secrets. Preferred fix: make the worker unnecessary (workstream B), so this blocker disappears.

## 1. What the owner asked for (the goals)

1. **Search must work** (main selling point): typing "workout" must show *every* workout save; tags must sort things properly.
2. **MCP connector, dead simple:** a user tells Claude / Gemini / ChatGPT one line and gets data. Examples:
   - "How many saves do I have in CURIO?"
   - "Give me my shaadi board" (the board may be called `Shaadi 💍`, `Shadi`, `Wedding`)
   - "Find that pasta reel"
   - "Save this link to CURIO"
   - "Where did I send that reel?"
3. **The per-post AI button ("Dynamic Island" pill)** must work properly on the **desktop website**, not just phones.
4. **"Where did I send it?"** The owner sends posts to friends or his other Instagram page in DMs and forgets where. He wants to find them.
5. **Apple Intelligence / Siri:** make CURIO queryable from Siri as far as a PWA allows.
6. **Every feature written anywhere** (README, onboarding, Settings, UI copy) must truly work end to end, or the claim must be removed. Produce a **feature status table** (`docs/FEATURES.md`).
7. **Professional app polish** and **solid security**, all **tested** (unit + browser at phone 390px and laptop 1440px widths).

## 2. Workstreams (can run in parallel; each OWNS its files)

Shared files have ONE owner. Other workstreams send that owner the exact additions they need.

### A. Search overhaul — owner of `apps/api/lib/db.ts` (search parts), `apps/api/search.ts`, `apps/api/lib/search.ts` (new), `apps/web/src/pages/SearchPage.tsx`, `apps/web/src/hooks/useItems.ts`

**Why:** confirmed root causes, verified by reading code.

1. **Keyword matches are dropped.** `semanticSearch` (`db.ts` ~line 754) returns ONLY vector hits within cosine distance 0.5. Keyword search runs only when vector hits = 0, so posts literally containing "workout" disappear when a few vector hits exist.
2. **Saves with no embedding are never searched** (`embedding IS NOT NULL`). That covers pending, failed and most Instagram imports.
3. **No query instruction prefix.** bge-base-en-v1.5 wants `"Represent this sentence for searching relevant passages: "` on short queries (`ai.ts generateEmbedding`).
4. **Search page caps at 40 results** with no paging, but prints the full server total. Any server error silently shows a tiny local Dexie subset labelled offline. An embedding failure 500s instead of falling back.
5. **Smart collection "Workouts"** = entity OR exact tags `workout`/`fitness` only (`ENTITY_TAG_FALLBACKS`). It misses gym/exercise/yoga/abs/home-workout and plurals.
6. **The MCP worker has its own different search** (`apps/mcp/src/tools.ts`), so results diverge.

**Do:**
- **One shared `hybridSearch(userId, q, filters, limit, offset)`:**
  - Keyword candidates: tokenized, every token must match across title/summary/user_note/tags/author/caption, with plural/prefix handling. Use FTS5 if libSQL/Turso supports it (check), else LIKE.
  - Vector candidates: prefixed query embedding.
  - Fuse with Reciprocal Rank Fusion. Always keep keyword hits (even without embeddings). Keep a relevance floor for vector-only hits. Count the total from the fused set.
- **Embedding failure:** fall back to keyword.
- **SearchPage:** infinite scroll (copy HomePage's sentinel), masonry results via `SaveGrid`, autofocus on desktop, "Couldn't search · Retry" instead of the fake offline results.
- **Broaden collections:** tag LIKE patterns + synonyms + entity.
- **Backfill:** give EVERY item an embedding, even from minimal text (title/url/author/note/tags), so nothing is unsearchable. Hook it into the existing retry cron (`apps/api/cron.ts`).
- **Embed richer text in `enrich.ts`:** title + summary + tags + note + author + caption + entities.
- **Tests:** a "workout" query returns keyword-only items, embedding-less items, plural/case variants; paging is stable; collection broadening works.

### B. MCP on the app's own origin + new tools — owner of `apps/api/mcp.ts` + `api/mcp.ts` (new), `apps/api/lib/mcpTools.ts` (new), `vercel.json`, `apps/web/src/components/McpConnectSheet.tsx`, `apps/web/src/pages/OAuthAuthorizePage.tsx`, `apps/api/keys.ts`, `apps/api/lib/oauth.ts`, `apps/mcp/*`

**Why:** the worker needs a secret nobody can set, and it duplicates search. Hosting on Vercel gives ONE URL (`https://curio-omega-tawny.vercel.app/mcp`), no extra secret, and the same search as the app. Deploy = the normal merge.

**Do:**
- **New function `api/mcp.ts`.** `api/` has 11 functions; Vercel Hobby likely caps at 12, so this is the LAST slot. Put the Siri "ask" route in this function too (see E).
- **Port** token/register/auth logic from `apps/mcp/src/oauth.ts` + `db.ts` (Node crypto). Keep every security rule from commit `5ee41b2` and its tests (`apps/mcp/tests/oauthFlow.test.ts`).
- **`vercel.json` rewrites, placed BEFORE the SPA catch-all:**
  - `/mcp` → `/api/mcp`
  - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` → `/api/mcp?route=pr`
  - `/.well-known/oauth-authorization-server` → `/api/mcp?route=as`
  - `/oauth/register` → `/api/mcp?route=register`
  - `/oauth/token` → `/api/mcp?route=token`
- **`authorization_endpoint`** = the existing SPA consent page `/oauth/authorize`. It must validate `response_type=code` + `code_challenge_method=S256` and bounce unauthenticated users through Clerk and back. It already validates client/redirect via `/api/keys?action=oauth-client`.
- **CORS** `*` on these routes (bearer auth, no cookies).
- **Research before coding:** whether Claude/ChatGPT now use Client ID Metadata Documents (client_id = https URL) instead of DCR, per the MCP 2025-11-25 spec. Support both if needed, with SSRF-safe metadata fetch.
- **Tools** (all read-only ones annotated `readOnlyHint`; return `structuredContent` + text; include an app deep link `https://…/item/<id>` per save):
  - `search_saves` (uses A's `hybridSearch`)
  - `get_save`
  - `library_stats` (total saves, per platform, per collection, boards, last 7/30 days) → answers "how many saves"
  - `list_boards`
  - `get_board`: fuzzy name match. Normalize case, strip emoji/punctuation, collapse repeated letters so shaadi≈shadi, prefix/contains/edit-distance. If no confident match, return candidates so the AI can pick.
  - `recent_saves`
  - `save_link` (needs `curio:write`)
  - `where_sent` (from workstream D data)
  - Add server `instructions` on initialize.
- **Connect sheet:** one URL + per-client one-liners, minimal copy.
  - Claude: Settings → Connectors → Add custom connector → paste URL.
  - Claude Code: `claude mcp add --transport http curio <url>`
  - ChatGPT: developer mode connector.
  - Gemini: the consumer app likely has no custom MCP; give the Gemini CLI `gemini mcp add …` (verify the syntax).
  - Cursor deeplink, VS Code.
  - Show a live status dot (ping `/mcp`), not steps that can't work.
- **Retire `apps/mcp`** (delete, or leave a README saying deprecated), and remove it from root `npm test` if deleted.
- **Tests:** port the OAuth flow tests to the Vercel handler. Fuzzy board tests ("shadi" → "Shaadi 💍"). Stats test.

### C. Desktop AI panel + item page — owner of `apps/web/src/components/AskItemOrb.tsx`, `apps/web/src/pages/ItemPage.tsx`, `apps/api/chat.ts`

**Why (from the audit):** on desktop the item page is two columns, but the AI pill sits on the left image column. Opening it pops a phone-style panel at the top-centre with a full-screen dim over the details the user is asking about. Other problems:
- Focus isn't moved into the panel.
- Answers aren't streamed.
- The thread is lost when you tap a citation or leave.
- On phones the pill scrolls away with the hero.
- `border-white/12` isn't a real Tailwind class.

**Do:**
- At `lg`, render a **docked "Ask AI" card at the top of the right column** (sticky, input row that expands in place, no backdrop). Keep the island on phones.
- Autofocus on open, restore focus on close, Esc closes, shortcut (Cmd+J or `a`).
- Persist turns in sessionStorage per item.
- Stream the answer (SSE from `chat.ts`; keep the JSON fallback).
- Phones: a glass toolbar (Back / Ask / More) that fades in once the hero scrolls away, plus a top scrim.
- "More like this" as masonry.
- Use `border-white/10`.
- Remove the explanatory line (minimal copy).

### D. "Where did I send it?" + Instagram captions — owner of `apps/web/src/utils/importParsers.ts`, `apps/api/import.ts`, `apps/api/lib/extractor.ts`, `apps/api/lib/enrich.ts`, new table `item_shares` (ask A's db.ts owner to add the schema + migration), item UI row (ask C)

**Why:**
- Instagram never gives apps DM access. The only data source is the owner's "Download your information" export including **Messages**: `your_instagram_activity/messages/inbox/<thread>/message_1.json`. Each message has `sender_name`, `timestamp_ms` and, for shared posts, a `share` object with `link` (and often `share_text`, `original_content_owner`); `participants`; `title`. Names are mojibake (latin-1-escaped UTF-8). The owner is the participant common to all threads. **Verify this format with sources before coding.**
- The owner's current export has only `saved/`, so ask him to re-export with Messages.
- Instagram enrichment is broken: `extractor.ts` calls `graph.facebook.com/.../instagram_oembed` **without an access token** (Meta requires one), and meta tags sit behind the login wall. So IG saves end up with no caption/summary/tags, which is a major reason search misses them.

**Do:**
- **DM import:** detect `message_1.json` files, take messages SENT BY THE OWNER that contain `share.link` (posts/reels), and create or attach saves with `item_shares(item_id, user_id, channel='instagram_dm', recipient, sent_at, note)`. Make recipients searchable ("riya" finds what you sent Riya). Show "Sent to Riya · 12 Mar" on the item page and in MCP `where_sent`.
- **Instagram captions:** try `https://www.instagram.com/p/<code>/embed/captioned/` (a public page that historically includes caption + username + image). Test it against a PUBLIC post of @instagram, NOT the owner's links. Drop the tokenless oEmbed call. Re-enrich existing IG saves via the backfill.
- **Tests:** fixture DM export (synthetic) → shares imported, only sent-by-owner, mojibake decoded; IG embed parser on a saved HTML fixture.

### E. Siri / Apple Intelligence ("Ask CURIO") — inside B's `api/mcp.ts` (route `ask`) + a small Settings entry

**Why:** a PWA gets no App Intents, Spotlight or share_target on iOS. Apple Shortcuts is the only system hook. Siri can run a Shortcut by name and pass dictated text.

**Do:**
- **Research first:** whether iOS 26/27 added any system MCP support usable by web services by Dec 2026. If yes, prefer that.
- **Otherwise:** `POST /api/mcp?route=ask` (rewrite `/ask`) taking `{q}`, authenticated by an `mcp`-kind key (read-capable; never the save-only Shortcut key). It returns a short plain-text answer + top 3 links (reuse `chatWithSaves`).
- **Settings:** "Ask CURIO with Siri" → creates the key and copies it. The owner builds the Shortcut once (Dictate Text → Get Contents of URL with Authorization header → Speak), shares its iCloud link, and that link goes into `utils/shortcut.ts`, the same pattern as the save shortcut.
- Optionally use the Shortcuts "Use Model" action to phrase the answer.

### F. Security — owner of `apps/api/lib/auth.ts`, `vercel.json` headers (coordinate with B), small fixes in handlers

The security audit did NOT finish (usage limit). Re-run it. Known items to check or fix:
- **Response headers:** a Content-Security-Policy, HSTS, Referrer-Policy, Permissions-Policy, and frame-ancestors. Only nosniff/X-Frame/XSS-Protection are set today.
- **Error leakage:** many handlers return `error.message` on 500 (search, import, keys, items…). Return a generic message.
- **Rate limiting:** none on the AI endpoints (chat, ingest, import, search embeddings) or on OAuth register/token. Add a simple per-user/IP limiter (a DB table or Upstash if available).
- **Sign-out privacy:** sign-out leaves the previous user's Dexie cache + offline queue + `curio.*` localStorage on the device. Clear them on sign-out.
- **IDOR checks:** can a shared-board member read or modify another member's item through `/api/items/:id`?
- **Board invite links:** check they can't be guessed and that reset works.
- **`npm audit --omit=dev`.**
- **Deferred by the owner ("discuss later"):** RAG auto-filing and import can put private saves onto boards other people share (`ragClassify.ts` ~99-159, `import.ts` board matching). Do not change it without asking him.

### G. PWA polish + truthful copy — owner of `apps/web/src/main.tsx`, `Layout.tsx`, `HomePage.tsx`, `Sheet.tsx`, `vite.config.ts`, `index.html`, `SettingsPage.tsx`, `OnboardingPage.tsx`, `README.md`, `index.css`, `tailwind.config.js`

These are the audit's verified findings, in priority order.

**P0**
- **New saves don't appear when you return to the open app.** `staleTime` is 5 min and refetch-on-focus is off (`main.tsx:15-18`, `useItems.ts:51`). There's also no pull-to-refresh. Fix: invalidate `['items']`/`['boards']` on `visibilitychange` after more than 30s hidden, and add pull-to-refresh on Home.

**P1**
- **Offline cold start hangs:** Clerk JS isn't cached. Add Workbox StaleWhileRevalidate for the Clerk CDN, plus an offline shell when `!isLoaded && !navigator.onLine`.
- **Sheets:** rebuild on native `<dialog>` (focus trap, Esc, inert background), with drag-to-dismiss.
- **Error states:** one `classifyError()` helper (offline / auth / not found / server + Retry) and a route-level ErrorBoundary. Today every error shows as "offline" or "deleted".
- **Desktop shell:**
  - Cmd+K focuses the header search in place, with a dropdown (recent searches, topics, "Ask CURIO 'q'").
  - Cmd+N conflicts with the browser; use Cmd+J.
  - Tablets (768–1023px) are still a phone column, and the manifest's `portrait-primary` lock keeps installed Android tablets there.
- **Phone shell:** the "You" tab becomes a Pinterest-style profile (avatar, Boards grid, Collections) with a gear for Settings.
- **Home masonry:**
  - Measure columns with ResizeObserver (236px target, 2–8 cols).
  - Keep the tab in the URL.
  - Restore scroll position on Back.
- **Accessibility:** light-theme contrast for warning/success, ≥32px hit areas, labels on icon buttons.
- **Large libraries:**
  - Write only the newest page to Dexie.
  - Persist the query cache.
  - Virtualize above ~300 cards.
- **Toasts:** island-style at the top on phones, bottom-right on desktop.

**P2**
- **Manifest:**
  - Add `id:'/'` and remove `orientation`.
  - Split `any`/`maskable` icons.
  - Add screenshots.
- **iOS:** splash images and status-bar/theme-color handling in light mode.
- **Service worker:**
  - `navigateFallbackDenylist: [/^\/api\//]` (also needed for `/mcp`, `/oauth/*`, `/.well-known/*`).
  - Image cache expiry.
  - An update prompt instead of the auto reload.
- **Background sync is a stub:** no SW `sync` handler. Either implement it or remove the claim (README, Onboarding "works offline", Settings footer).
- **Remove false copy:**
  - Onboarding "shows up in your share sheet" is false on iOS.
  - The Settings text says Gemini, but only Gemini CLI works.
- **Motion:** `fadeIn` keyframes are missing. Add View Transitions from card to item.
- **Bundle:** lazy-load non-home routes.
- **Clerk:** dark appearance in dark mode.
- **Dead code:**
  - Unused UI kit components and `hooks/useShareTarget.ts`, `useSemanticSearch.ts`, and several hooks in `useItems.ts`.
  - The `sw.ts` helpers.
  - The `SHARED_CONTENT` listener.
- **Local build shows only "Authentication Not Configured":** `apps/web/.env` has no `VITE_CLERK_PUBLISHABLE_KEY`. Make `vite.config.ts` fail loudly in production builds without it.

### H. Verification + feature table (last)

- Add a Playwright smoke suite at 390×844 and 1440×900, using Clerk testing tokens if the owner provides them: sign in, save link, search "workout", open item, Ask AI, add to board, offline reload. Wire `npm test` to include it once it can authenticate.
- Fix the web lint config: `npm run lint --workspace=apps/web` has no ESLint config.
- Adversarial code review of the whole diff (find → verify each finding), then browser-test the preview in the owner's Chrome at both widths.
- Write **`docs/FEATURES.md`**: one table (Area | Feature | Status ✅/🟡/❌/⬜ | Phone | Desktop | Notes) covering every feature from README, onboarding, Settings and UI copy. Update README's API table (it's missing boards, keys, import, mcp).

## 3. Audit status (why this file exists)

A 10-agent read-only audit was launched on 2026-12-09. **Only the PWA/polish auditor finished** (its findings are folded into workstreams C and G above). These hit the account's weekly usage limit before returning anything:
- capture/import
- library/boards
- item/AI
- search
- MCP
- security
- both web research agents (Apple/Gemini/ChatGPT/Claude integration facts; Vercel limits, the Instagram DM export format, Instagram embed scraping)

The search and MCP root causes in sections A/B were verified directly in the code by the lead before the audit, so they don't depend on it.

**Recommended first move for the next agent:** re-run the security + research parts. The audit script is reusable: `~/.claude/projects/-Users-amansinghal-Desktop-CURIO/9fb96459-5eb4-494d-a0b8-c8217a173e43/workflows/scripts/curio-end-to-end-audit-wf_0205c627-c42.js`. Then build A and B first (highest user value), then C, D, E, F, G, and finish with H.
