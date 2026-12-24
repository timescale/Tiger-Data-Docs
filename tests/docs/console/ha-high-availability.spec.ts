// The page is a partial, with the steps of _high-availability-setup.mdx. The high availability
// pages for AWS and Azure render it. The test runs on the "replicas" service of the run.

import type { Locator, Page } from "@playwright/test";
import {
  bindPage,
  captioned,
  chooseOption,
  escapeRegExp,
  expect,
  openProject,
  openServiceOverview,
  selectService,
  test,
} from "./console.ts";
import {
  addHaReplica,
  haReplicas,
  removeHaReplica,
  type HaLabels,
} from "./high-availability.ts";

const doc = bindPage("src/partials/_ha-high-availability.mdx", {
  covers: ["Choose an HA strategy"],
});
const OPERATIONS = doc.label("Operations");
const HIGH_AVAILABILITY = doc.label("High availability");
const HIGH = doc.label("High");
const CHANGE_CONFIGURATION = doc.label("Change configuration");
const CHANGE_DIALOG = doc.label("Change high availability configuration");
const CHANGE_CONFIG = doc.label("Change config");
const ACTIVE_CONFIGURATION = doc.label("Active configuration");
const ROLE = doc.label("Role");
const READ_ENDPOINT = doc.label("Read endpoint");
const OVERVIEW = doc.label("Overview");
const CONNECTION_GUIDE = doc.label("Connection guide");
const CONNECT = doc.label("Connect");

const labels: HaLabels = {
  operations: OPERATIONS,
  highAvailability: HIGH_AVAILABILITY,
  changeConfiguration: CHANGE_CONFIGURATION,
  changeDialog: CHANGE_DIALOG,
  changeConfig: CHANGE_CONFIG,
};

// The change of strategy is to the run's own service only (guard.ts).
test.use({ allowedMutations: ["SetReplicaCount"] });

// The Role drop-down of a connection dialog: choose `Read endpoint` in it.
async function chooseReadEndpoint(page: Page, dialog: Locator): Promise<void> {
  await chooseOption(page, captioned(dialog, ROLE), READ_ENDPOINT);
  await expect(dialog.getByText(READ_ENDPOINT, { exact: true })).toBeVisible();
}

test("add an HA replica, read its endpoint, then remove it", async ({
  page,
  service,
}) => {
  // One HA replica takes some minutes to catch up.
  test.setTimeout(1_200_000);
  await openProject(page);
  await selectService(page, service);
  // Enable: the `High` strategy has one replica.
  await addHaReplica(
    page,
    service,
    labels,
    new RegExp(`^${escapeRegExp(HIGH)}\\b`),
  );

  // The connection information of the replica, from `Active configuration`, when the replica is
  // ready. The page calls the control "the link icon next to the replica"; its accessible name is
  // "Connection info".
  await page
    .getByRole("tab", { name: ACTIVE_CONFIGURATION, exact: true })
    .click();
  const replica = page
    .getByRole("tabpanel", { name: ACTIVE_CONFIGURATION })
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: "Connection info" }) });
  await expect(async () => {
    await page.reload();
    await page
      .getByRole("tab", { name: ACTIVE_CONFIGURATION, exact: true })
      .click();
    await expect(replica.getByText("Ready", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  }).toPass({ timeout: 900_000, intervals: [10_000] });
  await replica.getByRole("button", { name: "Connection info" }).click();
  const info = page.getByRole("dialog", { name: "Connection info" });
  await chooseReadEndpoint(page, info);
  await expect(info.getByText("Running reads on an HA replica?")).toBeVisible();
  await info.getByRole("button", { name: "Close", exact: true }).click();
  await expect(info).toBeHidden();

  // The same, from `Overview` > `Connection guide` next to `Connect`.
  await page.getByRole("tab", { name: OVERVIEW, exact: true }).click();
  await expect(page.getByText(CONNECT, { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: CONNECTION_GUIDE, exact: true })
    .click();
  const guide = page.getByRole("dialog", { name: CONNECT });
  await chooseReadEndpoint(page, guide);
  await guide.getByRole("button", { name: "Close", exact: true }).click();
  await expect(guide).toBeHidden();

  await removeHaReplica(page, service, labels);
});

// When the test fails with a replica in place, remove it: a replica costs as much as the service.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  if ((await haReplicas(service)) === 0) return;
  await openServiceOverview(page, service);
  await removeHaReplica(page, service, labels);
});
