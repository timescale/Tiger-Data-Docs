import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./internal-link-form.mjs";

const lines = (text) => check(text).map((finding) => finding.line);

test("applies to pages and partials", () => {
  assert.ok(applies("src/content/docs/build/x.mdx"));
  assert.ok(applies("src/partials/_x.mdx"));
  assert.ok(!applies("vercel.json"));
});

test("accepts root-absolute, relative, anchor and external links", () => {
  const text = [
    "---",
    "learnMore:",
    "  tutorials:",
    "    - label: A",
    "      href: /learn/a",
    "    - label: B",
    "      href: https://example.com/b/",
    "---",
    "[a](/get-started/quickstart/create-service) [b](/build/x#anchor) [c](/)",
    "[d](../pricing) [e](tiger-cloud-extensions/postgis) [f](#here)",
    "[g](https://example.com/docs/) [h](mailto:a@example.com) [i](/a?x=1)",
    "![img](../../assets/images/a.png)",
    '<a href="/learn/b">B</a> <Callout variant="callout" buttonHref="/c" />',
    "[ref]: /learn/c",
  ].join("\n");
  assert.deepEqual(check(text), []);
});

test("finds a link that ends in .mdx", () => {
  const findings = check("See [this](/build/page.mdx).\n");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 1);
  assert.match(findings[0].message, /ends in "\.mdx"/);
  assert.deepEqual(lines("[a](../page.mdx#part)\n[b](<./page.mdx>)"), [1, 2]);
});

test("finds a link that ends in a trailing slash", () => {
  const findings = check("Text.\n[this](/build/page/)\n");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 2);
  assert.match(findings[0].message, /ends in "\/"/);
  assert.deepEqual(lines("[a](/build/page/#part)\n[b](../)"), [1, 2]);
});

test("finds bad links in attributes, reference definitions and frontmatter", () => {
  const text = [
    "---",
    "learnMore:",
    "  cta:",
    "    label: Start",
    "    href: /get-started/",
    "---",
    '<a href="/learn/b/">B</a>',
    "<Callout variant=\"callout\" buttonHref='/c.mdx' />",
    '<LinkCard href={"/d/"} />',
    "[ref]: /learn/c/",
  ].join("\n");
  assert.deepEqual(lines(text), [5, 7, 8, 9, 10]);
});

test("ignores examples in fenced code and inline code", () => {
  const text = [
    "Do not write `[a](/build/page.mdx)` or `/build/page/`.",
    "",
    "```mdx",
    "[a](/build/page/)",
    '<a href="/learn/b.mdx">B</a>',
    "```",
  ].join("\n");
  assert.deepEqual(check(text), []);
});
