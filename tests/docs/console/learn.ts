// What a test made in the project, as Console tells it in its answers. The page fixture of
// console.ts reads each answer of Console with learnAnswer. The guard reads the Made fields
// (guard.ts), and the teardowns read the rest, to remove what the test made. The IP allow list
// spec also reads the lists of the project here (ipLists), and finds the lists of an earlier run
// (isLeftoverList).

import { isTestService } from "../lib/cloud.ts";
import { DOC_RANGE, type Made } from "./guard.ts";

// What one test made in the project, from the answers of Console to the mutations and queries of
// the page. The guard reads it (guard.ts), and the teardowns read it to remove what the test made.
export interface MadeByTest extends Made {
  credentials: { accessKey: string; name: string; deleted: boolean }[];
  // The spec is about to invite the configured address.
  invited: boolean;
  // The invitations to the configured address that existed before the test invited. They are
  // not the test's: the test never records or cancels them.
  invitesBefore: string[];
  // The configured member: the user ID, and the role before the test. Empty until the Members
  // page loads.
  member: { userId: string; roleBefore: string };
}

type Answer = Record<string, unknown> | undefined;

// The operations whose answers tell what a test made.
export const LEARNED = new Set([
  "CreatePATRecord",
  "RenamePATRecord",
  "DeletePATRecord",
  "ConfigureIPAllowList",
  "CreateService",
  "CreateServiceFork",
  "GetProjectInvites",
  "GetProjectMembers",
]);

// The invitations of the test among the invitations to the address now: the ones that did not
// exist before the test invited.
export function invitesOfTest(now: string[], before: string[]): string[] {
  return now.filter((id) => !before.includes(id));
}

// One IP allow list, as the read GetAllIpAllowList gives it.
export interface IpList {
  listId: number;
  description: string;
  cidrBlocks: string[];
  associatedServices: string[];
}

// The IP allow lists in the data of an answer to GetAllIpAllowList. Console gives null, not an
// empty array, for a list that is attached to no service, and its own code reads each array with
// a default. This function does the same: a missing array is empty. Each read of the lists, by the
// page or by a call, goes through this function.
export function ipLists(data: Record<string, unknown>): IpList[] {
  const array = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : [];
  return array(data.getIPAllowLists).map((item) => {
    const list = (item ?? {}) as Record<string, unknown>;
    return {
      listId: Number(list.listId),
      description: String(list.description ?? ""),
      cidrBlocks: array(list.cidrBlocks).map(String),
      associatedServices: array(list.associatedServices).map(String),
    };
  });
}

// Is the list a leftover of an earlier run of the IP allow list spec? Each of these must be true:
// it has an ID, its name starts with docs-ci-, its ranges are the documentation range only, and it
// is attached to no service or to the run's own service only. Such a list is an object of the
// tests by its name, and it lets no real network in. The spec deletes it, and the guard lets the
// delete through for it only (Made.leftoverListIds in guard.ts).
export function isLeftoverList(list: IpList, serviceId: string): boolean {
  return (
    Number.isInteger(list.listId) &&
    isTestService(list.description) &&
    list.cidrBlocks.length === 1 &&
    list.cidrBlocks[0] === DOC_RANGE &&
    list.associatedServices.every((id) => serviceId !== "" && id === serviceId)
  );
}

// One answer of Console to one operation. A mutation that returns no object, such as a rename,
// succeeds when its answer has no errors.
export type LearnedAnswer =
  | { data?: Record<string, never>; errors?: unknown[] }
  | undefined;

// Read one answer into `made`. An unknown shape changes nothing: then the guard refuses the next
// mutation on the object, and the test fails with the name of that mutation.
export function learnAnswer(
  made: MadeByTest,
  addresses: { invite: string; role: string },
  op: { operationName?: string; variables?: Record<string, unknown> },
  answer: LearnedAnswer,
): void {
  if (!answer || answer.errors?.length) return;
  const data = answer.data ?? {};
  const vars = op.variables ?? {};
  const same = (a: unknown, b: string) =>
    typeof a === "string" && b !== "" && a.trim().toLowerCase() === b;
  switch (op.operationName) {
    case "CreatePATRecord": {
      const record = data.createPATRecord as Answer;
      const key = (record?.clientCredentials as Answer)?.accessKey;
      if (typeof key === "string" && !made.accessKeys.includes(key)) {
        made.accessKeys.push(key);
        made.credentials.push({
          accessKey: key,
          name: String(record?.name ?? vars.name ?? ""),
          deleted: false,
        });
      }
      break;
    }
    case "RenamePATRecord":
      for (const credential of made.credentials)
        if (credential.accessKey === vars.accessKey)
          credential.name = String(vars.newName);
      break;
    case "DeletePATRecord":
      for (const credential of made.credentials)
        if (credential.accessKey === vars.accessKey) credential.deleted = true;
      break;
    case "ConfigureIPAllowList": {
      const listId = (data.configureIPAllowList as Answer)?.listId;
      // Only a create sends no listId.
      if (vars.listId == null && typeof listId === "number")
        made.listIds.push(listId);
      break;
    }
    // The wizard sends CreateService, and the fork page sends CreateServiceFork. The two answers
    // have the same shape (the Console bundle). The guard lets each through only with a docs-ci-
    // name.
    case "CreateService":
    case "CreateServiceFork": {
      const id = ((data.createService as Answer)?.service as Answer)?.id;
      if (typeof id === "string" && id && !made.serviceIds.includes(id))
        made.serviceIds.push(id);
      break;
    }
    case "GetProjectInvites": {
      const invites = (data.getProjectInvites ?? []) as Answer[];
      // The spec sets `invited` just before it invites (security-members.spec.ts). From then on,
      // each invitation to the address that did not exist before is the test's.
      if (made.invited)
        for (const id of invitesOfTest(
          invites
            .filter((invite) => same(invite?.email, addresses.invite))
            .map((invite) => String(invite?.id)),
          made.invitesBefore,
        ))
          if (!made.inviteIds.includes(id)) made.inviteIds.push(id);
      break;
    }
    case "GetProjectMembers":
      for (const member of (data.getProjectMembers ?? []) as Answer[]) {
        const user = member?.user as Answer;
        // Never the owner: the guard then refuses each role change.
        if (!same(user?.email, addresses.role) || member?.rbacRole === "OWNER")
          continue;
        made.member.userId = String(member?.userId ?? "");
        made.member.roleBefore ||= String(member?.rbacRole ?? "");
      }
      break;
  }
}
