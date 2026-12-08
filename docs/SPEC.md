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
3. **Deterministic duplicate naming.** If two subdirectories each hold
   `invoice.pdf` and both land in the same category, one keeps
   `invoice.pdf` and the other becomes `invoice (2).pdf`. Files are
   ordered by their original relative path (code-point order), names
   already present in the destination folder are reserved first, and the
   comparison is case-insensitive so the result is safe on every
   filesystem. Re-organizing the same tree yields the same names.
4. **In-memory session state.** The proposed plan lives in server memory
   between `/api/propose` and `/api/execute` in a single slot — there is
   no `planId` because there is only ever one pending plan. A server
   restart or browser reload throws the plan away and the user starts
   again. Every new `/api/propose` discards the previous plan, even when
   it fails, and a successful `/api/execute` consumes it. Nothing is
   written to disk until the user confirms.
5. **No undo, no automatic rollback.** Non-overwriting moves give partial
   protection — nothing is lost to a collision — but a confirmed organize
   cannot be reversed from inside Cubby. The execution journal (Concern 14)
   records every approved operation and its outcome, which is enough for a
   technical user to reverse by hand. Automatic rollback is deliberately
   not attempted: a rollback that itself fails half-way is worse than a
   clear report.
6. **Only categories can be renamed at review.** The user cannot add or
   remove categories, reassign files between them, or edit filenames. If
   the plan is wrong, the user rejects it and re-runs. Deliberate v1 scope;
   review in a future revision.
7. **Only approved folders are organized.** The target must sit strictly
   inside an approved root. The default root is the canonical user home
   directory; `CUBBY_ALLOWED_ROOTS` (a PATH-style list of absolute paths)
   overrides it, which the test suites use to approve the OS temp
   directory. On top of that allowlist, the server still refuses `/`,
   `/etc`, `/System`, `C:\Windows`, `C:\Program Files`, the user home
   itself and anything under a system prefix, plus _protected folders_:
   any target below a hidden directory (`~/.ssh/…`), `Library`, `AppData`
   or `Applications` directly under the home directory, a repository
   working tree (contains `.git`), and a folder whose `.cubby` is not a
   real directory. Both the typed path and its `realpath` are checked, so
   a symlink cannot smuggle a target out of the allowlist. The user gets
   an inline message, not silent success.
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
12. **The proposal is read-only (supersedes intent steps 1–2).** The
    intent describes flattening the folder and deleting empty directories
    _before_ proposing. That mutated the user's folder before approval, so
    a model failure or a rejected plan left it changed, nested sensitive
    files were moved before they were classified, and every file moved
    twice. Cubby now builds a _virtual inventory_ instead: every file keeps
    its original relative path and gets a stable id, the model assigns ids
    to categories, and approved moves go directly from the original
    location to the destination. Emptied subdirectories are removed only
    after a fully successful execution, and only those the approved plan
    emptied.
13. **Local session authorization, not an auth platform.** The API binds to
    `127.0.0.1` only. Every request must carry a loopback `Host` header
    (defeats DNS rebinding); a present `Origin` must be one of the app's
    own origins and `Sec-Fetch-Site: cross-site` is refused; and every
    route that touches the filesystem or the model requires a random
    per-process session token in `X-Cubby-Session`. The page reads the
    token from `GET /api/session`, which no cross-origin page can read
    (no CORS is ever granted). This protects against other web pages and
    other machines; it does not protect against other processes run by the
    same OS user, which can already read and write the user's files.
14. **Execution journal and recovery gate.** Each run writes an
    append-only, fsynced journal at `<folder>/.cubby/journal/<runId>.jsonl`:
    the approved operations first, then an `intent` record before each
    mutation and an `outcome` record after it. A `partial` outcome, or an
    intent with no outcome (the process died mid-operation), makes the
    folder _ambiguous_: `/api/propose` refuses it with `recovery-needed`
    and names the affected paths and the journal file, until the user has
    checked them and deleted that journal file. No recovery is automated.
15. **Time-of-check/time-of-use limits.** Every source is re-checked
    against its inventory fingerprint (device, inode, size, mtime) when
    the plan is built and again immediately before its move; every path
    is re-walked by `scope()` (which refuses symlinks at every segment)
    right before each mutation; leaves are opened with `O_NOFOLLOW` where
    the OS supports it; and `link()` / `COPYFILE_EXCL` make the final
    placement atomic and non-overwriting. Node has no `openat`/`linkat`,
    so a directory component swapped for a symlink in the microseconds
    between the scope walk and the `link()` call is not prevented. This
    needs a concurrent local attacker running as the same user and is
    accepted for a single-user local app. On Windows `O_NOFOLLOW` does
    not exist; the scope walk is the only guard there.

## Scope

### In scope

- One single-page web app, served locally.
- Organizing exactly one folder at a time.
- Five tools, as named in intent.
- Live per-tool-call activity log.
- Per-folder memory file at `<folder>/.cubby/categories.json`.
- Per-run execution journal at `<folder>/.cubby/journal/`.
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
exists, is a directory, sits inside an approved root and is not a refused
or protected folder (Concern 7), has no unresolved earlier run
(Concern 14) and holds at most 500 candidate files across every depth.
Failures return an inline message and leave the folder untouched.

**F3. Inventory (read-only).** The server walks the folder without
changing it. Every regular file gets a stable id (`f1`, `f2`, … in
code-point order of its original relative path) and a fingerprint
(device, inode, size, mtime). Skipped, at every depth and never moved:
hidden directories (including `.cubby/` and `.git/`), subtrees that are
repository working trees, OS system files (`.DS_Store`, `Thumbs.db`,
`desktop.ini`), symlinks, anything non-regular, and anything more than
32 directories deep. Hidden files are
never organized; those with sensitive names (`.env`, …) are surfaced as
sensitive files so the user knows about them.

**F4. Removing emptied subdirectories.** Nothing is removed before
approval. After every approved move has succeeded, the server tries to
remove the subdirectories the moves came from, deepest first — only
directories the inventory walked, never a category folder, never the
root, and never one that still holds anything (hidden files included).
A directory that is not empty is kept and shown as skipped.

**F5. Propose categories.** The server reads
`<folder>/.cubby/categories.json` if present. Sensitive files are
identified before anything else happens (by name, then by a bounded
content peek for the rest) and are never shown to the model. The model
receives each remaining file as its id plus its original path (JSON-quoted,
marked as untrusted data), content peeks for readable files and the
previous categories. It returns categories that reference file ids. The
server reconciles the answer: unknown or repeated ids are dropped,
categories whose names fail the category-name rules lose their files to
`Other`, names differing only by case are merged, and any file left
unassigned lands in `Other`. A model error, an invalid response or a
timeout (60 s) fails the proposal with `model-failed`; the folder has
not been touched.

**F6. Review and confirm.** The UI shows the proposed categories in order,
with the file count per category and the first few assigned filenames.
The user can rename any category inline. The user confirms the whole plan
with one button. The user can also reject the plan, which returns to F1.
Generating, rejecting or abandoning a plan changes nothing on disk.

**F7. Sensitive-file prompt.** For each sensitive file identified by F5,
the UI shows one approval card with the file name, its current path and
the reason (e.g. "contains PEM private key header"). The user chooses:
**Move to CONFIDENTIAL/**, **Move to `<some category>`** (pick from the
confirmed set) or **Leave in place**, which is the default. Decisions are
keyed by file id. A sensitive file stays exactly where it is unless the
user explicitly picks a move.

**F8. Execute moves.** On confirm, the server first builds and validates
the whole execution plan, with no mutation: the folder must still pass
pre-flight and resolve to the same canonical path; every rename and
target must be a valid category name (F8a); every category folder must
be absent or a real directory; every source must still match its
fingerprint; and every destination is chosen per Concern 3. Any problem
returns 400/409 and nothing moves. Then, with the journal open, it
creates each missing category folder and moves each file directly from
its original path to `<Category>/<name>`, re-checking the source
fingerprint right before each move. Files already at their destination
are counted as _already in place_. Each operation streams to the UI. A
failed move halts the run; a _partial_ move (destination created, source
could not be removed, or a cross-device copy failed after creating the
destination) also halts it and is never reported as a success. Moves
already done stay done, and the UI reports exactly what happened.

**F8a. Category names.** A category name becomes exactly one directory
directly under the root. It must be 1–60 characters, contain no path
separator, control character or `<>:"|?*`, not start or end with a dot
or whitespace, and not be a Windows reserved name. This rules out `..`,
`../x`, `a/b`, `.cubby` and `.git`. The same rule filters model output,
user renames and names read back from the memory file.

**F9. Memory write.** Only after a run completes with every move
successful, the server writes `<folder>/.cubby/categories.json` with the
confirmed category names plus the final filenames in each (up to five
examples, sensitive files excluded). The write goes through a no-follow,
exclusive temp file and an atomic rename; a symlinked `.cubby/` or
`categories.json` is refused. A memory-write failure does not change the
run's outcome: the run is still `completed`, with `memorySaved: false`
and a warning.

**F10. Live activity log.** Every tool call appears in the log as it
starts and finishes, with: tool name, arguments (filenames shown as
monospace text), a short status (running / succeeded / failed) and the
elapsed time. The log is append-only in-session and clears on a new run.

**F11. Done state.** After execute finishes, the UI shows a short
summary that matches the run's status: _completed_ (N files into M
folders, already-in-place count, emptied folders removed, sensitive
files moved, a warning if memory was not saved), _cancelled_ or
_failed_ (what moved before the stop, the error, and where the journal
is), or _partial_ (a recovery block listing each affected source and
destination path, the reason, and the journal to delete once resolved).
One **Organize another folder** button returns to F1.

## Non-functional requirements

**N1.** One documented command: `npm run dev`. First run may fetch
dependencies over the network. After that, starting is offline; the
organize step itself needs network for the OpenAI call.

**N2.** Mac is the primary tested platform. The build targets Linux and
Windows the same way, but only paths and file operations that have
cross-platform equivalents in `node:fs/promises` are used.

**N3.** Up to **500 candidate files** in the folder, counted across all
subdirectories by the read-only inventory (hidden, reserved and skipped
entries excluded).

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
│ Node server (TypeScript, Express) — bound to 127.0.0.1     │
│  GET  /api/session      POST /api/propose                  │
│  POST /api/execute (SSE) POST /api/cancel                  │
│  Host / Origin / session-token guard on every /api route   │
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

The server is the only process that holds the OpenAI key. The model is
called exactly once per proposal, through `generateObject`, and only
ever returns category assignments that the server validates. Inventory,
plan validation, execution, journaling and cleanup are plain,
deterministic server code; there is no model-driven tool loop. The five
scoped tool wrappers exist but no model is currently given them.

The Vite dev server proxies `/api/*` to `http://127.0.0.1:5174` (not
`localhost`, which may resolve to `::1` where nothing listens).

### Directory scope

Every tool resolves its path against the folder root using the pattern in
`.claude/skills/openworker-harness-builder/assets/local-script/file-tools.mjs`:

- Reject empty input, null bytes, backslashes, drive letters.
- Reject absolute paths, `..`, and segments resolving outside the root.
- Reject paths that cross a symlink, at every segment including the leaf.
- Reject the reserved segments `.cubby` and `.git` at any depth, unless
  the caller is Cubby's own metadata code (memory and journal), which
  opts in explicitly.
- For create targets, allow a missing leaf only.

Memory and journal files are opened with `O_NOFOLLOW` (where the OS has
it) and created exclusively (`O_EXCL`). Content peeks are opened with
`O_NOFOLLOW` too. See Concern 15 for the remaining race window.

`workspace` restriction is not an OS sandbox. The server trusts its own
callbacks and nothing else.

## Agent tool contract

Each tool returns JSON. Errors throw and are reported to the model as
tool errors.

| Tool                        | Args                           | Returns                                                     |
| --------------------------- | ------------------------------ | ----------------------------------------------------------- |
| `list_directory`            | `{ path: string }`             | `Array<{ name, isDirectory }>`                              |
| `read_file`                 | `{ path: string }`             | `{ text }` — UTF-8, ≤ 4 KiB                                 |
| `create_subdirectory`       | `{ path: string }`             | `{ created }`                                               |
| `remove_empty_subdirectory` | `{ path: string }`             | `{ removed }`                                               |
| `move_file`                 | `{ from: string, to: string }` | `{ status: 'moved' \| 'partial' \| 'failed', from, to, … }` |

`read_file` refuses files on the sensitive-name list (returns an error the
agent must respect). `move_file` uses `link + unlink` (exclusive copy +
unlink across devices) and never throws for a filesystem failure. It
returns a discriminated outcome:

- `{ status: 'moved', from, to }` — destination created, source removed.
- `{ status: 'partial', from, to, message }` — the destination exists
  but the source could not be removed, or a cross-device copy failed after
  creating the destination. Both paths may exist; never retry blindly.
- `{ status: 'failed', from, to, error }` — nothing changed (scope
  refusal, destination already exists, source not a regular file, …).

Every caller handles all three variants exhaustively (a TypeScript
`never` check enforces it).

## Data contracts

### `.cubby/categories.json`

```json
[
  { "name": "Invoices", "examples": ["receipt-2024.pdf", "invoice-aug.pdf"] },
  { "name": "Screenshots", "examples": ["CleanShot 2026-10-01.png"] }
]
```

At most five examples per category. UTF-8 JSON, at most 64 KiB. Written
only after a completed execute. Read back as untrusted input: entries
whose name fails F8a are dropped.

### `.cubby/journal/<runId>.jsonl`

One JSON object per line, each with an ISO `at` timestamp, fsynced as it
is written. `runId` is the start time plus a random suffix.

```json
{"type":"run_started","runId":"…","folder":"/abs","operations":[{"opId":"create-1","kind":"create_subdirectory","path":"Files"},{"opId":"move-2","kind":"move_file","from":"sub/a.txt","to":"Files/a.txt"},{"opId":"remove-3","kind":"remove_empty_subdirectory","path":"sub"}]}
{"type":"intent","opId":"create-1"}
{"type":"outcome","opId":"create-1","status":"ok"}
{"type":"intent","opId":"move-2"}
{"type":"outcome","opId":"move-2","status":"partial","detail":"…Both paths exist…"}
{"type":"run_finished","status":"partial","moved":0}
```

`status` per operation is `ok`, `partial`, `failed` or `skipped`. A
completed run also records `{"type":"memory","saved":true|false}`. A run
is _ambiguous_ if any outcome is `partial` or any intent has no outcome.

### `GET /api/session`

Response: `{ "token": "<random>" }` with `Cache-Control: no-store`.
Refused (403) for a non-loopback `Host`, a foreign `Origin` or
`Sec-Fetch-Site: cross-site`. No CORS headers are ever sent.

### Guards on `POST /api/propose`, `/api/execute`, `/api/cancel`

- `Host` must be `127.0.0.1`, `localhost` or `[::1]` (any port) → else
  403 `invalid-host`.
- A present `Origin` must be in the allowed list (default
  `http://localhost:5173`, `http://127.0.0.1:5173` and the API's own
  origin; `CUBBY_ALLOWED_ORIGINS` overrides) and `Sec-Fetch-Site` must
  not be `cross-site` → else 403 `invalid-origin`.
- `X-Cubby-Session` must equal the session token → else 401
  `unauthorized`.

`GET /api/health` is only Host-guarded.

### `POST /api/propose`

Synchronous and read-only. Runs preflight, the inventory walk,
sensitivity classification, the memory read and one model call, and
returns the full `ProposedPlan`.

Request: `{ "folder": "/absolute/path" }`.

Response (200): a `ProposedPlan`. Every number describes the folder as it
is now; nothing has moved.

```json
{
  "inventory": {
    "fileCount": 143,
    "nestedFiles": 120,
    "folders": 7,
    "duplicateNames": 4,
    "skipped": 3
  },
  "categories": [
    { "name": "Invoices", "fileCount": 7, "sampleFiles": ["2024/receipt.pdf", "…"] },
    { "name": "Screenshots", "fileCount": 12, "sampleFiles": ["…"] }
  ],
  "sensitiveFiles": [
    { "id": "f3", "name": ".env", "path": ".env", "reason": "name match" },
    {
      "id": "f88",
      "name": "notes.txt",
      "path": "work/notes.txt",
      "reason": "contains PEM private key header"
    }
  ]
}
```

`sampleFiles` are original relative paths. `fileCount` includes sensitive
files.

Refusals (nothing was touched):

```json
{ "ok": false, "reason": "not-a-directory" | "refused-system-path" | "not-found" | "outside-allowed-root" | "protected-folder" }   // 400
{ "ok": false, "reason": "too-many-files", "fileCount": 501 }                                                                       // 400
{ "ok": false, "reason": "recovery-needed", "runs": [{ "journal": ".cubby/journal/….jsonl", "items": [{ "from", "to", "message" }] }] } // 409
{ "ok": false, "reason": "model-failed", "message": "…" }                                                                           // 502
{ "ok": false, "reason": "no-model" | "internal-error", "message": "…" }                                                            // 500
```

The server keeps the full plan (file ids with paths and fingerprints,
category → file ids, sensitive ids, walked directories) in a single-slot,
in-process store. Every `/api/propose` clears the slot first.

### `POST /api/execute` (SSE)

Validates the whole plan against the live folder, then opens an SSE
response and streams the operations.

Request (sensitive decisions are keyed by file id):

```json
{
  "renames": { "Invoices": "Receipts" },
  "sensitiveDecisions": {
    "f3": { "action": "leave" },
    "f88": { "action": "move", "category": "Receipts" }
  }
}
```

Refusals before any mutation:

- 409 `no-pending-plan`, 409 `run-in-flight`.
- 409 `stale-plan` `{ name }` — the folder no longer passes pre-flight or
  resolves elsewhere, or a source changed since the proposal.
- 400 `unknown-category`, `invalid-category-name` `{ name, detail }`,
  `unknown-sensitive-file`, `invalid-decision`, `unknown-target-category`,
  `category-path-blocked` (the category path is a file or a symlink).

On success: HTTP 200 with `Content-Type: text/event-stream`. The plan is
consumed. Event types:

- `tool_started` `{ callId, tool, arguments }` — `tool` is
  `create_subdirectory`, `move_file` or `remove_empty_subdirectory`.
- `tool_finished` `{ callId, ok, status, durationMs, result?, error? }` —
  `status` is `ok`, `partial`, `failed` or `skipped`; `ok` is true only
  for `ok`.
- `run_finished`:

```json
{
  "ok": false,
  "status": "completed" | "cancelled" | "failed" | "partial",
  "reason": "cancelled" | "tool-error" | "partial-move" | "journal-unavailable" | "internal-error",
  "moved": 41,
  "alreadyInPlace": 3,
  "folders": 4,
  "foldersRemoved": 2,
  "sensitiveHandled": 1,
  "durationMs": 812,
  "memorySaved": false,
  "warning": "Categories were not saved for next time: …",
  "journal": ".cubby/journal/….jsonl",
  "failure": { "from": "a.txt", "to": "Files/a.txt", "error": "…" },
  "recovery": [{ "from": "b.txt", "to": "Files/b.txt", "message": "…" }]
}
```

`ok` is true only for `completed`. `moved` counts fully completed moves
only. If the journal cannot be created, the run ends `failed` /
`journal-unavailable` with zero mutations.

### `POST /api/cancel`

Request: `{}` (there is only ever one run). Response:
`{ "ok": true }` or 404 if no run is in flight. The active run's
`AbortController` is tripped; the run stops before the next operation,
already-moved files stay moved, the journal records every completed
operation, no memory is written, and the `/api/execute` stream ends with
`run_finished { status: "cancelled", reason: "cancelled" }`.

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

**Running: reading + analyze.** A "Thinking" hero says Cubby is reading
the folder and that nothing moves yet.

**Live log rows.** Each tool call appears as it happens; the card grows
downward with a 150 ms fade-in and a 4 px Y translation. A `partial` or
`failed` row is marked in the semantic red with its reason underneath; a
kept (non-empty) folder in cleanup is a muted `skipped` row.

**Plan review.** A card titled "Here's the plan." with the line "Nothing
has moved yet." Its receipt row shows what the inventory found — files in
subfolders, subfolders that will be tidied if emptied, and duplicate names
that will be kept as `name (2)` — never past-tense counts of work not
yet done. Each category is a row:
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

**Done.** A short line matching the run status (F11): "Moved 19 files
into 2 folders in 4.2 s.", "Cancelled. …", "Something stopped the run
after …" or "Stopped after … one file was only partly moved." The eyebrow
reads _Done_ only for a completed run, _Stopped_ otherwise. A partial run
adds a red recovery block (`role="alert"`) listing each affected source
and destination and the journal path. Below, a muted "View activity"
disclosure reveals the full log. One **Organize another folder** button
returns to Rest.

**Error.** Any pre-flight failure shows inline under the folder input,
with a short line and no stack trace. A plan the server refuses at
confirm time (stale, unsafe name) returns to Rest with the reason and the
promise that nothing moved. A mid-run failure ends in the Done state with
the matching status (F11).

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

- The inventory is read-only, assigns stable ids, keeps duplicates
  distinct, and skips hidden/reserved directories, nested repositories,
  system files and symlinks.
- Proposal makes zero filesystem mutations on success, provider failure,
  invalid response and timeout (proved by a full tree snapshot), never
  shows sensitive files to the model, and refuses an ambiguous folder.
- The execution plan rejects malicious renames, stale sources, symlinked
  or blocked category paths, and authorizes cleanup only for walked
  folders the plan empties.
- `moveFile` returns `moved` / `partial` / `failed` under deterministic
  fault injection of `link`, `unlink` and `copyFile`.
- The executor never counts or reports a partial move as a success,
  halts on it, journals every intent and outcome, survives a SIGKILL
  mid-run (child-process test), records cancellation accurately, keeps
  completed moves when the memory write fails, and moves nothing without
  a journal.
- Memory and journal refuse to read or write through symlinks.
- The HTTP guard: loopback bind, 401 without/with a wrong token, 403 for a
  foreign Origin, cross-site fetch or non-loopback Host.
- Category names: every malicious case is rejected.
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
- Generating then rejecting, or abandoning, a proposal leaves the folder
  byte-for-byte unchanged.
- Nested duplicates are preserved, a nested sensitive file and a nested
  repository stay put, emptied folders are removed.
- Unauthenticated API calls get 401; a folder outside the approved roots
  and a repository are refused; a malicious category name moves nothing.
- A real partial move (read-only source folder) is reported as partial,
  halts the run and blocks the next proposal with recovery details.
- Dark mode and light mode are visually consistent to a snapshot.

A deterministic model fixture (a stub that returns a canned plan) covers
every test except one live-model smoke test that is skipped unless
`OPENAI_API_KEY` is set.

## Open items

- STATUS.md rewrite — separate change.
- Local-model (Ollama) support — separate intent.
- Drag-reassign of files between categories — separate intent.
- Undo of a confirmed organize — separate intent.
