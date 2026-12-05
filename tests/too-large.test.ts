/**
 * A file over the size limit, which neither engine's scanner reads whole.
 *
 * Until round 29 it was left out of a directory's search without a word: the
 * JSON said `skipped: []`, and a rule passed `--strict` over a 21 MiB file that
 * held the forbidden symbol. Round 29 named every such file as `too-large`;
 * round 30 fails `--strict` on one, a gap as an unreadable file is, and has
 * ripgrep name every one as the walk does, from two listings of the target
 * rather than only those that held a symbol (ADR-0007, amended 2026-12-05).
 */

import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildRipgrepArgs, javascriptEngine, MAX_FILE_SIZE, resolveEngine, type SearchRequest } from '../src/engine.js';
import { nodeIo } from '../src/io.js';
import { formatJson, formatReport } from '../src/reporter.js';
import { runSpecGuard } from '../src/runner.js';
import { UNCERTAIN_REASONS } from '../src/scope.js';
import { findTestRipgrep, makeTempRepo, memoryIo, removeTempRepo, searchOptions } from './helpers.js';

const ROOT = path.resolve('/virtual/too-large');
const TOKEN = 'ForbiddenToken';
const rgPath = findTestRipgrep();

/** One byte past the limit, spaces, then the symbol at its end when asked. */
function huge(withToken: boolean): Buffer {
  const bytes = Buffer.alloc(MAX_FILE_SIZE + 1, 32);
  if (withToken) bytes.write(TOKEN, MAX_FILE_SIZE + 1 - TOKEN.length - 1);
  return bytes;
}

async function run(directive: string, files: Record<string, string | Buffer>, strict = true) {
  return runSpecGuard({
    patterns: ['docs/adr.md'],
    root: ROOT,
    io: memoryIo(ROOT, { 'docs/adr.md': `# ADR\n\n${directive}\n`, ...files }),
    strictTargets: strict,
    engine: 'javascript',
  });
}

describe('a file over the size limit in a directory scope', () => {
  it('is named in the ledger as too-large, and fails --strict as a gap', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data" -->`, {
      'data/dump.sql': huge(true),
      'data/small.sql': 'select 1;\n',
    });

    expect(report.results[0]!.ok).toBe(false);
    expect(report.results[0]!.message).toBe('expected no matches, found 0; 1 file could not be inspected');
    expect(report.results[0]!.scope.skipped).toEqual([{ path: 'data/dump.sql', reason: 'too-large' }]);
    expect(UNCERTAIN_REASONS.has('too-large')).toBe(true);
  });

  it('is named, and fails nothing, without --strict', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data" -->`, { 'data/dump.sql': huge(true), 'data/small.sql': '' }, false);

    expect(report.results[0]!.ok).toBe(true);
    expect(report.results[0]!.scope.skipped).toEqual([{ path: 'data/dump.sql', reason: 'too-large' }]);
  });

  it('is said in the report a passing run prints, and in JSON', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data" -->`, { 'data/dump.sql': huge(false), 'data/a.sql': '' });

    expect(formatReport(report, { color: false, verbose: false })).toContain('1 file larger than 20 MiB not read: data/dump.sql');
    expect(JSON.parse(formatJson(report)).results[0].skipped).toEqual([{ path: 'data/dump.sql', reason: 'too-large' }]);
  });

  it('is counted and named three at a time, apart from what else was not read', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data" -->`, { 'data/a.sql': '' });
    const result = report.results[0]!;
    const skipped = [
      ...['data/1.sql', 'data/2.sql', 'data/3.sql', 'data/4.sql'].map((file) => ({ path: file, reason: 'too-large' as const })),
      { path: 'data/x.bin', reason: 'binary' as const, matches: 1 },
      { path: 'wt', reason: 'worktree' as const },
    ];
    const lines = formatReport({ ...report, results: [{ ...result, scope: { ...result.scope, skipped } }] }, { color: false, verbose: false }).split('\n');

    expect(lines.filter((line) => line.includes('larger than 20 MiB')).map((line) => line.trim())).toEqual([
      expect.stringMatching(/4 files larger than 20 MiB not read: data\/1\.sql, data\/2\.sql, data\/3\.sql$/),
    ]);
  });

  it('is not named when the rule leaves it out', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data" exclude="data/dump.sql" -->`, {
      'data/dump.sql': huge(true),
      'data/a.sql': '',
    });

    expect(report.results[0]!.scope.skipped).toEqual([]);
  });

  it('is named when it is the target itself', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data/dump.sql" -->`, { 'data/dump.sql': huge(true) });

    expect(report.results[0]!.scope.skipped).toEqual([{ path: 'data/dump.sql', reason: 'too-large' }]);
  });

  it('is named beside an import rule, which did not analyse it, and fails it under --strict', async () => {
    const report = await run('<!-- @assert-import-absence module="src/db" target="src" -->', {
      'src/generated.ts': huge(false),
      'src/a.ts': "import './b';\n",
      'src/b.ts': '',
    });

    expect(report.results[0]!.ok).toBe(false);
    expect(report.results[0]!.message).toBe(
      'expected no matches, found 0; 1 file is larger than 20 MiB, so its imports were not read: leave it out with exclude',
    );
    expect(report.results[0]!.scope.skipped).toEqual([{ path: 'src/generated.ts', reason: 'too-large' }]);
  });

  it('fails no import rule in a language whose imports are not read, and none without --strict', async () => {
    const files = { 'src/data.csv': huge(false), 'src/a.ts': "import './b';\n", 'src/b.ts': '' };
    const [csv] = (await run('<!-- @assert-import-absence module="src/db" target="src" -->', files)).results;
    const [lenient] = (await run('<!-- @assert-import-absence module="src/db" target="src" -->', { ...files, 'src/generated.ts': huge(false) }, false)).results;

    expect(csv!.ok).toBe(true);
    expect(csv!.scope.skipped).toEqual([{ path: 'src/data.csv', reason: 'too-large' }]);
    expect(lenient!.ok).toBe(true);
  });

  it('fails a cycle rule under --strict when it is a file the graph would hold', async () => {
    const report = await run('<!-- @assert-import-cycle target="src" -->', { 'src/generated.ts': huge(false), 'src/a.ts': "import './b';\n", 'src/b.ts': '' });

    expect(report.results[0]!.ok).toBe(false);
    expect(report.results[0]!.message).toMatch(/; 1 file is larger than 20 MiB, so its imports were not read: leave it out with exclude$/);
  });

  it('is counted in the plural when there are two', async () => {
    const report = await run('<!-- @assert-import-absence module="src/db" target="src" -->', {
      'src/generated.ts': huge(false),
      'src/schema.ts': huge(false),
      'src/a.ts': "import './b';\n",
      'src/b.ts': '',
    });

    expect(report.results[0]!.message).toBe(
      'expected no matches, found 0; 2 files are larger than 20 MiB, so their imports were not read: leave them out with exclude',
    );
  });

  it('fails an import rule under --strict in any language whose imports are read, not only those a cycle rule graphs', async () => {
    const report = await run('<!-- @assert-import-absence module="db" target="src" -->', { 'src/generated.py': huge(false), 'src/a.py': 'import os\n' });

    expect(report.results[0]!.ok).toBe(false);
    expect(report.results[0]!.message).toMatch(/; 1 file is larger than 20 MiB, so its imports were not read: leave it out with exclude$/);
  });

  it('counts as large only a file over the limit, not one left out for another reason', async () => {
    const report = await run('<!-- @assert-import-absence module="src/db" target="src" -->', {
      // Another work tree, in a folder whose name a language would read.
      'src/vendored.ts/.git/HEAD': 'ref: refs/heads/main\n',
      'src/vendored.ts/index.ts': '',
      'src/a.ts': "import './b';\n",
      'src/b.ts': '',
    });

    expect(report.results[0]!.scope.skipped).toEqual([{ path: 'src/vendored.ts', reason: 'worktree' }]);
    expect(report.results[0]!.message).not.toContain('larger than 20 MiB');
  });

  it('fails a layer rule under --strict', async () => {
    const report = await run('<!-- @assert-layers order="src/db/**, src/domain/**" target="src" -->', {
      'src/domain/generated.ts': huge(false),
      'src/domain/order.ts': "import '../db/client';\n",
      'src/db/client.ts': '',
    });
    const [lenient] = (await run('<!-- @assert-layers order="src/db/**, src/domain/**" target="src" -->', {
      'src/domain/generated.ts': huge(false),
      'src/domain/order.ts': "import '../db/client';\n",
      'src/db/client.ts': '',
    }, false)).results;

    expect(report.results[0]!.ok).toBe(false);
    expect(report.results[0]!.message).toMatch(/; 1 file is larger than 20 MiB, so its imports were not read: leave it out with exclude$/);
    expect(lenient!.ok).toBe(true);
  });

  it('is not named at the limit itself, which is read', async () => {
    const report = await run(`<!-- @assert-absence symbol="${TOKEN}" target="data" -->`, { 'data/edge.sql': Buffer.alloc(MAX_FILE_SIZE, 32) });

    expect(report.results[0]!.scope.skipped).toEqual([]);
  });
});

describe('ripgrep and a file over the size limit', () => {
  it('is handed no limit, since it searches a file of any size', () => {
    const request: SearchRequest = { root: ROOT, symbol: TOKEN, targets: ['.'], options: searchOptions() };
    expect(buildRipgrepArgs(request).some((argument) => argument.startsWith('--max-filesize'))).toBe(false);
  });

  const temporary: string[] = [];
  afterEach(async () => {
    await Promise.all(temporary.splice(0).map(removeTempRepo));
  });

  it.skipIf(!rgPath)('names every one in scope, as the walk does, the one it found clean too', async () => {
    const root = await makeTempRepo({ 'data/with.sql': huge(true), 'data/without.sql': huge(false), 'data/a.sql': `${TOKEN}\n` });
    temporary.push(root);
    process.env.SPEC_GUARD_RG = rgPath as string;
    const ripgrep = await resolveEngine('ripgrep');
    const request: SearchRequest = { root, symbol: TOKEN, targets: ['data'], options: searchOptions() };

    const searched = await ripgrep.search(request);
    const walked = await javascriptEngine.search(request);
    expect([searched.count, walked.count]).toEqual([1, 1]);
    expect(searched.scope.skipped).toEqual([
      { path: 'data/with.sql', reason: 'too-large' },
      { path: 'data/without.sql', reason: 'too-large' },
    ]);
    expect(searched.scope.skipped).toEqual(walked.scope.skipped);
  });

  // Each a way the listing could name a file the walk does not: a file the
  // rule leaves out, one under a name the scope skips, one in another work
  // tree, one at the limit itself; and a target that is a file, which
  // ripgrep lists whatever its size. The ledger is in the walk's order.
  it.skipIf(!rgPath)('names what the walk names, and in its order, beside the other work trees', async () => {
    const root = await makeTempRepo({
      'z/big.sql': huge(false),
      'a/big.sql': huge(false),
      'a/edge.sql': Buffer.alloc(MAX_FILE_SIZE, 32),
      'a/left.sql': huge(false),
      'node_modules/pkg/big.js': huge(false),
      'm/clone/.git/HEAD': 'ref: refs/heads/main\n',
      'm/clone/big.sql': huge(false),
      'm/x.sql': `${TOKEN}\n`,
      'single.sql': huge(true),
    });
    temporary.push(root);
    process.env.SPEC_GUARD_RG = rgPath as string;
    const ripgrep = await resolveEngine('ripgrep');
    for (const targets of [['.'], ['single.sql', 'a']]) {
      const request: SearchRequest = { root, symbol: TOKEN, targets, options: searchOptions({ excludeGlobs: ['a/left.sql'] }) };
      const [searched, walked] = await Promise.all([ripgrep.search(request), javascriptEngine.search(request)]);
      expect(searched.scope.skipped, targets.join(' ')).toEqual(walked.scope.skipped);
      expect(searched.count, targets.join(' ')).toBe(walked.count);
    }
    const all = await ripgrep.search({ root, symbol: TOKEN, targets: ['.'], options: searchOptions({ excludeGlobs: ['a/left.sql'] }) });
    expect(all.scope.skipped).toEqual([
      { path: 'a/big.sql', reason: 'too-large' },
      { path: 'm/clone', reason: 'worktree' },
      { path: 'single.sql', reason: 'too-large' },
      { path: 'z/big.sql', reason: 'too-large' },
    ]);
  });

  it.skipIf(!rgPath)('names a target that is a file over the limit, by its own path', async () => {
    const root = await makeTempRepo({ 'data/dump.sql': huge(true), 'data/a.sql': `${TOKEN}\n` });
    temporary.push(root);
    process.env.SPEC_GUARD_RG = rgPath as string;
    const ripgrep = await resolveEngine('ripgrep');

    const searched = await ripgrep.search({ root, symbol: TOKEN, targets: ['data/dump.sql'], options: searchOptions() });
    expect(searched.scope.skipped).toEqual([{ path: 'data/dump.sql', reason: 'too-large' }]);
  });

  // The listing reads a `.git` directory's top files, for a work tree's
  // `HEAD`, and in a large repository its `index` is over the limit. It is no
  // file of the walk's, which skips `.git` whole, so it is named nowhere.
  it.skipIf(!rgPath)("names no file of a .git directory, whatever its size", async () => {
    const root = await makeTempRepo({ '.git/HEAD': 'ref: refs/heads/main\n', '.git/index': huge(false), 'a.sql': `${TOKEN}\n` });
    temporary.push(root);
    process.env.SPEC_GUARD_RG = rgPath as string;
    const ripgrep = await resolveEngine('ripgrep');
    const request: SearchRequest = { root, symbol: TOKEN, targets: ['.'], options: searchOptions() };

    const [searched, walked] = await Promise.all([ripgrep.search(request), javascriptEngine.search(request)]);
    expect(searched.scope.skipped).toEqual([]);
    expect(searched.scope.skipped).toEqual(walked.scope.skipped);
  });

  // A target can go between being listed and its size being read. Not
  // knowing its size is no reason to call it large: it is searched, and the
  // search says what it found.
  it.skipIf(!rgPath)('searches a target that is a file whose size could not be read', async () => {
    const root = await makeTempRepo({ 'data/a.sql': `${TOKEN}\n` });
    temporary.push(root);
    process.env.SPEC_GUARD_RG = rgPath as string;
    const ripgrep = await resolveEngine('ripgrep');
    const stat = nodeIo.stat;
    const unsized = vi.spyOn(nodeIo, 'stat').mockImplementation((target) => (target.endsWith('a.sql') ? Promise.resolve(null) : stat(target)));
    try {
      const searched = await ripgrep.search({ root, symbol: TOKEN, targets: ['data/a.sql'], options: searchOptions() });
      expect(unsized).toHaveBeenCalled();
      expect(searched.count).toBe(1);
      expect(searched.scope.skipped).toEqual([]);
    } finally {
      unsized.mockRestore();
    }
  });
});
