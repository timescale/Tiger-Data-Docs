import { expect, test } from "@playwright/test";
import { errorMessage, errorMessages, messages } from "./psql-error.ts";

// Each stderr below is the output of psql 17 with `-f -` and ON_ERROR_STOP=1.

test("the echo of the statement is not part of the error message", () => {
  // The fence calls the policy on a table that does not exist. The LINE echo holds "drop_after".
  const stderr = `psql:<stdin>:1: ERROR:  relation "event" does not exist
LINE 1: SELECT add_retention_policy('event', drop_after => 259200000...
                                    ^
`;
  expect(stderr).toContain("drop_after");
  expect(errorMessage(stderr)).toBe('relation "event" does not exist');
  expect(errorMessage(stderr)).not.toContain("drop_after");
});

test("the error message contains the text of the expected error", () => {
  const stderr = `psql:<stdin>:1: ERROR:  invalid value for parameter drop_after
HINT:  Interval time duration is required for hypertable with timestamp or UUID time dimension.
`;
  expect(errorMessage(stderr)).toContain("drop_after");
});

test("notices, DETAIL and HINT lines are not part of the error message", () => {
  const stderr = `psql:<stdin>:1: NOTICE:  using column "time" as partitioning column
HINT:  Use "timescaledb.partition_column" to specify a different column to use as partitioning column.
psql:<stdin>:2: ERROR:  duplicate key value violates unique constraint "1_sensor_data_pkey"
DETAIL:  Key (device_id, "time")=(1, 2026-01-01 00:00:00+00) already exists.
`;
  const message = errorMessage(stderr);
  expect(message).toBe(
    'duplicate key value violates unique constraint "1_sensor_data_pkey"',
  );
  for (const text of ["partitioning column", "already exists"]) {
    expect(stderr).toContain(text);
    expect(message).not.toContain(text);
  }
});

test("an error of psql itself is not a server error", () => {
  const stderr =
    "psql:<stdin>:1: error: /nonexistent: No such file or directory\n";
  expect(errorMessage(stderr)).toBeUndefined();
});

test("errorMessages lists each error in order, for a psql that goes on after an error", () => {
  // psql with ON_ERROR_STOP=0, as the session runs a fence that expects an error.
  const stderr = `psql:src/content/docs/page.mdx:12: ERROR:  duplicate key value violates unique constraint "t_pkey"
DETAIL:  Key (id)=(1) already exists.
psql:src/content/docs/page.mdx:13: ERROR:  current transaction is aborted, commands ignored until end of transaction block
`;
  expect(errorMessages(stderr)).toEqual([
    'duplicate key value violates unique constraint "t_pkey"',
    "current transaction is aborted, commands ignored until end of transaction block",
  ]);
  expect(errorMessages("psql:<stdin>:1: NOTICE:  a notice\n")).toEqual([]);
});

test("messages reads the primary message of each line with that severity", () => {
  const stderr = `psql:<stdin>:1: NOTICE:  using column "ts" as partitioning column
HINT:  Use "timescaledb.partition_column" to specify a different column.
psql:<stdin>:2: WARNING:  unexpected interval: smaller than one second
HINT:  The interval is specified in microseconds.
WARNING:  a second warning
`;
  expect(messages(stderr, "WARNING")).toEqual([
    "unexpected interval: smaller than one second",
    "a second warning",
  ]);
  expect(messages(stderr, "NOTICE")).toEqual(['using column "ts" as partitioning column']);
  expect(messages(stderr, "ERROR")).toEqual([]);
});
