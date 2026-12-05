/**
 * `prove --base` (ADR-0016, amended 2026-12-06): a rule whose directive a run
 * at the base read and passed, written the same in the same spec, is skipped
 * as unchanged, listed and counted; every other rule is proved.
 */

import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import type { BaseDirective } from '../src/base.js';
import { EXIT_ERROR, EXIT_FAILED, EXIT_OK, main, parseArgs, UsageError, type CliIO } from '../src/cli.js';
import { proveSpecGuard } from '../src/prove.js';
import { formatProve, formatProveJson, formatProveSarif, proveAnnotations } from '../src/reporter.js';
import type { ProveReport } from '../src/types.js';
import { makeTempRepo, memoryIo, removeTempRepo } from './helpers.js';

const ROOT = path.resolve('/virtual/prove-base');
const TREE = { 'src/a.ts': 'export const a = 1;\n' };
const ABSENT = '<!-- @assert-absence target="src" symbol="Legacy" -->';
const COUNT = '<!-- @assert-count target="src" symbol="export" expected="1" -->';

const passed = (attributes: Array<[string, string]>, kind = 'assert-absence', file = 'docs/rules.md'): BaseDirective => ({
  file,
  kind,
  attributes: attributes.map(([name, value]) => ({ name, value, quoting: 'double' })),
});
const LEGACY = passed([['target', 'src'], ['symbol', 'Legacy']]);

async function prove(rules: string, base: readonly BaseDirective[] | undefined): Promise<ProveReport> {
  const io = memoryIo(ROOT, { 'docs/rules.md': `# Rules\n\n${rules}\n`, ...TREE });
  return proveSpecGuard({ patterns: ['docs/rules.md'], root: ROOT, io, ...(base === undefined ? {} : { base }) });
}

describe('a proof against a base', () => {
  it('skips a rule unchanged since the base, and proves one that is new', async () => {
    const report = await prove(`${ABSENT}\n${COUNT}`, [LEGACY]);
    expect(report.results.map((result) => [result.kind, result.outcome, result.skipped, result.probes.length])).toEqual([
      ['assert-absence', 'skipped', 'unchanged since the base', 0],
      ['assert-count', 'killed', undefined, 2],
    ]);
    expect(report.summary).toMatchObject({ total: 2, killed: 1, unchanged: 1, survived: 0 });
    expect(report.ok).toBe(true);
  });

  it('skips a rule moved to another line, since its place is not part of it', async () => {
    expect((await prove(`Moved down.\n\n${ABSENT}`, [LEGACY])).results[0]?.outcome).toBe('skipped');
  });

  it('proves a rule whose attributes changed, or that moved to another spec', async () => {
    expect((await prove('<!-- @assert-absence target="src" symbol="Legacy2" -->', [LEGACY])).results[0]?.outcome).toBe('killed');
    expect((await prove(ABSENT, [passed([['target', 'src'], ['symbol', 'Legacy']], 'assert-absence', 'docs/other.md')])).results[0]?.outcome).toBe('killed');
    expect((await prove(ABSENT, [passed([['symbol', 'Legacy'], ['target', 'src']])])).results[0]?.outcome).toBe('killed');
  });

  it('skips as many rules written alike as the base passed, and proves the rest', async () => {
    const report = await prove(`${ABSENT}\n${ABSENT}`, [LEGACY]);
    expect(report.results.map((result) => result.outcome)).toEqual(['skipped', 'killed']);
    expect((await prove(`${ABSENT}\n${ABSENT}`, [LEGACY, LEGACY])).summary).toMatchObject({ killed: 0, unchanged: 2 });
  });

  it('proves every rule with no base', async () => {
    expect((await prove(ABSENT, undefined)).summary).toMatchObject({ killed: 1, unchanged: 0 });
  });
});

describe('a proof against a base, reported', () => {
  it('counts the skipped rules, lists them under --verbose, and says what was proved', async () => {
    const some = await prove(`${ABSENT}\n${COUNT}`, [LEGACY]);
    const quiet = formatProve(some, { color: false, verbose: false, ascii: true }).split('\n');
    expect(quiet.some((line) => line.includes('docs/rules.md:3'))).toBe(false);
    expect(quiet.at(-2)).toMatch(/^1 seen to fail - 1 unchanged since the base - /);
    expect(quiet.at(-1)).toBe('+ every rule changed since the base was seen to fail');
    const loud = formatProve(some, { color: false, verbose: true, ascii: true }).split('\n');
    expect(loud).toContain('o docs/rules.md:3  @assert-absence  unchanged since the base, not proved');

    // A rule changed since the base and unprovable is not one seen to fail.
    const unprovable = await prove(`${ABSENT}\n<!-- @assert-absence target="lib" symbol="X" -->`, [LEGACY]);
    expect(unprovable.summary).toMatchObject({ unprovable: 1, unchanged: 1 });
    expect(formatProve(unprovable, { color: false, verbose: false, ascii: true }).split('\n').at(-1)).toMatch(/^0 seen to fail - 1 unprovable - 1 unchanged since the base - /);
    // With nothing skipped, nothing is said of a base.
    expect(formatProve(await prove(ABSENT, undefined), { color: false, verbose: false, ascii: true })).not.toContain('since the base');

    const none = await prove(ABSENT, [LEGACY]);
    expect(formatProve(none, { color: false, verbose: false, ascii: true }).split('\n').at(-1)).toBe('o no rule changed since the base, so none was proved');
  });

  it('paints a skipped rule and what is said of the base dim, as no finding, and a proof of the rest green', async () => {
    const DIM = '\u001b[2m';
    const GREEN = '\u001b[32m';
    const RESET = '\u001b[0m';
    const some = formatProve(await prove(`${ABSENT}\n${COUNT}`, [LEGACY]), { color: true, verbose: true, ascii: true }).split('\n');
    expect(some.some((line) => line.startsWith(`${DIM}o${RESET} `) && line.includes('unchanged since the base, not proved'))).toBe(true);
    expect(some.at(-2)).toContain(`${DIM}1 unchanged since the base${RESET}`);
    expect(some.at(-1)).toBe(`${GREEN}+ every rule changed since the base was seen to fail${RESET}`);
    const none = formatProve(await prove(ABSENT, [LEGACY]), { color: true, verbose: false, ascii: true }).split('\n');
    expect(none.at(-1)).toBe(`${DIM}o no rule changed since the base, so none was proved${RESET}`);
  });

  it('writes a skipped rule in JSON with why, and makes no finding of it', async () => {
    const report = await prove(ABSENT, [LEGACY]);
    const json = JSON.parse(formatProveJson(report)) as { summary: Record<string, number>; findings: unknown[]; results: Array<Record<string, unknown>> };
    expect(json.summary).toMatchObject({ unchanged: 1, errors: 0, notes: 0 });
    expect(json.findings).toEqual([]);
    expect(json.results[0]).toMatchObject({ outcome: 'skipped', skipped: 'unchanged since the base' });
    expect(json.results[0]).not.toHaveProperty('rule');
    expect((JSON.parse(formatProveSarif(report)) as { runs: Array<{ results: unknown[] }> }).runs[0]?.results).toEqual([]);
    expect(proveAnnotations(report)).toEqual([]);
  });
});

describe('spec-guard prove --base', () => {
  const temporary: string[] = [];
  afterAll(async () => {
    await Promise.all(temporary.splice(0).map(removeTempRepo));
  });

  async function repo(files: Record<string, string>): Promise<string> {
    const root = await makeTempRepo(files);
    temporary.push(root);
    return root;
  }

  async function cli(root: string, argv: string[]): Promise<{ code: number; out: string; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIO = { stdout: (text) => out.push(text), stderr: (text) => err.push(text), env: { NO_COLOR: '1' }, cwd: root, isTTY: false };
    const code = await main(argv, io);
    return { code, out: out.join('\n'), err };
  }

  /** A base written by a run over the tree, then the rules changed to these. */
  async function based(rules: string, base: string = ABSENT): Promise<string> {
    const root = await repo({ 'docs/rules.md': `# Rules\n\n${base}\n`, ...TREE });
    const run = await cli(root, ['docs/rules.md', '--json']);
    const written = await repo({ 'docs/rules.md': `# Rules\n\n${rules}\n`, ...TREE, 'base.json': run.out });
    return written;
  }

  it('proves only the rules changed since the run report it is given', async () => {
    const root = await based(`${ABSENT}\n${COUNT}`);
    const { code, out, err } = await cli(root, ['prove', 'docs/rules.md', '--base', 'base.json', '--json']);
    expect(err).toEqual([]);
    expect(code).toBe(EXIT_OK);
    expect((JSON.parse(out) as { summary: object }).summary).toMatchObject({ killed: 1, unchanged: 1 });
  });

  it('proves every rule from a base another release wrote, and says why in one line', async () => {
    const root = await based(ABSENT);
    const base = path.join(root, 'base.json');
    const { promises: fs } = await import('node:fs');
    const json = JSON.parse(await fs.readFile(base, 'utf8')) as Record<string, unknown>;
    await fs.writeFile(base, JSON.stringify({ ...json, toolVersion: '0.0.1' }));
    const { code, out, err } = await cli(root, ['prove', 'docs/rules.md', '--base', 'base.json', '--json']);
    expect(code).toBe(EXIT_OK);
    expect(err).toEqual([expect.stringMatching(/^spec-guard: the base report is from spec-guard 0\.0\.1 and this is .+, so every rule is proved$/)]);
    expect((JSON.parse(out) as { summary: object }).summary).toMatchObject({ killed: 1, unchanged: 0 });
  });

  it('proves every rule from a base read with another grammar, and says why', async () => {
    const root = await based(ABSENT);
    const { code, err } = await cli(root, ['prove', 'docs/rules.md', '--base', 'base.json', '--strict-grammar']);
    expect(code).toBe(EXIT_OK);
    expect(err).toEqual(['spec-guard: the base report read the directives with the lenient grammar and this proof reads them with the strict grammar, so every rule is proved']);
  });

  it('exits 2 for a base it cannot read, naming it', async () => {
    const root = await repo({ 'docs/rules.md': `# Rules\n\n${ABSENT}\n`, ...TREE, 'bad.json': '{"tool":"spec-guard","command":"check"}' });
    const refused = await cli(root, ['prove', 'docs/rules.md', '--base', 'bad.json']);
    expect(refused.code).toBe(EXIT_ERROR);
    expect(refused.err).toEqual([expect.stringMatching(/^spec-guard: the base report bad\.json lists no directives/)]);
    const missing = await cli(root, ['prove', 'docs/rules.md', '--base', 'gone.json']);
    expect(missing.code).toBe(EXIT_ERROR);
    expect(missing.err).toEqual([expect.stringMatching(/^spec-guard: the base report .*gone\.json cannot be read: /)]);
  });

  it('is refused for any command but prove, with no file, and twice with two files', async () => {
    const root = await based(ABSENT);
    expect(await cli(root, ['docs/rules.md', '--base', 'base.json'])).toMatchObject({ code: EXIT_ERROR, err: [expect.stringContaining('Option --base applies only to spec-guard prove.')] });
    expect(await cli(root, ['prove', '--base', ''])).toMatchObject({ code: EXIT_ERROR, err: [expect.stringContaining('Option --base expects a run report written by --json, got "".')] });
    expect(await cli(root, ['prove', '--base', ' '])).toMatchObject({ code: EXIT_ERROR, err: [expect.stringContaining('Option --base expects a run report written by --json, got " ".')] });
    expect(() => parseArgs(['prove', '--base', 'base.json', '--base', 'other.json'], root)).toThrow(UsageError);
    expect(() => parseArgs(['prove', '--base', 'base.json', '--base', 'other.json'], root)).toThrow(/--base "base\.json".*--base "other\.json"/);
    // The same file twice asks for one thing.
    expect(parseArgs(['prove', '--base', 'base.json', '--base', './base.json'], root).base).toBe(path.join(root, 'base.json'));
  });

  it('fails the proof still when a rule changed since the base survives', async () => {
    const root = await based(`${ABSENT}\n<!-- @assert-absence target="src" symbol="Legacy" glob="*.js" allow-empty="true" -->`);
    expect((await cli(root, ['prove', 'docs/rules.md', '--base', 'base.json'])).code).toBe(EXIT_FAILED);
  });
});
