import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import { bindPage, checkLabel, codeSpans, pageLinks } from "./labels.ts";

const PAGE = [
  "---",
  "title: Page",
  "---",
  "",
  'import Steps from "../../partials/_steps.mdx";',
  'import Alias from "@partials/_alias.mdx";',
  'import Unused from "@partials/_unused.mdx";',
  'import TestPlan from "@components/TestPlan.astro";',
  'import TestOnly from "@components/TestOnly.astro";',
  "",
  "In [Console](https://example.com), click [`Services`](https://example.com).",
  "",
  "<Steps />",
  "",
  "<Tabs>",
  '  <Tab title="One">',
  "    Click `Operations` > `Security`.",
  "  </Tab>",
  "</Tabs>",
  "",
  "<Alias />",
  "",
  "```sql",
  "SELECT `not a span`;",
  "```",
  "",
  "<TestOnly>",
  "Click `Hidden fixture`.",
  "</TestOnly>",
  "",
  "<TestPlan>",
  "1. click `Old plan label`",
  "</TestPlan>",
  "",
].join("\n");

const repo = () =>
  makeRepo({
    "src/content/docs/page.mdx": PAGE,
    "src/partials/_steps.mdx": "Click `Create credentials`, then `Done`.\n",
    "src/partials/_alias.mdx": "Type `SELECT CURRENT_DATE;` and click `Run`.\n",
    "src/partials/_unused.mdx": "Click `Not rendered`.\n",
  });

test("collects the code spans of the page and of the partials that it renders", () => {
  const root = repo();
  const spans = codeSpans(join(root, "src/content/docs/page.mdx"), root);
  expect([...spans].sort()).toEqual(
    [
      "Create credentials",
      "Done",
      "Operations",
      "Run",
      "SELECT CURRENT_DATE;",
      "Security",
      "Services",
    ].sort(),
  );
});

test("collects the links of the page, without the links of hidden blocks", () => {
  const root = makeRepo({
    "src/content/docs/page.mdx": [
      'import Steps from "@partials/_steps.mdx";',
      'import TestOnly from "@components/TestOnly.astro";',
      "",
      "In [Console](https://example.com/console), click [`Services`](https://example.com/services).",
      "",
      "<Steps />",
      "",
      "<TestOnly>",
      "[Hidden](https://example.com/hidden)",
      "</TestOnly>",
      "",
    ].join("\n"),
    "src/partials/_steps.mdx": "| A | B |\n| - | - |\n| 1 | [file.zip](https://example.com/file.zip) |\n",
  });
  expect(pageLinks(join(root, "src/content/docs/page.mdx"), root)).toEqual([
    { url: "https://example.com/console", text: "Console" },
    { url: "https://example.com/services", text: "Services" },
    { url: "https://example.com/file.zip", text: "file.zip" },
  ]);
});

test("collects the backtick spans of a NumberedItem title, which renders them as code", () => {
  const root = makeRepo({
    "src/content/docs/page.mdx": [
      'import { NumberedList, NumberedItem } from "@components/NumberedList";',
      "",
      "<NumberedList>",
      '<NumberedItem title="Click `Operations` > `Security`, then `Apply`">',
      "</NumberedItem>",
      "<NumberedItem title={`In ${C.CONSOLE}, select it`}>",
      "</NumberedItem>",
      '<Other title="Not `rendered as code`" />',
      "</NumberedList>",
      "",
    ].join("\n"),
  });
  const spans = codeSpans(join(root, "src/content/docs/page.mdx"), root);
  expect([...spans].sort()).toEqual(["Apply", "Operations", "Security"]);
});

test("fails when a partial that the page renders does not exist", () => {
  const root = makeRepo({
    "src/content/docs/page.mdx":
      'import Gone from "@partials/_gone.mdx";\n\n<Gone />\n',
  });
  expect(() =>
    codeSpans(join(root, "src/content/docs/page.mdx"), root),
  ).toThrow(
    "src/content/docs/page.mdx: <Gone /> imports src/partials/_gone.mdx, which does not exist",
  );
});

test("a label that the page shows in code font passes unchanged", () => {
  expect(checkLabel(new Set(["Settings"]), "p.mdx", "Settings")).toBe(
    "Settings",
  );
});

test("a label that the page does not show fails with the page and the label", () => {
  expect(() =>
    checkLabel(new Set(["Create keys"]), "p.mdx", "Create credentials"),
  ).toThrow(
    "p.mdx does not show `Create credentials` in code font, but the Console spec uses it as a label. Change the spec or the page, so that they name the control the same way.",
  );
});

test("the error names a span that differs only in case", () => {
  expect(() =>
    checkLabel(new Set(["Create Credentials"]), "p.mdx", "Create credentials"),
  ).toThrow("The page shows `Create Credentials`.");
});

test("a text that is not in code font fails, also when the prose has it", () => {
  const root = makeRepo({
    "src/content/docs/page.mdx": "Click Settings, then `Done`.\n",
  });
  const spans = codeSpans(join(root, "src/content/docs/page.mdx"), root);
  expect(() => checkLabel(spans, "page.mdx", "Settings")).toThrow(
    "does not show `Settings` in code font",
  );
});

// A spec asks for its labels at the top, as Playwright loads it. This file does the same.
const bound = bindPage("src/content/docs/page.mdx", repo());
const loadedLabel = bound.label("Create credentials");

test("bindPage gives the labels that a spec asks for as it loads", () => {
  expect(loadedLabel).toBe("Create credentials");
  expect(bound.rel).toBe("src/content/docs/page.mdx");
});

test("bindPage refuses a label that a test body asks for", () => {
  expect(() => bound.label("Done")).toThrow(
    'call label("Done") at the top of the spec, outside a test',
  );
});

test("bindPage fails for a page that does not exist", () => {
  expect(() => bindPage("src/content/docs/gone.mdx", repo())).toThrow(
    "the Console spec covers src/content/docs/gone.mdx, which does not exist",
  );
});

// A spec asks for the statements of the page at the top too.
const fenced = bindPage(
  "src/content/docs/page.mdx",
  makeRepo({
    "src/content/docs/page.mdx": [
      "Run:",
      "",
      "```sql",
      "SELECT calls,",
      "    query",
      "FROM pg_stat_statements;",
      "```",
      "",
    ].join("\n"),
  }),
);
const loadedFence = fenced.fence(
  "SELECT calls, query FROM pg_stat_statements;",
);

test("fence gives a statement of the page on one line, whatever its line breaks", () => {
  expect(loadedFence).toBe("SELECT calls, query FROM pg_stat_statements;");
});

// A statement that the page does not show fails as the spec loads. Catch it here, as it loads.
const missingFence = (() => {
  try {
    bindPage(
      "src/content/docs/page.mdx",
      makeRepo({ "src/content/docs/page.mdx": "```sql\nSELECT 2;\n```\n" }),
    ).fence("SELECT 1;");
    return "";
  } catch (error) {
    return (error as Error).message;
  }
})();

test("fence fails for a statement that no fence of the page has", () => {
  expect(missingFence).toBe(
    "src/content/docs/page.mdx has no code fence with `SELECT 1;`, but the Console spec runs it. Change the spec or the page, so that they show the same statement.",
  );
  expect(() =>
    fenced.fence("SELECT calls, query FROM pg_stat_statements;"),
  ).toThrow(
    'call fence("SELECT calls, query FROM pg_stat_statements;") at the top of the spec',
  );
});
