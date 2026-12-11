// The session on this computer, with bash and a small stand-in for psql, so the test needs no
// Docker and no PostgreSQL. It needs python3, for lib/pty-bridge.py.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { Session } from "./session.ts";
import type { Answer } from "./steps.ts";

// A psql that shows the default prompts. It prints an error for a line with "nope", waits for a
// semicolon at the end of a statement, and asks for a password twice on \password.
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
    *';') echo ' ?column? '; prompt='postgres=# ' ;;
    *) prompt='postgres-# ' ;;
  esac
done
`;

const dirs: string[] = [];
test.afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "docs-tests-session-"));
  dirs.push(dir);
  writeFileSync(join(dir, "psql"), FAKE_PSQL);
  chmodSync(join(dir, "psql"), 0o755);
  return Session.start(["bash", "--noprofile", "--norc", "--noediting", "-i"], {
    idleMs: 3000,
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
