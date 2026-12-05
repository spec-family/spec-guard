/**
 * A path that leaves the root through a link: a rule's target fails its rule,
 * whatever allows a missing one, and a query refuses it (ADR-0007 and
 * ADR-0012, amended 2026-12-06). Directory links are made as junctions, which
 * Node makes a symlink on POSIX and a junction on Windows, so these run
 * everywhere without elevation.
 */

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { QueryPathError, resolveQueryPath } from '../src/query.js';
import { linkedOutside, runSpecGuard } from '../src/runner.js';
import { makeTempRepo, removeTempRepo } from './helpers.js';

const made: string[] = [];
afterEach(async () => {
  await Promise.all(made.splice(0).map((root) => removeTempRepo(root)));
});

/** A repository whose src/vendor is a link to a tree outside it, and whose src/alias is a link to src/real. */
async function linked(): Promise<{ root: string; elsewhere: string }> {
  const elsewhere = await makeTempRepo({ 'lib/x.ts': "import fs from 'node:fs';\nexport const ok = 1;\n" });
  const root = await makeTempRepo({
    'src/real/y.ts': 'export const y = 1;\n',
    'docs/spec.md': '# Spec\n',
  });
  made.push(root, elsewhere);
  await fsp.symlink(path.join(elsewhere, 'lib'), path.join(root, 'src', 'vendor'), 'junction');
  await fsp.symlink(path.join(root, 'src', 'real'), path.join(root, 'src', 'alias'), 'junction');
  return { root, elsewhere };
}

async function run(root: string, directive: string, allowMissingTargets = false) {
  await fsp.writeFile(path.join(root, 'docs', 'spec.md'), `# Spec\n\n${directive}\n`);
  const report = await runSpecGuard({ patterns: ['docs/spec.md'], root, engine: 'javascript', allowMissingTargets });
  expect(report.errors).toEqual([]);
  return report.results[0]!;
}

const real = async (folder: string): Promise<string> => (await fsp.realpath(folder)).split(path.sep).join('/');

describe('a rule whose target leaves the root through a link', () => {
  it('fails a text rule that would pass on the other tree, and names where the link leads', async () => {
    const { root, elsewhere } = await linked();
    const result = await run(root, '<!-- @assert-absence target="src/vendor" symbol="BAD" -->');
    expect(result.ok).toBe(false);
    expect(result.message).toBe(`target path leads outside the root through a link, which no rule reads: src/vendor (to ${await real(path.join(elsewhere, 'lib'))})`);
  });

  it('fails it with allow-missing-targets too, since the target is not missing', async () => {
    const { root } = await linked();
    const result = await run(root, '<!-- @assert-absence target="src/vendor" symbol="BAD" -->', true);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('outside the root through a link');
  });

  it('fails a target under the link, and names each target that leaves', async () => {
    const { root } = await linked();
    const result = await run(root, '<!-- @assert-absence target="src/vendor/x.ts, src/real, src/vendor" symbol="BAD" -->');
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^target paths lead outside the root through a link, which no rule reads: src\/vendor\/x\.ts \(to .+\), src\/vendor \(to .+\)$/);
  });

  it('fails an import rule and a structure rule the same way', async () => {
    const { root } = await linked();
    const imports = await run(root, '<!-- @assert-import-absence target="src/vendor" module="node:fs" -->');
    expect(imports.ok).toBe(false);
    expect(imports.message).toContain('outside the root through a link, which no rule reads: src/vendor (to ');
    const structure = await run(root, '<!-- @assert-structure target="src/vendor" pattern="*.ts" -->');
    expect(structure.ok).toBe(false);
    expect(structure.message).toContain('outside the root through a link, which no rule reads: src/vendor (to ');
    // Nothing of the other tree is listed as a violation.
    expect(structure.matches).toEqual([]);
  });

  it('fails @assert-present on a file reached through the link, beside one that is missing', async () => {
    const { root } = await linked();
    const result = await run(root, '<!-- @assert-present file="src/vendor/x.ts, src/real/y.ts, src/gone.ts, src/vendor, src/lost.ts" -->');
    expect(result.ok).toBe(false);
    expect(result.actual).toBe(1);
    expect(result.message).toMatch(/^missing: src\/gone\.ts, src\/lost\.ts; outside the root through a link: src\/vendor\/x\.ts \(to [^)]+\), src\/vendor \(to [^)]+\)$/);
  });

  it('fails a link to the folder that holds the root', async () => {
    const { root } = await linked();
    await fsp.symlink(path.dirname(root), path.join(root, 'src', 'up'), 'junction');
    const result = await run(root, '<!-- @assert-present file="src/up" -->');
    expect(result.ok).toBe(false);
    expect(result.message).toBe(`outside the root through a link: src/up (to ${await real(path.dirname(root))})`);
  });

  it('reads a path whose real path cannot be read as it is written', async () => {
    const io = { realpath: () => Promise.reject(new Error('EACCES')) } as unknown as Parameters<typeof linkedOutside>[1]['io'];
    expect(await linkedOutside('src/a.ts', { root: '/repo', io })).toBeNull();
  });

  it('reads a structure rule\'s target that is a link inside the root as the folder it leads to, and says so', async () => {
    const { root } = await linked();
    const named = await run(root, '<!-- @assert-structure target="src/alias" pattern="*.js" -->');
    expect(named).toMatchObject({ ok: false, actual: 1 });
    expect(named.matches.map((match) => match.file)).toEqual(['src/real/y.ts']);
    expect(named.warnings).toEqual(['target src/alias is a link, read as src/real, where it leads']);
    // A folder under the link, and one beside it written as it is: only the link is said.
    const under = await run(root, '<!-- @assert-structure target="src/alias, src/real" pattern="*.ts" -->');
    expect(under).toMatchObject({ ok: true, actual: 0 });
    expect(under.warnings).toEqual(['target src/alias is a link, read as src/real, where it leads']);
    expect(await run(root, '<!-- @assert-structure target="src" required="alias/y.ts" -->')).toMatchObject({ ok: false });
    expect(await run(root, '<!-- @assert-structure target="src/alias" required="y.ts" -->')).toMatchObject({ ok: true });
  });

  it('reads a structure rule\'s target that is a link to the root as the root', async () => {
    const { root } = await linked();
    await fsp.symlink(root, path.join(root, 'src', 'top'), 'junction');
    const result = await run(root, '<!-- @assert-structure target="src/top" pattern="*" -->');
    expect(result).toMatchObject({ ok: true });
    expect(result.warnings).toEqual(['target src/top is a link, read as ., where it leads']);
  });

  it('reads a structure rule\'s target that is no link as written, and one that is not there as missing', async () => {
    const { root } = await linked();
    expect((await run(root, '<!-- @assert-structure target="src/real" pattern="*.ts" -->')).warnings).toEqual([]);
    expect((await run(root, '<!-- @assert-structure target="." pattern="*" exclude="src/vendor" -->')).warnings).toEqual([]);
    expect(await run(root, '<!-- @assert-structure target="src/gone" pattern="*" -->')).toMatchObject({ ok: false, message: 'target path does not exist: src/gone' });
  });

  it('reads a link that stays inside the root as it did', async () => {
    const { root } = await linked();
    expect(await run(root, '<!-- @assert-count target="src/alias" symbol="export const y" expected="1" -->')).toMatchObject({ ok: true });
    expect(await run(root, '<!-- @assert-present file="src/alias/y.ts" -->')).toMatchObject({ ok: true });
  });
});

describe('a query through a link that leaves the root', () => {
  it('is refused, for a path that is there and for one that is not yet', async () => {
    const { root, elsewhere } = await linked();
    const to = await real(path.join(elsewhere, 'lib'));
    const rootPosix = root.split(path.sep).join('/');
    await expect(resolveQueryPath('src/vendor/x.ts', root)).rejects.toThrow(new QueryPathError(`"src/vendor/x.ts" leads outside the root ${rootPosix} through a link, to ${to}/x.ts.`));
    await expect(resolveQueryPath('src/vendor/new/z.ts', root)).rejects.toThrow(new QueryPathError(`"src/vendor/new/z.ts" leads outside the root ${rootPosix} through a link, to ${to}.`));
  });

  it('answers for a path through a link that stays inside, and for one that is not there', async () => {
    const { root } = await linked();
    expect(await resolveQueryPath('src/alias/y.ts', root)).toMatchObject({ path: 'src/alias/y.ts', exists: true });
    expect(await resolveQueryPath('src/real/new.ts', root)).toMatchObject({ path: 'src/real/new.ts', exists: false });
    expect(await resolveQueryPath('nowhere/new.ts', root)).toMatchObject({ path: 'nowhere/new.ts', exists: false });
    // A root that is not there holds nothing to follow, and the search for the
    // nearest folder that is ends at it.
    expect(await resolveQueryPath('a/b.ts', path.join(root, 'no-such-root'))).toMatchObject({ path: 'a/b.ts', exists: false });
  });
});
