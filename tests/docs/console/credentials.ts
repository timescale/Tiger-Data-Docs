// Client credentials, for the client credentials page and the CI/CD section of the fork page.
//
// A client credential is a live key pair for the whole project. So:
// - A test creates one only when DOCS_TEST_PROJECT_ACTIONS is "true" (needProjectActions).
// - Console gives the fixture the public key of the new credential (learn in console.ts). The
//   guard lets the test rename and delete that credential only (guard.ts).
// - The test renames the credential to a docs-ci- name, as the page does, and deletes it.
// - removeCredentials deletes each credential of the test that is still there, also after a
//   failure, and fails when it cannot confirm that the credential is gone.
// - No message holds a key: at most the last four characters of the public key. The default name
//   of a credential can look like a key, so no locator and no message holds it (markRows).

import type { Page } from "@playwright/test";
import { PREFIX } from "../lib/cloud.ts";
import { type BoundPage, bindPage } from "../lib/labels.ts";
import { projectId } from "./auth.ts";
import {
  clickAndWaitFor,
  expect,
  loadAndRead,
  type MadeByTest,
  markRows,
  marked,
  rowMenu,
  typeSecret,
} from "./console.ts";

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

// Click `Create credentials` on the settings page, see the `Public key` and the `Secret key`, and
// click `Done`. Returns the public key, which Console gave the fixture.
export async function createCredential(
  page: Page,
  made: MadeByTest,
  labels: ReturnType<typeof credentialLabels>,
): Promise<string> {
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
    .toBe(before + 1);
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

// The row of a credential, by its present name. The name goes to the page only (markRows).
async function credentialRow(page: Page, name: string) {
  await expect
    .poll(() => markRows(page, name, "credential"), {
      message: "one row of the table holds the name of the credential",
    })
    .toBe(1);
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
  await rowMenu(await credentialRow(page, credential.name)).click();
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

// `⋮` > `Delete`, type the name of the credential, and click `Delete`.
export async function deleteCredential(
  page: Page,
  made: MadeByTest,
  accessKey: string,
): Promise<void> {
  const credential = made.credentials.find((c) => c.accessKey === accessKey)!;
  await rowMenu(await credentialRow(page, credential.name)).click();
  await page.getByRole("menuitem", { name: DELETE, exact: true }).click();
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.getByText(ARE_YOU_SURE) });
  await typeSecret(dialog.getByRole("textbox"), credential.name);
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

// The teardown: delete each credential of the test that is still in the project, and confirm in
// a new answer of Console that none is left. A failure names what to delete by hand.
export async function removeCredentials(
  page: Page,
  made: MadeByTest,
): Promise<void> {
  for (const credential of made.credentials) {
    try {
      const data = await loadAndRead(page, settingsPath(), "GetPATRecords");
      const keys = (
        (data.getPATRecords ?? []) as {
          clientCredentials?: { accessKey?: string };
        }[]
      ).map((record) => record.clientCredentials?.accessKey);
      if (keys.includes(credential.accessKey))
        await deleteCredential(page, made, credential.accessKey);
      const after = await loadAndRead(page, settingsPath(), "GetPATRecords");
      const left = (
        (after.getPATRecords ?? []) as {
          clientCredentials?: { accessKey?: string };
        }[]
      ).some(
        (record) =>
          record.clientCredentials?.accessKey === credential.accessKey,
      );
      expect(left, "the credential is still in the project").toBe(false);
      console.log(
        `Removed the client credential of this test, ${ending(credential.accessKey)}`,
      );
    } catch (error) {
      throw new Error(
        `The client credential of this test, ${ending(credential.accessKey)}, may still be in the project. Delete it in Console > Settings. ${(error as Error).message}`,
      );
    }
  }
}
