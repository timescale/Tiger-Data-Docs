// The page is a partial. The monitoring pages for AWS and Azure render it.
//
// Not covered: `Terminate connection` (it would end a connection of Console itself), and the
// details of a query in Insights (a new query can take some minutes to show there).

import type { Page } from "@playwright/test";
import {
  bindPage,
  escapeRegExp,
  expect,
  expectPath,
  openProject,
  openSqlEditor,
  selectService,
  type SqlEditor,
  test,
} from "./console.ts";

const doc = bindPage("src/partials/_monitoring.mdx", {
  covers: ["Jobs"],
});
const MONITORING = doc.label("Monitoring");
const METRICS = doc.label("Metrics");
const LOGS = doc.label("Logs");
const INSIGHTS = doc.label("Insights");
const JOBS = doc.label("Jobs");
const CONNECTIONS = doc.label("Connections");
const RECOMMENDATIONS = doc.label("Recommendations");
const REFRESH = doc.label("Refresh");
const RESET_FILTERS = doc.label("Reset filters");
const TIMELINE = doc.label("Timeline");
const TABLE = doc.label("Table");
const LAST_24_HOURS = doc.label("Last 24 hours");
// Another timeframe of the drop-down of the Jobs timeline. The page names only the one that it
// shows first.
const OTHER_TIMEFRAME = "Last 12 hours";
const SHOW_JOBS_WITH_NO_RUNS = doc.label("Show jobs with no runs");
const EDIT_JOB_CONFIG = doc.label("Edit job config");
const MAX_RUNTIME = doc.label("Max runtime");
const RUN = doc.label("Run");
const SHOW_IDLE = doc.label("Show idle");
const ALL_STATEMENTS = doc.fence(
  "SELECT * FROM pg_stat_statements WHERE pg_get_userbyid(userid) = current_user;",
);
const TOP_FIVE = doc.fence(`SELECT calls,
    mean_exec_time,
    query
FROM pg_stat_statements
WHERE pg_get_userbyid(userid) = current_user
ORDER BY mean_exec_time DESC
LIMIT 5;`);
const MOST_VARIABLE = doc.fence(`SELECT calls,
    stddev_exec_time/mean_exec_time*100 AS rel_std_dev,
    query
FROM pg_stat_statements
WHERE pg_get_userbyid(userid) = current_user
  AND mean_exec_time > 0
ORDER BY rel_std_dev DESC
LIMIT 5;`);

// The name of a tab or a link can end with a count, such as the open recommendations.
const named = (label: string) => new RegExp(`^${escapeRegExp(label)}\\b`);

// A radio that its own text covers: click the label that holds both, then check the radio.
async function chooseRadio(page: Page, name: string) {
  const radio = page.getByRole("radio", { name, exact: true });
  await page.locator("label").filter({ has: radio }).last().click();
  await expect(radio).toBeChecked();
}

async function openMonitoring(page: Page, label: string, path: RegExp) {
  await page.getByRole("tab", { name: named(MONITORING) }).click();
  await page.getByRole("link", { name: named(label) }).click();
  await expectPath(page, path);
}

test("the monitoring pages, and a change to a job config", async ({
  page,
  service,
}) => {
  test.setTimeout(600_000);
  await openProject(page);
  await selectService(page, service);

  // A job to look at: a retention policy on a hypertable. A second run on the same service finds
  // them there.
  let editor: SqlEditor = await openSqlEditor(page, "SQL Editor", service);
  await editor.run(
    "CREATE TABLE IF NOT EXISTS sensor_readings (time TIMESTAMPTZ NOT NULL, value DOUBLE PRECISION) WITH (tsdb.hypertable, tsdb.partition_column = 'time')",
  );
  await editor.run(
    "SELECT add_retention_policy('sensor_readings', INTERVAL '30 days', if_not_exists => true)",
    1,
  );

  await openMonitoring(page, METRICS, /\/monitoring\/metrics$/);
  await openMonitoring(page, LOGS, /\/monitoring\/logs$/);
  await openMonitoring(page, INSIGHTS, /\/monitoring\/insights$/);
  await page.getByRole("button", { name: REFRESH, exact: true }).click();

  // Jobs: filter, clear the filters, look at the timeline, then open the retention job.
  await openMonitoring(page, JOBS, /\/monitoring\/jobs$/);
  // The procedure name filter. The page names it in prose only.
  await page.getByPlaceholder("sample.job_name").fill("policy");
  await page.getByRole("button", { name: RESET_FILTERS, exact: true }).click();
  await chooseRadio(page, TIMELINE);
  // "The job runs in the timeframe you select in `Last 24 hours`": select another timeframe,
  // then the one of before.
  for (const [from, to] of [
    [LAST_24_HOURS, OTHER_TIMEFRAME],
    [OTHER_TIMEFRAME, LAST_24_HOURS],
  ]) {
    await page.getByText(from, { exact: true }).click();
    await page.getByRole("option", { name: to, exact: true }).click();
    await expect(page.getByText(to, { exact: true })).toBeVisible();
    await expect(page.getByText(from, { exact: true })).toBeHidden();
  }
  // A switch. Console keeps its state for the user, so turn it on only when it is off: a click
  // on a switch that an earlier run left on turns it off, and then the list hides the new
  // retention job, which has no runs yet.
  const showNoRuns = page.getByRole("checkbox", {
    name: SHOW_JOBS_WITH_NO_RUNS,
    exact: true,
  });
  await expect(showNoRuns).toBeAttached();
  if (!(await showNoRuns.isChecked()))
    await page.getByText(SHOW_JOBS_WITH_NO_RUNS, { exact: true }).click();
  await expect(showNoRuns).toBeChecked();
  await chooseRadio(page, TABLE);
  // Click the job ID of the retention job in the list.
  const job = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Retention", exact: true }) })
    .filter({ hasText: "public.sensor_readings" })
    .getByRole("cell")
    .first()
    .getByRole("link");
  // A job that the test created a moment ago can take a while to show. `Refresh` loads the list
  // again.
  await expect(async () => {
    await page.getByRole("button", { name: REFRESH, exact: true }).click();
    await expect(job).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 120_000 });
  await job.click();
  await expectPath(page, /\/monitoring\/jobs\/\d+$/);
  await expect(page.getByText("Job run history")).toBeVisible();

  // Edit the config: a new `Max runtime`, then run the statement that the drawer shows. Each run
  // takes another value, so a value from an earlier run on the same service cannot pass the check.
  const maxRuntime = `00:${10 + Math.floor(Math.random() * 50)}:00`;
  await page
    .getByRole("button", { name: EDIT_JOB_CONFIG, exact: true })
    .click();
  const drawer = page.getByRole("dialog", { name: /Change configuration/ });
  // The fields of the drawer sit side by side under their captions, and the caption is not the
  // label of its field. So take the first field after the caption.
  await drawer
    .getByText(MAX_RUNTIME, { exact: true })
    .locator("xpath=following::input[1]")
    .fill(maxRuntime);
  await drawer.getByRole("button", { name: RUN, exact: true }).click();
  await expect(drawer).toBeHidden();

  await openMonitoring(page, CONNECTIONS, /\/monitoring\/connections$/);
  await expect(page.getByText(SHOW_IDLE, { exact: true })).toBeVisible();
  await openMonitoring(page, RECOMMENDATIONS, /\/monitoring\/recommendations$/);

  // The change of the job config is in the database.
  editor = await openSqlEditor(page, "SQL Editor", service);
  await editor.run(
    `SELECT 1 FROM timescaledb_information.jobs WHERE hypertable_name = 'sensor_readings' AND max_runtime = INTERVAL '${maxRuntime}'`,
    1,
  );

  // Query-level statistics: the statements of the page, then checks of their results. The page
  // says that pg_stat_statements "comes pre-installed". The library is loaded, but a new service
  // has no pg_stat_statements extension in tsdb, so the view does not exist until the admin
  // creates the extension. The fixture creates it, as the page assumes.
  await editor.run("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
  await editor.run(ALL_STATEMENTS);
  await editor.run(
    "SELECT 1 FROM pg_stat_statements WHERE pg_get_userbyid(userid) = current_user HAVING count(*) > 0",
    1,
  );
  // The two top-five statements return between one and five rows.
  for (const statement of [TOP_FIVE, MOST_VARIABLE]) {
    await editor.run(statement);
    await editor.run(
      `SELECT 1 FROM (${statement.replace(/;$/, "")}) top HAVING count(*) BETWEEN 1 AND 5`,
      1,
    );
  }
});
