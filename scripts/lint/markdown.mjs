// Helpers that the content lint rules share. These helpers do not parse MDX.
// They find the frontmatter and the code, and keep each offset in the text
// the same, so that a rule can find the line of a match.

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Find the YAML frontmatter at the start of a page.
 * Returns the YAML text, the offset where the YAML starts, and the offset
 * where the frontmatter ends. Returns null if the page has no frontmatter.
 */
export function frontmatter(text) {
  const match = FRONTMATTER.exec(text);
  if (!match) return null;
  return {
    yaml: match[1],
    start: match[0].indexOf("\n") + 1,
    end: match[0].length,
  };
}

/** Replace each character with a space. Keep the line breaks. */
function blank(text) {
  return text.replace(/[^\r\n]/g, " ");
}

const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;

// The first branch is a JavaScript template literal in a JSX expression,
// for example title={`${C.PG} logs`}. It is not inline code, so it stays.
// The second branch is an inline code span. It does not cross a blank line.
const INLINE =
  /\{\s*`(?:[^`\\]|\\[\s\S])*`|(?<!`)(`+)((?:(?!\n[ \t]*\n)[\s\S])*?[^`])\1(?!`)/g;

/**
 * Return a copy of the page in which the frontmatter, fenced code blocks
 * and inline code are spaces. The length and the line breaks do not
 * change, so an offset in the copy is the same offset in the source.
 *
 * MDX turns off indented code blocks, so a fence can have any indent.
 */
export function maskCode(text) {
  const fm = frontmatter(text);
  const head = fm ? blank(text.slice(0, fm.end)) : "";
  let fence = null;
  const body = text
    .slice(head.length)
    .split(/(?<=\n)/)
    .map((line) => {
      if (fence) {
        if (fence.test(line)) fence = null;
        return blank(line);
      }
      const open = FENCE_OPEN.exec(line);
      if (!open) return line;
      fence = new RegExp(
        `^[ \\t]*${open[1][0]}{${open[1].length},}[ \\t]*\\r?\\n?$`,
      );
      return blank(line);
    })
    .join("")
    .replace(INLINE, (match, ticks) => (ticks ? blank(match) : match));
  return head + body;
}

/** Return a function that maps an offset in `text` to its 1-based line number. */
export function lineCounter(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1))
    starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/** True for a Markdown or MDX file of the site: a page or a partial. */
export function isContent(path) {
  return /^src\/(content|partials)\/.+\.mdx?$/.test(path);
}
