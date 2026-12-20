import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import {
  cloudSkipReason,
  findTestPages,
  readTestBlock,
  resolveImport,
  withTestId,
} from "./resolve.ts";

test("finds only the pages with test in the frontmatter, in path order", () => {
  const root = makeRepo({
    "src/content/docs/b/page.mdx":
      "---\ntitle: B\ntest:\n  vars: { NAME: b_table }\n---\n\nText.\n",
    "src/content/docs/a/page.mdx": "---\ntitle: A\ntest: {}\n---\n\nText.\n",
    "src/content/docs/a/other.mdx":
      "---\ntitle: Other\n---\n\ntest: this line is not frontmatter\n",
  });
  const pages = findTestPages(root);
  expect(pages.map((p) => p.rel)).toEqual([
    "src/content/docs/a/page.mdx",
    "src/content/docs/b/page.mdx",
  ]);
  expect(pages[0].vars).toEqual({});
  expect(pages[1].vars).toEqual({ NAME: "b_table" });
  expect(pages.flatMap((p) => p.problems)).toEqual([]);
});

test("reports an unknown key, a bad name and a value that is not a string", () => {
  const { vars, problems } = readTestBlock(
    { vars: { GOOD: "x", bad_name: "y", COUNT: 5 }, typo: true },
    "p.mdx",
  );
  expect(vars).toEqual({ GOOD: "x" });
  expect(problems.map((p) => p.message)).toEqual([
    'test.vars name "bad_name" is not upper snake case',
    "test.vars.COUNT must be a string; put quotes around it",
    'frontmatter `test` has an unknown key "typo"',
  ]);
});

test("the cloud target runs a cloud page, and skips an opted-out page or a page that is not for cloud", () => {
  const root = makeRepo({
    "src/content/docs/both.mdx":
      "---\ntitle: Both\nproducts: [cloud, self_hosted]\ntest: {}\n---\n",
    "src/content/docs/out.mdx":
      '---\ntitle: Out\nproducts: [cloud]\ntest:\n  skipCloud: "the error"\n---\n',
    "src/content/docs/self.mdx":
      "---\ntitle: Self\nproducts:\n  - self_hosted\ntest: {}\n---\n",
  });
  const [both, out, self] = findTestPages(root);
  expect(cloudSkipReason(both)).toBeUndefined();
  expect(cloudSkipReason(out)).toBe("the error");
  expect(cloudSkipReason(self)).toBe(
    "the page is not for Tiger Cloud: its products do not include cloud",
  );
  expect([both, out, self].flatMap((p) => p.problems)).toEqual([]);
});

test("skipCloud needs a reason", () => {
  for (const value of ["", "  ", true, null]) {
    expect(
      readTestBlock({ skipCloud: value }, "p.mdx").problems.map(
        (p) => p.message,
      ),
    ).toEqual(["frontmatter `test.skipCloud` must be the reason, as text"]);
  }
});

test("backgroundJobs lets the job scheduler run, and takes only true", () => {
  expect(readTestBlock({}, "p.mdx").backgroundJobs).toBeUndefined();
  expect(readTestBlock({ backgroundJobs: true }, "p.mdx")).toEqual({
    vars: {},
    backgroundJobs: true,
    problems: [],
  });
  for (const value of [false, "true", 1, null]) {
    expect(
      readTestBlock({ backgroundJobs: value }, "p.mdx").problems.map((p) => p.message),
    ).toEqual([
      "frontmatter `test.backgroundJobs` must be `true`; without it, the job scheduler is stopped",
    ]);
  }
});

test("<TEST_ID> in a value of test.vars becomes the name of the page and the run", () => {
  expect(
    withTestId({ ROLE_NAME: "<TEST_ID>_reader", PASSWORD: "secret" }, "docs_0123abcd_89abcdef"),
  ).toEqual({
    ROLE_NAME: "docs_0123abcd_89abcdef_reader",
    PASSWORD: "secret",
    TEST_ID: "docs_0123abcd_89abcdef",
  });
  expect(
    readTestBlock({ vars: { TEST_ID: "x" } }, "p.mdx").problems.map((p) => p.message),
  ).toEqual([
    'test.vars.TEST_ID is set by the test; use it in a value, for example ROLE_NAME: "<TEST_ID>_reader"',
  ]);
});

test("reports a test block that is not an object", () => {
  expect(readTestBlock(null, "p.mdx").problems.map((p) => p.message)).toEqual([
    "frontmatter `test` must be an object, for example `test: {}`",
  ]);
});

test("resolves relative imports and the @partials alias, and ignores other files", () => {
  const root = "/repo";
  const page = "/repo/src/content/docs/learn/page.mdx";
  expect(resolveImport("../../../partials/_a.mdx", page, root)).toBe(
    join(root, "src/partials/_a.mdx"),
  );
  expect(resolveImport("@partials/_b.mdx", page, root)).toBe(
    join(root, "src/partials/_b.mdx"),
  );
  expect(resolveImport("@components/TestOnly.astro", page, root)).toBeNull();
  expect(resolveImport("@constants", page, root)).toBeNull();
});
