// A test that fails on purpose when DOCS_TEST_CONSOLE_FAIL_ON_PURPOSE is "true", to check in CI the
// path of the screenshots of failed tests (pack-screenshots.sh). A manual run of the nightly
// workflow turns it on with the input fail_on_purpose. It opens the services list of the project,
// so that the screenshot shows Console, and it changes nothing. Otherwise it skips.

import { openProject, test } from "./console.ts";

test("a failure on purpose, to check the screenshots of failed tests", async ({
  page,
}) => {
  test.skip(
    process.env.DOCS_TEST_CONSOLE_FAIL_ON_PURPOSE !== "true",
    "DOCS_TEST_CONSOLE_FAIL_ON_PURPOSE is not true",
  );
  await openProject(page);
  throw new Error(
    "This test fails on purpose: DOCS_TEST_CONSOLE_FAIL_ON_PURPOSE is true",
  );
});
