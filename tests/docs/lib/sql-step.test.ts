import { expect, test } from "@playwright/test";
import type { FenceResult } from "./psql-session.ts";
import { checkFence } from "./sql-step.ts";

const ok: FenceResult = { code: 0, stdout: "", stderr: "", rows: 0 };

test("a fence without expect passes when psql reports no error", () => {
  expect(() => checkFence({ kind: "run" }, ok)).not.toThrow();
  expect(() =>
    checkFence({ kind: "run" }, { ...ok, code: 3, stderr: "psql:p.mdx:4: ERROR:  boom\n" }),
  ).toThrow("psql exited with code 3\npsql:p.mdx:4: ERROR:  boom");
  // A psql that goes on after an error, for a fence that expects one.
  expect(() =>
    checkFence({ kind: "run" }, { ...ok, stderr: "psql:p.mdx:4: ERROR:  boom\n" }),
  ).toThrow("psql reported an error");
});

test("a row check reads the row count of the last statement", () => {
  expect(() => checkFence({ kind: "rows" }, { ...ok, rows: 2 })).not.toThrow();
  expect(() => checkFence({ kind: "rows" }, ok)).toThrow("expected one row or more, got none");
  expect(() => checkFence({ kind: "no-rows" }, ok)).not.toThrow();
  expect(() =>
    checkFence({ kind: "no-rows" }, { ...ok, rows: 1, stdout: " ?column? \n 1\n" }),
  ).toThrow("expected no rows, got 1\n?column? \n 1");
  expect(() => checkFence({ kind: "rows" }, { ...ok, rows: NaN })).toThrow(
    "psql did not report a row count",
  );
  expect(() =>
    checkFence({ kind: "rows" }, { ...ok, rows: 1, stderr: "ERROR:  boom\n" }),
  ).toThrow("the query failed");
});

test("an expected error matches the message of the first error only", () => {
  const stderr = `psql:p.mdx:4: ERROR:  duplicate key value violates unique constraint "t_pkey"
DETAIL:  Key (id)=(1) already exists.
psql:p.mdx:5: ERROR:  current transaction is aborted, commands ignored until end of transaction block
`;
  const error = (text: string) => ({ kind: "error" as const, error: text });
  expect(() => checkFence(error("t_pkey"), { ...ok, stderr })).not.toThrow();
  // The DETAIL line and the second error are not the message of the first error.
  for (const text of ["already exists", "transaction is aborted"])
    expect(() => checkFence(error(text), { ...ok, stderr })).toThrow(
      `the error message does not contain "${text}"`,
    );
  expect(() => checkFence(error("t_pkey"), ok)).toThrow(
    'the statement succeeded, but an error with "t_pkey" was expected',
  );
});
