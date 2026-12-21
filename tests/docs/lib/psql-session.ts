// One psql for the sql fences of a page. The fences share it, as they do for a reader who pastes
// them into one psql: a SET, a temporary table, a prepared statement, a psql variable and an open
// transaction carry over from one fence to the next.
//
// psql reads its commands on a pipe. For each fence, the session sends:
//
//   \set ON_ERROR_STOP 1
//   \i '<the file of the fence>'
//   \echo '@@doctest:end:<n>@@' :ROW_COUNT
//   \warn '@@doctest:end:<n>@@'
//
// - Each fence is a file of its own. \i reads it with a lexer of its own, so a fence that ends in
//   the middle of a statement runs that statement at the end of the file, as `psql -f` does. A
//   fence that ends in a string or a comment fails there. It cannot take the next fence with it.
// - \echo prints the marker on stdout, and \warn on stderr, after the output of the fence. So the
//   output of the fence is what comes before the two markers. ROW_COUNT is the number of rows of
//   the last statement of the fence.
// - psql starts each error and notice with the file and the line in the file: "psql:<file>:<line>:".
//   The session writes the file and the line of the page there instead.
//
// With ON_ERROR_STOP 1, an error stops psql. So a fence stops at its first error, and so does the
// test, as with a psql for each fence. A fence that expects an error runs with ON_ERROR_STOP 0:
// psql reports the error and goes on, as the psql of a reader does, and the session lives on for
// the next fence. A transaction that the error aborts stays aborted, as it does for a reader.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { containerName, psqlCommand, type PsqlCommand } from "./db.ts";

// A fence to run: its SQL, and its place on the page, for the messages.
export interface Fence {
  file: string; // relative to the repository root
  line: number; // the first line of SQL in the fence
  text: string;
}

// What psql did with one fence.
export interface FenceResult {
  code: number; // 0 while psql runs, or the exit code when psql stopped during the fence
  stdout: string;
  stderr: string; // each "psql:<file>:<line>:" names the line of the page
  rows: number; // ROW_COUNT after the fence, or NaN when psql did not print it
}

function run(command: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class PsqlSession {
  private stdout = "";
  private stderr = "";
  private code: number | undefined; // the exit code, when psql stopped
  private wake: () => void = () => {};
  private closed: Promise<void>;

  private constructor(
    private child: ChildProcessWithoutNullStreams,
    private command: PsqlCommand,
    private fences: Fence[],
    private local: string, // the folder of the fence files on this computer
    private folder: string, // the same folder, as psql reads it
  ) {
    child.stdout.on("data", (chunk) => {
      this.stdout += chunk;
      this.wake();
    });
    child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
      this.wake();
    });
    // psql can stop while the session writes to it. The exit code tells the step why.
    child.stdin.on("error", () => {});
    this.closed = new Promise((resolve) => {
      child.on("close", (code) => {
        this.code = code ?? 1;
        this.wake();
        resolve();
      });
    });
  }

  // Write the fences to files, and start psql on the database.
  static async open(database: string, fences: Fence[]): Promise<PsqlSession> {
    const command = psqlCommand(database, []);
    const local = mkdtempSync(join(tmpdir(), "docs-session-"));
    fences.forEach((fence, n) => writeFileSync(join(local, `${n}.sql`), fence.text));
    let folder = local;
    if (command.files === "container") {
      // psql runs in the container, so the files go there. The container has no user with the ID
      // of this computer, so the folder must be readable by all.
      chmodSync(local, 0o755);
      folder = `/tmp/${basename(local)}`;
      const copied = await run("docker", ["cp", `${local}/.`, `${containerName()}:${folder}`]);
      if (copied.code !== 0) {
        rmSync(local, { recursive: true, force: true });
        throw new Error(`docker cp of the fences failed:\n${copied.stderr}`);
      }
    }
    const child = spawn(command.command, command.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: command.env,
    });
    return new PsqlSession(child, command, fences, local, folder);
  }

  // Run fence `n`. With `keepGoing`, an error does not stop psql (see the top of the file).
  async run(n: number, { keepGoing = false } = {}): Promise<FenceResult> {
    const fence = this.fences[n];
    if (this.code !== undefined)
      throw new Error(`psql stopped with code ${this.code} before this fence`);
    const mark = `@@doctest:end:${n}@@`;
    // A line of its own, so that `\set ECHO all`, which prints the commands, cannot match.
    const outMark = new RegExp(`(?:^|\\n)${mark} (\\S*)\\n`);
    const errMark = new RegExp(`(?:^|\\n)${mark}\\n`);
    const [out0, err0] = [this.stdout.length, this.stderr.length];
    this.child.stdin.write(
      [
        `\\set ON_ERROR_STOP ${keepGoing ? 0 : 1}`,
        // psql sets ROW_COUNT only after a query. Without this line, a fence that runs no query,
        // for example one that holds only \dx, shows the row count of an earlier fence.
        "\\unset ROW_COUNT",
        `\\i '${this.folder}/${n}.sql'`,
        `\\echo '${mark}' :ROW_COUNT`,
        `\\warn '${mark}'`,
        "",
      ].join("\n"),
    );
    let out: RegExpExecArray | null = null;
    let err: RegExpExecArray | null = null;
    for (;;) {
      out = outMark.exec(this.stdout.slice(out0));
      err = errMark.exec(this.stderr.slice(err0));
      if ((out && err) || this.code !== undefined) break;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
    const stdout = this.stdout.slice(out0, out && err ? out0 + out.index : undefined);
    const stderr = this.stderr.slice(err0, out && err ? err0 + err.index : undefined);
    // "psql:<folder>/<n>.sql:<line>:" names the line in the file. Name the line of the page.
    const where = new RegExp(`psql:${escape(this.folder)}/${n}\\.sql:(\\d+):`, "g");
    const page = (line: string) => `psql:${fence.file}:${fence.line + Number(line) - 1}:`;
    return {
      code: out && err ? 0 : this.code!,
      stdout: this.command.hide(stdout),
      stderr: this.command.hide(stderr.replace(where, (_, line: string) => page(line))),
      rows: out && err ? Number(out[1]) : NaN,
    };
  }

  // Quit psql, and remove the files of the fences on this computer. The container of the run goes
  // at the end of the run, with the files there.
  async close(): Promise<void> {
    if (this.code === undefined) {
      this.child.stdin.end();
      // psql quits at the end of its input. A statement that still runs, after a time limit, does
      // not stop it, so stop psql after a few seconds.
      const timer = setTimeout(() => this.child.kill("SIGKILL"), 5_000);
      await this.closed;
      clearTimeout(timer);
    }
    rmSync(this.local, { recursive: true, force: true });
  }
}
