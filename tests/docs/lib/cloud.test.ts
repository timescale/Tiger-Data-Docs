import { expect, test } from "@playwright/test";
import {
  cloudClient,
  readCredentials,
  type Service,
  servicesOfRun,
  staleServices,
} from "./cloud.ts";

const credentials = {
  publicKey: "test-public",
  secretKey: "test-secret",
  projectId: "test-project",
};

type Reply = { status: number; body?: unknown } | "network error";

// A fetch that answers from a table of "METHOD /path" keys and records each request. A list of
// replies answers the requests in turn, and its last reply answers all later requests.
function stubFetch(replies: Record<string, Reply | Reply[]>) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace(
      /^.*\/projects\/test-project\/services/,
      "",
    );
    const key = `${init?.method} ${path || "/"}`;
    const turn = calls.filter((call) => call === key).length;
    calls.push(key);
    const entry = replies[key];
    const reply = Array.isArray(entry)
      ? entry[Math.min(turn, entry.length - 1)]
      : entry;
    if (!reply) throw new Error(`unexpected request ${key}`);
    if (reply === "network error") throw new TypeError("fetch failed");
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
  const error = await client.deleteService("svc1").catch((e: Error) => e);
  expect(String(error)).toContain(
    'refused to delete service svc1: its name does not start with "docs-ci-"',
  );
  // The name of another service stays out of the public logs.
  expect(String(error)).not.toContain("production-db");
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

// Short retry times, so the tests do not wait.
const retry = { timeout: 1_000, interval: 1 };

test("waitForReady polls on after a network error, HTTP 503 and HTTP 429", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": [
      "network error",
      { status: 503, body: "Service Unavailable" },
      { status: 429, body: { message: "slow down" } },
      { status: 200, body: service({ status: "QUEUED" }) },
      { status: 200, body: service({}) },
    ],
  });
  const ready = await cloudClient(credentials, fetchImpl).waitForReady("svc1", {
    interval: 1,
  });
  expect(ready.status).toBe("READY");
  expect(calls).toEqual(Array(5).fill("GET /svc1"));
});

test("waitForReady stops at once on a client error that is not HTTP 429", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": { status: 404, body: { message: "service not found" } },
  });
  await expect(
    cloudClient(credentials, fetchImpl).waitForReady("svc1", { interval: 1 }),
  ).rejects.toThrow(
    "GET services/svc1 failed with HTTP 404: service not found",
  );
  expect(calls).toEqual(["GET /svc1"]);
});

test("waitForReady gives the last error when the API fails until the timeout", async () => {
  const { fetchImpl } = stubFetch({ "GET /svc1": { status: 502, body: "" } });
  await expect(
    cloudClient(credentials, fetchImpl).waitForReady("svc1", {
      timeout: 30,
      interval: 10,
    }),
  ).rejects.toThrow(
    "service svc1 is not READY after 0.03 seconds; the last request failed: GET services/svc1 failed with HTTP 502",
  );
});

test("updatePassword sends the request again after a transient error, but not after HTTP 400", async () => {
  const { calls, fetchImpl } = stubFetch({
    "POST /svc1/updatePassword": [
      "network error",
      { status: 500, body: "" },
      { status: 204 },
    ],
    "POST /svc2/updatePassword": {
      status: 400,
      body: { message: "password too short" },
    },
  });
  const client = cloudClient(credentials, fetchImpl, retry);
  await client.updatePassword("svc1", "secret");
  expect(calls).toEqual(Array(3).fill("POST /svc1/updatePassword"));
  await expect(client.updatePassword("svc2", "x")).rejects.toThrow(
    "POST services/svc2/updatePassword failed with HTTP 400: password too short",
  );
  expect(calls.filter((c) => c.includes("svc2"))).toHaveLength(1);
});

test("updatePassword stops after the retry timeout", async () => {
  const { fetchImpl } = stubFetch({
    "POST /svc1/updatePassword": { status: 503, body: "" },
  });
  await expect(
    cloudClient(credentials, fetchImpl, {
      timeout: 30,
      interval: 10,
    }).updatePassword("svc1", "secret"),
  ).rejects.toThrow("POST services/svc1/updatePassword failed with HTTP 503");
});

test("deleteService sends the get and the delete again after a transient error", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": ["network error", { status: 200, body: service({}) }],
    "DELETE /svc1": [{ status: 503, body: "" }, { status: 202 }],
  });
  await cloudClient(credentials, fetchImpl, retry).deleteService("svc1");
  expect(calls).toEqual([
    "GET /svc1",
    "GET /svc1",
    "DELETE /svc1",
    "DELETE /svc1",
  ]);
});

test("deleteService still refuses another service after a transient error", async () => {
  const { calls, fetchImpl } = stubFetch({
    "GET /svc1": [
      { status: 502, body: "" },
      { status: 200, body: service({ name: "production-db" }) },
    ],
  });
  await expect(
    cloudClient(credentials, fetchImpl, retry).deleteService("svc1"),
  ).rejects.toThrow("refused to delete service svc1");
  expect(calls).toEqual(["GET /svc1", "GET /svc1"]);
});

test("createService sends the create once, also after a transient error", async () => {
  const { calls, fetchImpl } = stubFetch({
    "POST /": { status: 503, body: "" },
  });
  await expect(
    cloudClient(credentials, fetchImpl, retry).createService("docs-ci-abc"),
  ).rejects.toThrow("POST services failed with HTTP 503");
  expect(calls).toEqual(["POST /"]);
});

test("createService asks for the region of the runners, or the region that the caller gives", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ service_id: "svc1" }), {
      status: 202,
    });
  }) as typeof fetch;
  const client = cloudClient(credentials, fetchImpl, retry);
  await client.createService("docs-ci-abc");
  await client.createService("docs-ci-def", "az-eastus");
  expect(bodies.map((body) => body.region_code)).toEqual([
    "us-east-1",
    "az-eastus",
  ]);
  expect(bodies[1]).toMatchObject({ cpu_millis: "500", memory_gbs: "2" });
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
  const result = await cloudClient(credentials, fetchImpl).deleteStale(
    3 * 3600_000,
    now,
  );
  expect(result).toEqual({ deleted: ["docs-ci-abc"], failed: [] });
  expect(calls).toEqual([
    "GET /",
    "GET /old",
    "GET /old/replicaSets",
    "GET /old",
    "DELETE /old",
  ]);
});

test("deleteStale tries each stale service and reports each one that it could not delete", async () => {
  const old = "2026-01-01T00:00:00Z";
  const { calls, fetchImpl } = stubFetch({
    "GET /": {
      status: 200,
      body: [
        service({ service_id: "s1", name: "docs-ci-one", created: old }),
        service({ service_id: "s2", name: "docs-ci-two", created: old }),
        service({ service_id: "s3", name: "docs-ci-three", created: old }),
      ],
    },
    // The API refuses to delete the first service.
    "GET /s1": { status: 200, body: service({ name: "docs-ci-one" }) },
    "GET /s1/replicaSets": { status: 200, body: [] },
    "DELETE /s1": {
      status: 409,
      body: { code: "CONFLICT", message: "service is busy" },
    },
    // The name changed after the list, so the name guard refuses the second service.
    "GET /s2": { status: 200, body: service({ name: "team-db" }) },
    "GET /s3": { status: 200, body: service({ name: "docs-ci-three" }) },
    "GET /s3/replicaSets": { status: 200, body: [] },
    "DELETE /s3": { status: 202 },
  });
  const result = await cloudClient(credentials, fetchImpl).deleteStale(
    3 * 3600_000,
    Date.parse("2026-01-01T12:00:00Z"),
  );
  expect(result.deleted).toEqual(["docs-ci-three"]);
  expect(result.failed).toEqual([
    {
      name: "docs-ci-one",
      error: expect.stringContaining(
        "DELETE services/s1 failed with HTTP 409: CONFLICT: service is busy",
      ),
    },
    {
      name: "docs-ci-two",
      error: expect.stringContaining(
        'refused to delete service s2: its name does not start with "docs-ci-"',
      ),
    },
  ]);
  expect(JSON.stringify(result)).not.toContain("team-db");
  // The services go at the same time, so the order of the requests can change.
  expect([...calls].sort()).toEqual(
    [
      "GET /",
      "GET /s1",
      "GET /s1/replicaSets",
      "GET /s1",
      "DELETE /s1",
      "GET /s2",
      "GET /s3",
      "GET /s3/replicaSets",
      "GET /s3",
      "DELETE /s3",
    ].sort(),
  );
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
  ).rejects.toThrow("refused to delete service svc1");
  expect(calls).toEqual(["GET /svc1"]);
});

test("staleServices takes the old test services that are not being deleted", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const services = [
    service({ service_id: "old", created: "2026-01-01T06:00:00Z" }),
    service({ service_id: "new", created: "2026-01-01T11:00:00Z" }),
    service({ service_id: "gone", created: "2026-01-01T06:00:00Z", status: "DELETING" }),
    service({ service_id: "other", name: "team-db", created: "2025-01-01T00:00:00Z" }),
  ];
  expect(staleServices(services, 3 * 3600_000, now).map((s) => s.service_id)).toEqual(["old"]);
});

test("servicesOfRun takes the services with the tag of the run only", () => {
  const services = [
    service({ service_id: "main", name: "docs-ci-a1b2c3d4-0f1e" }),
    service({ service_id: "fork", name: "docs-ci-a1b2c3d4-9a8b" }),
    service({ service_id: "going", name: "docs-ci-a1b2c3d4-7777", status: "DELETING" }),
    service({ service_id: "other-run", name: "docs-ci-ffffffff-0f1e" }),
    service({ service_id: "old-style", name: "docs-ci-a1b2c3d4" }),
    service({ service_id: "team", name: "a1b2c3d4-db" }),
  ];
  expect(servicesOfRun(services, "a1b2c3d4").map((s) => s.service_id)).toEqual(["main", "fork"]);
  // An empty tag would take the services of each run.
  expect(() => servicesOfRun(services, "")).toThrow('"" is not the tag of a run');
  expect(() => servicesOfRun(services, "a1-b2")).toThrow('"a1-b2" is not the tag of a run');
});

test("deleteServices goes on after a service that fails, and reports each failure", async () => {
  const { calls, fetchImpl } = stubFetch({
    // The first service is gone from the API: its check fails.
    "GET /bad": { status: 404, body: { code: "NOT_FOUND", message: "no service" } },
    "GET /good": { status: 200, body: service({ service_id: "good", name: "docs-ci-good" }) },
    "GET /good/replicaSets": { status: 200, body: [] },
    "DELETE /good": { status: 202 },
  });
  const result = await cloudClient(credentials, fetchImpl, retry).deleteServices([
    service({ service_id: "bad", name: "docs-ci-bad" }),
    service({ service_id: "good", name: "docs-ci-good" }),
  ]);
  expect(result.deleted).toEqual(["docs-ci-good"]);
  expect(result.failed).toEqual([
    {
      name: "docs-ci-bad",
      error: "Error: GET services/bad failed with HTTP 404: NOT_FOUND: no service",
    },
  ]);
  expect(calls).toContain("DELETE /good");
});

