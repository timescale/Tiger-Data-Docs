// The Windows path of the install guide, as windows.spec.ts runs it.
//
// The Windows guide is prose: install PostgreSQL with its installer, download and unzip the
// TimescaleDB installer, run setup.exe as Administrator and complete its wizard. Then a PowerShell
// fence restarts the PostgreSQL service, and the shared steps connect with psql and create the
// extension. windows.spec.ts does each step as a reader does. This module reads from the page each
// fence, name, path and link that the spec uses, so the test fails when the page stops showing
// one of them:
//
// - The fences of the variant, in page order: one PowerShell fence that restarts the service
//   `postgresql-x64-<version>`, one shell fence that opens psql, then sql fences. A fence of
//   another kind fails the test, because the spec does not know how to run it.
// - The names in code font that the spec uses, such as `setup.exe` and `Run as Administrator`.
// - The link in the download table to the installer for the PostgreSQL version of the restart
//   fence. The text of the link must be the name of the file that it downloads.

import { checkLabel, codeSpans, pageLinks } from "./labels.ts";
import { relPath, type Problem } from "./resolve.ts";
import { extractMachineSteps, SHELL_LANGS, type MachineStep } from "./steps.ts";

const SPEC = "windows.spec.ts";
const RESTART = /^Restart-Service (postgresql-x64-(\d+))$/;
const INSTALL_DIR = "<install_dir>\\";
const VERSION = "<version>";

export interface WindowsPlan {
  major: string; // the major version of PostgreSQL in the restart fence, for example "18"
  service: string; // the service that the restart fence names
  bin: string; // the folder of pg_config
  conf: string; // the postgresql.conf that the wizard asks for
  download: string; // the link to the installer for `major`
  folder: string; // the folder in the zip that holds setup.exe
  setup: string; // the file that the reader runs as Administrator
  restart: MachineStep; // the PowerShell fence
  connect: MachineStep; // the shell fence that opens psql
  sql: MachineStep[]; // the sql fences after it
}

export function windowsPlan(
  pageFile: string,
  { root, vars, tabs }: { root: string; vars: Record<string, string>; tabs: string[] },
): { plan?: WindowsPlan; problems: Problem[] } {
  const rel = relPath(root, pageFile);
  const { steps, problems } = extractMachineSteps(pageFile, {
    root,
    vars,
    tabs,
    shellLangs: new Set([...SHELL_LANGS, "powershell"]),
  });
  const problem = (message: string, step?: MachineStep) =>
    problems.push({ file: step?.file ?? rel, line: step?.line ?? 1, message });

  // The fences, in page order.
  const [restart, connect, ...sql] = steps;
  const restartMatch = restart?.language === "powershell" ? RESTART.exec(restart.text) : null;
  if (!restartMatch || restart.kind !== "run")
    problem(
      `${SPEC} expects the first fence of the Windows path to be the PowerShell fence "Restart-Service postgresql-x64-<version>"`,
      restart,
    );
  if (
    !connect ||
    connect.lang !== "shell" ||
    connect.kind !== "run" ||
    connect.answers.length ||
    !/^psql\s/.test(connect.text)
  )
    problem(
      `${SPEC} expects the second fence of the Windows path to be a shell fence that opens psql`,
      connect,
    );
  for (const step of sql)
    if (step.lang !== "sql" || (step.kind !== "run" && step.kind !== "skip"))
      problem(
        `${SPEC} runs only sql fences without expect after the psql fence of the Windows path`,
        step,
      );

  // The names that the spec uses. The page shows each of them in code font.
  const spans = codeSpans(pageFile, root);
  const label = (text: string): string => {
    try {
      return checkLabel(spans, rel, text, SPEC);
    } catch (error) {
      problem((error as Error).message);
      return text;
    }
  };
  const setup = label("setup.exe");
  label("Run as Administrator");
  label("timescaledb-tune");
  label("pg_config");
  const folder = label(`${INSTALL_DIR}timescaledb`).slice(INSTALL_DIR.length);
  const bin = label(`C:\\Program Files\\PostgreSQL\\${VERSION}\\bin`);
  const conf = label(`C:\\Program Files\\PostgreSQL\\${VERSION}\\data\\postgresql.conf`);

  // The link to the installer for the PostgreSQL version of the restart fence.
  const major = restartMatch?.[2] ?? "";
  const file = `timescaledb-postgresql-${major}-windows-amd64.zip`;
  const downloads = [
    ...new Map(
      pageLinks(pageFile, root)
        .filter((link) => link.url.endsWith(`/${file}`))
        .map((link) => [link.url, link]),
    ).values(),
  ];
  if (major && downloads.length !== 1)
    problem(
      downloads.length
        ? `the page has ${downloads.length} different links to ${file}; ${SPEC} needs one`
        : `the download table has no link to ${file}, the installer for PostgreSQL ${major} that the restart fence needs`,
    );
  const download = downloads[0];
  if (download && download.text !== file)
    problem(
      `the link to ${download.url} shows "${download.text}"; show the name of the file that it downloads, ${file}`,
    );
  if (download && !download.url.startsWith("https://"))
    problem(`the link to ${file} must use https: ${download.url}`);

  if (problems.length) return { problems };
  return {
    problems,
    plan: {
      major,
      service: restartMatch![1],
      bin: bin.replace(VERSION, major),
      conf: conf.replace(VERSION, major),
      download: download.url,
      folder,
      setup,
      restart,
      connect,
      sql,
    },
  };
}
