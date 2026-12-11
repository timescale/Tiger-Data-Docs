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

// The image of the container. The default is the current TimescaleDB release on PostgreSQL 17. The
// tag publishes linux/amd64 and linux/arm64. An empty DOCS_TEST_IMAGE also gives the default, so a
// workflow can pass an empty input. When you change the default, change the pinned tags in
// .github/workflows/doc-tests-nightly.yml too.
export const IMAGE =
  process.env.DOCS_TEST_IMAGE || "timescale/timescaledb-ha:pg17.12-ts2.32.3";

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

export function containerName(): string {
  const name = process.env.DOCS_TEST_CONTAINER;
  if (!name)
    throw new Error(
      "DOCS_TEST_CONTAINER is not set; run the tests with `pnpm test:docs`",
    );
  return name;
}

// Run psql on one database. psql reads the SQL from `input` when it is given.
export function psql(
  database: string,
  args: string[],
  input?: string,
): Promise<Result> {
  const common = ["-X", "-q", "-v", "ON_ERROR_STOP=1", ...args];
  if (target() === "cloud") {
    // psql reads the connection from the environment, so no argument holds the password.
    const service = readService();
    const connection = {
      PGHOST: service.host,
      PGPORT: String(service.port),
      PGUSER: "tsdbadmin",
      PGPASSWORD: cloudPassword(),
      PGSSLMODE: "require",
    };
    const names = Object.keys(connection).flatMap((name) => ["-e", name]);
    // The host name holds the ID of the project. The output goes to public logs and to the JUnit
    // file, so it gets a placeholder.
    const hide = (text: string) => text.split(service.host).join("<host>");
    return run(
      "docker",
      [
        "exec",
        "-i",
        ...names,
        containerName(),
        "psql",
        "-d",
        database,
        ...common,
      ],
      input,
      { ...process.env, ...connection },
    ).then((r) => ({ ...r, stdout: hide(r.stdout), stderr: hide(r.stderr) }));
  }
  const server = url();
  if (server) {
    const target = new URL(server);
    target.pathname = `/${database}`;
    return run("psql", ["-d", target.toString(), ...common], input);
  }
  return run(
    "docker",
    [
      "exec",
      "-i",
      containerName(),
      "psql",
      "-U",
      "postgres",
      "-d",
      database,
      ...common,
    ],
    input,
  );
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

// The service of a cloud run. The setup writes it to a file that the tests and the teardown read,
// because each of them runs in its own process. The file holds no password.
interface ServiceFile {
  id: string;
  name: string;
  host?: string;
  port?: number;
}

const serviceFile = () => join(tmpdir(), `${containerName()}.json`);

let service: Required<ServiceFile> | undefined;
function readService(): Required<ServiceFile> {
  if (!service) {
    const file = JSON.parse(readFileSync(serviceFile(), "utf8")) as ServiceFile;
    if (!file.host || !file.port)
      throw new Error(
        `service ${file.name} has no endpoint; the setup did not finish`,
      );
    service = file as Required<ServiceFile>;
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
export async function createService(): Promise<string> {
  const client = cloudClient(readCredentials());
  const name = `${PREFIX}${randomBytes(4).toString("hex")}`;
  const created = await client.createService(name);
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
    const result = await psql(ADMIN_DATABASE(), ["-c", "SELECT 1"]);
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

// A database name for a page: readable, unique, and in the 63 byte limit of PostgreSQL.
export function databaseName(rel: string): string {
  const hash = createHash("sha256").update(rel).digest("hex").slice(0, 8);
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

// The database that psql uses to create and drop the database of a page. A Tiger Cloud service
// has only tsdb.
const ADMIN_DATABASE = () => (target() === "cloud" ? "tsdb" : "postgres");

// A fresh database with the TimescaleDB extensions, as a new service has them.
export async function createDatabase(name: string): Promise<void> {
  check(
    `create database ${name}`,
    await psql(
      ADMIN_DATABASE(),
      ["-f", "-"],
      `DROP DATABASE IF EXISTS "${name}" WITH (FORCE);\nCREATE DATABASE "${name}";\n`,
    ),
  );
  check(
    `create the extensions in ${name}`,
    await psql(
      name,
      ["-f", "-"],
      [
        "SET client_min_messages = warning;",
        "CREATE EXTENSION IF NOT EXISTS timescaledb;",
        "SELECT EXISTS (SELECT FROM pg_available_extensions WHERE name = 'timescaledb_toolkit') AS has_toolkit \\gset",
        "\\if :has_toolkit",
        "CREATE EXTENSION IF NOT EXISTS timescaledb_toolkit;",
        "\\endif",
        "",
      ].join("\n"),
    ),
  );
}

export async function dropDatabase(name: string): Promise<void> {
  check(
    `drop database ${name}`,
    await psql(ADMIN_DATABASE(), [
      "-c",
      `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`,
    ]),
  );
}

// The cloud target gives each page its own database, as the local target does. So the admin role
// of the service must be able to create a database with the extensions. The setup checks this
// once: when the service refuses, the run stops with the reason, and the pages do not each fail
// with the same error. Returns the versions of PostgreSQL and the extensions, for the report.
export async function probeDatabasePerPage(): Promise<string> {
  const probe = "docs_probe";
  const question =
    "Can the admin role create a database with the TimescaleDB extensions?";
  try {
    await createDatabase(probe);
  } catch (error) {
    console.log(`${question} no`);
    throw new Error(
      `The cloud target gives each page its own database, but the service refused: ${(error as Error).message}\n` +
        "The pages need another way to stay apart on Tiger Cloud. See tests/docs/README.md.",
    );
  }
  console.log(`${question} yes`);
  const versions = await psql(probe, [
    "-tA",
    "-c",
    "SELECT 'PostgreSQL ' || current_setting('server_version') || ', ' || string_agg(extname || ' ' || extversion, ', ' ORDER BY extname) FROM pg_extension WHERE extname LIKE 'timescaledb%'",
  ]);
  check("read the versions", versions);
  await dropDatabase(probe);
  return versions.stdout.trim();
}
