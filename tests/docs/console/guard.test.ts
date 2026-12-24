import { expect, test } from "@playwright/test";
import { type Allowance, refusal } from "./guard.ts";

const API = "https://console.cloud.tigerdata.com/api";
const call = (operation: object) => JSON.stringify(operation);
const query = (operationName: string, variables = {}) =>
  call({ operationName, variables, query: `query ${operationName} { x }` });
// An allowance for the run's service ours000001.
const allow = (
  mutations: string[],
  more: Partial<Allowance> = {},
): Allowance => ({
  mutations,
  replicaSetOnly: [],
  newService: [],
  serviceId: "ours000001",
  replicaSetIds: [],
  ...more,
});
const mutation = (operationName: string, variables = {}) =>
  call({
    operationName,
    variables,
    query: `fragment F on T { id }\nmutation ${operationName}($v: ID!) { x }`,
  });

test("lets a read and the SQL editor through", () => {
  expect(refusal("GET", `${API}/anything`, null)).toBeUndefined();
  expect(
    refusal("POST", `${API}/query`, query("GetAllServices")),
  ).toBeUndefined();
  expect(refusal("POST", `${API}/executeSessionQuery`, "{}")).toBeUndefined();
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
