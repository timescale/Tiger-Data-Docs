// Tests of the database of a page (see lib/db.ts): the reset that runs before each page on the
// cloud target, and the settings that each page gets. The local target runs them in a new
// database, so a pull request checks them too. The cloud target runs them in tsdb, as a page.

import { expect, test } from "@playwright/test";
import {
  type Leftover,
  pageDatabase,
  psql,
  readLeftovers,
  releaseDatabase,
  resetDatabase,
  setScheduler,
  target,
} from "./lib/db.ts";

const cloud = target() === "cloud";

const sorted = (leftovers: Leftover[]) =>
  leftovers.map((l) => `${l.kind} ${l.name}`).sort();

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
  await releaseDatabase(database);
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
  await releaseDatabase(database);
});

test("the reset removes an extension that creates its own schema", async () => {
  // The script of pg_repack creates the schema "repack". The image of the local target has it.
  test.skip(cloud, "a service does not have to allow pg_repack");
  const available = await psql("postgres", [
    "-tA",
    "-c",
    "SELECT 1 FROM pg_available_extensions WHERE name = 'pg_repack'",
  ]);
  test.skip(available.stdout.trim() !== "1", "the server has no pg_repack");
  const database = await pageDatabase("reset.spec.ts/extension-schema");
  const baseline = await readLeftovers(database);
  await run(database, "CREATE EXTENSION pg_repack");
  expect(sorted(await readLeftovers(database))).toContain(
    "EXTENSION pg_repack",
  );
  await resetDatabase(database, baseline);
  expect(sorted(await readLeftovers(database))).toEqual(sorted(baseline));
  await releaseDatabase(database);
});

test("the reset stops a statement that a page left running", async () => {
  // A page that hits the test timeout leaves its statement running, with its locks. Without the
  // stop, the reset waits for the lock on the table until this test times out.
  test.setTimeout(120_000);
  const database = await pageDatabase("reset.spec.ts/running-statement");
  const baseline = await readLeftovers(database);
  await run(database, "CREATE TABLE public.docs_reset_lock AS SELECT 1 AS x");
  const running = psql(database, [
    "-c",
    "SELECT pg_sleep(600) FROM public.docs_reset_lock",
  ]);
  await expect
    .poll(
      async () =>
        (
          await psql(database, [
            "-tA",
            "-c",
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND query LIKE 'SELECT pg_sleep(600)%'",
          ])
        ).stdout.trim(),
      { timeout: 30_000 },
    )
    .toBe("1");
  await resetDatabase(database, baseline);
  expect((await running).stderr).toContain(
    "terminating connection due to administrator command",
  );
  expect(sorted(await readLeftovers(database))).toEqual(sorted(baseline));
  await releaseDatabase(database);
});
