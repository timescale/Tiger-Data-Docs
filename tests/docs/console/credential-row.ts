// Choose the row of one client credential in the table of the settings page, by its public key.
//
// Console gives a new credential a default name, and the create answer can give no name at all.
// A name can be in more rows than one, and the empty name is in every row. The public key is
// different for each credential, and its cell holds the whole key. So the row is the one row
// whose `Public key` cell holds the key that the create answer gave.
//
// The errors give counts only: the cells hold the names and the keys of other credentials.

export interface CredentialTable {
  headers: string[];
  rows: string[][];
}

// The index in `table.rows` of the row of the credential with this public key. Throws when the
// table has no `Public key` column, or when not exactly one row holds the key.
export function credentialRow(
  table: CredentialTable,
  publicKey: string,
  column = "Public key",
): number {
  // A short key could be in a cell by chance.
  if (publicKey.length < 16)
    throw new Error("the public key of the credential is too short to find");
  const cell = table.headers.indexOf(column);
  if (cell < 0) throw new Error(`the table has no column "${column}"`);
  const found = table.rows.flatMap((row, index) =>
    (row[cell] ?? "").includes(publicKey) ? [index] : [],
  );
  if (found.length !== 1)
    throw new Error(
      `${found.length} rows of ${table.rows.length} hold the public key of the credential, not 1`,
    );
  return found[0];
}
