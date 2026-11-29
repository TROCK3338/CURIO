# CURIO Boards & Sharing: how it fits what's already built

## 1. How organising works today (from the code)

| Thing | What it really is | Can you share it? |
|---|---|---|
| **All** (Home) | Every active save, newest first | – |
| **Smart collections** (Recipes, Places, Products, Events, Workouts) | Fixed filters: "the AI found a recipe in this save" | ❌ Too broad, and it's yours, not a plan |
| **AI topics** (Home tabs + Collections page) | Rebuilt **every night** from only your **60 newest** saves. IDs and labels change each run. Only 5 example saves per topic are stored. Tapping one just runs a **keyword search for the label**, not the actual group | ❌ It changes overnight, so there's nothing stable to share |
| **Tags** | AI tags + your edits on each save | Not a container |
| **Clear ✓** | The only way to remove a save → Bin for 7 days | – |
| Long-press radial menu | 3 actions: Clear, Open, Share (shares the original URL) | – |
| Bulk import (Instagram export) | **Doesn't exist yet**. Only one link at a time | – |
| Multi-select | **Doesn't exist yet** | – |

**The gap:** nothing in CURIO is a *stable group you own*. Your wedding example breaks today in two places:
1. With 500 imported posts, the topic step only looks at 60 of them.
2. Even if it found "Wedding", the topic could be renamed or gone the next morning, so you couldn't share it.

---

## 2. Proposal: one concept, **Boards**, that the AI fills for you

> Boards are the only container you make yourself. The AI fills them; you rarely have to select saves by hand.

- A save **always stays in All**. A board is like a playlist: a save can be on several boards. There is no "move", only **add to board**. That avoids the "where did my Reel go?" problem.
- **AI topics become board suggestions.** Each topic card gets a **"Make it a board"** button. One tap freezes that group of saves into a real board with a stable name and saves. Then you hit Share.
- **Boards keep themselves up to date.** When a new save looks like an existing board (its meaning is close to the board's saves), CURIO pre-picks that board: *"Added to 💍 Wedding · Undo"*. Or it collects them as *"8 new saves look like Wedding → Review"*.

### The wedding flow, end to end
```mermaid
flowchart LR
  A["Import 500 IG saves"] --> B["AI enriches in background"]
  B --> C["Topic: 💍 Wedding · 480 saves"]
  C -->|"Make it a board (1 tap)"| D["Board: Wedding"]
  D -->|Share link| E["Partner / family sign in & join"]
  D -.->|"new wedding saves auto-suggested"| D
```
You never select 480 posts by hand. You only fix the edges: remove a few wrong ones, add a few missing ones.

### All the ways a save gets onto a board
| Where | How |
|---|---|
| Right after saving | The save confirmation shows board chips, with the AI's guess pre-selected |
| Long-press radial menu | New 4th action: **Board** → pick or create |
| Item page | "Boards" row showing which boards it's on, plus add more |
| Bulk | **Select mode** on any grid (Home, search results, a topic) → "Add N to board" |
| AI | "Make it a board" on a topic + auto-suggestions for new saves |

### Where boards show up
- **Home tabs:** All · *your boards (pinned)* · smart collections. AI topics move to Collections as *suggestions*.
- **Collections page:** Boards (Mine + Shared with me) at the top, Smart collections, then *Suggested boards* (the AI topics).

---

## 3. Sharing a board (decided)
- Board → Share → one link. The person opens it, **signs in**, and joins. It then appears under *Shared with me*.
- **Everyone can add** saves. You can remove only what you added; the owner can remove anything, manage members, and reset the link.
- Saves are **pointers**, not copies. If the owner deletes a save from their library, it disappears from the board as well.
- **Board chat (like Apple's shared-album comments):**
  - **Board feed:** a chat-like thread on the board. Each message shows avatar, name, and time ("Riya · 2h"), mixed with activity ("Riya added 3 saves").
  - **Per-save comments:** the same style, under a save on the board ("Aman: this venue, but in Dec?").
- Search and Chat inside a board, e.g. "Which decorators did we save under ₹2L?"

> [!WARNING]
> **Clear ✓ conflicts with planning boards.** Today Clear is the "I'm done with this" gesture, and it trashes the save. If someone clears a Reel from their own library, it disappears from the shared Wedding board too. Proposal: **inside a board, ✓ means "Remove from board"**. Clearing it from your library elsewhere asks first: *"This is on 💍 Wedding (shared). Clear anyway?"*

---

## 3b. Auto-adding to boards: when the Undo appears

**Fact from the code:** `/api/ingest` scrapes, runs AI, and embeds **before it responds** ([ingest.ts](../apps/api/ingest.ts)). So the server knows which board a save belongs to in the same request. No waiting and no second round-trip.

**Confidence rules:** compare the new save's embedding with each board's saves.
| Match | Private board | Shared board |
|---|---|---|
| Strong | **Auto-add** | **Suggest only.** Others see it, so a wrong guess there is embarrassing |
| Medium | Suggest | Suggest |
| Weak | Nothing | Nothing |
Boards with fewer than ~5 saves only ever *suggest* (there isn't enough signal to auto-add).

**Where the result shows, by how the save happened:**
| How you saved | You're looking at CURIO? | What you see |
|---|---|---|
| In-app: + button, paste, desktop | Yes | The save confirmation shows **"✓ Added to 💍 Wedding · Change"**. It's a chip that stays there, not a timed toast, so it can't vanish before you read it |
| Android share sheet (`/share-target` "Saved" screen) | Yes, for ~2s | Same line on the Saved screen. Tap to change it before it closes |
| **iPhone Shortcut** (silent, you stay in Instagram) | **No** | The notification text says it: *"Saved to CURIO ✓ Mehndi décor → 💍 Wedding"*. You can't undo from a notification, so see the next row |
| Offline queue / Instagram import | No | Nothing at that moment |
| **Next time you open the board** (covers everything above) | Yes | A **"New since you last looked (6)"** strip at the top of the board. Each card has an **✕ Not this board** button. Suggestions wait there too with **＋ Add**. It disappears once you've seen it (tracked with `board_members.last_read_at`) |

So you get **Undo straight away when you can see it, and a review strip later when you couldn't.** The review strip is the real safety net. It also serves partners: Riya sees "Aman added 4 new saves" there.

---

## 3c. Instagram import

### What Instagram gives you
Accounts Center → *Your information and permissions* → *Export your information* → pick **Saved** only, format **JSON**. You get a ZIP containing `your_instagram_activity/saved/`:
- `saved_posts.json`: every saved post/Reel. **Link + creator username + saved date only.** No caption, image, or video.
- `saved_collections.json`: **your Instagram collections and which posts are in each.**

> [!TIP]
> If someone already organised their wedding saves into an Instagram collection called "Wedding", **it becomes a CURIO board automatically.** They don't sort anything. Saves that weren't in a collection go through AI grouping → *Suggested boards*.

Meta has shipped more than one JSON layout (flat `href/timestamp` vs nested `string_map_data`). The parser shouldn't depend on exact keys: walk the whole JSON, collect every `instagram.com/p|reel|tv/…` link with the nearest timestamp, username, and collection name.

### The flow
```mermaid
flowchart TD
  A["Settings → Import from Instagram (step-by-step guide + deep link)"] --> B["User picks ZIP or JSON"]
  B --> C["Unzipped & parsed ON THE PHONE (JSZip), only links leave the device"]
  C --> D["Preview: 512 saves · 4 collections · 37 already in CURIO → Import"]
  D --> E["Server inserts all 512 instantly as 'pending' (author + date + link)"]
  E --> F["They appear in the library right away, a placeholder card until enriched"]
  E --> G["Background worker enriches a few at a time"]
  G --> H["IG collections → boards immediately; the rest → AI-suggested boards when done"]
```
Dedup uses the same canonical-URL check `ingest.ts` already does, so re-importing later only adds the new saves.

### The hard parts, being honest
1. **Scraping 500 Instagram pages from Vercel.** Instagram's oEmbed needs a Meta app token, and our code calls it without one, so today IG relies on reading page meta tags. Hitting 500 in a row will run into login walls and rate limits. **The first job is a test**: how many can we fetch per minute or hour before getting blocked? Then **throttle** to that rate and **spread the work over hours**. If a page won't load, the save still keeps author + date + link (a "thin save") and is retried later.
2. **Running work in the background on Vercel.** Hobby cron is once a day, and a function can only run for a limited time. Options:
   - **Client pump (no new services):** while CURIO is open, the app calls `/api/import?action=work` to process ~5 saves per call, and shows "Organising 212/512…". The daily cron catches up the rest. It's simple, but slow if the app stays closed.
   - **Upstash QStash (free tier):** the server queues jobs that call itself back with retries and delays, so the work happens even when the phone is locked. This is the better experience.
   - Recommendation: **start with the client pump + cron, and move to QStash if imports feel slow.**
3. **AI budget.** 500 × (Llama summary + embedding) per import, on the Workers AI free allowance. Measure the real per-save usage during the test, then cap saves per day per user if needed.
4. **Grouping 500 saves.** The current topic step only reads 60 saves. Grouping by embedding (section 4, step 2) is a **prerequisite** for this.
5. **Function count:** this adds `api/import.ts` → 11 total (9 today + boards + import). That's fine, but we shouldn't add more.

### Tables
```sql
CREATE TABLE import_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, source TEXT NOT NULL,  -- 'instagram'
  total INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT);
-- items get: import_job_id TEXT (NULL for normal saves); enrichment uses the existing 'pending' status
```
The same importer can later read TikTok favourites, X bookmarks, and YouTube "Watch later". Only the parser changes.

---

## 4. What has to be built underneath (in order)
1. **Boards core:** tables `boards`, `board_items`, `board_members`; `api/boards.ts`; Board page; "Board" in the radial menu; Boards on Collections and Home tabs.
2. **Better topics:** group saves by their **stored embeddings** (they all already have one), instead of sending 60 lines to Llama. The AI only *names* each group. Store the real item IDs per topic so "Make it a board" works on all 480 saves.
3. **Select mode + bulk add.**
4. **Sharing:** link, `/join/:token`, sign-in redirect, members can read each other's saves, "added by".
5. **Board feed + per-save comments** (`board_messages` table; refetch every ~15–30s, no websockets).
6. **Auto-suggest new saves into boards** (embedding similarity to the board).
7. **Instagram import** (see 3c). Start with the scraping-rate test **before** building anything else for it.

```sql
CREATE TABLE boards (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, emoji TEXT,
  invite_token_hash TEXT UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE board_members (board_id TEXT NOT NULL, user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','member')), joined_at TEXT NOT NULL,
  last_read_at TEXT, PRIMARY KEY (board_id, user_id));
CREATE TABLE board_items (board_id TEXT NOT NULL, item_id TEXT NOT NULL, added_by TEXT NOT NULL,
  added_at TEXT NOT NULL, PRIMARY KEY (board_id, item_id));
CREATE TABLE board_messages (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, item_id TEXT,  -- NULL = board feed
  user_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
```
