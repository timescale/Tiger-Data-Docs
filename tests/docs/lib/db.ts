// The database that the tests run against, and psql.
//
// By default the tests start a TimescaleDB container and run the psql inside it, so the host needs
// only Docker. The container publishes no port. When DOCS_TEST_PGURL is set, the tests use that
// server and the psql on the host instead, and they start no container.

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

// The image of the container: the current TimescaleDB release on PostgreSQL 18, the major version
// that a new Tiger Cloud service runs. The tag publishes linux/amd64 and linux/arm64.
export const IMAGE = "timescale/timescaledb-ha:pg18.7-ts2.32.3";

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

// A psql command: the program, its arguments and its environment. `files` tells where psql reads
// a file that \i names: in the container of the run, or on this computer.
export interface PsqlCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  files: "container" | "host";
}

// The psql command for one database.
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
  const server = env.DOCS_TEST_PGURL;
  if (server) {
    const target = new URL(server);
    target.pathname = `/${database}`;
    return {
      command: "psql",
      args: ["-d", target.toString(), ...common],
      env: { ...env, ...PSQL_ENV },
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
    files: "container",
  };
}

// Run psql on one database. psql reads the SQL from `input` when it is given.
export async function psql(
  database: string,
  args: string[],
  input?: string,
): Promise<Result> {
  const { command, args: argv, env } = psqlCommand(database, args);
  return run(command, argv, input, env);
}

export async function startContainer(): Promise<void> {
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
  if (url()) return;
  await run("docker", ["rm", "--force", containerName()]);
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
// the roles whose names start with it (see pageRoles). Lower case and digits, so a
// statement needs no quotes around it.
export function testId(rel: string, env = process.env): string {
  return `docs_${hash8(rel)}_${hash8(containerName(env))}`;
}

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

export async function dropRoles(database: string, pattern: string): Promise<void> {
  check(
    `drop the roles that match ${pattern}`,
    await psql(database, ["-f", "-"], `SET client_min_messages = warning;\n${dropRolesSql(pattern)}`),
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

// Stop or start the job scheduler of a database: the background worker that runs the jobs and the
// policies on their schedule. The owner of the database can do this without more privileges. A
// stopped scheduler stays stopped until a start: the launcher of TimescaleDB does not start it
// again.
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

// The database of a page: a new one, with the TimescaleDB extensions.
//
// The job scheduler of the database is stopped, so a job or a policy that the page creates runs
// only when a fence runs it, and not between two fences, where it changes what the next fence
// sees. Without the stop, the launcher starts a scheduler for a new database within a minute, at a
// moment that the test does not know. With `backgroundJobs`, the scheduler runs from the start of
// the page, for a page about jobs that run on their schedule.
//
// The roles of the page from an earlier run go too: a page that failed keeps them, with its
// database, until the next run of the page.
export async function pageDatabase(
  rel: string,
  { backgroundJobs = false }: { backgroundJobs?: boolean } = {},
): Promise<string> {
  const name = databaseName(rel);
  await createDatabase(name);
  await dropRoles(name, pageRoles(rel));
  await setScheduler(name, backgroundJobs);
  return name;
}

// Drop the database of a page that passed, then the roles of the page. The roles have no
// privileges left when their database is gone.
export async function releaseDatabase(name: string, rel: string): Promise<void> {
  await dropDatabase(name);
  await dropRoles("postgres", pageRoles(rel));
}
