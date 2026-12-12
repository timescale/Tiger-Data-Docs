// The page is a partial. The service overview pages for AWS and Azure render it.

import {
  bindPage,
  escapeRegExp,
  expect,
  openProject,
  openSqlEditor,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_service-overview.mdx", {
  covers: [],
});
const PROJECT_TABS = [
  "Services",
  "Security",
  "Exporters",
  "Activity",
  "Settings",
  "CLI / MCP",
  "Members",
  "Billing",
].map((name) => doc.label(name));
const SUPPORT = doc.label("Support");
const SERVICE_TABS = [
  "Overview",
  "Actions",
  "Explorer",
  "Monitoring",
  "Connectors",
  "Operations",
].map((name) => doc.label(name));
const SQL_EDITOR = doc.label("SQL Editor");

test("the project tabs, the service tabs and SQL Editor", async ({
  page,
  service,
}) => {
  await openProject(page);
  for (const name of PROJECT_TABS)
    await expect(page.getByRole("tab", { name, exact: true })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: SUPPORT, exact: true }),
  ).toBeEnabled();

  await selectService(page, service);
  // The name of a tab can end with a count, such as the open recommendations on `Monitoring`.
  for (const name of SERVICE_TABS)
    await expect(
      page.getByRole("tab", { name: new RegExp(`^${escapeRegExp(name)}\\b`) }),
    ).toBeEnabled();

  const editor = await openSqlEditor(page, SQL_EDITOR, service);
  await editor.run("SELECT 1 WHERE current_database() = 'tsdb'", 1);
});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip("Data view: it runs in a frame of PopSQL, another site, which a test cannot drive", () => {});
test.skip("Move SQL Editor with the window icon: the icon has no name that a test can find", () => {});
