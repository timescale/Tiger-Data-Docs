import { randomBytes } from "node:crypto";
import { defineConfig, type ReporterDescription } from "@playwright/test";
import { target } from "./lib/db.ts";

// The setup, the tests and the teardown run in different processes. The workers get the
// environment of the main process, so they all read the same container name.
process.env.DOCS_TEST_CONTAINER ??= `docs-tests-${randomBytes(4).toString("hex")}`;

// DOCS_TEST_TARGET=cloud runs the pages on a new Tiger Cloud service instead of the container.
// The setup sets this password on the service. In CI, the workflow sets it and masks it.
const cloud = target() === "cloud";
if (cloud)
  process.env.DOCS_TEST_CLOUD_PASSWORD ??= randomBytes(24).toString("hex");

const reporter: ReporterDescription[] = [
  ["list"],
  ["junit", { outputFile: "test-results/junit.xml" }],
];
if (process.env.GITHUB_ACTIONS) reporter.push(["github"]);

export default defineConfig({
  testDir: ".",
  outputDir: "test-results/output",
  fullyParallel: true,
  // On Tiger Cloud, the pages take turns in one database (see lib/db.ts).
  workers: cloud ? 1 : undefined,
  forbidOnly: !!process.env.CI,
  // One page builds about 3,000 chunks and takes about one minute on a fast
  // machine. The limit leaves room for a slower runner.
  timeout: 300_000,
  // Stop the whole run before the limit of the job in
  // .github/workflows/doc-tests.yml (20 minutes local, 55 minutes cloud). Then
  // Playwright writes junit.xml and the job fails, so the nightly updates its
  // tracking issue. A cancelled job does neither. On Tiger Cloud, the setup can
  // take 25 minutes (database.setup.ts), the pages take about 3 minutes one at a
  // time, and the teardown can take 5 minutes. 45 minutes leave room for slow
  // pages. A run that hits the limit skips the teardown, so its service stays
  // until the cleanup job of a later run deletes it.
  // The nightly jobs of the slow machines set a longer limit in DOCS_TEST_GLOBAL_MINUTES.
  globalTimeout: Number(process.env.DOCS_TEST_GLOBAL_MINUTES || (cloud ? 45 : 15)) * 60_000,
  reporter,
  projects: [
    // Tests of the harness, also of the Console harness. They need no database and no browser.
    { name: "unit", testMatch: ["lib/*.test.ts", "console/*.test.ts"] },
    {
      name: "database",
      testMatch: "database.setup.ts",
      teardown: "database teardown",
    },
    { name: "database teardown", testMatch: "database.teardown.ts" },
    // The SQL of the pages, against a local TimescaleDB or a Tiger Cloud service.
    {
      name: cloud ? "sql-cloud" : "sql-local",
      testMatch: "sql.spec.ts",
      dependencies: ["database"],
    },
    // Tests of the reset that runs before each page on Tiger Cloud.
    { name: "reset", testMatch: "reset.spec.ts", dependencies: ["database"] },
    // The pages with shell fences. Each test starts a machine of its own (lib/machines.ts), so
    // this project needs no database. On Tiger Cloud, the pages for cloud run their sql fences on
    // the service, so the project needs the setup there. windows.spec.ts runs the variants on the
    // windows machine.
    {
      name: "shell",
      testMatch: ["shell.spec.ts", "windows.spec.ts"],
      dependencies: cloud ? ["database"] : [],
    },
  ],
});
