// The database that the tests run against, and psql.
//
// By default the tests start a TimescaleDB container and run the psql inside it, so the host needs
// only Docker. The container publishes no port. DOCS_TEST_IMAGE sets a different image for the
// container. When DOCS_TEST_PGURL is set, the tests use that server and the psql on the host
// instead, and they start no container.

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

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

function run(command: string, args: string[], input?: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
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

// A fresh database with the TimescaleDB extensions, as a new service has them.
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
    await psql("postgres", [
      "-c",
      `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`,
    ]),
  );
}
