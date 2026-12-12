import { expect, test } from "@playwright/test";
import {
  notReady,
  runServiceName,
  runTag,
  waitedForService,
} from "./service.ts";

test("the services of a run have the tag of the run in their names", () => {
  const before = process.env.DOCS_TEST_CONSOLE_RUN;
  try {
    process.env.DOCS_TEST_CONSOLE_RUN = "docs-console-a1b2c3d4";
    expect(runTag()).toBe("a1b2c3d4");
    expect(runServiceName()).toMatch(/^docs-ci-a1b2c3d4-[0-9a-f]{4}$/);
    expect(runServiceName()).not.toBe(runServiceName());
    delete process.env.DOCS_TEST_CONSOLE_RUN;
    expect(() => runTag()).toThrow("DOCS_TEST_CONSOLE_RUN is not set");
  } finally {
    if (before === undefined) delete process.env.DOCS_TEST_CONSOLE_RUN;
    else process.env.DOCS_TEST_CONSOLE_RUN = before;
  }
});

test("a service is ready for a test when it is READY and each read replica set is active or ready", () => {
  expect(notReady({ status: "READY" }, [])).toBeUndefined();
  expect(
    notReady({ status: "READY" }, [{ status: "active" }, { status: "Ready" }]),
  ).toBeUndefined();
  expect(notReady({ status: "CONFIGURING" }, [])).toBe(
    "the service is CONFIGURING",
  );
  expect(notReady({ status: "PAUSED" }, [{ status: "active" }])).toBe(
    "the service is PAUSED",
  );
  expect(
    notReady({ status: "READY" }, [
      { status: "active" },
      { status: "deleting" },
    ]),
  ).toBe("a read replica set is deleting");
  expect(waitedForService("the service is CONFIGURING", 42)).toBe(
    "The test waited 42 s for its service: at the start, the service is CONFIGURING",
  );
});
