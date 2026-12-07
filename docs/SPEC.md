# Specification: Cubby

Cubby is a local web app that cleans up one folder. The user types a path,
confirms a category plan the agent proposes, and watches every file land in
a subfolder. This spec says what Cubby does and how it is built. `docs/
intent.md` says why. `docs/STANDARDS.md` says how we write the code.

## Concerns (flagged at the top)

1. **"Read the file to classify sensitivity" vs "never read suspicious
   names"** — Guard rail 1 (intent) allows a bounded content peek for files
   not named suspiciously, so a file called `notes.txt` that happens to hold
   `sk-...` is still caught. Guard rail 2 forbids reading files whose names
   already look sensitive. This spec draws the line at 4 KiB of UTF-8, with
   a short regex list (PEM headers, OpenAI/Anthropic-style keys, `-----BEGIN`,
   a few more). Non-UTF-8 reads are refused; binary is not scanned.
2. **Classification cost at scale.** Sending every filename and content peek
   to the model in one call is expensive at 500+ files. Cubby caps one
   organize at **500 files** total; above that, it refuses and asks the user
   to pick a smaller folder. No batching in v1.
3. **Deterministic flatten rename.** If two subdirectories each hold
   `invoice.pdf`, flatten produces one `invoice.pdf` and one
   `invoice (2).pdf`. Order is determined by sorting the original subpaths
   alphabetically, so re-organizing the same folder from scratch yields the
   same names.
4. **In-memory session state.** The proposed plan lives in server memory
   between `/api/propose` and `/api/execute` in a single slot — there is
   no `planId` because there is only ever one pending plan. A server
   restart or browser reload throws the plan away and the user starts
   again. That is deliberate for v1; we persist nothing until the user
   confirms.
5. **No undo.** Non-overwriting moves give partial protection — nothing is
   lost to a collision — but a confirmed organize cannot be reversed from
   inside Cubby. The memory file records what moved where, which is enough
   for a technical user to reverse by hand. Deferred as explicit scope.
6. **Only categories can be renamed at review.** The user cannot add or
   remove categories, reassign files between them, or edit filenames. If
   the plan is wrong, the user rejects it and re-runs. Deliberate v1 scope;
   review in a future revision.
7. **System paths are refused.** The server refuses to organize `/`, `/etc`,
   `/System`, `C:\Windows`, `C:\Program Files`, the user home itself (as
   opposed to a folder inside it) and anything beginning with a system
   prefix. The user gets an inline message, not silent success.
8. **Default folder is OS-specific.** `~/Downloads` resolves to
   `os.homedir()/Downloads` on macOS and Linux and `%USERPROFILE%\Downloads`
   on Windows. If that path does not exist, the input shows an empty state
   and asks for a path.
9. **Tool-call rendering is escaped text, not HTML.** Filenames and tool
   arguments come from the user's disk and from the model; both are
   untrusted for display purposes. The live log never interprets Markdown
   or HTML.
10. **`docs/STATUS.md` still describes the old CRM.** Rename is done; the
    content is wrong. Rewriting it is a separate change and not blocked by
    this spec.
11. **`gpt-4o-mini` is the default.** It supports multi-turn tool use. If
    the chosen model does not support tool-calling, the propose step fails
    with an explicit message; Cubby does not fall back silently.

## Scope

### In scope

- One single-page web app, served locally.
- Organizing exactly one folder at a time.
- Five tools, as named in intent.
- Live per-tool-call activity log.
- Per-folder memory file at `<folder>/.cubby/categories.json`.
- Sensitive-file prompt (approval card per file).
- Light and dark modes.
- Mac, Linux and Windows.

### Out of scope

- Sign-in, multi-user, audit log.
- Network access beyond `*.openai.com`.
- Reorganizing more than one folder per run.
- Undo, dry-run, side-by-side preview.
- Local models (Ollama) — deferred.
- Mobile layout polish — desktop is the primary target.
- Internationalization — copy is English only.

## Functional requirements

**F1. Folder input.** The home screen shows one text input pre-filled with
the default folder path and an **Organize** button. The input accepts an
absolute path. Relative paths and empty input are refused inline.

**F2. Pre-flight.** On submit, the server resolves the path, verifies it
exists, is a directory, is not a refused system path (Concern 7) and holds
at most 500 files across every depth. Failures return an inline message and
leave the folder untouched.

**F3. Flatten.** Every regular file inside the folder is moved to the
folder's root. Directory iteration is sorted by subpath. Collisions are
resolved by appending ` (2)`, ` (3)`, … to the filename stem before the
extension. `.cubby/` and other top-level dot-directories are skipped.
Symlinks, device files and anything non-regular are skipped (and listed
in the activity log).

**F4. Delete empty subdirectories.** After flatten, every now-empty
subdirectory (excluding `.cubby/`) is removed. Non-empty directories are
skipped and listed.

**F5. Propose categories.** The server reads
`<folder>/.cubby/categories.json` if present. It sends the agent: the list
of remaining filenames at the root, the previous categories (if any) and
content peeks only for files whose names are not on the sensitive list.
The agent returns a plan: a list of categories (name + examples) and a
mapping of every eligible filename to one category. Sensitive files are
listed separately; they are not auto-assigned.

**F6. Review and confirm.** The UI shows the proposed categories in order,
with the file count per category and the first few assigned filenames.
The user can rename any category inline. The user confirms the whole plan
with one button. The user can also reject the plan, which returns to F1.

**F7. Sensitive-file prompt.** For each sensitive file identified by F5,
the UI shows one approval card with the file name and the agent's reason
(e.g. "contains `-----BEGIN PRIVATE KEY-----`"). The user chooses:
**Move to CONFIDENTIAL/**, **Move to `<some category>`** (pick from the
confirmed set) or **Leave in place**. Cards are answered one at a time, or
in a batch with the same decision via a bulk button.

**F8. Execute moves.** The server creates each subdirectory (including
`CONFIDENTIAL/` if needed), then moves every file into its chosen
subfolder. Each tool call streams to the UI as it happens. A failed move
halts execution; already-moved files stay moved, and the UI reports what
is done and what is not.

**F9. Memory write.** On successful execute, the server writes
`<folder>/.cubby/categories.json` with the confirmed category names plus
the final filenames assigned to each (up to five examples per category).

**F10. Live activity log.** Every tool call appears in the log as it
starts and finishes, with: tool name, arguments (filenames shown as
monospace text), a short status (running / succeeded / failed) and the
elapsed time. The log is append-only in-session and clears on a new run.

**F11. Done state.** After execute finishes, the UI shows a short
summary: N files into M folders, Z sensitive files handled, time taken.
One **Organize another folder** button returns to F1.

## Non-functional requirements

**N1.** One documented command: `npm run dev`. First run may fetch
dependencies over the network. After that, starting is offline; the
organize step itself needs network for the OpenAI call.

**N2.** Mac is the primary tested platform. The build targets Linux and
Windows the same way, but only paths and file operations that have
cross-platform equivalents in `node:fs/promises` are used.

**N3.** Up to **500 files total** in the folder (across all subdirectories
during pre-flight, at the root during propose).

**N4.** The propose step returns within 20 seconds at 200 files on
`gpt-4o-mini`. Moves run at local-disk speed; the UI updates each tool
call within 100 ms of the server event.

**N5.** No secret ever leaves the Node process to the browser. The only
network destination is the configured OpenAI endpoint. No analytics, no
telemetry, no crash reporter.

## Architecture

```
┌────────────────────────────────────────────────────────────┐
│ Browser (React + Vite)                                     │
│  - Home / Plan review / Sensitive prompt / Running / Done  │
│  - SSE consumer for the activity stream                    │
└───────────────┬────────────────────────────────────────────┘
                │ HTTP + SSE
┌───────────────▼────────────────────────────────────────────┐
│ Node server (TypeScript, Express)                          │
│  POST /api/propose      POST /api/execute (SSE)            │
│  POST /api/cancel                                          │
└───────────────┬────────────────────────────────────────────┘
                │ in-process
┌───────────────▼────────────────────────────────────────────┐
│ Agent runtime (Vercel AI SDK)                              │
│  - openai('gpt-4o-mini') + streamText / generateText       │
│  - tools: list_directory, read_file, create_subdirectory,  │
│           remove_empty_subdirectory, move_file             │
│  - Every tool is a scoped Node callback (no shell)         │
└────────────────────────────────────────────────────────────┘
```

The server is the only process that holds the OpenAI key. Flatten and
delete-empty happen in plain server code (deterministic, no model). The
agent only runs during propose and the move phase, and only sees the
scoped tools.

### Directory scope

Every tool resolves its path against the folder root using the pattern in
`.claude/skills/openworker-harness-builder/assets/local-script/file-tools.mjs`:

- Reject empty input, null bytes, backslashes, drive letters.
- Reject absolute paths, `..`, and segments resolving outside the root.
- Reject paths that cross a symlink.
- For create targets, allow a missing leaf only.

`workspace` restriction is not an OS sandbox. The server trusts its own
callbacks and nothing else.

## Agent tool contract

Each tool returns JSON. Errors throw and are reported to the model as
tool errors.

| Tool                        | Args                           | Returns                                                |
| --------------------------- | ------------------------------ | ------------------------------------------------------ |
| `list_directory`            | `{ path: string }`             | `Array<{ name, isDirectory }>`                         |
| `read_file`                 | `{ path: string }`             | `{ text }` — UTF-8, ≤ 4 KiB                            |
| `create_subdirectory`       | `{ path: string }`             | `{ created }`                                          |
| `remove_empty_subdirectory` | `{ path: string }`             | `{ removed }`                                          |
| `move_file`                 | `{ from: string, to: string }` | `{ moved: { from, to } }` or `{ completed: false, … }` |

`read_file` refuses files on the sensitive-name list (returns an error the
agent must respect). `move_file` uses `link + unlink`; a failed unlink
after a successful link returns a partial-outcome shape without throwing,
so the agent can reconcile instead of retrying blindly.

## Data contracts

### `.cubby/categories.json`

```json
[
  { "name": "Invoices", "examples": ["receipt-2024.pdf", "invoice-aug.pdf"] },
  { "name": "Screenshots", "examples": ["CleanShot 2026-10-01.png"] }
]
```

At most five examples per category. UTF-8 JSON. Written only on successful
execute.

### `POST /api/propose`

Synchronous. One call folds preflight, flatten, delete-empty and the
agent-propose step together and returns the full `ProposedPlan`.

Request: `{ "folder": "/absolute/path" }`.

Response (200): a `ProposedPlan`:

```json
{
  "preflightLog": {
    "fileCount": 143,
    "flattened": 143,
    "emptyRemoved": 7,
    "collisionsResolved": 4
  },
  "categories": [
    { "name": "Invoices", "fileCount": 7, "sampleFiles": ["receipt-...pdf", "..."] },
    { "name": "Screenshots", "fileCount": 12, "sampleFiles": ["..."] }
  ],
  "sensitiveFiles": [
    { "name": ".env", "reason": "name matches .env" },
    { "name": "notes.txt", "reason": "file contains BEGIN PRIVATE KEY" }
  ]
}
```

Response (4xx) when the folder is refused before any mutation:

```json
{ "ok": false, "reason": "too-many-files" | "not-a-directory" | "refused-system-path" | "not-found" }
```

The server keeps the full plan (file→category map) in a single-slot,
in-process store. A second `/api/propose` replaces whatever was
stored. No `planId` because there is only ever one pending plan.

### `POST /api/execute` (SSE)

Accepts the user's edits in the body, opens an SSE response, and
streams the move events.

Request:

```json
{
  "renames": { "Invoices": "Receipts" },
  "sensitiveDecisions": {
    ".env": { "action": "leave" },
    "notes.txt": { "action": "move", "category": "Receipts" }
  }
}
```

Response: HTTP 200 with `Content-Type: text/event-stream`. 409 if
there is no pending plan or if a run is already in flight.

Each event has a `type` and a `data` payload. Types:

- `tool_started` `{ callId, tool, arguments }`
- `tool_finished` `{ callId, ok, durationMs, result?, error? }`
- `run_finished` `{ ok, moved, folders, sensitiveHandled, durationMs, reason? }`

`run_finished.reason` is set when `ok` is false (`cancelled`,
`tool-error`, …).

### `POST /api/cancel`

Request: `{}` (there is only ever one run). Response:
`{ "ok": true }` or 404 if no run is in flight. The active run's
`AbortController` is tripped; the loop stops after the current tool
call, already-moved files stay moved, and the `/api/execute` stream
ends with `run_finished { ok: false, reason: "cancelled" }`.

## UI design

Taste bias: **futuristic, Apple-clean, OLED dark**. Deep black base,
raised surfaces defined by hairline borders and inset top-edge
highlights, one restrained chromatic accent, generous continuous
corners. Depth comes from light-on-top, not drop shadows. No gradient
CTAs, no "AI shimmer", no stock illustrations. The ground-truth
implementation is `docs/mockups/final.html` — this section describes
its design system; keep the two in sync.

### Visual language

**Palette.** Dark only in v1; a light theme is deferred.

- Background `#0A0B0D` (OLED-ready). Raised surface `#121418`. Inner
  chip `#181B20`.
- Borders: hairline `rgba(255,255,255,.07)`; strong (hover/focus)
  `rgba(255,255,255,.14)`.
- Top-edge highlight on every raised surface:
  `inset 0 1px 0 rgba(255,255,255,.05)` — Apple's "lit top edge".
- Text `#F2F3F5`. Muted `#9196A0`. Faint `#5A5E66`.
- **Accent — one, locked:** system blue `#0A84FF`. Used only on the
  primary CTA, the eyebrow status dot and focus rings. Soft tint
  `rgba(10,132,255,.14)` for the focused-input background. Outer glow
  `rgba(10,132,255,.35)` on the primary button only.
- **Sensitive red (semantic only):** `#FF453A` system red. Appears
  only inside the sensitive block: background `rgba(255,69,58,.10)`,
  edge `rgba(255,69,58,.35)`.

**Type.** `-apple-system` / SF Pro Display / SF Pro Text first, Inter
as fallback; SF Mono / ui-monospace for file names and tool
arguments. Scale: 11 eyebrow / 12.5 chip / 13 body-tight / 15 body /
18 subhead / 34 display. Weights 400 / 500 / 600. Negative
letter-spacing at display sizes (`-0.028em` at 34 px), near-zero at
body. Line height 1.5 body, 1.1 display.

**Shape scale (stated rule, never violated):**

- `--r-chip: 999px` — chips, buttons, choice pills
- `--r-s: 10px` — inputs, sample tags, glyph tiles, mark
- `--r-m: 16px` — cards, sensitive sub-cards
- `--r-l: 22px` — hero and sensitive wrapper (continuous)

**Depth.** No drop shadows on surfaces. Every raised panel uses
three things and only these three: (1) `#121418` background on
`#0A0B0D` body, (2) a 1 px alpha-white hairline border, (3) a 1 px
inset top-edge highlight. The primary button is the one exception
that carries an outer accent glow — a deliberate accent-material
gesture, not decoration.

**Spatial atmosphere.** One subtle fixed radial wash on
`body::before`:
`radial-gradient(900px 600px at -5% -10%, rgba(10,132,255,.08), transparent 60%)`
plus a muted violet counter-note bottom-right. Viewport-fixed so it
reads as environment, not content. Not a gradient hero.

**Icons.** One Lucide-style stroke family, 1.6 px stroke weight, all
in `currentColor`. Six symbols (`cubbies` mark, `folder`, `receipt`,
`image`, `package`, `file`, `dots`) are defined once as `<symbol>` in
an inline SVG sprite and referenced with `<use href="#id">`. No
emoji in chrome.

### Layout

One centered column, max-width 860 px, 36 px side gutters on wider
viewports. Everything is vertical rhythm, not a grid. No sidebar. No
navbar.

```
┌─────────────────────────────────────────────────────────┐
│                                                         │
│   Cubby                                                 │
│   One tidy folder at a time                             │
│                                                         │
│   ┌─────────────────────────────────────────────┐       │
│   │ /Users/you/Downloads                        │       │
│   └─────────────────────────────────────────────┘       │
│                            ┌──────────┐                 │
│                            │ Organize │                 │
│                            └──────────┘                 │
│                                                         │
│   143 files found. Last organized 3 days ago.           │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

### States

**Rest.** Title, subtitle, folder input, Organize button, a one-line
status (file count and last-organized timestamp from the memory file, if
it exists).

**Running: flatten + delete-empty + analyze.** The button is replaced by
a live log card: each step appears as it happens. The card grows
downward; the latest row has an accent left border. Rows show a 150 ms
fade-in with a 4 px Y translation.

**Plan review.** A card titled "Here's the plan." Each category is a row:
inline-editable name on the left, file count on the right, two or three
sample filenames in monospace below in muted color. A sensitive block, if
present, sits below the categories with each sensitive file as its own
sub-card. A **Confirm and move** button is the only primary action;
**Start over** is a muted text link.

```
┌─ Here's the plan ──────────────────────────────────────┐
│                                                        │
│ ┌ [ Receipts         ]  7 files                        │
│ │   receipt-2024.pdf · invoice-aug.pdf · …             │
│                                                        │
│ ┌ [ Screenshots      ]  12 files                       │
│ │   CleanShot 2026-10-01.png · …                       │
│                                                        │
│ ─ Needs your call ───────────────────────────────────  │
│                                                        │
│ .env                                                   │
│   Name matches .env.                                   │
│   ( ) Leave  ( ) CONFIDENTIAL/  ( ) Receipts  …        │
│                                                        │
│                               [ Confirm and move ]     │
│                               Start over               │
└────────────────────────────────────────────────────────┘
```

**Running: moving.** The plan card collapses into a one-line receipt
("Moving 19 files into 2 folders…"). Below it, the same live log card
grows with each `tool_started` / `tool_finished` pair. The log auto-scrolls
to the bottom unless the user has scrolled up (sticky-bottom pattern).

**Done.** A short line: "Moved 19 files into 2 folders in 4.2 s." Below,
a muted "View activity" disclosure that reveals the full log. One
**Organize another folder** button returns to Rest.

**Error.** Any pre-flight failure shows inline under the folder input,
with a short line and no stack trace. Any mid-run failure stays inside
the log card and leaves the user on the current screen; a single
**Start over** button resets.

### Motion

- Row insertions: 150 ms fade + 4 px Y, `cubic-bezier(.22,.9,.3,1)`.
- Card collapses: 180 ms height + opacity.
- No parallax, no shimmer, no success confetti. Done is a line of text.

### Accessibility

- Every interactive control has a visible focus outline — 2 px system
  blue with 2 px offset. Radio inputs inside choice pills are
  visually-hidden (sr-only pattern, **not** `display: none`) so they
  stay in tab order; `:focus-within` on the label carries the ring.
- The log is a live region (`aria-live="polite"`), rate-limited to one
  announcement per tool call.
- Color contrast: body and muted text ≥ 4.5:1 against the dark base.
  The primary button is white on system blue `#0A84FF` (~3.77:1) at
  14 px / 600 weight — passes WCAG AA for bold text ≥ 14 pt and
  matches Apple's own system-blue CTA convention. If strict AA for
  normal text is required, swap the button background to a deeper
  blue.
- v1 is dark-only; a light theme is deferred.
- The whole flow is operable from the keyboard.

## Testing plan

Tests live where the stack says: Vitest in `frontend/`, Playwright under
`e2e/`. `npm test` runs type-check, unit and end-to-end in that order.

**Unit (Vitest).**

- `flattenPlan` sorts subpaths and resolves collisions to `(2)`, `(3)`.
- Sensitive-name matcher covers every pattern from F5 / Concern 1.
- Content-peek matcher finds PEM headers and OpenAI-style keys.
- Path scope rejects every entry in a shared `scope-cases.json`.

**End-to-end (Playwright).**

- Happy path on a seeded demo folder (created in the test, not committed).
- Repeat-run reuses the memory file and proposes no new categories.
- Rename at review is reflected in the created folder name.
- Sensitive prompt blocks auto-move until the user decides.
- Cancel mid-run stops after the current tool call; files already moved
  stay moved.
- Server refuses `/etc`, the user home itself, and a folder with 501 files.
- Dark mode and light mode are visually consistent to a snapshot.

A deterministic model fixture (a stub that returns a canned plan) covers
every test except one live-model smoke test that is skipped unless
`OPENAI_API_KEY` is set.

## Open items

- STATUS.md rewrite — separate change.
- Local-model (Ollama) support — separate intent.
- Drag-reassign of files between categories — separate intent.
- Undo of a confirmed organize — separate intent.
