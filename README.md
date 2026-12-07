# Cubby

Cubby cleans up one messy folder. You type a path, Cubby flattens the folder,
proposes a plan of categories, you confirm, and every file lands in a
subfolder. It runs on your own machine.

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
3. Cubby flattens the folder (moves everything out of subfolders to the top)
   and asks the model to propose categories. This takes up to about 20
   seconds.
4. The plan shows up. Rename any category if you like.
5. If anything looks sensitive (`.env`, keys, tokens, …), Cubby leaves it
   alone unless you tell it otherwise.
6. Click **Confirm and move**. Every file lands in its folder. Cubby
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

Everything Cubby organizes lives in the folder you pointed at. Cubby writes
one small file — `.cubby/categories.json` — inside that folder, to remember
your categories for next time. Deleting that file resets Cubby's memory for
that folder.

There is no undo button. Cubby never overwrites an existing file: if two
files have the same name during the flatten step, the later one becomes
`name (2).ext`, `name (3).ext`, and so on. But if you confirm the plan and
then change your mind, you have to move things back by hand.

## What Cubby refuses to do

- Organize `/`, `/etc`, `/System`, `/Library`, `/usr`, `/var`, `/private`,
  `C:\Windows`, `C:\Program Files`, or your home directory itself — only
  folders inside your home are fair game.
- Touch top-level dot-entries like `.git`, `.DS_Store`, or `.cubby/` during
  the flatten / empty-removal steps.
- Read a file whose name looks sensitive (`.env`, `*.pem`, `*.key`,
  `id_rsa`, `credentials*`, `*secret*`, `*token*`). These are surfaced to
  you unread for an explicit decision.
- Organize a folder with more than 500 files. The limit is deliberate for
  v1; pick a smaller folder.

## Not yet proven

Cubby has only been run on a Mac. It's built to work the same on Linux and
Windows but nobody has tried it there yet. Safari and Firefox might work,
but only Chrome is tested.
