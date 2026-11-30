import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coreDir = path.join(root, 'src', 'core');

// npm packages that src/core may import. Anything else is a violation.
const ALLOWED_PACKAGES = new Set(['zod', 'yaml', 'picomatch']);
const BUILTINS = new Set(builtinModules);

const SPECIFIER_PATTERNS = [
  // import x from '...', import type { x } from '...', export * from '...'
  /\b(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]/g,
  // import '...'
  /\bimport\s*['"]([^'"]+)['"]/g,
  // import('...')
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

export function extractSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) found.push(specifier);
    }
  }
  return found;
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/** Returns one message per import in `source` that src/core is not allowed to make. */
export function findViolations(filePath: string, source: string): string[] {
  const violations: string[] = [];
  for (const specifier of extractSpecifiers(source)) {
    if (specifier.startsWith('node:') || BUILTINS.has(specifier)) {
      violations.push(`${filePath}: imports Node built-in module '${specifier}'`);
    } else if (specifier.startsWith('.')) {
      const resolved = path.resolve(path.dirname(filePath), specifier);
      const relative = path.relative(coreDir, resolved);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        violations.push(`${filePath}: imports '${specifier}', which is outside src/core/`);
      }
    } else if (!ALLOWED_PACKAGES.has(packageName(specifier))) {
      violations.push(`${filePath}: imports package '${specifier}', which is not allowed in src/core/`);
    }
  }
  return violations;
}

function coreFiles(): string[] {
  return readdirSync(coreDir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join(coreDir, name));
}

describe('architecture: src/core is pure', () => {
  it('has no I/O, no code from outside src/core and no unlisted packages', () => {
    const violations = coreFiles().flatMap((file) => findViolations(file, readFileSync(file, 'utf8')));
    expect(violations).toEqual([]);
  });

  describe('detector', () => {
    const file = path.join(coreDir, 'example.ts');

    it('flags a Node built-in import', () => {
      const violations = findViolations(file, "import { readFileSync } from 'node:fs';");
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("'node:fs'");
    });

    it('flags a built-in imported without the node: prefix', () => {
      expect(findViolations(file, "import { exec } from 'child_process';")).toHaveLength(1);
    });

    it('flags a relative import that leaves src/core', () => {
      const violations = findViolations(file, "import x from '../cli/main.js';");
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('outside src/core/');
    });

    it('flags dynamic imports, re-exports and multi-line imports', () => {
      const source = [
        "const m = await import('node:net');",
        "export * from 'node:os';",
        'import {',
        '  a,',
        '  b,',
        "} from '../adapters/git.js';",
      ].join('\n');
      expect(findViolations(file, source)).toHaveLength(3);
    });

    it('flags a package that is not on the allowed list', () => {
      expect(findViolations(file, "import x from 'lodash';")).toHaveLength(1);
    });

    it('accepts allowed packages and imports inside src/core', () => {
      const source = ["import { z } from 'zod';", "import { parse } from 'yaml';", "import { a } from './sub/a.js';"].join(
        '\n',
      );
      expect(findViolations(file, source)).toEqual([]);
    });
  });
});
