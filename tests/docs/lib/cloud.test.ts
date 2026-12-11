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
    "DELETE /old": { status: 202 },
  });
  const result = await cloudClient(credentials, fetchImpl).deleteStale(
    3 * 3600_000,
    now,
  );
  expect(result).toEqual({ deleted: ["docs-ci-abc"], failed: [] });
  expect(calls).toEqual(["GET /", "GET /old", "DELETE /old"]);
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
    "DELETE /s1": {
      status: 409,
      body: { code: "CONFLICT", message: "service is busy" },
    },
    // The name changed after the list, so the name guard refuses the second service.
    "GET /s2": { status: 200, body: service({ name: "team-db" }) },
    "GET /s3": { status: 200, body: service({ name: "docs-ci-three" }) },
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
  expect(calls).toEqual([
    "GET /",
    "GET /s1",
    "DELETE /s1",
    "GET /s2",
    "GET /s3",
    "DELETE /s3",
  ]);
});

test("readCredentials names each missing variable", () => {
  expect(() => readCredentials({ TIGER_PUBLIC_KEY: "x" })).toThrow(
    "the cloud target needs TIGER_SECRET_KEY, DOCTEST_PROJECT_ID",
  );
});
