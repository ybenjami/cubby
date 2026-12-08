# Status

`docs/intent.md` says what Cubby is. `docs/SPEC.md` says the requirements
and the design. `docs/PLAN.md` sequences the work. This file tracks where
that work is.

The old CRM-era status that used to live here described a different
product and was flagged stale in `intent.md`. It has been replaced.

## Build progress

- **Phase 0, scaffold:** done.
- **Phase 1, scoped filesystem tools:** done.
- **Phase 2, flatten + delete-empty:** done.
- **Phase 3, sensitive classification:** done.
- **Phase 4, agent runtime + `POST /api/propose`:** done.
- **Phase 5, execute + SSE + cancel:** done.
- **Phase 6, UI (React, 1:1 with `docs/mockups/final.html`):** done.
- **Phase 7, end-to-end tests (Playwright):** done.
- **Phase 8, docs, README, final review:** done.
- **Phase 9, security and execution-reliability remediation:** done,
  awaiting review (uncommitted).

## What's in the repo now

### Phase 0 — scaffold

- Root `package.json` with npm workspaces `frontend/` and `server/`.
- Shared `tsconfig.base.json`; each workspace extends it.
- Root scripts: `npm run dev`, `npm run build`, `npm run typecheck`,
  `npm test`.
- `frontend/` — Vite 6 + React 19 + TypeScript. Blank Cubby page.
  Vite dev plugin prints `Cubby is running at http://localhost:5173`
  when the server binds.
- `server/` — Express 5 + TypeScript. `tsx` for dev, `esbuild` for the
  production bundle. One probe route, `GET /api/health`.
- Vite dev proxy: `/api/*` → `http://localhost:5174`. SSE-friendly
  (`ws: false`, default streaming). Verified end to end with
  `curl http://localhost:5173/api/health` returning `{ "ok": true }`.
- `.env.example` documents `OPENAI_API_KEY`, `MODEL_ID`, `CUBBY_MODEL`.
- `.gitignore` covers `node_modules`, `dist`, `.env`, `.cubby`,
  `coverage`, `.DS_Store`, `*.log`.

### Phase 1 — scoped filesystem tools

- `shared/scope-cases.json` — 12 reject cases (empty, null byte,
  backslash, drive letters, absolute path, parent escapes, leading /
  trailing / double slash) and 5 accept cases (root as `.`, simple
  file, nested, spaces, same-segment dot).
- `server/src/fs/scope.ts` — `prepareRoot(directory)` and
  `scope(root, input, { missingLeaf? })`. Rejects every structural
  class in the cases file; walks each intermediate segment and
  refuses symlink crossings. `missingLeaf: true` allows the last
  segment to be absent; intermediate parents must exist.
- `server/src/fs/tools.ts` — five pure Node callbacks matching the
  SPEC §Agent tool contract:
  - `listDirectory(root, path)` — filters symlinks out of the result.
  - `readFile(root, path)` — UTF-8 only via `TextDecoder({ fatal:
true })`, refuses anything larger than 4 KiB and anything not a
    regular file.
  - `createSubdirectory(root, path)` — refuses to overwrite an
    existing entry.
  - `removeEmptySubdirectory(root, path)` — refuses the root itself
    and non-empty directories.
  - `moveFile(root, from, to)` — `link` + `unlink`, non-overwriting.
    Falls back to an exclusive `copyFile` on `EXDEV`. Returns the
    partial-outcome shape from SPEC when `unlink` fails after a
    successful link.

### Phase 2 — flatten and delete-empty

_Superseded by Phase 9: flatten and delete-empty mutated the folder before
approval and were removed. Kept here as history._

- `server/src/fs/flatten.ts`:
  - `planFlatten(root)` walks the tree with each directory's entries
    sorted by code-point order, collects every regular file, and
    sorts the result by subpath for deterministic collision
    resolution. Names already at the root are pre-seeded in the
    "taken" set so a root `invoice.pdf` keeps its name and a
    subdirectory `invoice.pdf` becomes `invoice (2).pdf`. Collisions
    across multiple subdirs produce `(2)`, `(3)`, … in subpath
    order. Top-level dot-entries (both directories and files),
    `Thumbs.db`, symlinks and anything non-regular land in the
    `skipped` list with a typed reason.
  - `executeFlatten(root, plan, onMove)` applies each move through
    `moveFile` and reports progress.
- `server/src/fs/empty.ts` — `removeEmptyDirectories(root, onRemove)`
  walks bottom-up and removes every empty subdirectory except
  top-level dot-directories (which protects `.cubby/`, `.git/`,
  etc.). Symlinked directories are never followed or removed. The
  root is never removed. Returns both the removed list and the
  subdirs skipped as non-empty.
- `server/scripts/flatten-demo.ts` — dev CLI. `tsx
server/scripts/flatten-demo.ts <folder>` prints the plan;
  `--execute` applies it and then runs the empty-removal walk.
  Verified end-to-end on a tmp folder with a two-subdir collision
  and a `.cubby/` present.

### Phase 3 — sensitive classification

- `shared/sensitive-cases.json` — 13 sensitive-name cases
  (`.env`, `.env.*` variants, case-insensitive variants, `*.pem`,
  `*.key`, `id_rsa`, `credentials*`, `*secret*`, `*token*`) and 6
  innocent names; 7 content samples that look like secrets (PEM
  private key header, PEM RSA key, OpenAI-style key, Anthropic key,
  AWS access key id, GitHub personal access token, Slack bot token)
  and 5 innocent content samples that could trip a sloppy matcher
  ("sketchpad, tokenizer, secretariat — these contain substrings
  but no keys").
- `server/src/sensitive/names.ts` — `isSensitiveName(filename)`,
  pure, case-insensitive. Deliberately broad; false positives are
  surfaced to the user, not moved silently.
- `server/src/sensitive/content.ts` — `looksLikeSecret(text)` runs
  a short regex list (PEM header, Anthropic before OpenAI so
  `sk-ant-` is labelled correctly, AWS `AKIA…`, GitHub `gh?_…`,
  Slack `xox?-…`). Returns `{ hit: true, match: <name> }` or
  `{ hit: false }`.
- `server/src/sensitive/peek.ts` — `peekFile(root, path)` and a
  `PEEK_BYTES` export (4 KiB). Refusal for sensitive names is
  enforced **inside** `peekFile`, not at the call site, so a
  careless caller cannot accidentally read a credential file.
  Opens the file with `fs/promises.open`, reads the first
  `PEEK_BYTES`, and strict-decodes as UTF-8. When the file is
  larger than the peek window and a multibyte character straddles
  the boundary, the last 1–3 bytes are trimmed and the decode is
  retried before falling back to `not-utf-8`. Returns
  `{ text, encoding, truncated }` on success, or
  `{ unreadable: true, reason }` where reason is
  `sensitive-name` | `absent` | `not-regular` | `not-utf-8`.

### Phase 4 — agent runtime, `POST /api/propose`

- `ai@4.3.19`, `@ai-sdk/openai@1.3.24`, `zod@3.25.76` added as
  server dependencies.
- `server/src/agent/preflight.ts` — `preflightPath(folder)`. Both
  the user's pre-`realpath` input AND the resolved target are
  checked against a refusal list (`/`, `/etc`, `/System`,
  `/Library`, `/bin`, `/sbin`, `/usr`, `/var`, `/private`,
  `/private/etc` for the macOS `/etc` symlink, `C:\Windows`, `C:\
Program Files`, `$HOME`), plus prefix checks for their deep
  subtrees. Returns `{ ok: true, resolved }` or
  `{ ok: false, reason: 'not-a-directory' | 'refused-system-path' |
'not-found' }`.
- `server/src/agent/memory.ts` — `readMemory(root)` /
  `writeMemory(root, categories)`. Reads
  `<root>/.cubby/categories.json` with shape validation (anything
  malformed is treated as absent). Writes keep at most five
  examples per category. Only writeMemory is called in Phase 4
  context; Phase 5 writes on a successful execute.
- `server/src/agent/tools.ts` — `buildAgentTools(root, { onCall })`
  returns a record of five Vercel AI SDK `tool` objects named with
  SPEC's snake_case identifiers (`list_directory`, `read_file`,
  `create_subdirectory`, `remove_empty_subdirectory`,
  `move_file`). Each `execute` enforces scope and refuses
  sensitive-named files at this layer, not at the caller. These
  wrappers are inert in Phase 4 (propose uses `generateObject`)
  and go active in Phase 5 (execute loop).
- `server/src/agent/model.ts` — `getProductionModel()` picks
  `openai(MODEL_ID ?? 'gpt-4o-mini')` and errors if
  `OPENAI_API_KEY` is unset. Tests inject a mock directly; the
  route calls this helper.
- `server/src/agent/propose.ts` — the full flow:
  1. `preflightPath` for refused system paths.
  2. `prepareRoot`, then `planFlatten`.
  3. **500-file cap** enforced before `executeFlatten` runs — we
     refuse large folders without mutating anything.
  4. `executeFlatten` + `removeEmptyDirectories`.
  5. List the (now-flat) root; split files into sensitive (name
     match), content-sensitive (`looksLikeSecret` on the peek) and
     to-categorize.
  6. Load `.cubby/categories.json` if present as a prior-category
     hint.
  7. Call `generateObject({ model, schema, system, prompt })` with
     a Zod schema that enforces 1–15 categories, each with a short
     name and a non-empty files list.
  8. **Reconcile** the model output against reality — drop
     hallucinated filenames and sweep unassigned files into an
     "Other" category (coalesced with an existing one if the
     model already named it). The server is the final authority
     on the plan; the model proposes.
  9. Build the SPEC-shaped `preflightLog` + `categories` +
     `sensitiveFiles` response and a `StoredPlan` for Phase 5.
- `server/src/plans/store.ts` — `createPlanStore()` factory plus a
  module-level singleton `planStore`. Single-slot, in-process; no
  `planId` because there is only ever one pending plan (SPEC
  Concern 4).
- `server/src/routes/propose.ts` — `POST /api/propose`. Validates
  body, resolves the model, calls `propose`, stores the plan,
  returns the response. 400 on preflight refusal, 500 on missing
  key or unexpected error.
- `server/src/main.ts` — now mounts the propose router under
  `/api`.

### Phase 5 — execute, SSE stream, cancel

- `server/src/plans/runState.ts` — `createRunState()` factory and
  `runState` singleton. Tracks at most one active run with an
  `AbortController`; `begin` throws if a run is already active, so
  the route layer must consult `isActive()` first. Matches the
  "one user, one run" model from SPEC §Architecture.
- `server/src/agent/execute.ts`:
  - `validateExecuteRequest(stored, request)` — rejects a rename
    of an unknown category, a decision for an unknown sensitive
    file, and a move-to-category that does not exist in the plan
    (even after renames). `CONFIDENTIAL` is accepted as a target
    even when it isn't among the proposed categories; it is
    created on demand.
  - `buildFinalCategories(stored, request)` — applies renames
    (collisions merge), sorts files within each category for
    determinism, and attaches sensitive-file moves onto their
    chosen target.
  - `executeRun({ stored, request, signal, emit, now? })` —
    iterates the final categories in sorted order, emits
    `tool_started` / `tool_finished` pairs for each
    `create_subdirectory` and `move_file`, tolerates `EEXIST` on
    subdir creation (a prior partial run is a non-fatal state),
    and returns a `RunFinished` with the outcome. Honors the
    abort signal between tool calls so a cancel halts after the
    current operation. Writes
    `<folder>/.cubby/categories.json` only on a clean finish and
    excludes sensitive files from the memory examples. Injectable
    `now` for deterministic durations in tests.
- `server/src/routes/execute.ts` — `POST /api/execute`:
  - 409 `no-pending-plan` if the store is empty.
  - 409 `run-in-flight` if `runState.isActive()`.
  - Validates the body against the stored plan; 400 on failure.
  - Opens the SSE response with `Cache-Control: no-cache, no-
transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
  - Aborts on **client disconnect** via `res.on('close', ...)`
    (not `req.on('close', ...)` — Node fires the request close
    as soon as the body is fully read, which for a tiny POST
    happens before the loop even starts).
  - Clears the plan slot and the run slot in `finally`, and ends
    the stream.
- `server/src/routes/cancel.ts` — `POST /api/cancel`:
  - Trips the active controller via `runState.cancel()`.
  - 404 `no-active-run` if nothing is in flight.
- `server/src/main.ts` — exports `createApp()` and keeps the
  entrypoint-only `listen` behind an `import.meta.url ===
file://${argv[1]}` guard so tests can import the app without
  binding a port. Mounts propose, execute and cancel routers
  under `/api`.

### Phase 6 — React UI

- Workspace upgrade: `vitest` → `^3.0.0` so Vitest's bundled Vite
  matches the top-level `vite@6` and `defineConfig` with a `test`
  block typechecks. Frontend test deps added:
  `@testing-library/dom@^10.4`, `@testing-library/jest-dom@^6.6`,
  `@testing-library/react@^16.1`, `@testing-library/user-event@
^14.5`, `happy-dom@^15.11`.
- `frontend/vite.config.ts` folds the Vitest `test` block into
  the single Vite config (one plugin graph, no two-Vite type
  clash). Dev proxy forwards `/api/*` to port 5174 as before.
- `frontend/tests/setup.ts` wires `@testing-library/jest-dom`
  matchers + auto-cleanup between tests.
- `frontend/src/styles/tokens.css` — the design tokens from
  SPEC §Visual language and `docs/mockups/final.html`. Variable
  names match the mockup: `--bg`, `--surface`, `--r-chip`,
  `--r-s`, `--r-m`, `--r-l`, `--accent`, `--sensitive`, …
- `frontend/src/styles/app.css` — the rest of the mockup's
  cascade ported for component class names (`header`, `.hero`,
  `.folder-input`, `.folder-chip`, `.receipt`, `.section-head`,
  `.cats`, `.cat`, `.sens-wrap`, `.sens-card`, `.bottombar`,
  `.ghost`, `.primary`, `.livelog`). Includes the one-restrained-
  spatial-gesture radial bloom on `body::before`.
- `frontend/src/icons/Sprite.tsx` — the six-symbol inline SVG
  sprite (i-cubbies, i-folder, i-receipt, i-image, i-package,
  i-file, i-dots), plus a `categoryGlyphId(name)` helper that
  picks the right glyph by category name.
- `frontend/src/types.ts` — API shapes mirroring the server:
  `ProposedPlan`, `ProposedCategory`, `SensitiveFile`,
  `PreflightLog`, `SensitiveAction`, `ToolStarted`,
  `ToolFinished`, `RunFinished`, `ExecuteEvent`.
- `frontend/src/api.ts` — `propose(folder)`, `executeStream(req,
signal)` as an `AsyncGenerator<ExecuteEvent>` reading SSE via
  `fetch` (EventSource can't POST), and `cancel()`.
- `frontend/src/state.ts` — the pure reducer. States are
  `rest → proposing → review → executing → done` with an Error
  overlay via `kind: 'rest'` + an `error` slot. Actions:
  `SET_FOLDER`, `START_PROPOSE`, `PROPOSE_OK`, `PROPOSE_ERR`,
  `RENAME`, `DECIDE`, `START_EXECUTE`, `EVENT`,
  `MARK_CANCELLING`, `EXECUTE_ERR`, `START_OVER`. Helpers
  `displayName(renames, original)` and `reviewSummary(state)`
  centralize derived values.
- `frontend/src/useOrganize.ts` — the hook composing the reducer
  with imperative handlers (`organize`, `rename`, `decide`,
  `confirm`, `cancelRun`, `startOver`). Translates propose
  failures into user-readable messages (`"That folder doesn't
exist."`, `"Cubby won't touch system folders."`, `"Too many
files (501). Pick a smaller folder."`, …).
- `frontend/src/components/` — one role per file:
  - `Header.tsx` — the cubby mark + wordmark + tagline.
  - `RestView.tsx` — folder input + Organize button.
  - `HeroCard.tsx` — Review state's eyebrow + h1 + folder chip
    - receipt row.
  - `CategoryCard.tsx` — inline-editable category name,
    per-category glyph, file count, up to 5 sample pills.
  - `SensitiveCard.tsx` — file name + reason tag + choice
    pills (Leave + Move to each category + CONFIDENTIAL).
    Uses sr-only radios so keyboard focus still lands on the
    pill labels.
  - `BottomBar.tsx` — summary line + Start over + primary
    confirm.
  - `LiveLog.tsx` — folds `tool_started`/`tool_finished` into
    one-row-per-call list with running / ok / error status,
    sticky-bottom auto-scroll.
  - `ReviewView.tsx`, `ExecutingView.tsx`, `DoneView.tsx` —
    top-level view compositions.
- `frontend/src/App.tsx` — sprite + Header + a view dispatched
  by `state.kind`. Attaches a global `⌘↵` / `Ctrl+↵` handler
  that calls `organize()` from Rest and `confirm()` from Review.

### Phase 7 — End-to-end tests (Playwright)

- `server/src/agent/model.ts` — `CUBBY_MODEL=fixture` hook.
  When set, `getProductionModel()` returns a
  `MockLanguageModelV1` that parses the propose prompt,
  extracts the file list, and emits one category called
  `"Files"` containing every eligible file. Skips the
  `OPENAI_API_KEY` check so the whole app can run offline.
- `playwright.config.ts` — testDir `./e2e`, 1440 × 960 viewport
  at 2× DPI, `fullyParallel: false`, `workers: 1` (the
  single-slot plan + run store can't support concurrent tests
  against one server). Honors `CUBBY_TEST_WORKERS` per
  `AGENTS.md`. The `webServer` runs `npm run dev` with
  `CUBBY_MODEL=fixture` and an empty `OPENAI_API_KEY` so the
  real key (if present in the parent shell) stays out of the
  test process. `reuseExistingServer: false` — tests always
  start fresh.
- Root `npm` scripts split into `test:unit`, `test:e2e`, and a
  `test` that chains them.
- `e2e/helpers.ts` — tiny shared helpers (`seedFolder`,
  `typeFolder`, `startOrganize`, `waitForReview`,
  `confirmPlan`, `waitForDone`) so each spec reads like a
  recipe.
- `e2e/01-refused.spec.ts` — 3 tests: `/etc` returns
  "won't touch system folders"; a non-existent absolute path
  returns "doesn't exist"; a relative path is rejected inline
  without calling the server.
- `e2e/02-happy.spec.ts` — seed 3 files in nested subdirs →
  type folder → Organize → Review → Confirm → Done shows
  "Moved 3 files into 1 folders", and the three files live
  inside `Files/` on disk.
- `e2e/03-repeat.spec.ts` — run Organize twice. After round 1
  the memory file lists `[{ name: "Files", examples: [...] }]`.
  Round 2 (with one extra seeded file) still shows a single
  `Files` category at review and leaves the same memory shape.
- `e2e/04-rename.spec.ts` — seed 2 files, Organize, rename
  `Files` → `Keeps` inline at review, Confirm, then `Keeps/`
  exists on disk and `Files/` does not.
- `e2e/05-sensitive.spec.ts` — seed with `.env`, Organize, the
  sensitive block lists `.env` with the `Leave in place` pill
  carrying the `.on` class by default; Confirm leaves `.env`
  at the root and moves the ordinary file into `Files/`.
- `e2e/06-cancel.spec.ts` — seed 400 files; Organize, Confirm,
  then as soon as the live log shows the first tool row, fire
  `POST /api/cancel` from the page context. The server returns
  either 200 (we won the race) or 404 (run had already
  finished); both outcomes are valid. The run ends in the Done
  state either way and the heading starts with "Cancelled" or
  "Moved".
- `e2e/07-visual.spec.ts` — seed 10 files, take the review
  state and screenshot `main.page` at 1440 × 960 to
  `e2e/__artifacts__/plan-review.png`. The screenshot is the
  stable visual baseline for the implementation.
  `docs/mockups/final.html` is the design reference, not a
  pixel baseline — pixel-matching between hand-crafted HTML
  and a React render across fonts and anti-aliasing is
  fragile; the baseline captures what Cubby actually paints.

### Phase 8 — Docs, README, polish

- Root `README.md` — non-technical install-and-use guide.
  Node 24, put `OPENAI_API_KEY` in `.env`, `npm install`,
  `npm run dev`, open `http://localhost:5173`. Covers "what
  Cubby refuses to do" and "where your data lives" (the
  `.cubby/categories.json` memory file).
- `.gitignore` extended with `e2e/__artifacts__/`,
  `test-results/`, `playwright-report/`.
- This `STATUS.md` is the final record.

### Phase 9 — security and execution-reliability remediation

Three findings from an architectural review, fixed in place:

- **Proposal was not read-only (critical).** `propose` flattened the
  folder and deleted empty directories before asking the model, so a
  model failure or a rejected plan left the folder changed and nested
  sensitive files were moved before classification. Now
  `fs/inventory.ts` builds a virtual inventory (original paths, stable
  ids, fingerprints); the model assigns ids; `agent/executionPlan.ts`
  validates the whole plan against the live folder before anything
  moves; files move once, straight to their destination; emptied
  folders are removed only after a completed run. `fs/flatten.ts`,
  `fs/empty.ts` and `scripts/flatten-demo.ts` are deleted.
- **Incomplete security boundary (critical).** The API binds to
  `127.0.0.1`; `http/guard.ts` enforces loopback `Host`, trusted
  `Origin`, no cross-site fetch, and a per-process session token on
  every filesystem route. Preflight is an approved-root allowlist
  (`CUBBY_ALLOWED_ROOTS`, default home) plus protected folders.
  `scope()` reserves `.cubby` / `.git`. Category names are validated
  (`fs/categoryName.ts`). Memory goes through no-follow, exclusive,
  atomic helpers (`fs/metadata.ts`).
- **Partial moves reported as success (high).** `moveFile` returns a
  `moved` / `partial` / `failed` union; the executor handles it
  exhaustively, halts on partial, never counts it, writes an fsynced
  journal (`agent/journal.ts`), and keeps completed moves when the
  memory write fails. Propose refuses a folder with an ambiguous run.

## Tests

**Current (Phase 9):** `npm run check` green — server 280 passed + 1
skipped (live smoke) across 16 files, frontend 82 across 6 files,
Playwright 17 across 11 specs. Coverage: server 97 % lines / 90.7 %
branches, frontend 97.8 % lines / 86.6 % branches. The per-file notes
below describe the Phase 1–8 suites; Phase 9 added
`inventory`, `categoryName`, `executionPlan`, `journal` and
`http-guard` tests, rewrote `execute`, `propose`, `memory`,
`preflight` and the route tests, and added e2e specs 08–11.

**Phase 8 snapshot:**

`npm test` runs `tsc --noEmit` across both workspaces, then Vitest in
each.

End-to-end: **9 / 9** Playwright specs across 7 files (7.1 s).
Frontend: **21 / 21** across 2 files.
Server: **144 passed, 1 skipped (live-model smoke)** across ten files.
Grand total: **174 passed, 1 skipped** in about 11 seconds on a
10-core Mac — well under the Phase 7 three-minute budget.

**Server (Vitest).**

- `tests/scope.test.ts` — 22 tests: every entry in
  `shared/scope-cases.json`, symlink crossing, `.` resolves to
  root, existing file, missing-leaf flag, non-directory root.
- `tests/tools.test.ts` — 14 tests: list, read (UTF-8 success, >4
  KiB refused, non-UTF-8 refused, directory refused), create (plus
  overwrite refused), remove-empty (plus non-empty refused, root
  refused), move (success, overwrite refused, into subdir, non-
  regular source refused).
- `tests/flatten.test.ts` — 11 tests: empty plan on a flat tree;
  basic move; two- and three-way collisions; collisions with an
  existing root file; determinism across two planning runs; dot-
  directory and dot-file skipped at top level; `Thumbs.db`
  skipped; symlink skipped; `executeFlatten` moves exactly the
  planned files; `.cubby/` is never written into; integration
  test on a 20-file tree in four subdirs ends with every file at
  the root.
- `tests/empty.test.ts` — 7 tests: lone empty removed; nested
  empties removed bottom-up in the right order; directories with
  files left alone; `.cubby/` left alone even when empty; other
  top-level dot-directories (`.git/`) left alone; symlinked
  directories not traversed or removed; root itself never
  removed.
- `tests/sensitive.test.ts` — 40 tests: every entry in
  `shared/sensitive-cases.json` (name matches + non-matches,
  content matches + non-matches); Anthropic keys are labelled
  Anthropic not OpenAI; `peekFile` reads a small UTF-8 file in
  full, truncates past 4 KiB, handles a multibyte character
  straddling the peek boundary, refuses sensitive names without
  reading, returns `absent` for missing files, refuses
  directories, refuses non-UTF-8 content.
- `tests/preflight.test.ts` — 13 tests: refuses `/`, `/etc`,
  `/System`, `/usr`, `/bin`, `/private/etc/hosts`, the user
  home directory; refuses non-string, empty, and relative input;
  returns `not-found` for a non-existent absolute path and
  `not-a-directory` when pointed at a file; accepts a normal
  tmp subdirectory.
- `tests/memory.test.ts` — 6 tests: absent memory reads as
  `null`; round-trip of a two-category list; `.cubby/` is
  created on write; examples are trimmed to five on write;
  malformed JSON reads as `null`; missing `name`/`examples` and
  empty names are dropped.
- `tests/propose.test.ts` — 11 tests (10 run, 1 skipped unless
  `OPENAI_API_KEY` is set): refuses a non-existent folder;
  refuses 501 files with `{ reason: 'too-many-files',
fileCount: 501 }`; accepts exactly 500; happy path returns
  the SPEC-shaped `preflightLog` + categories + sensitiveFiles;
  sensitive-named files land in `sensitiveFiles` and never in a
  category; content-sensitive files are caught by the peek; the
  reconciler appends omitted files to "Other"; the reconciler
  drops hallucinated filenames; an empty folder returns an
  empty plan without invoking the model (proved by a model
  that would throw if called); a prior `.cubby/categories.json`
  survives the flow. The live smoke test exercises
  `openai('gpt-4o-mini')` against a 3-file demo and asserts at
  least one category comes back — skipped unless an API key is
  present.
- `tests/execute.test.ts` — 16 tests covering validation,
  final-category assembly and the full run loop: validation
  rejects unknown categories / unknown sensitive files /
  unknown target categories and accepts CONFIDENTIAL as a
  special target; rename respects the validation of the
  sensitive target; `buildFinalCategories` merges collisions,
  sorts files alphabetically, and applies sensitive moves;
  happy path creates subdirs in sorted order (`Images`,
  `Notes`, `Receipts`), moves files, and writes the memory
  file; `EEXIST` on a pre-existing category subdir is
  tolerated; renames are applied before moving; CONFIDENTIAL
  receives sensitive moves; "leave" leaves the file at root and
  memory excludes it; mid-run cancellation halts after the
  current call and files already moved stay moved; cancelling
  before the loop even starts writes no memory file.
- `tests/execute-route.test.ts` — 5 integration tests against
  the real Express app on an ephemeral port via Node's built-in
  `fetch`: 409 `no-pending-plan` with no stored plan; 409
  `run-in-flight` with the slot occupied; 404 `no-active-run`
  for cancel when nothing is in flight; happy-path SSE stream
  arrives in order, ends with `run_finished { ok: true }`, the
  plan + run slots clear, and the memory file lands on disk;
  mid-run cancel via `POST /api/cancel` returns 200 and the
  stream ends with `run_finished { ok: false, reason:
"cancelled" }`, some files move, and no memory file is
  written.

**Frontend (Vitest + happy-dom + React Testing Library).**

- `tests/state.test.ts` — 18 pure-reducer tests: initial state;
  SET_FOLDER only in rest; propose round-trip (START_PROPOSE,
  PROPOSE_OK with default `"leave"` decisions, PROPOSE_ERR with
  message, ignored PROPOSE_OK outside proposing); RENAME adds,
  clears on identity-rename, clears on empty name; DECIDE
  updates one file's decision; execute flow carries plan /
  renames / decisions, appends events, transitions on
  run_finished, MARK_CANCELLING gated to executing, EXECUTE_ERR
  drops to rest with the message; START_OVER returns to rest
  from any state; `displayName` + `reviewSummary` helpers count
  categories and file totals correctly across renames and
  sensitive-move decisions.
- `tests/ReviewView.test.tsx` — 3 component tests: the hero
  line, the three receipt numerics, the "Cubbies" section head
  and the correct "Confirm and move N files" primary label are
  all present; every category card shows its current
  (post-rename) name; the sensitive block renders every flagged
  file with its current decision checked, and `notes.txt`
  resolves to the `CONFIDENTIAL` option when seeded that way.
  (The dark-mode PlanReview visual lives in Phase 7's
  Playwright suite.)

**End-to-end (Playwright, Chromium).** `e2e/01-refused` through
`e2e/07-visual`: 9 tests, 7.1 seconds, workers=1 against a fresh
`npm run dev` instance with `CUBBY_MODEL=fixture`.

## Verified

- `npm install && npm test` — green from a clean clone.
- `npm run dev` starts both workers. Vite prints the branded URL,
  Express listens on 5174, `GET /api/health` returns 200 both
  directly (`:5174`) and through the proxy (`:5173`).
- `POST /api/propose` smoke-tested against a hand-built tmp
  folder with a `.env`, a notes file and a receipt in a subdir:
  flatten + delete-empty ran, `/etc` was refused with
  `refused-system-path`, and a bogus `OPENAI_API_KEY` produced a
  clean `internal-error` with the provider's message surfaced in
  JSON. No stack traces.
- `POST /api/execute` smoke-tested with `curl -N` against a
  seeded plan store: nine SSE events arrived in order
  (`create_subdirectory` pair, three `move_file` pairs,
  `run_finished { ok: true, moved: 3, folders: 1, durationMs: 4 }`),
  the `Files/` subdir was created, the three files landed in it,
  and `.cubby/categories.json` was written with the three
  examples. `POST /api/cancel` on a quiescent server returned
  `{"ok": false, "reason": "no-active-run"}` as 404.
- Phase 6 UI smoke: `npm run dev` brought both workers up, Vite
  served `index.html` with the "Cubby" title, `/src/main.tsx`
  transformed (200, ~2 KB), no error lines in the dev log.
  Playwright captured the Rest state and the Review state at
  1440 × 960 (fetch patched in-page to serve a 5-category plan
  with 2 sensitive files); both render on the mockup's dark
  palette with system-blue CTA + glow, the 2-column category
  grid plus a full-width "Other", the sensitive block in red
  with correct choice pills, and the `Confirm and move 141
files` primary — no material drift from
  `docs/mockups/final.html`.
- Phase 7 end-to-end: `npm test` runs typecheck → Vitest (both
  workspaces) → Playwright serially. 174 passed + 1 skipped,
  about 11 seconds total on a 10-core Mac. The Playwright
  baseline screenshot shows the dark cubby mark, "REVIEW"
  eyebrow with the blue status dot, "Here's your plan."
  headline, folder chip with a 10-file counter, zero empty
  folders / zero collisions, a single `Files` cubby with 5
  sample pills visible (`CleanShot 2026-10-01.png`,
  `Figma.dmg`, `Rectangle.zip`, `Screen Recording.mov`,
  `cat.gif`), and the `Confirm and move 10 files` primary with
  the accent glow.
- Phase 8 clean clone: `npm install && npm test` on this
  checkout completes with every test green; the README's
  single documented command (`npm run dev`) prints
  `Cubby is running at http://localhost:5173`.

## Next

The MVP is built and its automated tests pass. From here, the
remaining work is **not in this plan** and lives in separate
intents:

- A `/code-review` pass of the whole branch against
  `docs/REVIEW.md`.
- The `STATUS.md` rewrite path noted in SPEC Concern 10 (now
  moot — this file describes Cubby).
- Open-items from `docs/intent.md`: sign-in and multi-user,
  undo of a confirmed organize, local-model (Ollama) support,
  mobile layout polish, internationalization, and a light
  theme.
- Deployment. Cubby is a local-only tool by design; a hosted
  version would require every one of the items above, starting
  with sign-in.
