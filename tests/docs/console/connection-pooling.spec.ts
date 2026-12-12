// The page is a partial. The connection pooling pages for AWS and Azure render it.
//
// What the test proves: Console adds a pooler; a role that the page creates connects through
// the pooler with the page's command, and gets the statement_timeout of the page; tsdbadmin reads
// the statistics of pgBouncer; Console removes the pooler. It uses the run's
// service, and the page's fences and controls.

import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  bindPage,
  clickAndWaitFor,
  expect,
  openProject,
  openServiceOverview,
  selectService,
  test,
} from "./console.ts";
import { connection, databasePassword } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage("src/partials/_connection-pooling.mdx", {
  covers: [
    "User authentication",
    "Add a connection pooler",
    "Remove a connection pooler",
    "pgBouncer statistics commands",
  ],
});
const OPERATIONS = doc.label("Operations");
const CONNECTION_POOLING = doc.label("Connection pooling");
const ADD_POOLER = doc.label("Add pooler");
const REMOVE_POOLER = doc.label("Remove connection pooler");
const SWITCH_TO_PGBOUNCER = doc.label("\\c pgbouncer");
const SHOW_STATS = doc.label("SHOW STATS;");
const CREATE_ROLE = doc.fence(
  "CREATE ROLE <MY_APP> LOGIN PASSWORD '<PASSWORD>';",
);
const SET_TIMEOUT = doc.fence(
  "ALTER ROLE <MY_APP> SET statement_timeout TO '2s';",
);
const CONNECT_ON_POOLER = doc.fence(
  'PGPASSWORD=<PASSWORD> psql "postgres://<MY_APP>@<POOLER_HOST>:<POOLER_PORT>/tsdb?sslmode=require"',
);
const CURRENT_USER = doc.fence("SELECT current_user;");
const SHOW_TIMEOUT = doc.fence("show statement_timeout;");

// Adding and removing the pooler are one mutation, for the run's own service only (guard.ts).
test.use({ allowedMutations: ["ToggleConnectionPooler"] });

// The values of the placeholders. The password of the new role is new for each run.
const MY_APP = "my_app";
const appPassword = randomBytes(18).toString("hex");

async function openPooling(page: Page): Promise<void> {
  await page.getByRole("tab", { name: OPERATIONS, exact: true }).click();
  await page
    .getByRole("link", { name: CONNECTION_POOLING, exact: true })
    .click();
}

// Remove the pooler, and confirm in the dialog that asks.
async function removePooler(page: Page): Promise<void> {
  await openPooling(page);
  await page.getByRole("button", { name: REMOVE_POOLER, exact: true }).click();
  const confirm = page
    .getByRole("dialog")
    .getByRole("button", { name: /^Remove/ });
  await clickAndWaitFor(page, confirm, "ToggleConnectionPooler");
  await expect(
    page.getByRole("button", { name: ADD_POOLER, exact: true }),
  ).toBeVisible({ timeout: 300_000 });
}

test("add a pooler, connect on it with a new role, and remove it", async ({
  page,
  service,
}) => {
  test.setTimeout(600_000);
  await openProject(page);
  await selectService(page, service);

  // Add a connection pooler: `Operations` > `Connection pooling` > `Add pooler`, then confirm.
  await openPooling(page);
  await page.getByRole("button", { name: ADD_POOLER, exact: true }).click();
  await clickAndWaitFor(
    page,
    page
      .getByRole("dialog")
      .getByRole("button", { name: ADD_POOLER, exact: true }),
    "ToggleConnectionPooler",
  );
  await expect(
    page.getByRole("button", { name: REMOVE_POOLER, exact: true }),
  ).toBeEnabled({ timeout: 300_000 });

  // The host and the port of the pooler, as the tab shows them. The page connects to the tsdb
  // database, which is the session pooler. The page does not name the tab of the session pooler.
  await page.getByRole("tab", { name: /^Session pooler/ }).click();
  const panel = page.getByRole("tabpanel", { name: /^Session pooler/ });
  // Console fills the fields when it reads the service again. On Azure, that was about 30
  // seconds after the pooler was on, when the API had the host after 5 seconds. So wait for
  // three such reads.
  const field = async (caption: string) => {
    const input = panel
      .getByText(caption, { exact: true })
      .locator("xpath=following::input[1]");
    await expect(
      input,
      `the tab shows the ${caption.toLowerCase()} of the pooler`,
    ).not.toHaveValue("", { timeout: 90_000 });
    return input.inputValue();
  };
  const poolerHost = await field("Host");
  const poolerPort = await field("Port");
  expect(poolerPort, "the tab shows the port of the pooler").toMatch(/^\d+$/);

  const { url, host } = await connection(service);
  const fill = (text: string) =>
    text
      .replaceAll("<MY_APP>", MY_APP)
      .replaceAll("<POOLER_HOST>", poolerHost)
      .replaceAll("<POOLER_PORT>", poolerPort);
  const terminal = await ConsoleTerminal.open(
    {
      DOCS_TEST_SERVICE_URL: url,
      DOCS_TEST_APP_PASSWORD: appPassword,
      DOCS_TEST_DB_PASSWORD: databasePassword(),
      DOCS_TEST_POOLER_URL: `postgres://${MY_APP}:${appPassword}@${poolerHost}:${poolerPort}/tsdb?sslmode=require`,
      DOCS_TEST_POOLER_ADMIN_URL: `postgres://tsdbadmin:${encodeURIComponent(databasePassword())}@${poolerHost}:${poolerPort}/tsdb?sslmode=require`,
    },
    [host, poolerHost],
  );
  // The role goes again at the end, and a role from an earlier run on a kept service goes first.
  const dropRole = () =>
    terminal.rows("DOCS_TEST_SERVICE_URL", `DROP ROLE IF EXISTS ${MY_APP}`);
  try {
    await dropRole();
    // As tsdbadmin, create the role and set its statement_timeout. The page leaves the connection
    // open to the reader; the test uses the service URL.
    await terminal.step((session) =>
      session.shell('psql "$DOCS_TEST_SERVICE_URL"', []),
    );
    await terminal.step((session) =>
      session.sql(fill(CREATE_ROLE).replaceAll("<PASSWORD>", appPassword)),
    );
    await terminal.step((session) => session.sql(fill(SET_TIMEOUT)));

    // A new pooler takes a while to accept connections after Console shows it. Wait until it
    // answers tsdbadmin.
    await expect
      .poll(
        () =>
          terminal
            .rows("DOCS_TEST_POOLER_ADMIN_URL", "SELECT 1")
            .catch(() => 0),
        { timeout: 300_000, intervals: [10_000] },
      )
      .toBe(1);

    // A new terminal window: the page's command, on the pooler, as the new role. The password
    // goes to the shell in a variable, so no command line holds it.
    await terminal.step((session) =>
      session.shell(
        fill(CONNECT_ON_POOLER).replace(
          "PGPASSWORD=<PASSWORD>",
          'PGPASSWORD="$DOCS_TEST_APP_PASSWORD"',
        ),
        [],
      ),
    );
    await terminal.step((session) => session.sql(CURRENT_USER));
    await terminal.step((session) => session.sql(SHOW_TIMEOUT));
    await terminal.step((session) => session.quitPsql());
    const check = (sql: string) => terminal.rows("DOCS_TEST_POOLER_URL", sql);
    expect(
      await check(`SELECT 1 WHERE current_user = '${MY_APP}'`),
      "the pooler connects as the new role",
    ).toBe(1);
    expect(
      await check("SELECT 1 WHERE current_setting('statement_timeout') = '2s'"),
      "the role has a statement_timeout of 2s",
    ).toBe(1);

    // The statistics of pgBouncer: connect as tsdbadmin, then `\c pgbouncer` and `SHOW STATS;`.
    // The pgbouncer database is on the pooler only, so the test connects on the pooler.
    await terminal.step((session) =>
      session.shell(
        `PGPASSWORD="$DOCS_TEST_DB_PASSWORD" psql "postgres://tsdbadmin@${poolerHost}:${poolerPort}/tsdb?sslmode=require"`,
        [],
      ),
    );
    await terminal.step((session) => session.sql(SWITCH_TO_PGBOUNCER));
    await terminal.step((session) => session.sql(SHOW_STATS));
    await terminal.step((session) => session.quitPsql());
  } finally {
    await dropRole().catch(() => {});
    await terminal.close();
  }

  // Remove the pooler: `Operations`, `Connection pooling`, `Remove connection pooler`, confirm.
  await removePooler(page);
});

// When the test fails with the pooler in place, remove it, so the next specs find the service as
// it was.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  await openServiceOverview(page, service);
  await openPooling(page);
  const remove = page.getByRole("button", { name: REMOVE_POOLER, exact: true });
  const add = page.getByRole("button", { name: ADD_POOLER, exact: true });
  await expect(remove.or(add)).toBeVisible();
  if (await remove.isVisible()) await removePooler(page);
});
