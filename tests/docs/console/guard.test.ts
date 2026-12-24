import { expect, test } from "@playwright/test";
import { refusal } from "./guard.ts";

const API = "https://console.cloud.tigerdata.com/api";
const call = (operation: object) => JSON.stringify(operation);
const query = (operationName: string, variables = {}) =>
  call({ operationName, variables, query: `query ${operationName} { x }` });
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
