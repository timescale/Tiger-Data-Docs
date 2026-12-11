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

The error message is the text after `ERROR:` in the output of psql. The `DETAIL`, `HINT` and
`CONTEXT` lines, the notices, and the `LINE` echo of the statement are not part of it.

`expect` can also go on a visible fence, for example on an example that the page says fails. An
unknown `expect` value or an unknown meta key fails the test before any SQL runs. The meta that
Expressive Code reads (`title`, `mark`, `ins`, `del`, `wrap`, and so on) is allowed and ignored.

The site build removes each `<TestOnly>` with the remark plugin
`src/plugins/remark-strip-test-only.ts`, before Expressive Code styles the code blocks.
`lib/test-only-render.test.ts` checks this for each page and partial that uses `<TestOnly>`.

## How a fence runs

- Every page gets a new, empty database.
- Each fence runs in its own `psql -v ON_ERROR_STOP=1` session, so `SET` and transactions do not
  carry over from one fence to the next.
- With `DOCS_TEST_PGURL`, a failed page keeps its database until the next run, so you can look at
  it. The container is removed at the end of every run.
