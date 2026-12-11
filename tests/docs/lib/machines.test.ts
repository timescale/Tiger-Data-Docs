import { expect, test } from "@playwright/test";
import { cannotBoot, enabledMachines, MACHINES } from "./machines.ts";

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

test("a host machine for macOS does not boot on another operating system", () => {
  for (const host of HOSTS) {
    expect(cannotBoot(host, "darwin")).toBeUndefined();
    expect(cannotBoot(host, "linux")).toBe(
      `the ${host} machine is this computer, and it must run darwin, not linux`,
    );
  }
});
