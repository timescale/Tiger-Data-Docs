import {
  bindPage,
  expect,
  expectPath,
  openProject,
  openSqlEditor,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage(
  "src/content/docs/build/data-management/run-queries-from-tiger-console.mdx",
  {
    covers: ["SQL editor"],
    skips: {
      "Data view":
        "Data view and its SQL assistant run in a frame of PopSQL, another site, which a test cannot drive",
    },
  },
);
const OPERATIONS = doc.label("Operations");
const SECURITY = doc.label("Security");
const PASSWORDLESS_ACCESS = doc.label("Passwordless access");
const ALLOW_PASSWORDLESS = doc.label("Allow passwordless database access");
const SQL_EDITOR = doc.label("SQL Editor");
const TEST_QUERY = doc.label("SELECT CURRENT_DATE;");
const RUN = doc.label("Run");

test("SQL Editor runs the test query on a service", async ({
  page,
  service,
}) => {
  await openProject(page);
  await selectService(page, service);

  // The setting that turns SQL Editor on or off. The test reads it and does not change it.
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
  await expect(allow).toBeEnabled();
  await expect(allow).toBeChecked();

  const editor = await openSqlEditor(page, SQL_EDITOR, service);
  await editor.run(TEST_QUERY, 1, RUN);
  // The result is the date of today.
  await editor.run("SELECT 1 WHERE CURRENT_DATE = now()::date", 1);
});
