import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./mst-products.mjs";

const PAGE = "src/content/docs/build/x.mdx";
const MST_PAGE = "src/content/docs/deploy/mst/x.mdx";

test("applies to content pages, also under deploy/mst", () => {
  assert.ok(applies("src/content/docs/build/x.mdx"));
  assert.ok(applies("src/content/docs/deploy/mst-guide.mdx"));
  assert.ok(applies("src/content/docs/deploy/mst/index.mdx"));
  assert.ok(applies("src/content/docs/deploy/mst/sub/page.mdx"));
  assert.ok(!applies("src/partials/_x.mdx"));
});

test("accepts cloud and self_hosted, and a page with no products", () => {
  assert.deepEqual(
    check("---\ntitle: A\nproducts: [cloud, self_hosted]\n---\nmst\n", PAGE),
    [],
  );
  assert.deepEqual(check("---\ntitle: A\n---\n", PAGE), []);
  assert.deepEqual(check("No frontmatter. products: [mst]\n", PAGE), []);
});

test("finds mst in a flow list", () => {
  const findings = check("---\ntitle: A\nproducts: [cloud, mst]\n---\n", PAGE);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 3);
  assert.match(findings[0].message, /only for pages under .*deploy\/mst/);
});

test("finds mst in a block list and in quotes", () => {
  const block = check(
    "---\ntitle: A\nproducts:\n  - cloud\n  - mst\n---\n",
    PAGE,
  );
  assert.deepEqual(
    block.map((finding) => finding.line),
    [5],
  );
  const quoted = check('---\nproducts: ["mst"] # a comment\n---\n', PAGE);
  assert.deepEqual(
    quoted.map((finding) => finding.line),
    [2],
  );
});

test("accepts mst on a page under deploy/mst", () => {
  assert.deepEqual(
    check("---\ntitle: A\nproducts: [mst]\n---\n", MST_PAGE),
    [],
  );
  assert.deepEqual(
    check("---\nproducts:\n  - cloud\n  - mst\n---\n", MST_PAGE),
    [],
  );
  assert.deepEqual(
    check(
      '---\nproducts: ["mst"]\n---\n',
      "src/content/docs/deploy/mst/a/b.mdx",
    ),
    [],
  );
});

test("finds a page under deploy/mst without mst", () => {
  const other = check("---\ntitle: A\nproducts: [cloud]\n---\n", MST_PAGE);
  assert.equal(other.length, 1);
  assert.equal(other[0].line, 3);
  assert.match(other[0].message, /must have the product "mst"/);
  assert.match(other[0].message, /Add mst to products/);
  const block = check("---\ntitle: A\nproducts:\n  - cloud\n---\n", MST_PAGE);
  assert.deepEqual(
    block.map((finding) => finding.line),
    [3],
  );
  const missing = check("---\ntitle: A\n---\n", MST_PAGE);
  assert.deepEqual(
    missing.map((finding) => finding.line),
    [1],
  );
  assert.equal(check("No frontmatter.\n", MST_PAGE).length, 1);
});
