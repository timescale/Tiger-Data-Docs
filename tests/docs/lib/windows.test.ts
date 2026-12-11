import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import { windowsPlan } from "./windows.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const INSTALL = "src/content/docs/get-started/choose-your-path/install-timescaledb.mdx";
const URL_18 = "https://example.com/timescaledb-postgresql-18-windows-amd64.zip";

const PARTIAL = [
  "Check that you can run `pg_config`. If you cannot, add `C:\\Program Files\\PostgreSQL\\<version>\\bin` to the Path.",
  "",
  "In `<install_dir>\\timescaledb`, right-click `setup.exe`, then choose `Run as Administrator`.",
  "",
  "Accept `timescaledb-tune`, and enter `C:\\Program Files\\PostgreSQL\\<version>\\data\\postgresql.conf`.",
  "",
  "```powershell",
  "Restart-Service postgresql-x64-18",
  "```",
  "",
].join("\n");

function page({ partial = PARTIAL, download = `[timescaledb-postgresql-18-windows-amd64.zip](${URL_18})` } = {}) {
  const root = makeRepo({
    "src/content/docs/page.mdx": [
      'import { Tabs, TabItem } from "@astrojs/starlight/components";',
      'import Windows from "@partials/_windows.mdx";',
      "",
      "<Tabs>",
      '<TabItem label="Linux">',
      "",
      "```bash",
      "echo linux",
      "```",
      "",
      "</TabItem>",
      '<TabItem label="Windows">',
      "",
      "<Windows />",
      "",
      "```bash",
      'psql -d "postgres://<USERNAME>@localhost/postgres"',
      "```",
      "",
      "```sql",
      "CREATE EXTENSION IF NOT EXISTS timescaledb;",
      "```",
      "",
      "| Version | Installer |",
      "| --- | --- |",
      `| 18 | ${download} |`,
      "",
      "</TabItem>",
      "</Tabs>",
      "",
    ].join("\n"),
    "src/partials/_windows.mdx": partial,
  });
  return windowsPlan(join(root, "src/content/docs/page.mdx"), {
    root,
    vars: { USERNAME: "postgres" },
    tabs: ["Windows"],
  });
}

const messages = (result: ReturnType<typeof page>) => result.problems.map((p) => p.message);

test("reads the Windows path of the install guide", () => {
  const { plan, problems } = windowsPlan(join(ROOT, INSTALL), {
    root: ROOT,
    vars: { USERNAME: "postgres", PASSWORD: "password", HOST: "localhost", PORT: "5432", DATABASE_NAME: "postgres" },
    tabs: ["Windows"],
  });
  expect(problems).toEqual([]);
  expect(plan!.service).toBe("postgresql-x64-18");
  expect(plan!.download).toBe(
    "https://github.com/timescale/timescaledb/releases/latest/download/timescaledb-postgresql-18-windows-amd64.zip",
  );
  expect([plan!.folder, plan!.setup, plan!.bin, plan!.conf]).toEqual([
    "timescaledb",
    "setup.exe",
    "C:\\Program Files\\PostgreSQL\\18\\bin",
    "C:\\Program Files\\PostgreSQL\\18\\data\\postgresql.conf",
  ]);
  expect(plan!.connect.text).toBe('psql -d "postgres://postgres:password@localhost:5432/postgres"');
  expect(plan!.sql.map((s) => [s.kind, s.text.trim()]).slice(0, 2)).toEqual([
    ["run", "CREATE EXTENSION IF NOT EXISTS timescaledb;"],
    ["run", "\\dx"],
  ]);
});

test("a page with every name, fence and link gives a plan", () => {
  const { plan, problems } = page();
  expect(problems).toEqual([]);
  expect([plan!.major, plan!.restart.text, plan!.connect.text, plan!.download]).toEqual([
    "18",
    "Restart-Service postgresql-x64-18",
    'psql -d "postgres://postgres@localhost/postgres"',
    URL_18,
  ]);
});

test("fails when the page stops showing a name that the spec uses", () => {
  expect(messages(page({ partial: PARTIAL.replace("`setup.exe`", "the installer") }))).toEqual([
    "src/content/docs/page.mdx does not show `setup.exe` in code font, but windows.spec.ts uses it as a label. Change the spec or the page, so that they name the control the same way.",
  ]);
});

test("fails when the restart fence names no service of the pattern", () => {
  expect(messages(page({ partial: PARTIAL.replace("postgresql-x64-18", "postgresql") }))[0]).toBe(
    'windows.spec.ts expects the first fence of the Windows path to be the PowerShell fence "Restart-Service postgresql-x64-<version>"',
  );
});

test("fails when the Windows path has a fence that the spec does not run", () => {
  const extra = PARTIAL.replace("```powershell", "```powershell\nSet-Location C:\\\n```\n\n```powershell");
  expect(messages(page({ partial: extra }))).toContain(
    "windows.spec.ts expects the second fence of the Windows path to be a shell fence that opens psql",
  );
});

test("fails when the download table has no link for the PostgreSQL version of the restart fence", () => {
  const link = "[timescaledb-postgresql-17-windows-amd64.zip](https://example.com/timescaledb-postgresql-17-windows-amd64.zip)";
  expect(messages(page({ download: link }))).toEqual([
    "the download table has no link to timescaledb-postgresql-18-windows-amd64.zip, the installer for PostgreSQL 18 that the restart fence needs",
  ]);
});

test("fails when the text of the download link is not the file that it downloads", () => {
  expect(messages(page({ download: `[Download](${URL_18})` }))).toEqual([
    `the link to ${URL_18} shows "Download"; show the name of the file that it downloads, timescaledb-postgresql-18-windows-amd64.zip`,
  ]);
});
