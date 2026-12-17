import { expect, test } from "@playwright/test";
import { summarize } from "../junit-summary.mjs";

// The parts of a JUnit file, in the form that the Playwright JUnit reporter writes them.
const failedSetup = `<testsuite name="database.setup.ts" hostname="database" tests="1" failures="1" skipped="0" time="120.5" errors="0">
<testcase name="start TimescaleDB" classname="database.setup.ts" time="120.5">
<failure message="PostgreSQL in the container was not ready after 120 seconds" type="FAILURE">
<![CDATA[Error: PostgreSQL in the container was not ready after 120 seconds]]>
</failure>
</testcase>
</testsuite>`;

const passedUnitTest = `<testsuite name="lib/db.test.ts" hostname="unit" tests="1" failures="0" skipped="0" time="0.01" errors="0">
<testcase name="the psql of this computer gets the time zone UTC, for a server of your own" classname="lib/db.test.ts" time="0.01">
</testcase>
</testsuite>`;

const pages = `<testsuite name="sql.spec.ts" hostname="sql-local" tests="2" failures="0" skipped="0" time="3.734" errors="1">
<testcase name="src/content/docs/a.mdx" classname="sql.spec.ts" time="1.234">
<properties>
<property name="skipped fence" value="src/content/docs/a.mdx:10: psql output">
</property>
</properties>
</testcase>
<testcase name="src/content/docs/b.mdx" classname="sql.spec.ts" time="2.5">
<error message="src/content/docs/b.mdx:20: psql exited with code 3" type="Error">
<![CDATA[Error: src/content/docs/b.mdx:20: psql exited with code 3]]>
</error>
</testcase>
</testsuite>`;

const junit = (...suites: string[]) =>
  `<testsuites id="" name="" tests="4" failures="1" skipped="0" errors="1" time="124">\n${suites.join("\n")}\n</testsuites>`;

test("the summary lists each page with its result, and the fences that it skipped", () => {
  expect(summarize(junit(passedUnitTest, pages))).toBe(
    [
      "| Page | Result | Time | Details |",
      "| --- | --- | --- | --- |",
      "| src/content/docs/a.mdx | passed | 1.2 s | skipped: src/content/docs/a.mdx:10: psql output |",
      "| src/content/docs/b.mdx | failed | 2.5 s | src/content/docs/b.mdx:20: psql exited with code 3 |",
    ].join("\n"),
  );
});

test("the summary lists a failed test that is not a page", () => {
  const failure =
    "| database.setup.ts › start TimescaleDB | PostgreSQL in the container was not ready after 120 seconds |";
  expect(summarize(junit(failedSetup, passedUnitTest))).toBe(
    [
      "Failed tests that are not pages:",
      "",
      "| Test | Details |",
      "| --- | --- |",
      failure,
      "",
      "No page tests ran in this shard.",
    ].join("\n"),
  );
  expect(summarize(junit(failedSetup, pages))).toContain(failure);
});
