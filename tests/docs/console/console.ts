// The fixtures and helpers of the Console specs.
//
// Rules for a spec, because the repository and its CI logs are public:
// - Assert with toBeVisible, toBeEnabled, toBeChecked and toHaveCount on locators that name the
//   expected text. These matchers print the locator, not the text of the page. Do not use
//   toHaveText or toContainText on text that Console shows: they print what they received.
// - Never print a value that Console shows: no cell, no connection string, no key.
// - Check a query result by its row count, with a query that returns rows only when the check
//   passes (see SqlEditor.run).

import {
  expect,
  test as base,
  type Locator,
  type Page,
} from "@playwright/test";
import { cloudClient, readCredentials } from "../lib/cloud.ts";
import {
  type BoundPage,
  bindPage as bindPageOf,
  type Procedures,
} from "../lib/labels.ts";
import { CONSOLE_URL, projectId } from "./auth.ts";
import { type Allowance, refusal } from "./guard.ts";
import {
  connection,
  readService,
  type ServiceKey,
  type TestService,
} from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

// The read replica sets of the run's service, which an allowed mutation may name too. The API lists
// the replica sets of the service, which proves that they belong to it.
async function replicaSetIds(service: TestService): Promise<string[]> {
  const sets = await cloudClient(readCredentials()).listReplicaSets(service.id);
  return sets.map((set) => set.id);
}

export const test = base.extend<{
  serviceKey: ServiceKey;
  service: TestService;
  allowedMutations: string[];
  replicaSetOnlyMutations: string[];
  newServiceMutations: string[];
}>({
  // Which service of the run a project uses (see service.ts). The config sets it per project.
  serviceKey: ["main", { option: true }],

  // The service of the run. readService() refuses a name that does not start with docs-ci-.
  service: async ({ serviceKey }, use) => use(readService(serviceKey)),

  // The Console mutations that a spec may send, and only for the run's own service (guard.ts). A
  // spec sets them with test.use({ allowedMutations: [...] }). The default is none.
  allowedMutations: [[], { option: true }],

  // Of the allowed mutations, the ones that may act on a read replica set of the run's service
  // only, never on the service itself, such as DeleteService.
  replicaSetOnlyMutations: [[], { option: true }],

  // Of the allowed mutations, the ones that create a new service, such as CreateService in the
  // wizard. They name no service, and the new service must have a docs-ci- name.
  newServiceMutations: [[], { option: true }],

  page: async (
    {
      page,
      allowedMutations,
      replicaSetOnlyMutations,
      newServiceMutations,
      serviceKey,
    },
    use,
    testInfo,
  ) => {
    // A project with no service of the run, such as the wizard, may name no service.
    const service = serviceKey === "none" ? undefined : readService(serviceKey);
    const allowance: Allowance = {
      mutations: allowedMutations,
      replicaSetOnly: replicaSetOnlyMutations,
      newService: newServiceMutations,
      serviceId: service?.id ?? "",
      replicaSetIds: [],
    };
    const refused: string[] = [];
    // Refuse each Console call that writes, unless the allowance of the spec covers it.
    await page.route(`${CONSOLE_URL}/api/**`, async (route) => {
      const request = route.request();
      const check = () =>
        refusal(request.method(), request.url(), request.postData(), allowance);
      let why = check();
      // A read replica set has its own ID. Read the replica sets of the service again, then check
      // once more: a spec can create a replica set and then change it.
      if (service && why?.endsWith("is not the run's own")) {
        // When the API fails, the IDs stay as they were, and the call stays refused.
        allowance.replicaSetIds = await replicaSetIds(service).catch(
          () => allowance.replicaSetIds,
        );
        why = check();
      }
      if (!why) return route.continue();
      refused.push(why);
      // The step that waits for this call fails later. Say now which call the guard stopped.
      console.log(`The run refused a Console call: ${why}`);
      return route.abort();
    });
    // The cookie banner can cover a control at any time. Close it when it shows.
    await page.addLocatorHandler(
      page.getByRole("dialog", { name: "Cookie Consent Banner" }),
      (banner) =>
        banner.getByRole("button", { name: "Close this dialog" }).click(),
    );
    await use(page);
    // When a locator finds no element, Playwright adds a snapshot of the whole page to the error,
    // with all its text, and writes it to error-context.md. No option turns this off, so remove the
    // snapshot here, after the test records the error and before Playwright writes the file.
    for (const error of testInfo.errors)
      delete (error as { errorContext?: string }).errorContext;
    expect(
      refused,
      "Console calls that change state, refused by the run",
    ).toEqual([]);
  },
});

export { expect };

// The path of the page with the ID of the project replaced, for messages: the logs are public.
export function pathOf(page: Page): string {
  return new URL(page.url()).pathname.replace(
    /^\/projects\/[^/]+/,
    "/projects/<project>",
  );
}

// Wait until the path of the page matches. A failure prints the path, without the project ID.
export async function expectPath(page: Page, expected: RegExp): Promise<void> {
  await expect
    .poll(() => pathOf(page), { message: "path of the page" })
    .toMatch(expected);
}

export const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The services list of the test project, where each project-level tab shows.
export async function openProject(page: Page): Promise<void> {
  await page.goto(`/projects/${projectId()}/services`);
  await expectPath(page, /^\/projects\/<project>\/services$/);
}

// Click the test service in the services list, by its exact name, as a reader selects a service.
// Then the URL must hold the ID of that service.
export async function selectService(
  page: Page,
  service: TestService,
): Promise<void> {
  await page.getByText(service.name, { exact: true }).click();
  await expectPath(
    page,
    new RegExp(`^/projects/<project>/services/${service.id}/overview$`),
  );
}

export interface SqlEditor {
  // Type the statement, press the run button and wait for the result. The run passes when the
  // statement succeeds and, when `rows` is given, returns `rows` rows. The text of the result is
  // never read.
  run(sql: string, rows?: number, runLabel?: string): Promise<void>;
}

// Open the SQL editor at the foot of a service page with the control that the page names, and
// check that it runs on the test service. The page must be a page of the test service.
export async function openSqlEditor(
  page: Page,
  label: string,
  service: TestService,
): Promise<SqlEditor> {
  // The accessible name of the bar starts with its label. "Expand SQL editor" does not.
  const bar = page.getByRole("button", {
    name: new RegExp(`^${escapeRegExp(label)}\\b`),
  });
  await expect(bar).toBeVisible();
  // Console keeps the editor open or closed for each user. Close it first, so that the label is
  // what opens it.
  if ((await bar.getAttribute("aria-expanded")) === "true")
    await page
      .getByRole("button", { name: "Collapse SQL editor", exact: true })
      .click();
  await expect(bar).not.toHaveAttribute("aria-expanded", "true");
  await page.getByText(label, { exact: true }).click();
  await expect(bar).toHaveAttribute("aria-expanded", "true");

  // The panel has no name of its own: it is the smallest box with the bar and the run button.
  const panel: Locator = page
    .locator("div")
    .filter({ has: bar })
    .filter({ has: page.getByRole("button", { name: "Run", exact: true }) })
    .last();
  // The editor names the service that it runs on. It must be the test service.
  await expect(
    panel.getByText(`Service: ${service.name}`, { exact: true }),
  ).toBeVisible();

  return {
    async run(sql, rows, runLabel = "Run") {
      const editor = panel.getByRole("code");
      await editor.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Delete");
      await page.keyboard.insertText(sql);
      // A write that misses leaves the last statement in the editor. Then it must not run.
      await expect(editor).toContainText(sql);
      await panel.getByRole("button", { name: runLabel, exact: true }).click();
      // The click replaces the last result with "Querying...", so the result below is new.
      await expect(panel.getByText(/^(Success|Failed)$/)).toBeVisible({
        timeout: 60_000,
      });
      await expect(
        panel.getByText("Success", { exact: true }),
        `the statement failed: ${sql}`,
      ).toBeVisible();
      if (rows === undefined) return;
      await expect(
        panel.getByText(rows === 1 ? "(1 row)" : `(${rows} rows)`),
        `the statement returned a different number of rows: ${sql}`,
      ).toBeVisible();
    },
  };
}

// The overview of the test service, by its ID. Use it to come back to a service that a spec has
// selected already, for example to load the page again.
export async function openServiceOverview(
  page: Page,
  service: TestService,
): Promise<void> {
  await page.goto(`/projects/${projectId()}/services/${service.id}/overview`);
  await expectPath(
    page,
    new RegExp(`^/projects/<project>/services/${service.id}/overview$`),
  );
}

// Wait until the service runs SQL again: try a query on a new load of the page until it answers.
export async function expectServing(
  page: Page,
  service: TestService,
  timeout = 600_000,
): Promise<void> {
  await expectQuery(page, service, "SELECT 1", timeout);
}

// Note the time on the server, before a change that restarts it (see expectRestarted).
export async function markRestart(
  page: Page,
  service: TestService,
): Promise<void> {
  await openServiceOverview(page, service);
  const editor = await openSqlEditor(page, "SQL Editor", service);
  await editor.run("DROP TABLE IF EXISTS docs_test_restart");
  await editor.run("CREATE TABLE docs_test_restart AS SELECT now() AS marked");
}

const RESTARTED =
  "SELECT 1 FROM docs_test_restart WHERE pg_postmaster_start_time() > marked";

// Wait until the server has restarted since markRestart, and runs SQL again. The API status can
// stay READY through a restart, and a query can still answer before the restart begins, so ask the
// server when it started.
//
// SQL Editor goes through Console, and it can reach the new server while the old server still
// takes connections from outside and shuts down. Then the next spec fails on psql with "the
// database system is shutting down", or Console shows a pooler without its host. So also wait
// until psql from outside reaches the new server three times in a row.
export async function expectRestarted(
  page: Page,
  service: TestService,
  timeout = 600_000,
): Promise<void> {
  await expectQuery(page, service, RESTARTED, timeout);
  const { url } = await connection(service);
  const terminal = await ConsoleTerminal.open({ DOCS_TEST_SERVICE_URL: url }, [
    url,
  ]);
  try {
    let inARow = 0;
    await expect
      .poll(
        async () => {
          const rows = await terminal
            .rows("DOCS_TEST_SERVICE_URL", RESTARTED)
            .catch(() => 0);
          inARow = rows === 1 ? inARow + 1 : 0;
          return inARow;
        },
        {
          message: "psql from outside reaches the restarted server",
          timeout,
          intervals: [5_000],
        },
      )
      .toBe(3);
  } finally {
    await terminal.close();
  }
}

// Run a query that returns one row when the check passes. Try again on a new load of the page
// until it does.
export async function expectQuery(
  page: Page,
  service: TestService,
  sql: string,
  timeout: number,
): Promise<void> {
  await expect(async () => {
    await openServiceOverview(page, service);
    const editor = await openSqlEditor(page, "SQL Editor", service);
    await editor.run(sql, 1);
  }, `the service answers: ${sql}`).toPass({
    timeout,
    intervals: [5_000, 10_000],
  });
}

// Open the react-select drop-down that sits in `box` and choose `option`. The select has no name of
// its own, so the caller passes the box that holds its caption (see captioned).
export async function chooseOption(
  page: Page,
  box: Locator,
  option: string | RegExp,
): Promise<void> {
  await expect(async () => {
    await box.getByRole("combobox").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("listbox")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("option", { name: option }).click();
}

// The smallest box in `root` (the page or a dialog) that holds both the caption text and one
// control with this role: the box of a field or a drop-down and its caption. Console often shows a
// caption that is not the label of its control. The inner locators of a filter come from the page,
// not from `root`: a filter finds them inside each box.
export function captioned(
  root: Page | Locator,
  caption: string,
  role: Parameters<Page["getByRole"]>[0] = "combobox",
): Locator {
  const page =
    "page" in root && typeof root.page === "function"
      ? root.page()
      : (root as Page);
  return root
    .locator("div")
    .filter({ has: page.getByText(caption, { exact: true }) })
    .filter({ has: page.getByRole(role) })
    .last();
}

// Type a secret value, such as an address, into a field. A fill that fails prints its value in
// the call log, and the logs are public. A click and insertText print no value.
export async function typeSecret(field: Locator, value: string): Promise<void> {
  await field.click();
  await field.press("ControlOrMeta+A");
  await field.page().keyboard.insertText(value);
  expect(
    (await field.inputValue()) === value,
    "the field holds the typed value",
  ).toBe(true);
}

// Click a control that sends a Console mutation, and wait until its answer comes back. A page that
// moves on while the request is in flight can cut it off: a parameter change then never restarts
// the service.
export async function clickAndWaitFor(
  page: Page,
  control: Locator,
  operationName: string,
): Promise<void> {
  const answer = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/query" &&
      (response.request().postData() ?? "").includes(
        `"operationName":"${operationName}"`,
      ),
  );
  await control.click();
  expect((await answer).ok(), `the answer to ${operationName}`).toBe(true);
}

// Bind the spec to its page (bindPage in lib/labels.ts): the labels and fences of the page, and
// what the spec does with each procedure of it. Each skip becomes a skipped test of the spec, with
// the procedure and the reason in its title. Call it at the top of the spec.
export function bindPage(rel: string, procedures: Procedures): BoundPage {
  const doc = bindPageOf(rel, procedures);
  for (const [name, reason] of Object.entries(procedures.skips ?? {}))
    test.skip(`${name}: ${reason}`, () => {});
  return doc;
}
