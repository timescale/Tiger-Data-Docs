// The test runs on the "replicas" service of the run, after the HA and read scaling specs.
//
// What the tests prove, and how:
// - The Tiger Console tab loads the sample data: the import of Console takes a small file with the
//   name and the columns of each sample file, makes crypto_ticks a hypertable on `time`, and loads
//   the rows, with no row that holds the header. crypto_ticks gets the names of the header as
//   its column names. For the assets file, the test turns on `Skip CSV headers`, and the table
//   gets the names `column_0` and `column_1`, as the page says. This test runs first, and drops
//   the two tables at the end.
// - The psql tab loads the sample data: the page's connection command, the two tables, direct
//   compress and the two \COPY statements, in the terminal of a reader, then a quick look.
// - Continuous aggregates: the page's view, refresh policy and query (the test runs them in psql:
//   Data view is a cross-origin frame of PopSQL), then the wizard with the page's values.
// - Tiered storage: `Enable tiered storage` in `Explorer`, the tiering policy, and tiered reads.
// - High availability: the steps of the setup partial add one HA replica. The test removes it
//   again, so the service is as it was.
//
// Each procedure, or part of one, that no test runs is a named skip with its reason: in the
// bindPage call, and at the end of this file.

import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import type { Locator, Page } from "@playwright/test";
import {
  bindPage,
  clickAndWaitFor,
  closeSqlEditor,
  escapeRegExp,
  expect,
  openProject,
  openServiceOverview,
  openServiceTab,
  openSqlEditor,
  selectService,
  test,
} from "./console.ts";
import {
  addHaReplica,
  haReplicas,
  removeHaReplica,
  type HaLabels,
} from "./high-availability.ts";
import { connection, databasePassword, type TestService } from "./service.ts";
import { ConsoleTerminal } from "./terminal.ts";

const doc = bindPage(
  "src/content/docs/learn/tiger-cloud/tiger-cloud-essentials.mdx",
  {
    covers: [
      "Optimize time-series data in hypertables with hypercore",
      "Write fast and efficient analytical queries > Continuous aggregate wizard",
      "Slash storage charges",
      "Reduce the risk of downtime and data loss",
    ],
    skips: {
      "Write fast and efficient analytical queries > Data view":
        "Data view is a frame of PopSQL, another site. The test runs the statements of the tab in psql and in SQL Editor",
    },
  },
);

// The Console tab of "Upload data into a hypertable".
const ACTIONS = doc.label("Actions");
const IMPORT_DATA = doc.label("Import data");
const IMPORT_FILES = doc.label("Import Files");
const FROM_COMPUTER = doc.label("Import from your computer");
const UPLOAD_FILE = doc.label("Upload file from your computer");
const DETECTED_FILE_TYPE = doc.label("Detected file type");
const SKIP_HEADERS = doc.label("Skip CSV headers");
const DELIMITER = doc.label("Set CSV delimiter");
const NEXT_STEP = doc.label("Next step");
const DESTINATION = doc.label("Select destination table");
const NEW_TABLE = doc.label("Create a new table for your data");
const TABLE = doc.label("Table");
const COLUMN_MAPPING = doc.label("Column mapping");
const HYPERTABLE_PARTITION = doc.label("Hypertable partition");
const TIME = doc.label("time");
const PROCESS_FILE = doc.label("Process file");
const CRYPTO_ASSETS = doc.label("crypto_assets");
// The names that `Column mapping` gives the two columns of the assets file.
const ASSET_COLUMNS = [doc.label("column_0"), doc.label("column_1")];

// "Upload a file using Tiger Console" has the same steps for a CSV file from a local machine. The
// test of the Console tab runs them, so its labels must be on that page too.
const LOCAL =
  "Select your service in Console, then click Actions > Import data > Import from your computer > From a local machine";
const FROM_S3 =
  "Select your service in Console, then click Actions > Import data > Import from S3 > From S3";
const importPage = bindPage("src/content/docs/migrate/import-console.mdx", {
  covers: [`${LOCAL} > From CSV`],
  skips: {
    [`${LOCAL} > From Parquet`]: "the test imports CSV files only",
    [`${LOCAL} > From a text file`]: "the test imports CSV files only",
    [`${FROM_S3} > From CSV`]: "it needs an S3 bucket that Console can read",
    [`${FROM_S3} > From Parquet`]:
      "it needs an S3 bucket that Console can read",
  },
});
for (const label of [
  ACTIONS,
  IMPORT_DATA,
  FROM_COMPUTER,
  DELIMITER,
  SKIP_HEADERS,
  NEXT_STEP,
  DESTINATION,
  NEW_TABLE,
  TABLE,
  COLUMN_MAPPING,
  HYPERTABLE_PARTITION,
  PROCESS_FILE,
  ...ASSET_COLUMNS,
  "Continue",
])
  importPage.label(label);

// Small files with the names and the columns of the sample data, which the test writes.
const TICK_FILE = "tutorial_sample_tick.csv";
const TICK_ROWS = `time,symbol,price,day_volume
2026-01-14 23:59:00+00,ADA/USD,0.414214,
2026-01-14 23:58:00+00,BTC/USD,42000.5,1000
2026-01-14 23:57:00+00,ETH/USD,2500.25,
`;
const ASSET_FILE = "tutorial_sample_assets.csv";
const ASSET_ROWS = `symbol,name
BTC/USD,Bitcoin USD
ETH/USD,Ethereum USD
ADA/USD,Cardano USD
`;

// The psql tab.
const CONNECT = doc.fence(
  'psql -d "postgres://<username>:<password>@<host>:<port>/<database-name>"',
);
const CREATE_TICKS = doc.fence(`CREATE TABLE crypto_ticks (
  "time" TIMESTAMPTZ,
  symbol TEXT,
  price DOUBLE PRECISION,
  day_volume NUMERIC
) WITH (
   tsdb.hypertable,
   tsdb.segmentby = 'symbol'
);`);
const CREATE_ASSETS = doc.fence(`CREATE TABLE crypto_assets (
 symbol TEXT NOT NULL,
 name TEXT NOT NULL
);`);
const DIRECT_COMPRESS = doc.fence(
  "ALTER TABLE crypto_ticks SET (timescaledb.direct_compress);",
);
const COPY_TICKS = doc.fence(
  "\\COPY crypto_ticks from './tutorial_sample_tick.csv' DELIMITER ',' CSV HEADER;",
);
const COPY_ASSETS = doc.fence(
  "\\COPY crypto_assets from './tutorial_sample_assets.csv' DELIMITER ',' CSV HEADER;",
);
const QUICK_LOOK = doc.fence(`SELECT * FROM crypto_ticks
ORDER BY time DESC
LIMIT 10;`);

// Continuous aggregates, in SQL.
const CREATE_CAGG = doc.fence(`CREATE MATERIALIZED VIEW assets_candlestick_daily
WITH (timescaledb.continuous) AS
SELECT
  time_bucket('1 day', "time") AS day,
  symbol,
  max(price) AS high,
  first(price, time) AS open,
  last(price, time) AS close,
  min(price) AS low
FROM crypto_ticks srt
GROUP BY day, symbol;`);
const CAGG_POLICY =
  doc.fence(`SELECT add_continuous_aggregate_policy('assets_candlestick_daily',
start_offset => INTERVAL '3 weeks',
end_offset => INTERVAL '24 hours',
schedule_interval => INTERVAL '3 hours');`);
const CAGG_QUERY = doc.fence(`SELECT * FROM assets_candlestick_daily
ORDER BY day DESC, symbol
LIMIT 10;`);

// The continuous aggregate wizard.
const EXPLORER = doc.label("Explorer");
const PUBLIC = doc.label("public");
const CRYPTO_TICKS = doc.label("crypto_ticks");
const CREATE_CAGG_BUTTON = doc.label("Create continuous aggregate");
const CONFIGURE_AGGREGATE = doc.label("Configure the aggregate");
const VIEW_NAME = doc.label("View name");
const VIEW = doc.label("assets_candlestick_daily");
const CONTINUE = doc.label("Continue");
const BUCKET_INTERVAL = doc.label("Bucket interval");
const ONE_DAY = doc.label("1 day");
const RUN_AND_PROCEED = doc.label("Run and proceed");
const START_OFFSET = doc.label("Start offset");
const END_OFFSET = doc.label("End offset");
const SCHEDULE_INTERVAL = doc.label("Schedule interval");
const THREE_WEEKS = doc.label("3 weeks");
const TWENTY_FOUR_HOURS = doc.label("24 hours");
const THREE_HOURS = doc.label("3 hours");
const CLOSE = doc.label("Close");
const WIZARD_VIEW = doc.fence(`CREATE MATERIALIZED VIEW assets_candlestick_daily
WITH (timescaledb.continuous) AS
SELECT
  time_bucket('1 day', "time") AS bucket,
  symbol,
  max(price) AS high,
  first(price, time) AS open,
  last(price, time) AS close,
  min(price) AS low
FROM "public"."crypto_ticks" srt
GROUP BY bucket, symbol
WITH NO DATA;`);

// Tiered storage.
const DATA_TIERING = doc.label("Data tiering");
const ENABLE_TIERING = doc.label("Enable tiered storage");
const TIERING_POLICY = doc.fence(
  "SELECT add_tiering_policy('assets_candlestick_daily', INTERVAL '3 weeks');",
);
const TIERED_READS_ON = doc.fence("set timescaledb.enable_tiered_reads = true");
const TIERED_QUERY = doc.fence("SELECT * FROM crypto_ticks srt LIMIT 10");
const TIERED_READS_OFF = doc.fence(
  "set timescaledb.enable_tiered_reads = false;",
);

// High availability, from the setup partial that the page renders.
const ha: HaLabels = {
  operations: doc.label("Operations"),
  highAvailability: doc.label("High availability"),
  changeConfiguration: doc.label("Change configuration"),
  changeDialog: doc.label("Change high availability configuration"),
  changeConfig: doc.label("Change config"),
};

// The page links the sample data. A reader unzips it to a folder of their own.
const SAMPLE =
  "https://assets.timescale.com/docs/downloads/candlestick/crypto_sample.zip";

// Each change is to the run's own service only (guard.ts).
test.use({ allowedMutations: ["SetReplicaCount", "ToggleDataTieringInput"] });

// Import one file with the steps of the Console tab: `Actions` > `Import data` > `Import from
// your computer`, the file, `Skip CSV headers` on when the page says it is off for the file,
// `Next step`, the table name, the partition column when there is one, and `Continue`. It returns
// when `Process file` shows.
//
// Each import starts on the page of the service, by its URL, not from the services list. A reader
// who repeats the process is on the service already. And just after the read scaling spec, the
// services list did not show the name of the service for a minute. Many other specs select the
// service in the list, and the next test of this spec does too.
async function importFile(
  page: Page,
  service: TestService,
  file: string,
  table: string,
  {
    partition,
    headerOff,
    mapping,
  }: { partition: boolean; headerOff: boolean; mapping?: string[] },
): Promise<void> {
  const region = (label: string) =>
    page.getByRole("region", { name: new RegExp(escapeRegExp(label)) });
  await openServiceOverview(page, service);
  await openServiceTab(page, ACTIONS);
  await page.getByRole("link", { name: IMPORT_DATA, exact: true }).click();
  await expect(page.getByText(IMPORT_FILES, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: FROM_COMPUTER, exact: true }).click();
  // An open SQL editor covers the foot of the wizard, where `Column mapping` is. An earlier spec
  // can leave it open, so close it here.
  await closeSqlEditor(page);
  // The page says to leave the settings of the file as they are.
  const upload = region(UPLOAD_FILE);
  await upload.locator('input[type="file"]').setInputFiles(file);
  for (const setting of [DETECTED_FILE_TYPE, SKIP_HEADERS, DELIMITER])
    await expect(upload.getByText(setting, { exact: true })).toBeVisible();
  // The defaults that the page tells the reader to leave, for this file. These checks are soft:
  // the run then says which default differs, and also goes on to show its effect on the rows.
  const name = basename(file);
  await expect
    .soft(
      upload.getByText("CSV", { exact: true }).first(),
      `${name}: \`Detected file type\` is CSV`,
    )
    .toBeVisible();
  const skipHeaders = upload.getByRole("checkbox");
  if (headerOff) {
    // The page says that `Skip CSV headers` is off for this file, and to turn it on. When it is on
    // already, the page step is out of date. The switch draws over its checkbox, so the click
    // goes to the label that holds both, as the click of a reader does.
    await expect(
      skipHeaders,
      `${name}: \`Skip CSV headers\` is off, as the page says`,
    ).not.toBeChecked();
    await upload
      .locator("label")
      .filter({ has: page.getByRole("checkbox") })
      .click();
    await expect(
      skipHeaders,
      `${name}: \`Skip CSV headers\` is on`,
    ).toBeChecked();
  } else
    await expect
      .soft(skipHeaders, `${name}: \`Skip CSV headers\` is on`)
      .toBeChecked();
  // The field shows the comma as its value or as its placeholder.
  const delimiter = upload.getByRole("textbox");
  await expect
    .configure({ soft: true })
    .poll(
      async () =>
        (await delimiter.inputValue()) ||
        (await delimiter.getAttribute("placeholder")),
      { message: `${name}: \`Set CSV delimiter\` is a comma` },
    )
    .toBe(",");
  await upload.getByRole("button", { name: NEXT_STEP, exact: true }).click();
  const destination = region(DESTINATION);
  await expect(
    destination.getByRole("radio", { name: NEW_TABLE, exact: true }),
  ).toBeChecked();
  await expect(destination.getByText(TABLE, { exact: true })).toBeVisible();
  // The field of `Table` holds the name of the file. Console names the field table_name.
  await destination.getByRole("textbox", { name: "table_name" }).fill(table);
  await expect(
    destination.getByText(COLUMN_MAPPING, { exact: true }),
  ).toBeVisible();
  // The names under `Table column`, when the page gives them.
  for (const column of mapping ?? [])
    await expect(
      destination.getByRole("cell", { name: column, exact: true }),
    ).toBeVisible();
  if (partition) {
    // The header of the column is `Hypertable partition *`. The row of `time` has a switch. The
    // switch draws over its checkbox, so the click goes to the label that holds both, as the
    // click of a reader does.
    await expect(
      destination.getByRole("columnheader", {
        name: new RegExp(`^${escapeRegExp(HYPERTABLE_PARTITION)}`),
      }),
    ).toBeVisible();
    const time = destination
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: TIME, exact: true }) });
    const partitionOn = time.getByRole("checkbox");
    await expect(partitionOn).not.toBeChecked();
    // The locator in `has` is relative to each label, so it names the checkbox alone.
    await time
      .locator("label")
      .filter({ has: page.getByRole("checkbox") })
      .click();
    await expect(partitionOn).toBeChecked();
  }
  await clickAndWaitFor(
    page,
    destination.getByRole("button", { name: CONTINUE, exact: true }),
    "CreateFileImport",
  );
  await expect(region(PROCESS_FILE)).toBeVisible();
}

// The Console tab and the psql tab are alternatives that make the same tables. This test runs
// first, and drops its tables at the end, also after a failure.
test.describe("the Tiger Console tab of Upload data into a hypertable", () => {
  // The import uploads the file, makes the schema of the table, and starts the import. Each
  // mutation must name the run's own service (guard.ts).
  test.use({
    allowedMutations: [
      "GeneratePresignedURL",
      "CreateSchema",
      "CreateFileImport",
    ],
  });

  test("import the two sample files with the import of Console", async ({
    page,
    service,
  }, testInfo) => {
    test.setTimeout(900_000);
    const { url, host } = await connection(service);
    const terminal = await ConsoleTerminal.open(
      { DOCS_TEST_SERVICE_URL: url },
      [host],
    );
    const check = (sql: string) => terminal.rows("DOCS_TEST_SERVICE_URL", sql);
    // `Process file` queues the import. Wait until the table has rows: the import loads a file in
    // one go. Then the table must hold the rows of the file, no row that holds the names of the
    // header, and the column names that the page gives. The error gives the three counts. The
    // rows are the test's own, so these counts tell nothing else.
    const loaded = async (table: string, csv: string, names: string[]) => {
      const header = csv.split("\n")[0].split(",");
      const rows = csv.trim().split("\n").length - 1;
      const count = () => check(`SELECT 1 FROM ${table}`).catch(() => 0);
      await expect
        .poll(count, {
          message: `the import loads the rows of ${table}`,
          timeout: 600_000,
          intervals: [10_000],
        })
        .toBeGreaterThan(0);
      const loadedRows = await count();
      const quoted = (list: string[]) =>
        list.map((item) => `'${item}'`).join(", ");
      const headerRows = await check(
        `SELECT 1 FROM ${table} t WHERE ARRAY(SELECT value FROM json_each_text(row_to_json(t))) @> ARRAY[${quoted(header)}]`,
      );
      const columns = await check(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}' AND column_name IN (${quoted(names)})`,
      );
      if (loadedRows !== rows || headerRows || columns !== names.length)
        throw new Error(
          `${table} holds ${loadedRows} rows, and the file has ${rows}. ${headerRows} of them hold the names of the header, and ${columns} of the ${names.length} column names of the page are column names of the table`,
        );
    };
    try {
      const ticks = testInfo.outputPath(TICK_FILE);
      writeFileSync(ticks, TICK_ROWS);
      const assets = testInfo.outputPath(ASSET_FILE);
      writeFileSync(assets, ASSET_ROWS);

      await importFile(page, service, ticks, CRYPTO_TICKS, {
        partition: true,
        headerOff: false,
      });
      // The tick file has a header that Console finds: its names are the column names.
      await loaded(
        CRYPTO_TICKS,
        TICK_ROWS,
        TICK_ROWS.split("\n")[0].split(","),
      );
      expect(
        await check(
          `SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = '${CRYPTO_TICKS}'`,
        ),
        "the import makes crypto_ticks a hypertable",
      ).toBe(1);

      await importFile(page, service, assets, CRYPTO_ASSETS, {
        partition: false,
        headerOff: true,
        mapping: ASSET_COLUMNS,
      });
      await loaded(CRYPTO_ASSETS, ASSET_ROWS, ASSET_COLUMNS);
    } finally {
      await check(
        `DROP TABLE IF EXISTS ${CRYPTO_TICKS}, ${CRYPTO_ASSETS}`,
      ).catch(() => {});
      await terminal.close();
    }
  });
});

test("load the sample data, aggregate it, tier it, and add an HA replica", async ({
  page,
  service,
}) => {
  // The tick file has about eleven million rows.
  test.setTimeout(2_400_000);
  const { url, host, port } = await connection(service);
  const terminal = await ConsoleTerminal.open(
    {
      DOCS_TEST_SERVICE_URL: url,
      DOCS_TEST_DB_PASSWORD: databasePassword(),
    },
    [host],
  );
  const check = (sql: string) => terminal.rows("DOCS_TEST_SERVICE_URL", sql);
  try {
    // The psql tab: in the folder of the data, connect, create the tables, and load them.
    await terminal.step((session) =>
      session.shell(
        `mkdir -p ~/crypto && cd ~/crypto && curl -sSfLO ${SAMPLE} && unzip -o -q crypto_sample.zip`,
        [],
      ),
    );
    await terminal.step((session) =>
      session.shell(
        CONNECT.replace("<username>", "tsdbadmin")
          .replace("<password>", "${DOCS_TEST_DB_PASSWORD}")
          .replace("<host>", host)
          .replace("<port>", String(port))
          .replace("<database-name>", "tsdb"),
        [],
      ),
    );
    for (const statement of [
      CREATE_TICKS,
      CREATE_ASSETS,
      DIRECT_COMPRESS,
      COPY_TICKS,
      COPY_ASSETS,
      QUICK_LOOK,
    ])
      await terminal.step((session) => session.sql(statement));
    expect(
      await check("SELECT 1 FROM crypto_ticks LIMIT 1"),
      "crypto_ticks holds data",
    ).toBe(1);
    expect(
      await check("SELECT 1 FROM crypto_assets LIMIT 1"),
      "crypto_assets holds data",
    ).toBe(1);
    expect(
      await check(
        "SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = 'crypto_ticks'",
      ),
      "crypto_ticks is a hypertable",
    ).toBe(1);

    // Continuous aggregates in SQL: the view, its refresh policy, and a query.
    for (const statement of [CREATE_CAGG, CAGG_POLICY, CAGG_QUERY])
      await terminal.step((session) => session.sql(statement));
    await terminal.step((session) => session.quitPsql());
    expect(
      await check(
        "SELECT 1 FROM timescaledb_information.jobs WHERE proc_name = 'policy_refresh_continuous_aggregate' AND hypertable_name = 'assets_candlestick_daily' AND schedule_interval = INTERVAL '3 hours'",
      ),
      "the refresh policy runs every 3 hours",
    ).toBe(1);

    // Tiered storage: `Explorer`, the home tab, `Enable tiered storage` under `Data tiering`.
    await openProject(page);
    await selectService(page, service);
    await openServiceTab(page, EXPLORER);
    // The home tab of Explorer. The page does not name it.
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(
      page.getByText(new RegExp(`^${escapeRegExp(DATA_TIERING)}`)).first(),
    ).toBeVisible();
    await page
      .getByRole("button", { name: ENABLE_TIERING, exact: true })
      .click();
    // The dialog names the service. It must be the run's own.
    const enable = page.getByRole("dialog", {
      name: `You are about to enable tiered storage for '${service.name}'`,
    });
    await clickAndWaitFor(
      page,
      enable.getByRole("button", { name: "Let's go!", exact: true }),
      "ToggleDataTieringInput",
    );
    await expect(enable).toBeHidden();
    // The policy works once tiering is on, which takes a moment.
    await expect
      .poll(() => check(TIERING_POLICY).catch(() => 0), {
        timeout: 600_000,
        intervals: [10_000],
      })
      .toBe(1);
    // Tiered reads, in SQL Editor: the statements of the page have no semicolon, as Data view
    // takes them.
    await openServiceOverview(page, service);
    const editor = await openSqlEditor(page, "SQL Editor", service);
    await editor.run(TIERED_READS_ON);
    await editor.run(TIERED_QUERY, 10);
    await editor.run(TIERED_READS_OFF);

    // High availability: add one replica with the steps of the page, then remove it again.
    await openServiceOverview(page, service);
    await addHaReplica(page, service, ha, /^High\b/);
    await removeHaReplica(page, service, ha);

    // The continuous aggregate wizard. The SQL view goes first, as the two tabs are alternatives.
    await check("DROP MATERIALIZED VIEW assets_candlestick_daily");
    await openServiceOverview(page, service);
    await openServiceTab(page, EXPLORER);
    const ticks = page.getByText(CRYPTO_TICKS, { exact: true });
    if (!(await ticks.isVisible()))
      await page.getByText(PUBLIC, { exact: true }).click();
    await ticks.click();
    await page
      .getByRole("button", { name: CREATE_CAGG_BUTTON, exact: true })
      .click();
    // The dialog of the wizard, which lists its steps all the time.
    const wizard = page.getByRole("dialog").filter({
      has: page.getByText(CONFIGURE_AGGREGATE, { exact: true }),
    });
    // The field of `View name` is named by its placeholder, "Enter view name...".
    await wizard
      .getByRole("textbox", { name: new RegExp(escapeRegExp(VIEW_NAME), "i") })
      .fill(VIEW);
    await wizard.getByRole("button", { name: CONTINUE, exact: true }).click();
    // A radio group of the wizard has no name. Each group is found by an option that only it has,
    // and the two groups with the same hours by their order: `End offset`, then `Schedule
    // interval`.
    const groupWith = (option: string) =>
      wizard.getByRole("radiogroup").filter({
        has: page.getByRole("radio", { name: option, exact: true }),
      });
    const choose = async (group: Locator, option: string) => {
      const radio = page.getByRole("radio", { name: option, exact: true });
      await group.locator("label").filter({ has: radio }).last().click();
      await expect(group.locator(radio)).toBeChecked();
    };
    await expect(
      wizard.getByText(BUCKET_INTERVAL, { exact: true }),
    ).toBeVisible();
    await choose(groupWith(ONE_DAY), ONE_DAY);
    // Replace the statement of the wizard with the page's statement.
    const code = wizard.getByRole("code");
    await code.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Delete");
    await page.keyboard.insertText(WIZARD_VIEW);
    await expect(code).toContainText("WITH NO DATA");
    await wizard
      .getByRole("button", { name: RUN_AND_PROCEED, exact: true })
      .click();
    await expect(wizard.getByText(START_OFFSET, { exact: true })).toBeVisible();
    await expect(wizard.getByText(END_OFFSET, { exact: true })).toBeVisible();
    await expect(
      wizard.getByText(SCHEDULE_INTERVAL, { exact: true }),
    ).toBeVisible();
    await choose(groupWith(THREE_WEEKS), THREE_WEEKS);
    await choose(groupWith(TWENTY_FOUR_HOURS).nth(0), TWENTY_FOUR_HOURS);
    await choose(groupWith(TWENTY_FOUR_HOURS).nth(1), THREE_HOURS);
    await wizard.getByRole("button", { name: CONTINUE, exact: true }).click();
    await wizard
      .getByRole("button", { name: RUN_AND_PROCEED, exact: true })
      .click();
    await page.getByRole("button", { name: CLOSE, exact: true }).click();

    const policy =
      "proc_name = 'policy_refresh_continuous_aggregate' AND hypertable_name = 'assets_candlestick_daily'";
    expect(
      await check(
        "SELECT 1 FROM timescaledb_information.continuous_aggregates WHERE view_name = 'assets_candlestick_daily'",
      ),
      "the wizard creates the view",
    ).toBe(1);
    expect(
      await check(
        `SELECT 1 FROM timescaledb_information.jobs WHERE ${policy} AND schedule_interval = INTERVAL '3 hours' AND (config->>'start_offset')::interval = INTERVAL '3 weeks' AND (config->>'end_offset')::interval = INTERVAL '24 hours'`,
      ),
      "the wizard creates the refresh policy of the page",
    ).toBe(1);
    expect(
      await check(
        "SELECT 1 FROM information_schema.columns WHERE table_name = 'assets_candlestick_daily' AND column_name IN ('symbol', 'high', 'open', 'close', 'low') HAVING count(*) = 5",
      ),
      "the view has the columns of the page's statement",
    ).toBe(1);
  } finally {
    await terminal.close();
  }
});

// When the test fails with an HA replica in place, remove it: a replica costs as much as the
// service.
test.afterEach(async ({ page, service }) => {
  if (test.info().status === test.info().expectedStatus) return;
  if ((await haReplicas(service)) === 0) return;
  await openServiceOverview(page, service);
  await removeHaReplica(page, service, ha);
});

// The parts of covered procedures, and the instructions outside a procedure, that no test runs.
test.skip("Upload a file using Tiger Console, From CSV, click Explorer to find the data: the test reads the rows with psql", () => {});
