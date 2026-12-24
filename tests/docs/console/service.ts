// The Tiger Cloud services of a Console run. A setup creates each through the API (lib/cloud.ts),
// the specs open it in Console by its exact name, and its teardown deletes it.
//
// A run has two services, so that the long replica specs run beside the others:
// - "main": the specs that read, and the specs that change the service itself.
// - "replicas": the specs that add an HA replica or a read replica set.
//
// The project holds services that other people use. So a spec gets a service only from
// readService(), which refuses a name that does not start with docs-ci-, and lib/cloud.ts deletes
// only such a service.

import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AWS_REGION,
  AZURE_REGION,
  cloudClient,
  isTestService,
  PREFIX,
  readCredentials,
} from "../lib/cloud.ts";

// "none" is for a project whose specs need no service of the run, such as the wizard that creates
// its own. "azure" is the service of the Azure lane (playwright.config.ts).
export type ServiceKey = "main" | "replicas" | "azure" | "none";

// The variable that names an existing docs-ci- service for each key. The run uses that service
// and does not delete it: a developer keeps one service while writing a spec.
const REUSE: Record<Exclude<ServiceKey, "none">, string> = {
  main: "DOCS_TEST_CONSOLE_SERVICE",
  replicas: "DOCS_TEST_CONSOLE_REPLICA_SERVICE",
  azure: "DOCS_TEST_CONSOLE_AZURE_SERVICE",
};

// The region of the service of each key.
const REGION: Record<Exclude<ServiceKey, "none">, string> = {
  main: AWS_REGION,
  replicas: AWS_REGION,
  azure: AZURE_REGION,
};

export interface TestService {
  id: string;
  name: string;
  created: boolean; // false for a service that REUSE names: the run does not delete it
}

// The tag of this run: the end of its name, DOCS_TEST_CONSOLE_RUN. playwright.config.ts sets the
// name, or the workflow sets it for the step that deletes the services of the run.
export function runTag(): string {
  const run = process.env.DOCS_TEST_CONSOLE_RUN;
  if (!run)
    throw new Error(
      "DOCS_TEST_CONSOLE_RUN is not set; run the tests with `pnpm test:console`",
    );
  return run.replace(/^docs-console-/, "");
}

// The name of a service that this run makes: the prefix, the tag of the run, and a random part.
// The step of the workflow that deletes the services of the run finds each service by the tag,
// also a service whose create answer never came (servicesOfRun in lib/cloud.ts).
export function runServiceName(): string {
  return `${PREFIX}${runTag()}-${randomBytes(2).toString("hex")}`;
}

// The setup, the specs and the teardown run in different processes. playwright.config.ts gives
// them one run name, so they read the same file. The file holds no secret.
function serviceFile(key: ServiceKey): string {
  if (key === "none") throw new Error("this project has no service of the run");
  const run = process.env.DOCS_TEST_CONSOLE_RUN;
  if (!run)
    throw new Error(
      "DOCS_TEST_CONSOLE_RUN is not set; run the tests with `pnpm test:console`",
    );
  return join(tmpdir(), `${run}-${key}.json`);
}

function checked(service: TestService): TestService {
  if (!isTestService(service.name))
    throw new Error(
      `refused to use service ${service.id}: its name does not start with "${PREFIX}"`,
    );
  return service;
}

// Create the service of this key, or take the one that its REUSE variable names, and wait until
// it is READY.
export async function createService(key: ServiceKey): Promise<TestService> {
  if (key === "none") throw new Error("this project has no service of the run");
  const client = cloudClient(readCredentials());
  const reuse = process.env[REUSE[key]];
  let service: TestService;
  if (reuse) {
    const found = (await client.listServices()).find((s) => s.name === reuse);
    if (!found)
      throw new Error(`${REUSE[key]}: no service is named "${reuse}"`);
    service = checked({ id: found.service_id, name: reuse, created: false });
  } else {
    const name = runServiceName();
    // Write the name before the create. When the answer is lost, or when the server makes the
    // service and answers with an error, the teardown finds the service by its name.
    writeFileSync(
      serviceFile(key),
      JSON.stringify({ id: "", name, created: true }),
    );
    const created = await client.createService(name, REGION[key]);
    service = checked({ id: created.service_id, name, created: true });
  }
  // Write the ID before the wait, so the teardown can delete the service when the wait fails.
  writeFileSync(serviceFile(key), JSON.stringify(service));
  await client.waitForReady(service.id);
  // The specs that connect with psql use this password (see connection()).
  await client.updatePassword(service.id, databasePassword());
  return service;
}

// The password of the tsdbadmin role of each service of the run. playwright.config.ts sets it, or
// the workflow sets and masks it. It is never in a file.
export function databasePassword(): string {
  const password = process.env.DOCS_TEST_CONSOLE_DB_PASSWORD;
  if (!password) throw new Error("DOCS_TEST_CONSOLE_DB_PASSWORD is not set");
  return password;
}

// How a reader connects to the service: its host, its port, and the service URL as the config
// file of the service gives it, which holds the password.
export async function connection(service: TestService): Promise<{
  host: string;
  port: number;
  url: string;
}> {
  const { endpoint } = await cloudClient(readCredentials()).getService(
    service.id,
  );
  if (!endpoint?.host || !endpoint.port)
    throw new Error(`service ${service.id} has no endpoint`);
  const password = encodeURIComponent(databasePassword());
  return {
    host: endpoint.host,
    port: endpoint.port,
    url: `postgres://tsdbadmin:${password}@${endpoint.host}:${endpoint.port}/tsdb?sslmode=require`,
  };
}

export function readService(key: ServiceKey): TestService {
  return checked(JSON.parse(readFileSync(serviceFile(key), "utf8")));
}

// Why the service is not ready for a test, by the API, or undefined when it is. The service must be
// READY, and each of its read replica sets active or ready (the statuses that the read scaling spec
// waits for). The reason names a status only: no ID and no name.
export function notReady(
  service: { status: string },
  replicaSets: { status: string }[],
): string | undefined {
  if (service.status !== "READY") return `the service is ${service.status}`;
  const set = replicaSets.find((s) => !/^(active|ready)$/i.test(s.status));
  return set && `a read replica set is ${set.status}`;
}

// The line of the log when a test had to wait for its service.
export const waitedForService = (first: string, seconds: number): string =>
  `The test waited ${seconds} s for its service: at the start, ${first}`;

// Wait until the service of a test is ready, by the API: an earlier test can leave it changing,
// for example while a read replica set or an HA replica goes away. Three times, a control of the
// service did not show at the start of a test that came right after such a test. Say in the log
// when the test had to wait, how long, and the first status that it saw.
export async function waitForService(
  service: TestService,
  timeout = 300_000,
): Promise<void> {
  const api = cloudClient(readCredentials());
  const started = Date.now();
  let first: string | undefined;
  for (;;) {
    // A request that fails counts as not ready, within the same time limit.
    const why = await Promise.all([
      api.getService(service.id),
      api.listReplicaSets(service.id),
    ]).then(
      ([found, sets]) => notReady(found, sets),
      () => "the API did not answer",
    );
    if (!why) break;
    first ??= why;
    if (Date.now() - started > timeout)
      throw new Error(
        `the service is not ready after ${timeout / 1000} s: ${why}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  if (first)
    console.log(
      waitedForService(first, Math.round((Date.now() - started) / 1000)),
    );
}

// Delete the service of this key, with its read replica sets and HA replicas, if this run created
// it.
export async function deleteService(
  key: ServiceKey,
): Promise<string | undefined> {
  let service: TestService;
  try {
    service = readService(key);
  } catch (error) {
    // No file: the setup did not get as far as creating a service.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let result = `kept ${service.name}`;
  if (service.created) {
    const client = cloudClient(readCredentials());
    // A file with no ID: the create answer did not come. Find the service by its name. A service
    // that is being deleted already needs nothing more.
    const found = (await client.listServices()).filter(
      (s) =>
        (service.id ? s.service_id === service.id : s.name === service.name) &&
        s.status !== "DELETING" &&
        s.status !== "DELETED",
    );
    const { failed } = await client.deleteServices(found);
    if (failed.length)
      throw new Error(`could not delete ${service.name}: ${failed[0].error}`);
    result = found.length
      ? `deleted ${service.name}`
      : `found no service named ${service.name}`;
  }
  rmSync(serviceFile(key));
  return result;
}
