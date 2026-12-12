import {
  bindPage,
  escapeRegExp,
  expect,
  expectPath,
  openProject,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/content/docs/integrate/find-connection-details.mdx", {
  covers: ["Create client credentials"],
  skips: {
    "Find your project and service ID":
      "the controls that show the IDs, the arrows of the project switcher and the dots of a service, have no name that a test can find",
  },
});
const SERVICE_INFO = doc.label("Service Info");
const CONNECT = doc.label("Connect");
const CONNECTION_GUIDE = doc.label("Connection guide");
const FORGOT_PASSWORD = doc.label("Forgot your password?");
const SETTINGS = doc.label("Settings");
const CREATE_CREDENTIALS = doc.label("Create credentials");

test("the connection guide of a service shows its connection details", async ({
  page,
  service,
}) => {
  await openProject(page);
  await selectService(page, service);
  // `Service Info` > `Connect` > `Connection guide`. The status of the service, such as `Ready`,
  // can follow the heading in the same element. The match is case-sensitive, so a heading with
  // other capital letters fails the test.
  await expect(
    page
      .getByText(new RegExp(`^${escapeRegExp(SERVICE_INFO)}(?![a-z])`))
      .first(),
  ).toBeVisible();
  await expect(page.getByText(CONNECT, { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: CONNECTION_GUIDE, exact: true })
    .click();
  const guide = page.getByRole("dialog", { name: CONNECT });
  await expect(
    guide.getByRole("link", { name: FORGOT_PASSWORD, exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guide).toBeHidden();
});

// A click on the button creates a key in the project, so the test stops before it.
test("the project settings have the control that creates client credentials", async ({
  page,
}) => {
  await openProject(page);
  await page.getByRole("tab", { name: SETTINGS, exact: true }).click();
  await expectPath(page, /^\/projects\/<project>\/settings$/);
  await expect(
    page.getByRole("button", { name: CREATE_CREDENTIALS, exact: true }),
  ).toBeEnabled();
});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip("Create client credentials, from the click on Create credentials on: the click creates a key pair. The client credentials spec runs it when DOCS_TEST_PROJECT_ACTIONS is true", () => {});
test.skip("Connect to MST, the MST tab: no MST account", () => {});
