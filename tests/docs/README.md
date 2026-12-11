# Doc tests

These tests run the SQL that a page shows to readers. The code fences on the page are the test, so
the test and the page cannot drift apart.

## Run the tests

You need Docker and the dependencies of the repository (`pnpm install`).

```bash
pnpm test:docs                       # all tests
pnpm test:docs -g real-time          # only the pages with "real-time" in the path
pnpm test:docs --project unit        # only the tests of the harness, no Docker needed
```

The run starts a `timescale/timescaledb-ha` container, gives each page a new database with the
`timescaledb` and `timescaledb_toolkit` extensions, and removes the container at the end. The image
is `IMAGE` in `lib/db.ts`. To use a different image, set `DOCS_TEST_IMAGE`:

```bash
DOCS_TEST_IMAGE=timescale/timescaledb-ha:pg18 pnpm test:docs
```

Each weekday, `.github/workflows/doc-tests-nightly.yml` runs the tests against several images, so a
new release that breaks a page shows up in a tracking issue with the `doc-tests` label.

To use a server of your own, set `DOCS_TEST_PGURL` to a `postgres://` URL. The tests then use the
`psql` on your machine and create one database for each page on that server, and they ignore
`DOCS_TEST_IMAGE`.

Results go to `tests/docs/test-results/`. `junit.xml` is the JUnit report.

## Run the tests on Tiger Cloud

`DOCS_TEST_TARGET=cloud` runs the same pages on a new Tiger Cloud service. You need Docker, because
psql runs in a container of `IMAGE`, and an API key of a Tiger Cloud project:

```bash
DOCS_TEST_TARGET=cloud TIGER_PUBLIC_KEY=<PUBLIC_KEY> TIGER_SECRET_KEY=<SECRET_KEY> \
  DOCTEST_PROJECT_ID=<PROJECT_ID> pnpm test:docs
```

- The setup creates one service for each run and shard: the smallest size (0.5 CPU, 2 GB), in
  `us-east-1`, named `docs-ci-` and eight random characters. It sets a new password on the service:
  `DOCS_TEST_CLOUD_PASSWORD`, or a random one. The teardown deletes the service.
- The project can hold other services. `lib/cloud.ts` deletes a service only when its name starts
  with `docs-ci-`, and the run deletes only the service that it created.
- The admin role of a service cannot create a database ("tsdb_admin: database ... is not an
  allowed database name"), so the pages take turns in `tsdb`, one at a time. The setup records what
  `tsdb` holds. Before each page, a reset removes everything that is not in that record: jobs,
  continuous aggregates, schemas, extensions, the objects in `public`, and database settings.
  Roles stay, as they do in the container, so give each role on a page a name of its own.
- A schema for each page does not work: pages grant on `public` by name, and two pages create the
  same extension.
- The admin role is not a superuser. A hidden fixture must work without one: for example, it
  cannot create an event trigger.
- A run takes about four minutes, one of them to create the service.
- The output of psql shows `<host>` for the host name of the service, because the host name holds
  the ID of the project.
- The target runs each opted-in page whose `products` include `cloud`, and skips the others.

Each weekday, the nightly workflow also runs the cloud target, with the keys of the GitHub
environment `doc-tests-cloud`. A cancelled run cannot delete its service, so the workflow then runs
`cloud-cleanup.ts`, which deletes the `docs-ci-` services that are older than three hours and lists
the `docs-ci-` services that are left. To run only the cloud tests by hand, start the workflow with
`target` set to `cloud`:

```bash
gh workflow run doc-tests-nightly.yml -f target=cloud
```

### Opt a page out of the cloud target

When a statement on the page does not work on Tiger Cloud, the page cannot pass there. Give the
reason, with the error, in `skipCloud`. The cloud target reports the page as skipped, with the
reason:

```yaml
test:
  skipCloud: 'CREATE TABLESPACE fails: "permission denied to create tablespace"'
```

A hidden fixture that fails on Tiger Cloud is not a reason. Change the fixture so that it works on
both targets.

## Opt a page in

Add a `test` block to the frontmatter:

```yaml
test:
  vars: { VIEW_NAME: daily_counts }
```

Use `test: {}` when the page has no placeholders. The test then runs every `sql` fence on the page,
in page order, including the fences in imported partials. Each fence is one step, named by its file
and line, for example `src/partials/_pgcrypto.mdx:69`.

### Placeholders

The test replaces each `<NAME>` placeholder (upper snake case in angle brackets) with its value from
`test.vars`. A placeholder without a value fails the test. A word in angle brackets that is not upper
snake case, such as `<table_name>`, also fails: rename it to `<TABLE_NAME>`.

### Fences that do not run

A fence that is not SQL to run, such as `psql` output in a `sql` fence, needs `notest` with a reason:

````mdx
```sql notest="psql output"
 username | crypttext
```
````

The test reports the fence as skipped, with the reason.

### Fixtures and assertions

Put the setup that the page assumes, and the checks that prove a statement worked, in `<TestOnly>`.
It renders nothing, so you can put it anywhere, also before the first visible fence of a page or a
partial. Its fences run in page order with the visible ones:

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

| Fence meta                  | The step passes when                                   |
| --------------------------- | ------------------------------------------------------ |
| none                        | psql runs the fence without an error                   |
| `expect=rows`               | the last statement returns one row or more             |
| `expect=no-rows`            | the last statement returns no rows                     |
| `expect=error error="text"` | the fence fails, and the error message contains `text` |

`expect` can also go on a visible fence, for example on an example that the page says fails. An
unknown `expect` value or an unknown meta key fails the test before any SQL runs. The meta that
Expressive Code reads (`title`, `mark`, `ins`, `del`, `wrap`, and so on) is allowed and ignored.

The site build removes each `<TestOnly>` with the remark plugin
`src/plugins/remark-strip-test-only.ts`, before Expressive Code styles the code blocks.
`lib/test-only-render.test.ts` checks this for each page and partial that uses `<TestOnly>`.

## How a fence runs

- Every page gets a new, empty database. On Tiger Cloud, it gets `tsdb` after a reset.
- Each fence runs in its own `psql -v ON_ERROR_STOP=1` session, so `SET` and transactions do not
  carry over from one fence to the next.
- With `DOCS_TEST_PGURL`, a failed page keeps its database until the next run, so you can look at
  it. The container is removed at the end of every run.

## Console tests

A procedure in Tiger Cloud Console is prose ("Click `Settings`"), not a code fence, so its test is a
Playwright spec in `tests/docs/console/`: one spec for each page or partial. `pnpm test:docs` does not
run these specs and starts no browser.

### Run the Console tests

You need the Console account of the doc tests, which logs in with a password (an account with SSO
cannot), and an API key of its project. Put the values in `tests/docs/.auth/console.env`, which git
ignores. The docs team fills the file from its password manager, for example with
`op inject -i <TEMPLATE> -o tests/docs/.auth/console.env --file-mode 0600`.

```bash
CONSOLE_EMAIL=<EMAIL>
CONSOLE_PASSWORD=<PASSWORD>
TIGER_PUBLIC_KEY=<PUBLIC_KEY>
TIGER_SECRET_KEY=<SECRET_KEY>
DOCTEST_PROJECT_ID=<PROJECT_ID>
```

A variable in the environment wins over the file. Then:

```bash
pnpm exec playwright install chromium   # once, the browser of the pinned Playwright
pnpm test:console                       # all specs
pnpm test:console -g privatelink        # only the specs with "privatelink" in the name
pnpm test:console --headed              # show the browser
pnpm test:console --list                # load the specs and check their labels, with no browser
```

- The first run logs in with the password and saves the session to `tests/docs/.auth/state.json`.
  A later run uses the saved session while Console accepts it, and logs in again when it does not.
- Each run creates two services through the API: the smallest size, in `us-east-1`, named
  `docs-ci-` and eight random characters. Each takes about one minute, and its teardown deletes it,
  with its HA replicas and read replica sets. The project `console` uses the first service: the
  specs that read, and the specs that change the service itself. The project `console replicas`
  uses the second: the specs that add an HA replica or a read replica set, which take the longest.
  The two projects run at the same time, and the specs of one project run one at a time. A spec
  selects its service by its exact name, and the run refuses a service whose name does not start
  with `docs-ci-`: the project holds services that other people use.
- `--project console` or `-g <name>` runs only some specs, and the run creates only the services
  that they need.
- To keep one service while you write a spec, create a `docs-ci-` service and set
  `DOCS_TEST_CONSOLE_SERVICE` (or `DOCS_TEST_CONSOLE_REPLICA_SERVICE` for the replica specs) to its
  name. The run uses it and does not delete it. Delete it when you finish.
- `DOCS_TEST_CONSOLE_TRACE=on` records a trace of each test in `tests/docs/test-results/console/`.
  Open one with `pnpm exec playwright show-trace <TRACE_ZIP>`. A trace holds the session cookies, the
  request headers and the text of each page: do not share it or commit it. CI refuses the variable.

### Write a Console spec

Bind the spec to its page. `doc.label()` returns the label, for a locator. It fails the spec when
Playwright loads it, before a browser starts, if the page and the partials that it renders do not
show that exact text in code font. So when the page renames a control, the spec fails until it uses
the new name, and when Console renames the control, the locator fails. Call `doc.label()` at the top
of the spec: in a test body, it fails.

```ts
import { bindPage } from "../lib/labels.ts";
import { expect, expectPath, openProject, test } from "./console.ts";

const doc = bindPage("src/content/docs/integrate/find-connection-details.mdx");
const SETTINGS = doc.label("Settings");
const CREATE_CREDENTIALS = doc.label("Create credentials");

test("the project settings have the control that creates client credentials", async ({ page }) => {
  await openProject(page);
  await page.getByRole("tab", { name: SETTINGS, exact: true }).click();
  await expectPath(page, /^\/projects\/<project>\/settings$/);
  await expect(page.getByRole("button", { name: CREATE_CREDENTIALS, exact: true })).toBeEnabled();
});
```

- Use `test` and the helpers of `console.ts`: `openProject`, `selectService` (the run's service, by
  its exact name), `openSqlEditor` (it checks that the editor runs on the run's service),
  `expectPath`, `chooseOption` and `selectBox` (a Console drop-down), and `expectServing` (wait
  until the service runs SQL again).
- A statement that the page shows in a `sql` fence comes from `doc.fence("SELECT ...")`, which
  fails the spec as it loads when no fence of the page has that statement.
- Find controls by role and accessible name, and use web-first assertions. Do not use fixed waits
  such as `waitForTimeout`.
- The repository and the logs of CI are public, and Console shows emails, connection strings and
  keys. Assert with `toBeVisible`, `toBeEnabled` or `toBeChecked` on a locator that names the expected
  text: these print the locator, not the page. Do not use `toHaveText` or `toContainText` on text
  that Console shows. Check a query by its row count, with a query that returns a row only when the
  check passes.
- The specs change no state of the project. The page fixture refuses each Console API call that
  writes, before it leaves the browser, and fails the test with the name of the call. Two kinds of
  call are allowed for every spec (`guard.ts`): the layout preference of the user, and the
  statements of the SQL editor.
- A spec that changes its own service names the Console mutations that it sends, with
  `test.use({ allowedMutations: ["ToggleService"] })`. The guard lets such a mutation through only
  when its variables name the run's service or one of its read replica sets, when each value of a
  key such as `serviceId` is one of them, and when a new service that it names starts with
  `docs-ci-`. A spec learns the name of a mutation from the refusal.
- A spec that changes its service puts it back: it ends with the service as it found it and
  running SQL, and a `test.afterEach` puts the service back when the test fails half way, so that
  the next spec of the project starts from a plain service.
- When the spec covers everything that the old `<TestPlan>` of the page checked, delete the plan and
  its import in the same commit.

Each weekday, the nightly workflow runs the Console tests in the job `console`, with the secrets of
the GitHub environment `doc-tests-cloud`. The job uploads no trace, screenshot or video. To run only
the Console tests by hand:

```bash
gh workflow run doc-tests-nightly.yml -f target=console
```
