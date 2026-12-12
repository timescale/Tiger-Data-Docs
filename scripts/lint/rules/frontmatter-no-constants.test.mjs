import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./frontmatter-no-constants.mjs";

test("applies to pages", () => {
  assert.ok(applies("src/content/docs/build/x.mdx"));
  assert.ok(!applies("src/partials/_x.mdx"));
});

test("accepts names written out, and constants in the body", () => {
  const text =
    "---\ntitle: Connect to Tiger Cloud\ndescription: Use the C.UTF-8 locale in PostgreSQL\n---\n\n{C.CLOUD_LONG} text\n";
  assert.deepEqual(check(text), []);
});

test("finds a constant in the frontmatter", () => {
  const findings = check("---\ntitle: Connect to {C.CLOUD_LONG}\n---\n");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 2);
  assert.match(findings[0].message, /C\.CLOUD_LONG/);
});

test("finds a constant in nested frontmatter and in quotes", () => {
  const text =
    '---\ntitle: A\nlearnMore:\n  tutorials:\n    - label: "Use { C.PG }"\n      href: /a\n---\n';
  assert.deepEqual(
    check(text).map((finding) => finding.line),
    [5],
  );
});
