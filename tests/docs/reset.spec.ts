// Tests of the database of a page (see lib/db.ts): the settings that each page gets, its psql
// session, and its roles. Each test runs in a new database.

import { expect, test } from "@playwright/test";
import { pageDatabase, psql, releaseDatabase, setScheduler, testId } from "./lib/db.ts";
import { type Fence, PsqlSession } from "./lib/psql-session.ts";

async function run(database: string, sql: string): Promise<void> {
  const result = await psql(database, ["-c", sql]);
  if (result.code !== 0) throw new Error(`${sql} failed:\n${result.stderr}`);
}

test("psql runs in UTC, also when the database sets another time zone", async () => {
  const database = await pageDatabase("reset.spec.ts/time-zone");
  await run(
    database,
    "DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'Asia/Tokyo'); END $$",
  );
  const shown = await psql(database, ["-tA", "-c", "SHOW TimeZone"]);
  expect(shown.stdout.trim()).toBe("UTC");
  await releaseDatabase(database, "reset.spec.ts/time-zone");
});

// The number of job schedulers of the database, as pg_stat_activity shows them.
async function schedulers(database: string): Promise<string> {
  const result = await psql(database, [
    "-tA",
    "-c",
    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'TimescaleDB Background Worker Scheduler'",
  ]);
  return result.stdout.trim();
}

test("the job scheduler runs only for a page with backgroundJobs", async () => {
  test.setTimeout(120_000);
  const database = await pageDatabase("reset.spec.ts/scheduler", {
    backgroundJobs: true,
  });
  await expect.poll(() => schedulers(database), { timeout: 30_000 }).toBe("1");
  // pageDatabase stops it with this call for a page without backgroundJobs.
  await setScheduler(database, false);
  await expect.poll(() => schedulers(database), { timeout: 30_000 }).toBe("0");
  await releaseDatabase(database, "reset.spec.ts/scheduler");
});

// Fences of a page that is not there, for the messages.
const fences = (...texts: string[]): Fence[] =>
  texts.map((text, n) => ({ file: "page.mdx", line: 10 * (n + 1), text }));

test("the fences of a page share one psql", async () => {
  const database = await pageDatabase("reset.spec.ts/session-state");
  const session = await PsqlSession.open(
    database,
    fences(
      "SET work_mem = '7MB';\nCREATE TEMP TABLE t (x int);\nINSERT INTO t VALUES (1), (2);\nPREPARE all_x AS SELECT x FROM t;\n\\set answer 42\nBEGIN;\nINSERT INTO t VALUES (3);",
      // No final semicolon: psql runs the statement at the end of the fence.
      "SELECT x FROM t WHERE current_setting('work_mem') = '7MB' AND :answer = 42",
      "EXECUTE all_x;\nCOMMIT;",
      "SELECT 1 WHERE current_setting('TimeZone') = 'UTC'",
    ),
  );
  try {
    expect((await session.run(0)).code).toBe(0);
    expect(await session.run(1)).toMatchObject({ code: 0, rows: 3, stderr: "" });
    expect(await session.run(2)).toMatchObject({ code: 0, rows: 0 });
    expect(await session.run(3)).toMatchObject({ code: 0, rows: 1 });
  } finally {
    await session.close();
  }
  await releaseDatabase(database, "reset.spec.ts/session-state");
});

test("a fence without a query does not show the row count of an earlier fence", async () => {
  const database = await pageDatabase("reset.spec.ts/row-count");
  const session = await PsqlSession.open(
    database,
    fences(
      "SELECT 1 UNION SELECT 2",
      "\\dx no_such_extension",
      "-- only a comment",
      "SELECT 1 WHERE false",
    ),
  );
  try {
    expect(await session.run(0)).toMatchObject({ code: 0, rows: 2 });
    expect(await session.run(1)).toMatchObject({ code: 0, rows: NaN });
    expect(await session.run(2)).toMatchObject({ code: 0, rows: NaN });
    expect(await session.run(3)).toMatchObject({ code: 0, rows: 0 });
  } finally {
    await session.close();
  }
  await releaseDatabase(database, "reset.spec.ts/row-count");
});

test("an error names the line of the page, and stops psql unless the fence expects it", async () => {
  const database = await pageDatabase("reset.spec.ts/session-errors");
  const session = await PsqlSession.open(
    database,
    fences(
      "SELECT 1;\nINSERT INTO missing VALUES (1);\nSELECT 2;",
      "SELECT 3",
      "SELECT 'a string that does not end",
      "SELECT 4",
      "SELECT 5;\nSELECT nope;",
      "SELECT 6",
    ),
  );
  try {
    // A fence that expects the error: psql goes on, also with the statement after the error.
    const expected = await session.run(0, { keepGoing: true });
    expect(expected.code).toBe(0);
    expect(expected.stderr).toContain(
      'psql:page.mdx:11: ERROR:  relation "missing" does not exist',
    );
    expect(expected.rows).toBe(1);
    // The error does not reach the next fence.
    expect(await session.run(1)).toMatchObject({ code: 0, rows: 1, stderr: "" });
    // A fence that ends in a string fails alone. The next fence runs as it is.
    const string = await session.run(2, { keepGoing: true });
    expect(string.stderr).toContain("psql:page.mdx:30: ERROR:  unterminated quoted string");
    expect(await session.run(3)).toMatchObject({ code: 0, rows: 1, stderr: "" });
    // Any other fence stops psql at its first error, and so does the test.
    const failed = await session.run(4);
    expect(failed.code).toBe(3);
    expect(failed.stderr).toContain('psql:page.mdx:51: ERROR:  column "nope" does not exist');
    await expect(session.run(5)).rejects.toThrow("psql stopped with code 3 before this fence");
  } finally {
    await session.close();
  }
  await releaseDatabase(database, "reset.spec.ts/session-errors");
});

test("a transaction that an error aborts stays aborted for the next fence, as for a reader", async () => {
  const database = await pageDatabase("reset.spec.ts/session-transaction");
  const session = await PsqlSession.open(
    database,
    fences("BEGIN;\nINSERT INTO missing VALUES (1);", "SELECT 1", "ROLLBACK;\nSELECT 1"),
  );
  try {
    await session.run(0, { keepGoing: true });
    expect((await session.run(1, { keepGoing: true })).stderr).toContain(
      "psql:page.mdx:20: ERROR:  current transaction is aborted",
    );
    expect(await session.run(2)).toMatchObject({ code: 0, rows: 1, stderr: "" });
  } finally {
    await session.close();
  }
  await releaseDatabase(database, "reset.spec.ts/session-transaction");
});

// The roles whose names start with the text.
async function rolesLike(database: string, prefix: string): Promise<string[]> {
  const result = await psql(database, [
    "-tA",
    "-c",
    `SELECT rolname FROM pg_roles WHERE starts_with(rolname, '${prefix}') ORDER BY 1`,
  ]);
  return result.stdout.split("\n").filter(Boolean);
}

test("a page drops the roles that an earlier run of it left, and its own when it passes", async () => {
  const rel = "reset.spec.ts/page-roles";
  // The test ID of the same page in another run.
  const earlier = testId(rel, { DOCS_TEST_CONTAINER: "docs-tests-earlier" });
  let database = await pageDatabase(rel);
  await run(database, `CREATE ROLE ${earlier}_reader; GRANT USAGE ON SCHEMA public TO ${earlier}_reader`);
  database = await pageDatabase(rel);
  expect(await rolesLike(database, earlier)).toEqual([]);
  await run(database, `CREATE ROLE ${testId(rel)}_reader`);
  await releaseDatabase(database, rel);
  expect(await rolesLike("postgres", testId(rel))).toEqual([]);
});
