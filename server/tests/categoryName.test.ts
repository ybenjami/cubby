import { describe, expect, it } from 'vitest';
import { categoryNameProblem, isValidCategoryName } from '../src/fs/categoryName.js';

describe('categoryNameProblem', () => {
  const malicious = [
    '',
    '.',
    '..',
    '../escape',
    '../../etc',
    'a/b',
    'a\\b',
    '/etc',
    'C:',
    '.cubby',
    '.git',
    '.hidden',
    'trailing.',
    ' padded',
    'padded ',
    'nul\u0000byte',
    'tab\tname',
    'CON',
    'nul.txt',
    'com1',
    'what?',
    'x'.repeat(61),
  ];
  for (const name of malicious) {
    it(`rejects ${JSON.stringify(name)}`, () => {
      expect(categoryNameProblem(name)).not.toBeNull();
    });
  }

  it('rejects non-strings', () => {
    expect(isValidCategoryName(42)).toBe(false);
    expect(isValidCategoryName(null)).toBe(false);
  });

  for (const name of [
    'Receipts',
    'Screen Shots',
    'CONFIDENTIAL',
    'Q3 2026',
    'Café',
    'x'.repeat(60),
  ]) {
    it(`accepts ${JSON.stringify(name)}`, () => {
      expect(categoryNameProblem(name)).toBeNull();
    });
  }
});
