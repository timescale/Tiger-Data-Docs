// The checks of a sql fence: what its `expect` says about the result of psql. sql.spec.ts and the
// cloud target of shell.spec.ts run the fences of a page in one psql (lib/psql-session.ts). A sql
// fence of a machine page that does not go to the terminal of the reader runs in a psql of its own
// (runSqlStep).

import type { Result } from "./db.ts";
import { errorMessages, messages } from "./psql-error.ts";
import type { FenceResult } from "./psql-session.ts";
import type { StepKind } from "./extract.ts";

function output(text: string): string {
  return text.trim() ? `\n${text.trim()}` : "";
}

// Throw when the result of a fence does not match its `expect`.
export function checkFence(
  step: { kind: StepKind; error?: string; warning?: string; notice?: string },
  result: FenceResult,
): void {
  const errors = errorMessages(result.stderr);
  const failed = result.code !== 0 || errors.length > 0;
  if (step.kind === "rows" || step.kind === "no-rows") {
    if (failed) throw new Error(`the query failed${output(result.stderr)}`);
    if (Number.isNaN(result.rows))
      throw new Error(`psql did not report a row count${output(result.stdout)}`);
    if (step.kind === "rows" && result.rows === 0)
      throw new Error("expected one row or more, got none");
    if (step.kind === "no-rows" && result.rows > 0)
      throw new Error(`expected no rows, got ${result.rows}${output(result.stdout)}`);
    return;
  }
  if (step.kind === "error") {
    if (!failed)
      throw new Error(
        `the statement succeeded, but an error with "${step.error}" was expected`,
      );
    // Read only the message of the first error: the error that stops a psql with ON_ERROR_STOP.
    // The rest of stderr can contain the text by accident. The failure shows all of stderr,
    // because DETAIL and HINT help to find the cause.
    if (!errors[0]?.includes(step.error!))
      throw new Error(
        `the error message does not contain "${step.error}"${output(result.stderr)}`,
      );
    return;
  }
  if (result.code !== 0)
    throw new Error(`psql exited with code ${result.code}${output(result.stderr)}`);
  if (failed) throw new Error(`psql reported an error${output(result.stderr)}`);
  if (step.kind === "warning" || step.kind === "notice") {
    // Read only the primary messages of that severity, as for an error.
    const severity = step.kind === "warning" ? "WARNING" : "NOTICE";
    const text = step.kind === "warning" ? step.warning! : step.notice!;
    if (!messages(result.stderr, severity).some((message) => message.includes(text)))
      throw new Error(
        `the statement succeeded, but psql printed no ${severity} that contains "${text}"${output(result.stderr)}`,
      );
  }
}

type Psql = (args: string[], input?: string) => Promise<Result>;

// Run a fence in a psql of its own, and check it. A row check goes to psql with -c, so that the
// query needs no final semicolon, and ROW_COUNT is the number of rows that it returned.
export async function runSqlStep(
  psql: Psql,
  step: { kind: StepKind; text: string; error?: string; warning?: string; notice?: string },
): Promise<void> {
  if (step.kind === "rows" || step.kind === "no-rows") {
    const result = await psql([
      "-tA",
      "-c",
      step.text,
      "-c",
      "\\echo DOCS_TEST_ROW_COUNT=:ROW_COUNT",
    ]);
    const count = /DOCS_TEST_ROW_COUNT=(\d+)/.exec(result.stdout);
    checkFence(step, {
      ...result,
      stdout: result.stdout.replace(/DOCS_TEST_ROW_COUNT=\d+\s*$/, ""),
      rows: Number(count?.[1] ?? NaN),
    });
    return;
  }
  checkFence(step, { ...(await psql(["-f", "-"], step.text)), rows: NaN });
}
