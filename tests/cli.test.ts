import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EXIT_ERROR, EXIT_FAILED, EXIT_OK, HELP, main, parseArgs, UsageError, version, type CliIO } from '../src/cli.js';
import { DEMO_REPO, makeTempRepo, PROJECT_ROOT, removeTempRepo } from './helpers.js';

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(removeTempRepo));
});

function createIO(overrides: Partial<CliIO> = {}): { io: CliIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    env: {},
    cwd: DEMO_REPO,
    isTTY: false,
    ...overrides,
  };
  return { io, out, err };
}

describe('parseArgs', () => {
  it('defaults to docs/**/*.md with sensible options', () => {
    const options = parseArgs([], DEMO_REPO);
    expect(options).toMatchObject({
      patterns: ['docs/**/*.md'],
      root: DEMO_REPO,
      verbose: false,
      failFast: false,
      json: false,
      engine: 'auto',
      strictTargets: false,
      // A target that does not exist fails the run; tolerating one is opt-in.
      allowMissingTargets: false,
      includeSpecs: false,
      allowEmpty: false,
      maxSnippets: 5,
      concurrency: 8,
    });
  });

  it('collects positional patterns', () => {
    expect(parseArgs(['docs/*.md', 'specs/*.md'], DEMO_REPO).patterns).toEqual(['docs/*.md', 'specs/*.md']);
  });

  it('parses every boolean flag', () => {
    const options = parseArgs(
      [
        '--verbose',
        '--fail-fast',
        '--json',
        '--strict',
        '--allow-missing-targets',
        '--include-specs',
        '--allow-empty',
      ],
      DEMO_REPO,
    );
    expect(options).toMatchObject({
      verbose: true,
      failFast: true,
      json: true,
      strictTargets: true,
      allowMissingTargets: true,
      includeSpecs: true,
      allowEmpty: true,
    });
  });

  it('supports short flags', () => {
    expect(parseArgs(['--verbose', '-r', 'sub'], DEMO_REPO)).toMatchObject({
      verbose: true,
      root: path.resolve(DEMO_REPO, 'sub'),
    });
    expect(parseArgs(['-h'], DEMO_REPO).help).toBe(true);
    expect(parseArgs(['-v'], DEMO_REPO).version).toBe(true);
  });

  it('accepts --flag=value as well as --flag value', () => {
    expect(parseArgs(['--root=sub'], DEMO_REPO).root).toBe(path.resolve(DEMO_REPO, 'sub'));
    expect(parseArgs(['--max-snippets=2'], DEMO_REPO).maxSnippets).toBe(2);
    expect(parseArgs(['--max-snippets', '3'], DEMO_REPO).maxSnippets).toBe(3);
  });

  it.each([
    ['auto', 'auto'],
    ['rg', 'ripgrep'],
    ['ripgrep', 'ripgrep'],
    ['js', 'javascript'],
    ['javascript', 'javascript'],
    ['node', 'javascript'],
    ['RG', 'ripgrep'],
  ])('maps engine %s to %s', (input, expected) => {
    expect(parseArgs(['--engine', input], DEMO_REPO).engine).toBe(expected);
  });

  it('handles colour flags', () => {
    expect(parseArgs(['--color'], DEMO_REPO).color).toBe(true);
    expect(parseArgs(['--no-color'], DEMO_REPO).color).toBe(false);
    expect(parseArgs([], DEMO_REPO).color).toBeUndefined();
  });

  it('reads --ascii and --no-ascii as how the marks are drawn, and neither as leaving it to the environment', () => {
    expect(parseArgs(['--ascii'], DEMO_REPO).ascii).toBe(true);
    expect(parseArgs(['--no-ascii'], DEMO_REPO).ascii).toBe(false);
    expect(parseArgs([], DEMO_REPO).ascii).toBeUndefined();
    // Neither is something a configuration sets, so neither is the command line overriding one.
    expect([...parseArgs(['--ascii'], DEMO_REPO).fromCommandLine, ...parseArgs(['--no-ascii'], DEMO_REPO).fromCommandLine]).toEqual([]);
  });

  it('refuses --ascii beside --no-ascii, in either order, as it refuses every option beside its own opposite', () => {
    const both = new UsageError('Option --ascii is given beside --no-ascii, and one of the two would go unread. Give one of the two.');
    for (const command of [[], ['prove'], ['cites']]) {
      expect(() => parseArgs([...command, '--ascii', '--no-ascii'], DEMO_REPO), command.join()).toThrow(both);
      expect(() => parseArgs([...command, '--no-ascii', '--ascii'], DEMO_REPO), command.join()).toThrow(both);
      expect(() => parseArgs([...command, '--no-ascii', '--strict', '--ascii'], DEMO_REPO), command.join()).toThrow(both);
    }
    expect(() => parseArgs(['--watch', '--ascii', '--no-ascii'], DEMO_REPO)).toThrow(both);
    // Must-not-refuse: either alone, twice over, and beside one of the colour pair.
    expect(parseArgs(['--ascii', '--ascii'], DEMO_REPO).ascii).toBe(true);
    expect(parseArgs(['--no-ascii', '--no-ascii'], DEMO_REPO).ascii).toBe(false);
    expect(parseArgs(['--ascii', '--no-color'], DEMO_REPO)).toMatchObject({ ascii: true, color: false });
    // The colour pair is refused as this one is, where the last of the two
    // won and nothing was said of the other (tests/opposites.test.ts).
    const colour = new UsageError('Option --color is given beside --no-color, and one of the two would go unread. Give one of the two.');
    expect(() => parseArgs(['--color', '--no-color'], DEMO_REPO)).toThrow(colour);
    expect(() => parseArgs(['--no-color', '--color'], DEMO_REPO)).toThrow(colour);
  });

  it('takes neither with a value, as any option that is on when it is given', () => {
    for (const option of ['--ascii', '--no-ascii']) {
      expect(() => parseArgs([`${option}=false`], DEMO_REPO), option).toThrow(
        new UsageError(
          `Option ${option} takes no value, got "false". Give it alone or leave it out; an option a configuration can set has an opposite that turns it off, as --no-strict is to --strict.`,
        ),
      );
    }
  });

  it('takes both for a run, a watch session, prove and cites, which draw marks', () => {
    for (const command of [[], ['--watch'], ['prove'], ['cites']]) {
      expect(parseArgs([...command, '--ascii'], DEMO_REPO).ascii, command.join()).toBe(true);
      expect(parseArgs([...command, '--no-ascii'], DEMO_REPO).ascii, command.join()).toBe(false);
    }
  });

  it('takes --ascii for a query and impact, which draw no mark, and refuses --no-ascii there, as --no-color and --color', () => {
    for (const command of ['query', 'impact']) {
      // True of what the command writes already, and what a script passes to every command.
      expect(parseArgs([command, 'src', '--ascii'], DEMO_REPO)).toMatchObject({ command, ascii: true });
      expect(parseArgs([command, 'src', '--no-color'], DEMO_REPO)).toMatchObject({ command, color: false });
      // A promise of marks the command never draws.
      expect(() => parseArgs([command, 'src', '--no-ascii'], DEMO_REPO)).toThrow(new UsageError(`Option --no-ascii does not apply to spec-guard ${command}.`));
      expect(() => parseArgs([command, 'src', '--color'], DEMO_REPO)).toThrow(new UsageError(`Option --color does not apply to spec-guard ${command}.`));
      // Refused for what it is before it is refused for its company.
      expect(() => parseArgs([command, 'src', '--ascii', '--no-ascii'], DEMO_REPO)).toThrow(new UsageError(`Option --no-ascii does not apply to spec-guard ${command}.`));
    }
  });

  it('takes neither for the server, as it takes neither of the colour pair', () => {
    for (const option of ['--ascii', '--no-ascii', '--color', '--no-color']) {
      expect(() => parseArgs(['mcp', option], DEMO_REPO), option).toThrow(new UsageError(`Option ${option} does not apply to spec-guard mcp.`));
    }
  });

  it('treats everything after -- as a pattern', () => {
    expect(parseArgs(['--', '--weird-name.md'], DEMO_REPO).patterns).toEqual(['--weird-name.md']);
  });

  it('treats a lone dash as a pattern', () => {
    expect(parseArgs(['-'], DEMO_REPO).patterns).toEqual(['-']);
  });

  it('refuses a concurrency of 0 as the configuration refuses it, and takes 1', () => {
    // It was made 1, which is a run nobody asked for; the configuration's key
    // has always been "an integer, 1 or more".
    const refusal = new UsageError('Option --concurrency expects 1 or more: a concurrency of 0 would run no search.');
    expect(() => parseArgs(['--concurrency', '0'], DEMO_REPO)).toThrow(refusal);
    expect(() => parseArgs(['--concurrency=00'], DEMO_REPO)).toThrow(refusal);
    expect(parseArgs(['--concurrency', '1'], DEMO_REPO).concurrency).toBe(1);
  });

  it.each([
    [['--nope'], 'Unknown option "--nope"'],
    [['--engine', 'grep'], 'Unknown engine "grep"'],
    [['--root'], 'Option --root requires a value'],
    [['--root', '--verbose'], 'Option --root requires a value'],
    [['--max-snippets', 'lots'], 'expects a non-negative integer'],
  ])('rejects %o', (argv, message) => {
    expect(() => parseArgs(argv, DEMO_REPO)).toThrow(UsageError);
    expect(() => parseArgs(argv, DEMO_REPO)).toThrow(message);
  });
});

describe('main', () => {
  it('prints help and exits 0', async () => {
    const { io, out } = createIO();
    expect(await main(['--help'], io)).toBe(EXIT_OK);
    expect(out.join('\n')).toBe(HELP);
  });

  it('prints the version and exits 0', async () => {
    const { io, out } = createIO();
    expect(await main(['--version'], io)).toBe(EXIT_OK);
    expect(out.join('')).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('exits 0 when every assertion holds', async () => {
    const { io, out } = createIO();
    const code = await main(['docs/adr/0001-passing.md', '--engine', 'js'], io);

    expect(code).toBe(EXIT_OK);
    expect(out.join('\n')).toContain('8 passed');
  });

  it('carries --no-default-skips through to the run', async () => {
    // The flag is only worth having if it reaches the engine, so this asserts
    // the effect rather than the parsed option: node_modules is invisible by
    // default and searchable on request.
    const root = await makeTempRepo({
      'node_modules/pkg/index.js': "const x = 'VendoredSymbol';\n",
      // Without this the tree holds nothing but a skipped directory and the
      // spec file itself, so the default-skips run would inspect no files at
      // all - and pass for that reason rather than the one under test. The
      // empty-scope check turned that into a failure, which is how this file
      // came to be here.
      'src/app.js': "export const ordinary = 1;\n",
      'docs/a.md': '<!-- @assert-absence target="." symbol="VendoredSymbol" -->\n',
    });
    temporary.push(root);

    const clean = createIO();
    expect(await main(['docs/a.md', '--root', root, '--engine', 'js'], clean.io)).toBe(EXIT_OK);

    const thorough = createIO();
    const code = await main(['docs/a.md', '--root', root, '--engine', 'js', '--no-default-skips'], thorough.io);

    expect(code).toBe(EXIT_FAILED);
    expect(thorough.out.join('\n')).toContain('node_modules/pkg/index.js');
  });

  it('exits 1 when an assertion fails', async () => {
    const { io, out } = createIO();
    const code = await main(['docs/adr/0002-failing.md', '--engine', 'js'], io);

    expect(code).toBe(EXIT_FAILED);
    expect(out.join('\n')).toContain('expected no matches, found 2');
  });

  it('exits 1 when a directive is invalid', async () => {
    const { io } = createIO();
    expect(await main(['docs/adr/0003-invalid.md', '--engine', 'js'], io)).toBe(EXIT_FAILED);
  });

  it('honours --root from another working directory', async () => {
    const { io, out } = createIO({ cwd: PROJECT_ROOT });
    const code = await main(
      ['docs/adr/0001-passing.md', '--root', path.relative(PROJECT_ROOT, DEMO_REPO), '--engine', 'js'],
      io,
    );

    expect(code).toBe(EXIT_OK);
    expect(out.join('\n')).toContain('8 passed');
  });

  it('emits JSON with --json', async () => {
    const { io, out } = createIO();
    const code = await main(['docs/adr/0002-failing.md', '--engine', 'js', '--json'], io);

    expect(code).toBe(EXIT_FAILED);
    const parsed = JSON.parse(out.join('\n'));
    expect(parsed.summary.failed).toBe(4);
  });

  it('stops early with --fail-fast', async () => {
    const { io, out } = createIO();
    await main(['docs/adr/0002-failing.md', '--engine', 'js', '--fail-fast', '--json'], io);
    expect(JSON.parse(out.join('\n')).summary).toMatchObject({ total: 1, skipped: 3 });
  });

  it('prints passing assertions with --verbose', async () => {
    const { io, out } = createIO();
    await main(['docs/adr/0001-passing.md', '--engine', 'js', '--verbose'], io);
    expect(out.join('\n')).toContain('@assert-present config/production.json');
  });

  it('errors when no spec file matches', async () => {
    const { io, err } = createIO();
    const code = await main(['docs/**/*.rst', '--engine', 'js'], io);

    expect(code).toBe(EXIT_ERROR);
    expect(err.join('\n')).toContain('no spec files matched "docs/**/*.rst"');
  });

  it('tolerates an empty match with --allow-empty', async () => {
    const { io } = createIO();
    expect(await main(['docs/**/*.rst', '--engine', 'js', '--allow-empty'], io)).toBe(EXIT_OK);
  });

  it('still emits JSON when no spec file matches', async () => {
    const { io, out } = createIO();
    const code = await main(['docs/**/*.rst', '--engine', 'js', '--json'], io);

    expect(code).toBe(EXIT_ERROR);
    expect(JSON.parse(out.join('\n')).summary.specs).toBe(0);
  });

  it('exits 2 on a bad flag with the one line that names it, and not the help after it', async () => {
    const { io, out, err } = createIO();
    const code = await main(['--nope'], io);

    expect(code).toBe(EXIT_ERROR);
    // The whole help used to follow, a hundred lines, with the reason above them all.
    expect(err).toEqual(['spec-guard: Unknown option "--nope". Run spec-guard --help.']);
    expect(out).toEqual([]);
  });

  it('exits 2 when the requested engine is unavailable, in one line that names the variable that was set', async () => {
    const previous = process.env.SPEC_GUARD_RG;
    const missing = path.join(DEMO_REPO, 'definitely-not-ripgrep');
    process.env.SPEC_GUARD_RG = missing;
    const { resetRipgrepProbe } = await import('../src/engine.js');
    resetRipgrepProbe();

    try {
      const { io, out, err } = createIO();
      const code = await main(['docs/adr/0001-passing.md', '--engine', 'rg', '--json'], io);

      expect(code).toBe(EXIT_ERROR);
      expect(err).toEqual([
        `spec-guard: SPEC_GUARD_RG is "${missing}", which did not answer --version as ripgrep does, and the rg engine was asked for. Set it to the path of an rg that runs, or unset it to use the rg on PATH.`,
      ]);
      expect(out).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.SPEC_GUARD_RG;
      else process.env.SPEC_GUARD_RG = previous;
      resetRipgrepProbe();
    }
  });

  it('colours output when the stream is a TTY', async () => {
    const { io, out } = createIO({ isTTY: true });
    await main(['docs/adr/0002-failing.md', '--engine', 'js'], io);
    expect(out.join('\n')).toContain(String.fromCharCode(27));
  });

  it('honours NO_COLOR from the environment', async () => {
    const { io, out } = createIO({ isTTY: true, env: { NO_COLOR: '1' } });
    await main(['docs/adr/0002-failing.md', '--engine', 'js'], io);
    expect(out.join('\n')).not.toContain(String.fromCharCode(27));
  });

  it('respects --max-snippets', async () => {
    const { io, out } = createIO();
    await main(['docs/adr/0002-failing.md', '--engine', 'js', '--max-snippets', '1'], io);
    expect(out.join('\n')).toContain('1 more match not shown');
  });
});

describe('default IO', () => {
  // --version resolves before any path work, so this needs no cwd juggling:
  // process.chdir is unsupported in worker threads and racy under parallelism.
  it('writes to the real stdout when no IO is injected', async () => {
    const written: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);

    process.stdout.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;

    try {
      expect(await main(['--version'])).toBe(EXIT_OK);
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(written.join('')).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('writes usage errors to the real stderr', async () => {
    const written: string[] = [];
    const originalWrite = process.stderr.write.bind(process.stderr);

    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;

    try {
      expect(await main(['--definitely-not-a-flag'])).toBe(EXIT_ERROR);
    } finally {
      process.stderr.write = originalWrite;
    }

    expect(written.join('')).toContain('Unknown option');
  });
});

describe('--print-baseline', () => {
  it('is parsed', () => {
    expect(parseArgs([], DEMO_REPO).printBaseline).toBe(false);
    expect(parseArgs(['--print-baseline'], DEMO_REPO).printBaseline).toBe(true);
  });

  it('prints the entries instead of the report, and still exits 1', async () => {
    const root = await makeTempRepo({
      'docs/a.md': '<!-- @assert-absence target="src" symbol="LegacyGateway" -->\n',
      'src/a.ts': 'const a = LegacyGateway;\nconst b = LegacyGateway;\n',
      'src/b.ts': 'const c = LegacyGateway;\n',
    });
    temporary.push(root);

    const { io, out } = createIO();
    const code = await main(['docs/a.md', '--root', root, '--engine', 'js', '--print-baseline'], io);

    expect(code).toBe(EXIT_FAILED);
    const printed = out.join('\n');
    expect(printed).toContain('baseline="src/a.ts:2');
    expect(printed).toContain('src/b.ts"');
    // The ordinary failure block is replaced, not appended to.
    expect(printed).not.toContain('expected no matches');
  });

  it('exits 0 and says so when there is nothing to baseline', async () => {
    const root = await makeTempRepo({
      'docs/a.md': '<!-- @assert-absence target="src" symbol="LegacyGateway" -->\n',
      'src/a.ts': 'export const a = 1;\n',
    });
    temporary.push(root);

    const { io, out } = createIO();
    const code = await main(['docs/a.md', '--root', root, '--engine', 'js', '--print-baseline'], io);

    expect(code).toBe(EXIT_OK);
    expect(out.join('\n')).toContain('nothing to baseline');
  });
});

describe('comments in the configuration', () => {
  // A project's own language: a diagnostic named in a /// line and raised nowhere.
  const FILES = {
    'docs/a.md': '# A\n\nStatus: Accepted\n\n<!-- @assert-count target="payments" symbol="E0420" min="1" -->\n',
    'payments/sema.dsl': '/// raises E0420 when a refund is over its capture\nfn refund() {}\n',
    'payments/cite.dsl': '// ADR-0099 says why\n',
    // A family of numbered documents, which cites reads its ids off.
    'docs/adr/0001-one.md': '# ADR-0001: One\n\nStatus: Accepted\n',
  };

  async function project(comments: boolean): Promise<string> {
    const root = await makeTempRepo({
      ...FILES,
      '.spec-guard.json': JSON.stringify({ specs: ['docs/**/*.md'], ...(comments ? { comments: { '.dsl': 'c-like' } } : {}) }),
    });
    temporary.push(root);
    return root;
  }

  it('reaches a run, which then holds that a comment satisfies no min', async () => {
    const { io, out } = createIO();
    expect(await main(['--root', await project(true), '--engine', 'js', '--json'], io)).toBe(EXIT_FAILED);
    expect(JSON.parse(out.join(''))).toMatchObject({ ok: false, config: { file: '.spec-guard.json', applied: ['specs', 'comments'] } });
    const without = createIO();
    expect(await main(['--root', await project(false), '--engine', 'js'], without.io)).toBe(EXIT_OK);
  });

  it('reaches prove, where the same rule is one no change can show failing', async () => {
    const named = createIO();
    expect(await main(['prove', '--root', await project(true), '--json'], named.io)).toBe(EXIT_OK);
    expect(JSON.parse(named.out.join('')).summary).toMatchObject({ unprovable: 1 });
    const unnamed = createIO();
    expect(await main(['prove', '--root', await project(false), '--json'], unnamed.io)).toBe(EXIT_OK);
    expect(JSON.parse(unnamed.out.join('')).summary).toMatchObject({ unprovable: 0 });
  });

  it('reaches cites, which reads the citations in such a file', async () => {
    const named = createIO();
    await main(['cites', '--root', await project(true), '--json'], named.io);
    expect(JSON.parse(named.out.join('')).summary).toMatchObject({ ghosts: 1, unclassified: 0 });
    const unnamed = createIO();
    await main(['cites', '--root', await project(false), '--json'], unnamed.io);
    expect(JSON.parse(unnamed.out.join('')).summary).toMatchObject({ ghosts: 0, unclassified: 2 });
  });
});

describe('spec-guard claims', () => {
  const CLAIMS = { files: ['spec/*.md'], labels: { Implemented: { evidence: 'test' }, Specified: {} }, testPrefixes: ['fn test_'] };

  async function project(spec: string, claims: unknown = CLAIMS): Promise<string> {
    const root = await makeTempRepo({
      'payments/lib.rs': 'fn test_refund_limit() {}\n',
      'spec/a.md': spec,
      '.spec-guard.json': JSON.stringify(claims === null ? { specs: ['spec/*.md'] } : { claims }),
    });
    temporary.push(root);
    return root;
  }
  const HELD = '- `Implemented`: a refund over the capture is refused.\n  <!-- @assert-count target="payments" symbol="fn test_refund_limit" min="1" -->\n- `Specified`: units.\n';
  const UNHELD = '- `Implemented`: nothing under it.\n';

  it('exits 0 where every claim holds, and 1 for a finding, with the totals of each label', async () => {
    const held = createIO();
    expect(await main(['claims', '--root', await project(HELD)], held.io)).toBe(EXIT_OK);
    expect(held.out.join('\n')).toContain('2 claims: Implemented 1, Specified 1');
    const unheld = createIO();
    expect(await main(['claims', '--root', await project(UNHELD)], unheld.io)).toBe(EXIT_FAILED);
    expect(unheld.out.join('\n')).toContain('spec/a.md:1  `Implemented` needs a test, and no directive under the claim names one (fn test_)  unevidenced-claim');
  });

  it('writes JSON, SARIF and annotations for GitHub and GitLab', async () => {
    const root = await project(UNHELD);
    const json = createIO();
    await main(['claims', '--root', root, '--format', 'json'], json.io);
    expect(JSON.parse(json.out.join(''))).toMatchObject({
      schemaVersion: 2,
      ok: false,
      totals: { Implemented: 1, Specified: 0 },
      claims: [{ file: 'spec/a.md', line: 1, label: 'Implemented', evidence: [] }],
      findings: [{ rule: 'unevidenced-claim', file: 'spec/a.md', line: 1, column: 3 }],
      config: { file: '.spec-guard.json', applied: ['claims'] },
    });
    const sarif = createIO();
    await main(['claims', '--root', root, '--format', 'sarif'], sarif.io);
    const run = JSON.parse(sarif.out.join('')).runs[0];
    expect(run.tool.driver.name).toBe('spec-guard claims');
    expect(run.tool.driver.rules.map((rule: { id: string }) => rule.id)).toEqual(['unevidenced-claim', 'mixed-labels', 'missing-criterion']);
    expect(run.results[0]).toMatchObject({ ruleId: 'unevidenced-claim', level: 'error' });
    const github = createIO();
    await main(['claims', '--root', root, '--format', 'github'], github.io);
    expect(github.out.join('\n')).toMatch(/^::error file=spec\/a\.md,line=1,title=unevidenced-claim::/);
    const gitlab = createIO();
    await main(['claims', '--root', root, '--format', 'gitlab'], gitlab.io);
    expect(JSON.parse(gitlab.out.join(''))[0]).toMatchObject({ check_name: 'unevidenced-claim', severity: 'critical' });
  });

  it('says how many labels stand in prose, and under --verbose where, with the exit code their claims have', async () => {
    const root = await project(`${HELD}\nThe rest is Specified.\n`);
    const plain = createIO();
    expect(await main(['claims', '--root', root, '--ascii'], plain.io)).toBe(EXIT_OK);
    expect(plain.out.join('\n')).toContain('o 1 label of the vocabulary stands in prose and is no claim, which only a list item that opens with one is; --verbose says where');
    const verbose = createIO();
    expect(await main(['claims', '--root', root, '--verbose', '--ascii'], verbose.io)).toBe(EXIT_OK);
    expect(verbose.out.join('\n')).toContain('stands in prose and is no claim, which only a list item that opens with one is:\n    spec/a.md:5:13  Specified');
    const json = createIO();
    await main(['claims', '--root', root, '--format', 'json'], json.io);
    expect(JSON.parse(json.out.join('')).prose).toEqual([{ file: 'spec/a.md', line: 5, column: 13, label: 'Specified' }]);
  });

  it('refuses each option about running rules it does not take, by name', async () => {
    const root = await project(HELD);
    const refused = [
      '--allow-missing-targets', '--no-allow-missing-targets', '--allow-empty-scope', '--no-allow-empty-scope', '--watch', '--fail-fast',
      '--engine=js', '--print-baseline', '--include-specs', '--no-include-specs', '--max-snippets=1', '--concurrency=1', '--allow-empty',
    ];
    for (const option of refused) {
      const { io, err } = createIO();
      expect(await main(['claims', option, '--root', root], io), option).toBe(EXIT_ERROR);
      expect(err.join('\n'), option).toContain(`Option ${option.split('=')[0]} does not apply to spec-guard claims.`);
    }
  });

  it('writes for a person by default and with --format human, in colour and in either glyphs where asked, and SARIF with its version', async () => {
    const root = await project(UNHELD);
    const human = createIO();
    expect(await main(['claims', '--root', root, '--format', 'human', '--no-ascii'], human.io)).toBe(EXIT_FAILED);
    expect(human.out.join('\n')).toContain('✖ spec/a.md:1  ');
    const ascii = createIO();
    await main(['claims', '--root', root, '--ascii'], ascii.io);
    expect(ascii.out.join('\n')).toContain('x spec/a.md:1  ');
    const painted = createIO();
    await main(['claims', '--root', root, '--color'], painted.io);
    expect(painted.out.join('\n')).toContain('\u001b[31m');
    const sarif = createIO();
    await main(['claims', '--root', root, '--format', 'sarif'], sarif.io);
    expect(JSON.parse(sarif.out.join('')).runs[0].tool.driver.version).toBe(version());
    const terminal = createIO({ isTTY: true });
    await main(['claims', '--root', root], terminal.io);
    expect(terminal.out.join('\n')).toContain('\u001b[31m');
    const quiet = createIO();
    expect(await main(['claims', '--root', await project(HELD), '--format', 'github'], quiet.io)).toBe(EXIT_OK);
    expect(quiet.out).toEqual([]);
  });

  it('exits 2 with nothing configured, for an argument, and for a spec named on the line', async () => {
    const none = createIO();
    expect(await main(['claims', '--root', await project(HELD, null)], none.io)).toBe(EXIT_ERROR);
    expect(none.err.join('\n')).toContain('no claims are configured: name the documents and the labels in "claims"');
    const root = await project(HELD);
    const argument = createIO();
    expect(await main(['claims', 'spec/a.md', '--root', root], argument.io)).toBe(EXIT_ERROR);
    expect(argument.err.join('\n')).toContain('spec-guard claims takes no arguments, got "spec/a.md"');
    const spec = createIO();
    expect(await main(['claims', '--spec', 'spec/a.md', '--root', root], spec.io)).toBe(EXIT_ERROR);
  });
});
