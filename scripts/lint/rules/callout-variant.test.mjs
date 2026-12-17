import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./callout-variant.mjs";

const lines = (text) => check(text).map((finding) => finding.line);

test("applies to pages and partials", () => {
  assert.ok(applies("src/content/docs/build/x.mdx"));
  assert.ok(applies("src/partials/_x.mdx"));
  assert.ok(!applies("README-component.md"));
});

test("accepts each supported variant and a Callout with no variant", () => {
  const text = [
    '<Callout variant="tip">A</Callout>',
    "<Callout variant='note'>B</Callout>",
    '<Callout variant={"important"}>C</Callout>',
    '<Callout\n  title={`${C.CLI_SHORT} commands`}\n  variant="warning"\n>D</Callout>',
    '<Callout variant="callout" buttonLabel="Go" buttonHref="/a" />',
    "<Callout>E</Callout>",
  ].join("\n");
  assert.deepEqual(check(text), []);
});

test("finds a variant that does not exist", () => {
  const findings = check('Text\n\n<Callout variant="info">A</Callout>\n');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 3);
  assert.match(findings[0].message, /"info" does not exist/);
});

test("finds the line of a variant in a tag on more than one line", () => {
  assert.deepEqual(
    lines('<Callout\n  title="T"\n  variant="danger"\n>A</Callout>'),
    [3],
  );
});

test("finds single quotes, a string expression and a self-closing tag", () => {
  const text =
    "<Callout variant='success'>A</Callout>\n<Callout variant={'caution'}>B</Callout>\n<Callout variant=\"Tip\" />";
  assert.deepEqual(lines(text), [1, 2, 3]);
});

test("finds a bad variant after an attribute with nested braces", () => {
  assert.deepEqual(
    lines('<Callout title={`${C.PG} logs`} variant="info">A</Callout>'),
    [1],
  );
});

test("ignores examples in fenced code and inline code", () => {
  const text = [
    'Do not write `<Callout variant="info">`.',
    "",
    "```mdx",
    '<Callout variant="info">A</Callout>',
    "```",
    "",
    "  ```mdx",
    '  <Callout variant="danger">B</Callout>',
    "  ```",
  ].join("\n");
  assert.deepEqual(check(text), []);
});
