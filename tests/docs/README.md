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
- After a network error, HTTP 429 or HTTP 5xx, the setup and the teardown send the API request
  again, for up to two minutes, or until the service is ready. They send the create only once,
  because a second create can make a second service.
- The admin role of a service cannot create a database ("tsdb_admin: database ... is not an
  allowed database name"), so the pages take turns in `tsdb`, one at a time. The setup records what
  `tsdb` holds. Before each page, a reset removes everything that is not in that record: jobs,
  continuous aggregates, schemas, extensions, the objects in `public`, and database settings.
  The reset also drops each role whose name starts with a test ID (see
  [Names outside the database](#names-outside-the-database)), and other roles stay.
  The reset first stops the other sessions of the admin role in `tsdb`: a page that hits the time
  limit can leave a statement running there, with its locks. `reset.spec.ts` tests the reset. The
  local target runs it too, in a new database.
- A schema for each page does not work: pages grant on `public` by name, and two pages create the
  same extension.
- The admin role is not a superuser. A hidden fixture must work without one: for example, it
  cannot create an event trigger.
- A run takes about four minutes, one of them to create the service.
- The output of psql shows `<host>` for the host name of the service, which changes in each run.
- `DOCTEST_PROJECT_ID` is not a secret. In CI it is a configuration variable of the environment,
  and the public log of the job shows it.
- The target runs each opted-in page whose `products` include `cloud`, and skips the others.

Each weekday, the nightly workflow also runs the cloud target, with the keys of the GitHub
environment `doc-tests-cloud`. A cancelled run cannot delete its service, so the workflow then runs
`cloud-cleanup.ts`, which deletes the `docs-ci-` services that are older than three hours and lists
the `docs-ci-` services that are left. When it cannot delete a service, it tries the others, lists
the service with the error, and fails. To run only the cloud tests by hand, start the workflow with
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

When only some fences cannot run there, and the page says so, give each of them `skipCloud` with
the reason and the error. The cloud target reports the fence as skipped. A check that reads what
such a fence did needs `skipCloud` too:

````mdx
```sql skipCloud='COPY from a file on the server: "permission denied to COPY from a file"'
COPY conditions FROM '/path/to/data.csv' WITH (FORMAT CSV, HEADER);
```
````

## Opt a page in

Add a `test` block to the frontmatter:

```yaml
test:
  vars: { VIEW_NAME: daily_counts }
```

Use `test: {}` when the page has no placeholders. The test then runs every `sql` fence on the page,
in page order, including the fences in imported partials. Each fence is one step, named by its file
and line, for example `src/partials/_pgcrypto.mdx:69`.

A page that has a `<TestPlan>` of the older test tool loses it when it opts in. The test checks at
least what the plan checked.

### Placeholders

The test replaces each `<NAME>` placeholder (upper snake case in angle brackets) with its value from
`test.vars`. A placeholder without a value fails the test. A word in angle brackets that is not upper
snake case, such as `<table_name>`, also fails: rename it to `<TABLE_NAME>`.

### Names outside the database

A role belongs to the whole server, not to the database of the page. Pages run at the same time on
one server, and on Tiger Cloud a role stays after the reset, so two pages that create the same
role collide. In a value of `test.vars`, `<TEST_ID>` is a name that is unique to the page and to the
run, such as `docs_1a2b3c4d_9f8e7d6c`. Use it for each role that the page creates:

```yaml
test:
  vars:
    ROLE_NAME: "<TEST_ID>_readaccess"
```

The visible fence keeps `<ROLE_NAME>`, which a reader fills. A fence in `<TestOnly>` can use
`<TEST_ID>` itself. The test drops each role whose name starts with the test ID of the page, with
what the role owns and its privileges: before the page, which removes the roles that an earlier run
left, and after the page passes. On Tiger Cloud, the reset before each page drops the roles of every
page. So a page needs no fixture that drops its roles. A role that a page creates under another name
stays.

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

| Fence meta                        | The step passes when                                                    |
| --------------------------------- | ----------------------------------------------------------------------- |
| none                              | psql runs the fence without an error                                    |
| `expect=rows`                     | the last statement returns one row or more                              |
| `expect=no-rows`                  | the last statement returns no rows                                      |
| `expect=error error="text"`       | the fence fails, and its first error message contains `text`           |
| `expect=warning warning="text"`   | psql runs the fence without an error, and a WARNING message contains `text` |
| `expect=notice notice="text"`     | psql runs the fence without an error, and a NOTICE message contains `text`  |

A row check needs a query: a fence that holds only a psql command such as `\dx`, or only comments,
fails with "psql did not report a row count".

A message is the text after `ERROR:`, `WARNING:` or `NOTICE:` in the output of psql. The `DETAIL`,
`HINT` and `CONTEXT` lines, the messages of the other severities, and the `LINE` echo of the
statement are not part of it. Use `expect=warning` where the page says that a statement warns, so
the check does not go in a fixture of its own:

````mdx
```sql expect=warning warning="smaller than one second"
SELECT set_chunk_time_interval('readings', 999999);
```
````

`expect` can also go on a visible fence, for example on an example that the page says fails. An
unknown `expect` value or an unknown meta key fails the test before any SQL runs. The meta that
Expressive Code reads (`title`, `mark`, `ins`, `del`, `wrap`, and so on) is allowed and ignored.

The site build removes each `<TestOnly>` with the remark plugin
`src/plugins/remark-strip-test-only.ts`, before Expressive Code styles the code blocks.
`lib/test-only-render.test.ts` checks this for each page and partial that uses `<TestOnly>`.

## How a fence runs

- Every page gets a new, empty database. On Tiger Cloud, it gets `tsdb` after a reset.
- The fences of a page run in one psql, in page order, as a reader pastes them into one psql. A
  `SET`, a temporary table, a prepared statement, a psql variable and an open transaction carry over
  to the next fence, also between a visible fence and a fence in `<TestOnly>`. So a page needs no
  fixture that repeats a `SET` of the page.
- psql reads each fence from a file of its own (`lib/psql-session.ts`). A fence that ends without a
  semicolon runs its last statement at its end, and a fence that ends in a string fails alone: it
  cannot take the next fence with it.
- An error stops the fence and the test (`ON_ERROR_STOP=1`). The message names the line of the page,
  for example `psql:src/content/docs/build/page.mdx:42: ERROR:  ...`. A fence with `expect=error`
  runs with `ON_ERROR_STOP=0`: psql reports the error and runs the rest of the fence, as the psql of
  a reader does, and the next fence runs in the same session. A transaction that the error aborts
  stays aborted for the next fence, as it does for a reader.
- Each psql of the test runs with the time zone UTC, as on a new Tiger Cloud service, also on a
  server of your own with another time zone. The test sets `PGTZ` (`PSQL_ENV` in `lib/db.ts`), so
  a page needs no fixture for it. A `SET timezone` on the page changes it, as for a reader.
- The job scheduler of the database is stopped, so a job or a policy that the page creates runs
  only when a fence runs it, for example with `CALL run_job(...)`, and never between two fences.
  Without the stop, TimescaleDB starts a scheduler for a new database within a minute, at a moment
  that the test does not know. A page about jobs that run on their schedule lets the scheduler run:

  ```yaml
  test:
    backgroundJobs: true
  ```

  The owner of a database can stop and start its scheduler, so this works on Tiger Cloud too.
- With `DOCS_TEST_PGURL`, a failed page keeps its database until the next run, so you can look at
  it. The container is removed at the end of every run.
