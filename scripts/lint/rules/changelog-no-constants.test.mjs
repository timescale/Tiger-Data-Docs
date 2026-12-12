import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./changelog-no-constants.mjs";

const lines = (text) => check(text).map((finding) => finding.line);

test("applies to the changelog only", () => {
  assert.ok(applies("src/content/docs/get-started/news/new.mdx"));
  assert.ok(!applies("src/content/docs/get-started/news/release-notes.mdx"));
  assert.ok(!applies("src/content/docs/get-started/quickstart.mdx"));
});

test("accepts literal product names", () => {
  assert.deepEqual(
    check(
      "---\ntitle: Changelog\n---\n\nTiger Cloud now supports PostgreSQL 18 and the C.UTF-8 locale.\n",
    ),
    [],
  );
});

test("finds a constant in prose", () => {
  const findings = check(
    "---\ntitle: Changelog\n---\n\n{C.CLOUD_LONG} now supports it.\n",
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 5);
  assert.match(findings[0].message, /C\.CLOUD_LONG/);
});

test("finds a constant in an attribute and in a template literal", () => {
  const text =
    "<ChangelogEntry title={C.LAKE}>\n<Card description={`Faster ${C.TIMESCALE_DB} jobs`} />\n";
  assert.deepEqual(lines(text), [1, 2]);
});

test("ignores constants in fenced code and inline code", () => {
  const text = "Pages use `{C.CLOUD_LONG}`.\n\n```mdx\n{C.CLOUD_LONG}\n```\n";
  assert.deepEqual(check(text), []);
});
