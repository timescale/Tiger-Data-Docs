import { expect, test } from "@playwright/test";
import { callBody } from "./calls.ts";
import { type Allowance, DOC_RANGE, type Made, refusal } from "./guard.ts";

const API = "https://console.cloud.tigerdata.com/api";
const call = (operation: object) => JSON.stringify(operation);
const query = (operationName: string, variables = {}) =>
  call({ operationName, variables, query: `query ${operationName} { x }` });
// The test made the credential KEYOURS, the list 41 and the invitation inv-ours. The list 77 is a
// list of an earlier run.
const made = (more: Partial<Made> = {}): Made => ({
  accessKeys: ["KEYOURS"],
  listIds: [41],
  leftoverListIds: [77],
  inviteIds: ["inv-ours"],
  serviceIds: [],
  ...more,
});
// An allowance for the run's service ours000001 in the project proj000001.
const allow = (
  mutations: string[],
  more: Partial<Allowance> = {},
): Allowance => ({
  mutations,
  replicaSetOnly: [],
  newService: [],
  serviceId: "ours000001",
  replicaSetIds: [],
  projectId: "proj000001",
  made: made(),
  inviteEmail: "invitee@example.com",
  roleUserId: "user-member",
  ...more,
});
const mutation = (operationName: string, variables = {}) =>
  call({
    operationName,
    variables,
    query: `fragment F on T { id }\nmutation ${operationName}($v: ID!) { x }`,
  });

test("lets a read through", () => {
  expect(refusal("GET", `${API}/anything`, null)).toBeUndefined();
  expect(
    refusal("POST", `${API}/query`, query("GetAllServices")),
  ).toBeUndefined();
});

test("lets SQL Editor act on the run's own service and its replica sets only", () => {
  const allowance = allow([], { replicaSetIds: ["replica0001"] });
  // The bodies of the Console bundle.
  const bodies = (serviceId: string): [string, object][] => [
    ["createSession", { projectId: "proj000001", serviceId }],
    ["sessionEvents", { projectId: "proj000001", serviceId, sessionId: "s1" }],
    [
      "executeSessionQuery",
      {
        persist: false,
        projectId: "proj000001",
        query: "SELECT 1",
        runId: "r1",
        serviceId,
        sessionId: "s1",
        statements: ["SELECT 1"],
        stream: true,
        timeout: 60,
      },
    ],
    ["arrowResults", { projectId: "proj000001", runId: "r1", serviceId }],
  ];
  const send = (path: string, body: object) =>
    refusal("POST", `${API}/${path}`, JSON.stringify(body), allowance);
  for (const serviceId of ["ours000001", "replica0001"])
    for (const [path, body] of bodies(serviceId))
      expect(send(path, body), path).toBeUndefined();
  for (const [path, body] of bodies("other00001"))
    expect(send(path, body)).toBe(
      `POST /api/${path} for a service that is not the run's own`,
    );
  // A body that names the run's service and another service at any depth.
  expect(
    send("createSession", {
      serviceId: "ours000001",
      target: { serviceId: "other00001" },
    }),
  ).toBe("POST /api/createSession for a service that is not the run's own");
  // A body with no service ID names its keys, never their values.
  expect(
    send("createSession", { projectId: "proj000001", target: "secret-value" }),
  ).toBe(
    "POST /api/createSession with no service ID (keys: projectId, target)",
  );
  expect(refusal("POST", `${API}/executeSessionQuery`, "{}")).toBe(
    "POST /api/executeSessionQuery with no service ID (keys: )",
  );
  expect(send("arrowResults", ["x"])).toBe(
    "POST /api/arrowResults with no service ID (keys: 0)",
  );
  expect(refusal("POST", `${API}/createSession`, "not json")).toBe(
    "POST /api/createSession that is not JSON",
  );
});

test("lets SQL Editor act on a service that the same test made, as the wizard spec does", () => {
  // The wizard spec has no service of the run. Console told the test the ID of its new service.
  const wizard = (serviceIds: string[]) =>
    allow([], { serviceId: "", made: made({ serviceIds }) });
  const session = (serviceId: string, serviceIds: string[]) =>
    refusal(
      "POST",
      `${API}/createSession`,
      JSON.stringify({ projectId: "proj000001", serviceId }),
      wizard(serviceIds),
    );
  const refused =
    "POST /api/createSession for a service that is not the run's own";
  expect(session("wizard0001", ["wizard0001"])).toBeUndefined();
  // Before Console gives the ID, and for any other service, the call does not pass.
  expect(session("wizard0001", [])).toBe(refused);
  expect(session("other00001", ["wizard0001"])).toBe(refused);
  expect(session("", ["wizard0001"])).toBe(refused);
  // A body that names the new service and another service does not pass.
  expect(
    refusal(
      "POST",
      `${API}/executeQuery`,
      JSON.stringify({
        serviceId: "wizard0001",
        target: { serviceId: "other00001" },
      }),
      wizard(["wizard0001"]),
    ),
  ).toBe("POST /api/executeQuery for a service that is not the run's own");
  // A service that the test made does not let a mutation through: the mutation rules stay.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      mutation("PauseService", { serviceId: "wizard0001" }),
      allow(["PauseService"], { made: made({ serviceIds: ["wizard0001"] }) }),
    ),
  ).toBe("mutation PauseService for a service that is not the run's own");
});

test("lets through the mutation that saves the layout of the page", () => {
  expect(
    refusal("POST", `${API}/query`, mutation("UpdateUser", { uiState: "{}" })),
  ).toBeUndefined();
});

test("refuses every other mutation", () => {
  expect(
    refusal("POST", `${API}/query`, mutation("CreatePATRecord", { name: "x" })),
  ).toBe("mutation CreatePATRecord");
  // The allowed name with other variables is not the same call.
  expect(
    refusal("POST", `${API}/query`, mutation("UpdateUser", { name: "x" })),
  ).toBe("mutation UpdateUser");
  // A batch with one mutation in it.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      `[${query("GetUser")},${mutation("DeleteService", { id: "x" })}]`,
    ),
  ).toBe("mutation DeleteService");
});

test("lets through a mutation that the spec names, only for the run's own service", () => {
  const allowance = allow(["PauseService"]);
  const pause = (variables: object) =>
    refusal(
      "POST",
      `${API}/query`,
      mutation("PauseService", variables),
      allowance,
    );
  expect(pause({ serviceId: "ours000001", projectId: "p" })).toBeUndefined();
  // At any depth.
  expect(pause({ input: { serviceId: "ours000001" } })).toBeUndefined();
  // Another service, no service, or our service with another one.
  const other = "mutation PauseService for a service that is not the run's own";
  expect(pause({ serviceId: "other00001" })).toBe(other);
  expect(pause({ projectId: "p" })).toBe(other);
  expect(
    pause({ serviceId: "ours000001", targetServiceId: "other00001" }),
  ).toBe(other);
  expect(pause({ serviceIds: ["ours000001", "other00001"] })).toBe(other);
  // A mutation that the spec does not name, also for our service.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      mutation("DeleteService", { serviceId: "ours000001" }),
      allowance,
    ),
  ).toBe("mutation DeleteService");
});

test("lets the import of a file through only when its data names the run's own service", () => {
  // The import of Console sends these mutations, each with one variable, data. The probe recorded
  // the names and the top-level keys only: the rule needs the run's service at any depth in data.
  for (const name of [
    "GeneratePresignedURL",
    "CreateSchema",
    "CreateFileImport",
  ]) {
    const send = (data: object) =>
      refusal(
        "POST",
        `${API}/query`,
        mutation(name, { data }),
        allow(["GeneratePresignedURL", "CreateSchema", "CreateFileImport"]),
      );
    expect(
      send({ projectId: "proj000001", serviceId: "ours000001" }),
    ).toBeUndefined();
    const other = `mutation ${name} for a service that is not the run's own`;
    expect(send({ projectId: "proj000001", serviceId: "other00001" })).toBe(
      other,
    );
    expect(send({ projectId: "proj000001" })).toBe(other);
    expect(
      send({ serviceId: "ours000001", target: { serviceId: "other00001" } }),
    ).toBe(other);
  }
  // Without the allowance of the spec, the mutation does not pass.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      mutation("CreateFileImport", { data: { serviceId: "ours000001" } }),
      allow([]),
    ),
  ).toBe("mutation CreateFileImport");
});

test("lets through a mutation that creates a service only with a test name", () => {
  const allowance = allow(["CreateServiceFork"]);
  const fork = (name: string) =>
    refusal(
      "POST",
      `${API}/query`,
      mutation("CreateServiceFork", {
        name,
        forkConfig: { serviceID: "ours000001", isStandby: true },
      }),
      allowance,
    );
  expect(fork("docs-ci-0000-replica")).toBeUndefined();
  expect(fork("replica-set-docs-ci-0000")).toBe(
    "mutation CreateServiceFork that names a service without the prefix docs-ci-",
  );
});

test("lets through a replica-set-only mutation for a replica set of the run's service, never for the service", () => {
  const allowance = allow(["DeleteService"], {
    replicaSetOnly: ["DeleteService"],
    replicaSetIds: ["replica0001"],
  });
  const remove = (serviceId: string) =>
    refusal(
      "POST",
      `${API}/query`,
      mutation("DeleteService", { serviceId, projectId: "p" }),
      allowance,
    );
  expect(remove("replica0001")).toBeUndefined();
  expect(remove("ours000001")).toBe(
    "mutation DeleteService for the run's service itself, which the spec allows for a read replica set only",
  );
  expect(remove("other00001")).toBe(
    "mutation DeleteService for a service that is not the run's own",
  );
  // A mutation that is not replica-set-only may still act on the service.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      mutation("ResizeInstance", { serviceId: "ours000001" }),
      allow(["ResizeInstance"], { replicaSetOnly: ["DeleteService"] }),
    ),
  ).toBeUndefined();
});

test("lets through a mutation that creates a new service only with a test name and no other service", () => {
  const allowance = allow(["CreateService"], { newService: ["CreateService"] });
  const create = (variables: object) =>
    refusal(
      "POST",
      `${API}/query`,
      mutation("CreateService", variables),
      allowance,
    );
  expect(
    create({ projectId: "p", name: "docs-ci-0000", regionCode: "us-east-1" }),
  ).toBeUndefined();
  expect(create({ projectId: "p", name: "db-44005" })).toBe(
    "mutation CreateService that names a service without the prefix docs-ci-",
  );
  expect(
    create({
      projectId: "p",
      name: "docs-ci-0000",
      forkConfig: { serviceID: "other00001" },
    }),
  ).toBe("mutation CreateService that names an existing service");
  // Without newService, the mutation must name the run's service, as any other.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      mutation("CreateService", { name: "docs-ci-0000" }),
      allow(["CreateService"]),
    ),
  ).toBe("mutation CreateService for a service that is not the run's own");
});

// Send one mutation with all the project rules allowed, and return the refusal.
const project = (
  name: string,
  variables: object,
  more: Partial<Allowance> = {},
) =>
  refusal(
    "POST",
    `${API}/query`,
    mutation(name, variables),
    allow(
      [
        "CreatePATRecord",
        "RenamePATRecord",
        "DeletePATRecord",
        "ConfigureIPAllowList",
        "BindIPAllowList",
        "UnbindIPAllowList",
        "InviteProjectMember",
        "ResendInviteProjectMember",
        "CancelProjectInvite",
        "UpdateUserRole",
      ],
      more,
    ),
  );
const P = "proj000001";

test("lets through a client credential that the test creates, renames to a test name and deletes", () => {
  expect(
    project("CreatePATRecord", { projectId: P, name: "x1y2" }),
  ).toBeUndefined();
  expect(
    project("CreatePATRecord", { projectId: "proj000002", name: "x" }),
  ).toBe("mutation CreatePATRecord for a project that is not the test project");
  expect(
    project("CreatePATRecord", {
      projectId: P,
      name: "x",
      accessKey: "KEYOTHER",
    }),
  ).toBe(
    "mutation CreatePATRecord with variables other than a name and the project",
  );
  const rename = {
    projectId: P,
    accessKey: "KEYOURS",
    newName: "docs-ci-0000",
  };
  expect(project("RenamePATRecord", rename)).toBeUndefined();
  expect(project("RenamePATRecord", { ...rename, accessKey: "KEYOTHER" })).toBe(
    "mutation RenamePATRecord for a client credential that this test did not create",
  );
  expect(project("RenamePATRecord", { ...rename, newName: "my-key" })).toBe(
    "mutation RenamePATRecord with a name without the prefix docs-ci-",
  );
  expect(
    project("DeletePATRecord", { projectId: P, accessKey: "KEYOURS" }),
  ).toBeUndefined();
  expect(
    project("DeletePATRecord", { projectId: P, accessKey: "KEYOTHER" }),
  ).toBe(
    "mutation DeletePATRecord for a client credential that this test did not create",
  );
  // Without the mutation in the allowance, the rule does not apply.
  expect(
    refusal(
      "POST",
      `${API}/query`,
      mutation("DeletePATRecord", { projectId: P, accessKey: "KEYOURS" }),
      allow([]),
    ),
  ).toBe("mutation DeletePATRecord");
});

test("lets through an IP allow list with a test name and the documentation range, on the run's service only", () => {
  const create = {
    projectId: P,
    cidrBlocks: [DOC_RANGE],
    description: "docs-ci-0000",
  };
  expect(project("ConfigureIPAllowList", create)).toBeUndefined();
  const badCreate =
    "mutation ConfigureIPAllowList that creates a list without a docs-ci- name or with other ranges than the documentation range";
  expect(
    project("ConfigureIPAllowList", { ...create, description: "office" }),
  ).toBe(badCreate);
  expect(
    project("ConfigureIPAllowList", { ...create, cidrBlocks: ["10.0.0.0/8"] }),
  ).toBe(badCreate);
  expect(
    project("ConfigureIPAllowList", {
      ...create,
      cidrBlocks: [DOC_RANGE, "10.0.0.0/8"],
    }),
  ).toBe(badCreate);
  // Delete: the list of the test, no ranges and no name.
  const remove = { projectId: P, listId: 41, cidrBlocks: [], description: "" };
  expect(project("ConfigureIPAllowList", remove)).toBeUndefined();
  const notOurs =
    "for an IP allow list that this test did not create and that is not a list of an earlier run";
  expect(project("ConfigureIPAllowList", { ...remove, listId: 42 })).toBe(
    `mutation ConfigureIPAllowList ${notOurs}`,
  );
  expect(project("ConfigureIPAllowList", { ...create, listId: 41 })).toBe(
    "mutation ConfigureIPAllowList that changes a list instead of deleting it",
  );
  for (const name of ["BindIPAllowList", "UnbindIPAllowList"]) {
    const bind = { projectId: P, serviceId: "ours000001", listId: 41 };
    expect(project(name, bind)).toBeUndefined();
    expect(project(name, { ...bind, serviceId: "other00001" })).toBe(
      `mutation ${name} for a service that is not the run's own`,
    );
  }
  const other = { projectId: P, serviceId: "ours000001", listId: 42 };
  expect(project("BindIPAllowList", other)).toBe(
    "mutation BindIPAllowList for an IP allow list that this test did not create",
  );
  expect(project("UnbindIPAllowList", other)).toBe(
    `mutation UnbindIPAllowList ${notOurs}`,
  );
});

test("lets the test detach a list of an earlier run from the run's service and delete it, nothing else", () => {
  const leftover = { projectId: P, serviceId: "ours000001", listId: 77 };
  const remove = { projectId: P, listId: 77, cidrBlocks: [], description: "" };
  expect(project("UnbindIPAllowList", leftover)).toBeUndefined();
  expect(project("ConfigureIPAllowList", remove)).toBeUndefined();
  // Not from another service, never attached, never changed.
  expect(
    project("UnbindIPAllowList", { ...leftover, serviceId: "other00001" }),
  ).toBe("mutation UnbindIPAllowList for a service that is not the run's own");
  expect(project("BindIPAllowList", leftover)).toBe(
    "mutation BindIPAllowList for an IP allow list that this test did not create",
  );
  for (const change of [
    { cidrBlocks: [DOC_RANGE] },
    { cidrBlocks: ["0.0.0.0/0"] },
    { description: "docs-ci-0000" },
  ])
    expect(project("ConfigureIPAllowList", { ...remove, ...change })).toBe(
      "mutation ConfigureIPAllowList that changes a list instead of deleting it",
    );
  // Without the read that finds it, the list is not the test's to delete.
  const none = { made: made({ leftoverListIds: [] }) };
  expect(project("ConfigureIPAllowList", remove, none)).toBe(
    "mutation ConfigureIPAllowList for an IP allow list that this test did not create and that is not a list of an earlier run",
  );
  expect(project("UnbindIPAllowList", leftover, none)).toBe(
    "mutation UnbindIPAllowList for an IP allow list that this test did not create and that is not a list of an earlier run",
  );
});

test("lets through an invitation to the configured address only, and changes to the invitation of the test", () => {
  const invite = { projectId: P, email: "invitee@example.com", role: "VIEWER" };
  expect(project("InviteProjectMember", invite)).toBeUndefined();
  expect(
    project("InviteProjectMember", { ...invite, email: "someone@example.com" }),
  ).toBe(
    "mutation InviteProjectMember for an address that is not the configured invite address",
  );
  expect(project("InviteProjectMember", { ...invite, role: "ADMIN" })).toBe(
    "mutation InviteProjectMember with another role than Viewer",
  );
  // Without a configured address, no invitation goes out.
  expect(project("InviteProjectMember", invite, { inviteEmail: "" })).toBe(
    "mutation InviteProjectMember for an address that is not the configured invite address",
  );
  for (const name of ["ResendInviteProjectMember", "CancelProjectInvite"]) {
    expect(
      project(name, { projectId: P, inviteId: "inv-ours" }),
    ).toBeUndefined();
    expect(project(name, { projectId: P, inviteId: "inv-other" })).toBe(
      `mutation ${name} for an invitation that this test did not send`,
    );
  }
});

test("lets through a role change for the configured member only, never to Owner", () => {
  const change = { projectId: P, userId: "user-member", role: "VIEWER" };
  expect(project("UpdateUserRole", change)).toBeUndefined();
  expect(project("UpdateUserRole", { ...change, userId: "user-owner" })).toBe(
    "mutation UpdateUserRole for a member who is not the configured member",
  );
  expect(project("UpdateUserRole", { ...change, role: "OWNER" })).toBe(
    "mutation UpdateUserRole that makes a member the owner",
  );
  expect(project("UpdateUserRole", change, { roleUserId: "" })).toBe(
    "mutation UpdateUserRole for a member who is not the configured member",
  );
});

test("checks the calls that the teardowns send themselves as any other call", () => {
  // The bodies of callConsole, with the documents of calls.ts.
  const send = (
    name: Parameters<typeof callBody>[0],
    variables: Record<string, unknown>,
    more: Partial<Allowance> = {},
  ) =>
    refusal(
      "POST",
      `${API}/query`,
      callBody(name, variables),
      allow(
        [
          "DeletePATRecord",
          "CancelProjectInvite",
          "UpdateUserRole",
          "UnbindIPAllowList",
          "ConfigureIPAllowList",
        ],
        more,
      ),
    );
  // The reads change nothing, and pass with no allowance.
  for (const name of [
    "GetPATRecords",
    "GetProjectInvites",
    "GetProjectMembers",
    "GetAllIpAllowList",
  ] as const)
    expect(
      refusal("POST", `${API}/query`, callBody(name, { projectId: P })),
    ).toBeUndefined();
  // The credential, the invitation and the member of the test pass.
  expect(
    send("DeletePATRecord", { accessKey: "KEYOURS", projectId: P }),
  ).toBeUndefined();
  expect(
    send("CancelProjectInvite", { inviteId: "inv-ours", projectId: P }),
  ).toBeUndefined();
  expect(
    send("UpdateUserRole", {
      role: "DEVELOPER",
      projectId: P,
      userId: "user-member",
    }),
  ).toBeUndefined();
  // The list of the test: detach it from the run's service, and delete it.
  expect(
    send("UnbindIPAllowList", {
      projectId: P,
      serviceId: "ours000001",
      listId: 41,
    }),
  ).toBeUndefined();
  expect(
    send("ConfigureIPAllowList", {
      projectId: P,
      listId: 41,
      cidrBlocks: [],
      description: "",
    }),
  ).toBeUndefined();
  // The second list of the allow list spec: a create with a test name and the documentation range
  // only.
  const create = {
    projectId: P,
    cidrBlocks: [DOC_RANGE],
    description: "docs-ci-0000abcd",
  };
  expect(send("ConfigureIPAllowList", create)).toBeUndefined();
  for (const other of [
    { description: "office" },
    { cidrBlocks: ["0.0.0.0/0"] },
    { cidrBlocks: [DOC_RANGE, "10.0.0.0/8"] },
  ])
    expect(send("ConfigureIPAllowList", { ...create, ...other })).toBe(
      "mutation ConfigureIPAllowList that creates a list without a docs-ci- name or with other ranges than the documentation range",
    );
  // A list of an earlier run, with the same calls.
  expect(
    send("UnbindIPAllowList", {
      projectId: P,
      serviceId: "ours000001",
      listId: 77,
    }),
  ).toBeUndefined();
  expect(
    send("ConfigureIPAllowList", {
      projectId: P,
      listId: 77,
      cidrBlocks: [],
      description: "",
    }),
  ).toBeUndefined();
  // Anything else does not.
  expect(
    send("UnbindIPAllowList", {
      projectId: P,
      serviceId: "other00001",
      listId: 41,
    }),
  ).toBe("mutation UnbindIPAllowList for a service that is not the run's own");
  expect(
    send("ConfigureIPAllowList", {
      projectId: P,
      listId: 42,
      cidrBlocks: [],
      description: "",
    }),
  ).toBe(
    "mutation ConfigureIPAllowList for an IP allow list that this test did not create and that is not a list of an earlier run",
  );
  expect(send("DeletePATRecord", { accessKey: "KEYOTHER", projectId: P })).toBe(
    "mutation DeletePATRecord for a client credential that this test did not create",
  );
  expect(
    send("CancelProjectInvite", { inviteId: "inv-other", projectId: P }),
  ).toBe(
    "mutation CancelProjectInvite for an invitation that this test did not send",
  );
  expect(
    send("UpdateUserRole", {
      role: "DEVELOPER",
      projectId: P,
      userId: "user-owner",
    }),
  ).toBe(
    "mutation UpdateUserRole for a member who is not the configured member",
  );
  expect(
    send("UpdateUserRole", {
      role: "OWNER",
      projectId: P,
      userId: "user-member",
    }),
  ).toBe("mutation UpdateUserRole that makes a member the owner");
  // Before the fixture knows the member, no role changes.
  expect(
    send(
      "UpdateUserRole",
      { role: "DEVELOPER", projectId: P, userId: "user-member" },
      { roleUserId: "" },
    ),
  ).toBe(
    "mutation UpdateUserRole for a member who is not the configured member",
  );
  // A call of another project does not pass.
  expect(
    send("CancelProjectInvite", {
      inviteId: "inv-ours",
      projectId: "proj000002",
    }),
  ).toBe(
    "mutation CancelProjectInvite for a project that is not the test project",
  );
});

test("lets a drawer run its statement on the run's own service only", () => {
  const allowance = allow([]);
  const run = (serviceId: string) =>
    refusal(
      "POST",
      `${API}/executeQuery`,
      JSON.stringify({ serviceId, statements: ["SELECT 1"] }),
      allowance,
    );
  expect(run("ours000001")).toBeUndefined();
  expect(run("other00001")).toBe(
    "POST /api/executeQuery for a service that is not the run's own",
  );
});

test("refuses a mutation without a name", () => {
  for (const text of [
    "mutation { deleteService(id: 1) }",
    "mutation($id: ID!) { x }",
  ])
    expect(
      refusal("POST", `${API}/query`, call({ variables: {}, query: text })),
    ).toBe("mutation ");
});

test("refuses a call that it cannot read, and any other write", () => {
  expect(refusal("POST", `${API}/query`, "not json")).toBe(
    "an /api/query call that is not JSON",
  );
  expect(
    refusal("POST", `${API}/query`, call({ operationName: "Hashed" })),
  ).toBe("an /api/query call without its query text (Hashed)");
  expect(refusal("DELETE", `${API}/services/x`, null)).toBe(
    "DELETE /api/services/x",
  );
});
