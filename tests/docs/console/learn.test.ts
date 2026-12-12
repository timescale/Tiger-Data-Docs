import { expect, test } from "@playwright/test";
import {
  invitesOfTest,
  type IpList,
  ipLists,
  isLeftoverList,
  learnAnswer,
  type MadeByTest,
} from "./learn.ts";

const ADDRESSES = { invite: "invitee@example.com", role: "member@example.com" };
const fresh = (): MadeByTest => ({
  accessKeys: [],
  listIds: [],
  leftoverListIds: [],
  inviteIds: [],
  serviceIds: [],
  credentials: [],
  invited: false,
  invitesBefore: [],
  member: { userId: "", roleBefore: "" },
});
const learn = (
  made: MadeByTest,
  operationName: string,
  data: unknown,
  variables: Record<string, unknown> = {},
  errors?: unknown[],
) =>
  learnAnswer(
    made,
    ADDRESSES,
    { operationName, variables },
    { data: data as Record<string, never>, errors },
  );

// The shape of the read of calls.ts, which the default test of the members page reads live.
const INVITES = {
  getProjectInvites: [
    { id: "inv-1", email: " Invitee@Example.com " },
    { id: 42, email: "someone@example.com" },
  ],
};

test("learns the invitations to the configured address only after the test invites", () => {
  const made = fresh();
  learn(made, "GetProjectInvites", INVITES);
  expect(made.inviteIds, "before the invite").toEqual([]);
  made.invited = true;
  learn(made, "GetProjectInvites", INVITES);
  learn(made, "GetProjectInvites", INVITES);
  expect(made.inviteIds, "once, and the address in any case").toEqual([
    "inv-1",
  ]);
});

test("does not take the answer of the invite as an ID", () => {
  const made = fresh();
  made.invited = true;
  learn(made, "InviteProjectMember", { inviteProjectMember: "invited" });
  learn(made, "InviteProjectMember", { inviteProjectMember: 7 });
  expect(made.inviteIds).toEqual([]);
});

test("learns the configured member and the role before, never the owner", () => {
  const made = fresh();
  const members = (role: string) => ({
    getProjectMembers: [
      {
        userId: "u-owner",
        rbacRole: "OWNER",
        user: { email: "member@example.com" },
      },
      {
        userId: "u-member",
        rbacRole: role,
        user: { email: "Member@example.com" },
      },
    ],
  });
  learn(made, "GetProjectMembers", members("DEVELOPER"));
  learn(made, "GetProjectMembers", members("VIEWER"));
  expect(made.member).toEqual({ userId: "u-member", roleBefore: "DEVELOPER" });
});

test("learns a credential, its new name and its delete, and ignores an answer with errors", () => {
  const made = fresh();
  learn(made, "CreatePATRecord", {
    createPATRecord: { clientCredentials: { accessKey: "KEY1" }, name: "" },
  });
  learn(
    made,
    "RenamePATRecord",
    { renamePATRecord: null },
    {
      accessKey: "KEY1",
      newName: "docs-ci-run-key1",
    },
  );
  learn(
    made,
    "DeletePATRecord",
    { deletePATRecord: true },
    { accessKey: "KEY1" },
    [{ message: "no" }],
  );
  expect(made.accessKeys).toEqual(["KEY1"]);
  expect(made.credentials).toEqual([
    { accessKey: "KEY1", name: "docs-ci-run-key1", deleted: false },
  ]);
  learn(
    made,
    "DeletePATRecord",
    { deletePATRecord: null },
    { accessKey: "KEY1" },
  );
  expect(made.credentials[0].deleted).toBe(true);
});

test("learns a new allow list, not a change of a list", () => {
  const made = fresh();
  learn(made, "ConfigureIPAllowList", { configureIPAllowList: { listId: 41 } });
  learn(
    made,
    "ConfigureIPAllowList",
    { configureIPAllowList: { listId: 41 } },
    {
      listId: 41,
    },
  );
  // A read of the lists teaches nothing: only the spec finds a list of an earlier run.
  learn(made, "GetAllIpAllowList", {
    getIPAllowLists: [
      { listId: 9, description: "docs-ci-0000abcd", cidrBlocks: [] },
    ],
  });
  expect(made.listIds).toEqual([41]);
  expect(made.leftoverListIds).toEqual([]);
});

test("learns the service of the wizard and a fork, once each, and no service from an answer with errors", () => {
  const made = fresh();
  const created = (id: unknown) => ({ createService: { service: { id } } });
  learn(made, "CreateService", created("wizard1"));
  learn(made, "CreateServiceFork", created("fork1"));
  learn(made, "CreateServiceFork", created("fork1"));
  learn(made, "CreateService", created("bad1"), {}, [{ message: "no" }]);
  learn(made, "CreateService", created(7));
  learn(made, "CreateService", created(""));
  learn(made, "CreateService", { createService: null });
  // Another mutation with the same answer field is not a new service.
  learn(made, "UpdateService", created("other1"));
  expect(made.serviceIds).toEqual(["wizard1", "fork1"]);
});

test("never takes an invitation that existed before the test invited", () => {
  const made = fresh();
  made.invitesBefore = ["inv-old"];
  made.invited = true;
  learn(made, "GetProjectInvites", {
    getProjectInvites: [
      { id: "inv-old", email: "invitee@example.com" },
      { id: "inv-new", email: "invitee@example.com" },
    ],
  });
  expect(made.inviteIds).toEqual(["inv-new"]);
});

test("reads an IP allow list without services, as Console gives it, as a list with no services", () => {
  expect(
    ipLists({
      getIPAllowLists: [
        // A list after the test detaches it: Console gives null, not [].
        {
          listId: 41,
          description: "docs-ci-0000",
          cidrBlocks: ["203.0.113.0/24"],
          associatedServices: null,
          created: "2026-01-01T00:00:00Z",
        },
        {
          listId: 42,
          description: "office",
          cidrBlocks: ["10.0.0.0/8"],
          associatedServices: ["svc1"],
        },
        // Each field that is missing or null.
        { listId: 43, description: null, cidrBlocks: null },
        null,
      ],
    }),
  ).toEqual([
    {
      listId: 41,
      description: "docs-ci-0000",
      cidrBlocks: ["203.0.113.0/24"],
      associatedServices: [],
    },
    {
      listId: 42,
      description: "office",
      cidrBlocks: ["10.0.0.0/8"],
      associatedServices: ["svc1"],
    },
    { listId: 43, description: "", cidrBlocks: [], associatedServices: [] },
    { listId: NaN, description: "", cidrBlocks: [], associatedServices: [] },
  ]);
  // A project with no list.
  expect(ipLists({ getIPAllowLists: null })).toEqual([]);
  expect(ipLists({})).toEqual([]);
});

test("a list of an earlier run has a test name, the documentation range only, and no service but the run's", () => {
  const RUN = "svc-run";
  const list = (more: Partial<IpList> = {}): IpList => ({
    listId: 9,
    description: "docs-ci-0000abcd",
    cidrBlocks: ["203.0.113.0/24"],
    associatedServices: [],
    ...more,
  });
  // The list that a failed teardown leaves: detached, as Console gives it, with null.
  const [detached] = ipLists({
    getIPAllowLists: [
      {
        listId: 9,
        description: "docs-ci-0000abcd",
        cidrBlocks: ["203.0.113.0/24"],
        associatedServices: null,
      },
    ],
  });
  expect(isLeftoverList(detached, RUN)).toBe(true);
  expect(isLeftoverList(list(), RUN)).toBe(true);
  expect(isLeftoverList(list({ associatedServices: [RUN] }), RUN)).toBe(true);
  // Each list that the test must not touch.
  const never: [string, IpList, string][] = [
    ["someone else's name", list({ description: "office" }), RUN],
    ["the prefix alone", list({ description: "docs-ci-" }), RUN],
    ["the prefix in other case", list({ description: "DOCS-CI-0000" }), RUN],
    ["the prefix not first", list({ description: " docs-ci-0000" }), RUN],
    ["no name", list({ description: "" }), RUN],
    ["no range", list({ cidrBlocks: [] }), RUN],
    ["another range", list({ cidrBlocks: ["10.0.0.0/8"] }), RUN],
    ["a part of the range", list({ cidrBlocks: ["203.0.113.0/25"] }), RUN],
    [
      "the range and another range",
      list({ cidrBlocks: ["203.0.113.0/24", "0.0.0.0/0"] }),
      RUN,
    ],
    [
      "the range two times",
      list({ cidrBlocks: ["203.0.113.0/24", "203.0.113.0/24"] }),
      RUN,
    ],
    ["another service", list({ associatedServices: ["svc-other"] }), RUN],
    [
      "the run's service and another service",
      list({ associatedServices: [RUN, "svc-other"] }),
      RUN,
    ],
    ["a service, and no run's service", list({ associatedServices: [""] }), ""],
    ["no ID", list({ listId: NaN }), RUN],
  ];
  for (const [why, candidate, serviceId] of never)
    expect(isLeftoverList(candidate, serviceId), why).toBe(false);
});

test("the invitations of the test are the ones that did not exist before", () => {
  expect(invitesOfTest(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
  expect(invitesOfTest(["b"], ["b"])).toEqual([]);
  expect(invitesOfTest([], [])).toEqual([]);
});
