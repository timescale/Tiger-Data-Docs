// The database that the tests run against, and psql.
//
// By default the tests start a TimescaleDB container and run the psql inside it, so the host needs
// only Docker. The container publishes no port. DOCS_TEST_IMAGE sets a different image for the
// container. When DOCS_TEST_PGURL is set, the tests use that server and the psql on the host
// instead, and they start no container.
//
// When DOCS_TEST_TARGET is "cloud", the setup creates a Tiger Cloud service (lib/cloud.ts) and the
// teardown deletes it. The container then runs no server: it only gives psql.

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudClient, PREFIX, readCredentials } from "./cloud.ts";

export type Target = "local" | "cloud";

// The target of the run. Empty or unset is the local target.
export function target(env = process.env): Target {
  const value = env.DOCS_TEST_TARGET || "local";
  if (value !== "local" && value !== "cloud")
    throw new Error(
      `DOCS_TEST_TARGET is "${value}"; use "local", "cloud" or nothing`,
    );
  return value;
}

// The image of the container. The default is the current TimescaleDB release on PostgreSQL 18, the
// major version that a new Tiger Cloud service runs, so the pull request tests and the cloud tests
// agree. The tag publishes linux/amd64 and linux/arm64. An empty DOCS_TEST_IMAGE also gives the default, so a
// workflow can pass an empty input. When you change the default, change the pinned tags in
// .github/workflows/doc-tests-nightly.yml too.
export const IMAGE =
  process.env.DOCS_TEST_IMAGE || "timescale/timescaledb-ha:pg18.7-ts2.32.3";

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function run(
  command: string,
  args: string[],
  input?: string,
  env?: NodeJS.ProcessEnv,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: env ?? process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

const url = () => process.env.DOCS_TEST_PGURL;

export function containerName(env = process.env): string {
  const name = env.DOCS_TEST_CONTAINER;
  if (!name)
    throw new Error(
      "DOCS_TEST_CONTAINER is not set; run the tests with `pnpm test:docs`",
    );
  return name;
}

// The environment of each psql that the harness starts. The time zone is UTC, as on a new Tiger
// Cloud service. A server of your own can use another time zone, and then a time without an offset,
// or an interval of days, selects other rows. libpq sends PGTZ when it connects, so the session
// starts in UTC, also when the server or the database sets another time zone. A SET on the page
// changes it, as it does for a reader.
export const PSQL_ENV = { PGTZ: "UTC" };

// A psql command: the program, its arguments and its environment. `hide` removes from the output
// what must not go to the logs. `files` tells where psql reads a file that \i names: in the
// container of the run, or on this computer.
export interface PsqlCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  hide: (text: string) => string;
  files: "container" | "host";
}

// The psql command for one database on the target of the run.
export function psqlCommand(
  database: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): PsqlCommand {
  const common = ["-X", "-q", "-v", "ON_ERROR_STOP=1", ...args];
  // docker exec copies a variable that `-e NAME` names from its own environment, so no argument
  // holds a value.
  const names = (vars: object) =>
    Object.keys(vars).flatMap((name) => ["-e", name]);
  if (target(env) === "cloud") {
    // psql reads the connection from the environment, so no argument holds the password.
    const service = readService();
    const connection = {
      ...PSQL_ENV,
      PGHOST: service.host,
      PGPORT: String(service.port),
      PGUSER: "tsdbadmin",
      PGPASSWORD: cloudPassword(),
      PGSSLMODE: "require",
    };
    // The host name of the service changes in each run. The output that goes to the logs and to the
    // JUnit file shows a placeholder for it.
    return {
      command: "docker",
      args: [
        "exec",
        "-i",
        ...names(connection),
        containerName(env),
        "psql",
        "-d",
        database,
        ...common,
      ],
      env: { ...env, ...connection },
      hide: (text) => text.split(service.host).join("<host>"),
      files: "container",
    };
  }
  const server = env.DOCS_TEST_PGURL;
  if (server) {
    const target = new URL(server);
    target.pathname = `/${database}`;
    return {
      command: "psql",
      args: ["-d", target.toString(), ...common],
      env: { ...env, ...PSQL_ENV },
      hide: (text) => text,
      files: "host",
    };
  }
  return {
    command: "docker",
    args: [
      "exec",
      "-i",
      ...names(PSQL_ENV),
      containerName(env),
      "psql",
      "-U",
      "postgres",
      "-d",
      database,
      ...common,
    ],
    env: { ...env, ...PSQL_ENV },
    hide: (text) => text,
    files: "container",
  };
}

// Run psql on one database. psql reads the SQL from `input` when it is given.
export async function psql(
  database: string,
  args: string[],
  input?: string,
): Promise<Result> {
  const { command, args: argv, env, hide } = psqlCommand(database, args);
  const result = await run(command, argv, input, env);
  return {
    ...result,
    stdout: hide(result.stdout),
    stderr: hide(result.stderr),
  };
}

export async function startContainer(): Promise<void> {
  if (target() === "cloud") {
    // Only psql runs in this container, so it needs no server and no wait.
    const started = await run("docker", [
      "run",
      "--detach",
      "--rm",
      "--name",
      containerName(),
      "--label",
      "docs-tests",
      "--entrypoint",
      "sleep",
      IMAGE,
      "infinity",
    ]);
    if (started.code !== 0)
      throw new Error(`docker run failed:\n${started.stderr}`);
    return;
  }
  if (url()) return;
  const name = containerName();
  // The password is thrown away: psql connects through the socket inside the container, and the
  // container publishes no port. The image refuses to start without one.
  const password = randomBytes(16).toString("hex");
  const started = await run("docker", [
    "run",
    "--detach",
    "--rm",
    "--name",
    name,
    "--label",
    "docs-tests",
    "--env",
    `POSTGRES_PASSWORD=${password}`,
    IMAGE,
  ]);
  if (started.code !== 0)
    throw new Error(`docker run failed:\n${started.stderr}`);

  // The entrypoint starts a temporary server on the socket only, then restarts. Check TCP, so the
  // check passes only for the final server.
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (
      (
        await run("docker", [
          "exec",
          name,
          "pg_isready",
          "-q",
          "-h",
          "127.0.0.1",
        ])
      ).code === 0
    )
      return;
    const state = await run("docker", [
      "inspect",
      "--format",
      "{{.State.Running}}",
      name,
    ]);
    if (state.stdout.trim() !== "true") {
      const logs = await run("docker", ["logs", name]);
      throw new Error(
        `the container stopped before PostgreSQL was ready:\n${logs.stdout}${logs.stderr}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    "PostgreSQL in the container was not ready after 120 seconds",
  );
}

export async function removeContainer(): Promise<void> {
  if (url() && target() !== "cloud") return;
  await run("docker", ["rm", "--force", containerName()]);
}

// A thing in a database, as the reset sees it (see LEFTOVERS).
export interface Leftover {
  kind: string;
  name: string;
}

// The service of a cloud run. The setup writes it to a file that the tests and the teardown read,
// because each of them runs in its own process. The file holds no password.
interface ServiceFile {
  id: string;
  name: string;
  host?: string;
  port?: number;
  baseline?: Leftover[]; // what tsdb holds before the first page
}

const serviceFile = () => join(tmpdir(), `${containerName()}.json`);

type Service = ServiceFile & { host: string; port: number };
let service: Service | undefined;
function readService(): Service {
  if (!service) {
    const file = JSON.parse(readFileSync(serviceFile(), "utf8")) as ServiceFile;
    if (!file.host || !file.port)
      throw new Error(
        `service ${file.name} has no endpoint; the setup did not finish`,
      );
    service = file as Service;
  }
  return service;
}

// playwright.config.ts sets the password, or the workflow sets and masks it.
function cloudPassword(): string {
  const password = process.env.DOCS_TEST_CLOUD_PASSWORD;
  if (!password) throw new Error("DOCS_TEST_CLOUD_PASSWORD is not set");
  return password;
}

// Create the service of this run and wait until it accepts connections. Returns its name.
// DOCS_TEST_CLOUD_REGION asks for another region than that of the runners, such as the Azure
// region of cloud.ts.
export async function createService(): Promise<string> {
  const client = cloudClient(readCredentials());
  const name = `${PREFIX}${randomBytes(4).toString("hex")}`;
  const created = await client.createService(
    name,
    process.env.DOCS_TEST_CLOUD_REGION || undefined,
  );
  // Write the ID first, so the teardown can delete the service when a later step fails.
  const file: ServiceFile = { id: created.service_id, name };
  writeFileSync(serviceFile(), JSON.stringify(file));
  const ready = await client.waitForReady(created.service_id);
  await client.updatePassword(created.service_id, cloudPassword());
  writeFileSync(
    serviceFile(),
    JSON.stringify({
      ...file,
      host: ready.endpoint?.host,
      port: ready.endpoint?.port,
    }),
  );
  // The new password can take a moment to apply.
  const deadline = Date.now() + 120_000;
  for (;;) {
    const result = await psql(CLOUD_DATABASE, ["-c", "SELECT 1"]);
    if (result.code === 0) break;
    if (Date.now() > deadline)
      throw new Error(
        `service ${name} refused connections for 120 seconds:\n${result.stderr}`,
      );
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  return `${name} (${created.service_id})`;
}

// Delete the service that this run created, if the setup got as far as creating one.
export async function deleteService(): Promise<void> {
  let file: ServiceFile;
  try {
    file = JSON.parse(readFileSync(serviceFile(), "utf8"));
  } catch {
    return;
  }
  await cloudClient(readCredentials()).deleteService(file.id);
  rmSync(serviceFile());
}

const hash8 = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 8);

// A database name for a page: readable, unique, and in the 63 byte limit of PostgreSQL.
export function databaseName(rel: string): string {
  const hash = hash8(rel);
  const base = rel
    .replace(/\.mdx?$/, "")
    .split("/")
    .pop()!
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, 40);
  return `docs_${base}_${hash}`;
}

function check(step: string, result: Result): void {
  if (result.code !== 0) throw new Error(`${step} failed:\n${result.stderr}`);
}

// A name for the things of a page that live outside its database, such as roles: unique to the
// page and to the run, so two pages that run at the same time cannot touch the same role. A page
// uses it as <TEST_ID> in test.vars, for example `ROLE_NAME: <TEST_ID>_reader`. The harness drops
// the roles whose names start with it (see ROLES and pageRoles). Lower case and digits, so a
// statement needs no quotes around it.
export function testId(rel: string, env = process.env): string {
  return `docs_${hash8(rel)}_${hash8(containerName(env))}`;
}

// The roles that start with a test ID: those of each page and each run.
export const ROLES = "^docs_[0-9a-f]{8}_[0-9a-f]{8}(_|$)";

// The roles of one page, from each run.
export function pageRoles(rel: string): string {
  return `^docs_${hash8(rel)}_[0-9a-f]{8}(_|$)`;
}

// Drop each role whose name matches the pattern, with what it owns in the current database, and
// its privileges there. DROP OWNED needs the privileges of the role. A role that is not a superuser,
// such as the admin role of a Tiger Cloud service, gets them with the GRANT. It can grant a role
// that it created.
function dropRolesSql(pattern: string): string {
  return `
DO $roles$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname ~ '${pattern}' LOOP
    EXECUTE format('GRANT %I TO current_user', r.rolname);
    EXECUTE format('DROP OWNED BY %I', r.rolname);
    EXECUTE format('DROP ROLE %I', r.rolname);
  END LOOP;
END
$roles$;
`;
}

export async function dropRoles(
  database: string,
  pattern: string,
): Promise<void> {
  check(
    `drop the roles that match ${pattern}`,
    await psql(
      database,
      ["-f", "-"],
      `SET client_min_messages = warning;\n${dropRolesSql(pattern)}`,
    ),
  );
}

// The TimescaleDB extensions, as a new service has them.
const EXTENSIONS = [
  "SET client_min_messages = warning;",
  "CREATE EXTENSION IF NOT EXISTS timescaledb;",
  "SELECT EXISTS (SELECT FROM pg_available_extensions WHERE name = 'timescaledb_toolkit') AS has_toolkit \\gset",
  "\\if :has_toolkit",
  "CREATE EXTENSION IF NOT EXISTS timescaledb_toolkit;",
  "\\endif",
  "",
].join("\n");

// A fresh database with the TimescaleDB extensions.
export async function createDatabase(name: string): Promise<void> {
  check(
    `create database ${name}`,
    await psql(
      "postgres",
      ["-f", "-"],
      `DROP DATABASE IF EXISTS "${name}" WITH (FORCE);\nCREATE DATABASE "${name}";\n`,
    ),
  );
  check(
    `create the extensions in ${name}`,
    await psql(name, ["-f", "-"], EXTENSIONS),
  );
}

export async function dropDatabase(name: string): Promise<void> {
  check(
    `drop database ${name}`,
    await psql("postgres", [
      "-c",
      `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`,
    ]),
  );
}

// On Tiger Cloud, the admin role cannot create a database: the service answers "tsdb_admin:
// database ... is not an allowed database name". So on the cloud target the pages take turns in
// tsdb, one at a time, and a reset before each page removes what the page before left there. The
// setup records what tsdb holds before the first page. The reset removes each thing that is not
// in that record, and the roles whose names start with a test ID (see testId). Other roles stay.
const CLOUD_DATABASE = "tsdb";

// Each thing that a page can leave in tsdb, as a kind and a name. The kind is what DROP takes.
// The objects of an extension go with the extension, so the query leaves them out. This includes
// a schema that the script of an extension creates, such as "repack" of pg_repack: PostgreSQL
// refuses to drop it, even with CASCADE.
const LEFTOVERS = `
  SELECT 'JOB' AS kind, job_id::text AS name FROM timescaledb_information.jobs
  UNION ALL
  SELECT 'CONTINUOUS AGGREGATE', format('%I.%I', view_schema, view_name)
  FROM timescaledb_information.continuous_aggregates
  UNION ALL
  SELECT 'SCHEMA', quote_ident(n.nspname)
  FROM pg_namespace n
  WHERE n.nspname NOT LIKE 'pg\\_%'
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_namespace'::regclass
                    AND d.objid = n.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'EXTENSION', quote_ident(extname) FROM pg_extension
  UNION ALL
  SELECT CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
           WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
         format('public.%I', c.relname)
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                    AND d.objid = c.oid AND d.deptype = 'e')
    AND NOT EXISTS (SELECT FROM timescaledb_information.continuous_aggregates
                    WHERE view_schema = 'public' AND view_name = c.relname)
  UNION ALL
  SELECT CASE p.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END,
         format('public.%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                    AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'TYPE', format('public.%I', t.typname)
  FROM pg_type t
  WHERE t.typnamespace = 'public'::regnamespace AND t.typtype IN ('c', 'd', 'e', 'r')
    AND (t.typtype <> 'c' OR (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c')
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_type'::regclass
                    AND d.objid = t.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'SETTING', split_part(setting, '=', 1)
  FROM pg_db_role_setting, unnest(setconfig) AS setting
  WHERE setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
    AND setrole = 0
`;

// The order of the reset: the jobs first, then each thing before the things that it can use. An
// extension goes before the schemas, because it can live in a schema that a page created.
const ORDER = [
  "JOB",
  "CONTINUOUS AGGREGATE",
  "EXTENSION",
  "SCHEMA",
  "MATERIALIZED VIEW",
  "VIEW",
  "TABLE",
  "FOREIGN TABLE",
  "SEQUENCE",
  "PROCEDURE",
  "FUNCTION",
  "AGGREGATE",
  "TYPE",
  "SETTING",
];

// What a database holds, as LEFTOVERS gives it.
export async function readLeftovers(database: string): Promise<Leftover[]> {
  const result = await psql(database, [
    "-tA",
    "-c",
    `SELECT coalesce(json_agg(l), '[]') FROM (${LEFTOVERS}) AS l`,
  ]);
  check(`read what ${database} holds`, result);
  return JSON.parse(result.stdout);
}

// Give tsdb the extensions, then record what it holds. Returns the versions, for the report.
export async function recordBaseline(): Promise<string> {
  check(
    "create the extensions",
    await psql(CLOUD_DATABASE, ["-f", "-"], EXTENSIONS),
  );
  const baseline = await readLeftovers(CLOUD_DATABASE);
  writeFileSync(serviceFile(), JSON.stringify({ ...readService(), baseline }));
  const versions = await psql(CLOUD_DATABASE, [
    "-tA",
    "-c",
    "SELECT 'PostgreSQL ' || current_setting('server_version') || ', ' || string_agg(extname || ' ' || extversion, ', ' ORDER BY extname) FROM pg_extension WHERE extname LIKE 'timescaledb%'",
  ]);
  check("read the versions", versions);
  return versions.stdout.trim();
}

// Remove from a database each thing that is not in the baseline, and each role whose name matches
// `roles`. The cloud target resets tsdb before each page, and drops the roles of every page there,
// because the pages take turns. reset.spec.ts runs the reset on the local target too, where pages
// run at the same time, so it gives the roles of one page.
//
// When a page hits the test timeout, its statement keeps running in the database and keeps its
// locks. So the reset first stops the other client sessions of its role in the database. A role
// can stop its own sessions without more privileges. Then the reset waits for a lock for no more
// than 30 seconds, so a lock that stays fails the reset with an error and does not stop the run.
export async function resetDatabase(
  database: string,
  baseline: Leftover[],
  roles?: string,
): Promise<void> {
  const order = ORDER.map((kind) => `'${kind}'`).join(", ");
  const sql = `
SET client_min_messages = warning;
SET lock_timeout = '30s';
CREATE TEMP TABLE docs_baseline AS
  SELECT * FROM json_to_recordset($baseline$${JSON.stringify(baseline)}$baseline$)
  AS b(kind text, name text);
DO $reset$
DECLARE
  r record;
BEGIN
  PERFORM pg_terminate_backend(pid, 10000) FROM pg_stat_activity
  WHERE datname = current_database() AND usename = current_user
    AND backend_type = 'client backend' AND pid <> pg_backend_pid();
  FOR r IN
    SELECT kind, name FROM (${LEFTOVERS}) AS l
    WHERE (kind, name) NOT IN (SELECT kind, name FROM docs_baseline)
    ORDER BY array_position(ARRAY[${order}], kind)
  LOOP
    CASE r.kind
      WHEN 'JOB' THEN PERFORM delete_job(r.name::int);
      WHEN 'CONTINUOUS AGGREGATE' THEN
        EXECUTE format('DROP MATERIALIZED VIEW IF EXISTS %s CASCADE', r.name);
      WHEN 'SETTING' THEN
        EXECUTE format('ALTER DATABASE %I RESET %s', current_database(), r.name);
      ELSE EXECUTE format('DROP %s IF EXISTS %s CASCADE', r.kind, r.name);
    END CASE;
  END LOOP;
END
$reset$;
${roles ? dropRolesSql(roles) : ""}`;
  check(`reset ${database}`, await psql(database, ["-f", "-"], sql));
}

// Stop or start the job scheduler of a database: the background worker that runs the jobs and the
// policies on their schedule. The owner of the database can do this without more privileges, so
// the admin role of a Tiger Cloud service can do it in tsdb. A stopped scheduler stays stopped
// until a start: the launcher of TimescaleDB does not start it again.
export async function setScheduler(
  database: string,
  running: boolean,
): Promise<void> {
  const call = running ? "start_background_workers" : "stop_background_workers";
  check(
    `${running ? "start" : "stop"} the job scheduler of ${database}`,
    await psql(database, ["-c", `SELECT _timescaledb_functions.${call}()`]),
  );
}

// The database of a page: a new one on the local target, tsdb after a reset on Tiger Cloud.
//
// The job scheduler of the database is stopped, so a job or a policy that the page creates runs
// only when a fence runs it, and not between two fences, where it changes what the next fence
// sees. Without the stop, the launcher starts a scheduler for a new database within a minute, at a
// moment that the test does not know. With `backgroundJobs`, the scheduler runs from the start of
// the page, for a page about jobs that run on their schedule. On Tiger Cloud, the scheduler stops
// before the reset, so no job of the page before runs during the reset.
//
// The roles of the page from an earlier run go too: a page that failed keeps them, with its
// database, until the next run of the page.
export async function pageDatabase(
  rel: string,
  { backgroundJobs = false }: { backgroundJobs?: boolean } = {},
): Promise<string> {
  if (target() === "cloud") {
    const { baseline } = readService();
    if (!baseline) throw new Error("the setup did not record what tsdb holds");
    await setScheduler(CLOUD_DATABASE, false);
    await resetDatabase(CLOUD_DATABASE, baseline, ROLES);
    if (backgroundJobs) await setScheduler(CLOUD_DATABASE, true);
    return CLOUD_DATABASE;
  }
  const name = databaseName(rel);
  await createDatabase(name);
  await dropRoles(name, pageRoles(rel));
  await setScheduler(name, backgroundJobs);
  return name;
}

// The local target drops the database of a page that passed, then the roles of the page. The
// roles have no privileges left when their database is gone. On Tiger Cloud, the reset before the
// next page removes what the page left.
export async function releaseDatabase(
  name: string,
  rel: string,
): Promise<void> {
  if (target() === "cloud") return;
  await dropDatabase(name);
  await dropRoles("postgres", pageRoles(rel));
}
