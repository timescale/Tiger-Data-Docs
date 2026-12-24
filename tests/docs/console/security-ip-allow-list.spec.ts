// The page is a partial: the IP allow list pages for AWS and Azure render it.
//
// What the test proves: Console creates an IP allow list with a range, and attaches it to a
// service with `Apply` and the word `APPLY`. It uses the run's own service,
// and it proves that the list works: while the list is on the service, psql from the test cannot
// connect, and after the test removes the list, psql connects again.
//
// The list is a project object. The test gives it a docs-ci- name and the documentation range
// 203.0.113.0/24 (TEST-NET-3 of RFC 5737), which matches no real network. Console tells the test
// the ID of the new list, and the guard lets the test detach and delete that list only. The
// teardown detaches and deletes it, also after a failure, and confirms that it is gone.
//
// The main service is the service of this spec. The "console" project runs one spec at a time, so
// no other spec uses the service while the list is on it (playwright.config.ts).
//
// Each procedure, or part of one, that no test runs is a named skip with its reason: in the
// bindPage call, and at the end of this file.

import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { PREFIX } from "../lib/cloud.ts";
import { projectId } from "./auth.ts";
import { DOC_RANGE } from "./guard.ts";
import {
  bindPage,
  chooseOption,
  clickAndWaitFor,
  expect,
  loadAndRead,
  type MadeByTest,
  openProject,
  openServiceOverview,
  selectService,
  test,
} from "./console.ts";
import { connection, type TestService } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage("src/partials/_security-ip-allow-list.mdx", {
  covers: ["Create and attach an IP allow list for service management"],
  skips: {
    "Create an IP allow list for querying your data":
      "it happens in the settings of PopSQL, a frame of another site, behind its own log in",
  },
});
const SECURITY = doc.label("Security");
const IP_ALLOW_LISTS = doc.label("IP Allow Lists");
const CREATE_IP_ALLOW_LIST = doc.label("Create IP Allow List");
const CREATE_NEW = doc.label("+ Create new");
const OPERATIONS = doc.label("Operations");
const IP_ALLOW_LIST = doc.label("IP Allow List");
const APPLY = doc.label("Apply");
const APPLY_WORD = doc.label("APPLY");

// The page does not say how to remove a list. These are the controls of Console, for the teardown.
const DETACH = "detach IP Allow List";
const REMOVE = "Remove";
const REMOVE_WORD = "REMOVE";
const DELETE_LIST = "Delete list";
const DELETE = "Delete";
const DELETE_WORD = "DELETE";

test.use({
  allowedMutations: [
    "ConfigureIPAllowList",
    "BindIPAllowList",
    "UnbindIPAllowList",
  ],
});

const listName = `${PREFIX}${randomBytes(4).toString("hex")}`;
const [address, prefix] = DOC_RANGE.split("/");

const listsPath = () => `/projects/${projectId()}/security/ipAllowList`;

type List = {
  listId: number;
  cidrBlocks: string[];
  associatedServices: string[];
};

async function readLists(page: Page): Promise<List[]> {
  const data = await loadAndRead(page, listsPath(), "GetAllIpAllowList");
  return (data.getIPAllowLists ?? []) as List[];
}

// The tab of the service where a list is attached and detached.
async function openServiceLists(page: Page, service: TestService) {
  await openServiceOverview(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page.getByRole("link", { name: SECURITY, exact: true }).click();
  await page.getByRole("tab", { name: IP_ALLOW_LIST, exact: true }).click();
  return page.getByRole("tabpanel", { name: IP_ALLOW_LIST });
}

// Type the word that a confirmation dialog asks for, and click its button.
async function confirmWith(
  page: Page,
  word: string,
  button: string,
  mutation: string,
) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill(word);
  await clickAndWaitFor(
    page,
    dialog.getByRole("button", { name: button, exact: true }),
    mutation,
  );
  await expect(dialog).toBeHidden();
}

// Can psql of the test connect to the service? psql gives up after 10 seconds.
async function connects(terminal: ConsoleTerminal): Promise<boolean> {
  const result = await terminal.exec(
    'PGCONNECT_TIMEOUT=10 psql "$DOCS_TEST_SERVICE_URL" -X -q -tA -c "SELECT 1"',
  );
  return result.code === 0;
}

// Detach the list of the test from the service, and delete it. Each step runs only when it is
// still needed, so the test body and the teardown share it.
async function removeList(
  page: Page,
  service: TestService,
  made: MadeByTest,
): Promise<void> {
  for (const listId of made.listIds) {
    let list = (await readLists(page)).find((l) => l.listId === listId);
    if (list?.associatedServices.includes(service.id)) {
      const panel = await openServiceLists(page, service);
      await panel.getByRole("button", { name: DETACH }).click();
      await confirmWith(page, REMOVE_WORD, REMOVE, "UnbindIPAllowList");
      list = (await readLists(page)).find((l) => l.listId === listId);
    }
    if (!list) continue;
    // The guard refuses a delete of any other list.
    const row = page.getByRole("row").filter({
      has: page.getByText(listName, { exact: true }),
    });
    await row
      .locator('[data-cy="contextual-menu-ip-allow-list-button-open"]')
      .click();
    await page.getByRole("menuitem", { name: DELETE_LIST }).click();
    await confirmWith(page, DELETE_WORD, DELETE, "ConfigureIPAllowList");
  }
}

// Wait until psql of the test connects: the next spec on the service needs it.
async function expectConnects(terminal: ConsoleTerminal): Promise<void> {
  await expect
    .poll(() => connects(terminal), {
      message: "psql connects to the service without the list",
      timeout: 300_000,
      intervals: [10_000],
    })
    .toBe(true);
}

let terminal: ConsoleTerminal | undefined;

test.afterEach(async ({ page, service, made }) => {
  try {
    if (!made.listIds.length) return;
    try {
      await removeList(page, service, made);
      const left = (await readLists(page)).filter((l) =>
        made.listIds.includes(l.listId),
      );
      // The count only: a failed check prints what it compares, and the lists hold addresses.
      expect(
        left.length,
        "IP allow lists of this test that are still there",
      ).toBe(0);
      console.log(`Removed the IP allow list of this test, ${listName}`);
    } catch (error) {
      throw new Error(
        `The IP allow list of this test, ${listName}, may still be in the project or on the service. Detach it in Console > the service > Operations > Security > IP Allow List, and delete it in Security > IP Allow Lists. ${(error as Error).message}`,
      );
    }
    if (terminal) await expectConnects(terminal);
  } finally {
    await terminal?.close();
    terminal = undefined;
  }
});

test("create an IP allow list, attach it to the service, and see that it works", async ({
  page,
  service,
  made,
}) => {
  test.setTimeout(900_000);
  // A list with the same range is someone else's: the test does not touch it.
  const before = await readLists(page);
  test.skip(
    before.some((list) => list.cidrBlocks.some((c) => c === DOC_RANGE)),
    `a list with the range ${DOC_RANGE} exists already in the project`,
  );
  const { url } = await connection(service);
  terminal = await ConsoleTerminal.open({ DOCS_TEST_SERVICE_URL: url }, [url]);
  expect(await connects(terminal), "psql connects before the list").toBe(true);

  // `Security` > `IP Allow Lists`, then `Create IP Allow List`. With a list in the project,
  // the button is `+ Create new`.
  await openProject(page);
  await page.getByRole("tab", { name: SECURITY, exact: true }).click();
  await page.getByRole("link", { name: IP_ALLOW_LISTS, exact: true }).click();
  await page
    .getByRole("button", { name: CREATE_IP_ALLOW_LIST, exact: true })
    .or(page.getByRole("button", { name: CREATE_NEW, exact: true }))
    .first()
    .click();
  // Enter the trusted range, name the list, and click `Create IP Allow List`.
  const form = page.getByRole("dialog");
  await form.getByRole("textbox").first().fill(address);
  await expect(form.getByText(`/${prefix}`, { exact: true })).toBeVisible();
  await form.locator('[data-cy="ip-allow-list-name-field"]').fill(listName);
  await clickAndWaitFor(
    page,
    form.getByRole("button", { name: CREATE_IP_ALLOW_LIST, exact: true }),
    "ConfigureIPAllowList",
  );
  await expect(page.getByText(listName, { exact: true })).toBeVisible();
  await expect
    .poll(() => made.listIds.length, {
      message: "Console gives the ID of the new list",
    })
    .toBe(1);

  // Select the service, then `Operations` > `Security` > `IP Allow List`. Select the list and
  // click `Apply`, then type `APPLY` and click `Apply`.
  await openProject(page);
  await selectService(page, service);
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page.getByRole("link", { name: SECURITY, exact: true }).click();
  await page.getByRole("tab", { name: IP_ALLOW_LIST, exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: IP_ALLOW_LIST });
  await chooseOption(page, panel, listName);
  await panel.getByRole("button", { name: APPLY, exact: true }).click();
  await confirmWith(page, APPLY_WORD, APPLY, "BindIPAllowList");
  await expect(
    panel.getByRole("button", { name: DETACH }),
    "the attached list",
  ).toBeVisible();

  // The list works: psql of the test is not in the range, so it cannot connect.
  const outside = terminal;
  await expect
    .poll(() => connects(outside), {
      message: "psql cannot connect while the list is on the service",
      timeout: 300_000,
      intervals: [10_000],
    })
    .toBe(false);

  // "You can unattach or change the list attached to a service from the same tab." Then delete
  // the list, and psql connects again.
  await removeList(page, service, made);
  await expectConnects(outside);
});
