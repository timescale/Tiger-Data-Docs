import { expect, test } from "@playwright/test";
import { target } from "./db.ts";

test("the target is local without DOCS_TEST_TARGET, and cloud when it says cloud", () => {
  expect(target({})).toBe("local");
  expect(target({ DOCS_TEST_TARGET: "" })).toBe("local");
  expect(target({ DOCS_TEST_TARGET: "local" })).toBe("local");
  expect(target({ DOCS_TEST_TARGET: "cloud" })).toBe("cloud");
});

test("an unknown target fails", () => {
  expect(() => target({ DOCS_TEST_TARGET: "Cloud" })).toThrow(
    'DOCS_TEST_TARGET is "Cloud"; use "local", "cloud" or nothing',
  );
});
