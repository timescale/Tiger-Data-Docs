// Vercel tests the redirects in vercel.json in order and stops at the first
// match. If an earlier entry with a parameter (":slug", ":path*") matches
// each path that a later entry matches, the later entry never runs. Put a
// wildcard after each of its more specific siblings.

import { lineCounter } from "../markdown.mjs";

export const name = "redirect-wildcard-order";

export const applies = (path) => path === "vercel.json";

// A parameter in the path-to-regexp syntax that Vercel uses, with the "/"
// before it: "/:slug", "/:path*", "/:id(\\d+)?" or an unnamed group "/(.*)".
const PARAM =
  /(\/?)(?::\w+(?:\(((?:\\.|[^\\()])+)\))?|\(((?:\\.|[^\\()])+)\))([?*+])?/g;
const SEGMENT = "[^/#?]+?";

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Split a source into literal strings and parameters. */
function parse(source) {
  const parts = [];
  let last = 0;
  for (const match of source.matchAll(PARAM)) {
    parts.push(source.slice(last, match.index), {
      prefix: match[1],
      pattern: match[2] ?? match[3] ?? SEGMENT,
      modifier: match[4] ?? "",
    });
    last = match.index + match[0].length;
  }
  parts.push(source.slice(last));
  return parts;
}

/** Make the regular expression that matches the same paths as the source. */
function matcher(parts) {
  const body = parts.map((part) => {
    if (typeof part === "string") return escape(part);
    const one = `${escape(part.prefix)}(?:${part.pattern})`;
    if (part.modifier === "*") return `(?:${one}(?:${one})*)?`;
    if (part.modifier === "+") return `${one}(?:${one})*`;
    return `(?:${one})${part.modifier}`;
  });
  return new RegExp(`^${body.join("")}/?$`);
}

/** Make sample paths that cover each form of each parameter. */
function samples(parts) {
  let paths = [""];
  for (const part of parts) {
    let options = [part];
    if (typeof part !== "string") {
      const one = `${part.prefix}lint-sample-1`;
      const two = `${one}${part.prefix}lint-sample-2`;
      options = {
        "": [one],
        "?": ["", one],
        "+": [one, two],
        "*": ["", one, two],
      }[part.modifier];
    }
    paths = paths.flatMap((path) => options.map((option) => path + option));
  }
  return paths;
}

export function check(text) {
  const lineOf = lineCounter(text);
  let from = text.indexOf('"redirects"');
  const entries = (JSON.parse(text).redirects ?? []).map((redirect) => {
    // Find the line of each "source", in the order of the array.
    const key = new RegExp(
      `"source"\\s*:\\s*${escape(JSON.stringify(redirect.source))}`,
      "g",
    );
    key.lastIndex = from;
    const match = key.exec(text);
    if (match) from = key.lastIndex;
    const parts = parse(redirect.source);
    return {
      source: redirect.source,
      line: match ? lineOf(match.index) : 1,
      parts,
      matcher: matcher(parts),
      // An entry with "has" or "missing" does not match each request.
      wildcard: parts.length > 1 && !redirect.has && !redirect.missing,
    };
  });

  const findings = [];
  entries.forEach((entry, index) => {
    const paths = samples(entry.parts);
    // A custom pattern such as "(\\d+)" can refuse the samples. Then the
    // samples do not show the paths of the entry, so do not examine it.
    if (!paths.every((path) => entry.matcher.test(path))) return;
    const earlier = entries
      .slice(0, index)
      .find(
        (other) =>
          other.wildcard && paths.every((path) => other.matcher.test(path)),
      );
    if (!earlier) return;
    findings.push({
      line: entry.line,
      message:
        `Redirect "${entry.source}" never runs: the earlier redirect "${earlier.source}" on line ${earlier.line} ` +
        "already matches it, and Vercel stops at the first match. Move this entry above that wildcard.",
    });
  });
  return findings;
}
