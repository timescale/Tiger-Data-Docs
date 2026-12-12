// The machines that the shell fences of a page run on.
//
// A machine is a container that the test starts with Docker on the computer that runs the tests,
// and removes at the end of the test. Each test gets a machine of its own, so a page can change the
// configuration of the server, restart it, or write to any path. The test never starts a virtual
// machine or a cloud instance. Some machines are not containers: `docker` is this computer with its
// Docker, for the pages that run `docker` commands, and `kind` is this computer with a new local
// Kubernetes cluster. The host machines (`macos-homebrew`, `macos-macports`, `windows`) are this
// computer itself: the commands of the page install packages on it and start services on it.
//
// A page names its machine in `test.machine`, or one machine for each variant in `test.variants`.
// Only the `timescaledb` machine runs by default. The others are slower, or use the Docker of this
// computer, so they run only when DOCS_TEST_MACHINES names them (a list separated by commas, or
// `all`). The nightly workflow does that. `all` does not include the host machines: they change
// this computer, so they run only when DOCS_TEST_MACHINES gives their names.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IMAGE, PSQL_ENV, type Result } from "./db.ts";
import { parseProcStat, procStatScript, type TerminalOwner } from "./session.ts";

const MACHINE_DIR = fileURLToPath(new URL("../machines/", import.meta.url));

type Kind = "timescaledb" | "systemd" | "docker" | "kind" | "host";

interface Spec {
  kind: Kind;
  description: string;
  timeoutMs: number; // the time limit of one test on the machine
  dockerfile?: string; // for a systemd machine, in tests/docs/machines/
  platform?: string; // for an image that has no build for the CPU of this computer
  bootsOn?: string; // the only CPU of Docker on which the machine boots, when it has one
  os?: NodeJS.Platform; // for a host machine: the operating system that this computer must run
  // The spec that runs the variants on this machine, when shell.spec.ts cannot: for example, a
  // guide whose steps are prose.
  spec?: string;
}

const MINUTE = 60_000;

export const MACHINES: Record<string, Spec> = {
  timescaledb: {
    kind: "timescaledb",
    description: `the TimescaleDB image (${IMAGE}), with its server running`,
    // More than the idle limit of a step (IDLE_MS in shell.spec.ts), so that a prompt without an
    // answer fails with the output of the terminal, not with the time limit of the test.
    timeoutMs: 10 * MINUTE,
  },
  ubuntu: {
    kind: "systemd",
    description: "Ubuntu 24.04 with systemd, sudo and the user reader",
    timeoutMs: 20 * MINUTE,
    dockerfile: "ubuntu.Dockerfile",
  },
  debian: {
    kind: "systemd",
    description: "Debian 13 with systemd, sudo and the user reader",
    timeoutMs: 20 * MINUTE,
    dockerfile: "debian.Dockerfile",
  },
  // The guide to build from source expects PostgreSQL, its development files, CMake, a C compiler
  // and git. This machine has them, and nothing that the guide builds.
  source: {
    kind: "systemd",
    description:
      "Debian 13 with systemd, sudo, the user reader, PostgreSQL 17 with its development files, CMake, a C compiler and git",
    timeoutMs: 30 * MINUTE,
    dockerfile: "source.Dockerfile",
  },
  // The RPM packages of TimescaleDB, the Fedora packages of PostgreSQL and the image of Arch Linux
  // exist for x86_64 only. These machines run as amd64: natively on an x64 computer, as the
  // nightly workflow runs them, and under Rosetta on Apple silicon.
  redhat: {
    kind: "systemd",
    description: "Red Hat UBI 9 (amd64) with systemd, sudo and the user reader",
    timeoutMs: 30 * MINUTE,
    dockerfile: "redhat.Dockerfile",
    platform: "linux/amd64",
  },
  rocky: {
    kind: "systemd",
    description: "Rocky Linux 9 (amd64) with systemd, sudo and the user reader",
    timeoutMs: 30 * MINUTE,
    dockerfile: "rocky.Dockerfile",
    platform: "linux/amd64",
  },
  fedora: {
    kind: "systemd",
    description: "Fedora 44 (amd64) with systemd, sudo and the user reader",
    timeoutMs: 30 * MINUTE,
    dockerfile: "fedora.Dockerfile",
    platform: "linux/amd64",
  },
  arch: {
    kind: "systemd",
    description: "Arch Linux (amd64) with systemd, sudo and the user reader",
    timeoutMs: 30 * MINUTE,
    dockerfile: "arch.Dockerfile",
    platform: "linux/amd64",
    // Its systemd exits at start under Rosetta.
    bootsOn: "amd64",
  },
  docker: {
    kind: "docker",
    description: "this computer, with its Docker",
    timeoutMs: 15 * MINUTE,
  },
  kind: {
    kind: "kind",
    description: "this computer, with a new kind cluster",
    timeoutMs: 20 * MINUTE,
  },
  // This Mac itself, with no container. The page installs Homebrew or MacPorts packages on it and
  // starts services on it. The nightly workflow runs these machines on a new macOS runner for
  // each job. Homebrew and MacPorts both install PostgreSQL, so each one has a machine and a job
  // of its own.
  "macos-homebrew": {
    kind: "host",
    description: "this Mac, with Homebrew",
    timeoutMs: 40 * MINUTE,
    os: "darwin",
  },
  "macos-macports": {
    kind: "host",
    description: "this Mac, with MacPorts",
    timeoutMs: 40 * MINUTE,
    os: "darwin",
  },
  // This Windows computer itself, with no container. The page installs TimescaleDB into the
  // PostgreSQL of the computer and restarts its service. The Windows guide is prose (run an
  // installer and answer its wizard), so windows.spec.ts runs it, not shell.spec.ts. The nightly
  // workflow runs this machine on a new Windows runner for each job.
  windows: {
    kind: "host",
    description: "this Windows computer, with PostgreSQL from its installer",
    timeoutMs: 20 * MINUTE,
    os: "win32",
    spec: "windows.spec.ts",
  },
};

// The machines that this run starts. The others are skipped, with the reason. `all` names each
// machine except the host machines. A host machine changes this computer, so it runs only when
// the list gives its name.
export function enabledMachines(env = process.env): Set<string> {
  const value = (env.DOCS_TEST_MACHINES || "timescaledb").trim();
  if (value === "all")
    return new Set(Object.keys(MACHINES).filter((name) => MACHINES[name].kind !== "host"));
  return new Set(value.split(",").map((name) => name.trim()));
}

// Why this run does not start the machine, or undefined when it does.
export function skipReason(
  machineName: string,
  env = process.env,
  platform = process.platform,
): string | undefined {
  if (!enabledMachines(env).has(machineName))
    return MACHINES[machineName]?.kind === "host"
      ? `the ${machineName} machine changes this computer, so it runs only when DOCS_TEST_MACHINES gives its name (all does not include it)`
      : `the ${machineName} machine runs only when DOCS_TEST_MACHINES names it`;
  return cannotBoot(machineName, platform);
}

// Why this computer cannot boot the machine, or undefined when it can.
export function cannotBoot(machineName: string, platform = process.platform): string | undefined {
  const spec = MACHINES[machineName];
  if (spec?.os && spec.os !== platform)
    return `the ${machineName} machine is this computer, and it must run ${spec.os}, not ${platform}`;
  if (!spec?.bootsOn) return undefined;
  const arch = spawnSync("docker", ["version", "--format", "{{.Server.Arch}}"], {
    encoding: "utf8",
  }).stdout.trim();
  if (arch === spec.bootsOn) return undefined;
  return `the ${machineName} machine boots only on Docker for ${spec.bootsOn}, and this Docker is for ${arch || "an unknown CPU"}`;
}

export interface Machine {
  description: string;
  // The command that starts the shell of the reader, on a terminal.
  shell: { argv: string[]; cwd?: string; env?: NodeJS.ProcessEnv };
  // Reads which process group owns the terminal of the shell. Undefined on this computer, where
  // the session reads it with ps.
  terminalOwner?: (pid: number) => Promise<TerminalOwner | undefined>;
  // Run a bash script outside the session: for a fence with `outside` or `user`, and for cleanup.
  // Without `user`, it runs as the user of the session.
  run(script: string, user?: string): Promise<Result>;
  // Run psql outside the session, on the postgres database, as the postgres user. Undefined when
  // the machine has no server of its own.
  psql?: (args: string[], input?: string) => Promise<Result>;
  stop(): Promise<void>;
}

// Run a command, and collect its output. With `shell`, the command is one line for the shell of
// the system (cmd.exe on Windows), and `args` must be empty.
export function run(
  command: string,
  args: string[],
  options: { input?: string; cwd?: string; env?: NodeJS.ProcessEnv; shell?: boolean } = {},
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: options.shell,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(options.input ?? "");
  });
}

async function check(what: string, result: Promise<Result>): Promise<Result> {
  const done = await result;
  if (done.code !== 0)
    throw new Error(`${what} failed:\n${done.stdout}${done.stderr}`);
  return done;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PSQL = ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"];

// A container machine: the shell, the scripts and psql run with `docker exec`.
function containerMachine(
  name: string,
  description: string,
  user: string,
  home: string,
): Machine {
  return {
    description,
    shell: {
      argv: [
        "docker",
        "exec",
        "-it",
        "-u",
        user,
        "-w",
        home,
        "-e",
        "TERM=dumb",
        name,
        "bash",
        "--noediting",
        "-i",
      ],
    },
    // The shell runs in the container, so its terminal is there too. Every image has /proc.
    terminalOwner: async (pid) =>
      parseProcStat((await run("docker", ["exec", name, "sh", "-c", procStatScript(pid)])).stdout),
    run: (script, as = user) =>
      run("docker", ["exec", "-i", "-u", as, "-w", home, name, "bash", "-e", "-c", script]),
    // The environment of the psql of the harness (PSQL_ENV in lib/db.ts), with `-e NAME=value`.
    psql: (args, input) =>
      run(
        "docker",
        [
          "exec",
          "-i",
          "-u",
          "postgres",
          "-w",
          "/tmp",
          ...Object.entries(PSQL_ENV).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
          name,
          "psql",
          ...PSQL,
          ...args,
        ],
        { input },
      ),
    stop: async () => {
      await run("docker", ["rm", "--force", "--volumes", name]);
    },
  };
}

async function startTimescaledb(name: string): Promise<Machine> {
  // Docker runs `sleep` as the main process, and the test starts the server beside it, so that a
  // page can stop and restart the server without stopping the container. --init reaps the
  // processes that the server leaves. The password is thrown away: a page that connects with a
  // password sets one in a hidden fixture.
  await check(
    "docker run",
    run("docker", [
      "run",
      "--detach",
      "--rm",
      "--init",
      "--name",
      name,
      "--label",
      "docs-tests",
      "--env",
      `POSTGRES_PASSWORD=${randomBytes(16).toString("hex")}`,
      "--entrypoint",
      "sleep",
      IMAGE,
      "infinity",
    ]),
  );
  const machine = containerMachine(name, MACHINES.timescaledb.description, "postgres", "/home/postgres");
  try {
    await check(
      "start the server",
      run("docker", [
        "exec",
        "--detach",
        name,
        "bash",
        "-c",
        "exec /docker-entrypoint.sh postgres >/tmp/postgres.log 2>&1",
      ]),
    );
    // The entrypoint starts a server on the socket only, then restarts it. Check TCP, so the check
    // passes only for the final server.
    const deadline = Date.now() + 120_000;
    for (;;) {
      const ready = await run("docker", ["exec", name, "pg_isready", "-q", "-h", "127.0.0.1"]);
      if (ready.code === 0) return machine;
      if (Date.now() > deadline) {
        const log = await run("docker", ["exec", name, "cat", "/tmp/postgres.log"]);
        throw new Error(`the server was not ready after 120 seconds:\n${log.stdout}`);
      }
      await sleep(500);
    }
  } catch (error) {
    await machine.stop();
    throw error;
  }
}

// One build of each image for each process. Docker caches the layers between runs.
const builds = new Map<string, Promise<string>>();
function buildImage(machineName: string, spec: Spec): Promise<string> {
  const tag = `docs-tests/${machineName}`;
  let build = builds.get(tag);
  if (!build) {
    // A pull of the base image can fail for a moment at the registry, so a failed build gets a
    // second try.
    const once = () =>
      check(
        `docker build of ${spec.dockerfile}`,
        run("docker", [
          "build",
          "--quiet",
          ...(spec.platform ? ["--platform", spec.platform] : []),
          "--tag",
          tag,
          "--file",
          join(MACHINE_DIR, spec.dockerfile!),
          MACHINE_DIR,
        ]),
      );
    build = once()
      .catch(() => sleep(10_000).then(once))
      .then(() => tag);
    builds.set(tag, build);
  }
  return build;
}

async function startSystemd(machineName: string, spec: Spec, name: string): Promise<Machine> {
  const image = await buildImage(machineName, spec);
  // systemd needs to manage the cgroups of the container, so the container is privileged and gets
  // a cgroup namespace of its own. The tmpfs mounts are the runtime directories that systemd
  // expects to be empty at boot.
  await check(
    "docker run",
    run("docker", [
      "run",
      "--detach",
      "--rm",
      "--privileged",
      "--cgroupns=private",
      "--tmpfs",
      "/run",
      "--tmpfs",
      "/run/lock",
      ...(spec.platform ? ["--platform", spec.platform] : []),
      "--name",
      name,
      "--label",
      "docs-tests",
      image,
    ]),
  );
  const machine = containerMachine(name, spec.description, "reader", "/home/reader");
  try {
    // systemctl prints no state, or "offline", until systemd answers on its bus, a moment after
    // the start. On a busy computer that moment can be long.
    const deadline = Date.now() + 120_000;
    let value = "";
    while ((!value || value === "offline") && Date.now() < deadline) {
      const state = await run("docker", [
        "exec",
        name,
        "timeout",
        "120",
        "systemctl",
        "is-system-running",
        "--wait",
      ]);
      value = state.stdout.trim();
      if (!value || value === "offline") await sleep(500);
    }
    if (value !== "running" && value !== "degraded") {
      const failed = await run("docker", ["exec", name, "systemctl", "--failed", "--no-legend"]);
      throw new Error(`systemd did not finish the boot (state "${value}"):\n${failed.stdout}`);
    }
    return machine;
  } catch (error) {
    await machine.stop();
    throw error;
  }
}

// The pages on the docker machine use the same container name and port, and the pages on a host
// machine use the same packages and services, so one test at a time holds this lock, also across
// the workers and the runs on this computer. A lock whose process is gone is stale, and the next
// test takes it.
const COMPUTER_LOCK = join(tmpdir(), "docs-tests-computer.lock");

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function lockComputer(): Promise<() => void> {
  for (;;) {
    try {
      mkdirSync(COMPUTER_LOCK);
      writeFileSync(join(COMPUTER_LOCK, "pid"), String(process.pid));
      return () => rmSync(COMPUTER_LOCK, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let pid = NaN;
      try {
        pid = Number(readFileSync(join(COMPUTER_LOCK, "pid"), "utf8"));
      } catch {
        // The other test made the folder and did not write its pid yet.
      }
      if (!Number.isNaN(pid) && !processAlive(pid))
        rmSync(COMPUTER_LOCK, { recursive: true, force: true });
      else await sleep(1000);
    }
  }
}

// This computer. The session runs in a new empty folder, with the environment of the test.
function hostMachine(description: string, env: NodeJS.ProcessEnv, stop: () => Promise<void>): Machine {
  const cwd = mkdtempSync(join(tmpdir(), "docs-tests-"));
  const shellEnv = { ...process.env, ...env, TERM: "dumb" };
  return {
    description,
    shell: {
      argv: ["bash", "--noprofile", "--norc", "--noediting", "-i"],
      cwd,
      env: shellEnv,
    },
    run: async (script, user) => {
      if (user)
        return { code: 1, stdout: "", stderr: `the ${description} machine cannot run a fence as ${user}` };
      return run("bash", ["-e", "-c", script], { cwd, env: shellEnv });
    },
    stop: async () => {
      await stop();
      // A container can leave files that this user cannot remove. A page removes them with a
      // cleanup fence. A file that is left only gives a warning: the folder is temporary.
      try {
        rmSync(cwd, { recursive: true, force: true, maxRetries: 2 });
      } catch (error) {
        console.warn(`cannot remove ${cwd}: ${(error as Error).message}`);
      }
    },
  };
}

async function startKind(id: string): Promise<Machine> {
  const cluster = `docs-tests-${id}`;
  const dir = mkdtempSync(join(tmpdir(), "docs-tests-kind-"));
  const kubeconfig = join(dir, "kubeconfig");
  // A network of its own, so that the test removes only what it created.
  const env = { ...process.env, KIND_EXPERIMENTAL_DOCKER_NETWORK: cluster };
  const stop = async () => {
    await run("kind", ["delete", "cluster", "--name", cluster, "--kubeconfig", kubeconfig], { env });
    await run("docker", ["network", "rm", cluster]);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await check(
      "kind create cluster",
      run(
        "kind",
        ["create", "cluster", "--name", cluster, "--kubeconfig", kubeconfig, "--wait", "180s"],
        { env },
      ),
    );
  } catch (error) {
    await stop();
    throw error;
  }
  // kind reads KIND_CLUSTER_NAME, so a fixture can load an image with `kind load`.
  return hostMachine(
    MACHINES.kind.description,
    { KUBECONFIG: kubeconfig, KIND_CLUSTER_NAME: cluster },
    stop,
  );
}

export async function startMachine(machineName: string): Promise<Machine> {
  const spec = MACHINES[machineName];
  if (!spec) throw new Error(`unknown machine "${machineName}"`);
  const id = randomBytes(4).toString("hex");
  const name = `docs-machine-${machineName}-${id}`;
  switch (spec.kind) {
    case "timescaledb":
      return startTimescaledb(name);
    case "systemd":
      return startSystemd(machineName, spec, name);
    case "docker":
    case "host": {
      const unlock = await lockComputer();
      return hostMachine(spec.description, {}, async () => unlock());
    }
    case "kind":
      return startKind(id);
  }
}
