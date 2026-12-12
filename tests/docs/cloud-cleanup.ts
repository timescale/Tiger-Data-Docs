// Delete the doc-test services that a cancelled run left behind: the services whose name starts
// with docs-ci- and that are older than three hours. A run deletes its own service in its
// teardown, and the Console jobs also in a step after the tests (console/cleanup-run.ts). No run
// takes three hours. One service that fails or is slow does not stop the others
// (deleteServices in lib/cloud.ts). .github/workflows/doc-tests-nightly.yml runs this
// script after the cloud tests:
//
//   node tests/docs/cloud-cleanup.ts
//
// It needs TIGER_PUBLIC_KEY, TIGER_SECRET_KEY and DOCTEST_PROJECT_ID. It prints the names of the
// doc-test services only, never the names of the other services in the project. It always prints
// the deleted services, the services that it could not delete, and the doc-test services that are
// left. When a deletion fails, the script exits with code 1.

import { cloudClient, isTestService, readCredentials } from "./lib/cloud.ts";

const client = cloudClient(readCredentials());
const { deleted, failed } = await client.deleteStale(3 * 3600_000);
console.log(
  deleted.length
    ? `Deleted ${deleted.length} stale doc-test services: ${deleted.join(", ")}`
    : "Deleted no stale doc-test service.",
);
console.log(
  failed.length
    ? `Could not delete ${failed.length} stale doc-test services:\n${failed.map((f) => `- ${f.name}: ${f.error}`).join("\n")}`
    : "No deletion failed.",
);
// A service that a run deleted a moment ago can still show as DELETING.
const left = (await client.listServices()).filter((s) => isTestService(s.name));
console.log(
  left.length
    ? `Doc-test services in the project: ${left.map((s) => `${s.name} (${s.status})`).join(", ")}`
    : "No doc-test service is left in the project.",
);
if (failed.length) process.exitCode = 1;
