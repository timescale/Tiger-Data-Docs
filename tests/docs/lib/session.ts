// The terminal of a reader: one interactive bash for the whole test, on a pseudo-terminal, so the
// working directory, the exported variables and an open psql carry over from one fence to the
// next, as they do for a reader.
//
// The test types a fence one line at a time, as a reader does, and waits after each line:
//
// - bash prints a status line after each command (PROMPT_COMMAND), and a marker when it needs
//   more input (PS2), for example in a heredoc. A status other than 0 fails the fence.
// - When a command starts psql, psql shows its prompt, and the session is "in psql". The next
//   lines of the fence, and the next sql fences, go to psql. psql has a prompt of its own, so the
//   test waits for it after each line. An `ERROR:` in the output fails the fence.
// - A shell fence that starts with a backslash is a psql command (`\password postgres`), so it
//   goes to psql too. Any other shell fence quits psql first, with `\q`, as a reader does.
// - A fence with `ready` starts a command that keeps running, such as a server. The step passes
//   when the text appears, and the command runs on. The next fence that needs the terminal stops
//   it with Ctrl-C, as a reader does.

import { errorMessage } from "./psql-error.ts";
import type { Answer } from "./steps.ts";
import { tail as lastLines, Terminal, TerminalError } from "./terminal.ts";

const STATUS = /@@doctest:status:(\d+)@@\n/;
const MORE = "@@doctest:more@@";

// The last lines of the output of a step, for an error message, without the markers of the shell.
function tail(text: string, lines?: number): string {
  return lastLines(
    text.replace(/@@doctest:status:\d+@@\n?/g, "").split(MORE).join(""),
    lines,
  );
}
// The default psql prompts, PROMPT1 and PROMPT2, end the output: "postgres=# ", "postgres-# ",
// "tsdb=> ", "postgres=*# " in a transaction.
const PSQL_PROMPT = /(?:^|\n)[^\s=]*([=^!\-'"$(*])[*!?]?[#>] $/;
// The prompt at the start of a line. The typed line is not echoed, so the output of a statement
// follows the prompt on the same line.
const PROMPT_START = /^[^\s=]*[=^!\-'"$(*][*!?]?[#>] /gm;

// What psql prints for a failed statement or command.
const PSQL_ERROR =
  /(?:^|[#>] )(?:(?:ERROR|FATAL|PANIC): {2}|psql:.*\berror\b|invalid command \\)/m;

// The line that sets up the shell. `stty -echo` keeps the typed lines out of the output.
const SETUP = [
  "stty -echo",
  "unset HISTFILE",
  "PS1=''",
  `PS2='${MORE}'`,
  `PROMPT_COMMAND='printf "@@doctest:status:%s@@\\n" "$?"'`,
].join("; ");

export interface SessionOptions {
  idleMs: number; // the longest silence while a command runs
}

type Found =
  | { kind: "status"; status: number }
  | { kind: "more" }
  | { kind: "psql"; continued: boolean }
  | { kind: "ready" };

export class Session {
  private mode: "shell" | "psql" | "running" = "shell";
  private ready: string | undefined; // the text that the current fence waits for
  private cursor = 0; // the output before this index belongs to earlier steps

  private constructor(
    private terminal: Terminal,
    private options: SessionOptions,
  ) {}

  static async start(
    argv: string[],
    options: SessionOptions & { cwd?: string; env?: NodeJS.ProcessEnv },
  ): Promise<Session> {
    const session = new Session(
      new Terminal(argv, { cwd: options.cwd, env: options.env }),
      options,
    );
    // Wait for the shell to read input, then set it up. The first status line comes from the
    // new PROMPT_COMMAND.
    session.terminal.write(`${SETUP}\r`);
    const found = await session.wait([], 60_000);
    if (found.kind !== "status")
      throw new Error(`the shell did not start:\n${session.output()}`);
    return session;
  }

  get inPsql(): boolean {
    return this.mode === "psql";
  }

  // The output of the current step.
  output(): string {
    return tail(this.terminal.text().slice(this.cursor), 25);
  }

  private find(text: string): { value: Found; end: number } | undefined {
    const status = STATUS.exec(text);
    if (status)
      return {
        value: { kind: "status", status: Number(status[1]) },
        end: status.index + status[0].length,
      };
    if (this.ready) {
      const at = text.indexOf(this.ready);
      if (at >= 0) return { value: { kind: "ready" }, end: at + this.ready.length };
    }
    if (this.mode === "shell" && text.endsWith(MORE))
      return { value: { kind: "more" }, end: text.length };
    const prompt = PSQL_PROMPT.exec(text);
    if (prompt)
      return {
        value: { kind: "psql", continued: !/[=^!]/.test(prompt[1]) },
        end: text.length,
      };
    return undefined;
  }

  private async wait(answers: Answer[], idleMs = this.options.idleMs): Promise<Found> {
    const { value, end } = await this.terminal.waitFor((text) => this.find(text), {
      from: this.cursor,
      answers,
      idleMs,
    });
    this.cursor = end;
    return value;
  }

  // Type one line and wait until the shell or psql reads the next one.
  private async line(text: string, answers: Answer[]): Promise<Found> {
    this.terminal.write(`${text}\r`);
    const found = await this.wait(answers);
    if (found.kind === "status") this.mode = "shell";
    if (found.kind === "psql") this.mode = "psql";
    return found;
  }

  // Run a shell fence. Throws when a command fails. With `ready`, the fence passes when that text
  // appears, and its command keeps running. With `error`, the fence passes only when a command
  // fails and the output of the fence contains that text.
  async shell(
    text: string,
    answers: Answer[],
    ready?: string,
    error?: string,
  ): Promise<void> {
    if (this.mode === "running") await this.interrupt();
    const start = this.cursor;
    const lines = text.replace(/\s+$/, "").split("\n");
    if (this.mode === "psql" && !lines[0].trimStart().startsWith("\\"))
      await this.quitPsql();
    let more = false;
    for (const [i, line] of lines.entries()) {
      if (this.mode === "psql") {
        await this.psqlLine(line, answers);
        continue;
      }
      if (!more && !line.trim()) continue;
      this.ready = ready;
      const found = await this.line(line, answers).finally(() => {
        this.ready = undefined;
      });
      if (found.kind === "ready") {
        this.mode = "running";
        if (i < lines.length - 1)
          throw new TerminalError(
            `"${ready}" appeared before the last line of the fence\n${tail(this.terminal.text().slice(start))}`,
          );
        return;
      }
      more = found.kind === "more";
      if (found.kind === "status" && found.status !== 0) {
        const out = this.terminal.text().slice(start);
        if (error === undefined)
          throw new TerminalError(`the command exited with status ${found.status}\n${tail(out)}`);
        if (!out.includes(error))
          throw new TerminalError(
            `the command failed, but its output does not contain "${error}"\n${tail(out)}`,
          );
        return;
      }
    }
    if (more)
      throw new TerminalError(
        "the fence ends in the middle of a command: the shell waits for more input",
      );
    if (ready !== undefined)
      throw new TerminalError(
        `the command finished, and "${ready}" did not appear\n${tail(this.terminal.text().slice(start))}`,
      );
    if (error !== undefined)
      throw new TerminalError(
        `the fence succeeded, but a failure with "${error}" was expected\n${tail(this.terminal.text().slice(start))}`,
      );
    if (this.mode === "psql") this.checkPsql(start);
  }

  // Stop the command that keeps running, with Ctrl-C. A Ctrl-C that comes while the shell starts
  // the command can get lost, so the test presses it again after two quiet seconds.
  async interrupt(): Promise<void> {
    if (this.mode !== "running") return;
    for (let attempt = 1; ; attempt++) {
      this.terminal.write("\x03");
      try {
        const found = await this.wait([], 2000);
        if (found.kind !== "status") continue;
        this.mode = "shell";
        return;
      } catch (error) {
        if (attempt >= 5)
          throw new TerminalError(`the command did not stop after Ctrl-C\n${this.output()}`);
      }
    }
  }

  // Type a sql fence into the open psql. Throws when psql reports an error, or when it waits for
  // the end of a statement after the last line. With `error`, it throws unless psql reports an
  // error that contains that text.
  async sql(text: string, error?: string): Promise<void> {
    if (this.mode !== "psql") throw new TerminalError("no psql is open in the terminal");
    const start = this.cursor;
    let last: Found | undefined;
    for (const line of text.replace(/\s+$/, "").split("\n")) {
      if (this.mode !== "psql")
        throw new TerminalError(
          `psql exited before the end of the fence\n${tail(this.terminal.text().slice(start))}`,
        );
      last = await this.psqlLine(line, []);
    }
    if (last?.kind === "psql" && last.continued)
      throw new TerminalError(
        `psql waits for the end of the statement after the last line of the fence\n${tail(this.terminal.text().slice(start))}`,
      );
    if (error !== undefined) {
      const out = this.terminal.text().slice(start);
      if (!PSQL_ERROR.test(out))
        throw new TerminalError(
          `the statement succeeded, but an error with "${error}" was expected\n${tail(out)}`,
        );
      // Read only the message of the last error, as sql.spec.ts does.
      if (!errorMessage(out.replace(PROMPT_START, ""))?.includes(error))
        throw new TerminalError(`the error message does not contain "${error}"\n${tail(out)}`);
      return;
    }
    this.checkPsql(start);
  }

  private async psqlLine(text: string, answers: Answer[]): Promise<Found> {
    const found = await this.line(text, answers);
    if (found.kind === "more")
      throw new TerminalError("psql exited, and the shell waits for more input");
    return found;
  }

  private checkPsql(start: number): void {
    const out = this.terminal.text().slice(start);
    if (PSQL_ERROR.test(out)) throw new TerminalError(`psql reported an error\n${tail(out)}`);
  }

  // Leave psql, as a reader does before the next shell command.
  async quitPsql(): Promise<void> {
    if (this.mode !== "psql") return;
    const found = await this.line("\\q", []);
    if (found.kind !== "status")
      throw new TerminalError(`psql did not exit after \\q\n${this.output()}`);
  }

  async close(): Promise<void> {
    await this.terminal.close();
  }
}
