// The page creates a service in the wizard of Console and connects to it. The test creates its own
// service, with a docs-ci- name that it types, and deletes it after the test, also after a failure.
//
// What the test proves: the wizard creates a service; the config file that the wizard gives
// holds a service URL that psql connects with; the new service answers SQL in psql and in SQL
// Editor, as tsdbadmin, in tsdb, with TimescaleDB. It uses the page's own
// controls and fences.

import { readFileSync, rmSync } from "node:fs";
import { cloudClient, readCredentials } from "../lib/cloud.ts";
import {
  bindPage,
  captioned,
  clickAndWaitFor,
  expect,
  expectPath,
  openProject,
  openSqlEditor,
  selectService,
  test,
} from "./console.ts";
import { runServiceName, type TestService } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage(
  "src/content/docs/get-started/quickstart/create-service.mdx",
  {
    covers: ["Create a service", "Connect to your service"],
  },
);
const NEW_SERVICE = doc.label("New service");
const CONTINUE = doc.label("Continue");
const CREATE_SERVICE = doc.label("Create service");
const DOWNLOAD_CONFIG = doc.label("Download your database config");
const DOWNLOAD_THE_CONFIG = doc.label("Download the config");
const SQL_EDITOR = doc.label("SQL Editor");
const READY = doc.label("Ready");
const CONNECT = doc.fence('psql "<your-service-url>"');
const TEST_QUERY = doc.fence("SELECT CURRENT_DATE;");

// The wizard creates the service with CreateService. The guard lets it through only with a
// docs-ci- name. The spec runs in the replicas lane, but it uses no service of the run. The answer
// of Console gives the ID of the new service, and then SQL Editor may run on it (guard.ts).
test.use({
  serviceKey: "none",
  allowedMutations: ["CreateService"],
  newServiceMutations: ["CreateService"],
});

const api = () => cloudClient(readCredentials());
// The tag of the run is in the name, so the cleanup step of the workflow finds the service too.
const name = runServiceName();
let configFile: string | undefined;

// The service that the wizard created, by its exact name, or undefined.
async function created(): Promise<TestService | undefined> {
  const found = (await api().listServices()).find((s) => s.name === name);
  return found && { id: found.service_id, name, created: true };
}

test("create a service in the wizard, then connect to it", async ({
  page,
}, testInfo) => {
  test.setTimeout(900_000);
  await openProject(page);
  await page.getByRole("link", { name: NEW_SERVICE, exact: true }).click();
  await expectPath(page, /\/create_services$/);

  // Platform and region: Standard in us-east-1, the region of the other services of the tests.
  await page.getByRole("button", { name: /us-east-1/ }).click();
  await page.getByRole("button", { name: CONTINUE, exact: true }).click();
  // Compute and environment: the smallest dedicated compute, for development.
  await page.getByRole("button", { name: /^0\.5 CPU 2 GiB Memory/ }).click();
  await page.getByRole("button", { name: /^Development/ }).click();
  await page.getByRole("button", { name: CONTINUE, exact: true }).click();
  // The name of the service: a test name, typed by the test.
  await captioned(page, "Service name", "textbox")
    .getByRole("textbox")
    .fill(name);
  await clickAndWaitFor(
    page,
    page.getByRole("button", { name: CREATE_SERVICE, exact: true }),
    "CreateService",
  );
  await expect.poll(created, { timeout: 120_000 }).toBeDefined();
  const service = (await created())!;

  // The config file holds the service URL with the password. It stays in the git-ignored output
  // folder of the test, and the test deletes it.
  const download = page.waitForEvent("download");
  await captioned(page, DOWNLOAD_CONFIG, "link")
    .getByRole("link", { name: DOWNLOAD_THE_CONFIG, exact: true })
    .click();
  configFile = testInfo.outputPath("service-config");
  await (await download).saveAs(configFile);
  const url = /postgres(?:ql)?:\/\/[^\s"']+/.exec(
    readFileSync(configFile, "utf8"),
  )?.[0];
  expect(url, "the config file holds a service URL").toBeDefined();

  // The service is marked `Ready` in the services list. The list shows a new status on the next
  // load of the page.
  await expect
    .poll(async () => (await api().getService(service.id)).status, {
      timeout: 900_000,
      intervals: [10_000],
    })
    .toBe("READY");
  // The card of the service: the smallest box with its name and a status that says `Ready`.
  const card = page
    .locator("div")
    .filter({ has: page.getByText(service.name, { exact: true }) })
    .filter({ has: page.getByText(READY, { exact: true }) })
    .last();
  await expect(async () => {
    await openProject(page);
    await expect(card).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 300_000, intervals: [10_000] });

  // psql with the service URL of the config file, then the test query. The URL goes to the shell
  // in a variable, so no command line holds the password. An error of psql names the host alone,
  // so the terminal hides the host too.
  const terminal = await ConsoleTerminal.open({ DOCS_TEST_SERVICE_URL: url! }, [
    new URL(url!).hostname,
  ]);
  try {
    await terminal.step((session) =>
      session.shell(
        CONNECT.replace("<your-service-url>", "$DOCS_TEST_SERVICE_URL"),
        [],
      ),
    );
    await terminal.step((session) => session.sql(TEST_QUERY));
    await terminal.step((session) => session.quitPsql());
    expect(
      await terminal.rows(
        "DOCS_TEST_SERVICE_URL",
        "SELECT 1 WHERE current_user = 'tsdbadmin' AND current_database() = 'tsdb'",
      ),
      "psql connects as tsdbadmin to tsdb",
    ).toBe(1);
    expect(
      await terminal.rows(
        "DOCS_TEST_SERVICE_URL",
        "SELECT 1 FROM pg_extension WHERE extname = 'timescaledb'",
      ),
      "the service has TimescaleDB",
    ).toBe(1);
  } finally {
    await terminal.close();
  }

  // SQL Editor on the new service, then the test query.
  await selectService(page, service);
  const editor = await openSqlEditor(page, SQL_EDITOR, service);
  await editor.run(TEST_QUERY, 1);
  await editor.run(
    "SELECT 1 FROM pg_extension WHERE extname = 'timescaledb'",
    1,
  );
});

// Delete the service that the wizard created, also after a failure or a timeout, and the config
// file, which holds its password.
// Delete the service of the wizard, also after a failure, and wait until the API says that it is
// being deleted. A delete that does not go through fails the test, and says what to delete by hand.
test.afterEach(async () => {
  if (configFile) rmSync(configFile, { force: true });
  if (!(await created())) return;
  await expect
    .poll(
      async () => {
        const left = (await api().listServices()).filter(
          (s) =>
            s.name === name &&
            s.status !== "DELETING" &&
            s.status !== "DELETED",
        );
        for (const service of left)
          await api()
            .deleteService(service.service_id)
            .catch(() => {});
        return left.length === 0;
      },
      {
        message: `the service of the wizard, ${name}, is deleted. If not, delete it in Console`,
        timeout: 300_000,
        intervals: [5_000],
      },
    )
    .toBe(true);
  console.log(`Deleted the service of the wizard, ${name}`);
});
