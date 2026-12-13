/**
 * The one reading of a file's stem, and whether a file is a named record.
 *
 * The numbered reading is spec-graph 0.29.0's, moved here unchanged and held
 * to a frozen copy of it (tests/reference/graph-0.29.0-stem.ts), with one
 * rule put in front of it: a stem that opens with a date's shape is never a
 * number. spec-graph read `2026-11-11-vendor-the-checks` as the number 2026, and
 * every dated record of a repository as the same one
 * (docs/records/2026-12-13-one-grammar-for-record-names.md).
 */

import { DATE_SHAPE, isRealDate, isSlug, parseRecordName, type RecordName } from './names.js';

/**
 * Words that number a part, never a family of documents. Spec Kit's
 * `# Phase 0 Research` was PHASE-0 in every feature, and a repository's
 * release notes `v1.2.0.md` were each V-1. Moved from spec-graph.
 */
export const NOT_A_FAMILY_OF_DOCUMENTS: ReadonlySet<string> = new Set(['phase', 'stage', 'sprint', 'week', 'part', 'chapter', 'v']);

/**
 * Directory names that name a family of documents, each mapped to its
 * prefix. A map, because an object answers to more names than it was given:
 * `docs/constructor/` was a family, of no prefix. Moved from spec-graph.
 */
export const FAMILY_DIRECTORIES: ReadonlyMap<string, string> = new Map([
  ['adr', 'ADR'],
  ['adrs', 'ADR'],
  ['architecture-decisions', 'ADR'],
  ['decision-records', 'ADR'],
  ['decisions', 'ADR'],
  ['rfc', 'RFC'],
  ['rfcs', 'RFC'],
  ['kep', 'KEP'],
  ['keps', 'KEP'],
  ['enhancements', 'KEP'],
  ['proposal', 'PROPOSAL'],
  ['proposals', 'PROPOSAL'],
  ['design', 'DESIGN'],
  ['designs', 'DESIGN'],
  ['prd', 'PRD'],
  ['prds', 'PRD'],
  ['spec', 'SPEC'],
  ['specs', 'SPEC'],
]);

/** `ADR-0007`, `KEP 1234`, `rfc2119`: a prefix and a number. */
const PREFIXED_ID = /^([A-Za-z][A-Za-z0-9_]{0,15}?)[\s._-]*(\d{1,6})$/;
/** A bare number, `#` before it or not: `7`, `#0007`. */
const BARE_NUMBER = /^#?(\d{1,6})$/;
/**
 * What a stem opens with when it opens with a prefix and a number and goes on:
 * `kep-1234-foo` -> `kep-1234`. spec-graph's also took the identifier ending
 * the stem, which decided nothing: a stem that is the identifier alone is
 * read whole, and reads the same.
 */
const LEADING_PREFIXED = /^([A-Za-z]{1,15}[\s._-]?\d{1,6})[\s._-]/;
/** What a stem opens with when it opens with a number and goes on: `0007-sharding` -> `0007`. */
const LEADING_BARE = /^(\d{1,6})[\s._-]/;

/** How a file's stem reads: exactly one of these. */
export type StemReading =
  | { readonly kind: 'dated'; readonly date: string; readonly real: boolean; readonly record: RecordName | null }
  | { readonly kind: 'numbered'; readonly prefix: string | null; readonly digits: string; readonly number: number }
  | { readonly kind: 'slug'; readonly record: RecordName }
  | { readonly kind: 'other' };

type Numbered = Extract<StemReading, { kind: 'numbered' }>;

function numbered(prefix: string | null, digits: string): Numbered {
  return { kind: 'numbered', prefix, digits, number: Number.parseInt(digits, 10) };
}

/**
 * The whole text as a prefix and a number, the prefix as written:
 * `ADR-0007`, `KEP 1234`, `rfc2119`. Nothing around it is trimmed.
 */
export function parseNumberedId(text: string): { readonly prefix: string; readonly digits: string; readonly number: number } | null {
  const match = PREFIXED_ID.exec(text);
  if (match === null) return null;
  const digits = match[2]!;
  return { prefix: match[1]!, digits, number: Number.parseInt(digits, 10) };
}

/**
 * The number a stem opens with, as spec-graph 0.29.0 read it: the leading
 * token, or the whole stem where it has none, unless its prefix numbers a
 * part.
 */
function numberOfStem(stem: string): Numbered | null {
  const token = (LEADING_PREFIXED.exec(stem) ?? LEADING_BARE.exec(stem))?.[1] ?? stem;
  const cleaned = token.trim();
  const prefixed = PREFIXED_ID.exec(cleaned);
  if (prefixed !== null) {
    const prefix = prefixed[1]!;
    return NOT_A_FAMILY_OF_DOCUMENTS.has(prefix.toLowerCase()) ? null : numbered(prefix, prefixed[2]!);
  }
  const bare = BARE_NUMBER.exec(cleaned);
  return bare === null ? null : numbered(null, bare[1]!);
}

/**
 * How a file's stem reads, its rules in this order: the shape of a date,
 * which is never a number; a number; a slug; anything else.
 */
export function readStem(stem: string): StemReading {
  if (DATE_SHAPE.test(stem)) {
    const date = stem.slice(0, 10);
    return { kind: 'dated', date, real: isRealDate(date), record: parseRecordName(stem) };
  }
  const number = numberOfStem(stem);
  if (number !== null) return number;
  if (isSlug(stem)) return { kind: 'slug', record: { kind: 'slug', name: stem } };
  return { kind: 'other' };
}

/** Whether a directory's name names a family of documents, in any case: `adrs`, `Decisions`. */
export function isFamilyDirectory(name: string): boolean {
  return FAMILY_DIRECTORIES.has(name.toLowerCase());
}

/** The prefix a document's nearest family directory gives it, or null: `docs/rfcs/adr/0007.md` is an ADR. */
export function familyFromPath(posixPath: string): string | null {
  const segments = posixPath.toLowerCase().split('/');
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    const found = FAMILY_DIRECTORIES.get(segments[i]!);
    if (found !== undefined) return found;
  }
  return null;
}

/**
 * Whether a number's prefix is not the family of the path's directory. A
 * bare number takes its directory's family, so it is never foreign.
 */
export function isForeignNumber(prefix: string | null, posixPath: string): boolean {
  return prefix !== null && prefix.toUpperCase() !== familyFromPath(posixPath);
}

/** A file's own name less its last extension: `docs/records/2026-12-13-x.md` -> `2026-12-13-x`. */
function stemOf(posixPath: string): string {
  const name = posixPath.slice(posixPath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot === -1 ? name : name.slice(0, dot);
}

/**
 * The record a file is named as, or null where it is none.
 *
 * A dated stem names one when it is a whole dated name, and a slug stem
 * always. A stem that reads as a number stays numbered, as it read before
 * names, with one escape: a whole slug whose number is foreign to its
 * directory, `oauth2-login` in `docs/records/`, names itself when the file
 * declares that stem as its `id`. The escape applies exactly where the
 * number is foreign, so a declaration that only repeats the file's name,
 * as Docusaurus writes one, changes nothing: `docs/adr/adr-0001-x.md` with
 * `id: adr-0001-x` stays ADR-0001. `declaredId` is the front matter's `id`
 * or a directive's, never `slug:`, which names a URL segment.
 */
export function recordNameOfFile(posixPath: string, declaredId: string | null): RecordName | null {
  const stem = stemOf(posixPath);
  const reading = readStem(stem);
  if (reading.kind === 'numbered') {
    return declaredId === stem && isSlug(stem) && isForeignNumber(reading.prefix, posixPath) ? { kind: 'slug', name: stem } : null;
  }
  return reading.kind === 'other' ? null : reading.record;
}
