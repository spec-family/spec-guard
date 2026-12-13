/**
 * The one reading of a file's stem and of its title's number, and whether a
 * file is a named record.
 *
 * The numbered readings are spec-graph 0.29.0's, moved here unchanged and
 * held to a frozen copy of them (tests/reference/), with one rule put in
 * front of each. A stem that opens with a date's shape is never a number:
 * spec-graph read `2026-11-11-vendor-the-checks` as the number 2026, and
 * every dated record of a repository as the same one. A title whose whole
 * text is a slug is never a number either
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

/** The families a prefix can name, each once: the family directories' own. */
const DOCUMENT_FAMILIES: ReadonlySet<string> = new Set(FAMILY_DIRECTORIES.values());

/**
 * Whether a number's prefix names no family this module knows. Such a
 * number is what a whole slug like `oauth2-login` reads as, and the one an
 * `id` may take back. A known family's number is that family's wherever its
 * file stands: Docusaurus keeps its decisions in `docs/architecture/` as
 * readily as in `docs/adr/`, and repeats each file's name as its `id`. A
 * bare number takes its directory's family, so it is never foreign.
 */
export function isForeignNumber(prefix: string | null): boolean {
  return prefix !== null && !DOCUMENT_FAMILIES.has(prefix.toUpperCase());
}

/** A file's own name less its last extension: `docs/records/2026-12-13-x.md` -> `2026-12-13-x`. */
function stemOf(posixPath: string): string {
  const name = posixPath.slice(posixPath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot === -1 ? name : name.slice(0, dot);
}

/**
 * What a title opens with when it opens with a prefix and a number:
 * `ADR-0007: Use Postgres` -> `ADR-0007`, `OAuth2 sessions` -> `OAuth2`.
 * spec-graph 0.29.0's reading of an H1, moved here unchanged.
 */
const TITLE_NUMBER = /^\s*([A-Za-z]{1,15}[\s._-]?\d{1,6})\b/;

/**
 * The number a title opens with, as spec-graph 0.29.0 read an H1, unless it
 * numbers a part, `Phase 2`, or the whole title is a slug: `# adr-0007`
 * above `sharding.md` names a rule or a record, and is no number.
 */
export function numberOfTitle(title: string | null): { readonly prefix: string; readonly digits: string; readonly number: number } | null {
  if (title === null || isSlug(title.trim())) return null;
  const token = TITLE_NUMBER.exec(title)?.[1];
  if (token === undefined) return null;
  // Every token the expression takes is a prefix and a number.
  const parsed = parseNumberedId(token)!;
  return NOT_A_FAMILY_OF_DOCUMENTS.has(parsed.prefix.toLowerCase()) ? null : parsed;
}

/** A whole-slug file name read as a number no family this module knows owns. */
export type SlugReadAsNumber = {
  /** The file's stem, a whole slug. */
  readonly name: string;
  /** Where the number was read: the stem, or the title of a stem that holds none. */
  readonly from: 'stem' | 'title';
  readonly prefix: string;
  readonly digits: string;
  readonly number: number;
  /** Whether the file declares its stem as its `id`, which takes the number back and names the file by it: the escape. */
  readonly escaped: boolean;
};

/**
 * The foreign number a file whose stem is a whole slug takes, read without
 * its declaration: the stem's where the stem reads as a number, and the
 * title's where it holds none. spec-graph's `slug-read-as-number` reports
 * it, and an `id` that is the stem takes it back, `escaped`, so the rule and
 * the escape are one answer. Nowhere else does a declaration that repeats
 * the file's name change how it reads: `sprint-12.md` took no number, and
 * `adr-0001-x.md` took a known family's.
 *
 * `title` is the H1 the tool reads a number from, or null where it reads
 * none. `declaredId` is the front matter's `id` or a directive's, never
 * `slug:`, which names a URL segment.
 */
export function slugReadAsNumber(posixPath: string, title: string | null, declaredId: string | null): SlugReadAsNumber | null {
  const stem = stemOf(posixPath);
  const reading = readStem(stem);
  const from = reading.kind === 'numbered' ? 'stem' : 'title';
  // A stem read as a number is named by it, and its title is never read. A
  // stem that is no whole slug has no name for the escape to give.
  const read = reading.kind === 'numbered' ? (isSlug(stem) ? reading : null) : reading.kind === 'slug' ? numberOfTitle(title) : null;
  if (read === null || !isForeignNumber(read.prefix)) return null;
  return { name: stem, from, prefix: read.prefix!, digits: read.digits, number: read.number, escaped: declaredId === stem };
}

/**
 * The record a file is named as by its name, or null where it is none: what
 * a family of named files asks of each file under it.
 *
 * A dated stem names one when it is a whole dated name, and a slug stem
 * always, whatever its title. A stem that reads as a number stays numbered,
 * as it read before names, unless the escape takes the number back
 * (`slugReadAsNumber`): `oauth2-login` in `docs/records/` with
 * `id: oauth2-login`. A stem read as a number has no title read, so none is
 * asked for. A tool that numbers a file asks `slugReadAsNumber` instead,
 * with the title, for the escape and for the rule.
 */
export function recordNameOfFile(posixPath: string, declaredId: string | null): RecordName | null {
  const stem = stemOf(posixPath);
  const reading = readStem(stem);
  if (reading.kind === 'numbered') {
    return slugReadAsNumber(posixPath, null, declaredId)?.escaped === true ? { kind: 'slug', name: stem } : null;
  }
  return reading.kind === 'other' ? null : reading.record;
}
