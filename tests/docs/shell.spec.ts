// One test for each page that names a machine in `test.machine`, and one test for each variant of a
// page with `test.variants`. The test starts the machine (lib/machines.ts), opens the shell of a
// reader on it (lib/session.ts), and runs the shell fences and the sql fences of the page in page
// order, one step for each fence. sql.spec.ts runs the pages without a machine.
//
// A sql fence goes to the psql of the session when a fence opened psql there. Otherwise it runs in
// a psql of its own, on the postgres database of the machine. A fence in <TestOnly> never goes to
// the session psql, so a hidden check does not change what the reader's psql shows. A fence with
// expect=rows or expect=no-rows does not go there either: the session psql is a terminal, and it
// reports no row count.
//
// On the cloud target there is no machine. A page with `cloud` in its products runs its sql fences
// on the Tiger Cloud service in one psql, as sql.spec.ts does, and skips its shell fences and the
// sql fences with skipCloud, with the reasons.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { pageDatabase, releaseDatabase, target, testId } from "./lib/db.ts";
import {
  enabledMachines,
  MACHINES,
  skipReason,
  startMachine,
  type Machine,
} from "./lib/machines.ts";
import { PsqlSession } from "./lib/psql-session.ts";
import {
  cloudSkipReason,
  findTestPages,
  type TestPage,
  type Variant,
  withTestId,
} from "./lib/resolve.ts";
import { Session } from "./lib/session.ts";
import { checkFence, runSqlStep } from "./lib/sql-step.ts";
import { extractMachineSteps, type MachineStep } from "./lib/steps.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
// The longest silence while a command runs. A `go install` prints nothing for a minute or more.
const IDLE_MS = Number(process.env.DOCS_TEST_IDLE_SECONDS || 300) * 1000;

function output(text: string): string {
  return text.trim() ? `\n${text.trim()}` : "";
}

async function runStep(machine: Machine, session: Session, step: MachineStep): Promise<void> {
  if (step.lang === "shell") {
    if (step.outside) {
      const result = await machine.run(step.text, step.user);
      const out = result.stdout + result.stderr;
      if (step.kind === "error") {
        if (result.code === 0)
          throw new Error(`the fence succeeded, but a failure with "${step.error}" was expected`);
        if (!out.includes(step.error!))
          throw new Error(`the fence failed, but its output does not contain "${step.error}"${output(out)}`);
        return;
      }
      if (result.code !== 0)
        throw new Error(`the fence exited with status ${result.code}${output(out)}`);
      return;
    }
    await session.shell(
      step.text,
      step.answers,
      step.ready,
      step.kind === "error" ? step.error : undefined,
    );
    return;
  }
  if (!step.hidden && session.inPsql && step.kind !== "rows" && step.kind !== "no-rows") {
    const message =
      step.kind === "warning"
        ? { severity: "WARNING" as const, text: step.warning! }
        : step.kind === "notice"
          ? { severity: "NOTICE" as const, text: step.notice! }
          : undefined;
    await session.sql(step.text, step.kind === "error" ? step.error : undefined, message);
    return;
  }
  if (!machine.psql)
    throw new Error(
      "this machine has no server of its own, so a sql fence outside psql has nowhere to run",
    );
  await runSqlStep(machine.psql, step);
}

const location = (step: MachineStep) => ({
  file: join(ROOT, step.file),
  line: step.line,
  column: 1,
});

function skipStep(step: MachineStep, reason: string): Promise<void> {
  // The annotation goes to the JUnit file. The log line goes to the console.
  const where = `${step.file}:${step.line}`;
  const skip = `${where}: ${reason}`;
  test.info().annotations.push({ type: "skipped fence", description: skip });
  console.log(`skipped ${skip}`);
  return test.step(where, (info) => info.skip(true, reason), { location: location(step) });
}

async function runOnCloud(page: TestPage): Promise<void> {
  const notOnCloud =
    cloudSkipReason(page) ??
    (page.variants ? "a page with variants runs on its machines only" : undefined);
  if (notOnCloud) {
    console.log(`skipped ${page.rel} on Tiger Cloud: ${notOnCloud}`);
    test.skip(true, notOnCloud);
  }
  const { steps, problems } = extractMachineSteps(page.file, {
    root: ROOT,
    vars: withTestId(page.vars, testId(page.rel)),
  });
  problems.unshift(...page.problems);
  if (problems.length)
    throw new Error(problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join("\n"));
  const database = await pageDatabase(page.rel, page);
  const reasonOf = (step: MachineStep) =>
    step.kind === "skip"
      ? step.reason
      : step.lang === "shell"
        ? "the cloud target has no machine, so it runs no shell fence"
        : step.skipCloud;
  const runs = steps.filter((step) => !reasonOf(step));
  const session = await PsqlSession.open(
    database,
    runs.map((step) => ({ file: step.file, line: step.line, text: step.text })),
  );
  cloudSession = session;
  for (const step of steps) {
    const reason = reasonOf(step);
    if (reason) {
      await skipStep(step, reason);
      continue;
    }
    await test.step(
      `${step.file}:${step.line}`,
      async () =>
        checkFence(
          step,
          await session.run(runs.indexOf(step), { keepGoing: step.kind === "error" }),
        ),
      { location: location(step) },
    );
  }
  await session.close();
  cloudSession = undefined;
  await releaseDatabase(database, page.rel);
}

// The psql of a page on the cloud target, while the test runs.
let cloudSession: PsqlSession | undefined;

// The machine of the running test, with its session and the cleanup fences that the test got to.
interface Run {
  machine: Machine;
  session?: Session;
  cleanups: MachineStep[];
  finished?: Promise<unknown>;
}
let current: Run | undefined;

// Close the session, run the cleanup fences, and stop the machine, once. Returns the first failure
// of a cleanup fence.
function finish(run: Run): Promise<unknown> {
  run.finished ??= (async () => {
    let failure: unknown;
    await run.session?.close();
    for (const step of run.cleanups) {
      const where = `${step.file}:${step.line} (cleanup)`;
      try {
        await test.step(
          where,
          async () => {
            const result = await run.machine.run(step.text, step.user);
            if (result.code !== 0)
              throw new Error(
                `the cleanup exited with status ${result.code}${output(result.stdout + result.stderr)}`,
              );
          },
          { location: location(step) },
        );
      } catch (error) {
        failure ??= error;
      }
    }
    await run.machine.stop();
    if (current === run) current = undefined;
    return failure;
  })();
  return run.finished;
}

// A test that hits its time limit stops where it is, so its own cleanup does not run. This hook
// runs after it, also after a timeout, and does the cleanup.
test.afterEach(async () => {
  if (current) await finish(current);
  await cloudSession?.close();
  cloudSession = undefined;
});

async function runVariant(page: TestPage, variant: Variant): Promise<void> {
  if (target() === "cloud") return runOnCloud(page);
  if (variant.skip) {
    console.log(`skipped ${page.rel} (${variant.name}): ${variant.skip}`);
    test.skip(true, variant.skip);
  }
  const name = variant.machine!;
  const spec = MACHINES[name];
  const { steps, problems } = extractMachineSteps(page.file, {
    root: ROOT,
    vars: withTestId({ ...page.vars, ...variant.vars }, testId(page.rel)),
    tabs: variant.tabs.length ? variant.tabs : undefined,
  });
  problems.unshift(...page.problems);
  if (!spec)
    problems.unshift({
      file: page.rel,
      line: 1,
      message: `unknown machine "${name}"; the machines are ${Object.keys(MACHINES).join(", ")}`,
    });
  if (problems.length) {
    // Nothing runs when the page has a problem: a test with a missing value is not evidence.
    throw new Error(problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join("\n"));
  }
  const notHere = skipReason(name);
  if (notHere) {
    if (enabledMachines().has(name)) console.log(`skipped ${page.rel} (${variant.name}): ${notHere}`);
    test.skip(true, notHere);
  }
  test.setTimeout(spec.timeoutMs);
  test.info().annotations.push({ type: "machine", description: `${name}: ${spec.description}` });

  const machine = await startMachine(name);
  const run: Run = { machine, cleanups: [] };
  current = run;
  let failure: unknown;
  try {
    run.session = await Session.start(machine.shell.argv, {
      idleMs: IDLE_MS,
      terminalOwner: machine.terminalOwner,
      cwd: machine.shell.cwd,
      env: machine.shell.env,
    });
    for (const step of steps) {
      const where = `${step.file}:${step.line}`;
      if (step.kind === "skip") {
        await skipStep(step, step.reason!);
        continue;
      }
      // A cleanup fence runs at the end, also after a failure. It runs only when the test got
      // to it, so it never removes what an earlier step did not create.
      if (step.cleanup) {
        run.cleanups.unshift(step);
        continue;
      }
      await test.step(where, () => runStep(machine, run.session!, step), {
        location: location(step),
      });
    }
  } catch (error) {
    failure = error;
  }
  const cleanupFailure = await finish(run);
  if (failure ?? cleanupFailure) throw failure ?? cleanupFailure;
}

for (const page of findTestPages(ROOT)) {
  if (!page.machine && !page.variants) {
    // A page without a machine runs its sql fences in sql.spec.ts. A shell fence there would not
    // run, so it is a failure, unless it has `notest`.
    const { steps } = extractMachineSteps(page.file, { root: ROOT, vars: page.vars });
    const shell = steps.find((s) => s.lang === "shell" && s.kind !== "skip");
    if (shell)
      test(`${page.rel} (shell fences)`, () => {
        throw new Error(
          `${shell.file}:${shell.line}: a shell fence runs only on a page with a machine; name one in test.machine, or give the fence notest="the reason"`,
        );
      });
    continue;
  }
  const variants: Variant[] = page.variants ?? [
    { name: "", tabs: [], machine: page.machine },
  ];
  for (const variant of variants) {
    // A machine with a spec of its own: that spec runs the variant (see lib/machines.ts).
    if (variant.machine && MACHINES[variant.machine]?.spec) continue;
    const title = variant.name ? `${page.rel} (${variant.name})` : page.rel;
    const tag = `@machine:${variant.machine ?? "none"}`;
    test(title, { tag }, () => runVariant(page, variant));
  }
}
