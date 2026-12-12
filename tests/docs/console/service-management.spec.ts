// The page is a partial. The service management pages for AWS and Azure render it.
//
// Each procedure, or part of one, that no test runs is a named skip with its reason: in the
// bindPage call, and at the end of this file.

import { cloudClient, readCredentials } from "../lib/cloud.ts";
import {
  bindPage,
  expect,
  expectPath,
  expectServing,
  openProject,
  openServiceOverview,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_service-management.mdx", {
  covers: [
    "Change the service environment",
    "Pause a service",
    "Delete a service",
  ],
  skips: {
    "Convert a free service to a standard one":
      "the service of the run is a standard one, and the conversion cannot be undone",
  },
});
const OPERATIONS = doc.label("Operations");
const ENVIRONMENT = doc.label("Environment");
const CHANGE_ENVIRONMENT = doc.label("Change service environment");
const SERVICE_MANAGEMENT = doc.label("Service management");
const PAUSE_SERVICE = doc.label("Pause service");
const RESUME_SERVICE = doc.label("Resume service");
const DELETE_SERVICE = doc.label("Delete service");
const DELETE_DIALOG = doc.label("Delete service?");
const DELETE = doc.label("DELETE");

// Each change is to the run's own service only (guard.ts). Nothing here may delete a service.
test.use({
  allowedMutations: ["SetServiceEnvironmentTag", "ToggleService"],
});

const api = () => cloudClient(readCredentials());

test("change the environment to production and back to development", async ({
  page,
  service,
}) => {
  const environment = async () =>
    (
      (await api().getService(service.id)) as {
        metadata?: { environment?: string };
      }
    ).metadata?.environment;
  // The tag that the service pages show next to the name of the service.
  const tag = (name: string) =>
    page
      .locator('[data-cy="environment-tag"]')
      .getByText(name, { exact: true });

  await openProject(page);
  await selectService(page, service);
  for (const [option, value] of [
    ["#prod", "PROD"],
    ["#dev", "DEV"],
  ]) {
    await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
    await page.getByRole("link", { name: ENVIRONMENT, exact: true }).click();
    await expectPath(page, /\/operations\/environment$/);
    await expect(
      page.getByText(CHANGE_ENVIRONMENT, { exact: true }),
    ).toBeVisible();
    const radio = page.getByRole("radio", {
      name: new RegExp(`^${option}\\b`),
    });
    await page.locator("label").filter({ has: radio }).click();
    await expect(radio).toBeChecked();
    await expect.poll(environment, { timeout: 60_000 }).toBe(value);
    await openServiceOverview(page, service);
    await expect(tag(option)).toBeVisible();
  }
});

test("pause the service, then resume it", async ({ page, service }) => {
  // The waits below are 2 to 10 minutes each: a pause or a resume can be slow. The default test
  // timeout of 2 minutes cut a slow resume.
  test.setTimeout(900_000);
  const status = async () => (await api().getService(service.id)).status;

  await openProject(page);
  await selectService(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: SERVICE_MANAGEMENT, exact: true })
    .click();
  await expectPath(page, /\/operations\/management$/);

  // The dialog names the service that it pauses. It must be the run's own.
  await page.getByRole("button", { name: PAUSE_SERVICE, exact: true }).click();
  const pause = page.getByRole("dialog", {
    name: `${PAUSE_SERVICE}: ${service.name}?`,
    exact: true,
  });
  await pause.getByRole("button", { name: PAUSE_SERVICE, exact: true }).click();
  await expect(pause).toBeHidden();
  await expect
    .poll(status, { timeout: 300_000, intervals: [5_000] })
    .toBe("PAUSED");
  // The status on the page changes on the next load.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Paused", { exact: true }).first()).toBeVisible(
      { timeout: 10_000 },
    );
  }).toPass({ timeout: 120_000 });

  await page.getByRole("button", { name: RESUME_SERVICE, exact: true }).click();
  const resume = page.getByRole("dialog", {
    name: `${RESUME_SERVICE}: ${service.name}?`,
    exact: true,
  });
  await resume
    .getByRole("button", { name: RESUME_SERVICE, exact: true })
    .click();
  await expect(resume).toBeHidden();
  await expect(
    page.getByRole("button", { name: PAUSE_SERVICE, exact: true }),
  ).toBeVisible({ timeout: 300_000 });
  await expect
    .poll(status, { timeout: 600_000, intervals: [5_000] })
    .toBe("READY");
  await expectServing(page, service);
});

// When a test fails with the service paused, resume it, and when it fails while the service
// resumes, wait: the next specs need the service running.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  const status = async () => (await api().getService(service.id)).status;
  if ((await status()) === "PAUSED") {
    await openServiceOverview(page, service);
    await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
    await page
      .getByRole("link", { name: SERVICE_MANAGEMENT, exact: true })
      .click();
    await page
      .getByRole("button", { name: RESUME_SERVICE, exact: true })
      .click();
    await page
      .getByRole("dialog", {
        name: `${RESUME_SERVICE}: ${service.name}?`,
        exact: true,
      })
      .getByRole("button", { name: RESUME_SERVICE, exact: true })
      .click();
  }
  await expect
    .poll(status, { timeout: 600_000, intervals: [5_000] })
    .toBe("READY");
  await expectServing(page, service);
});

// The test stops before the last click: it types `DELETE`, checks that the delete button is
// enabled, and cancels. The dialog names the service that it deletes. It must be the run's own.
test("the delete dialog asks for DELETE, and the test cancels it", async ({
  page,
  service,
}) => {
  await openProject(page);
  await selectService(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: SERVICE_MANAGEMENT, exact: true })
    .click();
  await page.getByRole("button", { name: DELETE_SERVICE, exact: true }).click();
  const dialog = page
    .getByRole("dialog", { name: DELETE_DIALOG, exact: true })
    .filter({ hasText: service.name });
  const confirm = dialog.getByRole("button", {
    name: DELETE_SERVICE,
    exact: true,
  });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox").fill(DELETE);
  await expect(confirm).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip("Reset your service password: the page gives no steps, and Console asks for the password of the Console account", () => {});
test.skip("Delete a service, the last click: it would delete the service of the run. The test types DELETE and cancels", () => {});
