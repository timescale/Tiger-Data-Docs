import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { cannotBoot, enabledMachines, MACHINES, skipReason } from "./machines.ts";

const DOCKERFILES = fileURLToPath(new URL("../machines", import.meta.url));

const HOSTS = Object.keys(MACHINES).filter((name) => MACHINES[name].kind === "host");

test("only the timescaledb machine runs by default", () => {
  expect(enabledMachines({})).toEqual(new Set(["timescaledb"]));
});

test("all names every machine except the host machines, which change this computer", () => {
  expect(HOSTS).toEqual(["macos-homebrew", "macos-macports", "windows"]);
  const all = enabledMachines({ DOCS_TEST_MACHINES: "all" });
  expect(all).toEqual(
    new Set(Object.keys(MACHINES).filter((name) => !HOSTS.includes(name))),
  );
  for (const host of HOSTS) expect(all.has(host)).toBe(false);
});

test("a host machine runs when the list gives its name", () => {
  expect(enabledMachines({ DOCS_TEST_MACHINES: "ubuntu, macos-homebrew" })).toEqual(
    new Set(["ubuntu", "macos-homebrew"]),
  );
  expect(enabledMachines({ DOCS_TEST_MACHINES: "macos-macports" })).toEqual(
    new Set(["macos-macports"]),
  );
  expect(enabledMachines({ DOCS_TEST_MACHINES: "windows" })).toEqual(new Set(["windows"]));
});

test("a host machine does not boot on another operating system", () => {
  for (const host of ["macos-homebrew", "macos-macports"]) {
    expect(cannotBoot(host, "darwin")).toBeUndefined();
    expect(cannotBoot(host, "linux")).toBe(
      `the ${host} machine is this computer, and it must run darwin, not linux`,
    );
  }
  expect(cannotBoot("windows", "win32")).toBeUndefined();
  expect(cannotBoot("windows", "darwin")).toBe(
    "the windows machine is this computer, and it must run win32, not darwin",
  );
});

test("the windows machine skips with a reason unless the list names it on Windows", () => {
  expect(skipReason("windows", { DOCS_TEST_MACHINES: "all" }, "win32")).toBe(
    "the windows machine changes this computer, so it runs only when DOCS_TEST_MACHINES gives its name (all does not include it)",
  );
  expect(skipReason("windows", { DOCS_TEST_MACHINES: "windows" }, "linux")).toBe(
    "the windows machine is this computer, and it must run win32, not linux",
  );
  expect(skipReason("windows", { DOCS_TEST_MACHINES: "windows" }, "win32")).toBeUndefined();
  expect(skipReason("ubuntu", {}, "linux")).toBe(
    "the ubuntu machine runs only when DOCS_TEST_MACHINES names it",
  );
});

// The runners pull Docker Hub images through their registry cache. An image of another registry
// does not use the cache, and that registry can refuse a pull.
// The images that the FROM lines of a Dockerfile name. A word that starts with "--" is a flag of
// FROM, for example --platform=linux/amd64.
function fromImages(dockerfile: string): string[] {
  return dockerfile
    .split("\n")
    .filter((line) => /^FROM\s/i.test(line))
    .map((line) => line.split(/\s+/).slice(1).find((word) => !word.startsWith("--")) ?? "");
}

// A registry host has a dot or a port in the part before the first slash. docker.io is the host
// of Docker Hub.
function isDockerHub(image: string): boolean {
  const name = image.replace(/^docker\.io\//, "");
  const first = name.includes("/") ? name.split("/")[0] : "";
  return name !== "" && !/[.:]/.test(first) && first !== "localhost";
}

test("each machine image starts from a Docker Hub image", () => {
  const withFlag = "# a comment\nFROM --platform=linux/amd64 quay.io/x/y AS base\nRUN true";
  expect(fromImages(withFlag)).toEqual(["quay.io/x/y"]);
  expect(isDockerHub("quay.io/x/y")).toBe(false);
  expect(isDockerHub("localhost:5000/x")).toBe(false);
  expect(isDockerHub("docker.io/library/debian:13")).toBe(true);
  expect(isDockerHub("rockylinux/rockylinux:9")).toBe(true);
  const files = readdirSync(DOCKERFILES).filter((name) => name.endsWith(".Dockerfile"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const from = fromImages(readFileSync(join(DOCKERFILES, file), "utf8"));
    expect(from.length, `${file} has a FROM line`).toBeGreaterThan(0);
    for (const image of from) expect(isDockerHub(image), `${file}: ${image}`).toBe(true);
  }
});
