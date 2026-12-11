// Run one sql fence of a machine page with psql outside the session, and check its `expect`. The
// rules are the rules of runStep in sql.spec.ts, for the psql of a machine.

import type { Result } from "./db.ts";
import { errorMessage } from "./psql-error.ts";
import type { MachineStep } from "./steps.ts";

type Psql = (args: string[], input?: string) => Promise<Result>;

function output(text: string): string {
  return text.trim() ? `\n${text.trim()}` : "";
}

export async function runSqlStep(psql: Psql, step: MachineStep): Promise<void> {
  if (step.kind === "rows" || step.kind === "no-rows") {
    const result = await psql([
      "-tA",
      "-c",
      step.text,
      "-c",
      "\\echo DOCS_TEST_ROW_COUNT=:ROW_COUNT",
    ]);
    if (result.code !== 0) throw new Error(`the query failed${output(result.stderr)}`);
    const rows = Number(/DOCS_TEST_ROW_COUNT=(\d+)/.exec(result.stdout)?.[1] ?? NaN);
    if (Number.isNaN(rows))
      throw new Error(`psql did not report a row count${output(result.stdout)}`);
    if (step.kind === "rows" && rows === 0)
      throw new Error("expected one row or more, got none");
    if (step.kind === "no-rows" && rows > 0) {
      const shown = result.stdout.replace(/DOCS_TEST_ROW_COUNT=\d+\s*$/, "");
      throw new Error(`expected no rows, got ${rows}${output(shown)}`);
    }
    return;
  }
  const result = await psql(["-f", "-"], step.text);
  if (step.kind === "run" && result.code !== 0)
    throw new Error(`psql exited with code ${result.code}${output(result.stderr)}`);
  if (step.kind === "error") {
    if (result.code === 0)
      throw new Error(
        `the statement succeeded, but an error with "${step.error}" was expected`,
      );
    // Read only the error message, as sql.spec.ts does. The failure shows all of stderr.
    if (!errorMessage(result.stderr)?.includes(step.error!))
      throw new Error(
        `the error message does not contain "${step.error}"${output(result.stderr)}`,
      );
  }
}
