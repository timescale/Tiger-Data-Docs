import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import { windowsPlan } from "./windows.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const INSTALL = "src/content/docs/get-started/choose-your-path/install-timescaledb.mdx";
const RELEASES = "https://github.com/example/timescaledb/releases";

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

function page({ partial = PARTIAL, download = `Download the installer from the [releases page](${RELEASES}).` } = {}) {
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
      download,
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
  expect(plan!.releases).toBe("https://github.com/timescale/timescaledb/releases");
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
    `${RELEASES}/latest/download/timescaledb-postgresql-18-windows-amd64.zip`,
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

test("fails when the Windows path has no link to a releases page", () => {
  expect(messages(page({ download: "Download the installer." }))).toEqual([
    "the Windows path has no link to a GitHub releases page, where windows.spec.ts gets the installer",
  ]);
});

test("fails when the Windows path links to two different releases pages", () => {
  const two = `See the [releases](${RELEASES}) and the [old releases](https://github.com/example/old/releases).`;
  expect(messages(page({ download: two }))).toEqual([
    `the Windows path links to 2 different GitHub releases pages (${RELEASES}, https://github.com/example/old/releases); windows.spec.ts needs one`,
  ]);
});

test("a releases link outside the Windows path does not count", () => {
  const root = makeRepo({
    "src/content/docs/page.mdx": [
      'import { Tabs, TabItem } from "@astrojs/starlight/components";',
      'import Windows from "@partials/_windows.mdx";',
      "",
      "<Tabs>",
      '<TabItem label="Source">',
      "",
      `Find the latest tag on the [releases page](${RELEASES}).`,
      "",
      "</TabItem>",
      '<TabItem label="Windows">',
      "",
      "<Windows />",
      "",
      "```bash",
      'psql -d "postgres://localhost/postgres"',
      "```",
      "",
      "</TabItem>",
      "</Tabs>",
      "",
    ].join("\n"),
    "src/partials/_windows.mdx": PARTIAL,
  });
  const { problems } = windowsPlan(join(root, "src/content/docs/page.mdx"), { root, vars: {}, tabs: ["Windows"] });
  expect(problems.map((p) => p.message)).toEqual([
    "the Windows path has no link to a GitHub releases page, where windows.spec.ts gets the installer",
  ]);
});
