// The terminal of a reader, for the Console pages that also give a command: psql, openssl. The
// commands run in a container of the pinned TimescaleDB image (IMAGE in lib/db.ts), which has
// psql, openssl, curl and unzip. The shell tier drives the interactive shell (lib/session.ts).
//
// The output of a command can hold the host name of the service (it holds the ID of the project),
// a password or a connection string, and the logs are public. So each error that this file throws
// has these values replaced. Pass each secret to open().

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { IMAGE, type Result } from "../lib/db.ts";
import { errorMessage } from "../lib/psql-error.ts";
import { Session } from "../lib/session.ts";

// The longest silence of a command: a download of the sample data, or a psql \COPY.
const IDLE_MS = 300_000;

function run(
  argv: string[],
  { input, env }: { input?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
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

export class ConsoleTerminal {
  private constructor(
    readonly container: string,
    readonly session: Session,
    private env: Record<string, string>,
    private secrets: string[],
  ) {}

  // Start the container and the shell. `env` goes to the shell and to each command, by name only:
  // no value is on a command line. Each value in `secrets` is hidden in the errors.
  static async open(
    env: Record<string, string> = {},
    secrets: string[] = [],
  ): Promise<ConsoleTerminal> {
    const container = `docs-console-${randomBytes(4).toString("hex")}`;
    // The first run pulls the image, which can take some minutes.
    const started = await run([
      "docker",
      "run",
      "--detach",
      "--rm",
      "--name",
      container,
      "--label",
      "docs-tests",
      "--entrypoint",
      "sleep",
      IMAGE,
      "infinity",
    ]);
    if (started.code !== 0)
      throw new Error(`docker run failed:\n${started.stderr}`);
    const names = Object.keys(env).flatMap((name) => ["-e", name]);
    try {
      const session = await Session.start(
        [
          "docker",
          "exec",
          "-it",
          "-e",
          "TERM=dumb",
          ...names,
          "-w",
          "/home/postgres",
          container,
          "bash",
          "--noediting",
          "-i",
        ],
        { idleMs: IDLE_MS, env: { ...process.env, ...env } },
      );
      return new ConsoleTerminal(container, session, env, [
        ...Object.values(env),
        ...secrets,
      ]);
    } catch (error) {
      await run(["docker", "rm", "--force", container]);
      throw error;
    }
  }

  // The text with each secret replaced, and each IPv4 address: psql names the address of the
  // server beside its host name.
  hide(text: string): string {
    let out = text;
    // The longest first, so that a password inside a connection string goes with the string.
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length))
      if (secret) out = out.split(secret).join("<hidden>");
    return out.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "<address>");
  }

  // Run a step of the shell, with the secrets hidden in its error.
  async step(action: (session: Session) => Promise<void>): Promise<void> {
    try {
      await action(this.session);
    } catch (error) {
      throw new Error(this.hide((error as Error).message));
    }
  }

  // Run a script in the container, outside the shell of the reader. `input` goes to its stdin.
  async exec(script: string, input?: string): Promise<Result> {
    const names = Object.keys(this.env).flatMap((name) => ["-e", name]);
    return run(
      [
        "docker",
        "exec",
        "-i",
        ...names,
        "-w",
        "/home/postgres",
        this.container,
        "bash",
        "-e",
        "-c",
        script,
      ],
      { input, env: { ...process.env, ...this.env } },
    );
  }

  // The number of rows that a query returns, with psql outside the shell of the reader. `url` names
  // a variable of `env` that holds the connection string.
  async rows(url: string, sql: string): Promise<number> {
    // psql reads the query from stdin, so the query needs no quoting.
    const result = await this.exec(
      `psql "$${url}" -X -q -v ON_ERROR_STOP=1 -tA -c "$(cat)" -c '\\echo DOCS_TEST_ROW_COUNT=:ROW_COUNT'`,
      sql,
    );
    if (result.code !== 0)
      throw new Error(
        `the check failed: ${this.hide(errorMessage(result.stderr) ?? result.stderr.trim())}`,
      );
    const rows = Number(/DOCS_TEST_ROW_COUNT=(\d+)/.exec(result.stdout)?.[1]);
    if (Number.isNaN(rows)) throw new Error("psql did not report a row count");
    return rows;
  }

  async close(): Promise<void> {
    await this.session.close().catch(() => {});
    await run(["docker", "rm", "--force", this.container]);
  }
}
