// Each file under src/partials/ is an MDX partial named _name.mdx.
// This includes the files in subdirectories such as troubleshooting/.

export const name = "partial-prefix";

export const applies = (path) => path.startsWith("src/partials/");

export function check(text, path) {
  const file = path.slice(path.lastIndexOf("/") + 1);
  if (/^_.+\.mdx$/.test(file)) return [];
  return [
    {
      line: 1,
      message: `Partial "${file}" is not named _name.mdx. Rename it with an underscore prefix and the .mdx extension, then update its imports.`,
    },
  ];
}
