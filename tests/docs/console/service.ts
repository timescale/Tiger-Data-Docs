// The Tiger Cloud service of a Console run. The setup creates it through the API (lib/cloud.ts),
// the specs open it in Console by its exact name, and the teardown deletes it.
//
// The project holds services that other people use. So a spec gets the service only from
// readService(), which refuses a name that does not start with docs-ci-, and lib/cloud.ts deletes
// only such a service.

import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cloudClient,
  isTestService,
  PREFIX,
  readCredentials,
} from "../lib/cloud.ts";

export interface TestService {
  id: string;
  name: string;
  created: boolean; // false for a service from DOCS_TEST_CONSOLE_SERVICE: the run does not delete it
}

// The setup, the specs and the teardown run in different processes. playwright.config.ts gives
// them one run name, so they read the same file. The file holds no secret.
function serviceFile(): string {
  const run = process.env.DOCS_TEST_CONSOLE_RUN;
  if (!run)
    throw new Error(
      "DOCS_TEST_CONSOLE_RUN is not set; run the tests with `pnpm test:console`",
    );
  return join(tmpdir(), `${run}.json`);
}

function checked(service: TestService): TestService {
  if (!isTestService(service.name))
    throw new Error(
      `refused to use service "${service.name}": its name does not start with "${PREFIX}"`,
    );
  return service;
}

// Create the service of this run, or take the one that DOCS_TEST_CONSOLE_SERVICE names, and wait
// until it is READY.
export async function createService(): Promise<TestService> {
  const client = cloudClient(readCredentials());
  const reuse = process.env.DOCS_TEST_CONSOLE_SERVICE;
  let service: TestService;
  if (reuse) {
    const found = (await client.listServices()).find((s) => s.name === reuse);
    if (!found)
      throw new Error(
        `DOCS_TEST_CONSOLE_SERVICE: no service is named "${reuse}"`,
      );
    service = checked({ id: found.service_id, name: reuse, created: false });
  } else {
    const name = `${PREFIX}${randomBytes(4).toString("hex")}`;
    const created = await client.createService(name);
    service = checked({ id: created.service_id, name, created: true });
  }
  // Write the file first, so the teardown can delete the service when the wait fails.
  writeFileSync(serviceFile(), JSON.stringify(service));
  await client.waitForReady(service.id);
  return service;
}

export function readService(): TestService {
  return checked(JSON.parse(readFileSync(serviceFile(), "utf8")));
}

// Delete the service that this run created. Keep a service from DOCS_TEST_CONSOLE_SERVICE.
export async function deleteService(): Promise<string | undefined> {
  let service: TestService;
  try {
    service = readService();
  } catch (error) {
    // No file: the setup did not get as far as creating a service.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (service.created)
    await cloudClient(readCredentials()).deleteService(service.id);
  rmSync(serviceFile());
  return service.created ? `deleted ${service.name}` : `kept ${service.name}`;
}
