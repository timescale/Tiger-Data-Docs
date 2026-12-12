import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./fixture.ts";
import { extractMachineSteps } from "./steps.ts";

const PAGE = "src/content/docs/deploy/page.mdx";

function extract(
  files: Record<string, string>,
  { vars = {}, tabs }: { vars?: Record<string, string>; tabs?: string[] } = {},
) {
  const root = makeRepo(files);
  return extractMachineSteps(join(root, PAGE), { root, vars, tabs });
}

const page = (body: string) => `---
title: Page
test:
  machine: timescaledb
---

import TestOnly from "@components/TestOnly.astro";
import { Tabs, TabItem } from "@astrojs/starlight/components";
import Part from "../../../partials/_part.mdx";

${body}
`;

const fence = (lang: string, code: string, meta = "") =>
  `\`\`\`${lang}${meta ? ` ${meta}` : ""}\n${code}\n\`\`\``;

test("runs the shell and the sql fences in page order, with the partials", () => {
  const { steps, problems } = extract({
    [PAGE]: page(
      [
        fence("bash", "export TARGET=<TARGET>"),
        fence("sql", "SELECT 1;"),
        "<Part />",
        `<TestOnly>\n${fence("sh", "touch /x", "user=root")}\n</TestOnly>`,
        fence("shell", "psql -d $TARGET"),
        fence("txt", "not run"),
        fence("python", "print('not run')"),
      ].join("\n\n"),
    ),
    "src/partials/_part.mdx": fence("bash", "echo from the partial"),
  }, { vars: { TARGET: "postgres://localhost" } });
  expect(problems).toEqual([]);
  expect(steps.map((s) => [s.file, s.line, s.lang, s.kind, s.hidden, s.text, s.user, s.outside])).toEqual([
    [PAGE, 12, "shell", "run", false, "export TARGET=postgres://localhost", undefined, undefined],
    [PAGE, 16, "sql", "run", false, "SELECT 1;", undefined, undefined],
    ["src/partials/_part.mdx", 2, "shell", "run", false, "echo from the partial", undefined, undefined],
    [PAGE, 23, "shell", "run", true, "touch /x", "root", true],
    [PAGE, 28, "shell", "run", false, "psql -d $TARGET", undefined, undefined],
  ]);
});

test("reads the answers of a shell fence, with keys and placeholders", () => {
  const { steps, problems } = extract({
    [PAGE]: page(
      fence(
        "bash",
        "pg_dump -W",
        `answer="Password: => <PASSWORD>" answer="Press Enter to continue, or Ctrl-C to abort. => <Enter>" answer="ready => <Ctrl-C>" title="dump"`,
      ),
    ),
  }, { vars: { PASSWORD: "secret" } });
  expect(problems).toEqual([]);
  expect(steps[0].answers).toEqual([
    { prompt: "Password:", send: "secret\r", shown: "<PASSWORD>" },
    { prompt: "Press Enter to continue, or Ctrl-C to abort.", send: "\r", shown: "<Enter>" },
    { prompt: "ready", send: "\x03", shown: "<Ctrl-C>" },
  ]);
});

test("reports bad shell meta, odd placeholders and a missing value", () => {
  const { problems } = extract({
    [PAGE]: page(
      [
        fence("bash", "echo", "typo=1"),
        fence("bash", "echo", 'answer="no reply"'),
        fence("bash", "echo", "notest"),
        fence("bash", "echo", 'notest="why" user=root'),
        fence("bash", "echo", "cleanup"),
        fence("bash", "echo", "user=Root"),
        fence("bash", "echo", 'user=root answer="a => b"'),
        fence("bash", "mkdir -p </a/local/data/folder>\nexport A=<source host>"),
        fence("bash", "echo <MISSING> <db_name> > out.txt 2>&1 < in.txt"),
      ].join("\n\n"),
    ),
  });
  expect(problems.map((p) => [p.line, p.message])).toEqual([
    [12, 'unknown fence meta "typo"; the test knows notest, expect, error, answer, ready, outside, user and cleanup on a shell fence'],
    [16, 'answer needs a prompt and a reply: answer="Do you want to continue? [Y/n] => Y" (use <Enter> for an empty reply)'],
    [20, 'notest needs a reason: notest="why the test does not run this fence"'],
    [24, "notest excludes the fence; remove the other test keys"],
    [28, "cleanup goes on a fence in <TestOnly> only: a reader runs a visible fence in page order"],
    [32, 'user "Root" is not a user name'],
    [36, "a fence outside the terminal cannot answer prompts or keep running"],
    [40, "</a/local/data/folder> is not a placeholder that the test can fill; write it as <A_LOCAL_DATA_FOLDER> and give it a value in test.vars"],
    [41, "<source host> is not a placeholder that the test can fill; write it as <SOURCE_HOST> and give it a value in test.vars"],
    [45, "placeholder <MISSING> has no value in test.vars"],
    [45, "<db_name> is not upper snake case; write it as <DB_NAME> and give it a value in test.vars"],
  ]);
});

test("a notest shell fence is a skip, and its placeholders are not checked", () => {
  const { steps, problems } = extract({
    [PAGE]: page(fence("bash", 'CONN="<connection string>"', 'notest="an endless loop"')),
  });
  expect(problems).toEqual([]);
  expect(steps.map((s) => [s.kind, s.reason])).toEqual([["skip", "an endless loop"]]);
});

const tabs = `
${fence("bash", "echo before")}

<Tabs>
<TabItem label="Linux">
<Tabs>
<TabItem label="Debian">
${fence("bash", "echo debian")}
</TabItem>
<TabItem label="Ubuntu">
${fence("bash", "echo ubuntu")}
</TabItem>
</Tabs>
${fence("sql", "SELECT 'linux';")}
</TabItem>
<TabItem label="Docker">
${fence("bash", "echo docker")}
</TabItem>
</Tabs>

${fence("bash", "echo after")}
`;

test("a variant takes one tab in each tabs block that it reaches", () => {
  const files = { [PAGE]: page(tabs) };
  const texts = (t?: string[]) => {
    const { steps, problems } = extract(files, { tabs: t });
    expect(problems).toEqual([]);
    return steps.map((s) => s.text);
  };
  expect(texts(["Linux", "Ubuntu"])).toEqual([
    "echo before",
    "echo ubuntu",
    "SELECT 'linux';",
    "echo after",
  ]);
  expect(texts(["Docker"])).toEqual(["echo before", "echo docker", "echo after"]);
  // Without a variant, the walk takes every tab.
  expect(texts()).toEqual([
    "echo before",
    "echo debian",
    "echo ubuntu",
    "SELECT 'linux';",
    "echo docker",
    "echo after",
  ]);
});

test("a variant that takes no tab, or names a tab that the walk does not take, is a problem", () => {
  const files = { [PAGE]: page(tabs) };
  const messages = (t: string[]) => extract(files, { tabs: t }).problems.map((p) => p.message);
  expect(messages(["Linux"])).toEqual([
    'the variant "Linux" must take one tab of these tabs, and it takes none: "Debian", "Ubuntu"',
  ]);
  // The inner tabs have two labels of the path. The variant takes "Debian", which comes first,
  // so it does not reach "Ubuntu".
  expect(messages(["Linux", "Debian", "Ubuntu"])).toEqual([
    'the variant "Linux > Debian > Ubuntu" names the tab "Ubuntu", which the walk does not reach',
  ]);
  expect(messages(["Docker", "Arch"])).toEqual([
    'the variant "Docker > Arch" names the tab "Arch", which the walk does not reach',
  ]);
});

test("when two tabs have labels of the path, the variant takes the one that comes first", () => {
  // The outer tabs have "Linux" and "Source". The inner tabs, in the Source tab, have "Linux" too.
  const files = {
    [PAGE]: page(`
<Tabs>
<TabItem label="Linux">
${fence("bash", "echo linux")}
</TabItem>
<TabItem label="Source">
<Tabs>
<TabItem label="Linux">
${fence("bash", "echo source on linux")}
</TabItem>
<TabItem label="Windows">
${fence("bash", "echo source on windows")}
</TabItem>
</Tabs>
</TabItem>
</Tabs>
`),
  };
  const { steps, problems } = extract(files, { tabs: ["Source", "Linux"] });
  expect(problems).toEqual([]);
  expect(steps.map((s) => s.text)).toEqual(["echo source on linux"]);
  expect(extract(files, { tabs: ["Linux"] }).steps.map((s) => s.text)).toEqual(["echo linux"]);
});

test("the links of a variant are the links of its tabs and partials, without hidden blocks", () => {
  const files = {
    [PAGE]: page(`
import Shared from "@partials/_shared.mdx";

See [the guide](https://example.com/guide).

<Tabs>
<TabItem label="Linux">
[Linux releases](https://example.com/linux)
${fence("bash", "echo linux")}
</TabItem>
<TabItem label="Windows">
<Shared />
${fence("bash", "echo windows")}
</TabItem>
</Tabs>

<TestOnly>
[Hidden](https://example.com/hidden)
</TestOnly>
`),
    "src/partials/_shared.mdx": "Get the [installer](https://example.com/windows).\n",
  };
  const { links, problems } = extract(files, { tabs: ["Windows"] });
  expect(problems).toEqual([]);
  expect(links).toEqual([
    "https://example.com/guide",
    "https://example.com/windows",
  ]);
});
