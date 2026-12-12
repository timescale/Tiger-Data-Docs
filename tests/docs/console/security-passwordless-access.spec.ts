// The page is a partial. The passwordless access pages for AWS and Azure render it.

import {
  bindPage,
  escapeRegExp,
  expect,
  expectPath,
  openProject,
  openServiceOverview,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_security-passwordless-access.mdx", {
  covers: ["Select your service in Tiger Console"],
});
const OPERATIONS = doc.label("Operations");
const SECURITY = doc.label("Security");
const PASSWORDLESS_ACCESS = doc.label("Passwordless access");
const ALLOW_PASSWORDLESS = doc.label("Allow passwordless database access");
const SQL_EDITOR = doc.label("SQL Editor");

// The switch changes the run's own service only (guard.ts).
test.use({ allowedMutations: ["TogglePopSQLIntegration"] });

test("turn passwordless database access off, then on again", async ({
  page,
  service,
}) => {
  await openProject(page);
  await selectService(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page.getByRole("link", { name: SECURITY, exact: true }).click();
  await page
    .getByRole("tab", { name: PASSWORDLESS_ACCESS, exact: true })
    .click();
  await expectPath(page, /\/operations\/security$/);

  const allow = page.getByRole("checkbox", {
    name: ALLOW_PASSWORDLESS,
    exact: true,
  });
  // The switch draws over its checkbox, so the click goes to the label that holds both.
  const toggle = page.locator("label").filter({ has: allow });
  // The bar of the SQL editor at the foot of each service page.
  const sqlEditor = page.getByRole("button", {
    name: new RegExp(`^${escapeRegExp(SQL_EDITOR)}\\b`),
  });
  await expect(allow).toBeChecked();
  await expect(sqlEditor).toBeVisible();

  // Off: the service page no longer offers SQL Editor.
  await toggle.click();
  await expect(allow).not.toBeChecked();
  await expect(sqlEditor).toBeHidden();

  // On: SQL Editor comes back on this page, and on a new load of the service.
  await toggle.click();
  await expect(allow).toBeChecked();
  await expect(sqlEditor).toBeVisible();
  await expect(async () => {
    await openServiceOverview(page, service);
    await expect(sqlEditor).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 180_000 });
});

// When the test fails with the setting off, turn it on again: the next specs use SQL Editor.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  await openServiceOverview(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page.getByRole("link", { name: SECURITY, exact: true }).click();
  await page
    .getByRole("tab", { name: PASSWORDLESS_ACCESS, exact: true })
    .click();
  const allow = page.getByRole("checkbox", {
    name: ALLOW_PASSWORDLESS,
    exact: true,
  });
  await expect(allow).toBeAttached();
  if (!(await allow.isChecked()))
    await page.locator("label").filter({ has: allow }).click();
  await expect(allow).toBeChecked();
});
