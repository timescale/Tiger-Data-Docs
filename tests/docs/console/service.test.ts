import { expect, test } from "@playwright/test";
import { runServiceName, runTag } from "./service.ts";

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
