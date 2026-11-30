export type ChangedFile = {
  /** Path before the change; null if the file is new. */
  oldPath: string | null;
  /** Path after the change; null if the file was deleted. */
  newPath: string | null;
  /** `newPath ?? oldPath`: the path to show. */
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  binary: boolean;
  additions: number;
  deletions: number;
  /** Added lines with their line number in the new file. */
  addedLines: { line: number; text: string }[];
};

const SIMPLE_ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '"': 34,
  '\\': 92,
};

/**
 * Finds the end of a double-quoted token that starts at `start`.
 * Returns the index of the closing quote, or -1 if it is not closed.
 */
function findClosingQuote(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"') return i;
  }
  return -1;
}

/**
 * Decodes a path the way git writes it when it needs quoting: surrounded by double quotes, with C
 * escapes and octal bytes (`\303\255`) that form UTF-8. A string that is not quoted is returned as is.
 */
export function unquoteGitPath(quoted: string): string {
  if (quoted.length < 2 || !quoted.startsWith('"') || !quoted.endsWith('"')) return quoted;

  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const body = quoted.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const char = body[i] as string;
    if (char !== '\\' || i === body.length - 1) {
      bytes.push(...encoder.encode(char));
      continue;
    }
    const next = body[i + 1] as string;
    const octal = /^[0-7]{1,3}/.exec(body.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8) & 0xff);
      i += octal[0].length;
    } else if (next in SIMPLE_ESCAPES) {
      bytes.push(SIMPLE_ESCAPES[next] as number);
      i += 1;
    } else {
      // Not an escape git produces: keep the backslash.
      bytes.push(...encoder.encode(char));
    }
  }
  return new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
}

function stripPrefix(path: string): string {
  return /^[ab]\//.test(path) ? path.slice(2) : path;
}

/** Path of a `--- ` or `+++ ` line, or null for `/dev/null`. */
function parseMarkerPath(rest: string): string | null {
  let raw: string;
  if (rest.startsWith('"')) {
    const end = findClosingQuote(rest, 0);
    raw = unquoteGitPath(end === -1 ? rest : rest.slice(0, end + 1));
  } else {
    // git appends a tab after paths that contain spaces; a raw tab cannot be part of a path.
    raw = rest.split('\t')[0] as string;
  }
  return raw === '/dev/null' ? null : stripPrefix(raw);
}

/** Path of a `rename from`/`rename to` line. These carry no a/ or b/ prefix. */
function parseRenamePath(rest: string): string {
  return rest.startsWith('"') ? unquoteGitPath(rest) : rest;
}

/** Best-effort paths from a `diff --git a/x b/y` line, for files that have no `---`/`+++` lines. */
function parseGitHeader(rest: string): { oldPath: string; newPath: string } {
  const decode = (token: string): string => stripPrefix(token.startsWith('"') ? unquoteGitPath(token) : token);

  if (rest.startsWith('"')) {
    const end = findClosingQuote(rest, 0);
    if (end !== -1 && rest[end + 1] === ' ') {
      const second = rest.slice(end + 2);
      const secondEnd = second.startsWith('"') ? findClosingQuote(second, 0) : -1;
      return {
        oldPath: decode(rest.slice(0, end + 1)),
        newPath: decode(secondEnd === -1 ? second : second.slice(0, secondEnd + 1)),
      };
    }
  }

  const quotedSecond = rest.indexOf(' "');
  if (!rest.startsWith('"') && quotedSecond > 0) {
    return { oldPath: decode(rest.slice(0, quotedSecond)), newPath: decode(rest.slice(quotedSecond + 1)) };
  }

  // Without quotes and without a rename both paths are equal: `a/P b/P`, so P can be found by length.
  const length = (rest.length - 5) / 2;
  if (Number.isInteger(length) && length > 0) {
    const first = rest.slice(0, 2 + length);
    const second = rest.slice(3 + length);
    if (first.startsWith('a/') && second.startsWith('b/') && first.slice(2) === second.slice(2)) {
      return { oldPath: first.slice(2), newPath: second.slice(2) };
    }
  }

  const split = rest.indexOf(' b/');
  if (split > 0) return { oldPath: decode(rest.slice(0, split)), newPath: decode(rest.slice(split + 1)) };
  return { oldPath: rest, newPath: rest };
}

type Builder = {
  header: string;
  oldMarker: string | null | undefined; // undefined: no `---` line seen
  newMarker: string | null | undefined;
  renameFrom: string | undefined;
  renameTo: string | undefined;
  newFile: boolean;
  deletedFile: boolean;
  binary: boolean;
  seenHunk: boolean;
  additions: number;
  deletions: number;
  addedLines: { line: number; text: string }[];
};

function newBuilder(header: string): Builder {
  return {
    header,
    oldMarker: undefined,
    newMarker: undefined,
    renameFrom: undefined,
    renameTo: undefined,
    newFile: false,
    deletedFile: false,
    binary: false,
    seenHunk: false,
    additions: 0,
    deletions: 0,
    addedLines: [],
  };
}

function build(file: Builder): ChangedFile {
  const fromHeader = parseGitHeader(file.header);
  const renamed = file.renameFrom !== undefined && file.renameTo !== undefined;

  let oldPath: string | null;
  let newPath: string | null;
  if (renamed) {
    oldPath = file.renameFrom as string;
    newPath = file.renameTo as string;
  } else {
    oldPath = file.oldMarker !== undefined ? file.oldMarker : fromHeader.oldPath;
    newPath = file.newMarker !== undefined ? file.newMarker : fromHeader.newPath;
  }

  // New and deleted files without `---`/`+++` lines (empty files, binaries) are told apart by their mode line.
  if (file.newFile) oldPath = null;
  if (file.deletedFile) newPath = null;

  let status: ChangedFile['status'] = 'modified';
  if (renamed) status = 'renamed';
  else if (oldPath === null) status = 'added';
  else if (newPath === null) status = 'deleted';

  return {
    oldPath,
    newPath,
    path: newPath ?? oldPath ?? fromHeader.newPath,
    status,
    binary: file.binary,
    additions: file.additions,
    deletions: file.deletions,
    addedLines: file.addedLines,
  };
}

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parses the text of a unified git diff (`git diff --no-color --no-ext-diff -U0 -M`) into the files
 * it changes. Never throws: text that is not a git diff yields the files that could be recognized.
 *
 * Lines inside a hunk are counted using the sizes from its `@@` header, so a line of file content
 * can never be mistaken for a header, however it looks.
 */
export function parseDiff(text: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  let current: Builder | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;

  const finish = (): void => {
    if (current) files.push(build(current));
    current = undefined;
  };

  for (const line of text.split('\n')) {
    if (current && (oldLeft > 0 || newLeft > 0)) {
      const marker = line[0];
      if (marker === '+' && newLeft > 0) {
        current.additions++;
        current.addedLines.push({ line: newLine, text: line.slice(1) });
        newLeft--;
        newLine++;
        continue;
      }
      if (marker === '-' && oldLeft > 0) {
        current.deletions++;
        oldLeft--;
        continue;
      }
      if ((marker === ' ' || line === '') && oldLeft > 0 && newLeft > 0) {
        oldLeft--;
        newLeft--;
        newLine++;
        continue;
      }
      if (marker === '\\') continue;
      // The hunk is shorter than its header says: treat the line as a header.
      oldLeft = 0;
      newLeft = 0;
    }

    if (line.startsWith('diff --git ')) {
      finish();
      current = newBuilder(line.slice('diff --git '.length));
      continue;
    }
    if (!current) continue;

    if (line.startsWith('@@ ')) {
      const hunk = HUNK_HEADER.exec(line);
      if (hunk) {
        current.seenHunk = true;
        oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
        newLine = Number(hunk[2]);
        newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
      }
    } else if (current.seenHunk) {
      // Only `\ No newline at end of file` can follow a hunk; headers of the next file start with `diff --git`.
      continue;
    } else if (line.startsWith('--- ')) {
      current.oldMarker = parseMarkerPath(line.slice(4));
    } else if (line.startsWith('+++ ')) {
      current.newMarker = parseMarkerPath(line.slice(4));
    } else if (line.startsWith('rename from ')) {
      current.renameFrom = parseRenamePath(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      current.renameTo = parseRenamePath(line.slice('rename to '.length));
    } else if (line.startsWith('new file mode')) {
      current.newFile = true;
    } else if (line.startsWith('deleted file mode')) {
      current.deletedFile = true;
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      current.binary = true;
    }
  }
  finish();
  return files;
}
