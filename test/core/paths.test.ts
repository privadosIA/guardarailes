import { describe, expect, it } from 'vitest';
import { firstMatch, matchesAny } from '../../src/core/paths.js';

describe('firstMatch', () => {
  it('returns the first pattern that matches', () => {
    expect(firstMatch('go.mod', ['*.yml', '*.mod', 'go.mod'])).toBe('*.mod');
  });

  it('returns undefined when nothing matches', () => {
    expect(firstMatch('go.mod', ['*.yml'])).toBeUndefined();
  });
});

describe('matchesAny', () => {
  it('matches an extension pattern in a subfolder', () => {
    expect(matchesAny('internal/app/main.go', ['*.go'])).toBe(true);
  });

  it('matches a folder pattern, including hidden folders', () => {
    expect(matchesAny('.github/workflows/ci.yml', ['.github/**'])).toBe(true);
  });

  it('anchors a pattern with a slash at the repository root', () => {
    expect(matchesAny('vendor/internal/server/openapi.yaml', ['internal/server/openapi.yaml'])).toBe(false);
    expect(matchesAny('internal/server/openapi.yaml', ['internal/server/openapi.yaml'])).toBe(true);
  });

  it('never matches a path that leaves the repository', () => {
    expect(matchesAny('../secrets/.env', ['**'])).toBe(false);
    expect(matchesAny('a/../b.txt', ['**'])).toBe(false);
    expect(matchesAny('/etc/passwd', ['**'])).toBe(false);
  });

  it('matches hidden files with a name pattern in any folder', () => {
    expect(matchesAny('.env', ['.env'])).toBe(true);
    expect(matchesAny('config/.env', ['.env'])).toBe(true);
    expect(matchesAny('config/.env.local', ['.env.*'])).toBe(true);
    expect(matchesAny('config/dev.env', ['.env'])).toBe(false);
  });

  it('treats a trailing slash as everything under the folder', () => {
    expect(matchesAny('data/raw/a.csv', ['data/'])).toBe(true);
    expect(matchesAny('other/data/a.csv', ['data/'])).toBe(false);
  });

  it('matches when any of several patterns matches, and never for an empty list', () => {
    expect(matchesAny('go.mod', ['*.yml', 'go.mod'])).toBe(true);
    expect(matchesAny('go.mod', [])).toBe(false);
  });

  it('does not let * cross folders in a pattern with a slash', () => {
    expect(matchesAny('src/a/b.ts', ['src/*.ts'])).toBe(false);
    expect(matchesAny('src/b.ts', ['src/*.ts'])).toBe(true);
  });

  it('does not match an empty path', () => {
    expect(matchesAny('', ['**'])).toBe(false);
  });
});
