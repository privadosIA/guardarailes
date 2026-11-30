import picomatch from 'picomatch';

type Matcher = (path: string) => boolean;

const matchers = new Map<string, Matcher>();

function compile(pattern: string): Matcher {
  let matcher = matchers.get(pattern);
  if (matcher === undefined) {
    // A trailing slash means "everything under this folder".
    const effective = pattern.endsWith('/') ? `${pattern}**` : pattern;
    matcher = picomatch(effective, { dot: true });
    matchers.set(pattern, matcher);
  }
  return matcher;
}

/** True for a path that stays inside the repository: relative and without `..` segments. */
function isInsideRepository(path: string): boolean {
  return path !== '' && !path.startsWith('/') && !path.split('/').includes('..');
}

/**
 * Whether `path` (relative to the repository root, with `/` separators) matches any glob in
 * `patterns`.
 *
 * - Hidden files are matched (`*` matches `.env`).
 * - A pattern without a slash also matches the file name in any folder (`*.go`, `.env`).
 * - A pattern with a slash is anchored at the repository root.
 * - A path outside the repository (absolute, or containing `..`) never matches anything.
 */
export function matchesAny(path: string, patterns: readonly string[]): boolean {
  if (!isInsideRepository(path)) return false;
  const name = path.slice(path.lastIndexOf('/') + 1);
  return patterns.some((pattern) => {
    const matches = compile(pattern);
    return matches(path) || (!pattern.includes('/') && matches(name));
  });
}
