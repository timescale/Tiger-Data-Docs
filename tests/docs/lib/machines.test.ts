import { expect, test } from "@playwright/test";
import { enabledMachines, MACHINES, skipReason } from "./machines.ts";

test("only the timescaledb machine runs by default", () => {
  expect(enabledMachines({})).toEqual(new Set(["timescaledb"]));
});

test("all names every machine", () => {
  expect(enabledMachines({ DOCS_TEST_MACHINES: "all" })).toEqual(new Set(Object.keys(MACHINES)));
});

test("a machine skips with a reason unless the list names it", () => {
  expect(skipReason("ubuntu", {})).toBe(
    "the ubuntu machine runs only when DOCS_TEST_MACHINES names it",
  );
  expect(skipReason("ubuntu", { DOCS_TEST_MACHINES: "debian, ubuntu" })).toBeUndefined();
});
