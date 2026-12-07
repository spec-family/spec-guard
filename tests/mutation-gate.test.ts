/**
 * What the mutation gate reads, and when it runs: the Stryker configuration
 * held to the family's rules, and the workflows to spec-core's (spec-core's
 * ADR-0010; ADR-0003, amended 2026-12-06).
 *
 * No run says what it was never handed or never started for, so the
 * arrangement is held here. Every pull request runs the mutants of the lines
 * it changes, every mutant runs weekly and before a release, and the
 * workflow those runs call is the one the vendored scripts came with. The
 * comments that leave a mutant out or explain it are held to the family's
 * form here too, so that `npm test` says so before the plan does.
 *
 * This file reads the disk, and in a mutation run's sandbox the files it
 * would read are Stryker's copies: it is not in the mutation suite.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { configProblems, directiveProblems, mutatedFiles, readBaseline } from '../scripts/vendor/spec-core/mutation/lib.mjs';
import vitestMutation from '../vitest.mutation.config.js';
import { PROJECT_ROOT } from './helpers.js';

const read = (file: string): string => readFileSync(path.join(PROJECT_ROOT, file), 'utf8').replace(/\r\n/g, '\n');

// The Stryker configuration, by a URL: the compiler is handed no JavaScript,
// and would find no types for the file by its name.
const { default: stryker } = (await import(pathToFileURL(path.join(PROJECT_ROOT, 'stryker.config.mjs')).href)) as {
  default: Record<string, unknown> & { mutate: string[]; disableTypeChecks: string; vitest: unknown; thresholds: Record<string, unknown> };
};

/**
 * A workflow read as it is written here: blocks by indentation, two spaces a
 * level. No YAML parser is a dependency of this package, and none is needed
 * for files this repository writes itself. A test compares a whole block, so
 * a line this reading cannot follow fails that test and does not pass unread.
 */
const written = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replace(/(?:^|\s)#.*$/, '').trimEnd())
    .filter((line) => line !== '');

/** The lines under a key that stands at the margin of `lines`, with their two spaces taken off. */
function under(lines: readonly string[], key: string): string[] {
  const from = lines.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  if (from === -1) return [];
  const block: string[] = [];
  for (const line of lines.slice(from + 1)) {
    if (!line.startsWith(' ')) break;
    block.push(line.slice(2));
  }
  return block;
}

/** Stryker's reading of `mutate`: patterns in order, a `!` pattern taking back what an earlier one matched. */
const holds = (patterns: readonly string[], file: string): boolean =>
  patterns.reduce((hit, pattern) => (pattern.startsWith('!') ? hit && !path.posix.matchesGlob(file, pattern.slice(1)) : hit || path.posix.matchesGlob(file, pattern)), false);

/** spec-core's workflow, pinned by the commit the vendored scripts were copied from. */
const VENDORED = (JSON.parse(read('scripts/vendor/spec-core/VENDOR.json')) as { commit: string }).commit;
const CALL = `uses: spec-family/spec-core/.github/workflows/mutation.yml@${VENDORED}`;

describe('what the gate mutates', () => {
  it('is every source but the types, the module of re-exports and the copy of spec-core, a source added later included', () => {
    // The copy of spec-core is measured by spec-core, never here (ADR-0015).
    expect(stryker.mutate).toEqual(['src/**/*.ts', '!src/types.ts', '!src/index.ts', '!src/vendor/**']);
    for (const file of ['src/cli.ts', 'src/glob.ts', 'src/later.ts', 'src/later/part.ts']) expect(holds(stryker.mutate, file), file).toBe(true);
    for (const file of ['src/types.ts', 'src/index.ts', 'src/vendor/spec-core/pattern/glob.ts']) expect(holds(stryker.mutate, file), file).toBe(false);
  });

  it('leaves the copy of spec-core untouched, which would otherwise fail its hash in every run', () => {
    // `disableTypeChecks` prepends a line to every file it matches: a vendored
    // file rewritten that way fails its hash in tests/vendor.test.ts, and that
    // one test would then kill every mutant of the run.
    for (const file of ['src/vendor/spec-core/pattern/glob.ts', 'src/vendor/spec-core/markdown/scan.ts']) expect(path.posix.matchesGlob(file, stryker.disableTypeChecks), file).toBe(false);
    expect(path.posix.matchesGlob('src/glob.ts', stryker.disableTypeChecks)).toBe(true);
  });

  it('starts every run from every test, whichever files its ranges hold', () => {
    // With vitest's `related` on, the tests a run starts from would depend on
    // the files it mutates, and a test that reaches a file other than through
    // an import would drop out of one run and not out of another.
    expect(stryker.vitest).toEqual({ configFile: 'vitest.mutation.config.ts', related: false });
  });

  it("holds nothing the family's plan refuses: no exclusion of a mutator, no ignorer, no incremental file and no break", () => {
    // The plan refuses these too, on the pull request that adds one; here
    // `npm test` says so before a push.
    expect(configProblems(stryker)).toEqual([]);
    expect(stryker.thresholds['break']).toBeNull();
    expect(configProblems({ ...stryker, thresholds: { break: 97 } })).toHaveLength(1);
    expect(stryker).not.toHaveProperty('concurrency');
  });

  it("explains or leaves out a mutant only in the family's form, one mutator to a comment, each comment alone above its line and naming a mutant", async () => {
    // Read with Stryker's own parser and its directive expression, as the
    // plan reads them: a disable of several mutators, of `all`, with no
    // reason, stacked, after code or in a block comment fails here, as does a
    // `mutation-equivalent` comment that does not read as one.
    const files = await mutatedFiles(PROJECT_ROOT, stryker.mutate);
    expect(files).toContain('src/runner.ts');
    expect(await directiveProblems(PROJECT_ROOT, files)).toEqual([]);
  }, 60_000);

  it('keeps this file out of the mutation suite, where it would read the files as Stryker wrote them', () => {
    expect(vitestMutation.test?.exclude).toContain('tests/mutation-gate.test.ts');
  });
});

describe('when the gate runs', () => {
  const ci = under(written(read('.github/workflows/ci.yml')), 'jobs');
  const lines = written(read('.github/workflows/mutation.yml'));
  const weekly = under(lines, 'jobs');
  const release = under(written(read('.github/workflows/release.yml')), 'jobs');

  it("is every pull request, on the lines it changes from its merge base, through spec-core's workflow at the vendored scripts' commit", () => {
    expect(VENDORED).toMatch(/^[0-9a-f]{40}$/);
    expect(under(ci, 'mutation')).toEqual([
      "if: github.event_name == 'pull_request'",
      CALL,
      'with:',
      '  scope: diff',
      '  base: origin/${{ github.base_ref }}',
      '  gate: true',
    ]);
    // Required through the one check the ruleset names; on a push to main the
    // job is skipped, which that check passes.
    expect(under(ci, 'all-green')).toContain('needs: [test, scan, coverage, mutation]');
  });

  it('is every mutant weekly, Monday 05:00 UTC, and before a release, set beside the record of those known, and on no push', () => {
    expect(under(lines, 'on')).toEqual(['schedule:', "  - cron: '0 5 * * 1'", 'workflow_dispatch:', 'workflow_call:']);
    expect(under(weekly, 'full')).toEqual([CALL, 'with:', '  scope: full', '  baseline: mutation-baseline.json', '  gate-baseline: true']);
    // The record parses as the report reads it.
    expect(readBaseline(JSON.parse(read('mutation-baseline.json')))).toBeInstanceOf(Map);
    // The release packs nothing the run has not passed, and runs none of a
    // commit main does not have.
    expect(under(release, 'sweep')).toEqual(['needs: check', 'uses: ./.github/workflows/mutation.yml', 'permissions:', '  contents: read']);
    expect(under(release, 'verify')).toContain('needs: [check, ci, sweep]');
    expect(under(release, 'publish')).toContain('needs: verify');
    expect(under(release, 'github-release')).toContain('needs: [verify, publish]');
  });

  it('calls spec-core at the one commit everywhere, which Dependabot leaves to a re-vendor', () => {
    const calls = ['ci.yml', 'mutation.yml', 'release.yml'].flatMap((name) =>
      written(read(`.github/workflows/${name}`)).flatMap((line) => (/spec-family\/spec-core/.test(line) ? [`${name}: ${line.trim()}`] : [])),
    );
    expect(calls).toEqual([`ci.yml: ${CALL}`, `mutation.yml: ${CALL}`]);
    const actions = under(written(read('.github/dependabot.yml')), 'updates').join('\n');
    expect(actions).toContain("- dependency-name: 'spec-family/spec-core*'");
  });

  it('has no other run of Stryker: no script or workflow starts one but through the vendored configuration', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    expect(Object.entries(scripts).filter(([, script]) => /\bstryker\b/.test(script))).toEqual([['test:mutation', 'stryker run']]);
    for (const name of ['ci.yml', 'mutation.yml', 'release.yml', 'measure-lexer.yml', 'measure-engines.yml', 'mcp-registry.yml']) expect(read(`.github/workflows/${name}`), name).not.toMatch(/stryker run/);
  });
});
