// Write a Markdown table of the page tests from the JUnit file of `pnpm test:docs`.
//
//   node tests/docs/junit-summary.mjs tests/docs/test-results/junit.xml >> "$GITHUB_STEP_SUMMARY"
//
// The Playwright JUnit reporter writes the file. It writes one <testcase> for each test. A failed
// test has an <error> or a <failure> child. A skipped test has a <skipped> child and no time. The
// reporter writes each annotation of a test, such as a skipped fence, as a <property>.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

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

// The summary of a JUnit file, as Markdown without the heading.
export function summarize(xml) {
  const pages = [];
  const others = [];
  for (const [, attributes, body] of xml.matchAll(
    /<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/g,
  )) {
    const attribute = Object.fromEntries(
      [...attributes.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [
        key,
        unescape(value),
      ]),
    );
    const failure = /<(?:error|failure) message="([^"]*)"/.exec(body);
    const message = failure ? unescape(failure[1]) : "";
    // The pages: sql.spec.ts runs the SQL pages, shell.spec.ts the pages with a machine.
    if (attribute.classname !== "sql.spec.ts" && attribute.classname !== "shell.spec.ts") {
      // The setup, the teardown, and the tests of the harness. A failure of one of them fails the
      // run, so the summary lists it.
      if (failure)
        others.push(
          `| ${cell(`${attribute.classname} › ${attribute.name}`)} | ${cell(message)} |`,
        );
      continue;
    }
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
      ? message
      : skipped
        ? unescape(skipped[1])
        : skips.length
          ? `skipped: ${skips.join("\n")}`
          : "";
    const time = attribute.time
      ? `${Number(attribute.time).toFixed(1)} s`
      : "-";
    pages.push(
      `| ${cell(attribute.name)} | ${result} | ${time} | ${cell(detail)} |`,
    );
  }

  const lines = [];
  if (others.length)
    lines.push(
      "Failed tests that are not pages:\n",
      "| Test | Details |\n| --- | --- |",
      ...others,
      "",
    );
  if (pages.length)
    lines.push(
      "| Page | Result | Time | Details |\n| --- | --- | --- | --- |",
      ...pages,
    );
  else lines.push("No page tests ran in this shard.");
  return lines.join("\n");
}

// Run as a script, not when a test imports the module.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const file = process.argv[2];
  console.log("## Doc tests\n");
  console.log(
    file && existsSync(file)
      ? summarize(readFileSync(file, "utf8"))
      : `No JUnit file at \`${file}\`: the run stopped before it wrote results.`,
  );
}
