// The page is a partial: the IP allow list pages for AWS and Azure render it.
//
// What the test proves: Console creates an IP allow list with a range, and attaches it to a
// service with `Apply` and the word `APPLY`. It uses the run's own service,
// and it proves that the list works: while the list is on the service, psql from the test cannot
// connect, and after the test detaches the list, psql connects again.
//
// The list is a project object. The test gives it a docs-ci- name and the documentation range
// 203.0.113.0/24 (TEST-NET-3 of RFC 5737), which matches no real network. Console tells the test
// the ID of the new list, and the guard lets the test detach and delete that list only. The
// teardown deletes it, also after a failure: see the afterEach. Before the test creates its list,
// it deletes each list of an earlier run whose teardown did not (isLeftoverList in learn.ts). It
// never touches another list.
//
// The main service is the service of this spec. The "console" project runs one spec at a time, so
// no other spec uses the service while the list is on it (playwright.config.ts).
//
// Each procedure, or part of one, that no test runs is a named skip with its reason: in the
// bindPage call, and at the end of this file.

import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { isTestService, PREFIX } from "../lib/cloud.ts";
import { projectId } from "./auth.ts";
import { DOC_RANGE } from "./guard.ts";
import { type IpList, ipLists, isLeftoverList } from "./learn.ts";
import {
  bindPage,
  callConsole,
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

// The lists of the project, by the read of the lists page.
async function readLists(page: Page): Promise<IpList[]> {
  return ipLists(await loadAndRead(page, listsPath(), "GetAllIpAllowList"));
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

// Detach the list of the test from the service with the controls of the page, when it is attached.
async function detachList(
  page: Page,
  service: TestService,
  made: MadeByTest,
): Promise<void> {
  for (const listId of made.listIds) {
    const list = (await readLists(page)).find((l) => l.listId === listId);
    if (!list?.associatedServices.includes(service.id)) continue;
    const panel = await openServiceLists(page, service);
    await panel.getByRole("button", { name: DETACH }).click();
    await confirmWith(page, REMOVE_WORD, REMOVE, "UnbindIPAllowList");
  }
}

// Detach the list of the test, and delete it, with the controls of the page: the fallback of the
// teardown. The page does not say how to delete a list; these are the controls of Console.
async function removeList(
  page: Page,
  service: TestService,
  made: MadeByTest,
): Promise<void> {
  await detachList(page, service, made);
  for (const listId of made.listIds) {
    if (!(await readLists(page)).some((l) => l.listId === listId)) continue;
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

// The lists of the project, by a read of Console with the session of the run, not by the page.
async function listsNow(page: Page): Promise<IpList[]> {
  return ipLists(
    await callConsole(page, "GetAllIpAllowList", { projectId: projectId() }),
  );
}

// Detach a list from the run's service when it is attached, and delete it, with the calls of
// Console (calls.ts). The guard lets them through for the list of the test and for a list of an
// earlier run, on the run's service only.
async function deleteListDirect(
  page: Page,
  service: TestService,
  list: IpList,
): Promise<void> {
  if (list.associatedServices.includes(service.id))
    await callConsole(page, "UnbindIPAllowList", {
      projectId: projectId(),
      serviceId: service.id,
      listId: list.listId,
    });
  await callConsole(page, "ConfigureIPAllowList", {
    projectId: projectId(),
    listId: list.listId,
    cidrBlocks: [],
    description: "",
  });
}

// Is each list with one of the IDs gone in a new read? A removed list can show for a moment in the
// next read, so wait up to 30 seconds.
async function gone(page: Page, ids: number[]): Promise<boolean> {
  return expect
    .poll(
      async () =>
        (await listsNow(page)).filter((l) => ids.includes(l.listId)).length,
      { timeout: 30_000, intervals: [2_000] },
    )
    .toBe(0)
    .then(
      () => true,
      () => false,
    );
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

// The teardown does not depend on the controls that the test checks. It detaches and deletes the
// list of the test with the calls of Console, and confirms with a new read. When the list is still
// there, it uses the controls of the page, and confirms again. A list that is still there fails the
// test with its name. It prints which path did the work.
test.afterEach(async ({ page, service, made }) => {
  try {
    if (!made.listIds.length) return;
    // A Console page gives the calls the session and the origin of the run.
    await openProject(page);
    const ours = (await listsNow(page)).filter((l) =>
      made.listIds.includes(l.listId),
    );
    if (!ours.length) {
      console.log(`The IP allow list of this test, ${listName}, is gone`);
      if (terminal) await expectConnects(terminal);
      return;
    }
    let path = "direct call";
    try {
      for (const list of ours) await deleteListDirect(page, service, list);
    } catch (error) {
      console.log(
        `The calls of Console did not remove the IP allow list of this test: ${(error as Error).message}`,
      );
    }
    if (!(await gone(page, made.listIds))) {
      path = "fallback (the controls of the page)";
      try {
        await removeList(page, service, made);
      } catch (error) {
        console.log(
          `The controls of the page did not remove the IP allow list of this test: ${(error as Error).message}`,
        );
      }
    }
    if (!(await gone(page, made.listIds)))
      throw new Error(
        `The IP allow list of this test, ${listName}, is still in the project or on the service. Detach it in Console > the service > Operations > Security > IP Allow List, and delete it in Security > IP Allow Lists.`,
      );
    console.log(
      `Removed the IP allow list of this test, ${listName}, by ${path}`,
    );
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
  // The lists of the project before the test, by a call of Console. A Console page gives the call
  // the session and the origin of the run.
  await openProject(page);
  const before = await listsNow(page);
  // A list of an earlier run whose teardown did not delete it: the test deletes it with the calls
  // of Console, and confirms. The guard lets the calls through for these lists only.
  const leftovers = before.filter((list) => isLeftoverList(list, service.id));
  made.leftoverListIds = leftovers.map((list) => list.listId);
  for (const list of leftovers) {
    try {
      await deleteListDirect(page, service, list);
    } catch (error) {
      console.log(
        `The calls of Console did not delete the IP allow list of an earlier run, ${list.description}: ${(error as Error).message}`,
      );
    }
    if (!(await gone(page, [list.listId])))
      throw new Error(
        `The IP allow list of an earlier run, ${list.description}, is still in the project. Delete it in Console > Security > IP Allow Lists.`,
      );
    console.log(
      `Deleted the IP allow list of an earlier run, ${list.description}`,
    );
  }
  // A list with a test name and other ranges, or on another service, is not a list of an earlier
  // run that the test may delete. The test never touches it, and fails with its name.
  expect(
    before
      .filter(
        (list) =>
          isTestService(list.description) && !isLeftoverList(list, service.id),
      )
      .map((list) => list.description),
    "IP allow lists with a docs-ci- name, and other ranges or on another service. Delete each one in Console > Security > IP Allow Lists",
  ).toEqual([]);
  // A list with the range and another name is someone else's: the test does not touch it.
  test.skip(
    before.some(
      (list) =>
        list.cidrBlocks.includes(DOC_RANGE) && !isTestService(list.description),
    ),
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

  // "You can unattach or change the list attached to a service from the same tab." Then psql
  // connects again. The page does not say how to delete a list: the teardown deletes it with the
  // call of Console, and with the controls of the page when the call fails.
  await detachList(page, service, made);
  await expectConnects(outside);
});
