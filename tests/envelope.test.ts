/**
 * The family's envelope, added during the format freeze (spec-core's
 * ADR-0005, amended 2026-11-12; round 29's decision D8).
 *
 * Every JSON document starts with `tool`, `toolVersion`, `command` and
 * `schemaVersion`; a failed assertion and a directive that could not be read
 * carry `rule`, `severity` and `hint`; `-v` says that it becomes `--version`;
 * `pretty` is `human`. Round 30 removed `formatVersion` and `errors`, added
 * `findings` and moved `schemaVersion` to 2.
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { main, parseArgs, version, V_NOT_ALONE, type CliIO } from '../src/cli.js';
import { formatJson } from '../src/reporter.js';
import { runSpecGuard } from '../src/runner.js';
import { DEMO_REPO, memoryIo } from './helpers.js';

const ROOT = path.resolve('/virtual/envelope');

describe('a run in JSON', () => {
  async function document() {
    const report = await runSpecGuard({
      patterns: ['docs/adr.md'],
      root: ROOT,
      io: memoryIo(ROOT, {
        'docs/adr.md': '# ADR\n\n<!-- @assert-absence symbol="Legacy" target="src" -->\n<!-- @assert-absence symbol="Gone" target="src" -->\n<!-- @assert-count expct="1" -->\n',
        'src/a.ts': 'new Legacy();\n',
      }),
      engine: 'javascript',
    });
    return JSON.parse(formatJson(report, { version: '1.2.3' })) as {
      results: Array<Record<string, unknown>>;
      findings: Array<Record<string, unknown>>;
    } & Record<string, unknown>;
  }

  it('starts with the envelope at schemaVersion 2, with no formatVersion and no errors', async () => {
    const json = await document();

    expect(json).toMatchObject({ tool: 'spec-guard', toolVersion: '1.2.3', command: 'check', schemaVersion: 2 });
    expect(json).not.toHaveProperty('formatVersion');
    expect(json).not.toHaveProperty('errors');
  });

  it('lists one finding for each defect, in the family\'s shape: a failed assertion, then a directive that could not be read', async () => {
    const { findings } = await document();

    expect(findings).toEqual([
      {
        rule: 'assert-absence',
        severity: 'error',
        message: '"Legacy" must not appear in src: expected no matches, found 1',
        hint: 'fix the code, or the rule if the decision it records has changed',
        file: 'docs/adr.md',
        line: 3,
        column: 1,
      },
      {
        rule: 'invalid-directive',
        severity: 'error',
        message: expect.stringContaining('expct'),
        hint: 'fix the directive: nothing it states is checked until it can be read',
        file: 'docs/adr.md',
        line: 5,
        column: 1,
        raw: '<!-- @assert-count expct="1" -->',
      },
    ]);
  });

  it('gives a failed assertion its rule, severity and hint, and a passed one none of them', async () => {
    const [failed, passed] = (await document()).results;

    expect(failed).toMatchObject({ ok: false, kind: 'assert-absence', rule: 'assert-absence', severity: 'error', hint: 'fix the code, or the rule if the decision it records has changed' });
    expect(passed).toMatchObject({ ok: true });
    expect(passed).not.toHaveProperty('rule');
    expect(passed).not.toHaveProperty('severity');
    expect(passed).not.toHaveProperty('hint');
  });

  it('counts the findings by severity in the summary, beside the assertions it counts', async () => {
    const { summary } = await document();

    expect(summary).toEqual({ specs: 1, total: 2, passed: 1, failed: 1, skipped: 0, inactive: 0, errors: 2, warnings: 0, notes: 0 });
  });

  it('gives a directive that could not be read the rule its annotation has', async () => {
    const error = (await document()).findings[1];

    expect(error).toMatchObject({ rule: 'invalid-directive', severity: 'error', hint: 'fix the directive: nothing it states is checked until it can be read' });
  });
});

describe('the command line', () => {
  async function cli(argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIO = { stdout: (text) => out.push(text), stderr: (text) => err.push(text), env: {}, cwd: DEMO_REPO, isTTY: false };
    return { code: await main(argv, io), out, err };
  }

  it('writes the release it is in every JSON document', async () => {
    const { out } = await cli(['docs/adr/0001-passing.md', '--json', '--engine', 'js']);

    expect(JSON.parse(out.join('\n'))).toMatchObject({ tool: 'spec-guard', toolVersion: version(), command: 'check' });
  });

  it('writes it from every command, and where no spec matched', async () => {
    const asked: Array<[string, string[]]> = [
      ['check', ['nothing/*.md', '--json']],
      ['query', ['query', 'src/core', '--spec', 'docs/adr/*.md', '--json']],
      ['query', ['query', 'src/core', '--spec', 'nothing/*.md', '--json']],
      ['query', ['query', 'src/core', '--spec', 'docs/adr/*.md', '--spec', 'nothing/*.md', '--json']],
      ['prove', ['prove', 'docs/adr/0001-passing.md', '--json']],
      ['impact', ['impact', 'src/core', '--spec', 'docs/adr/*.md', '--json']],
      ['cites', ['cites', '--json']],
      ['claims', ['claims', '--root', path.join(DEMO_REPO, '..', 'claims-corpus'), '--json']],
    ];
    for (const [command, argv] of asked) {
      const { out, err } = await cli(argv);
      expect(out.length, `${argv.join(' ')}: ${err.join('\n')}`).toBeGreaterThan(0);
      expect(JSON.parse(out.join('\n')), argv.join(' ')).toMatchObject({ tool: 'spec-guard', toolVersion: version(), command });
    }
  });

  it('prints the version for -v alone, as --version does', async () => {
    const short = await cli(['-v']);
    const long = await cli(['--version']);

    expect(short).toEqual(long);
    expect(short).toMatchObject({ code: 0, out: [version()], err: [] });
  });

  // A script that wrote -v for --verbose must not pass on a printed version:
  // a run that would have checked something refuses, exit 2, naming --verbose.
  it.each([
    [['docs/adr/0001-passing.md', '-v']],
    [['-v', 'docs/adr/0001-passing.md']],
    [['check', '-v']],
    [['-v', '--engine', 'js']],
    [['query', 'src', '-v']],
    [['-v', '-v']],
  ])('refuses -v beside anything else, exit 2, naming --verbose: %j', async (argv) => {
    const { code, out, err } = await cli(argv);

    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err).toEqual([`spec-guard: ${V_NOT_ALONE}`]);
    expect(V_NOT_ALONE).toContain('--verbose');
  });

  it('reads pretty as human', () => {
    expect(parseArgs(['--format', 'pretty'], DEMO_REPO)).toMatchObject({ format: 'human', json: false });
    expect(parseArgs(['--format', 'PRETTY'], DEMO_REPO).format).toBe('human');
    expect(parseArgs(['query', 'src', '--format', 'pretty'], DEMO_REPO).format).toBe('human');
  });
});
