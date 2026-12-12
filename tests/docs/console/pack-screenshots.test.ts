import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const SCRIPT = fileURLToPath(new URL("./pack-screenshots.sh", import.meta.url));
const has7zz = spawnSync("7zz", ["i"]).status === 0;

// A test-results folder with two screenshots in folders of their own, and one file that stays.
function results(): { root: string; folder: string } {
  const root = mkdtempSync(join(tmpdir(), "docs-pack-"));
  const folder = join(root, "console");
  mkdirSync(join(folder, "a"), { recursive: true });
  mkdirSync(join(folder, "b", "c"), { recursive: true });
  writeFileSync(join(folder, "a", "test-failed-1.png"), "first screenshot");
  writeFileSync(
    join(folder, "b", "c", "test-failed-1.png"),
    "second screenshot",
  );
  writeFileSync(join(folder, "a", "error-context.md"), "not a screenshot");
  return { root, folder };
}

const pngs = (folder: string) =>
  spawnSync("find", [folder, "-name", "*.png"], { encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean);

function pack(folder: string, archive: string, env: NodeJS.ProcessEnv) {
  const { DOCS_TEST_ARTIFACT_PASSWORD: _, ...rest } = process.env;
  return spawnSync("bash", [SCRIPT, folder, archive], {
    encoding: "utf8",
    env: { ...rest, ...env },
  });
}

test("without the password, deletes the screenshots and packs nothing", () => {
  const { root, folder } = results();
  const archive = join(root, "screenshots.zip");
  const run = pack(folder, archive, { GITHUB_OUTPUT: join(root, "output") });
  expect(run.status).toBe(0);
  expect(run.stdout).toContain(
    "::notice::DOCS_TEST_ARTIFACT_PASSWORD is not set, so the job uploads no screenshots. 2 screenshots were deleted.",
  );
  expect(pngs(folder)).toEqual([]);
  expect(existsSync(archive)).toBe(false);
  expect(existsSync(join(root, "output"))).toBe(false);
  expect(existsSync(join(folder, "a", "error-context.md"))).toBe(true);
});

test("packs the screenshots with AES-256, deletes them, and never prints the password", () => {
  test.skip(!has7zz, "7zz is not installed: run CI=1 mise install 7zip");
  const { root, folder } = results();
  const archive = join(root, "screenshots.zip");
  const password = `throwaway-${randomBytes(8).toString("hex")}`;
  const output = join(root, "output");
  const run = pack(folder, archive, {
    DOCS_TEST_ARTIFACT_PASSWORD: password,
    GITHUB_OUTPUT: output,
  });
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain(
    "Packed 2 screenshots into screenshots.zip, with AES-256 encryption.",
  );
  expect(run.stdout + run.stderr).not.toContain(password);
  expect(readFileSync(output, "utf8")).toBe(`archive=${archive}\n`);
  // No plain screenshot is left, and the other files stay.
  expect(pngs(folder)).toEqual([]);
  expect(existsSync(join(folder, "a", "error-context.md"))).toBe(true);

  // The archive uses AES-256, and it does not open without the password.
  const list = spawnSync("7zz", ["l", "-slt", `-p${password}`, archive], {
    encoding: "utf8",
  });
  expect(list.stdout.match(/^Method = AES-256 /gm)).toHaveLength(2);
  for (const wrong of ["", "wrong-password"])
    expect(
      spawnSync("7zz", ["t", `-p${wrong}`, archive], { encoding: "utf8" })
        .status,
      `test with the password "${wrong}"`,
    ).not.toBe(0);
  // With the password, it gives the screenshots back, with their folders.
  const out = join(root, "out");
  expect(
    spawnSync("7zz", ["x", `-p${password}`, `-o${out}`, archive]).status,
  ).toBe(0);
  expect(readFileSync(join(out, "a", "test-failed-1.png"), "utf8")).toBe(
    "first screenshot",
  );
  expect(readFileSync(join(out, "b", "c", "test-failed-1.png"), "utf8")).toBe(
    "second screenshot",
  );
});

test("with no screenshot, packs nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "docs-pack-"));
  const folder = join(root, "console");
  mkdirSync(folder);
  const archive = join(root, "screenshots.zip");
  const run = pack(folder, archive, { DOCS_TEST_ARTIFACT_PASSWORD: "x" });
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("No screenshots of failed tests.");
  expect(existsSync(archive)).toBe(false);
});
