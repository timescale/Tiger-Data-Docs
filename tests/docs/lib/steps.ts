// Turn a page that runs on a machine into the ordered list of steps of its test: the sql fences
// and the shell fences, in page order, for one variant of the page.
//
// lib/extract.ts reads the pages that run SQL only. This file reads the pages with a machine (see
// lib/machines.ts). It uses the same parser, the same placeholders and the same sql meta. It adds
// the shell fences, their meta, and the choice of tabs for a variant.

import { existsSync } from "node:fs";
import { MetaOptions } from "@expressive-code/core";
import {
  fill,
  mdxImports,
  parse,
  readMeta,
  RENDER_KEYS,
  type Node,
  type StepKind,
} from "./extract.ts";
import { relPath, type Problem } from "./resolve.ts";

// The languages of the fences that run in the shell of the machine.
export const SHELL_LANGS = new Set(["bash", "shell", "sh"]);

// What the test types when a prompt appears. `send` is the exact text, with the Enter key.
export interface Answer {
  prompt: string;
  send: string;
  shown: string; // the reply as the page gives it, for the log
}

export interface MachineStep {
  file: string; // relative to the repository root
  line: number; // the first line of code in the fence
  lang: "sql" | "shell";
  language: string; // the language of the fence, as the page gives it: "sql", "bash", and so on
  kind: StepKind; // a shell fence is "run", "error" or "skip"
  text: string; // with the placeholders replaced
  hidden: boolean; // true for a fence inside <TestOnly>
  error?: string; // for kind "error": text that the error output must contain
  warning?: string; // a sql fence of kind "warning": text that a WARNING message must contain
  notice?: string; // a sql fence of kind "notice": text that a NOTICE message must contain
  skipCloud?: string; // a sql fence: why the cloud target does not run it
  reason?: string; // for kind "skip"
  answers: Answer[];
  outside?: boolean; // the fence runs in a shell of its own, outside the session
  user?: string; // and as this user
  cleanup?: boolean; // a shell fence with `cleanup` runs at the end of the test
  ready?: string; // the command keeps running after this text appears
}

// The keys that the test reads on a shell fence.
const SHELL_KEYS = "notest, expect, error, answer, ready, outside, user and cleanup";
const USER_NAME = /^[a-z_][a-z0-9_-]*$/;

// Keys that a reply can name instead of text.
const KEYS: Record<string, string> = {
  "<Enter>": "\r",
  "<Ctrl-C>": "\x03",
  "<Ctrl-D>": "\x04",
};

// A placeholder that is not a word: `<source host>` or `</a/local/data/folder>`. The test cannot
// fill it, and the shell reads `<` and `>` as redirections, so the fence fails in a way that is
// hard to read. The test reports it before anything runs.
const ODD_PLACEHOLDER = /<(\/?[A-Za-z](?:[A-Za-z0-9 _./-]*[A-Za-z0-9_.-])?)>/g;

function oddPlaceholders(
  text: string,
  problem: (offset: number, message: string) => void,
): void {
  for (const match of text.matchAll(ODD_PLACEHOLDER)) {
    if (!/[ /]/.test(match[1])) continue; // A word: fill() reports it.
    const name = match[1]
      .replace(/^\//, "")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .toUpperCase();
    problem(
      match.index,
      `${match[0]} is not a placeholder that the test can fill; write it as <${name}> and give it a value in test.vars`,
    );
  }
}

type ShellMeta = Pick<
  MachineStep,
  "kind" | "reason" | "answers" | "outside" | "user" | "cleanup" | "ready" | "error"
>;

// Read the test keys of a shell fence. Report each problem, and return null when there is one.
export function readShellMeta(
  meta: string,
  { hidden, vars }: { hidden: boolean; vars: Record<string, string> },
  problem: (message: string) => void,
): ShellMeta | null {
  let notest: string | undefined;
  let user: string | undefined;
  let cleanup = false;
  let outside = false;
  let ready: string | undefined;
  let expect: string | undefined;
  let error: string | undefined;
  const answers: Answer[] = [];
  let ok = true;
  const fail = (message: string) => {
    problem(message);
    ok = false;
  };
  for (const option of new MetaOptions(meta).list()) {
    if (!option.key) continue;
    const key = option.key.toLowerCase();
    if (RENDER_KEYS.has(key)) continue;
    const value = option.kind === "string" ? String(option.value) : "";
    if (key === "notest") notest = value;
    else if (key === "user") user = value;
    else if (key === "cleanup") cleanup = true;
    else if (key === "outside") outside = true;
    else if (key === "ready") ready = value;
    else if (key === "expect") expect = value;
    else if (key === "error") error = value;
    else if (key === "answer") {
      const at = value.lastIndexOf("=>");
      const prompt = at < 0 ? "" : value.slice(0, at).trim();
      const reply = at < 0 ? "" : value.slice(at + 2).trim();
      if (!prompt || !reply) {
        fail(
          'answer needs a prompt and a reply: answer="Do you want to continue? [Y/n] => Y" (use <Enter> for an empty reply)',
        );
        continue;
      }
      if (KEYS[reply]) {
        answers.push({ prompt, send: KEYS[reply], shown: reply });
        continue;
      }
      const filled = fill(reply, vars, (_offset, message) => fail(message));
      answers.push({ prompt, send: `${filled}\r`, shown: reply });
    } else
      fail(
        `unknown fence meta "${option.key}"; the test knows ${SHELL_KEYS} on a shell fence`,
      );
  }
  if (notest !== undefined) {
    if (!notest.trim())
      fail(
        'notest needs a reason: notest="why the test does not run this fence"',
      );
    if (
      answers.length ||
      user !== undefined ||
      outside ||
      cleanup ||
      ready !== undefined ||
      expect !== undefined ||
      error !== undefined
    )
      fail("notest excludes the fence; remove the other test keys");
    return ok ? { kind: "skip", reason: notest, answers: [] } : null;
  }
  if (user !== undefined && !USER_NAME.test(user))
    fail(`user "${user}" is not a user name`);
  if (cleanup && !hidden)
    fail(
      "cleanup goes on a fence in <TestOnly> only: a reader runs a visible fence in page order",
    );
  // A fence with `user` runs outside the session too. A cleanup fence always does.
  outside ||= user !== undefined || cleanup;
  if (outside && (answers.length || ready !== undefined))
    fail(
      "a fence outside the terminal cannot answer prompts or keep running",
    );
  if (ready !== undefined && !ready.trim())
    fail('ready needs the text that the command prints when it is ready: ready="text"');
  if (ready !== undefined && cleanup)
    fail("a cleanup fence cannot keep running");
  if (expect !== undefined && expect !== "error")
    fail(`unknown expect value "${expect}" on a shell fence; use error`);
  if (expect === "error" && !error)
    fail('expect=error needs error="text that the output of the failed command contains"');
  if (expect !== "error" && error !== undefined) fail("error needs expect=error");
  if (expect === "error" && ready !== undefined)
    fail("a fence that keeps running cannot expect an error");
  if (!ok) return null;
  return {
    kind: expect === "error" ? "error" : "run",
    error,
    answers,
    outside: outside || undefined,
    user,
    cleanup: cleanup || undefined,
    ready,
  };
}

interface Attribute {
  type: string;
  name?: string;
  value?: unknown;
}

function label(node: Node): string | undefined {
  const attributes = (node as Node & { attributes?: Attribute[] }).attributes;
  const found = attributes?.find(
    (a) => a.type === "mdxJsxAttribute" && a.name === "label",
  );
  return typeof found?.value === "string" ? found.value : undefined;
}

const isElement = (node: Node) =>
  node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement";

// The steps of one variant. `tabs` holds the labels of the tabs that the variant takes, for
// example ["Linux", "Ubuntu"]. In each <Tabs> that the walk reaches, the variant must take
// exactly one tab. Without `tabs`, the walk takes every tab. `shellLangs` holds the languages of
// the shell fences to read, SHELL_LANGS by default. `links` holds the targets of the links that a
// reader sees on the path, in page order.
export function extractMachineSteps(
  pageFile: string,
  {
    root,
    vars,
    tabs,
    shellLangs = SHELL_LANGS,
  }: {
    root: string;
    vars: Record<string, string>;
    tabs?: string[];
    shellLangs?: Set<string>;
  },
): { steps: MachineStep[]; problems: Problem[]; links: string[] } {
  const steps: MachineStep[] = [];
  const problems: Problem[] = [];
  const links: string[] = [];
  const used = new Set<string>();
  let tabProblem = false;

  const visit = (file: string, stack: string[], hidden: boolean) => {
    const rel = relPath(root, file);
    let tree: Node;
    try {
      tree = parse(file);
    } catch (error) {
      const { line, message } = error as { line?: number; message: string };
      problems.push({
        file: rel,
        line: line ?? 1,
        message: `cannot parse the MDX: ${message}`,
      });
      return;
    }
    const imports = mdxImports(tree, file, root);

    const onCode = (node: Node, hidden: boolean) => {
      const lang = node.lang?.toLowerCase() ?? "";
      const isSql = lang === "sql";
      if (!isSql && !shellLangs.has(lang)) return;
      const line = (node.position?.start.line ?? 0) + 1;
      const value = node.value ?? "";
      const report = (message: string) =>
        problems.push({ file: rel, line, message });
      const meta = isSql
        ? readMeta(node.meta ?? "", report)
        : readShellMeta(node.meta ?? "", { hidden, vars }, report);
      if (!meta) return;
      const base = {
        file: rel,
        line,
        lang: isSql ? ("sql" as const) : ("shell" as const),
        language: lang,
        hidden,
        answers: [],
      };
      if (meta.kind === "skip") {
        steps.push({
          ...base,
          kind: "skip",
          text: value,
          reason: meta.reason,
        });
        return;
      }
      const atOffset = (offset: number, message: string) => {
        const lineInFence = value.slice(0, offset).split("\n").length - 1;
        problems.push({ file: rel, line: line + lineInFence, message });
      };
      oddPlaceholders(value, atOffset);
      const text = fill(value, vars, atOffset);
      steps.push({ ...base, ...meta, text });
    };

    const walk = (nodes: Node[], hidden: boolean) => {
      for (const node of nodes) {
        if (node.type === "code") {
          onCode(node, hidden);
          continue;
        }
        if (node.type === "link" && !hidden) links.push((node as Node & { url: string }).url);
        if (isElement(node)) {
          if (node.name === "TestPlan") continue;
          if (node.name === "TestOnly") {
            walk(node.children ?? [], true);
            continue;
          }
          if (node.name === "Tabs" && tabs) {
            const items = (node.children ?? []).filter(
              (child) => isElement(child) && child.name === "TabItem",
            );
            const labels = items.map(label);
            // The place of each label in the path, or -1. When two tabs have labels of the path,
            // the variant takes the one that comes first in the path: for "Source > Linux", the
            // outer tabs "Linux" and "Source" give "Source", and the inner tabs give "Linux". The
            // check of the used labels below reports a label that the walk then does not reach.
            const places = labels.map((name) => (name === undefined ? -1 : tabs.indexOf(name)));
            const first = Math.min(...places.filter((place) => place >= 0));
            const where = node.position?.start.line ?? 1;
            if (!Number.isFinite(first)) {
              tabProblem = true;
              problems.push({
                file: rel,
                line: where,
                message: `the variant "${tabs.join(" > ")}" must take one tab of these tabs, and it takes none: ${labels.map((l) => `"${l ?? "?"}"`).join(", ")}`,
              });
              continue;
            }
            const chosen = items[places.indexOf(first)];
            used.add(label(chosen)!);
            walk(chosen.children ?? [], hidden);
            continue;
          }
          const partial = node.name ? imports.get(node.name) : undefined;
          if (partial) {
            const line = node.position?.start.line ?? 1;
            if (!existsSync(partial)) {
              problems.push({
                file: rel,
                line,
                message: `<${node.name} /> imports ${relPath(root, partial)}, which does not exist`,
              });
            } else if (stack.includes(partial) || partial === file) {
              problems.push({
                file: rel,
                line,
                message: `<${node.name} /> includes itself`,
              });
            } else {
              visit(partial, [...stack, file], hidden);
            }
            continue;
          }
        }
        if (node.children) walk(node.children, hidden);
      }
    };

    walk(tree.children ?? [], hidden);
  };

  visit(pageFile, [], false);
  const page = relPath(root, pageFile);
  for (const name of tabProblem ? [] : (tabs ?? [])) {
    if (!used.has(name))
      problems.push({
        file: page,
        line: 1,
        message: `the variant "${tabs!.join(" > ")}" names the tab "${name}", which the walk does not reach`,
      });
  }
  if (!steps.length && !problems.length) {
    problems.push({
      file: page,
      line: 1,
      message: "the page opts in to tests, but it has no fence to run",
    });
  }
  return { steps, problems, links };
}
