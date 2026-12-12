// Delete the services that one Console run made: the services of the run, the service of the
// wizard, the fork, and with each one its read replica sets and HA replicas. Each name holds the
// tag of the run (runServiceName in service.ts), so this script finds them also when a create
// answer never came. A kept service (DOCS_TEST_CONSOLE_SERVICE and the like) has no tag, so it
// stays.
//
// The nightly workflow runs it after the Console tests, also when they failed or timed out:
// Playwright runs no teardown project after its global timeout. It needs DOCS_TEST_CONSOLE_RUN,
// TIGER_PUBLIC_KEY, TIGER_SECRET_KEY and DOCTEST_PROJECT_ID.
//
//   node tests/docs/console/cleanup-run.ts
//
// It prints the names of the services of the run only. When a deletion fails, it exits with
// code 1, after it tried each service.

import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudClient, readCredentials, servicesOfRun } from "../lib/cloud.ts";
import { runTag } from "./service.ts";

const client = cloudClient(readCredentials());
const services = servicesOfRun(await client.listServices(), runTag());
const { deleted, failed } = await client.deleteServices(services);
console.log(
  deleted.length
    ? `Deleted ${deleted.length} services of this run: ${deleted.join(", ")}`
    : "No service of this run was left to delete.",
);
if (failed.length)
  console.log(
    `Could not delete ${failed.length} services of this run:\n${failed.map((f) => `- ${f.name}: ${f.error}`).join("\n")}`,
  );

// The service files of the run (service.ts) go too.
const run = process.env.DOCS_TEST_CONSOLE_RUN!;
for (const file of readdirSync(tmpdir()))
  if (file.startsWith(`${run}-`) && file.endsWith(".json"))
    rmSync(join(tmpdir(), file), { force: true });

if (failed.length) process.exitCode = 1;
