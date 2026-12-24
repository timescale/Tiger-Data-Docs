// The Windows path of the install guide, on this Windows computer: the `windows` machine of
// lib/machines.ts. shell.spec.ts leaves the variants on this machine to this spec.
//
// The guide is prose, so this spec does each step as a reader does. lib/windows.ts reads from the
// page the fences, names, paths and the releases link that the spec uses:
//
// 1. Check that pg_config runs. When it does not, add the bin folder of PostgreSQL to the Path,
//    as the page says. The nightly workflow installs PostgreSQL first, with its installer.
// 2. Download the installer for the PostgreSQL version from the latest release on the releases
//    page that the page links to, and unzip it to a new folder.
// 3. Run setup.exe in its folder, as Administrator, and complete its wizard: run
//    timescaledb-tune, give the path of postgresql.conf, and accept each recommendation.
// 4. Run the PowerShell fence that restarts the service.
// 5. Run the psql fence, then each sql fence as the input of the psql fence: one psql for each
//    fence, as sql.spec.ts runs each fence in a psql of its own.
// 6. Check that the database has the TimescaleDB version of the download.

import { readdirSync, readFileSync, statSync, writeFileSync, mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { target, testId, type Result } from "./lib/db.ts";
import { MACHINES, run, skipReason } from "./lib/machines.ts";
import { errorMessage } from "./lib/psql-error.ts";
import {
  cloudSkipReason,
  findTestPages,
  type TestPage,
  type Variant,
  withTestId,
} from "./lib/resolve.ts";
import type { Answer, MachineStep } from "./lib/steps.ts";
import { tail, Terminal } from "./lib/terminal.ts";
import { windowsPlan, type WindowsPlan } from "./lib/windows.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MACHINE = "windows";
const PAGE = "src/content/docs/get-started/choose-your-path/install-timescaledb.mdx";
const WINDOWS = process.env.SystemRoot ?? "C:\\Windows";
const POWERSHELL = join(WINDOWS, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// What setup.exe prints when it is done, and after an error. It then waits for Enter.
const DONE = "TimescaleDB installation completed successfully.";
const CLOSE = "Press ENTER/Return key to close...";
// The answers of a reader who accepts timescaledb-tune and its recommendations, as the page says.
// setup.exe and timescaledb-tune read each answer from stdin, up to the line break.
const yes = (prompt: string): Answer => ({ prompt, send: "y\r\n", shown: "y" });

function output(text: string): string {
  return text.trim() ? `\n${tail(text, 40)}` : "";
}

const location = (step: MachineStep) => ({ file: join(ROOT, step.file), line: step.line, column: 1 });

// The environment of a reader. The runner sets PGDATA, PGBIN, PGUSER, PGPASSWORD and PGROOT for a
// PostgreSQL of its own. The computer of a reader has none of them, so the test removes them.
function readerEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PG/i.test(name)));
}

// The environment with `dir` at the start of the Path. Windows spells the name "Path".
function withPath(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "Path";
  return { ...env, [key]: `${dir};${env[key] ?? ""}` };
}

// Run a PowerShell script in Windows PowerShell, which each Windows computer has. A failed command
// stops the script with status 1.
let scripts = 0;
function powershell(script: string, env: NodeJS.ProcessEnv, dir: string): Promise<Result> {
  const file = join(dir, `step-${++scripts}.ps1`);
  writeFileSync(file, `$ErrorActionPreference = 'Stop'\r\n${script}\r\n`);
  return run(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { env });
}

// The last lines of the newest log file of the server, for a failure.
function serverLog(plan: WindowsPlan): string {
  const dir = join(dirname(plan.conf), "log");
  try {
    const files = readdirSync(dir)
      .map((name) => join(dir, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return files.length ? `\nThe log of the server (${files[0]}):\n${tail(readFileSync(files[0], "utf8"), 20)}` : "";
  } catch {
    return "";
  }
}

async function runWindows(plan: WindowsPlan): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "docs-tests-windows-"));
  let env = readerEnv();

  await test.step("Run as Administrator: the test runs elevated", async () => {
    const check = await powershell(
      "if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }",
      env,
      work,
    );
    if (check.code !== 0)
      throw new Error("the page runs setup.exe with Run as Administrator, but the test does not run as Administrator");
  });

  await test.step(`Check that you can run pg_config (PostgreSQL ${plan.major})`, async () => {
    const version = async () => {
      try {
        return await run("pg_config", ["--version"], { env });
      } catch {
        return undefined; // pg_config is not on the Path.
      }
    };
    let result = await version();
    if (result?.code !== 0) {
      console.log(`pg_config does not run, so the test adds ${plan.bin} to the Path, as the page says`);
      env = withPath(env, plan.bin);
      result = await version();
    }
    if (result?.code !== 0)
      throw new Error(`pg_config does not run, also with ${plan.bin} in the Path${output((result?.stdout ?? "") + (result?.stderr ?? ""))}`);
    if (!result.stdout.startsWith(`PostgreSQL ${plan.major}.`))
      throw new Error(
        `pg_config reports "${result.stdout.trim()}", but the page restarts the service of PostgreSQL ${plan.major}`,
      );
    console.log(`pg_config: ${result.stdout.trim()}`);
  });

  const zip = join(work, basename(new URL(plan.download).pathname));
  const installDir = join(work, "install_dir");
  let version = "";
  await test.step(`Download ${basename(zip)} from the latest release on ${plan.releases}, and unzip it`, async () => {
    const response = await fetch(plan.download);
    if (!response.ok)
      throw new Error(
        `the latest release on ${plan.releases}, which the page links to, has no ${basename(zip)}: HTTP ${response.status} for ${plan.download}`,
      );
    writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
    const unzip = await powershell(
      "Expand-Archive -LiteralPath $env:DOCS_TEST_ZIP -DestinationPath $env:DOCS_TEST_DIR",
      { ...env, DOCS_TEST_ZIP: zip, DOCS_TEST_DIR: installDir },
      work,
    );
    if (unzip.code !== 0) throw new Error(`Expand-Archive failed${output(unzip.stdout + unzip.stderr)}`);
    const setup = join(installDir, plan.folder, plan.setup);
    if (!existsSync(setup))
      throw new Error(`the zip has no ${plan.folder}\\${plan.setup}, which the page tells the reader to run`);
    const control = readFileSync(join(installDir, plan.folder, "timescaledb.control"), "utf8");
    version = /default_version\s*=\s*'([^']+)'/.exec(control)?.[1] ?? "";
    if (!version) throw new Error(`the zip has no version in timescaledb.control:\n${control}`);
    console.log(`downloaded TimescaleDB ${version} from ${plan.download}`);
  });

  await test.step(`Run ${plan.folder}\\${plan.setup} as Administrator, and complete the wizard`, async () => {
    const dir = join(installDir, plan.folder);
    const terminal = new Terminal([join(dir, plan.setup)], { cwd: dir, env, pty: false });
    const answers = [
      yes("[(y)es / (n)o]: "), // setup.exe: run timescaledb-tune now?
      { prompt: "Please enter the path to your postgresql.conf:", send: `${plan.conf}\r\n`, shown: plan.conf },
      yes("[(y)es/(n)o]: "), // timescaledb-tune: shared_preload_libraries, and tune the settings?
      yes("[(y)es/(s)kip/(q)uit]: "), // timescaledb-tune: each group of settings
    ];
    const answered: string[] = [];
    try {
      await terminal.waitFor(
        (text) => {
          const at = text.indexOf(CLOSE);
          return at < 0 ? undefined : { value: true, end: at + CLOSE.length };
        },
        { from: 0, answers, idleMs: 120_000, answered },
      );
      terminal.write("\r\n");
    } finally {
      await terminal.close();
      console.log(`the wizard got these answers:\n${answered.join("\n")}`);
    }
    const text = terminal.text();
    if (!text.includes(DONE) || terminal.exitCode !== 0)
      throw new Error(`setup.exe exited with status ${terminal.exitCode}, without "${DONE}"${output(text)}`);
  });

  await test.step(`${plan.restart.file}:${plan.restart.line}`, async () => {
    const result = await powershell(plan.restart.text, env, work);
    if (result.code !== 0)
      throw new Error(`the fence exited with status ${result.code}${output(result.stdout + result.stderr)}${serverLog(plan)}`);
  }, { location: location(plan.restart) });

  await test.step("The server accepts connections", async () => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const ready = await run("pg_isready", ["-h", "localhost"], { env });
      if (ready.code === 0) return;
      if (Date.now() > deadline)
        throw new Error(`the server does not accept connections after 60 seconds${output(ready.stdout)}${serverLog(plan)}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  });

  // The psql fence is the same in PowerShell and in the Command Prompt. It runs in cmd.exe, which
  // passes the output of psql through as it is: Windows PowerShell can show the stderr of a program
  // as error records.
  const psql = (input: string) => run(plan.connect.text, [], { shell: true, input, env });
  const check = (result: Result, what: string) => {
    const error = errorMessage(result.stderr);
    if (result.code !== 0 || error)
      throw new Error(`${what} failed with status ${result.code}${output(result.stdout + result.stderr)}`);
  };

  await test.step(`${plan.connect.file}:${plan.connect.line}`, async () => check(await psql(""), "psql"), {
    location: location(plan.connect),
  });

  for (const step of plan.sql) {
    const where = `${step.file}:${step.line}`;
    if (step.kind === "skip") {
      test.info().annotations.push({ type: "skipped fence", description: `${where}: ${step.reason}` });
      await test.step(where, (info) => info.skip(true, step.reason), { location: location(step) });
      continue;
    }
    await test.step(where, async () => check(await psql(step.text), "the fence"), { location: location(step) });
  }

  await test.step(`The database has TimescaleDB ${version}`, async () => {
    const result = await psql("SELECT 'docs-test-version:' || extversion FROM pg_extension WHERE extname = 'timescaledb';");
    check(result, "the query of the extension version");
    const found = /docs-test-version:(\S+)/.exec(result.stdout)?.[1];
    if (found !== version)
      throw new Error(`the database has TimescaleDB ${found ?? "not at all"}, and the download has ${version}`);
    console.log(`the database of the psql fence has TimescaleDB ${found}`);
  });
}

async function runVariant(page: TestPage, variant: Variant): Promise<void> {
  if (target() === "cloud") {
    const reason = cloudSkipReason(page) ?? "a page with variants runs on its machines only";
    test.skip(true, reason);
  }
  if (page.rel !== PAGE)
    throw new Error(`${page.rel} names the ${MACHINE} machine, and windows.spec.ts runs only the Windows path of ${PAGE}`);
  const { plan, problems } = windowsPlan(page.file, {
    root: ROOT,
    vars: withTestId({ ...page.vars, ...variant.vars }, testId(page.rel)),
    tabs: variant.tabs,
  });
  problems.unshift(...page.problems);
  // Nothing runs when the page has a problem, as in shell.spec.ts.
  if (problems.length) throw new Error(problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join("\n"));
  const notHere = skipReason(MACHINE);
  if (notHere) test.skip(true, notHere);
  test.setTimeout(MACHINES[MACHINE].timeoutMs);
  test.info().annotations.push({ type: "machine", description: `${MACHINE}: ${MACHINES[MACHINE].description}` });
  await runWindows(plan!);
}

for (const page of findTestPages(ROOT)) {
  const variants: Variant[] = page.variants ?? [{ name: "", tabs: [], machine: page.machine }];
  for (const variant of variants) {
    if (variant.machine !== MACHINE) continue;
    const title = variant.name ? `${page.rel} (${variant.name})` : page.rel;
    test(title, { tag: `@machine:${MACHINE}` }, () => runVariant(page, variant));
  }
}
