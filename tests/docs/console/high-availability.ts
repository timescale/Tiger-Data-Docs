// The steps of _high-availability-setup.mdx, which more than one page renders: open the high
// availability settings, add one HA replica, and remove it. Each spec binds the labels to its own
// page and passes them here.

import type { Locator, Page } from "@playwright/test";
import { cloudClient, readCredentials } from "../lib/cloud.ts";
import { captioned, chooseOption, expect, expectPath } from "./console.ts";
import type { TestService } from "./service.ts";

export interface HaLabels {
  operations: string;
  highAvailability: string;
  changeConfiguration: string;
  changeDialog: string;
  changeConfig: string;
}

// The number of HA replicas of the service, from the API.
export async function haReplicas(service: TestService): Promise<number> {
  const found = (await cloudClient(readCredentials()).getService(
    service.id,
  )) as { ha_replicas?: { replica_count?: number } };
  return found.ha_replicas?.replica_count ?? 0;
}

export async function openHighAvailability(
  page: Page,
  labels: HaLabels,
): Promise<void> {
  await page.getByRole("tab", { name: labels.operations, exact: true }).click();
  await page
    .getByRole("link", { name: labels.highAvailability, exact: true })
    .click();
  await expectPath(page, /\/operations\/high-availability$/);
}

// The dialog that confirms a change of strategy. The page names it for the change that adds a
// replica. Console names the one that removes it "Are you sure?", so find that one by its button.
function confirmDialog(page: Page, labels: HaLabels, name?: string): Locator {
  return name
    ? page.getByRole("dialog", { name, exact: true })
    : page.getByRole("dialog").filter({
        has: page.getByRole("button", {
          name: labels.changeConfig,
          exact: true,
        }),
      });
}

// Add one HA replica: choose the strategy, click `Change configuration`, then `Change config` in
// the dialog. `strategy` matches the name of the radio of a strategy with one replica.
export async function addHaReplica(
  page: Page,
  service: TestService,
  labels: HaLabels,
  strategy: RegExp,
): Promise<void> {
  await openHighAvailability(page, labels);
  // The choice of a strategy shows more radios whose names start with "High", so look in the
  // group of strategies only.
  const strategies = page
    .getByRole("radiogroup")
    .filter({ has: page.getByRole("radio", { name: /^Non-production\b/ }) });
  const radio = page.getByRole("radio", { name: strategy });
  // A label around the whole group holds the radio too; click the label of the radio itself.
  await strategies.locator("label").filter({ has: radio }).last().click();
  await expect(strategies.locator(radio)).toBeChecked();
  await page
    .getByRole("button", { name: labels.changeConfiguration, exact: true })
    .click();
  const confirm = confirmDialog(page, labels, labels.changeDialog);
  await confirm
    .getByRole("button", { name: labels.changeConfig, exact: true })
    .click();
  await expect(confirm).toBeHidden();
  await expect.poll(() => haReplicas(service), { timeout: 120_000 }).toBe(1);
  // The status on the page changes on the next load.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Enabled", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  }).toPass({ timeout: 120_000 });
}

// Remove the replica: the `Change configuration` tab, then the strategy with no replica.
export async function removeHaReplica(
  page: Page,
  service: TestService,
  labels: HaLabels,
): Promise<void> {
  await openHighAvailability(page, labels);
  await page
    .getByRole("tab", { name: labels.changeConfiguration, exact: true })
    .click();
  await chooseOption(
    page,
    captioned(
      page.getByRole("tabpanel", { name: labels.changeConfiguration }),
      "Availability Needs",
    ),
    /^Non-production/,
  );
  await page
    .getByRole("button", { name: labels.changeConfiguration, exact: true })
    .click();
  const confirm = confirmDialog(page, labels);
  await confirm
    .getByRole("button", { name: labels.changeConfig, exact: true })
    .click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("No replica", { exact: true })).toBeVisible();
  await expect.poll(() => haReplicas(service), { timeout: 300_000 }).toBe(0);
}
