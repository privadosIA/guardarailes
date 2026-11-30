import { describe, expect, it } from 'vitest';
import { sortFindings, type Finding } from '../../src/core/findings.js';

const finding = (extra: Partial<Finding> & { rule: string }): Finding => ({
  severity: 'error',
  message: 'm',
  ...extra,
});

describe('sortFindings', () => {
  it('puts findings without a file first', () => {
    const sorted = sortFindings([finding({ rule: 'r', file: 'a.ts' }), finding({ rule: 'r' })]);
    expect(sorted.map((f) => f.file)).toEqual([undefined, 'a.ts']);
  });

  it('orders by file using code order, not locale', () => {
    const sorted = sortFindings([
      finding({ rule: 'r', file: 'b.ts' }),
      finding({ rule: 'r', file: 'B.ts' }),
      finding({ rule: 'r', file: 'a.ts' }),
    ]);
    expect(sorted.map((f) => f.file)).toEqual(['B.ts', 'a.ts', 'b.ts']);
  });

  it('orders by line within a file, numerically', () => {
    const sorted = sortFindings([
      finding({ rule: 'r', file: 'a.ts', line: 10 }),
      finding({ rule: 'r', file: 'a.ts', line: 9 }),
      finding({ rule: 'r', file: 'a.ts' }),
    ]);
    expect(sorted.map((f) => f.line)).toEqual([undefined, 9, 10]);
  });

  it('breaks ties by rule id and then by message', () => {
    const sorted = sortFindings([
      finding({ rule: 'b', message: 'x' }),
      finding({ rule: 'a', message: 'z' }),
      finding({ rule: 'a', message: 'y' }),
    ]);
    expect(sorted.map((f) => `${f.rule}:${f.message}`)).toEqual(['a:y', 'a:z', 'b:x']);
  });

  it('does not modify its argument', () => {
    const input = [finding({ rule: 'r', file: 'b' }), finding({ rule: 'r', file: 'a' })];
    sortFindings(input);
    expect(input.map((f) => f.file)).toEqual(['b', 'a']);
  });
});
