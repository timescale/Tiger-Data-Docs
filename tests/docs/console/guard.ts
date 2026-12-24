// The Console calls that the specs may send. A spec changes the run's own services only. The page
// fixture of console.ts refuses each other call that writes, before it leaves the browser, and the
// test fails.

import { isTestService, PREFIX } from "../lib/cloud.ts";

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

// A drawer, such as the job config editor, runs its statement on the service that the request
// names. It may run on the run's own service only.
const QUERY_CALLS = new Set(["/api/executeQuery"]);

// What one spec may change: the mutations that it names, only on the run's own service and on the
// read replica sets of that service. A mutation in replicaSetOnly may act on a read replica set
// only, never on the service itself: DeleteService, for example. A mutation in newService creates
// a new service: it names no service, and the new service must have a test name.
export interface Allowance {
  mutations: string[];
  replicaSetOnly: string[];
  newService: string[];
  serviceId: string;
  replicaSetIds: string[];
}

const NOTHING: Allowance = {
  mutations: [],
  replicaSetOnly: [],
  newService: [],
  serviceId: "",
  replicaSetIds: [],
};

interface Operation {
  operationName?: string;
  query?: unknown;
  variables?: Record<string, unknown>;
}

// The string values in the variables of a mutation, at any depth, each with its key.
function strings(value: unknown, key = ""): [string, string][] {
  if (typeof value === "string") return [[key, value]];
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) =>
      strings(v, Array.isArray(value) ? key : k),
    );
  return [];
}

// Why the run refuses a call to the Console API, or undefined when the call does not change state
// or the allowance of the spec covers it.
export function refusal(
  method: string,
  url: string,
  body: string | null,
  allowance: Allowance = NOTHING,
): string | undefined {
  const ownIds = [allowance.serviceId, ...allowance.replicaSetIds].filter(
    Boolean,
  );
  if (method === "GET") return undefined;
  const path = new URL(url).pathname;
  if (SQL_EDITOR_CALLS.has(path)) return undefined;
  if (QUERY_CALLS.has(path)) {
    let serviceId: unknown;
    try {
      serviceId = JSON.parse(body ?? "").serviceId;
    } catch {
      return `${method} ${path} that is not JSON`;
    }
    return typeof serviceId === "string" && ownIds.includes(serviceId)
      ? undefined
      : `${method} ${path} for a service that is not the run's own`;
  }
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
    if (LAYOUT_MUTATIONS[name] === variables) continue;
    if (!allowance.mutations.includes(name)) return `mutation ${name}`;
    if (allowance.newService.includes(name)) {
      if (
        strings(operation.variables).some(([key]) =>
          /service_?ids?$/i.test(key),
        )
      )
        return `mutation ${name} that names an existing service`;
      const created = operation.variables?.name;
      if (!(typeof created === "string" && isTestService(created)))
        return `mutation ${name} that names a service without the prefix ${PREFIX}`;
      continue;
    }
    // The spec may send this mutation, but only for the run's own service: the variables must
    // name it, and each value of a key such as serviceId must be one of the allowed IDs.
    const allowed = allowance.replicaSetOnly.includes(name)
      ? allowance.replicaSetIds
      : ownIds;
    const values = strings(operation.variables);
    if (
      allowance.replicaSetOnly.includes(name) &&
      values.some(([, value]) => value === allowance.serviceId)
    )
      return `mutation ${name} for the run's service itself, which the spec allows for a read replica set only`;
    const ours = (id: string) => allowed.includes(id);
    if (
      !values.some(([, value]) => ours(value)) ||
      values.some(([key, value]) => /service_?ids?$/i.test(key) && !ours(value))
    )
      return `mutation ${name} for a service that is not the run's own`;
    // A mutation that creates a service, such as a read replica set, names the new service. It
    // must have a test name, as each service of the tests has.
    const created = operation.variables?.name;
    if (
      created !== undefined &&
      !(typeof created === "string" && isTestService(created))
    )
      return `mutation ${name} that names a service without the prefix ${PREFIX}`;
  }
  return undefined;
}
