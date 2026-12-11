// Run a copy of run.mjs in a temporary directory with two test rules, so
// that this test does not depend on the real rules or the real content.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

let dir;

const RULE = (name, enabled) => `
export const name = "${name}";
export const enabled = ${enabled};
export const applies = (path) => path.startsWith("docs/");
export function check(text) {
  return text.split("\\n").flatMap((line, i) =>
    line.includes("BAD") ? [{ line: i + 1, message: "Found BAD, with a comma. Remove it." }] : []);
}
`;

before(() => {
  // On macOS the temporary directory is a symbolic link. The runner compares
  // paths with the current directory, which is a real path.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "lint-run-")));
  mkdirSync(join(dir, "rules"));
  mkdirSync(join(dir, "docs"));
  copyFileSync(new URL("./run.mjs", import.meta.url), join(dir, "run.mjs"));
  writeFileSync(join(dir, "rules", "no-bad.mjs"), RULE("no-bad", true));
  writeFileSync(join(dir, "rules", "off-bad.mjs"), RULE("off-bad", false));
  writeFileSync(
    join(dir, "rules", "no-bad.test.mjs"),
    "throw new Error('the runner must not load tests');",
  );
  writeFileSync(join(dir, "docs", "good.md"), "Fine.\n");
  writeFileSync(join(dir, "docs", "bad.md"), "Fine.\nBAD here.\n");
  writeFileSync(join(dir, "other.md"), "BAD, but no rule applies.\n");
});

after(() => rmSync(dir, { recursive: true, force: true }));

function run(args, env = {}) {
  const { GITHUB_ACTIONS, ...rest } = process.env;
  return spawnSync(process.execPath, ["run.mjs", ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...rest, ...env },
  });
}

test("exits 0 and prints nothing for clean files", () => {
  const result = run(["docs/good.md", "other.md", "docs/deleted.md"]);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.status, 0);
});

test("prints one line per finding and exits 1", () => {
  const result = run(["docs/good.md", join(dir, "docs", "bad.md")]);
  assert.equal(
    result.stdout,
    "docs/bad.md:2: [no-bad] Found BAD, with a comma. Remove it.\n",
  );
  assert.equal(result.status, 1);
});

test("adds a GitHub annotation in GitHub Actions", () => {
  const result = run(["docs/bad.md"], { GITHUB_ACTIONS: "true" });
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "docs/bad.md:2: [no-bad] Found BAD, with a comma. Remove it.",
    "::error file=docs/bad.md,line=2::[no-bad] Found BAD, with a comma. Remove it.",
  ]);
});

test("--all lints each file that git knows and a rule applies to", () => {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".gitignore"), "docs/ignored.md\n");
  writeFileSync(join(dir, "docs", "ignored.md"), "BAD\n");
  const result = run(["--all"]);
  assert.equal(
    result.stdout,
    "docs/bad.md:2: [no-bad] Found BAD, with a comma. Remove it.\n",
  );
  assert.equal(result.status, 1);
});

test("--rule runs only the named rules, also a rule that is off", () => {
  const result = run(["--rule", "off-bad", "docs/bad.md"]);
  assert.equal(
    result.stdout,
    "docs/bad.md:2: [off-bad] Found BAD, with a comma. Remove it.\n",
  );
  assert.equal(result.status, 1);
});

test("--rule with an unknown name exits 2", () => {
  const result = run(["--rule", "no-such-rule", "docs/bad.md"]);
  assert.match(result.stderr, /Unknown rule: no-such-rule/);
  assert.equal(result.status, 2);
});
