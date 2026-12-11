// The page is a partial, with the steps of _high-availability-setup.mdx. The high availability
// pages for AWS and Azure render it. The test runs on the "replicas" service of the run.

import type { Locator, Page } from "@playwright/test";
import { cloudClient, readCredentials } from "../lib/cloud.ts";
import { bindPage } from "../lib/labels.ts";
import type { TestService } from "./service.ts";
import {
  chooseOption,
  escapeRegExp,
  expect,
  expectPath,
  openProject,
  openServiceOverview,
  captioned,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_ha-high-availability.mdx");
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

// The change of strategy is to the run's own service only (guard.ts).
test.use({ allowedMutations: ["SetReplicaCount"] });

// The number of HA replicas of the service, from the API.
async function replicas(service: TestService): Promise<number> {
  const found = (await cloudClient(readCredentials()).getService(
    service.id,
  )) as {
    ha_replicas?: { replica_count?: number };
  };
  return found.ha_replicas?.replica_count ?? 0;
}

async function openHighAvailability(page: Page): Promise<void> {
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: HIGH_AVAILABILITY, exact: true })
    .click();
  await expectPath(page, /\/operations\/high-availability$/);
}

// The dialog that confirms a change of strategy. The page names it for the change that adds a
// replica. Console names the one that removes it "Are you sure?", so find it by its button.
function confirmDialog(page: Page, name?: string): Locator {
  return name
    ? page.getByRole("dialog", { name, exact: true })
    : page.getByRole("dialog").filter({
        has: page.getByRole("button", { name: CHANGE_CONFIG, exact: true }),
      });
}

// Remove the replica: the `Change configuration` tab, then the strategy with no replica.
async function removeReplica(page: Page, service: TestService): Promise<void> {
  await openHighAvailability(page);
  await page
    .getByRole("tab", { name: CHANGE_CONFIGURATION, exact: true })
    .click();
  await chooseOption(
    page,
    captioned(
      page.getByRole("tabpanel", { name: CHANGE_CONFIGURATION }),
      "Availability Needs",
    ),
    /^Non-production/,
  );
  await page
    .getByRole("button", { name: CHANGE_CONFIGURATION, exact: true })
    .click();
  const confirm = confirmDialog(page);
  await confirm
    .getByRole("button", { name: CHANGE_CONFIG, exact: true })
    .click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("No replica", { exact: true })).toBeVisible();
  await expect.poll(() => replicas(service), { timeout: 300_000 }).toBe(0);
}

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
  await openHighAvailability(page);

  // Enable: the `High` strategy has one replica. Its choice shows more radios whose names start
  // with "High", so look in the group of strategies only.
  const strategies = page
    .getByRole("radiogroup")
    .filter({ has: page.getByRole("radio", { name: /^Non-production\b/ }) });
  const highRadio = page.getByRole("radio", {
    name: new RegExp(`^${escapeRegExp(HIGH)}\\b`),
  });
  // A label around the whole group holds the radio too; click the label of the radio itself.
  await strategies.locator("label").filter({ has: highRadio }).last().click();
  await expect(strategies.locator(highRadio)).toBeChecked();
  await page
    .getByRole("button", { name: CHANGE_CONFIGURATION, exact: true })
    .click();
  const confirm = confirmDialog(page, CHANGE_DIALOG);
  await confirm
    .getByRole("button", { name: CHANGE_CONFIG, exact: true })
    .click();
  await expect(confirm).toBeHidden();
  await expect.poll(() => replicas(service), { timeout: 120_000 }).toBe(1);
  // The status on the page changes on the next load.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Enabled", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  }).toPass({ timeout: 120_000 });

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

  await removeReplica(page, service);
});

// When the test fails with a replica in place, remove it: a replica costs as much as the service.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  if ((await replicas(service)) === 0) return;
  await openServiceOverview(page, service);
  await removeReplica(page, service);
});
