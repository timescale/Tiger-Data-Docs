import assert from "node:assert/strict";
import { test } from "node:test";
import { addCanonicalUrl, canonicalUrl } from "./markdown-canonical-url.ts";

const SITE = "https://www.tigerdata.com";

test("builds the URL of the HTML page from the path of its index.md", () => {
  assert.equal(canonicalUrl("learn/hypertables/index.md", SITE, "/docs"), `${SITE}/docs/learn/hypertables`);
  assert.equal(canonicalUrl("index.md", SITE, "/docs"), `${SITE}/docs`);
  assert.equal(canonicalUrl("learn/index.md", SITE, "/"), `${SITE}/learn`);
  assert.equal(canonicalUrl("index.md", SITE, "/"), SITE);
});

test("adds the url as the first field of the frontmatter", () => {
  const md = "---\ntitle: A\ndescription: B\n---\n\nText\n";
  assert.equal(addCanonicalUrl(md, `${SITE}/docs/a`), `---\nurl: ${SITE}/docs/a\ntitle: A\ndescription: B\n---\n\nText\n`);
});

test("leaves a file alone that has a url already, or no frontmatter", () => {
  const withUrl = "---\ntitle: A\nurl: https://example.com\n---\n\nText\n";
  assert.equal(addCanonicalUrl(withUrl, `${SITE}/docs/a`), withUrl);
  assert.equal(addCanonicalUrl("Text\n", `${SITE}/docs/a`), "Text\n");
  assert.equal(addCanonicalUrl("---\ntitle: A\n", `${SITE}/docs/a`), "---\ntitle: A\n");
});
