import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { extractSteps } from "./extract.ts";
import { makeRepo } from "./fixture.ts";

const PAGE = "src/content/docs/learn/page.mdx";

function extract(
  files: Record<string, string>,
  vars: Record<string, string> = {},
) {
  const root = makeRepo(files);
  return extractSteps(join(root, PAGE), { root, vars });
}

const page = (body: string) => `---
title: Page
test: {}
---

import TestOnly from "@components/TestOnly.astro";
import TestPlan from "@components/TestPlan.astro";
import Part from "../../../partials/_part.mdx";
import Aliased from "@partials/_aliased.mdx";

${body}
`;

test("runs visible fences, partials and TestOnly fences in page order", () => {
  const { steps, problems } = extract({
    [PAGE]: page(`Intro.

<TestOnly>
\`\`\`sql
CREATE TABLE t (x int);
\`\`\`
</TestOnly>

\`\`\`sql
INSERT INTO t VALUES (1);
\`\`\`

<Part />

- A list item:

  \`\`\`sql
  INSERT INTO t VALUES (3);
  \`\`\`

<Aliased />

\`\`\`bash
echo not sql
\`\`\`

<TestOnly>
\`\`\`sql expect=rows
SELECT 1 FROM t WHERE x = 3
\`\`\`

\`\`\`sql expect=no-rows
SELECT 1 FROM t WHERE x = 4
\`\`\`

\`\`\`sql expect=error error='relation "nope" does not exist'
SELECT * FROM nope;
\`\`\`
</TestOnly>

<TestPlan>
1. run SQL: \`SELECT 1;\`
</TestPlan>`),
    "src/partials/_part.mdx":
      "Partial text.\n\n```sql\nINSERT INTO t VALUES (2);\n```\n",
    "src/partials/_aliased.mdx": "```SQL\nSELECT 4;\n```\n",
  });
  expect(problems).toEqual([]);
  expect(steps.map((s) => [s.file, s.line, s.kind, s.hidden, s.sql])).toEqual([
    [PAGE, 15, "run", true, "CREATE TABLE t (x int);"],
    [PAGE, 20, "run", false, "INSERT INTO t VALUES (1);"],
    ["src/partials/_part.mdx", 4, "run", false, "INSERT INTO t VALUES (2);"],
    [PAGE, 28, "run", false, "INSERT INTO t VALUES (3);"],
    ["src/partials/_aliased.mdx", 2, "run", false, "SELECT 4;"],
    [PAGE, 39, "rows", true, "SELECT 1 FROM t WHERE x = 3"],
    [PAGE, 43, "no-rows", true, "SELECT 1 FROM t WHERE x = 4"],
    [PAGE, 47, "error", true, "SELECT * FROM nope;"],
  ]);
  expect(steps[7].error).toBe('relation "nope" does not exist');
});

test("a fence can expect a warning or a notice, with its text", () => {
  const { steps, problems } = extract({
    [PAGE]: page(
      '```sql expect=warning warning="smaller than one second"\nSELECT set_chunk_time_interval(\'t\', 1000);\n```\n\n```sql expect=notice notice="Processing chunk"\nCALL run_job(1000);\n```',
    ),
  });
  expect(problems).toEqual([]);
  expect(steps).toMatchObject([
    { kind: "warning", warning: "smaller than one second" },
    { kind: "notice", notice: "Processing chunk" },
  ]);
  expect(steps[0].notice).toBeUndefined();
  expect(steps[1].warning).toBeUndefined();
});

test("a fence with notest is a skip with its reason", () => {
  const { steps, problems } = extract({
    [PAGE]: page('```sql notest="psql output"\n name | value\n```'),
  });
  expect(problems).toEqual([]);
  expect(steps).toMatchObject([
    { kind: "skip", reason: "psql output", line: 12 },
  ]);
});

test("fills placeholders from vars", () => {
  const { steps, problems } = extract(
    {
      [PAGE]: page(
        "```sql\nALTER MATERIALIZED VIEW <VIEW_NAME> SET (a = b);\n```",
      ),
    },
    { VIEW_NAME: "daily" },
  );
  expect(problems).toEqual([]);
  expect(steps[0].sql).toBe("ALTER MATERIALIZED VIEW daily SET (a = b);");
});

test("a placeholder with no value is a problem on its own line", () => {
  const { problems } = extract({
    [PAGE]: page("```sql\nSELECT 1;\nSELECT * FROM <TABLE_NAME>;\n```"),
  });
  expect(problems).toEqual([
    {
      file: PAGE,
      line: 13,
      message: "placeholder <TABLE_NAME> has no value in test.vars",
    },
  ]);
});

test("a word in angle brackets that is not upper snake case is a problem", () => {
  const { problems } = extract({
    [PAGE]: page("```sql\nSELECT '<Password_Key>';\n```"),
  });
  expect(problems.map((p) => p.message)).toEqual([
    "<Password_Key> is not upper snake case; write it as <PASSWORD_KEY> and give it a value in test.vars",
  ]);
});

test("a fence with notest is not checked for placeholders", () => {
  const { problems } = extract({
    [PAGE]: page('```sql notest="output"\n<anything>\n```'),
  });
  expect(problems).toEqual([]);
});

test("Expressive Code meta is allowed", () => {
  const { steps, problems } = extract({
    [PAGE]: page(
      '```sql title="Query" {2} "SELECT" mark=/x/ wrap\nSELECT 1;\n```',
    ),
  });
  expect(problems).toEqual([]);
  expect(steps).toMatchObject([{ kind: "run" }]);
});

test("reports bad test meta at collection time", () => {
  const cases: [string, string][] = [
    [
      "sql expect=some",
      'unknown expect value "some"; use rows, no-rows, error, warning or notice',
    ],
    [
      "sql expcet=rows",
      'unknown fence meta "expcet"; the test knows notest, expect, error, warning, notice and skipCloud',
    ],
    [
      "sql notest",
      'notest needs a reason: notest="why the test does not run this fence"',
    ],
    [
      'sql notest="x" expect=rows',
      "notest excludes the fence; remove expect and its text: error, warning or notice",
    ],
    [
      "sql expect=error",
      'expect=error needs error="text that the error message contains"',
    ],
    ['sql error="x"', "error needs expect=error"],
    [
      "sql expect=warning",
      'expect=warning needs warning="text that the warning message contains"',
    ],
    ['sql expect=error error="x" warning="y"', "warning needs expect=warning"],
    ['sql notice="x"', "notice needs expect=notice"],
    [
      "sql expect=info",
      'unknown expect value "info"; use rows, no-rows, error, warning or notice',
    ],
    [
      "sql skipCloud",
      'skipCloud needs the reason, with the error: skipCloud="why Tiger Cloud cannot run this fence"',
    ],
    [
      'sql notest="x" skipCloud="y"',
      "notest excludes the fence on every target; remove skipCloud",
    ],
  ];
  for (const [meta, message] of cases) {
    const { steps, problems } = extract({
      [PAGE]: page("```" + meta + "\nSELECT 1;\n```"),
    });
    expect(problems, meta).toEqual([{ file: PAGE, line: 12, message }]);
    expect(steps, meta).toEqual([]);
  }
});

test("reports a missing partial and a partial that includes itself", () => {
  const missing = extract({ [PAGE]: page("<Part />") });
  expect(missing.problems).toEqual([
    {
      file: PAGE,
      line: 11,
      message: "<Part /> imports src/partials/_part.mdx, which does not exist",
    },
  ]);
  const loop = extract({
    [PAGE]: page("<Part />"),
    "src/partials/_part.mdx": 'import Part from "./_part.mdx";\n\n<Part />\n',
  });
  expect(loop.problems).toEqual([
    {
      file: "src/partials/_part.mdx",
      line: 3,
      message: "<Part /> includes itself",
    },
  ]);
});

test("a page with no sql fence is a problem", () => {
  const { problems } = extract({ [PAGE]: page("Only text.") });
  expect(problems).toEqual([
    {
      file: PAGE,
      line: 1,
      message: "the page opts in to tests, but it has no sql fence",
    },
  ]);
});

test("an MDX syntax error is a problem with its line", () => {
  // The broken tag is on line 11. Text follows it, so the end of the file is on a different line.
  const { problems } = extract({
    [PAGE]: page("<Broken attr=>\n\nMore text."),
  });
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatchObject({ file: PAGE, line: 11 });
  expect(problems[0].message).toMatch(/^cannot parse the MDX/);
});

test("skipCloud keeps the fence, with the reason for the cloud target", () => {
  const { steps, problems } = extract({
    [PAGE]: page(
      "```sql skipCloud=\"COPY from a file needs superuser\" expect=rows\nSELECT 1\n```",
    ),
  });
  expect(problems).toEqual([]);
  expect(steps).toMatchObject([
    { kind: "rows", skipCloud: "COPY from a file needs superuser" },
  ]);
});
