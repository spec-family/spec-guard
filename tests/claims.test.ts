/**
 * `spec-guard claims`: each claim a specification labels, held to the evidence
 * its label asks for (ADR-0020). The documents are written to disk, since the
 * evidence is proved as `prove` proves a rule.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { claimsConfigError, ClaimsError, findClaimsReport, whyNot, type ClaimsConfig } from '../src/claims.js';
import { parseAttributes } from '../src/parser.js';
import { formatClaimsJson } from '../src/reporter.js';
import type { ProveResult } from '../src/types.js';
import { nodeIo } from '../src/io.js';
import { makeTempRepo, removeTempRepo } from './helpers.js';

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(removeTempRepo));
});

async function repo(files: Record<string, string>): Promise<string> {
  const root = await makeTempRepo(files);
  temporary.push(root);
  return root;
}

const CONFIG: ClaimsConfig = {
  files: ['spec/*.md'],
  labels: { Implemented: { evidence: 'test' }, Specified: {}, Target: {}, Hypothesis: { criterion: 'Criterion:' } },
  testPrefixes: ['fn test_'],
};

const CODE = { 'payments/lib.rs': 'fn test_refund_limit() {}\nfn refund() { raise("E0420 [Refund Error]") }\n' };

const count = (symbol: string, indent = '  '): string => `${indent}<!-- @assert-count target="payments" symbol="${symbol}" min="1" -->`;

describe('a claim whose label asks for a test', () => {
  it('holds where a directive under it names a test that prove shows can fail', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['- `Implemented`: a refund over the capture is refused.', count('fn test_refund_limit'), ''].join('\n') });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.ok).toBe(true);
    expect(report.claims).toEqual([{ file: 'spec/a.md', line: 1, label: 'Implemented', evidence: ['spec/a.md:2'] }]);
    expect(report.findings).toEqual([]);
    expect(report.totals).toEqual({ Implemented: 1, Specified: 0, Target: 0, Hypothesis: 0 });
    expect(report.files).toEqual(['spec/a.md']);
  });

  it('fails with no directive naming a test, a token check among them, and says what it looked for', async () => {
    const root = await repo({
      ...CODE,
      'spec/a.md': ['- `Implemented`, a token check: raises E0420.', count('E0420 [Refund Error]'), '- `Implemented`: nothing at all.', ''].join('\n'),
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => [f.line, f.rule, f.message])).toEqual([
      [1, 'unevidenced-claim', '`Implemented` needs a test, and no directive under the claim names one (fn test_)'],
      [3, 'unevidenced-claim', '`Implemented` needs a test, and no directive under the claim names one (fn test_)'],
    ]);
    expect(report.findings[0]).toMatchObject({ file: 'spec/a.md', column: 3, label: 'Implemented' });
    expect(report.claims[0]?.evidence).toEqual([]);
  });

  it('counts no directive that names a test without needing one, or is no count', async () => {
    const root = await repo({
      ...CODE,
      'spec/a.md': [
        '- `Implemented`: an absence names a test.',
        '  <!-- @assert-absence target="payments" symbol="fn test_refund_limit" -->',
        '- `Implemented`: a count of at most one.',
        '  <!-- @assert-count target="payments" symbol="fn test_refund_limit" max="1" -->',
        '- `Implemented`: an expected count of one.',
        '  <!-- @assert-count target="payments" symbol="fn test_refund_limit" expected="1" -->',
        '',
      ].join('\n'),
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings.map((f) => f.line)).toEqual([1, 3]);
    for (const finding of report.findings) expect(finding.message).toBe('`Implemented` needs a test, and no directive under the claim names one (fn test_)');
    expect(report.claims[2]?.evidence).toEqual(['spec/a.md:6']);
  });

  it('counts no directive without a symbol, and reads a test by any of its prefixes', async () => {
    const root = await repo({
      ...CODE,
      'spec/a.md': [
        '- `Implemented`: a present file is no test.',
        '  <!-- @assert-present file="compiler/lib.rs" -->',
        '- `Implemented`: named by the second prefix.',
        count('#[test] fn'),
        '',
      ].join('\n'),
      'payments/lib.rs': '#[test] fn refund_limit() {}\n',
    });
    const report = await findClaimsReport({ root, config: { ...CONFIG, testPrefixes: ['fn test_', '#[test]'] } });
    expect(report.findings.map((f) => [f.line, f.message])).toEqual([[1, '`Implemented` needs a test, and no directive under the claim names one (fn test_, #[test])']]);
    expect(report.claims[1]?.evidence).toEqual(['spec/a.md:4']);
  });

  it('asks in its hint for a directive written with the first prefix the configuration names, one that can be copied as it is shown', async () => {
    const root = await repo({ 'spec/a.md': '- `Implemented`: nothing under it.\n' });
    const hint = async (testPrefixes: string[]): Promise<string> => (await findClaimsReport({ root, config: { ...CONFIG, testPrefixes } })).findings[0]!.hint;
    expect(await hint(["test('", 'fn test_'])).toBe(
      'write a directive under the claim that counts the test, as <!-- @assert-count target="..." symbol="test(\'..." min="1" -->, or lower the label',
    );
    // The directive shown, read as the parser reads one, names the prefix as
    // the configuration writes it: a quote and a backslash are escaped.
    const symbol = async (testPrefixes: string[]): Promise<string | undefined> =>
      parseAttributes(/<!-- @assert-count (.*) -->/.exec(await hint(testPrefixes))![1]!)['symbol'];
    expect(await symbol(['it("'])).toBe('it("...');
    expect(await symbol(['a\\\\b("'])).toBe('a\\\\b("...');
  });

  it('counts no count without a symbol, such as an import count', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['- `Implemented`: an import count names no test.', '  <!-- @assert-import-count target="payments" module="x" min="1" -->', ''].join('\n') });
    const [finding] = (await findClaimsReport({ root, config: CONFIG })).findings;
    expect(finding?.message).toBe('`Implemented` needs a test, and no directive under the claim names one (fn test_)');
  });

  it('holds each directive to its own proof, one that cannot be shown failing beside one that can', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['- `Implemented`: not written.', count('fn test_not_written'), '- `Implemented`: written.', count('fn test_refund_limit'), ''].join('\n') });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings.map((f) => f.line)).toEqual([1]);
    expect(report.claims.map((c) => c.evidence)).toEqual([[], ['spec/a.md:4']]);
  });

  it('gives a parent the directive written under it after an item nested under it', async () => {
    const root = await repo({
      ...CODE,
      'spec/a.md': ['- `Implemented`: the parent.', '  - `Specified`: a child.', '', '  <!-- @assert-count target="payments" symbol="fn test_refund_limit" min="1" -->', ''].join('\n'),
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings).toEqual([]);
    expect(report.claims.map((c) => [c.line, c.evidence])).toEqual([
      [1, ['spec/a.md:4']],
      [2, []],
    ]);
  });

  it('reads no code where no claim has a directive to prove', async () => {
    const root = await repo({
      ...CODE,
      'spec/a.md': ['- `Implemented`: nothing under it.', '- `Specified`: a count under a claim that asks for none.', count('verify'), ''].join('\n'),
    });
    const read: string[] = [];
    const io = { ...nodeIo, readFile: (file: string) => (read.push(file), nodeIo.readFile(file)) };
    await findClaimsReport({ root, config: CONFIG, io });
    expect(read.filter((file) => file.endsWith('lib.rs'))).toEqual([]);
  });

  it('gives each claim its own evidence, the first and the second alike', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['- `Implemented`: one.', count('fn test_refund_limit'), '- `Implemented`: two.', count('fn test_refund_limit'), ''].join('\n') });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.claims.map((c) => c.evidence)).toEqual([['spec/a.md:2'], ['spec/a.md:4']]);
  });

  it('counts no directive written below a claim, past a blank line, outside it', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['- `Implemented`: nothing under it.', '', '<!-- @assert-count target="payments" symbol="fn test_refund_limit" min="1" -->', ''].join('\n') });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.claims).toEqual([{ file: 'spec/a.md', line: 1, label: 'Implemented', evidence: [] }]);
    expect(report.findings[0]?.hint).toBe('write a directive under the claim that counts the test, as <!-- @assert-count target="..." symbol="fn test_..." min="1" -->, or lower the label');
  });

  it('reads the test where the configuration says how files comment, and what it leaves out, as a run reads it', async () => {
    const commented = { 'spec/a.md': ['- `Implemented`: in a comment only.', count('fn test_refund_limit'), ''].join('\n'), 'payments/lib.dsl': '// fn test_refund_limit\n' };
    expect((await findClaimsReport({ root: await repo(commented), config: CONFIG })).ok).toBe(true);
    expect((await findClaimsReport({ root: await repo(commented), config: CONFIG, comments: { '.dsl': 'c-like' } })).ok).toBe(false);
    expect((await findClaimsReport({ root: await repo({ ...CODE, 'spec/a.md': commented['spec/a.md'] }), config: CONFIG, exclude: ['*.rs'] })).ok).toBe(false);
    const skipped = { 'spec/a.md': ['- `Implemented`: under node_modules.', '  <!-- @assert-count target="node_modules" symbol="fn test_refund_limit" min="1" -->', ''].join('\n'), 'node_modules/x/lib.rs': 'fn test_refund_limit() {}\n' };
    expect((await findClaimsReport({ root: await repo(skipped), config: CONFIG, defaultSkips: false })).ok).toBe(true);
  });
});

describe('why a directive that counts a test is no evidence', () => {
  const proof = (outcome: ProveResult['outcome'], unprovable?: string): ProveResult =>
    ({ kind: 'assert-count', location: { file: 'a', relativeFile: 'a', line: 1, column: 1 }, description: '', outcome, unprovable, probes: [], durationMs: 0 }) satisfies ProveResult;

  it('says what prove found of it, or that its document is not in force', () => {
    expect(whyNot(undefined)).toBe('its document is not in force, so the rule is not run');
    expect(whyNot(proof('survived'))).toBe('prove made a change that should fail it and it still passed');
    expect(whyNot(proof('unprovable', 'it fails on the tree as it stands'))).toBe('prove could not show it failing: it fails on the tree as it stands');
  });

  it('fails where the test is not there yet, which prove cannot show failing, and says so', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['- `Implemented`: a test not written.', count('fn test_not_written'), ''].join('\n') });
    const [finding] = (await findClaimsReport({ root, config: CONFIG })).findings;
    expect(finding?.message).toMatch(/^`Implemented` needs a test, and the directive naming one at line 2 is no evidence: prove could not show it failing: it fails on the tree as it stands /);
  });

  it('fails where the document holding the directive is not in force', async () => {
    const root = await repo({ ...CODE, 'spec/a.md': ['# A', '', 'Status: Draft', '', '- `Implemented`: a refund over the capture is refused.', count('fn test_refund_limit'), ''].join('\n') });
    const [finding] = (await findClaimsReport({ root, config: CONFIG })).findings;
    expect(finding?.message).toBe('`Implemented` needs a test, and the directive naming one at line 6 is no evidence: its document is not in force, so the rule is not run');
  });

  it('gives a directive to the innermost claim around it, and none to the claim above', async () => {
    const root = await repo({
      ...CODE,
      'spec/a.md': ['1. Hashes.', '   - `Implemented`: the outer claim.', '     - `Specified`: the inner claim.', count('fn test_refund_limit', '       '), ''].join('\n'),
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings.map((f) => [f.line, f.rule])).toEqual([[2, 'unevidenced-claim']]);
    expect(report.claims.map((c) => [c.line, c.label, c.evidence])).toEqual([
      [2, 'Implemented', []],
      [3, 'Specified', []],
    ]);
  });
});

describe('what else a label asks', () => {
  it('fails a claim that holds two labels, and a hypothesis that says not how it will be judged', async () => {
    const root = await repo({
      'spec/a.md': [
        '- `Specified`; the partial refund is `Implemented`.',
        '- `Hypothesis`: retries cut failed captures.',
        '  - Criterion: a nested item is not the claim\'s own words.',
        '- `Hypothesis`: batching halves the fees. Criterion: the fee per capture.',
        '- `Specified`: one label.',
        '',
      ].join('\n'),
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings.map((f) => [f.line, f.rule, f.message])).toEqual([
      [1, 'mixed-labels', 'the claim says `Specified` and `Implemented`, and a claim holds one label'],
      [2, 'missing-criterion', '`Hypothesis` says how it will be judged, and the claim holds no "Criterion:"'],
    ]);
    expect(report.totals).toEqual({ Implemented: 0, Specified: 2, Target: 0, Hypothesis: 2 });
    expect(report.findings[1]?.hint).toBe('say what would settle it, after "Criterion:"');
  });

  it('reads a criterion in the claim\'s own words wherever they are, and in no other item', async () => {
    const findings = async (lines: string[]): Promise<number[]> =>
      (await findClaimsReport({ root: await repo({ 'spec/a.md': [...lines, ''].join('\n') }), config: CONFIG })).findings.map((f) => f.line);
    // Before an item nested under it, and after one.
    expect(await findings(['- `Hypothesis`: Criterion: before.', '  - a nested item'])).toEqual([]);
    expect(await findings(['- `Hypothesis`: after.', '  - a nested item', '', '  Criterion: in its own words still.'])).toEqual([]);
    // In a child's words after its own child, in a sibling's child before it, and in one after it.
    expect(await findings(['- `Hypothesis`: none.', '  - a child', '    - a grandchild', '', '    Criterion: the child\'s.'])).toEqual([1]);
    expect(await findings(['- before', '  - Criterion: a sibling\'s child.', '- `Hypothesis`: none.'])).toEqual([3]);
    expect(await findings(['- `Hypothesis`: none.', '- after', '  - Criterion: a sibling\'s child.'])).toEqual([1]);
    // A sibling's own words, after its child, and before one.
    expect(await findings(['- before', '  - a child', '', '  Criterion: the sibling\'s own.', '- `Hypothesis`: none.'])).toEqual([5]);
    expect(await findings(['- `Hypothesis`: none.', '- Criterion: the next sibling\'s own.', '  - its child'])).toEqual([1]);
  });

  it('orders the findings by document and by line, whichever rule found them first', async () => {
    const root = await repo({
      'spec/a.md': '- `Implemented`: no test.\n- `Specified`; and `Target`.\n',
      'spec/b.md': '- `Specified`; and `Target`.\n- `Implemented`: no test.\n',
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings.map((f) => [f.file, f.line, f.rule])).toEqual([
      ['spec/a.md', 1, 'unevidenced-claim'],
      ['spec/a.md', 2, 'mixed-labels'],
      ['spec/b.md', 1, 'mixed-labels'],
      ['spec/b.md', 2, 'unevidenced-claim'],
    ]);
    expect(report.findings.find((f) => f.rule === 'mixed-labels')?.hint).toBe('split it into one item per label, each with what shows it holds');
  });

  it('gives every finding the family\'s error, which the JSON writes after the hint, as it always has', async () => {
    const root = await repo({ 'spec/a.md': '- `Implemented`: no test.\n- `Specified`; and `Target`.\n- `Hypothesis`: none.\n' });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.findings.map((f) => [f.rule, f.severity])).toEqual([
      ['unevidenced-claim', 'error'],
      ['mixed-labels', 'error'],
      ['missing-criterion', 'error'],
    ]);
    const written = (JSON.parse(formatClaimsJson(report)) as { findings: object[] }).findings;
    for (const finding of written) expect(Object.keys(finding)).toEqual(['file', 'line', 'label', 'rule', 'column', 'message', 'hint', 'severity']);
  });

  it('runs no proof where no claim needs one, and reads every document the files name', async () => {
    const root = await repo({ 'spec/a.md': '- `Specified`: one.\n', 'spec/b.md': '- `Target`: two.\n', 'docs/c.md': '- `Specified`: not named.\n' });
    const report = await findClaimsReport({ root, config: { ...CONFIG, files: ['spec/*.md', 'spec/none/*.md'] } });
    expect(report).toMatchObject({ ok: true, files: ['spec/a.md', 'spec/b.md'], unmatched: ['spec/none/*.md'] });
    expect(report.totals).toEqual({ Implemented: 0, Specified: 1, Target: 1, Hypothesis: 0 });
  });

  it('refuses documents that match no file, since no claim can be read', async () => {
    const root = await repo({ 'docs/a.md': '- `Specified`: one.\n' });
    await expect(findClaimsReport({ root, config: { ...CONFIG, files: ['spec/*.md', 'specs/*.md'] } })).rejects.toThrow(
      new ClaimsError('"claims.files" matched no file (spec/*.md, specs/*.md), so no claim can be read'),
    );
  });
});

describe('a label in prose', () => {
  const where = (report: { prose: readonly { file: string; line: number; column: number; label: string }[] }): Array<[string, number, number, string]> =>
    report.prose.map((label) => [label.file, label.line, label.column, label.label]);

  it('is each label written where no claim reads it, in a sentence, a heading, a table or a span that opens no item', async () => {
    const root = await repo({
      'spec/a.md': [
        '---',
        'status: Implemented',
        '---',
        '# Refunds',
        '',
        'The checker is Implemented (Implemented) in round 3, and implemented again.',
        'Implementedness, reImplemented, Implemented_x, x_Implemented, Implemented2 and 2Implemented are no label, nor is `Implemented later`.',
        '',
        '## Specified',
        '',
        '| Item | Status |',
        '| --- | --- |',
        '| refunds | Target |',
        '',
        '- `Implemented`: a refund over the capture is refused.',
        '- `Specified`; the partial refund is `Implemented`.',
        '- an item that opens with prose, then `Hypothesis` as a span.',
        '  - `Target`: a nested claim.',
        '- `Specified`: a claim, with Target. in its words.',
        '',
        '```text',
        'Implemented in a code block',
        '```',
        '<!-- Implemented in a comment -->',
        '',
      ].join('\n'),
      'spec/b.md': '`Specified` opens a paragraph, not an item, and `` Target `` is read as a span reads.\n',
      'docs/c.md': 'Implemented in a document the claims files do not name.\n',
    });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(where(report)).toEqual([
      ['spec/a.md', 6, 16, 'Implemented'],
      ['spec/a.md', 6, 29, 'Implemented'],
      ['spec/a.md', 9, 4, 'Specified'],
      ['spec/a.md', 13, 13, 'Target'],
      ['spec/a.md', 17, 39, 'Hypothesis'],
      ['spec/a.md', 19, 30, 'Target'],
      ['spec/b.md', 1, 1, 'Specified'],
      ['spec/b.md', 1, 49, 'Target'],
    ]);
    // The claims are what they were, and a label in prose is no finding.
    expect(report.totals).toEqual({ Implemented: 1, Specified: 2, Target: 1, Hypothesis: 0 });
    expect(report.findings.map((f) => [f.line, f.rule])).toEqual([
      [15, 'unevidenced-claim'],
      [16, 'mixed-labels'],
    ]);
  });

  it('changes no verdict: a document whose claims hold passes with labels in prose', async () => {
    const root = await repo({ 'spec/a.md': '- `Specified`: one.\n\nThe rest is Specified (Target).\n' });
    const report = await findClaimsReport({ root, config: CONFIG });
    expect(report.ok).toBe(true);
    expect(where(report)).toEqual([
      ['spec/a.md', 3, 13, 'Specified'],
      ['spec/a.md', 3, 24, 'Target'],
    ]);
  });

  it('reads a label as written, signs and all, and none that is not whole', async () => {
    const root = await repo({ 'spec/a.md': 'Is it Done? Done, or Done?! No: xDone? and Done?x.\n\n- `Done?`: a claim.\n' });
    const report = await findClaimsReport({ root, config: { files: ['spec/*.md'], labels: { 'Done?': {} } } });
    expect(where(report)).toEqual([
      ['spec/a.md', 1, 7, 'Done?'],
      ['spec/a.md', 1, 22, 'Done?'],
    ]);
  });

  it('reads a span after a list as no item\'s, where the claim before it has ended', async () => {
    const root = await repo({ 'spec/a.md': '- `Specified`: one.\n\nThe `Target` here is prose.\n' });
    expect(where(await findClaimsReport({ root, config: CONFIG }))).toEqual([['spec/a.md', 3, 5, 'Target']]);
  });

  it('is no status the document writes in its body, where its status is read, and is one written as a status anywhere else', async () => {
    const root = await repo({
      'spec/label.md': '# A\n\n**Status**: Implemented\n\nThe rest is Implemented.\n',
      'spec/section.md': '# B\n\n## Status\n\nImplemented (Target next).\n\n## Next\n\nStatus: Implemented\n',
      'spec/table.md': '# C\n\n| Status | Implemented |\n| --- | --- |\n\n## Rest\n\n| Status | Target |\n| --- | --- |\n',
      // A status that cannot be read is still the line the status is written on.
      'spec/unread.md': '# D\n\n**Status**: 2026-11 Implemented\n',
    });
    expect(where(await findClaimsReport({ root, config: CONFIG }))).toEqual([
      ['spec/label.md', 5, 13, 'Implemented'],
      ['spec/section.md', 9, 9, 'Implemented'],
      ['spec/table.md', 8, 12, 'Target'],
    ]);
  });

  it('is none in a document that writes each label only to open a claim', async () => {
    const root = await repo({ 'spec/a.md': '- `Specified`: one.\n- [ ] `Target`: two.\n' });
    expect((await findClaimsReport({ root, config: CONFIG })).prose).toEqual([]);
  });
});

describe('a claims entry in the configuration', () => {
  it('takes files, labels and testPrefixes', () => {
    expect(claimsConfigError(CONFIG)).toBeNull();
    expect(claimsConfigError({ files: ['spec/*.md'], labels: { Specified: {} } })).toBeNull();
  });

  it('refuses what no check could hold, naming it', () => {
    const cases: Array<[unknown, string]> = [
      [[], 'must be an object such as { "files": ["spec/*.md"], "labels": { "Implemented": { "evidence": "test" } }, "testPrefixes": ["fn test_"] }'],
      [{ ...CONFIG, file: ['x'] }, 'has an unknown key "file"; it takes files, labels, testPrefixes'],
      [null, 'must be an object such as { "files": ["spec/*.md"], "labels": { "Implemented": { "evidence": "test" } }, "testPrefixes": ["fn test_"] }'],
      [{ ...CONFIG, files: [] }, 'needs "files" as a non-empty list of spec globs'],
      [{ ...CONFIG, files: [3] }, 'needs "files" as a non-empty list of spec globs'],
      [{ ...CONFIG, files: ['spec/*.md', ' '] }, 'needs "files" as a non-empty list of spec globs'],
      [{ ...CONFIG, testPrefixes: ['fn test_', ''] }, 'needs "testPrefixes" as a non-empty list of what a test\'s name starts with'],
      [{ ...CONFIG, files: ['spec/**.md'] }, expect.stringMatching(/^has an .* in "files"$/) as unknown as string],
      [{ ...CONFIG, labels: {} }, 'needs "labels" as an object of at least one label'],
      [{ ...CONFIG, labels: { ' Implemented': {} } }, 'has a label " Implemented" that no code span holds as written'],
      [{ ...CONFIG, labels: { 'Im`pl': {} } }, 'has a label "Im`pl" that no code span holds as written'],
      [{ ...CONFIG, labels: { Implemented: 'test' } }, 'has a label "Implemented" whose rule is not an object'],
      [{ ...CONFIG, labels: { Implemented: { proof: 'test' } } }, 'has a label "Implemented" with an unknown key "proof"; a label takes evidence, criterion'],
      [{ ...CONFIG, labels: { Implemented: { evidence: 'bench' } } }, 'has a label "Implemented" whose "evidence" is not "test"'],
      [{ ...CONFIG, labels: { Hypothesis: { criterion: ' ' } } }, 'has a label "Hypothesis" whose "criterion" is not text'],
      [{ ...CONFIG, testPrefixes: [] }, 'needs "testPrefixes" as a non-empty list of what a test\'s name starts with'],
      [{ files: ['spec/*.md'], labels: { Implemented: { evidence: 'test' } } }, 'needs "testPrefixes" for a label whose evidence is a test, such as ["fn test_"]'],
    ];
    for (const [value, said] of cases) expect(claimsConfigError(value), JSON.stringify(value)).toEqual(said);
  });
});
