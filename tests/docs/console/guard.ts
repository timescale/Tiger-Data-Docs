// The Console calls that the specs may send. A spec changes the run's own services, and the project
// objects that the same test makes and then removes. The page fixture of console.ts refuses each
// other call that writes, before it leaves the browser, and the test fails.

import { isTestService, PREFIX } from "../lib/cloud.ts";

// Console saves the layout of the page, such as an open SQL editor, in the profile of the user.
// The value is the list of variable names that the mutation may have.
const LAYOUT_MUTATIONS: Record<string, string> = { UpdateUser: "uiState" };

// The calls of SQL Editor (see openSqlEditor in console.ts) and of a drawer, such as the job
// config editor, run a statement on the service that the body names. Each body of the Console
// bundle names it as serviceId: createSession {projectId, serviceId}, sessionEvents {projectId,
// serviceId, sessionId}, executeSessionQuery and executeQuery {..., serviceId, ...}, arrowResults
// {projectId, runId, serviceId}. Each call may name only the run's own service, a read replica set
// of it, or a service that the same test made (Made.serviceIds).
const SERVICE_CALLS = new Set([
  "/api/createSession",
  "/api/sessionEvents",
  "/api/executeSessionQuery",
  "/api/arrowResults",
  "/api/executeQuery",
]);

// The IP range of the allow list spec: TEST-NET-3 of RFC 5737, a range for documentation. It
// matches no real network.
export const DOC_RANGE = "203.0.113.0/24";

// The project objects that the test made, which console.ts learns from the answers of Console to
// the mutations that create them. A mutation that changes or deletes such an object may name
// these only.
export interface Made {
  accessKeys: string[]; // client credentials
  listIds: number[]; // IP allow lists
  // IP allow lists of an earlier run, which the test may detach from the run's service and
  // delete, and not change. The spec finds them in a read before it creates its own list
  // (isLeftoverList in learn.ts).
  leftoverListIds: number[];
  inviteIds: string[]; // invitations
  serviceIds: string[]; // services: the service of the wizard, or a fork
}

// What one spec may change: the mutations that it names, only on the run's own service and on the
// read replica sets of that service. A mutation in replicaSetOnly may act on a read replica set
// only, never on the service itself: DeleteService, for example. A mutation in newService creates
// a new service: it names no service, and the new service must have a test name. A mutation with
// a rule in PROJECT_RULES acts on the project: the rule says which objects it may name.
export interface Allowance {
  mutations: string[];
  replicaSetOnly: string[];
  newService: string[];
  serviceId: string;
  replicaSetIds: string[];
  projectId: string;
  made: Made;
  // The address that the spec may invite, and the user ID of the member whose role the spec may
  // change. Empty when the environment does not give them.
  inviteEmail: string;
  roleUserId: string;
}

const NOTHING: Allowance = {
  mutations: [],
  replicaSetOnly: [],
  newService: [],
  serviceId: "",
  replicaSetIds: [],
  projectId: "",
  made: {
    accessKeys: [],
    listIds: [],
    leftoverListIds: [],
    inviteIds: [],
    serviceIds: [],
  },
  inviteEmail: "",
  roleUserId: "",
};

type Variables = Record<string, unknown>;

// A refusal reason names the mutation and the rule, never a value: the logs are public, and the
// values hold addresses and keys.
function inProject(
  variables: Variables,
  allowance: Allowance,
): string | undefined {
  return allowance.projectId && variables.projectId === allowance.projectId
    ? undefined
    : "for a project that is not the test project";
}

const madeCredential = (variables: Variables, allowance: Allowance) =>
  typeof variables.accessKey === "string" &&
  allowance.made.accessKeys.includes(variables.accessKey)
    ? undefined
    : "for a client credential that this test did not create";

const madeList = (variables: Variables, allowance: Allowance) =>
  allowance.made.listIds.includes(Number(variables.listId))
    ? undefined
    : "for an IP allow list that this test did not create";

// The list of the test, or a list of an earlier run: the test may detach and delete these.
const removableList = (variables: Variables, allowance: Allowance) =>
  [...allowance.made.listIds, ...allowance.made.leftoverListIds].includes(
    Number(variables.listId),
  )
    ? undefined
    : "for an IP allow list that this test did not create and that is not a list of an earlier run";

const madeInvite = (variables: Variables, allowance: Allowance) =>
  typeof variables.inviteId === "string" &&
  allowance.made.inviteIds.includes(variables.inviteId)
    ? undefined
    : "for an invitation that this test did not send";

const onRunService = (variables: Variables, allowance: Allowance) =>
  allowance.serviceId && variables.serviceId === allowance.serviceId
    ? undefined
    : "for a service that is not the run's own";

// The rules of the mutations that act on the project, not on a service. Each rule returns why it
// refuses the variables, or undefined.
const PROJECT_RULES: Record<
  string,
  (variables: Variables, allowance: Allowance) => string | undefined
> = {
  // Console gives the new credential a default name. The spec renames it to a test name.
  CreatePATRecord: (v, a) =>
    inProject(v, a) ??
    (Object.keys(v).sort().join() === "name,projectId"
      ? undefined
      : "with variables other than a name and the project"),
  RenamePATRecord: (v, a) =>
    inProject(v, a) ??
    madeCredential(v, a) ??
    (typeof v.newName === "string" && isTestService(v.newName)
      ? undefined
      : `with a name without the prefix ${PREFIX}`),
  DeletePATRecord: (v, a) => inProject(v, a) ?? madeCredential(v, a),
  // Console creates a list without listId, and deletes a list with listId, no ranges and no
  // name. It changes a list with listId and ranges, which no spec does. A list of an earlier run
  // may be deleted too, never changed or attached.
  ConfigureIPAllowList: (v, a) => {
    const why = inProject(v, a);
    if (why) return why;
    const ranges = JSON.stringify(v.cidrBlocks);
    if (v.listId === undefined || v.listId === null)
      return typeof v.description === "string" &&
        isTestService(v.description) &&
        ranges === JSON.stringify([DOC_RANGE])
        ? undefined
        : `that creates a list without a ${PREFIX} name or with other ranges than the documentation range`;
    return (
      removableList(v, a) ??
      (ranges === "[]" && v.description === ""
        ? undefined
        : "that changes a list instead of deleting it")
    );
  },
  BindIPAllowList: (v, a) =>
    inProject(v, a) ?? onRunService(v, a) ?? madeList(v, a),
  UnbindIPAllowList: (v, a) =>
    inProject(v, a) ?? onRunService(v, a) ?? removableList(v, a),
  // The invitation gives the least role, Viewer, which is the default of the dialog.
  InviteProjectMember: (v, a) =>
    inProject(v, a) ??
    (a.inviteEmail && v.email === a.inviteEmail
      ? undefined
      : "for an address that is not the configured invite address") ??
    (v.role === "VIEWER" ? undefined : "with another role than Viewer"),
  ResendInviteProjectMember: (v, a) => inProject(v, a) ?? madeInvite(v, a),
  CancelProjectInvite: (v, a) => inProject(v, a) ?? madeInvite(v, a),
  UpdateUserRole: (v, a) =>
    inProject(v, a) ??
    (a.roleUserId && v.userId === a.roleUserId
      ? undefined
      : "for a member who is not the configured member") ??
    (v.role === "OWNER" ? "that makes a member the owner" : undefined),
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
  if (SERVICE_CALLS.has(path)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? "");
    } catch {
      return `${method} ${path} that is not JSON`;
    }
    // The service IDs of the body, at any depth. A body with none names the keys at its top, never
    // a value, so that one run shows a new shape.
    const ids = strings(parsed)
      .filter(([key]) => /service_?ids?$/i.test(key))
      .map(([, value]) => value);
    if (!ids.length)
      return `${method} ${path} with no service ID (keys: ${
        parsed && typeof parsed === "object"
          ? Object.keys(parsed).sort().join(", ")
          : typeof parsed
      })`;
    return ids.every(
      (id) => ownIds.includes(id) || allowance.made.serviceIds.includes(id),
    )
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
    const rule = PROJECT_RULES[name];
    if (rule) {
      const why = rule(operation.variables ?? {}, allowance);
      if (why) return `mutation ${name} ${why}`;
      continue;
    }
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
