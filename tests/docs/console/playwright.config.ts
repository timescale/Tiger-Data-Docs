// The Console tests: one spec for each page or partial whose procedure happens in Tiger Cloud
// Console. See tests/docs/README.md. `pnpm test:docs` does not run them and starts no browser.
//
// The repository and its Actions logs are public, and Console shows emails, connection strings
// and keys. So this config records no trace and no video, and it keeps the text of the page out
// of the error files. In CI, it takes a screenshot of each failed test: the nightly workflow packs
// the screenshots into a zip with AES-256 encryption, deletes them, and uploads only the zip
// (pack-screenshots.sh).

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  defineConfig,
  type Project,
  type ReporterDescription,
} from "@playwright/test";
import { CONSOLE_URL, ENV_FILE, STATE_FILE } from "./auth.ts";
import type { ServiceKey } from "./service.ts";

// A local run reads the credentials from a git-ignored file. CI sets them in the environment,
// and a value in the environment wins over the file.
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

// The setup, the specs and the teardown run in different processes. They get the environment of
// the main process, so they all read the same service file (see service.ts).
process.env.DOCS_TEST_CONSOLE_RUN ??= `docs-console-${randomBytes(4).toString("hex")}`;

// The password of tsdbadmin on each service of the run (see service.ts). In CI, the workflow sets
// it and masks it.
process.env.DOCS_TEST_CONSOLE_DB_PASSWORD ??= randomBytes(24).toString("hex");

// Without this, Playwright writes an accessibility snapshot of the whole page, with all its text,
// to error-context.md next to a failure.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

// A trace holds the cookies of the session, the request headers and the text of each page. A
// developer can turn traces on locally, never in CI.
const trace = process.env.DOCS_TEST_CONSOLE_TRACE === "on";
if (trace && process.env.CI)
  throw new Error(
    "DOCS_TEST_CONSOLE_TRACE is for local runs only: a trace holds the session cookies",
  );

// The specs of the "replicas" lane. Each spec that makes a service beside the two services of the
// run is in this lane: the wizard makes one, the fork makes one, and read scaling makes a read
// replica set. The lane runs one spec at a time, so at most three docs-ci- services exist at once.
// The wizard spec uses no service of the run (it sets serviceKey "none").
const REPLICA_SPECS = [
  "create-service.spec.ts",
  "fork-services.spec.ts",
  "ha-high-availability.spec.ts",
  "ha-read-scaling.spec.ts",
  "tiger-cloud-essentials.spec.ts",
];

// The Azure lane: the specs of the sources that a page under
// src/content/docs/deploy/tiger-cloud/tiger-cloud-azure/ renders, and that act on a service. They
// run again, one at a time, on one service in the Azure region (cloud.ts), when
// DOCS_TEST_CONSOLE_CLOUD is "azure". The specs of project objects (settings, members, client
// credentials) do the same on both clouds, so they run on AWS only. The Azure PrivateLink spec
// runs on Azure only.
const AZURE_SPECS = [
  "azure-privatelink.spec.ts",
  "change-resources.spec.ts",
  "connection-pooling.spec.ts",
  "customize-configuration.spec.ts",
  "fail-on-purpose.spec.ts",
  "fork-services.spec.ts",
  "ha-high-availability.spec.ts",
  "ha-read-scaling.spec.ts",
  "monitoring.spec.ts",
  "security-ip-allow-list.spec.ts",
  "security-passwordless-access.spec.ts",
  "security-strict-ssl.spec.ts",
  "service-management.spec.ts",
  "service-overview.spec.ts",
];
const AZURE_ONLY = ["azure-privatelink.spec.ts"];
const azure = process.env.DOCS_TEST_CONSOLE_CLOUD === "azure";

const reporter: ReporterDescription[] = [
  ["list"],
  ["junit", { outputFile: "../test-results/console-junit.xml" }],
];
if (process.env.GITHUB_ACTIONS) reporter.push(["github"]);

export default defineConfig<{ serviceKey: ServiceKey }>({
  testDir: ".",
  outputDir: "../test-results/console",
  // One worker for each service of the run (see service.ts and the projects below). The specs of
  // one service run one at a time: Console keeps the text of the SQL editor for each user and
  // service, and a spec that pauses or restarts the service must not overlap another.
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  // Above the longest budget of one test, 40 minutes (tiger-cloud-essentials.spec.ts). After a
  // global timeout, Playwright runs no teardown project: the step "Delete the services of this
  // run" of .github/workflows/doc-tests-nightly.yml deletes the services then (cleanup-run.ts).
  // The limit of the job, 65 minutes, leaves time for that step.
  globalTimeout: 45 * 60_000,
  reporter,
  use: {
    baseURL: CONSOLE_URL,
    viewport: { width: 1440, height: 900 },
    // A click on a link waits for the navigation that it starts. The first page of a run can
    // take more than 20 seconds to load on the runner, so a click gets the time of a navigation.
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    trace: trace ? "on" : "off",
    screenshot: process.env.CI ? "only-on-failure" : "off",
    video: "off",
  },
  // Playwright runs the projects in phases: a project starts when the whole phase before it ends.
  // So the services of the run are made in the first phase, and the lanes run in the second
  // phase. A lane that waited for a project of another lane would wait for the whole other lane.
  projects: azure ? azureProjects() : awsProjects(),
});

// The AWS run: two services and two lanes, side by side.
function awsProjects(): Project<{ serviceKey: ServiceKey }>[] {
  return [
    { name: "login", testMatch: "login.setup.ts" },
    {
      name: "service",
      testMatch: "service.setup.ts",
      teardown: "service teardown",
      use: { serviceKey: "main" },
    },
    {
      name: "service teardown",
      testMatch: "service.teardown.ts",
      use: { serviceKey: "main" },
    },
    {
      name: "replica service",
      testMatch: "service.setup.ts",
      teardown: "replica service teardown",
      use: { serviceKey: "replicas" },
    },
    {
      name: "replica service teardown",
      testMatch: "service.teardown.ts",
      use: { serviceKey: "replicas" },
    },
    // One spec at a time on the main service. The IP allow list spec needs this: while its list
    // is on the service, the service takes connections from the documentation range only.
    {
      name: "console",
      testMatch: "*.spec.ts",
      testIgnore: [...REPLICA_SPECS, ...AZURE_ONLY],
      dependencies: ["login", "service"],
      workers: 1,
      use: { storageState: STATE_FILE, serviceKey: "main" },
    },
    // The specs that make a service or a replica take the longest. They run on their own service,
    // beside the other specs.
    {
      name: "console replicas",
      testMatch: REPLICA_SPECS,
      dependencies: ["login", "replica service"],
      workers: 1,
      use: { storageState: STATE_FILE, serviceKey: "replicas" },
    },
  ];
}

// The Azure run: one service in the Azure region and one lane. A spec that makes a fork or a read
// replica set runs alone in the lane, so at most two docs-ci- services exist at once. The nightly
// workflow runs it in a job of its own, after the AWS job.
function azureProjects(): Project<{ serviceKey: ServiceKey }>[] {
  return [
    { name: "login", testMatch: "login.setup.ts" },
    {
      name: "azure service",
      testMatch: "service.setup.ts",
      teardown: "azure service teardown",
      use: { serviceKey: "azure" },
    },
    {
      name: "azure service teardown",
      testMatch: "service.teardown.ts",
      use: { serviceKey: "azure" },
    },
    {
      name: "console azure",
      testMatch: AZURE_SPECS,
      dependencies: ["login", "azure service"],
      workers: 1,
      use: { storageState: STATE_FILE, serviceKey: "azure" },
    },
  ];
}
