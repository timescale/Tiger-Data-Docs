// The page is a partial: the client credentials pages for AWS and Azure render it.
//
// What the tests prove: `Settings` > `Create credentials` gives a `Public key` and a
// `Secret key`; `Rename credential` gives the credential a new name; `Delete` deletes it after
// the reader types its name. The first test reads the settings page and creates nothing. The
// second test proves the rest with a real credential, only when DOCS_TEST_PROJECT_ACTIONS is
// "true": see credentials.ts for how the test finds, deletes and confirms its own credential. The
// first test also checks the read that the teardown of the second test uses.

import {
  bindPage,
  expect,
  expectPath,
  needProjectActions,
  openProject,
  test,
} from "./console.ts";
import {
  CREDENTIAL_MUTATIONS,
  createCredential,
  credentialLabels,
  credentialInProject,
  credentialName,
  deleteCredential,
  removeCredentials,
  renameCredential,
} from "./credentials.ts";

const doc = bindPage("src/partials/_security-client-credentials.mdx", {
  covers: ["Create client credentials", "Delete client credentials"],
});
const SETTINGS = doc.label("Settings");
const NAME = doc.label("Name");
const PUBLIC_KEY = doc.label("Public key");
const CREDENTIALS = credentialLabels(doc);

test("Settings shows the client credentials and Create credentials", async ({
  page,
}) => {
  // Log in to Console and click `Settings`.
  await openProject(page);
  await page.getByRole("tab", { name: SETTINGS, exact: true }).click();
  await expectPath(page, /^\/projects\/<project>\/settings$/);
  await expect(
    page.getByRole("button", {
      name: CREDENTIALS.createCredentials,
      exact: true,
    }),
  ).toBeEnabled();
  await expect(
    page.getByRole("columnheader", { name: NAME, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: PUBLIC_KEY, exact: true }),
  ).toBeVisible();
  // The teardown of the next test reads the credentials with a call of its own. Check that call
  // here, with a key that no credential has, so that the teardown is known to work.
  expect(
    await credentialInProject(page, "docs-ci-no-such-public-key"),
    "the read of the teardown answers, and finds no such key",
  ).toBe(false);
});

test.describe("a client credential of the test", () => {
  test.use({ allowedMutations: CREDENTIAL_MUTATIONS });

  test.afterEach(async ({ page, made }) => {
    await removeCredentials(page, made);
  });

  test("create a client credential, rename it, and delete it", async ({
    page,
    made,
  }) => {
    needProjectActions();
    await openProject(page);
    await page.getByRole("tab", { name: SETTINGS, exact: true }).click();
    await expectPath(page, /^\/projects\/<project>\/settings$/);
    // `Create credentials`, see the keys, and `Done`.
    const accessKey = await createCredential(page, made, CREDENTIALS);
    // `⋮` > `Rename credential`, type the new name, and `Accept`.
    await renameCredential(page, made, accessKey, credentialName(accessKey));
    // `⋮` > `Delete`, type the name, and `Delete`.
    await deleteCredential(page, made, accessKey);
  });
});
