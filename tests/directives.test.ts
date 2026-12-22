/**
 * Which comment of a document reads which (ADR-0021, amended 2026-12-22): a
 * rule that a comment left open takes in is refused, never passed over.
 */

import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EXIT_FAILED, EXIT_OK, main } from '../src/cli.js';
import { writtenAttributes } from '../src/directives.js';
import { LENIENT, directiveRecords, locationKey, strictErrors } from '../src/grammar.js';
import { formatImpact, impactOf } from '../src/impact.js';
import { maskCode, parseAttributes, parseDirectives } from '../src/parser.js';
import { formatQuery, queryRules } from '../src/query.js';
import { formatGithub, formatGitlab, formatJson, formatReport, formatSarif, runAnnotations } from '../src/reporter.js';
import { runSpecGuard, type RunResult } from '../src/runner.js';
import type { Grammar, SourceLocation } from '../src/types.js';
import { NAMES, documentOf, expected, quotes, type Join, type Layout } from './comment-documents.js';
import { makeTempRepo, memoryIo, removeTempRepo } from './helpers.js';
import { fastestRatioInTurn, instrumented } from './timing.js';

const ROOT = path.resolve('/virtual/directives');
const STRICT: Grammar = { mode: 'strict', allow: [] };
const FILE = { file: 'docs/adr.md', relativeFile: 'docs/adr.md' };

/** A run over one document, in a tree where no rule below finds what it looks for. */
function run(spec: string, grammar: Grammar = LENIENT): Promise<RunResult> {
  const files = { 'docs/adr.md': spec, 'src/a.ts': 'export const one = 1;\n' };
  return runSpecGuard({ patterns: ['docs/adr.md'], root: ROOT, io: memoryIo(ROOT, files), engine: 'javascript', grammar });
}

const placeOf = ({ line, column }: SourceLocation): string => `${line}:${column}`;
const findingsOf = (report: RunResult): string[] => report.errors.map(({ location, message }) => `${placeOf(location)} ${message}`);
const hintsOf = (report: RunResult): Array<string | undefined> => report.errors.map(({ hint }) => hint);
/** What became of each `@assert` of the document. Of one with a finding, the finding is its reason. */
const recordsOf = (report: RunResult): string[] =>
  report.directives!.map(({ location, kind, outcome, reason }) => `${placeOf(location)} ${kind} ${outcome}${outcome === 'not-run' ? `, ${reason}` : ''}`);

/** Holds a document to what a run says of it, and one under the strict grammar to that and `strict`. */
async function says(spec: string, findings: string[], records: string[], strict: string[] = []): Promise<RunResult> {
  const report = await run(spec);
  expect(findingsOf(report)).toEqual(findings);
  expect(recordsOf(report)).toEqual(records);
  const refused = strict.map((one) => one.replace(' ', ' Under the strict grammar, '));
  expect(findingsOf(await run(spec, STRICT)).sort()).toEqual([...findings, ...refused].sort());
  return report;
}

const OPEN = '<!-- @assert-absence symbol="a" target="src"';
const RULE = `${OPEN} -->`;
const EXAMPLE = '<!-- @assert-count';
const NEVER = 'it is never closed: close it with -->.';
const BACKTICKS = 'if it shows the syntax, put it in backticks or a code fence, where it is not run';

/** How many random documents to read, and a limit of time for them: `SPEC_GUARD_DOCUMENTS` raises both, for a long run by hand. */
const LONG_RUN = process.env['SPEC_GUARD_DOCUMENTS'];
const DOCUMENTS = Number(LONG_RUN ?? 1500);
const LIMIT = LONG_RUN === undefined ? undefined : 60_000 + DOCUMENTS;

/** What a finding says of its comment, in a word. */
function said(message: string): string {
  if (message.includes('never closed')) return 'never closed';
  if (message.includes('not closed before')) return 'closed late';
  if (message.startsWith('Unknown attribute')) return 'unknown attribute';
  if (message.startsWith('Unknown directive')) return 'unknown kind';
  return message;
}

function sameMap(one: ReadonlyMap<number, string>, other: ReadonlyMap<number, string>): boolean {
  return one.size === other.size && [...one].every(([at, value]) => other.get(at) === value);
}

/** What the reader says of a document that its labels do not. */
function disagreements(names: readonly string[], joins: readonly Join[], layout: Layout = {}): string[] {
  const document = documentOf(names, joins, layout);
  const { source, lines } = document;
  const want = expected(document);
  const { view } = want;
  if (maskCode(source) !== view) return ['the labels and the scanner have other code'];

  const read = parseDirectives(source, FILE);
  const comments = read.comments ?? [];
  const offset = ({ line, column }: SourceLocation): number => lines[line - 1]!.start + column - (line === 1 && layout.mark === true ? 2 : 1);
  const errors = new Map(read.errors.map(({ location, message }) => [offset(location), said(message)]));
  const refused = strictErrors(comments, STRICT, new Set(read.errors.map(({ location }) => locationKey(location)))).map(({ location }) => offset(location));
  const refusals = new Set(refused);
  const handed = new Map(read.directives.map(({ location, attributes }) => [offset(location), JSON.stringify(attributes)]));
  const listed = directiveRecords(comments, [], read.errors, [], new Set());
  const records = new Map(listed.map(({ location, outcome, reason }) => [offset(location), outcome === 'invalid' ? 'invalid' : handed.has(offset(location)) ? 'read' : reason!]));
  const masked = new Map((read.masked ?? []).map(({ location, inside }) => [offset(location), String(inside)]));

  const found: string[] = [];
  const hold = (holds: boolean, otherwise: string): void => {
    if (!holds) found.push(otherwise);
  };
  hold(sameMap(want.records, records), 'the records differ');
  hold(sameMap(want.findings, errors), 'the findings differ');
  hold(sameMap(want.directives, handed), 'the directives handed over differ');
  hold(want.refusals.size === refusals.size && [...refusals].every((at) => want.refusals.has(at)), 'the strict refusals differ');
  hold(sameMap(want.masked, masked), 'the masked ones differ');
  hold(errors.size === read.errors.length, 'two findings are at one opening');
  hold(refusals.size === refused.length && refused.every((at) => !errors.has(at)), 'the strict grammar says again what is said');

  // Of the text and the answer alone, with no label asked.
  const errorLines = new Set(read.errors.map(({ location }) => location.line));
  for (const reason of records.values()) {
    const holder = /^inside the comment at line (\d+)$/.exec(reason);
    hold(holder === null || errorLines.has(Number(holder[1])), 'an @assert is inside a comment with no finding');
  }
  const openings = Array.from(source.matchAll(/<!--\s*@assert/gi), ({ index }) => index);
  const holders = Array.from(view.matchAll(/<!--\s*@[a-zA-Z]/g), ({ index }) => index);
  const isQuoted = (at: number): boolean =>
    holders.some((holder) => {
      const close = view.indexOf('-->', holder);
      return holder < at && at < close && quotes(view, holder, close + 3, at);
    });
  hold(listed.length === records.size && [...records.keys()].every((at) => openings.includes(at)), 'a record has no opening of its own');
  hold(openings.every((at) => records.has(at) || isQuoted(at)), 'an @assert has no record');
  for (const [at, reason] of records) {
    hold(reason !== 'never closed' || /\\*$/.exec(source.slice(0, at))![0].length % 2 === 1, 'an @assert that is not escaped is never closed, and no finding says it');
  }
  return found;
}

/** A step of mulberry32. On `Math.imul`, since the same in doubles comes round after ten thousand values. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

describe('every @assert of a document has one answer', () => {
  // The first few, with their document: a list of thousands says no more.
  const report = (failures: string[], names: readonly string[], joins: readonly Join[], layout?: Layout): void => {
    if (failures.length >= 5) return;
    for (const problem of disagreements(names, joins, layout)) failures.push(`${problem}: ${JSON.stringify(documentOf(names, joins, layout).source)}`);
  };

  it.each<Join>(['blank line', 'space'])('in every sequence of two pieces, joined by a %s', (join) => {
    const failures: string[] = [];
    for (const one of NAMES) {
      report(failures, [one], [join]);
      for (const other of NAMES) report(failures, [one, other], [join, join]);
    }
    expect(failures).toEqual([]);
  });

  it('in longer random documents, whatever ends their lines', () => {
    const failures: string[] = [];
    const next = numbers(20261222);
    const pick = <T>(all: readonly T[]): T => all[next(all.length)]!;
    for (let i = 0; i < DOCUMENTS; i += 1) {
      const names = Array.from({ length: 4 + next(6) }, () => pick(NAMES));
      const join = pick<Join | undefined>(['blank line', 'space', undefined, undefined]);
      const joins = names.map(() => join ?? pick<Join>(['blank line', 'space', 'line']));
      report(failures, names, joins, { ending: pick(['\n', '\n', '\r\n', '\r']), mark: next(8) === 0, frontMatter: next(8) === 0 });
    }
    expect(failures).toEqual([]);
  }, LIMIT);
});

describe('a comment that never closes', () => {
  const temporary: string[] = [];
  afterEach(async () => {
    await Promise.all(temporary.splice(0).map(removeTempRepo));
  });

  it('fails the run where it is a rule, and says how to close it', async () => {
    const root = await makeTempRepo({ 'docs/adr.md': `# ADR\n\n${OPEN}\n`, 'docs/closed.md': `${RULE}\n`, 'src/a.ts': 'export const one = 1;\n' });
    temporary.push(root);
    const out: string[] = [];
    const io = { stdout: (text: string) => out.push(text), stderr: () => {}, env: {}, cwd: root, isTTY: false };
    expect(await main(['docs/closed.md'], io)).toBe(EXIT_OK);
    out.length = 0;
    expect(await main(['docs/adr.md', '--json'], io)).toBe(EXIT_FAILED);
    const { findings, directives } = JSON.parse(out.join('')) as { findings: unknown[]; directives: unknown[] };
    const message = '"@assert-absence" is never closed: no --> follows it, so it is not read';
    expect(findings).toEqual([
      expect.objectContaining({ rule: 'invalid-directive', severity: 'error', message, hint: `close it with -->; ${BACKTICKS}`, line: 3, column: 1 }),
    ]);
    expect(directives).toEqual([expect.objectContaining({ kind: 'assert-absence', outcome: 'invalid', reason: message })]);
  });

  it('leaves the rules before it to run', async () => {
    const report = await says(`${RULE}\n\n${OPEN}\n`, ['3:1 "@assert-absence" is never closed: no --> follows it, so it is not read'], ['1:1 assert-absence passed', '3:1 assert-absence invalid']);
    expect(report.ok).toBe(false);
  });

  it('is found straight after the --> of the one before it', async () => {
    await says(RULE + OPEN, ['1:49 "@assert-absence" is never closed: no --> follows it, so it is not read'], ['1:1 assert-absence passed', '1:49 assert-absence invalid']);
  });

  it('counts the rules it takes in, and has the one finding for them all', async () => {
    await says(
      `${OPEN}\n${OPEN}\n${EXAMPLE}\n`,
      ['1:1 "@assert-absence" is never closed: no --> follows it, so it is not read, nor are the 2 @assert comments after it, which are inside it'],
      ['1:1 assert-absence invalid', '2:1 assert-absence not-run, inside the comment at line 1', '3:1 assert-count not-run, inside the comment at line 1'],
    );
    await says(
      `${OPEN}\n${OPEN}\n`,
      ['1:1 "@assert-absence" is never closed: no --> follows it, so it is not read, nor is the @assert comment after it, which is inside it'],
      ['1:1 assert-absence invalid', '2:1 assert-absence not-run, inside the comment at line 1'],
    );
  });

  it.each(['spec-x', 'todo'])('is refused where it is a @%s that takes in a rule', async (kind) => {
    const one = await says(
      `<!-- @${kind} later\n\n${OPEN}\n`,
      [`1:1 this @${kind} comment is never closed, so the @assert comment at line 3 inside it is not read`],
      ['3:1 assert-absence not-run, inside the comment at line 1'],
    );
    expect(hintsOf(one)).toEqual(['close it with -->']);
    await says(
      `<!-- @${kind} later\n${OPEN}\n${EXAMPLE}\n`,
      [`1:1 this @${kind} comment is never closed, so the 2 @assert comments from line 2 on inside it are not read`],
      ['2:1 assert-absence not-run, inside the comment at line 1', '3:1 assert-count not-run, inside the comment at line 1'],
    );
  });

  it('trusts no quote, since the one that hides a rule may be the one left open', async () => {
    const lost = (column: number): string => `1:1 this @todo comment is never closed, so the @assert comment at line 1, column ${column} inside it is not read`;
    await says(`<!-- @todo note="see ${EXAMPLE}"`, [lost(22)], ['1:22 assert-count not-run, inside the comment at line 1']);
    await says('<!-- @todo x="b <!-- @assert-absence symbol=a target=src"', [lost(17)], ['1:17 assert-absence not-run, inside the comment at line 1']);
  });

  it("is another tool's own where it takes in no rule, and only the strict grammar refuses one of the family's", async () => {
    await says('<!-- @todo later', [], []);
    await says('<!-- @spec-x later', [], [], [`1:1 ${NEVER}`]);
    await says('<!-- @todo x <!-- @spec-x a="b"', [], [], [`1:14 ${NEVER}`]);
    // The first of them is the comment, and any after it is in its text.
    await says('<!-- @spec-x a="b"\n<!-- @spec-y a="b"', [], [], [`1:1 ${NEVER}`]);
    // With a rule in it as well, the finding is said once, of the comment around them.
    await says(
      `<!-- @todo x <!-- @spec-x a="b"\n${OPEN}`,
      ['1:1 this @todo comment is never closed, so the @assert comment at line 2 inside it is not read'],
      ['2:1 assert-absence not-run, inside the comment at line 1'],
    );
  });
});

describe('a comment that closes after another has opened in it', () => {
  const lateRule = (line: number): string => `1:1 "@assert-absence" is not closed before the comment at line ${line} opens, so neither is read`;
  const lateTodo = (line: number): string => `1:1 this @todo comment is not closed before the @assert comment at line ${line} opens, so that one is not read`;

  it('is refused at its own place, and the rule in it is not read', async () => {
    const rule = await says(`${OPEN}\n${RULE}\n`, [lateRule(2)], ['1:1 assert-absence invalid', '2:1 assert-absence not-run, inside the comment at line 1']);
    expect(hintsOf(rule)).toEqual([`close it with --> before line 2; ${BACKTICKS}`]);
    for (const kind of ['spec-x', 'todo']) {
      const other = await says(`<!-- @${kind}\n${RULE}\n`, [lateTodo(2).replace('todo', kind)], ['2:1 assert-absence not-run, inside the comment at line 1']);
      expect(hintsOf(other)).toEqual(['close it with --> before line 2']);
    }
  });

  it('names a column where both open on one line', async () => {
    const rule = await says(
      `${EXAMPLE} ${RULE}`,
      ['1:1 "@assert-count" is not closed before the comment at line 1, column 20 opens, so neither is read'],
      ['1:1 assert-count invalid', '1:20 assert-absence not-run, inside the comment at line 1'],
    );
    expect(hintsOf(rule)).toEqual([`close it with --> before column 20; ${BACKTICKS}`]);
    const other = await says(
      `<!-- @todo ${RULE}`,
      ['1:1 this @todo comment is not closed before the @assert comment at line 1, column 12 opens, so that one is not read'],
      ['1:12 assert-absence not-run, inside the comment at line 1'],
    );
    expect(hintsOf(other)).toEqual(['close it with --> before column 12']);
  });

  it("counts the rules in another tool's comment, from the first", async () => {
    await says(
      `<!-- @todo x\n<!-- note\n${EXAMPLE}\n${RULE}\n`,
      ['1:1 this @todo comment is not closed before the 2 @assert comments from line 3 on, so they are not read'],
      ['3:1 assert-count not-run, inside the comment at line 1', '4:1 assert-absence not-run, inside the comment at line 1'],
    );
  });

  it.each(['<!-- note -->', '<!-- -->', '<!-->', '<!--->'])('is refused for a plain %s where it is a rule, and is its own text elsewhere', async (plain) => {
    await says(`${OPEN}\n${plain}\n`, [lateRule(2)], ['1:1 assert-absence invalid']);
    await says(`<!-- @todo x\n${plain}\n`, [], []);
    await says(`<!-- @spec-x a="b"\n${plain}\n`, [], [], ['1:1 it is never closed before the next comment opens: close it with -->.']);
  });

  it('is told of a quote only where one may be left open', async () => {
    const quoted = 'close a quote left open or remove a stray character, or close the comment with --> before line 2';
    const hintOf = async (first: string): Promise<string | undefined> => hintsOf(await run(`${first}\n${RULE}`))[0];
    expect(await hintOf('<!-- @todo x="b')).toBe(quoted);
    expect(await hintOf("<!-- @todo don't")).toBe(quoted);
    expect(await hintOf('<!-- @assert-absence symbol="b')).toBe(`${quoted}; ${BACKTICKS}`);
    // The quotes here are the rule's, or those of a value that ends before it.
    expect(await hintOf('<!-- @todo tidy, then')).toBe('close it with --> before line 2');
    expect(await hintOf('<!-- @todo x="b"')).toBe('close it with --> before line 2');
  });

  it("is refused where the quote it leaves open is closed by the next rule's", async () => {
    const records = ['1:1 assert-absence invalid', '3:1 assert-absence not-run, inside the comment at line 1'];
    await says('<!-- @assert-absence symbol="zzz\n\n<!-- @assert-absence symbol="42" target="src" -->', [lateRule(3)], records);
    await says('<!-- @assert-absence symbol="zzz\n\n<!-- @assert-absence symbol=" target="src" -->', [lateRule(3)], records);
    await says('<!-- @todo x="zzz\n\n<!-- @assert-absence symbol="42" target="src" -->', [lateTodo(3)], records.slice(1));
  });

  it('is said once, under the strict grammar too, and not as its own refusal', async () => {
    for (const spec of [OPEN, `${OPEN}\n${OPEN}`, `<!-- @spec-x\n${OPEN}`, `${OPEN}\n${RULE}`, `<!-- @spec-x\n${RULE}`]) {
      const { errors } = await run(spec, STRICT);
      expect(errors, spec).toHaveLength(1);
      expect(errors[0]!.message).not.toContain('Under the strict grammar');
    }
  });

  it('ends at the first -->, and at nothing else', async () => {
    await says(`<!-- @todo x --!>\n${RULE}`, [lateTodo(2)], ['2:1 assert-absence not-run, inside the comment at line 1']);
    await says(`<!-- @todo x -->\nThen -->\n${RULE}`, [], ['3:1 assert-absence passed']);
  });
});

describe('an opening quoted in a value', () => {
  it('is text, in a comment that reads clean', async () => {
    const single = '1:1 the value of "symbol" is in single quotes, which only a value holding " takes: write symbol="...".';
    await says(`<!-- @assert-absence symbol="${EXAMPLE}" target="src" -->`, [], ['1:1 assert-absence passed']);
    await says(`<!-- @assert-absence symbol='${EXAMPLE}' target="src" -->`, [], ['1:1 assert-absence passed'], [single]);
    await says(`<!-- @assert-absence symbol="see ${EXAMPLE}, twice: ${EXAMPLE}" target="src" reason="${EXAMPLE}" -->`, [], ['1:1 assert-absence passed']);
    await says(`<!-- @todo note="${EXAMPLE}" -->\n${RULE}`, [], ['2:1 assert-absence passed']);
    await says(`<!-- @spec-x a="${EXAMPLE}" b="c" -->\n${RULE}`, [], ['2:1 assert-absence passed']);
  });

  it('is a rule where anything but attributes, each after a space, stands beside it', async () => {
    const late = (at: string, column: number): string => `${at} "@assert-absence" is not closed before the comment at line 1, column ${column} opens, so neither is read`;
    const held = (column: number): string => `1:${column} assert-count not-run, inside the comment at line 1`;
    await says(`<!-- @assert-absence symbol="${EXAMPLE}", target="src" -->`, [late('1:1', 30)], ['1:1 assert-absence invalid', held(30)]);
    await says(`<!-- @assert-absence symbol="${EXAMPLE}"target="src" -->`, [late('1:1', 30)], ['1:1 assert-absence invalid', held(30)]);
    await says(`<!-- @assert-absence symbol="${EXAMPLE}" target="src" . -->`, [late('1:1', 30)], ['1:1 assert-absence invalid', held(30)]);
    await says(`<!-- @assert-absence symbol="b"${EXAMPLE} -->`, [late('1:1', 32)], ['1:1 assert-absence invalid', held(32)]);
    await says(`> <!-- @assert-absence symbol="${EXAMPLE}"\n> target="src" -->`, [late('1:3', 32)], ['1:3 assert-absence invalid', held(32)]);
  });

  it.each(['\n', '\r'])('is a rule on a line after its quote (%j)', async (end) => {
    await says(
      `<!-- @assert-absence symbol="x${end}${EXAMPLE}" target="src" -->`,
      ['1:1 "@assert-absence" is not closed before the comment at line 2 opens, so neither is read'],
      ['1:1 assert-absence invalid', '2:1 assert-count not-run, inside the comment at line 1'],
    );
    // The line is the quote's, whatever line the name is on.
    await says(`<!-- @assert-absence symbol${end}= "${EXAMPLE}" target="src" -->`, [], ['1:1 assert-absence passed'], ['1:1 "symbol" has space around its "=": write symbol="...".']);
  });

  // The characters are the same whichever was meant, and nothing else in the
  // document says. ADR-0021 decides both to read as they always have
  // (2026-12-22), and docs/reference/directives.md tells an author so.
  it("decision: a rule whose open quote the next rule's closes on the same line runs, and is the one record", async () => {
    await says('<!-- @assert-absence symbol="a <!-- @assert-absence symbol=" target="src" -->', [], ['1:1 assert-absence passed']);
  });

  it("decision: a rule that the quotes of another tool's comment take in whole leaves no record", async () => {
    await says('<!-- @todo x="b <!-- @assert-absence symbol=a target=src" -->', [], []);
  });
});

describe('where a comment is read from', () => {
  it('ends one that closes straight after its kind there', async () => {
    await says(`<!-- @todo-->\n${RULE}`, [], ['2:1 assert-absence passed']);
    await says(`<!--@spec-x-->\n${RULE}`, [], ['2:1 assert-absence passed']);
    await says('`<!-- @assert-count-->`', [], ['1:2 assert-count not-run, inside code span']);
    for (const after of ['', '\n<!-- note -->']) {
      expect(parseDirectives(`<!-- @assert-absence-->${after}`, FILE)).toMatchObject({ directives: [{ kind: 'assert-absence', attributes: {} }], errors: [] });
    }
  });

  it('ends one inside another there too', async () => {
    await says(
      '<!-- @todo x\n<!-- @assert-count-->',
      ['1:1 this @todo comment is not closed before the @assert comment at line 2 opens, so that one is not read'],
      ['2:1 assert-count not-run, inside the comment at line 1'],
    );
  });

  it('takes no attribute from a code span in it, and is quoted with the span as written', () => {
    const rule = '<!-- @assert-absence symbol="a" `nope="b"` target="src" -->';
    const { directives, errors, comments } = parseDirectives(`\\${rule}`, FILE);
    expect(errors).toEqual([]);
    expect(directives).toMatchObject([{ attributes: { symbol: 'a', target: 'src' }, raw: rule }]);
    expect(comments!.map(({ raw }) => raw)).toEqual([rule]);
  });

  it('reads \\" in a value as a quote, over an opening too', () => {
    const { directives, errors } = parseDirectives(`${OPEN} reason="the text \\"${EXAMPLE}\\" is shown" -->`, FILE);
    expect(errors).toEqual([]);
    expect(directives.map(({ attributes }) => attributes)).toEqual([{ symbol: 'a', target: 'src', reason: `the text "${EXAMPLE}" is shown` }]);
  });
});

describe('a value and its backslashes', () => {
  it.each([0x0a, 0x0d, 0x2028, 0x2029])('has no backslash straight before a line end (character %i), as it never had', (code) => {
    const end = String.fromCharCode(code);
    expect(parseAttributes(` symbol="a\\${end}b" target="src"`)).toEqual({ symbol: 'true', a: 'true', b: 'true', target: 'src' });
    expect(parseAttributes(` symbol="a${end}b\\c" target="src"`)).toEqual({ symbol: `a${end}b\\c`, target: 'src' });
  });

  it('ends at the first quote with no backslash of its own, in each value after another', () => {
    expect(parseAttributes(String.raw` a="1\\" b="2\"" c='3\'"' d="4" e="\\\"5"`)).toEqual({ a: '1\\', b: '2"', c: `3'"`, d: '4', e: '\\"5' });
    // One with no end is none, and leaves its name.
    expect(parseAttributes(String.raw` a="1\" b`)).toEqual({ a: 'true', b: 'true' });
  });
});

describe('an escaped opening', () => {
  const never = '"@assert-absence" is never closed: no --> follows it, so it is not read';

  it('is an example in prose: it takes in nothing, and the strict grammar alone refuses it', async () => {
    const escaped = '1:8 assert-count not-run, never closed';
    await says(`Write \\${EXAMPLE} to count.\n\n${OPEN}`, [`3:1 ${never}`], [escaped, '3:1 assert-absence invalid'], [`1:8 ${NEVER}`]);
    await says(`Write \\${EXAMPLE} to count.\n\n${RULE}`, [], [escaped, '3:1 assert-absence passed'], [`1:8 ${NEVER}`]);
    await says(`Write \\${EXAMPLE} to count.\n\n<!-- note -->`, [], [escaped], [`1:8 ${NEVER}`]);
    await says(`Write \\<!-- @todo to note.\n\n${RULE}`, [], ['3:1 assert-absence passed']);
    await says(`Write \\<!-- @spec-x to note.\n\n${RULE}`, [], ['3:1 assert-absence passed'], [`1:8 ${NEVER}`]);
  });

  it('has an odd number of backslashes before it', async () => {
    await says(`\\${OPEN}`, [], ['1:2 assert-absence not-run, never closed'], [`1:2 ${NEVER}`]);
    await says(`\\\\${OPEN}`, [`1:3 ${never}`], ['1:3 assert-absence invalid']);
    await says(`\\\\\\${OPEN}`, [], ['1:4 assert-absence not-run, never closed'], [`1:4 ${NEVER}`]);
  });

  it('is read where it closes itself', async () => {
    await says(`\\${RULE}`, [], ['1:2 assert-absence passed']);
    await says(`\\<!-- @assert-absence symbol="${EXAMPLE}" target="src" -->`, [], ['1:2 assert-absence passed']);
  });

  it('is inside the comment that holds it, where a backslash is a character like another', async () => {
    await says(
      `<!-- @todo tidy\n\nWrite \\${EXAMPLE} to count -->`,
      ['1:1 this @todo comment is not closed before the @assert comment at line 3 opens, so that one is not read'],
      ['3:8 assert-count not-run, inside the comment at line 1'],
    );
    const note = `<!-- note \\${EXAMPLE} symbol="a" target="src"`;
    await says(`${note}\n<!-- other -->`, ['1:12 "@assert-count" is not closed before the comment at line 2 opens, so neither is read'], ['1:12 assert-count invalid']);
    await says(note, ['1:12 "@assert-count" is never closed: no --> follows it, so it is not read'], ['1:12 assert-count invalid']);
    // After a word and never closed, that <!-- opens no comment, and is text.
    await says(`word ${note}`, [], ['1:17 assert-count not-run, never closed'], [`1:17 ${NEVER}`]);
  });

  it('is refused where a run read it as a rule and another comment opens in it', async () => {
    const late = (column: number): string => `1:2 "@assert-absence" is not closed before the comment at line 1, column ${column} opens, so neither is read`;
    await says(`\\${OPEN} <!-- -->`, [late(47)], ['1:2 assert-absence invalid']);
    await says(`\\${OPEN} <!-->`, [late(47)], ['1:2 assert-absence invalid']);
    await says(
      `\\<!-- @assert-absence symbol="see <!-- @assert-absence symbol='zzz' target='src'", target="src" -->`,
      [late(35)],
      ['1:2 assert-absence invalid', '1:35 assert-absence not-run, inside the comment at line 1'],
    );
    // No run read these: an attribute the rule does not take, a kind that is none, another tool's.
    await says(`\\${OPEN} nope="b" <!-- -->`, [], ['1:2 assert-absence not-run, never closed'], [`1:2 ${NEVER}`]);
    await says('\\<!-- @assert-bogus <!-- -->', [], ['1:2 assert-bogus not-run, never closed'], [`1:2 ${NEVER}`]);
    await says('\\<!-- @todo x <!-- -->', [], []);
  });

  it('is refused for what is in it, wherever another that no run read stands before it', () => {
    const rule = `${OPEN} reason="nothing to find there" exclude="b" <!-- -->`;
    for (let spaces = 1; spaces <= 32; spaces += 1) {
      const example = `\\${OPEN} nope${' '.repeat(spaces)}\\`;
      const { errors } = parseDirectives(`${example}${rule}`, FILE);
      expect(errors.map(({ location }) => location.column)).toEqual([example.length + 1]);
    }
  });

  it('is refused for what is in it, though the rule of another kind around it fails at an attribute it takes', () => {
    const rule = `<!-- @assert-count symbol='a'" reason="b" target="src" <!-- -->`;
    const example = '\\<!-- @assert-present file="\\';
    const { errors, comments } = parseDirectives(example + rule, FILE);
    // Both read the reason; the first fails after it, at the target.
    expect(errors.map(({ location }) => location.column)).toEqual([example.length + 1]);
    expect(comments!.map(({ kind, notRead }) => [kind, notRead])).toEqual([['assert-present', 'never closed'], ['assert-count', undefined]]);
  });
});

describe('an opening in code', () => {
  it.each([
    ['fenced code', `\`\`\`\n${EXAMPLE}\n\`\`\`\n`, '2:1'],
    ['indented code', `    ${EXAMPLE}\n`, '1:5'],
    ['code span', `Use \`${EXAMPLE}\` here.\n`, '1:6'],
    ['raw HTML', `<pre>\n${EXAMPLE}\n</pre>\n`, '2:1'],
    ['front matter', `---\na: ${EXAMPLE}\n---\n`, '2:4'],
  ])('is documentation, never closed or not: %s', async (inside, shown, at) => {
    const report = await says(`${shown}\n${RULE}\n`, [], [`${at} assert-count not-run, inside ${inside}`, `${shown.split('\n').length + 1}:1 assert-absence passed`]);
    expect(report.maskedDirectives!.map((one) => [placeOf(one.location), one.inside])).toEqual([[at, inside]]);
  });

  it('is said by the warning of a fence never closed, and by nothing more', async () => {
    const report = await says(`\`\`\`\n${EXAMPLE}\n${RULE}\n`, [], ['2:1 assert-count not-run, inside fenced code', '3:1 assert-absence not-run, inside fenced code']);
    expect(report.specWarnings!.map(({ kind }) => kind)).toEqual(['unclosed-block']);
  });

  it('is in code where a part of it is', async () => {
    for (const [spec, at] of [
      ['See the rule: <!--\n\n    @assert-absence symbol="a" target="src"', '1:15'],
      ['See \\<!--\n\n    @assert-absence symbol="a" target="src" -->', '1:6'],
      ['    <!--\n@assert-absence symbol="a" target="src"', '1:5'],
    ] as const) {
      const report = await says(spec, [], [`${at} assert-absence not-run, inside indented code`]);
      expect(report.maskedDirectives).toHaveLength(1);
    }
  });

  it('is none where only blanking the code brings a <!-- and an @ together', async () => {
    await says('See \\<!-- `x` @assert-absence symbol="zzz" target="src" -->', [], []);
  });
});

describe('the place of a comment', () => {
  it.each(['\n', '\r\n', '\r'])('is its line and column, whatever ends a line (%j)', async (end) => {
    const report = await says(
      [RULE, '', '<!-- @todo x', '', `  ${RULE}`, ''].join(end),
      ['3:1 this @todo comment is not closed before the @assert comment at line 5 opens, so that one is not read'],
      ['1:1 assert-absence passed', '5:3 assert-absence not-run, inside the comment at line 3'],
    );
    expect(report.errors[0]!.raw).toBe(['<!-- @todo x', '', `  ${RULE}`].join(end));
    // One with no --> of its own is quoted to the end of its line.
    const { comments } = parseDirectives([`${OPEN} `, EXAMPLE, ''].join(end), FILE);
    expect(comments!.map(({ raw }) => raw)).toEqual([`${OPEN} `, EXAMPLE]);
  });
});

describe('each format', () => {
  it('has the finding, at the comment that closes too late', async () => {
    const report = await run(`# ADR\n\n<!-- @todo x\n${RULE}\n`);
    const message = 'this @todo comment is not closed before the @assert comment at line 4 opens, so that one is not read';
    const hint = 'close it with --> before line 4';
    expect(formatReport(report, { color: false, verbose: false })).toContain(`docs/adr.md:3  invalid directive\n    ${message}\n    <!-- @todo x\n`);
    expect(JSON.parse(formatJson(report))).toMatchObject({ summary: { errors: 1 }, findings: [{ message, hint }] });
    expect(JSON.parse(formatSarif(report))).toMatchObject({ runs: [{ results: [{ ruleId: 'invalid-directive', level: 'error' }] }] });
    const github = formatGithub(runAnnotations(report));
    expect(github).toContain('::error file=docs/adr.md,line=3,');
    expect(github).toContain(message);
    expect(github).toContain(hint);
    expect(JSON.parse(formatGitlab(runAnnotations(report)))).toMatchObject([{ severity: 'major', location: { path: 'docs/adr.md', lines: { begin: 3 } } }]);
  });

  it.each([
    [`<!-- @todo x\n${RULE}\n`, '\n1 comment could not be read, so no rule in it governs anything:\n  docs/adr.md:1 this @todo comment'],
    [`<!-- @todo x\n${RULE}\n${OPEN}\n`, '\n2 comments could not be read, so no rule in them governs anything:\n  docs/adr.md:1 this @todo comment'],
  ])('of query and impact says that no rule in it governs anything', async (spec, said) => {
    const options = { patterns: ['docs/adr.md'], root: ROOT, paths: ['src/a.ts'], io: memoryIo(ROOT, { 'docs/adr.md': spec, 'src/a.ts': '' }) };
    expect(formatQuery(await queryRules(options))).toContain(said);
    expect(formatImpact(await impactOf(options))).toContain(said);
  });
});

describe('a document of any size', () => {
  it.each<[string, (openings: number) => string]>([
    ['a comment never closed that takes in every other', (n) => '<!-- @todo x\n'.repeat(n)],
    ['escaped openings with no --> after them', (n) => 'a \\<!-- @assert-count\n'.repeat(n)],
    ['escaped openings, each in a value of the last', (n) => `${'\\<!-- @assert-count symbol="'.repeat(n)} -->`],
    ['escaped openings, each in a value of the last, before an attribute no rule takes', (n) => `${`\\<!-- @assert-count symbol="b" target='`.repeat(n)}' nope="b" <!-- -->`],
    ['openings never closed in one fence', (n) => `\`\`\`\n${'<!-- @assert-count\n'.repeat(n)}\`\`\`\n`],
    ['values that each quote an opening', (n) => `<!-- @todo ${`a="${EXAMPLE}" `.repeat(n)}-->`],
  ])('is read in a time that grows with it: %s', (_name, documentOf) => {
    const [small, large] = [documentOf(400), documentOf(1_600)];
    const read = (source: string) => () => parseDirectives(source, FILE);
    expect(read(small)()).toBeDefined();
    if (instrumented()) return;
    const ratio = (): number => fastestRatioInTurn(21, 3, read(small), read(large));
    const first = ratio();
    expect(first < 8 ? first : Math.min(first, ratio())).toBeLessThan(8);
  });

  it('has a value of any length, where a regular expression would run out of stack from 8.4 MB', () => {
    const long = 'a'.repeat(9_000_000);
    for (const quote of ['"', "'"]) {
      expect(parseAttributes(` symbol=${quote}${long}${quote}`)['symbol'] === long).toBe(true);
      expect(writtenAttributes(` symbol=${quote}${long}`).map(({ name, value }) => [name, value.length])).toEqual([['symbol', 4], [long, 4]]);
    }
  });

  it('has more comments than a call takes arguments, which is 125,000', async () => {
    if (instrumented()) return;
    const never = parseDirectives('<!--@assert '.repeat(130_000), FILE);
    expect(never.errors).toHaveLength(1);
    expect(never.comments).toHaveLength(130_000);
    const escaped = await run('\\<!--@assert '.repeat(130_000), STRICT);
    expect(escaped.errors).toHaveLength(130_000);
  });
});
