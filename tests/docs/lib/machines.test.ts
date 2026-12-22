import { expect, test } from "@playwright/test";
import { cannotBoot, enabledMachines, MACHINES, skipReason } from "./machines.ts";

const HOSTS = Object.keys(MACHINES).filter((name) => MACHINES[name].kind === "host");

test("only the timescaledb machine runs by default", () => {
  expect(enabledMachines({})).toEqual(new Set(["timescaledb"]));
});

test("all names every machine except the host machines, which change this computer", () => {
  expect(HOSTS).toEqual(["macos-homebrew", "macos-macports"]);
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
});

test("a host machine does not boot on another operating system", () => {
  for (const host of ["macos-homebrew", "macos-macports"]) {
    expect(cannotBoot(host, "darwin")).toBeUndefined();
    expect(cannotBoot(host, "linux")).toBe(
      `the ${host} machine is this computer, and it must run darwin, not linux`,
    );
  }
});

test("a macOS machine skips with a reason unless the list names it on macOS", () => {
  expect(skipReason("macos-homebrew", { DOCS_TEST_MACHINES: "all" }, "darwin")).toBe(
    "the macos-homebrew machine changes this computer, so it runs only when DOCS_TEST_MACHINES gives its name (all does not include it)",
  );
  expect(skipReason("macos-homebrew", { DOCS_TEST_MACHINES: "macos-homebrew" }, "linux")).toBe(
    "the macos-homebrew machine is this computer, and it must run darwin, not linux",
  );
  expect(skipReason("macos-homebrew", { DOCS_TEST_MACHINES: "macos-homebrew" }, "darwin")).toBeUndefined();
  expect(skipReason("ubuntu", {}, "linux")).toBe(
    "the ubuntu machine runs only when DOCS_TEST_MACHINES names it",
  );
});
