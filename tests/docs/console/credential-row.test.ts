import { expect, test } from "@playwright/test";
import { credentialRow } from "./credential-row.ts";

const HEADERS = ["Name", "Public key", "Issued by", "Date created", ""];
// The cell of a public key holds the key twice, as Console draws it.
const row = (name: string, key: string) => [
  name,
  `${key}${key}`,
  "A User",
  "2026-01-01 00:00:00",
  "",
];
const OURS = "01K5ABCDEFGHJKMNPQRSTVWXYZ";
const OTHER1 = "01K5ZZZZZZZZZZZZZZZZZZZZZ1";
const OTHER2 = "01K5YYYYYYYYYYYYYYYYYYYYY2";

test("finds the row by the public key when several credentials share a default name", () => {
  const table = {
    headers: HEADERS,
    rows: [
      row("brave-otter-credentials-12345", OTHER1),
      row("brave-otter-credentials-12345", OURS),
      row("brave-otter-credentials-12345", OTHER2),
      row("integration-000000", "01K5XXXXXXXXXXXXXXXXXXXXX3"),
    ],
  };
  expect(credentialRow(table, OURS)).toBe(1);
});

test("finds the row when the name is empty, which every row holds", () => {
  const table = { headers: HEADERS, rows: [row("", OTHER1), row("", OURS)] };
  expect(credentialRow(table, OURS)).toBe(1);
});

test("looks in the Public key column only", () => {
  // Another credential has our key in its name. Only the key column counts.
  const table = {
    headers: HEADERS,
    rows: [row(`copy-of-${OURS}`, OTHER1), row("mine", OURS)],
  };
  expect(credentialRow(table, OURS)).toBe(1);
});

test("refuses when no row or several rows hold the key, or the key is short", () => {
  const none = { headers: HEADERS, rows: [row("a", OTHER1), row("b", OTHER2)] };
  expect(() => credentialRow(none, OURS)).toThrow(
    "0 rows of 2 hold the public key of the credential, not 1",
  );
  const two = { headers: HEADERS, rows: [row("a", OURS), row("b", OURS)] };
  expect(() => credentialRow(two, OURS)).toThrow(
    "2 rows of 2 hold the public key of the credential, not 1",
  );
  expect(() => credentialRow(none, "")).toThrow(
    "the public key of the credential is too short to find",
  );
  expect(() =>
    credentialRow({ headers: ["Name"], rows: [["a"]] }, OURS),
  ).toThrow('the table has no column "Public key"');
});
