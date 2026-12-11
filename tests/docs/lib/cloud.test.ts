import { expect, test } from "@playwright/test";
import { cloudClient, readCredentials, type Service } from "./cloud.ts";

const credentials = {
  publicKey: "test-public",
  secretKey: "test-secret",
  projectId: "test-project",
};

type Reply = { status: number; body?: unknown };

// A fetch that answers from a table of "METHOD /path" keys and records each request.
function stubFetch(replies: Record<string, Reply>) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace(
      /^.*\/projects\/test-project\/services/,
      "",
    );
    const key = `${init?.method} ${path || "/"}`;
    calls.push(key);
    const reply = replies[key];
    if (!reply) throw new Error(`unexpected request ${key}`);
    const text =
      reply.body === undefined
        ? ""
        : typeof reply.body === "string"
          ? reply.body
          : JSON.stringify(reply.body);
    return new Response(text || null, { status: reply.status });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const service = (fields: Partial<Service>): Service => ({
  service_id: "svc1",
  name: "docs-ci-abc",
  status: "READY",
  created: "2026-01-01T00:00:00Z",
  ...fields,
});

test("deleteService refuses a service whose name does not start with docs-ci-", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": { status: 200, body: service({ name: "production-db" }) },
  });
  const client = cloudClient(credentials, fetchImpl);
  await expect(client.deleteService("svc1")).rejects.toThrow(
    'refused to delete service svc1: its name "production-db" does not start with "docs-ci-"',
  );
  expect(calls).toEqual(["GET /svc1"]);
});

test("deleteService refuses the bare prefix as a name", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": { status: 200, body: service({ name: "docs-ci-" }) },
  });
  await expect(
    cloudClient(credentials, fetchImpl).deleteService("svc1"),
  ).rejects.toThrow("refused to delete");
  expect(calls).toEqual(["GET /svc1"]);
});

test("deleteService reads the name from the API, then deletes a test service", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": { status: 200, body: service({}) },
    "DELETE /svc1": { status: 202 },
  });
  await cloudClient(credentials, fetchImpl).deleteService("svc1");
  expect(calls).toEqual(["GET /svc1", "DELETE /svc1"]);
});

test("createService refuses a name without the prefix", () => {
  const { calls, fetchImpl } = stubFetch({});
  expect(() =>
    cloudClient(credentials, fetchImpl).createService("my-db"),
  ).toThrow('a test service needs a name that starts with "docs-ci-"');
  expect(calls).toEqual([]);
});

test("an API error gives the status and the message, but not the keys or the project", async () => {
  const { fetchImpl } = stubFetch({
    "GET /svc1": {
      status: 401,
      body: { code: "UNAUTHORIZED", message: "invalid credentials" },
    },
    "GET /svc2": { status: 502, body: "<html>Bad gateway</html>" },
  });
  const client = cloudClient(credentials, fetchImpl);
  const error = await client.getService("svc1").catch((e: Error) => e);
  expect(String(error)).toContain(
    "GET services/svc1 failed with HTTP 401: UNAUTHORIZED: invalid credentials",
  );
  for (const secret of ["test-public", "test-secret", "test-project"])
    expect(String(error)).not.toContain(secret);
  await expect(client.getService("svc2")).rejects.toThrow(
    "GET services/svc2 failed with HTTP 502: <html>Bad gateway</html>",
  );
});

test("the requests use HTTP basic auth with the two keys", async () => {
  let header = "";
  const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
    header = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;
  await cloudClient(credentials, fetchImpl).listServices();
  expect(header).toBe(
    `Basic ${Buffer.from("test-public:test-secret").toString("base64")}`,
  );
});

test("waitForReady stops at the timeout and gives the last status", async () => {
  const { fetchImpl } = stubFetch({
    "GET /svc1": { status: 200, body: service({ status: "QUEUED" }) },
  });
  await expect(
    cloudClient(credentials, fetchImpl).waitForReady("svc1", {
      timeout: 30,
      interval: 10,
    }),
  ).rejects.toThrow(
    "service svc1 is not READY after 0.03 seconds; its status is QUEUED",
  );
});

test("deleteStale deletes only the old test services", async () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const { calls, fetchImpl } = stubFetch({
    "GET /": {
      status: 200,
      body: [
        service({ service_id: "old", created: "2026-01-01T06:00:00Z" }),
        service({ service_id: "new", created: "2026-01-01T11:00:00Z" }),
        service({
          service_id: "gone",
          created: "2026-01-01T06:00:00Z",
          status: "DELETING",
        }),
        service({
          service_id: "other",
          name: "team-db",
          created: "2025-01-01T00:00:00Z",
        }),
      ],
    },
    "GET /old": { status: 200, body: service({ service_id: "old" }) },
    "GET /old/replicaSets": { status: 200, body: [] },
    "DELETE /old": { status: 202 },
  });
  const deleted = await cloudClient(credentials, fetchImpl).deleteStale(
    3 * 3600_000,
    now,
  );
  expect(deleted).toEqual(["docs-ci-abc"]);
  expect(calls).toEqual([
    "GET /",
    "GET /old",
    "GET /old/replicaSets",
    "GET /old",
    "DELETE /old",
  ]);
});

test("readCredentials names each missing variable", () => {
  expect(() => readCredentials({ TIGER_PUBLIC_KEY: "x" })).toThrow(
    "the cloud target needs TIGER_SECRET_KEY, DOCTEST_PROJECT_ID",
  );
});

test("deleteReplicaSets deletes the replica sets of a test service and waits until they are gone", async () => {
  let listed = 0;
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": { status: 200, body: service({}) },
    "DELETE /svc1/replicaSets/rs1": { status: 202 },
  });
  const withList = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith("/svc1/replicaSets") && init?.method === "GET") {
      calls.push("GET /svc1/replicaSets");
      const body =
        listed++ < 2
          ? [{ id: "rs1", name: "docs-ci-abc-replica", status: "active" }]
          : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }
    return fetchImpl(url, init);
  }) as typeof fetch;
  await cloudClient(credentials, withList).deleteReplicaSets("svc1", {
    interval: 1,
  });
  expect(calls).toEqual([
    "GET /svc1",
    "GET /svc1/replicaSets",
    "DELETE /svc1/replicaSets/rs1",
    "GET /svc1/replicaSets",
    "GET /svc1/replicaSets",
  ]);
});

test("deleteReplicaSets refuses a service whose name does not start with docs-ci-", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": { status: 200, body: service({ name: "team-db" }) },
  });
  await expect(
    cloudClient(credentials, fetchImpl).deleteReplicaSets("svc1"),
  ).rejects.toThrow("refused to delete the replica sets of service svc1");
  expect(calls).toEqual(["GET /svc1"]);
});
