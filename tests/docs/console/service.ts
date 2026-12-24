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
    const name = `${PREFIX}${randomBytes(4).toString("hex")}`;
    const created = await client.createService(name, REGION[key]);
    service = checked({ id: created.service_id, name, created: true });
  }
  // Write the file first, so the teardown can delete the service when the wait fails.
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
  if (service.created) {
    // The API refuses to delete a service with a read replica set, so delete those first. The HA
    // replicas go with the service.
    const client = cloudClient(readCredentials());
    await client.deleteReplicaSets(service.id);
    await client.deleteService(service.id);
  }
  rmSync(serviceFile(key));
  return service.created ? `deleted ${service.name}` : `kept ${service.name}`;
}
