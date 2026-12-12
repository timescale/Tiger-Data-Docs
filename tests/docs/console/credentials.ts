// Client credentials, for the client credentials page and the CI/CD section of the fork page.
//
// A client credential is a live key pair for the whole project. So:
// - A test creates one only when DOCS_TEST_PROJECT_ACTIONS is "true" (needProjectActions).
// - Console gives the fixture the public key of the new credential (learn in console.ts). The
//   guard lets the test rename and delete that credential only (guard.ts).
// - The steps of the page find the row of the credential by its public key (credential-row.ts):
//   a default name can be in several rows, and an empty name is in every row.
// - The teardown does not use the table. It deletes the credential by its public key with the
//   call of Console that the delete button sends, from the page, so the guard checks it too. Then
//   it confirms with a new answer of Console that the key is gone, or fails and says what to
//   delete by hand.
// - When a test loses track of a credential, no later test of the run creates one (stopOnDoubt).
// - No message holds a key: at most the last four characters of the public key. No message and no
//   locator holds the default name of a credential.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { PREFIX } from "../lib/cloud.ts";
import { type BoundPage, bindPage } from "../lib/labels.ts";
import { projectId } from "./auth.ts";
import {
  clickAndWaitFor,
  expect,
  type MadeByTest,
  marked,
  rowMenu,
  test,
} from "./console.ts";
import { type CredentialTable, credentialRow } from "./credential-row.ts";

export const CREDENTIAL_MUTATIONS = [
  "CreatePATRecord",
  "RenamePATRecord",
  "DeletePATRecord",
];

// The controls that rename and delete a credential, as the client credentials page names them.
const doc = bindPage("src/partials/_security-client-credentials.mdx");
const RENAME_CREDENTIAL = doc.label("Rename credential");
const EDIT_CREDENTIAL_NAME = doc.label("Edit credential name");
const ACCEPT = doc.label("Accept");
const DELETE = doc.label("Delete");
const ARE_YOU_SURE = doc.label("Are you sure");
const PUBLIC_KEY = doc.label("Public key");

// The calls that the teardown sends itself: the documents of Console, from its bundle. The read
// asks for the public keys only.
const KEYS_QUERY =
  "query GetPATRecords($projectId: ID!) { getPATRecords(projectID: $projectId) { clientCredentials { accessKey } } }";
const DELETE_MUTATION =
  "mutation DeletePATRecord($accessKey: String!, $projectId: ID!) { deletePATRecord(deletePATRecordInput: { accessKey: $accessKey, projectId: $projectId }) }";

// The controls that create a credential, as the page of the spec names them. Call it at the top of
// the spec, outside a test (see bindPage).
export function credentialLabels(page: BoundPage) {
  return {
    createCredentials: page.label("Create credentials"),
    publicKey: page.label("Public key"),
    secretKey: page.label("Secret key"),
    done: page.label("Done"),
  };
}

const ending = (key: string) => `public key ending ${key.slice(-4)}`;
const settingsPath = () => `/projects/${projectId()}/settings`;

// The name that the test gives to its credential: the prefix, the run and the end of the key, so
// that two tests of one run give different names.
export const credentialName = (accessKey: string) =>
  `${PREFIX}${(process.env.DOCS_TEST_CONSOLE_RUN ?? "").replace(/^docs-console-/, "")}-${accessKey.slice(-4).toLowerCase()}`;

// The mark of a run that lost track of a credential. Both lanes write to the same output folder,
// and Playwright empties it at the start of each run.
const doubtFile = () =>
  join(test.info().project.outputDir, "client-credential-doubt");

// Fail the test, and make each later credential test of the run fail before it creates one.
function stopOnDoubt(reason: string): never {
  writeFileSync(doubtFile(), reason);
  throw new Error(
    `${reason}. The run creates no other client credential. Check Console > Settings for a credential of this run.`,
  );
}

// Click `Create credentials` on the settings page, see the `Public key` and the `Secret key`, and
// click `Done`. Returns the public key, which Console gave the fixture.
export async function createCredential(
  page: Page,
  made: MadeByTest,
  labels: ReturnType<typeof credentialLabels>,
): Promise<string> {
  if (existsSync(doubtFile()))
    throw new Error(
      "An earlier test of this run lost track of a client credential, so this test creates none",
    );
  const before = made.credentials.length;
  await clickAndWaitFor(
    page,
    page.getByRole("button", { name: labels.createCredentials, exact: true }),
    "CreatePATRecord",
  );
  await expect
    .poll(() => made.credentials.length, {
      message: "Console gives the public key of the new credential",
    })
    .toBe(before + 1)
    .catch(() =>
      stopOnDoubt(
        "The create answer of Console gave no public key for the new credential",
      ),
    );
  const { accessKey } = made.credentials[before];
  console.log(
    `Created the client credential of this test, ${ending(accessKey)}`,
  );
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.getByText(labels.publicKey, { exact: true }) });
  await expect(
    dialog.getByText(labels.secretKey, { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: labels.done, exact: true }).click();
  await expect(dialog).toBeHidden();
  return accessKey;
}

// The row of the credential with this public key, marked in the page. The table comes to the test
// to choose the row (credentialRow), and the key goes to the page only as an argument. Before the
// test acts, the page confirms that the marked row still holds the key.
async function rowOfKey(page: Page, accessKey: string) {
  await expect(
    page.getByRole("columnheader", { name: PUBLIC_KEY, exact: true }),
  ).toBeVisible();
  let index = -1;
  await expect(async () => {
    const table = await page.evaluate((): CredentialTable => {
      const text = (cells: Element[]) => cells.map((c) => c.textContent ?? "");
      const rows = [...document.querySelectorAll('[role="row"]')];
      return {
        headers: text([...document.querySelectorAll('[role="columnheader"]')]),
        rows: rows
          .filter((row) => !row.querySelector('[role="columnheader"]'))
          .map((row) =>
            text([...row.querySelectorAll('[role="cell"],[role="gridcell"]')]),
          ),
      };
    });
    index = credentialRow(table, accessKey, PUBLIC_KEY);
  }, "one row of the table holds the public key of the credential").toPass({
    timeout: 20_000,
  });
  const holds = await page.evaluate(
    ([chosen, key]) => {
      const rows = [...document.querySelectorAll('[role="row"]')].filter(
        (row) => !row.querySelector('[role="columnheader"]'),
      );
      for (const row of rows) row.removeAttribute("data-docs-test");
      const row = rows[chosen as number];
      if (!(row?.textContent ?? "").includes(key as string)) return false;
      row.setAttribute("data-docs-test", "credential");
      return true;
    },
    [index, accessKey],
  );
  expect(holds, "the chosen row holds the public key of the credential").toBe(
    true,
  );
  return marked(page, "credential");
}

// `⋮` > `Rename credential`, type the new name, and click `Accept`.
export async function renameCredential(
  page: Page,
  made: MadeByTest,
  accessKey: string,
  newName: string,
): Promise<void> {
  const credential = made.credentials.find((c) => c.accessKey === accessKey)!;
  await rowMenu(await rowOfKey(page, accessKey)).click();
  await page.getByRole("menuitem", { name: RENAME_CREDENTIAL }).click();
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.getByText(EDIT_CREDENTIAL_NAME) });
  await dialog.getByRole("textbox").fill(newName);
  await clickAndWaitFor(
    page,
    dialog.getByRole("button", { name: ACCEPT, exact: true }),
    "RenamePATRecord",
  );
  await expect(page.getByText(newName, { exact: true })).toBeVisible();
  await expect
    .poll(() => credential.name, { message: "Console renamed the credential" })
    .toBe(newName);
}

// `⋮` > `Delete`, type the name of the credential, and click `Delete`. The test renamed the
// credential first, so its name is a test name.
export async function deleteCredential(
  page: Page,
  made: MadeByTest,
  accessKey: string,
): Promise<void> {
  const credential = made.credentials.find((c) => c.accessKey === accessKey)!;
  expect(
    credential.name.startsWith(PREFIX),
    "the credential has the test name",
  ).toBe(true);
  await rowMenu(await rowOfKey(page, accessKey)).click();
  await page.getByRole("menuitem", { name: DELETE, exact: true }).click();
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.getByText(ARE_YOU_SURE) });
  await dialog.getByRole("textbox").fill(credential.name);
  await clickAndWaitFor(
    page,
    dialog.getByRole("button", { name: DELETE, exact: true }),
    "DeletePATRecord",
  );
  await expect
    .poll(() => credential.deleted, {
      message: "Console deleted the credential",
    })
    .toBe(true);
}

// Is a credential with this public key in the project? A call from the page to Console, with the
// session of the run. The key is compared in the page, and only the answer comes back.
export async function credentialInProject(
  page: Page,
  accessKey: string,
): Promise<boolean> {
  const answer = await page.evaluate(
    async ([query, project, key]) => {
      const response = await fetch("/api/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operationName: "GetPATRecords",
          query,
          variables: { projectId: project },
        }),
      });
      const json = await response.json().catch(() => undefined);
      const records = json?.data?.getPATRecords;
      return {
        status: response.status,
        read: Array.isArray(records),
        present: Array.isArray(records)
          ? records.some(
              (r: { clientCredentials?: { accessKey?: string } }) =>
                r.clientCredentials?.accessKey === key,
            )
          : false,
      };
    },
    [KEYS_QUERY, projectId(), accessKey],
  );
  if (answer.status !== 200 || !answer.read)
    throw new Error(
      `Console did not list the client credentials (HTTP ${answer.status})`,
    );
  return answer.present;
}

// Delete the credential with this public key with the call that the delete button sends. The call
// goes from the page, so the guard lets it through only for a key that this test made.
async function deleteByKey(page: Page, accessKey: string): Promise<void> {
  const answer = await page.evaluate(
    async ([mutation, project, key]) => {
      try {
        const response = await fetch("/api/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operationName: "DeletePATRecord",
            query: mutation,
            variables: { accessKey: key, projectId: project },
          }),
        });
        const json = await response.json().catch(() => undefined);
        return { status: response.status, errors: json?.errors?.length ?? 0 };
      } catch {
        // The guard aborted the call. It prints the reason.
        return { status: 0, errors: 0 };
      }
    },
    [DELETE_MUTATION, projectId(), accessKey],
  );
  if (answer.status !== 200 || answer.errors)
    throw new Error(
      `DeletePATRecord failed: HTTP ${answer.status}, ${answer.errors} errors`,
    );
}

// The teardown: for each credential that the test made, delete it by its public key if it is still
// in the project, and confirm with a new answer of Console that it is gone. It does not use the
// table of the page. A failure says what to delete by hand, and stops the credential tests of the
// run.
export async function removeCredentials(
  page: Page,
  made: MadeByTest,
): Promise<void> {
  for (const { accessKey } of made.credentials) {
    try {
      // A Console page gives the call the session and the origin of the run.
      await page.goto(settingsPath());
      const present = await credentialInProject(page, accessKey);
      if (present) await deleteByKey(page, accessKey);
      await expect
        .poll(() => credentialInProject(page, accessKey), {
          message: "the credential is gone from the project",
          timeout: 30_000,
          intervals: [2_000],
        })
        .toBe(false);
      console.log(
        present
          ? `Removed the client credential of this test, ${ending(accessKey)}`
          : `The client credential of this test is gone, ${ending(accessKey)}`,
      );
    } catch (error) {
      stopOnDoubt(
        `The client credential of this test, ${ending(accessKey)}, may still be in the project: ${(error as Error).message}`,
      );
    }
  }
}
