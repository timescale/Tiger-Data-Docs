import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import { checkLabel, codeSpans } from "./labels.ts";

const PAGE = [
  "---",
  "title: Page",
  "---",
  "",
  'import Steps from "../../partials/_steps.mdx";',
  'import Alias from "@partials/_alias.mdx";',
  'import Unused from "@partials/_unused.mdx";',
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
  expect(checkLabel(new Set(["Settings"]), "p.mdx", "Settings", "the spec")).toBe(
    "Settings",
  );
});

test("a label that the page does not show fails with the page and the label", () => {
  expect(() =>
    checkLabel(new Set(["Create keys"]), "p.mdx", "Create credentials", "the spec"),
  ).toThrow(
    "p.mdx does not show `Create credentials` in code font, but the spec uses it as a label. Change the spec or the page, so that they name the control the same way.",
  );
});

test("the error names a span that differs only in case", () => {
  expect(() =>
    checkLabel(new Set(["Create Credentials"]), "p.mdx", "Create credentials", "the spec"),
  ).toThrow("The page shows `Create Credentials`.");
});

test("a text that is not in code font fails, also when the prose has it", () => {
  const root = makeRepo({
    "src/content/docs/page.mdx": "Click Settings, then `Done`.\n",
  });
  const spans = codeSpans(join(root, "src/content/docs/page.mdx"), root);
  expect(() => checkLabel(spans, "page.mdx", "Settings", "the spec")).toThrow(
    "does not show `Settings` in code font",
  );
});
