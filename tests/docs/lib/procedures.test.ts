import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import { procedureProblems } from "./labels.ts";
import { findProcedures, type Procedure } from "./procedures.ts";

const item = (title: string) =>
  `<NumberedItem title="${title}">\n\n</NumberedItem>`;
const list = (...titles: string[]) =>
  ["<NumberedList>", ...titles.map(item), "</NumberedList>"].join("\n");

const PAGE = [
  "---",
  "title: Page",
  "---",
  "",
  'import * as C from "@constants";',
  'import Shared from "../../partials/_shared.mdx";',
  'import TestOnly from "@components/TestOnly.astro";',
  "",
  list("Open the page"),
  "",
  "## Create a thing",
  "",
  list("Click `Create`"),
  "",
  "An overview, not a procedure:",
  "",
  "1. First this.",
  "1. Then that.",
  "",
  "## Work with {C.CONSOLE}",
  "",
  "<Tabs>",
  "<TabItem label={C.CONSOLE}>",
  list("Click `Run`"),
  "</TabItem>",
  '<TabItem label="psql">',
  list("Connect"),
  "</TabItem>",
  "</Tabs>",
  "",
  "<Tabs>",
  '<Tab title="Cloud">',
  "### Inside a tab",
  list("Click `Settings`"),
  "</Tab>",
  "</Tabs>",
  "",
  "## Shared steps",
  "",
  "<Shared />",
  "",
  "<TestOnly>",
  list("A hidden block, which renders nothing"),
  "</TestOnly>",
  "",
].join("\n");

const SHARED = [
  list("A step of the partial"),
  "",
  "## A heading of the partial",
  "",
  "<NumberedList>",
  '<NumberedItem title="Outer">',
  list("A list inside a step is a part of the step"),
  "</NumberedItem>",
  "</NumberedList>",
  "",
].join("\n");

const procedures = () => {
  const root = makeRepo({
    "src/content/docs/page.mdx": PAGE,
    "src/partials/_shared.mdx": SHARED,
  });
  return findProcedures(join(root, "src/content/docs/page.mdx"), root);
};

test("finds each NumberedList, named by its heading, its tab, or its first step", () => {
  expect(procedures().map((p) => p.name)).toEqual([
    "Open the page",
    "Create a thing",
    "Work with Tiger Console > Tiger Console",
    "Work with Tiger Console > psql",
    "Inside a tab",
    "Shared steps",
    "A heading of the partial",
  ]);
});

test("gives the file and the line of each procedure", () => {
  const shared = procedures().filter((p) => p.file.endsWith("_shared.mdx"));
  expect(shared).toEqual([
    { name: "Shared steps", file: "src/partials/_shared.mdx", line: 1 },
    {
      name: "A heading of the partial",
      file: "src/partials/_shared.mdx",
      line: 9,
    },
  ]);
});

const FOUND: Procedure[] = [
  { name: "Create a thing", file: "page.mdx", line: 3 },
  { name: "Join > New user", file: "page.mdx", line: 9 },
  { name: "Join > Existing user", file: "page.mdx", line: 12 },
  { name: "Delete a thing", file: "page.mdx", line: 20 },
];

test("passes when each procedure is covered or skipped with a reason", () => {
  expect(
    procedureProblems("page.mdx", FOUND, {
      covers: ["Create a thing", "Delete a thing"],
      // A heading alone names each tab under it.
      skips: { Join: "needs a second account" },
    }),
  ).toEqual([]);
});

test("names the page, the procedure and what to add for a procedure with no test", () => {
  expect(
    procedureProblems("page.mdx", FOUND, {
      covers: ["Create a thing"],
      skips: { "Join > New user": "needs a mailbox" },
    }),
  ).toEqual([
    'page.mdx: no test covers or skips the procedure "Join > Existing user" (page.mdx:12). Add "Join > Existing user" to `covers` in the bindPage call of the spec when a test runs it, or to `skips` with the reason when no test can.',
    'page.mdx: no test covers or skips the procedure "Delete a thing" (page.mdx:20). Add "Delete a thing" to `covers` in the bindPage call of the spec when a test runs it, or to `skips` with the reason when no test can.',
  ]);
});

test("refuses a name the page does not have, a skip with no reason, and a cover that is also a skip", () => {
  const problems = procedureProblems("page.mdx", FOUND, {
    covers: ["Create a thing", "Delete a thing", "Join > New user", "Rename"],
    skips: { Join: " " },
  });
  expect(problems).toContain(
    'page.mdx: the spec names the procedure "Rename", which the page does not have. The procedures of the page: "Create a thing", "Join > New user", "Join > Existing user", "Delete a thing".',
  );
  expect(problems).toContain('page.mdx: the spec skips "Join" with no reason.');
  expect(problems).toContain(
    'page.mdx: the spec both covers and skips the procedure "Join > New user" (page.mdx:9).',
  );
});
