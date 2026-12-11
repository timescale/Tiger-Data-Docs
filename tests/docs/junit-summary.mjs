// Write a Markdown table of the page tests from the JUnit file of `pnpm test:docs`.
//
//   node tests/docs/junit-summary.mjs tests/docs/test-results/junit.xml >> "$GITHUB_STEP_SUMMARY"
//
// The JUnit file comes from the Playwright JUnit reporter, so its form is known: one <testcase>
// for each test, with an <error>, <failure> or <skipped> child, and the skipped fences as
// properties.

import { existsSync, readFileSync } from "node:fs";

const file = process.argv[2];
console.log("## Doc tests\n");
if (!file || !existsSync(file)) {
  console.log(
    `No JUnit file at \`${file}\`: the run stopped before it wrote results.`,
  );
  process.exit(0);
}

const unescape = (text) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/&amp;/g, "&");
const cell = (text) => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, "<br>");

const rows = [];
for (const match of readFileSync(file, "utf8").matchAll(
  /<testcase name="([^"]*)" classname="([^"]*)" time="([^"]*)"(\/>|>([\s\S]*?)<\/testcase>)/g,
)) {
  const [, name, classname, time, , body = ""] = match;
  if (classname !== "sql.spec.ts" && classname !== "shell.spec.ts") continue;
  const failure = /<(?:error|failure) message="([^"]*)"/.exec(body);
  // A page that the target does not run. The cloud target gives the reason.
  const skipped = /<property name="skip" value="([^"]*)"/.exec(body);
  const skips = [
    ...body.matchAll(/<property name="skipped fence" value="([^"]*)"/g),
  ].map((m) => unescape(m[1]));
  const result = failure
    ? "failed"
    : /<skipped/.test(body)
      ? "skipped"
      : "passed";
  const detail = failure
    ? unescape(failure[1])
    : skipped
      ? unescape(skipped[1])
      : skips.length
        ? `skipped: ${skips.join("\n")}`
        : "";
  rows.push(
    `| ${cell(unescape(name))} | ${result} | ${Number(time).toFixed(1)} s | ${cell(detail)} |`,
  );
}

if (!rows.length) {
  console.log("No page tests ran in this shard.");
} else {
  console.log("| Page | Result | Time | Details |\n| --- | --- | --- | --- |");
  console.log(rows.join("\n"));
}
