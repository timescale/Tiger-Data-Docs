// A command on a pseudo-terminal: lib/pty-bridge.py gives the terminal, and this class reads the
// output, waits for text, and answers prompts. With `pty: false`, the command gets pipes and no
// terminal: Windows has no pseudo-terminal that the bridge can open, and a command that reads its
// answers from stdin does not need one.
//
// The prompt matching follows lib/pty-driver.py of timescale/doc-tester (Apache-2.0): each answer
// is typed when its prompt text appears in the new output. A prompt that no answer covers stops
// the command, and the wait fails when no output comes for `idleMs`. Any output restarts that
// clock, so a slow download does not look like a prompt.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Answer } from "./steps.ts";

const BRIDGE = fileURLToPath(new URL("./pty-bridge.py", import.meta.url));

// Colour codes, cursor moves, and the titles that some programs set.
const ANSI =
  /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]|\x1b[78=>]/g;

// Text without terminal codes. A carriage return in the middle of a line repaints the line (a
// progress bar), so only the last paint stays.
export function cleanText(raw: string): string {
  return raw
    .replace(ANSI, "")
    .replace(/\r+\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      return parts[parts.length - 1];
    })
    .join("\n");
}

// The last lines of a text, for an error message.
export function tail(text: string, lines = 15): string {
  const kept = text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line, i, all) => line || (i > 0 && all[i - 1]));
  return kept.slice(-lines).join("\n").trim();
}

export class TerminalError extends Error {}

export class Terminal {
  private child: ChildProcessWithoutNullStreams;
  private raw = "";
  private done = ""; // the cleaned output up to the last line break of `raw`
  private doneAt = 0; // the length of `raw` that `done` covers
  private lastOutput = Date.now();
  private wake: (() => void) | undefined;
  exitCode: number | undefined;

  constructor(
    argv: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; pty?: boolean } = {},
  ) {
    const [command, ...args] = options.pty === false ? argv : ["python3", BRIDGE, ...argv];
    this.child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const onData = (chunk: Buffer) => {
      this.raw += chunk.toString("utf8");
      this.lastOutput = Date.now();
      this.wake?.();
    };
    this.child.stdout.on("data", onData);
    this.child.stderr.on("data", onData);
    this.child.on("error", (error) => {
      this.raw += `\n${error.message}\n`;
      this.exitCode ??= 127;
      this.wake?.();
    });
    this.child.on("close", (code) => {
      this.exitCode = code ?? 1;
      this.wake?.();
    });
  }

  // Everything the command wrote, without terminal codes.
  text(): string {
    const end = this.raw.lastIndexOf("\n") + 1;
    if (end > this.doneAt) {
      this.done += cleanText(this.raw.slice(this.doneAt, end));
      this.doneAt = end;
    }
    return this.done + cleanText(this.raw.slice(this.doneAt));
  }

  write(text: string): void {
    this.child.stdin.write(text);
  }

  // Wait until `find` finds something in the output after `from`, and return it. While the test
  // waits, it types the answer for each prompt in `answers` that appears after `from`.
  async waitFor<T>(
    find: (text: string) => { value: T; end: number } | undefined,
    {
      from,
      answers = [],
      idleMs,
      answered = [],
    }: { from: number; answers?: Answer[]; idleMs: number; answered?: string[] },
  ): Promise<{ value: T; end: number }> {
    let answerFrom = from;
    const started = Date.now();
    for (;;) {
      const text = this.text();
      const found = find(text.slice(from));
      if (found) return { value: found.value, end: from + found.end };
      // The earliest prompt first, so that two prompts in one chunk get their answers in order.
      let next: { answer: Answer; at: number } | undefined;
      for (const answer of answers) {
        const at = text.indexOf(answer.prompt, answerFrom);
        if (at >= 0 && (!next || at < next.at)) next = { answer, at };
      }
      if (next) {
        this.write(next.answer.send);
        answered.push(`${next.answer.prompt} => ${next.answer.shown}`);
        answerFrom = next.at + next.answer.prompt.length;
        continue;
      }
      if (this.exitCode !== undefined)
        throw new TerminalError(
          `the terminal closed (status ${this.exitCode})\n${tail(text.slice(from))}`,
        );
      const silent = Date.now() - Math.max(this.lastOutput, started);
      if (silent >= idleMs)
        throw new TerminalError(
          `no output for ${Math.round(idleMs / 1000)} seconds, so the command probably waits for input that no answer gives. Last output:\n${tail(text.slice(from), 8)}`,
        );
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(1000, idleMs - silent));
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = undefined;
    }
  }

  // Close the terminal. The bridge sends SIGHUP to the command. Without the bridge, the command
  // reads the end of its input. A command that does not exit in 10 seconds is killed.
  async close(): Promise<void> {
    if (this.exitCode !== undefined) return;
    this.child.stdin.end();
    const deadline = Date.now() + 10_000;
    while (this.exitCode === undefined && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    if (this.exitCode === undefined) this.child.kill("SIGKILL");
  }
}
