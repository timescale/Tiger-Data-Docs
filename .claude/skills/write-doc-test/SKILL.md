---
name: write-doc-test
description: Make a docs page testable, or fix its test. Opt the page in with `test:` frontmatter, mark its code fences, add hidden fixtures and checks in a TestOnly block, or bind a Console spec to the page. Use when a page needs a test, when a doc test fails, or when asked to "test this page" or "make this page testable".
user-invocable: true
allowed-tools: Read, Grep, Glob, Edit, Write, Bash(pnpm test:docs:*), Bash(pnpm test:console --list:*), Bash(pnpm build:*), Bash(pnpm lint:content:*), Bash(pnpm lint:prose:*)
argument-hint: "[page path or docs URL]"
effort: high
---

# Write a doc test

A page tests itself. The code fences that a reader sees are the test: `pnpm test:docs` runs them in
page order, as a reader runs them, so the page and its test cannot drift apart. A procedure in Tiger
Cloud Console is prose, not a fence, so its test is a Playwright spec that takes its labels from the
page.

This skill is the method. [`tests/docs/README.md`](../../../tests/docs/README.md) is the reference:
read its section for each part that you change before you write it.

## The rule

**A page changes when a reader who follows it would fail, never to suit a test.** When the test
needs something that a reader already has (a table, a role, a server setting), put it in
`<TestOnly>`. When the test cannot do what the page says, skip the fence or the page and give the
reason. Do not reword, reorder or add a visible step only to make a test pass.

## 1. Decide what tests the page

- `sql` fences, and `bash`, `shell` or `sh` fences: the page opts in with `test:` (steps 2 to 6).
- Clicks in Console ("Click `Settings`"): a Console spec (see [Console procedures](#console-procedures)).
- A page with both gets both.
- A page with nothing to run (a concept, reference prose) gets no test.

Read the whole page first, with the partials that it imports: their fences run as part of the page.

## 2. Opt the page in

Add a `test` block to the frontmatter. Use `test: {}` when the page has no placeholders.

```yaml
test:
  vars: { VIEW_NAME: daily_counts }
```

The test then runs every `sql` fence of the page and of its partials, in page order, in one psql,
on a new database. A `SET` or a temporary table carries over to the next fence. Each fence is one
step, named by its file and line.

| Key                          | Use it when                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `vars`                       | the page has `<UPPER_SNAKE>` placeholders. Each needs a value. `<table_name>` fails: rename it to `<TABLE_NAME>` |
| `machine`                    | the page has shell fences. Most pages use `timescaledb`; an install guide names its distribution   |
| `variants`                   | tabs give different commands: one path for each entry, `Linux > Ubuntu: ubuntu`, `{ machine, vars }` or `{ skip: "reason" }` |
| `backgroundJobs: true`       | the page is about jobs that run on their schedule. Without it the scheduler is stopped, and a job runs only when a fence runs it (`CALL run_job(...)`) |
| `skipCloud: "reason"`        | a statement of the page does not work on Tiger Cloud. Give the error. A hidden fixture that fails there is not a reason: fix the fixture |

A role belongs to the whole server, so two pages that create the same role collide. Give each role
a name from `<TEST_ID>`, which is unique to the page and the run. The visible fence keeps the
placeholder that a reader fills, and the test drops the role:

```yaml
test:
  vars:
    ROLE_NAME: "<TEST_ID>_readaccess"
```

A fence in `<TestOnly>` can use `<TEST_ID>` itself. The machines, and which ones run by default, are
in [Pages with shell fences](../../../tests/docs/README.md#pages-with-shell-fences).

## 3. Mark the fences

| Fence meta                        | The step                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `notest="reason"`                 | does not run: output, a syntax synopsis, a command for another system                 |
| `expect=rows`                     | passes when the last statement returns one row or more                                |
| `expect=no-rows`                  | passes when the last statement returns no rows                                        |
| `expect=error error="text"`       | passes when the fence fails with `text` in its first error (sql), or a command exits with a status other than 0 and the output contains `text` (shell) |
| `expect=warning warning="text"`   | passes when the fence runs and a WARNING message contains `text`                      |
| `expect=notice notice="text"`     | passes when the fence runs and a NOTICE message contains `text`                       |
| `skipCloud="reason"`              | a `sql` fence that cannot run on Tiger Cloud, where the page says so. Give the error  |
| `answer="prompt => reply"`        | a shell command asks a question. `<Enter>`, `<Ctrl-C>` and `<Ctrl-D>` are keys        |
| `ready="text"`                    | a shell command keeps running, such as a server: passes when the text appears         |
| `outside`                         | a shell fence in `<TestOnly>` runs in a shell of its own, beside the terminal         |
| `user=root`                       | a shell fence runs beside the terminal, as that user                                  |
| `cleanup`                         | a shell fence in `<TestOnly>` runs at the end of the test, also after a failure       |

`expect` also goes on a visible fence, for example on an example that the page says fails. An
unknown key or `expect` value fails the test before anything runs. The meta of Expressive Code
(`title`, `mark`, `ins`, `del`, `wrap`) is allowed.

## 4. Add fixtures and checks

`<TestOnly>` renders nothing, so it can go anywhere, also before the first visible fence. Its fences
run in page order with the visible ones:

````mdx
import TestOnly from "@components/TestOnly.astro";

<TestOnly>
```sql
CREATE TABLE readings (ts TIMESTAMPTZ NOT NULL, reading DOUBLE PRECISION) WITH (tsdb.hypertable);
```

```sql expect=rows
SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = 'readings'
```
</TestOnly>
````

- **A fixture** is what the page assumes that a reader has. It must work on Tiger Cloud too, where
  the admin role is not a superuser.
- **A check** proves that a statement did what the page says. A fence without `expect` passes when
  it runs without an error, so a page can run every statement, change nothing, and pass. Add a
  check where the page states an outcome.
- **Prove that each check can fail.** Break what it watches once, and see the step fail.

## 5. Run the page

You need Docker. `-g` selects the pages that have the text in their path.

```bash
pnpm test:docs -g <PART_OF_THE_PATH>                     # the sql fences
pnpm test:docs --project shell -g <PART_OF_THE_PATH>     # a page with a machine
DOCS_TEST_MACHINES=ubuntu pnpm test:docs --project shell -g <PART_OF_THE_PATH>
pnpm test:docs --project unit                            # the tests of the harness
```

**Do not run a host machine (`macos-homebrew`, `macos-macports`, `windows`) on your own computer.**
It installs packages on that computer, and the test does not undo them. `DOCS_TEST_TARGET=cloud`
runs the pages on a new Tiger Cloud service (see the README for the keys).

## 6. Read the result

Each page has one of three outcomes:

- **Passed**: each step ran, and each check held.
- **Skipped**: the result gives the reason (`notest`, `skipCloud`, a `skip` variant, a machine that
  does not run by default). A skip is a decision: its reason names the cause or the error.
- **Failed**: the message names the file and the line, for example
  `psql:src/content/docs/build/page.mdx:42: ERROR: ...`. Then find where the fix goes:
  - A reader who follows the page fails in the same way: fix the page.
  - The test lacks what a reader has (a fixture, a value in `test.vars`, fence meta): fix the test.
  - The harness does what no reader does: fix `tests/docs/lib/`, with a unit test.

## Console procedures

A Console procedure gets one spec in `tests/docs/console/` for each page or partial. Read
[Write a Console spec](../../../tests/docs/README.md#write-a-console-spec) first. The spec binds to
the page at its top:

```ts
const doc = bindPage("src/content/docs/integrate/find-connection-details.mdx", {
  covers: ["Create client credentials"],
  skips: { "Find your project and service ID": "the controls have no name that a test can find" },
});
const SETTINGS = doc.label("Settings");
```

- A Console spec passes `covers` and `skips` to `bindPage` for each procedure of its page. A
  procedure that the spec does not name fails `pnpm test:console --list`. A part of a covered
  procedure that no test runs is a `test.skip("<what>: <reason>")`, never a comment.
- `doc.label()` fails the spec while Playwright loads it, before a browser starts, when the page and
  its partials do not show that exact text in code font. So a control that the page renames fails
  the spec, and a control that Console renames fails the locator. `doc.fence("SELECT ...")` does the
  same for a statement in a `sql` fence of the page.
- The logs of CI are public. Assert with `toBeVisible`, `toBeEnabled` or `toBeChecked`, never with
  `toHaveText` on text that Console shows.
- A spec changes no state of the project. A spec that changes its own service names its mutations in
  `allowedMutations` and puts the service back.
- `pnpm test:console --list` loads the specs and checks their labels with no browser and no secret.
  `pnpm test:console -g <NAME>` runs a spec. It needs the Console login and an API key in
  `tests/docs/.auth/console.env`.

## What runs where

- **Each pull request**: the `sql` fences on a local TimescaleDB, the shell fences on the
  `timescaledb` machine, and `pnpm test:console --list`. A change to the Kubernetes pages also runs
  them on a kind cluster.
- **Each weekday**: the same pages on more TimescaleDB images and on Tiger Cloud, the slower
  machines, and the Console specs. A failure opens or updates the issue labelled `doc-tests`.

Before you finish, run `pnpm build` and `pnpm lint:content`.
