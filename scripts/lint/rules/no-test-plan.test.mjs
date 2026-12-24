import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./no-test-plan.mjs";

const lines = (text) => check(text).map((finding) => finding.line);

test("applies to pages and partials", () => {
  assert.ok(applies("src/content/docs/build/x.mdx"));
  assert.ok(applies("src/partials/_x.mdx"));
  assert.ok(!applies("README-component.md"));
  assert.ok(!applies("tests/docs/README.md"));
});

test("accepts a page with <TestOnly> and no <TestPlan>", () => {
  const text = [
    "---",
    "title: T",
    "test: {}",
    "---",
    'import TestOnly from "@components/TestOnly.astro";',
    "",
    "<TestOnly>",
    "```sql expect=rows",
    "SELECT 1",
    "```",
    "</TestOnly>",
  ].join("\n");
  assert.deepEqual(check(text), []);
});

test("finds a <TestPlan> block once, on the line of its opening tag", () => {
  const text = [
    'import TestPlan from "@components/TestPlan.astro";',
    "",
    "Text.",
    "",
    "<TestPlan>",
    "1. click `Settings`",
    "</TestPlan>",
  ].join("\n");
  const findings = check(text);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 5);
  assert.match(findings[0].message, /write-doc-test/);
  assert.match(findings[0].message, /tests\/docs\/README\.md/);
});

test("finds a self-closing tag and a tag with attributes", () => {
  assert.deepEqual(
    lines('<TestPlan />\n\n<TestPlan target="cloud">\n</TestPlan>'),
    [1, 3],
  );
});

test("ignores another component whose name starts with TestPlan", () => {
  assert.deepEqual(check("<TestPlanner />"), []);
});

test("ignores examples in fenced code and inline code", () => {
  const text = [
    "Do not write `<TestPlan>`.",
    "",
    "```mdx",
    "<TestPlan>",
    "```",
  ].join("\n");
  assert.deepEqual(check(text), []);
});
