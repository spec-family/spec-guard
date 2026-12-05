/**
 * The base `prove --base` reads (ADR-0016, amended 2026-12-06): a run's
 * `--json` report, refused unless it can say which directives it read and
 * passed, and set aside when another release or grammar wrote it.
 */

import { describe, expect, it } from 'vitest';

import { BaseError, baseMismatch, directiveKey, readBase, type BaseReport } from '../src/base.js';

const attribute = (name: string, value: string, quoting = 'double') => ({ name, value, quoting });
const directive = (outcome: string, file = 'docs/a.md', attributes = [attribute('target', 'src'), attribute('symbol', 'Legacy')]) => ({
  spec: { file, line: 3, column: 1 },
  kind: 'assert-absence',
  attributes,
  outcome,
});
const report = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({ tool: 'spec-guard', toolVersion: '1.2.3', command: 'check', schemaVersion: 2, grammar: { mode: 'lenient' }, directives: [directive('passed')], ...fields });

const refusal = (text: string): string => {
  try {
    readBase(text, 'base.json');
  } catch (error) {
    expect(error).toBeInstanceOf(BaseError);
    return (error as Error).message;
  }
  throw new Error('read');
};

describe('a base report', () => {
  it('gives the directives its run read and passed, and none it failed, refused or did not run', () => {
    const read = readBase(report({ directives: ['passed', 'failed', 'invalid', 'not-run'].map((outcome) => directive(outcome)) }), 'base.json');
    expect(read).toEqual({
      toolVersion: '1.2.3',
      grammar: { mode: 'lenient', allow: [] },
      passed: [{ file: 'docs/a.md', kind: 'assert-absence', attributes: [attribute('target', 'src'), attribute('symbol', 'Legacy')] }],
    });
  });

  it('reads the strict grammar with what it allows', () => {
    expect(readBase(report({ grammar: { mode: 'strict', allow: ['regex'] } }), 'base.json').grammar).toEqual({ mode: 'strict', allow: ['regex'] });
    expect(readBase(report({ directives: [directive('passed', 'docs/a.md', [attribute('target', 'src', 'single'), attribute('symbol', 'X', 'unquoted'), attribute('regex', '', 'bare')])] }), 'b').passed).toHaveLength(1);
  });

  it('is refused when it is not JSON', () => {
    expect(refusal('{')).toMatch(/^the base report base\.json is not JSON: /);
  });

  it.each([
    ['another tool', { tool: 'spec-graph' }],
    ['another command', { command: 'prove' }],
  ])('is refused when %s wrote it', (_, fields) => {
    expect(refusal(report(fields))).toBe('the base report base.json is not what spec-guard --json writes for a run');
  });

  it('is refused when it is no object', () => {
    expect(refusal('[]')).toBe('the base report base.json is not what spec-guard --json writes for a run');
    expect(refusal('null')).toBe('the base report base.json is not what spec-guard --json writes for a run');
  });

  it('is refused when it lists no directives, as a report from before the strict grammar', () => {
    expect(refusal(report({ directives: undefined }))).toBe(
      'the base report base.json lists no directives, as a run\'s report has since the strict grammar came: write it again with this release',
    );
    expect(refusal(report({ directives: {} }))).toMatch(/lists no directives/);
  });

  it('is refused when it names no release or no grammar', () => {
    const message = 'the base report base.json names no release or no grammar, as a run\'s report does';
    expect(refusal(report({ toolVersion: 1 }))).toBe(message);
    expect(refusal(report({ grammar: undefined }))).toBe(message);
    expect(refusal(report({ grammar: 'lenient' }))).toBe(message);
    expect(refusal(report({ grammar: { mode: 'loose' } }))).toBe(message);
    expect(refusal(report({ grammar: { mode: 'loose', allow: [] } }))).toBe(message);
    expect(refusal(report({ grammar: { mode: 'strict' } }))).toBe(message);
    expect(refusal(report({ grammar: { mode: 'strict', allow: [1] } }))).toBe(message);
  });

  it.each([
    ['no object', 'x'],
    ['no spec', { ...directive('passed'), spec: undefined }],
    ['a spec with no file', { ...directive('passed'), spec: { line: 1 } }],
    ['no kind', { ...directive('passed'), kind: 1 }],
    ['no outcome', { ...directive('passed'), outcome: undefined }],
    ['no attributes', { ...directive('passed'), attributes: {} }],
    ['an attribute that is no object', directive('passed', 'docs/a.md', ['target'] as never)],
    ['an attribute with no name', directive('passed', 'docs/a.md', [{ value: 'src', quoting: 'double' }] as never)],
    ['an attribute with no value', directive('passed', 'docs/a.md', [{ name: 'target', quoting: 'double' }] as never)],
    ['an attribute quoted no way a directive is', directive('passed', 'docs/a.md', [attribute('target', 'src', 'backtick')])],
  ])('is refused when a directive has %s, by its place in the list', (_, wrong) => {
    expect(refusal(report({ directives: [directive('passed'), wrong] }))).toBe('the base report base.json holds a directive that is not as a run\'s report writes one: entry 2');
  });
});

describe('a base report, at the edges of what it holds', () => {
  const ENTRY_2 = 'the base report base.json holds a directive that is not as a run\'s report writes one: entry 2';

  it('is refused, never thrown past, for an attribute that is null', () => {
    expect(refusal(report({ directives: [directive('passed'), directive('passed', 'docs/a.md', [null] as never)] }))).toBe(ENTRY_2);
  });

  it('is refused for one attribute not as written beside one that is', () => {
    expect(refusal(report({ directives: [directive('passed'), directive('passed', 'docs/a.md', [attribute('target', 'src'), attribute('symbol', 'X', 'backtick')])] }))).toBe(ENTRY_2);
  });

  it('is refused for a strict grammar that allows a name and something that is none', () => {
    expect(refusal(report({ grammar: { mode: 'strict', allow: ['regex', 1] } }))).toBe('the base report base.json names no release or no grammar, as a run\'s report does');
  });
});

describe('a base from another release or grammar', () => {
  const base = (fields: Partial<BaseReport> = {}): BaseReport => ({ toolVersion: '1.2.3', grammar: { mode: 'lenient', allow: [] }, passed: [], ...fields });

  it('is used when the release and the grammar are the same', () => {
    expect(baseMismatch(base(), { version: '1.2.3', grammar: { mode: 'lenient', allow: [] } })).toBeUndefined();
    expect(baseMismatch(base({ grammar: { mode: 'strict', allow: ['regex'] } }), { version: '1.2.3', grammar: { mode: 'strict', allow: ['regex'] } })).toBeUndefined();
  });

  it('has every rule proved when another release wrote it, and says why', () => {
    expect(baseMismatch(base(), { version: '1.3.0', grammar: { mode: 'lenient', allow: [] } })).toBe('the base report is from spec-guard 1.2.3 and this is 1.3.0, so every rule is proved');
  });

  it('has every rule proved when it read the directives with another grammar, and says why', () => {
    expect(baseMismatch(base(), { version: '1.2.3', grammar: { mode: 'strict', allow: [] } })).toBe(
      'the base report read the directives with the lenient grammar and this proof reads them with the strict grammar, so every rule is proved',
    );
    expect(baseMismatch(base({ grammar: { mode: 'strict', allow: ['regex'] } }), { version: '1.2.3', grammar: { mode: 'strict', allow: [] } })).toBe(
      'the base report read the directives with the strict, allowing regex grammar and this proof reads them with the strict grammar, so every rule is proved',
    );
    expect(baseMismatch(base({ grammar: { mode: 'strict', allow: ['regex', 'ignore-case'] } }), { version: '1.2.3', grammar: { mode: 'lenient', allow: [] } })).toBe(
      'the base report read the directives with the strict, allowing regex, ignore-case grammar and this proof reads them with the lenient grammar, so every rule is proved',
    );
  });
});

describe('two directives alike', () => {
  const key = (fields: Partial<Parameters<typeof directiveKey>[0]> = {}) =>
    directiveKey({ file: 'docs/a.md', kind: 'assert-absence', attributes: [attribute('target', 'src'), attribute('symbol', 'X')] as never, ...fields });

  it('are the same spec, kind and attributes as written, in order', () => {
    expect(key()).toBe(key());
    expect(key({ file: 'docs/b.md' })).not.toBe(key());
    expect(key({ kind: 'assert-count' })).not.toBe(key());
    expect(key({ attributes: [attribute('symbol', 'X'), attribute('target', 'src')] as never })).not.toBe(key());
    expect(key({ attributes: [attribute('target', 'src'), attribute('symbol', 'Y')] as never })).not.toBe(key());
    expect(key({ attributes: [attribute('target', 'src', 'single'), attribute('symbol', 'X')] as never })).not.toBe(key());
  });
});
