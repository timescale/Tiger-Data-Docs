import assert from "node:assert/strict";
import { test } from "node:test";
import { frontmatter, isContent, lineCounter, maskCode } from "./markdown.mjs";

test("frontmatter returns the YAML and its offsets", () => {
  const text = "---\ntitle: A\n---\n\nBody\n";
  const fm = frontmatter(text);
  assert.equal(fm.yaml, "title: A");
  assert.equal(text.slice(fm.start, fm.start + fm.yaml.length), "title: A");
  assert.equal(text.slice(fm.end), "\nBody\n");
  assert.equal(frontmatter("Body\n---\ntitle: A\n---\n"), null);
});

test("maskCode keeps the length and the line breaks", () => {
  const text =
    "---\ntitle: A\n---\n\nText `code` text.\n\n```sql\nSELECT 1;\n```\n";
  const masked = maskCode(text);
  assert.equal(masked.length, text.length);
  assert.deepEqual(masked.match(/\n/g), text.match(/\n/g));
});

test("maskCode removes the frontmatter, fenced code and inline code", () => {
  const masked = maskCode(
    [
      "---",
      "title: FRONT",
      "---",
      "Keep `INLINE` and ``DOUBLE ` TICK`` here.",
      "```mdx",
      "FENCED",
      "```",
      "  ~~~",
      "  TILDE",
      "  ~~~",
      "    ````md",
      "    ```",
      "    NESTED",
      "    ```",
      "    ````",
      "Keep this.",
    ].join("\n"),
  );
  for (const hidden of [
    "FRONT",
    "INLINE",
    "DOUBLE",
    "TICK",
    "FENCED",
    "TILDE",
    "NESTED",
  ]) {
    assert.ok(!masked.includes(hidden), hidden);
  }
  assert.match(masked, /Keep {10}and {19}here\./);
  assert.match(masked, /Keep this\./);
});

test("maskCode keeps a template literal in a JSX expression", () => {
  const text = "<Card title={`${C.PG} logs`} /> and `code` after it.";
  const masked = maskCode(text);
  assert.ok(masked.includes("{`${C.PG} logs`}"));
  assert.ok(masked.includes("and"));
  assert.ok(masked.includes("after it."));
  assert.ok(!masked.includes("code"));
});

test("maskCode does not let inline code cross a blank line", () => {
  const masked = maskCode("An odd ` tick.\n\nNext `code` and TEXT.");
  assert.ok(masked.includes("TEXT"));
  assert.ok(!masked.includes("code"));
});

test("lineCounter maps an offset to its line", () => {
  const lineOf = lineCounter("a\nbc\n\nd");
  assert.deepEqual([0, 1, 2, 4, 5, 6].map(lineOf), [1, 1, 2, 2, 3, 4]);
});

test("isContent matches pages and partials only", () => {
  assert.ok(isContent("src/content/docs/learn/index.mdx"));
  assert.ok(isContent("src/partials/_x.mdx"));
  assert.ok(isContent("src/partials/troubleshooting/_x.md"));
  assert.ok(!isContent("README-component.md"));
  assert.ok(!isContent("src/components/Callout.astro"));
});
