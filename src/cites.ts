/**
 * `spec-guard cites`: the specs a codebase's comments cite, and whether each is
 * still there and still in force. ADR-0017.
 *
 * A comment such as `// ADR-0011: the domain imports no infrastructure` is a
 * claim about the codebase: that a decision exists, and governs this code.
 * When the document is gone, or superseded, the comment sends the next reader
 * to a decision that is not the one in force, and nothing notices - spec-graph
 * reads only Markdown, and a run only the directives. This reads the other
 * side: comment text, as ADR-0006's classifier finds it, for ids a project
 * names.
 *
 * An id is found by a small scanner, never by a regular expression built from
 * the template a project wrote: its literal text, a run of digits, and a word
 * boundary on each side. The digits are a number, so `ADR-7`, `ADR-007` and a
 * file called `0007-x.md` are one document.
 */

import path from 'node:path';

import { commentTable, lexRanges, shebangSyntax, syntaxFor, type CommentSyntax, type CommentTable } from './comments.js';
import { comparePaths, MAX_CONCURRENT_READS, withinSizeLimit } from './engine.js';
import { createExcludeMatcher, createPathMatcher, globBase, isGlob, pathPatternError, toPosix, walkPaths } from './glob.js';
import { nodeIo, type Io } from './io.js';
import { INACTIVE_STATUSES, parseDeclaredId, parseLinkTargets, parseNamedHeadings, parseStatus, parseTitle } from './parser.js';
import { createScope, isBinary, type SkipReason } from './scope.js';
import { decodeDocument, readSpecs, unmatchedSpecs } from './specs.js';
import { lineStarts, locate } from './text.js';
import type { CiteFamily, CiteFamilyReport, CiteFinding, CiteGap, CitesReport, SpecStatus } from './types.js';
import {
  isForeignNumber,
  isSlug,
  makeNameTemplate,
  readStem,
  recordNameOfFile,
  scanNameCitations,
  slugReadAsNumber,
  whyNotARecordName,
  type NameScan,
  type NameTemplate,
} from './vendor/spec-core/records/index.js';

/* ---------------------------------------------------------------- templates */

/** Where the number goes, in an id template and in a file name. */
export const NUMBER = '{n}';

/** An id template, read: the text before the number, and the text after it. */
export interface IdTemplate {
  prefix: string;
  suffix: string;
}

// A letter or digit in any script, or an underscore: what a word boundary
// separates. Fixed here, and never built from anything a project wrote.
const WORD = /^[\p{L}\p{N}_]$/u;

// Both are asked about the character past either end of a text too, which is
// undefined, and neither takes it for a digit or a letter, so there is no end
// of the text to test for first: `test` reads it as the word "undefined",
// which no pattern of one character matches.
function isDigit(char: string | undefined): boolean {
  // Compared as strings, so undefined is no digit either.
  return (char as string) >= '0' && (char as string) <= '9';
}

function isWord(char: string | undefined): boolean {
  return WORD.test(char as string);
}

/** How many times `{n}` occurs in a template. */
function numbers(template: string): number {
  return template.split(NUMBER).length - 1;
}

/**
 * Why an id template cannot be used, or null.
 *
 * The text around `{n}` is literal, and it has to be there: `{n}` alone would
 * make every number in every comment a citation. It may not be a digit where
 * it meets the number, or the two would run together - `A1{n}` would never
 * know where `A1` ended.
 */
export function citeIdError(template: string): string | null {
  const count = numbers(template);
  if (count !== 1) {
    return count === 0
      ? `"${template}" has no ${NUMBER}: an id template says where the number goes, as in ADR-${NUMBER}`
      : `"${template}" has ${NUMBER} more than once, and an id holds one number`;
  }
  const [prefix, suffix] = template.split(NUMBER) as [string, string];
  if (/[{}]/.test(prefix + suffix)) return `"${template}" holds a brace other than ${NUMBER}, and the rest of an id is literal`;
  if (prefix.trim() === '') return `"${template}" has nothing before ${NUMBER}, so every number in every comment would be a citation`;
  if (isDigit(prefix[prefix.length - 1]) || isDigit(suffix[0])) {
    return `"${template}" has a digit beside ${NUMBER}, where it would run into the number`;
  }
  return null;
}

/** An id template, read. Only ever given one `citeIdError` accepted. */
export function parseIdTemplate(template: string): IdTemplate {
  const [prefix, suffix] = template.split(NUMBER) as [string, string];
  return { prefix, suffix };
}

/** A files template, read: the glob that finds the documents, and the name around the number. */
export interface FilesTemplate {
  /** The template with `{n}` read as `*`, taking in a `*` just after it: every path that could be a document. */
  glob: string;
  /** The file name before the number, which is literal. */
  before: string;
  /** The file name after the number, a glob of one segment, or empty. */
  after: string;
}

/**
 * Why a files template cannot be used, or null.
 *
 * The number is read from a document's file name, so `{n}` has to be in the
 * last segment, and what comes before it there has to be literal: that is
 * what says where in `0007-ledger.md` or `rfc-12.md` the number starts.
 */
export function citeFilesError(template: string): string | null {
  const count = numbers(template);
  if (count !== 1) {
    return count === 0
      ? `"${template}" has no ${NUMBER}: a files template says where the number is, as in docs/adr/${NUMBER}-*.md`
      : `"${template}" has ${NUMBER} more than once, and a file name holds one number`;
  }
  const posix = toPosix(template);
  const name = posix.slice(posix.lastIndexOf('/') + 1);
  if (!name.includes(NUMBER)) return `"${template}" has ${NUMBER} in a directory, and the number is read from the file name`;
  const [before, after] = name.split(NUMBER) as [string, string];
  if (isGlob(before)) return `"${template}" has glob syntax before ${NUMBER} in the file name, which has to be literal to say where the number starts`;
  if (isDigit(before[before.length - 1]) || isDigit(after[0])) {
    return `"${template}" has a digit beside ${NUMBER}, where it would run into the number`;
  }
  const error = pathPatternError(numberGlob(posix));
  return error === null ? null : `"${template}": ${error}`;
}

/**
 * A template with its number read as `*`.
 *
 * A `*` just after `{n}` is taken in, since digits and then anything is
 * anything: `{n}*.md`, the shape `deriveFamilies` writes, is `*.md`. Replaced
 * alone, it would be `**.md`, which spec-core refuses, as two stars inside a
 * name are read three ways. A second star after it is still refused.
 */
function numberGlob(posix: string): string {
  return posix.replace(posix.includes(`${NUMBER}*`) ? `${NUMBER}*` : NUMBER, '*');
}

/** A files template, read. Only ever given one `citeFilesError` accepted. */
export function parseFilesTemplate(template: string): FilesTemplate {
  const posix = toPosix(template);
  const name = posix.slice(posix.lastIndexOf('/') + 1);
  const [before, after] = name.split(NUMBER) as [string, string];
  return { glob: numberGlob(posix), before, after };
}

/** A number as a comparable key: its digits without leading zeros, and `0` for none. */
export function numberKey(digits: string): string {
  return digits.replace(/^0+(?=.)/, '');
}

/**
 * The number a document's path gives it under a files template - its digits
 * as the file name spells them - or null when the path is not one of the
 * template's documents.
 *
 * The whole path is matched against the glob, and then the file name is read:
 * the literal text before the number, a run of digits as long as it goes, and
 * a rest that the text after the number must match exactly. So `{n}-*.md`
 * reads `0007` from `0007-x.md`, and nothing from `0007x.md` or `x-0007.md`.
 */
export function documentNumber(template: string): (relativePath: string) => string | null {
  const { glob, before, after } = parseFilesTemplate(template);
  const matches = createPathMatcher(glob);
  const rest = after === '' ? (text: string) => text === '' : createPathMatcher(after);
  return (relativePath) => {
    // A name the glob matched starts with the literal before the number.
    if (!matches(relativePath)) return null;
    const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
    let end = before.length;
    while (isDigit(name[end])) end += 1;
    const digits = name.slice(before.length, end);
    return digits !== '' && rest(name.slice(end)) ? digits : null;
  };
}

/** Where a record's name goes, in an id template and in a file name. */
export const SLUG = '{slug}';

/**
 * Which of three shapes a family has (ADR-0017, amended 2026-12-13): an id
 * with `{n}` and the files that number it; an id with `{slug}` and the files
 * whose names are records; or an id with `{slug}` and the files whose
 * headings of one level are.
 */
export type FamilyShape = 'numbered' | 'named-files' | 'named-headings';

export function shapeOf(family: CiteFamily): FamilyShape {
  if (numbers(family.id) > 0) return 'numbered';
  return family.headings === undefined ? 'named-files' : 'named-headings';
}

/** How many times `{slug}` occurs in a template. */
function slots(template: string): number {
  return template.split(SLUG).length - 1;
}

/**
 * Why a family cannot be used, or null: the configuration's check and the
 * API's, so a caller of `findCitations` meets the refusals a configuration
 * does. Each shape takes only its own keys, so a key written for one shape
 * in another is no family that quietly finds nothing.
 */
export function citeFamilyError(family: CiteFamily): string | null {
  const { id, files, headings, level } = family;
  const numbered = numbers(id) > 0;
  if (numbered && slots(id) > 0) return `"${id}" holds both ${NUMBER} and ${SLUG}, and an id holds a number or a name`;
  if (!numbered && slots(id) === 0) {
    return `"${id}" has no ${NUMBER} and no ${SLUG}: an id template says where the number or the name goes, as in ADR-${NUMBER} or [[${SLUG}]]`;
  }
  if (numbered) {
    if (headings !== undefined || level !== undefined) return `"${id}" has ${NUMBER}, which is read from file names: "headings" and "level" go with a ${SLUG} id`;
    if (files === undefined) return `"${id}" needs "files", the documents it numbers, such as docs/adr/${NUMBER}-*.md`;
    return citeIdError(id) ?? citeFilesError(files);
  }
  const made = makeNameTemplate(id);
  if ('error' in made) return `"${id}": ${made.error}`;
  if (files !== undefined && headings !== undefined) return `"${id}" names its documents by "files" or by "headings", not by both`;
  if (headings !== undefined) {
    if (/[{}]/.test(headings)) return `"${headings}" holds a brace: a headings pattern names the files, and a heading's text is the name`;
    if (level !== undefined && !(Number.isInteger(level) && level >= 1 && level <= 6)) return `"level" is a heading's level, 1 to 6, got ${String(level)}`;
    const error = pathPatternError(headings);
    return error === null ? null : `"${headings}": ${error}`;
  }
  if (level !== undefined) return `"level" goes with "headings", and "${id}" names its documents by "files"`;
  if (files === undefined) return `"${id}" needs "files", such as docs/records/${SLUG}.md, or "headings", such as docs/rules/*.md`;
  return namedFilesError(files);
}

/**
 * Why a named files template cannot be used, or null: `{slug}` once, as the
 * whole file name less one extension, which is literal. The name is the
 * file's stem, as spec-core reads it, so no more of the file name can stand
 * beside it.
 */
function namedFilesError(template: string): string | null {
  const posix = toPosix(template);
  const name = posix.slice(posix.lastIndexOf('/') + 1);
  if (slots(posix) !== 1 || !name.startsWith(SLUG) || !/^\.[^./{}]+$/.test(name.slice(SLUG.length)) || isGlob(name.slice(SLUG.length))) {
    return `"${template}" has to end in ${SLUG} and one literal extension, as in docs/records/${SLUG}.md, since a record's name is its file's whole stem`;
  }
  if (/[{}]/.test(posix.slice(0, -name.length))) return `"${template}" holds a brace before its file name`;
  const error = pathPatternError(namedGlob(posix));
  return error === null ? null : `"${template}": ${error}`;
}

/** A named files template with its name read as `*`. */
function namedGlob(posix: string): string {
  return posix.replace(SLUG, '*');
}

/* ------------------------------------------------------------------ scanner */

/** One id found in text: which template, where, the number, and how it was written. */
export interface Citation {
  /** Index of the template in the list the scanner was given. */
  family: number;
  /** Offset of the id's first character. */
  start: number;
  end: number;
  /** The number, as `numberKey` writes it. */
  number: string;
  /** The id as written. */
  written: string;
}

/**
 * Every id in a text, in order of position; the ids of one template before
 * another's where two begin at one place.
 *
 * For each template: its literal prefix, then a run of digits, then its
 * suffix, with no letter, digit or underscore running into either end - so
 * `XADR-1` and `ADR-12a` are not `ADR-{n}` citations, and `ADR-12.` is. The
 * whole text is read, once per template; which ids lie in a comment is
 * `inComments`'s question.
 */
export function scanCitations(text: string, templates: readonly IdTemplate[]): Citation[] {
  const found: Citation[] = [];
  templates.forEach(({ prefix, suffix }, family) => {
    const needsBoundaryBefore = isWord(prefix[0]);
    for (let at = text.indexOf(prefix); at !== -1; at = text.indexOf(prefix, at + 1)) {
      if (needsBoundaryBefore && isWord(text[at - 1])) continue;
      const digitsStart = at + prefix.length;
      let digitsEnd = digitsStart;
      while (isDigit(text[digitsEnd])) digitsEnd += 1;
      if (digitsEnd === digitsStart || !text.startsWith(suffix, digitsEnd)) continue;
      const end = digitsEnd + suffix.length;
      if (isWord(text[end - 1]) && isWord(text[end])) continue;
      found.push({ family, start: at, end, number: numberKey(text.slice(digitsStart, digitsEnd)), written: text.slice(at, end) });
    }
  });
  // Stable, so ids at one place keep the order of their templates.
  return found.sort((a, b) => a.start - b.start);
}

/** Words whose `'s` is `is` or `us` rather than a possessive: `it's ADR-7` is this project's. */
const CONTRACTED: ReadonlySet<string> = new Set(['it', 'that', 'this', 'there', 'here', 'what', 'who', 'where', 'how', 'when', 'why', 'he', 'she', 'let']);

/** The characters a name before an id is made of: a project's, a package's, a repository's. */
// mutation-equivalent next-line Regex `/^[\p{L}\p{N}_\-/'’]$/u` -> `/[\p{L}\p{N}_\-/'’]$/u`: it is tested on one character or none, where the anchors read nothing
// mutation-equivalent next-line Regex `/^[\p{L}\p{N}_\-/'’]$/u` -> `/^[\p{L}\p{N}_\-/'’]/u`: it is tested on one character or none, where the anchors read nothing
const NAME = /^[\p{L}\p{N}_\-/'’]$/u;

/** What comes just before an id that is part of a path, an anchor or a query. */
const LINKED: ReadonlySet<string> = new Set(['/', '#', '=', '?']);

/**
 * Whether a place in a text is after a `://` with no whitespace between: in
 * a URL, whatever comes just before it. Asked of places in order, each no
 * earlier than the last, as a scan finds them, and read forward only, so the
 * questions of a whole file read it once: walked back to the whitespace from
 * each place, a comment of ids with none between them was read once per id.
 */
export function urlReader(text: string): (start: number) => boolean {
  // A `://` ends at the third character at the earliest, and whitespace
  // before it only says what is already so, that no URL has begun.
  let at = 2;
  let linked = false;
  return (start) => {
    for (; at < start; at += 1) {
      if (/\s/.test(text[at]!)) linked = false;
      else if (text.startsWith('://', at - 2)) linked = true;
    }
    return linked;
  };
}

/**
 * `urlReader`'s answer for one place, read back from it to the whitespace
 * before it. A caller that asks of one id at a time, with no reader of its
 * own, was given a new reader for each, which read the text from its start:
 * once per id, so a spaced comment of 128 KiB took seconds where it takes
 * milliseconds. Walked back, each id reads only the run of text it ends.
 */
function urlBefore(text: string, start: number): boolean {
  let begin = start;
  while (begin > 0 && !/\s/.test(text[begin - 1]!)) begin -= 1;
  return text.slice(begin, start).includes('://');
}

/**
 * Whether an id is qualified by another owner, and so names that owner's
 * document rather than one of this project's.
 *
 * `spec-core's ADR-0005`, `spec-graph ADR-0017`, `its ADR-0012` and
 * `org/repo ADR-9` each cite a document in another repository, which only has
 * the same number as one here by coincidence: read as this project's, it is a
 * ghost when the number is not used here, and quietly the wrong document when
 * it is. So the word just before an id - past one run of spaces - is read,
 * and the id is another owner's when that word is a possessive (`'s`, `its`,
 * `their`) or a name with a `-` or `/` inside it. `see ADR-7`, `per ADR-7`,
 * `(ADR-7)`, `e.g. ADR-7` and `it's ADR-7` are this project's. What that
 * costs is a hyphenated word used as an ordinary one, `re-read ADR-7`, which
 * is read as a qualifier and not checked: a citation missed, rather than one
 * reported that is not wrong.
 *
 * An id in a link is another owner's too: one just after a `/`, `#`, `=` or
 * `?`, which is a path, an anchor or a query, or in a run of text holding
 * `://`. `https://github.com/org/repo/blob/main/docs/adr/ADR-0042.md` names a
 * document wherever that repository keeps it, and `docs/ADR-0099.html` a page
 * built from one - neither is a document this template finds. A scan passes
 * one `urlReader` of the text as `inUrl` for all of its ids, in order; a
 * caller that passes none is answered from the text before the id alone,
 * back to the whitespace: of a text with none, all of it, for each id.
 */
export function qualified(text: string, start: number, inUrl: (start: number) => boolean = (at) => urlBefore(text, at)): boolean {
  if (LINKED.has(text[start - 1]!) || inUrl(start)) return true;
  // Neither loop needs to stop at the start of the text: before it the
  // spaces read undefined, which is no space, and the name reads `charAt`'s
  // empty string, which is no character of a name, whatever a mutant makes
  // of `NAME`'s anchors.
  let end = start;
  while (text[end - 1] === ' ' || text[end - 1] === '\t') end -= 1;
  if (end === start) return false;
  let begin = end;
  while (NAME.test(text.charAt(begin - 1))) begin -= 1;
  const word = text.slice(begin, end);
  if (/^(?:its|their)$/i.test(word)) return true;
  // Without its `^` the pattern reads the same words, an equivalent mutant: a
  // name holds no line terminator, so `.*` reaches back to its first character
  // from wherever a match could start.
  const possessive = /^(.*\p{L})['’]s$/u.exec(word);
  if (possessive !== null && !CONTRACTED.has((possessive[1] as string).toLowerCase())) return true;
  return /\p{L}[-/]\p{L}/u.test(word);
}

/**
 * The citations that lie wholly inside a comment. Both lists are in order of
 * position, so one walk through each answers every question: the file is
 * searched once for each template, rather than once per comment - which on a
 * file of many comments and no citations would search to its end each time.
 */
export function inComments<T extends { start: number; end: number }>(citations: readonly T[], comments: ReadonlyArray<readonly [number, number]>): T[] {
  const kept: T[] = [];
  let index = 0;
  for (const citation of citations) {
    while (index < comments.length && (comments[index] as readonly [number, number])[1] <= citation.start) index += 1;
    const comment = comments[index];
    if (comment !== undefined && comment[0] <= citation.start && citation.end <= comment[1]) kept.push(citation);
  }
  return kept;
}

/**
 * The names and the attempted names a template finds in a text's comments,
 * and how many lie in a URL, which are left out.
 *
 * A name in a citation's shape is the project's own: dev-method writes
 * `[[slug]]` for its own records, so no word before it makes it another
 * owner's, as `qualified` reads one before an id, and `re-read [[x-y]]`,
 * `//[[x-y]]` and `#[[x-y]]` are citations. One in a URL is a page's.
 *
 * Each comment is scanned alone, from its opener to its end. A scan of the
 * whole text goes on from the end of each span it finds, so a span opened in
 * a string, `"[[a-b|"`, ran to the first `]]` after it on the line and
 * hid a citation in the comment that followed. The comments together are no
 * longer than the text, so this reads it once too.
 */
export function namesInComments(text: string, comments: ReadonlyArray<readonly [number, number]>, template: NameTemplate): { spans: NameScan[]; linked: number } {
  const inUrl = urlReader(text);
  const spans: NameScan[] = [];
  let linked = 0;
  for (const [from, to] of comments) {
    for (const span of scanNameCitations(text.slice(from, to), template)) {
      const placed = { ...span, start: from + span.start, end: from + span.end };
      if (inUrl(placed.start)) linked += 1;
      else spans.push(placed);
    }
  }
  return { spans, linked };
}

/* ---------------------------------------------------------------- documents */

/**
 * Words that retire a document for anyone citing it.
 *
 * ADR-0010's closed list, less the two that mean "not yet": a proposal cited
 * from the code that implements it is how a proposal gets built. One list, so
 * a word added to it reaches this too.
 */
const NOT_YET: ReadonlySet<string> = new Set(['draft', 'proposed']);

export function isStale(status: string | undefined): boolean {
  // A document with no status is in no list, so there is nothing to test first.
  return INACTIVE_STATUSES.has(status as string) && !NOT_YET.has(status as string);
}

/** A document of a family, as a citation needs to know it. */
export interface CitedDocument {
  /** Root-relative path. */
  file: string;
  /** The number as its file name spells it, `0007`, or the record's name. */
  spelled: string;
  /** The 1-based line of a named heading. */
  line?: number;
  title?: string;
  status?: SpecStatus;
}

/**
 * A family, ready to look up: its templates, and its documents by number,
 * or by name. A named family's template is `names` as well, the one its
 * scan is made with.
 */
export interface ResolvedFamily extends CiteFamily {
  source: 'config' | 'derived';
  shape: FamilyShape;
  template: IdTemplate;
  names?: NameTemplate;
  documents: Map<string, CitedDocument[]>;
}

/** The id a family writes for a document: `ADR-0007`. */
function idOf(family: Pick<ResolvedFamily, 'template'>, spelled: string): string {
  return `${family.template.prefix}${spelled}${family.template.suffix}`;
}

/** Reads files in batches of the engine's read limit, as `readSpecs` does, keeping each failure. */
async function readAll(io: Io, files: readonly string[]): Promise<Array<Buffer | Error>> {
  const read: Array<Buffer | Error> = [];
  while (read.length < files.length) {
    const batch = files.slice(read.length, read.length + MAX_CONCURRENT_READS);
    read.push(...(await Promise.all(batch.map((file) => io.readFile(file).catch((error: unknown) => error as Error)))));
  }
  return read;
}

/**
 * The documents a files template names, by number.
 *
 * Walked from the template's literal base, skipping what a run skips. The
 * project's `exclude` is not applied: it says what no rule reads, and a
 * document it leaves out of the rules still exists to be cited. A document
 * that cannot be read is still a document, with no status. `slugFiles` are
 * the files templates of the project's named files families, none when absent.
 */
export async function findDocuments(family: CiteFamily, root: string, io: Io, defaultSkips: boolean, slugFiles?: readonly string[]): Promise<Map<string, CitedDocument[]>> {
  const numberOf = documentNumber(family.files!);
  const named = slugFiles?.map((files) => createPathMatcher(namedGlob(toPosix(files)))) ?? [];
  const found: Array<{ file: string; absolute: string; spelled: string }> = [];
  for (const entry of await walkGlob(parseFilesTemplate(family.files!).glob, root, io, defaultSkips)) {
    const spelled = numberOf(entry.file);
    // A stem with a date's shape names its record by the date: its digits are
    // a year, and every record of one year was read as one document (D8).
    if (spelled !== null && readStem(stemOf(entry.file)).kind !== 'dated') found.push({ ...entry, spelled });
  }
  const documents = new Map<string, CitedDocument[]>();
  for (const [index, text] of (await readTexts(io, found)).entries()) {
    const { file, spelled } = found[index]!;
    // A file that declares its whole-slug stem as its id, where the stem or
    // the title, read without that id, takes a foreign number - one of no
    // known family's prefix - has said it is a name, and is no document of
    // a number (V2), where a named files family reads it as one.
    // Elsewhere the id is no escape: Docusaurus writes `id:` too, and a
    // project that names no records reads its numbers as 0.36.0 did.
    if (named.some((matches) => matches(file)) && slugReadAsNumber(file, parseTitle(text) ?? null, parseDeclaredId(text))?.escaped === true) continue;
    const key = numberKey(spelled);
    documents.set(key, [...(documents.get(key) ?? []), { file, spelled, title: parseTitle(text), status: parseStatus(text) }]);
  }
  return documents;
}

/** The files under a glob, walked from its literal base, skipping what a run skips. */
async function walkGlob(glob: string, root: string, io: Io, defaultSkips: boolean): Promise<Array<{ file: string; absolute: string }>> {
  const { base } = globBase(glob);
  const matches = createPathMatcher(glob);
  const found: Array<{ file: string; absolute: string }> = [];
  for await (const entry of walkPaths(path.resolve(root, base), { io, scope: createScope(defaultSkips) })) {
    const file = base === '' ? entry.relativePath : `${base}/${entry.relativePath}`;
    if (matches(file)) found.push({ file, absolute: entry.absolutePath });
  }
  return found;
}

/**
 * Each file's text. A document that cannot be read is still a document, read
 * as one with no title, no status and no front matter, which the empty text is.
 */
async function readTexts(io: Io, files: ReadonlyArray<{ absolute: string }>): Promise<string[]> {
  const sources = await readAll(io, files.map(({ absolute }) => absolute));
  // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: a text with no heading, no status and no front matter reads as the empty one does
  return sources.map((source) => (source instanceof Error ? '' : decodeDocument(source).text));
}

/** A file's own name less its last extension, as spec-core reads a stem. */
function stemOf(file: string): string {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot === -1 ? name : name.slice(0, dot);
}

/**
 * The records a named files template finds, by name.
 *
 * A file under it whose stem names no record is refused rather than left out:
 * a citation of it would be a ghost with nothing to say why. One that reads
 * as a number may name itself with its front matter's `id`, where its number
 * is foreign to its directory.
 */
export async function findNamedFiles(family: CiteFamily, root: string, io: Io, defaultSkips: boolean): Promise<Map<string, CitedDocument[]>> {
  const found = await walkGlob(namedGlob(toPosix(family.files!)), root, io, defaultSkips);
  const documents = new Map<string, CitedDocument[]>();
  for (const [index, text] of (await readTexts(io, found)).entries()) {
    const { file } = found[index]!;
    const name = recordNameOfFile(file, parseDeclaredId(text));
    if (name === null) throw new CitesError(unnamedFile(file, family.files!));
    documents.set(name.name, [...(documents.get(name.name) ?? []), { file, spelled: name.name, title: parseTitle(text), status: parseStatus(text) }]);
  }
  return documents;
}

/** Why a file under a named files template names no record, and what to do. */
function unnamedFile(file: string, files: string): string {
  const stem = stemOf(file);
  const reading = readStem(stem);
  if (reading.kind !== 'numbered') {
    return `${file} is under ${files} and names no record: its name holds ${whyNotARecordName(stem)!}; rename it, or move it out of ${files}`;
  }
  const read = reading.prefix === null ? `the number ${reading.digits}` : `${reading.prefix.toUpperCase()}-${reading.digits}`;
  return isSlug(stem) && isForeignNumber(reading.prefix)
    ? `${file} reads as ${read}: write "id: ${stem}" in its front matter, or move it out of ${files}`
    : `${file} reads as ${read}, a numbered document; move it out of ${files}`;
}

/** The level a named headings family reads when it names none: a section of a document. */
export const DEFAULT_HEADING_LEVEL = 2;

/**
 * The records a named headings template finds, by name: each ATX heading of
 * its level whose whole text is a slug, outside code, in each file under it.
 * Its status is its section's (`parseNamedHeadings`).
 */
export async function findNamedHeadings(family: CiteFamily, root: string, io: Io, defaultSkips: boolean): Promise<Map<string, CitedDocument[]>> {
  const found = await walkGlob(toPosix(family.headings!), root, io, defaultSkips);
  const level = family.level ?? DEFAULT_HEADING_LEVEL;
  const documents = new Map<string, CitedDocument[]>();
  for (const [index, text] of (await readTexts(io, found)).entries()) {
    const { file } = found[index]!;
    for (const { name, line, status } of parseNamedHeadings(text, level)) {
      documents.set(name, [...(documents.get(name) ?? []), { file, spelled: name, line, title: name, status }]);
    }
  }
  return documents;
}

/* ----------------------------------------------------------------- defaults */

/** The extensions Markdown is written in, which spec-graph reads and this does not. */
const MARKDOWN = new Set(['.md', '.markdown', '.mdx']);

/**
 * The families a project's specs imply, when it names none.
 *
 * A directory of spec files whose names begin with a number is a numbered
 * series, and a series whose documents all title themselves with one id and
 * that same number - `# ADR-0007: ...` in `0007-x.md` - says how it is cited.
 * Anything short of that is not guessed at: a series whose titles disagree, or
 * do not begin with an id, gets a note saying to configure `cites`. A file is
 * a member only where spec-core reads its stem as a number, so a dated record,
 * `2026-12-13-x.md`, is none, and no longer keeps its directory from being
 * read as a series (D9).
 */
export function deriveFamilies(documents: ReadonlyArray<{ file: string; title?: string }>): { families: CiteFamily[]; notes: string[] } {
  const series = new Map<string, Array<{ name: string; digits: string; title?: string }>>();
  for (const { file, title } of documents) {
    const slash = file.lastIndexOf('/');
    const name = file.slice(slash + 1);
    const digits = /^[0-9]+/.exec(name)?.[0];
    if (digits === undefined || readStem(stemOf(file)).kind !== 'numbered') continue;
    const directory = file.slice(0, Math.max(slash, 0));
    series.set(directory, [...(series.get(directory) ?? []), { name, digits, title }]);
  }

  const families: CiteFamily[] = [];
  const notes: string[] = [];
  for (const [directory, members] of [...series].sort(([a], [b]) => comparePaths(a, b))) {
    const prefixes = new Set(
      members.map(({ digits, title }) => {
        const titled = /^([A-Za-z]+-)([0-9]+)(?![0-9A-Za-z_])/.exec(title ?? '');
        return titled !== null && numberKey(titled[2] as string) === numberKey(digits) ? (titled[1] as string) : null;
      }),
    );
    const where = directory === '' ? 'the root' : directory;
    // A series has a member, so the set has at least one entry.
    const found = [...prefixes];
    const prefix = found[0] as string | null;
    if (prefixes.size !== 1 || prefix === null) {
      notes.push(
        `${where} holds numbered specs whose titles do not all begin with one id and their own number, such as ADR-0001 in 0001-x.md, so how they are cited is not guessed; name them in "cites" to check citations of them`,
      );
      continue;
    }
    const extensions = new Set(members.map(({ name }) => path.posix.extname(name)));
    const [extension] = extensions;
    const glob = `${directory === '' ? '' : `${directory}/`}${NUMBER}*${extensions.size === 1 ? (extension as string) : ''}`;
    families.push({ id: `${prefix}${NUMBER}`, files: glob });
  }
  return { families, notes };
}

/* --------------------------------------------------------------------- scan */

export interface CitesOptions {
  /** Absolute root. */
  root: string;
  /** The spec globs: the files left out of the scan, and where families are derived from. */
  patterns: readonly string[];
  /** The families to look for; derived from the specs when absent. */
  families?: readonly CiteFamily[];
  /** Root-relative paths to read the comments of; the whole root when absent. */
  paths?: readonly string[];
  /** The project's exclusions, left out of the scan. */
  exclude?: readonly string[];
  /** Skip `.git`, `.hg`, `.svn` and `node_modules`, as a run does. */
  defaultSkips?: boolean;
  /** A file's comment syntax, by extension or file name, as a run reads it (ADR-0006). */
  comments?: Readonly<Record<string, string>>;
  /** A stale citation is an error, and so is a file whose comments could not all be read. */
  strict?: boolean;
  io?: Io;
}

/** A configuration no answer can be trusted under: the report is not written, and the command exits 2. */
export class CitesError extends Error {}

/** The nearest ids a family has on either side of a number: what a typo most likely meant. */
function nearest(family: ResolvedFamily, number: string): string[] {
  const wanted = BigInt(number);
  // Numbers as big as a comment writes them, so compared as BigInt; the
  // difference's sign is all a sort needs, and Number keeps it.
  const values = [...family.documents.keys()].map((key) => BigInt(key)).sort((a, b) => Number(a - b));
  // The cited number is no document's, so nothing equals it.
  const sides = [values.filter((value) => value < wanted).pop(), values.find((value) => value > wanted)];
  return sides
    .filter((side) => side !== undefined)
    .map((side) => idOf(family, ((family.documents.get(side.toString()) as CitedDocument[])[0] as CitedDocument).spelled));
}

/**
 * The names a union holds at most two edits from a name, the nearest first:
 * what a typo most likely meant. Asked once a name in a run, as a name is
 * often cited on many lines, and searched for in tries of the union's names,
 * one for each length, built on the first name asked. Only the lengths
 * within two of the name's are searched: an attempt at a name can be as long
 * as its line, and no name of another length is two edits away. Measured
 * against each document of those lengths in turn, distinct ghosts each cost
 * the documents times the square of the name; `namesWithin` says what the
 * tries make of that.
 */
function nearestNames(union: NameUnion, wanted: string): string[] {
  const known = union.near.get(wanted);
  // mutation-equivalent next-line ConditionalExpression `known !== undefined` -> `false`: a cache, which answers as the measure it saves would
  if (known !== undefined) return known;
  union.tries ??= nameTries(union.documents.keys());
  const near = namesWithin(union.tries, wanted, NEAR_EDITS)
    .sort((a, b) => a.distance - b.distance || comparePaths(a.name, b.name))
    .slice(0, NEAR_NAMES)
    .map(({ name }) => name);
  // mutation-equivalent next-line CallExpression `union.near.set(wanted, near);` -> `;`: a cache, which answers as the measure it saves would
  union.near.set(wanted, near);
  return near;
}

/** A trie of names of one length: the names that share a prefix share the measure of it. */
export interface NameTrie {
  /** The node each next character leads to. */
  next: Map<string, NameTrie>;
  /** The name that ends here, where one does. */
  name: string | undefined;
}

/**
 * The tries of some names, by length, in UTF-16 units, as `editDistance`
 * reads a name. One trie for all, with the shortest and the longest name
 * kept on each node, would still open a path that names both shorter and
 * longer than the one asked for share, and measure it to its end for none.
 */
export function nameTries(names: Iterable<string>): Map<number, NameTrie> {
  const tries = new Map<number, NameTrie>();
  for (const name of names) {
    const root: NameTrie = tries.get(name.length) ?? { next: new Map(), name: undefined };
    tries.set(name.length, root);
    let node = root;
    for (let at = 0; at < name.length; at += 1) {
      const character = name[at]!;
      let child = node.next.get(character);
      if (child === undefined) {
        child = { next: new Map(), name: undefined };
        node.next.set(character, child);
      }
      node = child;
    }
    node.name = name;
  }
  return tries;
}

/**
 * Every name of some tries at most `bound` edits from `wanted`, with its
 * distance as `editDistance` counts it, in no order. Only the tries of names
 * at most `bound` longer or shorter than `wanted` are walked, as no other
 * holds one.
 *
 * Each node's row is `editDistance`'s for the name its path spells, against
 * each prefix of `wanted`, and a child's row is made from its parent's and,
 * for a swap, its grandparent's. Only the cells at most `bound` from the
 * diagonal are made, as no other can hold `bound` or less: cell `k` of a row
 * at depth `d` is the prefix of `wanted` of length `d - bound + k`. One
 * outside the row, or before the start of `wanted`, reads as `bound + 1`,
 * and one past its end is measured as if `wanted` went on in characters no
 * name holds: never less than the end's own, so it keeps no path open the end
 * would not. As no row's least cell is less than its parent's, a row whose
 * every cell exceeds the bound ends its path.
 *
 * So the nodes visited are the prefixes of those names that are within the
 * bound of a prefix of `wanted`: few where `wanted` parts from the names
 * early. Where it stays within the bound of many names until near their end,
 * they are nearly all the units of those names, and each name asked for costs
 * the documents times its length, at five cells a unit. Measured one by one,
 * in whole rows, it cost them times the square of its length.
 */
export function namesWithin(tries: ReadonlyMap<number, NameTrie>, wanted: string, bound: number): Array<{ name: string; distance: number }> {
  const width = 2 * bound + 1;
  const over = bound + 1;
  const found: Array<{ name: string; distance: number }> = [];
  const root = Array.from({ length: width }, (_, k) => (k < bound ? over : k - bound));
  // The root's children have no grandparent, so a swap read there finds
  // every cell beyond the bound.
  const none = Array.from({ length: width }, () => over);
  const stack: Array<{ node: NameTrie; depth: number; character: string | undefined; row: number[]; before: number[] }> = [];
  for (let length = wanted.length - bound; length <= wanted.length + bound; length += 1) {
    const trie = tries.get(length);
    if (trie !== undefined) stack.push({ node: trie, depth: 0, character: undefined, row: root, before: none });
  }
  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    const { node, depth, character, row, before } = frame;
    if (node.name !== undefined) {
      // A name ends at its trie's length, so the end of `wanted` is in its row.
      const distance = row[wanted.length - depth + bound]!;
      if (distance <= bound) found.push({ name: node.name, distance });
    }
    for (const [next, child] of node.next) {
      const cells: number[] = [];
      for (let k = 0; k < width; k += 1) {
        const i = depth + 1 - bound + k;
        let best = Math.min((row[k + 1] ?? over) + 1, (cells[k - 1] ?? over) + 1, row[k]! + (wanted[i - 1] === next ? 0 : 1));
        if (wanted[i - 1] === character && wanted[i - 2] === next) best = Math.min(best, before[k]! + 1);
        cells.push(best);
      }
      // mutation-equivalent next-line ConditionalExpression `Math.min(...cells) <= bound` -> `true`: a path whose row exceeds the bound only ever exceeds it, so its names are left out by their distance; only the time differs
      if (Math.min(...cells) <= bound) stack.push({ node: child, depth: depth + 1, character: next, row: cells, before: row });
    }
  }
  return found;
}

/** How far a name may be from one cited to be offered for it, and how many are offered. */
const NEAR_EDITS = 2;
const NEAR_NAMES = 3;

/**
 * The edits that turn one text into another, a swap of two neighbours
 * counting as one (Damerau's restricted distance): the typos a name is
 * written with. Past `bound`, one more than it: no row's least cell is
 * less than the one before's, so a row whose every cell exceeds the bound
 * ends the count. `namesWithin` counts as this does for all the names of
 * its tries at once; this is the same measure for one name, which it is held to.
 */
export function editDistance(a: string, b: string, bound = Number.POSITIVE_INFINITY): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  // The row before `previous`, read for a swap only, which the first row and
  // column cannot hold: `a[-1]` and `b[-1]` are no character.
  let before = previous;
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, before[j - 2]! + 1);
      current.push(best);
    }
    if (current.every((cell) => cell > bound)) return bound + 1;
    before = previous;
    previous = current;
  }
  return previous[b.length]!;
}

/** A document, and the family it was found in. */
interface Located {
  family: number;
  document: CitedDocument;
}

/** What a successor is looked for in: every family, its numbered ones apart, and every document by its file. */
interface Lookup {
  families: readonly ResolvedFamily[];
  numbered: readonly number[];
  byFile: ReadonlyMap<string, readonly Located[]>;
}

/**
 * What a stale document's status line points to, in order: each id of a
 * numbered family, the document it names or null where it names none; and
 * each link whose destination is a document of any family, resolved from the
 * stale document's directory, its `#anchor` against the headings of a
 * named headings family. A link to anything else points nowhere, and is no
 * pointer: a label links to pages and issues too.
 */
function pointers(label: string, from: string, lookup: Lookup): Array<Located | null> {
  const found: Array<{ at: number; to: Located | null }> = scanCitations(
    label,
    lookup.numbered.map((index) => lookup.families[index]!.template),
  ).map((citation) => {
    const family = lookup.numbered[citation.family]!;
    const [document] = lookup.families[family]!.documents.get(citation.number) ?? [];
    return { at: citation.start, to: document === undefined ? null : { family, document } };
  });
  for (const link of parseLinkTargets(label)) {
    const to = linked(link.target, from, lookup.byFile);
    if (to !== undefined) found.push({ at: link.start, to });
  }
  return found.sort((a, b) => a.at - b.at).map(({ to }) => to);
}

/** The document a link's destination names, from the file it is written in, or undefined. */
function linked(target: string, from: string, byFile: ReadonlyMap<string, readonly Located[]>): Located | undefined {
  const parts = target.split('#', 2);
  const where = parts[0]!;
  const anchor = parts[1];
  // From the root of a repository or of a site: neither is where the
  // document is. A URL resolves to no file of the tree, so it names nothing.
  if (where.startsWith('/')) return undefined;
  const file = where === '' ? from : path.posix.normalize(path.posix.join(path.posix.dirname(from), where));
  const documents = byFile.get(file) ?? [];
  return documents.find(({ document }) => document.spelled === anchor) ?? documents.find(({ document }) => document.line === undefined);
}

/** Where a stale document's status line points, followed until a document in force, or null. */
function successorOf(start: Located, lookup: Lookup): { id: string; chain: string[] } | null {
  const seen = new Set([start.document]);
  const chain: string[] = [];
  let current = start.document;
  for (;;) {
    // Only a stale document is followed, and a stale document has a status.
    const next = pointers(current.status!.label, current.file, lookup).find((to) => to === null || !seen.has(to.document));
    if (next === undefined || next === null) return null;
    seen.add(next.document);
    const id = idOf(lookup.families[next.family]!, next.document.spelled);
    chain.push(id);
    if (!isStale(next.document.status?.value)) return { id, chain };
    current = next.document;
  }
}

/**
 * Reads the comments of every source file in scope and reports each citation
 * of a document that does not exist or is no longer in force.
 *
 * Throws `CitesError` when the answer could not be trusted: a family whose
 * files match no document, which would make every citation of it a ghost.
 */
export async function findCitations(options: CitesOptions): Promise<CitesReport> {
  const startedAt = performance.now();
  const io = options.io ?? nodeIo;
  const root = options.root;
  const defaultSkips = options.defaultSkips ?? true;
  // Checked as a run checks it, and refused as a configuration that cannot be
  // read is: a comment it would misread is a citation counted or lost.
  let comments: CommentTable;
  try {
    comments = commentTable(options.comments ?? {});
  } catch (error) {
    throw new CitesError(`comments: ${(error as Error).message}`);
  }
  const exclude = [...(options.exclude ?? [])];
  const specs = await readSpecs(options.patterns, root, io);
  const specFiles = new Set(specs.files);

  const derived = options.families === undefined ? deriveFamilies(specs.documents.map(({ relativeFile, title }) => ({ file: relativeFile, title }))) : null;
  const declared = options.families ?? (derived as { families: CiteFamily[] }).families;
  const notes = derived === null ? [] : [...derived.notes];
  const source = derived === null ? 'config' : 'derived';
  // A pattern that matched no file beside others that did: each pattern is
  // held to what the list is held to (ADR-0017, amended 2026-10-11). With no
  // spec at all the check answers as it always has, in a note and under
  // --strict as `nothingRead`, and its report is the one it was.
  const unmatched = specs.files.length === 0 ? {} : unmatchedSpecs(specs);
  // Read off the specs, a family kept under such a pattern is one this check
  // no longer has, and every citation of it goes unread: after a directory
  // of RFCs was renamed, a comment citing an RFC nobody wrote passed, under
  // --strict too. Named in `cites`, a family is found by its own glob, which
  // is refused below when it finds no document, so there the pattern costs
  // the check nothing and --strict has nothing to refuse.
  const unreadFamily = derived !== null && unmatched.unmatchedSpecs !== undefined;

  // The configuration's families are held to this as it loads; a caller's
  // own `families` and the ids derived from the specs are held here, before
  // a template that says nothing of where the number goes is read as one:
  // an empty id held a scan of every comment. All of them, before any is
  // read, as a numbered family reads the named files families' templates.
  for (const family of declared) {
    const refused = citeFamilyError(family);
    if (refused !== null) throw new CitesError(`cites: ${refused}`);
  }
  const slugFiles = declared.filter((family) => shapeOf(family) === 'named-files').map((family) => family.files!);
  const families: ResolvedFamily[] = [];
  for (const family of declared) {
    const shape = shapeOf(family);
    if (shape === 'numbered') {
      const documents = await findDocuments(family, root, io, defaultSkips, slugFiles);
      // A numbered family is looked up on its own, so an empty one would make
      // every citation of its id a ghost, whatever another family holds.
      if (documents.size === 0) {
        throw new CitesError(
          `no document matches ${family.files!}, so every citation of ${family.id} would be reported as a ghost; check the files pattern against the documents' names`,
        );
      }
      families.push({ ...family, source, shape, template: parseIdTemplate(family.id), documents });
      continue;
    }
    // The check above made it, so it is a template.
    const made = makeNameTemplate(family.id);
    const names = (made as { template: NameTemplate }).template;
    const documents = await (shape === 'named-files' ? findNamedFiles : findNamedHeadings)(family, root, io, defaultSkips);
    families.push({ ...family, source, shape, template: { prefix: names.prefix, suffix: names.suffix }, names, documents });
  }
  const unions = nameUnions(families, notes);
  if (families.length === 0) {
    notes.push(
      options.families === undefined
        ? 'nothing to look for: "cites" names no documents, and no directory of numbered specs titles them with an id such as ADR-0001, so no citation was read; name them in "cites"'
        : 'nothing to look for: "cites" is an empty list',
    );
  }
  const numbered = families.flatMap((family, index) => (family.shape === 'numbered' ? [index] : []));
  const byFile = new Map<string, Located[]>();
  families.forEach((family, index) => {
    for (const document of [...family.documents.values()].flat()) byFile.set(document.file, [...(byFile.get(document.file) ?? []), { family: index, document }]);
  });
  const lookup: Lookup = { families, numbered, byFile };

  const cited = new Set(byFile.keys());
  const excluded = createExcludeMatcher(exclude);
  const templates = numbered.map((index) => families[index]!.template);
  const scope = createScope(defaultSkips);
  const unclassified = new Map<string, number>();
  // `sniff`: a file with no extension the path says nothing of, read for its
  // `#!` line before it is counted as one whose comments cannot be told.
  const candidates: Array<{ file: string; absolute: string; sniff: boolean }> = [];
  const starts = options.paths?.map((entry) => (entry === '.' ? '' : entry)) ?? [''];
  const seen = new Set<string>();
  const workTrees: string[] = [];

  // With nothing to look for, no path is walked, and every count stays at zero.
  if (families.length > 0) {
    for (const start of starts) {
      const absoluteStart = path.resolve(root, start);
      const stats = await io.stat(absoluteStart);
      const entries: Array<{ relativePath: string; absolutePath: string }> = [];
      if (stats?.isFile()) entries.push({ relativePath: start, absolutePath: absoluteStart });
      else {
        // A worktree inside the checkout holds its own copy of every comment,
        // and its citations were counted twice and its stale ones failed
        // `cites --strict` in the checkout above it.
        const onSkip = (relativePath: string, reason: SkipReason): void => {
          const top = start === '' ? relativePath : `${start}/${relativePath}`;
          if (reason === 'worktree' && !excluded(`${top}/.git`) && !workTrees.includes(top)) workTrees.push(top);
        };
        for await (const entry of walkPaths(absoluteStart, { io, scope, onSkip })) {
          entries.push({ relativePath: start === '' ? entry.relativePath : `${start}/${entry.relativePath}`, absolutePath: entry.absolutePath });
        }
      }
      for (const { relativePath, absolutePath } of entries) {
        if (seen.has(relativePath)) continue;
        seen.add(relativePath);
        const extension = path.posix.extname(relativePath).toLowerCase();
        if (MARKDOWN.has(extension) || specFiles.has(absolutePath) || cited.has(relativePath) || excluded(relativePath)) continue;
        const syntax = syntaxFor(relativePath, comments);
        if (syntax === null && extension === '') {
          candidates.push({ file: relativePath, absolute: absolutePath, sniff: true });
          continue;
        }
        if (syntax === null) {
          unclassified.set(extension, (unclassified.get(extension) ?? 0) + 1);
          continue;
        }
        // A format known to have no comments has no citations to read.
        if (syntax.line.length === 0 && syntax.block.length === 0) continue;
        candidates.push({ file: relativePath, absolute: absolutePath, sniff: false });
      }
    }
  }
  candidates.sort((a, b) => comparePaths(a.file, b.file));

  const strict = options.strict ?? false;
  const findings: CiteFinding[] = [];
  const gaps: CiteGap[] = [];
  let read = 0;
  let citations = 0;
  let others = 0;

  const SHEBANG_BYTES = 512;
  const scan = (file: string, bytes: Buffer | Error, sniff: boolean): void => {
    // A file with no extension is read for a `#!` line and for nothing else:
    // one that has none, or cannot be read as text, is counted as one whose
    // comments cannot be told, as it was before it was read, and is no gap.
    let syntax: CommentSyntax | null = sniff ? null : syntaxFor(file, comments);
    if (sniff) {
      // Its first bytes alone: a `#!` line is short, and a file of any size
      // or kind that opens with none says nothing more further on.
      syntax = bytes instanceof Error ? null : shebangSyntax(bytes.subarray(0, SHEBANG_BYTES).toString('utf8'));
      if (syntax === null) {
        unclassified.set('(none)', (unclassified.get('(none)') ?? 0) + 1);
        return;
      }
    }
    if (bytes instanceof Error) {
      gaps.push({ file, reason: 'unreadable', detail: `could not be read: ${bytes.message}` });
      return;
    }
    if (!withinSizeLimit(bytes.length)) {
      gaps.push({ file, reason: 'too-large', detail: 'is larger than 20 MB, which no search reads' });
      return;
    }
    if (isBinary(bytes)) {
      gaps.push({ file, reason: 'binary', detail: 'holds a NUL byte, so it is not text' });
      return;
    }
    read += 1;
    const text = bytes.toString('utf8');
    const lexed = lexRanges(text, syntax!);
    if (lexed.unterminated) {
      gaps.push({ file, reason: 'lost-scan', detail: 'a string or comment was never closed, so what follows it may be misread' });
    }
    // The ids and the names of a file, in order of position, so its findings
    // are too.
    const found: Array<{ start: number; key: string; judge: (where: Where) => CiteFinding | null }> = [];
    const inUrl = urlReader(text);
    for (const citation of inComments(scanCitations(text, templates), lexed.comments)) {
      if (qualified(text, citation.start, inUrl)) {
        others += 1;
        continue;
      }
      const family = numbered[citation.family]!;
      found.push({
        start: citation.start,
        key: `${family}\u0000${citation.number}`,
        judge: (where) => judge({ ...citation, family }, lookup, where, strict),
      });
    }
    unions.forEach((union, index) => {
      const { spans, linked: inLinks } = namesInComments(text, lexed.comments, union.names);
      others += inLinks;
      for (const span of spans) {
        found.push({
          start: span.start,
          key: `n${index}\u0000${span.written}`,
          judge: (where) => (span.kind === 'citation' ? judgeName(span.record.name, span.written, union, lookup, where, strict) : malformed(span.written, span.why, union, where)),
        });
      }
    });
    let lines: number[] | undefined;
    const once = new Set<string>();
    for (const { start, key, judge: judged } of found.sort((a, b) => a.start - b.start)) {
      lines ??= lineStarts(text);
      const { line, column } = locate(lines, start);
      if (once.has(`${line}\u0000${key}`)) continue;
      once.add(`${line}\u0000${key}`);
      citations += 1;
      const finding = judged({ file, line, column });
      if (finding !== null) findings.push(finding);
    }
  };
  // A batch at a time, each scanned as soon as it is read, so that no more
  // than one batch of a large tree is held in memory at once.
  for (const pending = [...candidates]; pending.length > 0; ) {
    const batch = pending.splice(0, MAX_CONCURRENT_READS);
    const sources = await readAll(io, batch.map(({ absolute }) => absolute));
    batch.forEach(({ file, sniff }, index) => scan(file, sources[index] as Buffer | Error, sniff));
  }

  const counted = (rule: CiteFinding['rule']): number => findings.filter((finding) => finding.rule === rule).length;
  const ghosts = counted('ghost-citation');
  const stale = counted('stale-citation');
  const ambiguous = counted('ambiguous-citation');
  const malformedNames = counted('malformed-citation');
  const familyReports: CiteFamilyReport[] = families.map(({ id, files, headings, level, source: from, documents }) => ({
    id,
    ...(files === undefined ? {} : { files }),
    ...(headings === undefined ? {} : { headings, level: level ?? DEFAULT_HEADING_LEVEL }),
    source: from,
    documents: [...documents.values()].reduce((total, list) => total + list.length, 0),
  }));

  // A check that read nothing is shown on the first spec, as a run that
  // verified nothing is, or on a document it would have cited, or on the
  // root. So is a family that went unread: each is about the specs, and no
  // line of them.
  const shown = { file: specs.documents[0]?.relativeFile ?? [...cited][0] ?? '.' };
  const nothingRead = strict && read === 0 ? shown : undefined;
  // What else fails a strict check, each by its own name on the report. With
  // `ok` alone to say it, a report of a check that failed for one of them
  // ended "every citation names a document in force", and SARIF, GitHub and
  // GitLab had no finding to show why (ADR-0017, amended 2026-10-12).
  const partlyRead = strict && gaps.length > 0;
  const lostFamily = strict && unreadFamily ? shown : undefined;
  return {
    // Under --strict, anything short of every comment read and every citation
    // in force fails: a stale citation, a file read in part, a family that
    // may have gone unread with its pattern, and a check that read nothing -
    // which one that looked for nothing did not - since the family contract
    // says a strict run refuses that rather than reports clean.
    // A ghost, a name two documents hold and a name that is none each fail a
    // check without --strict: each is a citation that sends a reader nowhere,
    // or to one document of two.
    ok: ghosts === 0 && ambiguous === 0 && malformedNames === 0 && !(strict && stale > 0) && !partlyRead && lostFamily === undefined && nothingRead === undefined,
    ...(nothingRead === undefined ? {} : { nothingRead }),
    ...(partlyRead ? { unreadComments: true } : {}),
    ...(lostFamily === undefined ? {} : { unreadFamily: lostFamily }),
    root: toPosix(root),
    durationMs: performance.now() - startedAt,
    families: familyReports,
    ...unmatched,
    summary: {
      files: read,
      citations,
      ghosts,
      stale,
      ambiguous,
      malformed: malformedNames,
      qualified: others,
      unclassified: [...unclassified.values()].reduce((total, count) => total + count, 0),
    },
    findings,
    gaps,
    unclassified: [...unclassified]
      .map(([extension, files]) => ({ extension, files }))
      .sort((a, b) => b.files - a.files || comparePaths(a.extension, b.extension)),
    workTrees,
    notes,
    exclude,
  };
}

/** Where a citation is written. */
interface Where {
  file: string;
  line: number;
  column: number;
}

/**
 * The named families that share one id template, looked up as one: a name is
 * one document's across all of them, so two documents that hold it in two
 * families are as ambiguous as two in one.
 */
interface NameUnion {
  id: string;
  names: NameTemplate;
  families: number[];
  documents: Map<string, Located[]>;
  /** The names offered for each name asked of `nearestNames` in this run. */
  near: Map<string, string[]>;
  /** The tries of the names, by length, made on the first name asked of `nearestNames`. */
  tries?: Map<number, NameTrie>;
}

/**
 * The named families by template, each refused where every family that
 * shares it holds no document, and noted where one is empty beside others
 * that do: a project's heading family may be empty while its records are
 * not, and its citations are still found.
 */
function nameUnions(families: readonly ResolvedFamily[], notes: string[]): NameUnion[] {
  const unions = new Map<string, NameUnion>();
  families.forEach((family, index) => {
    if (family.names === undefined) return;
    const union = unions.get(family.id) ?? { id: family.id, names: family.names, families: [], documents: new Map<string, Located[]>(), near: new Map<string, string[]>() };
    union.families.push(index);
    for (const [name, documents] of family.documents) {
      const known = union.documents.get(name) ?? [];
      // A document two families of the template both reach, by globs that
      // overlap or one family written twice, is one document: as two, its
      // name was ambiguous with itself, and no rename could fix that.
      const added = documents.filter((document) => !known.some((other) => placeOf(other.document) === placeOf(document)));
      union.documents.set(name, [...known, ...added.map((document) => ({ family: index, document }))]);
    }
    unions.set(family.id, union);
  });
  for (const union of unions.values()) {
    const where = union.families.map((index) => documentsOf(families[index]!)).join(' or ');
    if (union.documents.size === 0) {
      throw new CitesError(`no document is named under ${where}, so every citation of ${union.id} would be reported as a ghost; check the pattern against the documents' names`);
    }
    for (const index of union.families) {
      const family = families[index]!;
      if (family.documents.size > 0) continue;
      notes.push(`no document is named under ${documentsOf(family)}, so citations of ${union.id} are looked up in the other families that share it`);
    }
  }
  return [...unions.values()];
}

/** What a family's documents are, as a reader is told: its files, or its headings and where. */
function documentsOf(family: CiteFamily): string {
  return family.headings === undefined ? family.files! : `the headings of level ${family.level ?? DEFAULT_HEADING_LEVEL} in ${family.headings}`;
}

/** A document as a reader finds it: a file, or a heading's line in one. */
function placeOf(document: CitedDocument): string {
  return document.line === undefined ? document.file : `${document.file}:${document.line}`;
}

/** What one numbered citation found: nothing wrong, a ghost, or a stale document. */
function judge(citation: Citation, lookup: Lookup, where: Where, strict: boolean): CiteFinding | null {
  const family = lookup.families[citation.family]!;
  const documents = family.documents.get(citation.number);
  if (documents === undefined) {
    const near = nearest(family, citation.number);
    return {
      rule: 'ghost-citation',
      severity: 'error',
      ...where,
      cited: citation.written,
      family: family.id,
      message: `${where.file}:${where.line} cites ${citation.written}, which no document defines`,
      hint: `no document matching ${family.files!} has the number ${citation.number}; the nearest ${near.length === 1 ? 'is' : 'are'} ${near.join(' and ')}`,
    };
  }
  // Two documents with one number are one id, and it is in force while either is.
  return judgeStale(
    documents.map((document) => ({ family: citation.family, document })),
    citation.written,
    family.id,
    lookup,
    where,
    strict,
  );
}

/** What one name cited found: nothing wrong, a ghost, a name two documents hold, or a stale document. */
function judgeName(name: string, written: string, union: NameUnion, lookup: Lookup, where: Where, strict: boolean): CiteFinding | null {
  const at = `${where.file}:${where.line}`;
  const documents = union.documents.get(name);
  if (documents === undefined) {
    const near = nearestNames(union, name).map((other) => `${union.names.prefix}${other}${union.names.suffix}`);
    const under = union.families.map((index) => documentsOf(lookup.families[index]!)).join(' or ');
    return {
      rule: 'ghost-citation',
      severity: 'error',
      ...where,
      cited: written,
      family: union.id,
      message: `${at} cites ${written}, which no document is named`,
      hint:
        near.length === 0
          ? `no document under ${under} is named ${name}, and none is within ${NEAR_EDITS} edits of it`
          : `no document under ${under} is named ${name}; the nearest ${near.length === 1 ? 'is' : 'are'} ${near.join(', ')}`,
    };
  }
  if (documents.length > 1) {
    const places = documents.map(({ document }) => placeOf(document));
    return {
      rule: 'ambiguous-citation',
      severity: 'error',
      ...where,
      cited: written,
      family: union.id,
      documents: places,
      message: `${at} cites ${written}, which ${documents.length} documents are named: ${places.join(', ')}`,
      hint: `a name is one record's; rename all but one of them, and the citations of each`,
    };
  }
  return judgeStale(documents, written, union.id, lookup, where, strict);
}

/** A cited document in force, or the stale citation of it, with where its status line points. */
function judgeStale(documents: readonly Located[], written: string, family: string, lookup: Lookup, where: Where, strict: boolean): CiteFinding | null {
  if (documents.some(({ document }) => !isStale(document.status?.value))) return null;
  const stale = documents[0]!;
  // A stale document has a status.
  const { value: status, label } = stale.document.status!;
  const successor = successorOf(stale, lookup);
  const said = `${placeOf(stale.document)} says "${label}"`;
  return {
    rule: 'stale-citation',
    severity: strict ? 'error' : 'warning',
    ...where,
    cited: written,
    family,
    document: stale.document.file,
    status,
    ...(successor === null ? {} : { successor: successor.id }),
    message: `${where.file}:${where.line} cites ${written}, which is ${status}${successor === null ? '' : ` - cite ${successor.id} instead`}`,
    hint:
      successor === null
        ? `${said}, and names no successor in force; cite the decision in force instead, or take the citation out`
        : successor.chain.length > 1
          ? `${said}; it was followed through ${successor.chain.slice(0, -1).join(', ')}, which ${successor.chain.length === 2 ? 'is' : 'are'} not in force either, to ${successor.id}`
          : `${said}`,
  };
}

/**
 * Text in a citation's shape that is no record's name: what it holds that a
 * name does not, and the name it most likely meant.
 */
function malformed(written: string, why: string, union: NameUnion, where: Where): CiteFinding {
  const inner = written.slice(union.names.prefix.length, written.length - union.names.suffix.length);
  const attempted = inner.split('|')[0]!.trim().toLowerCase();
  const [near] = nearestNames(union, attempted);
  return {
    rule: 'malformed-citation',
    severity: 'error',
    ...where,
    cited: written,
    family: union.id,
    why,
    message: `${where.file}:${where.line} writes ${written} where a citation goes, and it is no record's name: it holds ${why}`,
    hint:
      near === undefined
        ? `a record's name is lower-case words of a-z and 0-9 joined by single hyphens, as in ${union.names.prefix}use-postgres${union.names.suffix}`
        : `cite ${union.names.prefix}${near}${union.names.suffix}, if that is the record meant; a record's name is lower-case words of a-z and 0-9 joined by single hyphens`,
  };
}
