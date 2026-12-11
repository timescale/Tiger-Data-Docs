// One test for each page that names a machine in `test.machine`, and one test for each variant of a
// page with `test.variants`. The test starts the machine (lib/machines.ts), opens the shell of a
// reader on it (lib/session.ts), and runs the shell fences and the sql fences of the page in page
// order, one step for each fence. sql.spec.ts runs the pages without a machine.
//
// A sql fence goes to the psql of the session when a fence opened psql there. Otherwise it runs in
// a psql of its own, on the postgres database of the machine. A fence in <TestOnly> never goes to
// the session psql, so a hidden check does not change what the reader's psql shows.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { target } from "./lib/db.ts";
import { enabledMachines, MACHINES, startMachine, type Machine } from "./lib/machines.ts";
import { findTestPages, type TestPage, type Variant } from "./lib/resolve.ts";
import { Session } from "./lib/session.ts";
import { runSqlStep } from "./lib/sql-step.ts";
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
  if (!step.hidden && session.inPsql && (step.kind === "run" || step.kind === "error")) {
    await session.sql(step.text, step.kind === "error" ? step.error : undefined);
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

async function runVariant(page: TestPage, variant: Variant): Promise<void> {
  if (target() === "cloud") {
    const reason = "the page runs shell commands on a machine, and the cloud target runs SQL pages only";
    console.log(`skipped ${page.rel} on Tiger Cloud: ${reason}`);
    test.skip(true, reason);
  }
  if (variant.skip) {
    console.log(`skipped ${page.rel} (${variant.name}): ${variant.skip}`);
    test.skip(true, variant.skip);
  }
  const name = variant.machine!;
  const spec = MACHINES[name];
  const { steps, problems } = extractMachineSteps(page.file, {
    root: ROOT,
    vars: page.vars,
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
  if (!enabledMachines().has(name)) {
    const reason = `the ${name} machine runs only when DOCS_TEST_MACHINES names it`;
    test.skip(true, reason);
  }
  test.setTimeout(spec.timeoutMs);
  test.info().annotations.push({ type: "machine", description: `${name}: ${spec.description}` });

  const machine = await startMachine(name);
  const cleanups: MachineStep[] = [];
  let failure: unknown;
  let session: Session | undefined;
  try {
    session = await Session.start(machine.shell.argv, {
      idleMs: IDLE_MS,
      cwd: machine.shell.cwd,
      env: machine.shell.env,
    });
    for (const step of steps) {
      const where = `${step.file}:${step.line}`;
      if (step.kind === "skip") {
        // The annotation goes to the JUnit file. The log line goes to the console.
        const skip = `${where}: ${step.reason}`;
        test.info().annotations.push({ type: "skipped fence", description: skip });
        console.log(`skipped ${skip}`);
        await test.step(where, (info) => info.skip(true, step.reason), {
          location: location(step),
        });
        continue;
      }
      // A cleanup fence runs at the end, also after a failure. It runs only when the test got
      // to it, so it never removes what an earlier step did not create.
      if (step.cleanup) {
        cleanups.unshift(step);
        continue;
      }
      await test.step(where, () => runStep(machine, session!, step), {
        location: location(step),
      });
    }
  } catch (error) {
    failure = error;
  } finally {
    await session?.close();
    for (const step of cleanups) {
      const where = `${step.file}:${step.line} (cleanup)`;
      try {
        await test.step(where, async () => {
          const result = await machine.run(step.text, step.user);
          if (result.code !== 0)
            throw new Error(
              `the cleanup exited with status ${result.code}${output(result.stdout + result.stderr)}`,
            );
        }, { location: location(step) });
      } catch (error) {
        failure ??= error;
      }
    }
    await machine.stop();
  }
  if (failure) throw failure;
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
    const title = variant.name ? `${page.rel} (${variant.name})` : page.rel;
    const tag = `@machine:${variant.machine ?? "none"}`;
    test(title, { tag }, () => runVariant(page, variant));
  }
}
