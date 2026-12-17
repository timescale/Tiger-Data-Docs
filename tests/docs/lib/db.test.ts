import { expect, test } from "@playwright/test";
import { psqlCommand, target } from "./db.ts";

test("psql in the container gets the time zone UTC from the environment", () => {
  const command = psqlCommand("docs_page", ["-c", "SELECT 1"], {
    DOCS_TEST_CONTAINER: "docs-tests-0123abcd",
  });
  expect(command.command).toBe("docker");
  expect(command.args.slice(0, 5)).toEqual(["exec", "-i", "-e", "PGTZ", "docs-tests-0123abcd"]);
  expect(command.env.PGTZ).toBe("UTC");
  expect(command.files).toBe("container");
});

test("the psql of this computer gets the time zone UTC, for a server of your own", () => {
  const command = psqlCommand("docs_page", [], {
    DOCS_TEST_PGURL: "postgres://user@localhost:5432/postgres",
    PGTZ: "America/New_York",
  });
  expect(command.command).toBe("psql");
  expect(command.args[1]).toBe("postgres://user@localhost:5432/docs_page");
  expect(command.env.PGTZ).toBe("UTC");
  expect(command.files).toBe("host");
});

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
