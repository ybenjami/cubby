# Build plan: Cubby

This plan sequences the work described in `docs/SPEC.md` and
`docs/intent.md` into a Phase 0 scaffold plus eight build phases. Each
phase ends with `npm test` green and a short entry in
`docs/STATUS.md`. Phases are planning units, not single commits — each
should land as a small series of reviewable changes per
`docs/STANDARDS.md` and `docs/REVIEW.md`.

No code is written until the open questions below are resolved.

## Decisions (resolved before Phase 0)

1. **API shape — 3 endpoints.** `POST /api/propose` (synchronous;
   folds preflight + inventory + propose; read-only since Phase 9),
   `POST /api/execute` (SSE stream of tool-call events; accepts
   renames and sensitive decisions in the body), `POST /api/cancel`
   (explicit cancel — single-slot, no `runId`). SPEC §Architecture
   and §Data contracts are updated to match.
2. **Server framework — Express.** Not Hono. This never deploys to
   a production host, so Express's familiarity and ecosystem beat
   Hono's streaming ergonomics. SSE in Express is a few lines of
   `res.writeHead` + `res.write`.
3. **Dev port layout.** Vite 5173 (browser), Node 5174 (API). Vite
   dev proxy forwards `/api/*` → `:5174`, SSE included
   (`changeOrigin: true`). In prod, Node 5174 serves
   `frontend/dist` plus `/api` from the same origin; Vite is out of
   the loop.
4. **Deterministic model fixture.** Use `MockLanguageModelV1` (from
   `ai`'s testing exports) as the provider in Vitest and Playwright.
   One live smoke test is skipped unless `OPENAI_API_KEY` is set. SPEC
   §Testing plan already names this; this plan pins the API.

## Open items (not blocking)

- **STATUS.md rewrite.** Separate change per SPEC Concern 10. Not
  owned by this plan.

## Strategy

- Grow outward: scoped filesystem primitives → classification → agent
  → execute loop → UI → e2e.
- Tests are written **with** the code, not after. SPEC §Testing plan is
  the contract; if a scenario named there is missing by end of Phase 7,
  the plan did not finish.
- The UI is built last, once the API it talks to is stable. Nothing
  about the UI should be mocking its own server.
- Every phase defines a **done-when** check a reviewer can verify
  without reading the whole diff.

## Target repo layout

```
cubby/
  package.json           — root, npm workspaces
  tsconfig.base.json
  .env.example
  README.md
  frontend/              — Vite + React + TS (workspace)
    package.json
    vite.config.ts
    src/
    tests/              — Vitest
  server/                — Node + TS
    package.json
    src/
      main.ts            — Express app
      routes/
      agent/             — Vercel AI SDK integration
      fs/                — scoped filesystem tools
      sensitive/         — classification
    tests/              — Vitest
  shared/                — tiny JSON used by both sides
    scope-cases.json
    sensitive-cases.json
  e2e/                   — Playwright Test
  docs/                  — intent, SPEC, PLAN, STATUS, STANDARDS, REVIEW, TECH_STACK, mockups/
```

## Phases

### Phase 0 — Scaffold

**Goal.** `npm run dev` starts Vite + Node together and prints the URL.
`npm test` runs an empty harness green.

**Work.**

- Initialize root `package.json` with workspaces `["frontend", "server"]`.
- `frontend/`: Vite + React + TypeScript. Blank "Cubby" page.
- `server/`: TypeScript, Express, `tsx` for dev, `esbuild` for prod bundle.
- Shared `tsconfig.base.json`; both workspaces extend it.
- Root npm scripts:
  - `dev` — starts server (watch) and frontend (dev) in parallel; prints
    `Cubby is running at http://localhost:5173`.
  - `build` — typechecks, builds frontend to `frontend/dist`, bundles
    server to `server/dist`.
  - `test` — `tsc --noEmit`, Vitest on both workspaces, Playwright
    (no tests yet → exit 0).
- Vite dev proxy: `/api/*` → `http://localhost:5174`, SSE enabled.
- `.env.example` documents `OPENAI_API_KEY`, `MODEL_ID`
  (default `gpt-4o-mini`), `CUBBY_MODEL` (CI fixture flag).

**Done when.**

- `npm install && npm run dev` on a clean clone prints the URL and
  shows a blank page with no console errors.
- `npm test` exits 0 with an empty suite.

### Phase 1 — Scoped filesystem tools (no agent)

**Goal.** The five tools SPEC lists exist as pure Node callbacks with
all scope checks and full unit coverage. No HTTP, no agent.

**Work.**

- `server/src/fs/scope.ts` — port the pattern from the
  `openworker-harness-builder` skill's `file-tools.mjs`: reject empty,
  null-byte, backslash, drive-letter, absolute, `..`, out-of-root and
  symlink-crossing paths.
- `server/src/fs/tools.ts` exports:
  - `listDirectory(root, path)`
  - `readFile(root, path)` — UTF-8 only, ≤ 4 KiB
  - `createSubdirectory(root, path)`
  - `removeEmptySubdirectory(root, path)`
  - `moveFile(root, from, to)` — `link` + `unlink`, non-overwriting;
    returns the partial-outcome shape from SPEC §Agent tool contract
    when `unlink` fails after a successful `link`.
- `shared/scope-cases.json` — every rejection case the scope function
  must catch. Imported by both frontend and server tests.

**Tests.**

- Every entry in `scope-cases.json` rejects.
- `moveFile` refuses overwrite; succeeds across same-fs dirs.
- `readFile` refuses non-UTF-8 and files > 4 KiB.
- `removeEmptySubdirectory` refuses non-empty.

**Done when.** No FS tool reaches a path outside the root under any
input in the shared cases file.

### Phase 2 — Flatten and delete-empty (deterministic, no agent)

**Goal.** SPEC F3 and F4 — flatten the folder and delete empties —
work and are reproducible.

**Work.**

- `server/src/fs/flatten.ts`:
  - `planFlatten(root)` walks subdirs, sorts by original subpath,
    returns `[{ from, to }, …]` with collisions resolved to
    `name (2).ext`, `name (3).ext`.
  - `executeFlatten(root, plan, onMove)` applies the plan.
  - Skips `.cubby/` and every top-level dot-directory, symlinks and
    device files; records skipped entries for the UI log.
- `server/src/fs/empty.ts`:
  - `removeEmptyDirectories(root, onRemove)` walks bottom-up and
    `rmdir`s empties. Skips `.cubby/`.

**Tests.**

- Collision suffixes are deterministic across runs with the same input.
- `.cubby/` and dot-directories are never moved into or deleted.
- Non-regular files land in the skipped list, not errors.
- Integration: a hand-built tmp tree with 20 files in 4 subdirs ends
  flat with no empty dirs.

**Done when.** A one-off CLI (`server/scripts/flatten-demo.ts`) can
flatten a tmp folder and print the move log.

### Phase 3 — Sensitive classification

**Goal.** Pure functions identify sensitive files by filename and by a
bounded content peek.

**Work.**

- `server/src/sensitive/names.ts` — `isSensitiveName(filename)`
  matches the patterns in SPEC §F5 and Concern 1 (`.env`, `.env.*`,
  `*.pem`, `*.key`, `id_rsa`, `credentials*`, `*secret*`, `*token*`,
  case-insensitive).
- `server/src/sensitive/content.ts` — `looksLikeSecret(text)` runs a
  short regex list: PEM `-----BEGIN`, OpenAI `sk-…`, Anthropic
  `sk-ant-…`, AWS `AKIA…`, GitHub `ghp_…`. Takes up to 4 KiB.
- `server/src/sensitive/peek.ts` — `peekFile(root, path)` returns
  `{ text, encoding, truncated }` or `{ unreadable, reason }` for
  non-UTF-8 / too large / absent. **Refuses** files whose name
  `isSensitiveName` catches — enforced here, not at the call site.
- `shared/sensitive-cases.json` — every positive and negative case
  the classifier must get right.

**Tests.**

- Every case in `sensitive-cases.json` passes.
- `peekFile` refuses a sensitive-named file even when asked directly.

**Done when.** Classification is pure and dependency-free, and a
reviewer can verify behavior by reading the case file.

### Phase 4 — Agent runtime, propose endpoint

**Goal.** `POST /api/propose` returns a `ProposedPlan` matching SPEC
§Data contracts, using Vercel AI SDK + `gpt-4o-mini`. One synchronous
call folds preflight, flatten, delete-empty and propose together.

**Work.**

- `server/src/agent/tools.ts` — wrap the Phase 1 FS tools as Vercel AI
  SDK `tool({ description, inputSchema, execute })` objects with the
  schemas in SPEC §Agent tool contract. The execute callback checks
  scope and `isSensitiveName` before each FS action.
- `server/src/agent/propose.ts`:
  - Pre-flight: refuse system paths (`/`, `/etc`, `/System`,
    `C:\Windows`, `C:\Program Files`, `os.homedir()` itself), count
    files (cap 500).
  - Run Phase 2 flatten + delete-empty.
  - Load `<folder>/.cubby/categories.json` if present.
  - Peek files whose names are not on the sensitive list.
  - Compose the system prompt (intent voice; include prior categories
    and sample filenames; mark sensitive candidates separately).
  - `generateText({ model: openai('gpt-4o-mini'), tools, maxSteps })`
    with structured output capturing the `ProposedPlan`.
- Route `POST /api/propose` returns `{ plan, sensitiveFiles,
preflightLog }`. Keeps the full plan in a single-slot in-process
  store (local app, one user).

**Tests.**

- Vitest with `MockLanguageModelV1` returning a canned plan — shape
  matches SPEC §Data contracts.
- Preflight rejects every refused-path case; accepts 500, rejects 501.
- Sensitive files appear only in `sensitiveFiles`, never in the
  file→category map.
- One live smoke test guarded by `it.skipIf(!process.env.OPENAI_API_KEY)`.

**Done when.** `curl -X POST /api/propose -d '{"folder":"…"}'` returns
a plan on a hand-built demo folder.

### Phase 5 — Execute, SSE stream, cancel

**Goal.** `POST /api/execute` runs the moves and the client can
observe each tool call live. `POST /api/cancel` stops it.

**Work.**

- `POST /api/execute` reads the pending plan from the single-slot
  store, validates renames and `sensitiveDecisions` against it,
  applies the renames, and opens an SSE response. On the response
  stream it emits SPEC's typed events as the server works through
  the plan: create subdirs → move files in deterministic order →
  handle sensitive files per the user's decision → `run_finished`.
- SSE in Express: `res.writeHead(200, { 'Content-Type':
'text/event-stream', 'Cache-Control': 'no-cache', Connection:
'keep-alive' })`, then `res.write('data: ' + JSON.stringify(ev) +
'\n\n')` per event.
- A run-state singleton holds the current `AbortController`.
  `/api/execute` returns 409 if a run is already in flight; it
  clears the slot on `run_finished` (whatever the reason).
- `POST /api/cancel` trips that controller's signal. The loop
  checks the signal before each tool call and ends the stream with
  `run_finished { ok: false, reason: "cancelled" }`. `/api/cancel`
  returns 404 if no run is in flight.
- On a successful `run_finished`, write
  `<folder>/.cubby/categories.json` per SPEC §F9 and §Data contracts
  (five examples per category; excludes sensitive files left in
  place).

**Tests.**

- Vitest with a mocked tool layer records every
  `tool_started` / `tool_finished` — order matches SPEC.
- `POST /api/cancel` mid-run halts after the current call;
  already-moved files stay moved; the stream ends with
  `reason: "cancelled"`.
- A second `POST /api/execute` while a run is in flight gets 409.
- `POST /api/cancel` with no active run gets 404.
- Memory write preserves rename edits and excludes sensitive files
  left in place.
- One integration test via `undici` confirms events arrive in order
  through a real HTTP response.

**Done when.** `curl -N -X POST /api/execute -d '{…}'` prints the
live move log; `curl -X POST /api/cancel` cuts a run short; the
memory file lands on disk after a clean finish.

### Phase 6 — UI (React, 1:1 with `final.html`)

**Goal.** The browser implements the plan-review flow matching
`docs/mockups/final.html` and SPEC §UI design.

**Work.**

- Lift the design tokens from SPEC §Visual language into
  `frontend/src/styles/tokens.css` (CSS custom properties). Variable
  names match `final.html` exactly (`--bg`, `--surface`, `--r-chip`,
  `--r-s`, `--r-m`, `--r-l`, `--accent`, `--sensitive`, …).
- Icon sprite from `final.html` goes into
  `frontend/src/icons/sprite.tsx` and is imported once at the app root.
- Small components, one role each: `FolderInput`, `HeroCard`,
  `CategoryCard`, `SensitiveCard`, `BottomBar`, `LiveLog`.
- State machine in one hook, `useOrganize()`:
  Rest → Running (propose) → PlanReview → RunningMoving → Done.
  Error is a cross-state overlay.
- SSE consumer (`EventSource`) dispatches typed events into the
  machine.
- Inline-only rename on category names; no add / remove in v1.
- Keyboard: `⌘↵` / `Ctrl+↵` triggers Confirm from PlanReview.

**Tests (Vitest).**

- Each state transition is a unit test.
- `useOrganize()` dispatches correctly on a replayed event sequence.
- Renders a snapshot of the PlanReview state with seeded data and
  compares against `docs/mockups/final.html` at 1440 × 960.

**Done when.** `npm run dev`, typing a demo folder, clicking
Organize, confirming the plan, watching every file land — zero
material drift from the mockup at 1440 × 960.

### Phase 7 — End-to-end tests (Playwright)

**Goal.** Every scenario in SPEC §Testing plan runs in CI.

**Work.**

- Playwright config starts the app itself (Phase 0 script).
- `CUBBY_MODEL=fixture` env flag swaps the OpenAI provider for
  `MockLanguageModelV1` at app boot.
- Scenarios (one file each under `e2e/`):
  - Happy path on a seeded tmp folder.
  - Repeat run reuses `.cubby/categories.json` and proposes no new
    categories.
  - Rename at review is reflected in the created folder name.
  - Sensitive prompt blocks auto-move until the user decides.
  - Cancel mid-run stops after the current tool call.
  - Refused paths (`/etc`, home dir, 501 files).
  - Dark-mode visual snapshot of PlanReview.
- Honor `CUBBY_TEST_WORKERS` per `AGENTS.md`.

**Done when.** `npm test` runs all scenarios green in under three
minutes on a 10-core Mac. The visual snapshot matches `final.html`.

### Phase 8 — Docs, README, polish

**Goal.** The one-documented command works for someone who's never
seen the repo, and the review per `docs/REVIEW.md` finds nothing
Important.

**Work.**

- Short `README.md` at the root: install Node 24+, set
  `OPENAI_API_KEY`, `npm install`, `npm run dev`, open the URL.
- Update `docs/STATUS.md` with the current phase, test count and any
  review findings. Keep the historical CRM sections unless the
  separate STATUS rewrite has landed.
- Run `/code-review` on the whole branch per `docs/REVIEW.md`: bugs,
  security, matches SPEC, follows STANDARDS, undescribed code.
- Verify first-run flow on a clean clone one last time.

**Done when.** A non-technical reader can follow the README to the
URL and complete one Organize without further instruction.

### Phase 9 — Security and execution-reliability remediation

**Goal.** Close three architectural-review findings: the proposal
mutated the folder before approval (critical), the filesystem security
boundary was incomplete (critical), and partial moves were reported as
successes (high). SPEC Concerns 12–15 and F2–F11 describe the result.

**Work, in isolated increments.**

1. _Read-only proposal._ Replace flatten + delete-empty with a virtual
   inventory (`server/src/fs/inventory.ts`): original relative paths,
   stable ids, stat fingerprints. The model returns ids; the server
   reconciles. Delete `fs/flatten.ts`, `fs/empty.ts` and the flatten
   demo script. Execution plan (`agent/executionPlan.ts`) validates the
   whole plan against the live folder, picks non-overwriting destinations
   deterministically and authorizes post-run cleanup of emptied folders.
2. _Security boundary._ Bind to `127.0.0.1`; Host / Origin / session
   token guard (`server/src/http/guard.ts`, `GET /api/session`);
   approved-root allowlist with protected folders in preflight; reserved
   `.cubby` / `.git` segments in `scope()`; category-name rules
   (`fs/categoryName.ts`); memory through no-follow, exclusive, atomic
   metadata helpers (`fs/metadata.ts`); fingerprint re-checks right
   before each move.
3. _Execution reliability._ `moveFile` returns a `moved` / `partial` /
   `failed` union with injectable fs ops; the executor handles it
   exhaustively, halts on partial or failed, writes an fsynced journal
   (`agent/journal.ts`), keeps completed moves on memory failure, and
   propose refuses ambiguous folders with recovery details.
4. _UI._ Session token in the API client; review shows planned, not
   completed, work; sensitive cards keyed by id and show paths; live log
   marks partial rows; Done view per run status with a recovery block.

**Tests.** SPEC §Testing plan lists them. Fault injection is
deterministic: injected `link` / `unlink` / `copyFile` / journal /
memory failures in Vitest, a SIGKILLed child process for journal
durability, and a read-only source folder for a real partial move in
Playwright.

**Done when.** `npm run check` is green; every acceptance criterion in
the remediation brief maps to a passing test.

## Testing strategy (across phases)

- **Unit (Vitest).** Pure functions and small components. No network,
  no clock, no filesystem except tmp dirs.
- **Integration (Vitest).** The Express app exercised with `undici`
  against a loopback socket. Uses the model fixture.
- **End-to-end (Playwright).** Full browser-through-server flows,
  including SSE. Uses the model fixture by default; one opt-in live
  smoke runs when `OPENAI_API_KEY` is present.
- **Deterministic model fixture.** `MockLanguageModelV1` returns a
  canned sequence of tool calls per test. Fixtures live beside the
  test that uses them.

## Risks and mitigations

| Risk                                                                   | Mitigation                                                                                                  |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| SSE breaks through Vite dev proxy                                      | Pin Vite proxy config explicitly; one integration test runs through the proxy, not direct.                  |
| `link()` fails across filesystems (encrypted volumes, external drives) | Catch `EXDEV`; fall back to `copyFile` + `unlink`; log the fallback in the activity feed.                   |
| SF Pro unavailable off Apple → Inter fallback shifts headline metrics  | Re-measure display sizes with Inter present at Phase 6; accept minor shift or tune letter-spacing.          |
| `gpt-4o-mini` tool-calling latency > 20 s at 200 files                 | Measure in Phase 4; if slow, cut peek budget or move to `gpt-4o`. No silent fallback.                       |
| 500-file cap feels arbitrary to users                                  | Preflight error names the cap and the actual count so the user knows what to prune.                         |
| In-memory plan lost on server restart                                  | SPEC Concern 4 — deliberate. User restarts the flow.                                                        |
| Partial move after a crash                                             | Phase 9: fsynced execution journal; ambiguous runs block the next proposal; memory only on a completed run. |

## Out of scope (reaffirmed from SPEC §Scope)

- Sign-in, multi-user, audit log.
- Undo of a confirmed organize.
- Local models (Ollama) — deferred intent.
- Mobile layout polish.
- Internationalization.
- Light theme.
- STATUS.md rewrite of the old CRM history.

## Milestones (demo-able states)

- End of Phase 2 — a script flattens a real tmp folder.
- End of Phase 4 — `curl /api/propose` returns a plan.
- End of Phase 5 — `curl /api/execute` streams live moves.
- End of Phase 6 — the browser completes the whole flow against the
  fixture model.
- End of Phase 7 — every SPEC scenario green in CI.
- End of Phase 8 — shippable.
