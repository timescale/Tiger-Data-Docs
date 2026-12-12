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
  type Response,
} from "@playwright/test";
import { cloudClient, readCredentials } from "../lib/cloud.ts";
import { CONSOLE_URL, projectId } from "./auth.ts";
import { callBody, type CallName } from "./calls.ts";
import { type Allowance, type Made, refusal } from "./guard.ts";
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

// The switch of the tests that act outside the run's own services: they create a client
// credential, send an invitation or change the role of a member. See tests/docs/README.md.
export const PROJECT_ACTIONS = "DOCS_TEST_PROJECT_ACTIONS";

// Skip the current test unless the switch is on.
export function needProjectActions(): void {
  test.skip(
    process.env[PROJECT_ACTIONS] !== "true",
    `${PROJECT_ACTIONS} is not "true". This test acts on the project, outside the run's services (see tests/docs/README.md)`,
  );
}

// The addresses of the members specs. Each is a secret: no test prints it, and no locator holds
// it (see markRows). A spec never invites or changes the account that the tests log in as, or the
// owner of the project, so such an address counts as not given.
export function memberAddresses(env = process.env): {
  invite: string;
  role: string;
} {
  const never = [env.CONSOLE_EMAIL, env.DOCTEST_INPUT_OWNER_EMAIL]
    .filter(Boolean)
    .map((address) => address!.trim().toLowerCase());
  const given = (name: string) => {
    const address = (env[name] ?? "").trim().toLowerCase();
    return address && !never.includes(address) ? address : "";
  };
  return {
    invite: given("DOCTEST_INPUT_INVITE_EMAIL"),
    role: given("DOCTEST_INPUT_ROLE_EMAIL"),
  };
}

// What one test made in the project, from the answers of Console to the mutations and queries of
// the page. The guard reads it (guard.ts), and the teardowns read it to remove what the test made.
export interface MadeByTest extends Made {
  credentials: { accessKey: string; name: string; deleted: boolean }[];
  forkIds: string[]; // services that CreateServiceFork made
  // The spec is about to invite the configured address, and no invitation to it exists.
  invited: boolean;
  // The configured member: the user ID, and the role before the test. Empty until the Members
  // page loads.
  member: { userId: string; roleBefore: string };
}

type Answer = Record<string, unknown> | undefined;

// The operations of a request to /api/query: one, or a batch.
function operations(
  body: string | null,
): { operationName?: string; variables?: Record<string, unknown> }[] {
  try {
    return [JSON.parse(body ?? "")].flat();
  } catch {
    return [];
  }
}

const LEARNED = new Set([
  "CreatePATRecord",
  "RenamePATRecord",
  "DeletePATRecord",
  "ConfigureIPAllowList",
  "CreateServiceFork",
  "InviteProjectMember",
  "GetProjectInvites",
  "GetProjectMembers",
]);

// Read one answer of Console into `made`. Unknown shapes change nothing: then the guard refuses
// the next mutation on the object, and the test fails with the name of that mutation.
async function learn(
  response: Response,
  made: MadeByTest,
  addresses: { invite: string; role: string },
): Promise<void> {
  if (new URL(response.url()).pathname !== "/api/query") return;
  const sent = operations(response.request().postData());
  if (!sent.some((op) => LEARNED.has(op.operationName ?? ""))) return;
  let answers: unknown[];
  try {
    answers = [await response.json()].flat();
  } catch {
    return;
  }
  const same = (a: unknown, b: string) =>
    typeof a === "string" && b !== "" && a.trim().toLowerCase() === b;
  sent.forEach((op, i) => {
    // A mutation that returns no object, such as a rename, succeeds when its answer has no errors.
    const answer = answers[i] as
      | { data?: Record<string, never>; errors?: unknown[] }
      | undefined;
    if (!answer || answer.errors?.length) return;
    const data = answer.data ?? {};
    const vars = op.variables ?? {};
    switch (op.operationName) {
      case "CreatePATRecord": {
        const record = data.createPATRecord as Answer;
        const key = (record?.clientCredentials as Answer)?.accessKey;
        if (typeof key === "string" && !made.accessKeys.includes(key)) {
          made.accessKeys.push(key);
          made.credentials.push({
            accessKey: key,
            name: String(record?.name ?? vars.name ?? ""),
            deleted: false,
          });
        }
        break;
      }
      case "RenamePATRecord":
        for (const credential of made.credentials)
          if (credential.accessKey === vars.accessKey)
            credential.name = String(vars.newName);
        break;
      case "DeletePATRecord":
        for (const credential of made.credentials)
          if (credential.accessKey === vars.accessKey)
            credential.deleted = true;
        break;
      case "ConfigureIPAllowList": {
        const listId = (data.configureIPAllowList as Answer)?.listId;
        // Only a create sends no listId.
        if (vars.listId == null && typeof listId === "number")
          made.listIds.push(listId);
        break;
      }
      case "CreateServiceFork": {
        const id = ((data.createService as Answer)?.service as Answer)?.id;
        if (typeof id === "string") made.forkIds.push(id);
        break;
      }
      // Console reads this answer as a flag. When it is the ID of the invitation, keep it.
      case "InviteProjectMember": {
        const id = data.inviteProjectMember as unknown;
        if (
          made.invited &&
          (typeof id === "string" || typeof id === "number") &&
          !made.inviteIds.includes(String(id))
        )
          made.inviteIds.push(String(id));
        break;
      }
      case "GetProjectInvites": {
        const invites = (data.getProjectInvites ?? []) as Answer[];
        // The spec sets `invited` just before it invites, and only when no invitation to the
        // address exists (security-members.spec.ts). So from then on, each invitation to the
        // address is the test's.
        if (made.invited)
          for (const invite of invites)
            if (
              same(invite?.email, addresses.invite) &&
              !made.inviteIds.includes(String(invite?.id))
            )
              made.inviteIds.push(String(invite?.id));
        break;
      }
      case "GetProjectMembers":
        for (const member of (data.getProjectMembers ?? []) as Answer[]) {
          const user = member?.user as Answer;
          // Never the owner: the guard then refuses each role change.
          if (
            !same(user?.email, addresses.role) ||
            member?.rbacRole === "OWNER"
          )
            continue;
          made.member.userId = String(member?.userId ?? "");
          made.member.roleBefore ||= String(member?.rbacRole ?? "");
        }
        break;
    }
  });
}

export const test = base.extend<{
  serviceKey: ServiceKey;
  service: TestService;
  allowedMutations: string[];
  replicaSetOnlyMutations: string[];
  newServiceMutations: string[];
  made: MadeByTest;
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

  made: async ({}, use) =>
    use({
      accessKeys: [],
      listIds: [],
      inviteIds: [],
      credentials: [],
      forkIds: [],
      invited: false,
      member: { userId: "", roleBefore: "" },
    }),

  page: async (
    {
      page,
      allowedMutations,
      replicaSetOnlyMutations,
      newServiceMutations,
      serviceKey,
      made,
    },
    use,
    testInfo,
  ) => {
    // A project with no service of the run, such as the wizard, may name no service.
    const service = serviceKey === "none" ? undefined : readService(serviceKey);
    const addresses = memberAddresses();
    const allowance: Allowance = {
      mutations: allowedMutations,
      replicaSetOnly: replicaSetOnlyMutations,
      newService: newServiceMutations,
      serviceId: service?.id ?? "",
      replicaSetIds: [],
      projectId: projectId(),
      made,
      inviteEmail: addresses.invite,
      roleUserId: "",
    };
    // Learn what the test makes from the answers of Console. A check waits for the answers that
    // are still being read.
    const reading = new Set<Promise<void>>();
    page.on("response", (response) => {
      const done = learn(response, made, addresses).finally(() =>
        reading.delete(done),
      );
      reading.add(done);
    });
    const refused: string[] = [];
    // Refuse each Console call that writes, unless the allowance of the spec covers it.
    await page.route(`${CONSOLE_URL}/api/**`, async (route) => {
      const request = route.request();
      const check = () => {
        allowance.roleUserId = made.member.userId;
        return refusal(
          request.method(),
          request.url(),
          request.postData(),
          allowance,
        );
      };
      let why = check();
      // The answer that names a new object can still be in reading. Wait for it, then check again.
      if (why && reading.size) {
        await Promise.all([...reading]);
        why = check();
      }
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

// Send one call of calls.ts to the Console API from the page, with the session of the run, and
// return its data. The page must show Console. The call goes through the guard as each call of the
// page does, and the fixture learns from its answer. A teardown uses it so that it does not depend
// on the controls that its test checks. An error gives the call and counts only.
export async function callConsole(
  page: Page,
  name: CallName,
  variables: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const answer = await page.evaluate(
    async (body) => {
      try {
        const response = await fetch("/api/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        const json = await response.json().catch(() => undefined);
        return {
          status: response.status,
          data: json?.data ?? null,
          errors: json?.errors?.length ?? 0,
        };
      } catch {
        // The guard aborted the call, and printed why.
        return { status: 0, data: null, errors: 0 };
      }
    },
    callBody(name, variables),
  );
  if (answer.status !== 200 || answer.errors || !answer.data)
    throw new Error(
      `${name} failed: HTTP ${answer.status}, ${answer.errors} errors`,
    );
  return answer.data as Record<string, unknown>;
}

// Mark each row of the tables on the page that holds `value`, with data-docs-test="<mark>", and
// return the number of rows with the mark. Use it for a value that no locator may hold, such as an
// address or a key: Playwright prints a locator in its errors. The value goes to the browser as an
// argument only. A row that Console draws again loses the mark, so a step on it then fails, and
// the guard checks each mutation on its own (guard.ts).
export async function markRows(
  page: Page,
  value: string,
  mark: string,
): Promise<number> {
  return page.evaluate(
    ([text, name]) => {
      let count = 0;
      for (const row of document.querySelectorAll('[role="row"]')) {
        const holds = (row.textContent ?? "").toLowerCase().includes(text);
        if (holds) count++;
        if (holds) row.setAttribute("data-docs-test", name);
        else if (row.getAttribute("data-docs-test") === name)
          row.removeAttribute("data-docs-test");
      }
      return count;
    },
    [value.toLowerCase(), mark],
  );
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

// The rows that markRows marked.
export function marked(page: Page, mark: string): Locator {
  return page.locator(`[data-docs-test="${mark}"]`);
}

// The ⋮ button of a table row. It has no name, only a data-cy, and the project menu of the header
// has the same data-cy: so look in the row only.
export function rowMenu(row: Locator): Locator {
  return row.locator(
    '[data-cy^="contextual-menu"][data-cy$="button-open"], [data-cy="client-credentials-context-menu"]',
  );
}

// Load `path` and return the data of the first answer to the query `operationName`, so that a
// teardown can confirm what is left. The data is never printed.
export async function loadAndRead(
  page: Page,
  path: string,
  operationName: string,
): Promise<Record<string, unknown>> {
  const answer = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/query" &&
      operations(response.request().postData()).some(
        (op) => op.operationName === operationName,
      ),
  );
  await page.goto(path);
  const response = await answer;
  const sent = operations(response.request().postData());
  const answers = [await response.json()].flat() as {
    data?: Record<string, unknown>;
  }[];
  return (
    answers[sent.findIndex((op) => op.operationName === operationName)]?.data ??
    {}
  );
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
