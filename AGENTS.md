## Where to find things

- `docs/spec.md`: read this first — the full product description
- `docs/TECH_STACK.md`: the stack
- `docs/STANDARDS.md`: how we write code
- `docs/STATUS.md`: what's done so far
- `docs/changes/<branch name>/`: the current change's `intent.md` and `plan.md`. Read only this folder; the others in `docs/changes/` are history.

Update `docs/STATUS.md` when you finish a piece of work

## How we write code

Write code according to `docs/STANDARDS.md`. Every change is reviewed against those standards before it merges (see `docs/REVIEW.md`).

## Testing

Run `npm test` from the project root before calling any work finished, and fix failures until it passes.

It runs the type check, the backend unit tests (pytest), the frontend unit tests (Vitest) and the end-to-end tests (Playwright), ends with a summary, and exits with an error if any of them failed. It takes about two minutes on 10 cores, and uses its own temporary databases. It picks the number of end-to-end workers from the machine's cores and memory. `CUBBY_TEST_WORKERS=2 npm test` sets it by hand.

Pytest and Playwright refuse to start on their own, because `npm test` is what sets up those databases.

## Checks

Run `npm run check` before calling any work finished. It bundles every gate the review cares about and exits non-zero if anything fails:

- `prettier --check` across the repo
- `eslint` with recommended TypeScript, React Hooks and jsx-a11y rules; `complexity` capped at 15 per function
- `tsc --noEmit` for both workspaces
- `gitleaks dir .` with the repo `.gitleaks.toml` (allowlists git-ignored `.env` and the sensitive-content test fixture)
- `npm run test:unit` — Vitest for frontend and server with v8 coverage, threshold 80 % on lines, statements, branches and functions
- `npm run test:e2e` — Playwright

`npm run check:quick` runs the same gates minus the end-to-end tests. `npm run format` applies Prettier to fix style issues.
