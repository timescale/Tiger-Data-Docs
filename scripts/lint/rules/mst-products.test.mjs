import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./mst-products.mjs";

test("applies to pages outside deploy/mst", () => {
  assert.ok(applies("src/content/docs/build/x.mdx"));
  assert.ok(applies("src/content/docs/deploy/mst-guide.mdx"));
  assert.ok(!applies("src/content/docs/deploy/mst/index.mdx"));
  assert.ok(!applies("src/content/docs/deploy/mst/sub/page.mdx"));
  assert.ok(!applies("src/partials/_x.mdx"));
});

test("accepts cloud and self_hosted, and a page with no products", () => {
  assert.deepEqual(
    check("---\ntitle: A\nproducts: [cloud, self_hosted]\n---\nmst\n"),
    [],
  );
  assert.deepEqual(check("---\ntitle: A\n---\n"), []);
  assert.deepEqual(check("No frontmatter. products: [mst]\n"), []);
});

test("finds mst in a flow list", () => {
  const findings = check("---\ntitle: A\nproducts: [cloud, mst]\n---\n");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 3);
  assert.match(findings[0].message, /deploy\/mst/);
});

test("finds mst in a block list and in quotes", () => {
  const block = check("---\ntitle: A\nproducts:\n  - cloud\n  - mst\n---\n");
  assert.deepEqual(
    block.map((finding) => finding.line),
    [5],
  );
  const quoted = check('---\nproducts: ["mst"] # a comment\n---\n');
  assert.deepEqual(
    quoted.map((finding) => finding.line),
    [2],
  );
});
