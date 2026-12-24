// The Tiger Cloud services of the cloud target, through the Tiger Cloud REST API.
//
// The tests share a project with services that other people use. So every service that the tests
// create has a name that starts with PREFIX, and deleteService refuses all other services. It is
// the only function that deletes a service.

export const API = "https://console.cloud.tigerdata.com/public/api/v1";
export const PREFIX = "docs-ci-";

// The smallest dedicated size.
const SIZE = { cpu_millis: "500", memory_gbs: "2" };

// The region of a test service: the region of the CI runners, AWS us-east-1, unless a run asks
// for the Azure region. The region code alone chooses the cloud. The Azure region is the one where
// the project already has an Azure service: a create in az-eastus, the Azure region next to the
// runners, failed with HTTP 500 for this project.
export const AWS_REGION = "us-east-1";
export const AZURE_REGION = "az-germanywestcentral";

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

// The test services that are older than maxAge, and that are not being deleted already.
export function staleServices(services: Service[], maxAge: number, now: number): Service[] {
  return services.filter(
    (s) =>
      isTestService(s.name) &&
      s.status !== "DELETING" &&
      s.status !== "DELETED" &&
      now - Date.parse(s.created) > maxAge,
  );
}

// The services that one run made, which are not being deleted already. Each service that a run
// makes has the tag of the run after the prefix in its name (tests/docs/console/service.ts).
export function servicesOfRun(services: Service[], tag: string): Service[] {
  // An empty or odd tag would select the services of other runs.
  if (!/^[a-z0-9]{6,}$/.test(tag)) throw new Error(`"${tag}" is not the tag of a run`);
  return services.filter(
    (s) =>
      s.name.startsWith(`${PREFIX}${tag}-`) && s.status !== "DELETING" && s.status !== "DELETED",
  );
}

// An error that a later attempt of the same request can fix: no answer, HTTP 429, or HTTP 5xx.
class TransientError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// How long the client repeats a request after a transient error, and how long it waits between
// two attempts. The tests give shorter times.
export interface Retry {
  timeout: number;
  interval: number;
}

export function cloudClient(
  credentials: Credentials,
  fetchImpl: typeof fetch = fetch,
  retry: Retry = { timeout: 120_000, interval: 10_000 },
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
    let response: Response;
    let text: string;
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: {
          authorization: auth,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      text = await response.text();
    } catch (error) {
      // A network error, or no answer in 60 seconds.
      throw new TransientError(`${where} failed: ${String(error)}`);
    }
    if (!response.ok) {
      let detail = text.slice(0, 300);
      try {
        const { code, message } = JSON.parse(text);
        if (message) detail = code ? `${code}: ${message}` : message;
      } catch {
        // The body is not JSON. Report the start of it.
      }
      const message = `${where} failed with HTTP ${response.status}: ${detail}`;
      throw response.status === 429 || response.status >= 500
        ? new TransientError(message)
        : new Error(message);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  // Send a request again after a transient error, until retry.timeout has passed. Any other error
  // stops at once. Use it only for a request that can safely run twice: never for the create.
  async function retrying<T>(request: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + retry.timeout;
    for (;;) {
      try {
        return await request();
      } catch (error) {
        if (
          !(error instanceof TransientError) ||
          Date.now() + retry.interval > deadline
        )
          throw error;
        await sleep(retry.interval);
      }
    }
  }

  const getService = (id: string) =>
    call<Service>("GET", `/${encodeURIComponent(id)}`);

  async function deleteService(id: string): Promise<void> {
    // Read the name from the API, not from the caller, so a wrong ID cannot delete another service.
    // The error does not give the name: the name of another service stays out of the public logs.
    const { name } = await retrying(() => getService(id));
    if (!isTestService(name))
      throw new Error(
        `refused to delete service ${id}: its name does not start with "${PREFIX}"`,
      );
    await retrying(() => call<void>("DELETE", `/${encodeURIComponent(id)}`));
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
        `refused to delete service ${id}: its name does not start with "${PREFIX}"`,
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

  // Delete each service, with its read replica sets first: the API refuses to delete a service
  // that still has one. The HA replicas go with the service. Each service goes on its own and at
  // the same time, so one that fails or is slow does not stop the others. The wait for the
  // replica sets is shorter than the default, so the worst case is about 9 minutes: 5 for the
  // replica sets and 2 for each of the two requests of the delete. Returns the names of the
  // deleted services, and the name and the error of each service that is not deleted. A refusal
  // by the name guard is such an error too.
  async function deleteServices(
    services: Service[],
    { replicaSetTimeout = 300_000 } = {},
  ): Promise<{
    deleted: string[];
    failed: { name: string; error: string }[];
  }> {
    const results = await Promise.allSettled(
      services.map(async (service) => {
        await deleteReplicaSets(service.service_id, { timeout: replicaSetTimeout });
        await deleteService(service.service_id);
      }),
    );
    const deleted: string[] = [];
    const failed: { name: string; error: string }[] = [];
    results.forEach((result, i) => {
      if (result.status === "fulfilled") deleted.push(services[i].name);
      else failed.push({ name: services[i].name, error: String(result.reason) });
    });
    return { deleted, failed };
  }

  return {
    getService,
    deleteService,
    deleteReplicaSets,
    deleteServices,

    listServices: () => call<Service[]>("GET"),

    // The read replica sets of a service. The service itself lists none in read_replica_sets.
    listReplicaSets,

    // The create is sent once: a second create after a lost answer can make a second service.
    createService(name: string, region = AWS_REGION): Promise<Service> {
      if (!isTestService(name))
        throw new Error(
          `a test service needs a name that starts with "${PREFIX}"`,
        );
      return call<Service>("POST", "", {
        name,
        addons: ["time-series"],
        region_code: region,
        ...SIZE,
      });
    },

    // Setting the same password twice does no harm, so the request can run again.
    updatePassword: (id: string, password: string) =>
      retrying(() =>
        call<void>("POST", `/${encodeURIComponent(id)}/updatePassword`, {
          password,
        }),
      ),

    // Poll the service until it is READY. A new service takes some minutes. A transient error
    // does not stop the poll before the timeout.
    async waitForReady(
      id: string,
      { timeout = 900_000, interval = 10_000 } = {},
    ): Promise<Service> {
      const deadline = Date.now() + timeout;
      for (;;) {
        let last: string;
        try {
          const service = await getService(id);
          if (service.status === "READY") return service;
          last = `its status is ${service.status}`;
        } catch (error) {
          if (!(error instanceof TransientError)) throw error;
          last = `the last request failed: ${error.message}`;
        }
        if (Date.now() + interval > deadline)
          throw new Error(
            `service ${id} is not READY after ${timeout / 1000} seconds; ${last}`,
          );
        await sleep(interval);
      }
    },

    // Delete the test services that are older than maxAge. A cancelled run leaves its service
    // behind.
    async deleteStale(maxAge: number, now = Date.now()) {
      return deleteServices(staleServices(await call<Service[]>("GET"), maxAge, now));
    },
  };
}

export type CloudClient = ReturnType<typeof cloudClient>;
