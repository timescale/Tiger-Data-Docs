// The Console calls that the specs may send. The specs change no state of the project, so the page
// fixture of console.ts refuses each other call that writes, before it leaves the browser, and the
// test fails.

// Console saves the layout of the page, such as an open SQL editor, in the profile of the user.
// The value is the list of variable names that the mutation may have.
const LAYOUT_MUTATIONS: Record<string, string> = { UpdateUser: "uiState" };

// The SQL editor runs a statement on the service that it names (see openSqlEditor in console.ts).
const SQL_EDITOR_CALLS = new Set([
  "/api/createSession",
  "/api/sessionEvents",
  "/api/executeSessionQuery",
  "/api/arrowResults",
]);

interface Operation {
  operationName?: string;
  query?: unknown;
  variables?: Record<string, unknown>;
}

// Why the run refuses a call to the Console API, or undefined when the call does not change state.
export function refusal(
  method: string,
  url: string,
  body: string | null,
): string | undefined {
  if (method === "GET") return undefined;
  const path = new URL(url).pathname;
  if (SQL_EDITOR_CALLS.has(path)) return undefined;
  if (path !== "/api/query") return `${method} ${path}`;
  let operations: Operation[];
  try {
    operations = [JSON.parse(body ?? "")].flat();
  } catch {
    return "an /api/query call that is not JSON";
  }
  for (const operation of operations) {
    const name = operation.operationName ?? "";
    // Without the text, the run cannot tell a query from a mutation.
    if (typeof operation.query !== "string")
      return `an /api/query call without its query text (${name})`;
    // A mutation can have no name: `mutation { ... }` and `mutation($id: ID!) { ... }`.
    if (!/\bmutation\b/.test(operation.query)) continue;
    const variables = Object.keys(operation.variables ?? {})
      .sort()
      .join();
    if (LAYOUT_MUTATIONS[name] !== variables) return `mutation ${name}`;
  }
  return undefined;
}
