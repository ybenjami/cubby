# Cubby

Cubby cleans up one messy folder. You type a path, Cubby looks through it
(subfolders included) and proposes a plan of categories, you confirm, and
every file lands in a subfolder. Nothing changes until you confirm. It runs
on your own machine and only listens on `127.0.0.1`.

`docs/intent.md` says why Cubby exists. `docs/SPEC.md` says what it does and
how it's built. `docs/PLAN.md` sequences the work. `docs/STATUS.md` says where
that work is.

## Install, once

Install two things:

1. **Node.js 24 or later** — <https://nodejs.org>.
2. **An OpenAI API key** — <https://platform.openai.com/api-keys>. Put it in
   a file called `.env` in this folder:

   ```
   OPENAI_API_KEY=sk-...
   ```

You'll also want **Google Chrome**, which is the one browser Cubby is tested
in.

## Start it

Open a terminal in this folder and run:

```
npm install
npm run dev
```

The first time, this downloads what Cubby needs, so it takes a minute or two
and needs an internet connection. After that it starts in seconds. When it's
ready, you'll see:

```
  Cubby is running at http://localhost:5173
```

Open that URL in Chrome. Keep the terminal window open while you use Cubby.

To stop, click the terminal and press **Ctrl + C**.

## Use it

1. Type the full path to the folder you want to tidy. `/Users/you/Downloads`
   is a good first try.
2. Click **Organize**.
3. Cubby reads the folder and asks the model to propose categories. This
   takes up to about 20 seconds and changes nothing.
4. The plan shows up. Rename any category if you like.
5. If anything looks sensitive (`.env`, keys, tokens, …), Cubby leaves it
   alone unless you tell it otherwise.
6. Click **Confirm and move**. Every file moves straight from where it is
   into its folder, and subfolders that end up empty are removed. Cubby
   remembers your category names for next time (in a small file called
   `.cubby/categories.json` inside the folder itself).

## Run the tests

```
npm test
```

This runs the type check, every unit test, then every end-to-end test in
Chromium. On a 10-core Mac it takes about 15 seconds end-to-end. The tests
use a built-in **fixture model** (`CUBBY_MODEL=fixture`) so they don't need
your API key.

To run just the fast tests while iterating:

```
npm run test:unit
```

To tune how many end-to-end tests run at once:

```
CUBBY_TEST_WORKERS=2 npm run test:e2e
```

## Where your data lives

Everything Cubby organizes lives in the folder you pointed at. Inside it,
Cubby keeps a `.cubby/` folder with `categories.json` (your categories, for
next time; delete it to reset) and `journal/`, a record of every move each
run made.

There is no undo button. Cubby never overwrites an existing file: if two
files with the same name land in the same category, the later one becomes
`name (2).ext`, `name (3).ext`, and so on. If a move only half-completes
(for example, the original can't be deleted), Cubby stops, shows you both
paths, and refuses to organize that folder again until you've checked them
and deleted the journal file it names.

## What Cubby refuses to do

- Organize anything outside your home folder, your home folder itself,
  system folders, hidden folders (`~/.ssh`), app data (`~/Library`,
  `AppData`) or a code repository. (`CUBBY_ALLOWED_ROOTS` changes the
  allowed roots; the tests use it.)
- Touch hidden folders, repositories nested inside the folder, or system
  files like `.DS_Store` — at any depth.
- Move a file that looks sensitive unless you tell it to.
- Read a file whose name looks sensitive (`.env`, `*.pem`, `*.key`,
  `id_rsa`, `credentials*`, `*secret*`, `*token*`). These are surfaced to
  you unread for an explicit decision.
- Organize a folder with more than 500 files. The limit is deliberate for
  v1; pick a smaller folder.

## Not yet proven

Cubby has only been run on a Mac. It's built to work the same on Linux and
Windows but nobody has tried it there yet. Safari and Firefox might work,
but only Chrome is tested.
