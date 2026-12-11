import { expect, test } from "@playwright/test";
import { summarize } from "../junit-summary.mjs";

// The parts of a JUnit file, in the form that the Playwright JUnit reporter writes them.
const failedSetup = `<testsuite name="database.setup.ts" hostname="database" tests="1" failures="1" skipped="0" time="900.5" errors="0">
<testcase name="start TimescaleDB" classname="database.setup.ts" time="900.5">
<failure message="service docs-ci-abc is not READY after 900 seconds; its status is QUEUED" type="FAILURE">
<![CDATA[Error: service docs-ci-abc is not READY after 900 seconds; its status is QUEUED]]>
</failure>
</testcase>
</testsuite>`;

const passedUnitTest = `<testsuite name="lib/db.test.ts" hostname="unit" tests="1" failures="0" skipped="0" time="0.01" errors="0">
<testcase name="an unknown target fails" classname="lib/db.test.ts" time="0.01">
</testcase>
</testsuite>`;

const pages = `<testsuite name="sql.spec.ts" hostname="sql-cloud" tests="3" failures="0" skipped="1" time="3.734" errors="1">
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
<testcase name="src/content/docs/c.mdx" classname="sql.spec.ts">
<properties>
<property name="skip" value="CREATE TABLESPACE fails: &quot;permission denied to create tablespace&quot;">
</property>
</properties>
<skipped>
</skipped>
</testcase>
</testsuite>`;

const junit = (...suites: string[]) =>
  `<testsuites id="" name="" tests="5" failures="1" skipped="1" errors="1" time="904">\n${suites.join("\n")}\n</testsuites>`;

test("the summary lists each page with its result, and a skipped page with its reason", () => {
  expect(summarize(junit(passedUnitTest, pages))).toBe(
    [
      "| Page | Result | Time | Details |",
      "| --- | --- | --- | --- |",
      "| src/content/docs/a.mdx | passed | 1.2 s | skipped: src/content/docs/a.mdx:10: psql output |",
      "| src/content/docs/b.mdx | failed | 2.5 s | src/content/docs/b.mdx:20: psql exited with code 3 |",
      '| src/content/docs/c.mdx | skipped | - | CREATE TABLESPACE fails: "permission denied to create tablespace" |',
    ].join("\n"),
  );
});

test("the summary lists a failed test that is not a page", () => {
  const failure =
    "| database.setup.ts › start TimescaleDB | service docs-ci-abc is not READY after 900 seconds; its status is QUEUED |";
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

test("the summary lists a variant of a page with a machine as a page", () => {
  const shell = `<testsuite name="shell.spec.ts" hostname="shell" tests="1" failures="0" skipped="0" time="51.2" errors="0">
<testcase name="src/content/docs/i.mdx (Linux &gt; Ubuntu)" classname="shell.spec.ts" time="51.2">
</testcase>
</testsuite>`;
  expect(summarize(junit(shell))).toBe(
    [
      "| Page | Result | Time | Details |",
      "| --- | --- | --- | --- |",
      "| src/content/docs/i.mdx (Linux > Ubuntu) | passed | 51.2 s |  |",
    ].join("\n"),
  );
});
