// The Tiger Cloud services of the cloud target, through the Tiger Cloud REST API.
//
// The tests share a project with services that other people use. So every service that the tests
// create has a name that starts with PREFIX, and deleteService refuses all other services. It is
// the only function that deletes a service.

export const API = "https://console.cloud.tigerdata.com/public/api/v1";
export const PREFIX = "docs-ci-";

// The smallest dedicated size, in the region of the CI runners.
const SPEC = { region_code: "us-east-1", cpu_millis: "500", memory_gbs: "2" };

export interface Service {
  service_id: string;
  name: string;
  status: string;
  created: string;
  endpoint?: { host?: string; port?: number };
}

export interface ReplicaSet {
  id: string;
  name: string;
  status: string;
  nodes?: number;
  cpu_millis?: number;
}

export interface Credentials {
  publicKey: string;
  secretKey: string;
  projectId: string;
}

export function readCredentials(env = process.env): Credentials {
  const names = ["TIGER_PUBLIC_KEY", "TIGER_SECRET_KEY", "DOCTEST_PROJECT_ID"];
  const missing = names.filter((name) => !env[name]);
  if (missing.length)
    throw new Error(`the cloud target needs ${missing.join(", ")}`);
  return {
    publicKey: env.TIGER_PUBLIC_KEY!,
    secretKey: env.TIGER_SECRET_KEY!,
    projectId: env.DOCTEST_PROJECT_ID!,
  };
}

export function isTestService(name: string): boolean {
  return name.startsWith(PREFIX) && name.length > PREFIX.length;
}

export function cloudClient(
  credentials: Credentials,
  fetchImpl: typeof fetch = fetch,
) {
  const auth = `Basic ${Buffer.from(`${credentials.publicKey}:${credentials.secretKey}`).toString("base64")}`;
  const base = `${API}/projects/${encodeURIComponent(credentials.projectId)}/services`;

  // An error names the method and the path below the project, never the project or the keys:
  // the logs of the workflow are public.
  async function call<T>(
    method: string,
    path = "",
    body?: unknown,
  ): Promise<T> {
    const where = `${method} services${path}`;
    const response = await fetchImpl(base + path, {
      method,
      headers: {
        authorization: auth,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text.slice(0, 300);
      try {
        const { code, message } = JSON.parse(text);
        if (message) detail = code ? `${code}: ${message}` : message;
      } catch {
        // The body is not JSON. Report the start of it.
      }
      throw new Error(
        `${where} failed with HTTP ${response.status}: ${detail}`,
      );
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  const getService = (id: string) =>
    call<Service>("GET", `/${encodeURIComponent(id)}`);

  async function deleteService(id: string): Promise<void> {
    // Read the name from the API, not from the caller, so a wrong ID cannot delete another service.
    const { name } = await getService(id);
    if (!isTestService(name))
      throw new Error(
        `refused to delete service ${id}: its name "${name}" does not start with "${PREFIX}"`,
      );
    await call<void>("DELETE", `/${encodeURIComponent(id)}`);
  }

  const listReplicaSets = (id: string) =>
    call<ReplicaSet[]>("GET", `/${encodeURIComponent(id)}/replicaSets`);

  // Delete the read replica sets of a test service, and wait until they are gone. The API refuses
  // to delete a service that still has one: "Service cannot be deleted separately".
  async function deleteReplicaSets(
    id: string,
    { timeout = 600_000, interval = 10_000 } = {},
  ): Promise<void> {
    const { name } = await getService(id);
    if (!isTestService(name))
      throw new Error(
        `refused to delete the replica sets of service ${id}: its name "${name}" does not start with "${PREFIX}"`,
      );
    const sets = await listReplicaSets(id);
    for (const set of sets)
      await call<void>(
        "DELETE",
        `/${encodeURIComponent(id)}/replicaSets/${encodeURIComponent(set.id)}`,
      );
    const deadline = Date.now() + timeout;
    while (sets.length && (await listReplicaSets(id)).length) {
      if (Date.now() + interval > deadline)
        throw new Error(
          `the replica sets of service ${id} are still there after ${timeout / 1000} seconds`,
        );
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
  }

  return {
    getService,
    deleteService,
    deleteReplicaSets,

    listServices: () => call<Service[]>("GET"),

    // The read replica sets of a service. The service itself lists none in read_replica_sets.
    listReplicaSets,

    createService(name: string): Promise<Service> {
      if (!isTestService(name))
        throw new Error(
          `a test service needs a name that starts with "${PREFIX}"`,
        );
      return call<Service>("POST", "", {
        name,
        addons: ["time-series"],
        ...SPEC,
      });
    },

    updatePassword: (id: string, password: string) =>
      call<void>("POST", `/${encodeURIComponent(id)}/updatePassword`, {
        password,
      }),

    // Poll the service until it is READY. A new service takes some minutes.
    async waitForReady(
      id: string,
      { timeout = 900_000, interval = 10_000 } = {},
    ): Promise<Service> {
      const deadline = Date.now() + timeout;
      for (;;) {
        const service = await getService(id);
        if (service.status === "READY") return service;
        if (Date.now() + interval > deadline)
          throw new Error(
            `service ${id} is not READY after ${timeout / 1000} seconds; its status is ${service.status}`,
          );
        await new Promise((resolve) => setTimeout(resolve, interval));
      }
    },

    // Delete the test services that are older than maxAge. A cancelled run leaves its service
    // behind. Returns the names of the deleted services.
    async deleteStale(maxAge: number, now = Date.now()): Promise<string[]> {
      const stale = (await call<Service[]>("GET")).filter(
        (s) =>
          isTestService(s.name) &&
          s.status !== "DELETING" &&
          s.status !== "DELETED" &&
          now - Date.parse(s.created) > maxAge,
      );
      for (const service of stale) {
        await deleteReplicaSets(service.service_id);
        await deleteService(service.service_id);
      }
      return stale.map((s) => s.name);
    },
  };
}

export type CloudClient = ReturnType<typeof cloudClient>;
