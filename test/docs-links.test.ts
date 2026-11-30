import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every Markdown file that a reader of the repository can open. */
const files = [
  'README.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  ...readdirSync(path.join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
];

/** The anchor GitHub gives to a heading: lowercase, no punctuation, spaces as hyphens. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\w\- ]/g, '')
    .replace(/ /g, '-');
}

function headingsOf(file: string): Set<string> {
  const found = new Set<string>();
  let fenced = false;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('```')) fenced = !fenced;
    const match = /^#{1,6}\s+(.*)$/.exec(line);
    if (match?.[1] !== undefined && !fenced) found.add(slug(match[1]));
  }
  return found;
}

/** The relative links of a file (outside code blocks), as `[target, line]`. */
function linksOf(file: string): { target: string; line: number }[] {
  const links: { target: string; line: number }[] = [];
  let fenced = false;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.startsWith('```')) {
        fenced = !fenced;
        return;
      }
      if (fenced) return;
      for (const match of line.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1] as string;
        if (!/^[a-z]+:/.test(target)) links.push({ target, line: index + 1 });
      }
    });
  return links;
}

describe('the links of the documentation', () => {
  it('has the files it is meant to have', () => {
    expect(files).toEqual(expect.arrayContaining(['README.md', 'docs/rules.md', 'docs/configuration.md', 'docs/cli.md', 'docs/mcp.md']));
  });

  for (const name of files) {
    it(`${name}: every link goes to a file and a heading that exist`, () => {
      const file = path.join(root, name);
      const broken: string[] = [];
      for (const { target, line } of linksOf(file)) {
        const [filePart = '', anchor] = target.split('#');
        const destination = filePart === '' ? file : path.normalize(path.join(path.dirname(file), filePart));
        if (!existsSync(destination)) broken.push(`${name}:${line} ${target} (the file does not exist)`);
        else if (anchor !== undefined && destination.endsWith('.md') && !headingsOf(destination).has(anchor)) {
          broken.push(`${name}:${line} ${target} (the heading does not exist)`);
        }
      }
      expect(broken).toEqual([]);
    });
  }

  it('the README is an entry point: it links to every other document', () => {
    const linked = new Set(linksOf(path.join(root, 'README.md')).map((link) => link.target.split('#')[0]));
    for (const name of files.filter((f) => f.startsWith('docs/'))) expect(linked, name).toContain(name);
  });
});
