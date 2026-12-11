// The Manage endpoints panel, which the AWS and the Azure private endpoint pages both use. Each
// spec binds the labels to its own page and passes them here.
//
// Opening the panel only reads: the run checks the aliases and the claim form, and stops before
// it claims an endpoint.

import type { Page } from "@playwright/test";
import { expect, expectPath, openProject } from "./console.ts";

export interface PrivateEndpointLabels {
  security: string;
  privateEndpoints: string;
  manageEndpoints: string;
  createTheEndpoint: string;
  alias: string;
  claimIt: string;
  endpointIdentifier: string;
  claimConnection: string;
}

// `alias` matches the alias of one region of the cloud provider. The page does not quote an alias.
export async function checkManageEndpoints(
  page: Page,
  labels: PrivateEndpointLabels,
  alias: RegExp,
): Promise<void> {
  await openProject(page);
  await page.getByRole("tab", { name: labels.security, exact: true }).click();
  await page
    .getByRole("link", { name: labels.privateEndpoints, exact: true })
    .click();
  await expectPath(
    page,
    /^\/projects\/<project>\/security\/private-endpoints$/,
  );
  await page
    .getByRole("button", { name: labels.manageEndpoints, exact: true })
    .click();

  const panel = page.getByRole("dialog", { name: labels.manageEndpoints });
  await expect(
    panel.getByText(labels.createTheEndpoint, { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("columnheader", { name: labels.alias, exact: true }),
  ).toBeVisible();
  await expect(panel.getByRole("cell", { name: alias }).first()).toBeVisible();
  await expect(panel.getByText(labels.claimIt, { exact: true })).toBeVisible();
  await expect(
    panel.getByRole("textbox", {
      name: labels.endpointIdentifier,
      exact: true,
    }),
  ).toBeEditable();
  await expect(
    panel.getByRole("button", { name: labels.claimConnection, exact: true }),
  ).toBeVisible();

  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toBeHidden();
}
