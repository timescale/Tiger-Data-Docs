// The session on this computer, with bash and a small stand-in for psql, so the test needs no
// Docker and no PostgreSQL. It needs python3, for lib/pty-bridge.py.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  commandOwnsTerminal,
  hostTerminalOwner,
  parseProcStat,
  Session,
  type TerminalOwner,
} from "./session.ts";
import type { Answer } from "./steps.ts";

// A psql that shows the default prompts. It prints an error for a line with "nope", a warning for
// a line with "warn", waits for a semicolon at the end of a statement, and asks for a password
// twice on \password.
const FAKE_PSQL = `#!/bin/bash
prompt='postgres=# '
while true; do
  printf '%s' "$prompt"
  IFS= read -r line || exit 0
  case "$line" in
    '\\q') exit 0 ;;
    '\\password'*)
      printf 'Enter new password for user "postgres": '; read -r a
      printf '\\nEnter it again: '; read -r b
      printf '\\n'
      [ "$a" = "$b" ] || echo 'Passwords didn'"'"'t match.' ;;
    *nope*) echo 'ERROR:  relation "nope" does not exist'; prompt='postgres=# ' ;;
    *detail*) echo 'ERROR:  bad value'; echo 'DETAIL:  the text of the detail'; prompt='postgres=# ' ;;
    *warn*) echo 'WARNING:  unexpected interval: smaller than one second'; echo 'HINT:  The interval is specified in microseconds.'; echo ' ?column? '; prompt='postgres=# ' ;;
    *';') echo ' ?column? '; prompt='postgres=# ' ;;
    *) prompt='postgres-# ' ;;
  esac
done
`;

const dirs: string[] = [];
test.afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function start(terminalOwner?: (pid: number) => Promise<TerminalOwner | undefined>) {
  const dir = mkdtempSync(join(tmpdir(), "docs-tests-session-"));
  dirs.push(dir);
  writeFileSync(join(dir, "psql"), FAKE_PSQL);
  chmodSync(join(dir, "psql"), 0o755);
  return Session.start(["bash", "--noprofile", "--norc", "--noediting", "-i"], {
    idleMs: 3000,
    terminalOwner,
    cwd: dir,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TERM: "dumb" },
  });
}

test("keeps the variables and the folder from one fence to the next", async () => {
  const session = await start();
  try {
    await session.shell("export GREETING=hello\nmkdir -p sub\ncd sub", []);
    await session.shell('test "$GREETING" = hello\ntest "$(basename "$PWD")" = sub', []);
  } finally {
    await session.close();
  }
});

test("fails a fence when a command fails, and shows its output", async () => {
  const session = await start();
  try {
    await expect(session.shell("echo first\nls /no/such/path\necho never", [])).rejects.toThrow(
      /the command exited with status \d+\n[\s\S]*first[\s\S]*no\/such\/path/,
    );
    // The session goes on after a failed fence.
    await session.shell("true", []);
  } finally {
    await session.close();
  }
});

test("types a heredoc and a continued line as the shell reads them", async () => {
  const session = await start();
  try {
    await session.shell("cat > note.txt <<EOF\none\n\ntwo\nEOF\necho a \\\n  b > line.txt", []);
    await session.shell('test "$(cat note.txt)" = "$(printf "one\\n\\ntwo")"', []);
    await session.shell('test "$(cat line.txt)" = "a b"', []);
    await expect(session.shell("cat <<EOF\nno end", [])).rejects.toThrow(
      "the fence ends in the middle of a command",
    );
  } finally {
    await session.close();
  }
});

test("answers the prompts that a fence declares, each time they appear", async () => {
  const session = await start();
  const answers: Answer[] = [{ prompt: "Continue? [Y/n]", send: "Y\r", shown: "Y" }];
  try {
    await session.shell(
      'for i in 1 2; do read -r -p "Continue? [Y/n] " a; test "$a" = Y; done',
      answers,
    );
  } finally {
    await session.close();
  }
});

test("fails a prompt that no answer covers after the idle time", async () => {
  const session = await start();
  try {
    await expect(session.shell('read -r -p "Proceed? " a', [])).rejects.toThrow(
      /no output for 3 seconds[\s\S]*Proceed\?/,
    );
  } finally {
    await session.close();
  }
});

test("sends sql fences to the psql that a fence opened, and quits it before a command", async () => {
  const session = await start();
  try {
    await session.shell("psql", []);
    expect(session.inPsql).toBe(true);
    await session.sql("SELECT 1\n;");
    await expect(session.sql("SELECT * FROM nope;")).rejects.toThrow(
      'psql reported an error\nERROR:  relation "nope" does not exist',
    );
    await session.sql("SELECT * FROM nope;", 'relation "nope"');
    // The expected text must be in the message of the error, not in its DETAIL.
    await expect(session.sql("SELECT detail;", "text of the detail")).rejects.toThrow(
      'the error message does not contain "text of the detail"',
    );
    await expect(session.sql("SELECT 1")).rejects.toThrow(
      "psql waits for the end of the statement",
    );
    await session.sql(";");
    // A warning that the fence expects: the text must be in its message, not in its HINT.
    const warning = (text: string) => ({ severity: "WARNING" as const, text });
    await session.sql("SELECT warn;", undefined, warning("smaller than one second"));
    await expect(session.sql("SELECT warn;", undefined, warning("microseconds"))).rejects.toThrow(
      'the statement succeeded, but psql printed no WARNING that contains "microseconds"',
    );
    await expect(
      session.sql("SELECT warn;", undefined, { severity: "NOTICE", text: "smaller" }),
    ).rejects.toThrow("psql printed no NOTICE");
    // A fence that starts with a backslash is a psql command.
    await session.shell("\\password postgres", [
      { prompt: "Enter new password", send: "pw\r", shown: "<PASSWORD>" },
      { prompt: "Enter it again:", send: "pw\r", shown: "<PASSWORD>" },
    ]);
    expect(session.inPsql).toBe(true);
    // Any other fence quits psql first.
    await session.shell("echo back in bash", []);
    expect(session.inPsql).toBe(false);
  } finally {
    await session.close();
  }
});

test("sends the rest of a fence to psql when a line of the fence opens it", async () => {
  const session = await start();
  try {
    await session.shell("psql\nSELECT 2;", []);
    expect(session.inPsql).toBe(true);
    await expect(session.shell("psql\nSELECT nope;", [])).rejects.toThrow("psql reported an error");
  } finally {
    await session.close();
  }
});

test("fails a fence with a psql error also when the fence quits psql", async () => {
  const session = await start();
  try {
    await session.shell("psql\nSELECT 2;\n\\q", []);
    expect(session.inPsql).toBe(false);
    await expect(session.shell("psql\nSELECT nope;\n\\q", [])).rejects.toThrow(
      "psql reported an error",
    );
  } finally {
    await session.close();
  }
});

test("runs a line with an exclamation mark in double quotes", async () => {
  const session = await start();
  try {
    await session.shell("true", []);
    await session.shell('echo "Secret!2024" > mark.txt', []);
    await session.shell('test "$(cat mark.txt)" = "Secret!2024"', []);
  } finally {
    await session.close();
  }
});

test("leaves a command with ready running, and stops it before the next fence", async () => {
  const session = await start();
  try {
    await session.shell('echo starting; echo "server is ready"; sleep 600', [], "server is ready");
    // The next fence stops the command with Ctrl-C.
    await session.shell("echo after", []);
    await expect(session.shell("echo done", [], "never printed")).rejects.toThrow(
      'the command finished, and "never printed" did not appear',
    );
  } finally {
    await session.close();
  }
});

test("passes a fence with an expected error only when a command fails with that text", async () => {
  const session = await start();
  try {
    await session.shell("ls /no/such/path", [], undefined, "No such file");
    await expect(session.shell("ls /no/such/path", [], undefined, "other text")).rejects.toThrow(
      'the command failed, but its output does not contain "other text"',
    );
    await expect(session.shell("true", [], undefined, "No such file")).rejects.toThrow(
      'the fence succeeded, but a failure with "No such file" was expected',
    );
  } finally {
    await session.close();
  }
});

// The race of the stop: bash prints the ready text, and a Ctrl-C that comes before the command owns
// the terminal goes to bash. The test cannot make that moment long, so it checks the rule that
// prevents the race: no Ctrl-C while the shell owns the terminal.
test("presses Ctrl-C only after the command owns the terminal", async () => {
  let asked = 0;
  // The first answers are the two moments before the command owns the terminal: the shell owns
  // it, then the fork of the shell owns it before the exec. Then the real owner.
  const owner = async (pid: number) => {
    asked++;
    if (asked <= 2) return { pgrp: pid, shell: "bash", foreground: pid, job: "bash" };
    if (asked <= 4) return { pgrp: pid, shell: "bash", foreground: pid + 1, job: "bash" };
    return hostTerminalOwner(pid);
  };
  const session = await start(owner);
  try {
    await session.shell('echo "server is ready"; sleep 600', [], "server is ready");
    await session.shell("echo after", []);
    expect(asked).toBeGreaterThan(4);
  } finally {
    await session.close();
  }
});

test("does not press Ctrl-C when the command ended by itself", async () => {
  const session = await start();
  try {
    await session.shell('echo "server is ready"; sleep 0.2', [], "server is ready");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    // A Ctrl-C at the prompt prints a second status line, and the line after the fence would
    // read it as its own.
    await session.shell("echo after", []);
    await session.shell("test after = after", []);
  } finally {
    await session.close();
  }
});

test("reads the owner of the terminal from /proc/<pid>/stat", () => {
  const shell = "1234 (bash) S 1 1234 1234 34816 1300 4194560 1 0";
  expect(parseProcStat(`${shell}\n1300 (sleep) S 1234 1300 1234 34816 1300 0\n`)).toEqual({
    pgrp: 1234,
    shell: "bash",
    foreground: 1300,
    job: "sleep",
  });
  expect(parseProcStat("1234 (my prog) S 1 7 7 0 -1 0")).toEqual({
    pgrp: 7,
    shell: "my prog",
    foreground: -1,
    job: undefined,
  });
  expect(parseProcStat("")).toBeUndefined();
});

test("a command owns the terminal only after its exec", () => {
  const base = { pgrp: 10, shell: "bash" };
  expect(commandOwnsTerminal({ ...base, foreground: 10, job: "bash" })).toBe(false);
  expect(commandOwnsTerminal({ ...base, foreground: 11, job: "bash" })).toBe(false);
  expect(commandOwnsTerminal({ ...base, foreground: 11, job: undefined })).toBe(false);
  expect(commandOwnsTerminal({ ...base, foreground: 11, job: "sleep" })).toBe(true);
});
