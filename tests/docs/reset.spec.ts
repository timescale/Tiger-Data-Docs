// Tests of the reset that runs before each page on the cloud target (see lib/db.ts). The local
// target runs them in a new database, so a pull request checks the reset too.

import { expect, test } from "@playwright/test";
import {
  type Leftover,
  pageDatabase,
  psql,
  readLeftovers,
  releaseDatabase,
  resetDatabase,
  target,
} from "./lib/db.ts";

const cloud = target() === "cloud";

const sorted = (leftovers: Leftover[]) =>
  leftovers.map((l) => `${l.kind} ${l.name}`).sort();

async function run(database: string, sql: string): Promise<void> {
  const result = await psql(database, ["-c", sql]);
  if (result.code !== 0) throw new Error(`${sql} failed:\n${result.stderr}`);
}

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
