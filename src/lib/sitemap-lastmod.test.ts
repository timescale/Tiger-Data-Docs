import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  createSitemapSerializer,
  importedFiles,
  indexPages,
  lastChange,
  readCommitDates,
  routeFromUrl,
  sourceCandidates,
} from "./sitemap-lastmod.ts";

const SITE = "https://www.tigerdata.com";

test("maps a sitemap URL to its route, with and without a base path", () => {
  assert.equal(routeFromUrl(`${SITE}/docs/learn/hypertables`, SITE, "/docs"), "learn/hypertables");
  assert.equal(routeFromUrl(`${SITE}/docs/`, SITE, "/docs"), "");
  assert.equal(routeFromUrl(`${SITE}/docs`, SITE, "/docs"), "");
  assert.equal(routeFromUrl(`${SITE}/learn/hypertables`, SITE, "/"), "learn/hypertables");
  assert.equal(routeFromUrl(`${SITE}/`, SITE, "/"), "");
  assert.equal(routeFromUrl(`${SITE}/docs-other/x`, SITE, "/docs"), null);
  assert.equal(routeFromUrl("https://example.com/docs/x", SITE, "/docs"), null);
});

test("lists the files that can hold a page, including index pages and the root", () => {
  assert.deepEqual(sourceCandidates("learn/x"), [
    "src/content/docs/learn/x.mdx",
    "src/content/docs/learn/x.md",
    "src/content/docs/learn/x/index.mdx",
    "src/content/docs/learn/x/index.md",
  ]);
  assert.equal(sourceCandidates("")[0], "src/content/docs/index.mdx");
  assert.equal(sourceCandidates("")[2], "src/content/docs/index.mdx");
});

test("finds the partials and pages that a file imports", () => {
  const text = [
    'import * as C from "@constants";',
    'import Intro from "../../../partials/_intro.mdx";',
    "import {",
    "  A,",
    '} from "@partials/_other.mdx";',
    'import img from "../../assets/a.png";',
    'import { Tabs } from "@astrojs/starlight/components";',
  ].join("\n");
  assert.deepEqual(importedFiles("src/content/docs/learn/page.mdx", text), [
    "src/partials/_intro.mdx",
    "src/partials/_other.mdx",
  ]);
});

test("takes the newest date among a page and its partials, and matches a route in any case", () => {
  const files: Record<string, string> = {
    "src/content/docs/deploy/tiger-cloud-AWS/page.mdx": 'import P from "@partials/_a.mdx";',
    "src/partials/_a.mdx": 'import Q from "./_b.mdx";',
    "src/partials/_b.mdx": "text",
  };
  const dates = new Map([
    ["src/content/docs/deploy/tiger-cloud-AWS/page.mdx", 1000],
    ["src/partials/_a.mdx", 2000],
    ["src/partials/_b.mdx", 3000],
  ]);
  const read = (file: string) => files[file] ?? null;
  const date = lastChange("deploy/tiger-cloud-aws/page", dates, indexPages(dates), read);
  assert.equal(date?.getTime(), 3000);
});

test("gives no date to a page that git does not know, or that has no source", () => {
  const dates = new Map([["src/partials/_a.mdx", 2000]]);
  const files: Record<string, string> = { "src/content/docs/new.mdx": 'import P from "@partials/_a.mdx";' };
  const read = (file: string) => files[file] ?? null;
  assert.equal(lastChange("new", dates, indexPages(dates), read), null);
  assert.equal(lastChange("missing", dates, indexPages(dates), read), null);
});

test("dates the REST reference pages by the files that Stainless builds them from", () => {
  const dates = new Map([
    ["stainless/openapi.yml", 5000],
    ["stainless/stainless.yml", 4000],
  ]);
  const date = lastChange("reference/tiger-cloud-rest/vpcs", dates, new Map(), () => null);
  assert.equal(date?.getTime(), 5000);
});

function git(root: string, args: string[], date?: string) {
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
  });
}

function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "sitemap-lastmod-"));
  git(root, ["init", "-q", "-b", "main"]);
  const commit = (file: string, text: string, date: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
    git(root, ["add", file]);
    git(root, ["commit", "-q", "-m", file], date);
  };
  commit("src/content/docs/a.mdx", "---\ntitle: A\n---\n", "2026-01-01T00:00:00Z");
  commit("src/content/docs/b.mdx", "---\ntitle: B\n---\n", "2026-02-01T00:00:00Z");
  commit("src/content/docs/a.mdx", "---\ntitle: A2\n---\n", "2026-03-01T00:00:00Z");
  writeFileSync(join(root, "src/content/docs/c.mdx"), "---\ntitle: C\n---\n");
  return root;
}

test("sets lastmod from the newest commit of the file, and none for a file that is not committed", () => {
  const root = makeRepo();
  try {
    const dates = readCommitDates(root);
    assert.equal(dates?.get("src/content/docs/a.mdx"), Date.parse("2026-03-01T00:00:00Z"));
    assert.equal(dates?.get("src/content/docs/b.mdx"), Date.parse("2026-02-01T00:00:00Z"));
    const serialize = createSitemapSerializer({ site: SITE, base: "/docs", root });
    assert.equal(serialize({ url: `${SITE}/docs/a` } as never).lastmod, "2026-03-01T00:00:00.000Z");
    assert.equal(serialize({ url: `${SITE}/docs/b` } as never).lastmod, "2026-02-01T00:00:00.000Z");
    assert.equal(serialize({ url: `${SITE}/docs/c` } as never).lastmod, undefined);
    assert.equal(serialize({ url: `${SITE}/docs/nope` } as never).lastmod, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sets no lastmod in a shallow clone, where every date would be wrong", () => {
  const root = makeRepo();
  const clone = mkdtempSync(join(tmpdir(), "sitemap-lastmod-clone-"));
  try {
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${root}`, clone]);
    assert.equal(readCommitDates(clone), null);
    const serialize = createSitemapSerializer({ site: SITE, base: "/docs", root: clone });
    assert.equal(serialize({ url: `${SITE}/docs/b` } as never).lastmod, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(clone, { recursive: true, force: true });
  }
});
