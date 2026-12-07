# Intent: the Cubby MVP

## Problem

File folders get messy over time, especially the Downloads folder. We want to
automate the cleanup.

## Proposed outcome

Cubby is a small local web app that cleans up a messy folder. The user
types a directory (default `~/Downloads`) and hits an **Organize** button. The
app then:

1. **Flattens** the folder — moves every file from its subdirectories to the
   root of that directory.
2. **Deletes** the (now empty) subdirectories.
3. **Examines** the remaining files and **proposes** appropriate subfolder
   categories. The user sees the plan and can **rename** any category inline
   before confirming; file-to-category assignments stay as the agent proposed.
   Once confirmed, the agent moves every file into one of those subfolders
   automatically.
4. The UI shows each tool call the agent makes live, as it happens.

### Memory (per-folder)

Cubby remembers the categories the user confirmed, per folder, so
repeat runs converge on a consistent shape.

- **Where:** a small JSON file at `<folder>/.cubby/categories.json`
  inside the organized folder itself. Each folder has its own memory;
  deleting that file resets it.
- **Shape:** a list of `{ "name": string, "examples": [filename, …] }` —
  the category name plus a few example filenames the agent can use as
  few-shot hints next time.
- **Repeat runs:** on a re-organize, the agent defaults to the previous
  categories and only proposes **new** categories for files that don't fit
  any of them. The user can still rename before confirming.

Cubby is a **new standalone app**. The CRM-flavored history in
`docs/STATUS.md` is from an earlier iteration and should be rewritten
separately — it is not describing this product.

### Agent and tools

The agent is built on the **Vercel AI SDK** (see the `ai-sdk` skill). It is
given exactly these tools and no others:

- `list_directory` — list the contents of a directory
- `read_file` — read a small UTF-8 file
- `create_subdirectory` — create a subfolder
- `remove_empty_subdirectory` — remove an empty subfolder
- `move_file` — move one file (never overwriting)

### Look and feel

Use the `ui-taste` skill for all UI work — sleek, modern, anti-ui-slop.

## Constraints

- The stack in `docs/TECH_STACK.md` (Node 24+ / TypeScript / React / Vite; npm
  scripts at the repo root).
- Runs locally with one documented command that works on Mac, Linux and Windows.
- Needs an **internet connection and an OpenAI API key** (`OPENAI_API_KEY`) for
  the organize step. Everything else works offline.
- Default model: `gpt-4o-mini`. Override with the `MODEL_ID` env var.
- Leverage the skills in `.claude/skills/`:
  - `ai-sdk` for the agent loop and tool use
  - `ui-taste` for anything the user sees

## Success criteria

1. A non-technical user can start Cubby with the one documented command,
   open the printed URL in a browser, type a folder path (or accept the
   default), click **Organize**, confirm the proposed categories, and watch
   every file land in a subfolder — with the agent's tool calls visible live.
2. Re-running **Organize** on the same folder reads
   `<folder>/.cubby/categories.json` and pre-fills the plan with
   those categories; the agent only proposes new ones for files that
   don't fit.
3. Sensitive files are never moved without an explicit prompt (see Guard
   rails).

## Guard rails

1. **Sensitive files need a per-file prompt — they are never moved
   automatically.** The approvals pattern is: auto-move everything else,
   stop and ask for these:
   - Files named `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa`, `credentials*`,
     `*secret*`, `*token*`.
   - Any file the agent judges likely to contain keys or secrets based on its
     name plus a bounded content peek.
   - Any file the agent classifies as confidential — the user is asked
     whether to move it to a `CONFIDENTIAL/` subfolder.
2. **Never read a file whose name suggests it contains keys or secrets.**
   Classify from the filename alone and move to the prompt.
3. **Everything else moves automatically** once the category plan is
   confirmed.
4. **The agent is confined to the folder the user typed.** Every tool
   rejects absolute paths, `..`, symlinks or anything pointing outside.
5. **No file is ever overwritten.** Name collisions during the flatten step
   are resolved by appending ` (2)`, ` (3)`, … to the name.
6. **Hidden system entries are left alone:** `.git`, `.DS_Store`,
   `Thumbs.db`, `.cubby/` (our own memory directory) and any
   top-level dot-directory.
7. **No shell tool.** The agent only gets the five tools listed above.

## Open questions

- Sign-in, several people sharing the same data, and a record of who did
  what are for a later intent.
- Making Cubby available to people beyond the computer it runs on is
  for later too.
- Local-model (Ollama) support is for later; v1 uses an OpenAI key.
