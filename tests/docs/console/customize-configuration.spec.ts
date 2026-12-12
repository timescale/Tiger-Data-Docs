// The page is a partial. The configuration pages for AWS and Azure render it.

import {
  bindPage,
  clickAndWaitFor,
  escapeRegExp,
  expect,
  expectPath,
  expectQuery,
  openProject,
  openServiceOverview,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_customize-configuration.mdx", {
  covers: ["Modify a configuration parameter"],
});
const OPERATIONS = doc.label("Operations");
const DATABASE_PARAMETERS = doc.label("Database parameters");
const COMMON_PARAMETERS = doc.label("Common parameters");
// The page gives this parameter as an example of a change that needs a restart.
const PARAMETER = doc.label("timescaledb.max_background_workers");
const APPLY_AND_RESTART = doc.label("Apply changes and restart");
const CONFIRM = doc.label("Confirm");

// The change is to the run's own service only (guard.ts).
test.use({ allowedMutations: ["SetPostgresParameters"] });

test("change a parameter that needs a restart, and restart", async ({
  page,
  service,
}) => {
  test.setTimeout(900_000);
  const openParameters = async () => {
    await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
    await page
      .getByRole("link", { name: DATABASE_PARAMETERS, exact: true })
      .click();
    await expectPath(page, /\/operations\/database_parameters$/);
    await page
      .getByRole("tab", { name: COMMON_PARAMETERS, exact: true })
      .click();
  };
  // After an edit, the name cell also says "Restart required", so match the start of its name.
  const row = page.getByRole("row").filter({
    has: page.getByRole("cell", {
      name: new RegExp(`^${escapeRegExp(PARAMETER)}\\b`),
    }),
  });
  const value = row.locator('[data-cy$="-cell-value"]');

  await openProject(page);
  await selectService(page, service);
  await openParameters();

  // Edit the value: hover it, press the edit icon, type the new value, and click outside the
  // field. The new value is one more than the current one, in the range of the parameter.
  const next = String(Number(await value.textContent()) + 1);
  await value.hover();
  await row.getByRole("button", { name: "edit", exact: true }).click();
  await row.getByRole("textbox").fill(next);
  await page.getByText("Database configuration", { exact: true }).click();
  await expect(
    row.getByText("Restart required", { exact: true }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: APPLY_AND_RESTART, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Apply changes?" });
  await clickAndWaitFor(
    page,
    dialog.getByRole("button", { name: CONFIRM, exact: true }),
    "SetPostgresParameters",
  );
  await expect(dialog).toBeHidden();

  // The new value shows when the service is back from the restart.
  await expect(async () => {
    await openServiceOverview(page, service);
    await openParameters();
    await expect(value.getByText(next, { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  }).toPass({ timeout: 600_000, intervals: [10_000] });
  // The parameter takes effect only when the server restarts, so the running value proves both.
  await expectQuery(
    page,
    service,
    `SELECT 1 WHERE current_setting('${PARAMETER}') = '${next}'`,
  );
});
