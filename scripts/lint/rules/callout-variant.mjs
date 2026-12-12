// A <Callout> must use a variant that src/components/Callout.astro supports.
// A variant that the component does not know shows no icon and no title.

import { isContent, lineCounter, maskCode } from "../markdown.mjs";

export const name = "callout-variant";

const VARIANTS = ["tip", "note", "important", "warning", "callout"];

// An attribute value can be a JSX expression with one level of braces in it,
// for example title={`${C.CLI_SHORT} commands`}.
const TAG =
  /<Callout\b(?:[^>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/g;
const VARIANT =
  /\svariant\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(["'`])(.*?)\3\s*\})/;

export const applies = isContent;

export function check(text) {
  const lineOf = lineCounter(text);
  const findings = [];
  for (const tag of maskCode(text).matchAll(TAG)) {
    const attribute = VARIANT.exec(tag[0]);
    if (!attribute) continue;
    const value = attribute[1] ?? attribute[2] ?? attribute[4];
    if (VARIANTS.includes(value)) continue;
    findings.push({
      line: lineOf(tag.index + attribute.index + 1),
      message: `Callout variant "${value}" does not exist. Use one of: ${VARIANTS.join(", ")}.`,
    });
  }
  return findings;
}
