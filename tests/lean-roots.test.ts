/**
 * Where a Lean module's file is: the configuration's roots, then the nearest
 * lakefile's folder (ADR-0008, amended for Lean; the family's `roots`).
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseConfig } from '../src/config.js';
import { buildReverseGraph, impactOf } from '../src/impact.js';
import { runSpecGuard } from '../src/runner.js';
import { createSession } from '../src/watch.js';
import { memoryIo } from './helpers.js';

const ROOT = path.resolve('/virtual/lean-roots');

/** A Lake package under formal/, as a repository that holds its proofs beside other code lays one out. */
const PACKAGE = {
  'formal/lakefile.toml': 'name = "proofs"\n\n[[lean_lib]]\nname = "Proofs"\n',
  'formal/Proofs/Pi/Item.lean': 'theorem item : True := trivial\n',
  'formal/Proofs/Program.lean': 'import Proofs.Pi.Item\nimport Std.Data.HashMap\n\ntheorem program : True := trivial\n',
};

async function run(directive: string, files: Record<string, string>, roots?: string[], strict = true) {
  const report = await runSpecGuard({
    patterns: ['docs/adr.md'],
    root: ROOT,
    io: memoryIo(ROOT, { 'docs/adr.md': `# ADR\n\n${directive}\n`, ...files }),
    engine: 'javascript',
    strictTargets: strict,
    ...(roots === undefined ? {} : { roots }),
  });
  expect(report.errors).toEqual([]);
  return report.results[0]!;
}

describe('a Lean import, resolved under the nearest lakefile', () => {
  it('matches a pattern written as a path into the tree', async () => {
    const result = await run('<!-- @assert-import-absence module="formal/Proofs/Pi/**" target="formal/Proofs/Program.lean" -->', PACKAGE);
    expect(result.ok).toBe(false);
    expect(result.actual).toBe(1);
    expect(result.blindSpots).toBeUndefined();
  });

  it('still matches the module as it is imported', async () => {
    const result = await run('<!-- @assert-import-count module="Proofs.Pi.Item" target="formal/Proofs" expected="1" -->', PACKAGE);
    expect(result.ok).toBe(true);
  });

  it('gives a dependency no local path: a module no root holds keeps its own names', async () => {
    const result = await run('<!-- @assert-import-absence module="formal/Std/**" target="formal/Proofs" -->', PACKAGE);
    expect(result.ok).toBe(true);
    const counted = await run('<!-- @assert-import-count module="Std/**" target="formal/Proofs" expected="1" -->', PACKAGE);
    expect(counted.ok).toBe(true);
  });

  it('reads none without a lakefile, and says the path pattern is blind', async () => {
    const { 'formal/lakefile.toml': _, ...bare } = PACKAGE;
    const result = await run('<!-- @assert-import-absence module="formal/Proofs/Pi/**" target="formal/Proofs" -->', bare);
    expect(result.actual).toBe(0);
    expect(result.blindSpots?.map((spot) => spot.rule)).toEqual(['module-path-pattern']);
    expect(result.blindSpots?.[0]?.hint).toContain('name formal in "roots"');
  });

  it('takes the nearest lakefile, a package inside another', async () => {
    const files = {
      ...PACKAGE,
      'formal/vendor/inner/lakefile.lean': 'import Lake\nopen Lake DSL\npackage inner\n',
      'formal/vendor/inner/Inner/A.lean': 'import Inner.B\n',
      'formal/vendor/inner/Inner/B.lean': '',
    };
    const result = await run('<!-- @assert-import-count module="formal/vendor/inner/Inner/B" target="formal/vendor/inner/Inner" expected="1" -->', files);
    expect(result.ok).toBe(true);
  });

  it('places a module in a layer that names its file', async () => {
    const files = { ...PACKAGE, 'formal/Proofs/Pi/Item.lean': 'import Proofs.Program\n' };
    const result = await run('<!-- @assert-layers order="formal/Proofs/Pi/**, formal/Proofs/Program.lean" target="formal/Proofs" -->', files);
    expect(result.ok).toBe(false);
    expect(result.actual).toBe(1);
  });
});

describe('a Lean package at the root, and what else a run reads of one', () => {
  const AT_ROOT = {
    'lakefile.toml': 'name = "proofs"\n',
    'Main.lean': 'import Proofs.Pi.Item\n',
    'Proofs/Pi/Item.lean': '',
    'Proofs/Program.lean': 'import Proofs.Pi.Item\n',
  };

  it('resolves a module under a lakefile at the root, from a file at the root and one below it', async () => {
    const result = await run('<!-- @assert-import-count module="Proofs/Pi/Item" target="Main.lean, Proofs/Program.lean" expected="2" -->', AT_ROOT);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('keeps the notes the header gave, a lakefile or not', async () => {
    const result = await run('<!-- @assert-import-absence module="Other/**" target="formal/Proofs" -->', { ...PACKAGE, 'formal/Proofs/Broken.lean': 'import\n' }, undefined, false);
    expect(result.warnings.some((line) => line.includes('formal/Proofs/Broken.lean:1 an import with no module name after it'))).toBe(true);
  });

  it('reads a root that is also the lakefile\'s folder as one, with no note', async () => {
    const result = await run('<!-- @assert-import-count module="formal/Proofs/Pi/Item" target="formal/Proofs/Program.lean" expected="1" -->', PACKAGE, ['formal']);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('passes over a root that does not hold the module to the one that does, with no note', async () => {
    const result = await run('<!-- @assert-import-count module="formal/Proofs/Pi/Item" target="formal/Proofs/Program.lean" expected="1" -->', { ...PACKAGE, 'lib/Other.lean': '' }, ['lib']);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('reads a lakefile it cannot open as one that sets no srcDir', async () => {
    const io = memoryIo(ROOT, { 'docs/adr.md': '# ADR\n\n<!-- @assert-import-count module="formal/Proofs/Pi/Item" target="formal/Proofs/Program.lean" expected="1" -->\n', ...PACKAGE });
    const locked = { ...io, readFile: (file: string) => (file.endsWith('lakefile.toml') ? Promise.reject(new Error('EACCES')) : io.readFile(file)) };
    const report = await runSpecGuard({ patterns: ['docs/adr.md'], root: ROOT, io: locked, engine: 'javascript', strictTargets: true });
    expect(report.results[0]?.ok).toBe(true);
  });

  it('reads no root into a file in another language beside a srcDir lakefile', async () => {
    const files = { 'proofs/lakefile.lean': 'package proofs where\n  srcDir := "src"\n', 'proofs/tools/gen.ts': "import 'node:fs';\n" };
    const result = await run('<!-- @assert-import-count module="node:fs" target="proofs/tools" expected="1" -->', files);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('names Lean code in the blind spot it reports', async () => {
    const { 'formal/lakefile.toml': _, ...bare } = PACKAGE;
    const result = await run('<!-- @assert-import-absence module="formal/Proofs/Pi/**" target="formal/Proofs" -->', bare);
    expect(result.blindSpots?.[0]?.message).toContain('names Lean code by its path from formal/, and the 2 Lean files in scope import by a module name');
  });
});

describe('the configuration\'s roots', () => {
  const MOVED = {
    'proofs/lakefile.lean': 'import Lake\nopen Lake DSL\npackage proofs where\n  srcDir := "src"\nlean_lib Proofs\n',
    'proofs/src/Proofs/Pi/Item.lean': '',
    'proofs/src/Proofs/Program.lean': 'import Proofs.Pi.Item\n',
  };

  it('say where a srcDir put the source, which spec-guard does not read from the lakefile', async () => {
    const unread = await run('<!-- @assert-import-absence module="proofs/src/Proofs/Pi/**" target="proofs/src" -->', MOVED);
    expect(unread.ok).toBe(false);
    expect(unread.actual).toBe(0);
    expect(unread.warnings).toContain(
      '  proofs/src/Proofs/Program.lean:1 the package\'s proofs/lakefile sets srcDir, which spec-guard does not read, so where its modules are is not known: name the source folder in "roots"',
    );

    const read = await run('<!-- @assert-import-absence module="proofs/src/Proofs/Pi/**" target="proofs/src" -->', MOVED, ['proofs/src']);
    expect(read.ok).toBe(false);
    expect(read.actual).toBe(1);
    expect(read.warnings.some((line) => line.includes('srcDir'))).toBe(false);
  });

  it('come before the lakefile, and a module both hold is the first, with a note naming both', async () => {
    const files = { ...PACKAGE, 'lib/Proofs/Pi/Item.lean': '' };
    const result = await run('<!-- @assert-import-count module="lib/Proofs/Pi/Item" target="formal/Proofs/Program.lean" expected="1" -->', files, ['lib']);
    expect(result.actual).toBe(1);
    expect(result.warnings).toContain(
      '  formal/Proofs/Program.lean:1 Proofs.Pi.Item is lib/Proofs/Pi/Item.lean and also formal/Proofs/Pi/Item.lean; read as the first, which "roots" names before the other or which is the nearest lakefile\'s',
    );
    expect(result.ok).toBe(false);
    const lenient = await run('<!-- @assert-import-count module="lib/Proofs/Pi/Item" target="formal/Proofs/Program.lean" expected="1" -->', files, ['lib'], false);
    expect(lenient.ok).toBe(true);
  });

  it('refuse a run when a root names no folder', async () => {
    await expect(run('<!-- @assert-import-count module="x" target="formal/Proofs" expected="0" -->', PACKAGE, ['nowhere'])).rejects.toThrow(
      `"roots" names "nowhere", which is no folder under ${ROOT}: module names cannot start there`,
    );
    await expect(run('<!-- @assert-import-count module="x" target="formal/Proofs" expected="0" -->', PACKAGE, ['formal/lakefile.toml'])).rejects.toThrow(/"roots" names "formal\/lakefile.toml"/);
  });

  it.each([
    ['formal', null],
    ['formal/', null],
    ['a\\b', 'a backslash; write / between folders'],
    ['/abs', 'an absolute path; write the folder relative to the root'],
    ['C:/abs', 'an absolute path; write the folder relative to the root'],
    ['src/*', 'a glob; name one folder'],
    ['../up', 'an empty, "." or ".." segment; name a folder below the root'],
    ['./here', 'an empty, "." or ".." segment; name a folder below the root'],
    ['a//b', 'an empty, "." or ".." segment; name a folder below the root'],
    ['', 'an empty, "." or ".." segment; name a folder below the root'],
  ])('take %j: %s', (entry, problem) => {
    const text = JSON.stringify({ specGuard: { roots: [entry] } });
    if (problem === null) expect(parseConfig(text)).toEqual({ roots: [entry] });
    else expect(() => parseConfig(text)).toThrow(`package.json: "specGuard.roots" has ${JSON.stringify(entry)} in it, which is ${problem}.`);
  });

  it('take a colon past the first letter, and refuse a folder that ends in an empty segment', () => {
    expect(parseConfig(JSON.stringify({ specGuard: { roots: ['ab:c'] } }))).toEqual({ roots: ['ab:c'] });
    expect(() => parseConfig(JSON.stringify({ specGuard: { roots: ['a//'] } }))).toThrow('package.json: "specGuard.roots" has "a//" in it, which is an empty, "." or ".." segment; name a folder below the root.');
    expect(() => parseConfig(JSON.stringify({ specGuard: { roots: ['a', 1] } }))).toThrow(/"specGuard.roots" must be a list of folders where module names start, got /);
  });

  it('take no folder twice, and nothing but a list of strings', () => {
    expect(() => parseConfig(JSON.stringify({ specGuard: { roots: ['a', 'a'] } }))).toThrow('package.json: "specGuard.roots" has "a" in it, which is a folder named twice.');
    for (const value of ['formal', [1], null]) {
      expect(() => parseConfig(JSON.stringify({ specGuard: { roots: value } })), JSON.stringify(value)).toThrow(/"specGuard.roots" must be a list of folders where module names start, got /);
    }
  });
});

describe('the reference recipe for a proof library', () => {
  it('names a dependency by its module name, dots written as slashes', async () => {
    const files = { ...PACKAGE, 'formal/Proofs/Uses.lean': 'import Mathlib.Tactic.Ring\n' };
    const result = await run('<!-- @assert-import-absence target="formal/Proofs" module="Mathlib/**" -->', files);
    expect(result.ok).toBe(false);
    expect(result.actual).toBe(1);
  });

  it('names a local module by its name as well as by its path', async () => {
    const result = await run('<!-- @assert-import-count target="formal/Proofs" module="Proofs/Pi/**" expected="1" -->', PACKAGE);
    expect(result.ok).toBe(true);
  });
});

describe('the other readers of a Lean package', () => {
  const MOVED = {
    'docs/adr.md': '# ADR\n\n<!-- @assert-import-absence module="proofs/src/Proofs/Pi/**" target="proofs/src" -->\n',
    'proofs/lakefile.lean': 'package proofs where\n  srcDir := "src"\n',
    'proofs/src/Proofs/Pi/Item.lean': '',
    'proofs/src/Proofs/Program.lean': 'import Proofs.Pi.Item\n',
  };

  it('a watch session reads the roots of its run, as a run does', async () => {
    const session = createSession({
      root: ROOT,
      io: memoryIo(ROOT, MOVED),
      settings: () => Promise.resolve({ patterns: ['docs/adr.md'], run: { strictTargets: true, roots: ['proofs/src'] } }),
    });
    const result = (await session.run()).report.results[0]!;
    expect(result.actual).toBe(1);
    expect(result.warnings.some((line) => line.includes('srcDir'))).toBe(false);

    const rootless = createSession({
      root: ROOT,
      io: memoryIo(ROOT, MOVED),
      settings: () => Promise.resolve({ patterns: ['docs/adr.md'], run: { strictTargets: true } }),
    });
    const unread = (await rootless.run()).report.results[0]!;
    expect(unread.ok).toBe(false);
    expect(unread.warnings.some((line) => line.includes('sets srcDir, which spec-guard does not read'))).toBe(true);
  });

  it('impact counts a Lean import as one it does not follow, and says why it shows no dependent of a Lean file', async () => {
    const io = memoryIo(ROOT, MOVED);
    const graph = await buildReverseGraph({ root: ROOT, exclude: [], defaultSkips: true, io });
    expect(Object.fromEntries(graph.unfollowed)).toEqual({ 'Lean import': 1 });
    const report = await impactOf({ patterns: ['docs/adr.md'], root: ROOT, paths: ['proofs/src/Proofs/Pi/Item.lean'], exclude: [], io });
    expect(report.results[0]?.note).toBe('a Lean file is imported by the name of a module, not by its path, so what depends on it is not computed (ADR-0018)');
  });
});
