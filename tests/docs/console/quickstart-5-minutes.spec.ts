// What the test proves: SQL Editor and psql with the service URL both connect to a service,
// and the SQL of step 3 creates a hypertable, inserts three rows of one office sensor that span two
// hours, and reads them. It uses the run's service, and the page's fences.
//
// Step 1 creates a service in the wizard, as the create-service page does. Its spec covers the
// wizard, so this test starts with a service that exists.

import {
  bindPage,
  expect,
  openProject,
  openSqlEditor,
  selectService,
  test,
} from "./console.ts";
import { connection, databasePassword } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage(
  "src/content/docs/get-started/quickstart/quickstart-5-minutes.mdx",
  {
    covers: [
      "Step 2: Connect to your service",
      "Step 3: Create your first hypertable and run a query",
    ],
    skips: {
      "Step 1: Create a service":
        "create-service.spec.ts runs the same wizard. This spec uses the service of the run",
    },
  },
);
const SQL_EDITOR = doc.label("SQL Editor");
const CONNECT = doc.fence('psql "<your-service-url>"');
const TEST_QUERY = doc.fence("SELECT CURRENT_DATE;");
const CREATE_TABLE = doc.fence(`CREATE TABLE conditions (
   time        TIMESTAMPTZ       NOT NULL,
   location    TEXT              NOT NULL,
   device      TEXT              NOT NULL,
   temperature DOUBLE PRECISION  NULL,
   humidity    DOUBLE PRECISION  NULL
) WITH (
   tsdb.hypertable,
   tsdb.segmentby = 'device',
   tsdb.orderby = 'time DESC'
);`);
const INSERT =
  doc.fence(`INSERT INTO conditions (time, location, device, temperature, humidity)
VALUES
   (NOW() - INTERVAL '2 hours', 'office', 'sensor-1', 22.1, 45.0),
   (NOW() - INTERVAL '1 hour',  'office', 'sensor-1', 22.3, 44.8),
   (NOW(),                      'office', 'sensor-1', 22.2, 45.1);`);
const QUERY = doc.fence("SELECT * FROM conditions ORDER BY time DESC;");

test("connect, create a hypertable, insert rows and query them", async ({
  page,
  service,
}) => {
  test.setTimeout(300_000);
  // Step 2 in Console: SQL Editor, then the test query.
  await openProject(page);
  await selectService(page, service);
  const editor = await openSqlEditor(page, SQL_EDITOR, service);
  await editor.run(TEST_QUERY, 1);

  // Step 2 in psql, then step 3. The URL goes to the shell in a variable, so no command line holds
  // the password.
  const { url, host } = await connection(service);
  const terminal = await ConsoleTerminal.open({ DOCS_TEST_SERVICE_URL: url }, [
    host,
    databasePassword(),
  ]);
  // The table goes again at the end, and a table from an earlier run on a kept service goes first.
  const dropTable = () =>
    terminal.rows("DOCS_TEST_SERVICE_URL", "DROP TABLE IF EXISTS conditions");
  try {
    await dropTable();
    await terminal.step((session) =>
      session.shell(
        CONNECT.replace("<your-service-url>", "$DOCS_TEST_SERVICE_URL"),
        [],
      ),
    );
    for (const statement of [TEST_QUERY, CREATE_TABLE, INSERT, QUERY])
      await terminal.step((session) => session.sql(statement));
    await terminal.step((session) => session.quitPsql());

    const check = (sql: string) => terminal.rows("DOCS_TEST_SERVICE_URL", sql);
    expect(
      await check(
        "SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = 'conditions'",
      ),
      "conditions is a hypertable",
    ).toBe(1);
    expect(
      await check(
        "SELECT 1 FROM conditions WHERE location = 'office' AND device = 'sensor-1' HAVING count(*) = 3",
      ),
      "conditions holds the three rows of the office sensor",
    ).toBe(1);
    expect(
      await check(
        "SELECT 1 FROM conditions HAVING max(time) > now() - INTERVAL '5 minutes' AND min(time) < now() - INTERVAL '90 minutes'",
      ),
      "the rows span two hours up to now",
    ).toBe(1);
  } finally {
    await dropTable().catch(() => {});
    await terminal.close();
  }
});
