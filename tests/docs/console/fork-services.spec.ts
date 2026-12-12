// The page is a partial: the fork pages for AWS and Azure render it.
//
// What the test proves: Console forks a service, and the fork shows in `Services` with the
// name of the service that it comes from; the recovery fork form asks for the point of recovery
// and the UTC offset; `Create credentials` gives a public key and a secret key for the CI/CD
// secret. It uses the run's own service ("replicas" lane, see
// playwright.config.ts). The fork gets a docs-ci- name that the test types, so the guard lets the
// create through, and the API deletes the fork by the ID that Console gives, also after a failure.
//
// Each procedure, or part of one, that no test runs is a named skip with its reason: in the
// bindPage call, and at the end of this file.

import { cloudClient, readCredentials } from "../lib/cloud.ts";
import {
  bindPage,
  captioned,
  clickAndWaitFor,
  expect,
  expectPath,
  needProjectActions,
  openProject,
  selectService,
  test,
} from "./console.ts";
import { runServiceName } from "./service.ts";
import {
  CREDENTIAL_MUTATIONS,
  createCredential,
  credentialLabels,
  credentialName,
  deleteCredential,
  removeCredentials,
  renameCredential,
} from "./credentials.ts";

const doc = bindPage("src/partials/_fork-services.mdx", {
  covers: [
    "Development forks",
    "PITR forks",
    "Integrate service forks in your CI/CD pipeline",
  ],
  skips: {
    "Manage forks > Tiger CLI": "it needs the Tiger CLI and its log in",
  },
});
const OPERATIONS = doc.label("Operations");
const SERVICE_MANAGEMENT = doc.label("Service management");
const FORK_SERVICE = doc.label("Fork service");
const SERVICES = doc.label("Services");
const CREATE_RECOVERY_FORK = doc.label("Create recovery fork");
const CREATE_CREDENTIALS = doc.label("Create credentials");
// The CI/CD section creates a credential with the controls of this page.
const CREDENTIALS = credentialLabels(doc);

// What Console shows, which the page describes in words: the name field of the fork, the label
// of a fork in the services list, and the fields of the point of recovery.
const SERVICE_NAME = "Service name:";
const FORKED_FROM = "Forked from:";
const POINT_OF_RECOVERY = "Point of recovery";
const UTC_OFFSET = "UTC offset";

// The link of the CI/CD section.
const SETTINGS_URL = "https://console.cloud.tigerdata.com/dashboard/settings";

const api = () => cloudClient(readCredentials());

test.describe("forks", () => {
  test.use({ allowedMutations: ["CreateServiceFork"] });

  // The tag of the run is in the name, so the cleanup step of the workflow finds the fork too.
  const forkName = runServiceName();

  // Delete the fork by the ID that Console gave, or by its name when the answer did not come.
  // A fork that is still being made can refuse the delete, so try again until it goes.
  test.afterEach(async ({ made }) => {
    const ids = async () => [
      ...new Set([
        ...made.forkIds,
        ...(await api().listServices())
          .filter((s) => s.name === forkName)
          .map((s) => s.service_id),
      ]),
    ];
    if (!(await ids()).length) return;
    await expect
      .poll(
        async () => {
          const left = (await api().listServices()).filter(
            (s) =>
              (made.forkIds.includes(s.service_id) || s.name === forkName) &&
              s.status !== "DELETING" &&
              s.status !== "DELETED",
          );
          for (const fork of left)
            await api()
              .deleteService(fork.service_id)
              .catch(() => {});
          return left.length;
        },
        {
          message: `the fork of this test, ${forkName}, is deleted. If not, delete it in Console`,
          timeout: 600_000,
          intervals: [15_000],
        },
      )
      .toBe(0);
    console.log(`Deleted the fork of this test, ${forkName}`);
  });

  test("fork the service, and find the fork in Services", async ({
    page,
    service,
    made,
  }) => {
    test.setTimeout(900_000);
    // `Operations` > `Service management`, then `Fork service`.
    await openProject(page);
    await selectService(page, service);
    await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
    await page
      .getByRole("link", { name: SERVICE_MANAGEMENT, exact: true })
      .click();
    await page.getByRole("link", { name: FORK_SERVICE, exact: true }).click();
    await expectPath(
      page,
      new RegExp(
        `^/projects/<project>/create_services/standard_fork/${service.id}$`,
      ),
    );
    // Configure the fork: the defaults, with a name that the test types. Then `Fork service`.
    await page.getByRole("button", { name: "edit", exact: true }).click();
    await captioned(page, SERVICE_NAME, "textbox")
      .getByRole("textbox")
      .fill(forkName);
    await clickAndWaitFor(
      page,
      page.getByRole("button", { name: FORK_SERVICE, exact: true }),
      "CreateServiceFork",
    );
    await expect
      .poll(() => made.forkIds.length, {
        message: "Console gives the ID of the fork",
      })
      .toBe(1);
    expect(
      (await api().getService(made.forkIds[0])).name,
      "the name of the fork",
    ).toBe(forkName);

    // The fork shows in `Services` with the name of the service that it comes from.
    await openProject(page);
    await page.getByRole("tab", { name: SERVICES, exact: true }).click();
    const card = page
      .locator("div")
      .filter({ has: page.getByText(forkName, { exact: true }) })
      .filter({ has: page.getByText(`${FORKED_FROM} ${service.name}`) })
      .last();
    await expect(card, "the fork in Services").toBeVisible({
      timeout: 120_000,
    });
  });
});

test("open the recovery fork form, and read the point of recovery", async ({
  page,
  service,
}) => {
  await openProject(page);
  await selectService(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: SERVICE_MANAGEMENT, exact: true })
    .click();
  await page
    .getByRole("link", { name: CREATE_RECOVERY_FORK, exact: true })
    .click();
  await expectPath(
    page,
    new RegExp(
      `^/projects/<project>/create_services/recovery_fork/${service.id}$`,
    ),
  );
  await expect(
    page.getByText(POINT_OF_RECOVERY, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(UTC_OFFSET)).toBeVisible();
  // The test does not submit the form.
  await expect(
    page.getByRole("button", { name: CREATE_RECOVERY_FORK, exact: true }),
  ).toBeVisible();
});

test("the link of the CI/CD section opens the client credentials", async ({
  page,
}) => {
  await page.goto(SETTINGS_URL);
  await expectPath(page, /^\/projects\/<project>\/settings$/);
  await expect(
    page.getByRole("button", { name: CREATE_CREDENTIALS, exact: true }),
  ).toBeEnabled();
});

test.describe("credentials for the CI/CD secret", () => {
  test.use({ allowedMutations: CREDENTIAL_MUTATIONS });

  test.afterEach(async ({ page, made }) => {
    await removeCredentials(page, made);
  });

  test("create a client credential, then remove it", async ({ page, made }) => {
    needProjectActions();
    await page.goto(SETTINGS_URL);
    await expectPath(page, /^\/projects\/<project>\/settings$/);
    const accessKey = await createCredential(page, made, CREDENTIALS);
    // The page then stores the keys in GitHub. The test renames the credential to a test name
    // and deletes it, with the controls of the client credentials page.
    await renameCredential(page, made, accessKey, credentialName(accessKey));
    await deleteCredential(page, made, accessKey);
  });
});

test.skip("Integrate service forks in your CI/CD pipeline, GitHub steps: needs a GitHub repository and its secrets", () => {});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip('PITR forks, from "Confirm by clicking Create recovery fork" on: the test reads the form and does not submit it. On a service minutes old, the form can flag the default point of recovery as out of range', () => {});
