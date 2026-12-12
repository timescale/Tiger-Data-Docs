// The Console calls that the teardowns send themselves (callConsole in console.ts), so that a
// teardown does not use the controls that its test checks. Each mutation is the document that a
// control of Console sends, from the Console bundle. Each read asks only for the fields that the
// teardown compares. The guard checks each call as any call of the page (guard.ts).
//
// The type of projectId is not the same in each document: ID! in some, String! in others. Each
// document has the type that the Console bundle gives for that call. The live runs proved ID! with
// the reads and String! with CancelProjectInvite. A wrong type fails GraphQL validation, and
// callFailure puts the message of that error in the log.

export const CALLS = {
  GetPATRecords:
    "query GetPATRecords($projectId: ID!) { getPATRecords(projectID: $projectId) { clientCredentials { accessKey } } }",
  DeletePATRecord:
    "mutation DeletePATRecord($accessKey: String!, $projectId: ID!) { deletePATRecord(deletePATRecordInput: { accessKey: $accessKey, projectId: $projectId }) }",
  GetProjectInvites:
    "query GetProjectInvites($projectId: ID!) { getProjectInvites(projectId: $projectId) { id email } }",
  CancelProjectInvite:
    "mutation CancelProjectInvite($inviteId: ID!, $projectId: String!) { cancelProjectInvite(inviteId: $inviteId, projectID: $projectId) }",
  GetProjectMembers:
    "query GetProjectMembers($projectId: ID!) { getProjectMembers(projectId: $projectId) { userId rbacRole user { email } } }",
  UpdateUserRole:
    "mutation UpdateUserRole($role: RBACRole!, $projectId: String!, $userId: ID!) { updateUserRole(input: { role: $role, projectId: $projectId, userId: $userId }) }",
  GetAllIpAllowList:
    "query GetAllIpAllowList($projectId: ID!) { getIPAllowLists(projectID: $projectId) { listId description cidrBlocks associatedServices } }",
  UnbindIPAllowList:
    "mutation UnbindIPAllowList($projectId: ID!, $serviceId: ID!, $listId: Int!) { unbindIPAllowList(data: { projectId: $projectId, serviceId: $serviceId, listId: $listId }) }",
  // A delete is a configure with the ID of the list, no ranges and no name.
  ConfigureIPAllowList:
    "mutation ConfigureIPAllowList($projectId: ID!, $cidrBlocks: [String!], $description: String!, $listId: Int) { configureIPAllowList(data: { projectId: $projectId, cidrBlocks: $cidrBlocks, description: $description, listId: $listId }) { listId } }",
} as const;

export type CallName = keyof typeof CALLS;

// The body of a call, as callConsole sends it.
export const callBody = (name: CallName, variables: Record<string, unknown>) =>
  JSON.stringify({ operationName: name, query: CALLS[name], variables });

// One error of a GraphQL answer.
export interface GraphQLError {
  message?: string;
  extensions?: { code?: string };
}

// A validation error names types, variables and fields, not data.
const isValidation = (error: GraphQLError) =>
  error.extensions?.code === "GRAPHQL_VALIDATION_FAILED" ||
  /^(Variable "\$|Cannot query field|Unknown argument|Unknown type|Field ")/.test(
    error.message ?? "",
  );

// A quoted value in a message, such as an ID or a key: not a $variable, not a type such as "ID!",
// and not a field such as "role", which has letters only.
const hideValues = (message: string) =>
  message.replace(/"([^"]*)"/g, (all, inner: string) =>
    /^\$\w+$|^\[?[A-Z]\w*!?\]?!?$|^[a-z][A-Za-z]*$/.test(inner)
      ? all
      : '"<value>"',
  );

// The line for the public log when a call fails. For a GraphQL validation error, the messages, so
// that one run shows a wrong document; with any quoted value hidden. For any other failure, the
// status and the number of errors only: such a message can hold data.
export function callFailure(
  name: CallName,
  status: number,
  errors: GraphQLError[],
): string {
  const validation = errors.filter(isValidation);
  if (validation.length)
    return `${name} failed GraphQL validation: ${validation.map((e) => hideValues(e.message ?? "")).join("; ")}`;
  return `${name} failed: HTTP ${status}, ${errors.length} errors`;
}
