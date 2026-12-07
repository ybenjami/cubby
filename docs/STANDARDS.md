# Coding standards

How we write code in this repo. Draws on Robert C. Martin's _Clean Code_ and Google's engineering practices. Applies to backend (Python) and frontend (TypeScript/React) alike, except where called out. `docs/REVIEW.md` says what gets enforced in review.

## Names

- **Intention-revealing.** The reader shouldn't need to guess why a thing exists. `elapsedDays` beats `d`.
- **Pronounceable and searchable.** No acronyms unless universal (`id`, `url`). Single letters only for tight loop indices.
- **One concept, one word.** Pick `fetch`, `get` or `load` and use it everywhere for the same operation.
- **No type suffixes or Hungarian.** `accounts` says enough; `accountList` adds nothing a reader can't see.
- **Match the domain.** The code and the spec use the same words. If the spec says "deal", the variable isn't `opportunity`.

## Functions

- **Small.** A function fits on a screen. If it doesn't, it's doing more than one thing.
- **One thing, one level of abstraction.** Don't mix "parse HTTP body" and "write to the database" in the same function.
- **Few arguments.** Three or fewer. More than that, group them into an object with a name.
- **No flag arguments.** A boolean that switches behavior is two functions pretending to be one.
- **No hidden side effects.** A function called `validate` doesn't also save. If it has to do both, its name says so.
- **Return early.** Guard clauses over nested `if` blocks.

## Comments

- **Explain why, not what.** Good names make WHAT obvious. Comments carry the hidden constraint, the subtle invariant, the reason for a workaround.
- **No commented-out code.** Delete it. Git remembers.
- **No journal comments.** No "added for the X flow", "used by Y", or dated change logs. Those belong in commits and PR descriptions.
- **Default to none.** If removing a comment wouldn't confuse the next reader, don't write it.

## Structure

- **Single Responsibility.** One reason to change per file, class or module.
- **Open/Closed.** Add behavior without rewriting what already works.
- **Dependency inversion.** Depend on the stable thing, not the volatile one. UI depends on the API shape, not the ORM.
- **Law of Demeter.** A function talks to its neighbors, not its neighbors' neighbors. `a.b.c.d()` is a smell.
- **Composition over inheritance.** Reach for a helper or a strategy object before a base class.
- **No premature abstraction.** Three similar lines beat a framework built for two callers.

## Errors

- **Raise, don't return codes.** A returned error the caller can forget to check is a bug waiting.
- **Never return `None`/`null` for a collection.** Return empty. A `None` the caller forgets to handle crashes a screen.
- **Validate at the boundary.** The API edge checks inputs; internal code trusts its callers. Don't re-validate three layers down.
- **The message is the UX.** Error text the user sees is part of the product, not a stack trace.

## Tests

- **FIRST.** Fast, Independent, Repeatable, Self-validating, Timely.
- **One concept per test.** A test that checks one behavior fails for one reason, and its name says that reason.
- **Test behavior, not implementation.** A test that breaks on every refactor is testing the wrong thing.
- **Test pyramid.** Many unit tests, some integration tests, a few end-to-end tests. Not the inverse.
- **Deterministic.** No network, no wall clock, no unseeded randomness. Inject the clock as an argument so tests can fix "today".
- **Arrange–Act–Assert.** One block each, in that order, separated by a blank line.

## Simplicity

- **YAGNI.** Build for the task in front of you, not a hypothetical future.
- **DRY, within reason.** Repetition that reads clearly beats cleverness that hides intent. Extract on the third occurrence, not the second.
- **Boy Scout Rule.** Leave the code cleaner than you found it — within the change at hand, not as a drive-by refactor across the repo.
- **Delete more than you add.** The best patch is the one that removes code.

## Style

- **Follow the language's standard formatter.** Python: `ruff format` / Black defaults. TypeScript: Prettier defaults. No hand-tuning what the tool will set.
- **Consistency with the file beats personal preference.** Match what's already there unless the task is to change it.
- **Match Google's style guides** for anything the project hasn't decided: [TypeScript](https://google.github.io/styleguide/tsguide.html).

## Reviews and changes

- **Small changes.** A change that fits in a reviewer's head gets a better review. Split by behavior, not by file count.
- **Describe the why.** The PR description says what changed and why it matters. The diff already shows the what.
- **Readability over cleverness.** The next reader isn't you, and they haven't had coffee.
- **One concern per PR.** A bug fix doesn't bundle a refactor; a refactor doesn't bundle a new feature.
- See `docs/REVIEW.md` for the review policy.
