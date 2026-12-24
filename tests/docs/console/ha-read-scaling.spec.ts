// The page is a partial. The read scaling pages for AWS and Azure render it. The test runs on the
// "replicas" service of the run, and it deletes the read replica set that it creates.

import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { cloudClient, readCredentials } from "../lib/cloud.ts";
import type { TestService } from "./service.ts";
import {
  bindPage,
  captioned,
  chooseOption,
  clickAndWaitFor,
  escapeRegExp,
  expect,
  expectPath,
  openProject,
  openServiceOverview,
  openSqlEditor,
  selectService,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_ha-read-scaling.mdx", {
  covers: [
    "Create a read replica set",
    "Edit a read replica set",
    "Manage data lag for your read replica sets",
    "Delete a read replica set",
  ],
});
const OPERATIONS = doc.label("Operations");
const READ_SCALING = doc.label("Read scaling");
const ADD_REPLICA_SET = doc.label("Add a read replica set");
const CREATE_REPLICA_SET = doc.label("Create read replica set");
const COMPUTE_AND_STORAGE = doc.label("Compute and storage");
const APPLY = doc.label("Apply");
const DATABASE_PARAMETERS = doc.label("Database parameters");
const STREAMING_DELAY = doc.label("max_standby_streaming_delay");
const ARCHIVE_DELAY = doc.label("max_standby_archive_delay");
const APPLY_CHANGES = doc.label("Apply changes");
// The services list shows its cards or a table. The cards are what the page shows.
const CARD_VIEW = "Card view";

// Each change is to the run's own service or to its read replica set only (guard.ts). Console
// creates a read replica set as a standby fork of the service, with CreateServiceFork.
test.use({
  allowedMutations: [
    "CreateServiceFork",
    "SetPostgresParameters",
    "SetReplicaCount",
    "ResizeInstance",
    "DeleteService",
  ],
  // The spec deletes its read replica set. It may never delete the run's service itself.
  replicaSetOnlyMutations: ["DeleteService"],
});

const api = () => cloudClient(readCredentials());

// The replica set has a name that starts with docs-ci-, as each service of the tests does. A
// replica set that a run deleted a moment ago keeps its name for a while, so each run takes a new one.
const suffix = randomBytes(2).toString("hex");
const replicaName = (service: TestService) =>
  `${service.name}-replica-${suffix}`;

async function openReadScaling(page: Page): Promise<void> {
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page.getByRole("link", { name: READ_SCALING, exact: true }).click();
  await expectPath(page, /\/operations\/read-replicas$/);
}

// Delete the read replica set: the trash icon next to it ("Delete"), then the word that the dialog
// asks for.
async function deleteReplicaSet(
  page: Page,
  service: TestService,
  name: string,
): Promise<void> {
  await openServiceOverview(page, service);
  await openReadScaling(page);
  const row = page.getByRole("row").filter({ hasText: name });
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page
    .getByRole("dialog")
    .filter({ hasText: 'Type "DELETE" to confirm' });
  await dialog.getByRole("textbox").fill("DELETE");
  await dialog
    .getByRole("button", { name: "Delete replica set", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(row).toBeHidden();
  await expect
    .poll(
      async () =>
        (await api().listReplicaSets(service.id)).some(
          (set) => set.name === name,
        ),
      { timeout: 600_000, intervals: [10_000] },
    )
    .toBe(false);
}

test("create, change and delete a read replica set", async ({
  page,
  service,
}) => {
  // A read replica set takes some minutes to create.
  test.setTimeout(1_800_000);
  const replicaSet = async () =>
    (await api().listReplicaSets(service.id)).find(
      (set) => set.name === replicaName(service),
    );

  await openProject(page);
  await selectService(page, service);

  // The prerequisite: a read-only user on the primary. The statements come from the read-only role
  // page, without the password, so that no password goes through the editor. A second run on the
  // same service finds the roles already there.
  const editor = await openSqlEditor(page, "SQL Editor", service);
  for (const statement of [
    "CREATE ROLE readaccess",
    "GRANT USAGE ON SCHEMA public TO readaccess",
    "GRANT SELECT ON ALL TABLES IN SCHEMA public TO readaccess",
    "CREATE USER read_user",
    "GRANT readaccess TO read_user",
  ])
    await editor.run(
      `DO $$ BEGIN ${statement}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    );
  await editor.run(
    "SELECT 1 FROM pg_roles WHERE rolname = 'read_user' AND rolcanlogin",
    1,
  );

  // Create the set: one node of the smallest size, the defaults of the form.
  await openReadScaling(page);
  await page.getByRole("link", { name: ADD_REPLICA_SET, exact: true }).click();
  await page.getByRole("button", { name: "edit", exact: true }).click();
  await page.getByRole("textbox").last().fill(replicaName(service));
  await page.keyboard.press("Enter");
  await expect(
    page.getByText(replicaName(service), { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: CREATE_REPLICA_SET, exact: true })
    .click();
  await expectPath(page, /^\/projects\/<project>\/create_services\/complete$/);
  await expect
    .poll(async () => (await replicaSet())?.status, {
      timeout: 1_200_000,
      intervals: [15_000],
    })
    .toMatch(/^(active|ready)$/i);

  // The list on the primary shows the set, its status and lag, and its connection information
  // behind the link icon ("Connection info").
  await openServiceOverview(page, service);
  await openReadScaling(page);
  const row = page.getByRole("row").filter({ hasText: replicaName(service) });
  await expect(page.getByRole("columnheader", { name: "Lag" })).toBeVisible();
  await expect(row.getByText("Ready", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Connection info" }).click();
  const info = page.getByRole("dialog").filter({ hasText: "Quick connect" });
  await expect(info).toBeVisible();
  await info.getByRole("button", { name: "Close", exact: true }).click();
  await expect(info).toBeHidden();

  // The allowable lag: select the set, then change the two parameters on it.
  await row.getByRole("link", { name: replicaName(service) }).click();
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: DATABASE_PARAMETERS, exact: true })
    .click();
  // The two parameters are under `Advanced parameters`. The search narrows the grid to them.
  const showStandbyParameters = async () => {
    await page
      .getByRole("textbox", { name: "Search parameters" })
      .fill("max_standby");
    await page.getByRole("tab", { name: "Advanced parameters" }).click();
  };
  const rowOf = (parameter: string) =>
    page.getByRole("row").filter({
      has: page.getByRole("cell", {
        name: new RegExp(`^${escapeRegExp(parameter)}\\b`),
      }),
    });
  const valueOf = (parameter: string) =>
    rowOf(parameter).locator('[data-cy$="-cell-value"]');
  await showStandbyParameters();
  const wanted = new Map<string, string>();
  for (const parameter of [STREAMING_DELAY, ARCHIVE_DELAY]) {
    const value = valueOf(parameter);
    const parameterRow = rowOf(parameter);
    const next = String(Number(await value.textContent()) + 1000);
    wanted.set(parameter, next);
    // The edit icon shows only while the pointer is over the value.
    await value.hover();
    await parameterRow
      .getByRole("button", { name: "edit", exact: true })
      .click();
    await parameterRow.getByRole("textbox").fill(next);
    // A click outside the field keeps the value for the change.
    await page.getByText("Database configuration", { exact: true }).click();
    await expect(value.getByText(next, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: APPLY_CHANGES, exact: true }).click();
  const apply = page.getByRole("dialog", { name: "Apply changes?" });
  await clickAndWaitFor(
    page,
    apply.getByRole("button", { name: "Confirm", exact: true }),
    "SetPostgresParameters",
  );
  await expect(apply).toBeHidden();
  // The new values show on a new load of the page.
  await expect(async () => {
    await page.reload();
    await showStandbyParameters();
    for (const [parameter, next] of wanted)
      await expect(
        valueOf(parameter).getByText(next, { exact: true }),
      ).toBeVisible({
        timeout: 10_000,
      });
  }).toPass({ timeout: 300_000, intervals: [10_000] });

  // The compute of the set: "expand and click the read replica set under your primary service"
  // in the services list, then `Operations` > `Compute and storage`, then one size up. The list
  // has a card view and a table view, and Console keeps the choice for each user: the page shows
  // the cards.
  await openProject(page);
  await page.getByRole("radio", { name: CARD_VIEW, exact: true }).check();
  const primary = page
    .locator('[data-cy="service-card"]')
    .filter({ has: page.getByText(service.name, { exact: true }) });
  await primary.locator('[data-cy="show-read-replicas"]').click();
  await page
    .locator('[data-cy="read-replica-card"]')
    .filter({ has: page.getByText(replicaName(service), { exact: true }) })
    .click();
  await expectPath(
    page,
    new RegExp(`/services/(?!${service.id})\\w+/overview$`),
  );
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: COMPUTE_AND_STORAGE, exact: true })
    .click();
  await expectPath(page, /\/operations\/resources$/);
  await chooseOption(
    page,
    captioned(page, "CPU/Memory"),
    "1 CPU / 4 GiB Memory",
  );
  await page.getByRole("button", { name: APPLY, exact: true }).click();
  await apply.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(apply).toBeHidden();
  await expect
    .poll(async () => (await replicaSet())?.cpu_millis, { timeout: 300_000 })
    .toBe(1000);

  await deleteReplicaSet(page, service, replicaName(service));
});

// When the test fails with the read replica set in place, delete it: it costs as much as a service.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  for (const set of await api().listReplicaSets(service.id))
    await deleteReplicaSet(page, service, set.name);
});
