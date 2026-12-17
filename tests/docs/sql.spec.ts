// One test for each page that opts in with `test:` in its frontmatter. The test runs the sql fences
// of the page in page order, one step for each fence, in one psql (lib/psql-session.ts), in a fresh
// database. On Tiger Cloud, that is tsdb after a reset (see lib/db.ts).

import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "@playwright/test";
import { pageDatabase, releaseDatabase, target, testId } from "./lib/db.ts";
import { extractSteps, type Step } from "./lib/extract.ts";
import { PsqlSession } from "./lib/psql-session.ts";
import { cloudSkipReason, findTestPages, withTestId } from "./lib/resolve.ts";
import { checkFence } from "./lib/sql-step.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const cloud = target() === "cloud";

// The session of the running test. A test that hits its time limit stops where it is, so this
// hook closes the session after it.
let session: PsqlSession | undefined;
test.afterEach(async () => {
  await session?.close();
  session = undefined;
});

// Why the test does not run a fence, or undefined. A fence with skipCloud is a skip on the cloud
// target only.
const skipReason = (step: Step) =>
  step.kind === "skip" ? step.reason : cloud ? step.skipCloud : undefined;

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
      vars: withTestId(page.vars, testId(page.rel)),
    });
    problems.unshift(...page.problems);
    if (problems.length) {
      // Nothing runs when the page has a problem: a test with a missing value is not evidence.
      throw new Error(
        problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join("\n"),
      );
    }

    const database = await pageDatabase(page.rel, page);
    const runs = steps.filter((step) => !skipReason(step));
    session = await PsqlSession.open(
      database,
      runs.map((step) => ({ file: step.file, line: step.line, text: step.sql })),
    );
    for (const step of steps) {
      const where = `${step.file}:${step.line}`;
      const location = {
        file: join(ROOT, step.file),
        line: step.line,
        column: 1,
      };
      const reason = skipReason(step);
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
      await test.step(
        where,
        async () => {
          const result = await session!.run(runs.indexOf(step), {
            keepGoing: step.kind === "error",
          });
          try {
            checkFence(step, result);
          } catch (error) {
            throw new Error(`${where}: ${(error as Error).message}`);
          }
        },
        { location },
      );
    }
    await session.close();
    session = undefined;
    // A failed test keeps its database, for inspection, until the next run of the page.
    await releaseDatabase(database, page.rel);
  });
}
