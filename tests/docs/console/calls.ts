// The Console calls that the teardowns send themselves (callConsole in console.ts), so that a
// teardown does not use the controls that its test checks. Each mutation is the document that a
// control of Console sends, from the Console bundle. Each read asks only for the fields that the
// teardown compares. The guard checks each call as any call of the page (guard.ts).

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
