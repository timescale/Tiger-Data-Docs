// One test for each page that opts in with `test:` in its frontmatter. The test runs the sql fences
// of the page in page order, one step for each fence, in a fresh database. On Tiger Cloud, that is
// tsdb after a reset (see lib/db.ts).

import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "@playwright/test";
import { pageDatabase, psql, releaseDatabase, target } from "./lib/db.ts";
import { extractSteps, type Step } from "./lib/extract.ts";
import { errorMessage } from "./lib/psql-error.ts";
import { cloudSkipReason, findTestPages } from "./lib/resolve.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function output(text: string): string {
  return text.trim() ? `\n${text.trim()}` : "";
}

async function runStep(database: string, step: Step): Promise<void> {
  const where = `${step.file}:${step.line}`;
  if (step.kind === "rows" || step.kind === "no-rows") {
    // psql sends a -c string to the server as it is, so the query needs no final semicolon.
    // ROW_COUNT is the number of rows that the last statement returned.
    const result = await psql(database, [
      "-tA",
      "-c",
      step.sql,
      "-c",
      "\\echo DOCS_TEST_ROW_COUNT=:ROW_COUNT",
    ]);
    if (result.code !== 0)
      throw new Error(`${where}: the query failed${output(result.stderr)}`);
    const rows = Number(
      /DOCS_TEST_ROW_COUNT=(\d+)/.exec(result.stdout)?.[1] ?? NaN,
    );
    if (Number.isNaN(rows))
      throw new Error(
        `${where}: psql did not report a row count${output(result.stdout)}`,
      );
    if (step.kind === "rows" && rows === 0)
      throw new Error(`${where}: expected one row or more, got none`);
    if (step.kind === "no-rows" && rows > 0) {
      const shown = result.stdout.replace(/DOCS_TEST_ROW_COUNT=\d+\s*$/, "");
      throw new Error(
        `${where}: expected no rows, got ${rows}${output(shown)}`,
      );
    }
    return;
  }

  const result = await psql(database, ["-f", "-"], step.sql);
  if (step.kind === "run" && result.code !== 0) {
    throw new Error(
      `${where}: psql exited with code ${result.code}${output(result.stderr)}`,
    );
  }
  if (step.kind === "error") {
    if (result.code === 0)
      throw new Error(
        `${where}: the statement succeeded, but an error with "${step.error}" was expected`,
      );
    // Read only the error message. The rest of stderr can contain the text by accident.
    // The failure shows all of stderr, because DETAIL and HINT help to find the cause.
    if (!errorMessage(result.stderr)?.includes(step.error!)) {
      throw new Error(
        `${where}: the error message does not contain "${step.error}"${output(result.stderr)}`,
      );
    }
  }
}

const cloud = target() === "cloud";

for (const page of findTestPages(ROOT)) {
  // A page with a machine runs its sql fences with its shell fences, in shell.spec.ts.
  if (page.machine || page.variants) continue;
  test(page.rel, async () => {
    const notOnCloud = cloud ? cloudSkipReason(page) : undefined;
    // The reason goes to the console and to the JUnit file, as the "skip" annotation.
    if (notOnCloud)
      console.log(`skipped ${page.rel} on Tiger Cloud: ${notOnCloud}`);
    test.skip(!!notOnCloud, notOnCloud);
    const { steps, problems } = extractSteps(page.file, {
      root: ROOT,
      vars: page.vars,
    });
    problems.unshift(...page.problems);
    if (problems.length) {
      // Nothing runs when the page has a problem: a test with a missing value is not evidence.
      throw new Error(
        problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join("\n"),
      );
    }

    const database = await pageDatabase(page.rel, page);
    for (const step of steps) {
      const where = `${step.file}:${step.line}`;
      const location = {
        file: join(ROOT, step.file),
        line: step.line,
        column: 1,
      };
      // A fence with skipCloud is a skip on the cloud target only.
      const reason =
        step.kind === "skip" ? step.reason : cloud ? step.skipCloud : undefined;
      if (reason) {
        // The annotation goes to the JUnit file. The log line goes to the console.
        const skip = `${where}: ${reason}`;
        test.info().annotations.push({ type: "skipped fence", description: skip });
        console.log(`skipped ${skip}`);
        await test.step(where, (info) => info.skip(true, reason), {
          location,
        });
        continue;
      }
      await test.step(where, () => runStep(database, step), { location });
    }
    // A failed test keeps its database, for inspection, until the next run of the page.
    await releaseDatabase(database);
  });
}
