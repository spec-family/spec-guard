/**
 * The strict grammar, and the report's list of what became of each directive
 * (ADR-0021).
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { applyConfig, grammarFor, parseArgs } from '../src/cli.js';
import { grammarOf, parseConfig } from '../src/config.js';
import { writtenAttributes } from '../src/directives.js';
import { LENIENT, strictErrors } from '../src/grammar.js';
import { parseAttributes, parseDocument, strictProblem } from '../src/parser.js';
import { formatJson } from '../src/reporter.js';
import { runSpecGuard, type RunOptions } from '../src/runner.js';
import type { Grammar } from '../src/types.js';
import { memoryIo } from './helpers.js';

const ROOT = path.resolve('/virtual/grammar');
const STRICT: Grammar = { mode: 'strict', allow: [] };
const TREE = { 'src/a.ts': 'export const legacy = 1;\n' };

async function run(spec: string, options: Partial<RunOptions> = {}, files: Record<string, string> = TREE) {
  return runSpecGuard({
    patterns: ['docs/adr.md'],
    root: ROOT,
    io: memoryIo(ROOT, { 'docs/adr.md': spec, ...files }),
    engine: 'javascript',
    ...options,
  });
}

describe('strictProblem: what the strict grammar refuses', () => {
  it.each([
    ['Assert-count', ' target="src"', 'the kind "@Assert-count" is not in lowercase: write "@assert-count"'],
    ['assert-count', ' Target="src"', 'the attribute "Target" is not in lowercase: write "target"'],
    ['assert-count', ' target="src" target="lib"', '"target" is written twice: write it once'],
    ['assert-count', ' target="src", symbol="x"', '"," stands where only name="value" may: remove it'],
    ['assert-count', ' target="src" "x"', '""x"" stands where only name="value" may: remove it'],
    ['assert-count', ' target="src"symbol="x"', '"symbol="x"" follows what is before it with no space: put one between'],
    ['assert-count', ' allow-empty', '"allow-empty" has no value: write allow-empty="true"'],
    ['assert-count', ' target = "src"', '"target" has space around its "=": write target="..."'],
    ['assert-count', " symbol='x'", 'the value of "symbol" is in single quotes, which only a value holding " takes: write symbol="..."'],
    ['assert-count', " symbol='x", "the value of \"symbol\" is never closed with '"],
    ['assert-count', ' symbol=x', 'the value of "symbol" is not quoted: write symbol="..."'],
    ['assert-count', ' symbol="x', 'the value of "symbol" is never closed with "'],
    ['assert-count', ' symbol="x\\"', 'the value of "symbol" has a backslash before its closing quote, which the lenient grammar reads as an escape: write the value without it, or leave the strict grammar'],
    ['assert-count', ' symbol="\\\\t"', 'the value of "symbol" has a backslash before a backslash, which the lenient grammar reads as an escape: write the value without it, or leave the strict grammar'],
    ['assert-count', " symbol='\"x\\\"'", 'the value of "symbol" has a backslash before a double quote, which the lenient grammar reads as an escape: write the value without it, or leave the strict grammar'],
    ['assert-count', ' symbol="x\\\'y"', 'the value of "symbol" has a backslash before a single quote, which the lenient grammar reads as an escape: write the value without it, or leave the strict grammar'],
    ['assert-count', ' symbol="a\\b\\\\"', 'the value of "symbol" has a backslash before a backslash, which the lenient grammar reads as an escape: write the value without it, or leave the strict grammar'],
    ['assert-count', ' target="src"\n<!-- @assert-absence symbol="y" ', 'it is never closed before the next comment opens: close it with -->'],
  ])('@%s%s', (kind, body, problem) => {
    expect(strictProblem(kind, body)).toBe(problem);
  });

  it.each([
    ['', 'no attribute'],
    [' ', 'only space'],
    [' target="src" symbol="legacy" ', 'attributes and space after them'],
    ['\n  target="src"\n  symbol="two\nlines"\n', 'newlines between attributes and in a value'],
    ['\ttarget=""', 'a tab, and an empty value'],
    [' symbol="<!-- @assert-x -->a"', 'a comment opening inside a value'],
    [" symbol=\"it's\"", 'a single quote inside a value'],
    [' symbol="\\bx\\b" regex="true"', 'a backslash before a letter, which both grammars keep'],
    [" symbol='\"dependencies\"'", 'a value holding a double quote, in single quotes'],
    [" symbol='a=\"' target=\"src\"", 'single quotes, then double'],
  ])('reads %j: %s', (body) => {
    expect(strictProblem('assert-count', body)).toBeUndefined();
  });
});

describe('strictProblem: an attribute with no value, and space around its "="', () => {
  it('says an attribute has no value where the next one follows it', () => {
    expect(strictProblem('assert-count', ' allow-empty target="src"')).toBe('"allow-empty" has no value: write allow-empty="true"');
  });

  it('says space stands around the "=" whatever the space', () => {
    expect(strictProblem('assert-count', ' target  ="src"')).toBe('"target" has space around its "=": write target="..."');
  });
});

describe('writtenAttributes', () => {
  it('keeps the order, each repetition, and how each value was written', () => {
    expect(writtenAttributes(` Target="a\\"b" symbol='c' max=3 allow-empty target="d" exclude=src\\\\gen`)).toEqual([
      { name: 'target', value: 'a"b', quoting: 'double' },
      { name: 'symbol', value: 'c', quoting: 'single' },
      { name: 'max', value: '3', quoting: 'unquoted' },
      { name: 'allow-empty', value: 'true', quoting: 'bare' },
      { name: 'target', value: 'd', quoting: 'double' },
      { name: 'exclude', value: 'src\\gen', quoting: 'unquoted' },
    ]);
    expect(writtenAttributes(' exclude=src\\\\gen')[0]!.value).toBe(parseAttributes(' exclude=src\\\\gen').exclude);
  });
});

describe('the comments a document is parsed into', () => {
  const context = { file: path.join(ROOT, 'docs/adr.md'), relativeFile: 'docs/adr.md' };

  it('keeps every directive-shaped comment in order, read or not, and none of another kind', () => {
    const source = [
      '# ADR',
      '<!-- @assert-count target="src" symbol=\'x\' expected="1" -->',
      '`<!-- @assert-absence target="src" symbol="y" -->`',
      '<!-- @todo later -->',
      '<!-- @spec-link to="x" -->',
      '<!-- @assert-bogus -->',
      '<!-- @assert-absence target="src"',
      '',
    ].join('\n');
    const { comments: read, errors } = parseDocument(source, context);
    const comments = read!;
    expect(comments.map(({ location, kind, notRead, strict }) => ({ line: location.line, kind, notRead, strict }))).toEqual([
      { line: 2, kind: 'assert-count', notRead: undefined, strict: 'the value of "symbol" is in single quotes, which only a value holding " takes: write symbol="..."' },
      { line: 3, kind: 'assert-absence', notRead: 'inside code span', strict: undefined },
      { line: 6, kind: 'assert-bogus', notRead: undefined, strict: undefined },
      { line: 7, kind: 'assert-absence', notRead: 'never closed', strict: 'it is never closed: close it with -->' },
    ]);
    // Refused by the reader, in its own words, before any grammar is asked.
    expect(errors.map((error) => error.location.line)).toEqual([6, 7]);
    expect(comments[1]!.attributes).toEqual([
      { name: 'target', value: 'src', quoting: 'double' },
      { name: 'symbol', value: 'y', quoting: 'double' },
    ]);
    expect(comments[3]!.raw).toBe('<!-- @assert-absence target="src"');
    expect(comments[1]!.raw).toBe('<!-- @assert-absence target="src" symbol="y" -->');
  });

  it('keeps one in code that never closes as written to the end of its line', () => {
    const comments = parseDocument('# ADR\n\n    <!-- @assert-present file="a"\n', context).comments!;
    expect(comments).toEqual([
      { location: expect.objectContaining({ line: 3, column: 5 }), kind: 'assert-present', attributes: [], raw: '<!-- @assert-present file="a"', notRead: 'inside indented code' },
    ]);
  });

  it('ends an unclosed comment as written at its line, whatever ends the line', () => {
    for (const end of ['\n', '\r\n', '\r']) {
      const comments = parseDocument(`<!-- @assert-present file="a"${end}more${end}`, context).comments!;
      expect(comments[0]!.raw, JSON.stringify(end)).toBe('<!-- @assert-present file="a"');
    }
    expect(parseDocument('<!-- @assert-present file="a"', context).comments![0]!.raw).toBe('<!-- @assert-present file="a"');
  });

  it('keeps an unclosed comment of another tool, for the strict grammar alone', () => {
    const comments = parseDocument('<!-- @todo x\n<!-- @spec-link to="x"\n', context).comments!;
    expect(comments).toEqual([
      expect.objectContaining({ kind: 'spec-link', attributes: [], notRead: 'never closed', strict: 'it is never closed: close it with -->' }),
    ]);
    const swallowed = parseDocument('<!-- @spec-link to="x"\n<!-- note -->\n', context).comments!;
    expect(swallowed).toEqual([expect.objectContaining({ kind: 'spec-link', attributes: [], strict: 'it is never closed before the next comment opens: close it with -->' })]);
    // A comment of a kind no tool of the family writes is no directive of any, closed or not.
    expect(parseDocument('<!-- @todo x\n<!-- note -->\n', context).comments).toBeUndefined();
    expect(parseDocument('<!-- @todo x\n', context).comments).toBeUndefined();
    expect(parseDocument('<!-- @spec-link to="x" -->\n', context).comments).toBeUndefined();
  });

  it('keeps a rule inside another comment, which is what is refused', () => {
    for (const [kind, held] of [['spec-link', ['spec-link', 'assert-present']], ['todo', ['assert-present']]] as const) {
      const { comments, errors } = parseDocument(`<!-- @${kind} to="x"\n<!-- @assert-present file="a" -->\n`, context);
      expect(errors.map((error) => error.location.line)).toEqual([1]);
      expect(comments!.map((comment) => comment.kind)).toEqual(held);
      expect(comments!.at(-1)).toEqual({ location: expect.objectContaining({ line: 2, column: 1 }), kind: 'assert-present', attributes: [], raw: '<!-- @assert-present file="a" -->', notRead: 'inside the comment at line 1' });
    }
  });

  it('reads a comment that no later --> closes from the first opening after the last one that closes', () => {
    const comments = parseDocument('<!-- @assert-present file="a" -->\n<!-- @todo\n<!-- @assert-present file="b"\n', context).comments!;
    expect(comments.map((comment) => [comment.location.line, comment.notRead])).toEqual([
      [1, undefined],
      [3, 'inside the comment at line 2'],
    ]);
  });
});

describe('a run under the strict grammar', () => {
  it('refuses what it does not read, as an invalid directive, and runs what it reads', async () => {
    const spec = '<!-- @assert-absence target="src" symbol=\'legacy\' -->\n<!-- @assert-count target="src" symbol="legacy" expected="1" -->\n';
    const lenient = await run(spec);
    expect(lenient.ok).toBe(false);
    expect(lenient.errors).toEqual([]);

    const strict = await run(spec, { grammar: STRICT });
    expect(strict.ok).toBe(false);
    expect(strict.errors.map((error) => [error.location.line, error.message])).toEqual([
      [1, 'Under the strict grammar, the value of "symbol" is in single quotes, which only a value holding " takes: write symbol="...".'],
    ]);
    expect(strict.results.map((result) => [result.location.line, result.ok])).toEqual([[2, true]]);
    expect(strict.grammar).toEqual(STRICT);
  });

  it('refuses regex and ignore-case unless allow names them', async () => {
    const spec = '<!-- @assert-count target="src" symbol="leg.cy" regex="true" expected="1" -->\n<!-- @assert-count target="src" symbol="LEGACY" ignore-case="true" expected="1" -->\n';
    const refused = await run(spec, { grammar: STRICT });
    expect(refused.errors.map((error) => error.message)).toEqual([
      'Under the strict grammar, "regex" makes the rule match more than its literal text, and the configuration\'s "grammar" does not allow it: add it to "allow", or remove it.',
      'Under the strict grammar, "ignore-case" makes the rule match more than its literal text, and the configuration\'s "grammar" does not allow it: add it to "allow", or remove it.',
    ]);
    const regexOnly = await run(spec, { grammar: { mode: 'strict', allow: ['regex'] } });
    expect(regexOnly.errors.map((error) => error.location.line)).toEqual([2]);
    expect(regexOnly.results.map((result) => result.ok)).toEqual([true]);
    expect((await run(spec, { grammar: { mode: 'strict', allow: ['regex', 'ignore-case'] } })).ok).toBe(true);
    expect((await run(spec)).ok).toBe(true);
  });

  it('leaves a directive in code alone, and refuses one never closed as the lenient grammar does', async () => {
    const shown = "Written as `<!-- @assert-count symbol='x' regex=\"true\" -->`.\n\n<!-- @assert-present file=\"src/a.ts\" -->\n";
    expect((await run(shown, { grammar: STRICT })).ok).toBe(true);

    const unclosed = '<!-- @assert-present file="src/a.ts" -->\n<!-- @assert-present file="src/a.ts"\n';
    for (const grammar of [LENIENT, STRICT]) {
      const report = await run(unclosed, { grammar });
      expect(report.ok).toBe(false);
      expect(report.errors.map((error) => [error.location.line, error.message, error.raw])).toEqual([
        [2, '"@assert-present" is never closed: no --> follows it, so it is not read', '<!-- @assert-present file="src/a.ts"'],
      ]);
      expect(report.directives!.map((record) => [record.outcome, record.reason])).toEqual([
        ['passed', undefined],
        ['invalid', report.errors[0]!.message],
      ]);
    }
  });

  it("refuses another tool's comment never closed, and lists it nowhere else", async () => {
    const report = await run('<!-- @assert-present file="src/a.ts" -->\n<!-- @spec-link to="x"\n', { grammar: STRICT });
    expect(report.errors.map((error) => error.location.line)).toEqual([2]);
    expect(report.directives!.map((record) => record.kind)).toEqual(['assert-present']);
    expect((await run('<!-- @assert-present file="src/a.ts" -->\n<!-- @spec-link to="x"\n')).ok).toBe(true);
  });

  it('says a directive the lenient grammar cannot read once, in its own words', async () => {
    const report = await run("<!-- @assert-present file='src/a.ts' bogus=\"1\" -->\n", { grammar: STRICT });
    expect(report.errors.map((error) => error.message)).toEqual(['Unknown attribute "bogus" on @assert-present. Allowed: file, reason.']);
  });

  it('refuses in a document not in force too, as it holds one to being readable', async () => {
    const report = await run("# ADR\n\nStatus: Superseded\n\n<!-- @assert-present file='src/a.ts' -->\n", { grammar: STRICT });
    expect(report.errors).toHaveLength(1);
    expect(report.summary.inactive).toBe(0);
  });
});

describe("the report's directives", () => {
  it('says what became of each, in the words of the lists it agrees with', async () => {
    const spec = [
      '# ADR',
      '',
      '<!-- @assert-present file="src/a.ts" -->',
      '<!-- @assert-absence target="src" symbol="legacy" -->',
      '<!-- @assert-present -->',
      '<!-- @assert-bogus -->',
      '',
      '```md',
      '<!-- @assert-present file="nowhere" -->',
      '```',
      '',
    ].join('\n');
    const report = await run(spec);
    expect(report.directives!.map(({ location, kind, outcome, reason }) => ({ line: location.line, kind, outcome, reason }))).toEqual([
      { line: 3, kind: 'assert-present', outcome: 'passed', reason: undefined },
      { line: 4, kind: 'assert-absence', outcome: 'failed', reason: undefined },
      { line: 5, kind: 'assert-present', outcome: 'invalid', reason: report.errors[0]!.message },
      { line: 6, kind: 'assert-bogus', outcome: 'invalid', reason: report.errors[1]!.message },
      { line: 9, kind: 'assert-present', outcome: 'not-run', reason: 'inside fenced code' },
    ]);
    expect(report.errors).toHaveLength(2);
    expect(report.maskedDirectives).toHaveLength(1);
  });

  it('names a document not in force, a rule not selected and one --fail-fast did not reach', async () => {
    const inactive = await run('# ADR\n\nStatus: Superseded\n\n<!-- @assert-present file="src/a.ts" -->\n');
    expect(inactive.directives!.map((record) => [record.outcome, record.reason])).toEqual([['not-run', 'inactive document (status: superseded)']]);

    const two = '<!-- @assert-absence target="src" symbol="legacy" -->\n<!-- @assert-present file="src/a.ts" -->\n';
    const selected = await run(two, { select: (assertion) => assertion.kind === 'assert-present' });
    expect(selected.directives!.map((record) => [record.outcome, record.reason])).toEqual([
      ['not-run', 'not selected'],
      ['passed', undefined],
    ]);
    const stopped = await run(two, { failFast: true, concurrency: 1 });
    expect(stopped.summary.skipped).toBe(1);
    expect(stopped.directives!.map((record) => [record.outcome, record.reason])).toEqual([
      ['failed', undefined],
      ['not-run', 'not run: --fail-fast stopped the run first'],
    ]);
  });

  it('is written in JSON with the grammar, under either', async () => {
    const lenient = JSON.parse(formatJson(await run('<!-- @assert-present file="src/a.ts" -->\n')));
    expect(lenient.grammar).toEqual({ mode: 'lenient' });
    expect(lenient.schemaVersion).toBe(2);
    expect(lenient.directives).toEqual([
      { spec: { file: 'docs/adr.md', line: 1, column: 1 }, kind: 'assert-present', attributes: [{ name: 'file', value: 'src/a.ts', quoting: 'double' }], outcome: 'passed' },
    ]);
    const strict = JSON.parse(formatJson(await run('No rule here.\n', { grammar: { mode: 'strict', allow: ['regex'] } })));
    expect(strict.grammar).toEqual({ mode: 'strict', allow: ['regex'] });
    expect(strict.directives).toEqual([]);
  });

  it('keeps one parse for either grammar', () => {
    const comments = parseDocument("<!-- @assert-present file='a' -->\n", { file: 'x', relativeFile: 'x' }).comments!;
    expect(strictErrors(comments, { mode: 'lenient', allow: [] }, new Set())).toEqual([]);
    expect(strictErrors(comments, STRICT, new Set())).toHaveLength(1);
  });
});

describe('the configuration and the flag', () => {
  const manifest = (grammar: unknown) => JSON.stringify({ specGuard: { grammar } });

  it('reads each form, and allow only under strict', () => {
    expect(parseConfig(manifest('strict'))).toEqual({ grammar: 'strict' });
    expect(grammarOf('strict')).toEqual(STRICT);
    expect(grammarOf('lenient')).toEqual({ mode: 'lenient', allow: [] });
    expect(grammarOf({ mode: 'strict', allow: ['ignore-case'] })).toEqual({ mode: 'strict', allow: ['ignore-case'] });
    expect(grammarOf({ mode: 'strict' })).toEqual(STRICT);
    expect(grammarOf({ mode: 'lenient' })).toEqual({ mode: 'lenient', allow: [] });
  });

  it.each([
    ['loose', 'must be "lenient", "strict" or { "mode": "strict", "allow": [...] }, got "loose"'],
    [true, 'must be "lenient", "strict" or { "mode": "strict", "allow": [...] }, got true'],
    [{ mode: 'strict', allows: [] }, 'has "allows", which it does not take: it takes mode and allow'],
    [{ allow: [] }, 'has a mode that must be "lenient" or "strict", got undefined'],
    [{ mode: 'lenient', allow: ['regex'] }, 'has "allow" beside "mode": "lenient", which refuses nothing to allow: write "mode": "strict", or leave "allow" out'],
    [{ mode: 'strict', allow: 'regex' }, 'has an "allow" that must be a list of regex and ignore-case, got "regex"'],
    [{ mode: 'strict', allow: ['word'] }, 'has "word" in "allow", which only regex and ignore-case can be'],
    [{ mode: 'strict', allow: ['regex', 'regex'] }, 'has "regex" twice in "allow"'],
  ])('refuses %j', (grammar, message) => {
    expect(() => parseConfig(manifest(grammar))).toThrow(`package.json: "specGuard.grammar" ${message}.`);
  });

  it('turns strict on with --strict-grammar, keeping a strict configuration\'s allow', () => {
    const plain = parseArgs([], process.cwd());
    expect(grammarFor(plain)).toBeUndefined();
    applyConfig(plain, { grammar: { mode: 'strict', allow: ['regex'] } });
    expect(grammarFor(plain)).toEqual({ mode: 'strict', allow: ['regex'] });

    const flagged = parseArgs(['--strict-grammar'], process.cwd());
    expect(grammarFor(flagged)).toEqual(STRICT);
    expect(applyConfig(flagged, { grammar: { mode: 'strict', allow: ['regex'] } })).toEqual({ file: 'package.json', applied: ['grammar'], overridden: [] });
    expect(grammarFor(flagged)).toEqual({ mode: 'strict', allow: ['regex'] });

    const overLenient = parseArgs(['--strict-grammar'], process.cwd());
    applyConfig(overLenient, { grammar: 'lenient' });
    expect(grammarFor(overLenient)).toEqual(STRICT);
  });

  it('reads lenient by default, the grammar of a run that names none', async () => {
    expect((await run('No rule here.\n')).grammar).toEqual({ mode: 'lenient', allow: [] });
  });

  it('takes lenient by its name, and a strict mode with no allow', () => {
    expect(parseConfig(JSON.stringify({ specGuard: { grammar: 'lenient' } }))).toEqual({ grammar: 'lenient' });
    expect(parseConfig(JSON.stringify({ specGuard: { grammar: { mode: 'strict' } } }))).toEqual({ grammar: { mode: 'strict' } });
    expect(() => parseConfig(JSON.stringify({ specGuard: { grammar: { mode: 'strict', allow: ['regex', 1] } } }))).toThrow(
      'package.json: "specGuard.grammar" has an "allow" that must be a list of regex and ignore-case, got an array.',
    );
  });

  it('gives a proof the configuration\'s grammar', () => {
    const options = parseArgs(['prove'], process.cwd());
    expect(applyConfig(options, { grammar: 'strict' })?.applied).toEqual(['grammar']);
    expect(grammarFor(options)).toEqual(STRICT);
  });

  it('is refused by the commands that read no rule', () => {
    for (const command of [['query', 'src'], ['impact', 'src'], ['cites'], ['claims']]) {
      expect(() => parseArgs([...command, '--strict-grammar'], process.cwd()), command[0]).toThrow(`Option --strict-grammar does not apply to spec-guard ${command[0]}.`);
    }
    expect(parseArgs(['prove', '--strict-grammar'], process.cwd()).strictGrammar).toBe(true);
  });
});
