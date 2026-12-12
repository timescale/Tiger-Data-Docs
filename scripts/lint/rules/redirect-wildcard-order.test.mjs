import assert from "node:assert/strict";
import { test } from "node:test";
import { applies, check } from "./redirect-wildcard-order.mjs";

// Make vercel.json text with one redirect on each line, after a rewrite
// that also has a "source", so that the line numbers are easy to read:
// the first redirect is on line 4.
function config(redirects) {
  const entries = redirects.map((entry) =>
    JSON.stringify(
      typeof entry === "string"
        ? { source: entry, destination: "/docs", permanent: true }
        : entry,
    ),
  );
  return `{\n  "rewrites": [{ "source": "/docs/a/:path*", "destination": "/x" }],\n  "redirects": [\n    ${entries.join(",\n    ")}\n  ]\n}\n`;
}

const findings = (redirects) =>
  check(config(redirects)).map(({ line, message }) => ({ line, message }));
const lines = (redirects) => findings(redirects).map((finding) => finding.line);

test("applies to vercel.json only", () => {
  assert.ok(applies("vercel.json"));
  assert.ok(!applies("public/vercel.json"));
});

test("accepts each specific entry before its wildcard", () => {
  assert.deepEqual(
    findings([
      "/docs/mst/latest/installation-mst",
      "/docs/mst/latest/:path*",
      "/docs/self-hosted/latest/install/installation-kubernetes",
      "/docs/self-hosted/latest/install/:path*",
      "/docs/self-hosted/latest/distributed-hypertables/query",
      "/docs/self-hosted/latest/:path*",
      "/docs/api/latest/hypertable/:slug",
      "/docs/api/latest/:slug",
    ]),
    [],
  );
});

test("finds a specific entry after its own wildcard", () => {
  const result = findings([
    "/docs/other",
    "/docs/mst/latest/:path*",
    "/docs/mst/latest/installation-mst",
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].line, 6);
  assert.match(
    result[0].message,
    /"\/docs\/mst\/latest\/installation-mst" never runs/,
  );
  assert.match(result[0].message, /"\/docs\/mst\/latest\/:path\*" on line 5/);
});

test("finds the AGENTS.md cases: a whole family sorted alphabetically", () => {
  // ":" sorts before letters, so an alphabetical sort puts the wildcard first.
  assert.deepEqual(
    lines([
      "/docs/self-hosted/latest/:path*",
      "/docs/self-hosted/latest/distributed-hypertables/query",
      "/docs/self-hosted/latest/install/:path*",
      "/docs/self-hosted/latest/install/installation-kubernetes",
    ]),
    [5, 6, 7],
  );
});

test("finds the base path of a :path* wildcard, which matches zero segments", () => {
  assert.deepEqual(lines(["/docs/mst/latest/:path*", "/docs/mst/latest"]), [5]);
});

test("finds a :slug wildcard after a :slug wildcard on the same path", () => {
  assert.deepEqual(
    lines([
      "/docs/api/latest/:slug",
      "/docs/api/latest/:name",
      "/docs/api/latest/hypertable",
    ]),
    [5, 6],
  );
});

test("accepts an entry that the earlier wildcard matches only in part", () => {
  assert.deepEqual(
    lines([
      "/docs/api/latest/:slug",
      "/docs/api/latest/hypertable/create_hypertable",
      "/docs/api/latest/:path*",
      "/docs/api/:version/hypertable",
    ]),
    [],
  );
});

test("accepts an entry after a wildcard that has a condition", () => {
  const conditional = {
    source: "/docs/mst/:path*",
    has: [{ type: "query", key: "x" }],
    destination: "/docs",
    permanent: true,
  };
  assert.deepEqual(lines([conditional, "/docs/mst/latest"]), []);
});

test("reads custom patterns, unnamed groups and the ? and + modifiers", () => {
  assert.deepEqual(
    lines(["/docs/v/:id(\\d+)", "/docs/v/123", "/docs/v/latest"]),
    [5],
  );
  assert.deepEqual(lines(["/docs/blog/(.*)", "/docs/blog/post"]), [5]);
  assert.deepEqual(
    lines(["/docs/a/:x?", "/docs/a", "/docs/a/b", "/docs/a/b/c"]),
    [5, 6],
  );
  assert.deepEqual(
    lines(["/docs/b/:x+", "/docs/b", "/docs/b/c/d", "/docs/b/:y*"]),
    [6],
  );
});

test("counts only an entry with a parameter as the earlier entry", () => {
  assert.deepEqual(lines(["/docs/a/b", "/docs/a/b"]), []);
});
