/**
 * `cites` over records named by their files or their headings, cited as
 * `[[name]]` (ADR-0017, amended 2026-12-13; docs/records/2026-12-13-cites-reads-named-records.md):
 * the three family shapes, the two new rules, the arithmetic, the template
 * union, a section's status, a successor reached by a link, what a `{n}`
 * family no longer reads, and spec-core's conformance vector, run through
 * this tool's own glue.
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CitesError,
  deriveFamilies,
  editDistance,
  findCitations,
  findDocuments,
  findNamedFiles,
  findNamedHeadings,
  nameTries,
  namesInComments,
  namesWithin,
  shapeOf,
  type CitesOptions,
} from '../src/cites.js';
import { commentTable, lexRanges, syntaxFor } from '../src/comments.js';
import { comparePaths } from '../src/engine.js';
import { formatCites, formatCitesJson } from '../src/reporter.js';
import type { CiteFamily, CitesReport } from '../src/types.js';
import { isSlug, makeNameTemplate, type NameTemplate } from '../src/vendor/spec-core/records/index.js';
import { RECORD_VECTOR, type VectorException, type VectorStem } from '../src/vendor/spec-core/records/vector.js';
import { memoryIo } from './helpers.js';
import { fastestInTurnAsync, fastestRatioInTurnAsync, instrumented } from './timing.js';

const ROOT = path.resolve('/virtual/names');
const RECORDS: CiteFamily = { id: '[[{slug}]]', files: 'docs/records/{slug}.md' };
const RULES: CiteFamily = { id: '[[{slug}]]', headings: 'docs/rules/*.md' };
const ADRS: CiteFamily = { id: 'ADR-{n}', files: 'docs/adr/{n}-*.md' };
const WIKI = (makeNameTemplate('[[{slug}]]') as { template: NameTemplate }).template;

async function cites(files: Record<string, string>, families: readonly CiteFamily[] = [RECORDS], options: Partial<CitesOptions> = {}): Promise<CitesReport> {
  return findCitations({ root: ROOT, patterns: ['docs/**/*.md'], io: memoryIo(ROOT, files), families, ...options });
}

/** Each finding as `file:line rule cited`. */
const found = (report: CitesReport): string[] => report.findings.map((finding) => `${finding.file}:${finding.line} ${finding.rule} ${finding.cited}`);

const ACCEPTED = '**Status:** Accepted\n';

describe('a named files family', () => {
  it("finds a record by its file's whole name, a dated one too, and offers the names nearest a ghost", async () => {
    const report = await cites({
      'docs/records/use-postgres.md': '# Use Postgres\n',
      'docs/records/2026-12-13-one-grammar.md': '# One grammar\n',
      // Neither is under the pattern: one is a level down, the other no Markdown.
      'docs/records/drafts/use-postgres.md': '# Draft\n',
      'docs/records/readme.txt': 'Records.\n',
      'src/a.ts': '// see [[use-postgres]]\n// [[2026-12-13-one-grammar]]\n// [[use-postgre]]\n// [[one-grammar]]\n',
    });
    expect(found(report)).toEqual(['src/a.ts:3 ghost-citation [[use-postgre]]', 'src/a.ts:4 ghost-citation [[one-grammar]]']);
    expect(report.findings.map(({ message, hint }) => [message, hint])).toEqual([
      ['src/a.ts:3 cites [[use-postgre]], which no document is named', 'no document under docs/records/{slug}.md is named use-postgre; the nearest is [[use-postgres]]'],
      ['src/a.ts:4 cites [[one-grammar]], which no document is named', 'no document under docs/records/{slug}.md is named one-grammar, and none is within 2 edits of it'],
    ]);
    expect(report.summary).toMatchObject({ citations: 4, ghosts: 2, ambiguous: 0, malformed: 0 });
    expect(report.ok).toBe(false);
    expect(report.families).toEqual([{ id: '[[{slug}]]', files: 'docs/records/{slug}.md', source: 'config', documents: 2 }]);
  });

  it('offers at most three names, the fewest edits away first and then by name, from every family of the template', async () => {
    const report = await cites(
      {
        'docs/records/ab-zz.md': '',
        'docs/records/xx-cd.md': '',
        'docs/records/zb-cd.md': '',
        'docs/rules/a.md': '## ab-cc\n',
        'src/a.ts': '// [[ab-cd]]\n',
      },
      [RECORDS, RULES],
    );
    expect(report.findings.map(({ hint }) => hint)).toEqual([
      'no document under docs/records/{slug}.md or the headings of level 2 in docs/rules/*.md is named ab-cd; the nearest are [[ab-cc]], [[zb-cd]], [[ab-zz]]',
    ]);
  });

  it('reads a name with no word before it taken for another owner, and none in a URL, a string or a Markdown file', async () => {
    const report = await cites({
      'docs/records/x-y.md': '',
      'docs/notes.md': 'see [[nowhere-x]]\n',
      'src/a.ts': "// re-read [[nope-a]]\n//[[nope-b]]\n// #[[nope-c]]\n// spec-core's [[nope-d]]\n// https://example.com/w/[[nope-e]]\nconst s = '[[nope-f]]';\n// [[0042]]\n",
    });
    // Digits alone are no name, and a named family numbers nothing, so [[0042]] is no citation.
    expect(found(report)).toEqual([
      'src/a.ts:1 ghost-citation [[nope-a]]',
      'src/a.ts:2 ghost-citation [[nope-b]]',
      'src/a.ts:3 ghost-citation [[nope-c]]',
      'src/a.ts:4 ghost-citation [[nope-d]]',
    ]);
    expect(report.summary).toMatchObject({ citations: 4, qualified: 1 });
  });

  it('reads a citation in a comment after a span opened in a string on its line, which runs past the comment', async () => {
    const at = (file: string, text: string): ReturnType<typeof namesInComments> => namesInComments(text, lexRanges(text, syntaxFor(file, commentTable({}))!).comments, WIKI);
    const ts = 'const s = "[[a-b|"; // [[c-d]]\n';
    expect(at('a.ts', ts)).toEqual({ spans: [{ kind: 'citation', start: 23, end: 30, written: '[[c-d]]', record: { kind: 'slug', name: 'c-d' } }], linked: 0 });
    expect(at('a.py', 'x = "[[a-b|z"  # see [[c-d]]\n').spans.map(({ written }) => written)).toEqual(['[[c-d]]']);
    // A span the comment closes before its suffix is none, read alone or in the text.
    expect(at('a.ts', 'f(/* [[a-b */ ]]);\n').spans).toEqual([]);
    const report = await cites({ 'docs/records/x-y.md': '', 'src/a.ts': ts });
    expect(found(report)).toEqual(['src/a.ts:1 ghost-citation [[c-d]]']);
  });

  it('reads a URL from the text before a name, and not from its own delimiter', () => {
    // A `://` the prefix itself would close is no URL before the name.
    const slashed = (makeNameTemplate('/{slug}/') as { template: NameTemplate }).template;
    expect(namesInComments('://a-b/', [[0, 7]], slashed)).toEqual({ spans: [{ kind: 'citation', start: 2, end: 7, written: '/a-b/', record: { kind: 'slug', name: 'a-b' } }], linked: 0 });
    expect(namesInComments('a://[[a-b]] [[c-d]]', [[0, 19]], WIKI).linked).toBe(1);
  });

  it('reads a comment of names with no whitespace in it once, as it reads the ids beside them', async () => {
    // A name in a URL is told by a `://` before it, back to the last
    // whitespace. Walked back from each name, a comment of 1 MiB with none
    // was read once per name, and ran past two minutes; read forward, once.
    const io = (bytes: number): CitesOptions['io'] =>
      memoryIo(ROOT, { 'docs/adr/0001-x.md': '', 'docs/records/a-b.md': '', 'src/a.ts': `//${'[[a-b]],ADR-1,'.repeat(bytes / 14)}http://[[x-y]],ADR-2\n` });
    const read = (bytes: number) => () => cites({}, [ADRS, RECORDS], { io: io(bytes) });
    const answer = { files: 1, citations: 2, ghosts: 0, qualified: 2 };
    expect((await read(1 << 16)()).summary).toMatchObject(answer);
    // Read in full for each mutant, a mebibyte costs a sweep more than it tells it.
    if (instrumented()) return;
    expect((await read(1 << 20)()).summary).toMatchObject(answer);
    // Sixteen reads of a sixteenth against one of the whole: twice linear is
    // allowed, and 200 ms for noise, as for the tree above it in cites.test.ts.
    const [sixteenParts, oneWhole] = (await fastestInTurnAsync(
      2,
      async () => {
        for (let part = 0; part < 16; part += 1) await read(1 << 16)();
      },
      read(1 << 20),
    )) as [number, number];
    expect(oneWhole).toBeLessThan(2 * sixteenParts + 200);
  }, 120_000);

  it('reports text in the shape of a citation that is no name, with its reason and the name it most likely meant', async () => {
    const report = await cites({
      'docs/records/use-postgres.md': '',
      'src/a.ts': '// [[Use-Postgres]]\n// [[use-postgres|the database]]\n// [[x--y]]\n// [[Use-Postgress]]\n// [[Use-Postgrexx | the database]]\n',
      'src/b.py': '# [[package]] and [[tool.poetry]] are TOML\n',
    });
    expect(found(report)).toEqual([
      'src/a.ts:1 malformed-citation [[Use-Postgres]]',
      'src/a.ts:2 malformed-citation [[use-postgres|the database]]',
      'src/a.ts:3 malformed-citation [[x--y]]',
      'src/a.ts:4 malformed-citation [[Use-Postgress]]',
      'src/a.ts:5 malformed-citation [[Use-Postgrexx | the database]]',
    ]);
    expect(report.findings.slice(0, 3).map(({ severity, why, message, hint }) => [severity, why, message, hint])).toEqual([
      [
        'error',
        'upper case',
        "src/a.ts:1 writes [[Use-Postgres]] where a citation goes, and it is no record's name: it holds upper case",
        "cite [[use-postgres]], if that is the record meant; a record's name is lower-case words of a-z and 0-9 joined by single hyphens",
      ],
      [
        'error',
        'a label after |',
        "src/a.ts:2 writes [[use-postgres|the database]] where a citation goes, and it is no record's name: it holds a label after |",
        "cite [[use-postgres]], if that is the record meant; a record's name is lower-case words of a-z and 0-9 joined by single hyphens",
      ],
      [
        'error',
        'two hyphens together',
        "src/a.ts:3 writes [[x--y]] where a citation goes, and it is no record's name: it holds two hyphens together",
        "a record's name is lower-case words of a-z and 0-9 joined by single hyphens, as in [[use-postgres]]",
      ],
    ]);
    // The name meant is read between the brackets and before a label, less the spaces around it.
    expect(report.findings.slice(3).map(({ hint }) => hint?.split(';')[0])).toEqual([
      'cite [[use-postgres]], if that is the record meant',
      'cite [[use-postgres]], if that is the record meant',
    ]);
    expect(report.summary).toMatchObject({ citations: 5, malformed: 5, ghosts: 0 });
    expect(report.ok).toBe(false);
  });

  it('refuses a file under it that names no record, and says what to write or where to move it', async () => {
    const refused = (file: string, families: CiteFamily[] = [RECORDS]): Promise<CitesReport> => cites({ [file]: '', 'src/a.ts': '' }, families);
    await expect(refused('docs/records/oauth2-login.md')).rejects.toThrow(
      new CitesError('docs/records/oauth2-login.md reads as OAUTH-2: write "id: oauth2-login" in its front matter, or move it out of docs/records/{slug}.md'),
    );
    await expect(refused('docs/adr/adr-0007.md', [{ id: '[[{slug}]]', files: 'docs/adr/{slug}.md' }])).rejects.toThrow(
      new CitesError('docs/adr/adr-0007.md reads as ADR-0007, a numbered document; move it out of docs/adr/{slug}.md'),
    );
    // A known family's number is never foreign, in any directory, so no id takes it back.
    await expect(cites({ 'docs/records/adr-0007.md': '---\nid: adr-0007\n---\n', 'src/a.ts': '' })).rejects.toThrow(
      new CitesError('docs/records/adr-0007.md reads as ADR-0007, a numbered document; move it out of docs/records/{slug}.md'),
    );
    await expect(refused('docs/records/0014-a.md')).rejects.toThrow(
      new CitesError('docs/records/0014-a.md reads as the number 0014, a numbered document; move it out of docs/records/{slug}.md'),
    );
    await expect(refused('docs/records/2026-02-30-x.md')).rejects.toThrow(
      new CitesError('docs/records/2026-02-30-x.md is under docs/records/{slug}.md and names no record: its name holds a date that is no day of the calendar; rename it, or move it out of docs/records/{slug}.md'),
    );
    await expect(refused('docs/records/readme.md')).rejects.toThrow(
      new CitesError('docs/records/readme.md is under docs/records/{slug}.md and names no record: its name holds a single word; rename it, or move it out of docs/records/{slug}.md'),
    );
  });

  it('names a file whose number is foreign to its directory by its stem, where its front matter declares it', async () => {
    const report = await cites({
      'docs/records/oauth2-login.md': '---\nid: oauth2-login\n---\n# OAuth 2 login\n',
      'src/a.ts': '// [[oauth2-login]]\n',
    });
    expect(report.ok).toBe(true);
    expect(report.summary).toMatchObject({ citations: 1, ghosts: 0 });
    // The escape is the front matter's: an id elsewhere, or another id, is none.
    await expect(cites({ 'docs/records/oauth2-login.md': '---\nid: oauth-two\n---\n', 'src/a.ts': '' })).rejects.toThrow(CitesError);
    await expect(cites({ 'docs/records/oauth2-login.md': '---\nid: [oauth2-login]\n---\n', 'src/a.ts': '' })).rejects.toThrow(CitesError);
    await expect(cites({ 'docs/records/oauth2-login.md': 'id: oauth2-login\n', 'src/a.ts': '' })).rejects.toThrow(CitesError);
  });

  it('reads every file under a pattern that spans directories, as one family', async () => {
    const families = [{ id: '[[{slug}]]', files: 'docs/**/{slug}.md' }];
    const report = await cites({ 'docs/a/x-y.md': '', 'docs/b/x-y.md': '', 'docs/b/c/y-z.md': '', 'src/a.ts': '// [[x-y]] [[y-z]]\n' }, families);
    expect(found(report)).toEqual(['src/a.ts:1 ambiguous-citation [[x-y]]']);
    expect(report.findings[0]).toMatchObject({
      documents: ['docs/a/x-y.md', 'docs/b/x-y.md'],
      message: 'src/a.ts:1 cites [[x-y]], which 2 documents are named: docs/a/x-y.md, docs/b/x-y.md',
      hint: 'a name is one record\'s; rename all but one of them, and the citations of each',
    });
  });
});

describe('a named headings family', () => {
  const RULEBOOK = [
    '# Rules',
    '',
    '## keep-it',
    '',
    ACCEPTED,
    '## old-rule',
    '',
    '**Status:** Deprecated',
    '',
    '### sub-rule-x',
    '',
    ACCEPTED,
    '## moved-rule',
    '',
    '### Notes',
    '',
    '**Status:** Superseded',
    '',
    '## pending-rule',
    '',
    '**Status:** Pending',
    '',
    '## Not A Name',
    '',
    '```md',
    '## in-a-fence',
    '```',
    '',
    'just-text',
    '---------',
    '',
  ].join('\n');

  it("reads each heading of its level whose whole text is a name, outside code, with its section's own status", async () => {
    const report = await cites(
      {
        'docs/rules/a.md': RULEBOOK,
        'src/a.ts': '// [[keep-it]] [[old-rule]] [[sub-rule-x]] [[moved-rule]] [[pending-rule]] [[in-a-fence]] [[just-text]]\n',
      },
      [RULES],
    );
    expect(found(report)).toEqual([
      'src/a.ts:1 stale-citation [[old-rule]]',
      'src/a.ts:1 ghost-citation [[sub-rule-x]]',
      'src/a.ts:1 ghost-citation [[in-a-fence]]',
      'src/a.ts:1 ghost-citation [[just-text]]',
    ]);
    expect(report.findings[0]).toMatchObject({ status: 'deprecated', document: 'docs/rules/a.md', hint: 'docs/rules/a.md:7 says "Deprecated", and names no successor in force; cite the decision in force instead, or take the citation out' });
    expect(report.families).toEqual([{ id: '[[{slug}]]', headings: 'docs/rules/*.md', level: 2, source: 'config', documents: 4 }]);
  });

  it('reads the level it is given', async () => {
    const report = await cites({ 'docs/rules/a.md': RULEBOOK, 'src/a.ts': '// [[sub-rule-x]] [[keep-it]]\n' }, [{ ...RULES, level: 3 }]);
    expect(found(report)).toEqual(['src/a.ts:1 ghost-citation [[keep-it]]']);
  });

  it('holds a name two headings or two families give ambiguous, and fails the check for it without --strict', async () => {
    const twice = await cites({ 'docs/rules/a.md': '## x-y\n\n## x-y\n', 'src/a.ts': '// [[x-y]]\n' }, [RULES]);
    expect(twice.findings.map(({ rule, documents }) => [rule, documents])).toEqual([['ambiguous-citation', ['docs/rules/a.md:1', 'docs/rules/a.md:3']]]);
    expect(twice.ok).toBe(false);
    const across = await cites({ 'docs/rules/a.md': '## x-y\n', 'docs/records/x-y.md': '', 'src/a.ts': '// [[x-y]]\n' }, [RECORDS, RULES]);
    expect(across.findings.map(({ rule, documents }) => [rule, documents])).toEqual([['ambiguous-citation', ['docs/records/x-y.md', 'docs/rules/a.md:1']]]);
    expect(across.summary).toMatchObject({ ambiguous: 1, ghosts: 0 });
    // Under another template, one name is two families' and no ambiguity.
    const apart = await cites({ 'docs/rules/a.md': '## x-y\n', 'docs/records/x-y.md': '', 'src/a.ts': '// [[x-y]] see:x-y;\n' }, [RECORDS, { ...RULES, id: 'see:{slug};' }]);
    expect(apart.findings).toEqual([]);
    expect(apart.summary.citations).toBe(2);
  });

  it('holds one document two families of a template both reach as one, and two documents as two', async () => {
    const everywhere: CiteFamily = { id: '[[{slug}]]', files: 'docs/**/{slug}.md' };
    const overlap = await cites({ 'docs/records/x-y.md': '', 'docs/other/z-z.md': '', 'src/a.ts': '// [[x-y]] [[z-z]]\n' }, [RECORDS, everywhere]);
    expect(overlap.findings).toEqual([]);
    expect(overlap.ok).toBe(true);
    const two = await cites({ 'docs/records/x-y.md': '', 'docs/other/x-y.md': '', 'src/a.ts': '// [[x-y]]\n' }, [RECORDS, everywhere, RECORDS]);
    expect(two.findings.map(({ rule, documents }) => [rule, documents])).toEqual([['ambiguous-citation', ['docs/records/x-y.md', 'docs/other/x-y.md']]]);
    const headings = await cites({ 'docs/rules/a.md': '## a-a\n', 'src/a.ts': '// [[a-a]]\n' }, [RULES, { ...RULES, headings: 'docs/**/*.md' }, RULES]);
    expect(headings.findings).toEqual([]);
  });

  it('runs where one family of a template is empty beside another that is not, and refuses one where all are', async () => {
    const report = await cites({ 'docs/records/x-y.md': '', 'docs/rules/a.md': '# Rules\n', 'src/a.ts': '// [[x-y]]\n' }, [RECORDS, RULES]);
    expect(report.ok).toBe(true);
    expect(report.notes).toEqual(['no document is named under the headings of level 2 in docs/rules/*.md, so citations of [[{slug}]] are looked up in the other families that share it']);
    await expect(cites({ 'docs/rules/a.md': '## Not a name\n', 'src/a.ts': '' }, [RULES])).rejects.toThrow(
      new CitesError(
        "no document is named under the headings of level 2 in docs/rules/*.md, so every citation of [[{slug}]] would be reported as a ghost; check the pattern against the documents' names",
      ),
    );
    await expect(cites({ 'src/a.ts': '' }, [RECORDS, RULES])).rejects.toThrow(
      new CitesError(
        "no document is named under docs/records/{slug}.md or the headings of level 2 in docs/rules/*.md, so every citation of [[{slug}]] would be reported as a ghost; check the pattern against the documents' names",
      ),
    );
  });
});

describe('a status, and where it points', () => {
  it('keeps a record with no status, a pending one and a dated one in force, and holds a deprecated one stale', async () => {
    const report = await cites({
      'docs/records/a-a.md': '# A\n',
      'docs/records/b-b.md': '# B\n\n**Status:** pending\n',
      'docs/records/c-c.md': '# C\n\n**Status:** deprecated\n',
      'docs/records/2026-12-13-d.md': '# D\n',
      'src/a.ts': '// [[a-a]] [[b-b]] [[c-c]] [[2026-12-13-d]]\n',
    });
    expect(found(report)).toEqual(['src/a.ts:1 stale-citation [[c-c]]']);
    expect(report.findings[0]?.severity).toBe('warning');
    expect(report.ok).toBe(true);
    const strict = await cites({ 'docs/records/c-c.md': '**Status:** deprecated\n', 'src/a.ts': '// [[c-c]]\n' }, [RECORDS], { strict: true });
    expect([strict.ok, strict.findings[0]?.severity]).toEqual([false, 'error']);
  });

  it("follows a link in a stale document's status to a record of any family, and says to cite it", async () => {
    const report = await cites(
      {
        'docs/adr/0002-old.md': '# ADR-0002: Old\n\n**Status:** Superseded by [the record](../records/use-postgres.md)\n',
        'docs/records/use-postgres.md': ACCEPTED,
        'docs/records/old-way.md': '**Status:** Superseded by [a page](https://example.com/x), then [the rule](../rules/a.md#keep-it)\n',
        'docs/records/older-way.md': '**Status:** Superseded by [the rules](../rules/a.md#no-such-rule) and [the record](use-postgres.md#context)\n',
        // The first pointer in the line is the successor, a link or an id.
        'docs/records/mixed-way.md': '**Status:** Superseded by [the record](use-postgres.md), not ADR-0003\n',
        'docs/adr/0003-new.md': ACCEPTED,
        'docs/rules/a.md': `## gone-rule\n\n**Status:** Superseded by [ADR-0002](../adr/0002-old.md)\n\n## keep-it\n\n${ACCEPTED}\n## moved-rule\n\n**Status:** Superseded by [it](#keep-it)\n`,
        'src/a.ts': '// [[old-way]] ADR-0002 [[gone-rule]] [[older-way]] [[mixed-way]] [[moved-rule]]\n',
      },
      [ADRS, RECORDS, RULES],
    );
    expect(report.findings.map(({ cited, successor, message }) => [cited, successor, message])).toEqual([
      ['[[old-way]]', '[[keep-it]]', 'src/a.ts:1 cites [[old-way]], which is superseded - cite [[keep-it]] instead'],
      ['ADR-0002', '[[use-postgres]]', 'src/a.ts:1 cites ADR-0002, which is superseded - cite [[use-postgres]] instead'],
      ['[[gone-rule]]', '[[use-postgres]]', 'src/a.ts:1 cites [[gone-rule]], which is superseded - cite [[use-postgres]] instead'],
      // An anchor no heading of the file has, and one in a file that is a document, read as the file: a rule file is no document.
      ['[[older-way]]', '[[use-postgres]]', 'src/a.ts:1 cites [[older-way]], which is superseded - cite [[use-postgres]] instead'],
      ['[[mixed-way]]', '[[use-postgres]]', 'src/a.ts:1 cites [[mixed-way]], which is superseded - cite [[use-postgres]] instead'],
      // A link to an anchor alone is to the file it is written in.
      ['[[moved-rule]]', '[[keep-it]]', 'src/a.ts:1 cites [[moved-rule]], which is superseded - cite [[keep-it]] instead'],
    ]);
    expect(report.findings[2]?.hint).toBe(
      'docs/rules/a.md:1 says "Superseded by [ADR-0002](../adr/0002-old.md)"; it was followed through ADR-0002, which is not in force either, to [[use-postgres]]',
    );
    // An anchor no heading has names no heading at all, not the file's first: the successor is reached directly.
    expect(report.findings[3]?.hint).toBe('docs/records/older-way.md says "Superseded by [the rules](../rules/a.md#no-such-rule) and [the record](use-postgres.md#context)"');
  });

  it('names no successor where the links go round, or lead nowhere', async () => {
    const report = await cites({
      'docs/records/a-a.md': '**Status:** Superseded by [b](b-b.md)\n',
      'docs/records/b-b.md': '**Status:** Superseded by [a](./a-a.md)\n',
      'docs/records/c-c.md': '**Status:** Superseded by [nothing](no-such.md) and [elsewhere](/d-d.md)\n',
      // In force, but beside c-c, not at the root a link that starts with / is read from.
      'docs/records/d-d.md': '',
      'src/a.ts': '// [[a-a]] [[c-c]]\n',
    });
    expect(report.findings.map(({ successor, hint }) => [successor, hint])).toEqual([
      [undefined, 'docs/records/a-a.md says "Superseded by [b](b-b.md)", and names no successor in force; cite the decision in force instead, or take the citation out'],
      [undefined, 'docs/records/c-c.md says "Superseded by [nothing](no-such.md) and [elsewhere](/d-d.md)", and names no successor in force; cite the decision in force instead, or take the citation out'],
    ]);
  });
});

describe('a {n} family beside names', () => {
  it('reads no date as a number, and still reads seven digits and a word that numbers a part', async () => {
    const report = await cites(
      {
        'docs/adr/0001-kept.md': ACCEPTED,
        'docs/adr/2026-12-13-dated.md': ACCEPTED,
        'docs/adr/draft-x.md': ACCEPTED,
        'docs/records/20200925-use-markdown.md': ACCEPTED,
        'docs/sprints/sprint-12.md': ACCEPTED,
        'src/a.ts': '// ADR-0001 ADR-2026 REC-20200925 SPRINT-12\n',
      },
      [ADRS, { id: 'REC-{n}', files: 'docs/records/{n}-*.md' }, { id: 'SPRINT-{n}', files: 'docs/sprints/sprint-{n}.md' }],
    );
    expect(found(report)).toEqual(['src/a.ts:1 ghost-citation ADR-2026']);
    expect(report.families.map(({ documents }) => documents)).toEqual([1, 1, 1]);
  });

  it('reads no number from a file whose front matter names it by its stem, where its number is foreign and a named files family reads it', async () => {
    const family = { id: 'OAUTH-{n}', files: 'docs/records/oauth{n}-*.md' };
    const io = (text: string): ReturnType<typeof memoryIo> => memoryIo(ROOT, { 'docs/records/oauth2-login.md': text });
    const declared = io('---\nid: oauth2-login\n---\n');
    const keys = async (read: ReturnType<typeof memoryIo>, slugFiles: readonly string[]): Promise<string[]> => [...(await findDocuments(family, ROOT, read, true, slugFiles)).keys()];
    expect(await keys(io('# x\n'), [RECORDS.files!])).toEqual(['2']);
    expect(await keys(declared, ['docs/other/{slug}.md', RECORDS.files!])).toEqual([]);
    // With no named files family over it, the id is no escape: Docusaurus writes one too.
    expect(await keys(declared, [])).toEqual(['2']);
    expect(await keys(declared, ['docs/other/{slug}.md'])).toEqual(['2']);
    // A stem that names a record whatever its front matter says needs no escape, and keeps its number.
    const sprint = memoryIo(ROOT, { 'docs/sprints/sprint-12.md': '---\nid: sprint-12\n---\n' });
    expect([...(await findDocuments({ id: 'SPRINT-{n}', files: 'docs/sprints/sprint-{n}.md' }, ROOT, sprint, true, ['docs/sprints/{slug}.md'])).keys()]).toEqual(['12']);
    // A slug stem whose title takes a foreign number is a name where its id says so.
    const titled = memoryIo(ROOT, { 'docs/sprints/sprint-12.md': '---\nid: sprint-12\n---\n# OAuth2 sessions\n' });
    expect([...(await findDocuments({ id: 'SPRINT-{n}', files: 'docs/sprints/sprint-{n}.md' }, ROOT, titled, true, ['docs/sprints/{slug}.md'])).keys()]).toEqual([]);
    // A known family's number is no escape, in any directory.
    for (const directory of ['docs/adr', 'docs/architecture']) {
      const adr = memoryIo(ROOT, { [`${directory}/adr-0001-x.md`]: '---\nid: adr-0001-x\n---\n' });
      expect([...(await findDocuments({ id: 'ADR-{n}', files: `${directory}/adr-{n}-*.md` }, ROOT, adr, true, [`${directory}/{slug}.md`])).keys()]).toEqual(['1']);
    }
  });

  it("keeps a Docusaurus id's file in its {n} family where no named files family reads it, as 0.36.0 did", async () => {
    const report = await cites(
      {
        'docs/architecture/adr-0001-use-postgres.md': `---\nid: adr-0001-use-postgres\n---\n${ACCEPTED}`,
        'docs/architecture/adr-0002-use-redis.md': `---\nid: adr-0002-use-redis\n---\n${ACCEPTED}`,
        'docs/rfc/rfc-0001-x.md': '---\nid: rfc-0001-x\n---\n',
        // A foreign number too, which only a named files family would take out.
        'docs/decisions/dec-0001-x.md': '---\nid: dec-0001-x\n---\n',
        'src/a.ts': '// ADR-0001 ADR-0002 RFC-0001 DEC-0001\n',
      },
      [
        { id: 'ADR-{n}', files: 'docs/architecture/adr-{n}-*.md' },
        { id: 'RFC-{n}', files: 'docs/rfc/rfc-{n}-*.md' },
        { id: 'DEC-{n}', files: 'docs/decisions/dec-{n}-*.md' },
      ],
    );
    expect(report.ok).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.families.map(({ documents }) => documents)).toEqual([2, 1, 1]);
  });

  it('takes the file out of its {n} family only where a named files family reads it as a record', async () => {
    const report = await cites(
      {
        'docs/architecture/dec-0001-use-postgres.md': '---\nid: dec-0001-use-postgres\n---\n',
        'docs/old/dec-0002-use-redis.md': '---\nid: dec-0002-use-redis\n---\n',
        'docs/rules/a.md': '## x-y\n',
        'src/a.ts': '// DEC-0001 DEC-0002 [[dec-0001-use-postgres]]\n',
      },
      [{ id: 'DEC-{n}', files: 'docs/**/dec-{n}-*.md' }, { id: '[[{slug}]]', files: 'docs/architecture/{slug}.md' }, RULES],
    );
    expect(found(report)).toEqual(['src/a.ts:1 ghost-citation DEC-0001']);
    expect(report.families.map(({ documents }) => documents)).toEqual([1, 1, 1]);
  });

  it('derives a series where a dated record stands among numbered specs', () => {
    expect(
      deriveFamilies([
        { file: 'docs/adr/0001-a.md', title: 'ADR-0001: A' },
        { file: 'docs/adr/2026-12-13-b.md', title: 'B' },
        { file: 'docs/adr/0002x.md', title: 'Not one' },
        // A number core reads, but not the leading digits a {n}* pattern reads.
        { file: 'docs/adr/adr-0003-c.md', title: 'ADR-0003: C' },
        // Its number is not at the front, so it is no member, and its title, which holds no id, cannot spoil the series.
        { file: 'docs/adr/adr-0004-d.md', title: 'D' },
      ]),
    ).toEqual({ families: [{ id: 'ADR-{n}', files: 'docs/adr/{n}*.md' }], notes: [] });
    // A stem is the name less its last extension, and a name with none is whole.
    expect(
      deriveFamilies([
        { file: 'docs/adr/1', title: 'ADR-1: A' },
        { file: 'docs/adr/2.md', title: 'ADR-2: B' },
      ]),
    ).toEqual({ families: [{ id: 'ADR-{n}', files: 'docs/adr/{n}*' }], notes: [] });
  });

  it('tells the three shapes apart by their keys', () => {
    expect([ADRS, RECORDS, RULES].map(shapeOf)).toEqual(['numbered', 'named-files', 'named-headings']);
  });

  it('refuses a caller\'s families as the configuration does', async () => {
    await expect(cites({}, [{ id: '[[{slug}]]' }])).rejects.toThrow(
      new CitesError('cites: "[[{slug}]]" needs "files", such as docs/records/{slug}.md, or "headings", such as docs/rules/*.md'),
    );
    await expect(cites({}, [{ id: 'ADR-{n}', files: 'docs/adr/*.md' }])).rejects.toThrow(
      new CitesError('cites: "docs/adr/*.md" has no {n}: a files template says where the number is, as in docs/adr/{n}-*.md'),
    );
  });
});

describe('the report', () => {
  it('counts and names each rule, for a person and for a script', async () => {
    const report = await cites(
      { 'docs/rules/a.md': '## x-y\n\n## x-y\n\n## z-z\n', 'src/a.ts': '// [[x-y]] [[X-Y]] [[q-q]] [[Z-Z]]\n' },
      [RULES],
    );
    const human = formatCites({ ...report, durationMs: 1 }, { color: false, verbose: false });
    expect(human.split('\n')).toEqual([
      'spec-guard cites [[{slug}]] (3 headings of level 2 in docs/rules/*.md)',
      '',
      '✖ src/a.ts:1 cites [[x-y]], which 2 documents are named: docs/rules/a.md:1, docs/rules/a.md:3  ambiguous-citation',
      "    hint: a name is one record's; rename all but one of them, and the citations of each",
      "✖ src/a.ts:1 writes [[X-Y]] where a citation goes, and it is no record's name: it holds upper case  malformed-citation",
      "    hint: cite [[x-y]], if that is the record meant; a record's name is lower-case words of a-z and 0-9 joined by single hyphens",
      '✖ src/a.ts:1 cites [[q-q]], which no document is named  ghost-citation',
      '    hint: no document under the headings of level 2 in docs/rules/*.md is named q-q; the nearest are [[x-y]], [[z-z]]',
      "✖ src/a.ts:1 writes [[Z-Z]] where a citation goes, and it is no record's name: it holds upper case  malformed-citation",
      "    hint: cite [[z-z]], if that is the record meant; a record's name is lower-case words of a-z and 0-9 joined by single hyphens",
      '',
      '4 citations in 1 file · 1 ghost · 1 ambiguous · 2 malformed · 1ms',
      '✖ 1 citation names a document that does not exist',
      '✖ 1 citation names a record two documents are named',
      "✖ 2 citations are no record's name",
    ]);
    // Each count and each ending of a failed check in its colour.
    const E = '\u001b';
    const [R, B, D, RED] = ['0m', '1m', '2m', '31m'].map((code) => `${E}[${code}`);
    expect(formatCites({ ...report, durationMs: 1 }, { color: true, verbose: false }).split('\n').slice(-4)).toEqual([
      [`4 citations in 1 file`, `${RED}${B}1 ghost${R}`, `${RED}${B}1 ambiguous${R}`, `${RED}${B}2 malformed${R}`, `${D}1ms${R}`].join(`${D} · ${R}`),
      `${RED}${B}✖ 1 citation names a document that does not exist${R}`,
      `${RED}${B}✖ 1 citation names a record two documents are named${R}`,
      `${RED}${B}✖ 2 citations are no record's name${R}`,
    ]);
    const one = { ...report, summary: { ...report.summary, malformed: 1 }, durationMs: 1 };
    expect(formatCites(one, { color: false, verbose: false }).split('\n').at(-1)).toBe("✖ 1 citation is no record's name");
    expect(report.families).toStrictEqual([{ id: '[[{slug}]]', headings: 'docs/rules/*.md', level: 2, source: 'config', documents: 3 }]);
    const json = JSON.parse(formatCitesJson(report)) as { ok: boolean; summary: Record<string, number>; families: unknown[] };
    expect(json.ok).toBe(false);
    expect(json.summary).toMatchObject({ citations: 4, ghosts: 1, ambiguous: 1, malformed: 2, stale: 0 });
    expect(json.families).toEqual([{ id: '[[{slug}]]', headings: 'docs/rules/*.md', level: 2, source: 'config', documents: 3 }]);
  });
});

describe('positions and non-positions', () => {
  /** A small generator, so a failure is the same one each run. */
  function random(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
  }
  const WORDS = ['use', 'postgres', 'node', 'floor', 'ab', 'read', 'only', 'x'];

  it('finds exactly the names written in a comment, between the brackets, and none written anywhere else', async () => {
    const rand = random(31);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
    for (let round = 0; round < 40; round += 1) {
      const names = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => `${pick(WORDS)}-${pick(WORDS)}${rand() < 0.3 ? `-${pick(WORDS)}` : ''}`);
      const files: Record<string, string> = Object.fromEntries(names.map((name) => [`docs/records/${name}.md`, '']));
      let source = '';
      let cited = 0;
      for (const name of names) {
        const positions = [`// [[${name}]]\n`, `/* see [[${name}]] */\n`, `# [[${name}]]\n`];
        const nowhere = [`// ${name}\n`, `const s = "[[${name}]]";\n`, `// https://example.com/[[${name}]]\n`, `let x = [[${name}]];\n`];
        if (rand() < 0.5) {
          source += pick(positions.slice(0, 2));
          cited += 1;
        } else {
          source += pick(nowhere);
        }
      }
      files['src/a.ts'] = source;
      files['docs/notes.md'] = names.map((name) => `[[${name}]]`).join(' ');
      const report = await cites(files);
      expect(report.findings, source).toEqual([]);
      // A name written twice on one line is one citation; each is on its own line here.
      expect(report.summary.citations, source).toBe(cited);
    }
  });
});

describe('edit distance', () => {
  it('counts an insertion, a deletion, a change and a swap of neighbours as one edit each', () => {
    expect(editDistance('use-postgres', 'use-postgres')).toBe(0);
    expect(editDistance('use-postgre', 'use-postgres')).toBe(1);
    expect(editDistance('use-postgress', 'use-postgres')).toBe(1);
    expect(editDistance('use-postgrex', 'use-postgres')).toBe(1);
    expect(editDistance('use-postgers', 'use-postgres')).toBe(1);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', '')).toBe(3);
    // The restricted distance edits no substring twice: a swap and an insertion between are three.
    expect(editDistance('ca', 'abc')).toBe(3);
  });

  it('counts up to a bound, and past it says one more than the bound', () => {
    expect(editDistance('ab-cd', 'xx-cd', 2)).toBe(2);
    expect(editDistance('ab-cd', 'ba-dc', 2)).toBe(2);
    expect(editDistance('ab-cd', 'xx-xd', 2)).toBe(3);
    expect(editDistance('use-postgres', 'one-grammar', 2)).toBe(3);
    expect(editDistance('abcdef', 'uvwxyz', 0)).toBe(1);
    expect(editDistance('abcdef', 'abcdef', 0)).toBe(0);
  });

  it('offers a name two characters longer or shorter, and none further', async () => {
    const report = await cites({ 'docs/records/use-postgresql.md': '', 'docs/records/use-pg.md': '', 'src/a.ts': '// [[use-postgres]]\n// [[use-p]]\n// [[use-postgresqlxyz]]\n' });
    expect(report.findings.map(({ hint }) => hint)).toEqual([
      'no document under docs/records/{slug}.md is named use-postgres; the nearest is [[use-postgresql]]',
      'no document under docs/records/{slug}.md is named use-p; the nearest is [[use-pg]]',
      'no document under docs/records/{slug}.md is named use-postgresqlxyz, and none is within 2 edits of it',
    ]);
  });

  it('offers near names at a cost that does not grow with the documents times the length of what was cited', async () => {
    // One attempt at a name as long as its line, and one ghost cited on
    // 2,000 lines. Each measured against every document, 1,000 documents
    // took seconds where one took milliseconds; a name of another length is
    // not measured, the measure stops past two edits, and a name is asked once.
    // Letters, as a stem that ends in digits reads as a number.
    const letters = (index: number): string => (index < 26 ? '' : letters(Math.floor(index / 26) - 1)) + String.fromCharCode(97 + (index % 26));
    const files = (documents: number): Record<string, string> => ({
      ...Object.fromEntries(Array.from({ length: documents }, (_, index) => [`docs/records/doc-${letters(index)}.md`, ''])),
      'docs/records/use-postgres.md': '',
      'src/a.ts': `// [[${'a-'.repeat(1 << 16)}a]]\n${'// [[use-postgre]]\n'.repeat(2_000)}`,
    });
    const read = (documents: number) => () => cites(files(documents));
    const check = async (documents: number): Promise<void> => {
      const report = await read(documents)();
      expect(report.summary).toMatchObject({ ghosts: 2_000, malformed: 1 });
      expect(new Set(report.findings.map(({ hint }) => hint)).size).toBe(2);
      expect(report.findings.at(-1)!.hint).toBe('no document under docs/records/{slug}.md is named use-postgre; the nearest is [[use-postgres]]');
    };
    await check(1);
    if (instrumented()) return;
    await check(1_000);
    // One against a thousand documents: twice as long is allowed, and 200 ms
    // for noise and for reading the thousand files.
    const [one, thousand] = (await fastestInTurnAsync(2, read(1), read(1_000))) as [number, number];
    expect(thousand).toBeLessThan(2 * one + 200);
  }, 120_000);

  it('offers exactly the names a measure of each name finds, however the names share their prefixes', () => {
    // Each name within the bound and none beyond it, with its distance as
    // editDistance counts it name by name: names that are prefixes of others
    // or share one, swap a pair, are empty, and are of one length or up to
    // three apart, over an alphabet small enough that they often meet.
    let state = 11;
    const rand = (): number => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    const below = (n: number): number => Math.floor(rand() * n);
    const word = (length: number): string => Array.from({ length }, () => 'ab-c'[below(4)]).join('');
    const vary = (name: string): string => {
      let varied = name;
      for (let edits = below(4); edits > 0; edits -= 1) {
        const at = below(varied.length + 1);
        const kind = below(4);
        if (kind === 0 && at + 1 < varied.length) varied = varied.slice(0, at) + varied[at + 1] + varied[at] + varied.slice(at + 2);
        else if (kind === 1) varied = varied.slice(0, at) + word(1) + varied.slice(at);
        else if (kind === 2) varied = varied.slice(0, at) + varied.slice(at + 1);
        else varied = varied.slice(0, at) + word(1) + varied.slice(at + 1);
      }
      return varied;
    };
    const byName = (a: { name: string }, b: { name: string }): number => comparePaths(a.name, b.name);
    for (let round = 0; round < 600; round += 1) {
      const base = word(below(7));
      const names = new Set<string>();
      for (let count = below(9); count >= 0; count -= 1) {
        const shape = below(3);
        names.add(shape === 0 ? base.slice(0, below(base.length + 1)) : shape === 1 ? vary(base) : word(below(base.length + 4)));
      }
      const list = [...names];
      const wanted = rand() < 0.8 ? vary(list[below(list.length)]!) : word(below(8));
      const bound = round % 4;
      const measured = list
        .map((name) => ({ name, distance: editDistance(wanted, name) }))
        .filter(({ distance }) => distance <= bound)
        .sort(byName);
      expect(namesWithin(nameTries(list), wanted, bound).sort(byName), `${JSON.stringify(wanted)} in ${JSON.stringify(list)} within ${bound}`).toEqual(measured);
    }
  });

  it("offers near names to distinct ghosts of the documents' own length that part from them early at a cost linear in the two", async () => {
    // Every ghost is as long as every document, so the length leaves none
    // out: measured against each document, n ghosts cost n times n measures,
    // and 1,000 took 12 seconds; searched for in a trie of the names, a ghost
    // reaches only the prefixes within two edits of its own, few where it
    // parts from the names early, as each does here. Documents spell
    // their numbers in 0 to 4 and the ghosts in 5 to 9, so no ghost is near a
    // document, but the last, one swap from the first document and two edits
    // from three more.
    const digits = (index: number, from: number): string => [...index.toString(5).padStart(6, '0')].map((digit) => Number(digit) + from).join('');
    const io = (n: number): CitesOptions['io'] =>
      memoryIo(ROOT, {
        ...Object.fromEntries(Array.from({ length: n }, (_, index) => [`docs/records/rule-number-${digits(index, 0)}-of-the-set.md`, ''])),
        'src/a.ts': `${Array.from({ length: n }, (_, index) => `// [[rule-number-${digits(index, 5)}-of-the-sex]]\n`).join('')}// [[rule-number-000000-of-the-ste]]\n`,
      });
    const read = (tree: CitesOptions['io']) => () => cites({}, [RECORDS], { io: tree });
    const [small, large] = [io(12), io(96)];
    const report = await read(small)();
    expect(report.summary).toMatchObject({ ghosts: 13 });
    expect(report.findings[0]!.hint).toBe('no document under docs/records/{slug}.md is named rule-number-555555-of-the-sex, and none is within 2 edits of it');
    expect(report.findings.at(-1)!.hint).toBe('no document under docs/records/{slug}.md is named rule-number-000000-of-the-ste; the nearest are [[rule-number-000000-of-the-set]], [[rule-number-000001-of-the-set]], [[rule-number-000002-of-the-set]]');
    if (instrumented()) return;
    // Eight times the ghosts and the documents: eight times as long is
    // linear, and twice that is allowed. It reads 6, and 38 where each ghost
    // is measured against each document, so the bound is over 2.3 times from
    // either, where noise was seen to add 1.9 times (tests/timing.ts). A run
    // of either size takes a few milliseconds, so each is timed in stretches
    // of three, the fastest of 21 deciding, and a reading over the bound is
    // taken once more.
    const ratio = (): Promise<number> => fastestRatioInTurnAsync(21, 3, read(small), read(large));
    const first = await ratio();
    expect(first < 16 ? first : Math.min(first, await ratio())).toBeLessThan(16);
  }, 120_000);

  it.each([
    ['longer than every document', ['']],
    ['longer than half of the documents and shorter than the rest', ['', '-and-longer']],
  ])('measures no document for a ghost %s by more than two, however long they agree', async (_, ends) => {
    // Every ghost is two edits from every document until near its end, and
    // no document is within two of its length. In a trie that held every
    // length, each ghost walked each document's name to the end. The same
    // ghosts with another tail part from the documents at once: what they
    // cost is reading, so the ghosts that agree must cost no more.
    const tail = 'shared-tail-of-every-name-'.repeat(3).slice(0, 77);
    const other = tail.replaceAll(/[a-z]/g, 'q');
    const io = (cited: string): CitesOptions['io'] =>
      memoryIo(ROOT, {
        ...Object.fromEntries(Array.from({ length: 40 }, (_unused, index) => String.fromCharCode(97 + (index % 20), 97 + Math.floor(index / 20))).flatMap((start) => ends.map((end) => [`docs/records/${start}-${tail}${end}.md`, '']))),
        'src/a.ts': Array.from({ length: 100 }, (_unused, index) => `// [[zz-${cited}-${1_000 + index}]]\n`).join(''),
      });
    const read = (tree: CitesOptions['io']) => () => cites({}, [RECORDS], { io: tree });
    const [apart, alike] = [io(other), io(tail)];
    const report = await read(alike)();
    expect(report.summary).toMatchObject({ ghosts: 100 });
    expect(report.findings.every(({ hint }) => hint!.endsWith('and none is within 2 edits of it'))).toBe(true);
    if (instrumented()) return;
    // The two cost the same, and four times is allowed, over twice what noise
    // was seen to add (tests/timing.ts); walked to the end, they read 9 to 12.
    const ratio = (): Promise<number> => fastestRatioInTurnAsync(21, 3, read(apart), read(alike));
    const first = await ratio();
    expect(first < 4 ? first : Math.min(first, await ratio())).toBeLessThan(4);
  }, 120_000);
});

/**
 * spec-core's conformance vector, read through this tool's own glue: a file
 * under a `{slug}` glob, a file under a `{n}` glob, a heading of a named
 * headings family, and the name scan of a comment. A disagreement with core
 * fails here unless the vector lists it for spec-guard, keyed by its table,
 * its row and the comparison (docs/records/2026-12-13-one-grammar-for-record-names.md
 * in spec-core).
 */
describe("spec-core's conformance vector", () => {
  const listed = (table: VectorException['table'], key: string, aspect: VectorException['aspect']): boolean =>
    RECORD_VECTOR.exception.some((e) => e.tool === 'spec-guard' && e.table === table && e.key === key && e.aspect === aspect);
  const stemOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');

  /** What a {slug} glob over the row's directory makes of the file: its name, or a refusal. */
  async function underSlugGlob(row: VectorStem, declared: boolean): Promise<string | null> {
    const directory = row.path.slice(0, row.path.lastIndexOf('/'));
    const text = declared && row.declaredBy === 'front matter' ? `---\nid: ${stemOf(row.path)}\n---\n` : declared ? `<!-- id: ${stemOf(row.path)} -->\n` : '';
    try {
      const documents = await findNamedFiles({ id: '[[{slug}]]', files: `${directory}/{slug}.md` }, ROOT, memoryIo(ROOT, { [row.path]: text }), true);
      return [...documents.keys()][0]!;
    } catch (error) {
      if (error instanceof CitesError) return null;
      throw error;
    }
  }

  it('names a file under a {slug} glob as core does, with and without its stem declared, apart from the listed refusals', async () => {
    const disagree: string[] = [];
    for (const row of RECORD_VECTOR.stem) {
      const plain = await underSlugGlob(row, false);
      const declared = await underSlugGlob(row, true);
      // Where core reads a whole slug as a number, guard refuses it: a file
      // under a {slug} glob has said it is a name.
      const refusedNumber = plain === null && row.reading === 'numbered' && isSlug(stemOf(row.path));
      if (plain !== row.named || declared !== row.declared || refusedNumber) disagree.push(row.path);
    }
    const excused = RECORD_VECTOR.stem.filter((row) => listed('stem', row.path, 'slug-glob')).map((row) => row.path);
    expect(disagree).toEqual(excused);
    expect(excused.length).toBeGreaterThan(0);
  });

  it('reads the digits core reads under a {n} glob, apart from the listed shapes', async () => {
    const rows = RECORD_VECTOR.stem.filter((row) => row.numberedFiles !== undefined);
    const disagree: string[] = [];
    for (const row of rows) {
      const documents = await findDocuments({ id: 'X-{n}', files: row.numberedFiles! }, ROOT, memoryIo(ROOT, { [row.path]: '' }), true);
      const read = [...documents.values()].flat()[0]?.spelled ?? null;
      const core = row.reading === 'numbered' ? row.number!.digits : null;
      if (read !== core) disagree.push(row.path);
    }
    expect(disagree).toEqual(rows.filter((row) => listed('stem', row.path, 'n-glob')).map((row) => row.path));
    // The rule is tried both ways: rows where the two agree are there too.
    expect(rows.length - disagree.length).toBeGreaterThan(1);
  });

  it('makes a heading a record exactly where core reads its whole text as a slug', async () => {
    for (const row of RECORD_VECTOR.heading) {
      const documents = await findNamedHeadings({ id: '[[{slug}]]', headings: 'docs/rules/*.md' }, ROOT, memoryIo(ROOT, { 'docs/rules/a.md': `## ${row.text}\n` }), true);
      expect(documents.has(row.text), row.text).toBe(row.slug && !listed('heading', row.text, 'slug-glob'));
    }
  });

  it('finds in a comment the spans core finds', () => {
    const syntax = syntaxFor('a.ts', commentTable({}))!;
    for (const row of RECORD_VECTOR.comment) {
      const text = `/*${row.text}*/`;
      const { spans } = namesInComments(text, lexRanges(text, syntax).comments, WIKI);
      const read = spans.map((span) => (span.kind === 'citation' ? { kind: span.kind, written: span.written, name: span.record.name } : { kind: span.kind, written: span.written, why: span.why }));
      expect(read, row.text).toEqual(row.found);
    }
  });
});
