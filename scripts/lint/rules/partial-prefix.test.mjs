import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./partial-prefix.mjs";

test("applies to each file under src/partials", () => {
  assert.ok(applies("src/partials/_x.mdx"));
  assert.ok(applies("src/partials/troubleshooting/_x.mdx"));
  assert.ok(applies("src/partials/notes.txt"));
  assert.ok(!applies("src/content/docs/_x.mdx"));
});

test("accepts _name.mdx at any depth", () => {
  assert.deepEqual(check("", "src/partials/_connection-pooling.mdx"), []);
  assert.deepEqual(
    check("", "src/partials/troubleshooting/_dump-metadata.mdx"),
    [],
  );
});

test("finds a partial without the underscore prefix", () => {
  const findings = check("", "src/partials/connection-pooling.mdx");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 1);
  assert.match(findings[0].message, /"connection-pooling\.mdx"/);
  assert.equal(check("", "src/partials/troubleshooting/dump.mdx").length, 1);
});

test("finds a partial with another extension", () => {
  assert.equal(check("", "src/partials/_x.md").length, 1);
  assert.equal(check("", "src/partials/_x.mdx.bak").length, 1);
  assert.equal(check("", "src/partials/_.mdx").length, 1);
});
