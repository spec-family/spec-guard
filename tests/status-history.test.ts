/**
 * Where a status is read, as spec-graph reads it (ADR-0010, amended
 * 2026-12-06): a status section read as a history, a value read past the list
 * marker and the struck text that open it, and a table written across. Each
 * withholds only what spec-graph retires, in spec-guard's own words.
 */

import { describe, expect, it } from 'vitest';

import { parseStatus } from '../src/parser.js';

const section = (body: string): ReturnType<typeof parseStatus> => parseStatus(`# ADR-1\n\n## Status\n\n${body}\n\n## Context\n\nWhy.\n`);

describe('a status section read as a history', () => {
  it('is retired by a later paragraph that opens with a retiring word, as adr-tools writes it', () => {
    expect(section('Accepted\n\nSuperseded by [2. Two](0002-two.md)')).toMatchObject({ value: 'superseded', active: false, label: 'Superseded by [2. Two](0002-two.md)' });
  });

  it.each(['Superseded by ADR-2', 'Deprecated', 'Rejected', 'Archived', 'Deferred to Q3'])('is retired by a later %j', (later) => {
    expect(section(`Accepted\n\n${later}`)?.active).toBe(false);
  });

  it('is not withheld by a later draft or proposal, which may yet come into force', () => {
    expect(section('Accepted\n\nProposed: an amendment')?.value).toBe('accepted');
    expect(section('Accepted\n\nDraft of the next step')?.value).toBe('accepted');
  });

  it('keeps a first line that retires the document, whatever follows', () => {
    expect(section('Superseded by ADR-2\n\nAccepted')?.value).toBe('superseded');
  });

  it('reads no retirement into a sentence that mentions one, or a wrapped line that begins with one', () => {
    expect(section('Accepted\n\nThe option deprecated in ADR-2 stays.')?.value).toBe('accepted');
    expect(section('Accepted, with the parts of ADR-2 that are\nsuperseded left as they were.')?.value).toBe('accepted');
  });

  it('reads a list alone to its last entry that begins with a word', () => {
    expect(section('- Proposed\n- Accepted')).toMatchObject({ value: 'accepted', active: true, label: 'Accepted' });
    expect(section('- Accepted\n- Proposed')?.value).toBe('proposed');
    expect(section('* Proposed\n* Accepted')?.value).toBe('accepted');
    expect(section('+ Proposed\n+ Accepted')?.value).toBe('accepted');
    expect(section('-\tProposed\n-\tAccepted')?.value).toBe('accepted');
    // An entry with no word is passed over.
    expect(section('- Proposed\n- 2024-05-01')?.value).toBe('proposed');
  });

  it('is retired by an entry of the list wherever it stands', () => {
    expect(section('- Proposed\n- Accepted\n- Superseded by ADR-2')?.value).toBe('superseded');
    expect(section('- Proposed\n- Superseded by ADR-2\n- Accepted')?.value).toBe('superseded');
  });

  it('reads a history as written oldest first, so a list written newest first reads as its oldest entry', () => {
    expect(section('- Accepted (2024-03-01)\n- Proposed (2024-01-10)')?.value).toBe('proposed');
  });

  it('reads a line under an entry as part of it', () => {
    expect(section('- Accepted\n  superseded wording of ADR-2 is kept')?.value).toBe('accepted');
    // A section of a list alone still, read to its end.
    expect(section('- Proposed\n  at the review\n- Accepted')?.value).toBe('accepted');
  });

  it('reads a section with prose beside the list from its first line', () => {
    expect(section('Accepted\n\n- Proposed earlier')?.value).toBe('accepted');
    expect(section('- Proposed\n\nThe review is next week.')?.value).toBe('proposed');
  });

  it('keeps the document in force where the last entry holds a word spec-guard does not know', () => {
    // spec-graph passes over the entry and reads "Proposed"; spec-guard's rules run.
    expect(section('- Proposed\n- Discussed at the review')).toMatchObject({ value: 'discussed', active: true });
  });
});

describe('a value read past what opens it', () => {
  it('reads past struck text, which is what the status was', () => {
    expect(section('~~Accepted~~ Superseded by ADR-2')).toMatchObject({ value: 'superseded', label: '~~Accepted~~ Superseded by ADR-2' });
    expect(section('~~Proposed~~ Accepted')?.value).toBe('accepted');
    expect(section('~~Proposed~~ ~~Accepted~~ Deprecated')?.value).toBe('deprecated');
    expect(parseStatus('# ADR-1\n\nStatus: ~~Draft~~ Accepted\n')?.value).toBe('accepted');
  });

  it('reads no word where the struck text is never closed', () => {
    expect(section('~~Accepted Superseded')).toBeUndefined();
  });

  it('reads past a list marker in a table cell', () => {
    expect(parseStatus('# ADR-1\n\n| Status | - Draft |\n| --- | --- |\n')).toMatchObject({ value: 'draft', label: 'Draft' });
  });
});

describe('a table written across', () => {
  const table = (header: string, row: string): ReturnType<typeof parseStatus> =>
    parseStatus(`# ADR-1\n\n${header}\n${header.replace(/[^|]+/g, ' --- ')}\n${row}\n\n## Context\n`);

  it('holds the status under its key, with any number of columns', () => {
    expect(table('| Status | Date | Deciders |', '| Deprecated | 2024-01-01 | A, B |')).toMatchObject({ value: 'deprecated', source: 'table' });
    expect(table('| Date | Status |', '| 2024-01-01 | Rejected |')?.value).toBe('rejected');
    expect(table('| Status |', '| Draft |')?.value).toBe('draft');
  });

  it('reads two columns with the key at the left across only where that alone withholds', () => {
    expect(table('| Status | Date |', '| Superseded | 2024-01-01 |')?.value).toBe('superseded');
    // Read as before, a key and its value: in force either way.
    expect(table('| Status | Date |', '| Accepted | 2024-01-01 |')?.active).toBe(true);
    expect(table('| Status | Superseded |', '| Date | 2024-01-01 |')?.value).toBe('superseded');
    // Where both withhold, the key and its value decide, as before.
    expect(table('| Status | Draft |', '| Superseded | 2024-01-01 |')?.value).toBe('draft');
  });

  it.each(['ID', 'ids', 'Ref', 'reference', 'key', 'No', 'number', '#', 'ADR', 'RFC', 'KEP', 'OI', 'Decision', 'spec', 'Specification', '**ADR**'])(
    'reads no register, whose %s column names other documents',
    (name) => {
      expect(table(`| ${name} | Title | Status |`, '| 0001 | One | Superseded |')).toBeUndefined();
      expect(table(`| ${name} | Status |`, '| 0001 | Superseded |')).toBeUndefined();
    },
  );

  it('reads no table of more columns with an empty header, or of two rows', () => {
    expect(table('| Status |  | Note |', '| Superseded | x | y |')).toBeUndefined();
    expect(parseStatus('# ADR-1\n\n| Status | Date | Note |\n| --- | --- | --- |\n| Superseded | 2024 | a |\n| Accepted | 2025 | b |\n')).toBeUndefined();
  });
});

describe('the edges of each reading', () => {
  const table = (header: string, row: string): ReturnType<typeof parseStatus> =>
    parseStatus(`# ADR-1\n\n${header}\n${header.replace(/[^|]+/g, ' --- ')}\n${row}\n\n## Context\n`);

  it('reads an entry past the spaces after its marker', () => {
    expect(section('-   Proposed\n-   Accepted')?.value).toBe('accepted');
  });

  it('reads only struck text that opens the value', () => {
    expect(section('Accepted, with the ~~old~~ wording kept')?.value).toBe('accepted');
  });

  it('reads a section whose first line follows its heading directly', () => {
    expect(parseStatus('# ADR-1\n\n## Status\nAccepted\n\n- Proposed earlier\n')?.value).toBe('accepted');
  });

  it('reads across where the header beside the key holds no status word', () => {
    expect(table('| Status | 2024 |', '| Superseded | x |')?.value).toBe('superseded');
  });

  it('reads no table across that names no status', () => {
    expect(table('| Date | Author | Note |', '| 2024 | A | b |')).toBeUndefined();
    // So a status line after it is still read.
    expect(parseStatus('# ADR-1\n\n| Date | Author | Note |\n| --- | --- | --- |\n| 2024 | A | b |\n\nStatus: Accepted\n')?.value).toBe('accepted');
  });

  it('reads two columns with the key at the right as a key and its value where a row under it names the status', () => {
    expect(parseStatus('# ADR-1\n\n| Note | Status |\n| --- | --- |\n| Status | Superseded |\n| Date | 2024 |\n')?.value).toBe('superseded');
  });
});
