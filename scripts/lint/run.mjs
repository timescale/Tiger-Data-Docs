#!/usr/bin/env node
// Run the content lint rules in scripts/lint/rules/ on files.
//
// Usage:
//   node scripts/lint/run.mjs <file>...  # lint the files that you name
//   node scripts/lint/run.mjs --all      # lint each file that a rule applies to
//
// Paths are relative to the current directory, which must be the repository
// root. Each finding is one line: "path:line: [rule] problem. Fix.".
// The exit code is 1 if there is a finding, and 0 if there is none.
//
// To add a rule, add rules/<name>.mjs and rules/<name>.test.mjs. The glob of
// the content-lint step in hk.pkl must cover every path that the rule applies
// to, because hk runs this script only on the files that match it. A rule
// exports:
//   name              the rule name in each finding
//   applies(path)     true if the rule examines the file at this path
//   check(text, path) a list of { line, message } findings for the file
//   enabled           optional; false keeps the rule off for a plain run.
//                     "--rule <name>" runs it.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

const rulesDir = new URL("./rules/", import.meta.url);
const allRules = await Promise.all(
  readdirSync(rulesDir)
    .filter((file) => file.endsWith(".mjs") && !file.endsWith(".test.mjs"))
    .sort()
    .map((file) => import(new URL(file, rulesDir))),
);

const args = process.argv.slice(2);
const named = args.flatMap((arg, i) => (args[i - 1] === "--rule" ? [arg] : []));
const unknown = named.filter(
  (name) => !allRules.some((rule) => rule.name === name),
);
if (unknown.length) {
  console.error(
    `Unknown rule: ${unknown.join(", ")}. Rules: ${allRules.map((rule) => rule.name).join(", ")}.`,
  );
  process.exit(2);
}
const rules = named.length
  ? allRules.filter((rule) => named.includes(rule.name))
  : allRules.filter((rule) => rule.enabled !== false);

const files = args.includes("--all")
  ? execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean)
  : args.filter((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--rule");

const findings = [];
for (const file of new Set(
  files.map((arg) =>
    relative(process.cwd(), resolve(arg)).split(sep).join("/"),
  ),
)) {
  const applicable = rules.filter((rule) => rule.applies(file));
  // A deleted file can be in the list. Skip it.
  if (applicable.length === 0 || !existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  for (const rule of applicable) {
    for (const { line, message } of rule.check(text, file))
      findings.push({ file, line, rule: rule.name, message });
  }
}

findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
const escape = (value) =>
  value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
for (const { file, line, rule, message } of findings) {
  console.log(`${file}:${line}: [${rule}] ${message}`);
  if (process.env.GITHUB_ACTIONS) {
    console.log(
      `::error file=${escape(file).replace(/,/g, "%2C")},line=${line}::${escape(`[${rule}] ${message}`)}`,
    );
  }
}
process.exit(findings.length ? 1 : 0);
