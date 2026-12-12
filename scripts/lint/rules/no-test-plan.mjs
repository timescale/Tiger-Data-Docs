// A page or a partial must not contain a <TestPlan> block. No test reads
// such a block any more. The doc tests run the code fences of the page, and
// <TestOnly> holds the hidden fixtures and checks.

import { isContent, lineCounter, maskCode } from "../markdown.mjs";

export const name = "no-test-plan";

const TAG = /<TestPlan\b/g;

export const applies = isContent;

export function check(text) {
  const lineOf = lineCounter(text);
  return [...maskCode(text).matchAll(TAG)].map((tag) => ({
    line: lineOf(tag.index),
    message:
      "No test reads <TestPlan>. Test the code of the page with a test: block in the frontmatter and <TestOnly>, or a Console procedure with a spec in tests/docs/console/. Then delete the <TestPlan> and its import. See .claude/skills/write-doc-test/SKILL.md and tests/docs/README.md.",
  }));
}
