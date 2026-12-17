import { randomBytes } from "node:crypto";
import { defineConfig, type ReporterDescription } from "@playwright/test";

// The setup, the tests and the teardown run in different processes. The workers get the
// environment of the main process, so they all read the same container name.
process.env.DOCS_TEST_CONTAINER ??= `docs-tests-${randomBytes(4).toString("hex")}`;

const reporter: ReporterDescription[] = [
  ["list"],
  ["junit", { outputFile: "test-results/junit.xml" }],
];
if (process.env.GITHUB_ACTIONS) reporter.push(["github"]);

export default defineConfig({
  testDir: ".",
  outputDir: "test-results/output",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // One page builds about 3,000 chunks and takes about one minute on a fast
  // machine. The limit leaves room for a slower runner.
  timeout: 300_000,
  // Stop the whole run before the limit of the job in
  // .github/workflows/doc-tests.yml (20 minutes). Then Playwright writes
  // junit.xml and the job fails. A cancelled job does neither.
  globalTimeout: 15 * 60_000,
  reporter,
  projects: [
    // Tests of the harness. They need no database.
    { name: "unit", testMatch: "lib/*.test.ts" },
    {
      name: "database",
      testMatch: "database.setup.ts",
      teardown: "database teardown",
    },
    { name: "database teardown", testMatch: "database.teardown.ts" },
    // The SQL of the pages, against a local TimescaleDB.
    { name: "sql-local", testMatch: "sql.spec.ts", dependencies: ["database"] },
    // Tests of the database that each page gets.
    { name: "reset", testMatch: "reset.spec.ts", dependencies: ["database"] },
  ],
});
